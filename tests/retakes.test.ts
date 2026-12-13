// 弾き直し (retake) detection and re-anchoring (2026-12-13):
// this player goes back a little and replays when stuck, with
// overlap welcome — 「詰まったら戻って弾き直してしまうタイプ」,
// and the overlap is how the passage joins up. A retake must
// therefore be read as the practice working: the replayed
// stretch keeps its first-pass bar numbers, the result screen
// draws each take as its own grand staff, and the words name
// where the player went back to and whether it connected —
// never a failure, a mistake, or a break. The piece's own
// in-tempo repeats (a chorus coming round) are music, not
// retakes, and must not be re-anchored.

import { describe, expect, test } from "bun:test";
import { detectRetakes } from "../server/src/retakes";
import { summarizeMeasures, type Retake } from "../server/src/measures";
import { splitScoreSegments } from "../client/src/notation";
import type { FeatureSummary } from "../client/src/audio";

// A two-handed line at BPM 60 (one beat = 1s), 4/4: a bass note
// on each downbeat and a melody quarter on every beat, the
// melody walking a distinct path bar by bar so a repeated
// stretch is recognisable as the same place.
const MELODY = [
  72, 74, 76, 74, // bar 1
  77, 76, 74, 72, // bar 2
  74, 76, 79, 76, // bar 3
  81, 79, 76, 74, // bar 4
  72, 74, 76, 79, // bar 5
  81, 84, 81, 79, // bar 6 (mountain ド6)
  76, 74, 72, 74, // bar 7
  72, 72, 72, 72, // bar 8
];
const BASS = [48, 45, 43, 48, 45, 43, 48, 48];

function barNotes(bar: number, startBeat: number, beats = 4) {
  const notes = [{ midi: BASS[bar - 1] ?? 48, start: startBeat, dur: 1 }];
  for (let beat = 0; beat < beats; beat++) {
    notes.push({
      midi: MELODY[(bar - 1) * 4 + beat] ?? 72,
      start: startBeat + beat,
      dur: 1,
    });
  }
  return notes;
}

const METER_44 = { beatsPerBar: 4, beatUnit: 4 as const, confidence: 0.8, phase: 0 };

describe("detectRetakes", () => {
  test("going back two bars and replaying through is one connected retake", () => {
    // Bars 1-4, stuck two beats into bar 5, a hesitation, back
    // to bar 3, replay bars 3-8 to the end.
    const notes = [
      ...barNotes(1, 0),
      ...barNotes(2, 4),
      ...barNotes(3, 8),
      ...barNotes(4, 12),
      ...barNotes(5, 16, 2),
      // gap: beats 18-20 silent
      ...barNotes(3, 20),
      ...barNotes(4, 24),
      ...barNotes(5, 28),
      ...barNotes(6, 32),
      ...barNotes(7, 36),
      ...barNotes(8, 40),
    ];
    const retakes = detectRetakes(notes, 60, METER_44);
    expect(retakes.length).toBe(1);
    const retake = retakes[0];
    expect(retake?.atBeat).toBe(20);
    expect(retake?.backToBeat).toBe(8);
    expect(retake?.connected).toBe(true);
    expect(retake?.overlapBeats).toBeGreaterThanOrEqual(8);
  });

  test("a short one-bar overlap after a brief hesitation is a retake", () => {
    // Session 14's shape (「小さな世界」, 2026-12-13): stuck just
    // into the next bar, a hesitation of under a beat and a
    // half while trying to keep moving forward, back one bar,
    // and only five clusters of overlap before new ground.
    // Bars 1-3, one beat of bar 4, a 1.4-beat hesitation, back
    // to bar 3, then bars 3-5 through.
    const notes = [
      ...barNotes(1, 0),
      ...barNotes(2, 4),
      ...barNotes(3, 8),
      ...barNotes(4, 12, 1),
      // gap: 1.4 beats from the last note to the restart
      ...barNotes(3, 13.4),
      ...barNotes(4, 17.4),
      ...barNotes(5, 21.4),
    ];
    const retakes = detectRetakes(notes, 60, METER_44);
    expect(retakes.length).toBe(1);
    expect(retakes[0]?.atBeat).toBeCloseTo(13.4);
    expect(retakes[0]?.backToBeat).toBe(8);
    expect(retakes[0]?.connected).toBe(true);
  });

  test("two mis-detected clusters and a wobbling replay rhythm still match", () => {
    // The replay is not metronomic and detection is fuzzy: two
    // clusters read as unrelated pitches and one lands most of
    // a beat late. That was session 14's other retake shape.
    const replay = [
      ...barNotes(3, 20),
      ...barNotes(4, 24),
      ...barNotes(5, 28),
      ...barNotes(6, 32),
    ].map((note) => ({ ...note }));
    // Corrupt two replay clusters (beats 21 and 23) beyond
    // recognition and push the beat-22 cluster late.
    for (const note of replay) {
      if (note.start === 21 || note.start === 23) note.midi += 6;
      if (note.start === 22) note.start += 0.7;
    }
    const notes = [
      ...barNotes(1, 0),
      ...barNotes(2, 4),
      ...barNotes(3, 8),
      ...barNotes(4, 12),
      ...barNotes(5, 16, 2),
      ...replay,
    ];
    const retakes = detectRetakes(notes, 60, METER_44);
    expect(retakes.length).toBe(1);
    expect(retakes[0]?.atBeat).toBe(20);
    expect(retakes[0]?.backToBeat).toBe(8);
  });

  test("an in-tempo repeat from a downbeat is the music, not a retake", () => {
    // Bars 1-4 then bars 1-4 again, no gap: a chorus repeat.
    const notes = [
      ...barNotes(1, 0),
      ...barNotes(2, 4),
      ...barNotes(3, 8),
      ...barNotes(4, 12),
      ...barNotes(1, 16),
      ...barNotes(2, 20),
      ...barNotes(3, 24),
      ...barNotes(4, 28),
    ];
    expect(detectRetakes(notes, 60, METER_44)).toEqual([]);
  });

  test("a straight through-play has no retakes", () => {
    const notes = [1, 2, 3, 4, 5, 6, 7, 8].flatMap((bar) =>
      barNotes(bar, (bar - 1) * 4),
    );
    expect(detectRetakes(notes, 60, METER_44)).toEqual([]);
  });

  test("no tempo means no claimed retake", () => {
    const notes = [1, 2, 3, 4].flatMap((bar) => barNotes(bar, (bar - 1) * 4));
    expect(detectRetakes(notes, null, METER_44)).toEqual([]);
  });
});

