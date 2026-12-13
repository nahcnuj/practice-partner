import { integer, real, sqliteTable, text } from "drizzle-orm/sqlite-core";

// One finished listening session. Only the language-ized summary of the
// performance is stored (duration, onsets, pauses, register balance) plus
// the coaching words it produced — never any audio.
export const sessions = sqliteTable("sessions", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  mode: text("mode", { enum: ["piano", "band", "voice", "other"] }).notNull(),
  memo: text("memo"),
  durationSec: real("duration_sec").notNull(),
  onsetCount: integer("onset_count").notNull(),
  pauseCount: integer("pause_count").notNull(),
  longestPauseSec: real("longest_pause_sec").notNull(),
  longestStretchSec: real("longest_stretch_sec").notNull(),
  lowRatio: real("low_ratio").notNull(),
  highRatio: real("high_ratio").notNull(),
  tempoBpm: real("tempo_bpm"),
  // Pitch contour in words (approximate note names and their movement),
  // the center of the verbalization; null for sessions before it existed.
  pitchContour: text("pitch_contour"),
  intervalCv: real("interval_cv"),
  heard: text("heard").notNull(),
  nextStep: text("next_step").notNull(),
  closing: text("closing").notNull(),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});

// One "チャットで話す" handoff attempt. The spawned background agent must
// confirm delivery back through confirmChatShare; until then the attempt
// stays pending and the UI keeps showing that it is still sending, so a
// handoff that never reaches chat is surfaced instead of silently lost.
export const chatShares = sqliteTable("chat_shares", {
  attemptId: text("attempt_id").primaryKey(),
  sessionId: integer("session_id").notNull(),
  taskId: text("task_id"),
  status: text("status", { enum: ["pending", "delivered", "failed"] }).notNull(),
  detail: text("detail"),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});
