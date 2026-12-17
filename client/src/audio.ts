// On-device listening: translates microphone sound into a small summary
// (onsets, pauses, register balance, pulse) plus a live stream of plain
// words. Audio itself is never recorded or sent anywhere.

import type { MeasureMeter, Retake } from "../../server/src/measures";
import { detectRetakes } from "../../server/src/retakes";

export type { MeasureMeter, Retake };

// How many detected notes a summary carries for the written score
// and the measure landmarks. This was 160, which silently cut the
// opening off a 97-second two-handed through-play (「小さな世界」,
// 2026-12-13): the score started about 34 seconds into the piece,
// so its first bar was not the piece's first bar and no measure
// number in it could be counted from the start. 960 notes is
// roughly seven minutes of two-handed playing; the server schema
// in server/src/actions.ts accepts the same number.
export const SCORE_NOTE_LIMIT = 960;

export interface FeatureSummary {
  durationSec: number;
  onsetCount: number;
  pauseCount: number;
  longestPauseSec: number;
  longestStretchSec: number;
  lowRatio: number;
  highRatio: number;
  tempoBpm: number | null;
  intervalCv: number | null;
  dynamicsCv: number | null;
  firstSoundDelaySec: number;
  // Pitch contour in words: the representative pitch of each note (an
  // approximate note name) and how it moved — same pitch repeated,
  // creeping up, stepping down. This is what lets the companion answer
  // "was that the same note over and over, or rising little by little?"
  pitchContour: string | null;
  // Cleaned per-note representative pitches (session-relative start
  // times), so the feedback screen can lay quantized noteheads over
  // the raw pitch bar. Estimates, like the contour words.
  notes: { midi: number; start: number; dur: number }[];
  // Meter reading: accent periodicity judged relative to this
  // performance (see estimateMeter), including 2/2 as a candidate
  // beside 2/4・3/4・4/4, or the player's own correction for this
  // song when one is known (corrected: true). Null only when
  // there is no beat grid to read a meter from. Confidence says
  // how much the accents themselves supported the reading; the
  // UI hedges its wording by it instead of dropping the barlines.
  meter: MeasureMeter | null;
  // 弾き直し (retakes): places where the player went back a
  // little and replayed, overlapping what they had just played.
  // The score re-anchors there instead of counting on; see
  // server/src/retakes.ts. Empty when the playing never went back.
  retakes: Retake[];
}

export interface ListenEvent {
  id: number;
  atSec: number;
  text: string;
  kind: "sound" | "resume" | "flow" | "low" | "high";
}

export interface LiveState {
  elapsedSec: number;
  level: number; // 0..1
  sounding: boolean;
  onsetCount: number;
  pauseCount: number;
  noteLabel: string | null;
  // Dominant pitch as a fractional MIDI number, for the flowing pitch bar.
  midi: number | null;
  // Every pitch sounding right now (both hands, chords included), as
  // rounded MIDI numbers. The bar draws one line per pitch, so a left
  // hand under a right-hand melody stays visible instead of being
  // blurred into whichever single pitch happened to dominate.
  midis: number[];
  history: {
    t: number;
    rms: number;
    onset: boolean;
    midi: number | null;
    midis: number[];
  }[];
  // Current not-yet-verbalized segment, so the UI can ask for words at a
  // phrase break (or after a while) without stopping the listening.
  segmentSec: number;
  segmentOnsetCount: number;
  silenceSec: number;
}

const NOTE_NAMES = ["ド", "ド♯", "レ", "レ♯", "ミ", "ファ", "ファ♯", "ソ", "ソ♯", "ラ", "ラ♯", "シ"];

function noteName(midi: number): string {
  const rounded = Math.round(midi);
  const name = NOTE_NAMES[((rounded % 12) + 12) % 12] ?? "";
  return `${name}${Math.floor(rounded / 12) - 1}`;
}

export interface NoteEvent {
  midi: number; // representative (median) pitch, rounded
  drift: number; // semitones from the start of the note to its end
  dur: number; // seconds this segment lasted
  start: number; // seconds from session start
  // Peak fundamental amplitude for polyphonically detected notes;
  // used to tell a real soft note from a leakage shadow.
  strength?: number;
}

function relationWord(diff: number): string {
  const abs = Math.abs(diff);
  if (abs === 0) return "同じ高さ";
  const size =
    abs === 1
      ? "半音"
      : abs === 2
        ? "全音"
        : abs <= 4
          ? "3度くらい"
          : abs <= 7
            ? "4〜5度くらい"
            : abs <= 11
              ? "6〜7度くらい"
              : abs <= 13
                ? "1オクターブくらい"
                : "1オクターブ以上";
  return `${size}${diff > 0 ? "上がる" : "下がる"}`;
}

// Turn per-note representative pitches into a short Japanese contour:
// the note-name sequence plus the overall shape (repeated same pitch,
// gradually rising, ...). Approximate by design — the dominant pitch of
// a chord or a voice with vibrato is an estimate, and the words say so.
//
// Before any words are made, the note list is cleaned. A sung
// descending scale (ドシラソファミレド) once came out as
// ミ3→ド♯5→ソ3→ラ3→ド4→シ2→ド4→ラ3→ラ♯3↘ミ3→… — attack transients
// split one note into a short phantom, a harmonic read an octave-plus
// too high, the next note read an octave too low (シ2 for シ3), and a
// legato transition was reported as one note sliding. The cleaning
// below is aimed at exactly those failure modes, in order:
//   1. fold a note back by whole octaves when that lands it next to
//      its neighbours (harmonic / subharmonic misread, not a leap);
//   2. drop short notes that sit far from both neighbours (attack
//      transients and other brief outliers);
//   3. merge neighbours that are the same pitch split by a spurious
//      onset, while keeping genuine repeats (starts far enough apart);
//   4. a "drift" wider than a fourth is a missed note change, not a
//      slide: keep the starting pitch and drop the slide label.
export function cleanNoteEvents(rawNotes: NoteEvent[]): NoteEvent[] {
  let notes = rawNotes.map((note) => ({ ...note }));

  // 1. Octave folding against the neighbours. A note at least 9
  // semitones from the surrounding phrase that folds by whole
  // octaves to within a few semitones of it is a harmonic or
  // subharmonic misread (ミ4 decaying into ミ2), not a leap.
  //
  // The reference is the plain median of the two nearest notes on
  // each side. The old reference — a duration-weighted median of
  // the two immediate neighbours — let one long low fragment
  // dominate the weighting and drag the good notes next to it down
  // to meet it (ファ4→ファ2 because the ミ2 after it was long), and
  // cleaning an already-cleaned list changed it again, so the
  // written score and the verbalized contour disagreed. A median
  // over four neighbours cannot be captured by one fragment, and
  // the result is stable under re-cleaning.
  //
  // But two low fragments can still capture that median: in the
  // demo, the melody's ド5 sat between two ソ4s, yet the notes two
  // places away were a bass fragment and a bass note (ド2・ラ2),
  // the four-neighbour median landed far below the melody, and
  // ド5 was folded down to ド4 — while the raw pitch trace, which
  // is never folded, stayed at ド5, so the written notehead sat an
  // octave under its own trace. A note connected to an immediate
  // neighbour within a fifth is part of the melodic line, not an
  // isolated octave misread (a misread sits about an octave from
  // the notes on both sides), so such a note is never folded.
  //
  // A note that opens a phrase after a real gap is never folded:
  // a low note entering after silence is accompaniment or a new
  // phrase in the bass, and it belongs in the bass staff as played.
  if (notes.length >= 3) {
    const original = notes.map((note) => ({ ...note }));
    notes = notes.map((note, i) => {
      const prev = original[i - 1];
      if (prev && note.start - (prev.start + prev.dur) > 1.6) return note;
      const next = original[i + 1];
      const connected =
        (prev != null && Math.abs(note.midi - prev.midi) <= 7) ||
        (next != null &&
          next.start - (note.start + note.dur) <= 1.6 &&
          Math.abs(note.midi - next.midi) <= 7);
      if (connected) return note;
      const neighbourMidis = [i - 2, i - 1, i + 1, i + 2]
        .map((idx) => original[idx]?.midi)
        .filter((midi): midi is number => midi != null);
      const ref = median(neighbourMidis);
      if (ref == null) return note;
      const diff = note.midi - ref;
      if (Math.abs(diff) < 9) return note;
      // Prefer the smallest fold that lands near the phrase:
      // choosing the mathematically closest fold can overshoot by
      // an extra octave (ド♯5 folding past ド♯4 to ド♯3).
      let bestShift = 0;
      let bestAbs = Math.abs(diff);
      for (const octaves of [-1, 1, -2, 2, -3, 3]) {
        const folded = Math.abs(note.midi + octaves * 12 - ref);
        if (folded <= 5 && Math.abs(diff) - folded >= 7) {
          bestAbs = folded;
          bestShift = octaves * 12;
          break;
        }
        if (folded < bestAbs) {
          bestAbs = folded;
          bestShift = octaves * 12;
        }
      }
      const gain = Math.abs(diff) - bestAbs;
      if (bestShift !== 0 && bestAbs <= 5 && gain >= 7) {
        return { ...note, midi: note.midi + bestShift };
      }
      return note;
    });
  }

  // 2. Short outliers: brief, and far from both sides. A real short
  // passing note sits between its neighbours, so it is kept. The
  // duration bar stays below a sixteenth at a moderate tempo
  // (~0.13s): a genuine sixteenth that leaps away from both
  // neighbours is a played note, not a transient, and dropping it
  // is what made a four-sixteenth figure collapse.
  notes = notes.filter((note, i) => {
    const prev = notes[i - 1];
    const next = notes[i + 1];
    if (!prev || !next) return true;
    const farFromBoth =
      Math.abs(note.midi - prev.midi) > 4 && Math.abs(note.midi - next.midi) > 4;
    if (!farFromBoth) return true;
    if (note.dur < 0.11) return false;
    return !(note.dur < 0.16 && Math.abs(prev.midi - next.midi) <= 7);
  });

  // 4 (before merging, so a sanitized pitch can merge): wide drift.
  // The median of a transition segment is usually the middle note it
  // passed through, so keep it and only drop the slide label.
  notes = notes.map((note) =>
    Math.abs(note.drift) > 4 ? { ...note, drift: 0 } : note,
  );

  // 3. Merge spurious splits. Same pitch with starts close together
  // is one sustained note an onset detector chopped up; the same
  // pitch returning after a real gap is a repeat and stays counted.
  // A sliver within a semitone is absorbed likewise — but only a
  // sliver: a semitone step between two sixteenths (ミ→ファ) is
  // two played notes, and absorbing either one erases it.
  const merged: NoteEvent[] = [];
  for (const note of notes) {
    const prev = merged[merged.length - 1];
    if (prev) {
      const samePitch = prev.midi === note.midi;
      const nearPitch = Math.abs(prev.midi - note.midi) <= 1;
      const closeStart = note.start - prev.start < 0.42;
      if (
        (samePitch && closeStart) ||
        (nearPitch && (prev.dur < 0.1 || note.dur < 0.1) && closeStart)
      ) {
        if (note.dur > prev.dur) prev.midi = note.midi;
        prev.dur = note.start + note.dur - prev.start;
        continue;
      }
    }
    merged.push({ ...note });
  }
  return merged;
}

// Chord-aware contour: when notes overlap (both hands, chords), the
// sequential cleaning and "one note after another" wording would
// flatten a ド3＋ミ4 opening into a fake melody ド3→ミ4 and could
// fold a bass note up to meet the melody. Polyphonic notes arrive
// already cleaned by their construction, so they are described as
// they are: each hand's line separately (middle C and above is the
// right-hand side, below it the left — the same split the score
// uses), simultaneous notes joined with ＋.
function groupSimultaneous(notes: NoteEvent[]): NoteEvent[][] {
  const groups: NoteEvent[][] = [];
  for (const note of [...notes].sort((a, b) => a.start - b.start || a.midi - b.midi)) {
    const last = groups[groups.length - 1];
    const first = last?.[0];
    if (last && first && note.start - first.start <= 0.12) last.push(note);
    else groups.push([note]);
  }
  return groups;
}

function sequenceWords(notes: NoteEvent[], maxGroups: number): string {
  const groups = groupSimultaneous(notes);
  const label = (group: NoteEvent[]) =>
    [...group]
      .sort((a, b) => a.midi - b.midi)
      .map((note) => noteName(note.midi))
      .join("＋");
  const shown =
    groups.length > maxGroups
      ? [
          ...groups.slice(0, Math.ceil(maxGroups / 3)).map(label),
          "…",
          ...groups.slice(-Math.floor((maxGroups * 2) / 3)).map(label),
        ]
      : groups.map(label);
  return shown.join("→");
}

// Shape of one line (the top note of each group), in the same plain
// terms as the sequential contour: repeated, stepping up or down,
// or moving both ways.
function lineShape(notes: NoteEvent[]): string | null {
  const groups = groupSimultaneous(notes);
  const tops = groups.map((group) => Math.max(...group.map((note) => note.midi)));
  if (tops.length < 2) return null;
  let same = 0;
  let up = 0;
  let down = 0;
  let totalUp = 0;
  let totalDown = 0;
  const steps: number[] = [];
  for (let i = 1; i < tops.length; i++) {
    const diff = (tops[i] ?? 0) - (tops[i - 1] ?? 0);
    if (diff === 0) same += 1;
    else if (diff > 0) {
      up += 1;
      totalUp += diff;
      steps.push(diff);
    } else {
      down += 1;
      totalDown += -diff;
      steps.push(-diff);
    }
  }
  const net = (tops[tops.length - 1] ?? 0) - (tops[0] ?? 0);
  const moves = tops.length - 1;
  const typical = median(steps) ?? 0;
  if (same === moves) return `同じ高さ（${noteName(tops[0] ?? 0)}あたり）の繰り返し`;
  if (down >= 2 && net <= -3 && totalDown >= totalUp * 2 + 2) {
    return typical <= 3
      ? `一段ずつ下がっていく流れ（全体で${relationWord(net)}）`
      : `下がっていく流れ（全体で${relationWord(net)}）`;
  }
  if (up >= 2 && net >= 3 && totalUp >= totalDown * 2 + 2) {
    return typical <= 3
      ? `一段ずつ上がっていく流れ（全体で${relationWord(net)}）`
      : `上がっていく流れ（全体で${relationWord(net)}）`;
  }
  if (same >= Math.ceil(moves / 2)) return "同じ高さの繰り返しが中心で、ときどき動く流れ";
  return "上がったり下がったりする流れ";
}

function describePolyphonicContour(notes: NoteEvent[]): string {
  const right = notes.filter((note) => note.midi >= 60);
  const left = notes.filter((note) => note.midi < 60);
  const hasChord = groupSimultaneous(notes).some((group) => group.length > 1);
  // Keep the whole contour inside the server's length limit even
  // for a long session: shrink each hand's shown sequence until it
  // fits, rather than letting the save fail on length.
  for (const maxGroups of [26, 18, 12, 8, 5]) {
    const parts: string[] = [];
    if (right.length > 0 && left.length > 0) {
      parts.push(
        hasChord
          ? "右手と左手が一緒に鳴る和音も含めて、両手の音が重なっていた"
          : "右手と左手の音が重なって鳴っていた",
      );
      const rightShape = lineShape(right);
      if (rightShape) parts.push(`右手は${rightShape}`);
      const leftShape = lineShape(left);
      if (leftShape) parts.push(`左手は${leftShape}`);
      parts.push(`右手の音の並び（近似）: ${sequenceWords(right, maxGroups)}`);
      parts.push(`左手の音の並び（近似）: ${sequenceWords(left, maxGroups)}`);
    } else {
      const hand = right.length > 0 ? right : left;
      const shape = lineShape(hand);
      parts.push(
        hasChord
          ? `和音が中心で、上の音は${shape ?? "重なって鳴っていた"}`
          : (shape ?? "音が重なって鳴っていた"),
      );
      parts.push(`音の並び（近似）: ${sequenceWords(hand, maxGroups)}`);
    }
    const text = `${parts.join("。")}。`;
    if (text.length <= 560 || maxGroups === 5) return text.slice(0, 580);
  }
  return "両手の音が重なって鳴っていた。";
}

