# 知序数据服务

SDK 和采集脚本写入事实。iPhone 在本机按来源与键选取最新内容。模型密钥只配置在服务端。

## 运行（双轨）

**公网 Worker（主）**：`https://aigf.tuqingyu.xyz`——事实账本存 Neon（`aigf_facts` 表，2026-12-20 从 Cloudflare D1 迁来，与本地 server.js 同库同表），手机会话与采集凭据分离。源码 `worker/`（`wrangler deploy` 部署，secret `AIGF_PIN` + `DEEPSEEK_KEY` + `DATABASE_URL`；账本 DDL 见 `schema.sql`；写腿 500 行分片 INSERT，单语句 3500 参数在 Postgres 65535 上限内）。

部署（新机/重装）：

```sh
cd bridge/worker
wrangler secret put AIGF_PIN        # 仅供数据采集脚本使用
wrangler secret put DEEPSEEK_KEY    # DeepSeek key（v1.422.0 起聊天转发用，包里没有）
wrangler secret put DATABASE_URL    # Neon 连接串（账本住 aigf_facts，与本地 server.js 同库）
wrangler deploy                     # 路由已在 wrangler.jsonc（D1 binding 已摘除）
```

**本地服务**默认只监听本机，免鉴权。首次运行先执行 `npm ci --prefix bridge`。档案功能需要显式设置环境变量 `DATABASE_URL`，新库按 [schema.sql](worker/schema.sql) 初始化。缺少连接串时档案接口返回 500，聊天和健康检查仍可用。连接生产库时，本地推送与撤档也会直接修改生产数据。

```sh
DEEPSEEK_KEY=sk-xxx node bridge/server.js          # 默认 http://127.0.0.1:8787；聊天转发需 key
AIGF_BRIDGE_PORT=9000 node bridge/server.js        # 换端口
AIGF_CHAT_UPSTREAM=http://192.168.1.148:8001/v1/chat/completions DEEPSEEK_KEY=xxx node bridge/server.js  # 聊天上游换任意 OpenAI 兼容端点（e2e 指 vLLM）
node bridge/server.js --lan    # 绑 0.0.0.0，供真机局域网调试（注意隐私边界）
```

两端幂等算法一致（id=sha1(source\0key\0fact)），互推不重复。

API（两端同构）：

- `POST /facts` 接收 `{"facts":[{source,category,key,fact,ts}]}`，返回 `{ok,added,total,rejected}`。两端的 `total` 都是当前表中记录总数。同一 `(source,key,fact)` 重复推送幂等。
- `GET /profile?since=` 返回 `{ok,count,facts,model}`。首次不传 since 取全量，增量包含时间等于 since 的记录。
- `DELETE /facts?source=` 撤销指定来源，来源名为 1 到 40 个字符，返回 `{ok,removed}`。
- `GET /fetch?url=` 提取文章正文，最多跟随一次重定向。总超时为 10 秒，响应体上限 512 KiB。
- `POST /chat`（v1.422.0）body 为 DeepSeek/OpenAI `chat/completions` 请求原样转发，响应原样回传（`stream:true` 走 SSE 增量），供兼容客户端使用
- `POST /chatv2`（v1.423.0）body `{model,stream,temperature,effort,sysBudget,ingredients:{core,softs,messages}}` → 服务端 `assemble.js` 按 token 预算拼 system（core 永不裁、softs 整块装不下就整块放弃）后转发上游，响应原样回传（含 SSE）——主聊天用；`ingredients/sysBudget` 拼装完即弃不透传上游
- `GET /health` → `{ok,version}`

公网 `/facts` 只接受采集脚本的 X-Pin。启用短信后，`/profile`、`/chat`、`/chatv2`、`/fetch` 需要 Bearer 会话。公网 `/health` 与 `/auth/status` 免鉴权。本地 server 仅用于受信任的开发环境，不提供短信认证。

## 单机主短信登录

