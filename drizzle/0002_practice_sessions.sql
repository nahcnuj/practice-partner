DROP TABLE entries;
--> statement-breakpoint
DROP TABLE entry_details;
--> statement-breakpoint
CREATE TABLE sessions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  mode TEXT NOT NULL,
  memo TEXT,
  duration_sec REAL NOT NULL,
  onset_count INTEGER NOT NULL,
  pause_count INTEGER NOT NULL,
  longest_pause_sec REAL NOT NULL,
  longest_stretch_sec REAL NOT NULL,
  low_ratio REAL NOT NULL,
  high_ratio REAL NOT NULL,
  tempo_bpm REAL,
  interval_cv REAL,
  heard TEXT NOT NULL,
  next_step TEXT NOT NULL,
  closing TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
