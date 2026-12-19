// Imagined-phrase suggestion for the next step (user, 2026-12-17):
// present the next step as 「ここのフレーズを練習してみよう」 with
// notation shown for that phrase. The correct notes may not be
// knowable from a rough detection, so this imagines what the
// player wanted to play: it picks the stretch they were working
// on (a retake's return point first, then a hesitation, the
// mountain, a repeated figure), tidies the detection into a
// playable two bars, and fills only what a phrase needs to read
// as a phrase (a bass note on a downbeat that had none, a final
// value carried to the barline). The wording never claims these
// are the score's notes.
//
// Pure module (no React, no SDK) so tests can import it in CI,
// like notation.ts. It reuses the shared measure counting so the
// bar numbers named here match the numbers on the staff.

import type { FeatureSummary } from "./audio";
import {
  barNumberAtBeat,
  firstDownbeatBeat,
  musicalBeat,
  type MeasureNote,
} from "../../server/src/measures";

export type PhraseReason =
  | "retake"
  | "hesitation"
  | "peak"
  | "repeat"
  | "ending"
  | "opening";

export interface PhraseSuggestion {
  /** Synthetic features for just this phrase, ready to notate. */
  features: FeatureSummary;
  startBar: number;
  endBar: number;
  reason: PhraseReason;
  /** 「ここのフレーズを練習してみよう」 heading. */
  title: string;
  /** Why this stretch, hedged as an imagining, never a finding. */
  prompt: string;
  /** Short label for the practice screen while it is the target. */
  label: string;
  /** Notes supplied by imagination rather than detection. */
  imaginedNotes: number;
}

interface PlacedNote extends MeasureNote {
  /** Musical beat position (retakes re-anchored). */
  beat: number;
  /** Performance order, for preferring the later take. */
  order: number;
}

const clamp = (value: number, low: number, high: number) =>
  Math.min(high, Math.max(low, value));

function median(values: number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1
    ? (sorted[mid] ?? null)
    : ((sorted[mid - 1] ?? 0) + (sorted[mid] ?? 0)) / 2;
}

/**
 * Beat length to read the phrase on: the estimated tempo when
 * there is one, otherwise the median gap between onsets, so a
 * phrase can still be imagined from a rough detection.
 */
function beatSeconds(features: FeatureSummary): number | null {
  if (features.tempoBpm != null && features.tempoBpm > 0) {
    return 60 / features.tempoBpm;
  }
  const starts = [...new Set(features.notes.map((n) => n.start))].sort(
    (a, b) => a - b,
  );
  const gaps: number[] = [];
  for (let i = 1; i < starts.length; i++) {
    const gap = (starts[i] ?? 0) - (starts[i - 1] ?? 0);
    if (gap > 0.12 && gap < 2.5) gaps.push(gap);
  }
  const med = median(gaps);
  return med == null ? null : clamp(med, 0.35, 1.2);
}

const PARTIAL_INTERVALS = new Set([19, 24, 26, 28, 31, 36, 38, 40]);

/**
 * A very high detection at a harmonic interval over a sounding
 * lower note is that note's partial, not a played pitch (the
 * same reading measures.ts uses for the mountain). Genuine
 * leaps — stride bass, octave melody — are never rewritten.
 */
function isPartialPhantom(note: PlacedNote, all: PlacedNote[]): boolean {
  if (note.midi < 85) return false;
  return all.some(
    (other) =>
      other !== note &&
      other.start <= note.start + 0.12 &&
      other.start >= note.start - 0.35 &&
      other.start + other.dur >= note.start - 0.05 &&
      PARTIAL_INTERVALS.has(note.midi - other.midi),
  );
}