export function describeContour(rawNotes: NoteEvent[]): string | null {
  // Overlapping notes of different pitches are polyphony (both
  // hands / chords): describe them per hand, uncleaned by the
  // sequential rules that would fold or merge chord tones away.
  const sortedRaw = [...rawNotes].sort((a, b) => a.start - b.start || a.midi - b.midi);
  const polyphonic = sortedRaw.some((note, i) => {
    const prev = sortedRaw[i - 1];
    return prev != null && prev.midi !== note.midi && note.start < prev.start + prev.dur - 0.05;
  });
  if (polyphonic && sortedRaw.length >= 2) return describePolyphonicContour(sortedRaw);
  const notes = cleanNoteEvents(rawNotes);
  if (notes.length === 0) return null;
  const label = (note: NoteEvent) =>
    Math.abs(note.drift) >= 2
      ? `${noteName(note.midi - note.drift / 2)}${note.drift > 0 ? "↗" : "↘"}${noteName(note.midi + note.drift / 2)}`
      : noteName(note.midi);
  // Show the whole sequence unless it is long: the words are read
  // against the written score, and a truncated middle makes the
  // two look like they disagree.
  const shown =
    notes.length > 24
      ? [...notes.slice(0, 8).map(label), "…", ...notes.slice(-14).map(label)]
      : notes.map(label);
  const sequence = shown.join("→");
  if (notes.length === 1) {
    const only = notes[0];
    if (!only) return null;
    return Math.abs(only.drift) >= 2
      ? `${sequence}と、伸ばしながら${only.drift > 0 ? "上がって" : "下がって"}いく音`
      : `${sequence}あたりの音を伸ばしていた`;
  }
  let same = 0;
  let up = 0;
  let down = 0;
  let totalUp = 0;
  let totalDown = 0;
  const stepSizes: number[] = [];
  for (let i = 1; i < notes.length; i++) {
    const diff = (notes[i]?.midi ?? 0) - (notes[i - 1]?.midi ?? 0);
    if (diff === 0) same += 1;
    else if (diff > 0) {
      up += 1;
      totalUp += diff;
      stepSizes.push(diff);
    } else {
      down += 1;
      totalDown += -diff;
      stepSizes.push(-diff);
    }
  }
  const first = notes[0]?.midi ?? 0;
  const last = notes[notes.length - 1]?.midi ?? 0;
  const net = last - first;
  const moves = notes.length - 1;
  const typicalStep = median(stepSizes) ?? 0;
  // The shape verdict is weighted, not all-or-nothing: one surviving
  // misread must not turn a descending scale into "up and down".
  // Direction wins when its total travel dominates the other way and
  // the phrase ends clearly on that side of where it started.
  // A long directed run inside the phrase counts even when the
  // opening notes went the other way (attack settling, a warm-up
  // climb into the scale): ドシラソ… after a rising approach is
  // still a descending scale, and the words should say so.
  const bestRun = (direction: 1 | -1) => {
    let best: { start: number; count: number; net: number } | null = null;
    for (let i = 0; i < notes.length; i++) {
      let runUp = 0;
      let runDown = 0;
      for (let j = i + 1; j < notes.length; j++) {
        const diff = (notes[j]?.midi ?? 0) - (notes[j - 1]?.midi ?? 0);
        if (diff > 0) runUp += diff;
        else runDown += -diff;
        const netRun = (notes[j]?.midi ?? 0) - (notes[i]?.midi ?? 0);
        const count = j - i + 1;
        const directed =
          direction === -1
            ? netRun <= -6 && runDown >= runUp * 3 + 3
            : netRun >= 6 && runUp >= runDown * 3 + 3;
        if (count >= 5 && directed) {
          if (
            !best ||
            count > best.count ||
            (count === best.count && Math.abs(netRun) > Math.abs(best.net))
          ) {
            best = { start: i, count, net: netRun };
          }
        }
      }
    }
    return best;
  };
  const downRun = bestRun(-1);
  const upRun = bestRun(1);
  const runShape = (
    run: { start: number; count: number; net: number },
    word: string,
  ) =>
    `${run.start > 1 ? "途中から" : ""}一段ずつ${word}流れ（全体で${relationWord(run.net)}）`;

  let shape: string;
  if (same === moves) {
    shape = `同じ高さ（${noteName(first)}あたり）を${notes.length}回繰り返していた`;
  } else if (
    downRun &&
    downRun.count >= Math.ceil(notes.length / 2) &&
    (!upRun || Math.abs(downRun.net) >= Math.abs(upRun.net))
  ) {
    shape = runShape(downRun, "下がっていく");
  } else if (
    upRun &&
    upRun.count >= Math.ceil(notes.length / 2) &&
    (!downRun || Math.abs(upRun.net) > Math.abs(downRun.net))
  ) {
    shape = runShape(upRun, "上がっていく");
  } else if (down >= 2 && net <= -3 && totalDown >= totalUp * 2 + 2) {
    shape =
      typicalStep <= 3
        ? `一段ずつ下がっていく流れ（全体で${relationWord(net)}）`
        : `下がっていく流れ（全体で${relationWord(net)}）`;
  } else if (up >= 2 && net >= 3 && totalUp >= totalDown * 2 + 2) {
    shape =
      typicalStep <= 3
        ? `一段ずつ上がっていく流れ（全体で${relationWord(net)}）`
        : `上がっていく流れ（全体で${relationWord(net)}）`;
  } else if (down > up && net <= -5 && totalDown > totalUp) {
    shape = `全体としては下がっていく流れ（全体で${relationWord(net)}）`;
  } else if (up > down && net >= 5 && totalUp > totalDown) {
    shape = `全体としては上がっていく流れ（全体で${relationWord(net)}）`;
  } else if (same >= Math.ceil(moves / 2)) {
    shape = `同じ高さの繰り返しが中心で、ときどき動いていた`;
  } else {
    shape = `上がったり下がったりする流れ`;
  }
  return `${shape}。音の並び（近似）: ${sequence}`;
}

function median(values: number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  const hi = sorted[mid] ?? 0;
  if (sorted.length % 2 === 1) return hi;
  return ((sorted[mid - 1] ?? hi) + hi) / 2;
}

// Tempo from onsets: assign each onset a beat index from the
// median interval, then fit the beat length by least squares over
// the whole span. The median interval alone rounds to a whole
// frame count and drifts against the grid over a long phrase (a
// 0.53s beat read as 0.5333s puts the thirtieth beat a sixteenth
// early), while a plain mean of intervals is biased by which
// onsets the detector happened to catch. The regression uses
// every onset's position, so neither rounding nor a missing
// weak-beat onset moves it much.
function tempoFromOnsets(onsetTimes: number[]): number | null {
  if (onsetTimes.length < 6) return null;
  const intervals: number[] = [];
  for (let i = 1; i < onsetTimes.length; i++) {
    const gap = (onsetTimes[i] ?? 0) - (onsetTimes[i - 1] ?? 0);
    if (gap >= 0.22 && gap <= 1.6) intervals.push(gap);
  }
  const med = median(intervals);
  if (med == null || med <= 0) return null;
  const origin = onsetTimes[0] ?? 0;
  const points: { index: number; t: number }[] = [];
  for (const t of onsetTimes) {
    const index = Math.round((t - origin) / med);
    if (Math.abs(t - origin - index * med) > med * 0.35) continue;
    if (points.some((point) => point.index === index)) continue;
    points.push({ index, t });
  }
  if (points.length < 6) return 60 / med;
  const meanIndex = points.reduce((sum, point) => sum + point.index, 0) / points.length;
  const meanT = points.reduce((sum, point) => sum + point.t, 0) / points.length;
  let numerator = 0;
  let denominator = 0;
  for (const point of points) {
    numerator += (point.index - meanIndex) * (point.t - meanT);
    denominator += (point.index - meanIndex) ** 2;
  }
  if (denominator <= 0) return 60 / med;
  const beatSec = numerator / denominator;
  if (beatSec < med * 0.8 || beatSec > med * 1.25) return 60 / med;
  return 60 / beatSec;
}

function coefficientOfVariation(values: number[]): number | null {
  if (values.length < 4) return null;
  const mean = values.reduce((s, v) => s + v, 0) / values.length;
  if (mean <= 0) return null;
  const variance = values.reduce((s, v) => s + (v - mean) ** 2, 0) / values.length;
  return Math.sqrt(variance) / mean;
}


/**
 * YIN pitch estimate. The previous normalized-autocorrelation peak
 * picker had to choose between the true period and its multiples /
 * fractions with a single relative threshold, which is exactly how a
 * sung note landed an octave low (シ2) or on a harmonic (ド♯5). YIN's
 * cumulative-mean-normalized difference function instead takes the
 * first deep dip as the period, which resists both directions of
 * octave error for voice-like periodic sounds.
 */
export function yinPitch(buf: Float32Array, sampleRate: number): number | null {
  const size = buf.length;
  let rms = 0;
  for (let i = 0; i < size; i++) rms += (buf[i] ?? 0) ** 2;
  rms = Math.sqrt(rms / size);
  // Very quiet playing through a small speaker can sit near the room
  // noise in absolute level; the periodicity test below (a deep CMND
  // dip) is what separates a faint tone from noise, so the absolute
  // gate stays low and lets it decide.
  if (rms < 0.0022) return null;

  // Detection range matches the display: a full octave beyond the
  // grand staff on each side (G1 ≈ 49Hz to F6 ≈ 1397Hz), with margin.
  const minLag = Math.max(2, Math.floor(sampleRate / 1500));
  const maxLag = Math.min(Math.floor(sampleRate / 45), Math.floor(size / 2));
  if (maxLag <= minLag) return null;
  const window = size - maxLag;

  const diff = new Float32Array(maxLag + 1);
  for (let lag = 1; lag <= maxLag; lag++) {
    let sum = 0;
    for (let i = 0; i < window; i++) {
      const delta = (buf[i] ?? 0) - (buf[i + lag] ?? 0);
      sum += delta * delta;
    }
    diff[lag] = sum;
  }
  // Cumulative mean normalization.
  const cmnd = new Float32Array(maxLag + 1);
  cmnd[0] = 1;
  let running = 0;
  for (let lag = 1; lag <= maxLag; lag++) {
    running += diff[lag] ?? 0;
    cmnd[lag] = running > 0 ? ((diff[lag] ?? 0) * lag) / running : 1;
  }

  const threshold = 0.14;
  let lag = -1;
  for (let candidate = minLag; candidate <= maxLag; candidate++) {
    if ((cmnd[candidate] ?? 1) < threshold) {
      // Walk to the bottom of this dip.
      let bottom = candidate;
      while (
        bottom + 1 <= maxLag &&
        (cmnd[bottom + 1] ?? 1) < (cmnd[bottom] ?? 1)
      ) {
        bottom += 1;
      }
      lag = bottom;
      break;
    }
  }
  if (lag < 0) {
    // No dip under threshold: accept the global minimum only when it
    // is still clearly periodic (breathy voice, piano decay).
    let best = 1;
    for (let candidate = minLag; candidate <= maxLag; candidate++) {
      if ((cmnd[candidate] ?? 1) < best) {
        best = cmnd[candidate] ?? 1;
        lag = candidate;
      }
    }
    if (lag < 0 || best > 0.3) return null;
  }

  // Parabolic interpolation for a fractional lag.
  let refined = lag;
  if (lag > minLag && lag < maxLag) {
    const a = cmnd[lag - 1] ?? 1;
    const b = cmnd[lag] ?? 1;
    const c = cmnd[lag + 1] ?? 1;
    const denom = a - 2 * b + c;
    if (denom > 0) refined = lag + (0.5 * (a - c)) / denom;
  }
  return sampleRate / refined;
}

/**
 * Polyphonic (multi-pitch) detection: every note sounding at once,
 * so both hands and chords are heard as what they are instead of
 * collapsing into one dominant pitch — the opening ド3＋ミ4 of the
 * demo used to come out as a single ソ♯4, a harmonic of the pair.
 *
 * Method, in-house and deliberately simple enough to reason about:
 * a Hann-windowed FFT magnitude spectrum at two resolutions (4096
 * samples for the treble, 8192 for the bass, where a semitone is
 * only a few Hz), then greedy harmonic-template matching. Each
 * candidate pitch is scored by the weighted magnitude at its
 * harmonic series; the best candidate is accepted and its expected
 * harmonic series is subtracted from the spectrum before the next
 * round. That subtraction is the harmonic suppression: a partial
 * that is only the 3rd harmonic of a bass note is explained away
 * by the bass note and never becomes a note of its own, while a
 * real note sitting on a harmonic position (ソ4 over ド3, ラ4 over
 * ラ2) keeps the part of its fundamental the template cannot
 * explain and is still found. A candidate next to an accepted
 * note must have a comparable fundamental, so spectral leakage
 * beside a strong note does not become a neighbour note, while a
 * real semitone cluster (two comparable fundamentals) survives.
 */
export interface PolyphonicNote {
  midi: number;
  amp: number; // fundamental amplitude estimate, 0..~1
}

// How much of an accepted note's harmonic series is explained away
// before the next candidate is judged, as a multiple of its
// fundamental amplitude. The values are well above a piano's own
// partial ratios because a small speaker can resonate at one
// partial and make it nearly as loud as the fundamental itself (a
// played ミ4 through a speaker once carried its 3rd partial at
// 0.95x the fundamental, and the old 0.32 template left a residual
// that was detected as a separate シ5). They stay below 1 so a
// real note struck on a harmonic position with a fundamental
// clearly stronger than the partial it sits on keeps the excess
// and is still found. Subtracting the measured partial magnitude
// instead was tried and rejected: it also carves away energy
// belonging to neighbouring real notes, which changed candidate
// ordering enough to invent low shadow notes in the final chord
// of the demo.
const POLY_TEMPLATE = [1, 0.62, 0.75, 0.55, 0.4, 0.32, 0.26, 0.22];
// Semitone distances of the harmonic series (2x, 3x, 4x, 5x, 6x,
// 8x): a candidate sitting exactly there relative to a stronger
// accepted note is that note's partial — or, below it, a
// subharmonic shadow whose own harmonics coincide with the real
// note — unless its fundamental is comparable to the real note's.
const HARMONIC_INTERVALS = [12, 19, 24, 28, 31, 36];
const POLY_WEIGHTS = [1, 0.55, 0.4, 0.3, 0.24, 0.19, 0.16, 0.13];
const POLY_MIN_MIDI = 36; // C2
const POLY_MAX_MIDI = 89; // F6, the top of the displayed staff range

function freqOfMidi(midi: number): number {
  return 440 * Math.pow(2, (midi - 69) / 12);
}

/**
 * Amplitude-normalized Hann FFT magnitude spectrum: a sinusoid of
 * amplitude A peaks at about A. `samples.length` must be a power
 * of two. Exported so the detector can be exercised offline
 * against synthesized performances.
 */
export function magnitudeSpectrum(samples: Float32Array): Float32Array {
  const n = samples.length;
  const re = new Float64Array(n);
  const im = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const w = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (n - 1));
    re[i] = (samples[i] ?? 0) * w;
  }
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      const tr = re[i] ?? 0;
      re[i] = re[j] ?? 0;
      re[j] = tr;
      const ti = im[i] ?? 0;
      im[i] = im[j] ?? 0;
      im[j] = ti;
    }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = (-2 * Math.PI) / len;
    const wr = Math.cos(ang);
    const wi = Math.sin(ang);
    for (let i = 0; i < n; i += len) {
      let cwr = 1;
      let cwi = 0;
      for (let k = 0; k < len / 2; k++) {
        const ur = re[i + k] ?? 0;
        const ui = im[i + k] ?? 0;
        const xr = re[i + k + len / 2] ?? 0;
        const xi = im[i + k + len / 2] ?? 0;
        const vr = xr * cwr - xi * cwi;
        const vi = xr * cwi + xi * cwr;
        re[i + k] = ur + vr;
        im[i + k] = ui + vi;
        re[i + k + len / 2] = ur - vr;
        im[i + k + len / 2] = ui - vi;
        const nwr = cwr * wr - cwi * wi;
        cwi = cwr * wi + cwi * wr;
        cwr = nwr;
      }
    }
  }
  const mag = new Float32Array(n / 2);
  for (let i = 0; i < n / 2; i++) {
    mag[i] = (4 / n) * Math.hypot(re[i] ?? 0, im[i] ?? 0);
  }
  return mag;
}

