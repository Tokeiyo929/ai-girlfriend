// LLM 对话请求（OpenAI 兼容 /chat/completions）。
// 主路：enableChunked SSE 流式输出（打字机效果）；不支持分块或首段到达前请求失败时回退整段请求。
// v1.423.0 拼装上云：主聊天发原料 {ingredients:{core,softs,messages}} + sysBudget 到
// bridge /chatv2，服务端拼出 system 再转发上游；小口（翻译/照片描述/记忆提炼/精评/日程
// 刷新）仍打 settings.apiBase（/chat 纯转发，客户端拼好的完整 messages 原样送）。

const { createUtf8Decoder } = require("./utf8");
const http = require("../platform/http");

function chatStream(opts) {
  const { settings, ingredients, onDelta, onFinish, onError, onThink } = opts;

  let finished = false;      // 已走完成功/失败收尾
  let gotAny = false;        // 是否已收到过流式增量（决定能否回退）
  let usingFallback = false;
  let fullText = "";
  let fullThink = "";        // 深度思考流（v1.246.0）：reasoner 的 reasoning_content 增量，独立于 content
  let task = null;
  let fallbackTask = null;

  // 流式死链看门狗（v1.583.0，开源 SSE 客户端 idle-timeout 同构）：微信小程序后台约 5s
  // 杀 socket，回来后请求 success/fail 双双不回调；桥/上游断流不发 FIN——流静默悬挂，
  // 气泡永卡「对方正在输入…」、发送被门挡死整页砖死。每收到一块增量踢一次，静默超时即
  // 判死链收尾：主路没收到过增量走整段兜底重发（fallbackWhole 既有口径）、收到过保留已
  // 生成部分落失败气泡（聊天页点按重发收尾）；兜底段同样可能被后台杀，phase-aware 双段
  // 都盖。watchdogMs 可注入（smoke 用 25ms 实测），生产默认 90s——reasoner 思考流增量
  // 连续，健康流块间隔远小于此
  let watchdog = null;
  const WATCHDOG_MS = opts.watchdogMs > 0 ? opts.watchdogMs : 90000;
  function clearWatchdog() {
    if (watchdog) {
      clearTimeout(watchdog);
      watchdog = null;
    }
  }
  function kickWatchdog() {
    clearWatchdog();
    watchdog = setTimeout(() => {
      watchdog = null;
      if (finished) return;
      if (usingFallback) {
        const fb = fallbackTask;
        if (fb && fb.abort) {
          try { fb.abort(); } catch (e) { /* 已断 */ }
        }
        finishError("流式超时");
        return;
      }
      if (task && task.abort) {
        try { task.abort(); } catch (e) { /* 已断 */ }
      }
      failTo("流式超时");
    }, WATCHDOG_MS);
  }

  // 深度思考开关（v1.246.0）：settings.think 为真切 deepseek-reasoner——reasoning_content
  // 先于 content 到达，思考文本经 onThink 透出与回复流并行；非 reasoner 模型无该字段零影响
  const model = settings.think ? "deepseek-reasoner" : settings.model;

  // 原料包（v1.423.0）：ingredients = buildPayload 产的 {core,softs,messages}，sysBudget
  // 缺省时服务端默认 16K。流式/整段兜底两个请求口共用同一份。
  const chatData = (stream) => ({
    model,
    stream,
    temperature: settings.temperature,
    effort: settings.effort,
    sysBudget: settings.sysBudget,
    ingredients
  });

  function done() {
    if (finished) return;
    clearWatchdog();
    finished = true;
    onFinish(fullText);
  }

  function finishError(reason) {
    if (finished) return;
    clearWatchdog();
    finished = true;
    onError(reason, fullText);
  }

  function failTo(reason) {
    if (finished || usingFallback) return;
    clearWatchdog();
    if (!gotAny) {
      try {
        fallbackWhole(reason);
      } catch (e) {
        finishError((e && e.message) || reason);
      }
      return;
    }
    finishError(reason);
  }

  // 整段请求兜底：某些环境不支持 enableChunked 时也能聊
  function fallbackWhole(reason) {
    usingFallback = true;
    kickWatchdog(); // 兜底段同样会被后台杀/静默断（watchdog handler 的 usingFallback 分支收尾）
    fallbackTask = http.request({
      url: settings.chatV2,
      method: "POST",
      // 深度思考放宽超时（v1.247.0）：reasoner CoT 可能超 2 分钟，think 模式给 5 分钟
      timeout: settings.think ? 300000 : 120000,
      header: {
        "content-type": "application/json",
        "X-Pin": settings.bridgePin || ""
      },
      data: chatData(false),
      success(res) {
        if (finished) return;
        const body = res && res.data;
        const msg0 = body && body.choices && body.choices[0] && body.choices[0].message;
        const text = msg0 && msg0.content;
        // 整段兜底也透出思考（v1.246.0）：reasoner 整段响应 reasoning_content 一次性给
        if (onThink && msg0 && typeof msg0.reasoning_content === "string" && msg0.reasoning_content) {
          fullThink = msg0.reasoning_content;
          onThink(fullThink, fullThink);
        }
        if (typeof text === "string" && text) {
          fullText = text;
          onDelta(text, fullText);
          done();
        } else {
          finishError(`响应异常(${(res && res.statusCode) || "?"})`);
        }
      },
      fail(err) {
        finishError((err && err.errMsg) || reason || "网络请求失败");
      }
    });
  }

  const decodeChunk = createUtf8Decoder();
  let lineBuf = "";

  function handleChunk(chunk) {
    if (finished || usingFallback) return;
    kickWatchdog(); // 心跳/增量都算活着（后台杀回不来时这里不再被踢）
    const text = typeof chunk === "string" ? chunk : decodeChunk(chunk);
    lineBuf += text;
    const lines = lineBuf.split("\n");
    lineBuf = lines.pop() || ""; // 最后一段可能是半行，留到下一块
    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i].replace(/\r$/, "");
      if (!line || line[0] === ":") continue;
      if (line.indexOf("data:") !== 0) continue;
      const payload = line.slice(5).trim();
      if (!payload) continue;
      if (payload === "[DONE]") {
        done();
        return;
      }
      try {
        const json = JSON.parse(payload);
        const choice = json.choices && json.choices[0];
        const delta = choice && (choice.delta || choice.message);
        const piece = delta && delta.content;
        const thinkPiece = delta && delta.reasoning_content;
        if (typeof thinkPiece === "string" && thinkPiece && onThink) {
          fullThink += thinkPiece;
          onThink(thinkPiece, fullThink);
        }
        if (typeof piece === "string" && piece) {
          gotAny = true;
          fullText += piece;
          onDelta(piece, fullText);
        }
      } catch (e) {
        // 半包 JSON 留给后续 chunk 拼接（理论上 split 已按行切，忽略即可）
      }
    }
  }

  try {
    task = http.request({
      url: settings.chatV2,
      method: "POST",
      enableChunked: true,
      // 深度思考放宽超时（v1.247.0）：reasoner CoT 可能超 2 分钟，think 模式给 5 分钟
      timeout: settings.think ? 300000 : 120000,
      header: {
        "content-type": "application/json",
        "X-Pin": settings.bridgePin || ""
      },
      data: chatData(true),
      success() {
        // 流正常结束（或 [DONE] 后）也会走 success
        if (!usingFallback) done();
      },
      fail(err) {
        failTo((err && err.errMsg) || "网络请求失败");
      }
    });
    kickWatchdog(); // 首块到达前请求也可能死（后台切换/桥断连），起手即盖
    if (task && task.onChunkReceived) {
      task.onChunkReceived((res) => handleChunk(res && res.data));
    } else {
      // 老基础库不支持分块：等 success 拿不到内容，直接走整段兜底
      failTo("当前基础库不支持流式输出");
      if (task && task.abort) task.abort();
    }
  } catch (e) {
    failTo(String(e && e.message ? e.message : e));
  }

  return {
    abort() {
      if (finished) return;
      clearWatchdog();
      if (gotAny) done(); // 停止时保留已生成的部分
      else finishError("已取消");
      const active = usingFallback ? fallbackTask : task;
      if (active && active.abort) {
        try { active.abort(); } catch (e) { /* 已结束 */ }
      }
    }
  };
}

