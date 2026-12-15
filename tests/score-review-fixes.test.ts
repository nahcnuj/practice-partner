// Pianist review fixes (2026-12-13, mandatory round): stem
// direction unified by the middle line and inward stems
// stopping well short of the other staff; the raw trace
// centered on the notehead, stopping where the sound ended,
// and never omitting the last note; a clear thin-plus-thick
// final barline; a horizontal, not-too-thin half rest with a
// moderate thickness difference from the whole rest; an
// empty bar no wider than a sparse played bar;
// time-signature digits inside the upper and lower halves;
// bar numbers aligned above each bar's left end; and short
// ledger lines through the head's center.

import { describe, expect, test } from "bun:test";
import {
  BAR_NUMBER_OFFSET_PX,
  beamSlantSpaces,
  beamStartY,
  BLOCK_REST_SPACES,
  FINAL_BARLINE_CENTER_SPACES,
  FINAL_BARLINE_RIGHT_SPACES,
  FINAL_BARLINE_SPACES,
  FLAG_HEIGHT_SPACES,
  FLAG_WIDTH_SPACES,
  LEDGER_EXTENSION_SPACES,
  NOTEHEAD_SPACES,
  QUARTER_REST_HEIGHT_SPACES,
  QUARTER_REST_WIDTH_SPACES,
  SCROLL_EDGE_FADE_PX,
  SCROLL_SNAP_PADDING_PX,
  STEM_MAX_SPACES,
  STEM_TARGET_SPACES,
  TIME_SIG_CENTERS_SPACES,
  TIME_SIG_DIGIT_HEIGHT_SPACES,
  TIME_SIG_DIGIT_STROKE_UNITS,
  TIME_SIG_DIGIT_WIDTH_SPACES,
  TRACE_BARLINE_GAP_SPACES,
  TRACE_CENTER_OFFSET_SPACES,
  TRACE_FINAL_GAP_SPACES,
  TRACE_NEXT_NOTE_GAP_SPACES,
  TRACE_ALPHA,
  TRACE_REST_GAP_SPACES,
  TRACE_TAIL_ALPHA,
  TRACE_TAIL_FADE_SPACES,
  TRACE_THICKNESS_SPACES,
  accidentalNeeds,
  barNumberX,
  blockRestVertical,
  columnStemDirections,
  ledgerStepsFor,
  scoreLayout,
  snapScrollPositions,
  stemExtensionSpaces,
  stemLimitStep,
  traceEndBeat,
  traceSegmentsOutsideWhiteHeads,
  timeSigReserveSpaces,
  traceSpanBounds,
} from "../client/src/GrandStaff";
import type {
  NotationNote,
  QuantizedOverlay,
} from "../client/src/notation";

function note(midi: number, beatPos: number, durBeats: number): NotationNote {
  return {
    midi,
    staff: midi >= 60 ? "treble" : "bass",
    start: beatPos,
    beatPos,
    durBeats,
    rawBeatPos: beatPos,
    rawDurBeats: durBeats,
    tieFromPrev: false,
    tieToNext: false,
  };
}

function overlay(
  notes: NotationNote[],
  endBeat = 4,
  rests: QuantizedOverlay["rests"] = [],
): QuantizedOverlay {
  return {
    notes,
    rests,
    beatSec: 0.625,
    origin: 0,
    beatsPerBar: 4,
    timeSigNumerator: 4,
    timeSigDenominator: 4,
    barNumberOffset: 0,
    layoutBeatsPerBar: 4,
    firstDownbeatBeat: 0,
    endBeat,
  };
}

