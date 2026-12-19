// Imagined-phrase suggestion (user, 2026-12-17): the next step
// shows notation for 「ここのフレーズを練習してみよう」. The
// correct notes may be unknowable, so the phrase imagines what
// the player wanted to play — retake return point first, then a
// hesitation, the mountain, a repeated figure — and the words
// never claim it is the score.

import { describe, expect, test } from "bun:test";
import { suggestPhrase } from "../client/src/phrase";
import { quantizeNotes } from "../client/src/notation";
import type { FeatureSummary } from "../client/src/audio";

function features(
  notes: { midi: number; start: number; dur: number }[],
  overrides: Partial<FeatureSummary> = {},
): FeatureSummary {
  return {
    durationSec: 32,
    onsetCount: notes.length,
    pauseCount: 0,
    longestPauseSec: 0,
    longestStretchSec: 32,
    lowRatio: 0.3,
    highRatio: 0.2,
    tempoBpm: 60,
    intervalCv: 0.2,
    dynamicsCv: 0.3,
    firstSoundDelaySec: 0,
    pitchContour: null,
    notes,
    meter: { beatsPerBar: 4, confidence: 0.8, phase: 0 },
    retakes: [],
    ...overrides,
  };
}

// Eight bars of 4/4 at BPM 60: bass on each downbeat, a treble
// quarter line, the mountain in bar 7.
function eightBars() {
  const notes = [];
  for (let bar = 0; bar < 8; bar++) {
    notes.push({ midi: 48, start: bar * 4, dur: 2 });
    for (let beat = 0; beat < 4; beat++) {
      notes.push({
        midi: bar === 6 && beat === 0 ? 84 : 72 + beat,
        start: bar * 4 + beat,
        dur: 1,
      });
    }
  }
  return notes;
}

describe("suggestPhrase", () => {
  test("a retake return point wins and names its bars", () => {
    const phrase = suggestPhrase(
      features(eightBars(), {
        retakes: [
          {
            atSec: 20,
            backToSec: 12,
            atBeat: 20,
            backToBeat: 12,
            overlapBeats: 8,
            gapBeats: 1,
            connected: true,
          },
        ],
      }),
    );
    expect(phrase?.reason).toBe("retake");
    expect(phrase?.startBar).toBeLessThanOrEqual(4);
    expect(phrase?.endBar).toBeGreaterThanOrEqual(4);
    expect(phrase?.title).toContain("ここのフレーズを練習してみよう");
    expect(phrase?.prompt).toContain("想像して書いた");
    expect(phrase?.prompt).toContain("あなたの音を優先");
    // Hands don't come together: rebuild the join gradually rather
    // than sending the player back to hands-separate practice.
    expect(phrase?.prompt).toContain("動きの多い方の手");
    expect(phrase?.prompt).toContain("1音ずつ");
    expect(phrase?.prompt).not.toContain("片手ずつ");
  });

  test("the mountain is suggested when nothing caught", () => {
    const phrase = suggestPhrase(features(eightBars()));
    expect(phrase?.reason).toBe("peak");
    expect(phrase?.startBar).toBeLessThanOrEqual(7);
    expect(phrase?.endBar).toBeGreaterThanOrEqual(7);
    expect(phrase?.features.notes.some((n) => n.midi === 84)).toBe(true);
  });

  test("a hesitation is suggested over the mountain", () => {
    const notes = eightBars().map((note) =>
      note.start >= 12 ? { ...note, start: note.start + 3 } : note,
    );
    const phrase = suggestPhrase(features(notes));
    expect(phrase?.reason).toBe("hesitation");
  });

  test("the phrase notates as two bars with original bar numbers", () => {
    const phrase = suggestPhrase(features(eightBars()));
    expect(phrase).not.toBeNull();
    if (!phrase) return;
    const quantized = quantizeNotes(phrase.features, {
      barNumberOffset: phrase.startBar - 1,
    });
    expect(quantized?.beatsPerBar).toBe(4);
    expect(quantized?.endBeat).toBe(8);
    expect(quantized?.barNumberOffset).toBe(phrase.startBar - 1);
    expect(quantized?.notes.length).toBeGreaterThanOrEqual(8);
  });

  test("a bass downbeat is borrowed from the player's own bass, and counted", () => {
    // Bass in every bar except bar 7 (the mountain): the phrase
    // borrows the player's own bass pitch for that downbeat.
    const notes = eightBars().filter(
      (n) => !(n.midi < 60 && n.start === 24),
    );
    const phrase = suggestPhrase(features(notes));
    expect(phrase?.imaginedNotes).toBeGreaterThanOrEqual(1);
    expect(
      phrase?.features.notes.some((n) => n.midi === 48 && n.start === 0),
    ).toBe(true);
  });

  test("no bass anywhere means no invented harmony", () => {
    const notes = eightBars().filter((n) => n.midi >= 60);
    const phrase = suggestPhrase(features(notes));
    expect(phrase?.imaginedNotes).toBe(0);
    expect(phrase?.features.notes.some((n) => n.midi < 60)).toBe(false);
  });

  test("voice mode gets the melody only", () => {
    const notes = eightBars().filter(
      (n) => !(n.midi < 60 && n.start === 24),
    );
    const phrase = suggestPhrase(features(notes), "voice");
    expect(phrase?.imaginedNotes).toBe(0);
    expect(phrase?.prompt).not.toContain("動きの多い方の手");
  });

  test("a retake correction does not cluster with the wrong note", () => {
    // First pass bar 4 beat 1: ミ76. Replay fixes it to ファ77.
    const notes = eightBars().map((n) =>
      n.start === 12 && n.midi === 72 ? { ...n, midi: 76 } : n,
    );
    notes.push({ midi: 77, start: 20, dur: 1 });
    const phrase = suggestPhrase(
      features(notes, {
        retakes: [
          {
            atSec: 20,
            backToSec: 12,
            atBeat: 20,
            backToBeat: 12,
            overlapBeats: 4,
            gapBeats: 1,
            connected: true,
          },
        ],
      }),
    );
    expect(phrase?.features.notes.some((n) => n.midi === 77)).toBe(true);
    expect(phrase?.features.notes.some((n) => n.midi === 76)).toBe(false);
  });

  test("held notes are not a hesitation", () => {
    // Half-note melody, no silence anywhere: not a hesitation.
    const notes = [];
    for (let bar = 0; bar < 8; bar++) {
      notes.push({ midi: 48, start: bar * 4, dur: 2 });
      notes.push({ midi: bar === 6 ? 84 : 72, start: bar * 4, dur: 2 });
      notes.push({ midi: 74, start: bar * 4 + 2, dur: 2 });
    }
    const phrase = suggestPhrase(features(notes));
    expect(phrase?.reason).not.toBe("hesitation");
  });

  test("too little playing suggests nothing", () => {
    expect(
      suggestPhrase(
        features([
          { midi: 72, start: 0, dur: 1 },
          { midi: 74, start: 1, dur: 1 },
        ]),
      ),
    ).toBeNull();
  });

  test("no meter or tempo means no invented bar numbers", () => {
    expect(
      suggestPhrase(features(eightBars(), { tempoBpm: null, meter: null })),
    ).toBeNull();
  });
});
