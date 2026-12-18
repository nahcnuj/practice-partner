// GrandStaff: a reusable piano grand staff (大譜表) component.
//
// Two renderings share one set of notation rules:
//  - flow (practice): the dominant pitch flows right-to-left as a
//    rounded bar, karaoke-guide style, over the grand staff;
//  - score (feedback): the detected notes quantized onto the
//    estimated beat grid and written as notation over the faint
//    raw pitch trace.
// The notation decisions (quantization to written values, rests
// filling both staves) live in notation.ts, free of React so CI
// tests can import them directly; everything drawn lives here:
// accidentals with measure
// memory, beaming, ties, barlines, time signature, engraving
// spacing, and the Unicode Musical Symbols glyphs (clefs,
// noteheads, rests, accidentals, barlines — U+1D100 block plus
// U+266E/U+266F) rendered as text in Noto Music from Google Fonts,
// with the identical glyph outlines embedded as a fallback so a
// symbol can never render as tofu (see glyphs.ts).
//
// `staffGapSteps` is the extra separation between the treble and
// bass staves, in diatonic steps beyond the minimum (the two
// staves share one continuous diatonic axis at 0, middle C on its
// ledger line between them). Every placement — staff lines, clefs,
// brace, barlines, rests, stem limits, ledger lines, the pitch
// trace — derives from the same step-to-y mapping, so widening
// the gap stretches the grand staff without breaking any rule.
// The practice flow uses 0 (the staff is a background image
// there, aligned with the pitch bar); the written score
// (result / phrase) uses SCORE_STAFF_GAP_STEPS so it reads
// like a printed grand staff (user, 2026-12-17: 「音程バーに
// 合わせて上下を狭めてるけど…楽譜らしくしてもいいかも」).
//
// Standing rule (user, 2026-12-13): whenever this score component
// (or glyphs.ts) changes, a professional-pianist reviewer must look
// at rendered screenshots of it — the demo result through the final
// barline, plus a notation check covering accidentals, rests, dots
// and flags — and their findings are fixed and re-reviewed before
// the change ships. See AGENTS.md.

import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import type { LiveState } from "./audio";
import type {
NotationNote,
QuantizedOverlay,
StaffKind,
} from "./notation";
import { idealSpacingUnits, scorePxPerUnit } from "./notation";
import { MUSIC_GLYPHS, TIME_SIG_DIGITS, type MusicGlyph } from "./glyphs";
// Bar numbering is shared with the coaching words and the chat
// handoff (server/src/measures.ts), so the number printed over a
// bar is the number the words name for that place.
import { barNumberAtBeat } from "../../server/src/measures";

// Not a score: the dominant pitch flows right-to-left as a rounded bar,
// karaoke-guide style, over a piano grand staff — treble staff above,
// bass staff below, joined by a brace and a left barline, with middle C
// on its ledger line between them. The staff is only a background image
// for the bar, so it is drawn small and faint, centered in a taller
// flow area that leaves room for a full octave above the treble staff
// and below the bass staff (G1 to F6) without overflowing. The
// vertical axis is diatonic (one step per line/space), so a note's bar
// sits exactly where that note sits on the staff: sharps rest on their
// natural's line or space, and the note names in the verbalized
// contour match these positions.
//
// Every symbol on the staff — clefs, brace, noteheads, rests,
// accidentals, barlines — is a Unicode Musical Symbols character
// (U+1D100 block, plus U+266E/U+266F) rendered as text in Noto Music
// from Google Fonts. Where that font cannot load, or the characters
// would render as tofu boxes, the identical glyphs are filled from
// embedded outlines instead (see glyphs.ts), so the score looks the
// same on every device and a symbol can never go missing. Each glyph
// is placed by its musical landmark, not the font baseline (which
// does not line up with the staff in this font): the treble clef's
// spiral wraps the G line, the bass clef is scaled and shifted so
// its two dots flank the F line, a notehead's center sits on its
// line or space, and a sharp's inner gap wraps the notehead.

const BAR_WINDOW_SEC = 20;
// Feedback without a written score lays the raw span out wider
// than the practice time scale (about 8.5 seconds per viewport
// width); a written score scrolls sideways instead (below).
const FEEDBACK_WINDOW_SEC = 8.5;
// Center-to-center pitch of staggered accidental columns in a chord,
// in staff spaces: uniform, so the leftmost sign of a chord does not
// drift away from the chord it belongs to, but wide enough that two
// sharps in neighbouring columns keep a clear horizontal step
// between them instead of touching (pianist review, 2026-12-13:
// in dense chords the staggered signs still merged into one mass
// at 1.15). The rightmost column keeps a constant clearance from
// the notehead (see the accidental drawing); every layout reserve
// for extra columns uses this same pitch.
const ACCIDENTAL_COLUMN_SPACES = 1.55;
// Clear air between a chord's leftmost head (or its stem) and the
// right edge of the closest accidental column, in staff spaces.
// The sign gets a dedicated horizontal position of its own, left
// of the whole chord — never tucked into the chord's heads
// (pianist review, 2026-12-13, session 14 bars 8-10: signs bit
// into the chord they belonged to). Layout reserves use this
// same value, so the room the drawing takes is the room the
// spacing granted.
const ACCIDENTAL_CLEARANCE_SPACES = 0.74;
// Horizontal offset of a second-displaced head from its column
// center, in staff spaces (headRx + rx = 1.1 spaces at the
// drawing's 1.35 factor, so the two heads of a second keep real
// air across the stem). Layout reserves use this same value, so
// a displaced head and its sign never borrow room that was not
// reserved for them.
const SECOND_DISPLACEMENT_SPACES = 1.48;
// Guaranteed minimum ratio between a layout unit and a staff
// space: pxPerUnit is at least this many staff spaces (see the
// component), so a spacing figured in staff spaces and divided
// by this holds at every size. Reserves were once figured at
// 1.85 while the drawing only guaranteed 1.6, which quietly
// under-reserved every accidental by an eighth — in dense bars
// the signs landed on the previous chord.
const SPACES_PER_UNIT = 1.6;
// Half the black notehead's width, in staff spaces.
const HEAD_HALF_SPACES = 0.55;
// Fixed top lane for bar numbers and the tempo mark, in px from
// the canvas top. stepRange extends the displayed span above
// the highest note only as far as its ink needs (a tall
// accidental reaches ~1.3 spaces above its head center, a tie
// ~1.1), so the lane — and with it every bar number — sits
// close above the treble top line as printed, instead of
// floating spaces above it (pianist review, 2026-12-13,
// mandatory fixes). The lane
// is kept shallow, phone-first (user, 2026-12-13, on a real
// phone: the circled numbers were too big): bar numbers are
// set at ordinary caption size, like printed bar numbers, not
// as badges, so the lane needs only that much height.
const TOP_LANE_BOTTOM_Y = 28;
// The result score's tempo mark gets its own lane above the
// bar numbers (user phone screenshot, 2026-12-17: ♩ = 113
// sat on the treble clef's top). The staff shifts down by
// the extra lane, so the mark, the bar numbers, and the
// clef top each keep their own row instead of the mark
// stepping sideways into the clef to dodge bar number 1.
export const TEMPO_LANE_EXTRA_PX = 14;
export const TEMPO_MARK_Y = 17;

// Bar numbers sit on a fixed baseline in the top lane, but
// the treble top line's distance below that lane is NOT
// fixed: it is (stepHigh - 38) steps at the card's stepPx,
// and stepPx shrinks with the card height. On the tall
// result card (with its tempo lane shifting staff and
// numbers down together) the line landed below the digits,
// but on the short 144px phrase systems — same component,
// no tempo lane, padTop only 6 — stepPx is so small that
// the top line rose into the digits (user phone screenshot,
// 2026-12-17: フレーズで小節番号が五線に被っている).
// So the compact top padding is solved, not fixed: enough
// padTop that the top line ends at least
// BAR_NUMBER_CLEARANCE_PX below the digits' baseline,
// whatever the card height, cropped span, or tempo lane.
export const BAR_NUMBER_CLEARANCE_PX = 5;
export function barNumberBaselineY(hasTempoLane: boolean): number {
  return TOP_LANE_BOTTOM_Y - 5 + (hasTempoLane ? TEMPO_LANE_EXTRA_PX : 0);
}
export function compactScorePadTop(args: {
  height: number;
  padBottom: number;
  stepLow: number;
  stepHigh: number;
  gapSteps: number;
  hasTempoLane: boolean;
  showBarNumbers: boolean;
}): number {
  const base = args.hasTempoLane ? 6 + TEMPO_LANE_EXTRA_PX : 6;
  if (!args.showBarNumbers || args.height <= 0) return base;
  // Treble top line is step 38; its y is
  // padTop + (stepHigh - 38) * stepPx, with
  // stepPx = (height - padTop - padBottom) / span.
  const k = Math.max(0, args.stepHigh - 38);
  const span = args.stepHigh - args.stepLow + Math.max(0, args.gapSteps);
  if (span <= k) return base;
  const target =
    barNumberBaselineY(args.hasTempoLane) + BAR_NUMBER_CLEARANCE_PX;
  const required =
    (target - (k * (args.height - args.padBottom)) / span) / (1 - k / span);
  return Math.max(base, Math.ceil(required));
}
// The treble top line's y under the same figures, exported
// so tests can pin the clearance the padding guarantees.
export function trebleTopLineY(args: {
  height: number;
  padTop: number;
  padBottom: number;
  stepLow: number;
  stepHigh: number;
  gapSteps: number;
}): number {
  const span = args.stepHigh - args.stepLow + Math.max(0, args.gapSteps);
  const stepPx = (args.height - args.padTop - args.padBottom) / span;
  return args.padTop + Math.max(0, args.stepHigh - 38) * stepPx;
}

// Whole/half block rests (pianist review, 2026-12-13,
// mandatory fixes): the standard engraved block, plainly
// wider than tall, neither a thin dash nor a slab. The
// whole rest is only a little wider and thicker than the
// half (1.38 x 0.52 against 1.22 x 0.46 staff spaces), close
// to the proportions in engraved music fonts. The earlier
// 1.44 x 0.58 whole block read as a slab and the 1.14 x 0.42
// half as a dash at phone size; these keep the hanging /
// sitting distinction without exaggerating either sign, and
// each leaves clear air to the opposite line of its space.
export const BLOCK_REST_SPACES = {
  whole: { width: 1.38, height: 0.52 },
  half: { width: 1.22, height: 0.46 },
} as const;

// Notehead sizes in staff spaces, from the glyph ink in
// glyphs.ts (black/void outer 297 x 270 units, whole outer
// 414 x 252, at 250 units per space) and the scales the
// drawing uses. One family: every head is about one space
// tall; the black head is 1.10 spaces wide, the void head
// a touch wider at 1.20, and the whole head wider again at
// 1.46 — not the 1.71 the whole glyph's natural width
// produced, which dwarfed the half heads beside it
// (pianist review, 2026-12-13, mandatory fixes).
export const NOTEHEAD_SCALES = {
  black: 0.925,
  voidX: 0.925 * 1.09,
  voidY: 0.925,
  wholeX: 0.88,
  wholeY: 0.99,
} as const;
export const NOTEHEAD_SPACES = {
  black: {
    width: (297 * NOTEHEAD_SCALES.black) / 250,
    height: (270 * NOTEHEAD_SCALES.black) / 250,
  },
  void: {
    width: (297 * NOTEHEAD_SCALES.voidX) / 250,
    height: (270 * NOTEHEAD_SCALES.voidY) / 250,
  },
  whole: {
    width: (414 * NOTEHEAD_SCALES.wholeX) / 250,
    height: (252 * NOTEHEAD_SCALES.wholeY) / 250,
  },
} as const;

// The vertical extent of a block rest against its reference
// line, in px: a whole rest's top edge is on the line it
// hangs from, a half rest's bottom edge is on the line it
// sits on. Kept as a pure function so the hanging/sitting
// distinction is pinned by tests, not only by screenshots.
export function blockRestVertical(args: {
  kind: "whole" | "half";
  hangY: number;
  middleY: number;
  staffSpace: number;
}): { topY: number; bottomY: number; referenceY: number } {
  const height = BLOCK_REST_SPACES[args.kind].height * args.staffSpace;
  return args.kind === "whole"
    ? {
        topY: args.hangY,
        bottomY: args.hangY + height,
        referenceY: args.hangY,
      }
    : {
        topY: args.middleY - height,
        bottomY: args.middleY,
        referenceY: args.middleY,
      };
}

// Time-signature digit size in staff spaces, and the centers
// of the upper/lower digits measured from the staff's top line.
// As engraved, one digit belongs to its half of the staff:
// about 1.69 spaces tall and 1.04 wide, centered exactly at
// 1.0 / 3.0 spaces. That leaves a visible margin inside the
// outer line and the middle line in both staves — the middle
// line remains the border between the two digits, and the
// lower bass digit ends clearly above the bass staff's
// bottom line instead of touching it (pianist review,
// 2026-12-13, mandatory fixes). Digit ink in glyphs.ts runs
// about 735 units tall and 552 wide at most (250 units per
// staff space).
export const TIME_SIG_DIGIT_SCALE_X = 0.47;
export const TIME_SIG_DIGIT_SCALE_Y = 0.575;
export const TIME_SIG_DIGIT_STROKE_UNITS = 8;
export const TIME_SIG_DIGIT_HEIGHT_SPACES = (735 * TIME_SIG_DIGIT_SCALE_Y) / 250;
export const TIME_SIG_DIGIT_WIDTH_SPACES = (552 * TIME_SIG_DIGIT_SCALE_X) / 250;
export const TIME_SIG_CENTERS_SPACES = { upper: 1.0, lower: 3.0 } as const;
// Horizontal room reserved for the signature, in staff
// spaces: the digits themselves plus clear air on both
// sides — on the left, enough that the bass clef's two dots
// never crowd the digits; on the right, enough that the
// first notehead clears them.
export function timeSigReserveSpaces(numerator: number): number {
  // About 0.65 spaces of air on each side of the digits:
  // enough for the bass clef's dots and the first notehead,
  // without the signature drifting away from the clefs
  // (user review, 2026-12-15).
  return String(numerator).length * 1.12 + 1.35;
}

// Quarter-rest size: the glyph's ink is 256 units wide and
// 755 tall, drawn at these scales so the sign is about 0.74
// spaces wide and 2.45 tall — the standard proportion beside
// a quarter note, centered on the middle line and well
// short of the staff's outer lines. It is deliberately not
// enlarged beyond that: at 0.80 x 2.60 with a heavy stroke it
// competed with the noteheads instead of standing among
// them (pianist review, 2026-12-13, mandatory fixes).
export const QUARTER_REST_SCALE_X = 0.72;
export const QUARTER_REST_SCALE_Y = 0.81;
export const QUARTER_REST_STROKE_UNITS = 9;
export const QUARTER_REST_WIDTH_SPACES = (256 * QUARTER_REST_SCALE_X) / 250;
export const QUARTER_REST_HEIGHT_SPACES = (755 * QUARTER_REST_SCALE_Y) / 250;

// Stem length and reach: direction is unified by the middle
// line of the note's own staff (below it up, on/above it
// down — see columnStemDirections), and stems are held to
// about 3.5 staff spaces as a rule, a shade under the
// octave: at phone size the full 3.5 read as poles poking
// well past the staff (pianist review, 2026-12-13, issue
// #19). A stem tip never stands more than half a space
// past its own staff's outer line, in either direction.
// Inward stems stop in the gap, well short of the other
// staff: a bass stem-up ends at step 27 (the space above
// the bass top line, 1.5 spaces below the treble bottom
// line at step 30), and a treble stem-down ends
// symmetrically at step 29 (the space below the treble
// bottom line, 1.5 spaces above the bass top line at
// step 26) — the two limits mirror around middle C
// (step 28). A bass note just below its middle line (C3,
// step 21) still gets a 3-space stem, and a treble
// middle-line note (B4, step 34) a 2.5-space one; only
// the tip's reach into the gap is given up. Outward stems
// are capped the same half space past the outer line in
// the drawing (stemLimitY), so an A4 stem-up no longer
// stands a space and a half above the treble staff. The
// limit is hard: a minimum-extension rule must not push a
// stem or beam into the other staff.
export const STEM_MAX_SPACES = 3.5;
// The ordinary stem is a shade under the cap. Drawing every
// stem at exactly 3.5 spaces made a row of equal poles; the
// cap remains available to a wide chord, while a single note
// takes the slightly shorter engraved length.
export const STEM_TARGET_SPACES = 3.35;
export function stemLimitStep(staff: StaffKind, stemDown: boolean): number | null {
  if (staff === "treble" && stemDown) return 29;
  if (staff === "bass" && !stemDown) return 27;
  return null;
}

// Extension past a chord's extreme head, in staff spaces.
// A single note takes STEM_TARGET_SPACES; a chord may use
// the full 3.5-space cap for farthest head to tip, so its
// extension shortens by its own span instead of growing a
// pole. Only a chord spanning nearly the cap itself keeps a
// short 0.65-space stub past its extreme head (a flag still
// has somewhere to hang); the inward limit above can shorten
// it further, never the reverse.
export function stemExtensionSpaces(chordSpanSpaces: number): number {
  const span = Math.max(0, chordSpanSpaces);
  return Math.max(
    0.65,
    Math.min(STEM_TARGET_SPACES, STEM_MAX_SPACES - span),
  );
}

// Beam slant in staff spaces for a group whose first and
// last columns sit `stepDiff` diatonic steps apart (first
// minus last): engraved beams tilt far less than the notes
// do, but a wide interval needs more tilt than a step or a
// third if the stems are not to fan out into one pole and
// one stub. The tilt therefore grows gently with the
// interval and is capped at 0.65 spaces (pianist review,
// 2026-12-13, mandatory fixes: suppress stem-length
// variation inside a beam).
export function beamSlantSpaces(stepDiff: number): number {
  if (stepDiff === 0) return 0;
  return (
    Math.sign(stepDiff) *
    Math.min(0.65, 0.07 + Math.abs(stepDiff) * 0.075)
  );
}

// The beam's y at the first stem. Candidate positions are
// scored by the resulting stem lengths themselves — their
// range first, then their distance from the ordinary stem
// length — instead of averaging desired positions and then
// clamping, which could leave one stem at the cap and its
// neighbour a stub. Two limits are hard for every candidate:
// no stem past STEM_MAX_SPACES (slant included), and no stem
// end past `limitY` (the inward limit toward the other
// staff, or the outward frame limit). A minimum length and
// a minimum extension past the nearest head are honoured
// whenever they can coexist with those hard limits.
export function beamStartY(args: {
  // Per column: the head nearest the beam and the head
  // farthest from it, in px, plus the column's place along
  // the beam (0 at the first stem, 1 at the last).
  columns: { nearestY: number; farthestY: number; t: number }[];
  stemDown: boolean;
  slantPx: number;
  limitY: number;
  staffSpace: number;
}): number {
  const { columns, stemDown, slantPx, limitY, staffSpace } = args;
  if (columns.length === 0) return limitY;
  const dir = stemDown ? 1 : -1;
  // Beam-start y values that put one column's stem at a
  // chosen length, or its end exactly on the limit.
  const yForLength = (
    column: { farthestY: number; t: number },
    lengthSpaces: number,
  ) =>
    column.farthestY +
    dir * staffSpace * lengthSpaces -
    slantPx * column.t;
  const yForLimit = (column: { t: number }) =>
    limitY - slantPx * column.t;

  // Hard interval for the beam start: stemDown beams may not
  // go below the smallest cap/limit y; stem-up beams may not
  // go above the largest. The opposite side is bounded only
  // by the soft minima below.
  // A group spanning more than the stem cap itself cannot keep
  // every stem under the cap and still give the nearest head a
  // real stem: the longest stem grows past the cap instead of
  // the shortest vanishing into its head (pianist review,
  // 2026-12-19, a C4-E5 group whose first stem disappeared).
  const lengthSpanSpaces =
    (Math.max(
      ...columns.map((c) => dir * (slantPx * c.t - c.farthestY)),
    ) -
      Math.min(
        ...columns.map((c) => dir * (slantPx * c.t - c.farthestY)),
      )) /
    staffSpace;
  const capSpaces =
    lengthSpanSpaces > STEM_MAX_SPACES - 1.8
      ? Math.max(STEM_MAX_SPACES, lengthSpanSpaces + 2.45)
      : STEM_MAX_SPACES;
  let hardLow = Number.NEGATIVE_INFINITY;
  let hardHigh = Number.POSITIVE_INFINITY;
  for (const column of columns) {
    const capY = yForLength(column, capSpaces);
    const limitStartY = yForLimit(column);
    if (stemDown) {
      hardHigh = Math.min(hardHigh, capY, limitStartY);
    } else {
      hardLow = Math.max(hardLow, capY, limitStartY);
    }
  }
  // Soft interval: stems of at least 2.45 spaces and at
  // least 0.85 spaces past every nearest head, used only
  // where it overlaps the hard interval.
  let softLow = Number.NEGATIVE_INFINITY;
  let softHigh = Number.POSITIVE_INFINITY;
  for (const column of columns) {
    const lengthFloorY = yForLength(column, 2.45);
    const nearestFloorY =
      column.nearestY + dir * staffSpace * 0.85 - slantPx * column.t;
    if (stemDown) {
      softLow = Math.max(softLow, lengthFloorY, nearestFloorY);
    } else {
      softHigh = Math.min(softHigh, lengthFloorY, nearestFloorY);
    }
  }
  const low = Math.max(hardLow, Math.min(softLow, hardHigh));
  const high = Math.min(hardHigh, Math.max(softHigh, hardLow));
  const clamp = (y: number) => Math.max(low, Math.min(high, y));

  const candidates = new Set<number>([clamp(low), clamp(high)]);
  for (const column of columns) {
    for (const length of [2.45, 2.8, 3.05, STEM_TARGET_SPACES, STEM_MAX_SPACES]) {
      candidates.add(clamp(yForLength(column, length)));
    }
    candidates.add(clamp(yForLimit(column)));
  }
  const desired = columns.map((column) =>
    yForLength(column, STEM_TARGET_SPACES),
  );
  candidates.add(
    clamp(desired.reduce((sum, y) => sum + y, 0) / desired.length),
  );
  const sortedDesired = [...desired].sort((a, b) => a - b);
  candidates.add(
    clamp(sortedDesired[Math.floor(sortedDesired.length / 2)] ?? limitY),
  );

  let bestY = clamp(limitY);
  let bestScore = Number.POSITIVE_INFINITY;
  for (const candidate of candidates) {
    const lengths = columns.map(
      (column) =>
        (dir * (candidate + slantPx * column.t - column.farthestY)) /
        staffSpace,
    );
    const range = Math.max(...lengths) - Math.min(...lengths);
    const mean =
      lengths.reduce((sum, length) => sum + length, 0) / lengths.length;
    const targetError =
      lengths.reduce(
        (sum, length) => sum + Math.abs(length - STEM_TARGET_SPACES),
        0,
      ) / lengths.length;
    const spreadError =
      lengths.reduce((sum, length) => sum + Math.abs(length - mean), 0) /
      lengths.length;
    // Range dominates: equal-looking stems matter more than
    // every stem sitting exactly on the target length. A stem
    // under the 2.45-space floor is penalised hard: a beam
    // touching a head reads as part of the head, not a stem.
    const stubError = lengths.reduce(
      (sum, length) => sum + Math.max(0, 2.45 - length) ** 2,
      0,
    );
    const score =
      range * 2 + targetError * 0.45 + spreadError * 0.2 + stubError * 8;
    if (score < bestScore - 1e-9) {
      bestScore = score;
      bestY = candidate;
    }
  }
  return bestY;
}

// The raw trace band's centerline sits exactly on the
// notehead's center — no offset (pianist review, 2026-12-13,
// mandatory fixes: align the trace to the head's center).
// The band is drawn under the head, so its correspondence
// with the written pitch is unmistakable.
export const TRACE_CENTER_OFFSET_SPACES = 0;

// Clear air the raw trace keeps before notation it must not
// touch, in staff spaces: before an ordinary barline, before
// the final barline, and before a following rest's center.
// The band stops at the end of its sound and visibly short
// of each line or glyph, but the gaps are kept small so the
// terminus still reads as the sound's end, and the last
// note's band is never cut away altogether (pianist review,
// 2026-12-13, mandatory fixes).
export const TRACE_BARLINE_GAP_SPACES = 0.36;
export const TRACE_FINAL_GAP_SPACES = 0.4;
export const TRACE_REST_GAP_SPACES = 0.92;
// The band itself stays behind the notation: under half a
// staff space thick, pale, and fading almost to nothing at
// the exact point where the detected sound ended, so the
// terminus is a quiet cut rather than a squared-off end
// competing with rests and barlines.
export const TRACE_THICKNESS_SPACES = 0.48;
export const TRACE_ALPHA = 0.22;
export const TRACE_TAIL_FADE_SPACES = 0.55;
export const TRACE_TAIL_ALPHA = 0.05;
// Clear air before the next note's head center when a sound
// runs right up to the next note in the same staff: the
// band is cut visibly short of that head (whose half width
// is about 0.55 spaces) instead of its tail running under
// and past the head's left rim (pianist review,
// 2026-12-13, mandatory fixes: the tail must not overlap
// the next note).
export const TRACE_NEXT_NOTE_GAP_SPACES = 0.76;

// How far a ledger line runs past its notehead on each side, in
// staff spaces: a definite 0.46 spaces of line past the head
// on both sides, enough that the line is unmistakably a
// ledger line at phone size without sprawling into a staff-
// line fragment. Every line a note needs is drawn at the
// staff lines' own darkness, and the line through a note on
// a line passes exactly through its head's center so the
// pitch of a white head below (or above) the staff can be
// counted from it. The layout reserves the same reach.
export const LEDGER_EXTENSION_SPACES = 0.46;

// Lone eighth/sixteenth flag size. The glyph ink is about
// 274 x 750 units; at these scales it stands about 0.86
// spaces wide and 2.04 tall, with its curve open enough to
// read as a flag rather than a hook pressed to the stem.
// The layout reserve in noteColumnGeometry uses the same
// rightward reach.
export const FLAG_SCALE_X = 0.78;
export const FLAG_SCALE_Y = 0.68;
export const FLAG_WIDTH_SPACES = (274 * FLAG_SCALE_X) / 250;
export const FLAG_HEIGHT_SPACES = (750 * FLAG_SCALE_Y) / 250;

