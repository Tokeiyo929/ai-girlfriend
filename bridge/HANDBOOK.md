# 他的档案 · 项目接入手册

给其他个人项目接入「他的档案」用。接完效果：那边的数据变化自动流进 AI 女友小雅，聊天时按话题注入，她能答上关于你的真实问题。

**只推真实数据，一个字不许编。** 她宁可说「我不知道」，也不能说编的东西。

---

## 一、通用：SDK 用法（Node 脚本项目）

零依赖单文件，直接绝对路径 require，不用装包：

```js
const aigf = require("D:/GitHub/ai-girlfriend/bridge/sdk/aigf-sdk.js");

// 端点二选一（push 脚本里不 configure 时 SDK 读 env.AIGF_BRIDGE_BASE，缺省本地）：
aigf.configure({ bridge: "https://aigf.tuqingyu.xyz" }); // 公网 Worker（推荐，需 PIN）
aigf.configure({ bridge: "http://127.0.0.1:8787" });     // 本地调试（免 PIN）

aigf.facts([
  { source: "你的项目名", category: "分类", key: "唯一键", fact: "一句第三人称能读懂的陈述", ts: 1700000000000 },
  // …可以一次塞很多条，SDK 自动分批
]);
await aigf.flush(); // 脚本收尾冲一次（返回 false = 全没送出去，失败处理见下）
```

- `source`：项目标识，如 `"blog"`、`"travelarticles"`。
- `category` 必须是九桶之一：`body`身体 / `food`饮食 / `travel`足迹 / `work`工作 / `social`朋友 / `blog`作品 / `style`穿搭 / `contact`联络人 / `misc`近况兜底。
- `key`：同一条事实的稳定标识（如 `"post:27"`、`"trip:1"`），换 key = 换一条新事实。
- `fact`：**自包含**的一句陈述，别用项目内行话和 id，读的人不认识你的数据库。全角书名号/引号包住专有名词。
- `ts`：可选，毫秒时间戳，事实发生时间（有真实日期就带上）。
- **幂等**：同一 `(source, key, fact)` 推一万遍只存一遍。所以全量推放心推，重复的 added=0。
- bridge 没起时 SDK 退避重试，还不行就把事实还回队首等下次补——**脚本不用管失败**，打个警告继续跑即可。

前置（二选一，公网为主）：

- **公网 Worker**（推荐）：`https://aigf.tuqingyu.xyz`，X-Pin 鉴权。推送脚本以环境变量带 PIN：
  `AIGF_PIN=xxx node 你的推送.mjs`。本机直连 Cloudflare 被干扰时加代理：
  `NODE_USE_ENV_PROXY=1 HTTPS_PROXY=http://127.0.0.1:7897 AIGF_PIN=xxx node 你的推送.mjs`
- **本地 server**：本机跑着 `node D:/GitHub/ai-girlfriend/bridge/server.js`（默认 `http://127.0.0.1:8787`，免 PIN）。

## 二、Python 项目挂钩

Python 脚本在数据更新完成后 subprocess 调 Node 推送脚本，失败不影响主流程：

```python
import subprocess
try:
    subprocess.run(["node", r"D:\GitHub\ai-girlfriend\bridge\watchers\你的推送.mjs"],
                   timeout=60, capture_output=True)
except Exception:
    pass  # 幂等，下次再推也能补上
```

---

## 三、blog 接入（已接，2026-11-26）

数据源：`D:\GitHub\blog\posts-config.json`（26 篇文章的 title/excerpt/date/category/project）。

推送模板（照抄可跑，存成 `bridge/watchers/push-blog.mjs`）：

```js
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
const aigf = createRequire(import.meta.url)("D:/GitHub/ai-girlfriend/bridge/sdk/aigf-sdk.js");

const conf = JSON.parse(readFileSync("D:/GitHub/blog/posts-config.json", "utf-8"));
const facts = conf.posts.map((p) => {
  const cat = String(p.category || "").replace(/[\[\]]/g, "").trim();
  let fact = `他发布过技术文章《${p.title}》`;
  if (cat) fact += `，分类「${cat}」`;
  if (p.project) fact += `，关于项目「${p.project}」`;
  if (p.date) fact += `，发布于${p.date}`;
  return { source: "blog", category: "blog", key: "post:" + p.id, fact,
           ts: p.date ? new Date(p.date).getTime() : undefined };
});
aigf.facts(facts);
await aigf.flush();
console.log("[aigf] blog pushed:", facts.length);
```

挂钩点：`create_post.py` 发布成功后调上面的脚本（第二节模板）。可选加一条聚合事实：按 `project` 统计 `他给项目「X」写过N篇技术文章`（category `work`，key `blog-project:X`）。

## 四、travel-articles 接入（已接）

