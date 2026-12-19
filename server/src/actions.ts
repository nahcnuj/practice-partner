// Actions for 練習相手 (one-tap practice companion).
//
// The client listens through the microphone and translates the performance
// into a small feature summary on-device (duration, note onsets, pauses,
// low/high register balance, pulse). No audio ever reaches the server.
// `finishSession` turns that summary into warm coaching words with
// ctx.inference and, for real microphone sessions, stores the summary and
// the words so the next visit can pick up from the previous "next step".

import { defineAction, z, type ActionsModule, type Ctx } from "@hatch/space-sdk";
import { desc, eq } from "drizzle-orm";
import * as schema from "./schema";
import {
buildCoachPrompt,
fallbackFeedback,
type PreviousPractice,
} from "./coaching";
import {
  meterLabel,
  summarizeMeasures,
  type MeasureMeter,
} from "./measures";
import {
confirmChatShare as confirmShareAttempt,
resolveShareStatus,
startChatShare,
type ShareAttempt,
type ShareStore,
type TaskLifecycle,
} from "./chat-share";
import {
  confirmUpdateRequest as confirmUpdateAttempt,
  decideUpdate,
  isNewerVersion,
  isNoticeAttempt,
  parseManifest,
  startUpdateRequest,
  type UpdateRequestAttempt,
  type UpdateRequestStore,
} from "./update";
import { APP_VERSION, UPDATE_MANIFEST_URL } from "./version";
import { shouldRunUpdateCheck } from "./updateCheck";

const modeSchema = z.enum(["piano", "band", "voice", "other"]);

const featuresSchema = z.object({
  durationSec: z.number().min(0).max(60 * 60 * 3),
  onsetCount: z.number().int().min(0).max(100000),
  pauseCount: z.number().int().min(0).max(10000),
  longestPauseSec: z.number().min(0).max(60 * 60),
  longestStretchSec: z.number().min(0).max(60 * 60 * 3),
  lowRatio: z.number().min(0).max(1),
  highRatio: z.number().min(0).max(1),
  tempoBpm: z.number().min(20).max(400).nullable(),
  intervalCv: z.number().min(0).max(5).nullable(),
  dynamicsCv: z.number().min(0).max(5).nullable(),
  firstSoundDelaySec: z.number().min(0).max(60 * 60),
  pitchContour: z.string().trim().max(600).nullable().default(null),
  // Per-note estimates for the feedback staff overlay and the
  // measure landmarks in the coaching words; the notes themselves
  // are not stored, only the landmark summary derived from them.
  // The limit matches SCORE_NOTE_LIMIT in client/src/audio.ts: a
  // smaller one cut the opening bars off a 97-second through-play.
  notes: z
    .array(
      z.object({
        midi: z.number().min(0).max(127),
        start: z.number().min(0).max(60 * 60 * 3),
        dur: z.number().min(0).max(60),
      }),
    )
    .max(960)
    .default([]),
  meter: z
    .object({
      // Quarter-note units per bar (4 for both 4/4 and 2/2).
      beatsPerBar: z.number().int().min(2).max(12),
      // Time-signature denominator: 2 for 2/2, 4 otherwise.
      beatUnit: z.union([z.literal(2), z.literal(4)]).default(4),
      confidence: z.number().min(0).max(1),
      phase: z.number().int().min(0).max(11).default(0),
      corrected: z.boolean().default(false),
    })
    .nullable()
    .default(null),
  // 弾き直し (retakes) detected on-device; the counting and the
  // words re-anchor at them instead of treating them as breaks.
  retakes: z
    .array(
      z.object({
        atSec: z.number().min(0).max(60 * 60 * 3),
        backToSec: z.number().min(0).max(60 * 60 * 3),
        atBeat: z.number().min(0).max(100000),
        backToBeat: z.number().min(0).max(100000),
        overlapBeats: z.number().min(0).max(10000),
        gapBeats: z.number().min(0).max(10000),
        connected: z.boolean(),
      }),
    )
    .max(8)
    .default([]),
});

type Features = z.infer<typeof featuresSchema>;
type Mode = z.infer<typeof modeSchema>;

const feedbackSchema = z.object({
  heard: z.string().min(1).max(600),
  nextStep: z.string().min(1).max(400),
  closing: z.string().min(1).max(200),
});

type Feedback = z.infer<typeof feedbackSchema>;

const sessionShape = z.object({
  id: z.number(),
  mode: modeSchema,
  memo: z.string().nullable(),
  durationSec: z.number(),
  onsetCount: z.number(),
  pauseCount: z.number(),
  longestPauseSec: z.number(),
  longestStretchSec: z.number(),
  lowRatio: z.number(),
  highRatio: z.number(),
  tempoBpm: z.number().nullable(),
  pitchContour: z.string().nullable(),
  measureSummary: z.string().nullable(),
  meter: z
    .object({
      beatsPerBar: z.number(),
      beatUnit: z.union([z.literal(2), z.literal(4)]),
      phase: z.number(),
      confidence: z.number(),
      corrected: z.boolean(),
      label: z.string(),
    })
    .nullable(),
  heard: z.string(),
  nextStep: z.string(),
  closing: z.string(),
  createdAt: z.string(),
});

function toSession(row: typeof schema.sessions.$inferSelect) {
  return {
    id: row.id,
    mode: row.mode,
    memo: row.memo,
    durationSec: row.durationSec,
    onsetCount: row.onsetCount,
    pauseCount: row.pauseCount,
    longestPauseSec: row.longestPauseSec,
    longestStretchSec: row.longestStretchSec,
    lowRatio: row.lowRatio,
    highRatio: row.highRatio,
    tempoBpm: row.tempoBpm,
    pitchContour: row.pitchContour,
    measureSummary: row.measureSummary,
    meter:
      row.meterBeatsPerBar != null
        ? {
            beatsPerBar: row.meterBeatsPerBar,
            beatUnit: (row.meterBeatUnit === 2 ? 2 : 4) as 2 | 4,
            phase: row.meterPhase ?? 0,
            confidence: row.meterConfidence ?? 0,
            corrected: row.meterCorrected ?? false,
            label: meterLabel({
              beatsPerBar: row.meterBeatsPerBar,
              beatUnit: row.meterBeatUnit === 2 ? 2 : 4,
              confidence: row.meterConfidence ?? 0,
              phase: row.meterPhase ?? 0,
            }),
          }
        : null,
    heard: row.heard,
    nextStep: row.nextStep,
    closing: row.closing,
    createdAt: row.createdAt.toISOString(),
  };
}