// Where the raw pitch trace of one written note ends, in beats:
// where the detected sound ended, not where its written value
// ends. A half note damped after a beat must not drag its
// trace through the rest that follows it (pianist review,
// 2026-12-13). The written end still caps it, so a ring into a
// rest or across a barline is cut there; a note tied into the
// next piece sounds through its written end by definition.
export function traceEndBeat(note: {
  beatPos: number;
  durBeats: number;
  rawDurBeats: number;
  tieToNext: boolean;
}): number {
  if (note.tieToNext) return note.beatPos + note.durBeats;
  return (
    note.beatPos +
    Math.min(note.durBeats, Math.max(0, note.rawDurBeats))
  );
}

// The raw trace band's horizontal bounds in px, aligned to
// the notehead and its written value (pianist review,
// 2026-12-13, mandatory fixes: the band starts at the
// head's center, stops where the sound ended, and the last
// note's band is never omitted). An ordinary note's band
// starts at its head's center (the head is drawn over it)
// and ends exactly where its sound ended on the beat grid,
// capped at the written value's end: no arbitrary
// shortening, and no overshoot past that end. Where a rest
// follows, the band stops before the rest glyph
// (TRACE_REST_GAP_SPACES from its center), never reaching
// into the rest's beat; where the next note in the same
// staff follows at the written end, it stops the same way
// before that note's head (TRACE_NEXT_NOTE_GAP_SPACES from
// its center), so the tail never overlaps the next note.
// A whole note is NOT centered in its bar — that is the
// whole-bar rest's placement (user correction, 2026-12-17:
// 「全休符と間違えてないかな？」). Its head sits at its
// ordinary start position like any other note, and its band
// runs from there to where the sound ended, stopping short
// of the bar's right barline.
export function traceSpanBounds(args: {
  headX: number;
  barLeftX: number;
  barRightX: number;
  headWidthPx: number;
  rawFraction: number;
  valueEndX: number;
  // The barline (or final barline) x when the written value
  // ends exactly on one; null when it ends mid-bar.
  barlineAfterX?: number | null;
  restAfterX: number | null;
  // The next note's head center x in the same staff, when
  // one starts exactly at this value's written end and the
  // sound ran up to it; null otherwise (a sound that ended
  // early keeps its own terminus, unshortened).
  nextNoteX?: number | null;
  tieToNext: boolean;
  staffSpace: number;
}): { fromX: number; toX: number } {
  const { staffSpace } = args;
  let toX = args.valueEndX;
  // A sound ending at its bar's right barline stops with
  // clear air before the line — the band never crosses or
  // touches a barline or the final barline. A value ending
  // mid-bar passes no barline and ends where it sounded.
  if (args.barlineAfterX != null) {
    toX = Math.min(
      toX,
      args.barlineAfterX - staffSpace * TRACE_BARLINE_GAP_SPACES,
    );
  }
  if (args.restAfterX != null && !args.tieToNext) {
    // The rest glyph centers on the value's end beat; its ink
    // reaches about 0.58 spaces left of that center (a block
    // rest's half width), so the band is cut with clear air
    // before the glyph's edge — not a beat early, and never
    // under the rest.
    toX = Math.min(
      toX,
      args.restAfterX - staffSpace * TRACE_REST_GAP_SPACES,
    );
  }
  if (args.nextNoteX != null && !args.tieToNext) {
    // Cut clearly before the next head: its left rim is
    // about 0.55 spaces left of its center, so this leaves
    // a visible gap of air between the band's terminus and
    // the next note, at whatever pitch it sits.
    toX = Math.min(
      toX,
      args.nextNoteX - staffSpace * TRACE_NEXT_NOTE_GAP_SPACES,
    );
  }
  return { fromX: args.headX, toX: Math.max(args.headX, toX) };
}

// The parts of a trace band that stay visible outside white
// (half/whole) noteheads: inside a white head's counter the
// pale band must not show — it filled the hollow and read as
// part of the notation. The band is cut out over each white
// head it passes through, so a half or whole note's band
// emerges from behind its head's right rim and runs to where
// its sound ended (pianist review, 2026-12-13, mandatory
// fixes: the last note's trace must not be omitted). Only
// true fragments, shorter than a fifth of a staff space, are
// dropped.
export function traceSegmentsOutsideWhiteHeads(
  fromX: number,
  toX: number,
  whiteHeads: { fromX: number; toX: number }[],
  staffSpace: number,
): { fromX: number; toX: number }[] {
  let segments = [{ fromX, toX }];
  for (const head of whiteHeads) {
    const next: { fromX: number; toX: number }[] = [];
    for (const segment of segments) {
      if (head.toX <= segment.fromX || head.fromX >= segment.toX) {
        next.push(segment);
        continue;
      }
      if (head.fromX > segment.fromX) {
        next.push({ fromX: segment.fromX, toX: head.fromX });
      }
      if (head.toX < segment.toX) {
        next.push({ fromX: head.toX, toX: segment.toX });
      }
    }
    segments = next;
  }
  return segments.filter(
    (segment) => segment.toX - segment.fromX >= staffSpace * 0.2,
  );
}

// A bar number's left edge aligns with its bar's left end —
// the barline as actually drawn, every number the same way,
// the first bar's virtual barline (a plain inset before its
// first beat, past the clefs and time signature) included
// (pianist review, 2026-12-13, mandatory fixes: always align
// the number above the bar's left end). Three px of clearance
// keeps the digit's ink from touching the line's own column
// while keeping the same left-edge alignment for every bar;
// the scroll snap padding rests the barline, and with it the
// number, clear of the edge fade.
export const BAR_NUMBER_OFFSET_PX = 3;

// The final barline, drawn as plain rectangles so the
// thin-plus-thick pair is exact at phone size (pianist
// review, 2026-12-13, mandatory fixes: draw the final
// barline clearly as thin line plus thick line): a thin
// line, a clear gap, and a thick line a little over three
// times the thin one's width, all in staff spaces, spanning
// the grand staff. The thin line centers on the barline
// inset position every barline uses; the thick line stands
// to its right, and the staff lines end exactly at its
// right edge.
export const FINAL_BARLINE_SPACES = {
  thin: 0.16,
  gap: 0.3,
  thick: 0.5,
} as const;
// Right edge of the thick line, and the visual center of the
// pair, measured right of the thin line's center.
export const FINAL_BARLINE_RIGHT_SPACES =
  FINAL_BARLINE_SPACES.thin / 2 +
  FINAL_BARLINE_SPACES.gap +
  FINAL_BARLINE_SPACES.thick;
export const FINAL_BARLINE_CENTER_SPACES =
  (FINAL_BARLINE_RIGHT_SPACES - FINAL_BARLINE_SPACES.thin / 2) / 2;
export function barNumberX(args: {
  barBeat: number;
  xForBeat: (beatPos: number) => number;
  barlineInsetFor: (beatPos: number) => number;
}): number {
  return (
    args.xForBeat(args.barBeat) -
    args.barlineInsetFor(args.barBeat) +
    BAR_NUMBER_OFFSET_PX
  );
}

// The scroll edge treatment: a narrow, mostly opaque fade
// that clips the score cleanly at the edge instead of
// leaving a wide band of grey half-notes, and the snap
// padding that rests a barline (and the number just inside
// it) clear of that fade (pianist review, 2026-12-13).
export const SCROLL_EDGE_FADE_PX = 22;
export const SCROLL_SNAP_PADDING_PX = 26;

// Scroll positions that rest the score at a bar boundary:
// each snap point (a barline's x in the score) rests that
// barline `paddingLeft` px inside the viewport's left edge,
// so the bar number just inside it and the first heads of
// the bar are whole and clear of the edge fade, never cut
// in half at the edge; the final position rests at the very
// end, final barline whole (pianist review, 2026-12-13).
export function snapScrollPositions(
  snapXs: number[],
  paddingLeft: number,
  maxScroll: number,
): number[] {
  const positions = snapXs.map((x) =>
    Math.max(0, Math.min(maxScroll, x - paddingLeft)),
  );
  if (maxScroll > 0) positions.push(maxScroll);
  return [...new Set(positions.map((x) => Math.round(x)))].sort(
    (a, b) => a - b,
  );
}

// Diatonic steps: step = octave * 7 + letter (C=0 ... B=6).
// Bass lines G2 B2 D3 F3 A3 = 18 20 22 24 26; middle C = 28;
// treble lines E4 G4 B4 D5 F5 = 30 32 34 36 38.
const BASS_LINES = [18, 20, 22, 24, 26];
const TREBLE_LINES = [30, 32, 34, 36, 38];
// One octave beyond the staff on each side stays visible: G1 (step 11,
// an octave below the bass staff's bottom line) to F6 (step 45, an
// octave above the treble staff's top line), with a little margin.
// Margins beyond G1/F6 so the outermost ledger lines (step 10 below,
// step 44 above) and the full thickness of a bar sitting on G1 or F6
// stay inside the frame instead of being shaved by its rounded edge.
const STEP_LOW = 8.9;
const STEP_HIGH = 47.1;
// Ledger lines a note needs, by the staff it belongs to: every
// line-step between the staff's outer line and the note, inclusive.
// D4 (step 29, the space below the treble staff) and B3 (step 27,
// the space above the bass staff) need none — middle C's ledger
// (step 28) belongs only to notes on or beyond it.
export function ledgerStepsFor(step: number, staff: StaffKind): number[] {
  const rounded = Math.round(step);
  const lines: number[] = [];
  if (staff === "treble") {
    for (let ledger = 40; ledger <= rounded; ledger += 2) lines.push(ledger);
    for (let ledger = 28; ledger >= rounded; ledger -= 2) lines.push(ledger);
  } else {
    for (let ledger = 28; ledger <= rounded; ledger += 2) lines.push(ledger);
    for (let ledger = 16; ledger >= rounded; ledger -= 2) lines.push(ledger);
  }
  return lines;
}


// Semitone -> diatonic step of its natural (sharps share the line/space
// of the natural below them, as written music does).
const SEMITONE_STEP = [0, 0, 1, 1, 2, 3, 3, 4, 4, 5, 5, 6];

function diatonicStep(midi: number): number {
  const whole = Math.floor(midi);
  const frac = midi - whole;
  const stepOf = (m: number) =>
    Math.floor(m / 12) * 7 + (SEMITONE_STEP[((m % 12) + 12) % 12] ?? 0) - 7;
  const a = stepOf(whole);
  const b = stepOf(whole + 1);
  return a + (b - a) * frac;
}

function hexToRgb(hex: string): [number, number, number] {
  const clean = hex.replace("#", "");
  const value = parseInt(clean.length === 3 ? clean.split("").map((c) => c + c).join("") : clean, 16);
  return [(value >> 16) & 255, (value >> 8) & 255, value & 255];
}

function mixColor(a: [number, number, number], b: [number, number, number], t: number): string {
  const r = Math.round(a[0] + (b[0] - a[0]) * t);
  const g = Math.round(a[1] + (b[1] - a[1]) * t);
  const bl = Math.round(a[2] + (b[2] - a[2]) * t);
  return `rgb(${r}, ${g}, ${bl})`;
}

// Final stem direction (and beamed-ness) of every chord column,
// keyed `staff@beatPos`, by the same rules the drawing uses: a
// column follows its note farthest from the staff's middle line
// (tie: stem down), and a beamed group — consecutive
// eighth-or-shorter columns inside one beat of one bar — follows
// its farthest note as one, flipping columns whose own direction
// disagreed. The layout needs the FINAL direction, because a
// second-displaced head sits on the far side of the stem: reserve
// room on the side the head will really occupy, not the side the
// column first chose (pianist review, 2026-12-13).
export function columnStemDirections(
  quantized: QuantizedOverlay,
  spelled: ReadonlyMap<number, SpelledNote>,
): Map<string, { stemDown: boolean; beamed: boolean }> {
  const middle = (staff: StaffKind) => (staff === "treble" ? 34 : 22);
  interface Column {
    staff: StaffKind;
    beatPos: number;
    durBeats: number;
    steps: number[];
    stemDown: boolean;
    beamed: boolean;
  }
  const columns: Column[] = [];
  quantized.notes.forEach((note, index) => {
    const step = spelled.get(index)?.step ?? Math.round(diatonicStep(note.midi));
    const existing = columns.find(
      (column) =>
        column.staff === note.staff && Math.abs(column.beatPos - note.beatPos) <= 1e-6,
    );
    if (existing) {
      existing.steps.push(step);
      existing.durBeats = Math.min(existing.durBeats, note.durBeats);
    } else {
      columns.push({
        staff: note.staff,
        beatPos: note.beatPos,
        durBeats: note.durBeats,
        steps: [step],
        stemDown: false,
        beamed: false,
      });
    }
  });
  const directionOf = (staff: StaffKind, steps: number[]): boolean => {
    // A treble note above the middle line (C5, step 35, and
    // up) stems down, uniformly — even inside a beamed group
    // or chord whose farthest note is far below, where the
    // farthest-note rule alone flipped the C5's stem up
    // against its neighbours (pianist review, 2026-12-13:
    // 「第1小節3音目のド5は下向きに統一する」).
    if (
      !quantized.singleStaff &&
      staff === "treble" &&
      steps.some((step) => step >= 35)
    )
      return true;
    const farthest = steps.reduce((best, step) =>
      Math.abs(step - middle(staff)) > Math.abs(best - middle(staff)) ||
      (Math.abs(step - middle(staff)) === Math.abs(best - middle(staff)) && step > best)
        ? step
        : best,
    );
    return farthest >= middle(staff);
  };
  for (const column of columns) {
    column.stemDown = directionOf(column.staff, column.steps);
  }
  const barIndexOf = (beatPos: number) =>
    Math.floor((beatPos - quantized.firstDownbeatBeat) / quantized.layoutBeatsPerBar);
  for (const staff of ["treble", "bass"] as const) {
    const voice = columns
      .filter((column) => column.staff === staff)
      .sort((a, b) => a.beatPos - b.beatPos);
    let group: Column[] = [];
    const flush = () => {
      if (group.length >= 2) {
        const stemDown = directionOf(
          staff,
          group.flatMap((column) => column.steps),
        );
        for (const column of group) {
          column.stemDown = stemDown;
          column.beamed = true;
        }
      }
      group = [];
    };
    for (const column of voice) {
      const prev = group[group.length - 1];
      const joins =
        column.durBeats <= 0.75 &&
        prev != null &&
        Math.abs(prev.beatPos + prev.durBeats - column.beatPos) < 1e-6 &&
        Math.floor(prev.beatPos + 1e-6) === Math.floor(column.beatPos + 1e-6) &&
        barIndexOf(prev.beatPos) === barIndexOf(column.beatPos);
      if (column.durBeats > 0.75) flush();
      else if (joins) group.push(column);
      else {
        flush();
        group = [column];
      }
    }
    flush();
  }
  return new Map(
    columns.map((column) => [
      `${column.staff}@${column.beatPos}`,
      { stemDown: column.stemDown, beamed: column.beamed },
    ]),
  );
}

// How far one chord column's ink reaches left and right of its
// column center, in staff spaces: heads (displaced across the
// stem where a second forces it), ledger lines past the heads,
// an augmentation dot, a flag, and — on the left — the dedicated
// accidental columns, placed clear of the chord's leftmost head
// near each sign. Spacing between columns is then figured from
// these extents plus clear air, so no head, sign, stem, beam or
// ledger line of one column can land on the next column's ink
// however dense the bar (pianist review, 2026-12-13, session 14
// bars 8-10: heads, stems, beams, ties and signs merged until
// individual pitches and voices could not be told apart).
interface ColumnGeometry {
  leftSpaces: number;
  rightSpaces: number;
  // Left extent of the accidental columns alone (0 when the
  // chord carries no sign): what a barline or the time signature
  // must clear.
  signLeftSpaces: number;
  signColumns: number;
}
function noteColumnGeometry(
  notes: { step: number; kind: AccidentalKind | null; durBeats: number }[],
  staff: StaffKind,
  stemDown: boolean,
  beamed: boolean,
): ColumnGeometry {
  const byStep = [...notes].sort((a, b) => a.step - b.step);
  // Seconds displace one head across the stem, by the drawing's
  // rule (stem up: the upper head right; stem down: the lower
  // head left; a cluster moves only its middle head).
  const displaced = new Set<number>();
  for (let i = 1; i < byStep.length; i++) {
    const lower = byStep[i - 1];
    const upper = byStep[i];
    if (!lower || !upper || upper.step - lower.step !== 1) continue;
    const candidate = stemDown ? lower.step : upper.step;
    if (![...displaced].some((step) => Math.abs(step - candidate) <= 1)) {
      displaced.add(candidate);
    }
  }
  const headHalf = (durBeats: number) =>
    durBeats >= 4
      ? NOTEHEAD_SPACES.whole.width / 2
      : durBeats >= 2
        ? NOTEHEAD_SPACES.void.width / 2
        : HEAD_HALF_SPACES;
  let left = 0;
  let right = 0;
  for (const note of byStep) {
    const offset = displaced.has(note.step)
      ? stemDown
        ? -SECOND_DISPLACEMENT_SPACES
        : SECOND_DISPLACEMENT_SPACES
      : 0;
    const half = headHalf(note.durBeats);
    const ledger =
      ledgerStepsFor(note.step, staff).length > 0 ? LEDGER_EXTENSION_SPACES : 0;
    left = Math.max(left, -(offset - half - ledger));
    right = Math.max(right, offset + half + ledger);
    const dotted =
      note.durBeats === 0.75 || note.durBeats === 1.5 || note.durBeats === 3;
    if (dotted) right = Math.max(right, offset + half + 0.62);
    // A lone flagged eighth/sixteenth, stem up: the flag hangs
    // right of the stem, past the head's right edge. Reserve
    // its full drawn reach (FLAG_WIDTH_SPACES) plus air, so a
    // dense bar widens instead of letting the flag touch the
    // next column.
    if (!beamed && !stemDown && note.durBeats <= 0.75) {
      right = Math.max(right, half + FLAG_WIDTH_SPACES + 0.12);
    }
  }
  // Accidental columns, staggered in engraved order (top sign
  // closest, then bottom, then next from the top; each sign the
  // closest column clear of signs within six steps).
  const signed = byStep.filter((note) => note.kind).sort((a, b) => b.step - a.step);
  let signLeft = 0;
  let signColumns = 0;
  if (signed.length > 0) {
    const order: typeof signed = [];
    let top = 0;
    let bottom = signed.length - 1;
    while (top <= bottom) {
      const topNote = signed[top];
      if (topNote) order.push(topNote);
      top += 1;
      if (top <= bottom) {
        const bottomNote = signed[bottom];
        if (bottomNote) order.push(bottomNote);
        bottom -= 1;
      }
    }
    const placedSigns: { step: number; column: number }[] = [];
    for (const note of order) {
      let column = 0;
      while (
        placedSigns.some(
          (sign) => sign.column === column && Math.abs(sign.step - note.step) <= 6,
        )
      ) {
        column += 1;
      }
      placedSigns.push({ step: note.step, column });
      signColumns = Math.max(signColumns, column + 1);
      const signWidth =
        note.kind === "sharp" ? 0.9 : note.kind === "flat" ? 0.67 : 0.61;
      // The sign stands left of the chord's leftmost head near
      // its own height — a displaced head within five steps is
      // part of the chord the sign must clear, not ink it may
      // overlap. A displaced head far above or below the sign
      // does not push it away from its note.
      const displacedNear =
        stemDown &&
        [...displaced].some((step) => Math.abs(step - note.step) <= 5);
      const base = displacedNear ? SECOND_DISPLACEMENT_SPACES : 0;
      signLeft = Math.max(
        signLeft,
        base +
          headHalf(note.durBeats) +
          ACCIDENTAL_CLEARANCE_SPACES +
          signWidth +
          column * ACCIDENTAL_COLUMN_SPACES,
      );
    }
    left = Math.max(left, signLeft);
  }
  return { leftSpaces: left, rightSpaces: right, signLeftSpaces: signLeft, signColumns };
}

// The center of a bar, for a whole-bar REST only. A whole
// note (or any bar-filling note) is not centered — it stands
// at its ordinary start position (user correction,
// 2026-12-17: 「全休符と間違えてないかな？」). Engraving
// centers the whole-bar rest between its barlines, at any
// device width; the
// center is therefore figured from the barlines as actually
// drawn, not from the beat positions: a following bar that
// opens with an accidental pushes its barline further left
// (barlineInsetFor), and the final barline sits a plain inset
// before the end of the grid with its thick line to the
// right of that inset (rightEdgeOffsetPx: the visual center
// of the thin-plus-thick pair), so both edges have to be the
// drawn ones or the rest sits visibly off-center. The
// opening bar has no drawn left barline past the clefs; its
// virtual barline a plain inset before the first beat is the
// same edge every other bar uses. Returns null when the value
// does not fill its bar from its first beat.
export function wholeBarRestCenterX(args: {
  beatPos: number;
  durBeats: number;
  beatsPerBar: number | null;
  firstDownbeatBeat: number;
  endBeat: number;
  xForBeat: (beatPos: number) => number;
  barlineInset: number;
  barlineInsetFor: (beatPos: number) => number;
  // Added to the final barline's inset position to reach
  // the visual center of the thin-plus-thick final barline.
  // Zero for an ordinary barline ending a system.
  rightEdgeOffsetPx?: number;
}): number | null {
  const { beatsPerBar } = args;
  if (beatsPerBar == null || beatsPerBar <= 0) return null;
  const barIndex = Math.floor(
    (args.beatPos - args.firstDownbeatBeat) / beatsPerBar + 1e-6,
  );
  const barStart = args.firstDownbeatBeat + barIndex * beatsPerBar;
  if (Math.abs(args.beatPos - barStart) > 1e-6) return null;
  if (args.durBeats < beatsPerBar - 1e-6) return null;
  const barEnd = barStart + beatsPerBar;
  const left =
    barStart <= 1e-6
      ? args.xForBeat(barStart) - args.barlineInset
      : args.xForBeat(barStart) - args.barlineInsetFor(barStart);
  const right =
    barEnd >= args.endBeat - 1e-6
      ? args.xForBeat(args.endBeat) -
        args.barlineInset +
        (args.rightEdgeOffsetPx ?? 0)
      : args.xForBeat(barEnd) - args.barlineInsetFor(barEnd);
  return (left + right) / 2;
}

// A written note's head x: its ordinary start position on
// the beat grid, whatever its duration. A whole note filling
// its bar is NOT centered — centering is the whole-bar
// rest's placement only (user correction, 2026-12-17:
// 「全休符と間違えてないかな？」). Centering the whole note
// also broke the vertical alignment with the other staff's
// downbeat note, reading as a late entry.
export function writtenNoteHeadX(
  beatPos: number,
  xForBeat: (beatPos: number) => number,
): number {
  return xForBeat(beatPos);
}

