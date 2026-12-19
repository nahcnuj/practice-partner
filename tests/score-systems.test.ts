// System wrapping （段組み）: the imagined-phrase staff wraps
// only as density demands (user, 2026-12-17: 段組みよろしく,
// then たった2小節で2段になるのはどうかな…): an ordinary
// two-bar phrase is one system, a dense phrase wraps. The
// result score stays one horizontally scrolling staff per
// take. Bar numbers keep their original counting on every
// system, clefs repeat, and the time signature stays on the
// first system only.

import { describe, expect, test } from "bun:test";
import {
  PHRASE_SYSTEM_MAX_UNITS,
  phraseRangeUnits,
  phraseSystemRanges,
  quantizeNotes,
  scoreBarBoundaries,
  sliceQuantizedSystem,
} from "../client/src/notation";
import { barNumberAtBeat } from "../server/src/measures";
import {
  BAR_NUMBER_CLEARANCE_PX,
  barNumberBaselineY,
  compactScorePadTop,
  PHRASE_PRACTICE_SYSTEM_HEIGHT_PX,
  PHRASE_SCORE_SCALE,
  PHRASE_SYSTEM_HEIGHT_PX,
  SCORE_STAFF_GAP_STEPS,
  trebleTopLineY,
} from "../client/src/GrandStaff";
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

