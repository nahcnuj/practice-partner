// Whole-bar centering (user, 2026-12-13:
// 「全音符センタリングは端末関係ない」): a value that fills
// its bar — a whole note, a dotted half in 3/4, a half in
// 2/4, a whole-bar rest — sits at the center between its
// barlines as actually drawn, whatever the device width.
// The drawn barlines are not always a plain inset before the
// beat positions: a following bar opening with an accidental
// pushes its barline further left, and the final barline
// sits before the end of the grid. These tests pin the
// center to the drawn edges in each of those cases.

import { describe, expect, test } from "bun:test";
import {
  accidentalNeeds,
  scoreLayout,
  wholeBarCenterX,
} from "../client/src/GrandStaff";
import type {
  NotationNote,
  QuantizedOverlay,
} from "../client/src/notation";

// A simple beat grid: 30px a beat from x=140, plain barline
// inset 12px, accidental-opening inset 34px at the beats in
// `accidentalBeats`.
function center(args: {
  beatPos: number;
  durBeats: number;
  beatsPerBar: number | null;
  firstDownbeatBeat?: number;
  endBeat: number;
  accidentalBeats?: number[];
  pxPerBeat?: number;
  rightEdgeOffsetPx?: number;
}) {
  const pxPerBeat = args.pxPerBeat ?? 30;
  return wholeBarCenterX({
    beatPos: args.beatPos,
    durBeats: args.durBeats,
    beatsPerBar: args.beatsPerBar,
    firstDownbeatBeat: args.firstDownbeatBeat ?? 0,
    endBeat: args.endBeat,
    xForBeat: (beat) => 140 + beat * pxPerBeat,
    barlineInset: 12,
    barlineInsetFor: (beat) =>
      (args.accidentalBeats ?? []).includes(beat) ? 34 : 12,
    rightEdgeOffsetPx: args.rightEdgeOffsetPx,
  });
}

