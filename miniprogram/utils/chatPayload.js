const { label } = require("./timeGroup");

// 时间前缀（v1.306.0）：载荷窗口里的消息不带时间戳发给模型，昨晚对话里的「凌晨两点」
// 会被她当成现在（真机反馈：早上九点她还以为在凌晨）——对齐聊天页时间条规则（间隔
// >5 分钟插新时间条、措辞同 timeGroup.label），给每「 burst 」首条消息挂〔时间〕前缀，
// 她自己的旧回复也一并标注，旧时间话就显成了过去。旧记录无 ts 不挂前缀。
function timePrefix(prevTs, ts, nowTs) {
  if (!ts) return "";
  if (prevTs === null || ts - prevTs > 5 * 60 * 1000) {
    return "〔" + label(ts, nowTs || Date.now()) + "〕";
  }
  return "";
}

function imageDataUrl(value, fallbackMime) {
  if (value && typeof value === "object" && value.base64) return "data:" + (value.mime || fallbackMime || "image/jpeg") + ";base64," + value.base64;
  if (typeof value === "string" && value.indexOf("data:image/") === 0) return value;
  if (typeof value === "string" && value) return "data:image/jpeg;base64," + value;
  return "";
}

// 构建发给 LLM 的消息数组（纯函数，Node 可测）。
// 带图消息 → OpenAI vision content 数组：只带最近 photoQuota 张（从最新往旧数），
// 超额/读取失败降级文本占位；所有消息严格按时间顺序输出。
// 系统事件行（role:"pat" 拍一拍等）不进 LLM 消息数组——空 assistant 消息会被
// API 拒，其反应走 sysExtra 注入（v1.8.1）。
// nowTs：可选钉死当前时间（smoke 测试用），线上默认现取。
async function buildApiMessages(recent, readBase64, photoQuota, nowTs) {
  let quota = typeof photoQuota === "number" ? photoQuota : 3;
  // 倒序标记配额内的照片索引（最新的图优先带图）
  const withPhoto = new Set();
  for (let i = recent.length - 1; i >= 0; i -= 1) {
    if (recent[i].imgPath && recent[i].role === "user" && quota > 0) {
      withPhoto.add(i);
      quota -= 1;
    }
  }
  // 正序构建，天然保持时间顺序
  const out = [];
  const fills = [];
  let prevTs = null; // 时间前缀：窗口内上一条（进模型的）消息的时间戳
  for (let i = 0; i < recent.length; i += 1) {
    const m = recent[i];
    if (m.role !== "user" && m.role !== "ai") continue;
    const tprefix = timePrefix(prevTs, m.ts || 0, nowTs);
    prevTs = m.ts || prevTs;
    if (withPhoto.has(i)) {
      const holder = { role: "user", content: "" };
      out.push(holder);
      fills.push(
        Promise.resolve()
          .then(() => (readBase64 ? readBase64(m.imgPath) : ""))
          .catch(() => "")
          .then((photo) => {
            const dataUrl = imageDataUrl(photo, m.imageMime);
            holder.content = dataUrl
              ? [
                  { type: "text", text: tprefix + (m.content || "（发了一张照片给你看）") },
                  { type: "image_url", image_url: { url: dataUrl, detail: "original" } }
                ]
              : (tprefix + (m.content || "（发了一张照片，但没加载出来）"));
          })
      );
    } else {
      // 贴表情（v1.225.0，微信贴表情同构）：气泡角回执表情拼进上下文让她「看得见」——
      // 他贴在自己的消息上=附带情绪，贴在她的回复上=对她那句话的回应，两侧文案区分
      let text = tprefix + (m.imgPath ? (m.content || "[照片]") : m.content);
      // 心意红包（v1.232.0）：她领取后把领取态拼进上下文——下一轮她「知道」红包收了；
      // 发出当轮 state 还是 sent 不注入（[红包] 文字本身已触发回应）
      if (m.red && m.red.state === "got") {
        text = text + "〔她已领取了这个红包〕";
      }
      // 语音（v1.424.0，微信语音条同构）：带转写的标明「她听到了」——否则她把转写当
      // 打字，不知道刚才是语音；没转出来的（ASR 失败/没配 key）留 [语音] 占位并注明
      // 听不到+自然接话——裸「[语音]」配 persona 的「讨厌语音方阵」曾让她每次都说
      // 没功夫听（真机反馈：发语音她从来不听）。她自己的 TTS 语音（role ai）不标，
      // 转写就是她的回复原文她自然知道。
      if (m.role === "user" && m.voicePath) {
        text = m.content && m.content !== "[语音]"
          ? text + "〔这条是他发的语音，你点开听到了〕"
          : text + "（他发来一条语音，你没转出文字听不到内容——自然接话，别每次都说没空听）";
      }
      // 转账卡（v1.424.0，红包领取态注入同构）：v1.417.0 起转账靠裸「[转账] ¥xx」文字层
      // 进上下文——模型不知道这是转账、更不知道收没收（真机反馈：转账后发消息她完全不
      // 接）。按卡状态把「谁转的/收没收」说破她才能接话；收钱延时回调只改卡不触发请求，
      // 下一轮的标注就是她对这笔钱的全部记忆。方向：m.transfer=他转给她，m.pay=她转给他。
      const card = m.transfer || m.pay;
      if (card) {
        const amt = Number(card.amount).toFixed(2);
        const dir = m.transfer ? "他给你转了 " + amt + " 元" : "你转给他 " + amt + " 元";
        const tails = {
          got: m.transfer ? "，你已收下〕" : "，他已收下〕",
          sent: m.transfer ? "，你还没点收〕" : "，他还没点收〕",
          expired: m.transfer ? "，你 24 小时没收，已退回他〕" : "，他 24 小时没收，已退回你〕",
          returned: "，他退还了〕"
        };
        text = text + "〔" + dir + (tails[card.state] || "〕");
      }
      if (m.reaction) {
        text = m.role === "user"
          ? text + "〔他在这条消息上贴了个表情 " + m.reaction + "〕"
          : text + "〔他在你这条回复上贴了个表情 " + m.reaction + "〕";
      }
      out.push({
        role: m.role === "user" ? "user" : "assistant",
        content: text
      });
    }
  }
  await Promise.all(fills);
  return out;
}

module.exports = { buildApiMessages, timePrefix, imageDataUrl };
