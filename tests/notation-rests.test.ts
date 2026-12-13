// Regression test for rests and the written meter
// (user reports, 2026-12-13): the scale recording's result screen
// first drew no barlines yet filled the empty bass staff with
// half rests — a half rest means "half the bar", so without an
// established bar it misleads, and the silence must be quarter
// rests, one per beat. Then the meter reading itself was fixed
// to judge relative to the performance (see meter.test.ts): a
// low-confidence reading is now written with barlines, because a
// score without them is unreadable and the caption, not missing
// barlines, carries the uncertainty. Half and whole-bar rests
// belong to a written meter, whatever its confidence.

import { describe, expect, test } from "bun:test";
import { quantizeNotes } from "../client/src/notation";
import type { FeatureSummary } from "../client/src/audio";

// Eight quarter notes in the treble at BPM 60 (one beat = 1s),
// nothing in the bass: the bass staff is one long silence.
function scaleFeatures(
  meter: FeatureSummary["meter"],
): FeatureSummary {
  return {
    durationSec: 8,
    onsetCount: 8,
    pauseCount: 0,
    longestPauseSec: 0,
    longestStretchSec: 8,
    lowRatio: 0,
    highRatio: 1,
    tempoBpm: 60,
    intervalCv: 0,
    dynamicsCv: 0,
    firstSoundDelaySec: 0,
    pitchContour: null,
    notes: [60, 62, 64, 65, 67, 69, 71, 72].map((midi, i) => ({
      midi,
      start: i,
      dur: 1,
    })),
    meter,
    retakes: [],
  };
}

describe("rests and the written meter", () => {
  test("no meter read: no half or whole rests, silence is quarter rests", () => {
    const overlay = quantizeNotes(scaleFeatures(null));
    expect(overlay).not.toBeNull();
    expect(overlay?.beatsPerBar).toBeNull();
    const rests = overlay?.rests ?? [];
    expect(rests.length).toBeGreaterThan(0);
    // Nothing longer than a quarter rest anywhere.
    expect(Math.max(...rests.map((rest) => rest.durBeats))).toBeLessThanOrEqual(1);
    expect(rests.some((rest) => rest.wholeBar)).toBe(false);
    // The empty bass staff is one quarter rest per beat.
    const bass = rests.filter((rest) => rest.staff === "bass");
    expect(bass.map((rest) => rest.durBeats)).toEqual([1, 1, 1, 1, 1, 1, 1, 1]);
    expect(bass.map((rest) => rest.beatPos)).toEqual([0, 1, 2, 3, 4, 5, 6, 7]);
  });

  test("low-confidence meter is still written, barlines and all", () => {
    const overlay = quantizeNotes(
      scaleFeatures({ beatsPerBar: 4, confidence: 0.44, phase: 0 }),
    );
    expect(overlay?.beatsPerBar).toBe(4);
    const bass = (overlay?.rests ?? []).filter((rest) => rest.staff === "bass");
    expect(bass.map((rest) => rest.durBeats)).toEqual([4, 4]);
    expect(bass.every((rest) => rest.wholeBar)).toBe(true);
  });

  test("confident 4/4: the empty bass staff keeps its whole-bar rests", () => {
    const overlay = quantizeNotes(
      scaleFeatures({ beatsPerBar: 4, confidence: 0.9, phase: 0 }),
    );
    expect(overlay?.beatsPerBar).toBe(4);
    const bass = (overlay?.rests ?? []).filter((rest) => rest.staff === "bass");
    expect(bass.map((rest) => rest.durBeats)).toEqual([4, 4]);
    expect(bass.every((rest) => rest.wholeBar)).toBe(true);
  });
});

describe("2/2 written signature", () => {
  test("2/2 spans four quarter units but signs 2 over 2", () => {
    const overlay = quantizeNotes(
      scaleFeatures({
        beatsPerBar: 4,
        beatUnit: 2,
        confidence: 0.95,
        phase: 0,
        corrected: true,
      }),
    );
    expect(overlay?.beatsPerBar).toBe(4);
    expect(overlay?.timeSigNumerator).toBe(2);
    expect(overlay?.timeSigDenominator).toBe(2);
  });
});
