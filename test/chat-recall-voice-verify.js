// 撤回语音条音频收链程序化验证（v1.556.0 配套）：recallMsg 补守卫后——撤回播放中的语音条
// audio.stop 被调+三态清零、撤回暂停中的同款、撤回非播放条不碰音频（静默）。
// audio/recallMsg 打桩防真播真落账；showActionSheet 走 onVoiceRate 分发（撤回 pick 直连 recallMsg）。
// 前置：IDE 已开、自动化端口 9420。运行：node test/chat-recall-voice-verify.js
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
      // 打桩：audio.stop 计数（防真播）；recallMsg 真跑（守卫是本次验证对象），
      // 末尾 saveHistory/savePin/showToast 打桩防真落账
      const cap = { stops: 0 };
      pg.audio = { stop: function () { cap.stops++; } };
      const ev = (id) => ({ currentTarget: { dataset: { id: id } } });
      const userVoice = (id, ts) => ({ id: id, role: "user", content: "给你发了条语音", voicePath: "a.mp3", voiceSec: 3, played: true, ts: ts });
      // ① 撤回播放中的语音条：audio.stop 被调 + playingVoice/pausedVoice/voiceProg 清零 + 灰字
      const m1 = userVoice("rv1", Date.now());
      pg.setMessages([m1]);
      pg.setData({ playingVoice: "rv1", pausedVoice: "", voiceProg: 42 });
      pg.recallMsg(m1);
      r.a = cap.stops === 1 && pg.data.playingVoice === "" && pg.data.pausedVoice === "" && pg.data.voiceProg === 0 && m1.recalled === true && m1.voicePath === "";
      // ② 撤回暂停中的语音条：同款收链（voiceProg 保留态被清）
      const m2 = userVoice("rv2", Date.now());
      pg.setMessages([m2]);
      pg.setData({ playingVoice: "", pausedVoice: "rv2", voiceProg: 35 });
      pg.recallMsg(m2);
      r.b = cap.stops === 2 && pg.data.playingVoice === "" && pg.data.pausedVoice === "" && pg.data.voiceProg === 0;
      // ③ 撤回非播放中的语音条：守卫不进，audio.stop 零调用（静默态不受影响）
      const m3 = userVoice("rv3", Date.now());
      pg.setMessages([m3]);
      pg.setData({ playingVoice: "", pausedVoice: "", voiceProg: 0 });
      pg.recallMsg(m3);
      r.c = cap.stops === 2 && m3.recalled === true;
      // ④ 守卫在窗后不触发（撤回入口本身被 2 分钟窗拦住，recallMsg 直接 return）
      const m4 = userVoice("rv4", Date.now() - 5 * 60 * 1000);
      pg.setMessages([m4]);
      pg.setData({ playingVoice: "rv4", pausedVoice: "", voiceProg: 10 });
      pg.recallMsg(m4);
      r.d = cap.stops === 2 && m4.recalled !== true && pg.data.playingVoice === "rv4";
      // 还原
      pg.setData({ playingVoice: "", pausedVoice: "", voiceProg: 0 });
      return JSON.stringify(r);
    });
    console.log("RECALL_VOICE_VERIFY " + out);
  } finally {
    if (mp && mp.disconnect) await mp.disconnect();
  }
}

main().catch((e) => {
  console.error("RECALL_VOICE_VERIFY_FAIL", e && e.message);
  process.exit(1);
});
