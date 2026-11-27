// 长期记忆：每轮聊完由模型提炼稳定事实（增/删），存 storage；每轮注入系统提示词。
// 参考成熟模式（ChatGPT memory / MemGPT 的 extract-and-consolidate）：模型只输出 JSON 变更，
// 本地做去重/冲突处理，失败静默不影响聊天。
// v1.18.0 她记得变（bi-temporal，Graphiti 精神）：del 从「删除」改为「封存过时」——
// 冲突旧条带 until 落进过去账本（PAST_KEY），不消失。AI 式失忆（改口即断片）是穿帮点：
// 真人记忆留痕，他问「你以前不是说……」她答得出时间线。现行事实照旧注入；过去账本
// 压缩注入「以前的事」节（上限 PAST_INJECT 条），只当旧账不当现状。
// v1.20.0 她的记忆有了轻重（Generative Agents poignancy 精神）：add 入库时模型顺手打
// 重要级 w(1-5)，账本满仓淘汰不再走 FIFO——先挤最琐碎（w 最低，同分挤最旧）。重要事实
//（过敏/家人/生日）不再被后到的琐事挤掉。淘汰=淡忘无痕（真消失）；封存=事实变了
//（落过去账本留痕），两者语义分开。未打分的旧条目按默认 3 参与比较。
const budget = require("./budget");
const storage = require("../platform/storage");
const http = require("../platform/http");
const historySearch = require("./historySearch");
const MEMORY_KEY = "aigf_memory";
const PAST_KEY = "aigf_memory_past";
// v1.178.0 记忆贪婪化：120→240（他的档案接入后，日常稳定细节也值得记，容量跟着
// 提一个档）；过去账本与注入上限跟随放大。
const MAX_ITEMS = 240;
const PAST_CAP = 48; // 过去账本保险丝（FIFO 淘汰最旧的旧账）
const PAST_INJECT = 16; // 注入上限（防 prompt 膨胀）
// v1.183.0 记忆块条目级预算（mem0 新优先 + SillyTavern 条目粒度同构）：v1.182.0 的
// 系统块预算超限是按「整块」放弃的，记忆是最大的单块（240 条可达数千 token）——
// 整块丢掉等于她当场失忆。改成块内条目级装填：记忆按记录时间从新到旧逐条装入
// 自身 token 上限，装不下停（丢的是最旧记忆，不是全部记忆）；过去账本优先级最低，
// 剩余预算装不下就让位。条目带日期，乱序不影响模型理解时间线。
const MEM_TOKEN_CAP = 6000;

function isPast(m) {
  return !!(m && m.until);
}

// 重要级 w(1-5)（v1.20.0）：缺省=3（MemGPT 式取中值，旧条目/字符串回写未打分按中间档）
const DEFAULT_W = 3;

function wOf(m) {
  const w = Math.round(Number(m && m.w));
  return w >= 1 && w <= 5 ? w : DEFAULT_W;
}

function loadMemory() {
  const v = storage.get(MEMORY_KEY) || [];
  return v.filter((m) => !isPast(m));
}

function loadPast() {
  const v = storage.get(PAST_KEY);
  return Array.isArray(v) ? v : [];
}

function savePast(past) {
  try {
    storage.set(PAST_KEY, (past || []).filter((m) => m && m.text).slice(-PAST_CAP));
  } catch (e) {
    // storage 异常静默
  }
}

// 兼容传字符串数组或 {text} 对象数组；混入的封存条目分流进过去账本
function saveMemory(list) {
  const norm = (list || [])
    .map((m) => (typeof m === "string" ? { text: m } : m))
    .filter((m) => m && m.text);
  const past = norm.filter(isPast);
  const allActive = norm.filter((m) => !isPast(m));
  const active = capByImportance(allActive, MAX_ITEMS);
  try {
    storage.set(MEMORY_KEY, active);
  } catch (e) {
    // storage 异常静默
  }
  if (past.length) {
    // 文本+until 成对去重：同文事实不同 until 是时间线上的两段旧账，都得留
    //（他搬回杭州又搬走，过去账本里应有「x月为止」和「y月为止」两条）
    const seen = {};
    loadPast().forEach((p) => { seen[normalize(p.text) + "|" + (p.until || "")] = p; });
    past.forEach((p) => { seen[normalize(p.text) + "|" + (p.until || "")] = p; });
    savePast(Object.keys(seen).map((k) => seen[k]));
  }
}

