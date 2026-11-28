"use strict";

const storage = require("../platform/storage");
const http = require("../platform/http");

// 语义检索信号（v1.7.0，对齐 SillyTavern vectorized / mem0 multi-signal）：
// SiliconFlow bge-m3（免费档）把人物志各卷预埋成向量缓存本地，每轮把他的话嵌入
// 一次，cosine 召回最相关的卷。定位是关键词激活的「附加路径」——只在关键词一无所
// 获时补位（ST 原文：条目有关键词仍按关键词激活，向量负责关键词够不着的换说法）。
// 无 key / 请求失败一律静默返回空数组，聊天降级回关键词+轮换，永不阻塞、永不报错。

const KEY = "aigf_vec"; // 本地向量缓存 { v, n, len, at, items:[{id, vec}] }
const API = "https://api.siliconflow.cn/v1/embeddings";
const MODEL = "BAAI/bge-m3";
const VERSION = 1; // 卷文变了就 +1，触发重建缓存
const BATCH = 10; // 每请求嵌入卷数（一次首建约 7 个请求，之后全走本地）
const FLOOR = 0.45; // cosine 召回门槛：低于视为不相关，宁缺毋滥
const TOP = 3;

function cosine(a, b) {
  const n = Math.min(a.length, b.length);
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < n; i += 1) {
    dot += a[i] * b[i];
    na += a[i] * a[i];
    nb += b[i] * b[i];
  }
  if (!na || !nb) return 0;
  return dot / Math.sqrt(na * nb);
}

function cacheGet() {
  try {
    return storage.get(KEY) || null;
  } catch (e) {
    return null;
  }
}

function cachePut(data) {
  try {
    storage.set(KEY, data);
  } catch (e) {
    // 存不进去就不缓存：语义照常工作，只是每次多花首建的请求量
  }
}

// OpenAI 兼容 /embeddings：input 传数组返回同序向量。任何失败 resolve null。
// requestFn 可注入（smoke 用），默认平台 HTTP 适配器。
function embedBatch(texts, settings, requestFn) {
  return new Promise(function (resolve) {
    const req = requestFn || http.request;
    if (!req || !settings || !settings.siliconKey) return resolve(null);
    try {
      req({
      url: API,
      method: "POST",
      header: { "Content-Type": "application/json", Authorization: "Bearer " + settings.siliconKey },
      data: { model: MODEL, input: texts },
      success: function (res) {
        try {
          const arr = res.data.data; // { data: [{ index, embedding: [...] }] }
          if (!Array.isArray(arr) || arr.length !== texts.length) return resolve(null);
          const sorted = arr.slice().sort(function (a, b) { return (a.index || 0) - (b.index || 0); });
          const out = [];
          for (let i = 0; i < sorted.length; i += 1) {
            if (!Array.isArray(sorted[i].embedding)) return resolve(null);
            out.push(sorted[i].embedding);
          }
          resolve(out);
        } catch (e) {
          resolve(null);
        }
      },
      fail: function () { resolve(null); }
      });
    } catch (e) {
      resolve(null); // 连平台请求适配器都同步炸了也不能带崩聊天
    }
  });
}

// 首建/重建：全卷分批嵌入，任何一批失败就整体放弃（半套索引不如没有——召回会偏）
function buildAll(volumes, settings, requestFn) {
  const vecs = [];
  function step(s) {
    if (s >= volumes.length) return Promise.resolve(vecs);
    const batch = [];
    for (let i = s; i < volumes.length && i < s + BATCH; i += 1) {
      batch.push(volumes[i].text.slice(0, 4000)); // bge-m3 上限 8192 token，卷文千字级截断保平安
    }
    return embedBatch(batch, settings, requestFn).then(function (r) {
      if (!r) return null;
      for (let i = 0; i < r.length; i += 1) vecs.push(r[i]);
      return step(s + BATCH);
    });
  }
  return step(0);
}

// 主入口：返回与 trigger 最相关的 ≤3 个卷 id；没把握就空数组。
// volumes: [{id, text}]（persona 传入，避免本模块反向依赖 persona 造成环）
function pick(trigger, volumes, settings, requestFn) {
  if (!settings || !settings.siliconKey || !volumes || !volumes.length) return Promise.resolve([]);
  let total = 0;
  for (let i = 0; i < volumes.length; i += 1) total += volumes[i].text.length;
  const c = cacheGet();
  const fresh = c && c.v === VERSION && c.n === volumes.length && c.len === total && Array.isArray(c.items);
  const build = fresh ? Promise.resolve(c.items) : buildAll(volumes, settings, requestFn).then(function (vecs) {
    if (!vecs) return null;
    const items = [];
    for (let i = 0; i < volumes.length; i += 1) items.push({ id: volumes[i].id, vec: vecs[i] });
    cachePut({ v: VERSION, n: volumes.length, len: total, at: Date.now(), items: items });
    return items;
  });
  return build.then(function (index) {
    if (!index) return [];
    return embedBatch([String(trigger || "").slice(0, 512)], settings, requestFn).then(function (q) {
      if (!q || !q[0]) return [];
      const scored = [];
      for (let i = 0; i < index.length; i += 1) {
        scored.push({ id: index[i].id, score: cosine(q[0], index[i].vec) });
      }
      scored.sort(function (a, b) { return b.score - a.score; });
      const out = [];
      for (let i = 0; i < scored.length && out.length < TOP; i += 1) {
        if (scored[i].score >= FLOOR) out.push(scored[i].id);
      }
      return out;
    });
  });
}

module.exports = { KEY, API, MODEL, VERSION, BATCH, FLOOR, cosine, embedBatch, pick };
