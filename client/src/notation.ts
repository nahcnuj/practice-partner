// Notation rules for the feedback score: detected notes quantized
// onto the estimated beat grid and written as notation.
//
// This module is deliberately free of React and of any package
// import — it only reads the FeatureSummary type from audio.ts —
// so the regression tests in tests/ can import quantizeNotes
// directly in CI, where the Muse space SDK (a local file:
// dependency of the app) is not available. GrandStaff.tsx draws
// what this module decides; the engraving (spacing, glyphs,
// stems, beams, ties as drawn) stays there.
//
// Standing rule (user, 2026-12-13): whenever the score component
// changes — this file included — a professional-pianist reviewer
// must look at rendered screenshots before the change ships.
// See AGENTS.md.

import type { FeatureSummary, Retake } from "./audio";
import { barNumberAtBeat, meterNumerator, musicalBeat } from "../../server/src/measures";

// Feedback score: the detected notes quantized onto the estimated beat
// grid and written as notation — proper note values (dotted notes,
// ties across barlines and across the half-bar in 4/4), rests in the
// gaps, beamed eighths, accidentals, and, when a meter was read,
// a time signature and barlines. Everything here is an estimate; the
// caption says so, and hedges by the reading's confidence. A
// low-confidence reading (weak or even accents leaning on the 4/4
// prior, see estimateMeter in audio.ts) is still written with
// barlines: a score without them is unreadable, and the caption —
// not missing barlines — is where the uncertainty belongs. The raw
// pitch trace stays underneath, pale and thick — up to about
// two-thirds of a staff space. The trace is the raw detected
// pitch, so it runs continuously wherever the sound continued,
// including under augmentation dots; the dots are drawn over it
// afterwards and stay readable because the trace is pale.
export type StaffKind = "treble" | "bass";

export interface NotationNote {
  midi: number;
  staff: StaffKind;
  start: number; // session-relative seconds
  beatPos: number; // beats from the first note
  durBeats: number; // a single written value: 0.25, 0.5, 0.75, 1, 1.5, 2, 3, or 4
  // Where the detection actually sat, in beats, before snapping:
  // the raw pitch trace is warped through these anchors so a
  // recorded sound starts under its own notehead instead of at
  // its raw, slightly early-or-late, time-proportional place.
  rawBeatPos: number;
  rawDurBeats: number;
  tieFromPrev: boolean;
  tieToNext: boolean;
}
export interface NotationRest {
  staff: StaffKind;
  start: number;
  beatPos: number;
  durBeats: number;
  wholeBar: boolean;
}
export interface QuantizedOverlay {
  notes: NotationNote[];
  rests: NotationRest[];
  beatSec: number;
  origin: number;
  /** Quarter-note units per bar (4 for both 4/4 and 2/2). */
  beatsPerBar: number | null;
  /** Written time signature numerator/denominator (2/2, 3/4, …). */
  timeSigNumerator: number | null;
  timeSigDenominator: number | null;
  /**
   * Added to locally counted bar numbers to get the number
   * printed over the bar. Non-zero for a retake segment, whose
   * bars keep the numbers they had on the first pass.
   */
  barNumberOffset: number;
  // Layout grouping even when no meter was estimated (4-beat groups,
  // but no barlines or time signature are drawn then).
  layoutBeatsPerBar: number;
  /**
   * System (段) rendering flags, set by sliceQuantizedSystem when
   * the score wraps onto several grand-staff rows instead of one
   * horizontally scrolling strip. Absent means the whole score is
   * one system: time signature and tempo mark shown, final
   * barline at the end. Later systems repeat the clefs only, as
   * engraved, and end with an ordinary barline.
   */
  /**
   * One staff only (a vocal melody): every note/rest sits on this
   * staff, stem direction follows the note farthest from the
   * middle line (no grand-staff C5 override), and stems are not
   * stopped at the gap toward a second staff that is not drawn.
   */
  singleStaff?: StaffKind;
  showTimeSignature?: boolean;
  showTempoMark?: boolean;
  isFirstSystem?: boolean;
  isFinalSystem?: boolean;
  // Beat position of the first downbeat (0 when the first note is the
  // downbeat, >0 for a pickup). Barlines sit every beatsPerBar from
  // there. Meaningless when beatsPerBar is null.
  firstDownbeatBeat: number;
  endBeat: number;
}

// The feedback score's standard size, phone-first (user,
// 2026-12-13, on a real phone: at the earlier two-bars-across
// size the score felt too large and only a couple of bars were
// visible; 2026-12-17, after the phrase systems shrank: the
// result score was still large): a bar of nothing but quarter
// notes in 4/4 is sized so that about three and a half such
// bars fit the width of a portrait (縦長) phone, past the clef
// and time signature — roughly a fifth smaller than the
// 2.85-bars scale it replaces. That is the reference scale
// for the whole score — a bar with finer notes still takes
// the wider spacing its contents need (see scoreLayout in
// GrandStaff.tsx), it just does so at this same px-per-unit,
// and a longer score scrolls sideways instead of shrinking.
// The staff height shrinks with it (GrandStaff's compact
// card), so noteheads keep their proportion to the spacing
// instead of crowding. The scale follows the viewport width
// only within a band: never so small that a narrow phone
// loses readable noteheads, and never so large that a
// landscape or desktop width blows a quarter-note bar up —
// there, more bars simply fit, at the same engraved size.
export const QUARTER_ONLY_BAR_UNITS = 3.22; // 4 beats × 0.78 units + 0.1 trail pad

