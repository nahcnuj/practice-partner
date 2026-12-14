// Dense-bar engraving spacing (professional-pianist review,
// 2026-12-13, session 14 bars 8-10): the second retake's chords
// were packed so tightly that noteheads, staggered accidentals,
// ties and beams merged and it was hard to tell which note
// belonged to which chord. The denser a bar, the wider it must
// be drawn — the score scrolls sideways, so width is cheap and
// legibility is not. These tests pin that ordering: a bar of
// dense sixteenth chords with accidentals and seconds takes
// materially more room than a quarter-note bar, and no cap
// squeezes it back down.

import { describe, expect, test } from "bun:test";
import { accidentalNeeds, scoreLayout } from "../client/src/GrandStaff";
import type { NotationNote, QuantizedOverlay } from "../client/src/notation";

function note(
  midi: number,
  beatPos: number,
  durBeats: number,
  extra: Partial<NotationNote> = {},
): NotationNote {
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
    ...extra,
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

const widthOf = (quantized: QuantizedOverlay) =>
  scoreLayout(quantized, accidentalNeeds(quantized)).totalUnits;

describe("dense score layout", () => {
  test("a quarter-note bar keeps the standard compact width", () => {
    const quarters = overlay([
      note(72, 0, 1),
      note(74, 1, 1),
      note(76, 2, 1),
      note(77, 3, 1),
    ]);
    // 4 beats x 0.78 units + a little trail pad (see
    // QUARTER_ONLY_BAR_UNITS in notation.ts). This single bar
    // is also the final bar, whose trailing margin before the
    // final barline is deliberately wider (pianist review,
    // 2026-12-13), so the bound sits a little above the plain
    // quarter-bar width.
    expect(widthOf(quarters)).toBeGreaterThan(3.1);
    expect(widthOf(quarters)).toBeLessThan(3.65);
  });

  test("the final bar keeps clear air, without standing empty", () => {
    // A half note ending the final bar keeps at least 72% of
    // its engraving-ratio width between its head and the final
    // barline (which sits a 0.46-unit inset before the end of
    // the grid) — clear of the double bar, but not the full
    // ratio width plus air that left the final bar's right
    // side empty (pianist review, 2026-12-13).
    const finalHalf = overlay([note(72, 0, 1), note(74, 1, 1), note(76, 2, 2)]);
    const layout = scoreLayout(finalHalf, accidentalNeeds(finalHalf));
    const headToFinalBarline =
      layout.totalUnits - layout.unitsAt(2) - 0.46;
    expect(headToFinalBarline).toBeGreaterThan(0.8);
    expect(headToFinalBarline).toBeLessThan(1.1);
  });

  test("dense sixteenth chords with accidentals and seconds widen the bar", () => {
    // Four sixteenth columns per beat, each a four-head chord
    // containing a second (C-D-E-G) with sharps — the shape of
    // session 14's bars 8-10.
    const notes: NotationNote[] = [];
    for (let beat = 0; beat < 4; beat++) {
      for (let sub = 0; sub < 4; sub++) {
        const at = beat + sub * 0.25;
        for (const midi of [61, 62, 64, 67]) notes.push(note(midi, at, 0.25));
      }
    }
    const dense = widthOf(overlay(notes));
    const quarters = widthOf(
      overlay([note(72, 0, 1), note(74, 1, 1), note(76, 2, 1), note(77, 3, 1)]),
    );
    // Materially wider — not squeezed by the beat-width cap
    // back toward the quarter bar's width.
    expect(dense).toBeGreaterThan(quarters * 2.5);
  });

  test("each extra chord head adds width", () => {
    const eighthChords = (midis: number[]) => {
      const notes: NotationNote[] = [];
      for (let i = 0; i < 8; i++) {
        for (const midi of midis) notes.push(note(midi, i * 0.5, 0.5));
      }
      return widthOf(overlay(notes));
    };
    const single = eighthChords([72]);
    const triad = eighthChords([72, 76, 79]);
    const fiveHeads = eighthChords([72, 74, 76, 79, 81]);
    expect(triad).toBeGreaterThan(single);
    expect(fiveHeads).toBeGreaterThan(triad);
  });

  // Column spacing in layout units between two beat positions.
  // One unit is at least 1.6 staff spaces as drawn, so a spacing
  // of S units guarantees at least 1.6*S staff spaces between
  // column centers.
  const spacingOf = (notes: NotationNote[], from: number, to: number) => {
    const quantized = overlay(notes);
    const layout = scoreLayout(quantized, accidentalNeeds(quantized));
    return layout.unitsAt(to) - layout.unitsAt(from);
  };

  test("an accidental gets a dedicated column clear of both chords", () => {
    // Plain head, then a sharp (G to F#): previous head half
    // (0.55) + air (0.42) + sign column (head half 0.55 +
    // clearance 0.52 + sharp 0.9) = 2.94 staff spaces = 1.84
    // units.
    const spacing = spacingOf([note(67, 0, 0.5), note(66, 0.5, 0.5)], 0, 0.5);
    expect(spacing).toBeGreaterThan(1.8);
  });

  test("a second-displaced head clears the next column", () => {
    // C-D second, stem up: the D head displaces right of the
    // stem (center 1.48 spaces over, right edge 2.03), so the
    // next column starts after that edge plus air plus its own
    // head half: 3.0 staff spaces = 1.88 units.
    const spacing = spacingOf(
      [note(60, 0, 0.25), note(62, 0, 0.25), note(64, 0.25, 0.25)],
      0,
      0.25,
    );
    expect(spacing).toBeGreaterThan(1.85);
  });

  test("a sign stands left of its whole chord, displaced head included", () => {
    // F#-G second high in the treble, stem down: the F# head
    // displaces left and its sharp stands left of that head,
    // not tucked into the chord: sign reach 1.48 + 0.55 + 0.52
    // + 0.9 = 3.45 spaces, so the column spacing is at least
    // (0.55 + 0.42 + 3.45) / 1.6 units.
    const notes = [note(88, 0, 0.5), note(90, 0.5, 0.5), note(91, 0.5, 0.5)];
    expect(spacingOf(notes, 0, 0.5)).toBeGreaterThan(2.7);
    // The barline inset for such a chord clears the sign too.
    const needs = accidentalNeeds(overlay(notes));
    expect(needs.get(0.5)?.insetSpaces ?? 0).toBeGreaterThan(3.8);
  });

  test("high ledger-line heads keep clear of each other", () => {
    // Ledger lines reach 0.87 spaces each side of the head, so
    // consecutive high heads need (0.87 + 0.42 + 0.87) / 1.6
    // units — bar 9 of session 14, where加線 and heads merged.
    const spacing = spacingOf([note(84, 0, 0.25), note(86, 0.25, 0.25)], 0, 0.25);
    expect(spacing).toBeGreaterThan(1.3);
  });

  test("plain sixteenths and a lone flag take horizontal room", () => {
    // A dense beat widens sideways instead of squeezing its
    // columns: four plain sixteenths take materially more
    // than a quarter-note beat, and a lone flagged eighth
    // reserves the flag's reach before the next head.
    const sixteenths = spacingOf(
      [
        note(72, 0, 0.25),
        note(74, 0.25, 0.25),
        note(76, 0.5, 0.25),
        note(77, 0.75, 0.25),
        note(79, 1, 1),
      ],
      0,
      1,
    );
    expect(sixteenths).toBeGreaterThan(3.2);
    const flagged = spacingOf(
      [note(64, 0, 0.5), note(67, 0.5, 1), note(72, 1.5, 1)],
      0,
      0.5,
    );
    expect(flagged).toBeGreaterThan(1.05);
  });

  test("a tied dense figure is wider than the same figure untied", () => {
    const figure = (tied: boolean) => {
      const notes: NotationNote[] = [];
      for (let i = 0; i < 16; i++) {
        notes.push(
          note(72, i * 0.25, 0.25, {
            tieToNext: tied && i < 15,
            tieFromPrev: tied && i > 0,
          }),
        );
      }
      return widthOf(overlay(notes));
    };
    expect(figure(true)).toBeGreaterThan(figure(false));
  });
});
