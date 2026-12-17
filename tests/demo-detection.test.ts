// Demo detection regression (user, 2026-12-17, real phone):
// the demo's left hand is one bass note on each downbeat
// (ド3 → ラ2 → ド3 in the first three bars), but the result
// screen showed bar 1's ド3 chopped into eighth-note
// fragments starting half a beat late, widening the bar so
// the shrunken result score still could not show bar 3; in
// another environment the same bar came out as a whole-bar
// rest. The demo is our own material, so its detection must
// work, not be excused (AGENTS.md).
//
// The demo is rendered offline through a stand-in
// AudioContext that captures playDemo's oscillators and gain
// envelopes (dry path only: no room reverb, filters, or
// hammer noise), then replayed through the real
// ListeningEngine. A second, degraded performance models
// what the phone heard: the bass note's detected amplitude
// dips mid-ring (interference with the melody's partials),
// which used to split one ringing bass note into fragments.

import { describe, expect, test } from "bun:test";
import { DEMO_DURATION_SEC, DEMO_NOTES, playDemo } from "../client/src/audio";
import { accidentalNeeds, scoreLayout } from "../client/src/GrandStaff";
import { quantizeNotes, scorePxPerUnit } from "../client/src/notation";
import { replaySamples } from "../client/src/replay";

const SAMPLE_RATE = 48000;
const BEAT_SEC = 0.53; // DEMO_BEAT_SEC in audio.ts (≈ BPM 113)

// --- Offline demo render -------------------------------------------

class FakeParam {
  value = 0;
  private events: { kind: string; value: number; t: number }[] = [];
  setValueAtTime(value: number, t: number) {
    this.events.push({ kind: "set", value, t });
    this.value = value;
  }
  linearRampToValueAtTime(value: number, t: number) {
    this.events.push({ kind: "lin", value, t });
  }
  exponentialRampToValueAtTime(value: number, t: number) {
    this.events.push({ kind: "exp", value, t });
  }
  cancelScheduledValues() {}
  setTargetAtTime() {}
  at(t: number): number {
    let value = 0;
    let prevT = 0;
    for (const event of this.events) {
      if (event.t > t) {
        if (event.kind === "lin") {
          return value + ((event.value - value) * (t - prevT)) / (event.t - prevT);
        }
        if (event.kind === "exp") {
          return (
            value *
            Math.pow(event.value / Math.max(value, 1e-9), (t - prevT) / (event.t - prevT))
          );
        }
        return value;
      }
      value = event.value;
      prevT = event.t;
    }
    return value;
  }
}

class FakeNode {
  connect() {}
  disconnect() {}
}
class FakeGain extends FakeNode {
  gain = new FakeParam();
}
class FakeOscillator extends FakeNode {
  type = "sine";
  frequency = new FakeParam();
  detune = new FakeParam();
  startT = 0;
  stopT = 0;
  dest: FakeGain | null = null;
  override connect(dest: FakeGain) {
    this.dest = dest;
  }
  start(t: number) {
    this.startT = t;
  }
  stop(t: number) {
    this.stopT = t;
  }
}

