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
import { summarizeMeasures } from "./measures";
import {
confirmChatShare as confirmShareAttempt,
resolveShareStatus,
startChatShare,
type ShareAttempt,
type ShareStore,
type TaskLifecycle,
} from "./chat-share";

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
      beatsPerBar: z.number().int().min(2).max(12),
      confidence: z.number().min(0).max(1),
      phase: z.number().int().min(0).max(11).default(0),
    })
    .nullable()
    .default(null),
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
    }),
  };
  try {
    return await ctx.inference.complete(
      buildCoachPrompt(mode, memo, withMeasures, previous, midPractice),
      {
        schema: feedbackSchema,
        timeout_secs: 60,
      },
    );
  } catch {
    return fallbackFeedback(mode, memo, withMeasures, previous, midPractice);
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
      const songs: { memo: string; mode: Mode; count: number; lastAt: string }[] = [];
      for (const row of all) {
        const memo = row.memo?.trim();
        if (!memo) continue;
        const existing = songs.find((song) => song.memo === memo);
        if (existing) {
          existing.count += 1;
        } else {
          songs.push({
            memo,
            mode: row.mode,
            count: 1,
            lastAt: row.createdAt.toISOString(),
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
      const feedback = await coach(ctx, args.mode, memo, args.features, previous, true);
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

      const feedback = await coach(ctx, args.mode, memo, args.features, previous);

      if (args.source === "demo") {
        return {
          feedback,
          saved: false,
          session: null,
          measureSummary:
            summarizeMeasures({
              notes: args.features.notes,
              tempoBpm: args.features.tempoBpm,
              meter: args.features.meter,
            })?.text ?? null,
        };
      }

      const f = args.features;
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
            })?.text ?? null,
          intervalCv: f.intervalCv,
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
  // when its debug recording is re-analysed in the records tab:
  // the client sends the re-derived summary, the server counts
  // the measures itself (never trusting a client-written text),
  // and only fills a missing summary — a summary counted at
  // finish time from the live session is never overwritten by a
  // later re-analysis, whose tempo/meter reading can differ a
  // little from the original.
  fillMeasureSummary: defineAction({
    description:
      "Counts measure landmarks from a re-analysed recording summary and fills them into a past session that has none yet.",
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
      if (row.measureSummary) {
        return { ok: true, measureSummary: row.measureSummary, updated: false };
      }
      const summary = summarizeMeasures({
        notes: args.features.notes,
        tempoBpm: args.features.tempoBpm,
        meter: args.features.meter,
      });
      if (!summary) return { ok: true, measureSummary: null, updated: false };
      await db
        .update(schema.sessions)
        .set({ measureSummary: summary.text })
        .where(eq(schema.sessions.id, args.id));
      ctx.invalidateQueries();
      return { ok: true, measureSummary: summary.text, updated: true };
    },
  }),

  deleteSession: defineAction({
    description: "Deletes one past practice session record and its debug recording, if any.",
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

  // Debug recording: only ever called when the user left the
  // visible debug-recording toggle on. The audio is stored as a
  // blob linked to the practice session it belongs to, so a
  // detection miss can be checked against what was actually played.
  saveRecording: defineAction({
    description:
      "Stores one debug recording of a practice session's microphone audio, linked to its session record when there is one.",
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
      "Lists saved debug recordings with playback URLs, newest first, each linked to its practice session when there is one.",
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
    description: "Deletes one debug recording's audio and its metadata row.",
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