describe("block rests", () => {
  test("both blocks are the standard engraved size", () => {
    // The standard blocks, plainly wider than tall: the
    // whole a little wider and thicker than the half, so
    // size and hanging-versus-sitting together distinguish
    // them at phone size.
    expect(BLOCK_REST_SPACES.whole.width).toBeCloseTo(1.38);
    expect(BLOCK_REST_SPACES.whole.height).toBeCloseTo(0.52);
    expect(BLOCK_REST_SPACES.half.width).toBeCloseTo(1.22);
    expect(BLOCK_REST_SPACES.half.height).toBeCloseTo(0.46);
    expect(BLOCK_REST_SPACES.whole.width).toBeGreaterThan(
      BLOCK_REST_SPACES.half.width,
    );
    expect(BLOCK_REST_SPACES.whole.height).toBeGreaterThan(
      BLOCK_REST_SPACES.half.height,
    );
    expect(BLOCK_REST_SPACES.half.width).toBeGreaterThan(
      BLOCK_REST_SPACES.half.height * 2,
    );
    // Each leaves clear air to the opposite line.
    expect(1 - BLOCK_REST_SPACES.whole.height).toBeGreaterThan(0.45);
    expect(1 - BLOCK_REST_SPACES.half.height).toBeGreaterThan(0.5);
  });

  test("whole hangs from its line, half sits on its line", () => {
    // Treble at a 14px staff space: hang line (D5) y=28,
    // middle line (B4) y=42.
    const whole = blockRestVertical({
      kind: "whole",
      hangY: 28,
      middleY: 42,
      staffSpace: 14,
    });
    expect(whole.referenceY).toBe(28);
    expect(whole.topY).toBe(28);
    expect(whole.bottomY).toBeCloseTo(28 + BLOCK_REST_SPACES.whole.height * 14);
    const half = blockRestVertical({
      kind: "half",
      hangY: 28,
      middleY: 42,
      staffSpace: 14,
    });
    expect(half.referenceY).toBe(42);
    expect(half.bottomY).toBe(42);
    expect(half.topY).toBeCloseTo(42 - BLOCK_REST_SPACES.half.height * 14);
    // Neither crosses into the other's half of the space
    // between the hang line and the middle line.
    expect(whole.bottomY).toBeLessThan(42);
    expect(half.topY).toBeGreaterThan(28);
  });
});

describe("trace end", () => {
  test("a damped half note's trace ends where the sound ended", () => {
    expect(
      traceEndBeat({ beatPos: 8, durBeats: 2, rawDurBeats: 1.18, tieToNext: false }),
    ).toBeCloseTo(9.18);
  });

  test("a ring past the written end is cut at the written end", () => {
    expect(
      traceEndBeat({ beatPos: 8, durBeats: 2, rawDurBeats: 2.4, tieToNext: false }),
    ).toBe(10);
  });

  test("a tied note sounds through its written end", () => {
    expect(
      traceEndBeat({ beatPos: 8, durBeats: 2, rawDurBeats: 1.1, tieToNext: true }),
    ).toBe(10);
  });
});

describe("time signature digits", () => {
  test("each digit fills its half, middle line the border", () => {
    const half = TIME_SIG_DIGIT_HEIGHT_SPACES / 2;
    // As engraved, one digit fills its half of the staff
    // (0..2 and 2..4 spaces from the top line), centered
    // exactly at 1.0 / 3.0, its ink ending just inside the
    // outer and middle lines in both staves — the lower
    // bass digit ends above the bottom line, never
    // crossing it (pianist review, 2026-12-13).
    const strokeHalf = TIME_SIG_DIGIT_STROKE_UNITS / 250 / 2;
    expect(TIME_SIG_CENTERS_SPACES.upper).toBe(1.0);
    expect(TIME_SIG_CENTERS_SPACES.lower).toBe(3.0);
    expect(TIME_SIG_DIGIT_HEIGHT_SPACES).toBeGreaterThan(1.62);
    expect(TIME_SIG_DIGIT_HEIGHT_SPACES).toBeLessThan(1.76);
    // Inside the halves, stroke included, with visible
    // margin from the outer and middle lines.
    expect(TIME_SIG_CENTERS_SPACES.upper - half - strokeHalf).toBeGreaterThan(0.1);
    expect(TIME_SIG_CENTERS_SPACES.upper - half - strokeHalf).toBeLessThan(0.22);
    expect(TIME_SIG_CENTERS_SPACES.upper + half + strokeHalf).toBeLessThan(1.9);
    expect(TIME_SIG_CENTERS_SPACES.lower - half - strokeHalf).toBeGreaterThan(2.1);
    // The lower bass digit ends clearly above the bottom line.
    expect(4 - (TIME_SIG_CENTERS_SPACES.lower + half + strokeHalf)).toBeGreaterThan(0.1);
    expect(4 - (TIME_SIG_CENTERS_SPACES.lower + half + strokeHalf)).toBeLessThan(0.22);
    expect(TIME_SIG_DIGIT_WIDTH_SPACES).toBeGreaterThan(0.98);
    expect(TIME_SIG_DIGIT_WIDTH_SPACES).toBeLessThan(1.12);
    // The reserve leaves clear air for the bass clef's dots
    // on the left and the first notehead on the right, without
    // drifting away from the clefs (user review, 2026-12-15).
    expect(timeSigReserveSpaces(4)).toBeGreaterThan(
      TIME_SIG_DIGIT_WIDTH_SPACES + 1.2,
    );
    expect(timeSigReserveSpaces(4)).toBeLessThan(
      TIME_SIG_DIGIT_WIDTH_SPACES + 1.6,
    );
    expect(timeSigReserveSpaces(12)).toBeGreaterThan(timeSigReserveSpaces(4));
  });
});