// Ideal horizontal spacing by written value (user, 2026-12-13,
// sharing standard engraving practice): a note's width is NOT
// proportional to its duration — in MuseScore's default a half
// note takes 1.5× a quarter note's width, not 2×, and each
// doubling of duration multiplies the spacing by that same 1.5
// (the spacing ratio), so a whole note is 2.25 quarters wide and
// a dotted half about 1.9. The score scrolls sideways, so no bar
// is stretched to a right edge and this ratio can be the initial
// width every value asks for. It is only the initial width:
// scoreLayout in GrandStaff.tsx widens any segment whose ink
// (noteheads, accidental columns, dots, displaced heads) needs
// more room, which at this scale is what governs values shorter
// than a quarter — an eighth's ideal 0.52 units is less than a
// notehead's own width, so eighths and sixteenths keep the
// head-clearance minima they already had. The quarter anchor
// itself is the portrait scale above: a quarter-only bar still
// fits about two and a half to a portrait phone.
export const QUARTER_SPACING_UNITS = 0.78;
export const SPACING_RATIO_PER_DOUBLING = 1.5;
export function idealSpacingUnits(durBeats: number): number {
  return (
    QUARTER_SPACING_UNITS *
    Math.pow(SPACING_RATIO_PER_DOUBLING, Math.log2(Math.max(durBeats, 0.25)))
  );
}
const SCORE_CLEF_RESERVE_PX = 124; // brace + clefs + time signature + first-note inset
const SCORE_PX_PER_UNIT_MIN = 19;
const SCORE_PX_PER_UNIT_MAX = 25;
export function scorePxPerUnit(viewportW: number): number {
  const usableW = (viewportW > 0 ? viewportW : 350) - SCORE_CLEF_RESERVE_PX;
  const threeAndHalfQuarterBars = usableW / (3.55 * QUARTER_ONLY_BAR_UNITS);
  return Math.min(
    SCORE_PX_PER_UNIT_MAX,
    Math.max(SCORE_PX_PER_UNIT_MIN, threeAndHalfQuarterBars),
  );
}