// Engraving spacing on ONE beat grid shared by both staves, so
// events sharing a beat line up vertically in either staff. A
// value's initial width follows standard engraving practice, not
// its duration: a half note is 1.5× a quarter's width, not 2×
// (MuseScore's default spacing ratio; idealSpacingUnits in
// notation.ts), a whole note 2.25×. The score scrolls sideways,
// so nothing is stretched to a right edge and that ratio can be
// the width each value asks for, widened only where the ink
// itself — noteheads, accidental columns, dots, displaced heads
// — needs more room. That minimum is what governs values shorter
// than a quarter at this scale (an eighth's ideal width is less
// than a notehead), so dense beats still take the full width
// their columns need, measured by what the beat actually holds
// (the sum of the minimum spacings between its event columns),
// not by extrapolating its smallest gap across a whole beat.
// Each beat of a bar takes its own width this way: a dense beat
// no longer stretches the bar's quarter-note beats to its width,
// and a long value's beats share its compressed width instead of
// each claiming a quarter's room. Inside a beat, subdivisions sit
// on columns spaced by those minima, with any slack spread toward
// their proportional places; unitsAt interpolates between the
// columns, which is also how the raw pitch trace is placed — on
// the written beat grid, not at its time-proportional position.
// A sign opening a bar takes its room from the padding after the
// previous barline, so neither bar's beat positions move; that
// trailing padding also keeps the last event of a bar clear of
// its barline.
export function scoreLayout(
  quantized: QuantizedOverlay,
  // Minimum center-to-center distance from the previous notehead
  // to each accidental-bearing notehead, keyed by that note's beat
  // (see accidentalNeeds). Inside a bar it widens the segment
  // before that notehead; at a barline it is absorbed by the
  // padding after the
  // previous bar instead.
  accidentalNeeds: ReadonlyMap<number, { units: number; sinceBeat: number | null; columns: number; insetSpaces: number }>,
): {
  totalUnits: number;
  unitsAt: (beatPos: number) => number;
} {
  const layoutBeats = quantized.layoutBeatsPerBar;
  const barIndexOf = (beat: number) =>
    Math.floor((beat - quantized.firstDownbeatBeat) / layoutBeats);

  interface Bar {
    index: number;
    start: number; // first beat position in the bar (clipped to the span)
    end: number; // bar end grid point (clipped to the span)
    // Mean width per beat, only a fallback for offsetInBar when a
    // bar somehow has no anchors; the real layout is per-beat.
    beatWidth: number;
    width: number; // sum of the bar's beat-slice widths
    trailPad: number;
    unitsStart: number;
    // Column anchors inside the bar: beat position -> units from
    // the bar's first beat. Each beat boundary lands at the sum
    // of the widths of the beats before it; subdivision columns
    // sit between them at their spaced places.
    anchors: { beat: number; units: number }[];
  }
  const bars: Bar[] = [];
  const firstBarIndex = barIndexOf(0);
  const lastBarIndex = barIndexOf(Math.max(0, quantized.endBeat - 1e-6));
  for (let index = firstBarIndex; index <= lastBarIndex; index++) {
    const nominalStart = quantized.firstDownbeatBeat + index * layoutBeats;
    const start = Math.max(0, nominalStart);
    const end = Math.min(quantized.endBeat, nominalStart + layoutBeats);
    if (end - start <= 1e-6) continue;
    bars.push({ index, start, end, beatWidth: 0, width: 0, trailPad: 0, unitsStart: 0, anchors: [] });
  }
  if (bars.length === 0) {
    bars.push({
      index: 0,
      start: 0,
      end: Math.max(0.25, quantized.endBeat),
      beatWidth: 0.78,
      width: 0.78 * Math.max(0.25, quantized.endBeat),
      trailPad: 0,
      unitsStart: 0,
      anchors: [],
    });
  }
  const barByIndex = new Map(bars.map((bar) => [bar.index, bar]));

  interface LayoutEvent {
    staff: StaffKind;
    beatPos: number;
    durBeats: number;
    kind: "note" | "rest";
    wholeBar: boolean;
    // Spelled diatonic step and accidental for notes, so a chord
    // column's ink extents (displaced heads, ledger lines, sign
    // columns) can reserve the room they really occupy.
    step: number | null;
    accidentalKind: AccidentalKind | null;
    tieToNext: boolean;
    tieFromPrev: boolean;
  }
  const spelledForLayout = spellNotes(quantized);
  const events: LayoutEvent[] = [
    ...quantized.notes.map((note, index) => ({
      staff: note.staff,
      beatPos: note.beatPos,
      durBeats: note.durBeats,
      kind: "note" as const,
      wholeBar: false,
      step: spelledForLayout.get(index)?.step ?? null,
      accidentalKind: spelledForLayout.get(index)?.kind ?? null,
      tieToNext: note.tieToNext,
      tieFromPrev: note.tieFromPrev,
    })),
    ...quantized.rests.map((rest) => ({
      staff: rest.staff,
      beatPos: rest.beatPos,
      durBeats: rest.durBeats,
      kind: "rest" as const,
      wholeBar: rest.wholeBar,
      step: null,
      accidentalKind: null,
      tieToNext: false,
      tieFromPrev: false,
    })),
  ];
  // Ink extents of the merged column at each beat (both staves:
  // one vertical line on the shared grid), in staff spaces.
  // Segment spacing below is at least the previous column's
  // right extent plus clear air plus this column's left extent,
  // so dense chords, signs and ledger lines never merge with
  // their neighbours (see noteColumnGeometry).
  const stemDirections = columnStemDirections(quantized, spelledForLayout);
  const columnExtents = new Map<number, { left: number; right: number }>();
  {
    const byBeat = new Map<number, LayoutEvent[]>();
    for (const event of events) {
      const list = byBeat.get(event.beatPos);
      if (list) list.push(event);
      else byBeat.set(event.beatPos, [event]);
    }
    for (const [beatPos, columnEvents] of byBeat) {
      let left = 0;
      let right = 0;
      for (const staff of ["treble", "bass"] as const) {
        const staffEvents = columnEvents.filter((event) => event.staff === staff);
        const notes = staffEvents
          .filter((event) => event.kind === "note" && event.step != null)
          .map((event) => ({
            step: event.step as number,
            kind: event.accidentalKind,
            durBeats: event.durBeats,
          }));
        if (notes.length > 0) {
          const direction = stemDirections.get(`${staff}@${beatPos}`);
          const geometry = noteColumnGeometry(
            notes,
            staff,
            direction?.stemDown ?? false,
            direction?.beamed ?? false,
          );
          left = Math.max(left, geometry.leftSpaces);
          right = Math.max(right, geometry.rightSpaces);
        }
        for (const rest of staffEvents.filter((event) => event.kind === "rest")) {
          // The quarter rest is about 0.74 spaces wide
          // (QUARTER_REST_WIDTH_SPACES); reserve its ink plus
          // a little air, no more.
          const half =
            rest.wholeBar || rest.durBeats >= 4
              ? BLOCK_REST_SPACES.whole.width / 2 + 0.03
              : rest.durBeats >= 2
                ? BLOCK_REST_SPACES.half.width / 2 + 0.05
                : rest.durBeats >= 1
                  ? QUARTER_REST_WIDTH_SPACES / 2 + 0.05
                  : 0.38;
          left = Math.max(left, half);
          const dottedRest =
            rest.durBeats === 0.75 || rest.durBeats === 1.5 || rest.durBeats === 3;
          right = Math.max(right, half + (dottedRest ? 0.62 : 0));
        }
      }
      columnExtents.set(beatPos, { left, right });
    }
  }
  const isDotted = (event: LayoutEvent) =>
    event.durBeats === 0.75 || event.durBeats === 1.5 || event.durBeats === 3;
  // Which notes actually carry a sign, per staff: accidentalNeeds
  // is keyed by beat alone, and a sign in one staff must not widen
  // the other staff's spacing requirement at the same beat.
  const accidentalAt = new Set<string>();
  quantized.notes.forEach((note, index) => {
    if (spelledForLayout.get(index)?.kind) accidentalAt.add(`${note.staff}@${note.beatPos}`);
  });

  // Center-to-center room consecutive events in one staff need,
  // by how far apart they start. At a quarter or longer the
  // initial width is the engraving ratio (idealSpacingUnits):
  // a half note's room is 1.5 quarters, a whole note's 2.25,
  // never proportional to duration. A segment that is only the
  // first beat of a longer value (the next column is the other
  // staff's, a beat later) takes that value's per-beat share of
  // its compressed width, so the beats of a half note together
  // still add up to 1.5 quarters. Below a quarter the ideal
  // width is narrower than a notehead, so head clearance sets
  // the room instead: a sixteenth column gets a head's width, an
  // eighth a head plus clear air, so dense beamed chords no
  // longer merge head-to-head (pianist review, 2026-12-13,
  // session 14 bars 8-10). A rest glyph is narrower than a
  // notehead, a dotted value needs its dot's room before the
  // note that completes it, and an accidental needs the sign's
  // room before its head.
  const baseSpacing = (gap: number, prev: LayoutEvent | null): number => {
    if (prev?.wholeBar) return 0.34;
    // Sub-quarter columns take real horizontal room: the
    // score scrolls sideways, so a dense beat widens rather
    // than squeezing heads, stems, beams and flags together.
    if (gap <= 0.25 + 1e-6) return 0.86;
    if (gap <= 0.5 + 1e-6) return 0.98;
    if (gap < 1 - 1e-6) return 1.02;
    if (prev && prev.durBeats > gap + 1e-6) {
      return (idealSpacingUnits(prev.durBeats) / prev.durBeats) * gap;
    }
    return idealSpacingUnits(gap);
  };
  const spacingNeeded = (prev: LayoutEvent, next: LayoutEvent): number => {
    const gap = next.beatPos - prev.beatPos;
    let spacing = baseSpacing(gap, prev);
    // A quarter rest is a tall, wide sign: unlike the narrower rests
    // it needs MORE room than a notehead, not less, or it crowds the
    // stem of the note before it in the same staff.
    const quarterRest = (event: LayoutEvent) =>
      event.kind === "rest" && event.durBeats >= 1 && event.durBeats < 2;
    if (quarterRest(prev) || quarterRest(next)) spacing += 0.06;
    else if (prev.kind === "rest" || next.kind === "rest") spacing -= 0.06;
    if (isDotted(prev) && gap <= 0.75 + 1e-6) spacing = Math.max(spacing, 1.12);
    // A tie arc between two heads needs span enough to read as
    // an arc, not a pointed wedge squeezed between the heads.
    if (prev.tieToNext || next.tieFromPrev) spacing = Math.max(spacing, 0.94);
    if (next.kind === "note" && accidentalAt.has(`${next.staff}@${next.beatPos}`)) {
      spacing = Math.max(spacing, accidentalNeeds.get(next.beatPos)?.units ?? 1.2);
    }
    return Math.max(0.42, spacing);
  };

  // Spacing that crosses a barline is not charged to either bar's
  // beats: it becomes padding after the earlier bar, where
  // the barline and an opening accidental already live.
  const crossBarNeeds: { barIndex: number; fromBeat: number; spacing: number }[] = [];
  for (const staff of ["treble", "bass"] as const) {
    const voice = events
      .filter((event) => event.staff === staff)
      .sort((a, b) => a.beatPos - b.beatPos);
    for (let i = 1; i < voice.length; i++) {
      const prev = voice[i - 1];
      const next = voice[i];
      if (!prev || !next || prev.wholeBar || next.wholeBar) continue;
      const gap = next.beatPos - prev.beatPos;
      if (gap < 0.24) continue;
      const prevBar = barByIndex.get(barIndexOf(prev.beatPos));
      if (!prevBar) continue;
      if (barIndexOf(next.beatPos) !== prevBar.index && next.beatPos <= prevBar.end + 1e-6) {
        crossBarNeeds.push({
          barIndex: prevBar.index,
          fromBeat: prev.beatPos,
          spacing: spacingNeeded(prev, next),
        });
      }
    }
  }

  // Each beat slice takes its own width: the slice is measured
  // by the event columns inside it (both staves merged, so a
  // column is one vertical line), and its required width is the
  // sum of the minimum spacings between successive columns —
  // what the beat actually holds, starting from each value's
  // engraving-ratio width and widened by the ink minima below.
  // A dense beat therefore widens only itself, not the whole
  // bar, and the beats of a long value share its compressed
  // width. The cap is only a guard against a pathological
  // detection (a beat of nothing but second-clusters with
  // staggered signs): at the old 3.6 a dense beat was still
  // squeezed until heads, signs, stems, beams and ties merged
  // (pianist review, 2026-12-13, session 14 bars 8-10). The
  // score scrolls sideways — one grand staff per take, as the
  // player asked — so a dense beat simply takes the width its
  // contents need instead of crowding them.
  const MAX_BEAT_WIDTH = 16;
  const eventsAt = new Map<number, LayoutEvent[]>();
  for (const event of events) {
    const list = eventsAt.get(event.beatPos);
    if (list) list.push(event);
    else eventsAt.set(event.beatPos, [event]);
  }
  interface BeatSlice {
    start: number;
    end: number;
    columns: number[]; // anchor beat positions, start..end inclusive
    segmentMins: number[]; // minimum units between successive columns
    required: number; // sum of segmentMins
    width: number; // required, floored and capped (set per bar below)
  }
  const slicesOf = (bar: Bar): BeatSlice[] => {
    const slices: BeatSlice[] = [];
    // Nominal cumulative units of each column in this bar, from
    // the segment minima as they are figured. A spacing need
    // measured from an earlier column (an accidental's room from
    // the previous notehead, ink extents across a held value)
    // is charged only the part not already granted by the
    // segments in between, instead of landing in full on the
    // last segment before the column it belongs to.
    const columnUnits = new Map<number, number>([[bar.start, 0]]);
    let cumulative = 0;
    for (let start = bar.start; start < bar.end - 1e-6; start += 1) {
      const end = Math.min(bar.end, start + 1);
      const inner = [
        ...new Set(
          events
            .filter((event) => event.beatPos > start + 1e-6 && event.beatPos < end - 1e-6)
            .map((event) => event.beatPos),
        ),
      ].sort((a, b) => a - b);
      const columns = [start, ...inner, end];
      const segmentMins: number[] = [];
      for (let i = 0; i < columns.length - 1; i++) {
        const from = columns[i] ?? start;
        const to = columns[i + 1] ?? end;
        const prevEvents = eventsAt.get(from) ?? [];
        const nextEvents = eventsAt.get(to) ?? [];
        // A beat with nothing starting in it is the continuation
        // of a longer value: it takes its per-beat share of that
        // value's compressed width (the second beat of a half
        // note asks for 0.585 units, not a quarter's 0.78), so
        // the value's beats add up to its engraving-ratio width.
        // A whole-bar rest's continuation asks only for the
        // compact rest width.
        const coveringEvents =
          prevEvents.length === 0
            ? events.filter(
                (event) =>
                  event.beatPos < from - 1e-6 &&
                  event.beatPos + event.durBeats > from + 1e-6,
              )
            : [];
        const coveringShare =
          coveringEvents.length > 0 && to - from >= 1 - 1e-6
            ? Math.max(
                ...coveringEvents.map((event) =>
                  event.wholeBar
                    ? 0.34
                    : idealSpacingUnits(event.durBeats) / event.durBeats,
                ),
              )
            : null;
        let spacing =
          coveringShare ??
          (prevEvents.length === 0 && nextEvents.length === 0
            ? 0.34
            : baseSpacing(to - from, prevEvents[0] ?? null));
        const isQuarterRest = (event: LayoutEvent) =>
          event.kind === "rest" && event.durBeats >= 1 && event.durBeats < 2;
        if (
          prevEvents.some(isQuarterRest) ||
          nextEvents.some(isQuarterRest)
        ) {
          // Same quarter-rest room as spacingNeeded: the sign must
          // not crowd the previous note's stem.
          spacing += 0.06;
        } else if (
          prevEvents.some((event) => event.kind === "rest") ||
          nextEvents.some((event) => event.kind === "rest") ||
          coveringEvents.some((event) => event.kind === "rest")
        ) {
          spacing -= 0.06;
        }
        // Optical spacing inside the beat: in a
        // dotted-quarter + eighth + quarter figure, the eighth is
        // not placed at the exact midpoint of its beat. It sits a
        // little earlier, so the dotted value does not sprawl and
        // the eighth has breathing room before the quarter. The
        // two segment minima still sum to the same beat width.
        const nextStaffs = new Set(nextEvents.map((event) => event.staff));
        const dottedCovering = events.some(
          (event) =>
            nextStaffs.has(event.staff) &&
            isDotted(event) &&
            event.beatPos < from - 1e-6 &&
            event.beatPos + event.durBeats > from + 1e-6,
        );
        if (dottedCovering && to < end - 1e-6) spacing -= 0.12;
        if (
          prevEvents.some((event) => event.durBeats === 0.5) &&
          Math.abs(to - from - 0.5) < 1e-6 &&
          to >= end - 1e-6
        ) {
          spacing += 0.12;
        }
        // A dense chord (four or more heads in one staff) needs
        // air on both sides: its displaced heads and staggered
        // signs reach sideways, and at ordinary spacing they
        // merged with the neighbouring column (pianist review,
        // 2026-12-13).
        // Air grows with chord size: every head past the second
        // in either staff adds room on that side, so the denser
        // the chord, the wider its bar (pianist review,
        // 2026-12-13: in bars 8-10 of session 14 four- and
        // five-head chords at ordinary spacing could not be
        // told apart from their neighbours).
        const denseExtra = (columnEvents: LayoutEvent[]) =>
          (["treble", "bass"] as const).reduce((sum, staff) => {
            const heads = columnEvents.filter(
              (event) => event.staff === staff && event.kind === "note",
            ).length;
            return sum + Math.max(0, heads - 2) * 0.16;
          }, 0);
        spacing += denseExtra(prevEvents) + denseExtra(nextEvents);
        for (const prev of prevEvents) {
          if (isDotted(prev) && to - from <= 0.75 + 1e-6) {
            spacing = Math.max(spacing, 1.12);
          }
          if (prev.tieToNext) spacing = Math.max(spacing, 0.94);
          for (const next of nextEvents) {
            if (next.staff === prev.staff) {
              spacing = Math.max(spacing, spacingNeeded(prev, next));
            }
          }
        }
        // A sign before the next column needs its room even when
        // the previous column holds only the other staff. The
        // need is measured from the previous notehead in that
        // staff; when that head is beats earlier (a held value),
        // the segments since then have already granted part of
        // it, and only the remainder lands on this segment.
        if (
          nextEvents.some(
            (event) =>
              event.kind === "note" && accidentalAt.has(`${event.staff}@${event.beatPos}`),
          )
        ) {
          const need = accidentalNeeds.get(to);
          let units = need?.units ?? 0.95;
          if (
            need?.sinceBeat != null &&
            need.sinceBeat >= bar.start - 1e-6 &&
            need.sinceBeat < from - 1e-6
          ) {
            units -=
              (columnUnits.get(from) ?? cumulative) -
              (columnUnits.get(need.sinceBeat) ?? 0);
          }
          spacing = Math.max(spacing, units);
        }
        // Ink extents: the distance from the previous column's
        // ink to the next column's ink — displaced heads, ledger
        // lines, dots, flags and the dedicated accidental
        // columns included (noteColumnGeometry) — must hold the
        // previous rightward extent, clear air, and the next
        // leftward extent. This is the floor that keeps dense
        // columns from merging however the other spacing rules
        // above figured it; plain columns keep their compact
        // spacing (a head, a hair of air, a head), while any
        // column whose ink reaches past a plain head gets a full
        // breath of air. It is charged only when the next column
        // actually has ink: a dotted half note's dot may hang
        // over the empty beat that follows it, and charging the
        // dot's extent to that beat would undo the value's
        // compressed width. When the previous ink is beats
        // earlier (a held value), only the part of the distance
        // not already granted lands on this segment.
        const nextExtent = columnExtents.get(to);
        if (nextExtent) {
          const prevColumnBeat =
            prevEvents.length > 0
              ? from
              : events.reduce<number | null>(
                  (latest, event) =>
                    event.beatPos < from - 1e-6 &&
                    (latest == null || event.beatPos > latest)
                      ? event.beatPos
                      : latest,
                  null,
                );
          const prevExtent =
            prevColumnBeat != null ? columnExtents.get(prevColumnBeat) : undefined;
          if (prevExtent && prevColumnBeat != null) {
            const right = prevExtent.right;
            const left = nextExtent.left;
            const air = Math.max(right, left) > 0.8 ? 0.56 : 0.3;
            const granted =
              prevColumnBeat >= bar.start - 1e-6
                ? (columnUnits.get(from) ?? cumulative) -
                  (columnUnits.get(prevColumnBeat) ?? 0)
                : 0;
            spacing = Math.max(
              spacing,
              (right + air + left) / SPACES_PER_UNIT - granted,
            );
          }
        }
        const segmentMin = Math.max(
          prevEvents.some((event) => event.wholeBar) ||
            coveringEvents.some((event) => event.wholeBar)
            ? 0.3
            : 0.42,
          spacing,
        );
        segmentMins.push(segmentMin);
        cumulative += segmentMin;
        columnUnits.set(to, cumulative);
      }
      slices.push({
        start,
        end,
        columns,
        segmentMins,
        required: segmentMins.reduce((sum, value) => sum + value, 0),
        width: 0,
      });
    }
    return slices;
  };
  for (const bar of bars) {
    const hasNotes = quantized.notes.some((note) => barIndexOf(note.beatPos) === bar.index);
    // Floors per beat: a played bar of nothing but the longest
    // values still reads as a bar (a whole note's beats share
    // its 2.25-quarter width, about 0.44 a beat); a bar of
    // nothing but rests is compact, its whole-bar rest centered
    // in a narrow bar.
    const floorPerBeat = hasNotes ? 0.44 : 0.34;
    const slices = slicesOf(bar);
    for (const slice of slices) {
      const sliceBeats = Math.max(0.25, slice.end - slice.start);
      slice.width = Math.min(
        MAX_BEAT_WIDTH * sliceBeats,
        Math.max(slice.required, floorPerBeat * sliceBeats),
      );
    }
    // Minimum bar width (pianist review, 2026-12-13): a bar of
    // nothing but long values and rests — the demo's bars 3-5 —
    // came out so compressed beside the quarter-note bars that
    // its rests and half notes crowded the barlines, even though
    // each value had its engraving-ratio width. A played bar
    // therefore takes at least 0.6 units a beat (2.4 in 4/4,
    // against a quarter bar's ~3.2), the extra spread over its
    // beats in proportion; a rest-only bar (the demo's bars
    // 4-5, rests in both staves) stays a little narrower at
    // 0.56 a beat, but no longer collapses to its rests' raw
    // ratio width. The ratio still governs every bar wider
    // than the minimum. A bar holding a whole-bar rest takes
    // the played-bar minimum, 0.6 a beat (pianist review,
    // 2026-12-13, mandatory fixes: an empty bar's width in
    // proportion) — wide enough that its centered rest does
    // not crowd the barlines, never wider than a sparse
    // played bar. The final bar takes no
    // extra width: at 0.72 a beat plus its trailing padding
    // its right side stood empty (pianist review,
    // 2026-12-13), so it uses the played-bar minimum and the
    // contents fill it.
    const hasWholeBarRest = quantized.rests.some(
      (rest) => rest.wholeBar && barIndexOf(rest.beatPos) === bar.index,
    );
    const minPerBeat = hasWholeBarRest || hasNotes ? 0.6 : 0.56;
    const minBarWidth = minPerBeat * (bar.end - bar.start);
    const slicesWidth = slices.reduce((sum, slice) => sum + slice.width, 0);
    if (slicesWidth > 1e-6 && slicesWidth < minBarWidth) {
      const stretch = minBarWidth / slicesWidth;
      for (const slice of slices) slice.width *= stretch;
    }
    bar.width = slices.reduce((sum, slice) => sum + slice.width, 0);
    bar.beatWidth = bar.width / Math.max(0.25, bar.end - bar.start);
    // Column anchors: each beat boundary at the sum of the
    // widths of the beats before it, and inside each beat the
    // columns at their minimum spacings with the beat's slack
    // (from the floor) spread in proportion to the gaps, so a
    // subdivision sits at its proportional place whenever the
    // beat is wider than its contents require. A beat narrower
    // than its contents (the cap) squeezes its segments evenly.
    const anchors: { beat: number; units: number }[] = [];
    let units = 0;
    for (const slice of slices) {
      const sliceBeats = slice.end - slice.start;
      const sliceWidth = slice.width;
      const slack = sliceWidth - slice.required;
      slice.columns.forEach((column, i) => {
        if (i === 0) {
          if (anchors.length === 0) anchors.push({ beat: column, units });
          return;
        }
        const min = slice.segmentMins[i - 1] ?? 0.42;
        const gap = column - (slice.columns[i - 1] ?? slice.start);
        const width =
          slack >= 0
            ? min + slack * (sliceBeats > 1e-6 ? gap / sliceBeats : 0)
            : slice.required > 1e-6
              ? min * (sliceWidth / slice.required)
              : min;
        units += width;
        anchors.push({ beat: column, units });
      });
    }
    if (anchors.length === 0) {
      anchors.push({ beat: bar.start, units: 0 }, { beat: bar.end, units: bar.width });
    }
    bar.anchors = anchors;
  }
  const offsetInBar = (bar: Bar, beatPos: number): number => {
    const anchors = bar.anchors;
    const first = anchors[0];
    const last = anchors[anchors.length - 1];
    if (!first || !last) return (beatPos - bar.start) * bar.beatWidth;
    if (beatPos <= first.beat) return first.units;
    if (beatPos >= last.beat) return last.units;
    for (let i = 1; i < anchors.length; i++) {
      const prev = anchors[i - 1];
      const next = anchors[i];
      if (!prev || !next || beatPos > next.beat) continue;
      const span = next.beat - prev.beat;
      const t = span > 1e-6 ? (beatPos - prev.beat) / span : 0;
      return prev.units + (next.units - prev.units) * t;
    }
    return last.units;
  };

  // Trailing padding after each bar: enough that the bar's last
  // events clear the barline (which sits a fixed inset before the
  // next bar's first beat — further left when that beat opens
  // with an accidental, so its sign clears the line), and that
  // any cross-bar spacing above is honoured.
  for (const bar of bars) {
    const nextOpensWithAccidental =
      bar.end < quantized.endBeat - 1e-6 && accidentalNeeds.has(bar.end);
    // The barline sits left of every staggered sign column, so
    // its inset grows with the column count (the sign columns'
    // full left extent plus air, one column width more for each
    // extra column).
    const barlineInsetUnits = nextOpensWithAccidental
      ? (accidentalNeeds.get(bar.end)?.insetSpaces ?? 2.35) / SPACES_PER_UNIT
      : 0.46;
    const isFinalBar = bar.end >= quantized.endBeat - 1e-6;
    let trail = 0;
    for (const [beatPos, extent] of columnExtents) {
      if (barIndexOf(beatPos) !== bar.index) continue;
      if (
        events.some(
          (event) =>
            Math.abs(event.beatPos - beatPos) <= 1e-6 &&
            (event.wholeBar || event.durBeats >= 4),
        )
      ) {
        continue;
      }
      // The column's full rightward ink (displaced head, dot,
      // flag, ledger line) must clear the barline with air —
      // a little more before the final barline, but not so
      // much that the final bar's right side stands empty.
      const rightUnits = extent.right / SPACES_PER_UNIT;
      const unitsToEnd = offsetInBar(bar, bar.end) - offsetInBar(bar, beatPos);
      trail = Math.max(
        trail,
        rightUnits + (isFinalBar ? 0.2 : 0.12) + barlineInsetUnits - unitsToEnd,
      );
    }
    for (const need of crossBarNeeds) {
      if (need.barIndex !== bar.index) continue;
      trail = Math.max(
        trail,
        need.spacing - (offsetInBar(bar, bar.end) - offsetInBar(bar, need.fromBeat)),
      );
    }
    // Room behind a long value that ends the bar (pianist
    // review, 2026-12-13): the demo's bar-2 and bar-8 half
    // notes and bar-9's last rest sat close enough to the
    // barline to read shorter than their value — the barline
    // inset eats into the value's compressed width, leaving a
    // half note barely a quarter's room behind its head. A
    // half-or-longer note or rest ending the bar keeps at
    // least 72% of its engraving-ratio width between its head
    // and the barline; the padding after the bar grows to
    // grant it, so no beat position inside the bar moves. The
    // final bar follows the same rule — granting its last
    // value the full ratio width plus air left a wide empty
    // stretch before the final barline (pianist review,
    // 2026-12-13).
    for (const event of events) {
      if (event.wholeBar || event.durBeats < 2) continue;
      if (barIndexOf(event.beatPos) !== bar.index) continue;
      if (event.beatPos + event.durBeats < bar.end - 1e-6) continue;
      const headToBarline =
        offsetInBar(bar, bar.end) - offsetInBar(bar, event.beatPos) - barlineInsetUnits;
      trail = Math.max(
        trail,
        idealSpacingUnits(event.durBeats) - headToBarline,
      );
    }
    // The final bar carries a small minimum of trailing room,
    // whatever its last value, so the final barline does not
    // crowd the last note — and no more than that.
    if (isFinalBar) trail = Math.max(trail, 0.16);
    bar.trailPad = Math.max(0, trail);
  }

  let totalUnits = 0;
  for (const bar of bars) {
    bar.unitsStart = totalUnits;
    totalUnits += bar.width + bar.trailPad;
  }
  const unitsAt = (beatPos: number): number => {
    if (beatPos <= 0) return 0;
    if (beatPos >= quantized.endBeat) return totalUnits;
    const bar =
      bars.find((candidate) => beatPos >= candidate.start - 1e-6 && beatPos < candidate.end - 1e-6) ??
      bars[bars.length - 1];
    if (!bar) return totalUnits;
    return bar.unitsStart + offsetInBar(bar, beatPos);
  };
  return { totalUnits, unitsAt };
}

