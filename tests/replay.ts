// Offline replay of a recorded practice session through the real
// ListeningEngine, for regression tests that run in CI without a
// browser or a microphone.
//
// The replay itself is the app's own code (client/src/replay.ts,
// the same path the records tab uses to re-analyse a saved debug
// recording): a faithful AnalyserNode stand-in driven at 60
// frames per second at the microphone path's makeup gain.
// Decoding the fixture (WebM/Opus) is the one job handed to
// ffmpeg, which CI installs; everything after that is the app's
// own code.

import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { FeatureSummary, LiveState } from "../client/src/audio";
import { replaySamples } from "../client/src/replay";

const SAMPLE_RATE = 48000;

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

/**
 * Replay one fixture through the engine exactly as a piano
 * microphone session would hear it, and return the same summary
 * the result screen is built from.
 */
export function replayFixture(name: string): ReplayResult {
  return replayBytes(readFixtureBytes(name));
}

/**
 * Replay one debug recording's bytes (WebM/Opus, as saved by the
 * app) through the engine. Same path as replayFixture, for a
 * recording that is not a committed fixture — e.g. re-analysing a
 * saved session's recording to see the score it produced.
 */
export function replayBytes(webm: Buffer): ReplayResult {
  const fixtureSha256 = createHash("sha256").update(webm).digest("hex");
  const samples = decodeToPcm(webm);
  // Piano through the microphone: polyphonic, touch-noise rejecting.
  const { features, history } = replaySamples(samples, SAMPLE_RATE, {
    polyphonic: true,
    touchReject: true,
  });
  return { features, history, fixtureSha256 };
}
