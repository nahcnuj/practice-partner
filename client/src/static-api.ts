// Browser-only replacement for client/src/api.ts in the static
// (GitHub Pages) build. The static bundler (static/build.mjs) aliases
// "./api" to this module, so App.tsx runs unchanged apart from the
// isStaticBuild flag, which hides the Muse-only surfaces (chat
// handoff, auto-update).
//
// Storage, all on the player's own device:
// - Practice sessions and taught song meters: one JSON document in
//   localStorage (small; text summaries only, no audio).
// - Debug recordings: audio blobs in IndexedDB, which has room for
//   them where localStorage would not. Playback/download URLs are
//   object URLs minted per listing. If IndexedDB is unavailable or
//   full, saving fails with an error the UI already knows how to
//   show, and the recording can be retried or discarded.
//
// Nothing leaves the browser: there is no server, no account, and
// no analytics in this build.

import { APP_VERSION } from "../../server/src/version";
import type { TargetPhrase } from "../../server/src/coaching";
import {
  applyMeterCorrection,
  deleteSession,
  emptyStaticState,
  fillMeasureSummary,
  finishSession,
  listSessions,
  parseStaticState,
  updateMemo,
  verbalizeSegment,
  type StaticFeatures,
  type StaticState,
} from "./static-core";

export const isStaticBuild = true;

declare const __SCORE_AD_HTML__: string;

// Ad-slot HTML from the SCORE_AD_HTML environment variable,
// injected at build time by static/build.mjs. Empty when unset,
// in which case no slot is rendered.
export const scoreAdHtml: string | null = __SCORE_AD_HTML__ || null;

const STATE_KEY = "practice-partner.static.v1";
const DB_NAME = "practice-partner-static";
const RECORDINGS_STORE = "recordings";

let cachedState: StaticState | null = null;

function loadState(): StaticState {
  if (cachedState) return cachedState;
  try {
    cachedState = parseStaticState(window.localStorage.getItem(STATE_KEY));
  } catch {
    cachedState = emptyStaticState();
  }
  return cachedState;
}

function saveState(): void {
  if (!cachedState) return;
  try {
    window.localStorage.setItem(STATE_KEY, JSON.stringify(cachedState));
  } catch {
    // Quota or private-mode refusal: keep serving from memory for
    // this visit rather than breaking the practice screen. Records
    // simply will not survive a reload, which the README states.
  }
}

// --- Debug recordings in IndexedDB ----------------------------------

interface StoredRecording {
  id: number;
  sessionId: number | null;
  mimeType: string;
  sizeBytes: number;
  durationSec: number;
  createdAt: string;
  blob: Blob;
}

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = window.indexedDB.open(DB_NAME, 1);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(RECORDINGS_STORE)) {
        db.createObjectStore(RECORDINGS_STORE, { keyPath: "id" });
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () =>
      reject(request.error ?? new Error("IndexedDBを開けなかった"));
  });
}

function idbRequest<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () =>
      reject(request.error ?? new Error("IndexedDBの操作に失敗した"));
  });
}

async function withStore<T>(
  mode: IDBTransactionMode,
  run: (store: IDBObjectStore) => Promise<T>,
): Promise<T> {
  const db = await openDb();
  try {
    const tx = db.transaction(RECORDINGS_STORE, mode);
    const result = await run(tx.objectStore(RECORDINGS_STORE));
    await new Promise<void>((resolve, reject) => {
      tx.oncomplete = () => resolve();
      tx.onerror = () =>
        reject(tx.error ?? new Error("IndexedDBの保存に失敗した"));
      tx.onabort = () =>
        reject(tx.error ?? new Error("IndexedDBの保存が中断された"));
    });
    return result;
  } finally {
    db.close();
  }
}