// Hann main-lobe profile: magnitude at a bin offset from a
// sinusoid's peak, relative to the peak. Subtracting an accepted
// note's harmonics with this shape removes its leakage skirt as
// well as the peak bin, so neighbours are not re-detected from
// the skirt.
function hannProfile(x: number): number {
  const ax = Math.abs(x);
  if (ax < 1e-6) return 1;
  if (ax >= 2) return 0.02 / ax;
  return Math.abs(Math.sin(Math.PI * x) / (Math.PI * x * (1 - x * x)));
}

export function detectPolyphonicNotes(
  shortMag: Float32Array,
  longMag: Float32Array | null,
  sampleRate: number,
): PolyphonicNote[] {
  interface Residual {
    data: Float32Array;
    binHz: number;
  }
  const residuals: Residual[] = [
    { data: Float32Array.from(shortMag), binHz: sampleRate / (shortMag.length * 2) },
  ];
  if (longMag) {
    residuals.push({
      data: Float32Array.from(longMag),
      binHz: sampleRate / (longMag.length * 2),
    });
  }
  // Below ~220Hz the long window's finer bins are what separate
  // bass semitones; above it the short window keeps note changes
  // from smearing into false simultaneities.
  const residualFor = (freq: number): Residual =>
    freq < 220 && residuals[1] ? residuals[1] : (residuals[0] as Residual);

  const magAt = (freq: number): number => {
    const { data, binHz } = residualFor(freq);
    const center = freq / binHz;
    // Search only within about half a semitone of the candidate:
    // a wider window lets a neighbouring note's peak pose as this
    // candidate's harmonic (レ4's fundamental once posed as the
    // 2nd harmonic of ド♯3 and invented that note beside ド3).
    const radius = Math.max(0.55, Math.min(1, (0.45 * freq * 0.05946) / binHz));
    const lo = Math.max(1, Math.ceil(center - radius));
    const hi = Math.min(data.length - 2, Math.floor(center + radius));
    let peakBin = Math.min(data.length - 2, Math.max(1, Math.round(center)));
    let peak = 0;
    for (let b = lo; b <= hi; b++) {
      const value = data[b] ?? 0;
      if (value > peak) {
        peak = value;
        peakBin = b;
      }
    }
    if (peak <= 0) return 0;
    const a = data[peakBin - 1] ?? 0;
    const c = data[peakBin + 1] ?? 0;
    const denom = a - 2 * peak + c;
    if (denom >= 0 || a <= 0 || c <= 0) return peak;
    const delta = (0.5 * (a - c)) / denom;
    if (Math.abs(delta) > 1) return peak;
    return Math.min(peak * 1.3, Math.max(peak, peak - 0.25 * (a - c) * delta));
  };

  const subtract = (freq: number, amp: number) => {
    for (const { data, binHz } of residuals) {
      const center = freq / binHz;
      const lo = Math.max(1, Math.floor(center) - 3);
      const hi = Math.min(data.length - 1, Math.ceil(center) + 3);
      for (let b = lo; b <= hi; b++) {
        data[b] = Math.max(0, (data[b] ?? 0) - amp * hannProfile(b - center));
      }
    }
  };

  // Local background magnitude around a frequency, from the
  // untouched spectra: the median of the sidebands either side of
  // the peak. A real note's fundamental and harmonics stand well
  // above their local background even when the note is very quiet;
  // touch noise (a key thud, a fingertip rustle, a screen tap) is
  // broadband, so its spectrum is roughly level and no candidate
  // frequency stands above its surroundings. This is what lets the
  // absolute floors below drop for quiet speaker playing without
  // letting broadband transients in as notes.
  const originals: Residual[] = [
    { data: shortMag, binHz: sampleRate / (shortMag.length * 2) },
  ];
  if (longMag) {
    originals.push({ data: longMag, binHz: sampleRate / (longMag.length * 2) });
  }
  const backgroundCache = new Map<number, number>();
  const backgroundAt = (freq: number): number => {
    const key = Math.round(freq);
    const cached = backgroundCache.get(key);
    if (cached != null) return cached;
    const source =
      freq < 220 && originals[1] ? originals[1] : (originals[0] as Residual);
    const samples: number[] = [];
    for (const [loRatio, hiRatio] of [
      [0.78, 0.92],
      [1.09, 1.28],
    ] as const) {
      for (let i = 0; i < 10; i++) {
        const ratio = loRatio * Math.pow(hiRatio / loRatio, i / 9);
        const bin = Math.round((freq * ratio) / source.binHz);
        if (bin >= 1 && bin < source.data.length) {
          samples.push(source.data[bin] ?? 0);
        }
      }
    }
    const background = median(samples) ?? 0;
    backgroundCache.set(key, background);
    return background;
  };

  const notes: PolyphonicNote[] = [];
  let firstScore = 0;
  for (let iter = 0; iter < 8; iter++) {
    let best: (PolyphonicNote & { score: number }) | null = null;
    for (let midi = POLY_MIN_MIDI; midi <= POLY_MAX_MIDI; midi++) {
      if (notes.some((note) => note.midi === midi)) continue;
      const freq = freqOfMidi(midi);
      const fund = magAt(freq);
      if (fund < 0.003) continue;
      // The fundamental must stand above its local background.
      // Broadband touch noise fails this at any loudness; a faint
      // real note passes it however quiet it is, as long as it is
      // audible above the room at all.
      const background = backgroundAt(freq);
      if (fund < background * 1.9 && fund < 0.035) continue;
      // Leakage beside an accepted note is not a neighbour note
      // unless its fundamental is comparable to that note's.
      if (notes.some((note) => Math.abs(note.midi - midi) === 1 && fund < note.amp * 0.4)) {
        continue;
      }
      let score = 0;
      let harmonicSupport = 0;
      for (let h = 1; h <= 8; h++) {
        if (freq * h > 6500) break;
        const mag = magAt(freq * h);
        score += (POLY_WEIGHTS[h - 1] ?? 0) * mag;
        // A played note (piano, voice, guitar) has harmonics that
        // also stand above their background. A touch thud is a
        // lone low resonance with a click on top: its "harmonics"
        // are just the click's flat spectrum.
        if (
          h >= 2 &&
          h <= 4 &&
          mag >= Math.max(backgroundAt(freq * h) * 1.7, fund * 0.06)
        ) {
          harmonicSupport += 1;
        }
      }
      // The fundamental must carry a real share of the score: a
      // candidate whose own fundamental is only leakage scores
      // mostly through harmonics it does not own.
      if (fund < score * 0.22) continue;
      // And the harmonics must carry some of it too, unless the
      // fundamental towers over its background (a near-pure tone).
      // A lone resonance with no harmonic structure is a thud.
      const peaky = fund >= background * 4.5;
      if (!peaky && (harmonicSupport === 0 || (score - fund) / score < 0.1)) {
        continue;
      }
      if (!best || score > best.score) best = { midi, amp: fund, score };
    }
    if (!best) break;
    if (iter === 0) firstScore = best.score;
    const ampFloor = Math.max(0.0038, (notes[0]?.amp ?? best.amp) * 0.055);
    if (best.amp < ampFloor || best.score < firstScore * 0.07) break;
    notes.push({ midi: best.midi, amp: best.amp });
    const freq = freqOfMidi(best.midi);
    for (let h = 1; h <= 8; h++) {
      if (freq * h > 6500) break;
      subtract(freq * h, best.amp * (POLY_TEMPLATE[h - 1] ?? 0));
    }
  }
  return notes.sort((a, b) => a.midi - b.midi);
}

/**
 * Pulse points from detected note starts, clustered so a chord is
 * one point. Energy onsets alone miss soft weak-beat notes under
 * the previous note's ring (a clear 4/4 demo once read as BPM 74
 * because only the accented beats registered as onsets), while the
 * note detector hears those notes fine. Tempo and meter therefore
 * read the note starts when there are enough of them, with the
 * loudness just after each start as its accent strength.
 */
function pulseFromNotes(
  notes: NoteEvent[],
  // The whole session's loudness trail, NOT the pitch bar's
  // 45-second display history. Reading tempo/meter from the
  // display window was a real bug (2026-12-13): a 97-second
  // through-play's meter came from its last 45 seconds only,
  // and the phase — the first note's place in its bar — was
  // measured from an arbitrary mid-piece onset, then applied
  // to the piece's first note. The same song read 4/4 one time
  // and 3/4 the next, with the pickup shifting between takes.
  rmsTrail: { t: number; rms: number }[],
): { times: number[]; peaks: number[] } {
  const starts = notes.map((note) => note.start).sort((a, b) => a - b);
  const times: number[] = [];
  for (const start of starts) {
    const last = times[times.length - 1];
    if (last == null || start - last > 0.09) times.push(start);
  }
  const peaks = times.map((start) => {
    let peak = 0;
    for (const sample of rmsTrail) {
      if (sample.t < start - 0.02) continue;
      if (sample.t > start + 0.12) break;
      peak = Math.max(peak, sample.rms);
    }
    return peak > 0 ? peak : 0.05;
  });
  return { times, peaks };
}

/**
 * A meter the player has taught us for this song (「この曲は2/2」).
 * When present it is not a soft prior: the signature is the
 * player's own knowledge of their sheet music, so estimation
 * only fills in the phase (where the first note sits in its
 * bar) unless the pickup length was taught too.
 */
export interface MeterHint {
  beatsPerBar: number;
  beatUnit: 2 | 4;
  /** Pickup length in quarter units, when taught; null = read the phase. */
  pickupBeats: number | null;
}

/**
 * Meter reading from accent periodicity, judged relative to this
 * performance — never against a fixed accent contrast.
 *
 * Practice is unsteady by premise, and the microphone hears accent
 * strength through pitch and speaker resonance as much as through
 * the player's hands (in the 2026-12-13 scale recording, one
 * resonating ミ4 peak was 2.5x the median and dragged the whole
 * judgment). A fixed threshold on raw contrast therefore rejected
 * a perfectly even, readable performance for being a few hundredths
 * short. So instead:
 *
 * - Strengths are read in log space (loudness is a ratio) and
 *   winsorized at the performance's own median ± 2.5 robust
 *   standard deviations (MAD-based), so one resonating pitch
 *   cannot speak for the whole bar.
 * - Each candidate meter — 2/4, 3/4, 4/4, and 2/2 — is scored
 *   by the correlation between accent strength and the accent
 *   profile that meter implies, blended with where onsets land
 *   in the bar (a downbeat usually has a note starting on it;
 *   long notes and rests leave weak beats empty in a pattern
 *   the meter predicts). Both are effect sizes relative to this
 *   performance's own spread.
 * - 2/2 shares its bar length and barlines with 4/4; what
 *   separates them is the beat unit. In 2/2 the two half-note
 *   beats carry the bar and the quarter subdivisions between
 *   them are weak or empty, and the quarter pulse tends to run
 *   faster (the beat being felt is the half note). In 4/4 all
 *   four quarters are beats, with a medium third. The profiles
 *   and priors encode exactly that, and no more: at a moderate
 *   tempo with even quarters the two are genuinely hard to tell
 *   apart by ear, which is why the player can correct the meter
 *   and have the correction remembered for the song.
 * - The prior toward 4/4 for an even sequence is deliberately
 *   small. It used to be large enough to pull a 2/2 piece into
 *   4/4 whenever accents were weak; now an even sequence still
 *   leans 4/4 at low confidence (a scale is grouped in four),
 *   but clear 2/2, 2/4, or 3/4 shapes outweigh it easily.
 *   Starting on the downbeat carries a modest prior of its
 *   own: practice usually starts at a barline (the first
 *   chord), and without it the same song's phase flipped
 *   between takes on weak accents. A clear pickup still wins.
 *
 * Null is reserved for having nothing to read a meter from: no
 * tempo, or fewer than nine onsets landing on the beat grid.
 * Confidence reports how much the accents themselves supported
 * the reading (prior-only readings sit near 0.44); callers hedge
 * their wording by it rather than dropping the meter. A taught
 * meter (hint) returns at high confidence, marked corrected.
 */