// Continuous eighths / sixteenths in 4/4: dense bars whose
// spacing would shrink below a readable staff space if a
// two-bar phrase forced them into one row.
function denseFeatures(perBeat: number, bars: number): FeatureSummary {
  const count = perBeat * 4 * bars;
  return {
    ...features(0, count),
    durationSec: count / perBeat,
    onsetCount: count,
    longestStretchSec: count / perBeat,
    notes: Array.from({ length: count }, (_, i) => ({
      midi: 60 + (i % 8),
      start: i / perBeat,
      dur: 1 / perBeat,
    })),
    meter: { beatsPerBar: 4, beatUnit: 4, confidence: 0.95, phase: 0, corrected: true },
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

describe("phrase system ranges", () => {
  test("an ordinary two-bar phrase is one system, not two 段", () => {
    const overlay = quantizeNotes(features(0, 8));
    expect(overlay).not.toBeNull();
    if (!overlay) return;
    // User, 2026-12-17: たった2小節で2段になるのはどうかな…
    expect(phraseSystemRanges(overlay)).toEqual([
      { startBeat: 0, endBeat: 8 },
    ]);
    expect(phraseRangeUnits(overlay, 0, 8)).toBeLessThan(
      PHRASE_SYSTEM_MAX_UNITS,
    );
    const system = sliceQuantizedSystem(overlay, 0, 8, {
      isFirst: true,
      isLast: true,
    });
    expect(system.showTimeSignature).toBe(true);
    expect(system.isFinalSystem).toBe(true);
  });

  test("a pickup packs with the following bars in one system", () => {
    const overlay = quantizeNotes(features(2, 10));
    expect(overlay).not.toBeNull();
    if (!overlay) return;
    // Pickup (2 beats) + two complete bars, ordinary density:
    // still one row.
    expect(phraseSystemRanges(overlay)).toEqual([
      { startBeat: 0, endBeat: 10 },
    ]);
  });

  test("dense bars wrap, one bar per system", () => {
    for (const perBeat of [2, 4]) {
      const overlay = quantizeNotes(denseFeatures(perBeat, 2));
      expect(overlay).not.toBeNull();
      if (!overlay) return;
      expect(phraseRangeUnits(overlay, 0, 8)).toBeGreaterThan(
        PHRASE_SYSTEM_MAX_UNITS,
      );
      expect(phraseSystemRanges(overlay)).toEqual([
        { startBeat: 0, endBeat: 4 },
        { startBeat: 4, endBeat: 8 },
      ]);
      // Second system: clefs repeat (drawn by GrandStaff), no
      // time signature, final barline, original bar number.
      const second = sliceQuantizedSystem(overlay, 4, 8, {
        isFirst: false,
        isLast: true,
      });
      expect(second.showTimeSignature).toBe(false);
      expect(second.isFinalSystem).toBe(true);
      expect(
        barNumberAtBeat(0, 4, second.firstDownbeatBeat) +
          second.barNumberOffset,
      ).toBe(2);
    }
  });

  test("a long sparse phrase wraps balanced, not packed-then-lone", () => {
    const overlay = quantizeNotes(features(0, 16));
    expect(overlay).not.toBeNull();
    if (!overlay) return;
    // Four quarter-note bars: two systems of two bars each.
    expect(phraseSystemRanges(overlay)).toEqual([
      { startBeat: 0, endBeat: 8 },
      { startBeat: 8, endBeat: 16 },
    ]);
  });

  test("a suppressed tempo mark stays suppressed on systems", () => {
    const overlay = quantizeNotes(features(0, 8));
    expect(overlay).not.toBeNull();
    if (!overlay) return;
    // The imagined phrase starts slow: PhraseStaff sets
    // showTempoMark false, and slicing must not revive it
    // over the phrase's first bar.
    const system = sliceQuantizedSystem(
      { ...overlay, showTempoMark: false },
      0,
      8,
      { isFirst: true, isLast: true },
    );
    expect(system.showTempoMark).toBe(false);
  });
});

describe("phrase system size", () => {
  // User phone screenshot, 2026-12-17: at 208px per system
  // the wrapped phrase had huge noteheads and towered over
  // the card (段組みにはできたが小さくなっていない). Pin
  // the compact size so it cannot creep back up.
  test("a phrase system stays compact at 144px", () => {
    expect(PHRASE_SYSTEM_HEIGHT_PX).toBeLessThanOrEqual(150);
    expect(PHRASE_SYSTEM_HEIGHT_PX * 2).toBeLessThanOrEqual(300);
    // Playing while reading must not be smaller than the
    // presentation (pianist review, 2026-12-17).
    expect(PHRASE_PRACTICE_SYSTEM_HEIGHT_PX).toBeGreaterThanOrEqual(
      PHRASE_SYSTEM_HEIGHT_PX,
    );
    // Still readable: not shrunk into illegibility either.
    expect(PHRASE_SYSTEM_HEIGHT_PX).toBeGreaterThanOrEqual(120);
  });

  test("phrase spacing scale shrinks, never enlarges", () => {
    expect(PHRASE_SCORE_SCALE).toBeLessThan(1);
    expect(PHRASE_SCORE_SCALE).toBeGreaterThan(0.6);
  });
});

describe("bar number lane clearance", () => {
  // User phone screenshot, 2026-12-17: on the phrase staff
  // the bar numbers 2 and 3 sat ON the treble top line,
  // though the result score (same component) was clear.
  // The digits' baseline is fixed in px while the top
  // line's distance below it scales with stepPx, so the
  // short 144px phrase system — no tempo lane — pulled
  // the line up into the digits. Pin the solved padding:
  // the top line must end below the baseline with air, on
  // every compact card the app draws.
  const cases = [
    // Phrase presentation and practice-while-playing: 144px,
    // fitToWidth (padBottom 12), no tempo lane, cropped span
    // floored at high 40.9 / low 14.6 (demo phrase notes).
    { name: "phrase", height: PHRASE_SYSTEM_HEIGHT_PX, padBottom: 12, hasTempoLane: false },
    { name: "practice phrase", height: PHRASE_PRACTICE_SYSTEM_HEIGHT_PX, padBottom: 12, hasTempoLane: false },
    // Result score: tempo lane, padBottom 28, card height
    // clamp(216px, 25dvh, 260px) — both ends.
    { name: "result short", height: 216, padBottom: 28, hasTempoLane: true },
    { name: "result tall", height: 260, padBottom: 28, hasTempoLane: true },
    // Retake segment: result height, tempo suppressed.
    { name: "retake", height: 216, padBottom: 28, hasTempoLane: false },
  ];
  for (const c of cases) {
    test(`${c.name}: top line clears the bar numbers`, () => {
      for (const stepHigh of [40.9, 45.8]) {
        const args = {
          height: c.height,
          padBottom: c.padBottom,
          stepLow: 14.6,
          stepHigh,
          gapSteps: SCORE_STAFF_GAP_STEPS,
          hasTempoLane: c.hasTempoLane,
          showBarNumbers: true,
        };
        const padTop = compactScorePadTop(args);
        const topY = trebleTopLineY({ ...args, padTop });
        expect(topY).toBeGreaterThanOrEqual(
          barNumberBaselineY(c.hasTempoLane) + BAR_NUMBER_CLEARANCE_PX - 1e-9,
        );
      }
    });
  }

  test("the old fixed 6px phrase padding really did overlap", () => {
    const topY = trebleTopLineY({
      height: PHRASE_SYSTEM_HEIGHT_PX,
      padTop: 6,
      padBottom: 12,
      stepLow: 14.6,
      stepHigh: 40.9,
      gapSteps: SCORE_STAFF_GAP_STEPS,
    });
    expect(topY).toBeLessThan(barNumberBaselineY(false));
  });

  test("no bar numbers, no extra padding", () => {
    expect(
      compactScorePadTop({
        height: PHRASE_SYSTEM_HEIGHT_PX,
        padBottom: 12,
        stepLow: 14.6,
        stepHigh: 40.9,
        gapSteps: SCORE_STAFF_GAP_STEPS,
        hasTempoLane: false,
        showBarNumbers: false,
      }),
    ).toBe(6);
  });
});
