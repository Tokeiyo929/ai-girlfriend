# 知序数据服务

Node 和 Cloudflare Worker 共享只读查询与 Agent 工具。业务表按需读取。生产 Worker 独立同步公开行程目录。

## 运行与部署

在项目根目录运行 `npm ci --prefix bridge`。本地服务通过 `node bridge/server.js` 启动，默认只监听 127.0.0.1:8787，免鉴权，仅用于受信任的环境。模型上游默认使用 DeepSeek，可通过 AIGF_CHAT_UPSTREAM 指向兼容的测试服务。

在项目根目录运行 `wrangler deploy --cwd bridge/worker --keep-vars` 部署。通过 Wrangler 配置 DEEPSEEK_KEY 和业务数据库的 DATABASE_URL，推荐只读账号。未启用短信时使用 AIGF_PIN 验证机主，启用短信后使用 Bearer 会话。切换版本时需同步更新 Worker 和 iPhone 客户端，旧客户端的全量同步接口已移除。

## 数据来源

- [datasets.js](shared/datasets.js) 声明了 13 类可读业务表及列名。联系人和朋友通过 people 表关联。目录列出已配置的查询入口，实际可用性取决于数据库结构和读取权限。未配置数据库时仍可查询本机内容和已配置的文件。
- 本地 Node 可分别设置 POSTS_URL、JOURNEYS_URL、CITIES_URL 和 TRIPS_URL，指向受信任的 HTTPS 原始 JSON 文件。各文件的顶层数组键分别为 posts、journeys、cities、trips。模型不能指定文件地址。
- 生产 Worker 自动发现山河手帖根目录的 `tripN.md`，提取标题、日期、地点、景点、摘要、正文与图注，不下载媒体。模型可通过 `search_trips` 查活动、通过 `read_record` 分段读原文。资料库与通用工具可直接查询 `trips` 表。
- 本地 Node 也支持 POSTS_FILE、JOURNEYS_FILE、CITIES_FILE 和 TRIPS_FILE，使用原始文件路径。文件只在查询时读取。路径与远程地址同时配置时优先读取本地文件。
- 生产 Worker 的行程与到访城市来自山河手帖，两条 URL 须指向同一公开 GitHub 仓库 main 分支根目录。构建时生成 `.wrangler/travel.json`，每小时第 17 分钟检查更新。保留 CATALOG 绑定、迁移和 Cron Trigger。同步只在内部执行，外部无法直接写入目录。travel_dates 会交叉查询行程坐标、到访城市与历史足迹。新客户端始终启用全部已接入来源，服务端兼容旧版请求中的排除项。

## 地理边界

[airports.json](shared/airports.json) 使用 [OurAirports 公共领域数据](https://ourairports.com/data/) 中提供定期航班且有 IATA 代码的大型机场。下载 [airports.csv](https://davidmegginson.github.io/ourairports-data/airports.csv) 后运行 `python tools/build-airports.py <下述 GeoJSON 文件> <airports.csv 文件>` 重新生成。匹配仅用离线坐标，机场附近定位可能来自转机。

[regions.json](shared/regions.json) 由公共领域数据 [Natural Earth 1:50m v5.1.2](https://raw.githubusercontent.com/nvkelso/natural-earth-vector/v5.1.2/geojson/ne_50m_admin_0_countries.geojson) 和 [IANA 时区表](https://data.iana.org/time-zones/tzdb/zone.tab) 生成。执行 `node tools/build-regions.js <geojson 文件> <zone.tab 文件>` 可重新生成。边界为近似值，保留三位小数，仅用于旅行回顾。坐标匹配在服务端与数据库中完成，无需把个人轨迹发送到外部地理编码接口。

## 接口

- `GET /sources` 返回表名、来源名及模型启用状态。
- `POST /records` 按表浏览和搜索，例如 `{"table":"foods","contains":"番茄","offset":0}`。每页 5 条，next 为空表示没有下一页。
- `POST /assistant` 使用 DeepSeek Flash 按需调用工具。请求示例为 `{"allSources":true,"excluded":[],"local":[],"timeZone":"Asia/Shanghai","messages":[{"role":"user","content":"我的收藏按歌手怎么分布？"}]}`。返回正文、引用、来源和查询记录。详见[查询流程](../docs/architecture.md)。
- `POST /chatv2` 兼容旧版手选片段，`POST /chat` 兼容聊天接口，`GET /fetch` 提取网页正文。公网的 `GET /health` 和 `GET /auth/status` 免鉴权。

## 单机主短信登录

在 [阿里云号码认证](https://dypns.console.aliyun.com/smsServiceOverview) 开通短信认证，使用赠送的登录模板 100001。专用 RAM 用户只授予 `dypns:SendSmsVerifyCode` 和 `dypns:CheckSmsVerifyCode` 两项 Action，Resource 为 `*`。不要使用主账户 AccessKey。

使用 Wrangler 在 Worker 设置 `ALIBABA_CLOUD_ACCESS_KEY_ID`、`ALIBABA_CLOUD_ACCESS_KEY_SECRET` 和已通过审核的 `SMS_SIGN_NAME`。最后设置 `OWNER_PHONE`（+86 和 11 位号码）。这会停用访问码登录。切勿将以上值写入仓库、IPA 或构建日志。部署时保留 LOGIN Durable Object 绑定及其迁移。

- POST /auth/send 和 /auth/verify 接收 JSON 的 phone 字段，核验还需要字符串 code。仅允许预设号码。海外及其他号码不会调用短信供应商。
- 每次发送至少间隔 60 秒，每 24 小时最多 5 次，验证码 5 分钟失效，每次最多核验 5 次。阿里云仅在 VerifyResult 为 PASS 时通过。同一验证码只能换取一次会话。
- 单一会话有效期 180 天，服务端只存令牌摘要。POST /auth/logout 立即撤销会话。断网退出时仍会清除本机凭据，下次登录使旧会话失效。
- 真实发信会按回执计费。CI 使用模拟响应，不发送短信。参考 [发送接口](https://help.aliyun.com/zh/pnvs/api-dypnsapi-2017-05-25-sendsmsverifycode) 和 [核验接口](https://help.aliyun.com/zh/pnvs/api-dypnsapi-2017-05-25-checksmsverifycode)。