describe("trace centerline", () => {
  test("the band centers exactly on the head's center", () => {
    expect(TRACE_CENTER_OFFSET_SPACES).toBe(0);
    // Clear air before barlines, the final barline, and rests,
    // kept small so the terminus reads as the sound's end.
    expect(TRACE_BARLINE_GAP_SPACES).toBeGreaterThanOrEqual(0.32);
    expect(TRACE_BARLINE_GAP_SPACES).toBeLessThanOrEqual(0.4);
    expect(TRACE_FINAL_GAP_SPACES).toBeGreaterThanOrEqual(0.36);
    expect(TRACE_FINAL_GAP_SPACES).toBeLessThanOrEqual(0.44);
    expect(TRACE_REST_GAP_SPACES).toBeGreaterThanOrEqual(0.88);
    expect(TRACE_REST_GAP_SPACES).toBeLessThanOrEqual(0.98);
    expect(TRACE_NEXT_NOTE_GAP_SPACES).toBeGreaterThanOrEqual(0.72);
    expect(TRACE_NEXT_NOTE_GAP_SPACES).toBeLessThanOrEqual(0.82);
    // The band and its terminus stay behind the notation.
    expect(TRACE_THICKNESS_SPACES).toBeLessThan(0.52);
    expect(TRACE_ALPHA).toBeLessThanOrEqual(0.24);
    expect(TRACE_TAIL_FADE_SPACES).toBeGreaterThanOrEqual(0.45);
    expect(TRACE_TAIL_ALPHA).toBeLessThanOrEqual(0.08);
  });
});

describe("ledger lines", () => {
  test("low bass notes below the staff carry their ledger lines", () => {
    // Bass lines are steps 18..26. E2 (step 16) sits on a
    // ledger line, C2 (step 14) needs two, D2 (step 15) one,
    // F2 (step 17, the space below the staff) none.
    expect(ledgerStepsFor(16, "bass")).toEqual([16]);
    expect(ledgerStepsFor(14, "bass")).toEqual([16, 14]);
    expect(ledgerStepsFor(15, "bass")).toEqual([16]);
    expect(ledgerStepsFor(17, "bass")).toEqual([]);
    // Middle C (step 28) carries its ledger line in either
    // staff; B3 (27) above the bass staff needs none.
    expect(ledgerStepsFor(28, "bass")).toEqual([28]);
    expect(ledgerStepsFor(28, "treble")).toEqual([28]);
    expect(ledgerStepsFor(27, "bass")).toEqual([]);
  });

  test("ledger lines extend sufficiently past the head", () => {
    // A definite extension past the head on both sides,
    // without sprawling into a staff-line fragment.
    expect(LEDGER_EXTENSION_SPACES).toBeGreaterThanOrEqual(0.42);
    expect(LEDGER_EXTENSION_SPACES).toBeLessThanOrEqual(0.5);
    // A white head below the bass staff: every ledger line it
    // needs is drawn, so its pitch can be counted.
    expect(ledgerStepsFor(16, "bass")).toEqual([16]);
    expect(ledgerStepsFor(14, "bass")).toEqual([16, 14]);
    expect(ledgerStepsFor(12, "bass")).toEqual([16, 14, 12]);
  });
});

