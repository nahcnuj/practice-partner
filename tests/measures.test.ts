// Measure counting, pinned against the real example that exposed
// it (2026-12-13): a 97-second through-play of 「小さな世界」
// whose coaching words said 「後半で高いほうへ上がっていく
// ところ」 and could not answer 「何小節目？」. Re-analysing the
// debug recording (session 13, recording 3) with the score's own
// tempo/meter reading gives 39 bars, with the late rise to ド6
// in bar 38 — but only after two fixes pinned here and in
// audio.ts: the note list no longer truncates the opening
// (SCORE_NOTE_LIMIT), and a レ♯6/ミ6 partial phantom over a bass
// note does not outrank the real peak when locating the mountain.

import { describe, expect, test } from "bun:test";
import {
  barNumberAtBeat,
  barTopsLine,
  summarizeMeasures,
  type MeasureNote,
} from "../server/src/measures";

// 39 bars of 4/4 at BPM 60 (one beat = one second): a treble note
// on each downbeat, the mountain （ド6) in bar 38, and a ミ6
// partial phantom over a bass レ3 in bar 25.
function throughPlayNotes(): MeasureNote[] {
  const notes: MeasureNote[] = [];
  for (let bar = 1; bar <= 39; bar++) {
    const start = (bar - 1) * 4;
    notes.push({ midi: 48, start, dur: 1 });
    notes.push({
      midi: bar === 38 ? 84 : bar === 39 ? 81 : bar === 25 ? 79 : 72,
      start,
      dur: 1,
    });
  }
  notes.push({ midi: 50, start: 24 * 4, dur: 1 });
  notes.push({ midi: 88, start: 24 * 4, dur: 0.4 });
  return notes;
}

describe("summarizeMeasures: 39-bar through-play, mountain in bar 38", () => {
  const summary = summarizeMeasures({
    notes: throughPlayNotes(),
    tempoBpm: 60,
    meter: { beatsPerBar: 4, confidence: 0.61, phase: 0 },
  });

  test("counts all 39 bars from the first downbeat", () => {
    expect(summary?.totalBars).toBe(39);
    expect(summary?.pickupBeats).toBe(0);
  });

  test("the late mountain is bar 38, not the bar-25 partial phantom", () => {
    expect(summary?.latePeakBar).toBe(38);
    expect(summary?.latePeakMidi).toBe(84);
    expect(summary?.peakBar).toBe(38);
    // The phantom stays out of the bar tops; bar 25 tops at ソ5.
    expect(summary?.barTops[24]).toBe(79);
    expect(summary?.barTops[37]).toBe(84);
  });

  test("the words name the place by bar number", () => {
    expect(summary?.text).toContain("全39小節");
    expect(summary?.text).toContain("第38小節");
    expect(summary?.text).toContain("最後は第39小節");
  });

  test("per-bar tops are material for locating places by number", () => {
    const line = summary ? barTopsLine(summary) : null;
    expect(line).toContain("38:ド6");
    expect(line).toContain("音名を並べて感想にしない");
  });
});

describe("bar numbering convention", () => {
  test("first complete bar is 1, a pickup is 0", () => {
    // One pickup beat, then downbeats at beats 1, 5, 9, ...
    expect(barNumberAtBeat(0, 4, 1)).toBe(0);
    expect(barNumberAtBeat(1, 4, 1)).toBe(1);
    expect(barNumberAtBeat(4.5, 4, 1)).toBe(1);
    expect(barNumberAtBeat(5, 4, 1)).toBe(2);
    expect(barNumberAtBeat(0, 4, 0)).toBe(1);
    expect(barNumberAtBeat(37 * 4, 4, 0)).toBe(38);
  });

  test("a pickup performance says so and numbers from the first full bar", () => {
    const notes: MeasureNote[] = [
      { midi: 72, start: 0, dur: 1 }, // pickup beat
      { midi: 74, start: 1, dur: 1 }, // bar 1
      { midi: 76, start: 5, dur: 1 }, // bar 2
      { midi: 79, start: 9, dur: 1 }, // bar 3
    ];
    const summary = summarizeMeasures({
      notes,
      tempoBpm: 60,
      meter: { beatsPerBar: 4, confidence: 0.8, phase: 3 },
    });
    expect(summary?.pickupBeats).toBe(1);
    expect(summary?.totalBars).toBe(3);
    expect(summary?.text).toContain("弱起");
    expect(summary?.barTops).toEqual([74, 76, 79]);
  });

  test("no meter or no tempo means no invented bar numbers", () => {
    const notes = throughPlayNotes();
    expect(
      summarizeMeasures({ notes, tempoBpm: 60, meter: null }),
    ).toBeNull();
    expect(
      summarizeMeasures({
        notes,
        tempoBpm: null,
        meter: { beatsPerBar: 4, confidence: 0.6, phase: 0 },
      }),
    ).toBeNull();
    expect(
      summarizeMeasures({
        notes: [{ midi: 72, start: 0, dur: 1 }],
        tempoBpm: 60,
        meter: { beatsPerBar: 4, confidence: 0.6, phase: 0 },
      }),
    ).toBeNull();
  });
});

describe("final ring past the last barline", () => {
  test("a decaying ring into a ninth bar does not make nine bars", () => {
    // The demo's shape: eight 4/4 bars at BPM 60, the final
    // bass whole note ringing 0.8 beat past the final barline.
    // The score's final bar is bar 8; the words must agree.
    const notes: MeasureNote[] = [];
    for (let bar = 0; bar < 8; bar++) {
      notes.push({ midi: 72, start: bar * 4, dur: 1 });
    }
    notes.push({ midi: 48, start: 28, dur: 4.8 });
    const summary = summarizeMeasures({
      notes,
      tempoBpm: 60,
      meter: { beatsPerBar: 4, confidence: 0.9, phase: 0 },
    });
    expect(summary?.totalBars).toBe(8);
    expect(summary?.text).toContain("全8小節");
    expect(summary?.text).not.toContain("第9小節");
  });

  test("a value tied a beat or more into the last bar counts it", () => {
    const notes: MeasureNote[] = [];
    for (let bar = 0; bar < 8; bar++) {
      notes.push({ midi: 72, start: bar * 4, dur: 1 });
    }
    notes.push({ midi: 48, start: 28, dur: 6 });
    const summary = summarizeMeasures({
      notes,
      tempoBpm: 60,
      meter: { beatsPerBar: 4, confidence: 0.9, phase: 0 },
    });
    expect(summary?.totalBars).toBe(9);
  });
});