// Written notation for the feedback screen, following ordinary score
// conventions for a grand staff:
//  - each note belongs to one staff (middle C and above: treble,
//    below: bass), and BOTH staves are filled for the whole span —
//    wherever a staff has no note, it has rests, including whole-bar
//    rests in empty bars;
//  - a note that fills a whole 4/4 bar is one whole note, never two
//    tied half notes; ties are only for values that cross a barline
//    or cannot be written as a single value at that position;
//  - dotted values only where they do not hide a beat that notation
//    keeps visible (no dotted quarter starting on beat 2 of 4/4,
//    no half note starting on beat 2 or 4 of 4/4, and so on);
//  - rests show the beats: a two-beat (half) rest only on beat 1
//    or 3 of a written 4/4, and a whole-bar rest only when a meter
//    is written; with no meter read (no barlines drawn) a long
//    silence is quarter rests, one per beat, never a half or
//    whole rest implying a bar that was not established.
export function quantizeNotes(
  features: FeatureSummary,
  options: { barNumberOffset?: number } = {},
): QuantizedOverlay | null {
  if (features.tempoBpm == null || features.notes.length < 2) return null;
  const beatSec = 60 / features.tempoBpm;
  const first = features.notes[0];
  if (!first) return null;
  const origin = first.start;
  // Any meter reading is written, whatever its confidence: the
  // caption hedges weak readings, but the barlines stay so the
  // score can be read. Null means no meter could be read at all.
  const beatsPerBar = features.meter ? features.meter.beatsPerBar : null;
  const layoutBeatsPerBar = beatsPerBar ?? 4;
  const phase = features.meter?.phase ?? 0;
  const firstDownbeatBeat =
    beatsPerBar != null ? (beatsPerBar - (phase % beatsPerBar)) % beatsPerBar : 0;

  const posInBar = (beatPos: number): number =>
    (((beatPos - firstDownbeatBeat) % layoutBeatsPerBar) + layoutBeatsPerBar) %
    layoutBeatsPerBar;
  const isIntegerBeat = (beatPos: number) => Math.abs(beatPos - Math.round(beatPos)) < 1e-6;

  // Split points inside (start, end): barlines only. The half-bar of
  // 4/4 is handled by the value rules below, not by splitting — the
  // old half-bar split is what turned a whole-bar note into two tied
  // half notes.
  const splitPoints = (start: number, end: number): number[] => {
    const points: number[] = [];
    for (let bar = firstDownbeatBeat; bar < end; bar += layoutBeatsPerBar) {
      if (bar > start && bar < end) points.push(bar);
    }
    return points;
  };

  // Decompose one segment (already split at barlines) into written
  // values, largest first, each only where notation allows it at
  // that position in the bar.
  const decompose = (start: number, end: number, forRest: boolean): number[] => {
    const values: number[] = [];
    let pos = start;
    while (end - pos > 1e-6) {
      const remaining = end - pos;
      const inBar = posInBar(pos);
      const onBeat = isIntegerBeat(pos);
      const onHalfBeat = Math.abs(pos * 2 - Math.round(pos * 2)) < 1e-6;
      let value: number;
      if (forRest) {
        // Rests keep the beats visible: a two-beat (half) rest only
        // on beat 1 or 3 of a written 4/4 — it means "half the
        // bar", so when no meter was read and no barlines are
        // drawn it would claim a bar that is not there; a long
        // silence is then written as quarter rests, one per beat.
        // (The whole-bar rest in addRests is likewise gated on a
        // written meter.) A dotted-eighth rest only on a beat,
        // and below the beat only eighth and sixteenth rests.
        if (remaining >= 2 && beatsPerBar === 4 && inBar % 2 === 0 && onBeat) {
          value = 2;
        } else if (remaining >= 1 && onBeat) {
          value = 1;
        } else if (remaining >= 0.75 && onBeat) {
          value = 0.75;
        } else if (remaining >= 0.5 && onHalfBeat) {
          value = 0.5;
        } else {
          value = 0.25;
        }
      } else if (remaining >= 4 && layoutBeatsPerBar === 4 && inBar === 0) {
        value = 4; // whole note filling the bar — not half + half tied
      } else if (remaining >= 3 && layoutBeatsPerBar >= 3 && inBar === 0) {
        value = 3; // dotted half (the whole bar in 3/4)
      } else if (
        remaining >= 2 &&
        onBeat &&
        (layoutBeatsPerBar === 4
          ? inBar % 2 === 0
          : layoutBeatsPerBar === 3
            ? inBar <= 1
            : inBar === 0)
      ) {
        value = 2;
      } else if (
        remaining >= 1.5 &&
        onBeat &&
        !(layoutBeatsPerBar === 4 && inBar === 1) &&
        !(layoutBeatsPerBar === 3 && inBar === 1)
      ) {
        value = 1.5;
      } else if (remaining >= 1 && onBeat) {
        value = 1;
      } else if (remaining >= 0.75 && onBeat) {
        // Dotted eighth on the beat, its sixteenth completing the
        // beat — written as one value, not eighth tied to sixteenth.
        value = 0.75;
      } else if (remaining >= 0.5 && onHalfBeat) {
        // Off the beat, an eighth up to the next beat first: a
        // quarter starting on the second half of a beat would hide
        // the beat it crosses.
        value = 0.5;
      } else {
        value = 0.25;
      }
      value = Math.min(value, remaining);
      values.push(value);
      pos += value;
    }
    return values;
  };

  // Snap starts and durations to the quarter-beat (sixteenth) grid,
  // so sixteenth-note figures and dotted-eighth + sixteenth pairs
  // are written as played; a note never sounds past the next
  // note's start in this single-voice writing. The snap leans
  // toward the half-beat grid: a start only lands on a sixteenth
  // position (.25/.75) when the detection is actually close to
  // one, because onset stamps lag the attack a little and a plain
  // quarter-beat snap turned that lag into sixteenth rests before
  // ordinary quarter notes.
  const snapBeat = (beats: number): number => {
    const quarter = Math.round(beats * 4) / 4;
    const onSixteenth = Math.abs(quarter * 2 - Math.round(quarter * 2)) > 1e-6;
    if (onSixteenth && Math.abs(beats - quarter) > 0.09) {
      return Math.round(beats * 2) / 2;
    }
    return quarter;
  };
  const snappedStarts = features.notes.map((note) =>
    snapBeat((note.start - origin) / beatSec),
  );
  const snappedAll = features.notes.map((note, i) => {
    const startBeats = snappedStarts[i] ?? 0;
    const staff: StaffKind = note.midi >= 60 ? "treble" : "bass";
    // A note rings until the next note in its OWN staff: a bass
    // note held under a moving right hand keeps its length, and
    // chord tones starting together share the cap. Capping by the
    // next note in either staff (the old single-line rule) cut
    // every left-hand note to the right hand's next beat.
    let nextStart: number | null = null;
    features.notes.forEach((other, j) => {
      if (j === i) return;
      const otherStaff: StaffKind = other.midi >= 60 ? "treble" : "bass";
      if (otherStaff !== staff) return;
      const otherStart = snappedStarts[j] ?? 0;
      if (otherStart > startBeats + 1e-6 && (nextStart == null || otherStart < nextStart)) {
        nextStart = otherStart;
      }
    });
    const rawDurBeats = note.dur / beatSec;
    let durBeats: number;
    if (nextStart != null && nextStart - startBeats <= rawDurBeats * 2 + 1e-6) {
      // Filled up to the next note in the staff: the gap itself
      // is the written value, on the sixteenth grid.
      durBeats = Math.max(0.25, nextStart - startBeats);
    } else {
      // A decay-measured length (a bass note's ring, the last
      // note of a phrase) snaps to the nearest ordinary written
      // value instead of landing on a tied quarter-plus-sixteenth
      // that nobody played.
      // No dotted values here: a dotted length that is really
      // played is capped by the next start above and written
      // exactly; a decay tail alone cannot tell a dotted
      // quarter from a quarter that rang a little long.
      const values = [0.25, 0.5, 1, 2, 4, 8];
      durBeats = values.reduce((best, value) =>
        Math.abs(Math.log(value / Math.max(0.1, rawDurBeats))) <
        Math.abs(Math.log(best / Math.max(0.1, rawDurBeats)))
          ? value
          : best,
      );
      if (nextStart != null) durBeats = Math.min(durBeats, nextStart - startBeats);
      durBeats = Math.max(0.25, durBeats);
    }
    return {
      midi: note.midi,
      staff,
      startBeats,
      durBeats,
      rawStartBeats: (note.start - origin) / beatSec,
      rawDurBeats,
    };
  });
  // The same pitch detected twice on the same beat of the same
  // staff is one written note; keep the longer. Different pitches
  // on the same beat are a chord and all stay.
  const snapped: typeof snappedAll = [];
  for (const note of snappedAll) {
    const clash = snapped.find(
      (other) =>
        other.staff === note.staff &&
        other.startBeats === note.startBeats &&
        other.midi === note.midi,
    );
    if (clash) {
      if (note.durBeats > clash.durBeats) {
        clash.durBeats = note.durBeats;
        clash.rawStartBeats = note.rawStartBeats;
        clash.rawDurBeats = note.rawDurBeats;
      }
    } else {
      snapped.push({ ...note });
    }
  }
  // Chord tones share one written length: their decay-measured
  // durations differ by interference between partials, not by
  // how they were played, and a chord written as a quarter, an
  // eighth, and a dotted eighth at once is unreadable.
  for (const note of snapped) {
    const chord = snapped.filter(
      (other) => other.staff === note.staff && other.startBeats === note.startBeats,
    );
    if (chord.length > 1) {
      note.durBeats = Math.max(...chord.map((other) => other.durBeats));
    }
  }
  // A note still ringing a sixteenth past a barline is decay, not a
  // tied sixteenth in the next bar: end it at the barline instead of
  // engraving a sliver tie plus rests that make the final bar's
  // arithmetic ambiguous.
  if (beatsPerBar != null) {
    for (const note of snapped) {
      const end = note.startBeats + note.durBeats;
      const barline =
        firstDownbeatBeat +
        Math.floor((end - firstDownbeatBeat) / beatsPerBar) * beatsPerBar;
      if (barline > note.startBeats && end - barline <= 0.25 && end - barline > 1e-6) {
        note.durBeats = Math.max(0.25, barline - note.startBeats);
      }
    }
  }
  snapped.sort((a, b) => a.startBeats - b.startBeats || a.midi - b.midi);

  // One voice per staff, chords included: notes starting together
  // form one chord and share its length; where a chord or note
  // would ring over the next start in its staff, it is written
  // only until that start. The other staff is independent, so a
  // held bass note under right-hand quarters keeps its value.
  for (const staff of ["treble", "bass"] as const) {
    const starts = [
      ...new Set(
        snapped.filter((note) => note.staff === staff).map((note) => note.startBeats),
      ),
    ].sort((a, b) => a - b);
    for (const note of snapped) {
      if (note.staff !== staff) continue;
      const nextStart = starts.find((start) => start > note.startBeats + 1e-6);
      if (nextStart != null && nextStart < note.startBeats + note.durBeats) {
        note.durBeats = Math.max(0.25, nextStart - note.startBeats);
      }
    }
  }

  const lastEndBeat = snapped.reduce(
    (max, note) => Math.max(max, note.startBeats + note.durBeats),
    0,
  );
  // With a meter, the written span ends at a barline: silence after
  // the last note is written as rests completing the final bar. A
  // trailing bar that would hold nothing but rests in both staves
  // is not added — the score ends with the playing.
  let endBeat = lastEndBeat;
  if (beatsPerBar != null) {
    const barsAfterFirst = Math.ceil((endBeat - firstDownbeatBeat) / beatsPerBar - 1e-6);
    endBeat = firstDownbeatBeat + Math.max(0, barsAfterFirst) * beatsPerBar;
    if (endBeat <= 0) endBeat = lastEndBeat;
    while (
      endBeat - firstDownbeatBeat >= beatsPerBar &&
      !snapped.some(
        (note) =>
          note.startBeats < endBeat &&
          note.startBeats + note.durBeats > endBeat - beatsPerBar + 1e-6,
      )
    ) {
      endBeat -= beatsPerBar;
    }
  }

  const notes: NotationNote[] = [];
  const rests: NotationRest[] = [];

  const addRests = (staff: StaffKind, from: number, to: number) => {
    if (to - from < 0.25) return;
    const bounds = [from, ...splitPoints(from, to), to];
    for (let i = 0; i < bounds.length - 1; i++) {
      const segStart = bounds[i] ?? from;
      const segEnd = bounds[i + 1] ?? to;
      // A whole empty bar gets a whole-bar rest, whatever the meter.
      if (
        beatsPerBar != null &&
        Math.abs(segEnd - segStart - beatsPerBar) < 1e-6 &&
        posInBar(segStart) === 0
      ) {
        rests.push({
          staff,
          start: origin + segStart * beatSec,
          beatPos: segStart,
          durBeats: beatsPerBar,
          wholeBar: true,
        });
        continue;
      }
      let pos = segStart;
      for (const value of decompose(segStart, segEnd, true)) {
        rests.push({
          staff,
          start: origin + pos * beatSec,
          beatPos: pos,
          durBeats: value,
          wholeBar: false,
        });
        pos += value;
      }
    }
  };

  for (const note of snapped) {
    const endBeats = note.startBeats + note.durBeats;
    const bounds = [note.startBeats, ...splitPoints(note.startBeats, endBeats), endBeats];
    const pieces: { beatPos: number; durBeats: number }[] = [];
    for (let i = 0; i < bounds.length - 1; i++) {
      const segStart = bounds[i] ?? note.startBeats;
      const segEnd = bounds[i + 1] ?? endBeats;
      let pos = segStart;
      for (const value of decompose(segStart, segEnd, false)) {
        pieces.push({ beatPos: pos, durBeats: value });
        pos += value;
      }
    }
    pieces.forEach((piece, i) => {
      // A tied piece owns the matching slice of the detection's
      // raw span, so the trace warp anchors line up piece by piece.
      const rawScale = note.durBeats > 0 ? note.rawDurBeats / note.durBeats : 1;
      notes.push({
        midi: note.midi,
        staff: note.staff,
        start: origin + piece.beatPos * beatSec,
        beatPos: piece.beatPos,
        durBeats: piece.durBeats,
        rawBeatPos: note.rawStartBeats + (piece.beatPos - note.startBeats) * rawScale,
        rawDurBeats: piece.durBeats * rawScale,
        tieFromPrev: i > 0,
        tieToNext: i < pieces.length - 1,
      });
    });
  }
  notes.sort((a, b) => a.beatPos - b.beatPos || a.midi - b.midi);

  // Fill both staves from the notes' occupied intervals: every gap
  // in a staff — before its first note, between notes, and after
  // its last note up to the end of the written span — is rests in
  // that staff. Occupancy, not a running cursor, so a rest can
  // never land on top of a note or leave a bar short.
  for (const staff of ["treble", "bass"] as const) {
    const occupied = snapped
      .filter((n) => n.staff === staff)
      .map((n) => ({
        from: Math.max(0, n.startBeats),
        to: Math.min(endBeat, n.startBeats + n.durBeats),
      }))
      .filter((span) => span.to > span.from)
      .sort((a, b) => a.from - b.from);
    let cursor = 0;
    for (const span of occupied) {
      if (span.from > cursor) addRests(staff, cursor, span.from);
      cursor = Math.max(cursor, span.to);
    }
    if (endBeat > cursor) addRests(staff, cursor, endBeat);
  }

  // Every full bar in each staff must add up to the meter. The
  // construction above guarantees it (one voice per staff, rests
  // filling exactly the unoccupied beats); if a future change
  // breaks that, say so in the console rather than engraving a bar
  // that does not add up.
  if (beatsPerBar != null) {
    for (const staff of ["treble", "bass"] as const) {
      for (
        let barStart = firstDownbeatBeat;
        barStart + beatsPerBar <= endBeat + 1e-6;
        barStart += beatsPerBar
      ) {
        const barEnd = barStart + beatsPerBar;
        const overlap = (from: number, dur: number) =>
          Math.max(0, Math.min(barEnd, from + dur) - Math.max(barStart, from));
        // Chord tones share their beats, so notes count by the
        // union of their spans, not by summing durations.
        const spans = notes
          .filter((n) => n.staff === staff)
          .map((n) => ({
            from: Math.max(barStart, n.beatPos),
            to: Math.min(barEnd, n.beatPos + n.durBeats),
          }))
          .filter((span) => span.to > span.from)
          .sort((a, b) => a.from - b.from);
        let noteBeats = 0;
        let cursor = barStart;
        for (const span of spans) {
          noteBeats += Math.max(0, span.to - Math.max(cursor, span.from));
          cursor = Math.max(cursor, span.to);
        }
        const total =
          noteBeats +
          rests
            .filter((r) => r.staff === staff)
            .reduce((sum, r) => sum + overlap(r.beatPos, r.durBeats), 0);
        if (Math.abs(total - beatsPerBar) > 1e-6) {
          console.warn(
            `練習相手: ${staff} bar at beat ${barStart} adds up to ${total}, meter is ${beatsPerBar}`,
          );
        }
      }
    }
  }

  return {
    notes,
    rests,
    beatSec,
    origin,
    beatsPerBar,
    timeSigNumerator: features.meter ? meterNumerator(features.meter) : null,
    timeSigDenominator: features.meter ? (features.meter.beatUnit ?? 4) : null,
    barNumberOffset: options.barNumberOffset ?? 0,
    layoutBeatsPerBar,
    firstDownbeatBeat,
    endBeat,
  };
}

