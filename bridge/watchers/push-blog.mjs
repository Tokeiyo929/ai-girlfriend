// blog → 他的档案：posts-config.json 全量幂等推送（26+ 篇文章 → blog 桶，按项目聚合成 work 桶一条）
// 零虚构：事实全部直译自 posts-config.json 的真实字段，一个字不编；重复推送幂等（added=0）
// 用法：node bridge/watchers/push-blog.mjs   （create_post.py 发布/同步成功后自动调）
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
const here = dirname(fileURLToPath(import.meta.url));
const aigf = createRequire(import.meta.url)(process.env.AIGF_SDK_PATH || resolve(here, "..", "sdk", "aigf-sdk.js"));
const sourcePath = process.env.AIGF_BLOG_CONFIG || resolve(here, "..", "..", "..", "blog", "posts-config.json");

// blog 库出过 BOM 事故，剥一下保险
const conf = JSON.parse(readFileSync(sourcePath, "utf-8").replace(/^\ufeff/, ""));

const facts = conf.posts.map((p) => {
  const cat = String(p.category || "").replace(/[\[\]]/g, "").trim();
  let fact = `他发布过技术文章《${p.title}》`;
  if (cat) fact += `，分类「${cat}」`;
  if (p.project) fact += `，关于项目「${p.project}」`;
  if (p.date) fact += `，发布于${p.date}`;
  return { source: "blog", category: "blog", key: "post:" + p.id, fact,
           ts: p.date ? new Date(p.date).getTime() : undefined };
});

// 聚合：按 project 统计篇数（篇数变了 fact 变了自动追加新现状，注入端每 key 取最新）
const byProject = new Map();
for (const p of conf.posts) {
  const proj = String(p.project || "").trim();
  if (proj) byProject.set(proj, (byProject.get(proj) || 0) + 1);
}
for (const [proj, n] of byProject) {
  facts.push({
    source: "blog", category: "work", key: "blog-project:" + proj,
    fact: `他给项目「${proj}」写过${n}篇技术文章`,
  });
}

aigf.facts(facts);
await aigf.flush();
console.log("[aigf] blog pushed:", facts.length,
  `(${conf.posts.length} 篇文章 + ${byProject.size} 个项目聚合)`);
