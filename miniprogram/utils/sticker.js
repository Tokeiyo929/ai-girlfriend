// 她跟甩表情包（v1.527.0，微信 聊天互发表情包 同构）：微信斗图是聊天里最常见的语言——
// 他从面板甩了个表情包，她偶尔也随手跟一个回来，斗图斗得起来比打字更近。她没有自己的
// 收藏清单（她不是真人，没有微信收藏夹），甩的图全从他自己的表情包收藏里挑——同一个人
// 常用同一套图，本来就是一回事。表情包卡 role:"ai" 带 imgPath+sticker 进 LLM 历史（她
// 真实甩过要被记住，同红包先例；字段镜像 user 侧 userMedia，全屏预览/vision 跳过/撤回
// 搜索导出零额外接线），content "[表情]" 占位文字层与 user 侧同构。纯函数 Node 可测：
// 门控（情绪档位/轮数/30min 冷却/清单非空）+概率+选图全在 decide，编排层只管落图卡。
// 气头上不甩——正闹情绪还甩可爱表情包很怪；低落时偶尔甩个表情包接话（省打字也是一种
// 状态外露）。

// 至少聊过 3 条消息才跟（刚开聊就跟图没头没尾；他明着甩图想斗，门槛放轻）
const MIN_ROUNDS = 3;
// 情绪档位（mood.TIERS key）→ 跟甩概率：好心情斗图都接得住；平淡随缘；低落偶尔用图
// 接话；气头上不接
const CHANCE = { flat: 0.3, low: 0.25, upset: 0, good: 0.55, happy: 0.65 };
// 最小冷却：斗图虽然可以你来我往，但条条都跟就成了复读机，30 分钟内最多跟一次
const MIN_GAP_MS = 30 * 60 * 1000;

// 她跟不跟+甩哪张（纯函数）：rand=跟不跟，vrand=从清单挑哪张。list 是他的表情包收藏
//（路径字符串数组，store.loadStickers），空清单她无图可甩恒 null。返回 null=这轮不跟。
function decide(opts) {
  const o = opts || {};
  const list = Array.isArray(o.list) ? o.list.filter((p) => typeof p === "string" && p) : [];
  if (!list.length) return null;
  if ((o.rounds || 0) < MIN_ROUNDS) return null;
  const rand = typeof o.rand === "number" ? o.rand : Math.random();
  if (rand >= (CHANCE[o.tier] || 0)) return null;
  const lastAt = o.lastAt || 0;
  const now = o.now || Date.now();
  if (now - lastAt < MIN_GAP_MS) return null;
  const vrand = typeof o.vrand === "number" ? o.vrand : Math.random();
  const path = list[Math.floor(vrand * list.length) % list.length];
  const text = "[表情]";
  // 模型看不见图（表情包不进 vision），note 只说她跟了一个、斗图接住了，不描述具体画面
  const note = "\n\n【你跟甩了一个表情包】他从面板甩了个表情包过来，你也随手跟了一个回去——斗图接住了，表情包本身就是话，不用再配文字解释。";
  return { sticker: path, text, note };
}

module.exports = { decide, MIN_ROUNDS, CHANCE, MIN_GAP_MS };
