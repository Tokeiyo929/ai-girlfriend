"use strict";
const storage = require("../platform/storage");
const http = require("../platform/http");

const GEO_KEY = "aigf_geo";
const secret = (() => { try { return require("./secret"); } catch (e) { return {}; } })();
const KNOWN_CITIES = ["北京", "成都", "上海", "广州", "长沙", "重庆", "西安", "哈尔滨"];

function normalizeGeo(raw) {
  const stored = raw || {};
  const city = (value) => String(value || "").trim().slice(0, 12);
  return {
    herCity: city(stored.herCity ?? secret.herCity),
    userCity: city(stored.userCity ?? secret.userCity)
  };
}

function loadGeo() {
  return normalizeGeo(storage.get(GEO_KEY));
}

function saveGeo(location) {
  storage.set(GEO_KEY, normalizeGeo(location));
}

function userCityFromText(text) {
  const s = String(text || "");
  if (!s) return null;
  const cities = KNOWN_CITIES.concat(secret.knownCities || []);
  for (const c of cities) {
    const re = new RegExp("(我在|我搬到|我搬去|我回|我调去|我调到|我刚到|我到|刚到)" + c + "|我来" + c + "(了|啦)");
    if (re.test(s)) return c;
  }
  return null;
}

function applyUserCity(location, city) {
  if (!city || location.userCity === city) return null;
  return { ...location, userCity: city };
}

function hasDifferentCities({ herCity, userCity }) {
  return Boolean(herCity && userCity && herCity !== userCity);
}

const WEATHER_KEY = "aigf_weather";
const WEATHER_TTL = 30 * 60 * 1000;

// 60s 响应 → {cond, temp}；结构不符返回 null
function weatherFromRes(body) {
  const d = body && body.data;
  const w = d && d.weather;
  const cond = w && String(w.condition || "").trim();
  const temp = w && Number(w.temperature);
  if (!cond || !Number.isFinite(temp)) return null;
  const out = { cond: cond.slice(0, 6), temp: Math.round(temp) };
  // v1.330.0 风感账（空间十六期，系统天气「风力播报」同构）：API 本就带风，
  // 之前全丢——风大是口语高频（今天风好大），她只会说冷不会说风大。
  // direction+power 都有才收；power 形如 "6-7"，取首段数字当级。
  if (w && w.wind_direction && w.wind_power) {
    const lv = parseInt(String(w.wind_power), 10);
    if (Number.isFinite(lv) && lv > 0) out.wind = { dir: String(w.wind_direction).slice(0, 3), lv: lv };
  }
  // v1.331.0 空气与干燥账（空间十七期，墨迹「空气提示」同构）：humidity<30 干/
  // >85 潮（区间内正常天不提）；air_quality 只收污染及以上的 quality 文字
  // （「优/良」不值得说，aqi 数字不用——quality 更口语）。
  const hum = w && Number(w.humidity);
  if (Number.isFinite(hum) && (hum <= 30 || hum >= 85)) out.hum = Math.round(hum);
  const aq = d && d.air_quality;
  if (aq && aq.quality && aq.quality !== "优" && aq.quality !== "良") out.air = String(aq.quality).slice(0, 4);
  // v1.337.0 感冒账（空间廿二期）：API 的 life_indices 里有现成感冒指数，
  // 「较易发」以上才收（一般不值得说）；description 太长不收，level 三个字够了。
  const li = (d && d.life_indices) || [];
  const coldLi = li.filter(function (x) { return x && x.key === "cold" && x.level; })[0];
  if (coldLi && coldLi.level !== "一般") out.cold = String(coldLi.level).slice(0, 3);
  // v1.340.0 运动账（空间廿三期）：sports 指数只在「适宜/不宜」收——「较适宜」是大路货
  // （一年大半年都这样，说了等于没说），适宜=她蠢蠢欲动，不宜=她的借口来了。中间态不收。
  const sportLi = li.filter(function (x) { return x && x.key === "sports" && x.level; })[0];
  if (sportLi && (sportLi.level === "适宜" || sportLi.level === "不宜")) out.sports = String(sportLi.level).slice(0, 3);
  // v1.341.0 晾晒账（空间廿四期）：drying 指数只收「适宜/很适宜」——「基本适宜」是大路货，
  // 「不宜」不值得说。真正的门槛在 dryNote：晴天+指数适宜才谈晒被子。
  const dryLi = li.filter(function (x) { return x && x.key === "drying" && x.level; })[0];
  if (dryLi && (dryLi.level === "适宜" || dryLi.level === "很适宜")) out.dry = String(dryLi.level).slice(0, 3);
  // v1.336.0 日落账（空间廿一期）：API 本就带 sunrise/sunset，之前全丢——
  // 冬天 16:53 天黑是口语高频（今天天黑好早）。只收日落（她不会说日出），
  // sunset_desc 形如 "16:53"，中国城市同用北京时间，本地分钟直接比。
  const sun = d && d.sunrise && d.sunrise.sunset_desc;
  if (sun) {
    const sm = /^(\d{1,2}):(\d{2})$/.exec(String(d.sunrise.sunset_desc).trim());
    if (sm) out.sunset = sm[1].padStart(2, "0") + ":" + sm[2];
  }
  return out;
}