// Coaching words live in ./coaching (pure, unit-tested): title and
// practice shape first, a concrete way to turn the run into
// practice, never a list of note names. The model phrases it; the
// deterministic fallback is held to the same reading.
async function coach(
  ctx: Ctx,
  mode: Mode,
  memo: string | null,
  f: Features,
  previous: PreviousPractice | null,
  midPractice = false,
  targetPhrase: { label: string; startBar: number; endBar: number } | null = null,
): Promise<Feedback> {
  // Count the notation's measures from the same notes/tempo/meter
  // the score is written from, and hand them to the words, so a
  // place can be named 「第○小節」 (measures.ts).
  const withMeasures = {
    ...f,
    measures: summarizeMeasures({
      notes: f.notes,
      tempoBpm: f.tempoBpm,
      meter: f.meter,
      retakes: f.retakes,
    }),
  };
  try {
    return await ctx.inference.complete(
      buildCoachPrompt(mode, memo, withMeasures, previous, midPractice, targetPhrase),
      {
        schema: feedbackSchema,
        timeout_secs: 60,
      },
    );
  } catch {
    return fallbackFeedback(mode, memo, withMeasures, previous, midPractice, targetPhrase);
  }
}

function toPrevious(
  row: typeof schema.sessions.$inferSelect,
  sameSong: boolean,
): PreviousPractice {
  return {
    memo: row.memo,
    durationSec: row.durationSec,
    longestStretchSec: row.longestStretchSec,
    nextStep: row.nextStep,
    sameSong,
  };
}

// A meter the player taught us for one song. Once known it is
// the reading for that song — estimation alone read 「小さな
// 世界」 as 4/4 once and 3/4 the next time before the player
// said 「この曲は2/2だ」 — so finish/verbalize look it up by
// title and let it override the estimate's signature. The phase
// stays the performance's own unless a pickup length was taught.
interface SongMeterCorrection {
  beatsPerBar: number;
  beatUnit: 2 | 4;
  pickupBeats: number | null;
}

async function songMeterCorrection(
  ctx: Ctx,
  memo: string | null,
): Promise<SongMeterCorrection | null> {
  if (!memo) return null;
  const db = ctx.db<typeof schema>();
  const [row] = await db
    .select()
    .from(schema.songMeters)
    .where(eq(schema.songMeters.memo, memo))
    .limit(1);
  if (!row) return null;
  return {
    beatsPerBar: row.beatsPerBar,
    beatUnit: row.beatUnit === 2 ? 2 : 4,
    pickupBeats: row.pickupBeats,
  };
}

function applyCorrection(
  features: Features,
  correction: SongMeterCorrection | null,
): Features {
  if (!correction) return features;
  const estimated = features.meter;
  const phase =
    correction.pickupBeats != null
      ? (correction.beatsPerBar -
          (correction.pickupBeats % correction.beatsPerBar)) %
        correction.beatsPerBar
      : estimated && estimated.beatsPerBar === correction.beatsPerBar
        ? estimated.phase
        : (estimated?.phase ?? 0) % correction.beatsPerBar;
  return {
    ...features,
    meter: {
      beatsPerBar: correction.beatsPerBar,
      beatUnit: correction.beatUnit,
      confidence: 0.95,
      phase,
      corrected: true,
    },
  };
}

function meterColumns(meter: MeasureMeter | null) {
  return {
    meterBeatsPerBar: meter?.beatsPerBar ?? null,
    meterBeatUnit: meter ? (meter.beatUnit ?? 4) : null,
    meterPhase: meter?.phase ?? null,
    meterConfidence: meter?.confidence ?? null,
    meterCorrected: meter?.corrected ?? null,
  };
}

// Chat-share attempt storage, adapted to the pure logic in
// ./chat-share so tests can drive it with a test double.
function shareStore(ctx: Ctx): ShareStore {
  const db = ctx.db<typeof schema>();
  return {
    async insert(attempt) {
      await db.insert(schema.chatShares).values({
        attemptId: attempt.attemptId,
        sessionId: attempt.sessionId,
        taskId: attempt.taskId,
        status: attempt.status,
        detail: attempt.detail,
      });
    },
    async update(attemptId, patch) {
      await db
        .update(schema.chatShares)
        .set({ ...patch, updatedAt: new Date() })
        .where(eq(schema.chatShares.attemptId, attemptId));
    },
    async get(attemptId) {
      const [row] = await db
        .select()
        .from(schema.chatShares)
        .where(eq(schema.chatShares.attemptId, attemptId))
        .limit(1);
      if (!row) return null;
      const attempt: ShareAttempt = {
        attemptId: row.attemptId,
        sessionId: row.sessionId,
        taskId: row.taskId,
        status: row.status,
        detail: row.detail,
        createdAtMs: row.createdAt.getTime(),
      };
      return attempt;
    },
  };
}

// --- Auto-update (update.ts) ------------------------------------
//
// The Space checks version.json in the distribution repository.
// The client forces a check on open and again each morning around
// 9:00 (and when a closed Space wakes up); a non-forced caller is
// throttled to once per interval by shouldRunUpdateCheck. A newer
// version shows a banner; with auto-update on (the default) the
// update is requested from the side chat without a tap, otherwise
// the side chat is told once and the banner button requests it.
// The update itself is performed by the Muse in the side chat
// following the repository README — a Space cannot rewrite its
// own source.

const updateStateShape = z.object({
  currentVersion: z.string(),
  latestVersion: z.string().nullable(),
  notes: z.string().nullable(),
  updateAvailable: z.boolean(),
  autoUpdate: z.boolean(),
  lastCheckedAt: z.string().nullable(),
  checkError: z.string().nullable(),
  request: z
    .object({
      attemptId: z.string(),
      toVersion: z.string(),
      status: z.enum(["pending", "delivered", "failed"]),
      detail: z.string().nullable(),
    })
    .nullable(),
});

