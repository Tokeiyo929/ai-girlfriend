// 语音条长按菜单补全程序化验证（v1.555.0 配套）：onVoiceRate 菜单序（转文字/倍速反项/听筒反项/
// 收藏/撤回·删除同槽）+ pick 分发四向（转文字→showTranscript、收藏/删除/撤回→对应 handler 被调，
// handler 打桩防真落账）。showActionSheet 打桩拦原生菜单零 UI 残留。
// 前置：IDE 已开、自动化端口 9420。运行：node test/chat-voice-menu-verify.js
"use strict";

const Connection = require("miniprogram-automator/out/Connection").default;
const MiniProgram = require("miniprogram-automator/out/MiniProgram").default;

async function main() {
  const conn = await Connection.create("ws://127.0.0.1:9420");
  const mp = new MiniProgram(conn);
  try {
    await mp.reLaunch("/pages/chat/chat");
    const page = await mp.currentPage();
    await page.waitFor(1500);
    const out = await mp.evaluate(function () {
      const pg = getCurrentPages()[getCurrentPages().length - 1];
      const r = {};
      // 打桩：拦原生 action sheet 抓 itemList；handler 打桩防真落账
      const cap = { sheet: [], calls: [] };
      const origSheet = wx.showActionSheet;
      wx.showActionSheet = function (o) { cap.sheet.push(o.itemList); cap.last = o; };
      pg.favoriteMsg = function () { cap.calls.push("favoriteMsg"); };
      pg.delUserMsg = function () { cap.calls.push("delUserMsg"); };
      pg.delReply = function () { cap.calls.push("delReply"); };
      pg.recallMsg = function () { cap.calls.push("recallMsg"); };
      const ev = (id) => ({ currentTarget: { dataset: { id: id } } });
      // ① 我侧语音（窗内）：转文字+倍速反项+听筒反项+收藏+撤回
      pg.setMessages([{ id: "vmenu1", role: "user", content: "给你发了条语音", voicePath: "a.mp3", voiceSec: 3, played: true, ts: Date.now() }]);
      pg.onVoiceRate(ev("vmenu1"));
      const a = cap.sheet[0];
      r.a = a.length === 5 && a[0] === "转文字" && a[3] === "收藏" && a[4] === "撤回" && (a[1] === "2倍速播放" || a[1] === "恢复正常速度") && (a[2] === "用听筒播放" || a[2] === "用扬声器播放");
      // ② 我侧语音（窗后 5 分钟）：尾项同槽换「删除」
      pg.setMessages([{ id: "vmenu2", role: "user", content: "给你发了条语音", voicePath: "a.mp3", voiceSec: 3, played: true, ts: Date.now() - 5 * 60 * 1000 }]);
      pg.onVoiceRate(ev("vmenu2"));
      r.b = cap.sheet[1][4] === "删除";
      // ③ 她侧语音：无撤回，尾项「删除」
      pg.setMessages([{ id: "vmenu3", role: "ai", content: "这句给你呀", voicePath: "b.mp3", voiceSec: 2, played: true, ts: Date.now() }]);
      pg.onVoiceRate(ev("vmenu3"));
      const c = cap.sheet[2];
      r.c = c.length === 5 && c[3] === "收藏" && c[4] === "删除" && c.indexOf("撤回") < 0;
      // ④ 占位 [语音]：转写降级不出转文字项，仍是五项（倍速/听筒/收藏/删除补位）
      pg.setMessages([{ id: "vmenu4", role: "user", content: "[语音]", voicePath: "c.mp3", voiceSec: 1, played: true, ts: Date.now() - 5 * 60 * 1000 }]);
      pg.onVoiceRate(ev("vmenu4"));
      const d = cap.sheet[3];
      r.d = d.length === 4 && d.indexOf("转文字") < 0 && d[2] === "收藏" && d[3] === "删除";
      // ⑤ 分发四向：转文字→showTranscript；收藏/删除/撤回→打桩 handler 被调
      pg.setMessages([{ id: "vmenu5", role: "user", content: "给你发了条语音", voicePath: "d.mp3", voiceSec: 3, played: true, ts: Date.now() }]);
      pg.onVoiceRate(ev("vmenu5"));
      cap.last.success({ tapIndex: 0 });
      r.e1 = pg.data.showTranscript === "vmenu5";
      pg.onHideTranscript();
      cap.last.success({ tapIndex: 3 }); // 收藏
      cap.last.success({ tapIndex: 4 }); // 撤回（窗内）
      r.e2 = cap.calls.indexOf("favoriteMsg") >= 0 && cap.calls.indexOf("recallMsg") >= 0 && cap.calls.indexOf("delUserMsg") < 0;
      pg.setMessages([{ id: "vmenu6", role: "user", content: "给你发了条语音", voicePath: "e.mp3", voiceSec: 3, played: true, ts: Date.now() - 5 * 60 * 1000 }]);
      pg.onVoiceRate(ev("vmenu6"));
      cap.last.success({ tapIndex: 4 }); // 删除（窗后）
      pg.setMessages([{ id: "vmenu7", role: "ai", content: "这句给你呀", voicePath: "f.mp3", voiceSec: 2, played: true, ts: Date.now() }]);
      pg.onVoiceRate(ev("vmenu7"));
      cap.last.success({ tapIndex: 4 }); // 她侧删除
      r.e3 = cap.calls.indexOf("delUserMsg") >= 0 && cap.calls.indexOf("delReply") >= 0;
      wx.showActionSheet = origSheet;
      return JSON.stringify(r);
    });
    console.log("VOICE_MENU_VERIFY " + out);
  } finally {
    if (mp && mp.disconnect) await mp.disconnect();
  }
}

main().catch((e) => {
  console.error("VOICE_MENU_VERIFY_FAIL", e && e.message);
  process.exit(1);
});
