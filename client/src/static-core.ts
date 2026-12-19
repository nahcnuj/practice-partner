// Static (no-server) core for 練習相手: the same readings the Space
// server performs in server/src/actions.ts, re-expressed over a plain
// in-memory state so the GitHub Pages build can run entirely in the
// browser. Coaching words come from the deterministic
// fallbackFeedback (server/src/coaching.ts) — there is no model call
// in the static build, so the words are the rule-based reading, held
// to the same order: title, practice shape, same-song comparison,
// one concrete next step. Measure counting reuses
// server/src/measures.ts so bar numbers agree with the drawn score.
//
// This module is pure (no DOM, no storage) so tests can pin it;
// client/src/static-api.ts owns persistence (localStorage for the
// state below, IndexedDB for debug-recording audio).

import {
  fallbackFeedback,
  type Feedback,
  type PracticeMode,
  type PreviousPractice,
  type TargetPhrase,
} from "../../server/src/coaching";
import {
  meterLabel,
  summarizeMeasures,
  type MeasureMeter,
  type Retake,
} from "../../server/src/measures";

export type Mode = PracticeMode;

export interface StaticFeatures {
  durationSec: number;
  onsetCount: number;
  pauseCount: number;
  longestPauseSec: number;
  longestStretchSec: number;
  lowRatio: number;
  highRatio: number;
  tempoBpm: number | null;
  intervalCv: number | null;
  dynamicsCv: number | null;
  firstSoundDelaySec: number;
  pitchContour: string | null;
  notes: { midi: number; start: number; dur: number }[];
  meter: MeasureMeter | null;
  retakes: Retake[];
}

export interface StaticSession {
  id: number;
  mode: Mode;
  memo: string | null;
  durationSec: number;
  onsetCount: number;
  pauseCount: number;
  longestPauseSec: number;
  longestStretchSec: number;
  lowRatio: number;
  highRatio: number;
  tempoBpm: number | null;
  pitchContour: string | null;
  measureSummary: string | null;
  meter: {
    beatsPerBar: number;
    beatUnit: 2 | 4;
    phase: number;
    confidence: number;
    corrected: boolean;
    label: string;
  } | null;
  heard: string;
  nextStep: string;
  closing: string;
  createdAt: string;
}

export interface SongMeterCorrection {
  beatsPerBar: number;
  beatUnit: 2 | 4;
  pickupBeats: number | null;
}

export interface StaticState {
  version: 1;
  nextSessionId: number;
  nextRecordingId: number;
  sessions: StaticSession[];
  songMeters: Record<string, SongMeterCorrection>;
}

export function emptyStaticState(): StaticState {
  return {
    version: 1,
    nextSessionId: 1,
    nextRecordingId: 1,
    sessions: [],
    songMeters: {},
  };
}

/** Parse persisted state defensively; anything unrecognised starts empty. */
export function parseStaticState(raw: string | null): StaticState {
  if (!raw) return emptyStaticState();
  try {
    const parsed = JSON.parse(raw) as Partial<StaticState>;
    if (
      parsed.version !== 1 ||
      !Array.isArray(parsed.sessions) ||
      typeof parsed.songMeters !== "object" ||
      parsed.songMeters == null
    ) {
      return emptyStaticState();
    }
    const sessions = parsed.sessions.filter(
      (s): s is StaticSession =>
        typeof s === "object" && s != null && typeof s.id === "number",
    );
    return {
      version: 1,
      nextSessionId:
        typeof parsed.nextSessionId === "number"
          ? parsed.nextSessionId
          : sessions.reduce((max, s) => Math.max(max, s.id), 0) + 1,
      nextRecordingId:
        typeof parsed.nextRecordingId === "number" ? parsed.nextRecordingId : 1,
      sessions,
      songMeters: parsed.songMeters as Record<string, SongMeterCorrection>,
    };
  } catch {
    return emptyStaticState();
  }
}

function cleanMemo(memo: string | null | undefined): string | null {
  const trimmed = memo?.trim();
  return trimmed ? trimmed.slice(0, 120) : null;
}

function correctionFor(
  state: StaticState,
  memo: string | null,
): SongMeterCorrection | null {
  if (!memo) return null;
  return state.songMeters[memo] ?? null;
}

/** Same phase rule as the server: a taught pickup fixes the phase,
 * otherwise the performance's own accent phase is kept. */