数据源：`D:\GitHub\travel-articles\journeys.json`（21 条真实行程：date/mode/from/to/no）+ `trips-config.json`（游记 title/date/location/spots）。

推送模板（照抄可跑，存成 `bridge/watchers/push-travel.mjs`）：

```js
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
const aigf = createRequire(import.meta.url)("D:/GitHub/ai-girlfriend/bridge/sdk/aigf-sdk.js");

const MODE = { train: "火车", flight: "飞机" };
const facts = [];
const j = JSON.parse(readFileSync("D:/GitHub/travel-articles/journeys.json", "utf-8"));
j.journeys.forEach((t, i) => {
  facts.push({
    source: "travelarticles", category: "travel",
    key: `journey:${t.date}:${i}`,
    fact: `他${t.date}乘${MODE[t.mode] || t.mode}从${t.from.name}到${t.to.name}${t.no ? `（${t.no}）` : ""}`,
    ts: new Date(t.date).getTime(),
  });
});
const c = JSON.parse(readFileSync("D:/GitHub/travel-articles/trips-config.json", "utf-8"));
for (const t of c.trips) {
  const spots = (t.spots || []).join("、");
  facts.push({
    source: "travelarticles", category: "travel", key: "trip:" + t.id,
    fact: `他写过游记《${t.title}》，地点${t.location}${spots ? `，去过${spots}` : ""}，${t.date}`,
    ts: new Date(t.date).getTime(),
  });
}
aigf.facts(facts);
await aigf.flush();
console.log("[aigf] travel pushed:", facts.length);
```

挂钩点已挂：`create_trip.py` 的 `build_trip` 末尾调 `notify_aigf()`（subprocess 模板，失败不影响主流程）。

## 五、health-log 接入（已接入）

数据源：手机 `wx.storage` 的 `body_records`（`{id, date, time, region, symptom, createTime}`），零云端。PC 拿不到，只能手机局域网直推。

已落地：health-log 查看页底部「同步他的档案」入口（`miniprogram/utils/aigf.js` + `pages/view/view.js`），点开弹窗填 bridge 地址（记住在 storage，默认 `http://127.0.0.1:8787`），全量聚合成事实直推；老版本分区代码由小程序自己迁移后再聚合。

做法要点（health-log 内已实现，参考）：

1. bridge 用局域网模式起：`node D:/GitHub/ai-girlfriend/bridge/server.js --lan`（只调试时开，注意隐私）。
2. 手机填电脑局域网 IP（如 `http://192.168.1.5:8787`），开发者工具里可用默认 `http://127.0.0.1:8787`；开发者工具需开「不校验合法域名」。
3. 点击同步时把全量记录转事实直推（`wx.request` POST `/facts`）：

```js
// region 中文标签从 utils/body.js 的分区表取（code → 中文名）
const records = require("../../utils/store").load();
const byRegion = {};
records.forEach((r) => { (byRegion[r.region] = byRegion[r.region] || []).push(r); });
const facts = Object.entries(byRegion).map(([code, list]) => {
  const recent = list.slice().sort((a, b) => (b.createTime || 0) - (a.createTime || 0))[0];
  return {
    source: "healthlog", category: "body", key: "body:" + code,
    fact: `他的${labelOf(code)}记过${list.length}次不舒服，最近一次${recent.date}，说的是「${recent.symptom}」`,
    ts: recent.createTime,
  };
});
wx.request({
  url: bridgeBase + "/facts", method: "POST",
  data: { facts }, fail: () => wx.showToast({ title: "bridge 未连上", icon: "none" }),
});
```

`/facts` 幂等：同一 region 的同一句话重复推不重复存；记录变了 fact 变了才会追加新现状。

---

## 已接入（参考成品）

- **blog**（2026-11-26）：`bridge/watchers/push-blog.mjs` 已按上节模板落地（加项目篇数聚合 + BOM 剥离），首推 29 条（26 篇文章 + 3 个项目聚合）；`create_post.py` 在发布成功和全量同步后自动调（subprocess 模板，失败静默）。
- Neon 库十三表已由 `bridge/watchers/push-neon.mjs` 接入（v1.429.13 全表收编：MyFood foods/quotes/ingredients/categories/music、contacts 族记、friends 好友、outfits 穿搭全家 outfit garments/连接表/灵感图、resume 履历、track_points 轨迹按天聚合，全量幂等 2100 条；outfit_meta 迁移标记/cleanup_log/track_points_backup_* 三张内部表不入档）。它复用 contacts-app 的 `@neondatabase/serverless` 与 MyFood `.env` 的 `DATABASE_URL`，并已挂 Windows 计划任务每日两次自动推（`bridge/watchers/install-schedule.ps1`，PIN 走 `.dev.vars`、直连失败自动带代理重试，详见 `bridge/README.md` 自动新鲜度节）——照抄接入的项目若也是「库写入无钩子」，挂同样的计划任务即可。