function base64ToBlob(dataBase64: string, mimeType: string): Blob {
  const binary = atob(dataBase64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return new Blob([bytes], { type: mimeType });
}

function recordingView(row: StoredRecording) {
  return {
    id: row.id,
    sessionId: row.sessionId,
    mimeType: row.mimeType,
    sizeBytes: row.sizeBytes,
    durationSec: row.durationSec,
    createdAt: row.createdAt,
    url: URL.createObjectURL(row.blob),
  };
}

// --- The api surface App.tsx uses -----------------------------------
// Method names and shapes mirror server/src/actions.ts so the same
// UI code drives both builds. Chat handoff and auto-update exist
// only as inert stubs: App.tsx hides those surfaces when
// isStaticBuild, and nothing here pretends they worked.

const updateState = {
  currentVersion: APP_VERSION,
  latestVersion: null,
  notes: null,
  updateAvailable: false,
  autoUpdate: false,
  lastCheckedAt: null,
  checkError: null,
  request: null,
};

export const api = {
  async listSessions(args: { limit: number }) {
    return listSessions(loadState(), args.limit);
  },

  async verbalizeSegment(args: {
    mode: "piano" | "band" | "voice" | "other";
    memo: string | null;
    features: StaticFeatures;
    segmentIndex: number;
    previousNextStep: string | null;
  }) {
    return verbalizeSegment(loadState(), args);
  },

  async finishSession(args: {
    source: "mic" | "demo";
    mode: "piano" | "band" | "voice" | "other";
    memo: string | null;
    features: StaticFeatures;
    targetPhrase?: TargetPhrase | null;
  }) {
    const state = loadState();
    const result = finishSession(state, args);
    saveState();
    return result;
  },

  async updateMemo(args: { id: number; memo: string }) {
    const state = loadState();
    const result = updateMemo(state, args);
    saveState();
    return result;
  },

  async fillMeasureSummary(args: { id: number; features: StaticFeatures }) {
    const state = loadState();
    const result = fillMeasureSummary(state, args);
    saveState();
    return result;
  },

  async applyMeterCorrection(args: {
    sessionId: number | null;
    memo: string | null;
    meter: {
      beatsPerBar: number;
      beatUnit: 2 | 4;
      pickupBeats: number | null;
      phase: number | null;
    };
    features: StaticFeatures | null;
  }) {
    const state = loadState();
    const result = applyMeterCorrection(state, args);
    saveState();
    return result;
  },

  async deleteSession(args: { id: number }) {
    const state = loadState();
    const result = deleteSession(state, args);
    saveState();
    // The session's debug recording goes with it, as on the server.
    try {
      const rows = await withStore("readonly", (store) =>
        idbRequest(store.getAll() as IDBRequest<StoredRecording[]>),
      );
      const linked = rows.filter((row) => row.sessionId === args.id);
      if (linked.length > 0) {
        await withStore("readwrite", async (store) => {
          for (const row of linked) await idbRequest(store.delete(row.id));
        });
      }
    } catch {
      // A recording that outlives its session is still listed and
      // deletable on its own; do not fail the session deletion.
    }
    return result;
  },

  async saveRecording(args: {
    sessionId: number | null;
    dataBase64: string;
    mimeType: string;
    durationSec: number;
  }) {
    if (!args.mimeType.startsWith("audio/")) {
      return { ok: false, recording: null, error: "音声ファイルではないみたい。" };
    }
    const state = loadState();
    const blob = base64ToBlob(args.dataBase64, args.mimeType);
    const row: StoredRecording = {
      id: state.nextRecordingId,
      sessionId: args.sessionId,
      mimeType: args.mimeType,
      sizeBytes: blob.size,
      durationSec: args.durationSec,
      createdAt: new Date().toISOString(),
      blob,
    };
    try {
      await withStore("readwrite", (store) => idbRequest(store.put(row)));
    } catch {
      return {
        ok: false,
        recording: null,
        error:
          "このブラウザに録音を保存できなかった（保存容量の上限かもしれない）。",
      };
    }
    state.nextRecordingId += 1;
    saveState();
    return { ok: true, recording: recordingView(row), error: null };
  },

  async listRecordings(args: { limit: number }) {
    try {
      const rows = await withStore("readonly", (store) =>
        idbRequest(store.getAll() as IDBRequest<StoredRecording[]>),
      );
      const recordings = rows
        .sort((a, b) => b.id - a.id)
        .slice(0, Math.max(0, args.limit))
        .map(recordingView);
      return { recordings };
    } catch {
      return { recordings: [] };
    }
  },

  async deleteRecording(args: { id: number }) {
    try {
      await withStore("readwrite", (store) => idbRequest(store.delete(args.id)));
    } catch {
      // Already gone or storage unavailable; the listing refresh
      // shows the truth either way.
    }
    return { ok: true };
  },

  // Muse-only surfaces: hidden in this build, inert if ever called.
  async shareSessionToChat(_args: { id: number }) {
    return {
      ok: false,
      attemptId: null,
      error: "静的版ではチャットへ渡せないよ。",
    };
  },
  async getChatShareStatus(_args: { attemptId: string }) {
    return { status: "unknown" as const, detail: null };
  },
  async checkForUpdate(_args: { force: boolean }) {
    return { state: updateState };
  },
  async getUpdateState(_args: Record<string, never>) {
    return { state: updateState };
  },
  async setAutoUpdate(_args: { enabled: boolean }) {
    return { state: updateState };
  },
  async requestUpdate(_args: Record<string, never>) {
    return {
      ok: false,
      attemptId: null,
      error: "静的版はページを再読み込みすれば最新だよ。",
      state: updateState,
    };
  },
  async getUpdateRequestStatus(_args: { attemptId: string }) {
    return { status: "unknown" as const, detail: null };
  },
};

export type ApiResponse<
  T,
  K extends keyof T,
> = T[K] extends (...args: never[]) => Promise<infer R> ? R : never;
export type ApiRequest<
  T,
  K extends keyof T,
> = T[K] extends (args: infer A) => unknown ? A : never;
