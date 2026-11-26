# v1.178.0 他的档案：真实数据 SDK 接入层

## 背景
他的信息量与她的世界（86,255 字 70 卷）差两个数量级：目前只有 300 字画像（usersInfo.js）+ ≤120 条长期记忆（memory.js）。用户拍板：**零虚构，全部真实数据**；来源为七个个人项目：contactapp、healthlog、myfood、travelarticle、blog、outfit-scorer、friends-app。项目每天在更新 → 需要 **SDK 推送式接入**（那边更新数据自动流过来），不是一次性导入也不是定时拉取。

## 方案总览
三层管线（参考调研结论）：
1. **bridge server**（ai-girlfriend 仓库 `bridge/server.js`，零依赖 Node http）：本地事实账本 `bridge/data/facts.jsonl`（.gitignore，隐私数据不进 git），只绑 127.0.0.1，端口 8787。API：`POST /facts`（批量 upsert，幂等 id）、`GET /profile`（聚合全量 JSON）。
2. **aigf-sdk.js**（`bridge/sdk/`，零依赖单文件，Node 侧 require）：各项目工具链/脚本层调用 `aigf.facts([...])` → 内存批处理 + flush 失败重试（退避）→ POST 到 bridge。事实模型参考 mem0：`{source, category, key, fact, ts}`；id = sha1(source+key+fact) 幂等；同 key 更新语义（同 key 新 ts 覆盖，不同 key 并存）。
3. **小程序端 hisData.js**（`miniprogram/utils/`）：设置页「同步他的档案」按钮 → wx.request `GET /profile` → 写 storage `aigf_his_facts` → 按 category 组卷（身体/饮食/足迹/作品/朋友/穿搭/近况）→ chatFlow 系统消息注入【他的档案】卷（关键词检索命中才注入，零数据零注入）。默认只对最近消息里出现的主题相关卷注入，cap 每卷 40 条。

## category 枚举（对齐七个项目）
- `body` 身体（healthlog：痛点/体检/睡眠/过敏）
- `food` 饮食（myfood：常吃/忌口/做饭）
- `travel` 足迹（travelarticle：去过的地方/游记）
- `work` 工作（contactapp 职场层/项目动态）
- `social` 人际（friends-app：朋友名字/关系/近况）
- `blog` 观点输出（blog：写过的文章/关注的技术）
- `style` 穿搭审美（outfit-scorer：审美偏好）
- `contact` 联络人（contactapp：联系人名录要点）
- `misc` 兜底

## 文件清单
- 新增 `bridge/server.js`、`bridge/sdk/aigf-sdk.js`、`bridge/README.md`
- 新增 `miniprogram/utils/hisData.js`
- 改 `miniprogram/utils/chatFlow.js`（sys 拼接 loreBlock 后插 hisLoreBlock，两行接线）
- 改 `miniprogram/utils/memory.js`（MAX_ITEMS 120→240；consolidate prompt 放宽收录日常稳定细节；PAST_CAP 24→48、PAST_INJECT 12→16）
- 改 `miniprogram/pages/settings/settings.js/.wxml`（bridge 地址输入 + 同步按钮）
- 改 `test/smoke.js`（新增第 42 节：bridge 聚合/幂等、hisData 组卷/检索/空数据零注入、chatFlow 注入、memory 放宽）
- 改 `.gitignore`（`bridge/data/`）、README.md

## 验证
`node bridge/server.js` 冒烟 curl POST/GET；`npm --prefix test test` 全量 ALL PASS；上传体验版 1.178.0。

## 分期
- 本版（v1.178.0）：SDK+bridge+小程序注入全链路落地，示范接入 blog（发文章→blog 卷）与 healthlog（身体记录→body 卷）各一段接入示例写进 bridge/README.md；其余五项目按 README 配方逐个接（后续版本）。
- 后续版本：逐项目接入（用户叫哪个接哪个）。

## 调研锚点（实施前第一步，oss-research-first 铁律）
- mem0（mem0ai/mem0）：add/search API 语义、ADD/UPDATE 事件、user_id 作用域
- ActivityWatch（ActivityWatch/activitywatch）：aw-server + aw-client 本地 REST、bucket/event 模型
- OpenTelemetry JS SDK：batching/retry/resource 语义
