// Stem direction by the middle line (pianist review,
// 2026-12-13): low treble notes must stem up, notes on or above
// the middle line stem down, and the bass staff mirrors around
// its own middle line. A beamed group follows its farthest note.

import { describe, expect, test } from "bun:test";
import { columnStemDirections } from "../client/src/GrandStaff";
import type { NotationNote, QuantizedOverlay } from "../client/src/notation";

function overlay(notes: [number, "treble" | "bass", number, number][]): QuantizedOverlay {
  const written: NotationNote[] = notes.map(([midi, staff, beatPos, durBeats]) => ({
    midi,
    staff,
    start: beatPos,
    beatPos,
    durBeats,
    rawBeatPos: beatPos,
    rawDurBeats: durBeats,
    tieFromPrev: false,
    tieToNext: false,
  }));
  return {
    notes: written,
    rests: [],
    beatSec: 1,
    origin: 0,
    beatsPerBar: 4,
    timeSigNumerator: 4,
    timeSigDenominator: 4,
    barNumberOffset: 0,
    layoutBeatsPerBar: 4,
    firstDownbeatBeat: 0,
    endBeat: 8,
  };
}

describe("stem direction", () => {
  test("treble: below the middle line up, on/above it down", () => {
    // C4 D4 E4 G4 A4 below B4 (middle line); B4 C5 on/above.
    const dirs = columnStemDirections(
      overlay([
        [60, "treble", 0, 1],
        [62, "treble", 1, 1],
        [64, "treble", 2, 1],
        [67, "treble", 3, 1],
        [69, "treble", 4, 1],
        [71, "treble", 5, 1],
        [72, "treble", 6, 1],
      ]),
      new Map(),
    );
    expect([0, 1, 2, 3, 4].map((beat) => dirs.get(`treble@${beat}`)?.stemDown)).toEqual([
      false, false, false, false, false,
    ]);
    expect([5, 6].map((beat) => dirs.get(`treble@${beat}`)?.stemDown)).toEqual([true, true]);
  });

  test("bass: below its middle line up, on/above it down", () => {
    // C3 (below D3 middle line) up; D3, F3 down.
    const dirs = columnStemDirections(
      overlay([
        [48, "bass", 0, 1],
        [50, "bass", 1, 1],
        [53, "bass", 2, 1],
      ]),
      new Map(),
    );
    expect(dirs.get("bass@0")?.stemDown).toBe(false);
    expect(dirs.get("bass@1")?.stemDown).toBe(true);
    expect(dirs.get("bass@2")?.stemDown).toBe(true);
  });
});