export interface ScoreSegment {
  /** The take's own features (notes in its time span, phase re-anchored). */
  features: FeatureSummary;
  /** The retake that started this take; null for the first take. */
  retake: Retake | null;
  /** Bar number of this take's first complete bar, as printed. */
  firstBarNumber: number;
  /**
   * Bar the player returned to (the bar containing the return
   * point, which may be mid-bar, so it can be one less than
   * firstBarNumber). This is the number the heading and the
   * measure summary name: 「第○小節あたりへ戻って弾き直し」.
   * Null for the first take.
   */
  returnedToBarNumber: number | null;
  barNumberOffset: number;
}

/**
 * Split a performance into takes at its retakes (弾き直し), one
 * grand staff per take on the result screen. Each later take is
 * re-anchored: its meter phase is the phase of the place the
 * player returned to, and its bar numbers are that place's
 * numbers — the overlap is drawn again under the same numbers,
 * which is exactly how the player is thinking about it
 * (「第○小節あたりへ戻って弾き直した」). Without retakes this
 * is the single take, unchanged.
 */
export function splitScoreSegments(features: FeatureSummary): ScoreSegment[] {
  const retakes = features.retakes ?? [];
  if (retakes.length === 0 || features.notes.length === 0) {
    return [
      {
        features,
        retake: null,
        firstBarNumber: 1,
        returnedToBarNumber: null,
        barNumberOffset: 0,
      },
    ];
  }
  const meter = features.meter;
  const segments: ScoreSegment[] = [];
  for (let index = 0; index <= retakes.length; index++) {
    const retake = index === 0 ? null : (retakes[index - 1] ?? null);
    const startSec = retake ? retake.atSec - 0.05 : -Infinity;
    const endSec =
      index < retakes.length ? (retakes[index]?.atSec ?? Infinity) - 0.05 : Infinity;
    const notes = features.notes.filter(
      (note) => note.start >= startSec && note.start < endSec,
    );
    if (notes.length === 0) continue;
    let segmentMeter = meter;
    let barNumberOffset = 0;
    let firstBarNumber = 1;
    let returnedToBarNumber: number | null = null;
    if (meter && retake) {
      const bpb = meter.beatsPerBar;
      const firstDownbeat = (bpb - (meter.phase % bpb)) % bpb;
      // Musical beat this take starts at: the place returned
      // to, read through any earlier retakes' re-anchoring.
      const musicalStart = musicalBeat(
        retake.backToBeat,
        retakes.filter((r) => r.atBeat < retake.atBeat),
      );
      const phase = (((meter.phase + musicalStart) % bpb) + bpb) % bpb;
      segmentMeter = { ...meter, phase };
      const localFirstDownbeat = (bpb - phase) % bpb;
      const absoluteFirstBar = barNumberAtBeat(
        musicalStart + localFirstDownbeat,
        bpb,
        firstDownbeat,
      );
      firstBarNumber = Math.max(1, absoluteFirstBar);
      returnedToBarNumber = Math.max(
        1,
        barNumberAtBeat(musicalStart, bpb, firstDownbeat),
      );
      barNumberOffset = absoluteFirstBar - 1;
    }
    segments.push({
      features: { ...features, notes, meter: segmentMeter, retakes: [] },
      retake,
      firstBarNumber,
      returnedToBarNumber,
      barNumberOffset,
    });
  }
  return segments.length > 0
    ? segments
    : [
        {
          features,
          retake: null,
          firstBarNumber: 1,
          returnedToBarNumber: null,
          barNumberOffset: 0,
        },
      ];
}

