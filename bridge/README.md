# bridge：他的档案·真实数据接入

把其他个人项目产生的「关于他的真实事实」推送进 AI 女友小程序。那边更新数据就自动流过来（SDK 推送式，不是一次性导入，也不是定时拉取）。

铁律：**零虚构**——只存 SDK 推来的事实，一个字不编；**只增不改**——同 key 的新事实追加并存（mem0 新算法语义），小程序端注入时每 key 取最新；**本地私有**——数据文件 `data/`（已 gitignore）只在本机，server 只绑 `127.0.0.1`。

## 运行

```sh
node bridge/server.js          # 默认 http://127.0.0.1:8787
AIGF_BRIDGE_PORT=9000 node bridge/server.js   # 换端口
node bridge/server.js --lan    # 绑 0.0.0.0，供真机局域网调试（注意隐私边界）
```

API：

- `POST /facts` body `{"facts":[{source,category,key,fact,ts}]}` → `{ok,added,total,rejected}`；同一 `(source,key,fact)` 重复推送幂等
- `GET /profile?since=` → `{ok,count,facts}`（首次不传 since 全量）
- `GET /health` → `{ok,version}`

`category` 枚举对齐小程序组卷：`body`身体 / `food`饮食 / `travel`足迹 / `work`工作 / `social`朋友 / `blog`作品 / `style`穿搭 / `contact`联络人 / `misc`近况兜底。

## SDK（宿主项目接入）

零依赖单文件，Node 侧 require：

```js
const aigf = require("D:/GitHub/ai-girlfriend/bridge/sdk/aigf-sdk.js");
aigf.facts([{ source: "healthlog", category: "body", key: "body:back", fact: "腰痛缓解了" }]);
await aigf.flush(); // 脚本收尾冲一次；失败退避重试，重试不回来等下次再推也幂等补上
```

事实三铁律：零虚构（必须来自宿主项目真实数据）；自包含（一句第三人称能读懂的陈述，不写项目内行话/id）；幂等安心（同 fact 推一万遍只存一遍）。

## 小程序端

「她的设置 → 他的档案」填 bridge 地址（工具默认 `http://127.0.0.1:8787`；真机填电脑局域网 IP，需开调试模式），点「同步他的档案」。事实落在 storage，聊天时 `hisData.js` 按最近消息对词表检索，命中卷才注入（每卷 ≤12 行、一次 ≤4 卷），零数据/零命中零注入——她不知道的就不出现。

## 各项目接入

- **已接入**：Neon 库四表（MyFood foods/quotes、contacts 族记、friends 好友、outfits 穿搭）由 `bridge/watchers/push-neon.mjs` 全量幂等推送，手动跑 `node bridge/watchers/push-neon.mjs` 即可。
- **未接入**（blog / travel-articles / health-log）：接入手册见 `bridge/HANDBOOK.md`，含可照抄的推送模板与挂钩点。
