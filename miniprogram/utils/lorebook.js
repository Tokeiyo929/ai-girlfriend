// 世界书（v1.250.0，SillyTavern Lorebook 同构）：关键词触发的设定注入——「关键词=内容」
// 每行一条，他这轮话里命中关键词就把对应内容注入上下文，没碰到不占字数。
// 个人自用裁剪：textarea 直接编辑（每行一条），不上网格编辑器；上限 30 条防膨胀。

const MAX_ENTRIES = 30;

// 解析「关键词=内容」文本（中英文等号都认），跳过空行、缺等号行与空关键词行，超上限截断
function parseLore(text) {
  const lines = String(text || "").split(/\r?\n/);
  const out = [];
  for (let i = 0; i < lines.length && out.length < MAX_ENTRIES; i += 1) {
    const line = lines[i].trim().replace(/＝/g, "="); // 全角等号归一（中文输入法常态）
    if (!line) continue;
    const eq = line.indexOf("=");
    if (eq <= 0) continue; // 无等号或等号打头（空关键词）都不收
    const k = line.slice(0, eq).trim();
    const v = line.slice(eq + 1).trim();
    if (!k || !v) continue;
    out.push({ k, v });
  }
  return out;
}

// 扫描文本命中（大小写不敏感包含），返回注入串；无命中返回空串（世界书的「触发」语义）
function pickLore(text, entries) {
  const t = String(text || "");
  if (!t) return "";
  const hits = [];
  for (let i = 0; i < entries.length; i += 1) {
    const k = entries[i].k.toLowerCase();
    if (t.toLowerCase().indexOf(k) >= 0 && hits.indexOf(entries[i].v) < 0) {
      hits.push(entries[i].v);
    }
  }
  return hits.length ? "〔他话里提到的相关设定：" + hits.join("；") + "〕" : "";
}

module.exports = { parseLore, pickLore, MAX_ENTRIES };