export function suggestPhrase(
  features: FeatureSummary,
  mode: "piano" | "band" | "voice" | "other" = "piano",
): PhraseSuggestion | null {
  if (features.notes.length < 4) return null;
  // No meter or tempo read: the written score itself says so and
  // draws no barlines, so a phrase naming bar numbers would be
  // inventing them. Refrain rather than assert.
  if (!features.meter || features.tempoBpm == null) return null;
  const beatSec = beatSeconds(features);
  if (beatSec == null) return null;
  const meter = features.meter;
  const bpb = meter.beatsPerBar;
  const downbeat = firstDownbeatBeat(meter);
  const retakes = features.retakes ?? [];
  const sorted = [...features.notes].sort(
    (a, b) => a.start - b.start || a.midi - b.midi,
  );
  const origin = sorted[0]?.start ?? 0;
  const mapped: PlacedNote[] = sorted.map((note, order) => ({
    ...note,
    beat: musicalBeat((note.start - origin) / beatSec, retakes),
    order,
  }));
  const placed = mapped.filter(
    (note) => note.dur / beatSec >= 0.12 && !isPartialPhantom(note, mapped),
  );
  if (placed.length < 4) return null;

  const barOf = (beat: number) => barNumberAtBeat(beat, bpb, downbeat);
  const lastBeat = Math.max(...placed.map((n) => n.beat + n.dur / beatSec));
  const totalBars = Math.max(1, barOf(lastBeat - 1e-6));
  const windowBars = Math.min(2, totalBars);

  // Hesitations in performance time: actual silence before an
  // onset, measured from where the previous sound ended — a
  // held half note is not a hesitation, however long the gap
  // between onsets. Located by the bar it lands in.
  const hesitationBars = new Map<number, number>();
  const onsetStarts = [...new Set(sorted.map((n) => n.start))].sort(
    (a, b) => a - b,
  );
  for (let i = 1; i < onsetStarts.length; i++) {
    const start = onsetStarts[i] ?? 0;
    const prevEnd = Math.max(
      ...sorted
        .filter((n) => n.start < start - 1e-6)
        .map((n) => n.start + n.dur),
      onsetStarts[i - 1] ?? 0,
    );
    const silenceBeats = (start - prevEnd) / beatSec;
    if (silenceBeats < 1.2) continue;
    const beat = musicalBeat((start - origin) / beatSec, retakes);
    const bar = Math.max(1, barOf(beat));
    hesitationBars.set(
      bar,
      Math.max(hesitationBars.get(bar) ?? 0, silenceBeats),
    );
  }

  const retakeBars = retakes.map((retake) =>
    Math.max(
      1,
      barOf(
        musicalBeat(
          retake.backToBeat,
          retakes.filter((r) => r.atBeat < retake.atBeat),
        ),
      ),
    ),
  );

  // Repeated figure: a treble interval pattern of four notes
  // that comes back elsewhere is a shape the player is circling.
  const treble = placed.filter((n) => n.midi >= 60);
  const patternBars = new Set<number>();
  const seenPatterns = new Map<string, number>();
  for (let i = 0; i + 3 < treble.length; i++) {
    const slice = treble.slice(i, i + 4);
    const key = slice
      .slice(1)
      .map((n, j) => n.midi - (slice[j]?.midi ?? n.midi))
      .join(",");
    const bar = Math.max(1, barOf(slice[0]?.beat ?? 0));
    const first = seenPatterns.get(key);
    if (first != null && Math.abs(first - bar) >= 2) {
      patternBars.add(first);
      patternBars.add(bar);
    } else if (first == null) {
      seenPatterns.set(key, bar);
    }
  }

  const barTop = (bar: number): number | null => {
    const tops = placed
      .filter((n) => n.midi >= 60 && barOf(n.beat) === bar)
      .map((n) => n.midi);
    return tops.length > 0 ? Math.max(...tops) : null;
  };
  const allTops = Array.from({ length: totalBars }, (_, i) => barTop(i + 1))
    .filter((top): top is number => top != null);
  const highest = allTops.length > 0 ? Math.max(...allTops) : null;

  let best: { startBar: number; score: number; reason: PhraseReason } | null =
    null;
  for (let startBar = 1; startBar + windowBars - 1 <= totalBars; startBar++) {
    const bars = Array.from({ length: windowBars }, (_, i) => startBar + i);
    const notesIn = placed.filter((n) => bars.includes(barOf(n.beat)));
    if (notesIn.length < 3) continue;
    // The phrase must anchor at its first bar: an empty first
    // bar would shift the notation against its bar numbers.
    if (!notesIn.some((n) => barOf(n.beat) === startBar)) continue;
    let score = Math.min(notesIn.length, 16);
    let reason: PhraseReason =
      startBar + windowBars - 1 >= totalBars ? "ending" : "opening";
    if (bars.some((bar) => retakeBars.includes(bar))) {
      score +=
        110 + 15 * retakeBars.filter((bar) => bars.includes(bar)).length;
      reason = "retake";
    } else if (bars.some((bar) => hesitationBars.has(bar))) {
      score +=
        70 +
        Math.max(...bars.map((bar) => hesitationBars.get(bar) ?? 0)) * 4;
      reason = "hesitation";
    } else if (
      highest != null &&
      bars.some((bar) => barTop(bar) === highest) &&
      totalBars >= 4
    ) {
      score += 45;
      reason = "peak";
    } else if (bars.some((bar) => patternBars.has(bar))) {
      score += 35;
      reason = "repeat";
    }
    // A phrase to work on is rarely the very opening when there
    // is more piece after it; keep the opening as a fallback.
    if (startBar === 1 && totalBars > windowBars) score -= 8;
    if (!best || score > best.score) best = { startBar, score, reason };
  }
  if (!best) return null;

  const startBar = best.startBar;
  const endBar = startBar + windowBars - 1;
  // A phrase starting at bar 1 keeps its pickup: the melody's
  // head is part of the phrase, not cut off at the downbeat.
  const pickupBeats = startBar === 1 ? downbeat : 0;
  const windowStartBeat = downbeat + (startBar - 1) * bpb - pickupBeats;
  const windowEndBeat = downbeat + (startBar - 1) * bpb + windowBars * bpb;
  const spanBeats = windowEndBeat - windowStartBeat;

  // Notes of the window. Where a retake replayed this ground,
  // the earlier pass is dropped whole — the replay is the
  // correction, and keeping both writes the wrong note and its
  // fix as a semitone cluster to practice. Near-duplicates at
  // the same place on the same staff likewise keep the later.
  const inWindow = placed.filter((note) => {
    if (note.beat < windowStartBeat - 0.26 || note.beat >= windowEndBeat - 0.01) {
      return false;
    }
    return !retakes.some((retake) => {
      const backTo = musicalBeat(
        retake.backToBeat,
        retakes.filter((r) => r.atBeat < retake.atBeat),
      );
      return (
        note.start < retake.atSec - 0.05 &&
        note.beat >= backTo - 0.26 &&
        note.beat < backTo + retake.overlapBeats
      );
    });
  });
  const snappedNotes = inWindow
    .map((note) => {
      const snapped = Math.round((note.beat - windowStartBeat) * 4) / 4;
      return { ...note, beat: windowStartBeat + snapped, snapped };
    })
    .filter((note) => note.snapped >= 0 && note.snapped < spanBeats)
    .sort((a, b) => b.order - a.order);
  const chosen: PlacedNote[] = [];
  for (const note of snappedNotes) {
    const clash = chosen.some(
      (kept) =>
        (kept.midi >= 60) === (note.midi >= 60) &&
        Math.abs(kept.beat - note.beat) < 0.26 &&
        Math.abs(kept.midi - note.midi) <= 2,
    );
    if (!clash) chosen.push(note);
  }
  chosen.sort((a, b) => a.beat - b.beat || a.midi - b.midi);
  if (chosen.length < 3) return null;

  // Imagine the phrase whole, conservatively: a bass downbeat
  // only borrowed from the player's own bass nearby (pitch and
  // value), never a root guessed from melody frequency — a
  // wrong harmony practiced is worse than a rest. Voice
  // practice gets the melody only. Counted so the caption can
  // say which notes were supplied.
  let imaginedNotes = 0;
  const phraseNotes: MeasureNote[] = chosen.map((note) => ({
    midi: note.midi,
    start: (note.beat - windowStartBeat) * beatSec,
    dur: clamp(Math.round((note.dur / beatSec) * 4) / 4, 0.25, bpb) * beatSec,
  }));
  if (mode !== "voice") {
    const nearbyBass = placed.filter(
      (n) =>
        n.midi < 60 &&
        n.beat >= windowStartBeat - 2 * bpb &&
        n.beat < windowEndBeat + 2 * bpb,
    );
    for (let bar = 0; bar < windowBars; bar++) {
      const barStartBeat = pickupBeats + bar * bpb;
      const barStart = barStartBeat * beatSec;
      const inBar = phraseNotes.filter(
        (n) => n.start >= barStart - 1e-6 && n.start < barStart + bpb * beatSec,
      );
      if (inBar.some((n) => n.midi < 60)) continue; // groove already there
      if (!inBar.some((n) => n.midi >= 60)) continue;
      const donor =
        nearbyBass.find(
          (n) =>
            Math.abs(
              ((n.beat - downbeat) % bpb + bpb) % bpb,
            ) < 0.26,
        ) ?? nearbyBass[0];
      if (!donor) continue; // nothing to borrow: leave the rest
      phraseNotes.push({
        midi: donor.midi,
        start: barStart,
        dur: clamp(Math.round((donor.dur / beatSec) * 4) / 4, 0.25, 2) * beatSec,
      });
      imaginedNotes += 1;
    }
  }
  phraseNotes.sort((a, b) => a.start - b.start || a.midi - b.midi);
  for (const note of phraseNotes) {
    const nextSameStaff = phraseNotes.find(
      (other) =>
        other !== note &&
        other.start > note.start + 1e-6 &&
        (other.midi >= 60) === (note.midi >= 60),
    );
    const end = note.start + note.dur;
    if (
      nextSameStaff &&
      nextSameStaff.start - end > 0 &&
      nextSameStaff.start - end <= beatSec * 0.51
    ) {
      note.dur = nextSameStaff.start - note.start;
    }
  }
  // Carry the final chord (every voice sounding at the last
  // onset) to the barline, not just its top note.
  const lastOnset = Math.max(...phraseNotes.map((n) => n.start));
  const phraseEnd = spanBeats * beatSec;
  if (phraseEnd - lastOnset <= beatSec * (bpb / 2 + 0.01)) {
    for (const note of phraseNotes) {
      if (Math.abs(note.start - lastOnset) < 1e-6) {
        note.dur = Math.max(note.dur, phraseEnd - note.start);
      }
    }
  }

  const place =
    startBar === endBar
      ? `第${startBar}小節あたり`
      : `第${startBar}〜${endBar}小節あたり`;
  const reasonText: Record<PhraseReason, string> = {
    retake: `${place}へ戻って弾き直していたように聴こえたよ。ここが今の山場かな。`,
    hesitation: `${place}で少し間が空いたように聴こえたよ。ここをなめらかにつなげたいところかな。`,
    peak: `${place}が高いほうへ上がる山のように聴こえたよ。ここを気持ちよく弾きたいところかな。`,
    repeat: `${place}の音型、何度か戻ってきたように聴こえたよ。ここが手に馴染むと全体が楽になりそう。`,
    ending: `${place}、最後のところだね。締めを決めたいところかな。`,
    opening: `${place}から、まずこの流れを手に馴染ませよう。`,
  };

  const hasTreble = phraseNotes.some((n) => n.midi >= 60);
  const hasBass = phraseNotes.some((n) => n.midi < 60);
  const bothHands = mode === "piano" && hasTreble && hasBass;
  const howToPractice = bothHands
    ? "両手が合わないときは、動きの多い方の手だけで短くループして、もう一方の手は1音ずつ足して合わせてみよう。合ったら少しずつつなげよう。"
    : mode === "piano"
      ? "まずはゆっくり、片手ずつでもいいから3回くらい繰り返してみよう。"
      : "まずはゆっくり、3回くらい繰り返してみよう。";

  return {
    features: {
      ...features,
      durationSec: spanBeats * beatSec,
      onsetCount: phraseNotes.length,
      pauseCount: 0,
      longestPauseSec: 0,
      longestStretchSec: spanBeats * beatSec,
      tempoBpm: 60 / beatSec,
      pitchContour: null,
      notes: phraseNotes,
      meter: { ...meter, phase: pickupBeats > 0 ? meter.phase : 0 },
      retakes: [],
    },
    startBar,
    endBar,
    reason: best.reason,
    title: "ここのフレーズを練習してみよう",
    prompt: `${reasonText[best.reason]} 正解の楽譜は分からないから、弾きたかった形を想像して書いたよ。違っていたら、あなたの音を優先してね。${howToPractice}`,
    label: `${place}のフレーズ`,
    imaginedNotes,
  };
}
