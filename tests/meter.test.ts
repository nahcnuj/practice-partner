// Meter reading judged relative to the performance itself
// (user instruction, 2026-12-13): practice is unsteady by
// premise, so a fixed accent-contrast threshold must not reject
// an even, readable performance — the 2026-12-13 scale recording
// scored 0.141 against a fixed 0.16 bar, its accents dragged by
// one speaker-resonating pitch, and its score came back without
// barlines. Candidates now compete on accent-profile correlation
// relative to the performance's own spread, with a musical prior
// toward 4/4 (an even sequence is ordinarily heard in four) at
// low confidence when the accents themselves say little.

import { describe, expect, test } from "bun:test";
import { estimateMeter, type MeterHint } from "../client/src/audio";

// One onset per beat at BPM 85, with the given accent strengths.
function meterOf(peaks: number[], bpm: number | null = 85) {
  const times = peaks.map((_, i) => i * (60 / 85));
  return estimateMeter(times, peaks, bpm);
}

// The debug recording's per-note RMS peaks, ド4 up to ド5 and back.
// The descending ミ4 (0.140) is the speaker resonance.
const SCALE_PEAKS = [
  0.044, 0.066, 0.089, 0.049, 0.06, 0.063, 0.052, 0.063, 0.056, 0.064,
  0.046, 0.041, 0.14, 0.048, 0.041,
];

describe("estimateMeter", () => {
  test("the scale recording reads as 4/4 from the first note", () => {
    const meter = meterOf(SCALE_PEAKS);
    expect(meter?.beatsPerBar).toBe(4);
    expect(meter?.phase).toBe(0);
    // The accents only weakly support it, and the confidence
    // says so instead of overstating the reading.
    expect(meter?.confidence).toBeGreaterThan(0.45);
    expect(meter?.confidence).toBeLessThan(0.75);
  });

  test("a resonating outlier cannot drag the reading", () => {
    const exaggerated = SCALE_PEAKS.map((peak, i) =>
      i === 12 ? peak * 10 : peak,
    );
    expect(meterOf(exaggerated)).toEqual(meterOf(SCALE_PEAKS));
  });

  test("an even sequence leans to 4/4 at low confidence", () => {
    const meter = meterOf(Array(16).fill(0.06));
    expect(meter?.beatsPerBar).toBe(4);
    expect(meter?.phase).toBe(0);
    expect(meter?.confidence).toBeLessThan(0.6);
  });

  test("clear 3/4 accents outweigh the 4/4 prior", () => {
    const meter = meterOf(
      Array.from({ length: 24 }, (_, i) => (i % 3 === 0 ? 0.09 : 0.05)),
    );
    expect(meter?.beatsPerBar).toBe(3);
    expect(meter?.phase).toBe(0);
    expect(meter?.confidence).toBeGreaterThan(0.8);
  });

  test("clear 2/4 accents are not absorbed into 4/4", () => {
    const meter = meterOf(
      Array.from({ length: 24 }, (_, i) => (i % 2 === 0 ? 0.09 : 0.05)),
    );
    expect(meter?.beatsPerBar).toBe(2);
    expect(meter?.phase).toBe(0);
  });

  test("demo-shaped 4/4 (bass downbeats, medium beat 3) reads as 4/4", () => {
    const bar = [0.95, 0.47, 0.72, 0.49, 0.92, 0.46, 0.52, 0.44];
    const meter = meterOf([...bar, ...bar, ...bar, ...bar]);
    expect(meter?.beatsPerBar).toBe(4);
    expect(meter?.phase).toBe(0);
    expect(meter?.confidence).toBeGreaterThan(0.8);
  });

  test("unsteady 4/4 accents still read as 4/4", () => {
    const meter = meterOf([
      0.07, 0.05, 0.062, 0.048, 0.066, 0.052, 0.058, 0.046, 0.072, 0.049,
      0.06, 0.051, 0.068, 0.047, 0.064, 0.05,
    ]);
    expect(meter?.beatsPerBar).toBe(4);
    expect(meter?.phase).toBe(0);
  });

  test("a pickup start keeps its phase against the start prior", () => {
    // Weak pickup, then strong–weak–medium–weak bars.
    const meter = meterOf([
      0.048, 0.075, 0.05, 0.062, 0.048, 0.073, 0.051, 0.06, 0.047, 0.074,
      0.049, 0.063, 0.048, 0.072, 0.05, 0.061, 0.047,
    ]);
    expect(meter?.beatsPerBar).toBe(4);
    expect(meter?.phase).toBe(3);
  });

  test("nothing to read a meter from stays null", () => {
    expect(meterOf(Array(8).fill(0.06))).toBeNull();
    expect(meterOf(Array(16).fill(0.06), null)).toBeNull();
  });
});