function loadWeather(now) {
  const c = storage.get(WEATHER_KEY);
  return c && c.at && (now || Date.now()) - c.at < WEATHER_TTL && c.cond ? c : null;
}

// ---- v1.324.0 天气对比账（空间九期，天气 App「较昨日」同构）----
// 此刻块只有现在温度——今天 5 度昨天 18 度，她说不出「今天冷多了」，只能干说
// 「挺冷的」。跨天时把旧缓存温度归档进 WTEMP_KEY（≤3 条按日期去重轮转，归档
// 日期=旧缓存拉取那天的 dayKey），此刻块里给「比昨天冷/暖了不少」对比锚。
// 温度数字天气例外既有口径；3 度内的波动不值得说，没昨天账宁缺勿错。
const WTEMP_KEY = "aigf_weather_hist";
const WTEMP_MAX = 3;
const WTEMP_DIFF = 4;

function pad2(n) {
  return n < 10 ? "0" + n : "" + n;
}

function geoDayKey(ts) {
  const d = new Date(ts);
  return d.getFullYear() + "-" + pad2(d.getMonth() + 1) + "-" + pad2(d.getDate());
}

function loadWTemp() {
  try {
    const v = storage.get(WTEMP_KEY);
    return Array.isArray(v) ? v : [];
  } catch (e) {
    return [];
  }
}

function saveWTemp(h) {
  try {
    storage.set(WTEMP_KEY, h);
  } catch (e) {}
}

// 跨天归档：旧缓存温度入列（归档日期=它拉取那天的 dayKey；同天刷新不归档）
function archiveWeatherTemp(oldCache, now) {
  if (!oldCache || !Number.isFinite(oldCache.at) || !Number.isFinite(oldCache.temp)) return;
  const d = geoDayKey(oldCache.at);
  if (d === geoDayKey(now || Date.now())) return;
  const rest = loadWTemp().filter((e) => e && e.date !== d);
  rest.unshift({ date: d, temp: Math.round(oldCache.temp) });
  saveWTemp(rest.slice(0, WTEMP_MAX));
}

// 昨天的温度：归档里按昨天的 dayKey 找，没有返回 null（宁缺勿错）
function yesterdayTemp(now) {
  const yk = geoDayKey((now || Date.now()) - 24 * 3600 * 1000);
  const hit = loadWTemp().find((e) => e && e.date === yk && Number.isFinite(e.temp));
  return hit ? hit.temp : null;
}

// v1.326.0 抽共用：此刻温度 vs 昨天账的对比判定，weatherBlock 与 openTopic 共用。
// 3 度内不值得说；没昨天账 null（宁缺勿错）。
function tempDiff(c, now) {
  const yt = yesterdayTemp(now || Date.now());
  if (yt === null || !c || !Number.isFinite(c.temp)) return null;
  if (c.temp - yt <= -WTEMP_DIFF) return { dir: "colder", yt: yt };
  if (c.temp - yt >= WTEMP_DIFF) return { dir: "warmer", yt: yt };
  return null;
}