export function estimateMeter(
  onsetTimes: number[],
  onsetPeaks: number[],
  tempoBpm: number | null,
  hint?: MeterHint | null,
): MeasureMeter | null {
  if (tempoBpm == null || onsetTimes.length < 9) return null;
  const beatSec = 60 / tempoBpm;
  const origin = onsetTimes[0];
  if (origin == null) return null;
  // One strength per beat: a chord is one accent, however many
  // onsets the detector split it into.
  const strengthByBeat = new Map<number, number>();
  for (let i = 0; i < onsetTimes.length; i++) {
    const t = onsetTimes[i];
    if (t == null) continue;
    const beatFloat = (t - origin) / beatSec;
    const beat = Math.round(beatFloat);
    if (Math.abs(beatFloat - beat) > 0.2) continue;
    const strength = onsetPeaks[i] ?? 0.05;
    const existing = strengthByBeat.get(beat);
    if (existing == null || strength > existing) {
      strengthByBeat.set(beat, strength);
    }
  }
  const placed = [...strengthByBeat.entries()]
    .map(([beat, strength]) => ({ beat, strength }))
    .sort((a, b) => a.beat - b.beat);
  const firstBeat = placed[0]?.beat;
  const lastBeat = placed[placed.length - 1]?.beat;
  if (placed.length < 9 || firstBeat == null || lastBeat == null) return null;
  if (lastBeat - firstBeat < 8) return null;

  // Log strengths, winsorized against this performance's own
  // median and MAD so a resonating pitch cannot dominate.
  const logStrengths = placed.map((p) => Math.log(Math.max(p.strength, 1e-6)));
  const center = median(logStrengths) ?? 0;
  const mad = median(logStrengths.map((v) => Math.abs(v - center))) ?? 0;
  // The floor keeps the cap meaningful when most accents are
  // identical (MAD 0) but one spike stands out.
  const cap = Math.max(2.5 * 1.4826 * mad, 0.35);
  const accents = logStrengths.map((v) =>
    Math.min(Math.max(v, center - cap), center + cap),
  );
  const accentMean = accents.reduce((sum, v) => sum + v, 0) / accents.length;
  const accentSd = Math.sqrt(
    accents.reduce((sum, v) => sum + (v - accentMean) ** 2, 0) / accents.length,
  );

  interface CandidateDef {
    beatsPerBar: number;
    beatUnit: 2 | 4;
    /** Accent level each quarter position in the bar implies. */
    profile: number[];
    /** How likely a note starts on each quarter position. */
    presence: number[];
    prior: number;
  }
  // Priors in effect-size units, kept small on purpose (see the
  // doc comment): 4/4 is the ordinary grouping for an even
  // sequence, but only just. 2/2's prior rises with the quarter
  // pulse — cut time is felt in two half-note beats, so a fast
  // quarter pulse with weak subdivisions is its signature —
  // and falls at slow tempi, where four quarter beats are the
  // natural feel. Clear accents (effect ~0.5+) swamp all of
  // these; weak ones lean the way a listener would lean.
  const cutTimePrior =
    tempoBpm >= 132 ? 0.06 : tempoBpm >= 112 ? 0.03 : tempoBpm >= 96 ? 0.0 : -0.04;
  const defs: CandidateDef[] = [
    { beatsPerBar: 2, beatUnit: 4, profile: [2, 0], presence: [1, 0.7], prior: 0.02 },
    { beatsPerBar: 3, beatUnit: 4, profile: [2, 0, 0], presence: [1, 0.7, 0.7], prior: 0 },
    { beatsPerBar: 4, beatUnit: 4, profile: [3, 1, 2, 1], presence: [1, 0.8, 0.9, 0.8], prior: 0.05 },
    // 2/2: two half-note beats. The quarters between them are
    // subdivisions — weak when present, often absent entirely.
    { beatsPerBar: 4, beatUnit: 2, profile: [3, 0.2, 2.4, 0.2], presence: [1, 0.35, 1, 0.35], prior: cutTimePrior },
  ];

  interface Candidate {
    def: CandidateDef;
    phase: number;
    /** Blended accent + presence correlation, -1..1. */
    effect: number;
    /** Effect plus the musical prior; what candidates compete on. */
    adjusted: number;
  }

  const correlation = (expected: number[], values: number[]): number => {
    const n = values.length;
    if (n === 0) return 0;
    const expectedMean = expected.reduce((sum, v) => sum + v, 0) / n;
    const valueMean = values.reduce((sum, v) => sum + v, 0) / n;
    let covariance = 0;
    let expectedVariance = 0;
    let valueVariance = 0;
    for (let i = 0; i < n; i++) {
      const expectedDeviation = (expected[i] ?? 0) - expectedMean;
      const valueDeviation = (values[i] ?? 0) - valueMean;
      covariance += expectedDeviation * valueDeviation;
      expectedVariance += expectedDeviation ** 2;
      valueVariance += valueDeviation ** 2;
    }
    // The epsilon guard matters: perfectly even accents leave
    // only floating-point noise in the spread, and dividing by
    // it would invent a correlation out of rounding.
    if (expectedVariance <= 1e-12 || valueVariance <= 1e-12) return 0;
    return covariance / Math.sqrt(expectedVariance * valueVariance);
  };

  const candidates: Candidate[] = [];
  for (const def of defs) {
    if (
      hint &&
      (def.beatsPerBar !== hint.beatsPerBar || def.beatUnit !== hint.beatUnit)
    ) {
      continue;
    }
    const { beatsPerBar } = def;
    let best: Candidate | null = null;
    // Try every phase: the first onset need not be a downbeat,
    // and a pickup is an ordinary way for a song to start.
    for (let phase = 0; phase < beatsPerBar; phase++) {
      if (hint?.pickupBeats != null) {
        const taughtPhase =
          ((beatsPerBar - (hint.pickupBeats % beatsPerBar)) % beatsPerBar);
        if (phase !== taughtPhase) continue;
      }
      let downCount = 0;
      const expectedAccent: number[] = [];
      for (let i = 0; i < placed.length; i++) {
        const beat = placed[i]?.beat ?? 0;
        const inBar = (((beat + phase) % beatsPerBar) + beatsPerBar) % beatsPerBar;
        if (inBar === 0) downCount += 1;
        expectedAccent.push(def.profile[inBar] ?? 0);
      }
      if (downCount < 3 || placed.length - downCount < 5) continue;
      const accentEffect =
        accentSd > 1e-9 ? correlation(expectedAccent, accents) : 0;
      // Onset presence over the whole beat span: which quarter
      // positions actually get a note starting on them. This is
      // what hears a half-note beat (positions 1 and 3 empty)
      // and what keeps a 3/4 reading from winning on accents
      // alone when the notes themselves group in four.
      const expectedPresence: number[] = [];
      const actualPresence: number[] = [];
      for (let beat = firstBeat; beat <= lastBeat; beat++) {
        const inBar = (((beat + phase) % beatsPerBar) + beatsPerBar) % beatsPerBar;
        expectedPresence.push(def.presence[inBar] ?? 0);
        actualPresence.push(strengthByBeat.has(beat) ? 1 : 0);
      }
      const presenceEffect = correlation(expectedPresence, actualPresence);
      const effect = accentEffect * 0.72 + presenceEffect * 0.28;
      const adjusted =
        effect + def.prior + (phase === 0 ? 0.04 : 0);
      if (!best || adjusted > best.adjusted) {
        best = { def, phase, effect, adjusted };
      }
    }
    if (best) candidates.push(best);
  }
  if (candidates.length === 0) {
    // A taught meter with too little grid to place a phase on
    // still stands: the player knows their sheet music.
    if (hint) {
      const beatsPerBar = hint.beatsPerBar;
      return {
        beatsPerBar,
        beatUnit: hint.beatUnit,
        confidence: 0.95,
        phase:
          hint.pickupBeats != null
            ? (beatsPerBar - (hint.pickupBeats % beatsPerBar)) % beatsPerBar
            : 0,
        corrected: true,
      };
    }
    return null;
  }
  candidates.sort((a, b) => b.adjusted - a.adjusted);
  let chosen = candidates[0];
  if (!chosen) return null;

  // A four-quarter accent pattern (strong–weak–medium–weak) also
  // fits 2/4 with the medium beat as a downbeat. What separates
  // them is the hierarchy inside the bar: if the downbeats stand
  // well above the beat-3 accents at the aligned phase (a ratio
  // within this performance), the bar is four quarters long —
  // 4/4 or 2/2 — not two, even when the 2/4 correlation edges
  // out the four-quarter one.
  const fourQuarter = candidates
    .filter((entry) => entry.def.beatsPerBar === 4)
    .sort((a, b) => b.adjusted - a.adjusted)[0];
  const two = candidates.find((entry) => entry.def.beatsPerBar === 2);
  if (
    !hint &&
    fourQuarter &&
    two &&
    fourQuarter.effect > 0 &&
    fourQuarter.phase % 2 === two.phase &&
    (chosen === fourQuarter || chosen === two)
  ) {
    let downSum = 0;
    let downCount = 0;
    let beatThreeSum = 0;
    let beatThreeCount = 0;
    for (let i = 0; i < placed.length; i++) {
      const beat = placed[i]?.beat ?? 0;
      const accent = accents[i] ?? 0;
      const inBar = (((beat + fourQuarter.phase) % 4) + 4) % 4;
      if (inBar === 0) {
        downSum += accent;
        downCount += 1;
      } else if (inBar === 2) {
        beatThreeSum += accent;
        beatThreeCount += 1;
      }
    }
    if (
      downCount >= 3 &&
      beatThreeCount >= 3 &&
      Math.exp(downSum / downCount - beatThreeSum / beatThreeCount) >= 1.25
    ) {
      chosen = fourQuarter;
    }
  }

  if (hint) {
    return {
      beatsPerBar: chosen.def.beatsPerBar,
      beatUnit: chosen.def.beatUnit,
      confidence: 0.95,
      phase: chosen.phase,
      corrected: true,
    };
  }
  const runnerUp = Math.max(
    ...candidates
      .filter((entry) => entry !== chosen)
      .map((entry) => entry.adjusted),
    -Infinity,
  );
  const margin = Number.isFinite(runnerUp) ? chosen.adjusted - runnerUp : 0;
  const confidence = Math.min(
    0.92,
    Math.max(
      0.42,
      0.42 + 0.65 * Math.max(0, chosen.effect) + 0.25 * Math.max(0, margin),
    ),
  );
  return {
    beatsPerBar: chosen.def.beatsPerBar,
    beatUnit: chosen.def.beatUnit,
    confidence,
    phase: chosen.phase,
  };
}

/**
 * Phase (the first note's place in its bar) from the notes alone,
 * for re-notating a performance under a corrected meter when the
 * accent peaks are no longer at hand. Downbeats are where low
 * notes and long notes start and where onsets gather; the phase
 * that puts the most of that weight on bar starts wins. This is
 * only a phase reading — the signature itself is the player's.
 */
export function estimatePhaseFromNotes(
  notes: { midi: number; start: number; dur: number }[],
  tempoBpm: number | null,
  beatsPerBar: number,
): number {
  if (tempoBpm == null || tempoBpm <= 0 || notes.length === 0) return 0;
  const beatSec = 60 / tempoBpm;
  const origin = Math.min(...notes.map((note) => note.start));
  let bestPhase = 0;
  let bestScore = -Infinity;
  for (let phase = 0; phase < beatsPerBar; phase++) {
    let score = phase === 0 ? 0.5 : 0;
    for (const note of notes) {
      const beatFloat = (note.start - origin) / beatSec;
      const beat = Math.round(beatFloat);
      if (Math.abs(beatFloat - beat) > 0.2) continue;
      const inBar = (((beat + phase) % beatsPerBar) + beatsPerBar) % beatsPerBar;
      const weight =
        1 + (note.midi < 60 ? 1.2 : 0) + Math.min(1.5, note.dur / beatSec / 2);
      if (inBar === 0) score += weight;
      else if (beatsPerBar === 4 && inBar === 2) score += weight * 0.45;
      else score -= weight * 0.25;
    }
    if (score > bestScore) {
      bestScore = score;
      bestPhase = phase;
    }
  }
  return bestPhase;
}

export class ListeningEngine {
  private analyser: AnalyserNode;
  private sampleRate: number;
  private clock: () => number;
  private onEvent: (event: ListenEvent) => void;
  private onUpdate: (state: LiveState) => void;

  private raf = 0;
  private requestFrame: (cb: () => void) => number;
  private cancelFrame: (id: number) => void;
  private startedAt = 0;
  private lastUpdateAt = 0;
  private eventSeq = 0;

  private timeData: Float32Array;
  private freqData: Float32Array;

  private noiseFloor = 0.0016;
  private rmsAvg = 0;
  private levelPeak = 0;
  private sounding = false;
  private silenceSince: number | null = null;
  // Touch-noise rejection: a key thud, a fingertip rustle, or a tap
  // on the screen is a short broadband burst — spectrally flat, with
  // no harmonic peaks standing over the background — while a played
  // note, however quiet through a small speaker, is a set of
  // harmonic peaks that sustains. The engine therefore judges
  // "sounding" by tonality (spectral flatness + peak crest), not by
  // loudness alone, and holds each energy onset as pending until
  // tonal sustain (or a newly detected note) confirms it. A burst
  // that dies within ~0.3s without tonal sustain is dropped, never
  // counted as an onset, a note, or the start of the session.
  // Relaxed for band practice, where drums and other percussive
  // sounds are the music, not noise.
  private touchReject: boolean;
  private lastTonalAt = -10;
  private candidateSince: number | null = null;
  private spectrumPowers: Float64Array;

  private firstSoundAt: number | null = null;
  private lastSoundAt: number | null = null;
  private stretchStart: number | null = null;
  private longestStretch = 0;
  private pauseCount = 0;
  private longestPause = 0;
  private pendingPauseStart: number | null = null;

  private onsetTimes: number[] = [];
  private onsetPeaks: number[] = [];
  // Energy onsets awaiting tonal confirmation (see touchReject).
  private pendingOnsets: {
    t: number;
    peak: number;
    preRms: number;
    lowShare: number;
    highShare: number;
    noiseAtStart: boolean;
  }[] = [];
  private pendingHistoryOnsetT: number | null = null;

  private bandLow = 0;
  private bandMid = 0;
  private bandHigh = 0;

  // Segment bookkeeping for mid-practice verbalization: everything since
  // the last takeSegment() call, while the whole-session totals above keep
  // accumulating for the final summary.
  private pauses: { at: number; len: number }[] = [];
  private stretches: { start: number; end: number }[] = [];
  private segmentStartAt = 0;
  private segmentOnsetStartIdx = 0;
  private segmentBandLow = 0;
  private segmentBandMid = 0;
  private segmentBandHigh = 0;

  private lastLowEventAt = -100;
  private lastHighEventAt = -100;
  private flowMilestonesHit = new Set<number>();
  private lastPitchAt = 0;
  private currentNote: string | null = null;
  private currentMidi: number | null = null;
  private midiAt = -10;
  // A far jump candidate awaiting confirmation (see frame()).
  private pendingJumpMidi: number | null = null;
  private pendingJumpCount = 0;
  private noteClearAt = 0;

  private history: LiveState["history"] = [];
  // Whole-session loudness trail at ~20 samples a second, for
  // accent strengths in tempo/meter reading. The display history
  // above is a 45-second window; reading the meter from it made
  // long sessions' phase (pickup) arbitrary — see pulseFromNotes.
  private rmsTrail: { t: number; rms: number }[] = [];
  private rmsTrailPeak = 0;
  private rmsTrailLastAt = -1;
  // A meter the player taught us for this song, when known.
  private meterHint: MeterHint | null;
  // Every pitch estimate, kept for the contour summary. ~11 samples a
  // second, so even a long session stays small.
  private pitchSamples: { t: number; midi: number }[] = [];
  // Polyphonic detection (both hands / chords). Disabled for voice
  // practice, where a single sung line's formant-boosted harmonics
  // are exactly what a multi-pitch detector would mistake for
  // extra notes; the YIN line above already hears that well.
  private polyphonic: boolean;
  private polySamples: { t: number; notes: PolyphonicNote[] }[] = [];
  private lastPolyAt = -10;
  private currentPoly: PolyphonicNote[] = [];
  private polyAt = -10;
  private lastPolyNotes: PolyphonicNote[] = [];

  constructor(
    analyser: AnalyserNode,
    sampleRate: number,
    clock: () => number,
    onEvent: (event: ListenEvent) => void,
    onUpdate: (state: LiveState) => void,
    options: {
      polyphonic?: boolean;
      touchReject?: boolean;
      meterHint?: MeterHint | null;
      // Frame scheduler, injectable so a saved recording can be
      // replayed frame by frame offline (replay.ts) instead of
      // in real time. Defaults to the browser's animation frame.
      requestFrame?: (cb: () => void) => number;
      cancelFrame?: (id: number) => void;
    } = {},
  ) {
    this.polyphonic = options.polyphonic ?? true;
    this.touchReject = options.touchReject ?? true;
    this.meterHint = options.meterHint ?? null;
    this.requestFrame =
      options.requestFrame ?? ((cb) => requestAnimationFrame(cb));
    this.cancelFrame =
      options.cancelFrame ?? ((id) => cancelAnimationFrame(id));
    this.analyser = analyser;
    this.sampleRate = sampleRate;
    // The audio clock, not the wall clock: it tracks the sound itself.
    this.clock = clock;
    this.onEvent = onEvent;
    this.onUpdate = onUpdate;
    this.timeData = new Float32Array(analyser.fftSize);
    this.freqData = new Float32Array(analyser.frequencyBinCount);
    this.spectrumPowers = new Float64Array(analyser.frequencyBinCount);
  }

  start() {
    this.startedAt = this.clock();
    const loop = () => {
      this.raf = this.requestFrame(loop);
      this.frame();
    };
    loop();
  }

  stop(): FeatureSummary {
    this.cancelFrame(this.raf);
    this.flushPendingOnsets();
    const now = this.now();
    const first = this.firstSoundAt;
    const last = this.lastSoundAt;
    if (this.stretchStart != null && last != null) {
      this.longestStretch = Math.max(this.longestStretch, last - this.stretchStart);
    }
    const durationSec =
      first != null && last != null ? Math.max(0, Math.min(now, last + 3) - first) : 0;

    const intervals: number[] = [];
    for (let i = 1; i < this.onsetTimes.length; i++) {
      const a = this.onsetTimes[i - 1];
      const b = this.onsetTimes[i];
      if (a != null && b != null) {
        const gap = b - a;
        if (gap >= 0.22 && gap <= 1.6) intervals.push(gap);
      }
    }
    const med = median(intervals);
    const trimmed = med != null ? intervals.filter((g) => g <= med * 2) : intervals;
    const bandTotal = this.bandLow + this.bandMid + this.bandHigh;
    const noteEvents = this.noteEventsBetween(first ?? 0, now);
    const pulse = pulseFromNotes(noteEvents, this.rmsTrail);
    const usePulse = pulse.times.length >= 9;
    const tempoBpm =
      (usePulse ? tempoFromOnsets(pulse.times) : null) ??
      tempoFromOnsets(this.onsetTimes);
    const meter = usePulse
      ? estimateMeter(pulse.times, pulse.peaks, tempoBpm, this.meterHint)
      : estimateMeter(this.onsetTimes, this.onsetPeaks, tempoBpm, this.meterHint);
    const scoreNotes = noteEvents
      .slice(-SCORE_NOTE_LIMIT)
      .map((n) => ({ midi: n.midi, start: n.start, dur: n.dur }));

    return {
      durationSec: Math.min(durationSec, 60 * 60 * 3),
      onsetCount: Math.min(this.onsetTimes.length, 100000),
      pauseCount: Math.min(this.pauseCount, 10000),
      longestPauseSec: Math.min(this.longestPause, 60 * 60),
      longestStretchSec: Math.min(this.longestStretch, 60 * 60 * 3),
      lowRatio: bandTotal > 0 ? this.bandLow / bandTotal : 0,
      highRatio: bandTotal > 0 ? this.bandHigh / bandTotal : 0,
      tempoBpm,
      intervalCv: coefficientOfVariation(trimmed),
      dynamicsCv: coefficientOfVariation(usePulse ? pulse.peaks : this.onsetPeaks),
      firstSoundDelaySec: Math.min(first ?? 0, 60 * 60),
      pitchContour: describeContour(noteEvents),
      notes: scoreNotes,
      meter,
      retakes: detectRetakes(scoreNotes, tempoBpm, meter),
    };
  }