// 2/2 (cut time) joined the candidates after 「小さな世界」 —
// a 2/2 piece — was read as 4/4 once and 3/4 the next time
// (2026-12-13). 2/2 shares its barlines with 4/4; what
// separates them is the beat unit: two half-note beats carrying
// the bar, weak or empty quarter subdivisions between them, and
// a quarter pulse that runs fast because the felt beat is the
// half note. At a moderate tempo with even quarters the two
// are honestly hard to tell apart — that is what the player's
// correction (the hint) is for, and it must win outright.
describe("estimateMeter: 2/2 and correction", () => {
  function beatsOf(
    entries: { beat: number; peak: number }[],
    bpm: number,
    hint?: MeterHint,
  ) {
    return estimateMeter(
      entries.map((entry) => entry.beat * (60 / bpm)),
      entries.map((entry) => entry.peak),
      bpm,
      hint,
    );
  }

  test("half-note beats only, fast quarter pulse: 2/2", () => {
    const meter = beatsOf(
      Array.from({ length: 32 }, (_, i) => ({
        beat: i * 2,
        peak: i % 2 === 0 ? 0.09 : 0.07,
      })),
      144,
    );
    expect(meter?.beatsPerBar).toBe(4);
    expect(meter?.beatUnit).toBe(2);
    expect(meter?.phase).toBe(0);
  });

  test("weak quarter subdivisions under half-note beats: 2/2", () => {
    const meter = beatsOf(
      Array.from({ length: 64 }, (_, i) => ({
        beat: i,
        peak: i % 4 === 0 ? 0.09 : i % 4 === 2 ? 0.075 : 0.04,
      })),
      144,
    );
    expect(meter?.beatUnit).toBe(2);
    expect(meter?.phase).toBe(0);
  });

  test("all four quarters as beats, medium beat 3: 4/4 even when fast", () => {
    const meter = beatsOf(
      Array.from({ length: 64 }, (_, i) => ({
        beat: i,
        peak: i % 4 === 0 ? 0.09 : i % 4 === 2 ? 0.07 : 0.055,
      })),
      144,
    );
    expect(meter?.beatsPerBar).toBe(4);
    expect(meter?.beatUnit).toBe(4);
  });

  test("2/2 with a quarter pickup keeps its phase", () => {
    const meter = beatsOf(
      [
        { beat: 0, peak: 0.04 },
        ...Array.from({ length: 32 }, (_, i) => ({
          beat: 1 + i * 2,
          peak: i % 2 === 0 ? 0.09 : 0.07,
        })),
      ],
      144,
    );
    expect(meter?.beatUnit).toBe(2);
    expect(meter?.phase).toBe(3);
  });

  test("a taught 2/2 correction wins over 3/4-shaped accents", () => {
    const meter = beatsOf(
      Array.from({ length: 24 }, (_, i) => ({
        beat: i,
        peak: i % 3 === 0 ? 0.09 : 0.05,
      })),
      85,
      { beatsPerBar: 4, beatUnit: 2, pickupBeats: null },
    );
    expect(meter?.beatsPerBar).toBe(4);
    expect(meter?.beatUnit).toBe(2);
    expect(meter?.corrected).toBe(true);
    expect(meter?.confidence).toBeGreaterThan(0.9);
  });

  test("a taught pickup length fixes the phase", () => {
    const meter = beatsOf(
      Array.from({ length: 24 }, (_, i) => ({
        beat: i,
        peak: i % 3 === 0 ? 0.09 : 0.05,
      })),
      85,
      { beatsPerBar: 4, beatUnit: 2, pickupBeats: 1 },
    );
    expect(meter?.phase).toBe(3);
  });

  test("an even sequence at a moderate tempo is not pulled into 2/2", () => {
    const meter = meterOf(Array(32).fill(0.06));
    expect(meter?.beatsPerBar).toBe(4);
    expect(meter?.beatUnit).toBe(4);
    expect(meter?.confidence).toBeLessThan(0.6);
  });
});
