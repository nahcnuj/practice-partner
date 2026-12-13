// Measure numbers for the written score and for the words about
// it, from one shared counting so the two can never disagree.
//
// Why this exists (2026-12-13): the companion said 「後半で高い
// ほうへ上がっていくところ」 about a through-play of 「小さな
// 世界」, the user asked 「何小節目？」, and the honest answer was
// that nobody could say — the score had barlines but no bar
// numbers drawn on it, and the verbalization never received the
// notation's measure positions at all, only a pitch-contour
// string. 「記譜してるんだから見えてるはずだよ」 is exactly
// right: if it is written, its measures can be counted, and the
// coaching words and the chat handoff must be able to name a
// place as 「第○小節」 instead of 「後半のあたり」.
//
// This module is pure (no SDK, no React) so the server coaching,
// the chat share, the client's drawn bar numbers, and the tests
// all count the same way. It lives under server/src because the
// server cannot import from client/src (its tsconfig root), while
// the client already includes server/src.
//
// Counting follows ordinary score convention: the first complete
// bar is 第1小節. Notes before the first downbeat are a pickup
// (弱起, bar 0) and carry no number on the staff, so a number
// named in words matches the number printed over that bar — and,
// when the meter reading is right, the number in the player's
// own sheet music.

export interface MeasureNote {
  midi: number;
  /** Seconds from the session start, as detected on-device. */
  start: number;
  dur: number;
}

export interface MeasureMeter {
  /**
   * Quarter-note units per bar — the length of the bar on the
   * beat grid everything is quantized to. 2/2 and 4/4 both span
   * four quarter units; they differ in the beat unit below, not
   * in where the barlines fall. (「小さな世界」は2/2で、4/4と
   * 推定しても小節線の位置は同じだったが、拍子の捉え方が
   * 違った。3/4と推定した回は小節線自体がずれていた。)
   */
  beatsPerBar: number;
  /**
   * Denominator of the time signature: 4 for 2/4・3/4・4/4,
   * 2 for 2/2 (two half-note beats). Absent means 4, for
   * readings stored before 2/2 was a candidate.
   */
  beatUnit?: 2 | 4;
  confidence: number;
  /** Quarter-unit position of the first note inside its bar (0 = downbeat). */
  phase: number;
  /** True when the player told us this meter (a correction), not an estimate. */
  corrected?: boolean;
}

/** Numerator of the written time signature (2 for 2/2, 4 for 4/4). */
export function meterNumerator(meter: MeasureMeter): number {
  return Math.round((meter.beatsPerBar * (meter.beatUnit ?? 4)) / 4);
}

/** "2/2", "3/4", … — the time signature as written. */
export function meterLabel(meter: MeasureMeter): string {
  return `${meterNumerator(meter)}/${meter.beatUnit ?? 4}`;
}

/**
 * One 弾き直し (retake): the player got stuck, went back a little,
 * and replayed from there, overlapping what they had just played.
 * That is this player's natural practice shape, not a failure —
 * the overlap is welcome, and the reading re-anchors there: the
 * replayed stretch keeps the bar numbers it had the first time,
 * instead of the count marching on past the end of the piece.
 * Detected in retakes.ts; the shape lives here with the meter so
 * client, server, and tests share one definition.
 */
export interface Retake {
  /** Seconds from the session start where the replay begins. */
  atSec: number;
  /** Seconds from the session start of the earlier place returned to. */
  backToSec: number;
  /** Beat-grid position (quarter units from the first note) of the replay. */
  atBeat: number;
  /** Beat-grid position of the place returned to. */
  backToBeat: number;
  /** Quarter units replayed over ground already covered. */
  overlapBeats: number;
  /** Silence / hesitation before the replay, in quarter units. */
  gapBeats: number;
  /** True when the replay carried past where the first pass stopped. */
  connected: boolean;
}

/**
 * Map a beat-grid position to its musical position: after a
 * retake, the same bars are being played again, so the musical
 * position jumps back by the overlap instead of advancing.
 * Retakes apply in time order; a later retake's backToBeat is
 * itself read through the earlier ones.
 */
export function musicalBeat(beatPos: number, retakes: Retake[]): number {
  let offset = 0;
  for (const retake of retakes) {
    if (beatPos < retake.atBeat) break;
    offset = musicalBeat(retake.backToBeat, retakes.filter((r) => r.atBeat < retake.atBeat)) - retake.atBeat;
  }
  return beatPos + offset;
}