  /**
   * Summarize everything heard since the last segment and start a fresh
   * segment, without stopping the microphone or the whole-session totals.
   * Returns null when there is not enough sound yet to say anything honest.
   */
  takeSegment(): FeatureSummary | null {
    this.flushPendingOnsets();
    const segOnsets = this.onsetTimes.slice(this.segmentOnsetStartIdx);
    const first = segOnsets[0];
    // A short, quiet test — a few notes through a small speaker —
    // is already worth words: three confirmed onsets over ~3s, or
    // four detected notes even if some attacks were too soft to
    // register as onsets.
    const earlyNotes = this.noteEventsBetween(this.segmentStartAt, this.now());
    if (first == null || (segOnsets.length < 3 && earlyNotes.length < 4)) {
      return null;
    }
    const last = this.lastSoundAt ?? segOnsets[segOnsets.length - 1] ?? first;
    const durationSec = last - first;
    if (durationSec < 3 && earlyNotes.length < 4) return null;

    const intervals: number[] = [];
    for (let i = 1; i < segOnsets.length; i++) {
      const a = segOnsets[i - 1];
      const b = segOnsets[i];
      if (a != null && b != null) {
        const gap = b - a;
        if (gap >= 0.22 && gap <= 1.6) intervals.push(gap);
      }
    }
    const med = median(intervals);
    const trimmed = med != null ? intervals.filter((g) => g <= med * 2) : intervals;

    const segPauses = this.pauses.filter((p) => p.at >= this.segmentStartAt);
    let longestStretch = 0;
    for (const stretch of this.stretches) {
      if (stretch.end < this.segmentStartAt) continue;
      longestStretch = Math.max(
        longestStretch,
        stretch.end - Math.max(stretch.start, this.segmentStartAt),
      );
    }
    if (this.stretchStart != null && this.lastSoundAt != null) {
      longestStretch = Math.max(
        longestStretch,
        this.lastSoundAt - Math.max(this.stretchStart, this.segmentStartAt),
      );
    }

    const low = this.bandLow - this.segmentBandLow;
    const mid = this.bandMid - this.segmentBandMid;
    const high = this.bandHigh - this.segmentBandHigh;
    const bandTotal = low + mid + high;
    const peaks = this.onsetPeaks.slice(
      this.segmentOnsetStartIdx,
      this.segmentOnsetStartIdx + segOnsets.length,
    );
    const firstSoundDelaySec = Math.max(0, first - this.segmentStartAt);
    const noteEvents = earlyNotes;
    const pitchContour = describeContour(noteEvents);
    const pulse = pulseFromNotes(noteEvents, this.rmsTrail);
    const usePulse = pulse.times.length >= 9;
    const tempoBpm =
      (usePulse ? tempoFromOnsets(pulse.times) : null) ??
      tempoFromOnsets(segOnsets);
    const meter = usePulse
      ? estimateMeter(pulse.times, pulse.peaks, tempoBpm, this.meterHint)
      : estimateMeter(segOnsets, peaks, tempoBpm, this.meterHint);
    const scoreNotes = noteEvents
      .slice(-SCORE_NOTE_LIMIT)
      .map((n) => ({ midi: n.midi, start: n.start, dur: n.dur }));

    // Advance the segment boundary; listening itself never pauses.
    this.segmentStartAt = this.now();
    this.segmentOnsetStartIdx = this.onsetTimes.length;
    this.segmentBandLow = this.bandLow;
    this.segmentBandMid = this.bandMid;
    this.segmentBandHigh = this.bandHigh;

    return {
      durationSec: Math.min(durationSec, 60 * 60 * 3),
      onsetCount: segOnsets.length,
      pauseCount: segPauses.length,
      longestPauseSec: segPauses.reduce((m, p) => Math.max(m, p.len), 0),
      longestStretchSec: Math.min(longestStretch, 60 * 60 * 3),
      lowRatio: bandTotal > 0 ? low / bandTotal : 0,
      highRatio: bandTotal > 0 ? high / bandTotal : 0,
      tempoBpm,
      intervalCv: coefficientOfVariation(trimmed),
      dynamicsCv: coefficientOfVariation(usePulse ? pulse.peaks : peaks),
      firstSoundDelaySec: Math.min(firstSoundDelaySec, 60 * 60),
      pitchContour,
      notes: scoreNotes,
      meter,
      retakes: detectRetakes(scoreNotes, tempoBpm, meter),
    };
  }

  private now(): number {
    return this.clock() - this.startedAt;
  }

  private emit(text: string, kind: ListenEvent["kind"]) {
    this.eventSeq += 1;
    this.onEvent({ id: this.eventSeq, atSec: this.now(), text, kind });
  }

  // A pending onset that tonal sustain (or a newly detected note)
  // has vouched for becomes a real onset, at its original attack
  // time so the beat grid does not shift by the confirmation lag.
  private confirmOnset(pending: (typeof this.pendingOnsets)[number]) {
    let index = this.onsetTimes.length;
    while (index > 0 && (this.onsetTimes[index - 1] ?? 0) > pending.t) {
      index -= 1;
    }
    this.onsetTimes.splice(index, 0, pending.t);
    this.onsetPeaks.splice(index, 0, pending.peak);
    let marked = false;
    for (const point of this.history) {
      if (Math.abs(point.t - pending.t) <= 0.03) {
        point.onset = true;
        marked = true;
      }
    }
    if (!marked) this.pendingHistoryOnsetT = pending.t;
    const t = this.now();
    if (pending.lowShare > 0.45 && t - this.lastLowEventAt > 9 && this.onsetTimes.length > 2) {
      this.lastLowEventAt = t;
      this.emit("低い音が入った", "low");
    } else if (
      pending.highShare > 0.42 &&
      t - this.lastHighEventAt > 9 &&
      this.onsetTimes.length > 2
    ) {
      this.lastHighEventAt = t;
      this.emit("高い音がきらっとした", "high");
    }
  }

  // At a segment boundary or the end, pending onsets are settled:
  // confirmed if tonal sound followed them, dropped if they were
  // only a touch burst. Nothing pending leaks into the summary.
  private flushPendingOnsets() {
    const pending = this.pendingOnsets;
    this.pendingOnsets = [];
    for (const onset of pending) {
      if (
        !this.touchReject ||
        (this.lastTonalAt >= onset.t + 0.04 && this.lastTonalAt <= onset.t + 0.17)
      ) {
        this.confirmOnset(onset);
      }
    }
  }

  /**
   * Spectral shape of the current analyser window. A played note —
   * even a very quiet one through a small speaker — is a handful of
   * harmonic peaks over a quiet background: spectral flatness near
   * zero and a peak crest tens of dB over the median bin. Touch
   * noise (key thud, fingertip rustle, screen tap) and room noise
   * are broadband: flatness a few tenths, crest around 10-20dB.
   * Measured on synthesized quiet piano + touch noise, the two
   * families do not overlap once the note has sounded ~80ms.
   */
  private spectrumFeatures(): {
    flatness: number;
    crestDb: number;
    lowShare: number;
    highShare: number;
    bandLowShare: number;
    bandMidShare: number;
    bandHighShare: number;
  } | null {
    this.analyser.getFloatFrequencyData(this.freqData);
    const binHz = this.sampleRate / this.analyser.fftSize;
    let total = 0;
    let low = 0;
    let high = 0;
    let bandLow = 0;
    let bandMid = 0;
    let bandHigh = 0;
    let logSum = 0;
    let count = 0;
    let maxPower = 0;
    let powerSum = 0;
    for (let i = 1; i < this.freqData.length; i++) {
      const hz = i * binHz;
      if (hz > 6500) break;
      const power = Math.pow(10, (this.freqData[i] ?? -100) / 10);
      if (hz >= 55) {
        total += power;
        if (hz < 140) low += power;
        if (hz > 4500) high += power;
        if (hz < 250) bandLow += power;
        else if (hz < 1200) bandMid += power;
        else bandHigh += power;
      }
      if (hz >= 90 && hz <= 5000) {
        this.spectrumPowers[count] = power;
        count += 1;
        logSum += Math.log(power + 1e-14);
        powerSum += power;
        if (power > maxPower) maxPower = power;
      }
    }
    if (total <= 0 || count === 0) return null;
    const sorted = Float64Array.from(this.spectrumPowers.subarray(0, count)).sort();
    const medianPower = sorted[Math.floor(count / 2)] ?? 0;
    const meanPower = powerSum / count;
    return {
      flatness: meanPower > 0 ? Math.exp(logSum / count) / meanPower : 1,
      crestDb: 10 * Math.log10(maxPower / Math.max(medianPower, 1e-14)),
      lowShare: low / total,
      highShare: high / total,
      bandLowShare: bandLow / total,
      bandMidShare: bandMid / total,
      bandHighShare: bandHigh / total,
    };
  }

