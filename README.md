# AI女友（微信小程序）

**个人专用**（就一个人用）：AI 陪伴聊天 + 心动相册，DeepSeek 接口密钥已内置，装上即聊，无需任何填写。

## 功能（v1.0.1）

- **聊天页**：流式打字机对话（SSE + enableChunked + 自研增量 UTF-8 解码，汉字跨 chunk 不断字）、「正在输入」动效、随时停止、历史持久化（storage）、失败气泡可辨识（不进上下文）。
- **长期记忆**（对齐 mem0 v3 单次提取 + MemoryBank 画像模式）：每轮回复后后台用 LLM 提炼离散事实（ADD 为主、明确冲突才 DELETE，本地归一化去重防误删），条目带记录时间注入系统提示词（时间感知的低配替代——无 embeddings 基础设施，个人规模 ≤120 条全量注入）；每 8 轮把记忆汇总成「她眼中你的画像」一并注入，设置页均可查看/手改/清空。
- **心动相册**（聊天页 ♥ 进入）：把喜欢的类型照片**原图直存**进手机本地（不压缩，不上传任何服务器），宫格浏览、预览、长按删除；单张 >10MB 拦截（本地配额 200MB，约可存 40-60 张原图）。
- **设置页**：人设名字/提示词、语气温度、上下文记忆条数、清空聊天记录。接口字段默认已填好。

## 密钥与接口（本地私有）

`miniprogram/utils/secret.js` 存 DeepSeek 的 apiBase/apiKey/model（**gitignore 不入库**；密钥只存在本机与自己的小程序后台，别提交到任何远程仓库）。换密钥改这个文件再重新上传即可；删掉它则回退到占位配置（无 key 不可聊）。

- 接口：`https://api.deepseek.com/chat/completions`，模型 `deepseek-chat`（OpenAI 兼容）。
- 开发者工具：`urlCheck: false` 已关域名校验，直接用。
- 真机体验版：小程序后台把 `api.deepseek.com` 加入 request 合法域名，或真机打开调试模式。

## 上传与切体验版（共用 AppID 注意）

AppID `wxd40973d90aa34b31` 与山河手帖/健康手记/拍照教练/**五方共用互顶**：上传覆盖后台最新开发版本，切体验版会顶掉别人。密钥源 `outfit-scorer/ci/profiles/private.wxd40973d90aa34b31.key`，已复制到本仓库同路径（gitignore 不入库）。本仓库用 ci 机器人 3。

```bash
node ci/upload-miniprogram.js --version 1.0.1 --desc "..." --robot 3   # 上传为开发版本
node ci/upload-miniprogram.js --preview                                # 预览二维码（真机即扫即测）
```

切体验版（mp.weixin.qq.com → 版本管理 → 开发版本行下拉 ∨ → 选为体验版本 → **清掉残留的路径再填本项目的** → 切换体验版）。
