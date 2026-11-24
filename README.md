# AI女友（微信小程序）

AI 陪伴聊天小程序：流式打字机对话、可编辑人设、本地聊天记录，全 OpenAI 兼容接口可换任意厂商。

## 功能（v1.0.0）

- **聊天页**：流式输出（SSE + enableChunked + 自研增量 UTF-8 解码，汉字跨 chunk 不断字）、「正在输入」动效、随时停止、历史持久化（storage）、失败气泡可辨识（不进上下文）。
- **设置页**：人设名字/提示词、API 地址/模型/Key、语气温度、上下文记忆条数、清空聊天记录。

## 接口配置

默认走智谱开放平台（`https://open.bigmodel.cn/api/paas/v4/chat/completions`，模型 `glm-4-flash`，免费），在「设置」页粘贴 Key 即可。任何 OpenAI 兼容接口改三个字段就能换。

- 开发者工具：`urlCheck: false` 已关域名校验，直接用。
- 真机体验版：小程序后台把 API 域名加入 request 合法域名，或真机打开调试模式。

## 上传与切体验版（共用 AppID 注意）

AppID `wxd40973d90aa34b31` 与山河手帖/健康手记/拍照教练**四方共用互顶**：上传覆盖后台最新开发版本，切体验版会顶掉别人。密钥源 `outfit-scorer/ci/profiles/private.wxd40973d90aa34b31.key`，已复制到本仓库同路径（gitignore 不入库）。

```bash
node ci/upload-miniprogram.js --version 1.0.0 --desc "首版" --robot 3   # 上传为开发版本
node ci/upload-miniprogram.js --preview                                 # 预览二维码（真机即扫即测）
```

切体验版（mp.weixin.qq.com → 版本管理 → 开发版本行下拉 ∨ → 选为体验版本 → **清掉残留的路径再填本项目的** → 切换体验版）。ci 机器人 1 的上传偶尔会自动挂体验版标记，但不稳定，按手动流程走。