// 天气块：有缓存才有；自然带过别念稿；跨天有账时带对比锚
// ---- v1.332.0 穿衣档位账（空间十八期，天气 App「穿衣指数」同构）----
// 温度→档位是确定性映射不是编造；档位措辞融 persona 原锚（秋天「外套不薄不厚」
// 是她的原话、冷天丝巾/袜子亮色点缀是她的穿搭哲学、暖手宝是她的过冬三件套）。
function outfitNote(temp) {
  if (!Number.isFinite(temp)) return "";
  if (temp >= 28) return "短袖就行，防晒别偷懒";
  if (temp >= 20) return "薄外套正好";
  if (temp >= 10) return "外套不薄不厚这种体感最舒服";
  if (temp >= 0) return "厚外套，丝巾或袜子可以亮色点缀一下";
  return "羽绒服裹紧，暖手宝记得充电";
}

// ---- v1.333.0 体感温度账（空间十九期，iOS 天气「体感 X°」同构）----
// 5 度+6 级风她只报 5 度，iOS 会说「体感 -1°」——风寒指数（加拿大 AT 公式）
// 与闷热加成都是确定性换算。蒲福级→风速中点 km/h；差 >=3 度才值得提。
const BEAUFORT_KMH = [1, 5, 15, 24, 34, 45, 55, 67, 80, 92];
function feelsLike(temp, windLv, hum) {
  if (!Number.isFinite(temp)) return null;
  if (temp <= 10 && Number.isFinite(windLv) && windLv >= 3) {
    const v = BEAUFORT_KMH[Math.min(windLv, 9)] || 5;
    const f = 13.12 + 0.6215 * temp - 11.37 * Math.pow(v, 0.16) + 0.3965 * temp * Math.pow(v, 0.16);
    return Math.round(f);
  }
  if (temp >= 30 && Number.isFinite(hum) && hum >= 70) {
    return Math.round(temp + (hum - 60) / 5); // /10 时 80% 只 +2 够不着 ≥3 阈，闷热分支永静默
  }
  return null;
}

function weatherBlock(now, c = loadWeather(now)) {
  const now0 = now || Date.now();
  if (!c || !c.city) return "";
  let s = "\n【此刻天气】你在" + c.city + "，现在" + c.cond + "、" + c.temp + " 度左右";
  const fl = feelsLike(c.temp, c.wind && c.wind.lv, c.hum);
  if (fl !== null && Math.abs(fl - c.temp) >= 3) s += "（体感 " + fl + " 度左右）";
  const on = outfitNote(c.temp);
  if (on) s += "，穿" + on;// v1.330.0 风大锚：5 级以上才值得说（4 级以下正常天），旧缓存无 wind 宁缺；
  // 尾句「出门/穿什么…跟这个对上」自然覆盖扎头发/戴帽子这类风感软指令。
  if (c.wind && c.wind.lv >= 5) s += "，今天风大（" + c.wind.dir + " " + c.wind.lv + " 级左右）";
  // v1.331.0 空气/干燥锚：干燥提醒喝水是她的日常唠叨语域；污染天少在外面
  // 待着。旧缓存无这些字段宁缺。
  if (c.hum !== undefined && c.hum <= 30) s += "，今天有点干，多喝点水";
  else if (c.hum !== undefined && c.hum >= 85) s += "，今天好潮，东西都潮乎乎的";
  if (c.air) s += "，今天空气不太好（" + c.air + "），在外面待久了不太舒服";
  const d = tempDiff(c, now0);
  if (d && d.dir === "colder") s += "，比昨天冷了不少（昨天 " + d.yt + " 度左右）";
  else if (d && d.dir === "warmer") s += "，比昨天暖和了不少（昨天 " + d.yt + " 度左右）";
  s += "——出门/穿什么/想吃什么都可以跟这个对上，自然带过，别念稿（他直接问多少度/几度时才把数字报出来）。\n";
  return s;
}

// ---- v1.380.0 温度直报账（答「多少度」的触发式直报，空间廿七期）----
// 温度数字一直在 sysCore 此刻块里，但尾句「别念稿」在压着它——他正经问
// 「你们那多少度」她反而含糊答冷热不给数。触发式软提示：问句轮才给「直接报
// 实测数字」的硬指令并把数写进块里（报的就是缓存实测值，不是让她现编）。
// 缓存没拿到时反向守卫：别编数字，说没看——真实感=不编数据。
const TEMP_Q_RE = /多少度|几度|零下|温度|冷不冷|热不热|多冷|多热/;