describe("trace bounds aligned to head and value", () => {
  test("an ordinary note's band is cut exactly at its value's end", () => {
    const bounds = traceSpanBounds({
      headX: 100,
      wholeBarCenterX: null,
      barLeftX: 60,
      barRightX: 220,
      headWidthPx: 16,
      rawFraction: 1,
      valueEndX: 180,
      restAfterX: null,
      tieToNext: false,
      staffSpace: 14,
    });
    expect(bounds.fromX).toBe(100);
    // Exactly the value's end: no arbitrary shortening, no
    // overshoot past it.
    expect(bounds.toX).toBe(180);
  });

  test("before a rest the band stops with clear air", () => {
    const bounds = traceSpanBounds({
      headX: 100,
      wholeBarCenterX: null,
      barLeftX: 60,
      barRightX: 220,
      headWidthPx: 16,
      rawFraction: 1,
      valueEndX: 180,
      restAfterX: 180,
      tieToNext: false,
      staffSpace: 14,
    });
    expect(bounds.fromX).toBe(100);
    // Cut well before the following rest's glyph edge
    // (TRACE_REST_GAP_SPACES left of its center): never into
    // the rest's beat, and not a beat early either.
    expect(bounds.toX).toBeCloseTo(180 - 14 * TRACE_REST_GAP_SPACES);
    expect(bounds.toX).toBeGreaterThan(100);
  });

  test("before the next note the band stops clear of its head", () => {
    const bounds = traceSpanBounds({
      headX: 100,
      wholeBarCenterX: null,
      barLeftX: 60,
      barRightX: 260,
      headWidthPx: 16,
      rawFraction: 1,
      valueEndX: 180,
      restAfterX: null,
      nextNoteX: 180,
      tieToNext: false,
      staffSpace: 14,
    });
    // Cut visibly before the next head's left rim (about
    // 0.55 spaces left of its center): the tail never
    // overlaps the next note.
    expect(bounds.toX).toBeCloseTo(180 - 14 * TRACE_NEXT_NOTE_GAP_SPACES);
    expect(bounds.toX).toBeLessThan(180 - 14 * 0.55);
    // A tied note sounds through into its next piece.
    const tied = traceSpanBounds({
      headX: 100,
      wholeBarCenterX: null,
      barLeftX: 60,
      barRightX: 260,
      headWidthPx: 16,
      rawFraction: 1,
      valueEndX: 180,
      restAfterX: null,
      nextNoteX: 180,
      tieToNext: true,
      staffSpace: 14,
    });
    expect(tied.toX).toBe(180);
  });

  test("a band ending on a barline stops clear of the line", () => {
    const bounds = traceSpanBounds({
      headX: 100,
      wholeBarCenterX: null,
      barLeftX: 60,
      barRightX: 220,
      headWidthPx: 16,
      rawFraction: 1,
      // The value's end beat sits a barline inset past the
      // drawn line; the band must not reach either.
      valueEndX: 232,
      barlineAfterX: 220,
      restAfterX: null,
      tieToNext: false,
      staffSpace: 14,
    });
    expect(bounds.toX).toBeCloseTo(220 - 14 * TRACE_BARLINE_GAP_SPACES);
    expect(bounds.toX).toBeLessThan(220);
  });

  test("a whole-bar value's band runs from its head to the sound's end", () => {
    const bounds = traceSpanBounds({
      headX: 200,
      wholeBarCenterX: 200,
      barLeftX: 120,
      barRightX: 280,
      headWidthPx: 24,
      rawFraction: 1,
      valueEndX: 280,
      restAfterX: null,
      tieToNext: false,
      staffSpace: 14,
    });
    // Starts at the centered head's center and runs right,
    // stopping clear of the bar's right barline: the final
    // note's trace emerges from behind its white head instead
    // of vanishing inside it.
    expect(bounds.fromX).toBe(200);
    expect(bounds.toX).toBeCloseTo(280 - 14 * TRACE_FINAL_GAP_SPACES);
    const visible = traceSegmentsOutsideWhiteHeads(
      bounds.fromX,
      bounds.toX,
      [{ fromX: 188, toX: 212 }],
      14,
    );
    expect(visible.length).toBe(1);
    expect(visible[0]?.fromX).toBe(212);
    // A damped whole-bar value still emerges past the rim.
    const damped = traceSpanBounds({
      headX: 200,
      wholeBarCenterX: 200,
      barLeftX: 120,
      barRightX: 280,
      headWidthPx: 24,
      rawFraction: 0.2,
      valueEndX: 280,
      restAfterX: null,
      tieToNext: false,
      staffSpace: 14,
    });
    expect(damped.toX).toBeGreaterThan(212);
    expect(damped.toX).toBeLessThan(bounds.toX);
  });
});

