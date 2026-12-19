// Static (GitHub Pages) build core: the browser-only readings must
// behave like the server's — demo runs are not stored, mic sessions
// are, taught meters are remembered per song and re-derive words,
// and persisted state survives a round trip / rejects garbage.

import { describe, expect, test } from "bun:test";
import {
  applyMeterCorrection,
  deleteSession,
  emptyStaticState,
  fillMeasureSummary,
  finishSession,
  listSessions,
  parseStaticState,
  updateMemo,
  verbalizeSegment,
  type StaticFeatures,
} from "../client/src/static-core";

function features(overrides: Partial<StaticFeatures> = {}): StaticFeatures {
  // Eight quarter notes at 100bpm in 4/4: two bars.
  const notes = Array.from({ length: 8 }, (_, i) => ({
    midi: 60 + (i % 4),
    start: i * 0.6,
    dur: 0.55,
  }));
  return {
    durationSec: 4.8,
    onsetCount: 8,
    pauseCount: 0,
    longestPauseSec: 0,
    longestStretchSec: 4.8,
    lowRatio: 0.2,
    highRatio: 0.2,
    tempoBpm: 100,
    intervalCv: 0.05,
    dynamicsCv: 0.1,
    firstSoundDelaySec: 0.2,
    pitchContour: "ド4→レ4→ミ4→ファ4",
    notes,
    meter: {
      beatsPerBar: 4,
      beatUnit: 4,
      confidence: 0.8,
      phase: 0,
      corrected: false,
    },
    retakes: [],
    ...overrides,
  };
}

describe("static core", () => {
  test("demo is not stored, mic session is, newest first", () => {
    const state = emptyStaticState();
    const demo = finishSession(state, {
      source: "demo",
      mode: "piano",
      memo: "小さな世界",
      features: features(),
    });
    expect(demo.saved).toBe(false);
    expect(demo.session).toBeNull();
    expect(demo.feedback.heard.length).toBeGreaterThan(0);
    expect(listSessions(state, 30).totalSessions).toBe(0);

    const first = finishSession(
      state,
      { source: "mic", mode: "piano", memo: "小さな世界", features: features() },
      new Date("2026-12-15T10:00:00Z"),
    );
    expect(first.saved).toBe(true);
    expect(first.session?.id).toBe(1);
    expect(first.session?.meter?.label).toBe("4/4");
    expect(first.measureSummary).toContain("全2小節");

    finishSession(
      state,
      { source: "mic", mode: "voice", memo: null, features: features() },
      new Date("2026-12-15T11:00:00Z"),
    );
    const listed = listSessions(state, 30);
    expect(listed.totalSessions).toBe(2);
    expect(listed.sessions[0]?.mode).toBe("voice");
    expect(listed.songs).toHaveLength(1);
    expect(listed.songs[0]?.memo).toBe("小さな世界");
    expect(listed.songs[0]?.count).toBe(1);
  });

  test("phrase take is read as phrase practice, not a through-play", () => {
    const state = emptyStaticState();
    const result = finishSession(state, {
      source: "mic",
      mode: "piano",
      memo: "小さな世界",
      features: features(),
      targetPhrase: { label: "山のフレーズ", startBar: 3, endBar: 4 },
    });
    expect(result.feedback.heard).toContain("山のフレーズ");
    expect(result.feedback.heard).toContain("第3〜4小節");
    expect(result.feedback.nextStep).toContain("山のフレーズ");
  });

  test("taught meter is remembered and applied to later sessions", () => {
    const state = emptyStaticState();
    const saved = finishSession(state, {
      source: "mic",
      mode: "piano",
      memo: "小さな世界",
      features: features(),
    });
    const corrected = applyMeterCorrection(state, {
      sessionId: saved.session?.id ?? null,
      memo: "小さな世界",
      meter: { beatsPerBar: 4, beatUnit: 2, pickupBeats: null, phase: 0 },
      features: features(),
    });
    expect(corrected.ok).toBe(true);
    expect(corrected.rederived).toBe(true);
    expect(corrected.session?.meter?.label).toBe("2/2");
    expect(corrected.session?.meter?.corrected).toBe(true);

    // Next session of the same song reads 2/2 even though the
    // estimate said 4/4.
    const next = finishSession(state, {
      source: "mic",
      mode: "piano",
      memo: "小さな世界",
      features: features(),
    });
    expect(next.session?.meter?.label).toBe("2/2");
    const songs = listSessions(state, 30).songs;
    expect(songs[0]?.meter?.label).toBe("2/2");
    expect(songs[0]?.count).toBe(2);
  });

  test("meter correction without features records the meter only", () => {
    const state = emptyStaticState();
    const saved = finishSession(state, {
      source: "mic",
      mode: "piano",
      memo: "曲A",
      features: features({ meter: null }),
    });
    expect(saved.session?.meter).toBeNull();
    const result = applyMeterCorrection(state, {
      sessionId: saved.session?.id ?? null,
      memo: "曲A",
      meter: { beatsPerBar: 3, beatUnit: 4, pickupBeats: null, phase: null },
      features: null,
    });
    expect(result.ok).toBe(true);
    expect(result.rederived).toBe(false);
    expect(result.session?.meter?.label).toBe("3/4");
  });

  test("verbalize, memo edit, fill summary, delete", () => {
    const state = emptyStaticState();
    const words = verbalizeSegment(state, {
      mode: "piano",
      memo: "曲B",
      features: features(),
      previousNextStep: null,
    });
    expect(words.feedback.heard).toContain("曲B");
    expect(listSessions(state, 30).totalSessions).toBe(0);

    const saved = finishSession(state, {
      source: "mic",
      mode: "piano",
      memo: null,
      features: features({ meter: null, notes: [] }),
    });
    const id = saved.session?.id ?? -1;
    expect(saved.session?.measureSummary).toBeNull();
    const filled = fillMeasureSummary(state, { id, features: features() });
    expect(filled.updated).toBe(true);
    expect(filled.measureSummary).toContain("全2小節");
    // A summary counted once is not overwritten by re-analysis.
    const again = fillMeasureSummary(state, { id, features: features() });
    expect(again.updated).toBe(false);

    updateMemo(state, { id, memo: "  曲C  " });
    expect(listSessions(state, 30).sessions[0]?.memo).toBe("曲C");
    deleteSession(state, { id });
    expect(listSessions(state, 30).totalSessions).toBe(0);
  });

  test("persisted state round-trips and garbage starts empty", () => {
    const state = emptyStaticState();
    finishSession(state, {
      source: "mic",
      mode: "piano",
      memo: "曲D",
      features: features(),
    });
    const restored = parseStaticState(JSON.stringify(state));
    expect(restored.sessions).toHaveLength(1);
    expect(restored.nextSessionId).toBe(2);
    expect(parseStaticState(null).sessions).toHaveLength(0);
    expect(parseStaticState("{not json").sessions).toHaveLength(0);
    expect(parseStaticState('{"version":99}').sessions).toHaveLength(0);
  });
});
