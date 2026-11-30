"use strict";

// persona（v1.431.0 数字人架构收口）：原「她的世界」七万字虚构人物志（CORE 答问铁律/
// FAQ 接话手册/LORE 卷库/PROFILE 卡面/vecstore 语义召回/lorepack1/2 分包检索池）全部
// 退役——AI=档案主人本人，人生从数据库事实来（hisData.hisLoreBlock + articleBlock），
// 不再从代码里编「她是谁」。本文件只剩一枚纯函数：废话门控 isTrivial（嗯嗯哦哦这类
// 应酬话不值得为它发一次 LLM 路由），聊天检索/翻聊天记录链路还在用。

// 废话免检索：嗯嗯哦哦这类应酬话不值得为它发一次 LLM 路由（约 1~2s 延迟）
function isTrivial(t) {
  const s = String(t || "").replace(/[\s，。？！、~～嗯哦哦噢噢嗯呢吧哈嘿呀诶唉嗯嗯好的行哦嗯]/g, "");
  return s.length < 3;
}

module.exports = { isTrivial: isTrivial };
