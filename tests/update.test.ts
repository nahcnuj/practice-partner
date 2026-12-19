// Auto-update logic, with fetch/spawn replaced by doubles.
// What is pinned: version comparison never downgrades, a broken
// manifest never triggers anything, the decision table (auto /
// notify once / stay quiet), duplicate requests for one version
// are reused while a delivered notice does not block the real
// request, delivery confirmation keeps the kind marker, and
// version.ts and version.json cannot drift apart (the release
// discipline in AGENTS.md). Real delivery is verified by a
// labelled test send, not by CI.

import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { SIDE_CHAT_ID, type SpawnFn } from "../server/src/chat-share";
import {
  buildUpdateNoticeMessage,
  buildUpdateRequestMessage,
  compareVersions,
  confirmUpdateRequest,
  decideUpdate,
  isNewerVersion,
  isNoticeAttempt,
  parseManifest,
  parseVersion,
  startUpdateRequest,
  type UpdateRequestAttempt,
  type UpdateRequestStore,
} from "../server/src/update";
import {
  msUntilNextDailyCheck,
  shouldRunUpdateCheck,
} from "../server/src/updateCheck";
import { APP_VERSION } from "../server/src/version";

describe("version comparison", () => {
  test("parses plain and v-prefixed versions", () => {
    expect(parseVersion("1.2.3")).toEqual([1, 2, 3]);
    expect(parseVersion("v0.10.0")).toEqual([0, 10, 0]);
    expect(parseVersion("1.2")).toBeNull();
    expect(parseVersion("latest")).toBeNull();
    expect(parseVersion("")).toBeNull();
  });

  test("compares numerically, not lexically", () => {
    expect(compareVersions("1.10.0", "1.9.9")).toBeGreaterThan(0);
    expect(compareVersions("2.0.0", "10.0.0")).toBeLessThan(0);
    expect(compareVersions("1.1.0", "1.1.0")).toBe(0);
    expect(compareVersions("x", "1.0.0")).toBeNull();
  });

  test("only a strictly newer version counts", () => {
    expect(isNewerVersion("1.1.1", "1.1.0")).toBe(true);
    expect(isNewerVersion("1.1.0", "1.1.0")).toBe(false);
    expect(isNewerVersion("1.0.9", "1.1.0")).toBe(false);
    expect(isNewerVersion("garbage", "1.1.0")).toBe(false);
  });
});

describe("manifest parsing", () => {
  test("reads version and notes", () => {
    expect(parseManifest('{"version":"1.2.0","notes":"直したよ"}')).toEqual({
      version: "1.2.0",
      notes: "直したよ",
    });
    expect(parseManifest('{"version":"v1.2.0"}')).toEqual({
      version: "1.2.0",
      notes: null,
    });
  });

  test("anything malformed is no manifest", () => {
    expect(parseManifest("not json")).toBeNull();
    expect(parseManifest("{}")).toBeNull();
    expect(parseManifest('{"version":"latest"}')).toBeNull();
    expect(parseManifest('{"version":123}')).toBeNull();
    expect(parseManifest("[]")).toBeNull();
  });
});

describe("update decision", () => {
  const base = {
    currentVersion: "1.1.0",
    latestVersion: "1.2.0",
    autoUpdate: true,
    notifiedVersion: null,
    hasActiveRequest: false,
  };

  test("auto-update requests immediately", () => {
    expect(decideUpdate(base)).toBe("auto-request");
  });

  test("without auto-update, the side chat is told once per version", () => {
    expect(decideUpdate({ ...base, autoUpdate: false })).toBe("notify");
    expect(
      decideUpdate({ ...base, autoUpdate: false, notifiedVersion: "1.2.0" }),
    ).toBe("available");
    expect(
      decideUpdate({ ...base, autoUpdate: false, notifiedVersion: "1.1.5" }),
    ).toBe("notify");
  });

  test("an active request is never duplicated", () => {
    expect(decideUpdate({ ...base, hasActiveRequest: true })).toBe("available");
  });

  test("nothing newer stays quiet", () => {
    expect(decideUpdate({ ...base, latestVersion: "1.1.0" })).toBe("none");
    expect(decideUpdate({ ...base, latestVersion: "1.0.0" })).toBe("none");
    expect(decideUpdate({ ...base, latestVersion: null })).toBe("none");
  });
});

describe("update check timing", () => {
  const now = Date.parse("2026-12-17T18:38:00+09:00");

  test("an open, manual, or morning check always looks", () => {
    expect(
      shouldRunUpdateCheck({
        force: true,
        lastCheckedAt: new Date(now - 60_000).toISOString(),
        nowMs: now,
      }),
    ).toBe(true);
    expect(shouldRunUpdateCheck({ force: false, lastCheckedAt: null, nowMs: now })).toBe(true);
  });

  test("a fresh non-forced check is skipped", () => {
    expect(
      shouldRunUpdateCheck({
        force: false,
        lastCheckedAt: new Date(now - 60 * 60 * 1000).toISOString(),
        nowMs: now,
      }),
    ).toBe(false);
  });

  test("a stale check and a failed check both look again", () => {
    expect(
      shouldRunUpdateCheck({
        force: false,
        lastCheckedAt: new Date(now - 7 * 60 * 60 * 1000).toISOString(),
        nowMs: now,
      }),
    ).toBe(true);
    expect(
      shouldRunUpdateCheck({
        force: false,
        lastCheckedAt: new Date(now - 60 * 1000).toISOString(),
        checkError: "確認できなかった（通信エラー）",
        nowMs: now,
      }),
    ).toBe(true);
  });

  test("the next morning check is local 9:00", () => {
    const morning = new Date(2026, 11, 17, 9, 0, 0);
    expect(msUntilNextDailyCheck(new Date(2026, 11, 17, 8, 30))).toBe(30 * 60 * 1000);
    // At 9:00 exactly the next one is tomorrow; the open check
    // covers the current morning.
    expect(msUntilNextDailyCheck(morning)).toBe(24 * 60 * 60 * 1000);
  });
});

