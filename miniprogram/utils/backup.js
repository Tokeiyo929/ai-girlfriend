// 她的记忆备份（纯函数 Node 可测）：画像 + 长期记忆 + 可调设置 打包成 JSON。
// 数据是资产：换手机/清数据前先备份，恢复时整体写回。
const BACKUP_VERSION = 1;

function buildBackup(profile, memoryList, settings) {
  return JSON.stringify(
    {
      version: BACKUP_VERSION,
      app: "ai-girlfriend",
      exportedAt: Date.now(),
      profile: profile || "",
      memory: (memoryList || []).map((m) => ({ text: m.text, ts: m.ts || 0 })),
      settings: settings
        ? { personaName: settings.personaName, personaPrompt: settings.personaPrompt, temperature: settings.temperature, contextLimit: settings.contextLimit }
        : {}
    },
    null,
    2
  );
}

// 解析并校验备份文本；不合法返回 null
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
    return { profile, memory, settings };
  } catch (e) {
    return null;
  }
}

module.exports = { buildBackup, parseBackup, BACKUP_VERSION };
