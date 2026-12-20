# bridge：他的档案·真实数据接入 + 聊天纯转发/拼装

把其他个人项目产生的「关于他的真实事实」推送进 AI 女友小程序。那边更新数据就自动流过来（SDK 推送式，不是一次性导入，也不是定时拉取）。v1.422.0 起兼**聊天转发轨**：小程序包里不再带 DeepSeek key，聊天请求经 bridge `/chat` 原样转发上游、响应（含 SSE 流）原样回传。v1.423.0 起兼**拼装口 `/chatv2`**：主聊天只发原料（core+softs+messages），bridge 按 token 预算拼出 system 再转发上游——Node 与 Worker 共用 `assemble.js`，修改拼装逻辑只需部署 bridge。

铁律：**零虚构**——只存 SDK 推来的事实，一个字不编；**只增不改**——同 key 的新事实追加并存（mem0 新算法语义），小程序端注入时每 key 取最新；**本地私有**——数据文件 `data/`（已 gitignore）只在本机，server 只绑 `127.0.0.1`；**key 不落包**——模型 key 只住 Worker secret / 本地 env。

## 运行（双轨）

**公网 Worker（主）**：`https://aigf.tuqingyu.xyz`——事实账本存 Neon（`aigf_facts` 表，2026-12-20 从 Cloudflare D1 迁来，与本地 server.js 同库同表），X-Pin 鉴权，手机/电脑随处可同步。源码 `worker/`（`wrangler deploy` 部署，secret `AIGF_PIN` + `DEEPSEEK_KEY` + `DATABASE_URL`；账本 DDL 见 `schema.sql`；写腿 500 行分片 INSERT，单语句 3500 参数在 Postgres 65535 上限内）。

部署（新机/重装）：

```sh
cd bridge/worker
wrangler secret put AIGF_PIN        # 访问密码，需要与小程序的客户端配置匹配
wrangler secret put DEEPSEEK_KEY    # DeepSeek key（v1.422.0 起聊天转发用，包里没有）
wrangler secret put DATABASE_URL    # Neon 连接串（账本住 aigf_facts，与本地 server.js 同库）
wrangler deploy                     # 路由已在 wrangler.jsonc（D1 binding 已摘除）
```

**本地 server（备/调试）**：只绑本机，免鉴权（facts 账本同样走 Neon：`DATABASE_URL` 取 env，缺省自动读 `D:/GitHub/MyFood/.env`，缺失则启动横幅明示 facts 路由将 500）：

```sh
DEEPSEEK_KEY=sk-xxx node bridge/server.js          # 默认 http://127.0.0.1:8787；聊天转发需 key
AIGF_BRIDGE_PORT=9000 node bridge/server.js        # 换端口
AIGF_CHAT_UPSTREAM=http://192.168.1.148:8001/v1/chat/completions DEEPSEEK_KEY=xxx node bridge/server.js  # 聊天上游换任意 OpenAI 兼容端点（e2e 指 vLLM）
node bridge/server.js --lan    # 绑 0.0.0.0，供真机局域网调试（注意隐私边界）
```

两端幂等算法一致（id=sha1(source\0key\0fact)），互推不重复。

API（两端同构）：

- `POST /facts` body `{"facts":[{source,category,key,fact,ts}]}` → `{ok,added,total,rejected}`；同一 `(source,key,fact)` 重复推送幂等
- `GET /profile?since=` → `{ok,count,facts}`（首次不传 since 全量）
- `POST /chat`（v1.422.0）body 为 DeepSeek/OpenAI `chat/completions` 请求原样转发，响应原样回传（`stream:true` 走 SSE 增量）——翻译/照片描述/记忆提炼等小口用
- `POST /chatv2`（v1.423.0）body `{model,stream,temperature,effort,sysBudget,ingredients:{core,softs,messages}}` → 服务端 `assemble.js` 按 token 预算拼 system（core 永不裁、softs 整块装不下就整块放弃）后转发上游，响应原样回传（含 SSE）——主聊天用；`ingredients/sysBudget` 拼装完即弃不透传上游
- `GET /health` → `{ok,version}`

公网 `/facts`、`/profile`、`/chat`、`/chatv2`、`/fetch` 需请求头 `X-Pin: <AIGF_PIN>`；`/health` 免鉴权；本地 server 全部免鉴权。

