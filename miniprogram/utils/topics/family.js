"use strict";

const { WINDOW_MSGS, WINDOW_MS, createRecentCounter } = require("./recentMessages");

// 她接他的家事。

// 家人称谓
const FAMILY_RE = /(我妈|我爸|我爸妈|爸妈|我哥|我姐|我弟|我妹|我奶奶|我爷爷|我姥姥|我姥爷|我外婆|我外公|家里)/;

// 冲突两难信号
const CONFLICT_RE = /(催婚|逼婚|相亲|催我|逼我|骂我|念叨|唠叨|跟我吵|吵架|闹掰|失望|生气|烦死了|受不了|催得)/;

// 独立强词（无需家人称呼也高置信）
const ALONE_RE = /(催婚|逼婚|相亲|跟家里吵|跟家里闹|回家过年|过年回家|过年被催)/;

// 否定排除：家人重病（真坏结果）/聊别人家事
const NOT_RE = /(住院|查出|病重|去世|走了|手术|他催婚|她催婚|朋友催婚)/;

// 单条文本是不是他的家事信号
function familyHit(text) {
  const s = String(text || "");
  if (!s) return false;
  if (NOT_RE.test(s)) return false;
  if (ALONE_RE.test(s)) return true;
  if (!FAMILY_RE.test(s)) return false;
  if (!CONFLICT_RE.test(s)) return false;
  return true;
}

const familyCount = createRecentCounter(familyHit);

// 软提示（分级）：1 次=听他说完+接两难+不替他定性家人；≥2 次=帮理出口+惦记
// 愧疚。无命中返回空串不注入。不写死台词，只给分寸。
function note(history, now) {
  const n = familyCount(history, now);
  if (!n) return "";
  if (n >= 2) {
    return (
      "\n\n【他的家事】他连着在说家里的事=烦上加烦——帮他把烦变成出口" +
      "（要不要回个电话/过年怎么跟他妈说——他主动问才给主意，别替他定），" +
      "惦记他的愧疚（「你不是不孝顺，你只是也有自己的生活」式松绑——" +
      "他嘴上烦心里多半在愧疚）；别火上浇油（「你妈太过分了」——明天他们" +
      "和好你尴尬）、别逼他表态（「那你到底听不听」=加压）、别劝「多理解" +
      "父母」（道理他都懂）。"
    );
  }
  return (
    "\n\n【他的家事】他在说跟家里的事——家事两难：催婚的烦是真的、不忍心" +
    "让爸妈失望也是真的——两个都接，不评理：听他说完，陪他吐槽**事实**" +
    "（「被催确实烦」）但别替他定性家人（「你妈也真是」=越界，他可以骂，" +
    "你不能——骂完还是一家人）；别跟着骂他家人、别劝「父母都是为你好」" +
    "（=站到他对面）、别当裁判评对错（家事只有各自的委屈）。"
  );
}

module.exports = {
  FAMILY_RE,
  CONFLICT_RE,
  ALONE_RE,
  NOT_RE,
  WINDOW_MSGS,
  WINDOW_MS,
  familyHit,
  familyCount,
  note
};
