// Offline replay of a recorded practice session through the real
// ListeningEngine, for regression tests that run in CI without a
// browser or a microphone.
//
// The engine only ever talks to an AnalyserNode, so this harness
// feeds it a faithful stand-in: the same FFT size, Blackman window,
// smoothing, and decibel clamping the Web Audio AnalyserNode uses,
// driven at 60 frames per second (a typical phone's
// requestAnimationFrame rate). The recording is played at the
// microphone path's makeup gain (x2 in App.tsx), because the debug
// recording holds the raw microphone signal, before that gain.
//
// Decoding the fixture (WebM/Opus) is the one job handed to ffmpeg,
// which CI installs; everything after that is the app's own code.

import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  ListeningEngine,
  type FeatureSummary,
  type LiveState,
} from "../client/src/audio";

const SAMPLE_RATE = 48000;
const FFT_SIZE = 8192;
const MIC_GAIN = 2;
const FRAME_SEC = 1 / 60;

export interface ReplayResult {
  features: FeatureSummary;
  history: LiveState["history"];
  /** SHA-256 of the decoded fixture bytes, for provenance checks. */
  fixtureSha256: string;
}

/** Read a base64-stored fixture and return its exact original bytes. */
export function readFixtureBytes(name: string): Buffer {
  const here = dirname(fileURLToPath(import.meta.url));
  const text = readFileSync(join(here, "fixtures", name), "utf8");
  return Buffer.from(text.replace(/\s+/g, ""), "base64");
}

function decodeToPcm(webm: Buffer): Float32Array {
  const result = spawnSync(
    "ffmpeg",
    [
      "-v", "error",
      "-i", "pipe:0",
      "-ac", "1",
      "-ar", String(SAMPLE_RATE),
      "-f", "f32le",
      "pipe:1",
    ],
    { input: webm, maxBuffer: 64 * 1024 * 1024 },
  );
  if (result.error) {
    throw new Error(
      `ffmpeg is required to decode the test fixture (${result.error.message}). ` +
        "Install ffmpeg and re-run the tests.",
    );
  }
  if (result.status !== 0) {
    throw new Error(
      `ffmpeg failed to decode the test fixture: ${result.stderr?.toString() ?? ""}`,
    );
  }
  const bytes = result.stdout;
  const samples = new Float32Array(bytes.byteLength / 4);
  for (let i = 0; i < samples.length; i++) {
    samples[i] = bytes.readFloatLE(i * 4);
  }
  return samples;
}

// Iterative radix-2 FFT, in place.
function fft(re: Float64Array, im: Float64Array): void {
  const n = re.length;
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
}

// The subset of AnalyserNode the engine uses, reproducing the Web
// Audio algorithm: Blackman window (alpha 0.16), FFT magnitude
// scaled by 1/fftSize, exponential smoothing, then decibels
// clamped to [minDecibels, maxDecibels].
class ReplayAnalyser {
  fftSize = FFT_SIZE;
  frequencyBinCount = FFT_SIZE / 2;
  minDecibels = -115; // set in App.tsx
  maxDecibels = -30; // Web Audio default
  smoothingTimeConstant = 0.55; // set in App.tsx

  /** Samples consumed so far; the window ends here. */
  position = 0;

  private readonly samples: Float32Array;
  private readonly window = new Float64Array(FFT_SIZE);
  private readonly smoothed = new Float64Array(FFT_SIZE / 2);

  constructor(samples: Float32Array) {
    this.samples = samples;
    for (let n = 0; n < FFT_SIZE; n++) {
      this.window[n] =
        0.42 -
        0.5 * Math.cos((2 * Math.PI * n) / FFT_SIZE) +
        0.08 * Math.cos((4 * Math.PI * n) / FFT_SIZE);
    }
  }

  private sampleAt(windowIndex: number): number {
    const idx = this.position - FFT_SIZE + windowIndex;
    if (idx < 0 || idx >= this.samples.length) return 0;
    return (this.samples[idx] ?? 0) * MIC_GAIN;
  }

  getFloatTimeDomainData(out: Float32Array): void {
    for (let i = 0; i < FFT_SIZE; i++) out[i] = this.sampleAt(i);
  }

  getFloatFrequencyData(out: Float32Array): void {
    const re = new Float64Array(FFT_SIZE);
    const im = new Float64Array(FFT_SIZE);
    for (let i = 0; i < FFT_SIZE; i++) {
      re[i] = this.sampleAt(i) * (this.window[i] ?? 0);
    }
    fft(re, im);
    const tau = this.smoothingTimeConstant;
    for (let k = 0; k < FFT_SIZE / 2; k++) {
      const magnitude = Math.hypot(re[k] ?? 0, im[k] ?? 0) / FFT_SIZE;
      const smoothed = tau * (this.smoothed[k] ?? 0) + (1 - tau) * magnitude;
      this.smoothed[k] = smoothed;
      const db = 20 * Math.log10(smoothed);
      out[k] = Math.max(this.minDecibels, Math.min(this.maxDecibels, db));
    }
  }
}

/**
 * Replay one fixture through the engine exactly as a piano
 * microphone session would hear it, and return the same summary
 * the result screen is built from.
 */
export function replayFixture(name: string): ReplayResult {
  const webm = readFixtureBytes(name);
  const fixtureSha256 = createHash("sha256").update(webm).digest("hex");
  const samples = decodeToPcm(webm);
  const durationSec = samples.length / SAMPLE_RATE;

  const analyser = new ReplayAnalyser(samples);
  let now = 0;
  let lastLive: LiveState | null = null;
  const engine = new ListeningEngine(
    analyser as unknown as AnalyserNode,
    SAMPLE_RATE,
    () => now,
    () => undefined,
    (state) => {
      lastLive = state;
    },
    // Piano through the microphone: polyphonic, touch-noise rejecting.
    { polyphonic: true, touchReject: true },
  );

  // The engine drives itself with requestAnimationFrame; here the
  // harness owns the clock and steps it frame by frame.
  const globals = globalThis as {
    requestAnimationFrame?: (cb: () => void) => number;
    cancelAnimationFrame?: (id: number) => void;
  };
  const savedRaf = globals.requestAnimationFrame;
  const savedCancel = globals.cancelAnimationFrame;
  let pendingFrame: (() => void) | null = null;
  globals.requestAnimationFrame = (cb) => {
    pendingFrame = cb;
    return 1;
  };
  globals.cancelAnimationFrame = () => {
    pendingFrame = null;
  };
  try {
    engine.start();
    for (let t = 0; t <= durationSec; t += FRAME_SEC) {
      now = t;
      analyser.position = Math.floor(t * SAMPLE_RATE);
      const frame = pendingFrame;
      pendingFrame = null;
      frame?.();
    }
    const features = engine.stop();
    return { features, history: lastLive?.history ?? [], fixtureSha256 };
  } finally {
    globals.requestAnimationFrame = savedRaf;
    globals.cancelAnimationFrame = savedCancel;
  }
}