function memoryStore(): UpdateRequestStore & {
  attempts: Map<string, UpdateRequestAttempt>;
} {
  const attempts = new Map<string, UpdateRequestAttempt>();
  return {
    attempts,
    async insert(attempt) {
      attempts.set(attempt.attemptId, { ...attempt });
    },
    async update(attemptId, patch) {
      const existing = attempts.get(attemptId);
      if (existing) attempts.set(attemptId, { ...existing, ...patch });
    },
    async get(attemptId) {
      const found = attempts.get(attemptId);
      return found ? { ...found } : null;
    },
    async latestForVersion(toVersion) {
      const rows = [...attempts.values()]
        .filter((attempt) => attempt.toVersion === toVersion)
        .sort((a, b) => b.createdAtMs - a.createdAtMs);
      return rows[0] ? { ...rows[0] } : null;
    },
  };
}

let tick = 1000;
function deps(store: UpdateRequestStore, spawn: SpawnFn) {
  return {
    store,
    spawn,
    now: () => (tick += 1000),
    random: () => `r${tick}`,
  };
}

const okSpawn: SpawnFn = async () => ({ ok: true, taskId: "task-1" });

describe("starting an update request", () => {
  test("records the attempt and spawns the relay", async () => {
    const store = memoryStore();
    const messages: string[] = [];
    const result = await startUpdateRequest(
      deps(store, async (message) => {
        messages.push(message);
        return { ok: true, taskId: "task-1" };
      }),
      { toVersion: "9.9.9", notes: "メモ", kind: "update", automatic: true },
    );
    expect(result.ok).toBe(true);
    expect(result.reused).toBe(false);
    const attempt = await store.get(result.attemptId ?? "");
    expect(attempt?.status).toBe("pending");
    expect(attempt?.taskId).toBe("task-1");
    expect(attempt?.fromVersion).toBe(APP_VERSION);
    expect(messages[0]).toContain("自動アップデート");
    expect(messages[0]).toContain(SIDE_CHAT_ID);
    expect(messages[0]).toContain("confirmUpdateRequest");
  });

  test("a second request for the same version reuses the first", async () => {
    const store = memoryStore();
    const first = await startUpdateRequest(deps(store, okSpawn), {
      toVersion: "9.9.9",
      notes: null,
      kind: "update",
    });
    let spawns = 0;
    const second = await startUpdateRequest(
      deps(store, async () => {
        spawns += 1;
        return { ok: true, taskId: "task-2" };
      }),
      { toVersion: "9.9.9", notes: null, kind: "update" },
    );
    expect(second.reused).toBe(true);
    expect(second.attemptId).toBe(first.attemptId);
    expect(spawns).toBe(0);
  });

  test("a delivered notice does not block the real request", async () => {
    const store = memoryStore();
    const notice = await startUpdateRequest(deps(store, okSpawn), {
      toVersion: "9.9.9",
      notes: null,
      kind: "notice",
    });
    await confirmUpdateRequest(store, notice.attemptId ?? "", true, "cron-delivery");
    const stored = await store.get(notice.attemptId ?? "");
    expect(stored && isNoticeAttempt(stored)).toBe(true);
    const request = await startUpdateRequest(deps(store, okSpawn), {
      toVersion: "9.9.9",
      notes: null,
      kind: "update",
    });
    expect(request.reused).toBe(false);
    expect(request.attemptId).not.toBe(notice.attemptId);
  });

  test("a failed attempt can be retried", async () => {
    const store = memoryStore();
    const failed = await startUpdateRequest(
      deps(store, async () => ({ ok: false, error: "nope" })),
      { toVersion: "9.9.9", notes: null, kind: "update" },
    );
    expect(failed.ok).toBe(false);
    const retry = await startUpdateRequest(deps(store, okSpawn), {
      toVersion: "9.9.9",
      notes: null,
      kind: "update",
    });
    expect(retry.ok).toBe(true);
    expect(retry.reused).toBe(false);
  });
});

describe("relay messages", () => {
  const attempt = { attemptId: "update-9.9.9-1-r1", fromVersion: "1.1.0", toVersion: "9.9.9" };

  test("the request preserves records and local changes", () => {
    const message = buildUpdateRequestMessage(attempt, "メモ");
    expect(message).toContain("v9.9.9");
    expect(message).toContain("練習記録・録音のデータベースは消さず");
    expect(message).toContain("未反映の変更を上書きしそうなら更新を止めて");
    expect(message).toContain("README「更新」");
  });

  test("the notice does not start an update by itself", () => {
    const message = buildUpdateNoticeMessage(attempt, null);
    expect(message).toContain("勝手に更新を始めないでください");
    expect(message).toContain("自動アップデートはオフ");
  });
});

describe("release discipline", () => {
  test("version.ts and version.json agree", () => {
    const manifest = parseManifest(
      readFileSync(new URL("../version.json", import.meta.url), "utf8"),
    );
    expect(manifest?.version).toBe(APP_VERSION);
    expect(manifest?.notes).toBeTruthy();
  });
});