function tempAnswer(text, c) {
  const t = String(text || "");
  if (!t || !TEMP_Q_RE.test(t)) return "";
  if (!c || !Number.isFinite(c.temp)) {
    return "\n〔他这轮在问你那边现在多少度，但你刚没拿到实时温度——别编数字，说没看/回头看看这类，别报具体度数〕";
  }
  let s = "\n〔他这轮在问你那边现在多少度——直接报实测数字：现在 " + c.temp + " 度左右";
  const fl = feelsLike(c.temp, c.wind && c.wind.lv, c.hum);
  if (fl !== null && Math.abs(fl - c.temp) >= 3) s += "（体感 " + fl + " 度左右）";
  s += "，一句带过；就是这个数，别自己改别取整段〕";
  return s;
}

const HWEATHER_KEY = "aigf_his_weather";

function refreshCityWeather(key, city, now, keepPreviousDay = false) {
  if (!city) return Promise.resolve(false);
  const cached = storage.get(key);
  if (cached && cached.city === city && now - cached.at < WEATHER_TTL) return Promise.resolve(false);
  return new Promise((resolve) => {
    http.request({
      url: "https://60s.viki.moe/v2/weather?city=" + encodeURIComponent(city),
      method: "GET",
      timeout: 6000,
      success(res) {
        const weather = weatherFromRes(res.data);
        if (weather) {
          if (keepPreviousDay && cached && cached.city === city) archiveWeatherTemp(cached, now);
          storage.set(key, { at: now, city, ...weather });
        }
        resolve(!!weather);
      },
      fail() { resolve(false); }
    });
  });
}

function refreshWeather(location, now = Date.now()) {
  return refreshCityWeather(WEATHER_KEY, location.herCity, now, true);
}

function refreshHisWeather(location, now = Date.now()) {
  if (!hasDifferentCities(location)) return Promise.resolve(false);
  return refreshCityWeather(HWEATHER_KEY, location.userCity, now);
}

function hisWeatherBlock(location, now = Date.now(), weather = loadWeather(now)) {
  if (!hasDifferentCities(location)) return "";
  const h = storage.get(HWEATHER_KEY);
  if (!h || h.city !== location.userCity || !h.at || now - h.at >= WEATHER_TTL || !h.cond) return "";
  let s = "\n【他那边天气】他在" + h.city + "，现在" + h.cond + "、" + h.temp + " 度左右";
  if (weather && Number.isFinite(weather.temp)) {
    if (h.temp - weather.temp <= -5) s += "，他那边比这边冷不少，可以提醒他多穿点";
    else if (h.temp - weather.temp >= 5) s += "，他那边比这边暖和不少，可以顺口问问那边穿什么";
  }
  if (h.cond.indexOf("雨") >= 0) s += "，他在下雨，出门记得带伞的话可以说一句";
  else if (h.cond.indexOf("雪") >= 0) s += "，他在下雪，可以问问他冷不冷";
  s += "——聊到那边或者他要出门时自然接上，别念稿。\n";
  return s;
}

function weatherMoodDelta(weather) {
  if (weather && weather.cond) {
    const cond = weather.cond;
    if (cond.indexOf("雪") >= 0) {
      return { dv: -0.04, de: -0.05, dc: 0, why: "下雪天又冷又懒", src: "geo" };
    }
    if (cond.indexOf("雨") >= 0) {
      return { dv: -0.06, de: -0.03, dc: 0, why: "下雨天有点闷", src: "geo" };
    }
    if (weather.temp >= 35) {
      return { dv: -0.04, de: -0.06, dc: 0, why: "热得蔫蔫的", src: "geo" };
    }
    if (weather.temp <= 0) {
      return { dv: -0.04, de: -0.05, dc: 0, why: "冻得懒得动", src: "geo" };
    }
  }
  return null;
}

module.exports = {
  GEO_KEY, WEATHER_KEY, WEATHER_TTL, WTEMP_KEY, normalizeGeo, loadGeo, saveGeo, userCityFromText, applyUserCity,
  weatherFromRes, loadWeather, archiveWeatherTemp, yesterdayTemp, tempDiff, weatherBlock, outfitNote, feelsLike,
  refreshWeather, hisWeatherBlock, refreshHisWeather, tempAnswer, weatherMoodDelta
};
