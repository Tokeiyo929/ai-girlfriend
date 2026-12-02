"use strict";
// 我发文件卡（v1.450.0，微信 ⊕ 面板「文件」同构）：她甩文件过来（v1.409.0）之后，
// 他这边一直没有文件形态——想把一份作业/合同/素材发给她说「你看看这个」，只能念文件名。
// ⊕ 面板加「文件」格：wx.chooseMessageFromFile 选真文件 → 拷进 /aigf_file（独立目录，
// 视频语音同理由：账本 keepSet 只收照片，清账本不清文件）→ 落账 role:"user" 带 file
//（进 LLM 历史——他真实发过的文件要被记住），content "[文件] 名字" 是给模型/搜索看的
// 文字层。点卡进文件预览浮层（与她的卡同一 onFileTap，按 id 查消息不分角色）。
// 纯函数 Node 可测：kind 后缀角标（微信按后缀分色同款）+ 注入语，编排层只管选文件落卡。

// 后缀 → 角标 kind（微信文件卡按后缀分色同款：角标上写大写后缀，色由 wxss fi-* 类管）。
// 她的固定文件表（v1.409.0）只有 pdf/docx/xlsx 三种，我发的是真文件，后缀任意——
// 认不全的统一 other 灰角标，不猜。
function extKind(name) {
  const m = /\.([a-z0-9]+)$/i.exec(String(name || "").trim());
  if (!m) return "other";
  const ext = m[1].toLowerCase();
  if (ext === "pdf") return "pdf";
  if (ext === "doc" || ext === "docx") return "docx";
  if (ext === "xls" || ext === "xlsx" || ext === "csv") return "xlsx";
  if (ext === "ppt" || ext === "pptx") return "pptx";
  if (ext === "zip" || ext === "rar" || ext === "7z") return "zip";
  if (ext === "jpg" || ext === "jpeg" || ext === "png" || ext === "gif" || ext === "webp" || ext === "heic") return "img";
  if (ext === "mp3" || ext === "wav" || ext === "m4a" || ext === "flac" || ext === "aac") return "audio";
  if (ext === "mp4" || ext === "mov" || ext === "avi" || ext === "mkv") return "video";
  if (ext === "txt" || ext === "md") return "txt";
  return "other";
}

// 本轮注入 sysExtra 的轻锚（她发文件 NOTE 同口径反转）：模型知道他刚发了个什么文件，
// 提醒自然接住（问是什么、催他讲讲、或带过都行），别报路径式播报
function note(name, sizeKB) {
  return "\n\n【他发了一个文件给你】他刚发了个文件「" + name + "」（" + (sizeKB >= 1024 ? (Math.round(sizeKB / 102.4) / 10) + "MB" : sizeKB + "KB") + "，微信文件卡，你看得到卡）。" +
    "可以自然接住（问这是什么、让他讲讲、或顺嘴带过都行），别报文件格式细节。";
}

module.exports = { extKind, note };