  private frame() {
    const t = this.now();
    this.analyser.getFloatTimeDomainData(this.timeData);
    const recentStart = Math.max(0, this.timeData.length - 2048);
    let sumSq = 0;
    for (let i = recentStart; i < this.timeData.length; i++) {
      const v = this.timeData[i] ?? 0;
      sumSq += v * v;
    }
    const rms = Math.sqrt(sumSq / (this.timeData.length - recentStart));

    // Spectral shape first: tonality is what separates a quiet
    // played note from touch noise, and it also guards the noise
    // floor from adapting up into a sustained quiet note.
    const features =
      rms > Math.max(0.0018, this.noiseFloor * 1.35)
        ? this.spectrumFeatures()
        : null;
    const tonal =
      features != null && features.flatness <= 0.18 && features.crestDb >= 20;
    const tonalStrong =
      features != null && features.flatness <= 0.09 && features.crestDb >= 27;
    // A frame dominated by broadband noise: a touch burst, a
    // rustle, a tap. Pitch and note sampling skip these frames
    // even over a ringing note, so the burst never becomes a
    // phantom pitch or note.
    const noiseDominated =
      this.touchReject &&
      features != null &&
      features.flatness > 0.26 &&
      features.crestDb < 24 &&
      rms > Math.max(0.0032, this.noiseFloor * 2.3) * 0.8;

    // Adaptive noise floor: falls quickly toward quiet moments,
    // rises only slowly, and never chases a tonal sound upward.
    if (rms < this.noiseFloor) {
      this.noiseFloor = this.noiseFloor * 0.92 + rms * 0.08;
    } else if (rms < this.noiseFloor * 1.6 && !tonal) {
      this.noiseFloor = this.noiseFloor * 0.995 + rms * 0.005;
    }
    // Sensitivity for quiet playing through a small speaker: the
    // absolute bar is far lower than it was, and a strongly tonal
    // sound counts as sounding even a little below it — if harmonic
    // peaks stand clearly over the room, something is being played,
    // however faint. Touch noise is rejected by shape and by the
    // onset confirmation below, not by loudness.
    const threshold = Math.max(0.0032, this.noiseFloor * 2.3);
    if (tonal && rms > threshold * 0.62) this.lastTonalAt = t;
    const recentTonal = t - this.lastTonalAt <= 0.35;
    if (rms > threshold * 0.8 && !noiseDominated) {
      if (this.candidateSince == null) this.candidateSince = t;
    } else if (rms <= threshold * 0.55 || noiseDominated) {
      // A touch burst before the first note must not become the
      // session's start time when the note is confirmed later.
      this.candidateSince = null;
    }
    const isSounding = this.touchReject
      ? !noiseDominated &&
        ((rms > threshold && (tonal || recentTonal)) ||
          (tonalStrong && rms > Math.max(0.0026, this.noiseFloor * 1.65)))
      : rms > threshold;

    // Band balance while musical sound is present; touch bursts do
    // not skew the register balance.
    let lowShare = 0;
    let highShare = 0;
    if (isSounding && features) {
      lowShare = features.bandLowShare;
      highShare = features.bandHighShare;
      const weight = Math.min(1, rms * 8);
      this.bandLow += features.bandLowShare * weight;
      this.bandMid += features.bandMidShare * weight;
      this.bandHigh += features.bandHighShare * weight;
    }

    // Settle pending onsets: tonal sustain at a level still above
    // where the attack started confirms a played note; a burst
    // that dies without it (a touch, a rustle) expires uncounted.
    if (this.pendingOnsets.length > 0) {
      const stillPending: typeof this.pendingOnsets = [];
      for (const pending of this.pendingOnsets) {
        if (t <= pending.t + 0.12) {
          pending.peak = Math.max(pending.peak, rms);
        }
        const age = t - pending.t;
        // Confirmation must arrive after the analyser window has
        // had time to fill with the new sound (~85ms: before that,
        // tonality still describes whatever was ringing before a
        // touch burst, and the burst itself is still loud), soon
        // after the attack, and at a level comparable to the
        // attack peak: a played note sustains near its attack
        // level, while a touch burst falls back to whatever was
        // ringing under it (or to silence) at a fraction of its
        // peak. An onset that started noise-dominated needs the
        // stronger evidence. And tonal evidence belongs to the
        // latest attack: an older pending onset is not confirmed
        // by a newer note's sustain.
        const sustained = rms >= pending.peak * (pending.noiseAtStart ? 0.62 : 0.5);
        const superseded = this.pendingOnsets.some((other) => other.t > pending.t);
        const confirmed =
          !this.touchReject ||
          (age >= 0.085 &&
            age <= 0.17 &&
            !superseded &&
            !noiseDominated &&
            // A rustle over a ringing note keeps the spectrum
            // tonal-looking, but its high-frequency share stays
            // far above a played note's (a few percent at most,
            // once the attack's upper partials settle); that
            // vetoes confirmation while the rustle still sounds.
            (features?.highShare ?? 0) <= 0.032 &&
            sustained &&
            ((tonal &&
              !pending.noiseAtStart &&
              rms >= Math.max(threshold * 0.92, pending.preRms * 1.1)) ||
              (tonalStrong &&
                rms >= Math.max(0.0026, this.noiseFloor * 1.8) &&
                rms >= pending.preRms * 1.1)));
        if (confirmed) this.confirmOnset(pending);
        else if (age <= 0.21) stillPending.push(pending);
        // else: a short broadband burst with no tonal sustain —
        // touch noise, dropped.
      }
      this.pendingOnsets = stillPending;
    }

    // Onset candidate: a clear energy rise above the recent
    // average. The rise needed is smaller than it was, so a soft
    // attack through a speaker registers; confirmation above is
    // what keeps touch bursts from counting.
    const lastOnset = Math.max(
      this.onsetTimes[this.onsetTimes.length - 1] ?? -10,
      this.pendingOnsets[this.pendingOnsets.length - 1]?.t ?? -10,
    );
    if (
      rms > this.rmsAvg * 1.34 + 0.0016 &&
      (rms > threshold * 1.02 ||
        (tonalStrong && rms > this.noiseFloor * 2.1)) &&
      t - lastOnset > 0.095
    ) {
      const pending = {
        t,
        peak: rms,
        preRms: this.rmsAvg,
        lowShare,
        highShare,
        // A rustle attack is high-frequency heavy and a thud is
        // spectrally flat; either marks the onset as needing the
        // stronger confirmation evidence. A quiet note attack can
        // look flat for its first frames too (the window is still
        // mostly room), and it passes that stronger evidence by
        // sustaining tonally — a burst does not.
        noiseAtStart:
          noiseDominated ||
          (features != null &&
            (features.highShare > 0.16 ||
              (features.flatness > 0.16 && features.crestDb < 28))),
      };
      if (this.touchReject) this.pendingOnsets.push(pending);
      else this.confirmOnset(pending);
    }
    // A touch burst must not raise the average so much that the
    // quiet note right after it no longer reads as a rise.
    const effectiveRms = noiseDominated
      ? Math.min(rms, Math.max(threshold * 1.6, this.rmsAvg * 1.5))
      : rms;
    this.rmsAvg = this.rmsAvg * 0.76 + effectiveRms * 0.24;

    // Sound / silence transitions, pauses, stretches.
    if (isSounding) {
      if (this.firstSoundAt == null) {
        // Tonal confirmation lags the attack by a few tens of ms
        // (the analyser window has to fill with the note); the
        // session starts at the attack, not at the confirmation.
        const latestPending =
          this.pendingOnsets[this.pendingOnsets.length - 1]?.t ?? t;
        const attackAt = Math.max(
          t - 0.25,
          Math.min(this.candidateSince ?? t, latestPending),
        );
        this.firstSoundAt = attackAt;
        this.stretchStart = attackAt;
        this.emit("音が来た。聴いてるよ", "sound");
      }
      if (this.pendingPauseStart != null) {
        const pauseLen = t - this.pendingPauseStart;
        if (pauseLen >= 1.2) {
          this.pauseCount += 1;
          this.longestPause = Math.max(this.longestPause, pauseLen);
          this.pauses.push({ at: this.pendingPauseStart, len: pauseLen });
          if (this.stretchStart != null && this.lastSoundAt != null) {
            this.longestStretch = Math.max(this.longestStretch, this.lastSoundAt - this.stretchStart);
            this.stretches.push({ start: this.stretchStart, end: this.lastSoundAt });
          }
          this.stretchStart = t;
          // Stopping to check or think is ordinary practice, not
          // something to call out. Only acknowledge a return after a
          // long break; short stops pass without comment.
          if (pauseLen >= 6) this.emit("戻ってきたね", "resume");
        }
        this.pendingPauseStart = null;
      }
      this.lastSoundAt = t;
      this.silenceSince = null;
    } else if (this.firstSoundAt != null) {
      if (this.silenceSince == null) {
        this.silenceSince = t;
        this.pendingPauseStart = this.lastSoundAt ?? t;
      }
    }
    this.sounding = isSounding;

    // Flow milestones inside one continuous stretch.
    if (this.stretchStart != null && isSounding) {
      const stretch = t - this.stretchStart;
      for (const milestone of [20, 45, 90, 180, 300]) {
        if (stretch >= milestone && !this.flowMilestonesHit.has(milestone)) {
          this.flowMilestonesHit.add(milestone);
          this.emit(
            milestone >= 90 ? "ずっと流れが続いてる。いい集中だね" : "流れが続いてる。いい感じ",
            "flow",
          );
        }
      }
    }

    // Pitch estimate for the flowing bar: the dominant periodic component.
    // Sampled often enough that the bar reads as a continuous line
    // and a sixteenth note still gets several samples of its own —
    // at the old interval and level gate, a decaying sixteenth
    // sometimes got none, and the note vanished from the score.
    // The level gate is low now (quiet speaker playing), and
    // noise-dominated frames are skipped so a touch burst over a
    // ringing note never becomes a pitch sample.
    if (
      isSounding &&
      !noiseDominated &&
      t - this.lastPitchAt > 0.024 &&
      rms > Math.max(0.0026, threshold * 0.82)
    ) {
      this.lastPitchAt = t;
      const freq = this.estimatePitch();
      if (freq != null) {
        let midi = 69 + 12 * Math.log2(freq / 440);
        // Far jumps from a stable recent pitch are harmonic or
        // subharmonic misreads far more often than real leaps — and
        // they often arrive with a spurious onset, so gating on
        // "no fresh onset" (the old rule) let them through. A jump
        // of more than 9 semitones must repeat on the next estimate
        // (~0.1s later) before it is believed; until then a
        // near-octave jump is folded back onto the sounding pitch
        // and any other far jump is simply not sampled. A genuine
        // leap sustains, so it is accepted one sample late.
        const recent = this.pitchSamples
          .filter((sample) => sample.t >= t - 0.7)
          .map((sample) => sample.midi);
        const ref = recent.length >= 3 ? median(recent) : null;
        let accept = true;
        if (ref != null && Math.abs(midi - ref) > 9) {
          if (
            this.pendingJumpMidi != null &&
            Math.abs(midi - this.pendingJumpMidi) <= 1.5
          ) {
            this.pendingJumpCount += 1;
          } else {
            this.pendingJumpMidi = midi;
            this.pendingJumpCount = 1;
          }
          if (this.pendingJumpCount < 2) {
            const diff = midi - ref;
            const octaves = Math.round(diff / 12);
            if (octaves !== 0 && Math.abs(diff - octaves * 12) <= 1.5) {
              midi -= octaves * 12;
            } else {
              accept = false;
            }
          } else {
            this.pendingJumpMidi = null;
            this.pendingJumpCount = 0;
          }
        } else {
          this.pendingJumpMidi = null;
          this.pendingJumpCount = 0;
        }
        if (!accept) {
          // Keep showing the previous pitch; do not record the spike.
          this.noteClearAt = t + 1.4;
        } else {
          this.currentNote = noteName(midi);
          this.currentMidi = midi;
          this.pitchSamples.push({ t, midi: this.currentMidi });
          this.midiAt = t;
          this.noteClearAt = t + 1.4;
        }
      }
    }
    if (t > this.noteClearAt) this.currentNote = null;
    if (t - this.midiAt > 0.5) this.currentMidi = null;

    // Polyphonic sample: every note sounding now, both hands.
    // ~30 times a second is enough to separate sixteenths and to
    // follow each note's decay, and keeps the FFT cost trivial.
    // The level gate is low for quiet speaker playing; the
    // detector's harmonic-vs-background tests and the
    // noise-dominated skip keep touch bursts out.
    if (
      this.polyphonic &&
      isSounding &&
      !noiseDominated &&
      t - this.lastPolyAt > 0.034 &&
      rms > Math.max(0.0026, threshold * 0.78)
    ) {
      this.lastPolyAt = t;
      const len = this.timeData.length;
      const shortWin =
        len >= 4096 ? this.timeData.subarray(len - 4096) : this.timeData;
      const longWin = len >= 8192 ? this.timeData.subarray(len - 8192) : null;
      const detected = detectPolyphonicNotes(
        magnitudeSpectrum(shortWin),
        longWin ? magnitudeSpectrum(longWin) : null,
        this.sampleRate,
      );
      this.polySamples.push({ t, notes: detected });
      if (detected.length > 0) {
        this.currentPoly = detected;
        this.polyAt = t;
        // A newly appearing note (or one struck again, its
        // amplitude jumping back up) vouches for the most recent
        // pending onset: harmonic structure arriving is exactly
        // what a touch burst cannot fake.
        const freshNote = detected.some((note) => {
          const before = this.lastPolyNotes.find((old) => old.midi === note.midi);
          return before == null || note.amp >= before.amp * 1.7;
        });
        if (freshNote && this.pendingOnsets.length > 0) {
          const latest = this.pendingOnsets[this.pendingOnsets.length - 1];
          if (
            latest &&
            t - latest.t >= 0.04 &&
            t - latest.t <= 0.17 &&
            rms >= latest.peak * 0.5
          ) {
            this.pendingOnsets.pop();
            this.confirmOnset(latest);
          }
        }
        // Only non-empty samples update the comparison set: a note
        // reappearing after a touch burst hid it for a sample or
        // two is the same ringing note, not a fresh attack, and
        // must not vouch for the burst's onset.
        this.lastPolyNotes = detected;
      }
    }
    const polyFresh = this.polyphonic && t - this.polyAt <= 0.35;
    const currentMidis = polyFresh
      ? this.currentPoly.map((note) => note.midi)
      : this.currentMidi != null
        ? [Math.round(this.currentMidi)]
        : [];
    const noteLabel =
      polyFresh && this.currentPoly.length > 0
        ? this.currentPoly.map((note) => noteName(note.midi)).join("＋")
        : this.currentNote;

    this.levelPeak = Math.max(
      this.levelPeak * 0.9,
      Math.min(1, (noiseDominated ? effectiveRms : rms) * 5),
    );
    const historyOnset =
      this.pendingHistoryOnsetT != null &&
      Math.abs(this.pendingHistoryOnsetT - t) <= 0.03;
    if (historyOnset) this.pendingHistoryOnsetT = null;
    this.history.push({
      t,
      rms: noiseDominated ? effectiveRms : rms,
      onset: historyOnset,
      midi: isSounding && !noiseDominated && t - this.midiAt <= 0.45 ? this.currentMidi : null,
      midis: isSounding && !noiseDominated ? currentMidis : [],
    });
    // The bar only ever shows the last stretch; keep a bounded window so
    // a long session does not accumulate points nobody will draw.
    while (this.history.length > 0 && (this.history[0]?.t ?? t) < t - 45) {
      this.history.shift();
    }
    // The loudness trail, unlike the display history, covers the
    // whole session: tempo and meter accents are read from it,
    // and a phase measured from a mid-piece window is no phase
    // at all. Peak-held at ~20Hz so an attack's loudness just
    // after a note start is still there to be read.
    this.rmsTrailPeak = Math.max(
      this.rmsTrailPeak,
      noiseDominated ? effectiveRms : rms,
    );
    if (t - this.rmsTrailLastAt >= 0.05) {
      this.rmsTrail.push({ t, rms: this.rmsTrailPeak });
      this.rmsTrailPeak = 0;
      this.rmsTrailLastAt = t;
    }

    if (t - this.lastUpdateAt > 0.1) {
      this.lastUpdateAt = t;
      const segmentFirstOnset = this.onsetTimes[this.segmentOnsetStartIdx];
      this.onUpdate({
        elapsedSec: this.firstSoundAt != null ? t - this.firstSoundAt : t,
        level: this.levelPeak,
        sounding: this.sounding,
        onsetCount: this.onsetTimes.length,
        pauseCount: this.pauseCount,
        noteLabel,
        midi: this.currentMidi,
        midis: currentMidis,
        history: this.history,
        segmentSec: segmentFirstOnset != null ? Math.max(0, t - segmentFirstOnset) : 0,
        segmentOnsetCount: this.onsetTimes.length - this.segmentOnsetStartIdx,
        silenceSec:
          segmentFirstOnset != null && this.lastSoundAt != null
            ? Math.max(0, t - this.lastSoundAt)
            : 0,
      });
    }
  }

  /**
   * Representative pitch per note between fromT and toT.
   *
   * Boundaries come from two sources, because either alone fails on
   * real practice: onsets (a piano note, a repeated あー) and sustained
   * pitch changes (a legato sung scale ドシラソ… has almost no energy
   * onset between notes, so onset-only splitting merged some notes
   * into a phantom slide and chopped others at attack transients).
   * Each segment's pitch is a trimmed median of its samples — octave
   * misreads folded back toward the median, far samples excluded —
   * skipping the first moments where pitch is still settling.
   */
  /**
   * Notes between fromT and toT, polyphonically: simultaneous
   * notes stay simultaneous (ド3 under ミ4 is two notes, not one
   * misread pitch), so the score can put each hand on its staff
   * and the words can talk about both hands. The monophonic line
   * still contributes where polyphony heard nothing at all (a
   * breathy or very soft passage), but never on top of a chord it
   * would only misread.
   */
  private noteEventsBetween(fromT: number, toT: number): NoteEvent[] {
    const poly = this.polyNoteEventsBetween(fromT, toT);
    const mono = this.monoNoteEventsBetween(fromT, toT);
    if (poly.length === 0) return mono;
    const merged = [...poly];
    for (const note of mono) {
      const covered = poly.some((other) => {
        const overlap =
          Math.min(note.start + note.dur, other.start + other.dur) -
          Math.max(note.start, other.start);
        if (overlap > note.dur * 0.3) return true;
        // The same pitch already heard polyphonically is the
        // same sound, however long the monophonic segment rings
        // on past it (a final chord's tail once re-entered as a
        // second, phantom note this way).
        if (Math.abs(other.midi - note.midi) <= 1 && overlap > 0.08) return true;
        // An octave/harmonic shadow starting inside a polyphonic
        // note's ring is that note's tail, not a new note. The
        // window reaches a little before the polyphonic start:
        // the monophonic segment can begin at the attack transient
        // a few frames before the polyphonic note is stamped. It
        // also reaches past the polyphonic end when no onset
        // struck the monophonic note: a final chord's decaying
        // tail, read by the monophonic line as its own subharmonic
        // (ド2 under a ringing ド3 chord) after the polyphonic
        // notes have trimmed out, is still that chord ringing,
        // while a real bass note entering there has an attack.
        const interval = Math.abs(other.midi - note.midi);
        if (!HARMONIC_INTERVALS.includes(interval)) return false;
        if (note.start < other.start - 0.12) return false;
        if (note.start <= other.start + other.dur) return true;
        const struck = this.onsetTimes.some(
          (onset) => Math.abs(onset - note.start) <= 0.12,
        );
        return !struck && note.start <= other.start + other.dur + 0.9;
      });
      if (!covered) merged.push(note);
    }
    return merged.sort((a, b) => a.start - b.start || a.midi - b.midi);
  }