// Spelling: a detected pitch is only a MIDI number, so a black key
// could be written as a sharp or a flat. Choose the letter the way
// notation does — stepwise letter progression, no letter repeated
// for a different pitch next to itself (B♭–A, not A♯–A; F♯–G, not
// G♭–G), chromatic semitones leaning toward their resolution, and
// the same spelling reused inside a bar. Then accidentals follow
// measure memory per letter: a sign is written only where the
// letter's alteration changes within the bar (♯, ♭, or a natural
// cancelling either), and a tied note never repeats its sign.
// Without an estimated meter there are no bars to remember within,
// so every altered note carries its sign. Keyed by index into
// quantized.notes.
type AccidentalKind = "sharp" | "flat" | "natural";
interface SpelledNote {
  step: number; // diatonic step of the letter, as written
  alteration: -1 | 0 | 1;
  kind: AccidentalKind | null;
}
const SHARP_CLASSES = new Set([1, 3, 6, 8, 10]);
function spellNotes(quantized: QuantizedOverlay): Map<number, SpelledNote> {
  const spelled = new Map<number, SpelledNote>();
  const barIndexOf = (beatPos: number) =>
    quantized.beatsPerBar != null
      ? Math.floor((beatPos - quantized.firstDownbeatBeat) / quantized.beatsPerBar)
      : null;
  for (const staff of ["treble", "bass"] as const) {
    const voice = quantized.notes
      .map((note, index) => ({ note, index }))
      .filter(({ note }) => note.staff === staff);
    // Alteration currently in force per letter step, this bar.
    const memory = new Map<number, -1 | 0 | 1>();
    let memoryBar: number | null = null;
    let prev: { midi: number; step: number } | null = null;
    // Last spelling per pitch, so a tied chord tone keeps the
    // spelling its own first piece was given.
    const spellingByMidi = new Map<number, { step: number; alteration: -1 | 0 | 1 }>();
    voice.forEach(({ note, index }) => {
      const bar = barIndexOf(note.beatPos);
      if (bar !== memoryBar) {
        memory.clear();
        memoryBar = bar;
      }
      const pitchClass = ((note.midi % 12) + 12) % 12;
      const sharpStep = Math.round(diatonicStep(note.midi));
      let step: number;
      let alteration: -1 | 0 | 1;
      if (!SHARP_CLASSES.has(pitchClass)) {
        step = sharpStep;
        alteration = 0;
      } else if (note.tieFromPrev && spellingByMidi.has(note.midi)) {
        const tied = spellingByMidi.get(note.midi) as { step: number; alteration: -1 | 0 | 1 };
        step = tied.step;
        alteration = tied.alteration;
      } else {
        // Melodic context is the next different beat, not the
        // next chord tone sharing this one.
        const next =
          voice.find((entry) => entry.note.beatPos > note.beatPos + 1e-6)?.note ?? null;
        const score = (candidateStep: number, candidateAlt: -1 | 1): number => {
          let value = 0;
          if (prev && prev.step === candidateStep && prev.midi !== note.midi) value += 3;
          if (next && !SHARP_CLASSES.has(((next.midi % 12) + 12) % 12)) {
            if (Math.round(diatonicStep(next.midi)) === candidateStep && next.midi !== note.midi) {
              value += 3;
            }
          }
          // A chromatic semitone resolving up is a sharp, down a flat.
          if (next && next.midi === note.midi + 1 && candidateAlt === -1) value += 2;
          if (next && next.midi === note.midi - 1 && candidateAlt === 1) value += 2;
          if (memory.get(candidateStep) === candidateAlt) value -= 2;
          return value;
        };
        if (score(sharpStep + 1, -1) < score(sharpStep, 1)) {
          step = sharpStep + 1;
          alteration = -1;
        } else {
          step = sharpStep;
          alteration = 1;
        }
      }
      const inForce = bar == null ? 0 : (memory.get(step) ?? 0);
      const kind: AccidentalKind | null =
        note.tieFromPrev || alteration === inForce
          ? null
          : alteration === 1
            ? "sharp"
            : alteration === -1
              ? "flat"
              : "natural";
      memory.set(step, alteration);
      spelled.set(index, { step, alteration, kind });
      spellingByMidi.set(note.midi, { step, alteration });
      // Chord tones share one melodic position: the context for
      // the next beat is the chord's top note, and a tied chord
      // tone still finds its own spelling above.
      const nextEntry = voice.find((entry) => entry.note.beatPos > note.beatPos + 1e-6);
      if (!nextEntry || nextEntry.note.beatPos > note.beatPos + 1e-6) {
        const chordTop = voice
          .filter((entry) => Math.abs(entry.note.beatPos - note.beatPos) <= 1e-6)
          .reduce((top, entry) => (entry.note.midi > top.note.midi ? entry : top), { note, index });
        if (chordTop.note.midi === note.midi) prev = { midi: note.midi, step };
      }
    });
  }
  return spelled;
}

// Noto Music, loaded from Google Fonts in index.html, is what the
// Unicode musical symbols are drawn with. Before trusting it, check
// the treble clef character actually renders as itself and not as a
// tofu box (compared against an unassigned code point, which is
// tofu by definition): if the font did not load and no system font
// has the glyphs, the score falls back to the embedded outlines in
// glyphs.ts, which are the same shapes.
const MUSIC_FONT_STACK = '"Noto Music", "Noto Sans Symbols2", serif';
let musicFontPromise: Promise<boolean> | null = null;
function loadMusicFont(): Promise<boolean> {
  if (!musicFontPromise) {
    musicFontPromise = (async () => {
      try {
        await document.fonts.load(
          '120px "Noto Music"',
          "\u{1D11E}\u{1D122}\u{1D114}\u{1D158}\u{1D157}\u{1D15D}\u{1D15F}" +
            "\u{1D13B}\u{1D13C}\u{1D13D}\u{1D13E}\u{1D100}\u{1D102}\u266F\u266D\u266E0123456789",
        );
      } catch {
        // Fall through to the render check: a system font may still
        // carry the glyphs even when Google Fonts is unreachable.
      }
      try {
        const probe = document.createElement("canvas");
        probe.width = 200;
        probe.height = 200;
        const g = probe.getContext("2d", { willReadFrequently: true });
        if (!g) return false;
        const render = (char: string) => {
          g.clearRect(0, 0, 200, 200);
          g.font = `120px ${MUSIC_FONT_STACK}`;
          g.fillStyle = "#000";
          g.fillText(char, 10, 150);
          const data = g.getImageData(0, 0, 200, 200).data;
          let ink = 0;
          let hash = 0;
          for (let i = 3; i < data.length; i += 4) {
            const a = data[i] ?? 0;
            if (a > 0) ink += 1;
            hash = (hash * 31 + a) | 0;
          }
          return { ink, hash };
        };
        const clef = render("\u{1D11E}");
        const tofu = render("\u{10FFFF}");
        return clef.ink > 0 && clef.hash !== tofu.hash;
      } catch {
        return false;
      }
    })();
  }
  return musicFontPromise;
}

const glyphPathCache = new Map<string, Path2D>();
function glyphPath(glyph: MusicGlyph): Path2D {
  let path = glyphPathCache.get(glyph.path);
  if (!path) {
    path = new Path2D(glyph.path);
    glyphPathCache.set(glyph.path, path);
  }
  return path;
}

// Minimum center-to-center distance from the previous column to
// each accidental-bearing column, in layout units, figured from
// the columns' real ink extents (noteColumnGeometry): the
// previous column's rightward ink, clear air, and this column's
// dedicated accidental columns — staggered signs standing left
// of the chord's leftmost head near them, never biting into the
// chord. One unit is at least SPACES_PER_UNIT staff spaces at
// every size, so the reserve holds as drawn. A sign opening a
// bar must additionally hold the barline, which sits left of
// every sign column with clear air on both sides, so its
// minimum is larger — without that, the sign sits on the
// barline, and a dotted note before the barline crowds it from
// the other side. `insetSpaces` is that barline distance from
// the notehead center, in staff spaces.
export function accidentalNeeds(
  quantized: QuantizedOverlay,
): Map<number, { units: number; sinceBeat: number | null; columns: number; insetSpaces: number }> {
  const needs = new Map<number, { units: number; sinceBeat: number | null; columns: number; insetSpaces: number }>();
  const spelledAll = spellNotes(quantized);
  const stemDirections = columnStemDirections(quantized, spelledAll);
  const geometryOf = (staff: StaffKind, beatPos: number): ColumnGeometry => {
    const notes = quantized.notes
      .map((note, index) => ({ note, spelled: spelledAll.get(index) }))
      .filter(
        ({ note }) =>
          note.staff === staff && Math.abs(note.beatPos - beatPos) <= 1e-6,
      )
      .map(({ note, spelled }) => ({
        step: spelled?.step ?? Math.round(diatonicStep(note.midi)),
        kind: spelled?.kind ?? null,
        durBeats: note.durBeats,
      }));
    const direction = stemDirections.get(`${staff}@${beatPos}`);
    return noteColumnGeometry(
      notes,
      staff,
      direction?.stemDown ?? false,
      direction?.beamed ?? false,
    );
  };
  // One entry per signed chord column, not per signed note: the
  // geometry already holds every staggered sign column.
  const signedColumns = new Set<string>();
  spelledAll.forEach((spelled, index) => {
    if (!spelled.kind) return;
    const note = quantized.notes[index];
    if (!note) return;
    const key = `${note.staff}@${note.beatPos}`;
    if (signedColumns.has(key)) return;
    signedColumns.add(key);
    const beatPos = note.beatPos;
    const geometry = geometryOf(note.staff, beatPos);
    // The previous column in the same staff, whose ink (head,
    // dot, displaced head, flag, ledger line) the sign must
    // clear.
    let prev: NotationNote | null = null;
    for (const other of quantized.notes) {
      if (other.staff !== note.staff || other.beatPos >= beatPos - 1e-6) continue;
      if (!prev || other.beatPos > prev.beatPos) prev = other;
    }
    const prevRight = prev
      ? geometryOf(prev.staff, prev.beatPos).rightSpaces
      : HEAD_HALF_SPACES;
    const rel = (beatPos - quantized.firstDownbeatBeat) / quantized.layoutBeatsPerBar;
    const opensBar = beatPos > 1e-6 && Math.abs(rel - Math.round(rel)) < 1e-6;
    const insetSpaces = geometry.signLeftSpaces + 0.38;
    const spaces = opensBar
      ? prevRight + 0.35 + insetSpaces
      : prevRight + 0.42 + geometry.signLeftSpaces;
    const units = spaces / SPACES_PER_UNIT;
    const existing = needs.get(beatPos);
    if (!existing || units > existing.units) {
      needs.set(beatPos, {
        units,
        sinceBeat: prev?.beatPos ?? null,
        columns: Math.max(geometry.signColumns, existing?.columns ?? 0),
        insetSpaces: Math.max(insetSpaces, existing?.insetSpaces ?? 0),
      });
    } else {
      if (geometry.signColumns > existing.columns) {
        existing.columns = geometry.signColumns;
      }
      if (insetSpaces > existing.insetSpaces) existing.insetSpaces = insetSpaces;
    }
  });
  return needs;
}


// The words under a feedback score: a one-or-two-line summary
// that is always visible, and the longer reading notes folded
// behind it. On a phone the full explanation used to run to
// seven lines under every score (user, 2026-12-13, on a real
// phone: too long) and pushed the coaching words off screen;
// the summary carries what changes how the score is read
// (estimated tempo and meter, sideways scrolling), the detail
// keeps the rest one tap away.
export interface ScoreCaption {
  summary: string;
  detail?: string;
}

// Scale that shrinks a whole score (both axes, so noteheads
// shrink with the spacing) to fit the viewport width with no
// sideways scroll. Used for the two-bar imagined-phrase staff:
// at the standard feedback scale its second bar ran past a
// phone's width and the final whole note was cut at the edge,
// reading as off-center (user, 2026-12-17). Never enlarges.
export function fitToWidthScale(scoreW: number, viewportW: number): number {
  if (scoreW <= 0 || viewportW <= 0) return 1;
  return Math.min(1, (viewportW - 4) / scoreW);
}

// Staff separation for the written score, in diatonic steps:
// 5 steps = 2.5 staff spaces of extra air around middle C, so
// the treble/bass staves read as a printed grand staff instead
// of one continuous pitch axis. The practice flow keeps 0.
export const SCORE_STAFF_GAP_STEPS = 5;

// Imagined-phrase systems: deliberately smaller than the
// result score. At 208px per system a two-bar phrase towered
// over the feedback card with huge noteheads (user phone
// screenshot, 2026-12-17: 段組みにはできたが小さくなって
// いない), and one bar per 段 for an ordinary two-bar phrase
// was its own excess (same day: たった2小節で2段になるのは
// どうかな…). Now the wrapping is density-adaptive
// (phraseSystemRanges in notation.ts): an ordinary two-bar
// phrase is ONE 144px system, and only a dense phrase wraps
// onto further 段 at the same height. 144px (pianist review:
// ~136px is the readable floor, practice-while-playing must
// not be smaller than the presentation) keeps the staff
// space readable; scoreScale < 1 likewise keeps dense bars
// from forcing a deeper fitToWidth shrink.
export const PHRASE_SYSTEM_HEIGHT_PX = 144;
export const PHRASE_PRACTICE_SYSTEM_HEIGHT_PX = 144;
export const PHRASE_SCORE_SCALE = 0.85;

