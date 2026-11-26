// 世界书（v1.250.0，SillyTavern Lorebook 同构）：关键词触发的设定注入——「关键词=内容」
// 每行一条，他这轮话里命中关键词就把对应内容注入上下文，没碰到不占字数。
// v1.252.0 常驻条目（SillyTavern constant 蓝灯同构）：行首加 * = 常驻设定，每轮无条件注入，
// 不用等触发（高频背景如她的猫、你们的老梗直接常驻，触发留给低频设定）。
// 个人自用裁剪：textarea 直接编辑（每行一条），不上网格编辑器；上限 30 条防膨胀。

const MAX_ENTRIES = 30;

// 解析「关键词=内容」文本（中英文等号都认），行首 * 标记常驻条目，
// 跳过空行、缺等号行与空关键词行，超上限截断
function parseLore(text) {
  const lines = String(text || "").split(/\r?\n/);
  const out = [];
  for (let i = 0; i < lines.length && out.length < MAX_ENTRIES; i += 1) {
    const line = lines[i].trim().replace(/＝/g, "="); // 全角等号归一（中文输入法常态）
    if (!line) continue;
    const constant = line.indexOf("*") === 0; // 行首星号 = 常驻（每轮都在，不等触发）
    const body = constant ? line.slice(1).trim() : line;
    const eq = body.indexOf("=");
    if (eq <= 0) continue; // 无等号或等号打头（空关键词）都不收
    const k = body.slice(0, eq).trim();
    const v = body.slice(eq + 1).trim();
    if (!k || !v) continue;
    out.push({ k, v, constant });
  }
  return out;
}

// 扫描文本命中（大小写不敏感包含），返回注入串；无命中返回空串（世界书的「触发」语义）。
// 常驻条目跳过——它们每轮经 pickConstant 无条件注入，这里再扫会同轮双份。
function pickLore(text, entries) {
  const t = String(text || "");
  if (!t) return "";
  const hits = [];
  for (let i = 0; i < entries.length; i += 1) {
    if (entries[i].constant) continue;
    const k = entries[i].k.toLowerCase();
    if (t.toLowerCase().indexOf(k) >= 0 && hits.indexOf(entries[i].v) < 0) {
      hits.push(entries[i].v);
    }
  }
  return hits.length ? "〔他话里提到的相关设定：" + hits.join("；") + "〕" : "";
}

// 常驻条目每轮无条件注入（SillyTavern constant 蓝灯语义）；无常驻返回空串零影响
function pickConstant(entries) {
  const hits = [];
  for (let i = 0; i < entries.length; i += 1) {
    if (entries[i].constant && hits.indexOf(entries[i].v) < 0) hits.push(entries[i].v);
  }
  return hits.length ? "〔她始终知道的设定：" + hits.join("；") + "〕" : "";
}

module.exports = { parseLore, pickLore, pickConstant, MAX_ENTRIES };
