// 语音转写（v1.432.0，从 chat.js sendVoice 抽出供聊天页/通话页共用）：
// 录音文件 → SiliconFlow ASR（SenseVoiceSmall，与语义检索/她发语音共用 siliconKey）→ 文本。
// 没配 key/失败/非 200 一律 resolve("")，降级处理留在页面侧（聊天页 [语音] 占位、
// 通话页提示重说）——与 tts.synthesize 的静默降级同款口径。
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
          // 转写失败按空文案降级
        }
        resolve(text);
      },
      fail: () => resolve("")
    });
  });
}

module.exports = { transcribe };