  /**
   * Turn the polyphonic samples into note events, one run per
   * pitch. A run is split where the same pitch is struck again —
   * its amplitude decays, then jumps back up at an onset — so a
   * returning ソ4 is a new note, not one long ring. Each note's
   * start is trimmed to where its amplitude actually rose (and
   * snapped to the onset that caused it), and its end to where
   * the decay falls below a third of its peak: a bass note that
   * marks the downbeat is written as the quarter it was played
   * as, not as the whole time its ring stayed audible. Brief
   * leakage shadows beside a strong note (an attack transient
   * reading as its neighbour for a sample or two) are dropped.
   */
  private polyNoteEventsBetween(fromT: number, toT: number): NoteEvent[] {
    if (!this.polyphonic) return [];
    const samples = this.polySamples.filter(
      (sample) => sample.t >= fromT - 0.2 && sample.t <= toT,
    );
    if (samples.length === 0) return [];

    interface RunSample {
      t: number;
      amp: number;
    }
    const runs = new Map<number, RunSample[][]>();
    const open = new Map<number, { run: RunSample[]; lastT: number }>();
    for (const sample of samples) {
      for (const note of sample.notes) {
        const existing = open.get(note.midi);
        // A ringing pitch can drop out of the polyphonic
        // samples for a few frames where the other hand's
        // partials interfere with its fundamental (the demo's
        // bass on a real phone); a gap this short is the same
        // ring resurfacing, not a new note.
        if (existing && sample.t - existing.lastT <= 0.24) {
          existing.run.push({ t: sample.t, amp: note.amp });
          existing.lastT = sample.t;
        } else {
          const run = [{ t: sample.t, amp: note.amp }];
          const list = runs.get(note.midi) ?? [];
          list.push(run);
          runs.set(note.midi, list);
          open.set(note.midi, { run, lastT: sample.t });
        }
      }
    }

    const onsets = this.onsetTimes.filter((t) => t >= fromT - 0.3 && t <= toT);
    const notes: NoteEvent[] = [];
    for (const [midi, midiRuns] of runs) {
      for (const run of midiRuns) {
        if (run.length < 3) continue;
        const runPeak = Math.max(...run.map((sample) => sample.amp));
        // Split at re-attacks: decay to a trough, then a sharp
        // rise back toward the peak, at (or very near) an onset.
        const segments: RunSample[][] = [];
        let segStart = 0;
        let segPeak = run[0]?.amp ?? 0;
        let troughIdx = 0;
        let troughAmp = segPeak;
        for (let i = 1; i < run.length; i++) {
          const sample = run[i];
          if (!sample) continue;
          segPeak = Math.max(segPeak, sample.amp);
          if (sample.amp < troughAmp) {
            troughAmp = sample.amp;
            troughIdx = i;
          }
          const trough = run[troughIdx];
          if (!trough) continue;
          const riseRatio = troughAmp > 0 ? sample.amp / troughAmp : 0;
          const onsetNear = onsets.some(
            (onset) => Math.abs(onset - trough.t) <= 0.18 || Math.abs(onset - sample.t) <= 0.12,
          );
          if (
            i - segStart >= 4 &&
            troughIdx > segStart &&
            sample.t - trough.t <= 0.24 &&
            troughAmp <= segPeak * 0.4 &&
            // A genuine re-attack comes back near the run's
            // peak; a ring recovering from an interference dip
            // only climbs part-way, and splitting there is
            // what chopped the demo's bass into eighths.
            sample.amp >= runPeak * 0.5 &&
            riseRatio >= 2.1 &&
            onsetNear
          ) {
            segments.push(run.slice(segStart, troughIdx + 1));
            segStart = troughIdx;
            segPeak = sample.amp;
            troughIdx = i;
            troughAmp = sample.amp;
          }
        }
        segments.push(run.slice(segStart));

        for (const segment of segments) {
          if (segment.length < 3) continue;
          let peakIdx = 0;
          for (let i = 1; i < segment.length; i++) {
            if ((segment[i]?.amp ?? 0) > (segment[peakIdx]?.amp ?? 0)) peakIdx = i;
          }
          const peak = segment[peakIdx]?.amp ?? 0;
          if (peak <= 0) continue;
          // Trim the leakage head and the decay tail. The head
          // bar stays low: when interference makes the peak
          // land late in the ring, trimming at 30% of it cut
          // the note's real attack off and the written note
          // started half a beat late (demo bass, real phone).
          let startIdx = peakIdx;
          while (startIdx > 0 && (segment[startIdx - 1]?.amp ?? 0) > peak * 0.14) {
            startIdx -= 1;
          }
          let endIdx = peakIdx;
          while (endIdx < segment.length - 1) {
            const nextAmp = segment[endIdx + 1]?.amp ?? 0;
            const afterAmp = segment[endIdx + 2]?.amp ?? 0;
            if (nextAmp > peak * 0.16 || (nextAmp > peak * 0.1 && afterAmp > peak * 0.16)) {
              endIdx += 1;
            } else break;
          }
          if (endIdx - startIdx < 2) continue;
          let start = (segment[startIdx]?.t ?? fromT) - 0.04;
          const end = (segment[endIdx]?.t ?? start) + 0.04;
          // Snap the start to the onset that struck it, so both
          // hands of a chord share one start and the beat grid
          // origin is the attack, not the detector's lag.
          let bestOnset: number | null = null;
          for (const onset of onsets) {
            if (onset >= start - 0.12 && onset <= start + 0.08) {
              if (bestOnset == null || Math.abs(onset - start) < Math.abs(bestOnset - start)) {
                bestOnset = onset;
              }
            }
          }
          if (bestOnset != null) start = bestOnset;
          if (start < fromT - 0.05 || start > toT) continue;
          const dur = Math.max(0.085, Math.min(3, end - start));
          notes.push({ midi, drift: 0, dur, start, strength: peak });
        }
      }
    }

    // Drop leakage shadows: a much weaker note hugging a strong
    // one (within two semitones, or sitting exactly on its
    // harmonic) that starts with it is the strong note's skirt or
    // partial, not a played note. A real soft neighbour or octave
    // at under a third of the strong note's amplitude is the
    // price — far rarer in practice than the shadows.
    // A decaying note's tail can reappear as its own octave-below
    // shadow (or a second segment of itself) once the fundamental
    // fades and the harmonics are all that is left. With no onset
    // striking it, that tail belongs to the note already sounding:
    // extend that note instead of writing a phantom.
    // The same holds for a same-pitch fragment resurfacing close
    // behind its parent even when an onset sits on it: in two-hand
    // playing that onset is usually the OTHER hand's next note,
    // and the fragment is the bass ring recovering from an
    // interference dip — the demo's bar-1 ド3 came out as eighth
    // fragments this way on a real phone. A genuine repeat comes
    // back at comparable strength; a fragment is clearly weaker
    // than the parent it trails, and short.
    notes.sort((a, b) => a.start - b.start || a.midi - b.midi);
    const mergedTails: NoteEvent[] = [];
    for (const note of notes) {
      const struck = onsets.some(
        (onset) => onset >= note.start - 0.1 && onset <= note.start + 0.1,
      );
      const parent = mergedTails.find((other) => {
        if (other.start >= note.start) return false;
        const gap = note.start - (other.start + other.dur);
        if (other.midi === note.midi) {
          const weakerFragment =
            (note.strength ?? 0) <= (other.strength ?? 0) * 0.72 &&
            note.dur <= 0.42;
          return (
            gap <= 0.5 &&
            note.start - other.start <= 1.4 &&
            (weakerFragment ||
              (!struck &&
                gap <= 0.2 &&
                (other.strength ?? 0) >= (note.strength ?? 0) * 0.45))
          );
        }
        return (
          !struck &&
          other.midi === note.midi + 12 &&
          gap <= 0.2 &&
          (other.strength ?? 0) >= (note.strength ?? 0) * 0.45
        );
      });
      if (parent) {
        parent.dur = Math.min(3, Math.max(parent.dur, note.start + note.dur - parent.start));
        parent.strength = Math.max(parent.strength ?? 0, note.strength ?? 0);
      } else {
        mergedTails.push(note);
      }
    }
    notes.length = 0;
    notes.push(...mergedTails);
    const maxPeak = Math.max(0, ...notes.map((note) => note.strength ?? 0));
    const kept = notes.filter((note) => {
      const strength = note.strength ?? 0;
      if (strength < maxPeak * 0.1 && note.dur < 0.3) return false;
      return !notes.some((other) => {
        if (other === note) return false;
        const otherStrength = other.strength ?? 0;
        if (Math.abs(other.start - note.start) > 0.12) return false;
        const interval = note.midi - other.midi;
        // A neighbour shadow needs to be much weaker to be
        // dropped; a note on the harmonic series of a stronger
        // note struck at the same onset (above it a partial,
        // below it a subharmonic shadow) is dropped unless its
        // strength is at least half the stronger note's — a real
        // octave doubling or a real bass note under the melody
        // carries a comparable fundamental, a resonating partial
        // or shadow does not. Through a small speaker the 3rd
        // partial of ミ4 once survived at 0.65x before the frame
        // subtraction was strengthened; this is the second line
        // of defence for frames where it still slips through.
        if (Math.abs(interval) <= 2) return otherStrength > strength / 0.3;
        if (HARMONIC_INTERVALS.includes(Math.abs(interval))) {
          return otherStrength > strength / 0.5;
        }
        return false;
      });
    });
    kept.sort((a, b) => a.start - b.start || a.midi - b.midi);

    // Legato fill: a note's written length runs to the next note
    // in its staff when the only gap is the decay tail falling
    // below the trim threshold. Through a small speaker a legato
    // quarter decays to a fraction of its peak well before the
    // next attack, and the trimmed length was written as an
    // eighth plus an eighth rest the player never played. The
    // gap counts as decay, not silence, when it is short, or
    // when this pitch is still being detected in the samples
    // right up to the next attack (ringing into it). A real rest
    // — a breath, a thinking pause — leaves a longer gap with no
    // samples of the pitch near the next start, and stays a rest.
    for (const note of kept) {
      const staffTreble = note.midi >= 60;
      let nextStart: number | null = null;
      for (const other of kept) {
        if (other === note || (other.midi >= 60) !== staffTreble) continue;
        if (other.start > note.start + 0.09 && (nextStart == null || other.start < nextStart)) {
          nextStart = other.start;
        }
      }
      if (nextStart == null) continue;
      const gap = nextStart - (note.start + note.dur);
      if (gap <= 0) continue;
      // Ringing through the gap, not just attack leakage in the
      // sample right before the next start (which a rest followed
      // by the same pitch would also produce): the pitch must
      // still be detected both after the trimmed end and near
      // the next attack.
      const pitchInSamples = (from: number, to: number) =>
        samples.some(
          (sample) =>
            sample.t >= from &&
            sample.t < to &&
            sample.notes.some((detected) => detected.midi === note.midi),
        );
      const ringingIntoNext =
        pitchInSamples(note.start + note.dur, nextStart - 0.2) &&
        pitchInSamples(nextStart - 0.2, nextStart);
      if (gap <= 0.32 || ringingIntoNext) {
        note.dur = Math.min(3, nextStart - note.start);
      }
    }
    return kept;
  }

  private monoNoteEventsBetween(fromT: number, toT: number): NoteEvent[] {
    const samples = this.pitchSamples.filter(
      (sample) => sample.t >= fromT && sample.t <= toT,
    );
    if (samples.length === 0) return [];

    // Sustained pitch-change boundaries: the recent samples sit at
    // least ~1.4 semitones from the current segment's median, all on
    // the same side. A scale step is 1-2 semitones, so the threshold
    // must stay low; vibrato stays within it and the segment must
    // already be established before it can be split.
    const pitchBounds: number[] = [];
    let segStartIdx = 0;
    for (let i = 2; i < samples.length; i++) {
      const segStart = samples[segStartIdx];
      const current = samples[i];
      if (!segStart || !current) continue;
      // A sixteenth segment is ~0.13s; the segment only has to be
      // established enough for its median to mean something, or a
      // fast figure whose onsets were missed can never be split
      // by pitch either.
      if (current.t - segStart.t < 0.12) continue;
      const segMedian = median(
        samples.slice(segStartIdx, Math.max(segStartIdx + 1, i - 2)).map((x) => x.midi),
      );
      const recent = samples.slice(i - 2, i + 1);
      const recentMedian = median(recent.map((x) => x.midi));
      if (segMedian == null || recentMedian == null) continue;
      const shift = recentMedian - segMedian;
      if (Math.abs(shift) < 1.4) continue;
      const confirmed = recent.every(
        (x) => Math.sign(x.midi - segMedian) === Math.sign(shift) && Math.abs(x.midi - segMedian) >= 0.9,
      );
      if (!confirmed) continue;
      const boundAt = recent[0]?.t ?? current.t;
      pitchBounds.push(boundAt);
      segStartIdx = i - 2;
      i += 2;
    }

    // Merge boundary sources, keeping a minimum spacing so attack
    // transients cannot chop one note into slivers.
    const onsetBounds = this.onsetTimes.filter((t) => t >= fromT && t <= toT);
    const allBounds = [...onsetBounds, ...pitchBounds].sort((a, b) => a - b);
    const bounds: number[] = [];
    for (const bound of allBounds) {
      const prev = bounds[bounds.length - 1];
      // Sixteenth notes at a moderate tempo start ~0.13s apart;
      // the minimum spacing stays below that so they are not
      // merged into one note, while attack transients closer
      // than this still cannot chop a note into slivers.
      if (prev == null || bound - prev >= 0.11) bounds.push(bound);
    }
    if (bounds.length === 0) bounds.push(fromT);
    // Sound before the first boundary (the first note's attack may
    // precede its first onset stamp) belongs to the first note.
    const firstSample = samples[0];
    if (firstSample && (bounds[0] ?? fromT) > firstSample.t + 0.24) {
      bounds.unshift(firstSample.t);
    }

    const notes: NoteEvent[] = [];
    for (let i = 0; i < bounds.length; i++) {
      const start = bounds[i] ?? fromT;
      const end = bounds[i + 1] ?? toT;
      if (end - start < 0.085) continue;
      // Skip the first moments of the segment: the analyser
      // window still holds the previous note there, and for a
      // sixteenth that lag made each segment report the pitch
      // before it. Fall back to the whole segment when it is too
      // short to have settled samples.
      let segSamples = samples.filter(
        (sample) => sample.t >= start + 0.045 && sample.t < Math.min(end, start + 3),
      );
      if (segSamples.length === 0) {
        segSamples = samples.filter(
          (sample) => sample.t >= start + 0.01 && sample.t < Math.min(end, start + 3),
        );
      }
      if (segSamples.length === 0) continue;
      // Trimmed representative: fold octave misreads toward the
      // median, drop samples far from it, then take the median again.
      const rough = median(segSamples.map((sample) => sample.midi));
      if (rough == null) continue;
      const folded = segSamples.map((sample) => {
        let value = sample.midi;
        while (value - rough > 9) value -= 12;
        while (rough - value > 9) value += 12;
        return { t: sample.t, midi: value };
      });
      const keptSamples = folded.filter((sample) => Math.abs(sample.midi - rough) <= 4);
      // A note must hold a stable pitch across samples, not flash
      // once: a lone pitch sample is a transient that slipped the
      // spectral gate, and two samples must at least agree. A real
      // sixteenth still passes — it gets two agreeing samples.
      if (keptSamples.length < 2) continue;
      if (keptSamples.length === 2) {
        const [a, b] = keptSamples;
        if (!a || !b || Math.abs(a.midi - b.midi) > 1 || b.t - a.t < 0.025) {
          continue;
        }
      }
      const kept = keptSamples.map((sample) => sample.midi);
      const med = median(kept.length > 0 ? kept : folded.map((sample) => sample.midi));
      if (med == null) continue;
      let drift = 0;
      if (kept.length >= 6 && end - start >= 0.8) {
        const third = Math.floor(kept.length / 3);
        const head = median(kept.slice(0, third));
        const tail = median(kept.slice(-third));
        if (head != null && tail != null) drift = tail - head;
      }
      // A note followed by the next note fills up to that boundary
      // (legato quarters whose decay drops below the pitch
      // threshold early are still quarters, not eighths with
      // rests). But a segment followed by real silence must not
      // inherit it: the last note before a thinking pause used to
      // absorb the whole pause (capped at 3s) and was written as
      // a tied whole note in the rest bar. When the pitch samples
      // stop well before the next boundary, the note ends shortly
      // after its last sample and the silence becomes rests. The
      // final segment keeps the boundary: stopping while a note
      // rings does not shorten it.
      // Any pitch sample in the segment, not only the ones kept
      // for the representative pitch: a decaying note whose last
      // samples read as a harmonic is still sounding, and using
      // only kept samples shortened it to a dotted eighth.
      const lastKept = segSamples[segSamples.length - 1];
      const isLastSegment = i === bounds.length - 1;
      // Samples stopping a little before the next note is decay,
      // not a rest: the note fills to the boundary. A longer gap
      // is real silence and becomes rests, with only a short tail
      // after the last sample — a longer allowance wrote a
      // quarter ringing into a quarter rest as a dotted quarter
      // tied over the rest, and the rest disappeared. Before a
      // long pause the tail is longer, because a decaying last
      // note's samples stop well before its written value ends
      // and it was written as a dotted eighth plus a rest.
      const sampleGap = lastKept ? end - lastKept.t : 0;
      const soundingEnd =
        lastKept && !isLastSegment && sampleGap > 0.42
          ? Math.min(end, lastKept.t + (sampleGap > 1.2 ? 0.2 : 0.05))
          : end;
      notes.push({
        midi: Math.round(med),
        drift,
        dur: Math.max(0.085, Math.min(end, start + 3, soundingEnd) - start),
        start,
      });
    }
    return cleanNoteEvents(notes);
  }

  private estimatePitch(): number | null {
    // Estimate from the most recent half of the analyser window
    // first: the full 2048-sample window still holds the previous
    // note for ~46ms, which is a third of a sixteenth, and that
    // lag made short segments report the pitch before them. The
    // half window cannot see below ~86Hz, so a low reading (or
    // none) falls back to the full window, where low notes and
    // voice fundamentals live.
    const len = this.timeData.length;
    const half = this.timeData.subarray(Math.max(0, len - 1024));
    const recent = yinPitch(half, this.sampleRate);
    if (recent != null && recent >= 150) return this.suppressHarmonic(recent);
    const freq = yinPitch(this.timeData.subarray(Math.max(0, len - 2048)), this.sampleRate);
    if (freq == null) return recent != null ? this.suppressHarmonic(recent) : null;
    return this.suppressHarmonic(freq);
  }

  /**
   * Periodicity alone cannot tell a fundamental from a strong
   * harmonic: a voice whose formants boost the 4th or 8th harmonic can
   * read two octaves too high (a sung ミ arriving as ミ6). The spectrum
   * can tell — if real energy is sounding at half of the candidate
   * frequency, that lower pitch is the fundamental and the
   * candidate was its harmonic, so step down and check again. A
   * genuinely high note has nothing sounding below it and stays put.
   */
  private suppressHarmonic(freq: number): number {
    this.analyser.getFloatFrequencyData(this.freqData);
    const binHz = this.sampleRate / this.analyser.fftSize;
    const powerAt = (hz: number): number => {
      const center = hz / binHz;
      // One bin either side at most: wider windows at low frequencies
      // reach into the fundamental's own spectral leakage and would
      // report a phantom subharmonic an octave below a true low note.
      const radius = center >= 16 ? 1 : 0;
      let peak = 0;
      const from = Math.max(1, Math.round(center) - radius);
      const to = Math.min(this.freqData.length - 1, Math.round(center) + radius);
      for (let i = from; i <= to; i++) {
        const power = Math.pow(10, (this.freqData[i] ?? -100) / 10);
        if (power > peak) peak = power;
      }
      return peak;
    };
    let peakPower = 0;
    for (let i = 1; i < this.freqData.length; i++) {
      if (i * binHz > 4000) break;
      const power = Math.pow(10, (this.freqData[i] ?? -100) / 10);
      if (power > peakPower) peakPower = power;
    }
    if (peakPower <= 0) return freq;

    let result = freq;
    for (let step = 0; step < 3; step++) {
      const candidatePower = powerAt(result);
      let divided = false;
      // Divisor 3 first: a candidate on the 3rd harmonic (an octave
      // plus a fifth up) also has energy at its half — the 1.5x
      // point is not a harmonic of the fundamental, but formants can
      // fill it — so check the deeper fundamental before halving.
      for (const divisor of [3, 2]) {
        const sub = result / divisor;
        // Below ~85Hz the FFT bins are too wide to tell a real
        // subharmonic from leakage of the candidate itself.
        if (sub < 85) continue;
        const subPower = powerAt(sub);
        // The lower pitch must be genuinely sounding, not spectrum
        // noise — but a voice's fundamental can carry only a percent
        // or two of the power of its formant-boosted harmonic, so the
        // bar is low; a genuinely high note has essentially nothing
        // at half or a third of its frequency. The 3rd-harmonic
        // check is stricter, since dividing a true note by 3 lands
        // where another chord tone might coincidentally sit.
        const ratio = divisor === 3 ? 0.05 : 0.015;
        const peakRatio = divisor === 3 ? 0.02 : 0.006;
        if (subPower >= candidatePower * ratio && subPower >= peakPower * peakRatio) {
          result = sub;
          divided = true;
          break;
        }
      }
      if (!divided) break;
    }
    return result;
  }
}

