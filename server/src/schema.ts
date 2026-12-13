import { integer, real, sqliteTable, text } from "drizzle-orm/sqlite-core";

// One finished listening session: the language-ized summary of the
// performance (duration, onsets, pauses, register balance) plus the
// coaching words it produced. Audio itself is stored only as an
// explicit debug recording (see recordings below), never by default
// in the session row.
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
  // Measure landmarks in words (全○小節、山は第○小節あたり),
  // counted from the notation at finish time (measures.ts) so the
  // records tab and the chat handoff can name a place by bar
  // number long after the notes themselves are gone. Null for
  // sessions before it existed, or when no meter could be read.
  measureSummary: text("measure_summary"),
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

// One debug recording of a practice session's microphone audio,
// kept only because the user explicitly asked for debug recording
// (a visible toggle, an on-screen recording indicator, and
// playback / download / delete in the records tab). The audio bytes
// live in ctx.blobs under blobKey; this row is the metadata and the
// link to the practice session it belongs to (null when detection
// heard too little to save a session — exactly the case a debug
// recording is most useful for).
export const recordings = sqliteTable("recordings", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  sessionId: integer("session_id"),
  blobKey: text("blob_key").notNull(),
  mimeType: text("mime_type").notNull(),
  sizeBytes: integer("size_bytes").notNull(),
  durationSec: real("duration_sec").notNull(),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});
