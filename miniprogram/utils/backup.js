// 她的记忆备份（纯函数 Node 可测）：画像 + 长期记忆 + 可调设置 打包成 JSON。
// 数据是资产：换手机/清数据前先备份，恢复时整体写回。
// v1.251.0 备份扩容：世界书/作者注释/拍一拍后缀/他的档案/她的位置一并进备份——
// 这些和画像同性质，都是「内容资产」，换手机丢了得重敲半天。v1 老备份兼容读。
const BACKUP_VERSION = 2;

function buildBackup(profile, memoryList, settings, extras) {
  const x = extras || {};
  return JSON.stringify(
    {
      version: BACKUP_VERSION,
      app: "ai-girlfriend",
      exportedAt: Date.now(),
      profile: profile || "",
      memory: (memoryList || []).map((m) => ({ text: m.text, ts: m.ts || 0 })),
      settings: settings
        ? { personaName: settings.personaName, personaPrompt: settings.personaPrompt, temperature: settings.temperature, contextLimit: settings.contextLimit }
        : {},
      // v2 新增：文本类资产存字符串；他的档案存原数组（恢复走 mergeProfile 清洗）；位置存 normalized 对象
      lore: typeof x.lore === "string" ? x.lore : "",
      authorNote: typeof x.authorNote === "string" ? x.authorNote : "",
      // v1.259.0：对话脉络文本一并进备份（滚动摘要的 digest 段，upTo 不存——备份不含聊天记录，
      // 恢复到新手机聊天从头积累，upTo 归 0 从 0 数起正好对齐）
      digest: typeof x.digest === "string" ? x.digest : "",
      patSuffix: typeof x.patSuffix === "string" ? x.patSuffix : "",
      hisFacts: Array.isArray(x.hisFacts) ? x.hisFacts : [],
      geo: x.geo && typeof x.geo === "object" ? x.geo : null
    },
    null,
    2
  );
}

// 解析并校验备份文本；不合法返回 null。v1 备份没有 v2 字段，缺省为空（恢复时空值不动现有配置）
function parseBackup(text) {
  try {
    const j = JSON.parse(String(text));
    if (!j || j.app !== "ai-girlfriend" || typeof j.version !== "number") return null;
    if (!Array.isArray(j.memory)) return null;
    const memory = j.memory
      .map((m) => (typeof m === "string" ? { text: m, ts: 0 } : m))
      .filter((m) => m && typeof m.text === "string" && m.text.trim());
    const profile = typeof j.profile === "string" ? j.profile : "";
    const settings =
      j.settings && typeof j.settings === "object"
        ? {
            personaName: typeof j.settings.personaName === "string" ? j.settings.personaName : undefined,
            personaPrompt: typeof j.settings.personaPrompt === "string" ? j.settings.personaPrompt : undefined,
            temperature: typeof j.settings.temperature === "number" ? j.settings.temperature : undefined,
            contextLimit: typeof j.settings.contextLimit === "number" ? j.settings.contextLimit : undefined
          }
        : {};
    const extras = {
      lore: typeof j.lore === "string" ? j.lore : "",
      authorNote: typeof j.authorNote === "string" ? j.authorNote : "",
      digest: typeof j.digest === "string" ? j.digest : "",
      patSuffix: typeof j.patSuffix === "string" ? j.patSuffix : "",
      hisFacts: Array.isArray(j.hisFacts) ? j.hisFacts : null,
      geo: j.geo && typeof j.geo === "object" && !Array.isArray(j.geo) ? j.geo : null
    };
    return { profile, memory, settings, extras };
  } catch (e) {
    return null;
  }
}

module.exports = { buildBackup, parseBackup, BACKUP_VERSION };