type UpdateState = z.infer<typeof updateStateShape>;

async function readSettings(ctx: Ctx): Promise<Map<string, string>> {
  const db = ctx.db<typeof schema>();
  const rows = await db.select().from(schema.appSettings);
  return new Map(rows.map((row) => [row.key, row.value]));
}

async function writeSettings(
  ctx: Ctx,
  entries: Record<string, string | null>,
): Promise<void> {
  const db = ctx.db<typeof schema>();
  for (const [key, value] of Object.entries(entries)) {
    if (value == null) {
      await db.delete(schema.appSettings).where(eq(schema.appSettings.key, key));
    } else {
      const [existing] = await db
        .select()
        .from(schema.appSettings)
        .where(eq(schema.appSettings.key, key))
        .limit(1);
      if (existing) {
        await db
          .update(schema.appSettings)
          .set({ value, updatedAt: new Date() })
          .where(eq(schema.appSettings.key, key));
      } else {
        await db.insert(schema.appSettings).values({ key, value });
      }
    }
  }
}

function updateRequestStore(ctx: Ctx): UpdateRequestStore {
  const db = ctx.db<typeof schema>();
  const toAttempt = (
    row: typeof schema.updateRequests.$inferSelect,
  ): UpdateRequestAttempt => ({
    attemptId: row.attemptId,
    fromVersion: row.fromVersion,
    toVersion: row.toVersion,
    taskId: row.taskId,
    status: row.status,
    detail: row.detail,
    createdAtMs: row.createdAt.getTime(),
  });
  return {
    async insert(attempt) {
      await db.insert(schema.updateRequests).values({
        attemptId: attempt.attemptId,
        fromVersion: attempt.fromVersion,
        toVersion: attempt.toVersion,
        taskId: attempt.taskId,
        status: attempt.status,
        detail: attempt.detail,
      });
    },
    async update(attemptId, patch) {
      await db
        .update(schema.updateRequests)
        .set({ ...patch, updatedAt: new Date() })
        .where(eq(schema.updateRequests.attemptId, attemptId));
    },
    async get(attemptId) {
      const [row] = await db
        .select()
        .from(schema.updateRequests)
        .where(eq(schema.updateRequests.attemptId, attemptId))
        .limit(1);
      return row ? toAttempt(row) : null;
    },
    async latestForVersion(toVersion) {
      const [row] = await db
        .select()
        .from(schema.updateRequests)
        .where(eq(schema.updateRequests.toVersion, toVersion))
        .orderBy(desc(schema.updateRequests.createdAt))
        .limit(1);
      return row ? toAttempt(row) : null;
    },
  };
}

async function buildUpdateState(ctx: Ctx): Promise<UpdateState> {
  const settings = await readSettings(ctx);
  const latestVersion = settings.get("update.latestVersion") ?? null;
  const updateAvailable =
    latestVersion != null && isNewerVersion(latestVersion, APP_VERSION);
  let request: UpdateState["request"] = null;
  if (updateAvailable && latestVersion) {
    const attempt = await updateRequestStore(ctx).latestForVersion(latestVersion);
    // A notice attempt is not an update request; don't show it
    // as one.
    if (attempt && !isNoticeAttempt(attempt)) {
      request = {
        attemptId: attempt.attemptId,
        toVersion: attempt.toVersion,
        status: attempt.status,
        detail: attempt.detail,
      };
    }
  }
  return {
    currentVersion: APP_VERSION,
    latestVersion,
    notes: settings.get("update.latestNotes") ?? null,
    updateAvailable,
    // Auto-update is on unless the player turned it off.
    autoUpdate: settings.get("update.auto") !== "0",
    lastCheckedAt: settings.get("update.lastCheckedAt") ?? null,
    checkError: settings.get("update.checkError") ?? null,
    request,
  };
}

/**
 * Fetch the manifest, remember the result, and act on it:
 * auto-request the update, or tell the side chat once. A failed
 * fetch only records the error — it never invents a version and
 * never clears a previously seen one.
 */
async function runUpdateCheck(ctx: Ctx, force: boolean): Promise<UpdateState> {
  const settings = await readSettings(ctx);
  const lastCheckedAt = settings.get("update.lastCheckedAt");
  if (
    !shouldRunUpdateCheck({
      force,
      lastCheckedAt,
      checkError: settings.get("update.checkError") ?? null,
    })
  ) {
    return buildUpdateState(ctx);
  }
  let manifest = null;
  let checkError: string | null = null;
  try {
    const response = await fetch(UPDATE_MANIFEST_URL, {
      headers: { accept: "application/json" },
      signal: AbortSignal.timeout(10_000),
    });
    if (!response.ok) {
      checkError = `確認できなかった（HTTP ${response.status}）`;
    } else {
      manifest = parseManifest(await response.text());
      if (!manifest) checkError = "新しいバージョンの情報を読めなかった";
    }
  } catch {
    checkError = "確認できなかった（通信エラー）";
  }
  const nowIso = new Date().toISOString();
  if (!manifest) {
    await writeSettings(ctx, {
      "update.lastCheckedAt": nowIso,
      "update.checkError": checkError,
    });
    return buildUpdateState(ctx);
  }
  await writeSettings(ctx, {
    "update.lastCheckedAt": nowIso,
    "update.checkError": null,
    "update.latestVersion": manifest.version,
    "update.latestNotes": manifest.notes,
  });

  const store = updateRequestStore(ctx);
  const existing = await store.latestForVersion(manifest.version);
  const decision = decideUpdate({
    currentVersion: APP_VERSION,
    latestVersion: manifest.version,
    autoUpdate: settings.get("update.auto") !== "0",
    notifiedVersion: settings.get("update.notifiedVersion") ?? null,
    hasActiveRequest:
      existing != null &&
      existing.status !== "failed" &&
      !isNoticeAttempt(existing),
  });
  if (decision === "auto-request" || decision === "notify") {
    const result = await startUpdateRequest(
      {
        store,
        spawn: (message, options) => ctx.agent.spawnTask(message, options),
        now: () => Date.now(),
        random: () => Math.random().toString(36).slice(2, 8),
      },
      {
        toVersion: manifest.version,
        notes: manifest.notes,
        kind: decision === "notify" ? "notice" : "update",
        automatic: decision === "auto-request",
      },
    );
    if (result.ok && decision === "notify") {
      await writeSettings(ctx, { "update.notifiedVersion": manifest.version });
    }
    ctx.invalidateQueries();
  }
  return buildUpdateState(ctx);
}

