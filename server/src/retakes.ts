// 弾き直し (retake) detection: the player gets stuck, goes back
// a little, and replays from there, overlapping what they just
// played. This player does exactly that by nature — 「詰まったら
// 戻って弾き直してしまうタイプ」 — and the overlap is welcome:
// it is how the passage gets joined up. So a retake is never
// treated as a failure or a break. Instead the reading
// re-anchors there (measures.ts musicalBeat, notation.ts score
// segments): the replayed stretch keeps the bar numbers it had
// the first time, the result screen draws each take as its own
// grand staff, and the words can say where the player went back
// to and whether it connected.
//
// Detection is sequence matching over note clusters, judged
// fuzzily because detection itself is fuzzy (phantom octaves,
// a missed inner voice, a chord tone more or less): clusters
// compare by pitch-class set, so an octave phantom does not
// break a match, and two mismatched clusters inside a match are
// tolerated. What separates a retake from the piece's own
// repeated phrases (a chorus coming round in tempo) is the
// shape around it: a retake is preceded by a hesitation gap or
// starts mid-bar / mid-phrase — the player went back to a place
// that was not a phrase boundary — and it overlaps ground just
// covered (a little way back, not a whole section later). A
// clean in-tempo repeat from a downbeat is left alone as music.
//
// The tolerances are set by a real miss (session 14, 「小さな
// 世界」, 2026-12-13): the player got stuck, went back, and
// replayed with only a short overlap, trying to keep moving
// forward — 「ちょっとは前進させるのを意識はしてた」 — so the
// hesitation was barely a beat and a half, the replay's rhythm
// wobbled by up to a beat against the first pass, two clusters
// in the match were mis-detected, and one overlap was only
// five clusters / under three beats long. Every one of those
// sat just outside the original thresholds, and the retake
// read as a through-play. The guards that remain — a real
// hesitation gap, a little way back (not a section later),
// melodic variety in the match — are what keep the piece's
// own repeats from being claimed: the same relaxed reading
// finds nothing in the previous session's through-play of
// the same piece.
//
// Pure module (no SDK, no React): the client engine, the server
// coaching, and the tests all read retakes the same way.

import type { MeasureMeter, Retake } from "./measures";

export interface RetakeNote {
  midi: number;
  start: number;
  dur: number;
}

interface Cluster {
  t: number;
  /** Beat-grid position, quarter units from the first note. */
  beat: number;
  /** Pitch classes present (octave phantoms fold into the set). */
  pcs: Set<number>;
  topPc: number;
}

function clusterNotes(notes: RetakeNote[], beatSec: number, origin: number): Cluster[] {
  const sorted = [...notes]
    .filter((note) => note.midi < 86) // partial phantoms above ド6 carry no place
    .sort((a, b) => a.start - b.start || a.midi - b.midi);
  const clusters: Cluster[] = [];
  for (const note of sorted) {
    const last = clusters[clusters.length - 1];
    if (last && note.start - last.t <= 0.12) {
      last.pcs.add(((note.midi % 12) + 12) % 12);
    } else {
      clusters.push({
        t: note.start,
        beat: (note.start - origin) / beatSec,
        pcs: new Set([((note.midi % 12) + 12) % 12]),
        topPc: ((note.midi % 12) + 12) % 12,
      });
    }
  }
  // Top pitch class from the highest real note in the cluster.
  for (const cluster of clusters) {
    let top = -1;
    for (const note of sorted) {
      if (Math.abs(note.start - cluster.t) <= 0.12 && note.midi > top) top = note.midi;
    }
    if (top >= 0) cluster.topPc = ((top % 12) + 12) % 12;
  }
  return clusters;
}

function similarity(a: Cluster, b: Cluster): number {
  let shared = 0;
  for (const pc of a.pcs) if (b.pcs.has(pc)) shared += 1;
  const union = new Set([...a.pcs, ...b.pcs]).size;
  const jaccard = union > 0 ? shared / union : 0;
  // The melody note agreeing matters most; the accompaniment
  // pattern repeats every bar and must not carry a match alone.
  return a.topPc === b.topPc ? Math.max(jaccard, 0.55) : jaccard * 0.7;
}

/**
 * Find retakes in one performance. `tempoBpm` sets the beat grid
 * the overlap/gap lengths are measured on; without it there is
 * no grid to say "a little way back" on, and nothing is claimed.
 */