/**
 * Beat positions where a system (段) may break: the start, every
 * downbeat (the pickup, when there is one, is its own first
 * segment so it packs together with the first complete bar), and
 * the end of the written span. Breaking only at barlines keeps
 * every bar whole on one row, the way a printed score wraps —
 * the whole performance is then visible by scrolling the page
 * down, never sideways, and the overlap of a retake can be
 * compared bar by bar under the same numbers.
 */
export function scoreBarBoundaries(quantized: QuantizedOverlay): number[] {
  const boundaries = [0];
  const step = quantized.beatsPerBar ?? quantized.layoutBeatsPerBar;
  for (
    let bar = quantized.firstDownbeatBeat;
    bar < quantized.endBeat - 1e-6;
    bar += step
  ) {
    if (bar > 1e-6) boundaries.push(bar);
  }
  if (quantized.endBeat > (boundaries[boundaries.length - 1] ?? 0) + 1e-6) {
    boundaries.push(quantized.endBeat);
  }
  return boundaries;
}

/**
 * Density budget for one imagined-phrase system (段), in the
 * same spacing units scoreLayout figures in GrandStaff.tsx.
 * Two ordinary quarter-note bars ask for about 6.6 units and
 * share one system comfortably at the 144px phrase height;
 * two bars of continuous eighths ask for about 16 and would
 * shrink below a readable staff space if forced into one
 * row, so they wrap. The budget sits between those: wrapping
 * is for density, not a fixed one-bar-per-row rule (user,
 * 2026-12-17: 「たった2小節で2段になるのはどうかな…」).
 */
