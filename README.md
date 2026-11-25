# AI女友（微信小程序）

**个人专用**（就一个人用）：AI 陪伴聊天 + 心动相册，DeepSeek 接口密钥已内置，装上即聊，无需任何填写。

## 功能（v1.1.6）

- **她会先开口**（v1.1.6）：隔 4 小时以上回来，她结合时段和上次聊的事主动先打招呼（sysExtra 只进本次请求不进账本，开场白正常流式+入记忆）。
- **她知道现在几点**（v1.1.5）：每轮请求在 system 注入【当前时间】（年月日时分周X），她才能自然地说早安/晚安/深夜关心——mem0 时间感知的落地。
- **夜间模式**：微信官方 darkmode（theme.json + `prefers-color-scheme`），跟随系统深浅色，三页全部适配。
- **她反应快慢**（v1.1.3）：deepseek effort 参数实测兼容（快/均衡/深想），后台提炼任务保持默认不掉质量。
- **备份与恢复**（v1.1.1）：画像+记忆+设置一键导出 JSON 文件转发（绝不带密钥），换手机/清数据不丢。
- **存储卫生**（v1.1.2）：聊天照片/相册目录孤儿文件对账清理，防 200MB 本地配额被吃光。
- **聊天时间条**（v1.1.0）：微信同款规则（>5 分钟插条、跨天日期、旧账本「更早」兼容）。
- **聊天导出**（v1.0.9）：Markdown 文件转发（失败兜底剪贴板），消息带时间戳。
- **实测体系**：`test/smoke.js` 51 项纯逻辑回归（utf8/memory/payload/config/store/backup/exporter/timeGroup/cleanup，`node test/smoke.js`）；微信开发者工具 + miniprogram-automator 用户视角实测（`test/automator.run.js`，secret 由 `test/with-test-secret.js` 临时注入本地 vLLM——测试不烧正式 key，注入测后即还原）。已验证：编译→聊天流式回复→记忆提炼落库（含事实消息产出 add 条目、寒暄正确不记）→设置页对账→时间条。**automator 配方坑**：Node 24 spawn cli.bat 会 EINVAL，须 `execSync cli auto --trust-project` + `connect`（带 9420 重试，绕过 checkVersion 的 SDKVersion 兼容炸）；工具装在 `D:/Tencent/微信web开发者工具/`（静默安装 `/S`，registry 记 InstallLocation 为空）。`test/net.diag.js` 可单独诊断模拟器网络层。

### 历史功能（v1.0.5–v1.0.8）

- **聊天页**：流式打字机对话（SSE + enableChunked + 自研增量 UTF-8 解码，汉字跨 chunk 不断字）、「正在输入」动效、随时停止、历史持久化（storage）、失败气泡可辨识（不进上下文）；**发照片给她看**（📷：deepseek-flash 原生视觉，OpenAI image_url 格式，窗口内最近 3 张带图、更早降级占位；气泡显示压缩持久化副本，原图不动）；输入栏 ♥=心动相册、⚙=设置。
- **长期记忆**（对齐 mem0 v3 单次提取 + MemoryBank 画像模式）：每轮回复后后台用 LLM 提炼离散事实（ADD 为主、明确冲突才 DELETE，本地归一化去重防误删），条目带记录时间注入系统提示词（时间感知的低配替代——无 embeddings 基础设施，个人规模 ≤120 条全量注入）；每 8 轮把记忆汇总成「她眼中你的画像」一并注入，设置页均可查看/手改/清空。
- **设置页**：顶部「运行状态」数据全透明（聊天/记忆/画像/相册条数与注入逻辑说明）；人设、语气温度、上下文条数、清空记录。人设内置**反迎合 + 去 AI 味**硬约束（有立场可反驳、禁彩虹屁/客服腔/分点罗列/查户口式提问/模板鸡汤，看照片要抓具体细节反应）。
- **心动相册**（聊天页 ♥ 进入）：把喜欢的类型照片**原图直存**进手机本地（不压缩，不上传任何服务器），宫格浏览、预览、长按删除；单张 >10MB 拦截（本地配额 200MB，约可存 40-60 张原图）。
- **设置页**：人设名字/提示词、语气温度、上下文记忆条数、清空聊天记录。接口字段默认已填好。

## 密钥与接口（本地私有）

`miniprogram/utils/secret.js` 存 DeepSeek 的 apiBase/apiKey/model（**gitignore 不入库**；密钥只存在本机与自己的小程序后台，别提交到任何远程仓库）。换密钥改这个文件再重新上传即可；删掉它则回退到占位配置（无 key 不可聊）。

- 接口：`https://api.deepseek.com/chat/completions`，模型 `deepseek-chat`（OpenAI 兼容）。
- 开发者工具：`urlCheck: false` 已关域名校验，直接用。**坑**：`libVersion: "latest"` 在 2.02 IDE 上有 urlCheck 回归（关了照样拦 `request:fail url not in domain list`），`project.config.json` 已钉 `3.8.12` 解决。
- 真机体验版：小程序后台把 `api.deepseek.com` 加入 request 合法域名（**待办**：后台已填好但保存需管理员扫码，尚未完成；后台域名当前 4 个全是其他项目的），或真机打开调试模式。

## 上传与切体验版（共用 AppID 注意）

AppID `wxd40973d90aa34b31` 与山河手帖/健康手记/拍照教练/**五方共用互顶**：上传覆盖后台最新开发版本，切体验版会顶掉别人。密钥源 `outfit-scorer/ci/profiles/private.wxd40973d90aa34b31.key`，已复制到本仓库同路径（gitignore 不入库）。本仓库用 ci 机器人 3。

```bash
node ci/upload-miniprogram.js --version 1.0.1 --desc "..." --robot 3   # 上传为开发版本
node ci/upload-miniprogram.js --preview                                # 预览二维码（真机即扫即测）
```

切体验版（mp.weixin.qq.com → 版本管理 → 开发版本行下拉 ∨ → 选为体验版本 → **清掉残留的路径再填本项目的** → 切换体验版）。