export function detectRetakes(
  notes: RetakeNote[],
  tempoBpm: number | null,
  meter: MeasureMeter | null,
): Retake[] {
  if (tempoBpm == null || tempoBpm <= 0 || notes.length < 16) return [];
  const beatSec = 60 / tempoBpm;
  const origin = Math.min(...notes.map((note) => note.start));
  const clusters = clusterNotes(notes, beatSec, origin);
  if (clusters.length < 16) return [];
  const barQuarters = meter?.beatsPerBar ?? 4;

  interface Candidate {
    i: number;
    j: number;
    len: number;
    meanSim: number;
    gapBeats: number;
    score: number;
  }
  const candidates: Candidate[] = [];
  for (let j = 6; j < clusters.length; j++) {
    const startCluster = clusters[j];
    const prevCluster = clusters[j - 1];
    if (!startCluster || !prevCluster) continue;
    const gapBeats = startCluster.beat - prevCluster.beat;
    for (let i = 0; i + 4 < j; i++) {
      const backCluster = clusters[i];
      if (!backCluster) continue;
      const backBeats = startCluster.beat - backCluster.beat;
      // A little way back: at least a bar of overlap to speak
      // of, at most about eight bars — further than that is the
      // piece repeating, not the player going back.
      if (backBeats < barQuarters || backBeats > barQuarters * 8) continue;
      if (similarity(backCluster, startCluster) < 0.5) continue;
      let len = 0;
      let simSum = 0;
      let misses = 0;
      while (j + len < clusters.length && i + len < j) {
        const a = clusters[i + len];
        const b = clusters[j + len];
        if (!a || !b) break;
        // Timing must roughly agree too: the same passage
        // replayed keeps its rhythm, a coincidental pitch match
        // at a different spacing does not. A beat of wobble is
        // allowed — a player who just got stuck does not replay
        // metronomically, and the first pass itself may have
        // been the hesitant one.
        const offsetA = a.beat - backCluster.beat;
        const offsetB = b.beat - startCluster.beat;
        if (Math.abs(offsetA - offsetB) > 1.0) break;
        const sim = similarity(a, b);
        if (sim < 0.34) {
          misses += 1;
          // Two mis-detected clusters (a missed inner voice, a
          // phantom) do not end the match; three in a short
          // overlap would mean the match is mostly noise.
          if (misses > 2) break;
        }
        simSum += sim;
        len += 1;
      }
      // A short overlap still counts: going back one bar and
      // replaying five clusters is this player's natural move,
      // and requiring six clusters / a full matched bar read
      // exactly that as a through-play (session 14).
      if (len < 5) continue;
      const meanSim = simSum / len;
      if (meanSim < 0.58) continue;
      const matchedBeats =
        (clusters[j + len - 1]?.beat ?? startCluster.beat) - startCluster.beat;
      if (matchedBeats < 2.5) continue;
      // The match must carry melodic variety, not one repeated
      // accompaniment figure. Three distinct top pitch classes
      // is enough for a one-bar overlap, whose melody may only
      // visit three notes.
      const distinctTops = new Set(
        clusters.slice(j, j + len).map((cluster) => cluster.topPc),
      ).size;
      if (distinctTops < 3) continue;
      // Retake shape vs musical repeat: the player stopped,
      // hesitated, and went back — so there is a gap before the
      // restart beyond the ordinary note spacing. Without that
      // evidence a repeated stretch is the piece repeating
      // itself (an accompaniment figure, a phrase coming
      // round), however well it matches. The bar is a beat and
      // a third, not a beat and a half: a player trying to
      // keep moving forward hesitates briefly, and session
      // 14's restart gap measured 1.499 beats.
      const hesitated = gapBeats >= 1.35;
      if (!hesitated) continue;
      candidates.push({
        i,
        j,
        len,
        meanSim,
        gapBeats,
        score: len * meanSim + (hesitated ? 2 : 0),
      });
    }
  }

  // Best first, non-overlapping restarts, at most four takes —
  // a practice session can go back several times, and each one
  // gets its own staff on the result screen.
  candidates.sort((a, b) => b.score - a.score);
  const chosen: Candidate[] = [];
  for (const candidate of candidates) {
    if (chosen.length >= 4) break;
    if (chosen.some((other) => Math.abs(other.j - candidate.j) < 6)) continue;
    chosen.push(candidate);
  }
  chosen.sort((a, b) => a.j - b.j);

  return chosen.map((candidate, index) => {
    const startCluster = clusters[candidate.j];
    const backCluster = clusters[candidate.i];
    const prevCluster = clusters[candidate.j - 1];
    if (!startCluster || !backCluster || !prevCluster) {
      throw new Error("retake candidate lost its clusters");
    }
    const firstPassEndBeat = prevCluster.beat + 1;
    const overlapBeats = Math.max(0, firstPassEndBeat - backCluster.beat);
    // Connected: this take carried past where the first pass
    // stopped — the overlap joined up into new ground. The
    // take ends at the next retake or the end of the playing.
    const nextStart = chosen[index + 1]?.j ?? clusters.length;
    const takeEndBeat = clusters[nextStart - 1]?.beat ?? startCluster.beat;
    const connected =
      takeEndBeat - startCluster.beat > overlapBeats + 1.5;
    return {
      atSec: startCluster.t,
      backToSec: backCluster.t,
      atBeat: startCluster.beat,
      backToBeat: backCluster.beat,
      overlapBeats,
      gapBeats: candidate.gapBeats,
      connected,
    };
  });
}
