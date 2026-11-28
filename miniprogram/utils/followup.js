"use strict";
const storage = require("../platform/storage");

// 他在忙的事（v1.5.3 起，Mirrai openLoops 机制）：他随口提到的事（明天面试/最近在加班/感冒了）
// 记下来，过一阵自然问一句「后来怎么样了」。铁律：一次只提一件、提完冷却三天、
// 超过两周没接上就不翻旧账——跟进是惦记，不是查岗。
// v1.23.0 关心回访闭环（Mirrai openLoops 的 closed 字段精神）：账本之前只进不出——
// 他说「面试过了」只会把旧账刷新成活跃（dup 分支），下次照样回问=查岗穿帮。现在
// 命中闭环词且带着旧账关键词（词面通道）或落进同族收尾配对（语义通道）的句子不再
// 入账，反而把旧账划掉。调研锚定：Mirrai openLoops 同时收「他说的」和「她承诺的」
// 两类未决事且用 closed 闭环；GA/ai-town 靠对话摘要检索浮出（无未决态结构，不学）；
// MaiBot interest 是回复意愿衰减与回访无关；mem0 linked_memory_ids 佐证结果事件挂回
// 旧条目。没闭环上的账 DROP_AFTER 两周兜底自然放下。
// 存储形状：[{ text: 他说的那句话(≤20字,无数字), at: 他说的时间, asked: 上次问的时间(0=没问过),
//   k: [关键词锚(闭环匹配用)] }]

const KEY = "aigf_followups";
const MAX_KEEP = 6;
const FIRST_AFTER = 8 * 3600 * 1000; // 说了至少 8 小时后才会问
const AGAIN_AFTER = 3 * 24 * 3600 * 1000; // 问过一次后，三天内不重复
const DROP_AFTER = 14 * 24 * 3600 * 1000; // 两周没接上就放下

// 值得惦记的事（v1.23.0 四类信号）：里程碑词 + 将来时 + 持续时 + 未决态（生病/疼/
// 等结果/家里坏了这类「不是将来时但也没完」的事——Mirrai openLoops 收他生活里的
// 悬置态，我们同理）。只认带「我」的分句（我妈/我们组也算他的事）。RE_STATE 命中
// 要求分句 ≥4 字：单字信号（疼/病）太易误伤（「心疼你」不是他的事）。
const MILESTONE = "感冒|发烧|生病|住院|手术|体检|搬家|出差|加班|面试|考试|答辩|提车|体检报告";
const STATE = "病了|不舒服|难受|牙疼|胃疼|头疼|腰疼|喉咙疼|疼得|咳嗽|咳得|发炎|过敏|崴了|扭了|烫伤|划伤|住院中|输了|打点滴|丢了|找不到|坏了|堵了|漏了|爆了|跳闸|停水|停电|等结果|等通知|等消息|刚投|刚提交|刚考完|刚面完|刚答辩|刚体检|刚办完|初审|复审|审核中|审批中|排队中|待定|卡在";
const RE_FUTURE = /(明天|后天|大后天|下周|下个月|周[一二三四五六日天]|[一二三四五六日天]号)/;
const RE_ONGOING = /(最近|这阵子|在准备|在弄|在忙)/;
const RE_STATE = new RegExp("(" + STATE + ")");
// 闭环词表（v1.23.0）：他说出「这事有个结果」的句子不再入账，反而划同账旧条——
// 闭环判定有词面/语义两条通道（见 closesEntry），词表本身只做入口闸。
const RE_CLOSED = /(好了|好多了|好点|没事了|痊愈|退烧|消肿|出院|不疼了|不咳了|不痒了|修好|找到了|找回来|结果出来了|出了结果|出了成绩|上岸|录取了|录用了|办好了|办成了|搞定了|弄完了|忙完了|解决了|拿到了|黄了|取消了|接上了|来电了|来水了|过了)/;
// 关键词锚：记事时把里程碑/未决态/主题词一并存进条目（k），闭环句带着同一个词才划账
// ——「面试过了」闭环「下周面试」，「这游戏我打过了」词对不上就不动账。
const RE_KEYWORDS = new RegExp("(" + MILESTONE + "|" + STATE + "|结果|通知|签证|offer|手机|钥匙|钱包)", "g");
// 同族收尾配对（语义通道）：字面对不上但同账的收尾（病了→好了/丢了→找到了/坏了→修好了）。
// 配对只对同族旧账生效，不跨族误伤；词面通道命中时不走这里。
const RE_WELL_CLOSE = /(好了|好多了|好点|没事了|痊愈|退烧|消肿|出院)/;
const RE_FOUND_CLOSE = /(找到了|找回来)/;
const RE_FIX_CLOSE = /(修好|来水了|来电了|解决了)/;
const WELLNESS = "病了|不舒服|难受|咳嗽|咳得|发炎|过敏|崴了|扭了|烫伤|划伤|输了|打点滴|住院中|疼得|牙疼|胃疼|头疼|腰疼|喉咙疼|感冒|发烧|生病|手术|住院";
const LOST = "丢了|找不到";
const BROKEN = "坏了|堵了|漏了|爆了|跳闸|停水|停电";

function kw(c) {
  const m = String(c).match(RE_KEYWORDS);
  return m ? m : [];
}

function load() {
  try {
    const v = storage.get(KEY);
    return Array.isArray(v) ? v : [];
  } catch (e) {
    return [];
  }
}

