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
  // The meter this session's score and words were counted in:
  // quarter units per bar, time-signature denominator (2 for
  // 2/2), the first note's place in its bar, how much the
  // accents supported it, and whether it is the player's own
  // correction rather than an estimate. Null for sessions
  // before meters were stored, or when none could be read.
  meterBeatsPerBar: integer("meter_beats_per_bar"),
  meterBeatUnit: integer("meter_beat_unit"),
  meterPhase: integer("meter_phase"),
  meterConfidence: real("meter_confidence"),
  meterCorrected: integer("meter_corrected", { mode: "boolean" }),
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

// Small key-value settings that must survive an update: the
// auto-update toggle and the last update check's result
// (latest version seen, its notes, when it was checked, which
// version the side chat was already told about). See update.ts.
export const appSettings = sqliteTable("app_settings", {
  key: text("key").primaryKey(),
  value: text("value").notNull(),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});

// One update request (or new-version notice) handed to the side
// chat, mirroring chat_shares: pending until the relay agent
// confirms delivery, so a request that never arrives is shown
// as failed and can be retried instead of silently lost. A
// pending/delivered row for a version also stops the daily
// check, the banner button, and auto-update from stacking
// duplicate requests for the same version.
export const updateRequests = sqliteTable("update_requests", {
  attemptId: text("attempt_id").primaryKey(),
  fromVersion: text("from_version").notNull(),
  toVersion: text("to_version").notNull(),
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

// A meter the player taught us for one song (「小さな世界」は2/2).
// Estimation alone read that piece as 4/4 once and 3/4 the next
// time; once the player corrects it, the correction is kept here
// and used as the reading for every later session of the same
// song, and applied back to past sessions of it. pickupBeats is
// the taught pickup length in quarter units, when the player
// set it; null means the phase is read from each performance.
export const songMeters = sqliteTable("song_meters", {
  memo: text("memo").primaryKey(),
  // Quarter-note units per bar (4 for both 4/4 and 2/2).
  beatsPerBar: integer("beats_per_bar").notNull(),
  // Time-signature denominator: 2 for 2/2, 4 otherwise.
  beatUnit: integer("beat_unit").notNull(),
  pickupBeats: integer("pickup_beats"),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});