describe("measure counting re-anchors at a retake", () => {
  const notes = [
    ...barNotes(1, 0),
    ...barNotes(2, 4),
    ...barNotes(3, 8),
    ...barNotes(4, 12),
    ...barNotes(5, 16, 2),
    ...barNotes(3, 20),
    ...barNotes(4, 24),
    ...barNotes(5, 28),
    ...barNotes(6, 32),
    ...barNotes(7, 36),
    ...barNotes(8, 40),
  ];
  const retakes = detectRetakes(notes, 60, METER_44);
  const summary = summarizeMeasures({
    notes,
    tempoBpm: 60,
    meter: { ...METER_44, beatUnit: 2, corrected: true },
    retakes,
  });

  test("total bars and the mountain count the piece, not the overlap twice", () => {
    // Without re-anchoring this counts 11 bars and puts the
    // mountain in bar 9; the piece is 8 bars, mountain in 6.
    expect(summary?.totalBars).toBe(8);
    expect(summary?.latePeakBar).toBe(6);
    expect(summary?.meterLabel).toBe("2/2");
    expect(summary?.corrected).toBe(true);
  });

  test("the words name the return and the joining-up, not a failure", () => {
    expect(summary?.text).toContain("2/2拍子");
    expect(summary?.text).toContain("第3小節あたりへ戻って弾き直し");
    expect(summary?.text).toContain("つながった");
    expect(summary?.text).not.toMatch(/失敗|間違い|中断/);
    expect(summary?.retakes[0]?.fromBar).toBe(3);
    expect(summary?.retakes[0]?.connected).toBe(true);
  });
});

describe("splitScoreSegments: one grand staff per take", () => {
  test("the second take starts at the returned bar's number", () => {
    const notes = [
      ...barNotes(1, 0),
      ...barNotes(2, 4),
      ...barNotes(3, 8),
      ...barNotes(4, 12),
      ...barNotes(5, 16, 2),
      ...barNotes(3, 20),
      ...barNotes(4, 24),
      ...barNotes(5, 28),
      ...barNotes(6, 32),
      ...barNotes(7, 36),
      ...barNotes(8, 40),
    ];
    const retakes: Retake[] = detectRetakes(notes, 60, METER_44);
    const features: FeatureSummary = {
      durationSec: 44,
      onsetCount: notes.length,
      pauseCount: 1,
      longestPauseSec: 2,
      longestStretchSec: 24,
      lowRatio: 0.3,
      highRatio: 0.2,
      tempoBpm: 60,
      intervalCv: 0.2,
      dynamicsCv: 0.3,
      firstSoundDelaySec: 0,
      pitchContour: null,
      notes,
      meter: METER_44,
      retakes,
    };
    const segments = splitScoreSegments(features);
    expect(segments.length).toBe(2);
    expect(segments[0]?.firstBarNumber).toBe(1);
    expect(segments[0]?.retake).toBeNull();
    // The replay of bar 3 is numbered bar 3 again.
    expect(segments[1]?.firstBarNumber).toBe(3);
    expect(segments[1]?.returnedToBarNumber).toBe(3);
    expect(segments[1]?.barNumberOffset).toBe(2);
    expect(segments[1]?.retake?.connected).toBe(true);
    // Each take carries only its own notes.
    expect(segments[0]?.features.notes.every((n) => n.start < 20)).toBe(true);
    expect(segments[1]?.features.notes.every((n) => n.start >= 20)).toBe(true);
  });

  test("no retake means one take, unchanged", () => {
    const notes = [1, 2, 3, 4].flatMap((bar) => barNotes(bar, (bar - 1) * 4));
    const features: FeatureSummary = {
      durationSec: 16,
      onsetCount: notes.length,
      pauseCount: 0,
      longestPauseSec: 0,
      longestStretchSec: 16,
      lowRatio: 0.3,
      highRatio: 0.2,
      tempoBpm: 60,
      intervalCv: 0.2,
      dynamicsCv: 0.3,
      firstSoundDelaySec: 0,
      pitchContour: null,
      notes,
      meter: METER_44,
      retakes: [],
    };
    const segments = splitScoreSegments(features);
    expect(segments.length).toBe(1);
    expect(segments[0]?.features).toBe(features);
  });
});
