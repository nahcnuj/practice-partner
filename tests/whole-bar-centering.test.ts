// Whole-bar rest centering vs whole-note placement (user
// correction, 2026-12-17: 「全休符と間違えてないかな？」):
// a whole-bar REST centers between its barlines as actually
// drawn, whatever the device width; a whole NOTE (or any
// bar-filling note) stands at its ordinary start position,
// aligned with the other staff's downbeat. The drawn
// barlines are not always a plain inset before the beat
// positions: a following bar opening with an accidental
// pushes its barline further left, and the final barline
// sits before the end of the grid. These tests pin the
// rest's center to the drawn edges, and the note's head to
// its start beat.

import { describe, expect, test } from "bun:test";
import {
  accidentalNeeds,
  fitToWidthScale,
  scoreLayout,
  writtenNoteHeadX,
  wholeBarRestCenterX,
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
  return wholeBarRestCenterX({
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

describe("whole-bar rest centering", () => {
  test("whole-bar rest in a middle bar centers between its barlines", () => {
    // Bar 2 spans beats 4-8: barlines at 140+120-12=248 and
    // 140+240-12=368, center 308.
    expect(center({ beatPos: 4, durBeats: 4, beatsPerBar: 4, endBeat: 12 })).toBe(308);
  });

  test("whole-bar rest in the final bar centers against the final barline", () => {
    // Final bar beats 8-12: barlines 368 and 140+360-12=488.
    expect(center({ beatPos: 8, durBeats: 4, beatsPerBar: 4, endBeat: 12 })).toBe(428);
  });

  test("the final bar's whole-bar rest sits at the geometric center", () => {
    // The rest's center is the exact midpoint of the
    // barlines as drawn — the opening barline and the final
    // barline — whatever the other staff holds.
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

  test("whole-bar rests in other meters center the same way", () => {
    // Whole-bar rest in 3/4 (beats 3-6): barlines
    // 140+90-12=218 and 140+180-12=308.
    expect(center({ beatPos: 3, durBeats: 3, beatsPerBar: 3, endBeat: 9 })).toBe(263);
    // Whole-bar rest in 2/4 (beats 2-4): barlines 188 and 248.
    expect(center({ beatPos: 2, durBeats: 2, beatsPerBar: 2, endBeat: 6 })).toBe(218);
    // Whole-bar rest in 2/2 is four quarter units, as 4/4.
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

test("result screen: whole note at start, aligned with bass downbeat", () => {
    // User screenshot 2026-12-17 (result, bar 3): right-hand
    // whole note (white head, no stem) over a left-hand half
    // note (white head with stem) + half rest. The whole note
    // stands at the bar's first beat — same x as the bass
    // half note — NOT at the bar's center; centering it read
    // as a late entry against the left hand.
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
        note(69, 0, 1), note(67, 1, 1), note(72, 2, 1), note(67, 3, 1),
        note(48, 0, 2),
        note(69, 4, 1), note(67, 5, 1), note(64, 6, 1), note(62, 7, 1),
        note(43, 4, 2),
        note(64, 8, 4),
        note(48, 8, 2),
      ],
      rests: [
        { staff: "bass", start: 2, beatPos: 2, durBeats: 2, wholeBar: false },
        { staff: "bass", start: 6, beatPos: 6, durBeats: 2, wholeBar: false },
        { staff: "bass", start: 10, beatPos: 10, durBeats: 2, wholeBar: false },
      ],
      beatSec: 0.53,
      origin: 0,
      beatsPerBar: 4,
      timeSigNumerator: 4,
      timeSigDenominator: 4,
      barNumberOffset: 0,
      layoutBeatsPerBar: 4,
      firstDownbeatBeat: 0,
      endBeat: 12,
    };
    const layout = scoreLayout(quantized, accidentalNeeds(quantized));
    const staffSpace = 15;
    const unitPx = 28;
    const scoreX0 = 140;
    const xForBeat = (beat: number) => scoreX0 + layout.unitsAt(beat) * unitPx;
    const barlineInset = staffSpace * 0.85;
    const wholeNoteX = writtenNoteHeadX(8, xForBeat);
    const bassHalfX = writtenNoteHeadX(8, xForBeat);
    expect(wholeNoteX).toBe(bassHalfX);
    expect(wholeNoteX).toBe(xForBeat(8));
    // Clear of the opening barline (inset 0.85 spaces > whole
    // head half-width ~0.73), and well left of bar center.
    const leftBarline = xForBeat(8) - barlineInset;
    const finalBarline = xForBeat(12) - barlineInset;
    expect(wholeNoteX - staffSpace * 0.73).toBeGreaterThan(leftBarline);
    expect(wholeNoteX).toBeLessThan((leftBarline + finalBarline) / 2 - staffSpace);
    // A whole-bar rest in that same bar would center instead.
    const restX = wholeBarRestCenterX({
      beatPos: 8, durBeats: 4, beatsPerBar: 4, firstDownbeatBeat: 0,
      endBeat: 12, xForBeat, barlineInset,
      barlineInsetFor: () => barlineInset,
      rightEdgeOffsetPx: staffSpace * 0.28,
    });
    expect(restX).not.toBeNull();
    expect(restX ?? 0).toBeGreaterThan(wholeNoteX + staffSpace);
  });

  test("phrase staff: whole note at start and both bars fit phone width", () => {
    // User screenshot 2026-12-17: imagined phrase bars 2-3 —
    // right-hand quarters, then a whole note over a bass half
    // note + half rest, cut at the right edge. The whole note
    // stands at its start beat (aligned with the bass), and
    // fitToWidth shrinks the two bars into a phone-width
    // container so the final barline is not cut.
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
        note(69, 0, 1), note(67, 1, 1), note(64, 2, 1), note(62, 3, 1),
        note(48, 0, 2),
        note(64, 4, 4),
        note(48, 4, 2),
      ],
      rests: [
        { staff: "bass", start: 2, beatPos: 2, durBeats: 2, wholeBar: false },
        { staff: "bass", start: 6, beatPos: 6, durBeats: 2, wholeBar: false },
      ],
      beatSec: 0.53,
      origin: 0,
      beatsPerBar: 4,
      timeSigNumerator: 4,
      timeSigDenominator: 4,
      barNumberOffset: 1,
      layoutBeatsPerBar: 4,
      firstDownbeatBeat: 0,
      endBeat: 8,
    };
    const layout = scoreLayout(quantized, accidentalNeeds(quantized));
    const staffSpace = 15;
    const unitPx = 28;
    const scoreX0 = 140;
    const xForBeat = (beat: number) => scoreX0 + layout.unitsAt(beat) * unitPx;
    const barlineInset = staffSpace * 0.85;
    const wholeNoteX = writtenNoteHeadX(4, xForBeat);
    expect(wholeNoteX).toBe(xForBeat(4));
    expect(wholeNoteX).toBe(writtenNoteHeadX(4, xForBeat)); // bass half, same beat
    const leftBarline = xForBeat(4) - barlineInset;
    const finalBarline = xForBeat(8) - barlineInset;
    expect(wholeNoteX).toBeLessThan((leftBarline + finalBarline) / 2);
    const scoreW = xForBeat(8) - barlineInset + staffSpace * 0.46 + 18;
    const viewportW = 320;
    const scale = fitToWidthScale(scoreW, viewportW);
    expect(scale).toBeLessThanOrEqual(1);
    expect(scoreW * scale).toBeLessThanOrEqual(viewportW);
    const headHalf = (staffSpace * 1.46) / 2;
    expect((wholeNoteX + headHalf) * scale).toBeLessThan(viewportW);
    expect(fitToWidthScale(200, 390)).toBe(1);
    expect(fitToWidthScale(0, 390)).toBe(1);
  });

  test("values that do not fill their bar are not centered", () => {
    // A rest not filling its bar, one starting mid-bar, and
    // no meter read at all: no centering.
    expect(center({ beatPos: 4, durBeats: 2, beatsPerBar: 4, endBeat: 12 })).toBeNull();
    expect(center({ beatPos: 6, durBeats: 4, beatsPerBar: 4, endBeat: 12 })).toBeNull();
    expect(center({ beatPos: 0, durBeats: 4, beatsPerBar: null, endBeat: 4 })).toBeNull();
  });
});
