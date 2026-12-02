// 经典表情分类数据（v1.233.0，微信表情面板同构）：表情按微信面板分组建组，
// 面板底部 tab 条以组首 emoji 作图标切换网格；全量池由各组拼接（贴表情面板/最近
// 使用沿用全量平铺，语义不变）。纯数据 Node 可测。
const EMOJI_GROUPS = [
  {
    key: "smile",
    label: "😀",
    emojis: [
      "😀", "😄", "😁", "😂", "🤣", "🥹", "😊", "🙂",
      "😉", "😍", "🥰", "😘", "😗", "😙", "😚", "😋",
      "😜", "🤪", "😝", "🤗", "🤭", "🫢", "🫣", "🤫",
      "🤔", "🫡", "🤐", "🤨", "😐", "😑", "😶", "😏",
      "😒", "🙄", "😬", "🫠", "😴", "😪", "😔", "😕",
      "🥺", "😢", "😭", "😤", "😠", "😡", "🥵", "🥶",
      "😳", "🤯", "🥳", "🥸", "🤓", "😇", "🤠", "😷",
      "🤒", "🤕", "🤧", "🥴", "🤢", "🤮", "🫤", "🥲"
    ]
  },
  {
    key: "hand",
    label: "👋",
    emojis: [
      "👍", "👎", "👏", "🙏", "💪", "🤝", "✌️", "👌",
      "🤞", "🤟", "🤘", "🤙", "👋", "🫶", "🖐️", "✊",
      "👊", "🫰", "🤛", "🤜", "👉", "👆", "👇", "☝️",
      "🫵", "👐", "🙌", "🤲"
    ]
  },
  {
    key: "animal",
    label: "🐵",
    emojis: [
      "🐵", "🐱", "🐶", "🐭", "🐰", "🐻", "🐼", "🐨",
      "🐯", "🦁", "🐮", "🐷", "🐸", "🐔", "🐧", "🐦",
      "🦆", "🦉", "🦄", "🐝", "🦋", "🐢", "🐙", "🦈",
      "🐳", "🐬", "🐟"
    ]
  },
  {
    key: "food",
    label: "🍔",
    emojis: [
      "🍔", "🍟", "🍕", "🌭", "🍿", "🥐", "🍞", "🥯",
      "🍜", "🍚", "🍤", "🍣", "🍰", "🎂", "🍩", "🍪",
      "🍫", "🍬", "🍭", "🍦", "🧋", "☕", "🍺", "🥤",
      "🍉", "🍎", "🍒", "🍓", "🥑", "🥕"
    ]
  },
  {
    key: "heart",
    label: "❤️",
    emojis: [
      "❤️", "💔", "🧡", "💛", "💚", "💙", "💜", "🖤",
      "🤍", "🤎", "💖", "💗", "💓", "💞", "💕", "💘",
      "❣️"
    ]
  },
  {
    key: "symbol",
    label: "💡",
    emojis: [
      "✨", "⭐️", "🌟", "💫", "🔥", "💡", "🎉", "🎊",
      "🎁", "🎵", "🎶", "✅", "❌", "❗️", "❓", "💤",
      "🌙", "☀️", "🌈", "⚡️", "💥", "💯", "🎯", "🆗",
      "🔔", "🔕", "📌", "🚫"
    ]
  }
];

// 全量池（保持原有顺序优先级：笑脸组先出，其余组接续）——贴表情面板/最近使用沿用
const EMOJIS = EMOJI_GROUPS.reduce((acc, g) => acc.concat(g.emojis), []);

// 纯 emoji 判定（v1.509.0，微信纯表情消息免气泡大字 同构）：去空白后非空，且全部
// 字符都是 emoji 相关字符（图形 emoji / 区域指示符旗帜 / ZWJ 连接 / 变体选择符 /
// keycap 组合符），且至少含一个图形 emoji——「纯表情不进气泡」与「有文字就进气泡」
// 的分界线。Emoji_Component 含 0-9#*（keycap 底字），裸数字串靠第二测试挡回文字气泡；
// ©®™ℹ 是 Emoji 属性但微信同场景按文字气泡处理，黑名单挡回；keycap 1️⃣ 无图形
// 底字，靠组合符 20E3 进第二测试
const PURE_EMOJI_RE = /^[\p{Extended_Pictographic}\p{Emoji_Component}\u200D\uFE0F\u20E3\s]+$/u;
const HAS_PICTOGRAPHIC_RE = /(\p{Extended_Pictographic}|[\u{1F1E6}-\u{1F1FF}]|\u{20E3})/u;
const TEXTY_EMOJI_RE = /^[©®™ℹ]+$/u;
function isPureEmoji(text) {
  if (typeof text !== "string") return false;
  const trimmed = text.trim();
  if (!trimmed || TEXTY_EMOJI_RE.test(trimmed)) return false;
  return PURE_EMOJI_RE.test(trimmed) && HAS_PICTOGRAPHIC_RE.test(trimmed);
}

module.exports = { EMOJI_GROUPS, EMOJIS, isPureEmoji };