export interface MeasureSummary {
  beatsPerBar: number;
  /** Written time signature, e.g. "2/2". */
  meterLabel: string;
  beatUnit: 2 | 4;
  /** True when the meter is the player's correction, not an estimate. */
  corrected: boolean;
  confidence: number;
  /**
   * Retakes re-anchored in this counting, each named by the bar
   * returned to. Empty when the playing never went back.
   */
  retakes: { fromBar: number; overlapBars: number; connected: boolean }[];
  /** Beats of pickup before the first downbeat (0 = starts on it). */
  pickupBeats: number;
  /** Number of the last complete bar (第totalBars小節まで). */
  totalBars: number;
  /**
   * Robust top pitch of the treble side in each bar, index 0 =
   * 第1小節; null where the treble side has no note that bar.
   * "Robust" only for locating the mountain: a very high note
   * (ド♯6 and above) struck together with a much lower note at a
   * harmonic interval is the lower note's partial, not the
   * melody's peak — レ♯6/ミ6 phantoms over a bass note once
   * outranked the real ド6 peak of a through-play. Such notes
   * stay in the written score; they just do not locate the peak.
   */
  barTops: (number | null)[];
  /** Bar of the highest robust treble top, earliest on a tie. */
  peakBar: number | null;
  peakMidi: number | null;
  /**
   * The mountain in the latter half: highest robust treble top
   * among bars past the halfway point. This is the place the
   * words mean by 「後半で高いほうへ上がるところ」, named by
   * number instead.
   */
  latePeakBar: number | null;
  latePeakMidi: number | null;
  /** One or two sentences naming the places, for storage/chat. */
  text: string;
}

const NOTE_NAMES = [
  "ド",
  "ド♯",
  "レ",
  "レ♯",
  "ミ",
  "ファ",
  "ファ♯",
  "ソ",
  "ソ♯",
  "ラ",
  "ラ♯",
  "シ",
];

export function measureNoteName(midi: number): string {
  const rounded = Math.round(midi);
  const name = NOTE_NAMES[((rounded % 12) + 12) % 12] ?? "";
  return `${name}${Math.floor(rounded / 12) - 1}`;
}

/**
 * The bar number a beat position belongs to: 1 for the first
 * complete bar, 0 for a pickup before the first downbeat.
 * `firstDownbeatBeat` is the beat position of that first
 * downbeat (0 when the first note is the downbeat).
 */
export function barNumberAtBeat(
  beatPos: number,
  beatsPerBar: number,
  firstDownbeatBeat: number,
): number {
  if (beatsPerBar <= 0) return 0;
  return Math.floor((beatPos - firstDownbeatBeat) / beatsPerBar) + 1;
}

/** Beat position of the first downbeat, from a meter phase. */
export function firstDownbeatBeat(meter: MeasureMeter): number {
  const bpb = meter.beatsPerBar;
  return (bpb - (meter.phase % bpb)) % bpb;
}

// Intervals (semitones above a simultaneously struck lower note)
// at which a very high detection is that note's partial rather
// than a played pitch: the harmonic series' 3rd–10th partials,
// as they showed up over bass notes in real recordings.
const PARTIAL_INTERVALS = new Set([19, 24, 26, 28, 31, 36, 38, 40]);

function isPartialPhantom(note: MeasureNote, all: MeasureNote[]): boolean {
  if (note.midi < 85) return false;
  // The lower note need not start at the same instant: a partial
  // can be stamped a few frames into the bass note's ring, so
  // overlap (started just before, still sounding) counts.
  return all.some(
    (other) =>
      other !== note &&
      other.start <= note.start + 0.12 &&
      other.start >= note.start - 0.35 &&
      other.start + other.dur >= note.start - 0.05 &&
      PARTIAL_INTERVALS.has(note.midi - other.midi),
  );
}

/**
 * Count the measures of one performance from its detected notes,
 * estimated tempo, and meter reading — the same inputs the score
 * is quantized from, so the numbers agree with the barlines.
 * Null when there is no meter or tempo to count with: then the
 * words must not invent a measure number.
 */