describe("whole-bar centering", () => {
  test("whole note in a middle bar centers between its barlines", () => {
    // Bar 2 spans beats 4-8: barlines at 140+120-12=248 and
    // 140+240-12=368, center 308.
    expect(center({ beatPos: 4, durBeats: 4, beatsPerBar: 4, endBeat: 12 })).toBe(308);
  });

  test("whole note in the final bar centers against the final barline", () => {
    // Final bar beats 8-12: barlines 368 and 140+360-12=488.
    expect(center({ beatPos: 8, durBeats: 4, beatsPerBar: 4, endBeat: 12 })).toBe(428);
  });

  test("the final bar's left-hand whole note sits at the geometric center", () => {
    // Pianist review (2026-12-13): the demo's final bar, a
    // left-hand whole note under right-hand quarters. Its
    // head center is the exact midpoint of the barlines as
    // drawn — the opening barline and the final barline —
    // whatever the other staff holds.
    const x = center({ beatPos: 28, durBeats: 4, beatsPerBar: 4, endBeat: 32 });
    const leftBarline = 140 + 28 * 30 - 12;
    const finalBarline = 140 + 32 * 30 - 12;
    expect(x).toBe((leftBarline + finalBarline) / 2);
  });

  test("the final bar centers against the final barline's visual center", () => {
    // The final barline's thin line sits at the plain inset
    // and its thick line to the right; the center is figured
    // against the pair's visual center (here 6px right of
    // the inset), so a whole note in either staff — the
    // same x for both — sits at the bar's geometric center
    // as drawn, not a hair left of it.
    const x = center({
      beatPos: 28,
      durBeats: 4,
      beatsPerBar: 4,
      endBeat: 32,
      rightEdgeOffsetPx: 6,
    });
    const leftBarline = 140 + 28 * 30 - 12;
    const finalBarlineCenter = 140 + 32 * 30 - 12 + 6;
    expect(x).toBe((leftBarline + finalBarlineCenter) / 2);
  });

  test("a following accidental-opening bar shifts the center with its barline", () => {
    // Bar 2 (beats 4-8) followed by a bar opening with an
    // accidental at beat 8: right barline at 140+240-34=346,
    // so the center moves left to (248+346)/2=297 — the old
    // beat-midpoint formula kept it at 308, visibly right of
    // center.
    expect(
      center({
        beatPos: 4,
        durBeats: 4,
        beatsPerBar: 4,
        endBeat: 12,
        accidentalBeats: [8],
      }),
    ).toBe(297);
  });

  test("the opening bar centers against its virtual barline", () => {
    // Beats 0-4: virtual left barline 140-12=128, right 248.
    expect(center({ beatPos: 0, durBeats: 4, beatsPerBar: 4, endBeat: 8 })).toBe(188);
  });

  test("a pickup take's first complete bar centers between drawn barlines", () => {
    // Pickup of 1 beat, first complete bar beats 1-5:
    // barlines 140+30-12=158 and 140+150-12=278.
    expect(
      center({
        beatPos: 1,
        durBeats: 4,
        beatsPerBar: 4,
        firstDownbeatBeat: 1,
        endBeat: 9,
      }),
    ).toBe(218);
  });

  test("bar-filling values in other meters center the same way", () => {
    // Dotted half filling 3/4 (beats 3-6): barlines
    // 140+90-12=218 and 140+180-12=308.
    expect(center({ beatPos: 3, durBeats: 3, beatsPerBar: 3, endBeat: 9 })).toBe(263);
    // Half filling 2/4 (beats 2-4): barlines 188 and 248.
    expect(center({ beatPos: 2, durBeats: 2, beatsPerBar: 2, endBeat: 6 })).toBe(218);
    // Whole note filling 2/2 is four quarter units, as 4/4.
    expect(center({ beatPos: 4, durBeats: 4, beatsPerBar: 4, endBeat: 8 })).toBe(308);
  });

  test("the center does not depend on the device width", () => {
    // Same bar at a narrow-phone and a wide-screen scale: the
    // value is at the midpoint of its barlines either way.
    for (const pxPerBeat of [18, 30, 55]) {
      const x = center({
        beatPos: 4,
        durBeats: 4,
        beatsPerBar: 4,
        endBeat: 12,
        accidentalBeats: [8],
        pxPerBeat,
      });
      const left = 140 + 4 * pxPerBeat - 12;
      const right = 140 + 8 * pxPerBeat - 34;
      expect(x).toBe((left + right) / 2);
    }
  });

test("the demo's final bar centers in the real layout, at phone scale", () => {
    // Not a fake beat grid: the actual scoreLayout spacing
    // for a final bar holding right-hand E4 G4 C5(half)
    // over a left-hand whole note, laid out at a portrait
    // phone's px-per-unit. The whole note's head center is
    // the exact midpoint of the barlines as drawn — the
    // opening barline and the final barline's visual
    // center — whatever the other staff holds, and it sits
    // well right of the bar's first beat, where an
    // uncentered whole note would stand (issue #19).
    const note = (
      midi: number,
      beatPos: number,
      durBeats: number,
    ): NotationNote => ({
      midi,
      staff: midi >= 60 ? "treble" : "bass",
      start: beatPos,
      beatPos,
      durBeats,
      rawBeatPos: beatPos,
      rawDurBeats: durBeats,
      tieFromPrev: false,
      tieToNext: false,
    });
    const quantized: QuantizedOverlay = {
      notes: [
        note(64, 24, 1),
        note(60, 25, 1),
        note(62, 26, 2),
        note(48, 24, 1),
        note(64, 28, 1),
        note(67, 29, 1),
        note(72, 30, 2),
        note(48, 28, 4),
      ],
      rests: [
        { staff: "bass", start: 25, beatPos: 25, durBeats: 1, wholeBar: false },
        { staff: "bass", start: 26, beatPos: 26, durBeats: 2, wholeBar: false },
      ],
      beatSec: 0.53,
      origin: 0,
      beatsPerBar: 4,
      timeSigNumerator: 4,
      timeSigDenominator: 4,
      barNumberOffset: 6,
      layoutBeatsPerBar: 4,
      firstDownbeatBeat: 24,
      endBeat: 32,
    };
    const layout = scoreLayout(quantized, accidentalNeeds(quantized));
    const staffSpace = 13;
    const unitPx = 28;
    const scoreX0 = 150;
    const xForBeat = (beat: number) =>
      scoreX0 + layout.unitsAt(beat) * unitPx;
    const barlineInset = staffSpace * 0.85;
    const finalCenterOffset = staffSpace * 0.28;
    const x = wholeBarCenterX({
      beatPos: 28,
      durBeats: 4,
      beatsPerBar: 4,
      firstDownbeatBeat: 24,
      endBeat: 32,
      xForBeat,
      barlineInset,
      barlineInsetFor: () => barlineInset,
      rightEdgeOffsetPx: finalCenterOffset,
    });
    const leftBarline = xForBeat(28) - barlineInset;
    const finalBarlineCenter = xForBeat(32) - barlineInset + finalCenterOffset;
    expect(x).not.toBeNull();
    expect(x ?? 0).toBeCloseTo((leftBarline + finalBarlineCenter) / 2, 6);
    // Centered, not on the first beat: clear air to both
    // barlines, and right of the right hand's first note.
    expect((x ?? 0) - leftBarline).toBeGreaterThan(staffSpace * 2);
    expect(finalBarlineCenter - (x ?? 0)).toBeGreaterThan(staffSpace * 2);
    expect(x ?? 0).toBeGreaterThan(xForBeat(28) + staffSpace);
  });

  test("values that do not fill their bar are not centered", () => {
    // Half note in 4/4, whole note starting mid-bar, and no
    // meter read at all.
    expect(center({ beatPos: 4, durBeats: 2, beatsPerBar: 4, endBeat: 12 })).toBeNull();
    expect(center({ beatPos: 6, durBeats: 4, beatsPerBar: 4, endBeat: 12 })).toBeNull();
    expect(center({ beatPos: 0, durBeats: 4, beatsPerBar: null, endBeat: 4 })).toBeNull();
  });
});