`category` 枚举对齐小程序组卷：`body`身体 / `food`饮食 / `travel`足迹 / `work`工作 / `social`朋友 / `blog`作品 / `style`穿搭 / `contact`联络人 / `misc`近况兜底。

## SDK（宿主项目接入）

零依赖单文件，Node 侧 require（默认推公网，PIN 走 env）：

```sh
AIGF_PIN=xxx node 你的推送.mjs   # 本机直连被干扰时加 NODE_USE_ENV_PROXY=1 HTTPS_PROXY=http://127.0.0.1:7897
```

```js
const aigf = require("D:/GitHub/ai-girlfriend/bridge/sdk/aigf-sdk.js");
aigf.configure({ bridge: "https://aigf.tuqingyu.xyz" }); // 或 http://127.0.0.1:8787 本地调试
aigf.facts([{ source: "healthlog", category: "body", key: "body:back", fact: "腰痛缓解了" }]);
await aigf.flush(); // 返回 false = 没送出去；失败退避重试，重试不回来等下次再推也幂等补上
```

事实三铁律：零虚构（必须来自宿主项目真实数据）；自包含（一句第三人称能读懂的陈述，不写项目内行话/id）；幂等安心（同 fact 推一万遍只存一遍）。

## 小程序端

公网 bridge 地址和默认 PIN 已内置。开发者工具本地调试可在 storage 设置 `aigf_bridge_base` 为 `http://127.0.0.1:8787`，公网部署时通过 `AIGF_PIN` 控制鉴权。在档案页点「从服务端重建」会携带 X-Pin 请求完整档案。v1.180.0 起增量同步：本地有档案时带 `?since=<上次水位>` 只拉新数据（水位=上次返回的最大 ts，非客户端时钟），落库统一 `mergeProfile` 按 factId 幂等合并；清空档案连水位一起清，下次自动回全量。v1.181.0 起聊天页 onShow 自动同步：距上次自动拉取 ≥6h 且本地已有档案才发增量请求。事实落在 storage，聊天时 `hisData.js` 按最近消息对词表检索，命中卷才注入。

## 各项目接入

- **已接入**：Neon 库十三表（MyFood foods/quotes/ingredients/categories/music、contacts 族记、friends 好友、outfits 穿搭全家、resume 履历、track_points 轨迹按天聚合）由 `bridge/watchers/push-neon.mjs` 全量幂等推送，默认推公网：`AIGF_PIN=xxx node bridge/watchers/push-neon.mjs`（`--local` 切推本地 server；`--foods|--quotes|--ingredients|--categories|--contacts|--friends|--outfits|--garments|--outfit-garments|--outfit-inspirations|--music|--resume|--tracks` 只推指定表）。blog（`create_post.py` 发布时挂钩）与 travel-articles（`create_trip.py` 建程时挂钩）是事件驱动自动推。
- **未接入**（health-log）：接入手册见 `bridge/HANDBOOK.md`，含可照抄的推送模板与挂钩点。

## 自动新鲜度（Neon 十三表定时推）

Neon 十三表没有事件钩子（App 直接写库），靠定时全量幂等推保鲜（ActivityWatch watcher 模式：定期采集推送，重复推无害）。本机已注册 Windows 计划任务 `AIGF push-neon am/pm`（每日 10:00 / 21:30，各闪一次控制台窗口）：

```sh
powershell -ExecutionPolicy Bypass -File bridge/watchers/install-schedule.ps1   # 注册（可改 -Time1/-Time2）
schtasks /Run /TN "AIGF push-neon am"   # 手动触发一次
schtasks /Query /TN "AIGF push-neon am" # 看状态（Last Result 0 = 成功）
schtasks /Delete /TN "AIGF push-neon am" /F   # 删除（pm 同理）
```

链路：计划任务 → `push-neon-task.cmd`（只含 node + 脚本路径，PIN 不进任务 XML——`/query /xml` 会显示全部命令行）→ `push-neon-cron.mjs`（从 `.dev.vars` 读 AIGF_PIN 注入子进程环境；直连失败自动带本机代理 127.0.0.1:7897 重试一次）→ `push-neon.mjs`（全量幂等，失败退出非零，下次班次自动补上）。换机重装后重跑 install-schedule.ps1 即可。