export const PHRASE_SYSTEM_MAX_UNITS = 12;

/**
 * Estimated spacing units a beat range asks for, mirroring
 * scoreLayout's base spacing (engraving-ratio widths, head
 * clearance below a quarter) without its ink-extent detail:
 * enough to tell a sparse two-bar phrase from a dense one.
 * Chord columns past two heads per staff and black-key
 * columns (which usually carry a sign) ask for a little
 * extra, as they do in the real layout.
 */
export function phraseRangeUnits(
  quantized: QuantizedOverlay,
  startBeat: number,
  endBeat: number,
): number {
  const notes = quantized.notes.filter(
    (note) => note.beatPos >= startBeat - 1e-6 && note.beatPos < endBeat - 1e-6,
  );
  const rests = quantized.rests.filter(
    (rest) => rest.beatPos >= startBeat - 1e-6 && rest.beatPos < endBeat - 1e-6,
  );
  const columns = [
    ...new Set([
      startBeat,
      ...notes.map((note) => note.beatPos),
      ...rests.map((rest) => rest.beatPos),
      endBeat,
    ]),
  ].sort((a, b) => a - b);
  let units = 0;
  for (let i = 0; i < columns.length - 1; i++) {
    const from = columns[i] ?? startBeat;
    const to = columns[i + 1] ?? endBeat;
    const gap = to - from;
    if (gap <= 1e-6) continue;
    const prevNotes = notes.filter((note) => Math.abs(note.beatPos - from) <= 1e-6);
    const prevRests = rests.filter((rest) => Math.abs(rest.beatPos - from) <= 1e-6);
    let spacing: number;
    if (prevRests.some((rest) => rest.wholeBar)) {
      spacing = 0.34;
    } else if (gap <= 0.25 + 1e-6) {
      spacing = 0.86;
    } else if (gap <= 0.5 + 1e-6) {
      spacing = 0.98;
    } else if (gap < 1 - 1e-6) {
      spacing = 1.02;
    } else {
      const longest = Math.max(
        0,
        ...prevNotes.map((note) => note.durBeats),
        ...prevRests.map((rest) => rest.durBeats),
      );
      spacing =
        longest > gap + 1e-6
          ? (idealSpacingUnits(longest) / longest) * gap
          : idealSpacingUnits(gap);
    }
    // Dense chords and likely signs widen their column, as in
    // scoreLayout's denseExtra / accidental reserves.
    for (const staff of ["treble", "bass"] as const) {
      const heads = prevNotes.filter((note) => note.staff === staff).length;
      spacing += Math.max(0, heads - 2) * 0.16;
    }
    if (
      prevNotes.some((note) =>
        [1, 3, 6, 8, 10].includes(((note.midi % 12) + 12) % 12),
      )
    ) {
      spacing += 0.25;
    }
    if (
      prevNotes.some(
        (note) => note.durBeats === 0.75 || note.durBeats === 1.5 || note.durBeats === 3,
      ) &&
      gap <= 0.75 + 1e-6
    ) {
      spacing = Math.max(spacing, 1.12);
    }
    units += Math.max(0.34, spacing);
  }
  // A played bar never collapses below the layout's minimum
  // bar width, and every bar keeps a little trailing room
  // before its barline.
  return Math.max(units, 0.6 * (endBeat - startBeat)) + 0.16;
}

