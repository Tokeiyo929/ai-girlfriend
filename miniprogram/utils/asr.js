// 语音转写（v1.432.0，从 chat.js sendVoice 抽出供聊天页/通话页共用）：
// 录音文件 → SiliconFlow ASR（SenseVoiceSmall，与她发语音/TTS 共用 siliconKey；语义召回是
// hisData 本地检索不耗 key）→ 文本。
// v1.680.0 契约升级 resolve { text, status }（对齐 tts.synthesize 的 { buf, status }）：
// 200 成功带 text（可为空=音频里真没识别出话），非 200 { text: "", status: statusCode }，
// 网络失败 { text: "", status: 0 }。调用方按 status 分流：非 200 用 tts.whyText 点名真因
//（欠费 402/被拒 401/未授权 403/网络不通 0——与 TTS 同一把 key 同一真相阶梯），200 空文案
// 才是「没听清」，不再把账单问题谎报成听觉问题；降级决策（[语音] 占位照发/浮层留着重说）
// 仍留在页面侧。
function transcribe(tempPath, key) {
  return new Promise((resolve) => {
    wx.uploadFile({
      url: "https://api.siliconflow.cn/v1/audio/transcriptions",
      filePath: tempPath,
      name: "file",
      formData: { model: "FunAudioLLM/SenseVoiceSmall" },
      header: { Authorization: "Bearer " + key },
      timeout: 20000,
      success: (res) => {
        let text = "";
        try {
          text = (JSON.parse(res.data) || {}).text || "";
        } catch (e) {
          // 坏回包按空文案降级（status 仍透传）
        }
        resolve({ text: text, status: res.statusCode || 0 });
      },
      fail: () => resolve({ text: "", status: 0 })
    });
  });
}

module.exports = { transcribe };