describe("notehead family", () => {
  test("black, void and whole heads share one proportion", () => {
    // Every head about one space tall; widths step up
    // gently, the whole no longer dwarfing the half.
    for (const head of [
      NOTEHEAD_SPACES.black,
      NOTEHEAD_SPACES.void,
      NOTEHEAD_SPACES.whole,
    ]) {
      expect(head.height).toBeGreaterThan(0.95);
      expect(head.height).toBeLessThan(1.08);
    }
    expect(NOTEHEAD_SPACES.black.width).toBeCloseTo(1.1, 1);
    expect(NOTEHEAD_SPACES.void.width).toBeGreaterThan(
      NOTEHEAD_SPACES.black.width,
    );
    expect(NOTEHEAD_SPACES.void.width).toBeGreaterThan(1.15);
    expect(NOTEHEAD_SPACES.void.width).toBeLessThan(1.28);
    expect(NOTEHEAD_SPACES.whole.width).toBeGreaterThan(
      NOTEHEAD_SPACES.void.width,
    );
    expect(NOTEHEAD_SPACES.whole.width).toBeGreaterThan(1.4);
    expect(NOTEHEAD_SPACES.whole.width).toBeLessThan(1.52);
  });
});

describe("stem length and direction", () => {
  test("inward stems stop well short of the other staff", () => {
    expect(STEM_MAX_SPACES).toBeCloseTo(3.5);
    // A left-hand stem-up ends at step 27, the space above
    // the bass top line — half a space past its own staff,
    // 1.5 spaces below the treble bottom line (30). A
    // treble stem-down mirrors it at step 29, half a space
    // below the treble bottom line, 1.5 spaces above the
    // bass top line (26). No tip stands more than half a
    // space past its own staff's outer line (issue #19).
    expect(stemLimitStep("bass", false)).toBe(27);
    expect(stemLimitStep("treble", true)).toBe(29);
    expect((30 - (stemLimitStep("bass", false) ?? 30)) / 2).toBeCloseTo(1.5);
    expect(((stemLimitStep("treble", true) ?? 26) - 26) / 2).toBeCloseTo(1.5);
    // A bass C3 (step 21, just below its middle line) still
    // gets a 3-space stem, and a treble B4 (step 34, on the
    // middle line) a 2.5-space one.
    expect(((stemLimitStep("bass", false) ?? 21) - 21) / 2).toBeCloseTo(3);
    expect((34 - (stemLimitStep("treble", true) ?? 34)) / 2).toBeCloseTo(2.5);
    expect(stemLimitStep("treble", false)).toBeNull();
    expect(stemLimitStep("bass", true)).toBeNull();
  });

  test("a chord's whole stem stays at the 3.5-space cap", () => {
    expect(STEM_TARGET_SPACES).toBeLessThan(STEM_MAX_SPACES);
    expect(stemExtensionSpaces(0)).toBeCloseTo(STEM_TARGET_SPACES);
    expect(stemExtensionSpaces(1)).toBeCloseTo(2.5);
    expect(2 + stemExtensionSpaces(2)).toBeCloseTo(3.5);
    // Only a chord spanning nearly the cap keeps a stub.
    expect(stemExtensionSpaces(3.2)).toBeCloseTo(0.65);
  });

  test("beam stems cluster near one length, capped at 3.5", () => {
    // Stem-down pair a third apart (staffSpace 14): slant is
    // shallow, and both stems land between 2.35 and 3.5
    // spaces instead of one pole and one stub.
    expect(Math.abs(beamSlantSpaces(2))).toBeLessThanOrEqual(0.3);
    expect(Math.abs(beamSlantSpaces(7))).toBeGreaterThan(0.45);
    expect(Math.abs(beamSlantSpaces(7))).toBeLessThanOrEqual(0.65);
    expect(beamSlantSpaces(0)).toBe(0);
    const staffSpace = 14;
    const slantPx = beamSlantSpaces(-2) * staffSpace;
    const columns = [
      { nearestY: 100, farthestY: 100, t: 0 },
      { nearestY: 86, farthestY: 86, t: 1 },
    ];
    const beamY = beamStartY({
      columns,
      stemDown: true,
      slantPx,
      limitY: 100 + staffSpace * 6,
      staffSpace,
    });
    const lengths = columns.map(
      (column) => (beamY + slantPx * column.t - column.farthestY) / staffSpace,
    );
    for (const length of lengths) {
      expect(length).toBeLessThanOrEqual(3.5 + 1e-6);
      expect(length).toBeGreaterThan(2.35);
    }
    expect(Math.abs((lengths[0] ?? 0) - (lengths[1] ?? 0))).toBeLessThan(0.85);
    // The inward limit is hard: no stem end past it, even
    // when the desired beam sits beyond.
    const limited = beamStartY({
      columns,
      stemDown: true,
      slantPx,
      limitY: 100 + staffSpace * 2,
      staffSpace,
    });
    expect(limited + Math.max(0, slantPx)).toBeLessThanOrEqual(
      100 + staffSpace * 2 + 1e-6,
    );
    // Stem-up mirrors it.
    const upColumns = [
      { nearestY: 114, farthestY: 114, t: 0 },
      { nearestY: 100, farthestY: 100, t: 1 },
    ];
    const upSlant = beamSlantSpaces(-2) * staffSpace;
    const upBeamY = beamStartY({
      columns: upColumns,
      stemDown: false,
      slantPx: upSlant,
      limitY: 100 - staffSpace * 6,
      staffSpace,
    });
    for (const column of upColumns) {
      const length =
        (column.farthestY - (upBeamY + upSlant * column.t)) / staffSpace;
      expect(length).toBeLessThanOrEqual(3.5 + 1e-6);
      expect(length).toBeGreaterThan(2.35);
    }
  });

  test("C5 stems down uniformly, even beamed with low notes", () => {
    // E4-C5 eighth pair: the farthest-note rule alone flipped
    // the group (and the C5) stem-up.
    const quantized = overlay([note(64, 0, 0.5), note(72, 0.5, 0.5), note(67, 1, 1)]);
    const spelled = new Map(
      quantized.notes.map((n, i) => [
        i,
        { step: [30, 35, 32][i] ?? 30, alteration: 0 as const, kind: null },
      ]),
    );
    const dirs = columnStemDirections(quantized, spelled);
    expect(dirs.get("treble@0.5")?.stemDown).toBe(true);
    expect(dirs.get("treble@0")?.stemDown).toBe(true);
    // The demo's first bar: E4 G4 C5 G4 quarters.
    const demo = overlay([
      note(64, 0, 1),
      note(67, 1, 1),
      note(72, 2, 1),
      note(67, 3, 1),
    ]);
    const demoSpelled = new Map(
      demo.notes.map((n, i) => [
        i,
        { step: [30, 32, 35, 32][i] ?? 30, alteration: 0 as const, kind: null },
      ]),
    );
    const demoDirs = columnStemDirections(demo, demoSpelled);
    expect(demoDirs.get("treble@2")?.stemDown).toBe(true);
    expect(demoDirs.get("treble@0")?.stemDown).toBe(false);
  });
});

