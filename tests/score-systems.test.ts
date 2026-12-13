// System wrapping （段組み） for the feedback score
// (professional-pianist review + user report, 2026-12-13): each
// take used to be one horizontally scrolling grand staff cut off
// after the first few bars, so the overlap of a retake could not
// be compared and the player asked whether only three bars had
// been captured. The score now wraps at barlines into systems,
// whole bars only, with bar numbers keeping their original
// counting on every system.

import { describe, expect, test } from "bun:test";
import {
  quantizeNotes,
  scoreBarBoundaries,
  sliceQuantizedSystem,
} from "../client/src/notation";
import { barNumberAtBeat } from "../server/src/measures";
import type { FeatureSummary } from "../client/src/audio";

// Twelve quarter notes at BPM 60 in 2/2 (four quarter units per
// bar): three complete bars, optionally after a two-beat pickup.
function features(phase: number, count = 12): FeatureSummary {
  return {
    durationSec: count,
    onsetCount: count,
    pauseCount: 0,
    longestPauseSec: 0,
    longestStretchSec: count,
    lowRatio: 0,
    highRatio: 1,
    tempoBpm: 60,
    intervalCv: 0,
    dynamicsCv: 0,
    firstSoundDelaySec: 0,
    pitchContour: null,
    notes: Array.from({ length: count }, (_, i) => ({
      midi: 60 + (i % 8),
      start: i,
      dur: 1,
    })),
    meter: { beatsPerBar: 4, beatUnit: 2, confidence: 0.95, phase, corrected: true },
    retakes: [],
  };
}

describe("score systems", () => {
  test("boundaries fall on downbeats and the end, pickup first", () => {
    const overlay = quantizeNotes(features(0));
    expect(overlay).not.toBeNull();
    if (!overlay) return;
    expect(scoreBarBoundaries(overlay)).toEqual([0, 4, 8, 12]);

    const pickup = quantizeNotes(features(2, 14));
    expect(pickup).not.toBeNull();
    if (!pickup) return;
    // Two pickup beats, then complete bars from beat 2.
    expect(scoreBarBoundaries(pickup)).toEqual([0, 2, 6, 10, 14]);
  });

  test("a later system keeps the original bar numbers", () => {
    const overlay = quantizeNotes(features(0), { barNumberOffset: 6 });
    expect(overlay).not.toBeNull();
    if (!overlay) return;
    // Second system starts at beat 8: originally bar 3, printed
    // as bar 9 with this take's offset (a retake back to bar 7).
    const system = sliceQuantizedSystem(overlay, 8, 12, {
      isFirst: false,
      isLast: true,
    });
    expect(system.endBeat).toBe(4);
    expect(system.firstDownbeatBeat).toBe(0);
    const printed =
      barNumberAtBeat(0, 4, system.firstDownbeatBeat) + system.barNumberOffset;
    expect(printed).toBe(9);
    // Notes re-anchor to the system start; the origin shifts so
    // the raw trace still lands under its noteheads.
    expect(system.notes.map((note) => note.beatPos)).toEqual([0, 1, 2, 3]);
    expect(system.origin).toBe(overlay.origin + 8);
    // Later systems repeat clefs only: no time signature or
    // tempo mark, but the final barline stays on the last one.
    expect(system.showTimeSignature).toBe(false);
    expect(system.showTempoMark).toBe(false);
    expect(system.isFinalSystem).toBe(true);
  });

  test("the first system carries signature, tempo, and pickup numbering", () => {
    const overlay = quantizeNotes(features(2, 14));
    expect(overlay).not.toBeNull();
    if (!overlay) return;
    const system = sliceQuantizedSystem(overlay, 0, 6, {
      isFirst: true,
      isLast: false,
    });
    expect(system.showTimeSignature).toBe(true);
    expect(system.showTempoMark).toBe(true);
    expect(system.isFinalSystem).toBe(false);
    expect(system.firstDownbeatBeat).toBe(2);
    // The first complete bar (beat 2 of the system) is bar 1;
    // the pickup before it stays unnumbered (bar 0).
    expect(
      barNumberAtBeat(2, 4, system.firstDownbeatBeat) + system.barNumberOffset,
    ).toBe(1);
    expect(
      barNumberAtBeat(0, 4, system.firstDownbeatBeat) + system.barNumberOffset,
    ).toBe(0);
  });

  test("slicing loses no notes or rests across systems", () => {
    const overlay = quantizeNotes(features(0));
    expect(overlay).not.toBeNull();
    if (!overlay) return;
    const boundaries = scoreBarBoundaries(overlay);
    let notes = 0;
    let rests = 0;
    for (let i = 0; i < boundaries.length - 1; i++) {
      const system = sliceQuantizedSystem(
        overlay,
        boundaries[i] ?? 0,
        boundaries[i + 1] ?? overlay.endBeat,
        { isFirst: i === 0, isLast: i === boundaries.length - 2 },
      );
      notes += system.notes.length;
      rests += system.rests.length;
    }
    expect(notes).toBe(overlay.notes.length);
    expect(rests).toBe(overlay.rests.length);
  });
});