/**
 * Bar ranges for the imagined-phrase staff (user, 2026-12-17:
 * 「フレーズの提示では段組みよろしく」, then on seeing a
 * two-bar phrase take two rows: 「たった2小節で2段になるのは
 * どうかな…」): density-adaptive wrapping. Bars pack into a
 * system while their combined spacing stays within
 * PHRASE_SYSTEM_MAX_UNITS, so an ordinary two-bar phrase is
 * one row at the 144px phrase height and only a dense or
 * long phrase wraps onto further 段. A pickup packs with the
 * first complete bar, as engraved. When wrapping is needed
 * the bars split as evenly as their densities allow, never
 * leaving a lone sparse bar under a packed row. The result
 * score does NOT use this — it stays one horizontally
 * scrolling staff per take.
 */
export function phraseSystemRanges(
  quantized: QuantizedOverlay,
  maxUnits: number = PHRASE_SYSTEM_MAX_UNITS,
): { startBeat: number; endBeat: number }[] {
  const boundaries = scoreBarBoundaries(quantized);
  // Indivisible segments: one complete bar each, with a
  // pickup merged into the first complete bar's segment.
  const segments: { startBeat: number; endBeat: number; units: number }[] = [];
  for (let i = 0; i < boundaries.length - 1; i++) {
    const startBeat = boundaries[i] ?? 0;
    let endBeat = boundaries[i + 1] ?? quantized.endBeat;
    if (i === 0 && quantized.firstDownbeatBeat > 1e-6 && boundaries.length > 2) {
      endBeat = boundaries[2] ?? endBeat;
      i++;
    }
    segments.push({
      startBeat,
      endBeat,
      units: phraseRangeUnits(quantized, startBeat, endBeat),
    });
  }
  if (segments.length === 0) {
    return [{ startBeat: 0, endBeat: quantized.endBeat }];
  }
  const totalUnits = segments.reduce((sum, segment) => sum + segment.units, 0);
  const systemCount = Math.min(
    segments.length,
    Math.max(1, Math.ceil(totalUnits / Math.max(1, maxUnits))),
  );
  if (systemCount === 1) {
    return [
      {
        startBeat: segments[0]?.startBeat ?? 0,
        endBeat: segments[segments.length - 1]?.endBeat ?? quantized.endBeat,
      },
    ];
  }
  // Partition into systemCount contiguous groups minimizing
  // the widest group's units (a tiny DP; a phrase has a
  // handful of bars), so the rows balance instead of packing
  // the first row and stranding the rest.
  const prefix = [0];
  for (const segment of segments) {
    prefix.push((prefix[prefix.length - 1] ?? 0) + segment.units);
  }
  const groupUnits = (from: number, to: number) =>
    (prefix[to] ?? 0) - (prefix[from] ?? 0);
  // best[k][i]: widest group when the first i segments form
  // k systems; cut[k][i]: where the last of those starts.
  const best: number[][] = Array.from({ length: systemCount + 1 }, () =>
    Array.from({ length: segments.length + 1 }, () => Number.POSITIVE_INFINITY),
  );
  const cut: number[][] = Array.from({ length: systemCount + 1 }, () =>
    Array.from({ length: segments.length + 1 }, () => 0),
  );
  const bestZero = best[0];
  if (bestZero) bestZero[0] = 0;
  for (let k = 1; k <= systemCount; k++) {
    for (let i = k; i <= segments.length; i++) {
      for (let j = k - 1; j < i; j++) {
        const widest = Math.max(best[k - 1]?.[j] ?? Number.POSITIVE_INFINITY, groupUnits(j, i));
        if (widest < (best[k]?.[i] ?? Number.POSITIVE_INFINITY)) {
          const bestRow = best[k];
          if (bestRow) bestRow[i] = widest;
          const cutRow = cut[k];
          if (cutRow) cutRow[i] = j;
        }
      }
    }
  }
  const ranges: { startBeat: number; endBeat: number }[] = [];
  let end = segments.length;
  for (let k = systemCount; k >= 1; k--) {
    const start = cut[k]?.[end] ?? 0;
    ranges.unshift({
      startBeat: segments[start]?.startBeat ?? 0,
      endBeat: segments[end - 1]?.endBeat ?? quantized.endBeat,
    });
    end = start;
  }
  return ranges;
}