// --- Demo performance (clearly labelled; never saved as a session) ---

interface DemoNote {
  midi: number;
  beat: number;
  // How long the key (and, for the bass, a touch of pedal) keeps the
  // damper off the string, in beats. The string keeps decaying
  // after that; the damper only ends the ring.
  holdBeats: number;
  // Musical velocity, 0..1: it drives loudness, brightness, attack
  // speed, and hammer noise together, the way a real key does.
  velocity: number;
  hand: "left" | "right";
  // Expressive timing offset in milliseconds. A pianist does not
  // land both hands on the sample grid: the bass speaks a hair
  // early, the melody floats a few milliseconds behind it, and
  // phrase peaks lean in. The offsets stay far inside the beat, so
  // the performance still reads as the meter it is played in.
  timingMs: number;
}

// The demo is played in 4/4 with the accents a pianist would give it:
// a left-hand bass note and a melody accent on each downbeat, a
// lighter secondary accent on beat 3, and beats 2 and 4 played
// weakly, all shaped into phrases rather than stamped out at four
// fixed levels. Even accents would only lean on the 4/4 prior at
// low confidence (see estimateMeter); with real accents the demo
// reads as the clear 4/4 it is played in. The thinking pause between
// phrases also lands on a downbeat, so the second phrase keeps the
// same bar phase.
const DEMO_BEAT_SEC = 0.53; // ≈ BPM 113
const DEMO_START_SEC = 0.2;

function demoMelody(
  midi: number,
  beat: number,
  velocity: number,
  holdBeats = 1.08,
  timingMs = 3,
): DemoNote {
  return { midi, beat, holdBeats, velocity, hand: "right", timingMs };
}

function demoBass(
  midi: number,
  beat: number,
  velocity: number,
  holdBeats = 1.18,
  timingMs = -4,
): DemoNote {
  // The bass marks the downbeat and is damped after about a beat,
  // with the pedal letting a little ring bloom into the bar
  // instead of blurring the melody for its whole length.
  return { midi, beat, holdBeats, velocity, hand: "left", timingMs };
}

export const DEMO_NOTES: DemoNote[] = [
  // First phrase: two bars rising to the high ド, resolving onto
  // the next downbeat and ringing into the thinking pause.
  demoBass(48, 0, 0.58),
  demoMelody(64, 0, 0.78, 1.08, 5),
  demoMelody(67, 1, 0.47, 1.04, 2),
  demoMelody(72, 2, 0.72, 1.1, -2),
  demoMelody(67, 3, 0.49, 1.04, 4),
  demoBass(45, 4, 0.55),
  demoMelody(69, 4, 0.75, 1.08, 6),
  demoMelody(67, 5, 0.46, 1.03, 1),
  demoMelody(64, 6, 0.52, 1.05, -1),
  demoMelody(62, 7, 0.44, 1.02, 5),
  demoBass(48, 8, 0.56, 2.4, -4),
  demoMelody(64, 8, 0.72, 2.8, 7),
  // A thinking pause — long enough that the companion verbalizes
  // this first phrase while the demo keeps playing. The second
  // phrase starts on beat 20, a downbeat, keeping the bar phase.
  demoBass(43, 20, 0.53),
  demoMelody(62, 20, 0.69, 1.07, 5),
  demoMelody(64, 21, 0.48, 1.04, 1),
  demoMelody(65, 22, 0.6, 1.07, -2),
  demoMelody(64, 23, 0.47, 1.03, 3),
  demoBass(48, 24, 0.57),
  demoMelody(62, 24, 0.71, 1.07, 5),
  demoMelody(60, 25, 0.46, 1.03, 2),
  demoMelody(62, 26, 0.55, 1.05, -1),
  // A breath on beat 27, then the final chord arpeggiated across
  // the downbeat, the weak beat, and the secondary accent, held
  // with the pedal so the three strings ring together.
  demoBass(48, 28, 0.58, 4.8, -5),
  demoMelody(64, 28, 0.71, 4.4, 6),
  demoMelody(67, 29, 0.48, 3.6, 3),
  demoMelody(72, 30, 0.68, 4.0, -2),
];

export const DEMO_DURATION_SEC = 18.75;

// Piano-like synthesis, in-house: each note is a bank of inharmonic
// partials with velocity-dependent brightness, a two-stage decay
// (the prompt sound, then the slower aftersound), a damper that
// ends the ring when the key is released, a breath of hammer and
// damper noise, slight stretch tuning, stereo placement by hand
// and register, a soundboard resonance, and a small room. The old
// demo — a triangle wave with two sine harmonics decaying in one
// exponential — sounded like a test tone and rang through the next
// note at full harmonic strength, which is part of why detection
// had to fight it. A real string's upper partials die quickly and
// its damper stops the ring; modelling that makes the demo both
// sound like a piano and read like one.
export function playDemo(ctx: AudioContext, destination: AudioNode): { stop: () => void } {
  const startAt = ctx.currentTime + 0.05;
  const sources: AudioScheduledSourceNode[] = [];
  const nodes: AudioNode[] = [];

  // Master chain: gentle soundboard body, then a dry path and a
  // small-room reverb in parallel. Headroom for the accented
  // downbeats, where bass and melody land together; clipping would
  // flatten exactly the accent being played.
  const master = ctx.createGain();
  master.gain.value = 0.74;
  nodes.push(master);
  const body = ctx.createBiquadFilter();
  body.type = "peaking";
  body.frequency.value = 185;
  body.Q.value = 0.7;
  body.gain.value = 2.2;
  const presence = ctx.createBiquadFilter();
  presence.type = "peaking";
  presence.frequency.value = 2600;
  presence.Q.value = 0.6;
  presence.gain.value = 1.1;
  master.connect(body);
  body.connect(presence);
  nodes.push(body, presence);

  const dry = ctx.createGain();
  dry.gain.value = 0.94;
  presence.connect(dry);
  dry.connect(destination);
  nodes.push(dry);

  // Room impulse: a few early reflections, then a smooth
  // exponential tail, decorrelated between the ears. Generated
  // with a seeded generator so the room is the same every run.
  const roomSec = 1.9;
  const impulse = ctx.createBuffer(2, Math.ceil(ctx.sampleRate * roomSec), ctx.sampleRate);
  let seed = 22222;
  const random = () => {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    return seed / 0x40000000 - 1;
  };
  for (let channel = 0; channel < 2; channel++) {
    const data = impulse.getChannelData(channel);
    for (let i = 0; i < data.length; i++) {
      const t = i / ctx.sampleRate;
      const tail = Math.exp(-t * 3.4) * (1 - Math.exp(-t * 90));
      data[i] = random() * tail * 0.5;
    }
    // Early reflections off the floor and walls.
    for (const [delayMs, level] of [
      [11, 0.32],
      [23, 0.24],
      [41, 0.17],
      [67, 0.11],
    ] as const) {
      const index = Math.floor(((delayMs + channel * 3) / 1000) * ctx.sampleRate);
      if (index < data.length) data[index] = (data[index] ?? 0) + level * (channel === 0 ? 1 : 0.85);
    }
  }
  const convolver = ctx.createConvolver();
  convolver.buffer = impulse;
  const wetDelay = ctx.createDelay(0.1);
  wetDelay.delayTime.value = 0.016;
  const wetHighpass = ctx.createBiquadFilter();
  wetHighpass.type = "highpass";
  wetHighpass.frequency.value = 170;
  const wetLowpass = ctx.createBiquadFilter();
  wetLowpass.type = "lowpass";
  wetLowpass.frequency.value = 3400;
  const wet = ctx.createGain();
  // A small room, not a hall: enough air around the notes that
  // they bloom, little enough that attacks and dampers stay clear
  // to the ear and to the detector listening beside it.
  wet.gain.value = 0.13;
  presence.connect(wetDelay);
  wetDelay.connect(wetHighpass);
  wetHighpass.connect(wetLowpass);
  wetLowpass.connect(convolver);
  convolver.connect(wet);
  wet.connect(destination);
  nodes.push(convolver, wetDelay, wetHighpass, wetLowpass, wet);

  // Shared noise for hammer and damper sounds.
  const noiseBuffer = ctx.createBuffer(1, Math.ceil(ctx.sampleRate * 0.12), ctx.sampleRate);
  const noiseData = noiseBuffer.getChannelData(0);
  for (let i = 0; i < noiseData.length; i++) noiseData[i] = random();
  const playNoise = (
    at: number,
    durSec: number,
    bandHz: number,
    level: number,
    output: AudioNode,
  ) => {
    const source = ctx.createBufferSource();
    source.buffer = noiseBuffer;
    const band = ctx.createBiquadFilter();
    band.type = "bandpass";
    band.frequency.value = bandHz;
    band.Q.value = 0.65;
    const gain = ctx.createGain();
    gain.gain.setValueAtTime(level, at);
    gain.gain.exponentialRampToValueAtTime(Math.max(0.0001, level * 0.02), at + durSec);
    source.connect(band);
    band.connect(gain);
    gain.connect(output);
    source.start(at);
    source.stop(at + durSec + 0.02);
    sources.push(source);
    nodes.push(band, gain);
  };

  for (const note of DEMO_NOTES) {
    const t0 =
      startAt + DEMO_START_SEC + note.beat * DEMO_BEAT_SEC + note.timingMs / 1000;
    const holdSec = note.holdBeats * DEMO_BEAT_SEC;
    const damperAt = t0 + holdSec;
    // Damper release: bass dampers are slower and softer than
    // treble ones; the final pedal-held notes ring longest.
    const releaseSec = note.hand === "left" ? 0.24 : 0.17;
    const stopAt = damperAt + releaseSec + 0.05;

    // Slight stretch tuning, as a tuned piano has: bass strings a
    // few cents flat, treble a few cents sharp.
    const cents = Math.max(-6, Math.min(5, (note.midi - 69) * 0.32));
    const fundamental =
      440 * Math.pow(2, (note.midi - 69) / 12) * Math.pow(2, cents / 1200);
    // String inharmonicity: partials sit progressively sharp of
    // the harmonic series, more so on the short, thick bass
    // strings. Kept modest so the partials still read as one note.
    const inharmonicity = Math.max(
      0.00007,
      Math.min(0.00055, 0.00016 * Math.pow(261.6 / fundamental, 1.15)),
    );

    const noteGain = ctx.createGain();
    noteGain.gain.value = 1;
    // Placement: left hand a little left, right hand a little
    // right, widening slightly with register, as from the bench.
    if (typeof ctx.createStereoPanner === "function") {
      const pan = ctx.createStereoPanner();
      const register = Math.max(-1, Math.min(1, (note.midi - 60) / 24));
      pan.pan.value =
        note.hand === "left" ? -0.16 + register * 0.05 : 0.1 + register * 0.08;
      noteGain.connect(pan);
      pan.connect(master);
      nodes.push(pan);
    } else {
      noteGain.connect(master);
    }
    nodes.push(noteGain);

    const velocity = note.velocity;
    const fundamentalAmp = 0.58 * Math.pow(velocity, 1.35);
    // Two-stage decay: a prompt sound that falls quickly, then
    // the aftersound that carries the ring. Bass strings ring
    // longer; a harder strike rings a little longer too.
    const promptTau = (note.hand === "left" ? 0.24 : 0.17) * (0.85 + velocity * 0.3);
    const afterTau = (note.hand === "left" ? 2.15 : 1.4) * (0.85 + velocity * 0.35);
    const attackSec = 0.009 - velocity * 0.005;
    const partialCount = Math.max(
      6,
      Math.min(13, Math.floor(8200 / fundamental)),
    );
    // Brightness: a harder strike excites the upper partials
    // more; a soft one is mostly fundamental and octave.
    const rolloff = 1.32 - velocity * 0.42;

    for (let partial = 1; partial <= partialCount; partial++) {
      const freq =
        partial *
        fundamental *
        Math.sqrt(1 + inharmonicity * (partial * partial - 1));
      if (freq > 10500) break;
      const amp =
        partial === 1
          ? fundamentalAmp
          : fundamentalAmp * Math.pow(partial, -rolloff) * (partial === 2 ? 1.12 : 1);
      if (amp < 0.0012) continue;
      const osc = ctx.createOscillator();
      osc.type = "sine";
      osc.frequency.value = freq;
      // Strings are struck in phase, but the three strings of a
      // unison chorus drift a cent or two apart; a whisper of
      // detune on the upper partials keeps the tone from sounding
      // synthesized without blurring the pitch.
      osc.detune.value = partial === 1 ? 0 : ((partial * 37) % 5) - 2;
      const gain = ctx.createGain();
      // Upper partials decay faster than the fundamental — the
      // reason a piano note mellows as it rings.
      const fastTau = promptTau / (1 + (partial - 1) * 0.75);
      const slowTau = afterTau / (1 + (partial - 1) * 0.38);
      const levelAt = (t: number) =>
        amp * (0.66 * Math.exp(-t / fastTau) + 0.34 * Math.exp(-t / slowTau));
      gain.gain.setValueAtTime(0, t0);
      gain.gain.linearRampToValueAtTime(
        amp,
        t0 + attackSec * (partial === 1 ? 1 : 0.7),
      );
      // Follow the two-stage decay with exponential segments.
      let cursor = attackSec;
      for (const t of [0.035, 0.08, 0.16, 0.32, 0.64, 1.28, 2.56]) {
        if (t >= holdSec) break;
        gain.gain.exponentialRampToValueAtTime(
          Math.max(0.00008, levelAt(t)),
          t0 + t,
        );
        cursor = t;
      }
      if (holdSec > cursor) {
        gain.gain.exponentialRampToValueAtTime(
          Math.max(0.00008, levelAt(holdSec)),
          damperAt,
        );
      }
      // The damper: not a hard cut, a felt landing — quick, but
      // with a soft edge, and the room keeps a little of the ring.
      gain.gain.exponentialRampToValueAtTime(
        Math.max(0.00005, amp * 0.0012),
        damperAt + releaseSec,
      );
      osc.connect(gain);
      gain.connect(noteGain);
      osc.start(t0);
      osc.stop(stopAt);
      sources.push(osc);
      nodes.push(gain);
    }

    // Hammer felt and key noise at the attack, damper felt at the
    // release — quiet, but their absence is what makes synthesized
    // piano sound disembodied.
    playNoise(
      t0,
      0.04,
      note.hand === "left" ? 1150 : 2100 + velocity * 1800,
      0.012 + velocity * 0.03,
      noteGain,
    );
    if (holdSec < 3) {
      playNoise(damperAt, 0.03, 720, 0.006 + velocity * 0.006, noteGain);
    }
  }

  return {
    stop: () => {
      const now = ctx.currentTime;
      master.gain.cancelScheduledValues(now);
      master.gain.setTargetAtTime(0, now, 0.025);
      for (const source of sources) {
        try {
          source.stop(now + 0.12);
        } catch {
          // already stopped
        }
      }
      window.setTimeout(() => {
        for (const node of nodes) {
          try {
            node.disconnect();
          } catch {
            // already disconnected
          }
        }
      }, 180);
    },
  };
}