// 一句话描述照片（vision 调用，用于把照片沉成文字进记忆）；失败返回 null
function describePhoto(settings, photo) {
  return new Promise((resolve) => {
    const base64 = photo && typeof photo === "object" ? photo.base64 : photo;
    const mime = photo && typeof photo === "object" ? (photo.mime || "image/jpeg") : "image/jpeg";
    http.request({
      url: settings.apiBase,
      method: "POST",
      timeout: 60000,
      header: {
        "content-type": "application/json",
        "X-Pin": settings.bridgePin || ""
      },
      data: {
        model: settings.model,
        stream: false,
        temperature: 0.2,
        messages: [
          {
            role: "user",
            content: [
              {
                type: "text",
                text: "用一句话（30字内）第三人称描述这张照片：他在哪、在做什么、画面里有什么值得注意的。只输出描述句，不要任何前缀。"
              },
              { type: "image_url", image_url: { url: "data:" + mime + ";base64," + base64, detail: "original" } }
            ]
          }
        ]
      },
      success(res) {
        try {
          const text = (res.data.choices[0].message.content || "").trim();
          resolve(text || null);
        } catch (e) {
          resolve(null);
        }
      },
      fail() {
        resolve(null);
      }
    });
  });
}

// 长按翻译（v1.199.0，微信长按→翻译同构）：把一段话译成简体中文的一次性调用，
// 失败返回 null 零打扰（与 describePhoto 同款容错）
function translateText(settings, text) {
  return new Promise((resolve) => {
    http.request({
      url: settings.apiBase,
      method: "POST",
      timeout: 60000,
      header: {
        "content-type": "application/json",
        "X-Pin": settings.bridgePin || ""
      },
      data: {
        model: settings.model,
        stream: false,
        temperature: 0.2,
        messages: [
          { role: "system", content: "你是翻译。把用户发来的内容翻译成简体中文，只输出译文本身，不要解释、不要引号、不要任何前缀。" },
          { role: "user", content: text }
        ]
      },
      success(res) {
        try {
          const out = (res.data.choices[0].message.content || "").trim();
          resolve(out || null);
        } catch (e) {
          resolve(null);
        }
      },
      fail() {
        resolve(null);
      }
    });
  });
}

