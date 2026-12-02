const http = require("../platform/http");
// 她的语音（v1.207.0，SillyTavern TTS 扩展同构 + 微信语音气泡同构）：
// 回复文字 → SiliconFlow TTS（CosyVoice2）→ mp3 二进制 ArrayBuffer，
// 聊天页拿去落文件挂气泡 chip。独立请求失败即 resolve(null)，页面侧静默降级纯文字，
// 与语义检索/语音转写共用 siliconKey。
// 音色（v1.526.0，SillyTavern TTS voice 选择同构）：bella 固定女声升级可选——SiliconFlow
// CosyVoice2 官方八个系统音色（女四男四，中文描述取官方文案），缺省 bella 零行为变化。
// 音色名写错上游 400 静默降级（她没声音了），所以清单只收官方文档核对过的这八个。
const VOICES = [
  { id: "anna", label: "沉稳女声" },
  { id: "bella", label: "激情女声" },
  { id: "claire", label: "温柔女声" },
  { id: "diana", label: "欢快女声" },
  { id: "alex", label: "沉稳男声" },
  { id: "benjamin", label: "低沉男声" },
  { id: "charles", label: "磁性男声" },
  { id: "david", label: "欢快男声" }
];
const DEFAULT_VOICE = "bella";
function synthesize(text, key, voice) {
  return new Promise((resolve) => {
    const v = VOICES.some((x) => x.id === voice) ? voice : DEFAULT_VOICE;
    http.request({
      url: "https://api.siliconflow.cn/v1/audio/speech",
      method: "POST",
      timeout: 30000,
      responseType: "arraybuffer",
      header: { Authorization: "Bearer " + key, "Content-Type": "application/json" },
      data: {
        model: "FunAudioLLM/CosyVoice2-0.5B",
        input: text,
        voice: "FunAudioLLM/CosyVoice2-0.5B:" + v,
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

module.exports = { synthesize, VOICES, DEFAULT_VOICE };
