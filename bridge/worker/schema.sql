-- 他的档案 · facts 账本（D1 版，与本地 server.js 的 facts.jsonl 同构）
CREATE TABLE IF NOT EXISTS facts (
  id TEXT PRIMARY KEY,
  source TEXT NOT NULL,
  category TEXT NOT NULL,
  key TEXT NOT NULL DEFAULT '',
  fact TEXT NOT NULL,
  ts INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS facts_ts_idx ON facts (ts);
