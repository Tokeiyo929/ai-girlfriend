const http = require("../platform/http");
// 她的语音（v1.207.0，SillyTavern TTS 扩展同构 + 微信语音气泡同构）：
// 回复文字 → SiliconFlow TTS（CosyVoice2，固定女声）→ mp3 二进制 ArrayBuffer，
// 聊天页拿去落文件挂气泡 chip。独立请求失败即 resolve(null)，页面侧静默降级纯文字，
// 与语义检索/语音转写共用 siliconKey。
function synthesize(text, key) {
  return new Promise((resolve) => {
    http.request({
      url: "https://api.siliconflow.cn/v1/audio/speech",
      method: "POST",
      timeout: 30000,
      responseType: "arraybuffer",
      header: { Authorization: "Bearer " + key, "Content-Type": "application/json" },
      data: {
        model: "FunAudioLLM/CosyVoice2-0.5B",
        input: text,
        voice: "FunAudioLLM/CosyVoice2-0.5B:bella",
        response_format: "mp3"
      },
      success: (res) => {
        // 非 200 时 body 是错误 JSON，统一按失败处理（页面侧静默降级）
        if (res.statusCode === 200 && res.data && res.data.byteLength > 0) resolve(res.data);
        else resolve(null);
      },
      fail: () => resolve(null)
    });
  });
}

module.exports = { synthesize };