describe("beam stem-length variation and flags", () => {
  test("a wide beamed interval does not fan into pole and stub", () => {
    const staffSpace = 14;
    // Stem-down columns a fourth apart in staff position:
    // the beam slant and placement together keep both stems
    // under the cap and much closer than the pitch span.
    const slantPx = beamSlantSpaces(-4) * staffSpace;
    const columns = [
      { nearestY: 112, farthestY: 112, t: 0 },
      { nearestY: 84, farthestY: 84, t: 1 },
    ];
    const beamY = beamStartY({
      columns,
      stemDown: true,
      slantPx,
      limitY: 112 + staffSpace * 4,
      staffSpace,
    });
    const lengths = columns.map(
      (column) => (beamY + slantPx * column.t - column.farthestY) / staffSpace,
    );
    for (const length of lengths) {
      expect(length).toBeLessThanOrEqual(STEM_MAX_SPACES + 1e-6);
      expect(length).toBeGreaterThan(1.8);
    }
    expect(Math.abs((lengths[0] ?? 0) - (lengths[1] ?? 0))).toBeLessThan(1.65);
  });

  test("a lone flag has a natural open proportion", () => {
    expect(FLAG_WIDTH_SPACES).toBeGreaterThan(0.8);
    expect(FLAG_WIDTH_SPACES).toBeLessThan(0.92);
    expect(FLAG_HEIGHT_SPACES).toBeGreaterThan(1.95);
    expect(FLAG_HEIGHT_SPACES).toBeLessThan(2.12);
  });
});