function save(list) {
  try {
    storage.set(KEY, list);
  } catch (e) {}
}

// 提取一句值得记的话：分句里带「我」且命中四类信号之一；太长/带数字/纯应答不要。
// 未决态要 ≥4 字：单字/双字信号（疼/病了）单独成句太易误伤，宁可漏不可错（穿帮铁律）。
function pickClause(clause) {
  const c = String(clause || "").trim();
  if (!c || c.length > 20 || c.length < 3) return "";
  if (/\d/.test(c)) return ""; // prompt 卫生：注入文本不带数字
  if (!/我|俺/.test(c)) return "";
  if (RE_FUTURE.test(c)) return c;
  if (RE_ONGOING.test(c)) return c;
  if (RE_STATE.test(c)) return c.length >= 4 ? c : "";
  if (new RegExp("(" + MILESTONE + ")").test(c)) return c;
  return "";
}

// 闭环判定（v1.23.0）：闭环句要么带着旧账的关键词（词面通道），要么是同族通用收尾
// （语义通道——「我病了」↔「我好了」字面对不上但同账）。闭环扫描发生在 pickClause
// 之前，不要求带「我」：他说「水管修好了」同样该划账。
function closesEntry(entry, clause) {
  const ks = entry.k || [];
  if (ks.some((w) => clause.indexOf(w) >= 0)) return true;
  const inFamily = (fam) => ks.some((w) => new RegExp("(" + fam + ")").test(w));
  if (RE_WELL_CLOSE.test(clause) && inFamily(WELLNESS)) return true;
  if (RE_FOUND_CLOSE.test(clause) && inFamily(LOST)) return true;
  if (RE_FIX_CLOSE.test(clause) && inFamily(BROKEN)) return true;
  return false;
}

// 他发来一段话：闭环句划旧账、其余抽出 0~N 句记入账本（去重按全文，容量上限丢最旧）。
// 返回本次新记了几句（闭环划账不计入）。闭环条目随 prune 直接出账，不落盘。
function fromText(text, now) {
  const now0 = now || Date.now();
  if (!text) return 0;
  const list = load();
  const clauses = String(text).split(/[，。！？；;,\n]+/);
  let added = 0;
  let closedN = 0;
  for (let i = 0; i < clauses.length; i++) {
    const raw = String(clauses[i] || "").trim();
    if (!raw) continue;
    if (RE_CLOSED.test(raw)) {
      // 闭环优先：命中闭环词且跟旧账对得上 → 划账；闭环句一律不入账
      for (let j = 0; j < list.length; j++) {
        if (!list[j].closed && closesEntry(list[j], raw)) {
          list[j].closed = now0;
          closedN++;
        }
      }
      continue;
    }
    const t = pickClause(raw);
    if (!t) continue;
    const dup = list.find((x) => x.text === t && !x.closed);
    if (dup) {
      dup.at = now0; // 他又提起同一件事 → 记账时间刷新，不算新句
      continue;
    }
    list.push({ text: t, at: now0, asked: 0, k: kw(raw) });
    added++;
  }
  const kept = prune(list, now0); // 闭环条目直接出账
  if (!added && !closedN && !list.some((x) => clauses.indexOf(x.text) >= 0)) {
    // 没新句没划账也没刷新：只做容量/时效清理，能少写一次就少写
    if (kept.length !== list.length) save(kept);
    return 0;
  }
  kept.sort((a, b) => b.at - a.at);
  save(kept.slice(0, MAX_KEEP));
  return added;
}

function prune(list, now) {
  const now0 = now || Date.now();
  return (list || []).filter((x) => x && x.text && !x.closed && (x.asked === 0 || now0 - x.asked < DROP_AFTER));
}

// 该不该这轮问：没问过的要等 8 小时；问过的要隔 3 天；都没有就静默。
// 命中即标记 asked（注入时机=可能开口的时机，宁可少问不追问）。
function due(list, now) {
  const now0 = now || Date.now();
  const ls = prune(list || load(), now0);
  let best = null;
  for (let i = 0; i < ls.length; i++) {
    const x = ls[i];
    if (x.asked === 0) {
      if (now0 - x.at < FIRST_AFTER || now0 - x.at > DROP_AFTER) continue; // 太新不提，太旧放下
    } else {
      if (now0 - x.asked < AGAIN_AFTER) continue;
      if (now0 - x.at > DROP_AFTER) continue;
    }
    if (!best || x.at > best.at) best = x;
  }
  return best;
}

// 注入块：命中就返回一句自然跟进的指令并落 asked；没到期返回空串。buildPayload 每轮调用。
function block(now) {
  const now0 = now || Date.now();
  const list = load();
  const x = due(list, now0);
  if (!x) return "";
  x.asked = now0;
  save(list);
  return (
    "\n\n【他在忙的事】他之前跟你说过「" + x.text + "」。这轮聊得自然就顺口问一句后来怎么样了；" +
    "只这一轮提，别每次都问，也别追问细节。"
  );
}

module.exports = {
  KEY: KEY,
  FIRST_AFTER: FIRST_AFTER,
  AGAIN_AFTER: AGAIN_AFTER,
  RE_STATE: RE_STATE,
  RE_CLOSED: RE_CLOSED,
  pickClause: pickClause,
  kw: kw,
  closesEntry: closesEntry,
  fromText: fromText,
  load: load,
  prune: prune,
  due: due,
  block: block
};