function renderDemo(): Float32Array {
  const oscillators: FakeOscillator[] = [];
  const ctx = {
    currentTime: 0,
    sampleRate: SAMPLE_RATE,
    createGain: () => new FakeGain(),
    createBiquadFilter: () => {
      const node = new FakeNode() as FakeNode & Record<string, unknown>;
      node.frequency = new FakeParam();
      node.Q = new FakeParam();
      node.gain = new FakeParam();
      node.type = "";
      return node;
    },
    createBuffer: (channels: number, length: number) => ({
      numberOfChannels: channels,
      length,
      getChannelData: () => new Float32Array(length),
    }),
    createConvolver: () => {
      const node = new FakeNode() as FakeNode & Record<string, unknown>;
      node.buffer = null;
      return node;
    },
    createDelay: () => {
      const node = new FakeNode() as FakeNode & Record<string, unknown>;
      node.delayTime = new FakeParam();
      return node;
    },
    createStereoPanner: () => {
      const node = new FakeNode() as FakeNode & Record<string, unknown>;
      node.pan = new FakeParam();
      return node;
    },
    createBufferSource: () => {
      const node = new FakeNode() as FakeNode & Record<string, unknown>;
      node.buffer = null;
      node.start = () => {};
      node.stop = () => {};
      return node;
    },
    createOscillator: () => {
      const osc = new FakeOscillator();
      oscillators.push(osc);
      return osc;
    },
  };
  (globalThis as Record<string, unknown>).window = globalThis;
  playDemo(ctx as unknown as AudioContext, new FakeGain() as unknown as AudioNode);

  const samples = new Float32Array(
    Math.ceil(SAMPLE_RATE * (DEMO_DURATION_SEC + 0.5)),
  );
  for (const osc of oscillators) {
    if (!osc.dest) continue;
    const freq = osc.frequency.value * Math.pow(2, osc.detune.value / 1200);
    const from = Math.max(0, Math.floor(osc.startT * SAMPLE_RATE));
    const to = Math.min(samples.length, Math.ceil(osc.stopT * SAMPLE_RATE));
    for (let i = from; i < to; i++) {
      const t = i / SAMPLE_RATE;
      samples[i] =
        (samples[i] ?? 0) +
        Math.sin(2 * Math.PI * freq * (t - osc.startT)) * osc.dest.gain.at(t);
    }
  }
  // Master (0.74) and dry (0.94) gains from playDemo; the
  // replay stand-in applies the microphone path's ×2 makeup
  // gain, which the demo path does not have, so halve.
  for (let i = 0; i < samples.length; i++) {
    samples[i] = ((samples[i] ?? 0) * 0.74 * 0.94) / 2;
  }
  return samples;
}

// --- Degraded performance: bass amplitude dips mid-ring ------------

function synthPerformance(bassNotes: {midi:number;beat:number;hold:number;velocity:number;envelope?:(t:number)=>number}[]): Float32Array {
  const samples = new Float32Array(SAMPLE_RATE * 6);
  const add = (
    midi: number,
    start: number,
    hold: number,
    velocity: number,
    envelope?: (t: number) => number,
  ) => {
    const freq = 440 * Math.pow(2, (midi - 69) / 12);
    const from = Math.floor(start * SAMPLE_RATE);
    const to = Math.min(samples.length, Math.floor((start + hold + 0.4) * SAMPLE_RATE));
    for (let i = from; i < to; i++) {
      const t = i / SAMPLE_RATE - start;
      if (t < 0) continue;
      let value = 0;
      for (let h = 1; h <= 8; h++) {
        value +=
          Math.sin(2 * Math.PI * freq * h * t) *
          Math.pow(h, -1.1) *
          Math.exp(-t * (h === 1 ? 1.2 : 1.2 + h * 0.5));
      }
      samples[i] =
        (samples[i] ?? 0) +
        velocity *
          value *
          (envelope ? envelope(t) : 1) *
          Math.min(1, t / 0.01) *
          (t > hold ? Math.exp(-(t - hold) * 8) : 1);
    }
  };
  const at = (beat: number) => 0.25 + beat * BEAT_SEC;
  for (const bass of bassNotes) add(bass.midi, at(bass.beat), bass.hold, bass.velocity, bass.envelope);
  add(64, at(0), 0.57, 0.4);
  add(67, at(1), 0.55, 0.3);
  add(72, at(2), 0.58, 0.38);
  add(67, at(3), 0.55, 0.3);
  add(69, at(4), 0.57, 0.4);
  add(67, at(5), 0.55, 0.3);
  add(64, at(6), 0.56, 0.32);
  add(62, at(7), 0.54, 0.29);
  add(64, at(8), 1.48, 0.4);
  for (let i = 0; i < samples.length; i++) samples[i] = (samples[i] ?? 0) / 2;
  return samples;
}