export function summarizeMeasures(input: {
  notes: MeasureNote[];
  tempoBpm: number | null;
  meter: MeasureMeter | null;
  /** Retakes to re-anchor the counting at (see Retake). */
  retakes?: Retake[];
}): MeasureSummary | null {
  const { tempoBpm, meter } = input;
  const retakes = input.retakes ?? [];
  if (tempoBpm == null || tempoBpm <= 0 || meter == null) return null;
  const notes = [...input.notes].sort(
    (a, b) => a.start - b.start || a.midi - b.midi,
  );
  const first = notes[0];
  if (!first || notes.length < 2) return null;
  const beatSec = 60 / tempoBpm;
  const origin = first.start;
  const bpb = meter.beatsPerBar;
  const downbeat = firstDownbeatBeat(meter);
  const beatOf = (note: MeasureNote) => (note.start - origin) / beatSec;
  // Bars are counted in musical position: a replayed stretch
  // keeps its first-pass bar numbers (see musicalBeat).
  const musicalBeatOf = (note: MeasureNote) => musicalBeat(beatOf(note), retakes);
  const barOf = (note: MeasureNote) =>
    barNumberAtBeat(musicalBeatOf(note), bpb, downbeat);

  const lastEndBeat = Math.max(
    ...notes.map((note) => musicalBeatOf(note) + note.dur / beatSec),
  );
  let totalBars = Math.max(
    1,
    barNumberAtBeat(lastEndBeat - 1e-6, bpb, downbeat),
  );
  // A final ring decaying a little past the last barline does
  // not create another bar: the written score ends at that
  // barline (its last value is capped there), so the words
  // must not name a final bar the score does not show — the
  // demo read 全9小節 over a score whose final bar is bar 8,
  // its bass whole note ringing 0.8 beat past the end
  // (pianist review, 2026-12-13). A bar no note starts in,
  // reached only by less than a beat of ring, is not counted;
  // a value genuinely tied a beat or more into the last bar
  // still counts it.
  while (totalBars > 1) {
    const lastBarStart = downbeat + (totalBars - 1) * bpb;
    const noteStartsInLastBar = notes.some(
      (note) => musicalBeatOf(note) >= lastBarStart - 1e-6,
    );
    if (noteStartsInLastBar || lastEndBeat - lastBarStart >= 1) break;
    totalBars -= 1;
  }

  const barTops: (number | null)[] = Array.from(
    { length: totalBars },
    () => null,
  );
  for (const note of notes) {
    if (note.midi < 60) continue; // treble side, as the score splits
    if (isPartialPhantom(note, notes)) continue;
    const bar = barOf(note);
    if (bar < 1 || bar > totalBars) continue;
    const current = barTops[bar - 1] ?? null;
    if (current == null || note.midi > current) barTops[bar - 1] = note.midi;
  }

  const peakIn = (
    fromBar: number,
  ): { bar: number; midi: number } | null => {
    let best: { bar: number; midi: number } | null = null;
    for (let bar = Math.max(1, fromBar); bar <= totalBars; bar++) {
      const top = barTops[bar - 1];
      if (top == null) continue;
      if (!best || top > best.midi) best = { bar, midi: top };
    }
    return best;
  };
  const peak = peakIn(1);
  const latePeak = peakIn(Math.floor(totalBars / 2) + 1);

  const pickupBeats = downbeat;
  const beatUnit = meter.beatUnit ?? 4;
  // Pickup length in the meter's own beats: in 2/2 a pickup of
  // two quarter units is one half-note beat, and saying 「2拍」
  // there would name the wrong beat.
  const pickupInBeats = pickupBeats / (4 / beatUnit);
  const pickupText =
    pickupBeats > 0
      ? `、冒頭は${
          Number.isInteger(pickupInBeats)
            ? `${pickupInBeats}拍`
            : `4分音符${pickupBeats}つ分`
        }の弱起で第1小節はその次の小節`
      : "";
  const retakeSummaries = retakes.map((retake) => ({
    fromBar: Math.max(
      1,
      barNumberAtBeat(
        musicalBeat(retake.backToBeat, retakes.filter((r) => r.atBeat < retake.atBeat)),
        bpb,
        downbeat,
      ),
    ),
    overlapBars: Math.round((retake.overlapBeats / bpb) * 10) / 10,
    connected: retake.connected,
  }));
  const parts: string[] = [
    `${meter.corrected ? "教えてもらった拍子で記譜し直すと" : "記譜の推定では"}全${totalBars}小節（${meterLabel(meter)}拍子${pickupText}）。`,
  ];
  for (const retake of retakeSummaries) {
    // A retake is the practice working as intended: name where
    // the player went back to and whether the replay joined up,
    // never as a mistake or a break.
    parts.push(
      retake.connected
        ? `途中で第${retake.fromBar}小節あたりへ戻って弾き直し、重なった部分を越えてつながった（弾き直しの小節番号は戻った先の番号で数えている）。`
        : `途中で第${retake.fromBar}小節あたりへ戻って弾き直した（弾き直しの小節番号は戻った先の番号で数えている）。`,
    );
  }
  if (latePeak && totalBars >= 4) {
    parts.push(
      `高いほうへ上がる山は第${latePeak.bar}小節あたり（その小節の一番高い音は近似で${measureNoteName(latePeak.midi)}あたり）で、最後は第${totalBars}小節。`,
    );
  } else if (peak) {
    parts.push(
      `一番高いところは第${peak.bar}小節あたり（一番高い音は近似で${measureNoteName(peak.midi)}あたり）。`,
    );
  }

  return {
    beatsPerBar: bpb,
    meterLabel: meterLabel(meter),
    beatUnit,
    corrected: meter.corrected ?? false,
    confidence: meter.confidence,
    retakes: retakeSummaries,
    pickupBeats,
    totalBars,
    barTops,
    peakBar: peak?.bar ?? null,
    peakMidi: peak?.midi ?? null,
    latePeakBar: latePeak?.bar ?? null,
    latePeakMidi: latePeak?.midi ?? null,
    text: parts.join(""),
  };
}

/**
 * The per-bar treble tops as one compact line of internal
 * material for the coach model, so it can locate a rise or a
 * quiet stretch by bar number. Note names here are material,
 * not wording: the prompt forbids reciting them.
 */
export function barTopsLine(summary: MeasureSummary): string | null {
  if (summary.totalBars > 64) return null;
  const cells = summary.barTops.map(
    (top, i) => `${i + 1}:${top == null ? "—" : measureNoteName(top)}`,
  );
  return `小節ごとの上側の音の上端（近似。場所を小節番号で言うための材料で、音名を並べて感想にしないこと）: ${cells.join(" ")}`;
}