// 长按图片提取文字（v1.445.0，微信长按图片→提取文字 同构）：识图模型逐字转录图内文字
//（截图/手写/路牌，保持换行不翻译）。返回值三态：null=失败（模型不支持识图/网络不通），
// ""=图里没有字，非空串=转录全文——调用方据此 toast 明示或开结果面板。temperature 0
//（转录要逐字精确，不是创作），其余请求形状与 describePhoto 同款容错。
function transcribeImage(settings, photo) {
  return new Promise((resolve) => {
    const base64 = photo && typeof photo === "object" ? photo.base64 : photo;
    const mime = photo && typeof photo === "object" ? (photo.mime || "image/jpeg") : "image/jpeg";
    http.request({
      url: settings.apiBase,
      method: "POST",
      timeout: 60000,
      header: {
        "content-type": "application/json",
        "X-Pin": settings.bridgePin || ""
      },
      data: {
        model: settings.model,
        stream: false,
        temperature: 0,
        messages: [
          {
            role: "user",
            content: [
              {
                type: "text",
                text: "逐字转录这张图片里的全部文字（含屏幕截图、手写、路牌、菜单），保持原有换行与段落，不要翻译、不要总结、不要加任何前缀或说明。图里没有任何文字时只输出四个字：无字。"
              },
              { type: "image_url", image_url: { url: "data:" + mime + ";base64," + base64, detail: "original" } }
            ]
          }
        ]
      },
      success(res) {
        try {
          const text = (res.data.choices[0].message.content || "").trim();
          if (!text) resolve(null);
          else if (/^无字[。.\s]*$/.test(text)) resolve("");
          else resolve(text);
        } catch (e) {
          resolve(null);
        }
      },
      fail() {
        resolve(null);
      }
    });
  });
}

module.exports = { chatStream, describePhoto, translateText, transcribeImage };