export function GrandStaff({
  staffGapSteps = 0,
  singleStaff,
  live,
  active,
  compact,
  fitToWidth = false,
  scoreScale = 1,
  compactHeightPx,
  quantized,
  caption,
  noteLabel,
  placeholder,
  children,
}: {
  // Extra separation between the staves, in diatonic steps beyond
  // the minimum. 0 keeps one continuous diatonic axis.
  staffGapSteps?: number;
  // One staff only (a vocal melody, say): draw just this staff's
  // lines and clef — no second staff, no brace — and let notes
  // outside it take ledger lines. Callers put every note/rest on
  // this staff. Unset keeps the grand staff exactly as before.
  singleStaff?: StaffKind;
  live: LiveState | null;
  active: boolean;
  // Feedback (振り返り): one grand staff per take, scrolling
  // sideways (user correction, 2026-12-13: 「一つ一つは横に
  // スクロールするだけでいい」 — no wrapping into systems).
  // On the practice screen the staff stays modest so the
  // coaching words and the pitch bar lead.
  compact: boolean;
  // Shrink the whole staff to the container width instead of
  // scrolling sideways (the imagined-phrase staff: two bars
  // must be readable at a glance, final barline and all).
  fitToWidth?: boolean;
  // Multiplier on the horizontal engraving scale. The phrase
  // systems use PHRASE_SCORE_SCALE (<1) so the phrase stays
  // compact; justification still spreads a sparse system to
  // the card's right edge. The result score uses 1 (its
  // shrink lives in scorePxPerUnit).
  scoreScale?: number;
  // Fixed compact-card height. Phrase systems are shorter
  // than the result card so a wrapped dense phrase still
  // fits the practice screen.
  compactHeightPx?: number;
  quantized: QuantizedOverlay | null;
  caption: ScoreCaption | null;
  noteLabel: string | null;
  placeholder: string | null;
  children?: ReactNode;
}) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  // Callback ref: the measured element changes when the practice
  // flow becomes the feedback score (and vice versa), and the
  // scale width must follow the new element.
  const [outerEl, setOuterEl] = useState<HTMLDivElement | null>(null);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const [viewportW, setViewportW] = useState(0);
  const [viewportH, setViewportH] = useState(0);
  // True once Noto Music is confirmed to render the musical symbols
  // (not tofu); until then, and if it never does, the same glyphs
  // are filled from their embedded outlines.
  const [musicFontReady, setMusicFontReady] = useState(false);
  useEffect(() => {
    let alive = true;
    void loadMusicFont().then((ready) => {
      if (alive && ready) setMusicFontReady(true);
    });
    return () => {
      alive = false;
    };
  }, []);

  // Time span the feedback staff must cover (raw history and/or the
  // quantized notes, whichever reaches further).
  const historyPoints = live?.history ?? [];
  const spanMin = Math.min(
    historyPoints[0]?.t ?? Number.POSITIVE_INFINITY,
    quantized?.notes[0]?.start ?? Number.POSITIVE_INFINITY,
  );
  const spanMax = Math.max(
    historyPoints[historyPoints.length - 1]?.t ?? Number.NEGATIVE_INFINITY,
    quantized ? quantized.origin + quantized.endBeat * quantized.beatSec : Number.NEGATIVE_INFINITY,
  );
  const contentSpanSec =
    Number.isFinite(spanMin) && Number.isFinite(spanMax)
      ? Math.max(FEEDBACK_WINDOW_SEC, spanMax - spanMin + 1)
      : FEEDBACK_WINDOW_SEC;
  // The written score is spaced like an ordinary score, not
  // stretched to the time it took and not proportional to
  // duration either: each value's initial width follows the
  // engraving spacing ratio (a half note 1.5× a quarter, see
  // idealSpacingUnits in notation.ts) on the shared beat grid,
  // widened only where a beat's ink needs more room, drawn at
  // the standard scale where about three and a half
  // quarter-note-only 4/4 bars fit a portrait phone's width
  // past the clefs (see
  // scorePxPerUnit in notation.ts), scrolling sideways as one
  // grand staff per take.
  const basePxPerUnit = scorePxPerUnit(viewportW);
  // Cropped vertical span from the take's notes (the trace
  // follows them), always covering the full grand staff plus
  // room for bar numbers above and the clefs below, so the
  // notation gets the height instead of empty card.
  const stepRange = useMemo(() => {
    if (!compact || !quantized) return null;
    // A single staff frames its own five lines (plus wherever the
    // notes reach on ledger lines), not the grand staff's span.
    let minStep = singleStaff === "treble" ? 30 : 18;
    let maxStep = singleStaff === "bass" ? 26 : 38;
    for (const note of quantized.notes) {
      const step = Math.round(diatonicStep(note.midi));
      minStep = Math.min(minStep, step);
      maxStep = Math.max(maxStep, step);
    }
    return {
      // Footroom below the lowest head: its accidental reaches
      // ~2.6 steps below the head center and the pale trace
      // band ~0.7, so 6 steps keeps both, the ledger lines,
      // and a white head's full rim well clear of the card's
      // bottom edge — a low left-hand note must never read as
      // cut off (pianist review, 2026-12-13). The 10.8 ceiling
      // keeps that margin even when nothing is low, so the
      // bass staff never sits on the card edge.
      low: singleStaff
        ? Math.max(STEP_LOW, minStep - 6.0)
        : Math.max(STEP_LOW, Math.min(14.6, minStep - 6.0)),
      // Headroom for the fixed top lane (bar numbers + tempo),
      // kept tight so the numbers sit close above the staff
      // as printed — about a space above the top line at
      // phone size, not the 2.8 spaces an earlier 44.1 floor
      // left (pianist review, 2026-12-13, mandatory fixes,
      // pixel-measured on the phone screenshots). 3.8 steps
      // above the highest head keeps its accidental ink
      // (~2.6 steps) and tie arc inside the card; stem-up
      // tips (step 41.3 at the outward limit) and the treble
      // clef's top may reach into the lane's height, but
      // horizontally they stand clear of the numbers, which
      // sit at each bar's left end.
      high: singleStaff
        ? Math.min(STEP_HIGH, maxStep + 3.8)
        : Math.max(40.9, maxStep + 3.8),
    };
  }, [compact, quantized, singleStaff]);
  // Horizontal spacing is figured in staff spaces (a notehead
  // is ~1.1 spaces wide), so the unit must keep its proportion
  // to the staff space the height actually produces: on a tall
  // card with a cropped pitch range the staff space grows, and
  // at the width-only scale dense columns merged head-to-head
  // (pianist review, 2026-12-13). One unit stays at least 1.6
  // staff spaces; on a portrait phone that is the standard
  // scale already, so three and a half quarter-note bars
  // still fit there.
  const estimatedStaffSpace =
    compact && quantized && stepRange && viewportH > 0
      ? (2 * (viewportH - 20)) /
        (stepRange.high - stepRange.low + (singleStaff ? 0 : Math.max(0, staffGapSteps)))
      : 0;
  let pxPerUnit =
    Math.max(basePxPerUnit, estimatedStaffSpace * SPACES_PER_UNIT) *
    scoreScale;
  // Canvas width: the clef column as the drawing figures it
  // (brace + clefs + time signature, from the estimated staff
  // space) plus the laid-out score, ending a small, definite
  // margin past the final barline's thick edge — not a fixed
  // reserve, which at the phone scale left a wide blank strip
  // after the last bar (pianist review, 2026-12-13: the
  // margin right of the final barline was out of proportion
  // to the bar it closed). The drawing places the first beat
  // at clefColumn + 16 (plus a first-note accidental's room)
  // and the final barline a 0.85-space inset before the grid
  // end, its thick line reaching about 0.46 spaces right of
  // that; the width below mirrors those figures so about
  // 18px of air remains past the thick line, whatever the
  // scale.
  const spaceForWidth = estimatedStaffSpace || 15;
  const estimatedClefColumn =
    32 +
    spaceForWidth * 3.15 +
    (quantized?.beatsPerBar != null && quantized.showTimeSignature !== false
      ? spaceForWidth *
        timeSigReserveSpaces(
          quantized.timeSigNumerator ?? quantized.beatsPerBar,
        )
      : 0);
  const layoutForWidth = quantized
    ? scoreLayout(quantized, accidentalNeeds(quantized))
    : null;
  const firstBeatX =
    estimatedClefColumn +
    16 +
    (quantized && accidentalNeeds(quantized).has(0)
      ? Math.max(
          0,
          spaceForWidth *
            ((accidentalNeeds(quantized).get(0)?.insetSpaces ?? 2.35) - 0.03) -
            16,
        )
      : 0);
  // Phrase systems justify to the container width (pianist
  // review, 2026-12-17): a sparse system at the plain scale
  // ended mid-card and read as cut off, final barline and
  // all. Widen the spacing (never the noteheads) so the
  // system ends at the right edge, capped so a sparse phrase
  // does not stretch absurdly; a dense system keeps the
  // plain scale and fitToWidth shrinks it whole instead.
  if (fitToWidth && compact && quantized && layoutForWidth && viewportW > 0) {
    const units = layoutForWidth.totalUnits;
    if (units > 0) {
      const desired =
        (viewportW - 4 - firstBeatX +
          spaceForWidth * (0.85 - FINAL_BARLINE_RIGHT_SPACES) -
          18) /
        units;
      pxPerUnit = Math.max(pxPerUnit, Math.min(desired, pxPerUnit * 3));
    }
  }
  const scoreW = quantized
    ? firstBeatX +
      (layoutForWidth?.totalUnits ?? 0) * pxPerUnit -
      spaceForWidth * (0.85 - FINAL_BARLINE_RIGHT_SPACES) +
      18
    : 0;
  const fitScale =
    fitToWidth && compact && quantized
      ? fitToWidthScale(scoreW, viewportW)
      : 1;
  // Scroll-snap points at each barline as actually drawn —
  // an accidental-opening bar's barline sits further left, by
  // its inset (pianist review, 2026-12-13: at the scroll edge
  // a notehead or bar number was cut clean in half and read
  // as broken notation, or as the end of the piece). The
  // container snaps — proximity only, never fighting a
  // deliberate scroll — with scrollPaddingLeft resting the
  // barline SCROLL_SNAP_PADDING_PX inside the left edge, so
  // at rest the bar number just inside it and the heads of
  // the bar it opens are whole and clear of the narrow edge
  // fade (below), which clips the score cleanly where it
  // continues while moving or resting mid-bar.
  const snapXs: number[] = [0];
  if (compact && quantized?.beatsPerBar != null && layoutForWidth) {
    const accNeedsForSnap = accidentalNeeds(quantized);
    for (
      let bar = quantized.firstDownbeatBeat;
      bar < quantized.endBeat - 1e-6;
      bar += quantized.beatsPerBar
    ) {
      if (bar <= 1e-6) continue;
      const insetSpaces =
        accNeedsForSnap.get(bar)?.insetSpaces ?? 0.85;
      snapXs.push(
        Math.max(
          0,
          firstBeatX +
            layoutForWidth.unitsAt(bar) * pxPerUnit -
            spaceForWidth * insetSpaces,
        ),
      );
    }
  }
  const contentW =
    compact && viewportW > 0
      ? Math.min(
          16000,
          quantized
            ? fitScale < 1
              ? viewportW
              : Math.max(viewportW, scoreW)
            : Math.max(
                viewportW,
                Math.ceil(contentSpanSec * (viewportW / FEEDBACK_WINDOW_SEC)),
              ),
        )
      : null;
  // Resting scroll positions at bar boundaries (and at the
  // very end), for the chevron buttons: a tap lands on the
  // next barline, heads and number whole, instead of an
  // arbitrary fraction of a viewport into a bar.
  const snapPositions = snapScrollPositions(
    snapXs,
    SCROLL_SNAP_PADDING_PX,
    contentW != null && viewportW > 0
      ? Math.max(0, contentW - viewportW)
      : 0,
  );

  useEffect(() => {
    if (!outerEl || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => {
      setViewportW(outerEl.clientWidth);
      setViewportH(outerEl.clientHeight);
    });
    observer.observe(outerEl);
    setViewportW(outerEl.clientWidth);
    setViewportH(outerEl.clientHeight);
    return () => observer.disconnect();
  }, [outerEl]);

  useEffect(() => {
    if (compact && scrollRef.current) scrollRef.current.scrollLeft = 0;
  }, [compact]);
  const liveRef = useRef<{ live: LiveState | null; receivedAt: number }>({
    live: null,
    receivedAt: 0,
  });
  const colorsRef = useRef<{
    dim: string;
    text: string;
    accent: string;
    accentSoft: string;
    surface: string;
    low: [number, number, number];
    mid: [number, number, number];
    high: [number, number, number];
  } | null>(null);
  useEffect(() => {
    liveRef.current = { live, receivedAt: performance.now() };
  }, [live]);

  const draw = useCallback(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const clientWidth = canvas.clientWidth;
    const height = canvas.clientHeight;
    if (clientWidth === 0 || height === 0) return;
    // fitToWidth: draw in the score's natural (wider) virtual
    // coordinates and scale both axes down to the container,
    // centered vertically, so the whole phrase — final
    // barline and whole note included — is visible without
    // scrolling. Internal layout keeps using virtual px.
    const width = clientWidth / fitScale;
    const dpr = window.devicePixelRatio || 1;
    if (canvas.width !== Math.round(clientWidth * dpr) || canvas.height !== Math.round(height * dpr)) {
      canvas.width = Math.round(clientWidth * dpr);
      canvas.height = Math.round(height * dpr);
    }
    const g = canvas.getContext("2d");
    if (!g) return;
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, clientWidth, height);
    g.setTransform(
      dpr * fitScale,
      0,
      0,
      dpr * fitScale,
      0,
      (dpr * (height - height * fitScale)) / 2,
    );

    if (!colorsRef.current) {
      const styles = getComputedStyle(document.documentElement);
      const read = (name: string, fallback: string) =>
        styles.getPropertyValue(name).trim() || fallback;
      colorsRef.current = {
        dim: read("--dim", "#888888"),
        text: read("--text", "#222222"),
        accent: read("--accent", "#e8a94e"),
        accentSoft: read("--accent-soft", "#f3dfba"),
        surface: read("--surface", "#ffffff"),
        low: hexToRgb(read("--plum", "#6b5b7a")),
        mid: hexToRgb(read("--accent", "#e8a94e")),
        high: hexToRgb(read("--sage", "#5f7d5a")),
      };
    }
    const colors = colorsRef.current;
    // Paint the whole canvas with the surface color first, so
    // the clef column's repaint (which masks scrolling notes
    // behind the clefs) is the same color as the rest of the
    // staff — no background seam at the clef column edge
    // (user review, 2026-12-15).
    g.fillStyle = colors.surface;
    // In virtual coordinates this also covers the fitToWidth
    // letterbox margins above and below the scaled staff.
    g.fillRect(0, -height, width, height * 3);

    // Draw one Unicode musical symbol with its anchor (glyphs.ts) at
    // (x, y). Scale is in px per font unit (staffSpace / 250 for the
    // natural size: 250 units per staff space). Rendered as text in
    // Noto Music when that font is confirmed working; otherwise the
    // identical glyph outline is filled. The caller sets fillStyle
    // and globalAlpha. flipY mirrors the outline vertically (the
    // stem-down flag); text glyphs are never flipped. forceOutline
    // fills the embedded outline even when the font loaded — used
    // where the exact ink box matters (time-signature digits: the
    // digits Google Fonts serves beside Noto Music are not the
    // music font's own and sit on a different baseline, which put
    // the lower digit below the staff). strokeUnits fattens the
    // glyph by stroking its outline (the brace).
    const drawGlyph = (
      glyph: MusicGlyph,
      x: number,
      y: number,
      scaleX: number,
      scaleY: number = scaleX,
      flipY = false,
      options: { forceOutline?: boolean; strokeUnits?: number } = {},
    ) => {
      g.save();
      g.translate(x, y);
      if (musicFontReady && glyph.char != null && !flipY && !options.forceOutline) {
        g.scale(scaleX, scaleY);
        g.font = `1000px ${MUSIC_FONT_STACK}`;
        g.textAlign = "left";
        g.textBaseline = "alphabetic";
        g.fillText(glyph.char, -glyph.cx, glyph.cy);
        if (options.strokeUnits) {
          g.strokeStyle = g.fillStyle;
          g.lineWidth = options.strokeUnits;
          g.strokeText(glyph.char, -glyph.cx, glyph.cy);
        }
      } else {
        g.scale(scaleX, flipY ? scaleY : -scaleY);
        g.translate(-glyph.cx, -glyph.cy);
        g.fill(glyphPath(glyph));
        if (options.strokeUnits) {
          g.strokeStyle = g.fillStyle;
          g.lineWidth = options.strokeUnits;
          g.stroke(glyphPath(glyph));
        }
      }
      g.restore();
    };

    // Vertical padding on top of the step margins: a thick bar (and
    // its ledger line) on the lowest or highest covered note must
    // stay clear of the frame edge and its rounded corners. The
    // bottom gets extra room for the onset ticks below the plot.
    const hasTempoLane =
      compact && quantized != null && quantized.showTempoMark !== false && !fitToWidth;
    // Extra bottom padding on the feedback score, on top of
    // stepRange's footroom, so a low left-hand head, its
    // accidental and its trace band all end well inside the
    // card instead of grazing its bottom edge (phone review,
    // 2026-12-13).
    const padBottom = compact ? (fitToWidth ? 12 : 28) : 20;
    const gapSteps = singleStaff ? 0 : Math.max(0, staffGapSteps);
    // Solved top padding (see compactScorePadTop): on a
    // short phrase system the fixed 6px left the treble top
    // line inside the bar-number digits; the result card's
    // tempo lane had masked the same arithmetic by shifting
    // staff and numbers down together on a taller card.
    const padTop = compact
      ? compactScorePadTop({
          height,
          padBottom,
          stepLow: stepRange ? stepRange.low : STEP_LOW,
          stepHigh: stepRange ? stepRange.high : STEP_HIGH,
          gapSteps,
          hasTempoLane,
          showBarNumbers: quantized?.beatsPerBar != null,
        })
      : 12;
    // Feedback crops the vertical span to the take's actual range
    // (plus room for bar numbers above and clefs below): the full
    // octave-beyond-the-staff span left half the card empty under
    // the bass staff, area the notation itself should have
    // (pianist review, 2026-12-13). The practice flow keeps the
    // full span, where any pitch may arrive next.
    const stepLowDisplay = compact && stepRange ? stepRange.low : STEP_LOW;
    const stepHighDisplay = compact && stepRange ? stepRange.high : STEP_HIGH;
    const stepPx =
      (height - padTop - padBottom) /
      (stepHighDisplay - stepLowDisplay + gapSteps);
    const staffSpace = stepPx * 2;
    const glyphScale = staffSpace / 250;
    // Brace + barline + clef (about 3.2 staff spaces wide) + a gap,
    // inset from the left edge so the brace is never shaved by the
    // rounded corner of the bar's container.
    const timeSigWidth =
      compact && quantized?.beatsPerBar != null && quantized.showTimeSignature !== false
        ? staffSpace *
          timeSigReserveSpaces(
            quantized.timeSigNumerator ?? quantized.beatsPerBar,
          )
        : 0;
    const clefColumn = Math.round(32 + staffSpace * 3.15 + timeSigWidth);
    // The gap opens around middle C (step 28): treble-side steps
    // shift up by half the gap, bass-side steps down by half, with
    // a one-step ramp between B3 and D4 so the pitch trace crosses
    // the gap continuously and middle C stays midway.
    const gapShift = (step: number) =>
      (gapSteps / 2) * Math.max(-1, Math.min(1, step - 28));
    const yForStep = (step: number) =>
      padTop +
      (stepHighDisplay + gapSteps / 2 - (step + gapShift(step))) * stepPx;
    // Notes beyond the displayed octave-extended range rest inside
    // the frame instead of vanishing off the canvas or being shaved
    // by its edge: the clamp leaves room for the bar's thickness.
    const yFor = (midi: number) =>
      Math.max(11, Math.min(height - 17, yForStep(diatonicStep(midi))));
    const colorFor = (midi: number) => {
      const t = Math.max(0, Math.min(1, (midi - 36) / (84 - 36)));
      return t < 0.5
        ? mixColor(colors.low, colors.mid, t * 2)
        : mixColor(colors.mid, colors.high, (t - 0.5) * 2);
    };

    const { live: current, receivedAt } = liveRef.current;
    const points = current?.history ?? [];
    const lastT = points[points.length - 1]?.t ?? 0;
    // Extrapolate a little between 10Hz updates so the flow is smooth
    // rather than stepping.
    const nowT = active ? lastT + Math.min(0.3, (performance.now() - receivedAt) / 1000) : lastT;
    // Practice: a flowing window ending at the playhead. Feedback
    // (compact): the whole span laid out left-to-right at the same
    // time scale inside a horizontally scrolling box — the canvas is
    // wider than the viewport for long performances, never squeezed.
    const scrollable = compact;
    const drawMinT = Math.min(
      points[0]?.t ?? Number.POSITIVE_INFINITY,
      quantized?.notes[0]?.start ?? Number.POSITIVE_INFINITY,
    );
    const drawMaxT = Math.max(
      lastT,
      quantized
        ? quantized.origin + quantized.endBeat * quantized.beatSec
        : Number.NEGATIVE_INFINITY,
    );
    const drawSpanSec =
      Number.isFinite(drawMinT) && Number.isFinite(drawMaxT)
        ? Math.max(FEEDBACK_WINDOW_SEC, drawMaxT - drawMinT + 1)
        : FEEDBACK_WINDOW_SEC;
    const pxPerSec = scrollable
      ? (width - clefColumn - 30) / drawSpanSec
      : width / BAR_WINDOW_SEC;
    const playheadX = scrollable
      ? clefColumn + 16 + (lastT - (Number.isFinite(drawMinT) ? drawMinT : 0)) * pxPerSec
      : width * 0.82;
    // Score layout (feedback with quantized notes): ONE beat grid
    // shared by both staves (see scoreLayout). xForBeat is the x of
    // a beat position itself — where a note starting there sits, in
    // either staff. A barline falls a fixed inset before its bar's
    // first beat, the way engraving insets it, so neither the first
    // note of a bar nor the last note of the previous one touches
    // it. A rest's center sits on its beat position exactly where
    // a notehead's center would, so a note in one staff and a rest
    // in the other starting on the same beat line up vertically.
    const spelled = quantized ? spellNotes(quantized) : new Map<number, SpelledNote>();
    const accNeeds = quantized ? accidentalNeeds(quantized) : new Map<number, { units: number; sinceBeat: number | null; columns: number; insetSpaces: number }>();
    // A sign on the very first note needs its dedicated room
    // before the notehead, clear of the time signature: the sign
    // columns' full left extent (insetSpaces less the barline
    // air) plus a breath, beyond the usual first-note inset.
    const scoreX0 =
      clefColumn +
      16 +
      (accNeeds.has(0)
        ? Math.max(
            0,
            staffSpace * ((accNeeds.get(0)?.insetSpaces ?? 2.35) - 0.03) - 16,
          )
        : 0);
    const layout = quantized ? scoreLayout(quantized, accNeeds) : null;
    // pxPerUnit is the standard scale from the viewport width
    // (about three and a half quarter-note-only bars across
    // a portrait phone).
    const unitPx = layout ? pxPerUnit : 0;
    const xForBeat = (beatPos: number) =>
      scoreX0 + (layout?.unitsAt(beatPos) ?? beatPos) * unitPx;
    // The raw pitch trace, placed on the written beat grid: each
    // detected note's raw start is anchored to its notehead's beat
    // position (per staff, since the two hands are detected
    // independently), and samples between anchors interpolate.
    // A recorded sound therefore begins under its own notehead
    // and follows the written spacing, instead of sitting at its
    // raw time-proportional place — early or late by the snap,
    // and magnified wherever a bar is wide.
    const warpAnchors: Record<StaffKind, { raw: number; written: number }[]> = {
      treble: [],
      bass: [],
    };
    if (quantized) {
      for (const staff of ["treble", "bass"] as const) {
        const staffNotes = quantized.notes
          .filter((note) => note.staff === staff)
          .sort((a, b) => a.rawBeatPos - b.rawBeatPos);
        for (const note of staffNotes) {
          const last = warpAnchors[staff][warpAnchors[staff].length - 1];
          if (!last || note.rawBeatPos > last.raw + 1e-6) {
            warpAnchors[staff].push({ raw: note.rawBeatPos, written: note.beatPos });
          }
        }
        const lastNote = staffNotes[staffNotes.length - 1];
        const lastAnchor = warpAnchors[staff][warpAnchors[staff].length - 1];
        if (lastNote && lastAnchor) {
          const rawEnd = lastNote.rawBeatPos + lastNote.rawDurBeats;
          if (rawEnd > lastAnchor.raw + 1e-6) {
            warpAnchors[staff].push({
              raw: rawEnd,
              // The trace ends where the detected sound ended, not
              // where its written value or the final barline ends:
              // a quarter written for a shorter ring must not drag
              // the raw trace out to the barline.
              written:
                lastNote.beatPos +
                Math.min(lastNote.durBeats, Math.max(0, lastNote.rawDurBeats)),
            });
          }
        }
      }
    }
    const warpedBeat = (midi: number, t: number): number => {
      if (!quantized) return 0;
      const raw = (t - quantized.origin) / quantized.beatSec;
      const anchors = warpAnchors[midi >= 60 ? "treble" : "bass"];
      const first = anchors[0];
      const last = anchors[anchors.length - 1];
      if (!first || !last) return raw;
      if (raw <= first.raw) return first.written + (raw - first.raw);
      if (raw >= last.raw) return last.written + (raw - last.raw);
      for (let i = 1; i < anchors.length; i++) {
        const prev = anchors[i - 1];
        const next = anchors[i];
        if (!prev || !next || raw > next.raw) continue;
        const span = next.raw - prev.raw;
        const frac = span > 1e-6 ? (raw - prev.raw) / span : 0;
        return prev.written + (next.written - prev.written) * frac;
      }
      return raw;
    };
    const barlineInset = staffSpace * 0.85;
    // A bar opening with an accidental: the barline sits far enough
    // left of the notehead that the sign clears it with air to
    // spare (the layout reserved the matching room before it).
    const barlineInsetFor = (beatPos: number) =>
      accNeeds.has(beatPos)
        ? staffSpace * (accNeeds.get(beatPos)?.insetSpaces ?? 2.2)
        : barlineInset;
    // The final barline's visual center: its thin line sits
    // at the plain inset and the thick line to its right, so
    // a whole-bar rest in the final bar centers against a
    // point a little right of the inset (wholeBarRestCenterX).
    const finalBarlineCenterOffsetPx =
      quantized?.isFinalSystem === false
        ? 0
        : staffSpace * FINAL_BARLINE_CENTER_SPACES;
    const xFor = quantized
      ? (t: number) => xForBeat((t - quantized.origin) / quantized.beatSec)
      : scrollable
        ? (t: number) =>
            clefColumn + 16 + (t - (Number.isFinite(drawMinT) ? drawMinT : 0)) * pxPerSec
        : (t: number) => playheadX - (nowT - t) * pxPerSec;
    const xForTrace = (t: number, midi: number) =>
      quantized ? xForBeat(warpedBeat(midi, t)) : xFor(t);

    // Staff lines run from the opening barline to the final
    // barline's thick right edge — never past it. The clef column
    // is repainted over the flowing bars below so notes pass
    // behind the clefs like a score.
    const staffLineEndX = quantized
      ? xForBeat(quantized.endBeat) -
        barlineInset +
        (quantized.isFinalSystem === false
          ? 2
          : staffSpace * FINAL_BARLINE_RIGHT_SPACES)
      : width - 16;
    // The five lines of each staff run unbroken from the opening
    // barline to the final barline, dark enough to read as staff
    // lines at every scroll position — nothing fades or clips them
    // partway across.
    const drawStaffLines = (fromX = 30, toX?: number) => {
      g.strokeStyle = compact ? colors.text : colors.dim;
      g.globalAlpha = compact ? 0.72 : 0.34;
      // Line weight follows the staff space past phone size, so a
      // large single staff does not keep hairlines under big heads
      // (pianist review, 2026-12-19). At phone scale this is 1.1px,
      // exactly as before.
      g.lineWidth = compact ? Math.max(1.1, staffSpace * 0.07) : 1;
      for (const step of singleStaff === "treble" ? TREBLE_LINES : singleStaff === "bass" ? BASS_LINES : [...TREBLE_LINES, ...BASS_LINES]) {
        const y = Math.round(yForStep(step)) + 0.5;
        g.beginPath();
        g.moveTo(fromX, y);
        g.lineTo(Math.min(width - 8, staffLineEndX, toX ?? width), y);
        g.stroke();
      }
      g.globalAlpha = 1;
    };
    drawStaffLines();

    // Ledger lines where the bar leaves the staves (middle C between
    // them, and beyond the outer lines): short segments under the
    // bar, in feedback too — the raw trace is intentional there, and
    // a fragment below the staff must carry its ledger lines rather
    // than float. In feedback the trace is also kept inside the
    // written span and the displayed pitch range, so nothing clamps
    // into a stray fragment at the frame edge.
    // Every pitch sounding at a history point: both hands and
    // chord tones each get their own trace line. The single
    // dominant pitch is only the fallback for a point with no
    // polyphonic reading.
    const pointMidis = (point: LiveState["history"][number]): number[] =>
      point.midis.length > 0
        ? point.midis
        : point.midi != null
          ? [point.midi]
          : [];
    const traceInRange = (t: number, midi: number): boolean => {
      if (!quantized) return true;
      const beat = warpedBeat(midi, t);
      if (beat < -0.15 || beat > quantized.endBeat + 0.15) return false;
      const step = diatonicStep(midi);
      return step >= STEP_LOW + 1.6 && step <= STEP_HIGH - 1.6;
    };
    const traceY = (midi: number) =>
      quantized ? yForStep(diatonicStep(midi)) : yFor(midi);
    // In feedback the raw trace is drawn only underneath a written
    // note in the same staff. Ringing pitch after a note's written
    // end — across a barline, into a rest, or a bass fragment under
    // a whole-bar rest — is cut at that end instead of running on
    // through the notation as if it were part of it.
    const writtenSpans = quantized
      ? quantized.notes.map((note, index) => {
          // The band's px bounds, aligned to the head and its
          // value (traceSpanBounds): every band is cut exactly
          // at its value's end (a following rest's glyph edge
          // where a rest follows). A whole note's head is at
          // its ordinary start position, never bar-centered.
          const restAfter = quantized.rests.some(
            (rest) =>
              rest.staff === note.staff &&
              Math.abs(rest.beatPos - (note.beatPos + note.durBeats)) <= 1e-6,
          );
          // The next note in the same staff starting exactly
          // at this value's written end: a sound that ran up
          // to it is cut clearly before that head, so the
          // band's tail never overlaps the next note
          // (traceSpanBounds).
          const nextNote =
            !note.tieToNext &&
            traceEndBeat(note) >= note.beatPos + note.durBeats - 1e-6
              ? quantized.notes.find(
                  (other) =>
                    other.staff === note.staff &&
                    Math.abs(
                      other.beatPos - (note.beatPos + note.durBeats),
                    ) <= 1e-6,
                )
              : undefined;
          const nextNoteX = nextNote ? writtenNoteHeadX(nextNote.beatPos, xForBeat) : null;
          const bounds = traceSpanBounds({
            headX: writtenNoteHeadX(note.beatPos, xForBeat),
            barLeftX:
              note.beatPos <= 1e-6
                ? xForBeat(note.beatPos) - barlineInset
                : xForBeat(note.beatPos) - barlineInsetFor(note.beatPos),
            barRightX:
              note.beatPos + note.durBeats >= quantized.endBeat - 1e-6
                ? xForBeat(quantized.endBeat) - barlineInset
                : xForBeat(note.beatPos + note.durBeats) -
                  barlineInsetFor(note.beatPos + note.durBeats),
            headWidthPx:
              staffSpace *
              (note.durBeats >= 4
                ? NOTEHEAD_SPACES.whole.width
                : note.durBeats >= 2
                  ? NOTEHEAD_SPACES.void.width
                  : NOTEHEAD_SPACES.black.width),
            rawFraction:
              note.durBeats > 0 ? note.rawDurBeats / note.durBeats : 1,
            valueEndX: xForBeat(traceEndBeat(note)),
            barlineAfterX: (() => {
              if (quantized.beatsPerBar == null) return null;
              const writtenEnd = note.beatPos + note.durBeats;
              const posInBar =
                (((writtenEnd - quantized.firstDownbeatBeat) %
                  quantized.beatsPerBar) +
                  quantized.beatsPerBar) %
                quantized.beatsPerBar;
              if (posInBar > 1e-6 || writtenEnd <= quantized.firstDownbeatBeat + 1e-6) {
                return null;
              }
              return writtenEnd >= quantized.endBeat - 1e-6
                ? xForBeat(quantized.endBeat) - barlineInset
                : xForBeat(writtenEnd) - barlineInsetFor(writtenEnd);
            })(),
            restAfterX:
              restAfter && traceEndBeat(note) >= note.beatPos + note.durBeats - 1e-6
                ? xForBeat(note.beatPos + note.durBeats)
                : null,
            nextNoteX,
            tieToNext: note.tieToNext,
            staffSpace,
          });
          return {
          staff: note.staff,
          midi: note.midi,
          // The written note's own line/space. The trace band is
          // centered exactly there (see appendTraceSegment): the
          // detector's fractional pitch read a little flat as a
          // piano tone decayed, which left the band sagging below
          // its notehead instead of running through it.
          step: spelled.get(index)?.step ?? Math.round(diatonicStep(note.midi)),
          from: note.beatPos,
          to: note.beatPos + note.durBeats,
          // The trace ends where the detected sound ended
          // (traceEndBeat), never dragged out to the written
          // end: a damped half note's band running on through
          // the following rest read as if the sound continued
          // there (pianist review, 2026-12-13).
          traceTo: traceEndBeat(note),
          // A rest starting exactly at the written end: its
          // glyph centers on that beat, so a trace ending there
          // must stop short of the glyph, not at its center.
          tieToNext: note.tieToNext,
          tieFromPrev: note.tieFromPrev,
          restAfter,
          traceFromX: bounds.fromX,
          traceToX: bounds.toX,
          // A white (half/whole) head's extent, for hiding
          // the trace inside its counter (see
          // traceSegmentsOutsideWhiteHeads).
          headX: writtenNoteHeadX(note.beatPos, xForBeat),
          headHalfPx:
            staffSpace *
            (note.durBeats >= 4
              ? NOTEHEAD_SPACES.whole.width / 2
              : note.durBeats >= 2
                ? NOTEHEAD_SPACES.void.width / 2
                : NOTEHEAD_SPACES.black.width / 2),
          whiteHead: note.durBeats >= 2,
          };
        })
      : [];
    const whiteHeads = writtenSpans
      .filter((span) => span.whiteHead)
      .map((span) => ({
        fromX: span.headX - span.headHalfPx,
        toX: span.headX + span.headHalfPx,
        y: yForStep(span.step),
      }));
    // A trace sample's beat position on the written grid (the
    // warp above), which is what span membership and clipping
    // are judged by — not its raw time.
    const traceBeat = (t: number, midi: number) => warpedBeat(midi, t);
    const spanForTrace = (midi: number, beat: number) =>
      writtenSpans.find(
        (span) =>
          span.staff === (midi >= 60 ? "treble" : "bass") &&
          // The trace belongs to a written note only at that
          // note's own pitch: a harmonic or bass fragment
          // sounding during another note's span is not drawn
          // as a stray line above or below the staff.
          Math.abs(span.midi - midi) <= 1.2 &&
          beat >= span.from - 1e-6 &&
          beat <= span.traceTo + 1e-6,
      ) ?? null;
    g.strokeStyle = colors.dim;
    for (let i = 0; i < points.length; i++) {
      const point = points[i];
      if (!point) continue;
      for (const midi of pointMidis(point)) {
      // Feedback: no trace ledger marks at all — the written
      // noteheads carry their own ledger lines, and faint marks at
      // the detector's fractional pitch read as stray fragments
      // below the staff.
      if (quantized) continue;
      if (!traceInRange(point.t, midi)) continue;
      const x = xForTrace(point.t, midi);
      if (x < clefColumn || x > width) continue;
      const step = diatonicStep(midi);
      for (const ledger of ledgerStepsFor(step, midi >= 60 ? "treble" : "bass")) {
        const y = Math.round(yForStep(ledger)) + 0.5;
        // In feedback these must never read as written ledger
        // lines (a low trace fragment below a note looked like
        // one): much fainter, shorter, and thinner than the
        // score's own ledger lines.
        g.lineWidth = quantized ? 0.7 : 1;
        g.globalAlpha = quantized ? 0.16 : 0.42;
        const half = quantized ? 5 : 9;
        g.beginPath();
        g.moveTo(x - half, y);
        g.lineTo(x + half, y);
        g.stroke();
      }
      }
    }
    g.globalAlpha = 1;

    // Onset ticks along the bottom: the rhythm of the flow.
    g.strokeStyle = colors.dim;
    g.lineWidth = 2;
    g.lineCap = "round";
    for (const point of compact ? [] : points) {
      if (!point.onset) continue;
      const x = xFor(point.t);
      if (x < clefColumn || x > width) continue;
      g.globalAlpha = 0.5;
      g.beginPath();
      g.moveTo(x, height - 12);
      g.lineTo(x, height - 5);
      g.stroke();
    }
    g.globalAlpha = 1;

    // Pitch bars: thick rounded segments joining neighbouring samples,
    // drawn at the note's true staff position. Clipped to the right of
    // the clef column.
    // The raw trace ends at the final barline and breaks at every
    // barline: it is the detected pitch under the written score,
    // and a line running through or past a barline reads as part
    // of the notation.
    const traceEndX = quantized
      ? xForBeat(quantized.endBeat) - barlineInset - 1
      : width;
    const traceBarlineXs: number[] = [];
    if (quantized?.beatsPerBar != null) {
      for (
        let bar = quantized.firstDownbeatBeat;
        bar < quantized.endBeat - 1e-6;
        bar += quantized.beatsPerBar
      ) {
        if (bar > 1e-6) traceBarlineXs.push(xForBeat(bar) - barlineInsetFor(bar));
      }
    }
    g.save();
    g.beginPath();
    g.rect(clefColumn, 0, Math.max(0, traceEndX - clefColumn), height);
    g.clip();
    // In feedback the trace is collected into continuous runs and
    // stroked once per run. Stroking every sample segment on its
    // own overlapped translucent round joints into a beaded,
    // grainy edge; one path with round joins and a lightly
    // smoothed centerline gives the pale band a clean edge while
    // keeping its thickness and dynamics in the same narrow range.
    interface TraceRun {
      midi: number;
      points: { x: number; y: number }[];
      levelSum: number;
      segments: number;
      // The written note this run belongs to (beat positions), so
      // fragments of one note can be merged and the band carried
      // continuously to where its sound ended (spanTo is the
      // trace end, not the written end).
      spanFrom: number;
      spanTo: number;
      spanStep: number;
      // The written end, and whether a rest starts there: the
      // band stops short of that rest's glyph.
      writtenTo: number;
      // The band's px bounds for this note (traceSpanBounds).
      spanFromX: number;
      spanToX: number;
      restAfter: boolean;
      tieToNext: boolean;
      tieFromPrev: boolean;
    }
    const traceRuns: TraceRun[] = [];
    const appendTraceSegment = (
      midi: number,
      sx: number,
      sy: number,
      ex: number,
      ey: number,
      level: number,
      span: {
        from: number;
        to: number;
        traceTo: number;
        step: number;
        restAfter: boolean;
        tieToNext: boolean;
        tieFromPrev: boolean;
        traceFromX: number;
        traceToX: number;
      } | null,
    ) => {
      // Center the band exactly on the written note's line/space,
      // whatever fractional pitch the detector reported, so it
      // runs through its notehead as one level band.
      if (span) {
        sy = yForStep(span.step);
        ey = sy;
      }
      let run: TraceRun | undefined;
      for (let i = traceRuns.length - 1; i >= 0; i--) {
        const candidate = traceRuns[i];
        const last = candidate?.points[candidate.points.length - 1];
        if (!candidate || !last) continue;
        if (
          Math.abs(candidate.midi - midi) <= 1.2 &&
          candidate.spanFrom === (span?.from ?? -1) &&
          candidate.spanStep === (span?.step ?? -1) &&
          sx - last.x >= -1 &&
          sx - last.x <= 3 &&
          Math.abs(sy - last.y) <= staffSpace * 0.75
        ) {
          run = candidate;
          break;
        }
      }
      if (!run) {
        run = { midi, points: [], levelSum: 0, segments: 0, spanFrom: span?.from ?? -1, spanTo: span?.traceTo ?? -1, spanStep: span?.step ?? -1, writtenTo: span?.to ?? -1, spanFromX: span?.traceFromX ?? -1, spanToX: span?.traceToX ?? -1, restAfter: span?.restAfter ?? false, tieToNext: span?.tieToNext ?? false, tieFromPrev: span?.tieFromPrev ?? false };
        traceRuns.push(run);
      }
      const last = run.points[run.points.length - 1];
      if (!last || sx > last.x + 0.5) run.points.push({ x: sx, y: sy });
      run.points.push({ x: ex, y: ey });
      run.levelSum += level;
      run.segments += 1;
    };
    for (let i = 0; i < points.length; i++) {
      const point = points[i];
      if (!point) continue;
      const prev = points[i - 1];
      for (const midi of pointMidis(point)) {
      if (!traceInRange(point.t, midi)) continue;
      const x = xForTrace(point.t, midi);
      if (x < clefColumn - 8 || x > width + 8) continue;
      const level = Math.min(1, point.rms * 4);
      // In feedback the raw trace is a pale, thick band under the
      // notation — about two-thirds of a staff space thick wherever
      // the sound continues, pale in alpha so it stays clearly
      // behind the written score, but present enough to read as one
      // continuous band rather than specks behind the noteheads.
      // (The practice flow keeps its stronger bar: there the trace
      // is the main thing.)
      // Dynamics move the feedback trace only a little: a narrow
      // thickness/alpha range, so a quiet stretch does not read as
      // a different kind of mark from a loud one (and a dot over it
      // stays clear).
      const thickness = compact
        ? staffSpace * (0.64 + level * 0.04)
        : 2.8 + level * 2.6;
      // Join to the most recent sample carrying this pitch, not
      // only the immediately previous frame: the polyphonic
      // detector drops a decaying note for a few frames at a
      // time, and joining frame-to-frame only left the trace
      // fragmented behind the noteheads. Bridging up to 0.35s
      // within the same written span (the span clip below still
      // cuts at rests and barlines) keeps the band continuous
      // while the sound continues, at the same pale alpha.
      let prevPoint = prev;
      let prevMidi =
        prev != null
          ? pointMidis(prev).find((candidate) => Math.abs(candidate - midi) <= 1.2)
          : undefined;
      if (quantized && prevMidi == null) {
        for (let j = i - 2; j >= 0; j--) {
          const candidate = points[j];
          if (!candidate || point.t - candidate.t > 0.35) break;
          const found = pointMidis(candidate).find(
            (other) => Math.abs(other - midi) <= 1.2,
          );
          if (found != null) {
            prevPoint = candidate;
            prevMidi = found;
            break;
          }
        }
      }
      const joined =
        prevPoint != null &&
        prevMidi != null &&
        traceInRange(prevPoint.t, prevMidi) &&
        point.t - prevPoint.t <= (quantized ? 0.35 : 0.15);
      g.strokeStyle = colorFor(midi);
      g.fillStyle = colorFor(midi);
      g.globalAlpha = compact ? 0.3 + level * 0.08 : 0.66 + level * 0.3;
      if (joined && prevPoint != null && prevMidi != null) {
        const pointMidi = midi;
        g.lineWidth = thickness;
        let x0 = xForTrace(prevPoint.t, prevMidi);
        let xEnd = x;
        let y0 = traceY(prevMidi);
        let y1 = traceY(midi);
        let traceSpan: {
          from: number;
          to: number;
          traceTo: number;
          step: number;
          restAfter: boolean;
          tieToNext: boolean;
          tieFromPrev: boolean;
          traceFromX: number;
          traceToX: number;
        } | null = null;
        if (quantized) {
          const beat0 = traceBeat(prevPoint.t, prevMidi);
          const beat1 = traceBeat(point.t, midi);
          const span =
            spanForTrace(pointMidi, Math.min(beat1, Math.max(beat0, beat1))) ??
            writtenSpans.find(
              (candidate) =>
                candidate.staff === (pointMidi >= 60 ? "treble" : "bass") &&
                Math.abs(candidate.midi - pointMidi) <= 1.2 &&
                candidate.traceTo > beat0 &&
                candidate.from < beat1,
            );
          if (!span) continue;
          traceSpan = span;
          const clipped0 = Math.max(beat0, span.from);
          const clipped1 = Math.min(beat1, span.traceTo);
          if (clipped1 - clipped0 < 0.01) continue;
          const frac = (beat: number) =>
            beat1 > beat0 ? (beat - beat0) / (beat1 - beat0) : 0;
          y0 = y0 + (y1 - y0) * frac(clipped0);
          y1 = traceY(prevMidi) + (traceY(midi) - traceY(prevMidi)) * frac(clipped1);
          x0 = xForBeat(clipped0);
          xEnd = xForBeat(clipped1);
          // No shortening here: the band is cut exactly at
          // its value's end by the span bounds below (a
          // following rest's glyph edge where a rest follows,
          // the written end itself otherwise), and where the
          // detected sound ended before the written value, it
          // ends exactly there instead.
          if (xEnd - x0 < 0.5) continue;
        }
        // Split the segment at any barline it crosses, leaving a
        // small gap either side of the line.
        const cuts = traceBarlineXs.filter((bx) => bx > x0 && bx < xEnd);
        let spans: [number, number][] = [];
        let spanStart = x0;
        for (const bx of cuts) {
          spans.push([spanStart, bx - staffSpace * TRACE_BARLINE_GAP_SPACES]);
          spanStart = bx + staffSpace * TRACE_BARLINE_GAP_SPACES;
        }
        spans.push([spanStart, xEnd]);
        // No gap is cut for augmentation dots: the trace shows
        // where the sound actually continued, and the dot is
        // drawn over it with the rest of the notation below.
        for (const [sx, ex] of spans) {
          if (ex - sx < 0.5) continue;
          const t0 = xEnd > x0 ? (sx - x0) / (xEnd - x0) : 0;
          const t1 = xEnd > x0 ? (ex - x0) / (xEnd - x0) : 1;
          const sy = y0 + (y1 - y0) * t0;
          const ey = y0 + (y1 - y0) * t1;
          if (quantized) {
            appendTraceSegment(midi, sx, sy, ex, ey, level, traceSpan);
          } else {
            g.beginPath();
            g.moveTo(sx, sy);
            g.lineTo(ex, ey);
            g.stroke();
          }
        }
      } else if (!quantized) {
        g.beginPath();
        g.arc(x, traceY(midi), thickness / 2, 0, Math.PI * 2);
        g.fill();
      }
      // In feedback an unjoined sample draws nothing: no
      // isolated dots at the frame edge.
      }
    }
    if (quantized) {
      // Each written note's band runs from its head's center
      // to where its sound ended (traceSpanBounds over
      // traceEndBeat: the detected duration, capped at the
      // written value, cut clear of rests and barlines), so
      // it neither stretches past the sustain into a rest nor
      // stops at the last detected fragment short of the
      // sound's end — the final note included (pianist
      // review, 2026-12-13, mandatory fixes). Its centerline
      // is the notehead's center exactly, one level ribbon
      // through the head.
      const mergedRuns: TraceRun[] = [];
      for (const run of traceRuns) {
        run.points.sort((a, b) => a.x - b.x);
        const runFirst = run.points[0];
        const existing = mergedRuns.find((candidate) => {
          const candidateLast = candidate.points[candidate.points.length - 1];
          return (
            Math.abs(candidate.midi - run.midi) <= 1.2 &&
            candidate.spanFrom === run.spanFrom &&
            candidate.spanStep === run.spanStep &&
            candidateLast != null &&
            runFirst != null &&
            runFirst.x - candidateLast.x <= 3
          );
        });
        if (existing) {
          existing.points.push(...run.points);
          existing.levelSum += run.levelSum;
          existing.segments += run.segments;
        } else {
          mergedRuns.push({ ...run, points: [...run.points] });
        }
      }
      const finalBarlineX = xForBeat(quantized.endBeat) - barlineInset;
      for (const run of mergedRuns) {
        run.points.sort((a, b) => a.x - b.x);
        if (run.points.length === 0 || run.spanFrom < 0) continue;
        // The band's extent is the note's own bounds
        // (traceSpanBounds): from the head's center to where
        // its sound ended. The span end already follows the
        // detected duration (traceEndBeat), capped at the
        // written value and cut clear of a following rest, so
        // carrying the band to it does not stretch it past
        // the sound — while stopping at the last detected
        // fragment dropped the decaying tail and could omit
        // the final note's band altogether (pianist review,
        // 2026-12-13, mandatory fixes). Clear air before an
        // ordinary or the final barline is still kept below.
        const startX = run.spanFromX >= 0 ? run.spanFromX : (run.points[0]?.x ?? 0);
        let endX = run.spanToX >= 0 ? run.spanToX : xForBeat(run.spanTo);
        if (run.spanTo >= quantized.endBeat - 1e-6) {
          endX = Math.min(endX, finalBarlineX - staffSpace * TRACE_FINAL_GAP_SPACES);
        }
        for (const bx of traceBarlineXs) {
          if (bx > startX && bx < endX) {
            endX = Math.min(endX, bx - staffSpace * TRACE_BARLINE_GAP_SPACES);
          }
        }
        if (endX - startX < 0.5) {
          run.points = [];
          continue;
        }
        // One level centerline exactly through the
        // notehead's center (TRACE_CENTER_OFFSET_SPACES = 0).
        const centerY =
          yForStep(run.spanStep) - staffSpace * TRACE_CENTER_OFFSET_SPACES;
        run.points = [
          { x: startX, y: centerY },
          { x: endX, y: centerY },
        ];
      }
      g.lineJoin = "round";
      // Butt caps keep the geometry honest: the band stops
      // exactly where the detected sound ended and never
      // crosses a rest, barline or final barline. The
      // gradient below fades that exact terminus almost to
      // nothing, so the end does not read as a hard rectangle
      // or as part of the notation.
      g.lineCap = "butt";
      for (const run of mergedRuns) {
        if (run.points.length < 2 || run.segments === 0) continue;
        const first = run.points[0];
        const last = run.points[run.points.length - 1];
        if (!first || !last) continue;
        // Only a true fragment is dropped; a short final
        // note's band still shows.
        const runExtent = last.x - first.x;
        if (runExtent < staffSpace * 0.15) continue;
        const level = Math.min(1, run.levelSum / run.segments);
        g.globalAlpha = TRACE_ALPHA + level * 0.04;
        // Under half a staff space, steady across the run so
        // the band reads as one pale ribbon behind the
        // notation, never as a mark of its own.
        const thickness = staffSpace * (TRACE_THICKNESS_SPACES + level * 0.03);
        g.lineWidth = thickness;
        // Hidden inside white noteheads: the band is cut out
        // over every white head at its height, so a half or
        // whole note's band emerges from behind its head's
        // rim, its hollow clean, and runs to the sound's end.
        const segments = traceSegmentsOutsideWhiteHeads(
          first.x,
          last.x,
          whiteHeads.filter(
            (head) => Math.abs(head.y - first.y) <= staffSpace * 0.62,
          ),
          staffSpace,
        );
        const base = colorFor(run.midi);
        const rgba = (alpha: number) =>
          base.replace("rgb(", "rgba(").replace(")", `, ${alpha})`);
        segments.forEach((segment, segmentIndex) => {
          // The geometry is cut at the exact place the sound
          // ended — before a rest, a barline, or the next
          // note's head (traceSpanBounds) — while the ink
          // fades over the last half space or so. That keeps
          // the detected end from becoming a conspicuous
          // squared-off band end. A segment emerging from
          // behind a white head starts at full strength, as
          // if the band ran behind the head.
          const x0 = segment.fromX;
          const x1 = segment.toX;
          const isFirst = segmentIndex === 0;
          const isLast = segmentIndex === segments.length - 1;
          const gradient = g.createLinearGradient(x0, 0, x1, 0);
          const headFade = Math.min(
            0.3,
            (staffSpace * 0.18) / Math.max(1, x1 - x0),
          );
          const tailFade = Math.min(
            0.65,
            (staffSpace * TRACE_TAIL_FADE_SPACES) / Math.max(1, x1 - x0),
          );
          gradient.addColorStop(
            0,
            rgba(isFirst && !run.tieFromPrev ? 0.35 : 1),
          );
          gradient.addColorStop(headFade, rgba(1));
          gradient.addColorStop(
            Math.max(headFade, 1 - tailFade),
            rgba(1),
          );
          gradient.addColorStop(
            1,
            rgba(isLast && !run.tieToNext ? TRACE_TAIL_ALPHA : 1),
          );
          g.strokeStyle = gradient;
          g.beginPath();
          g.moveTo(x0, first.y);
          g.lineTo(x1, last.y);
          g.stroke();
        });
      }
    }
    g.globalAlpha = 1;
    g.restore();

    // The written score (feedback only), over the pale raw trace:
    // barlines when a meter was estimated, beamed eighth groups,
    // flagged single eighths, accidentals with measure memory, rests,
    // ties, augmentation dots, and a final barline. No beat grid —
    // a score does not have one.
    if (quantized && quantized.notes.length > 0) {
      const staffTopY = yForStep(
        singleStaff === "bass" ? (BASS_LINES[BASS_LINES.length - 1] ?? 26) : (TREBLE_LINES[TREBLE_LINES.length - 1] ?? 38),
      );
      const staffBottomY = yForStep(
        singleStaff === "treble" ? (TREBLE_LINES[0] ?? 30) : (BASS_LINES[0] ?? 18),
      );
      const staffMidY = (staffTopY + staffBottomY) / 2;
      // Notehead size is figured from the staff space: a head in
      // a space fills that space, touching both lines around it.
      // One family (NOTEHEAD_SPACES): every head about one space
      // tall, black 1.10 spaces wide, void 1.20, whole 1.46 —
      // the whole glyph condensed from its natural 1.71 so it
      // no longer dwarfs the half heads beside it. Their
      // counters are sized in glyphs.ts so the hollow reads
      // clearly at this size, with a definite rim, instead of
      // closing into a slit or opening into a thin ring over
      // the pale trace.
      const headScale = glyphScale * NOTEHEAD_SCALES.black;
      const voidHeadScaleX = glyphScale * NOTEHEAD_SCALES.voidX;
      const voidHeadScaleY = glyphScale * NOTEHEAD_SCALES.voidY;
      const wholeHeadScaleX = glyphScale * NOTEHEAD_SCALES.wholeX;
      const wholeHeadScaleY = glyphScale * NOTEHEAD_SCALES.wholeY;
      const rx = staffSpace * (NOTEHEAD_SPACES.black.width / 2);
      const ry = staffSpace * 0.5;
      const headRxFor = (durBeats: number) =>
        durBeats >= 4
          ? staffSpace * (NOTEHEAD_SPACES.whole.width / 2)
          : durBeats >= 2
            ? staffSpace * (NOTEHEAD_SPACES.void.width / 2)
            : rx;

      // Barlines (U+1D100) span both staves of the grand staff; the
      // glyph is stretched vertically to the grand staff's height,
      // which a plain rectangle survives unchanged.
      if (quantized.beatsPerBar != null) {
        g.fillStyle = colors.text;
        for (
          let bar = quantized.firstDownbeatBeat;
          bar < quantized.endBeat - 1e-6;
          bar += quantized.beatsPerBar
        ) {
          if (bar <= 1e-6) continue; // the opening barline is at the clefs
          const x = xForBeat(bar) - barlineInsetFor(bar);
          if (x < clefColumn || x > width) continue;
          g.globalAlpha = 0.75;
          drawGlyph(
            MUSIC_GLYPHS.barline,
            x,
            staffMidY,
            glyphScale,
            (staffBottomY - staffTopY) / 1000,
          );
        }
        g.globalAlpha = 1;
      }

      // Stem direction by the middle line of the staff the note
      // belongs to, judged on its spelled step: below the middle
      // line stems go up (A4 in the treble's second space included),
      // on or above it they go down. A beamed group follows its
      // note farthest from that line.
      const middleStep = (staff: StaffKind) => (staff === "treble" ? 34 : 22);
      // The one stem-direction rule, by the middle line of the
      // note's own staff: below it stems go up (A4, in the
      // treble's second space, included — the same A4 that stems
      // up in a beamed pair stems up as a quarter), on or above
      // it stems go down (B♭4, B♮4, C5).
      const stemDownFor = (step: number, staff: StaffKind) =>
        step >= middleStep(staff);

      interface PlacedNote {
        note: NotationNote;
        step: number;
        x: number;
        // Notehead center; displaced to the far side of the stem
        // when a chord contains a second.
        headX: number;
        headRx: number;
        y: number;
        stemDown: boolean;
        stemX: number;
        stemEndY: number;
        beamed: boolean;
        accidentalColumn: number;
        // Leftmost head center of this note's chord near the
        // sign's height: the sign stands left of the whole
        // chord, in its own dedicated column, never biting into
        // a displaced head. Set once stem directions are final.
        accidentalBaseX: number;
        flagBearer: boolean;
      }
      // The stem rises from the notehead's right edge (falls from
      // its left edge when stem-down), inset by half the stem's
      // thickness so the outer edge lines up with the glyph.
      const stemThickness = Math.max(1.1, staffSpace * 0.1);
      const stemXFor = (x: number, stemDown: boolean, headRx: number = rx) =>
        stemDown
          ? x - headRx + stemThickness / 2
          : x + headRx - stemThickness / 2;
      const placed: PlacedNote[] = quantized.notes.map((note, index) => {
        // Every note stands at its ordinary start position on
        // the beat grid — a whole note included. Only a
        // whole-bar rest centers in its bar (user correction,
        // 2026-12-17: 「全休符と間違えてないかな？」).
        const x = writtenNoteHeadX(note.beatPos, xForBeat);
        const step = spelled.get(index)?.step ?? Math.round(diatonicStep(note.midi));
        const y = yForStep(step);
        const stemDown = stemDownFor(step, note.staff);
        const headRx = headRxFor(note.durBeats);
        return {
          note,
          step,
          x,
          headX: x,
          headRx,
          y,
          stemDown,
          stemX: stemXFor(x, stemDown, headRx),
          stemEndY: y,
          beamed: false,
          accidentalColumn: 0,
          accidentalBaseX: x,
          flagBearer: true,
        };
      });

      // Chord columns: notes sharing a staff and a beat are one
      // chord — one stem, in the direction of the note farthest
      // from the middle line; heads a second apart displace to
      // the far side of the stem so both stay readable; and
      // accidentals stagger into columns instead of stacking.
      interface NoteColumn {
        staff: StaffKind;
        beatPos: number;
        durBeats: number;
        notes: PlacedNote[];
      }
      const columns: NoteColumn[] = [];
      for (const p of placed) {
        const column = columns.find(
          (candidate) =>
            candidate.staff === p.note.staff &&
            Math.abs(candidate.beatPos - p.note.beatPos) <= 1e-6,
        );
        if (column) {
          column.notes.push(p);
          column.durBeats = Math.min(column.durBeats, p.note.durBeats);
        } else {
          columns.push({
            staff: p.note.staff,
            beatPos: p.note.beatPos,
            durBeats: p.note.durBeats,
            notes: [p],
          });
        }
      }
      // Apply one stem direction to a chord column: stem side,
      // second-displaced heads, flag bearer. A beamed group may
      // flip a column's direction after this first pass, so the
      // beam assignment below calls this again — before, only
      // stemX followed the flip and a displaced head stayed on
      // the old side, colliding with the stem and its neighbour
      // head in dense beamed chords (pianist review, 2026-12-13).
      const applyStemDirection = (column: NoteColumn, stemDown: boolean) => {
        const byStep = [...column.notes].sort((a, b) => a.step - b.step);
        // Seconds: heads go on opposite sides of the stem. Stem
        // up, the upper head displaces right; stem down, the
        // lower head displaces left. In a cluster (C-D-E) only
        // the middle head moves, so no two displaced heads ever
        // sit a second apart on the same side. Every other head
        // center stays exactly on its line or space. The offset
        // clears the stem with real air — the two heads of a
        // second keep a clear gap across the stem, and the
        // layout reserves the displaced head's full reach on
        // its side, so it cannot merge with the neighbouring
        // column either (pianist review, 2026-12-13, session
        // 14 bars 8-10).
        const displacedNotes = new Set<PlacedNote>();
        for (let i = 1; i < byStep.length; i++) {
          const lower = byStep[i - 1];
          const upper = byStep[i];
          if (!lower || !upper || upper.step - lower.step !== 1) continue;
          const candidate = stemDown ? lower : upper;
          const clash = [...displacedNotes].some(
            (other) => Math.abs(other.step - candidate.step) <= 1,
          );
          if (!clash) displacedNotes.add(candidate);
        }
        for (const p of byStep) {
          p.stemDown = stemDown;
          p.stemX = stemXFor(p.x, stemDown, p.headRx);
          p.headX = displacedNotes.has(p)
            ? p.x + (stemDown ? -1 : 1) * (p.headRx + rx) * 1.35
            : p.x;
        }
        // One flag per column, on the head nearest the stem end.
        const bearer = stemDown ? byStep[0] : byStep[byStep.length - 1];
        for (const p of column.notes) p.flagBearer = p === bearer;
      };
      // The final direction of every column, from the same
      // function the layout reserved room by: direction by
      // the staff's middle line, beamed groups as one. The
      // drawing must not re-derive it by a second, subtly
      // different rule and flip a stem (or a displaced head)
      // against the room that was reserved for it.
      const finalStemDirections = columnStemDirections(quantized, spelled);
      for (const column of columns) {
        const farthest = column.notes.reduce((best, p) => {
          const dist = Math.abs(p.step - middleStep(column.staff));
          const bestDist = Math.abs(best.step - middleStep(column.staff));
          // The note farthest from the middle line decides; on a
          // tie the stem goes down, as engraved. A single note is
          // its own farthest note, so the middle-line rule above
          // applies to it without exception.
          return dist > bestDist || (dist === bestDist && p.stemDown && !best.stemDown)
            ? p
            : best;
        });
        // C5 and above stem down uniformly (see
        // columnStemDirections), chord or single note alike.
        applyStemDirection(
          column,
          finalStemDirections.get(`${column.staff}@${column.beatPos}`)
            ?.stemDown ??
            (farthest.stemDown ||
              (column.staff === "treble" &&
                column.notes.some((p) => p.step >= 35))),
        );
        // Accidental columns in engraved order: the top sign
        // closest to the chord, then the bottom sign, then the
        // next from the top, and so on. Each sign takes the
        // closest column where it does not collide vertically
        // with a sign already placed there.
        const signed = column.notes
          .filter((p) => spelled.get(placed.indexOf(p))?.kind)
          .sort((a, b) => b.step - a.step);
        const order: PlacedNote[] = [];
        let top = 0;
        let bottom = signed.length - 1;
        while (top <= bottom) {
          const topNote = signed[top];
          if (topNote) order.push(topNote);
          top += 1;
          if (top <= bottom) {
            const bottomNote = signed[bottom];
            if (bottomNote) order.push(bottomNote);
            bottom -= 1;
          }
        }
        const placedSigns: { step: number; column: number }[] = [];
        for (const p of order) {
          let columnIndex = 0;
          while (
            placedSigns.some(
              (sign) => sign.column === columnIndex && Math.abs(sign.step - p.step) <= 6,
            )
          ) {
            columnIndex += 1;
          }
          p.accidentalColumn = columnIndex;
          placedSigns.push({ step: p.step, column: columnIndex });
        }
      }

      // Beam groups: consecutive eighth-or-shorter columns inside
      // one beat — an eighth pair, four sixteenths, a dotted
      // eighth with its sixteenth — beamed by the beat, as in
      // simple meter. Tied values beam like any others, and a
      // chord column beams as one stem.
      const beamGroups: NoteColumn[][] = [];
      const barIndexOf = (beatPos: number) =>
        Math.floor((beatPos - quantized.firstDownbeatBeat) / quantized.layoutBeatsPerBar);
      for (const staff of ["treble", "bass"] as const) {
        let group: NoteColumn[] = [];
        const flushGroup = () => {
          if (group.length >= 2) beamGroups.push(group);
          group = [];
        };
        const voice = columns
          .filter((column) => column.staff === staff)
          .sort((a, b) => a.beatPos - b.beatPos);
        for (const column of voice) {
          const prev = group[group.length - 1];
          const joins =
            column.durBeats <= 0.75 &&
            prev != null &&
            Math.abs(prev.beatPos + prev.durBeats - column.beatPos) < 1e-6 &&
            Math.floor(prev.beatPos + 1e-6) === Math.floor(column.beatPos + 1e-6) &&
            barIndexOf(prev.beatPos) === barIndexOf(column.beatPos);
          if (column.durBeats > 0.75) {
            flushGroup();
          } else if (joins) {
            group.push(column);
          } else {
            flushGroup();
            group = [column];
          }
        }
        flushGroup();
      }

      // Stems run about STEM_TARGET_SPACES from the head's
      // center as a rule, never past the 3.5-space cap
      // (STEM_MAX_SPACES), and beamed stems are placed to
      // keep their lengths close. No tip
      // stands more than half a space past its own staff's
      // outer line: inward stems stop at stemLimitStep, in
      // the gap between the staves (a middle-line stem
      // still reaches 2.5 spaces), and outward stems stop
      // half a space past the outer line (a treble A4
      // stem-up ends just above the top line instead of
      // standing a space and a half over the staff; a bass
      // D3 stem-down mirrors it). The limit is hard (see
      // the clamps below): no minimum-extension rule may
      // push a stem or beam into the other staff.
      const stemLimitY = (staff: StaffKind, stemDown: boolean): number => {
        if (singleStaff) {
          // No second staff: stems take their ordinary length
          // past either outer line, bounded only by the frame.
          return stemDown ? height - 7 : 7;
        }
        const inward = stemLimitStep(staff, stemDown);
        if (inward != null) return yForStep(inward);
        return stemDown
          ? yForStep(18) + staffSpace * 0.5
          : yForStep(38) - staffSpace * 0.5;
      };
      for (const beamGroup of beamGroups) {
        const groupNotes = beamGroup.flatMap((column) => column.notes);
        // The group's direction is the layout's final
        // direction for its columns (middle-line rule, C5
        // and above stem down uniformly even in a group whose
        // farthest note is far below), never re-derived here.
        const firstBeamColumn = beamGroup[0];
        const stemDown =
          (firstBeamColumn
            ? finalStemDirections.get(
                `${firstBeamColumn.staff}@${firstBeamColumn.beatPos}`,
              )?.stemDown
            : undefined) ??
          (firstBeamColumn?.staff === "treble" &&
            groupNotes.some((p) => p.step >= 35));
        const firstColumn = beamGroup[0];
        const lastColumn = beamGroup[beamGroup.length - 1];
        if (!firstColumn || !lastColumn) continue;
        const firstP = firstColumn.notes[0];
        const lastP = lastColumn.notes[0];
        if (!firstP || !lastP) continue;
        const columnStep = (column: NoteColumn) =>
          stemDown
            ? Math.min(...column.notes.map((p) => p.step))
            : Math.max(...column.notes.map((p) => p.step));
        // Beam slant follows the melodic direction
        // (beamSlantSpaces): engraved beams tilt far less
        // than the notes do, but enough on a wide interval
        // that the group's stems stay near one length.
        const slant =
          beamSlantSpaces(columnStep(firstColumn) - columnStep(lastColumn)) *
          staffSpace;
        const beamStaff = firstColumn.staff;
        const firstStemX = stemXFor(firstP.x, stemDown, firstP.headRx);
        const lastStemX = stemXFor(lastP.x, stemDown, lastP.headRx);
        // The beam sits where the group's stem lengths
        // cluster closest, hard-capped at STEM_MAX_SPACES
        // and at the limit toward the other staff
        // (beamStartY) — never stretched into poles, never
        // reaching across the gap.
        const beamY1 = beamStartY({
          columns: beamGroup.map((column) => {
            const head = column.notes[0];
            const ys = column.notes.map((p) => p.y);
            return {
              nearestY: stemDown ? Math.max(...ys) : Math.min(...ys),
              farthestY: stemDown ? Math.min(...ys) : Math.max(...ys),
              t: head
                ? Math.max(
                    0,
                    Math.min(
                      1,
                      (stemXFor(head.x, stemDown, head.headRx) - firstStemX) /
                        Math.max(1, lastStemX - firstStemX),
                    ),
                  )
                : 0,
            };
          }),
          stemDown,
          slantPx: slant,
          limitY: stemLimitY(beamStaff, stemDown),
          staffSpace,
        });
        for (const column of beamGroup) {
          const head = column.notes[0];
          if (!head) continue;
          const t =
            (stemXFor(head.x, stemDown, head.headRx) - firstStemX) /
            Math.max(1, lastStemX - firstStemX);
          const endY = beamY1 + slant * Math.max(0, Math.min(1, t));
          // The group's direction may flip this column: displaced
          // heads and the flag bearer follow it (see
          // applyStemDirection).
          applyStemDirection(column, stemDown);
          for (const p of column.notes) {
            p.stemEndY = endY;
            p.beamed = true;
          }
        }
        // The beam itself, drawn after the stems below.
        (beamGroup as NoteColumn[] & { beamY1?: number; slant?: number }).beamY1 = beamY1;
        (beamGroup as NoteColumn[] & { beamY1?: number; slant?: number }).slant = slant;
      }
      for (const column of columns) {
        const head = column.notes[0];
        if (!head || head.beamed || column.durBeats >= 4) continue;
        // One stem per chord, measured from the head nearest its
        // end, so the stem connects every head in the chord.
        const stemDown = head.stemDown;
        const limit = stemLimitY(column.staff, stemDown);
        const extremeY = stemDown
          ? Math.max(...column.notes.map((p) => p.y))
          : Math.min(...column.notes.map((p) => p.y));
        // A chord's stem is at most STEM_MAX_SPACES in total,
        // from its farthest head to the stem end: the
        // extension beyond the extreme head shortens by the
        // chord's own span (stemExtensionSpaces), so a wide
        // chord does not grow a pole. A single note takes
        // STEM_TARGET_SPACES, just under the cap.
        const chordSpanSpaces =
          (Math.max(...column.notes.map((p) => p.y)) -
            Math.min(...column.notes.map((p) => p.y))) /
          staffSpace;
        const extension = staffSpace * stemExtensionSpaces(chordSpanSpaces);
        // The inward limit is hard: the stem ends at most
        // STEM_MAX_SPACES out and never crosses into the other
        // staff, even where a minimum-extension rule would
        // have pushed it there. Only a head already past the
        // limit (a chord reaching into the gap) keeps a short
        // stub of stem past itself.
        const end = stemDown
          ? Math.max(
              Math.min(extremeY + extension, limit),
              Math.min(extremeY + staffSpace * 0.9, extremeY + extension),
            )
          : Math.min(
              Math.max(extremeY - extension, limit),
              Math.max(extremeY - staffSpace * 0.9, extremeY - extension),
            );
        const endY = Math.max(7, Math.min(height - 7, end));
        for (const p of column.notes) p.stemEndY = endY;
      }

      // Stem directions are final now (beams included), so each
      // sign's base can be fixed: the leftmost head center of
      // its chord within five steps of the sign — a displaced
      // head near the sign is part of the chord the sign must
      // clear. The sign then stands in its own dedicated column
      // left of the whole chord, instead of being placed from
      // its own head and biting into a displaced neighbour head
      // (pianist review, 2026-12-13, session 14 bars 8-10). The
      // layout reserved exactly this reach (noteColumnGeometry).
      for (const column of columns) {
        for (const p of column.notes) {
          p.accidentalBaseX = Math.min(
            p.x,
            ...column.notes
              .filter((other) => Math.abs(other.step - p.step) <= 5)
              .map((other) => other.headX),
          );
        }
      }

      // Accidentals, then stems, beams, flags, noteheads,
      // dots, ledger lines, and ties. The accidental glyphs (U+266F
      // sharp, U+266D flat, U+266E natural) are condensed to
      // engraved proportions — about 2.5 staff spaces tall and
      // under a space wide, their inner gap wrapping the head;
      // at natural size the text-font sharp is far wider than an
      // engraved one. Each anchor is the sign's
      // inner gap or bulb center, so it wraps the notehead's line
      // or space.
      placed.forEach((p, index) => {
        if (p.x < clefColumn - rx * 3 || p.x > width + rx) return;
        const headRx = p.headRx;
        const kind = spelled.get(index)?.kind ?? null;
        if (kind) {
          const glyph =
            kind === "sharp"
              ? MUSIC_GLYPHS.sharp
              : kind === "flat"
                ? MUSIC_GLYPHS.flat
                : MUSIC_GLYPHS.natural;
          // Per-kind scales and ink widths (font units): each sign
          // about 2.5 staff spaces tall and under a space wide, its
          // anchor (inner gap / bulb center) exactly on the note's
          // line or space.
          // The sharp is scaled so its inner gap (323 units
          // tall) wraps the one-space-tall head: about 2.55
          // spaces tall and 0.9 wide, the engraved proportion.
          const scaleX =
            glyphScale * (kind === "sharp" ? 0.5 : kind === "flat" ? 0.68 : 0.6);
          const scaleY =
            glyphScale * (kind === "sharp" ? 0.78 : kind === "flat" ? 0.88 : 0.8);
          const inkWidth = kind === "sharp" ? 451 : kind === "flat" ? 245 : 255;
          const halfWidth = (inkWidth / 2) * scaleX;
          // Clearance is measured from the chord's leftmost head
          // near the sign (accidentalBaseX) — and so also from a
          // stem-down stem, which runs down the heads' left edge
          // exactly where the sign sits: a sign placed by its own
          // head's clearance alone touched the stem (シ♭4・シ♮4)
          // and bit into displaced heads. The layout reserved
          // this dedicated column in the segment before the chord
          // (or the padding after the previous barline), so the
          // clearance comes out of that room, not out of the
          // previous note.
          const clearance = staffSpace * ACCIDENTAL_CLEARANCE_SPACES;
          g.fillStyle = colors.text;
          g.globalAlpha = 0.92;
          // Outline, not text: U+266D/U+266E/U+266F can fall back
          // to a different font whose baseline shifts the sign off
          // the note's line/space. The embedded outline's anchor
          // is the sign's landmark (sharp: center of the inner
          // space; flat: center of the bulb; natural: center of
          // the opening), placed exactly on p.y, the note's line
          // or space, for every kind. The clearance above is the
          // same whatever the stem direction, so the rightmost
          // column always sits a constant margin from the head.
          drawGlyph(
            glyph,
            p.accidentalBaseX - headRx - halfWidth - clearance - p.accidentalColumn * staffSpace * ACCIDENTAL_COLUMN_SPACES,
            p.y,
            scaleX,
            scaleY,
            false,
            { forceOutline: true },
          );
          g.globalAlpha = 1;
        }
      });

      // Stems and flags. The flags are U+1D16E (combining flag-1)
      // and U+1D16F (flag-2, for a lone sixteenth), anchored at
      // the stem's end; stem-down flags mirror them. At
      // FLAG_SCALE_X / FLAG_SCALE_Y the eighth flag stands
      // about 2.04 staff spaces tall and 0.86 wide, its curve
      // opening naturally instead of reading as a thin hook
      // against the stem (pianist review, 2026-12-13,
      // mandatory fixes: natural flag shape).
      g.strokeStyle = colors.text;
      g.fillStyle = colors.text;
      g.globalAlpha = 0.92;
      // One stem per chord column, from the head farthest from
      // the stem end to the end: drawing it once per chord tone
      // stacked translucent strokes into a rough, darker pole in
      // dense chords (pianist review, 2026-12-13).
      for (const column of columns) {
        const head = column.notes[0];
        if (!head || column.durBeats >= 4) continue;
        if (head.x < clefColumn - rx * 3 || head.x > width + rx) continue;
        const farY = head.stemDown
          ? Math.min(...column.notes.map((p) => p.y))
          : Math.max(...column.notes.map((p) => p.y));
        g.lineWidth = stemThickness;
        g.beginPath();
        g.moveTo(head.stemX, farY);
        g.lineTo(head.stemX, head.stemEndY);
        g.stroke();
        const p = column.notes.find((note) => note.flagBearer) ?? head;
        if (p.note.durBeats <= 0.75 && !p.beamed && p.flagBearer) {
          drawGlyph(
            p.note.durBeats === 0.25 ? MUSIC_GLYPHS.flag2 : MUSIC_GLYPHS.flag,
            p.stemX,
            p.stemEndY,
            glyphScale * FLAG_SCALE_X,
            glyphScale * FLAG_SCALE_Y,
            p.stemDown,
          );
        }
      }
      // Beams: the primary beam joins every stem in the group; a
      // second beam joins adjacent sixteenths, and a sixteenth
      // beside a longer value gets the short stub beam pointing
      // toward that value (dotted eighth + sixteenth). The second
      // beam sits one beam-thickness plus a clear gap toward the
      // noteheads from the first, so the two never merge.
      for (const beamGroup of beamGroups) {
        const firstP = beamGroup[0]?.notes[0];
        const lastP = beamGroup[beamGroup.length - 1]?.notes[0];
        if (!firstP || !lastP) continue;
        const beamY1 =
          (beamGroup as NoteColumn[] & { beamY1?: number }).beamY1 ?? firstP.stemEndY;
        const slant = (beamGroup as NoteColumn[] & { slant?: number }).slant ?? 0;
        const thickness = staffSpace * 0.22;
        const dir = firstP.stemDown ? -1 : 1;
        const spanX = Math.max(1, lastP.stemX - firstP.stemX);
        const beamYAt = (x: number) => beamY1 + slant * ((x - firstP.stemX) / spanX);
        const drawBeam = (x1: number, x2: number, offset: number) => {
          g.beginPath();
          g.moveTo(x1, beamYAt(x1) + dir * offset);
          g.lineTo(x2, beamYAt(x2) + dir * offset);
          g.lineTo(x2, beamYAt(x2) + dir * (offset + thickness));
          g.lineTo(x1, beamYAt(x1) + dir * (offset + thickness));
          g.closePath();
          g.fill();
        };
        drawBeam(firstP.stemX - stemThickness / 2, lastP.stemX + stemThickness / 2, 0);
        const secondOffset = thickness + staffSpace * 0.17;
        beamGroup.forEach((column, i) => {
          const p = column.notes[0];
          if (!p || column.durBeats !== 0.25) return;
          const prev = beamGroup[i - 1];
          const next = beamGroup[i + 1];
          const nextP = next?.notes[0];
          if (next && nextP && next.durBeats === 0.25) {
            drawBeam(p.stemX - stemThickness / 2, nextP.stemX + stemThickness / 2, secondOffset);
          } else if (!(prev && prev.durBeats === 0.25)) {
            // Lone sixteenth in the group: stub toward its
            // neighbour (back toward the dotted eighth it
            // completes, or forward to the value after it).
            const stub = staffSpace * 0.8;
            if (prev) drawBeam(p.stemX + stemThickness / 2 - stub, p.stemX + stemThickness / 2, secondOffset);
            else if (next) drawBeam(p.stemX - stemThickness / 2, p.stemX - stemThickness / 2 + stub, secondOffset);
          }
        });
      }
      g.globalAlpha = 1;

      // Noteheads and augmentation dots: U+1D15D whole note,
      // U+1D157 void notehead for half notes, U+1D158 black
      // notehead otherwise, U+1D16D for the dot. The dot sits in a
      // space — above the line when the note is on a line.
      for (const p of placed) {
        if (p.x < clefColumn - rx * 3 || p.x > width + rx) continue;
        const headRx = p.headRx;
        const glyph =
          p.note.durBeats >= 4
            ? MUSIC_GLYPHS.wholeNote
            : p.note.durBeats >= 2
              ? MUSIC_GLYPHS.noteheadVoid
              : MUSIC_GLYPHS.noteheadBlack;
        const scaleX =
          p.note.durBeats >= 4
            ? wholeHeadScaleX
            : p.note.durBeats >= 2
              ? voidHeadScaleX
              : headScale;
        const scaleY =
          p.note.durBeats >= 4
            ? wholeHeadScaleY
            : p.note.durBeats >= 2
              ? voidHeadScaleY
              : headScale;
        g.fillStyle = colors.text;
        g.globalAlpha = 0.94;
        drawGlyph(glyph, p.headX, p.y, scaleX, scaleY, false, { forceOutline: true });
        g.globalAlpha = 1;
        if (p.note.durBeats === 0.75 || p.note.durBeats === 1.5 || p.note.durBeats === 3) {
          const onLine = p.step % 2 === 0;
          // Solid over the continuous pale trace beneath it.
          g.globalAlpha = 0.98;
          drawGlyph(
            MUSIC_GLYPHS.augmentationDot,
            p.headX + headRx + staffSpace * 0.42,
            onLine ? p.y - stepPx : p.y,
            glyphScale * 0.9,
          );
          g.globalAlpha = 1;
        }
      }

      // Ledger lines (加線), drawn after the noteheads so no
      // head, stem, or trace can cover them: every line a note
      // outside the staff needs, extending a definite 0.46
      // spaces past the head on both sides
      // (LEDGER_EXTENSION_SPACES), drawn at the staff lines'
      // own thickness and darkness, so it reads as one of the
      // staff's lines continued, not a darker dash. The line
      // through a note on a line passes exactly through its
      // head's center (p.y, unrounded — the same y the head
      // glyph is anchored at), so the pitch of a white head
      // below the staff can be counted from it. Where an
      // accidental stands left of the head, the line stops
      // short of the sign instead of crossing it.
      g.strokeStyle = colors.text;
      g.lineWidth = compact ? Math.max(1.12, staffSpace * 0.075) : 1;
      g.globalAlpha = compact ? 0.85 : 0.34;
      placed.forEach((p, index) => {
        if (p.x < clefColumn - rx * 3 || p.x > width + rx) return;
        const leftExtension = spelled.get(index)?.kind
          ? Math.min(
              LEDGER_EXTENSION_SPACES,
              ACCIDENTAL_CLEARANCE_SPACES - 0.08,
            )
          : LEDGER_EXTENSION_SPACES;
        for (const ledger of ledgerStepsFor(p.step, p.note.staff)) {
          const ly = ledger === p.step ? p.y : yForStep(ledger);
          g.beginPath();
          g.moveTo(p.headX - p.headRx - staffSpace * leftExtension, ly);
          g.lineTo(
            p.headX + p.headRx + staffSpace * LEDGER_EXTENSION_SPACES,
            ly,
          );
          g.stroke();
        }
      });
      g.globalAlpha = 1;

      // Ties between the pieces of one sounded note, on the side
      // opposite the stems: a tapered arc, thick in the middle and
      // pointed at the ends, as engraved. (Unicode's tie characters
      // U+1D175/U+1D176 are format controls with no glyph of their
      // own, so the arc itself is drawn.)
      g.fillStyle = colors.text;
      // A tie crossing a system break shows a half-tie stub at
      // each edge, as engraved: out of the last note of one row,
      // into the first note of the next.
      const drawTieStub = (p: PlacedNote, direction: "out" | "in") => {
        const dir = p.stemDown ? -1 : 1;
        const y = p.y + dir * ry * 0.5;
        const headEdge =
          direction === "out" ? p.headX + p.headRx * 0.62 : p.headX - p.headRx * 0.62;
        const farEdge =
          direction === "out"
            ? Math.min(width - 6, staffLineEndX - 2)
            : clefColumn + 4;
        if (Math.abs(farEdge - headEdge) < staffSpace * 0.4) return;
        const bulge = staffSpace * 0.42;
        const thickness = Math.max(1.1, staffSpace * 0.13);
        g.globalAlpha = 0.88;
        g.beginPath();
        g.moveTo(headEdge, y);
        g.quadraticCurveTo(
          (headEdge + farEdge) / 2,
          y + dir * (bulge + thickness),
          farEdge,
          y + dir * thickness * 0.4,
        );
        g.quadraticCurveTo(
          (headEdge + farEdge) / 2,
          y + dir * bulge,
          headEdge,
          y + dir * thickness,
        );
        g.closePath();
        g.fill();
        g.globalAlpha = 1;
      };
      for (let i = 0; i < placed.length; i++) {
        const p = placed[i];
        if (!p) continue;
        if (p.note.tieFromPrev && quantized.isFirstSystem === false) {
          const prev = placed.find(
            (other) =>
              other.note.tieToNext &&
              other.note.midi === p.note.midi &&
              other.note.staff === p.note.staff &&
              Math.abs(other.note.beatPos + other.note.durBeats - p.note.beatPos) < 1e-6,
          );
          if (!prev) drawTieStub(p, "in");
        }
        if (!p.note.tieToNext) continue;
        const next = placed.find(
          (other) =>
            other.note.tieFromPrev &&
            other.note.midi === p.note.midi &&
            other.note.staff === p.note.staff &&
            Math.abs(other.note.beatPos - (p.note.beatPos + p.note.durBeats)) < 1e-6,
        );
        if (!next) {
          if (quantized.isFinalSystem === false) drawTieStub(p, "out");
          continue;
        }
        const dir = p.stemDown ? -1 : 1;
        const headRx = p.headRx;
        const nextHeadRx = next.headRx;
        // Ends just beside the noteheads' sides, on the side
        // opposite the stems and clear of any ledger line through
        // the heads; the arc bulges away from the heads in
        // proportion to its span, capped so a long tie across a
        // barline stays a natural curve instead of a flat line
        // that could be mistaken for a ledger line.
        // Ends tucked against the noteheads' sides (not past
        // them), so even a short tie has span enough for a smooth
        // arc instead of a pointed ∨. Cubic curves with the
        // control points a quarter of the span in from each end
        // give the flat-topped, tapered shape of an engraved tie:
        // thick in the middle, pointed at the ends, bulging away
        // from the heads on the side opposite the stems.
        const y = p.y + dir * ry * 0.5;
        const x1 = p.headX + headRx * 0.62;
        const x2 = next.headX - nextHeadRx * 0.62;
        const span = Math.max(staffSpace * 0.6, x2 - x1);
        const bulge = Math.max(
          staffSpace * 0.34,
          Math.min(staffSpace * 0.72, span * 0.3),
        );
        const thickness = Math.max(1.1, staffSpace * 0.13);
        g.globalAlpha = 0.88;
        g.beginPath();
        g.moveTo(x1, y);
        g.bezierCurveTo(
          x1 + span * 0.28,
          y + dir * bulge,
          x2 - span * 0.28,
          y + dir * bulge,
          x2,
          y,
        );
        g.bezierCurveTo(
          x2 - span * 0.28,
          y + dir * (bulge - thickness),
          x1 + span * 0.28,
          y + dir * (bulge - thickness),
          x1,
          y,
        );
        g.closePath();
        g.fill();
      }
      g.globalAlpha = 1;

      // Rests in BOTH staves of the grand staff, as their Unicode
      // glyphs, sized and placed against the same staff space the
      // noteheads are figured from (a black head is one space tall
      // and about 1.1 spaces wide, at headScale = 0.925 of the
      // font's natural size), so a rest standing next to a quarter
      // note reads as the same size of sign:
      //  - whole rest (U+1D13B): its block hangs from the fourth
      //    line of its staff (the D5 line in the treble, F3 in the
      //    bass), top edge on the line;
      //  - half rest (U+1D13C): the block sits on the middle
      //    (third) line, bottom edge on the line. Both blocks
      //    are plainly horizontal; the whole is a little wider
      //    and thicker than the half (BLOCK_REST_SPACES), so
      //    size and hanging-versus-sitting together
      //    distinguish them at phone size; each leaves a clear
      //    gap to the opposite line of its space;
      //  - quarter (U+1D13D), eighth (U+1D13E), and sixteenth
      //    (U+1D13F) rests: ink centered exactly on the middle
      //    line. The quarter rest spans about 2.45 spaces —
      //    readable, well short of the staff's full height —
      //    the eighth about 1.7 with its dot in the space above
      //    the middle line, and the sixteenth about 2.6 with
      //    both dots distinct.
      // The blocks are the standard proportions
      // (BLOCK_REST_SPACES: whole 1.38 × 0.52, half
      // 1.22 × 0.46 spaces). Their glyphs carry a piece of staff
      // line through them (for text use); on a real staff that
      // piece would double-draw the line and hold the block a
      // hair off it, so it is clipped away and the anchor shifted
      // by the strip's half-thickness (12 glyph units) to put the
      // block's edge exactly on its line.
      // A whole-bar rest centers in the middle of its bar, between
      // the barlines (a whole note does not — it stands at its
      // start position). Any
      // other rest centers exactly on its beat position on the
      // shared grid — the same x a notehead starting on that beat
      // centers on in the other staff — never shifted into the
      // span it fills, which left a rest visibly right of the
      // note it shares a beat with. Each rest glyph's anchor
      // (glyphs.ts cx) is its ink center — the block's center for
      // whole/half rests, the sign's bounding-box center for
      // quarter/eighth/sixteenth — just as the notehead's anchor
      // is its center, so no per-glyph correction is needed for
      // the two centers to coincide.
      g.fillStyle = colors.text;
      // A staff with no notes at all in the whole span (a melody
      // heard on its own) keeps its rests — both staves are always
      // written — but lighter, so the empty staff reads as the
      // background it is rather than competing with the melody.
      // Block rests stay comparatively dark even there: a whole
      // rest is a small solid sign, and at the empty staff's old
      // alpha it washed out into a grey smudge.
      const staffHasNotes = {
        treble: quantized.notes.some((note) => note.staff === "treble"),
        bass: quantized.notes.some((note) => note.staff === "bass"),
      };
      // Block rests: 363 glyph units wide, 110 tall, at 250
      // units per staff space, scaled to BLOCK_REST_SPACES.
      const blockScale = (kind: "whole" | "half") => ({
        x: glyphScale * ((BLOCK_REST_SPACES[kind].width * 250) / 363),
        y: glyphScale * ((BLOCK_REST_SPACES[kind].height * 250) / 110),
      });
      const wholeBlock = blockScale("whole");
      const halfBlock = blockScale("half");
      // Wider than the widest block's half-width, so the clip
      // that removes the glyph's built-in staff-line strip
      // never shaves the block itself.
      const blockHalfW = staffSpace * 0.74;
      // Quarter/eighth/sixteenth rests share the notehead's
      // vertical scale; only the width is condensed.
      const restScaleX = glyphScale * 0.74;
      const restScaleY = headScale;
      for (const rest of quantized.rests) {
        // A whole-bar rest centers between its barlines as
        // actually drawn, including when the following bar
        // opens with an
        // accidental and its barline sits further left. Every
        // other rest centers on its beat position itself, the
        // notehead-center x for that beat.
        const barCenter = rest.wholeBar
          ? wholeBarRestCenterX({
              beatPos: rest.beatPos,
              // A whole-bar rest fills its bar whatever its
              // written duration says in this meter.
              durBeats: Math.max(
                rest.durBeats,
                quantized.beatsPerBar ?? rest.durBeats,
              ),
              beatsPerBar: quantized.beatsPerBar,
              firstDownbeatBeat: quantized.firstDownbeatBeat,
              endBeat: quantized.endBeat,
              xForBeat,
              barlineInset,
              barlineInsetFor,
              rightEdgeOffsetPx: finalBarlineCenterOffsetPx,
            })
          : null;
        const cx =
          barCenter ??
          (rest.wholeBar
            ? (xForBeat(rest.beatPos) - barlineInset +
                (xForBeat(rest.beatPos + rest.durBeats) - barlineInset)) /
              2
            : xForBeat(rest.beatPos));
        if (cx < clefColumn || cx > width) continue;
        // Block rests at full ink in either staff: they are
        // small solid signs, and any lightening washed out the
        // hanging/sitting distinction the reader needs.
        g.globalAlpha =
          rest.wholeBar || rest.durBeats >= 2
            ? 1
            : staffHasNotes[rest.staff]
              ? 0.9
              : 0.58;
        const hangStep = rest.staff === "treble" ? 36 : 24;
        const middleLineStep = rest.staff === "treble" ? 34 : 22;
        const middleY = yForStep(middleLineStep);
        if (rest.wholeBar || rest.durBeats >= 4) {
          const hangY = yForStep(hangStep);
          const vertical = blockRestVertical({
            kind: "whole",
            hangY,
            middleY,
            staffSpace,
          });
          g.save();
          g.beginPath();
          g.rect(
            cx - blockHalfW,
            vertical.topY,
            blockHalfW * 2,
            vertical.bottomY - vertical.topY + staffSpace * 0.1,
          );
          g.clip();
          drawGlyph(
            MUSIC_GLYPHS.wholeRest,
            cx,
            hangY - 12 * wholeBlock.y,
            wholeBlock.x,
            wholeBlock.y,
            false,
            { forceOutline: true },
          );
          g.restore();
          // Top edge on the line: the block hangs from it.
          // No wing line of its own — the staff line itself
          // is the line it hangs from (pianist review,
          // 2026-12-17: the added line read as a hat brim).
        } else if (rest.durBeats >= 2) {
          const vertical = blockRestVertical({
            kind: "half",
            hangY: yForStep(hangStep),
            middleY,
            staffSpace,
          });
          g.save();
          g.beginPath();
          g.rect(
            cx - blockHalfW,
            vertical.topY - staffSpace * 0.1,
            blockHalfW * 2,
            vertical.bottomY - vertical.topY + staffSpace * 0.1,
          );
          g.clip();
          drawGlyph(
            MUSIC_GLYPHS.halfRest,
            cx,
            middleY + 12 * halfBlock.y,
            halfBlock.x,
            halfBlock.y,
            false,
            { forceOutline: true },
          );
          g.restore();
          // Bottom edge on the line: the block sits on it,
          // with no added wing line (see whole rest above).
          if (rest.durBeats === 3) {
            drawGlyph(
              MUSIC_GLYPHS.augmentationDot,
              cx + staffSpace * 0.82,
              middleY - stepPx,
              glyphScale * 0.9,
            );
          }
        } else if (rest.durBeats >= 1) {
          // About 0.74 spaces wide and 2.45 tall
          // (QUARTER_REST_WIDTH_SPACES /
          // QUARTER_REST_HEIGHT_SPACES): readable beside a
          // quarter note without occupying the staff's full
          // height. Its center stays on the beat.
          drawGlyph(
            MUSIC_GLYPHS.quarterRest,
            cx,
            middleY,
            glyphScale * QUARTER_REST_SCALE_X,
            glyphScale * QUARTER_REST_SCALE_Y,
            false,
            { forceOutline: true, strokeUnits: QUARTER_REST_STROKE_UNITS },
          );
          if (rest.durBeats === 1.5) {
            drawGlyph(
              MUSIC_GLYPHS.augmentationDot,
              cx + staffSpace * 0.82,
              middleY - stepPx,
              glyphScale * 0.9,
            );
          }
        } else if (rest.durBeats >= 0.5) {
          drawGlyph(
            MUSIC_GLYPHS.eighthRest,
            cx,
            middleY,
            restScaleX,
            restScaleY,
            false,
            { forceOutline: true },
          );
          if (rest.durBeats === 0.75) {
            drawGlyph(
              MUSIC_GLYPHS.augmentationDot,
              cx + staffSpace * 0.62,
              middleY - stepPx,
              glyphScale * 0.9,
            );
          }
        } else {
          drawGlyph(
            MUSIC_GLYPHS.sixteenthRest,
            cx,
            middleY,
            restScaleX,
            restScaleY,
            false,
            { forceOutline: true },
          );
        }
      }
      g.globalAlpha = 1;

      // Final barline: thin line plus thick line
      // (FINAL_BARLINE_SPACES), drawn as rectangles at full
      // ink spanning the grand staff — treble top line to
      // bass bottom line — inset before the end of the grid
      // like every barline, the staff lines ending at its
      // thick right edge (pianist review, 2026-12-13,
      // mandatory fixes: the thin-plus-thick pair must read
      // unmistakably at phone size; the condensed glyph read
      // as one ordinary barline). A system that is not the
      // last ends with an ordinary barline instead — the
      // music continues on the next row.
      const endX = xForBeat(quantized.endBeat) - barlineInset;
      if (quantized.isFinalSystem === false) {
        g.fillStyle = colors.text;
        g.globalAlpha = 0.75;
        drawGlyph(
          MUSIC_GLYPHS.barline,
          endX,
          staffMidY,
          glyphScale,
          (staffBottomY - staffTopY) / 1000,
        );
        g.globalAlpha = 1;
      } else if (endX + staffSpace * 1.1 < width + staffSpace) {
        g.fillStyle = colors.text;
        g.globalAlpha = 1;
        const thinW = Math.max(1.5, staffSpace * FINAL_BARLINE_SPACES.thin);
        const gapW = staffSpace * FINAL_BARLINE_SPACES.gap;
        const thickW = Math.max(4.2, staffSpace * FINAL_BARLINE_SPACES.thick);
        g.fillRect(endX - thinW / 2, staffTopY, thinW, staffBottomY - staffTopY);
        g.fillRect(
          endX + thinW / 2 + gapW,
          staffTopY,
          thickW,
          staffBottomY - staffTopY,
        );
        g.globalAlpha = 1;
      }
    }

    // Clef column: brace, left barline, and the two clefs, repainted
    // over the bars. Glyph units: 250 per staff space, baseline on the
    // staff's bottom line, y up.
    g.fillStyle = colors.surface;
    g.fillRect(0, 0, clefColumn, height);
    // Redraw only the masked segment: redrawing the full width
    // double-strokes the translucent lines right of the clef
    // column, leaving a visible step in line darkness there.
    drawStaffLines(30, clefColumn - 0.5);

    const trebleBottomY = yForStep(TREBLE_LINES[0] ?? 30);
    const bassBottomY = yForStep(BASS_LINES[0] ?? 18);
    const trebleTopY = yForStep(TREBLE_LINES[TREBLE_LINES.length - 1] ?? 38);

    // Brace (U+1D114) spanning exactly treble top line to bass
    // bottom line — its ends on the outer lines, its cusp pointing
    // at the gap between the staves — then the opening barline
    // joining the two staves, then the clefs (U+1D11E / U+1D122).
    // The brace glyph's ink runs x 50..211, y 0..1000; it is drawn
    // about 0.9 staff spaces wide with its right edge meeting the
    // opening barline, with only a hair of outline stroke — an
    // engraved brace is a slender curve, and at 1.95 wide with a
    // heavy stroke it read as a thick bracket dominating the
    // clefs. Its cusp (the glyph's mid-height point) lands midway
    // between the staves.
    g.fillStyle = colors.text;
    g.globalAlpha = compact ? 1 : 0.45;
    const braceScaleX = glyphScale * 1.38;
    if (!singleStaff) {
    const braceInset = staffSpace * 0.16;
    drawGlyph(
      MUSIC_GLYPHS.brace,
      30 - 211 * braceScaleX,
      bassBottomY - braceInset,
      braceScaleX,
      (bassBottomY - trebleTopY - braceInset * 2) / 1000,
      false,
      { forceOutline: true, strokeUnits: 5 },
    );
    }
    // Opening barline: one clear vertical through both staves,
    // from the treble's top line to the bass's bottom line, its
    // left edge meeting the brace and the staff lines' start.
    // A single staff's barline spans just its five lines.
    const openingTopY = singleStaff === "bass" ? yForStep(26) : trebleTopY;
    const openingBottomY = singleStaff === "treble" ? trebleBottomY : bassBottomY;
    g.fillStyle = compact ? colors.text : colors.dim;
    g.globalAlpha = compact ? 1 : 0.55;
    g.fillRect(30, openingTopY, 2.8, openingBottomY - openingTopY);
    g.fillStyle = colors.text;
    g.globalAlpha = compact ? 1 : 0.48;
    // Treble: 250 glyph units per staff space with the baseline a hair
    // below the bottom line puts the spiral around the G line.
    if (singleStaff !== "bass") {
      drawGlyph(MUSIC_GLYPHS.trebleClef, 34, trebleBottomY + staffSpace * 0.08, glyphScale);
    }
    // Bass: the dots' centers are 220 glyph units apart and their
    // midpoint is at glyph y=644.5; put the midpoint exactly on the
    // F line (step 24) with the dots flanking it in its two spaces.
    if (singleStaff !== "treble") {
      const bassScale = glyphScale * 1.06;
      drawGlyph(MUSIC_GLYPHS.bassClef, 34, yForStep(24) + 644.5 * bassScale, bassScale);
    }
    g.globalAlpha = 1;

    if (
      compact &&
      quantized?.beatsPerBar != null &&
      quantized.showTimeSignature !== false
    ) {
      // Time-signature digits: the music font's own digit
      // outlines, sized as engraved so one digit sits inside
      // its half of the staff (the upper digit in the upper
      // half, the lower digit in the lower half, in BOTH
      // staves, the middle line the border between them).
      // The reserve (timeSigReserveSpaces) and the rightward
      // shift below keep clear air between the bass clef's
      // two dots and the digits. The outlines are forced
      // because the digits served beside Noto Music sit on a
      // different baseline (see drawGlyph).
      const sigX = clefColumn - timeSigWidth / 2;
      // Ordinary black, full ink: a time signature is notation,
      // not a caption (pianist review, 2026-12-13).
      g.fillStyle = colors.text;
      g.globalAlpha = 1;
      const drawTimeSigNumber = (value: number, centerY: number) => {
        const digits = String(value).split("");
        digits.forEach((digit, i) => {
          const glyph = TIME_SIG_DIGITS[Number(digit)];
          if (!glyph) return;
          // Lightly stroked as well as filled, for the weight
          // of an engraved time-signature number.
          drawGlyph(
            glyph,
            sigX + (i - (digits.length - 1) / 2) * staffSpace * 1.08,
            centerY,
            // Digit ink is about 735 units tall and 552 wide.
            // TIME_SIG_DIGIT_SCALE_Y makes it about 1.69 spaces
            // tall, centered exactly in its half of the staff
            // (centers at 1.0 / 3.0 spaces), with margin inside
            // the outer and middle lines in both staves — the
            // lower bass digit ends clearly above the bottom
            // line, never crossing it.
            glyphScale * TIME_SIG_DIGIT_SCALE_X,
            glyphScale * TIME_SIG_DIGIT_SCALE_Y,
            false,
            { forceOutline: true, strokeUnits: TIME_SIG_DIGIT_STROKE_UNITS },
          );
        });
      };
      for (const topStep of singleStaff === "treble" ? [38] : singleStaff === "bass" ? [26] : [38, 26]) {
        const topY = yForStep(topStep);
        // The written signature: 2/2 draws 2 over 2, not the
        // four quarter units its bar spans.
        drawTimeSigNumber(
          quantized.timeSigNumerator ?? quantized.beatsPerBar,
          topY + staffSpace * TIME_SIG_CENTERS_SPACES.upper,
        );
        // Each digit sits inside its own half of the staff,
        // centered at 1.0 / 3.0 spaces with the middle line
        // as the border, so neither digit crosses an outer
        // line — above all the bass staff's bottom line.
        drawTimeSigNumber(
          quantized.timeSigDenominator ?? 4,
          topY + staffSpace * TIME_SIG_CENTERS_SPACES.lower,
        );
      }
      g.globalAlpha = 1;
    }
    // Bar numbers in the top lane, measured once so the
    // numbers draw from one set of measurements. (The field
    // names keep "pill" from the earlier circled design; no
    // number is circled now.)
    // One size and one baseline for every bar number, so the
    // row of numbers sits on a single line above the staff
    // whatever the bar widths (pianist review, 2026-12-13).
    const barNumberFontPx = Math.round(
      Math.max(12, Math.min(14, staffSpace * 0.92)),
    );
    const barNumberPills: {
      x: number;
      label: string;
      fontPx: number;
      textW: number;
      pillLeft: number;
      pillRight: number;
    }[] = [];
    if (compact && quantized?.beatsPerBar != null) {
      for (
        let bar = quantized.firstDownbeatBeat;
        bar < quantized.endBeat - 1e-6;
        bar += quantized.beatsPerBar
      ) {
        const number =
          barNumberAtBeat(bar, quantized.beatsPerBar, quantized.firstDownbeatBeat) +
          quantized.barNumberOffset;
        // Every complete bar is numbered, the first included
        // (the tempo mark sits in its own lane above): with bar 1
        // unnumbered, counting to the final bar — and trusting
        // that its number is the number the words name — took
        // a leap (pianist review, 2026-12-13). A pickup before
        // the first downbeat stays unnumbered, as engraved.
        // The number's left edge aligns with its bar's left
        // end — the barline as actually drawn, every number
        // the same way (pianist review, 2026-12-13, mandatory
        // fixes). The first bar has no drawn barline past the
        // clefs, so its virtual barline is the plain inset
        // before its first beat, even when that beat opens
        // with an accidental whose room would otherwise drag
        // the number left into the time signature.
        const x = barNumberX({
          barBeat: bar,
          xForBeat,
          barlineInsetFor:
            bar <= 1e-6 ? () => barlineInset : barlineInsetFor,
        });
        if (x < 20 || x > width - 4) continue;
        // Printed-score size, phone-first: about one staff
        // space tall, capped so a tall card cannot blow the
        // numbers back up into badges (on a real phone the
        // earlier 18-19px circled numbers dominated the staff,
        // user 2026-12-13). Every number the same size and
        // dress, the first included (pianist review,
        // 2026-12-13: bar 1 alone circled read as a different
        // kind of mark from the rest).
        const fontPx = barNumberFontPx;
        g.font = `italic 700 ${fontPx}px Georgia, "Times New Roman", serif`;
        const label = `${number}`;
        const textW = g.measureText(label).width;
        barNumberPills.push({
          x,
          label,
          fontPx,
          textW,
          pillLeft: x - 4,
          pillRight: x + textW + 4,
        });
      }
    }
    if (compact && quantized && quantized.showTempoMark !== false) {
      // Tempo mark above the staff: a quarter note (U+1D15F) and
      // the estimated BPM, small and aligned above the first note
      // like the top-left of a score, in its own lane over the
      // bar numbers so it clears both them and the clef's top
      // (the treble clef reaches above the staff at the left
      // edge). Retake takes suppress it (sliceQuantizedSystem),
      // so it never sits over a returned-to bar's number.
      const bpmLabel = `${Math.round(60 / quantized.beatSec)}`;
      g.font = `700 ${Math.round(Math.max(12, Math.min(15, staffSpace * 0.78)))}px Georgia, "Times New Roman", serif`;
      // Above the first note, in the tempo lane over the bar
      // numbers: no sideways stepping to dodge bar number 1,
      // which is what landed the mark on the treble clef's
      // top (user phone screenshot, 2026-12-17). The lane
      // keeps it clear of the numbers below and the clef top
      // under them, and it stays at the head of the score,
      // where a tempo mark belongs — never walked right past
      // later bar numbers, where it read as a tempo change.
      const markX = scoreX0 - staffSpace * 0.3;
      const markY = hasTempoLane ? TEMPO_MARK_Y : TOP_LANE_BOTTOM_Y - 6;
      g.fillStyle = colors.text;
      g.globalAlpha = 0.92;
      // The music font's quarter note, outline-drawn, sized to
      // fit inside the top lane: at 0.34 it stands about 1.4
      // spaces tall, head to stem tip — a printed tempo mark's
      // proportion — and neither its stem nor its head reaches
      // down into the notation (at 0.48 above the staff it was
      // hidden behind the first high note).
      drawGlyph(MUSIC_GLYPHS.quarterNote, markX, markY, glyphScale * 0.34, undefined, false, {
        forceOutline: true,
      });
      // The equals sign is drawn as two bars, not set as text: at
      // this size a text "=" collapsed into a hyphen and the mark
      // read as ♩-113. ♩ = 113, with air on both sides.
      const eqX = markX + staffSpace * 0.62;
      const eqW = staffSpace * 0.44;
      const eqT = Math.max(1.2, staffSpace * 0.085);
      g.fillRect(eqX, markY - staffSpace * 0.14, eqW, eqT);
      g.fillRect(eqX, markY + staffSpace * 0.14 - eqT, eqW, eqT);
      g.font = `700 ${Math.round(Math.max(12, Math.min(15, staffSpace * 0.78)))}px Georgia, "Times New Roman", serif`;
      g.textAlign = "left";
      g.textBaseline = "middle";
      g.fillText(bpmLabel, eqX + eqW + staffSpace * 0.26, markY + 1);
      g.globalAlpha = 1;
    }

    if (compact && quantized?.beatsPerBar != null) {
      // Bar numbers above the staff, one at the start of every
      // complete bar, in the same counting the coaching words use
      // (first complete bar = 1; a pickup before it is unnumbered,
      // as engraved). Without them a place could only be called
      // 「後半のあたり」 and the player could not find it in the
      // score they were shown. The first complete bar carries
      // its number too, so the count runs unbroken to the final
      // bar. Set
      // boldly in the full text color at printed-score size,
      // with a surface-colored halo that knocks the pale trace
      // out behind the digits where a very high note's band
      // still reaches them, so the number reads first without
      // a badge around it. Every number dressed the same and
      // set just inside its bar's start, the first included
      // — circling bar 1 alone made it read as a
      // different kind of mark (pianist review, 2026-12-13),
      // and circling them all dominated the staff on a phone
      // (user, 2026-12-13).
      g.textAlign = "left";
      // Shared alphabetic baseline: every digit's foot on the
      // same line, not centered per-glyph.
      g.textBaseline = "alphabetic";
      const numberY = barNumberBaselineY(hasTempoLane);
      for (const pill of barNumberPills) {
        const { x, label, fontPx } = pill;
        g.font = `italic 700 ${fontPx}px Georgia, "Times New Roman", serif`;
        g.globalAlpha = 0.9;
        g.strokeStyle = colors.surface;
        g.lineWidth = 3;
        g.lineJoin = "round";
        g.strokeText(label, x, numberY);
        g.globalAlpha = 1;
        g.fillStyle = colors.text;
        g.fillText(label, x, numberY);
      }
      g.globalAlpha = 1;
    }

    // Playhead and the current pitch dot (practice flow only).
    if (!compact) {
      g.strokeStyle = colors.accent;
      g.globalAlpha = 0.45;
      g.lineWidth = 1;
      g.beginPath();
      g.moveTo(playheadX, 4);
      g.lineTo(playheadX, height - 4);
      g.stroke();
      g.globalAlpha = 1;
    }
    if (active && current?.midi != null) {
      g.beginPath();
      g.arc(playheadX, yFor(current.midi), 4.6, 0, Math.PI * 2);
      g.fillStyle = colorFor(current.midi);
      g.fill();
      g.lineWidth = 2;
      g.strokeStyle = colors.surface;
      g.stroke();
    }
  }, [active, compact, quantized, musicFontReady, staffGapSteps, singleStaff, pxPerUnit, stepRange, fitScale, fitToWidth]);

  useEffect(() => {
    const onResize = () => draw();
    window.addEventListener("resize", onResize);
    // The container itself changes height when the phase changes
    // (practice <-> feedback) without any window resize. Without
    // redrawing then, the old bitmap is stretched by CSS into the
    // new box and the clefs and staff come out squashed flat — the
    // feedback screen showed exactly that. Observe the canvas box
    // and repaint at the true size whenever it changes.
    const canvas = canvasRef.current;
    const observer =
      canvas && typeof ResizeObserver !== "undefined"
        ? new ResizeObserver(() => draw())
        : null;
    if (canvas && observer) observer.observe(canvas);
    if (!active) {
      draw();
      return () => {
        window.removeEventListener("resize", onResize);
        observer?.disconnect();
      };
    }
    let raf = 0;
    const loop = () => {
      raf = requestAnimationFrame(loop);
      draw();
    };
    loop();
    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener("resize", onResize);
      observer?.disconnect();
    };
  }, [active, compact, draw, live]);

  const hasPitch =
    live?.history.some((point) => point.midi != null || point.midis.length > 0) ?? false;

  // Chevron buttons below the card — never over the staff,
  // where they hid notes at the scroll edge — scroll to the
  // next bar boundary when tapped, and a clear fade at the
  // edge the score continues past. At the scroll edge symbols
  // and bar numbers were cut clean in half and read as broken
  // notation or as the end of the piece (pianist review,
  // 2026-12-13); when scrolling stops near a bar boundary the
  // score settles onto it (below), so at rest heads and
  // numbers are whole. The edge fade is narrow and mostly
  // opaque — a clean clip, not a wide band of grey
  // half-notes (pianist review, 2026-12-13) — and marks
  // "the score continues this way" while it is moving or
  // resting mid-bar.
  const [scrollHint, setScrollHint] = useState({ left: false, right: false });
  const snapTimerRef = useRef<number | null>(null);
  const scrollableScore =
    compact && contentW != null && viewportW > 0 && contentW > viewportW + 4;
  useEffect(() => {
    if (compact) {
      setScrollHint({ left: false, right: contentW != null && viewportW > 0 && contentW > viewportW + 4 });
    }
  }, [compact, contentW, viewportW]);

  return (
    <section
      className={
        compact
          ? "mt-1 flex w-full shrink-0 flex-col"
          : "mt-1 flex max-h-[min(42dvh,340px)] min-h-0 w-full max-w-2xl flex-1 flex-col"
      }
      aria-label="五線の上の音の高さの流れ"
    >
      {!compact && (
        <div className="flex h-6 shrink-0 items-center justify-between px-1">
          <p className="min-w-0 flex-1 truncate text-right text-[13px] tabular-nums text-[var(--accent)]">
            {noteLabel ? `今の音 ${noteLabel} あたり` : ""}
          </p>
        </div>
      )}
      <div
        ref={setOuterEl}
        className={`relative overflow-hidden bg-[var(--surface)] ${
          compact
            ? // Phone-first score height: with the three-and-a-
              // half-bars-across horizontal scale, this keeps
              // the staff space in proportion to the note
              // spacing (heads neither crowding nor dwarfing
              // the bars) and leaves the coaching words on the
              // first screen. The caption sits below this box,
              // outside its height, so folding it open never
              // shrinks the staff. The height came down with
              // the tighter top lane (stepRange), so the staff
              // space stays the same while the bar numbers sit
              // close above the staff and the empty card below
              // the bass staff shrinks.
              "h-[clamp(216px,25dvh,260px)] shrink-0 rounded-2xl"
            : "min-h-0 flex-1 rounded-3xl"
        }`}
        style={
          compact && compactHeightPx != null
            ? { height: compactHeightPx }
            : undefined
        }
      >
        {compact ? (
          // Feedback: one grand staff per take, scrolling
          // sideways (the written score, or the raw trace alone
          // when no tempo was read). pan-x pan-y lets the
          // browser pick the dominant direction, so vertical
          // page scrolling still works from the staff.
          <div
            ref={scrollRef}
            tabIndex={0}
            role="region"
            aria-label="記譜した楽譜。横にスクロールして全体を辿れます"
            className="h-full overflow-x-auto overflow-y-hidden"
            style={{
              touchAction: "pan-x pan-y",
              overscrollBehaviorX: "contain",
              scrollSnapType: "x proximity",
              scrollPaddingLeft: SCROLL_SNAP_PADDING_PX,
            }}
            onScroll={(event) => {
              const el = event.currentTarget;
              setScrollHint({
                left: el.scrollLeft > 4,
                right: el.scrollLeft < el.scrollWidth - el.clientWidth - 4,
              });
              // Settle onto the nearest bar boundary once the
              // scroll stops, if one is close: CSS proximity
              // snapping alone left noteheads and bar numbers
              // cut in half at the edge. The threshold keeps a
              // deliberate rest inside a bar wider than the
              // viewport from being yanked away.
              if (snapTimerRef.current != null) {
                window.clearTimeout(snapTimerRef.current);
              }
              snapTimerRef.current = window.setTimeout(() => {
                const nearest = snapPositions.reduce(
                  (best, x) =>
                    Math.abs(x - el.scrollLeft) < Math.abs(best - el.scrollLeft)
                      ? x
                      : best,
                  snapPositions[0] ?? 0,
                );
                const distance = Math.abs(nearest - el.scrollLeft);
                if (distance > 2 && distance <= 120) {
                  el.scrollTo({ left: nearest, behavior: "smooth" });
                }
              }, 160);
            }}
          >
            <div
              className="relative h-full"
              style={{ width: contentW != null ? `${contentW}px` : "100%" }}
            >
              <canvas ref={canvasRef} className="h-full w-full" aria-hidden />
              {snapXs.map((x) => (
                <div
                  key={x}
                  aria-hidden
                  className="pointer-events-none absolute top-0 bottom-0 w-px"
                  style={{ left: x, scrollSnapAlign: "start" }}
                />
              ))}
              {children}
            </div>
          </div>
        ) : (
          <>
            <canvas ref={canvasRef} className="h-full w-full" aria-hidden />
            {!hasPitch && placeholder && (
              <p className="pointer-events-none absolute inset-0 flex items-center justify-center px-6 pl-[clamp(92px,26%,128px)] text-center text-sm text-[var(--dim)]">
                {placeholder}
              </p>
            )}
            {children}
          </>
        )}
        {/* Edge fades only: no chevron badge over the staff,
            where it covered noteheads at the scroll edge
            (pianist review, 2026-12-13, mandatory fixes).
            The scroll buttons live below the card, and the
            narrow fade plus the snap resting places say the
            score continues this way. */}
        {compact && scrollHint.left && (
          <div
            aria-hidden
            className="pointer-events-none absolute top-0 bottom-0 left-0"
            style={{
              width: SCROLL_EDGE_FADE_PX,
              background:
                "linear-gradient(to right, var(--surface) 0%, var(--surface) 58%, color-mix(in srgb, var(--surface) 82%, transparent) 82%, transparent 100%)",
            }}
          />
        )}
        {compact && scrollHint.right && (
          <div
            aria-hidden
            className="pointer-events-none absolute top-0 right-0 bottom-0"
            style={{
              width: SCROLL_EDGE_FADE_PX,
              background:
                "linear-gradient(to left, var(--surface) 0%, var(--surface) 58%, color-mix(in srgb, var(--surface) 82%, transparent) 82%, transparent 100%)",
            }}
          />
        )}
      </div>
      {(caption || scrollableScore) && (
        <div className="flex shrink-0 items-start gap-2 px-1 pt-1.5">
          <div className="min-w-0 flex-1">
            {caption &&
              (caption.detail ? (
                <details className="text-xs leading-relaxed text-[var(--dim)]">
                  <summary className="cursor-pointer">
                    {caption.summary}
                    <span className="ml-1 whitespace-nowrap font-medium text-[var(--accent)]">
                      詳しく
                    </span>
                  </summary>
                  <p className="mt-1">{caption.detail}</p>
                </details>
              ) : (
                <p className="text-xs leading-relaxed text-[var(--dim)]">
                  {caption.summary}
                </p>
              ))}
          </div>
          {scrollableScore && (
            <div className="flex shrink-0 gap-1.5">
              <button
                type="button"
                aria-label="楽譜を前の小節へ戻す"
                disabled={!scrollHint.left}
                className="flex h-8 w-9 items-center justify-center rounded-full bg-[var(--surface-2)] text-base text-[var(--dim)] disabled:opacity-30"
                onClick={() => {
                  const el = scrollRef.current;
                  if (!el) return;
                  const target = [...snapPositions]
                    .reverse()
                    .find((x) => x < el.scrollLeft - 8);
                  el.scrollTo({ left: target ?? 0, behavior: "smooth" });
                }}
              >
                ‹
              </button>
              <button
                type="button"
                aria-label="楽譜を次の小節へ進める"
                disabled={!scrollHint.right}
                className="flex h-8 w-9 items-center justify-center rounded-full bg-[var(--surface-2)] text-base text-[var(--dim)] disabled:opacity-30"
                onClick={() => {
                  const el = scrollRef.current;
                  if (!el) return;
                  const target = snapPositions.find(
                    (x) => x > el.scrollLeft + 8,
                  );
                  el.scrollTo({
                    left: target ?? el.scrollWidth - el.clientWidth,
                    behavior: "smooth",
                  });
                }}
              >
                ›
              </button>
            </div>
          )}
        </div>
      )}
    </section>
  );
}