/**
 * One system of the wrapped score: the notes and rests starting
 * in [startBeat, endBeat), re-anchored so the system starts at
 * beat 0. Bar numbers keep their original counting through
 * barNumberOffset — the first bar of a later system prints the
 * number it had in the whole score, which is what lets a heading
 * like 「第25小節あたりへ戻って弾き直し」 be found on the staff
 * at a glance. The origin shifts with the slice so the raw pitch
 * trace (absolute seconds) still lands under its own noteheads.
 * A tie crossing the break keeps its tie flags; the drawing
 * shows a half-tie stub at each system edge, as engraved.
 */
export function sliceQuantizedSystem(
  quantized: QuantizedOverlay,
  startBeat: number,
  endBeat: number,
  options: { isFirst: boolean; isLast: boolean },
): QuantizedOverlay {
  const bpb = quantized.beatsPerBar;
  const firstDownbeatBeat =
    startBeat <= quantized.firstDownbeatBeat + 1e-6
      ? quantized.firstDownbeatBeat - startBeat
      : 0;
  const barNumberOffset =
    bpb != null
      ? quantized.barNumberOffset +
        barNumberAtBeat(startBeat, bpb, quantized.firstDownbeatBeat) -
        barNumberAtBeat(0, bpb, firstDownbeatBeat)
      : quantized.barNumberOffset;
  return {
    ...quantized,
    notes: quantized.notes
      .filter(
        (note) =>
          note.beatPos >= startBeat - 1e-6 && note.beatPos < endBeat - 1e-6,
      )
      .map((note) => ({
        ...note,
        beatPos: note.beatPos - startBeat,
        rawBeatPos: note.rawBeatPos - startBeat,
      })),
    rests: quantized.rests
      .filter(
        (rest) =>
          rest.beatPos >= startBeat - 1e-6 && rest.beatPos < endBeat - 1e-6,
      )
      .map((rest) => ({ ...rest, beatPos: rest.beatPos - startBeat })),
    origin: quantized.origin + startBeat * quantized.beatSec,
    barNumberOffset,
    firstDownbeatBeat,
    endBeat: endBeat - startBeat,
    showTimeSignature: options.isFirst,
    // A retake take (bar numbers offset from 1) does not repeat
    // the tempo mark: it was shown on the first take, and over
    // the returned-to bar it collides with the first bar's
    // number and the high notes there. A caller that already
    // suppressed the mark (the imagined phrase: partial
    // practice starts slow, no tempo to chase) stays
    // suppressed on every system.
    showTempoMark:
      quantized.showTempoMark !== false &&
      options.isFirst &&
      quantized.barNumberOffset === 0,
    isFirstSystem: options.isFirst,
    isFinalSystem: options.isLast,
  };
}