function applyCorrection(
  features: StaticFeatures,
  correction: SongMeterCorrection | null,
): StaticFeatures {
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

function sessionMeter(meter: MeasureMeter | null): StaticSession["meter"] {
  if (!meter) return null;
  const beatUnit = meter.beatUnit === 2 ? 2 : 4;
  return {
    beatsPerBar: meter.beatsPerBar,
    beatUnit,
    phase: meter.phase,
    confidence: meter.confidence,
    corrected: meter.corrected ?? false,
    label: meterLabel({ ...meter, beatUnit }),
  };
}

function measureSummaryText(features: StaticFeatures): string | null {
  return (
    summarizeMeasures({
      notes: features.notes,
      tempoBpm: features.tempoBpm,
      meter: features.meter,
      retakes: features.retakes,
    })?.text ?? null
  );
}

function coachWords(
  mode: Mode,
  memo: string | null,
  features: StaticFeatures,
  previous: PreviousPractice | null,
  midPractice = false,
  targetPhrase: TargetPhrase | null = null,
): Feedback {
  return fallbackFeedback(
    mode,
    memo,
    {
      ...features,
      measures: summarizeMeasures({
        notes: features.notes,
        tempoBpm: features.tempoBpm,
        meter: features.meter,
        retakes: features.retakes,
      }),
    },
    previous,
    midPractice,
    targetPhrase,
  );
}

function toPrevious(session: StaticSession, sameSong: boolean): PreviousPractice {
  return {
    memo: session.memo,
    durationSec: session.durationSec,
    longestStretchSec: session.longestStretchSec,
    nextStep: session.nextStep,
    sameSong,
  };
}

/** Newest first, matching the server's ordering. */
function newestFirst(state: StaticState): StaticSession[] {
  return [...state.sessions].sort((a, b) => b.id - a.id);
}

export function listSessions(state: StaticState, limit: number) {
  const all = newestFirst(state);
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
  for (const session of all) {
    const memo = session.memo?.trim();
    if (!memo) continue;
    const existing = songs.find((song) => song.memo === memo);
    if (existing) {
      existing.count += 1;
    } else {
      const correction = state.songMeters[memo];
      songs.push({
        memo,
        mode: session.mode,
        count: 1,
        lastAt: session.createdAt,
        meter: correction
          ? {
              beatsPerBar: correction.beatsPerBar,
              beatUnit: correction.beatUnit,
              pickupBeats: correction.pickupBeats,
              label: meterLabel({
                beatsPerBar: correction.beatsPerBar,
                beatUnit: correction.beatUnit,
                confidence: 0.95,
                phase: 0,
              }),
            }
          : null,
      });
    }
  }
  return {
    sessions: all.slice(0, Math.max(0, limit)),
    totalSessions: all.length,
    totalMinutes: Math.round(
      all.reduce((sum, s) => sum + s.durationSec, 0) / 60,
    ),
    songs,
  };
}

export function verbalizeSegment(
  state: StaticState,
  args: {
    mode: Mode;
    memo: string | null;
    features: StaticFeatures;
    previousNextStep: string | null;
  },
): { feedback: Feedback } {
  const memo = cleanMemo(args.memo);
  const previous: PreviousPractice | null = args.previousNextStep
    ? {
        memo,
        durationSec: 0,
        longestStretchSec: 0,
        nextStep: args.previousNextStep,
        sameSong: false,
      }
    : null;
  const features = applyCorrection(args.features, correctionFor(state, memo));
  return {
    feedback: coachWords(args.mode, memo, features, previous, true),
  };
}

export function finishSession(
  state: StaticState,
  args: {
    source: "mic" | "demo";
    mode: Mode;
    memo: string | null;
    features: StaticFeatures;
    targetPhrase?: TargetPhrase | null;
  },
  now: Date = new Date(),
): {
  feedback: Feedback;
  saved: boolean;
  session: StaticSession | null;
  measureSummary: string | null;
} {
  const memo = cleanMemo(args.memo);
  const all = newestFirst(state);
  let previous: PreviousPractice | null = null;
  if (memo) {
    const sameSong = all.find((s) => s.memo === memo);
    if (sameSong) previous = toPrevious(sameSong, true);
  } else if (all[0]) {
    previous = toPrevious(all[0], false);
  }

  const features = applyCorrection(args.features, correctionFor(state, memo));
  const feedback = coachWords(args.mode, memo, features, previous, false, args.targetPhrase ?? null);
  const measureSummary = measureSummaryText(features);

  if (args.source === "demo") {
    return { feedback, saved: false, session: null, measureSummary };
  }

  const session: StaticSession = {
    id: state.nextSessionId,
    mode: args.mode,
    memo,
    durationSec: features.durationSec,
    onsetCount: features.onsetCount,
    pauseCount: features.pauseCount,
    longestPauseSec: features.longestPauseSec,
    longestStretchSec: features.longestStretchSec,
    lowRatio: features.lowRatio,
    highRatio: features.highRatio,
    tempoBpm: features.tempoBpm,
    pitchContour: features.pitchContour,
    measureSummary,
    meter: sessionMeter(features.meter),
    heard: feedback.heard,
    nextStep: feedback.nextStep,
    closing: feedback.closing,
    createdAt: now.toISOString(),
  };
  state.nextSessionId += 1;
  state.sessions.push(session);
  return { feedback, saved: true, session, measureSummary };
}

export function updateMemo(
  state: StaticState,
  args: { id: number; memo: string },
): { ok: boolean } {
  const session = state.sessions.find((s) => s.id === args.id);
  if (session) session.memo = cleanMemo(args.memo);
  return { ok: true };
}

export function deleteSession(
  state: StaticState,
  args: { id: number },
): { ok: boolean } {
  state.sessions = state.sessions.filter((s) => s.id !== args.id);
  return { ok: true };
}

export function fillMeasureSummary(
  state: StaticState,
  args: { id: number; features: StaticFeatures },
): { ok: boolean; measureSummary: string | null; updated: boolean } {
  const session = state.sessions.find((s) => s.id === args.id);
  if (!session) return { ok: false, measureSummary: null, updated: false };
  const correction = correctionFor(state, session.memo);
  if (session.measureSummary && !correction) {
    return { ok: true, measureSummary: session.measureSummary, updated: false };
  }
  const features = applyCorrection(args.features, correction);
  const summary = measureSummaryText(features);
  if (!summary) return { ok: true, measureSummary: null, updated: false };
  session.measureSummary = summary;
  session.meter = sessionMeter(features.meter);
  return { ok: true, measureSummary: summary, updated: true };
}

export function applyMeterCorrection(
  state: StaticState,
  args: {
    sessionId: number | null;
    memo: string | null;
    meter: {
      beatsPerBar: number;
      beatUnit: 2 | 4;
      pickupBeats: number | null;
      phase: number | null;
    };
    features: StaticFeatures | null;
  },
): {
  ok: boolean;
  feedback: Feedback | null;
  measureSummary: string | null;
  session: StaticSession | null;
  rederived: boolean;
  error: string | null;
} {
  const memo = cleanMemo(args.memo);
  // 2/2 is the only half-note-beat meter offered (same rule as server).
  const beatUnit: 2 | 4 =
    args.meter.beatUnit === 2 && args.meter.beatsPerBar === 4 ? 2 : 4;
  const correction: SongMeterCorrection = {
    beatsPerBar: args.meter.beatsPerBar,
    beatUnit,
    pickupBeats: args.meter.pickupBeats,
  };
  if (memo) state.songMeters[memo] = correction;

  if (args.sessionId == null) {
    return {
      ok: true,
      feedback: null,
      measureSummary: null,
      session: null,
      rederived: false,
      error: null,
    };
  }
  const session = state.sessions.find((s) => s.id === args.sessionId);
  if (!session) {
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
        : (args.meter.phase ?? session.meter?.phase ?? 0) %
          correction.beatsPerBar;
    session.meter = sessionMeter({
      beatsPerBar: correction.beatsPerBar,
      beatUnit: correction.beatUnit,
      confidence: 0.95,
      phase,
      corrected: true,
    });
    return {
      ok: true,
      feedback: null,
      measureSummary: session.measureSummary,
      session,
      rederived: false,
      error: null,
    };
  }

  const withPhase: StaticFeatures =
    args.meter.phase != null && args.features.meter
      ? {
          ...args.features,
          meter: { ...args.features.meter, phase: args.meter.phase },
        }
      : args.features;
  const features = applyCorrection(withPhase, correction);
  const summary = measureSummaryText(features);

  let previous: PreviousPractice | null = null;
  if (session.memo) {
    const prev = newestFirst(state).find(
      (s) => s.memo === session.memo && s.id !== session.id,
    );
    if (prev) previous = toPrevious(prev, true);
  }
  const feedback = coachWords(session.mode, session.memo, features, previous);
  session.measureSummary = summary ?? session.measureSummary;
  session.tempoBpm = features.tempoBpm ?? session.tempoBpm;
  session.pitchContour = features.pitchContour ?? session.pitchContour;
  session.meter = sessionMeter(features.meter);
  session.heard = feedback.heard;
  session.nextStep = feedback.nextStep;
  session.closing = feedback.closing;
  return {
    ok: true,
    feedback,
    measureSummary: session.measureSummary,
    session,
    rederived: true,
    error: null,
  };
}
