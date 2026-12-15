// Engraving spacing ratio (user, 2026-12-13): a note's width is
// not proportional to its duration — in MuseScore's default a
// half note takes 1.5x a quarter note's width, not 2x, and each
// doubling of duration multiplies the spacing by 1.5. The score
// scrolls sideways, so no bar is stretched to a right edge and
// the ratio is the initial width each value asks for; ink minima
// (noteheads, accidental columns) widen a segment only where
// they need more room, which at this scale governs values
// shorter than a quarter. These tests pin the ratio in the
// layout, the quarter-note reference width it is anchored to,
// and that a dense beat widens only itself instead of inflating
// every beat of its bar (the old constant-beat-width rule).

import { describe, expect, test } from "bun:test";
import { accidentalNeeds, scoreLayout } from "../client/src/GrandStaff";
import {
  idealSpacingUnits,
  QUARTER_SPACING_UNITS,
  SPACING_RATIO_PER_DOUBLING,
  type NotationNote,
  type QuantizedOverlay,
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

function overlay(notes: NotationNote[], endBeat = 4): QuantizedOverlay {
  return {
    notes,
    rests: [],
    beatSec: 0.625,
    origin: 0,
    beatsPerBar: 4,
    timeSigNumerator: 2,
    timeSigDenominator: 2,
    barNumberOffset: 0,
    layoutBeatsPerBar: 4,
    firstDownbeatBeat: 0,
    endBeat,
  };
}

// Center-to-center spacing between two beat positions, in layout
// units, as drawn.
function spacingOf(quantized: QuantizedOverlay, from: number, to: number): number {
  const layout = scoreLayout(quantized, accidentalNeeds(quantized));
  return layout.unitsAt(to) - layout.unitsAt(from);
}

const quarters = () =>
  overlay([note(72, 0, 1), note(74, 1, 1), note(76, 2, 1), note(77, 3, 1)]);

describe("note spacing ratio", () => {
  test("ideal width multiplies by 1.5 per doubling, not by duration", () => {
    expect(SPACING_RATIO_PER_DOUBLING).toBe(1.5);
    expect(idealSpacingUnits(1)).toBeCloseTo(QUARTER_SPACING_UNITS);
    expect(idealSpacingUnits(2)).toBeCloseTo(QUARTER_SPACING_UNITS * 1.5);
    expect(idealSpacingUnits(4)).toBeCloseTo(QUARTER_SPACING_UNITS * 2.25);
    // Dotted values interpolate on the same log scale.
    expect(idealSpacingUnits(3)).toBeGreaterThan(idealSpacingUnits(2));
    expect(idealSpacingUnits(3)).toBeLessThan(idealSpacingUnits(4));
    expect(idealSpacingUnits(0.5)).toBeCloseTo(QUARTER_SPACING_UNITS / 1.5);
  });

  test("a half note is drawn 1.5 quarters wide, not 2", () => {
    const halves = overlay(
      [note(72, 0, 2), note(74, 2, 2), note(76, 4, 2), note(77, 6, 2)],
      8,
    );
    const halfSpacing = spacingOf(halves, 0, 2);
    // At least the ratio width; a bar of nothing but halves is
    // also held to the minimum bar width (below), which spreads
    // a few percent over it.
    expect(halfSpacing).toBeGreaterThanOrEqual(idealSpacingUnits(2) - 1e-6);
    expect(halfSpacing).toBeLessThan(idealSpacingUnits(2) * 1.1);
    // Against the quarter spacing as actually drawn (ink
    // clearance makes it a hair over the ideal anchor), the
    // ratio still reads as the engraving 1.5, nowhere near the
    // proportional 2.
    const quarterSpacing = spacingOf(quarters(), 0, 1);
    expect(halfSpacing / quarterSpacing).toBeGreaterThan(1.35);
    expect(halfSpacing / quarterSpacing).toBeLessThan(1.65);
    // A bar of two halves is narrower than a bar of quarters.
    const halfBar = scoreLayout(
      overlay([note(72, 0, 2), note(74, 2, 2)]),
      accidentalNeeds(overlay([note(72, 0, 2), note(74, 2, 2)])),
    ).totalUnits;
    const quarterBar = scoreLayout(quarters(), accidentalNeeds(quarters())).totalUnits;
    expect(halfBar).toBeLessThan(quarterBar);
  });

  test("dotted half and whole note keep the ratio inside a mixed bar", () => {
    // Measured in a non-final bar: a sparse final bar is
    // deliberately spread wider (pianist review, 2026-12-13),
    // which is not the ratio this test pins.
    const dotted = overlay([note(72, 0, 3), note(74, 3, 1), note(76, 4, 1)], 8);
    expect(spacingOf(dotted, 0, 3)).toBeGreaterThanOrEqual(idealSpacingUnits(3) - 1e-6);
    expect(spacingOf(dotted, 0, 3)).toBeLessThan(idealSpacingUnits(3) * 1.12);

    // A whole-note bar is narrower than the minimum bar width
    // at its ratio width alone, so the minimum governs it.
    const whole = overlay([note(72, 0, 4), note(74, 4, 4)], 8);
    expect(spacingOf(whole, 0, 4)).toBeGreaterThanOrEqual(2.4 - 1e-6);
    expect(spacingOf(whole, 0, 4)).toBeLessThan(2.55);

    // Half + quarter + quarter: the half compresses, the
    // quarters keep their standard spacing.
    const mixed = overlay([note(72, 0, 2), note(74, 2, 1), note(76, 3, 1), note(77, 4, 1)], 8);
    expect(spacingOf(mixed, 0, 2)).toBeCloseTo(idealSpacingUnits(2), 2);
    expect(spacingOf(mixed, 2, 3)).toBeCloseTo(spacingOf(quarters(), 0, 1), 2);
  });

  test("a long value over the other staff's quarters keeps the beat grid", () => {
    // Treble half notes over bass quarters: the bass columns
    // still land on every beat at quarter spacing, so the half
    // spans two quarter spacings — alignment across the staves
    // wins over compression, as in an engraved score.
    const both = overlay([
      note(72, 0, 2),
      note(74, 2, 2),
      note(48, 0, 1),
      note(50, 1, 1),
      note(52, 2, 1),
      note(53, 3, 1),
    ]);
    const quarterSpacing = spacingOf(quarters(), 0, 1);
    expect(spacingOf(both, 0, 1)).toBeGreaterThanOrEqual(quarterSpacing - 0.05);
    expect(spacingOf(both, 0, 2)).toBeGreaterThan(idealSpacingUnits(2));
  });

  test("a dense beat widens only itself, not the bar's quarter beats", () => {
    // Eighths in beat 1, quarters after: the eighth beat takes
    // the width its columns need, the quarter beats keep the
    // standard quarter spacing instead of inheriting the dense
    // beat's width (the old constant-beat-width rule made the
    // whole bar as wide as its densest beat, four times over).
    const mixed = overlay([
      note(72, 0, 0.5),
      note(74, 0.5, 0.5),
      note(76, 1, 1),
      note(77, 2, 1),
      note(79, 3, 1),
    ]);
    const eighthBeat = spacingOf(mixed, 0, 1);
    const quarterBeat = spacingOf(mixed, 1, 2);
    expect(eighthBeat).toBeGreaterThan(quarterBeat * 1.8);
    expect(quarterBeat).toBeCloseTo(spacingOf(quarters(), 0, 1), 2);
    const total = scoreLayout(mixed, accidentalNeeds(mixed)).totalUnits;
    expect(total).toBeLessThan(eighthBeat * 4);
  });

  test("subdivisions keep head clearance over their ideal width", () => {
    // An eighth's ideal width is less than a notehead at this
    // scale, so the drawn spacing stays at the head-clearance
    // minimum instead of squeezing to the ratio.
    const eighths = overlay([
      note(72, 0, 0.5),
      note(74, 0.5, 0.5),
      note(76, 1, 1),
      note(77, 2, 1),
      note(79, 3, 1),
    ]);
    expect(spacingOf(eighths, 0, 0.5)).toBeGreaterThan(idealSpacingUnits(0.5) * 1.4);
  });

  test("an accidental after a held value charges only the remainder", () => {
    // Half note, then F#: the sign's room is measured from the
    // half note's head, and the half's compressed width already
    // grants part of it — the segment before the F# must not
    // take the whole need again on top.
    const signed = overlay([note(67, 0, 2), note(66, 2, 1), note(64, 3, 1)]);
    const need = accidentalNeeds(signed).get(2)?.units ?? 0;
    // The sign column also gets the dense-column air
    // (0.5 spaces against the need's 0.42), a twentieth of a
    // unit — but never the whole need charged twice.
    expect(spacingOf(signed, 0, 2)).toBeGreaterThanOrEqual(need - 1e-6);
    expect(spacingOf(signed, 0, 2)).toBeLessThan(need + 0.1);
    expect(spacingOf(signed, 0, 2)).toBeLessThan(idealSpacingUnits(2) + need);
  });

  test("a sparse bar keeps a minimum width and room behind its last long value", () => {
    // Pianist review (2026-12-13): the demo's bars 3-5 (half
    // notes and half rests) compressed until the rests crowded
    // the barlines, and the half notes ending bars 2 and 8 sat
    // close enough to the barline to read short. A played bar
    // now takes at least 0.6 units a beat, and a half-or-longer
    // value ending a bar keeps its full ratio width between
    // its head and the barline (0.46 units before the next
    // bar's first beat).
    const sparse: QuantizedOverlay = {
      ...overlay([note(72, 0, 2), note(74, 4, 1)], 8),
      rests: [
        { staff: "treble", start: 2, beatPos: 2, durBeats: 2, wholeBar: false },
      ],
    };
    const layout = scoreLayout(sparse, accidentalNeeds(sparse));
    // Barline-to-barline (next bar's first beat, less the
    // inset) is at least the minimum width.
    expect(layout.unitsAt(4) - 0.46).toBeGreaterThanOrEqual(2.4 - 0.46 - 1e-6);
    // The half rest's head keeps its room before the barline.
    const restToBarline = layout.unitsAt(4) - 0.46 - layout.unitsAt(2);
    expect(restToBarline).toBeGreaterThanOrEqual(idealSpacingUnits(2) - 1e-6);

    // Quarter, quarter, half: the half ending the bar gets the
    // same room even though the bar is wider than the minimum.
    const ending = overlay(
      [note(72, 0, 1), note(74, 1, 1), note(76, 2, 2), note(77, 4, 1)],
      8,
    );
    const endingLayout = scoreLayout(ending, accidentalNeeds(ending));
    const halfToBarline = endingLayout.unitsAt(4) - 0.46 - endingLayout.unitsAt(2);
    expect(halfToBarline).toBeGreaterThanOrEqual(idealSpacingUnits(2) - 1e-6);
    // And it is still nowhere near proportional: the half's
    // whole span stays under two quarter spacings plus the
    // barline inset.
    expect(endingLayout.unitsAt(4) - endingLayout.unitsAt(2)).toBeLessThan(
      QUARTER_SPACING_UNITS * 2 + 0.46,
    );

    // A rest-only bar (the demo's bars 4-5) keeps nearly the
    // same minimum instead of collapsing to its rests' width.
    const restOnly: QuantizedOverlay = {
      ...overlay([note(74, 4, 1)], 8),
      rests: [
        { staff: "treble", start: 0, beatPos: 0, durBeats: 2, wholeBar: false },
        { staff: "treble", start: 2, beatPos: 2, durBeats: 2, wholeBar: false },
        { staff: "bass", start: 0, beatPos: 0, durBeats: 2, wholeBar: false },
        { staff: "bass", start: 2, beatPos: 2, durBeats: 2, wholeBar: false },
      ],
    };
    const restLayout = scoreLayout(restOnly, accidentalNeeds(restOnly));
    expect(restLayout.unitsAt(4)).toBeGreaterThanOrEqual(0.56 * 4 - 1e-6);
  });

  test("bass half note from beat 3 keeps its full width before the barline", () => {
    // OGP one-bar case (user review, 2026-12-15): treble
    // quarters E4 G4 C5 G4 over bass half notes C3 G2. The
    // bass half from beat 3 must keep its full engraving-ratio
    // width to the barline, and the treble quarters must not
    // be kerned together to pay for it.
    const ogp = overlay([
      note(64, 0, 1),
      note(67, 1, 1),
      note(72, 2, 1),
      note(67, 3, 1),
      note(48, 0, 2),
      note(43, 2, 2),
    ]);
    const layout = scoreLayout(ogp, accidentalNeeds(ogp));
    const bassHalfToBarline = layout.totalUnits - 0.46 - layout.unitsAt(2);
    expect(bassHalfToBarline).toBeGreaterThanOrEqual(idealSpacingUnits(2) - 1e-6);
    expect(spacingOf(ogp, 2, 3)).toBeGreaterThanOrEqual(QUARTER_SPACING_UNITS - 0.05);
    expect(spacingOf(ogp, 0, 1)).toBeGreaterThanOrEqual(QUARTER_SPACING_UNITS - 0.05);
  });
});