在 [阿里云号码认证](https://dypns.console.aliyun.com/smsServiceOverview) 开通短信认证，使用赠送的登录模板 100001。专用 RAM 用户只授予 `dypns:SendSmsVerifyCode` 和 `dypns:CheckSmsVerifyCode` 两项 Action，Resource 为 `*`。不要使用主账户 AccessKey。

使用 Wrangler 在 Worker 设置 `ALIBABA_CLOUD_ACCESS_KEY_ID`、`ALIBABA_CLOUD_ACCESS_KEY_SECRET` 和已通过审核的 `SMS_SIGN_NAME`。最后设置 `OWNER_PHONE`（+86 和 11 位号码）。这会停用访问码登录。切勿将以上值写入仓库、IPA 或构建日志。部署时保留 LOGIN Durable Object 绑定及其迁移。

- POST /auth/send 和 /auth/verify 接收 JSON 的 phone 字段，核验还需要字符串 code。仅允许预设号码。海外及其他号码不会调用短信供应商。
- 每次发送至少间隔 60 秒，每 24 小时最多 5 次，验证码 5 分钟失效，每次最多核验 5 次。阿里云仅在 VerifyResult 为 PASS 时通过。同一验证码只能换取一次会话。
- 单一会话有效期 180 天，服务端只存令牌摘要。POST /auth/logout 立即撤销会话。断网退出时仍会清除本机凭据，下次登录使旧会话失效。
- 真实发信会按回执计费。CI 使用模拟响应，不发送短信。参考 [发送接口](https://help.aliyun.com/zh/pnvs/api-dypnsapi-2017-05-25-sendsmsverifycode) 和 [核验接口](https://help.aliyun.com/zh/pnvs/api-dypnsapi-2017-05-25-checksmsverifycode)。

`category` 枚举：`body`身体 / `food`饮食 / `travel`足迹 / `work`工作 / `social`朋友 / `blog`作品 / `style`穿搭 / `contact`联络人 / `misc`近况兜底。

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

## 各项目接入

- **已接入**：Neon 库十三表（MyFood foods/quotes/ingredients/categories/music、contacts 族记、friends 好友、outfits 穿搭全家、resume 履历、track_points 轨迹按天聚合）由 `bridge/watchers/push-neon.mjs` 全量幂等推送，默认推公网：`AIGF_PIN=xxx node bridge/watchers/push-neon.mjs`（`--local` 切推本地 server；`--foods|--quotes|--ingredients|--categories|--contacts|--friends|--outfits|--garments|--outfit-garments|--outfit-inspirations|--music|--resume|--tracks` 只推指定表）。blog（`create_post.py` 发布时挂钩）与 travel-articles（`create_trip.py` 建程时挂钩）是事件驱动自动推。
- 新来源接入手册见 `bridge/HANDBOOK.md`，含可照抄的推送模板与挂钩点。

## 自动新鲜度（Neon 十三表定时推）

Neon 十三表没有事件钩子（App 直接写库），靠定时全量幂等推保鲜（ActivityWatch watcher 模式：定期采集推送，重复推无害）。本机已注册 Windows 计划任务 `AIGF push-neon am/pm`（每日 10:00 / 21:30，各闪一次控制台窗口）：

```sh
powershell -ExecutionPolicy Bypass -File bridge/watchers/install-schedule.ps1   # 注册（可改 -Time1/-Time2）
schtasks /Run /TN "AIGF push-neon am"   # 手动触发一次
schtasks /Query /TN "AIGF push-neon am" # 看状态（Last Result 0 = 成功）
schtasks /Delete /TN "AIGF push-neon am" /F   # 删除（pm 同理）
```

链路：计划任务 → `push-neon-task.cmd`（只含 node + 脚本路径，PIN 不进任务 XML——`/query /xml` 会显示全部命令行）→ `push-neon-cron.mjs`（从 `.dev.vars` 读 AIGF_PIN 注入子进程环境；直连失败自动带本机代理 127.0.0.1:7897 重试一次）→ `push-neon.mjs`（全量幂等，失败退出非零，下次班次自动补上）。换机重装后重跑 install-schedule.ps1 即可。
