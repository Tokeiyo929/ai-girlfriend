const http = require("../platform/http");
// 她的语音（v1.207.0，SillyTavern TTS 扩展同构 + 微信语音气泡同构）：
// 回复文字 → SiliconFlow TTS（CosyVoice2）→ mp3 二进制 ArrayBuffer，
// 聊天页拿去落文件挂气泡 chip。独立请求失败 resolve({ buf: null, status })——
// v1.679.0 起 status 上抛失败真因（401 key 被拒/402 余额不足/403 未授权/0 网络不通），
// 页面侧 whyText 点名，不再一把「未配置或网络不通」盖脸装无事；
// 与语音转写共用 siliconKey（语义召回是 hisData 本地检索不耗 key）。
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
// 失败原因文案（v1.679.0，诊断口家族收口）：与 v1.678 设置页语音探针六态同一真相阶梯。
// 此前页面侧一把「语音 key 未配置或网络不通」盖脸——本仓 key 欠费 402 时朗读/通话全说
// 「网络不通」，真根因被文案埋住。空 key 不用等 401 直接点明未配置（同 call.js 旧口径）。
function whyText(status, key) {
  if (!key || key.indexOf("可选") >= 0) return "语音 key 未配置";
  if (status === 401) return "语音 key 被拒";
  if (status === 402) return "语音 key 余额不足";
  if (status === 403) return "模型未授权";
  if (status === 0) return "网络不通";
  if (status) return "服务异常 · HTTP " + status;
  return "没合成出来";
}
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
        // 非 200 时 body 是错误 JSON，统一按失败处理；status 随失败上抛给 whyText 点名
        if (res.statusCode === 200 && res.data && res.data.byteLength > 0) resolve({ buf: res.data, status: 200 });
        else resolve({ buf: null, status: res.statusCode || 0 });
      },
      fail: () => resolve({ buf: null, status: 0 })
    });
  });
}

module.exports = { synthesize, VOICES, DEFAULT_VOICE, whyText };