export const Actions = {
  listSessions: defineAction({
    description: "Lists past practice sessions with their coaching words, newest first, plus totals.",
    request: z.object({
      limit: z.number().int().positive().max(100).default(30),
    }),
    response: z.object({
      sessions: z.array(sessionShape),
      totalSessions: z.number(),
      totalMinutes: z.number(),
      // Every distinct song/memo ever practiced, most recent first, so
      // the start form can offer them as choices that pile up over time.
      songs: z.array(
        z.object({
          memo: z.string(),
          mode: modeSchema,
          count: z.number(),
          lastAt: z.string(),
          // A meter the player taught us for this song, used as
          // the reading next time it is practiced.
          meter: z
            .object({
              beatsPerBar: z.number(),
              beatUnit: z.union([z.literal(2), z.literal(4)]),
              pickupBeats: z.number().nullable(),
              label: z.string(),
            })
            .nullable(),
        }),
      ),
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const rows = await db
        .select()
        .from(schema.sessions)
        .orderBy(desc(schema.sessions.id))
        .limit(args.limit);
      const all = await db
        .select()
        .from(schema.sessions)
        .orderBy(desc(schema.sessions.id));
      const corrections = await db.select().from(schema.songMeters);
      const correctionByMemo = new Map(
        corrections.map((row) => [row.memo, row]),
      );
      const songs: {
        memo: string;
        mode: Mode;
        count: number;
        lastAt: string;
        meter: {
          beatsPerBar: number;
          beatUnit: 2 | 4;
          pickupBeats: number | null;
          label: string;
        } | null;
      }[] = [];
      for (const row of all) {
        const memo = row.memo?.trim();
        if (!memo) continue;
        const existing = songs.find((song) => song.memo === memo);
        if (existing) {
          existing.count += 1;
        } else {
          const correction = correctionByMemo.get(memo);
          songs.push({
            memo,
            mode: row.mode,
            count: 1,
            lastAt: row.createdAt.toISOString(),
            meter: correction
              ? {
                  beatsPerBar: correction.beatsPerBar,
                  beatUnit: correction.beatUnit === 2 ? 2 : 4,
                  pickupBeats: correction.pickupBeats,
                  label: meterLabel({
                    beatsPerBar: correction.beatsPerBar,
                    beatUnit: correction.beatUnit === 2 ? 2 : 4,
                    confidence: 0.95,
                    phase: 0,
                  }),
                }
              : null,
          });
        }
      }
      return {
        sessions: rows.map(toSession),
        totalSessions: all.length,
        totalMinutes: Math.round(all.reduce((sum, r) => sum + r.durationSec, 0) / 60),
        songs,
      };
    },
  }),

  verbalizeSegment: defineAction({
    description:
      "Turns one mid-practice segment summary into brief coaching words while listening continues; nothing is stored.",
    request: z.object({
      mode: modeSchema,
      memo: z.string().trim().max(120).nullable().default(null),
      features: featuresSchema,
      segmentIndex: z.number().int().min(1).max(1000),
      previousNextStep: z.string().trim().max(400).nullable().default(null),
    }),
    response: z.object({
      feedback: feedbackSchema,
    }),
    async handler(ctx, args) {
      const memo = args.memo?.trim() ? args.memo.trim() : null;
      const previous: PreviousPractice | null = args.previousNextStep
        ? {
            memo,
            durationSec: 0,
            longestStretchSec: 0,
            nextStep: args.previousNextStep,
            sameSong: false,
          }
        : null;
      const features = applyCorrection(
        args.features,
        await songMeterCorrection(ctx, memo),
      );
      const feedback = await coach(ctx, args.mode, memo, features, previous, true);
      return { feedback };
    },
  }),

  finishSession: defineAction({
    description:
      "Turns an on-device performance summary into coaching words and stores the session (demo summaries are not stored).",
    request: z.object({
      source: z.enum(["mic", "demo"]),
      mode: modeSchema,
      memo: z.string().trim().max(120).nullable().default(null),
      features: featuresSchema,
      // When the run was a take of a chosen phrase, the words
      // should read that phrase (its label and bars), not the
      // whole-song shape.
      targetPhrase: z
        .object({
          label: z.string().trim().max(80),
          startBar: z.number().int().min(1).max(10000),
          endBar: z.number().int().min(1).max(10000),
        })
        .nullable()
        .default(null),
    }),
    response: z.object({
      feedback: feedbackSchema,
      saved: z.boolean(),
      session: sessionShape.nullable(),
      // Measure landmarks in words, also for a demo run that is
      // not stored, so the result screen can name the mountain's
      // bar even when the coaching words are phrased loosely.
      measureSummary: z.string().nullable(),
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const memo = args.memo?.trim() ? args.memo.trim() : null;

      // Compare against the previous session of the same piece
      // when the title is known — "短い確認から通しへ" is the change
      // worth naming. Only without a title does the latest session
      // of any kind stand in.
      let previous: PreviousPractice | null = null;
      if (memo) {
        const [sameSong] = await db
          .select()
          .from(schema.sessions)
          .where(eq(schema.sessions.memo, memo))
          .orderBy(desc(schema.sessions.id))
          .limit(1);
        if (sameSong) previous = toPrevious(sameSong, true);
      } else {
        const [latest] = await db
          .select()
          .from(schema.sessions)
          .orderBy(desc(schema.sessions.id))
          .limit(1);
        if (latest) previous = toPrevious(latest, false);
      }

      const features = applyCorrection(
        args.features,
        await songMeterCorrection(ctx, memo),
      );
      const feedback = await coach(ctx, args.mode, memo, features, previous, false, args.targetPhrase);

      if (args.source === "demo") {
        return {
          feedback,
          saved: false,
          session: null,
          measureSummary:
            summarizeMeasures({
              notes: features.notes,
              tempoBpm: features.tempoBpm,
              meter: features.meter,
              retakes: features.retakes,
            })?.text ?? null,
        };
      }

      const f = features;
      const [inserted] = await db
        .insert(schema.sessions)
        .values({
          mode: args.mode,
          memo,
          durationSec: f.durationSec,
          onsetCount: f.onsetCount,
          pauseCount: f.pauseCount,
          longestPauseSec: f.longestPauseSec,
          longestStretchSec: f.longestStretchSec,
          lowRatio: f.lowRatio,
          highRatio: f.highRatio,
          tempoBpm: f.tempoBpm,
          pitchContour: f.pitchContour,
          measureSummary:
            summarizeMeasures({
              notes: f.notes,
              tempoBpm: f.tempoBpm,
              meter: f.meter,
              retakes: f.retakes,
            })?.text ?? null,
          intervalCv: f.intervalCv,
          ...meterColumns(f.meter),
          heard: feedback.heard,
          nextStep: feedback.nextStep,
          closing: feedback.closing,
        })
        .returning();
      ctx.invalidateQueries();
      return {
        feedback,
        saved: true,
        session: inserted ? toSession(inserted) : null,
        measureSummary: inserted?.measureSummary ?? null,
      };
    },
  }),

  // Manual, one-shot handoff: the user taps "チャットで話す" after a
  // session (or on a past record) and Muse picks the summary up in
  // the side chat. Never fired automatically per segment — the
  // conversation should not fill up while the user is playing.
  // The delivery logic (attempt recording, relay message, status
  // resolution) lives in ./chat-share and is unit-tested with the
  // external send replaced by a double; this action only wires it
  // to the database and ctx.agent.spawnTask.
  shareSessionToChat: defineAction({
    description:
      "Hands one saved practice session's verbalized summary to Muse in the side chat so the user can talk it over there; only runs when the user asks. Returns an attempt id whose delivery can be polled. Set test to label the message as a delivery test.",
    request: z.object({
      id: z.number().int().positive(),
      test: z.boolean().default(false),
    }),
    response: z.object({
      ok: z.boolean(),
      attemptId: z.string().nullable(),
      error: z.string().nullable(),
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const [row] = await db
        .select()
        .from(schema.sessions)
        .where(eq(schema.sessions.id, args.id))
        .limit(1);
      if (!row) {
        return { ok: false, attemptId: null, error: "その記録が見つからなかった。" };
      }
      return startChatShare(
        {
          store: shareStore(ctx),
          spawn: (message, options) => ctx.agent.spawnTask(message, options),
          now: () => Date.now(),
          random: () => Math.random().toString(36).slice(2, 8),
        },
        row,
        { test: args.test },
      );
    },
  }),

  // Called by the spawned handoff agent once it has (or has not)
  // reached the chat. This is the only signal that turns "sending"
  // into "delivered" on screen.
  confirmChatShare: defineAction({
    description:
      "Records whether a chat handoff attempt actually reached the chat; called by the background handoff agent.",
    request: z.object({
      attemptId: z.string().min(1).max(120),
      delivered: z.boolean(),
      detail: z.string().trim().max(300).nullable().default(null),
    }),
    response: z.object({ ok: z.boolean() }),
    async handler(ctx, args) {
      const ok = await confirmShareAttempt(
        shareStore(ctx),
        args.attemptId,
        args.delivered,
        args.detail,
      );
      if (ok) ctx.invalidateQueries();
      return { ok };
    },
  }),

  getChatShareStatus: defineAction({
    description: "Reports whether a chat handoff attempt is still sending, delivered, or failed.",
    request: z.object({
      attemptId: z.string().min(1).max(120),
    }),
    response: z.object({
      status: z.enum(["pending", "delivered", "failed", "unknown"]),
      detail: z.string().nullable(),
    }),
    async handler(ctx, args) {
      const store = shareStore(ctx);
      const attempt = await store.get(args.attemptId);
      let taskStatus: TaskLifecycle = null;
      if (attempt?.status === "pending" && attempt.taskId) {
        // If the background agent ended without confirming, the
        // handoff is not coming: fail it now so the UI can offer a
        // re-send instead of spinning until the client-side timeout.
        try {
          const task = await ctx.agent.status(attempt.taskId);
          taskStatus = task.status;
        } catch {
          // Status lookup is best-effort; the timeout still applies.
        }
      }
      const resolved = resolveShareStatus(attempt, taskStatus, Date.now());
      if (resolved.persistFailed && attempt) {
        await store.update(attempt.attemptId, {
          status: "failed",
          detail: resolved.detail,
        });
      }
      return { status: resolved.status, detail: resolved.detail };
    },
  }),

  // Diagnosis for the handoff chain: recent attempts with their
  // status and failure detail, so a send that did not arrive can be
  // traced instead of guessed at.
  listChatShares: defineAction({
    description:
      "Lists recent chat handoff attempts with status and failure detail, newest first, for diagnosing delivery.",
    request: z.object({
      limit: z.number().int().positive().max(50).default(10),
    }),
    response: z.object({
      shares: z.array(
        z.object({
          attemptId: z.string(),
          sessionId: z.number(),
          status: z.enum(["pending", "delivered", "failed"]),
          detail: z.string().nullable(),
          hasTask: z.boolean(),
          createdAt: z.string(),
          updatedAt: z.string(),
        }),
      ),
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const rows = await db
        .select()
        .from(schema.chatShares)
        .orderBy(desc(schema.chatShares.createdAt))
        .limit(args.limit);
      return {
        shares: rows.map((row) => ({
          attemptId: row.attemptId,
          sessionId: row.sessionId,
          status: row.status,
          detail: row.detail,
          hasTask: row.taskId != null,
          createdAt: row.createdAt.toISOString(),
          updatedAt: row.updatedAt.toISOString(),
        })),
      };
    },
  }),

  updateMemo: defineAction({
    description: "Updates the song name or memo attached to a past practice session.",
    request: z.object({
      id: z.number().int().positive(),
      memo: z.string().trim().max(120),
    }),
    response: z.object({ ok: z.boolean() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      await db
        .update(schema.sessions)
        .set({ memo: args.memo.trim() ? args.memo.trim() : null })
        .where(eq(schema.sessions.id, args.id));
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  // A session saved before measure summaries existed gains one
  // when its recording is re-analysed in the records tab:
  // the client sends the re-derived summary, the server counts
  // the measures itself (never trusting a client-written text),
  // and only fills a missing summary — a summary counted at
  // finish time from the live session is never overwritten by a
  // later re-analysis, whose tempo/meter reading can differ a
  // little from the original.
  fillMeasureSummary: defineAction({
    description:
      "Counts measure landmarks from a re-analysed recording summary and fills them into a past session that has none yet; a taught meter correction for the song overrides the estimate and refreshes the summary.",
    request: z.object({
      id: z.number().int().positive(),
      features: featuresSchema,
    }),
    response: z.object({
      ok: z.boolean(),
      measureSummary: z.string().nullable(),
      updated: z.boolean(),
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const [row] = await db
        .select()
        .from(schema.sessions)
        .where(eq(schema.sessions.id, args.id))
        .limit(1);
      if (!row) return { ok: false, measureSummary: null, updated: false };
      const correction = await songMeterCorrection(ctx, row.memo);
      if (row.measureSummary && !correction) {
        return { ok: true, measureSummary: row.measureSummary, updated: false };
      }
      const features = applyCorrection(args.features, correction);
      const summary = summarizeMeasures({
        notes: features.notes,
        tempoBpm: features.tempoBpm,
        meter: features.meter,
        retakes: features.retakes,
      });
      if (!summary) return { ok: true, measureSummary: null, updated: false };
      await db
        .update(schema.sessions)
        .set({
          measureSummary: summary.text,
          ...meterColumns(features.meter),
        })
        .where(eq(schema.sessions.id, args.id));
      ctx.invalidateQueries();
      return { ok: true, measureSummary: summary.text, updated: true };
    },
  }),

  // The player teaches us the meter (「この曲は2/2だ」). The
  // correction is kept for the song, applied to this session's
  // counting and words right away — measure total, the
  // mountain's bar, and the coaching material all re-derived
  // under the taught meter — and the client applies it to past
  // sessions of the same song by re-analysing their
  // recordings and calling this for each. A session without
  // features at hand (no recording to re-analyse) still gets
  // the corrected meter recorded; its old summary text is left
  // untouched rather than rewritten from nothing.
  applyMeterCorrection: defineAction({
    description:
      "Records a player-taught meter correction for a song, re-counts one session's measures under it, and regenerates its coaching words from the corrected notation.",
    request: z.object({
      sessionId: z.number().int().positive().nullable().default(null),
      memo: z.string().trim().max(120).nullable().default(null),
      meter: z.object({
        // Quarter-note units per bar: 4 for 2/2 and 4/4, 3 for
        // 3/4, 2 for 2/4.
        beatsPerBar: z.number().int().min(2).max(4),
        beatUnit: z.union([z.literal(2), z.literal(4)]),
        // Taught pickup length in quarter units; null reads the
        // phase from the performance.
        pickupBeats: z.number().int().min(0).max(3).nullable().default(null),
        // Phase read on-device from this performance's accents,
        // when the client has them; otherwise estimated here
        // from the notes' weight on downbeats is not possible
        // without the notes, so features carry their own meter.
        phase: z.number().int().min(0).max(3).nullable().default(null),
      }),
      features: featuresSchema.nullable().default(null),
    }),
    response: z.object({
      ok: z.boolean(),
      feedback: feedbackSchema.nullable(),
      measureSummary: z.string().nullable(),
      session: sessionShape.nullable(),
      // True when measures/words were re-derived; false when
      // only the corrected meter was recorded (no features).
      rederived: z.boolean(),
      error: z.string().nullable(),
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const memo = args.memo?.trim() ? args.memo.trim() : null;
      // 2/2 is the only half-note-beat meter offered; a beatUnit
      // of 2 with any other bar length is not a signature we
      // write, so it is read as the quarter-beat meter of that
      // length rather than stored as nonsense.
      const beatUnit: 2 | 4 =
        args.meter.beatUnit === 2 && args.meter.beatsPerBar === 4 ? 2 : 4;
      const correction: SongMeterCorrection = {
        beatsPerBar: args.meter.beatsPerBar,
        beatUnit,
        pickupBeats: args.meter.pickupBeats,
      };
      if (memo) {
        const existing = await songMeterCorrection(ctx, memo);
        if (existing) {
          await db
            .update(schema.songMeters)
            .set({
              beatsPerBar: correction.beatsPerBar,
              beatUnit: correction.beatUnit,
              pickupBeats: correction.pickupBeats,
              updatedAt: new Date(),
            })
            .where(eq(schema.songMeters.memo, memo));
        } else {
          await db.insert(schema.songMeters).values({
            memo,
            beatsPerBar: correction.beatsPerBar,
            beatUnit: correction.beatUnit,
            pickupBeats: correction.pickupBeats,
          });
        }
      }

      if (args.sessionId == null) {
        ctx.invalidateQueries();
        return {
          ok: true,
          feedback: null,
          measureSummary: null,
          session: null,
          rederived: false,
          error: null,
        };
      }
      const [row] = await db
        .select()
        .from(schema.sessions)
        .where(eq(schema.sessions.id, args.sessionId))
        .limit(1);
      if (!row) {
        return {
          ok: false,
          feedback: null,
          measureSummary: null,
          session: null,
          rederived: false,
          error: "その記録が見つからなかった。",
        };
      }

      if (!args.features) {
        const phase =
          correction.pickupBeats != null
            ? (correction.beatsPerBar -
                (correction.pickupBeats % correction.beatsPerBar)) %
              correction.beatsPerBar
            : (args.meter.phase ?? row.meterPhase ?? 0) %
              correction.beatsPerBar;
        const [updated] = await db
          .update(schema.sessions)
          .set(
            meterColumns({
              beatsPerBar: correction.beatsPerBar,
              beatUnit: correction.beatUnit,
              confidence: 0.95,
              phase,
              corrected: true,
            }),
          )
          .where(eq(schema.sessions.id, args.sessionId))
          .returning();
        ctx.invalidateQueries();
        return {
          ok: true,
          feedback: null,
          measureSummary: updated?.measureSummary ?? null,
          session: updated ? toSession(updated) : null,
          rederived: false,
          error: null,
        };
      }

      // The client may already have read the phase from this
      // performance's accents under the corrected bar length;
      // prefer it over the estimate's phase when no pickup was
      // taught.
      const withPhase: Features =
        args.meter.phase != null && args.features.meter
          ? {
              ...args.features,
              meter: { ...args.features.meter, phase: args.meter.phase },
            }
          : args.features;
      const features = applyCorrection(withPhase, correction);
      const summary = summarizeMeasures({
        notes: features.notes,
        tempoBpm: features.tempoBpm,
        meter: features.meter,
        retakes: features.retakes,
      });

      // Previous session of the same song, excluding this one,
      // so the regenerated words keep their comparison honest.
      let previous: PreviousPractice | null = null;
      if (row.memo) {
        const sameSong = await db
          .select()
          .from(schema.sessions)
          .where(eq(schema.sessions.memo, row.memo))
          .orderBy(desc(schema.sessions.id));
        const prevRow = sameSong.find((entry) => entry.id !== row.id);
        if (prevRow) previous = toPrevious(prevRow, true);
      }
      const feedback = await coach(ctx, row.mode, row.memo, features, previous);
      const [updated] = await db
        .update(schema.sessions)
        .set({
          measureSummary: summary?.text ?? row.measureSummary,
          tempoBpm: features.tempoBpm ?? row.tempoBpm,
          pitchContour: features.pitchContour ?? row.pitchContour,
          ...meterColumns(features.meter),
          heard: feedback.heard,
          nextStep: feedback.nextStep,
          closing: feedback.closing,
        })
        .where(eq(schema.sessions.id, args.sessionId))
        .returning();
      ctx.invalidateQueries();
      return {
        ok: true,
        feedback,
        measureSummary: updated?.measureSummary ?? null,
        session: updated ? toSession(updated) : null,
        rederived: true,
        error: null,
      };
    },
  }),

  // Auto-update check. The client calls this on open (throttled
  // server-side) and a daily schedule calls it with force, so a
  // new release is noticed even if the Space is never opened.
  // With auto-update on, finding a newer version requests the
  // update from the side chat immediately; otherwise the side
  // chat is told once per version.
  checkForUpdate: defineAction({
    description:
      "Checks the distribution repository for a newer version of this Space and, when auto-update is on, requests the update from the side chat; run daily by schedule and on open.",
    request: z.object({
      force: z.boolean().default(false),
    }),
    response: z.object({ state: updateStateShape }),
    async handler(ctx, args) {
      return { state: await runUpdateCheck(ctx, args.force) };
    },
  }),

  getUpdateState: defineAction({
    description:
      "Reports the installed version, the newest version seen, and the auto-update setting without fetching anything.",
    request: z.object({}),
    response: z.object({ state: updateStateShape }),
    async handler(ctx) {
      return { state: await buildUpdateState(ctx) };
    },
  }),

  setAutoUpdate: defineAction({
    description:
      "Turns automatic updating on or off; turning it on checks right away and requests a pending update if one is waiting.",
    request: z.object({ enabled: z.boolean() }),
    response: z.object({ state: updateStateShape }),
    async handler(ctx, args) {
      await writeSettings(ctx, { "update.auto": args.enabled ? "1" : "0" });
      ctx.invalidateQueries();
      // Turning it on with an update already waiting should not
      // need another tap: check (forced) and let the decision
      // start the request.
      return {
        state: args.enabled
          ? await runUpdateCheck(ctx, true)
          : await buildUpdateState(ctx),
      };
    },
  }),

  // Manual request from the banner button. Re-checks first so a
  // stale banner cannot request a version that is no longer the
  // newest, then hands the request to the side chat.
  requestUpdate: defineAction({
    description:
      "Requests updating this Space to the newest released version via the side chat, preserving practice records.",
    request: z.object({}),
    response: z.object({
      ok: z.boolean(),
      attemptId: z.string().nullable(),
      error: z.string().nullable(),
      state: updateStateShape,
    }),
    async handler(ctx) {
      const state = await runUpdateCheck(ctx, true);
      if (!state.updateAvailable || !state.latestVersion) {
        return {
          ok: false,
          attemptId: null,
          error: "今のバージョンが最新だよ。",
          state,
        };
      }
      const result = await startUpdateRequest(
        {
          store: updateRequestStore(ctx),
          spawn: (message, options) => ctx.agent.spawnTask(message, options),
          now: () => Date.now(),
          random: () => Math.random().toString(36).slice(2, 8),
        },
        { toVersion: state.latestVersion, notes: state.notes, kind: "update" },
      );
      ctx.invalidateQueries();
      return {
        ok: result.ok,
        attemptId: result.attemptId,
        error: result.error,
        state: await buildUpdateState(ctx),
      };
    },
  }),

  // Called by the relay agent once the request (or notice) has
  // reached the side chat — the same confirmation contract as
  // confirmChatShare.
  confirmUpdateRequest: defineAction({
    description:
      "Records whether an update request or new-version notice actually reached the side chat; called by the background relay agent.",
    request: z.object({
      attemptId: z.string().min(1).max(120),
      delivered: z.boolean(),
      detail: z.string().trim().max(300).nullable().default(null),
    }),
    response: z.object({ ok: z.boolean() }),
    async handler(ctx, args) {
      const ok = await confirmUpdateAttempt(
        updateRequestStore(ctx),
        args.attemptId,
        args.delivered,
        args.detail,
      );
      if (ok) ctx.invalidateQueries();
      return { ok };
    },
  }),

  getUpdateRequestStatus: defineAction({
    description:
      "Reports whether an update request is still being handed over, delivered to the side chat, or failed.",
    request: z.object({
      attemptId: z.string().min(1).max(120),
    }),
    response: z.object({
      status: z.enum(["pending", "delivered", "failed", "unknown"]),
      detail: z.string().nullable(),
    }),
    async handler(ctx, args) {
      const store = updateRequestStore(ctx);
      const attempt = await store.get(args.attemptId);
      let taskStatus: TaskLifecycle = null;
      if (attempt?.status === "pending" && attempt.taskId) {
        try {
          const task = await ctx.agent.status(attempt.taskId);
          taskStatus = task.status;
        } catch {
          // Status lookup is best-effort; the timeout still applies.
        }
      }
      // Same pending resolution as a chat share: a failed or
      // vanished relay task fails the attempt so the UI can
      // offer a retry; a completed one stays pending while the
      // handoff is confirmed.
      const resolved = resolveShareStatus(
        attempt
          ? {
              attemptId: attempt.attemptId,
              sessionId: 0,
              taskId: attempt.taskId,
              status: attempt.status,
              detail: attempt.detail,
              createdAtMs: attempt.createdAtMs,
            }
          : null,
        taskStatus,
        Date.now(),
      );
      if (resolved.persistFailed && attempt) {
        await store.update(attempt.attemptId, {
          status: "failed",
          detail: resolved.detail,
        });
      }
      return { status: resolved.status, detail: resolved.detail };
    },
  }),

  deleteSession: defineAction({
    description: "Deletes one past practice session record and its recording, if any.",
    request: z.object({ id: z.number().int().positive() }),
    response: z.object({ ok: z.boolean() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const linked = await db
        .select()
        .from(schema.recordings)
        .where(eq(schema.recordings.sessionId, args.id));
      for (const recording of linked) {
        await ctx.blobs.delete(recording.blobKey).catch(() => undefined);
      }
      await db
        .delete(schema.recordings)
        .where(eq(schema.recordings.sessionId, args.id));
      await db.delete(schema.sessions).where(eq(schema.sessions.id, args.id));
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  // Recording: called at the end of every mic session
  // (recording is always on; there is no toggle). The audio is
  // blob linked to the practice session it belongs to, so a
  // detection miss can be checked against what was actually played.
  saveRecording: defineAction({
    description:
      "Stores one recording of a practice session's microphone audio, linked to its session record when there is one.",
    request: z.object({
      sessionId: z.number().int().positive().nullable().default(null),
      dataBase64: z.string().min(1).max(24_000_000),
      mimeType: z.string().trim().min(1).max(80),
      durationSec: z.number().min(0).max(60 * 60 * 3),
    }),
    response: z.object({
      ok: z.boolean(),
      recording: z
        .object({
          id: z.number(),
          sessionId: z.number().nullable(),
          mimeType: z.string(),
          sizeBytes: z.number(),
          durationSec: z.number(),
          createdAt: z.string(),
          url: z.string(),
        })
        .nullable(),
      error: z.string().nullable(),
    }),
    async handler(ctx, args) {
      if (!args.mimeType.startsWith("audio/")) {
        return { ok: false, recording: null, error: "音声ファイルではないみたい。" };
      }
      const binary = atob(args.dataBase64);
      const bytes = new Uint8Array(binary.length);
      for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
      const ext = args.mimeType.includes("mp4")
        ? "m4a"
        : args.mimeType.includes("ogg")
          ? "ogg"
          : "webm";
      const blobKey = `debug-recordings/${Date.now()}-${Math.random()
        .toString(36)
        .slice(2, 10)}.${ext}`;
      await ctx.blobs.put(blobKey, bytes, { contentType: args.mimeType });
      const db = ctx.db<typeof schema>();
      const [inserted] = await db
        .insert(schema.recordings)
        .values({
          sessionId: args.sessionId,
          blobKey,
          mimeType: args.mimeType,
          sizeBytes: bytes.length,
          durationSec: args.durationSec,
        })
        .returning();
      ctx.invalidateQueries();
      if (!inserted) return { ok: false, recording: null, error: "録音を保存できなかった。" };
      return {
        ok: true,
        recording: {
          id: inserted.id,
          sessionId: inserted.sessionId,
          mimeType: inserted.mimeType,
          sizeBytes: inserted.sizeBytes,
          durationSec: inserted.durationSec,
          createdAt: inserted.createdAt.toISOString(),
          url: await ctx.blobs.getUrl(blobKey),
        },
        error: null,
      };
    },
  }),

  listRecordings: defineAction({
    description:
      "Lists saved recordings with playback URLs, newest first, each linked to its practice session when there is one.",
    request: z.object({
      limit: z.number().int().positive().max(100).default(50),
    }),
    response: z.object({
      recordings: z.array(
        z.object({
          id: z.number(),
          sessionId: z.number().nullable(),
          mimeType: z.string(),
          sizeBytes: z.number(),
          durationSec: z.number(),
          createdAt: z.string(),
          url: z.string(),
        }),
      ),
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const rows = await db
        .select()
        .from(schema.recordings)
        .orderBy(desc(schema.recordings.id))
        .limit(args.limit);
      const recordings = [];
      for (const row of rows) {
        recordings.push({
          id: row.id,
          sessionId: row.sessionId,
          mimeType: row.mimeType,
          sizeBytes: row.sizeBytes,
          durationSec: row.durationSec,
          createdAt: row.createdAt.toISOString(),
          url: await ctx.blobs.getUrl(row.blobKey),
        });
      }
      return { recordings };
    },
  }),

  deleteRecording: defineAction({
    description: "Deletes one recording's audio and its metadata row.",
    request: z.object({ id: z.number().int().positive() }),
    response: z.object({ ok: z.boolean() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const [row] = await db
        .select()
        .from(schema.recordings)
        .where(eq(schema.recordings.id, args.id))
        .limit(1);
      if (row) {
        await ctx.blobs.delete(row.blobKey).catch(() => undefined);
        await db.delete(schema.recordings).where(eq(schema.recordings.id, args.id));
      }
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),
} satisfies ActionsModule;
