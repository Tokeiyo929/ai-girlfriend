// 增量 UTF-8 解码器。
// SSE 分块（enableChunked）可能把多字节汉字切在两个 chunk 边界上，
// 必须把不完整的尾部字节留到下一块；iOS JavaScriptCore 没有 TextDecoder，自己实现。

function createUtf8Decoder() {
  let pending = [];

  function decodeText(bytes) {
    let out = "";
    let k = 0;
    while (k < bytes.length) {
      const b = bytes[k];
      let need;
      let cp;
      if (b < 0x80) { need = 1; cp = b; }
      else if (b >= 0xc0 && b < 0xe0) { need = 2; cp = b & 0x1f; }
      else if (b >= 0xe0 && b < 0xf0) { need = 3; cp = b & 0x0f; }
      else if (b >= 0xf0 && b < 0xf8) { need = 4; cp = b & 0x07; }
      else { k += 1; continue; } // 孤立的 continuation 字节，丢弃
      if (k + need > bytes.length) {
        pending = bytes.slice(k); // 尾部序列不完整，留待下块
        return out;
      }
      let ok = true;
      for (let j = 1; j < need; j += 1) {
        if ((bytes[k + j] & 0xc0) !== 0x80) { ok = false; break; }
      }
      if (!ok) { k += 1; continue; }
      for (let j = 1; j < need; j += 1) {
        cp = (cp << 6) | (bytes[k + j] & 0x3f);
      }
      if (cp < 0x10000) {
        out += String.fromCharCode(cp);
      } else {
        out += String.fromCharCode(0xd800 + ((cp - 0x10000) >> 10), 0xdc00 + ((cp - 0x10000) & 0x3ff));
      }
      k += need;
    }
    return out;
  }

  // chunk: ArrayBuffer → 本次新增的可读文本
  return function decode(chunk) {
    const incoming = new Uint8Array(chunk);
    const bytes = pending.length ? new Uint8Array(pending.length + incoming.length) : incoming;
    if (pending.length) {
      bytes.set(pending, 0);
      bytes.set(incoming, pending.length);
    }
    pending = [];
    return decodeText(bytes);
  };
}

module.exports = { createUtf8Decoder };