describe("demo left-hand detection", () => {
  test("the demo's bass is one note per downbeat, bars 1-3", () => {
    const { features } = replaySamples(renderDemo(), SAMPLE_RATE, {
      polyphonic: true,
      touchReject: true,
    });
    const expectedBass = DEMO_NOTES.filter(
      (note) => note.hand === "left" && note.beat < 12,
    );
    expect(expectedBass.map((note) => note.midi)).toEqual([48, 45, 48]);

    const origin = features.notes[0]?.start ?? 0;
    const bass = features.notes.filter(
      (note) => note.midi < 60 && (note.start - origin) / BEAT_SEC < 12,
    );
    // No fragments, no missing downbeat (a whole-bar rest in
    // bar 1 is the other failure this pins).
    expect(bass.map((note) => note.midi)).toEqual([48, 45, 48]);
    bass.forEach((note, i) => {
      const expectedBeat = expectedBass[i]?.beat ?? 0;
      const beat = (note.start - origin) / BEAT_SEC;
      expect(Math.abs(beat - expectedBeat)).toBeLessThan(0.5);
    });

    const quantized = quantizeNotes(features);
    expect(quantized).not.toBeNull();
    if (!quantized) return;
    const bassWritten = quantized.notes.filter(
      (note) => note.staff === "bass" && note.beatPos < 12,
    );
    expect(bassWritten.map((note) => [note.midi, note.beatPos])).toEqual([
      [48, 0],
      [45, 4],
      [48, 8],
    ]);
    expect(
      quantized.rests.some((rest) => rest.staff === "bass" && rest.wholeBar && rest.beatPos < 4),
    ).toBe(false);

    // Phone width: the first three bars fit past the clefs,
    // so bar 3 is visible without scrolling (the fragments
    // used to widen bar 1 past this).
    const viewportW = 350; // 390px phone, page padding removed
    const layout = scoreLayout(quantized, accidentalNeeds(quantized));
    const threeBarsPx = 124 + layout.unitsAt(12) * scorePxPerUnit(viewportW);
    expect(threeBarsPx).toBeLessThanOrEqual(viewportW);
  });

  test("a bass ring whose amplitude dips mid-bar stays one note", () => {
    const { features } = replaySamples(synthPerformance([
      // Bar 1 bass: one ド3 whose detected amplitude collapses
      // between beats 1 and 2, then recovers — the phone's
      // fragmenting ring, modelled.
      { midi: 48, beat: 0, hold: 0.63, velocity: 0.35, envelope: (t) => (t > 0.25 && t < 0.5 ? 0.08 : 1) },
      { midi: 45, beat: 4, hold: 0.63, velocity: 0.34 },
      { midi: 48, beat: 8, hold: 1.27, velocity: 0.35 },
    ]), SAMPLE_RATE, {
      polyphonic: true,
      touchReject: true,
    });
    const origin = features.notes[0]?.start ?? 0;
    const bass = features.notes.filter(
      (note) => note.midi < 60 && (note.start - origin) / BEAT_SEC < 12,
    );
    expect(bass.map((note) => note.midi)).toEqual([48, 45, 48]);
    const first = bass[0];
    expect(first).toBeDefined();
    if (!first) return;
    expect(Math.abs((first.start - origin) / BEAT_SEC)).toBeLessThan(0.5);
    // The merged note rings through the dip, not an eighth.
    expect(first.dur).toBeGreaterThan(BEAT_SEC * 0.9);
  });

  test("genuine same-pitch repeats at full strength stay separate", () => {
    const { features } = replaySamples(synthPerformance([
      { midi: 48, beat: 0, hold: 0.24, velocity: 0.35 },
      { midi: 48, beat: 1, hold: 0.42, velocity: 0.38 },
      { midi: 45, beat: 4, hold: 0.63, velocity: 0.34 },
      { midi: 48, beat: 8, hold: 1.27, velocity: 0.35 },
    ]), SAMPLE_RATE, {
      polyphonic: true,
      touchReject: true,
    });
    const origin = features.notes[0]?.start ?? 0;
    const bass = features.notes.filter(
      (note) => note.midi < 60 && (note.start - origin) / BEAT_SEC < 12,
    );
    expect(bass.map((note) => note.midi)).toEqual([48, 48, 45, 48]);
  });
});
