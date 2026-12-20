-- 他的档案 · facts 账本（Neon Postgres 版，2026-12-20 从 Cloudflare D1 迁来）
-- 与本地 bridge/server.js 同库同表；id 幂等 = sha1(source\0key\0fact).slice(0,20)。
-- key 是 Postgres 保留字，列名带引号；ts/created_at 用 bigint（JSON 往返回字符串，读侧转 Number）。
-- 建表仅迁移脚本 migrate-d1-to-neon.mjs 执行过；此文件存档 DDL 口径。
CREATE TABLE IF NOT EXISTS aigf_facts (
  id text PRIMARY KEY,
  source text NOT NULL,
  category text NOT NULL DEFAULT '',
  "key" text NOT NULL DEFAULT '',
  fact text NOT NULL,
  ts bigint NOT NULL,
  created_at bigint NOT NULL
);
CREATE INDEX IF NOT EXISTS aigf_facts_ts_idx ON aigf_facts (ts);