function clearMemory() {
  storage.remove(MEMORY_KEY);
  storage.remove(PAST_KEY);
}

// 满仓淘汰（v1.20.0，GA poignancy 精神）：超容量时保 (w, ts) 最高的一批——先挤最琐碎，
// 同分挤最旧（近似 FIFO 的 tie-break），再同分按原位置（确定性）。留下的条目保持原
// 账本顺序（时间线不重排）。淘汰的条目真消失（淡忘无痕），不进过去账本——
// 封存是「事实变了」要留痕，挤出是「不重要」，真人对琐事就是会忘。
function capByImportance(list, cap) {
  if (list.length <= cap) return list;
  const rank = list.map((m, i) => ({ i, w: wOf(m), ts: m.ts || 0 }));
  rank.sort((a, b) => b.w - a.w || b.ts - a.ts || a.i - b.i);
  const keep = {};
  rank.slice(0, cap).forEach((r) => { keep[r.i] = true; });
  return list.filter((m, i) => keep[i]);
}

// 归一化去重比较：去空白/标点，忽略大小写
function normalize(s) {
  return String(s).trim().toLowerCase().replace(/[\s，。！？!?,.、;；:："'`()（）\-—~～·]/g, "");
}

// del = 封存过时（v1.18.0）：命中的现行条目原地打 until，留在返回列表里由 saveMemory
// 分流进过去账本；重复 del 不二次打标（只对现行条目匹配）。add 去重也只看现行条目——
// 旧账不算重复，他搬回杭州时同文事实要能以新时间戳重新生效。
function applyOps(list, add, del, now, opts) {
  const now0 = now || Date.now();
  let next = list.slice();
  const activeIdx = (arr) => arr.map((m, i) => (isPast(m) ? -1 : i)).filter((i) => i >= 0);
  for (let i = 0; i < (del || []).length; i += 1) {
    const nd = normalize(del[i]);
    if (!nd) continue;
    let idx = next.findIndex((m) => !isPast(m) && normalize(m.text) === nd);
    if (idx < 0) {
      // 兜底：del 文本完全包含某条记忆（模型复述得更详细），才允许模糊封存；
      // 反向（短 del 词命中长条目）不封，防误伤
      idx = next.findIndex((m) => {
        if (isPast(m)) return false;
        const nm = normalize(m.text);
        return nm.length >= 4 && nd.indexOf(nm) >= 0;
      });
    }
    if (idx >= 0) next[idx] = Object.assign({}, next[idx], { until: now0 });
  }
  for (let i = 0; i < (add || []).length; i += 1) {
    // add 条目兼容字符串和 {text, w} 对象（v1.20.0 重要级入库；纯字符串=旧输出，按默认档）
    const item = typeof add[i] === "string" ? { text: add[i] } : (add[i] && add[i].text ? add[i] : null);
    if (!item) continue;
    const text = String(item.text).trim();
    if (!text) continue;
    const na = normalize(text);
    const dup = activeIdx(next).some((i) => {
      const nm = normalize(next[i].text);
      return nm === na || nm.indexOf(na) >= 0 || na.indexOf(nm) >= 0;
    });
    if (!dup) {
      const entry = {
        id: "k" + Date.now() + "_" + Math.floor(Math.random() * 1000),
        text,
        ts: now0,
        w: wOf(item)
      };
      // 空间标签（v1.310.0，mem0 spatial metadata 同构）：入账时盖上她此刻在哪——
      // 情境依赖记忆，之后 memoryBlock 召回时当前 spot 命中的条目优先装填
      if (opts && opts.spot) entry.spot = opts.spot;
      // 前瞻锚（v1.311.0，iCal TRIGGER 同构）：新条里他说的将来（明天/下周三/月底…）
      // 结构化存档成 when 区间——日子临近时 memoryBlock 优先装填；无未来锚不盖
      const fut = historySearch.parseFutureRef(text, now0);
      if (fut) entry.when = fut;
      next.push(entry);
    }
  }
  return next;
}

// 从模型回复里抠 JSON（兼容 ```json 围栏、前后废话）
function parseOps(content) {
  let s = String(content || "").trim();
  s = s.replace(/^```(?:json)?/i, "").replace(/```$/, "").trim();
  const a = s.indexOf("{");
  const b = s.lastIndexOf("}");
  if (a < 0 || b <= a) return null;
  try {
    const j = JSON.parse(s.slice(a, b + 1));
    return {
      add: Array.isArray(j.add) ? j.add : [],
      del: Array.isArray(j.del) ? j.del : []
    };
  } catch (e) {
    return null;
  }
}

// 提炼一轮对话 → {add, del}；失败返回 null（调用方静默跳过）。
// v1.396.0 纠偏重试（instructor Fixing retries 同构）：输出不是合法 JSON 时，把坏输出
// 连同纠偏指令追加进对话再请求一次（最多一次）——记忆是核心资产，坏 JSON=整轮提炼
// 静默丢失；纠偏轮只针对格式错误，网络失败不重试（瞬时故障重试成功率低还拖时）。
function consolidate(settings, memoryList, exchange) {
  return new Promise((resolve) => {
    const lines = memoryList.map((m) => "- " + m.text).join("\n") || "（空）";
    const prompt =
      "你在维护女朋友「小雅」与男朋友之间的长期记忆库。\n" +
      "当前记忆列表：\n" + lines + "\n\n" +
      "最新对话：\n" + exchange + "\n\n" +
      "对照列表输出变更，只输出 JSON：{\"add\":[{\"text\":\"新事实\",\"w\":3}],\"del\":[\"已经过时的旧事实原文\"]}\n" +
      "规则：记稳定的事，也记具体的日常细节（v1.178.0 记忆贪婪化：口味常吃的菜、项目名与在做的功能、朋友同事的外号、装备习惯、正在忙的事、他说过的原话梗，都算可记的日常稳定细节）；" +
      "add 每条带 w=重要级 1-5（身体状况、过敏、家人朋友、生日忌日、重要约定=5；工作学业、所在城市、明确喜好=3-4；日常细节=1-2），" +
      "具体细节比抽象概括值钱（「他常吃食堂二楼的麻辣香锅」比「他爱吃辣」好记），但编不出来的一律不记；" +
      "他提到所在城市/搬家/去哪时必须记下位置事实（如「他在北京工作」「他月底去上海出差」），地点专名一字不差、带时间词，" +
      "旧住址与新住址冲突时把旧条目放进 del；" +
      "不记寒暄、玩笑和「小雅」自己说的话；一条一句、简洁，用「他」开头的第三人称，如「他在杭州做程序员」「他对花生过敏」；" +
      "add 最多 3 条，没有值得记的就输出空数组；新信息与旧条目冲突/过时时，把旧条目原文放进 del。";
    const FIX =
      "你上一条回复不是合法 JSON，无法解析。重新对照上面的规则，只输出 JSON：" +
      "{\"add\":[{\"text\":\"新事实\",\"w\":3}],\"del\":[\"旧事实原文\"]}，不要任何解释或多余文字。";
    let retried = false;
    const ask = (msgs) => {
      http.request({
        url: settings.apiBase,
        method: "POST",
        timeout: 60000,
        header: {
          "content-type": "application/json",
          "X-Pin": settings.bridgePin || ""
        },
        data: {
          model: settings.model,
          messages: msgs,
          stream: false,
          temperature: 0.2
        },
        success(res) {
          let out = null;
          try {
            out = parseOps(res.data.choices[0].message.content);
          } catch (e) {
            out = null;
          }
          if (out || retried) return resolve(out);
          retried = true;
          const bad = String((res.data.choices[0].message && res.data.choices[0].message.content) || "");
          ask(msgs.concat([{ role: "assistant", content: bad }, { role: "user", content: FIX }]));
        },
        fail() {
          resolve(null);
        }
      });
    };
    ask([{ role: "user", content: prompt }]);
  });
}

// ---- 记忆整理（v1.19.0 她做梦，Letta dreaming 精神）：账本会积累碎片/重复
//（「他喜欢猫」和「他养了只猫叫咪咪」并存），定期由模型整理合并。只动现行列表，
// 过去账本不碰——封存时间线是已经发生的事实，不归整理管。失败静默保持原账本。----

// 从模型回复里抠 JSON 字符串数组（兼容围栏、前后废话）；非数组/含非字符串一律 null
function parseTidy(content) {
  let s = String(content || "").trim();
  s = s.replace(/^```(?:json)?/i, "").replace(/```$/, "").trim();
  // 只认顶层数组：`{` 比 `[` 先出现（如 {"add":[...]}）就不算整理回复，不抠内层数组
  const ai = s.indexOf("[");
  const oi = s.indexOf("{");
  let a;
  let b;
  if (ai < 0) {
    return null;
  } else if (oi >= 0 && oi < ai) {
    a = oi;
    b = s.lastIndexOf("}");
  } else {
    a = ai;
    b = s.lastIndexOf("]");
  }
  if (b <= a) return null;
  try {
    const j = JSON.parse(s.slice(a, b + 1));
    if (!Array.isArray(j) || !j.length) return null;
    const out = j.map((x) => String(x || "").trim()).filter(Boolean);
    return out.length ? out : null;
  } catch (e) {
    return null;
  }
}

// 整理一轮：把现行记忆列表交给模型合并去重，返回字符串数组；失败返回 null（静默跳过）。
// v1.397.0 纠偏重试（v1.396.0 consolidate 同款）：坏 JSON 追加纠偏指令再请求一次（最多一次），
// 整轮做梦整理白跑=60 条账白送 LLM；网络 fail 保持原语义不重试。
function tidy(settings, memoryList) {
  return new Promise((resolve) => {
    const lines = (memoryList || []).map((m) => "- " + m.text).join("\n") || "（空）";
    const prompt =
      "你在整理女朋友「小雅」记的关于男朋友的长期记忆库，这份列表聊得越久越乱。\n" +
      "当前记忆列表：\n" + lines + "\n\n" +
      "整理规则：合并重复/互相包含的条目（保留信息更全的那条说法）；删掉寒暄琐事和已经过时的；" +
      "没有冲突的事实一字不改（地点专名、称呼、数字都不能变）；不发明列表里没有的新事实；" +
      "一条一句、用「他」开头的第三人称。只输出 JSON 字符串数组，如 [\"他在杭州做程序员\",\"他对花生过敏\"]。";
    const FIX =
      "你上一条回复不是合法 JSON，无法解析。重新对照上面的规则，只输出 JSON 字符串数组，" +
      "如 [\"他在杭州做程序员\",\"他对花生过敏\"]，不要任何解释或多余文字。";
    let retried = false;
    const ask = (msgs) => {
      http.request({
        url: settings.apiBase,
        method: "POST",
        timeout: 60000,
        header: {
          "content-type": "application/json",
          "X-Pin": settings.bridgePin || ""
        },
        data: {
          model: settings.model,
          messages: msgs,
          stream: false,
          temperature: 0.2
        },
        success(res) {
          let out = null;
          try {
            out = parseTidy(res.data.choices[0].message.content);
          } catch (e) {
            out = null;
          }
          if (out || retried) return resolve(out);
          retried = true;
          const bad = String((res.data.choices[0].message && res.data.choices[0].message.content) || "");
          ask(msgs.concat([{ role: "assistant", content: bad }, { role: "user", content: FIX }]));
        },
        fail() {
          resolve(null);
        }
      });
    };
    ask([{ role: "user", content: prompt }]);
  });
}

// 应用整理结果：全量替换现行账本。两条保险丝——空结果=整理疑似失败不动；
// 原账本不小于 6 条而结果少于 3 条=大幅缩水疑似幻觉，不动。
// 与旧条目同文的保留原记录时间（memoryBlock 里的 (YYYY-MM) 是记忆的年代感），
// 合并出的新说法记当下时间。重要级 w 同理保留（v1.20.0）：整理改写说法不改事实的
// 分量——按包含关系（同 applyOps 去重的匹配法）找到旧条目取最高分（合并取最重源），
// 找不到（全新说法）按默认档 3。
function applyTidy(existing, tidied, now) {
  const now0 = now || Date.now();
  const arr = (tidied || []).map((t) => String(t || "").trim()).filter(Boolean);
  if (!arr.length) return null;
  const old = (existing || []).filter((m) => !isPast(m));
  if (old.length >= 6 && arr.length < 3) return null;
  const tsByNorm = {};
  old.forEach((m) => { tsByNorm[normalize(m.text)] = m.ts || now0; });
  const wFor = (text) => {
    const nt = normalize(text);
    let w = 0;
    old.forEach((m) => {
      const nm = normalize(m.text);
      if (nm === nt || nm.indexOf(nt) >= 0 || nt.indexOf(nm) >= 0) {
        w = Math.max(w, wOf(m));
      }
    });
    return w || DEFAULT_W;
  };
  // 空间标签继承（v1.310.0）：整理改写说法不改事实的出处——按包含关系找到的旧条目里
  // 取记录时间最新的有 spot 来源继承；都无 spot（旧账/纯新说法）不带
  const inheritFor = (text, pick) => {
    const nt = normalize(text);
    let hit;
    let ts = -1;
    old.forEach((m) => {
      const tag = pick(m);
      if (!tag) return;
      const nm = normalize(m.text);
      if ((nm === nt || nm.indexOf(nt) >= 0 || nt.indexOf(nm) >= 0) && (m.ts || 0) > ts) {
        ts = m.ts || 0;
        hit = tag;
      }
    });
    return hit;
  };
  const spotFor = (text) => inheritFor(text, (m) => m.spot);
  // 前瞻锚继承（v1.311.0）：改写说法不改他说的日子——出处条目带 when 就继承；
  // 都无 when 再从新说法里现解析（合并改写常把日期词搬进新句）
  const whenFor = (text) => inheritFor(text, (m) => m.when) || historySearch.parseFutureRef(text, now0);
  return arr.map((text, i) => {
    const e = {
      id: "k" + now0 + "_" + i,
      text,
      ts: tsByNorm[normalize(text)] || now0,
      w: wFor(text)
    };
    const sp = spotFor(text);
    if (sp) e.spot = sp;
    const wh = whenFor(text);
    if (wh) e.when = wh;
    return e;
  });
}

// ---- 用户人格画像（MemoryBank 式：定期由记忆汇总，随交互迭代）----

const PROFILE_KEY = "aigf_user_profile";

function loadProfile() {
  return storage.get(PROFILE_KEY) || "";
}

function saveProfile(profile) {
  try {
    storage.set(PROFILE_KEY, String(profile || "").slice(0, 300));
  } catch (e) {
    // storage 异常静默
  }
}

// 每 8 次提炼刷新一次画像；失败返回 null（静默跳过）
function refreshProfile(settings, profile, memoryList) {
  return new Promise((resolve) => {
    const lines = memoryList.slice(-40).map((m) => "- " + m.text).join("\n") || "（暂无）";
    const prompt =
      "你是「小雅」的内心。根据长期记忆更新你对他这个人的理解画像：120 字内、第三人称「他」，" +
      "写性格脾气、相处方式、在意的事、雷点、最近的状况。只输出画像正文，不要任何解释。\n" +
      "当前画像：" + (profile || "（空）") + "\n长期记忆：\n" + lines;
    http.request({
      url: settings.apiBase,
      method: "POST",
      timeout: 60000,
      header: {
        "content-type": "application/json",
        "X-Pin": settings.bridgePin || ""
      },
      data: {
        model: settings.model,
        messages: [{ role: "user", content: prompt }],
        stream: false,
        temperature: 0.4
      },
      success(res) {
        try {
          const text = (res.data.choices[0].message.content || "").trim();
          resolve(text || null);
        } catch (e) {
          resolve(null);
        }
      },
      fail() {
        resolve(null);
      }
    });
  });
}

// 注入系统提示词的记忆块：画像 + 带记录时间的记忆 + 过去账本（v1.18.0 她记得变：
// 过时的旧事实压缩注入，只当旧账不当现状——他问「以前说过什么」她有底可答）
// v1.183.0 条目级预算装填：active 记忆按记录时间从新到旧逐条装入 token 上限，装
// 不下的条目跳过（贪心装填）——超限时丢的是没挤进预算的旧条目，而不是整个记忆块
//（v1.182.0 块级放弃的退化路径是她当场失忆，这里堵住）。画像固定保留；过去账本
// 整组让位（PAST_INJECT 上限已小，剩余预算装不下就不讲旧账）。条目带日期，从新到
// 旧的顺序不影响模型理解时间线。
function memoryBlock(list, profile, pastList, tokenCap, spot, now) {
  const cap = Number.isFinite(tokenCap) && tokenCap > 0 ? tokenCap : MEM_TOKEN_CAP;
  const now0 = now || Date.now();
  let s = "";
  if (profile) {
    s += "\n\n你长期相处后了解到的他（画像，自然运用，别复述）：\n" + profile;
  }
  const fmt = (ts) => {
    const d = new Date(ts);
    return d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0");
  };
  const memHead = "\n\n你们之间积累的长期记忆（括号是记录时间，久远的事当作过去来对待，自然运用、别逐条复述）：\n";
  // 空间召回（v1.310.0，情境依赖记忆/encoding specificity）：她此刻在哪，就在哪形成
  // 的记忆优先装填（mem0 spatial metadata 加权同构）——带 spot 的条目排到预算竞争
  // 最前，无 spot 的旧条目不受影响；每行仍带 (YYYY-MM) 日期，时间线不乱。
  const inSpot = (m) => (spot && m.spot === spot ? 1 : 0);
  // 前瞻召回（v1.311.0，iCal TRIGGER 同构）：他说的将来到日子了——when 窗口未过期
  // 且两天内要到的条目排最前（到了该惦记的时候）；已过期不当现状催（那是过去的事，
  // 走常规时间线），还太远的不提前占预算。
  const DAY = 86400000;
  const inDue = (m) => (m.when && (m.when.hi || 0) >= now0 && (m.when.lo || 0) <= now0 + 2 * DAY ? 1 : 0);
  const active = (list || [])
    .filter((m) => !isPast(m))
    .slice()
    .sort((a, b) => inDue(b) - inDue(a) || inSpot(b) - inSpot(a) || (b.ts || 0) - (a.ts || 0));
  let used = budget.estimateTokens(s) + budget.estimateTokens(memHead);
  const memLines = [];
  active.forEach((m) => {
    const line = "- (" + fmt(m.ts || Date.now()) + ") " + m.text;
    const t = budget.estimateTokens(line + "\n");
    if (used + t > cap) return; // 装不下跳过，继续试更旧的（贪心装填）
    used += t;
    memLines.push(line);
  });
  if (memLines.length) {
    s += memHead + memLines.join("\n");
  }
  const past = (pastList || []).filter(isPast).slice(-PAST_INJECT);
  if (past.length) {
    const pastBlock =
      "\n\n他以前的事（都已经过时了，别当作现状；他聊起以前、或者问你还记不记得时，可以用上这些旧账，自然带出别念条目）：\n" +
      past.map((m) => "- (" + fmt(m.until) + "为止) " + m.text).join("\n");
    if (budget.estimateTokens(s) + budget.estimateTokens(pastBlock) <= cap) {
      s += pastBlock;
    }
  }
  return s;
}

module.exports = {
  loadMemory,
  saveMemory,
  clearMemory,
  loadPast,
  savePast,
  applyOps,
  consolidate,
  parseOps,
  parseTidy,
  tidy,
  applyTidy,
  loadProfile,
  saveProfile,
  refreshProfile,
  memoryBlock,
  MEM_TOKEN_CAP,
  MEMORY_KEY,
  MAX_ITEMS,
  PAST_CAP,
  PAST_INJECT
};