describe("quarter rest size", () => {
  test("standard proportion, readable beside a quarter note", () => {
    // The engraved sign, about 0.74 x 2.45 spaces: readable
    // beside a quarter note without being enlarged into a
    // competing mark.
    expect(QUARTER_REST_WIDTH_SPACES).toBeGreaterThan(0.7);
    expect(QUARTER_REST_WIDTH_SPACES).toBeLessThan(0.8);
    expect(QUARTER_REST_HEIGHT_SPACES).toBeGreaterThan(2.38);
    expect(QUARTER_REST_HEIGHT_SPACES).toBeLessThan(2.52);
    // Centered on the middle line, clear of the outer lines.
    expect(QUARTER_REST_HEIGHT_SPACES / 2).toBeLessThan(1.35);
  });
});

describe("trace hidden inside white noteheads", () => {
  test("only the part inside a white head is hidden", () => {
    expect(
      traceSegmentsOutsideWhiteHeads(
        190,
        210,
        [{ fromX: 188, toX: 212 }],
        14,
      ),
    ).toEqual([]);
    // But a band running past the rim keeps its visible part,
    // even when that part is short: the last note is not
    // omitted for being brief.
    expect(
      traceSegmentsOutsideWhiteHeads(
        200,
        218,
        [{ fromX: 188, toX: 212 }],
        14,
      ),
    ).toEqual([{ fromX: 212, toX: 218 }]);
  });

  test("a half note's band emerges from behind its head's rim", () => {
    const segments = traceSegmentsOutsideWhiteHeads(
      100,
      180,
      [{ fromX: 92, toX: 108 }],
      14,
    );
    expect(segments).toEqual([{ fromX: 108, toX: 180 }]);
  });

  test("a band passing a white head at its height is cut around it", () => {
    const segments = traceSegmentsOutsideWhiteHeads(
      100,
      220,
      [{ fromX: 150, toX: 166 }],
      14,
    );
    expect(segments).toEqual([
      { fromX: 100, toX: 150 },
      { fromX: 166, toX: 220 },
    ]);
  });
});

