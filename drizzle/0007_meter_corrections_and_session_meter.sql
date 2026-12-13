ALTER TABLE sessions ADD COLUMN meter_beats_per_bar INTEGER;
--> statement-breakpoint
ALTER TABLE sessions ADD COLUMN meter_beat_unit INTEGER;
--> statement-breakpoint
ALTER TABLE sessions ADD COLUMN meter_phase INTEGER;
--> statement-breakpoint
ALTER TABLE sessions ADD COLUMN meter_confidence REAL;
--> statement-breakpoint
ALTER TABLE sessions ADD COLUMN meter_corrected INTEGER;
--> statement-breakpoint
CREATE TABLE song_meters (
  memo TEXT PRIMARY KEY,
  beats_per_bar INTEGER NOT NULL,
  beat_unit INTEGER NOT NULL,
  pickup_beats INTEGER,
  updated_at INTEGER NOT NULL
);
