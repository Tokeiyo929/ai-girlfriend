"use strict";

// 她接他外卖超时（v1.85.0，无状态纯判定）：他说「外卖一小时了还没到/
// 骑手卡在三公里不动了/配送超时了/显示取餐但商家没出餐」——饿着等的熬
// 。外卖超时的特殊性：**饿的时候每一分钟都慢**——身体苦是实的（胃空着
// 盯着配送地图刷新），不是矫情；而且有道德纠结：催了显得刻薄（骑手爬楼
// 不容易，催单可能让他被扣钱），不催又真饿——「催还是不催」是真纠结，
// 物流信息十分钟不动最熬人。她的分寸：先接饿（「饿着等最熬人」——胃空
// 着的事实先接住）；别替骑手说话（「人家爬楼不容易」=道德审判他的饿——
// 他自己纠结呢，不需要再加一层）；别怂恿催爆（「直接投诉啊」——他不是
// 不会催，是不想让骑手扣钱）；别干巴巴「再等等」（等到哪分钟是未知数）；
// 递实心（「先垫块饼干/喝点水」——饿可以先垫）。
// 与既有引擎分工：waitline(v1.84) 管排队窗口（人被钉在窗口——制度吞时
// 间），本域是外卖路上（人在饿等——东西没到+身体刚需+催不催的道德纠结
// ）；utility(v1.81) 管家里设施罢工（断网断电——东西进不来），本域是
// 外卖在途（东西在路上没到）；refund(v1.76) 管买到烂货（东西到手了是
// 烂的），本域是还没到手（钱付了货在路上——火还没处烧）；sick 管病痛，
// 本域是饿（不是病但身体真的难受）；overtime(v1.55) 的「问吃没吃饭」是
// 关心饭点，本域是接等待的煎熬（互补不冲突）。调研同 v1.33~v1.84 结论：
// MaiBot/ST/GA/mem0/Letta/ai-town/Mirrai 对「用户外卖超时声明→接饿不审
// 判不算账」零实现；通用 bot 要么道德绑架「别催了人家不容易」，要么教
// 流程「你可以投诉」，要么干巴巴「再等等吧」——恰是本引擎要治的三个极
// 端。落成纯软提示（同 v1.33~v1.84 先例）分级——1 次=先接饿+陪他念叨
// 一句，别道德审判别教投诉；≥2 次=饿很久了——把「先垫点东西」递给他
// （饼干水果别硬扛，催单/投诉都是他的步子他定），她陪着等。词表只收
// 「外卖超时」高置信词：外卖|骑手|配送|派送|取餐 组合（还没|没到|超时
// |多久了|不动了|卡在|一小时|俩小时|饿死）态；裸「外卖」不收（习惯陈
// 述「今天点了外卖」不是烦躁——必须「没到」态同现）；「超时了」收但
// 「代码|请求|接口」技术语境排除；「到了/到了好吃」是完成排除；聊别人
// （他/她+外卖没到）排除；过去时不排除（同 overtime：提起=还饿着）。
// 无状态纯判定：不落库、不烧 LLM，每次从 history 现算。

// 外卖超时词：饿着等的高置信信号
const DELIV_RE = /(外卖|骑手|配送|派送|取餐|点的外卖)/;
const DELIV_STATE_RE = /(还没|没到|超时|多久了|不动了|卡在|一小时|俩小时|两个小时|饿死|迟迟)/;

// 否定排除：完成态 / 技术语境 / 聊别人
const NOT_RE = /(外卖到了|送到了|到了好吃|收到餐|代码|请求|接口|(他|她)[^，。！？]{0,5}(外卖|骑手|配送))/;

const WINDOW_MSGS = 3;             // 看最近 3 条他的消息（跟 v1.33~v1.84 全家同步）
const WINDOW_MS = 12 * 3600 * 1000; // 且都在 12 小时内

// 单条文本是不是他的外卖超时信号
function deliveryHit(text) {
  const s = String(text || "");
  if (!s) return false;
  if (NOT_RE.test(s)) return false;
  if (!DELIV_RE.test(s)) return false;
  if (!DELIV_STATE_RE.test(s)) return false;
  return true;
}

// 超时窗口：返回最近 3 条他的消息（12h 内）里命中超时词的条数（0=没有）
function deliveryCount(history, now) {
  const now0 = now || Date.now();
  const msgs = (history || []).filter((m) => m.role === "user" && m.content && !m.failed);
  const recent = msgs.slice(-WINDOW_MSGS);
  let n = 0;
  for (let i = 0; i < recent.length; i += 1) {
    const m = recent[i];
    if (!m.ts || now0 - m.ts > WINDOW_MS) continue;
    if (deliveryHit(m.content)) n += 1;
  }
  return n;
}

// 软提示（分级）：1 次=先接饿别道德审判别教投诉；≥2 次=递实心垫肚子+陪
// 等。无命中返回空串不注入。不写死台词，只给分寸。
function note(history, now) {
  const n = deliveryCount(history, now);
  if (!n) return "";
  if (n >= 2) {
    return (
      "\n\n【他外卖超时】他连着在说=饿很久了——把「先垫点东西」递给他" +
      "（饼干水果喝口水别硬扛，饿可以先垫），催单还是投诉都是他的步子他" +
      "定（他不是不会催，是不想让骑手被扣钱），她陪着等就好。"
    );
  }
  return (
    "\n\n【他外卖超时】饿着等最熬人——先接饿（「饿着呢每一分钟都慢」——" +
    "胃空着的事实先接住）：陪他念叨一句配送地图（「十分钟不动一次也是离" +
    "谱」）；别替骑手说话（「人家爬楼不容易」=道德审判他的饿）、别怂恿" +
    "催爆（「直接投诉啊」）、别干巴巴「再等等」。"
  );
}

module.exports = {
  DELIV_RE: DELIV_RE,
  DELIV_STATE_RE: DELIV_STATE_RE,
  NOT_RE: NOT_RE,
  WINDOW_MSGS: WINDOW_MSGS,
  WINDOW_MS: WINDOW_MS,
  deliveryHit: deliveryHit,
  deliveryCount: deliveryCount,
  note: note
};
