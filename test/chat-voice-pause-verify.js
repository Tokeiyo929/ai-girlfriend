// 语音暂停/续播程序化验证（v1.554.0 配套）：playVoiceOf 三态状态机（播放→暂停→续播→切条）
// + voiceProg 暂停保留/起播归零。音频 play/pause 打桩（假 src 不真播），只验 setData 态。
// 前置：IDE 已开、自动化端口 9420。运行：node test/chat-voice-pause-verify.js
"use strict";

const Connection = require("miniprogram-automator/out/Connection").default;
const MiniProgram = require("miniprogram-automator/out/MiniProgram").default;

async function main() {
  const conn = await Connection.create("ws://127.0.0.1:9420");
  const mp = new MiniProgram(conn);
  try {
    await mp.reLaunch("/pages/chat/chat");
    const page = await mp.currentPage();
    await page.waitFor(1200);
    // 先真调一次 playVoiceOf 让页面懒建 audio，随后打桩 play/pause（假 src 不真播不触发 onError）
    await mp.evaluate(function () {
      const pg = getCurrentPages()[getCurrentPages().length - 1];
      pg.playVoiceOf({ id: "vboot", voicePath: "boot.mp3", voiceSec: 1, played: true });
    });
    await page.waitFor(400);
    await mp.evaluate(function () {
      const pg = getCurrentPages()[getCurrentPages().length - 1];
      pg.audio.play = function () {};
      pg.audio.pause = function () {};
    });
    // 状态机：起播→暂停（进度保留）→续播→暂停态切新条（进度归零+旧暂停态收）
    const out = await mp.evaluate(function () {
      const pg = getCurrentPages()[getCurrentPages().length - 1];
      const m1 = { id: "vfake1", voicePath: "f1.mp3", voiceSec: 3, played: true };
      const m2 = { id: "vfake2", voicePath: "f2.mp3", voiceSec: 2, played: true };
      const r = {};
      pg.setData({ voiceProg: 37 }); // 模拟播放进行到 37%
      pg.playVoiceOf(m1); // 起播
      r.a = pg.data.playingVoice === "vfake1" && pg.data.pausedVoice === "" && pg.data.voiceProg === 0;
      pg.setData({ voiceProg: 42 }); // 播到 42%
      pg.playVoiceOf(m1); // 再点同条=暂停
      r.b = pg.data.pausedVoice === "vfake1" && pg.data.playingVoice === "" && pg.data.voiceProg === 42; // 进度保留
      pg.playVoiceOf(m1); // 暂停态再点=续播
      r.c = pg.data.playingVoice === "vfake1" && pg.data.pausedVoice === "" && pg.data.voiceProg === 42;
      pg.playVoiceOf(m2); // 暂停态切新条
      r.d = pg.data.playingVoice === "vfake2" && pg.data.pausedVoice === "" && pg.data.voiceProg === 0;
      return JSON.stringify(r);
    });
    await mp.screenshot({ path: "ci/output/uitest/chat-voice-pause.png" });
    console.log("VOICE_PAUSE_VERIFY " + out);
  } finally {
    if (mp && mp.disconnect) await mp.disconnect();
  }
}

main().catch((e) => {
  console.error("VOICE_PAUSE_VERIFY_FAIL", e && e.message);
  process.exit(1);
});