describe("bar numbers and scroll resting places", () => {
  test("a bar number's left edge aligns with its bar's left end", () => {
    const xForBeat = (beat: number) => 140 + beat * 30;
    // Plain barline inset 12; an accidental-opening bar's
    // barline sits 34 left of its first beat, and the number
    // follows the drawn line, not the beat — its left edge
    // aligned with the bar's left end, every bar the same.
    expect(
      barNumberX({
        barBeat: 4,
        xForBeat,
        barlineInsetFor: () => 12,
      }),
    ).toBe(248 + BAR_NUMBER_OFFSET_PX);
    expect(
      barNumberX({
        barBeat: 8,
        xForBeat,
        barlineInsetFor: () => 34,
      }),
    ).toBe(346 + BAR_NUMBER_OFFSET_PX);
  });

  test("the edge fade is narrow and the snap rests clear of it", () => {
    // A clean clip, not a wide band of grey half-notes; at a
    // snap resting place the barline and the number just
    // inside it sit clear of the fade.
    expect(SCROLL_EDGE_FADE_PX).toBeLessThanOrEqual(24);
    expect(BAR_NUMBER_OFFSET_PX).toBeGreaterThanOrEqual(2);
    expect(BAR_NUMBER_OFFSET_PX).toBeLessThanOrEqual(4);
    expect(SCROLL_SNAP_PADDING_PX).toBeGreaterThan(SCROLL_EDGE_FADE_PX);
    expect(
      SCROLL_SNAP_PADDING_PX + BAR_NUMBER_OFFSET_PX,
    ).toBeGreaterThan(SCROLL_EDGE_FADE_PX + 4);
  });

  test("scroll rests at bar boundaries and at the very end", () => {
    // Barlines at x 0 / 260 / 520 in a 700px score viewed
    // through 360px: resting places put each barline 18px
    // inside the left edge, plus the end position.
    expect(snapScrollPositions([0, 260, 520], 18, 340)).toEqual([
      0, 242, 340,
    ]);
    expect(snapScrollPositions([0], 18, 0)).toEqual([0]);
  });
});

describe("final and whole-rest bar widths", () => {
  test("a sparse final bar does not stand empty on its right", () => {
    // Whole note over a half note + half rest: the final bar
    // uses the ordinary played-bar minimum, not an inflated
    // width plus trailing padding (pianist review,
    // 2026-12-13: the right side was empty).
    const quantized = overlay(
      [note(72, 4, 4), note(48, 4, 2), note(64, 0, 1)],
      8,
      [{ staff: "bass", start: 6, beatPos: 6, durBeats: 2, wholeBar: false }],
    );
    const layout = scoreLayout(quantized, accidentalNeeds(quantized));
    const finalBarWidth = layout.unitsAt(8) - layout.unitsAt(4);
    expect(finalBarWidth).toBeGreaterThanOrEqual(0.6 * 4 - 1e-6);
    expect(finalBarWidth).toBeLessThan(0.72 * 4);
  });

  test("an empty bar is in proportion: no wider than a sparse played bar", () => {
    const quantized = overlay([note(64, 4, 1), note(67, 5, 1)], 8, [
      { staff: "treble", start: 0, beatPos: 0, durBeats: 4, wholeBar: true },
      { staff: "bass", start: 0, beatPos: 0, durBeats: 4, wholeBar: true },
    ]);
    const layout = scoreLayout(quantized, accidentalNeeds(quantized));
    // The played-bar minimum (0.6 a beat), not wider: its
    // centered rest clears the barlines without the empty
    // bar sprawling beside played bars.
    expect(layout.unitsAt(4)).toBeGreaterThanOrEqual(0.6 * 4 - 1e-6);
    expect(layout.unitsAt(4)).toBeLessThan(0.64 * 4);
  });

  test("the final barline is a clear thin-plus-thick pair", () => {
    expect(FINAL_BARLINE_SPACES.thin).toBeGreaterThanOrEqual(0.14);
    expect(FINAL_BARLINE_SPACES.thin).toBeLessThanOrEqual(0.18);
    expect(FINAL_BARLINE_SPACES.thick).toBeGreaterThanOrEqual(
      FINAL_BARLINE_SPACES.thin * 3,
    );
    expect(FINAL_BARLINE_SPACES.gap).toBeGreaterThanOrEqual(0.28);
    expect(FINAL_BARLINE_SPACES.gap).toBeLessThanOrEqual(0.34);
    expect(FINAL_BARLINE_RIGHT_SPACES).toBeCloseTo(
      FINAL_BARLINE_SPACES.thin / 2 +
        FINAL_BARLINE_SPACES.gap +
        FINAL_BARLINE_SPACES.thick,
    );
    expect(FINAL_BARLINE_CENTER_SPACES).toBeGreaterThan(0);
    expect(FINAL_BARLINE_CENTER_SPACES).toBeLessThan(FINAL_BARLINE_RIGHT_SPACES);
  });
});
