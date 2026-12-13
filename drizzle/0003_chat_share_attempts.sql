CREATE TABLE chat_shares (
  attempt_id TEXT PRIMARY KEY,
  session_id INTEGER NOT NULL,
  task_id TEXT,
  status TEXT NOT NULL,
  detail TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
