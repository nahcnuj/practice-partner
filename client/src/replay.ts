// Re-analysing a saved debug recording on-device: the same
// ListeningEngine, fed frame by frame from the decoded audio
// instead of the microphone, so a past session's written score
// and measure numbers can be seen again (and a session saved
// before measure summaries existed can gain one).
//
// The engine only talks to an AnalyserNode, so this supplies a
// stand-in reproducing the Web Audio analyser algorithm
// (8192-point FFT, Blackman window, 0.55 smoothing, −115 dB
// floor, as set in App.tsx), stepped at 60 frames per second at
// the microphone path's ×2 makeup gain — the debug recording
// holds the raw microphone signal, before that gain. The test
// harness in tests/replay.ts uses the same stand-in, so a score
// re-derived in a test is the score the app shows.

import {
  ListeningEngine,
  type FeatureSummary,
  type LiveState,
} from "./audio";

const FFT_SIZE = 8192;
const MIC_GAIN = 2;
const FRAME_SEC = 1 / 60;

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

// The subset of AnalyserNode the engine uses, reproducing the
// Web Audio algorithm: Blackman window (alpha 0.16), FFT
// magnitude scaled by 1/fftSize, exponential smoothing, then
// decibels clamped to [minDecibels, maxDecibels].
export class OfflineAnalyser {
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

export interface ReplayResult {
  features: FeatureSummary;
  history: LiveState["history"];
}

export interface ReplayOptions {
  polyphonic?: boolean;
  touchReject?: boolean;
}

function createReplay(
  samples: Float32Array,
  sampleRate: number,
  options: ReplayOptions,
) {
  const analyser = new OfflineAnalyser(samples);
  let now = 0;
  let lastLive: LiveState | null = null;
  let pendingFrame: (() => void) | null = null;
  const engine = new ListeningEngine(
    analyser as unknown as AnalyserNode,
    sampleRate,
    () => now,
    () => undefined,
    (state) => {
      lastLive = state;
    },
    {
      polyphonic: options.polyphonic ?? true,
      touchReject: options.touchReject ?? true,
      requestFrame: (cb) => {
        pendingFrame = cb;
        return 1;
      },
      cancelFrame: () => {
        pendingFrame = null;
      },
    },
  );
  const durationSec = samples.length / sampleRate;
  let frameIndex = 0;
  const totalFrames = Math.floor(durationSec / FRAME_SEC) + 1;
  engine.start();
  return {
    totalFrames,
    /** Step one 1/60s frame; false when the recording is done. */
    step(): boolean {
      if (frameIndex >= totalFrames) return false;
      const t = frameIndex * FRAME_SEC;
      frameIndex += 1;
      now = t;
      analyser.position = Math.floor(t * sampleRate);
      const frame = pendingFrame;
      pendingFrame = null;
      frame?.();
      return frameIndex < totalFrames;
    },
    get progress(): number {
      return totalFrames > 0 ? frameIndex / totalFrames : 1;
    },
    finish(): ReplayResult {
      const features = engine.stop();
      return { features, history: lastLive?.history ?? [] };
    },
  };
}

/** Replay decoded mono samples synchronously (tests, short clips). */
export function replaySamples(
  samples: Float32Array,
  sampleRate: number,
  options: ReplayOptions = {},
): ReplayResult {
  const replay = createReplay(samples, sampleRate, options);
  while (replay.step()) {
    // step until done
  }
  return replay.finish();
}

/**
 * Replay in chunks, yielding to the browser between them so a
 * two-minute recording does not freeze the page, reporting
 * progress 0..1 as it goes.
 */
export async function replaySamplesChunked(
  samples: Float32Array,
  sampleRate: number,
  options: ReplayOptions = {},
  onProgress?: (progress: number) => void,
): Promise<ReplayResult> {
  const replay = createReplay(samples, sampleRate, options);
  const CHUNK_FRAMES = 240; // four seconds of audio per chunk
  for (;;) {
    let more = true;
    for (let i = 0; i < CHUNK_FRAMES && more; i++) more = replay.step();
    onProgress?.(replay.progress);
    if (!more) break;
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
  return replay.finish();
}

/**
 * Fetch and decode one saved debug recording and re-analyse it
 * exactly as a microphone session would have heard it. Throws
 * when the browser cannot decode the recording's format; the
 * caller shows that honestly instead of a blank score.
 */
export async function analyzeRecordingUrl(
  url: string,
  options: ReplayOptions = {},
  onProgress?: (progress: number) => void,
): Promise<ReplayResult> {
  const response = await fetch(url);
  if (!response.ok) throw new Error("recording fetch failed");
  const bytes = await response.arrayBuffer();
  const AudioCtor =
    window.AudioContext ??
    (window as unknown as { webkitAudioContext?: typeof AudioContext })
      .webkitAudioContext;
  if (!AudioCtor) throw new Error("no-audio-context");
  // Decode at 48 kHz, the rate the detector is tuned and tested
  // at: the same recording decoded at a device-default 44.1 kHz
  // read as BPM 104 in 44 bars instead of BPM 92 in 39, so the
  // measure numbers would depend on the device, not the playing.
  let ctx: AudioContext;
  try {
    ctx = new AudioCtor({ sampleRate: 48000 });
  } catch {
    ctx = new AudioCtor();
  }
  try {
    const buffer = await ctx.decodeAudioData(bytes);
    const mono = new Float32Array(buffer.length);
    for (let channel = 0; channel < buffer.numberOfChannels; channel++) {
      const data = buffer.getChannelData(channel);
      for (let i = 0; i < buffer.length; i++) {
        mono[i] = (mono[i] ?? 0) + (data[i] ?? 0) / buffer.numberOfChannels;
      }
    }
    return await replaySamplesChunked(
      mono,
      buffer.sampleRate,
      options,
      onProgress,
    );
  } finally {
    void ctx.close().catch(() => undefined);
  }
}
