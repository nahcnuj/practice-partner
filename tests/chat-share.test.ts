// "チャットで話す" handoff, with the external send replaced by a
// test double (2026-12-13: the send kept not arriving and there
// were no tests). Diagnosis pinned here: the background relay
// agent has no chat-instruction tool and, when told to confirm
// delivery, confirmed failure itself — so its only job now is
// the final-answer handoff to the main agent, which forwards
// and confirms. What is pinned: destination, handoff wording,
// success/failure recording, re-send as a fresh attempt,
// confirmation transitions, and pending resolution. Real
// delivery is verified by a labelled test send, not by CI.

import { describe, expect, test} from "bun:test";
import {
SIDE_CHAT_ID,
buildChatShareMessage,
confirmChatShare,
resolveShareStatus,
startChatShare,
type ShareAttempt,
type ShareSession,
type ShareStore,
type SpawnFn,
} from "../server/src/chat-share";

const SESSION: ShareSession = {
id: 42,
mode: "piano",
memo: "小さな世界",
durationSec: 97,
longestStretchSec: 92,
tempoBpm: 96,
pitchContour: "右手: レ5→ド♯5…、左手: ファ♯3→レ3…（近似）",
measureSummary: "記譜の推定では全39小節（4/4拍子）。高いほうへ上がる山は第38小節あたりで、最後は第39小節。",
heard: "「小さな世界」、通しで弾けたね。",
nextStep: "次は引っかかった数小節だけ取り出して、片手ずつ確かめてみようか。",
createdAt: new Date("2026-12-13T06:30:00Z"),
};

function memoryStore(): ShareStore & { attempts: Map<string, ShareAttempt>} {
const attempts = new Map<string, ShareAttempt>();
return {
attempts,
async insert(attempt) {
attempts.set(attempt.attemptId, {...attempt});
},
async update(attemptId, patch) {
const existing = attempts.get(attemptId);
if (existing) attempts.set(attemptId, {...existing,...patch});
},
async get(attemptId) {
const found = attempts.get(attemptId);
return found? {...found}: null;
},
};
}

function deps(store: ShareStore, spawn: SpawnFn) {
let tick = 1000;
let n = 0;
return {
store,
spawn,
now: () => (tick += 1),
random: () => `r${++n}`,
};
}

describe("buildChatShareMessage", () => {
const message = buildChatShareMessage(SESSION, "share-42-1-r1");

test("destination is the side chat, named by id", () => {
expect(message).toContain(`chat_id: ${SIDE_CHAT_ID}`);
expect(message).toContain("サイドチャット");
});

test("relay agent delivers via chat instruction or cron delivery, then confirms", () => {
expect(message).toContain("cron.add");
expect(message).toContain("最終回答だけでは届きません");
expect(message).toContain("");
expect(message).toContain('attemptId: "share-42-1-r1"');
expect(message).toContain('detail: 使った経路');
});

test("summary leads with title and shape, not note names", () => {
expect(message).toContain("曲名: 「小さな世界」");
expect(message).toContain("練習の形: 通しで弾いた");
expect(message).not.toContain("レ5");
expect(message).not.toContain("→");
});

test("summary carries the measure counting, and places are named by bar", () => {
expect(message).toContain("記譜の小節: 記譜の推定では全39小節");
expect(message).toContain("第38小節");
expect(message).toContain("場所に触れるなら記譜の小節番号で言う");
expect(message).toContain("推測して番号を作らない");
});

test("chat does not repeat the Space's confirmation", () => {
expect(message).toContain("確認はスペースで済んでいるので、チャットで繰り返さない");
expect(message).toContain("練習に変える話から始める");
});

test("a test send is labelled as a test", () => {
const testMessage = buildChatShareMessage(SESSION, "share-42-1-r1", {
test: true,
});
expect(testMessage).toContain("");
expect(testMessage).toContain("テスト送信であることが分かる形で");
expect(message).not.toContain("テスト送信");
});
});

describe("startChatShare", () => {
test("success records a pending attempt with its task", async () => {
const store = memoryStore();
const sent: { message: string; options: unknown}[] = [];
const spawn: SpawnFn = async (message, options) => {
sent.push({ message, options});
return { ok: true, taskId: "task-1"};
};
const result = await startChatShare(deps(store, spawn), SESSION);
expect(result.ok).toBe(true);
expect(result.attemptId).not.toBeNull();
const attempt = store.attempts.get(result.attemptId?? "");
expect(attempt?.status).toBe("pending");
expect(attempt?.taskId).toBe("task-1");
expect(attempt?.sessionId).toBe(42);
// No expectsAction (it would swallow the main-agent handoff);
// re-sends may run in parallel with earlier attempts.
expect(sent[0]?.options).toEqual({ allowParallel: true});
expect(sent[0]?.message).toContain(SIDE_CHAT_ID);
});

test("spawn refusal is recorded as failed and reported", async () => {
const store = memoryStore();
const spawn: SpawnFn = async () => ({ ok: false, error: "no agent"});
const result = await startChatShare(deps(store, spawn), SESSION);
expect(result.ok).toBe(false);
expect(result.error).toContain("もう一度");
const attempt = store.attempts.get(result.attemptId?? "");
expect(attempt?.status).toBe("failed");
expect(attempt?.detail).toBe("no agent");
});

test("a throwing spawn is recorded as failed, not swallowed", async () => {
const store = memoryStore();
const spawn: SpawnFn = async () => {
throw new Error("boom");
};
const result = await startChatShare(deps(store, spawn), SESSION);
expect(result.ok).toBe(false);
expect(store.attempts.get(result.attemptId?? "")?.status).toBe("failed");
});

test("re-send is a fresh attempt, never merged into the old one", async () => {
const store = memoryStore();
let calls = 0;
const spawn: SpawnFn = async () => ({ ok: true, taskId: `task-${++calls}`});
const d = deps(store, spawn);
const first = await startChatShare(d, SESSION);
const second = await startChatShare(d, SESSION);
expect(first.attemptId).not.toBe(second.attemptId);
expect(store.attempts.size).toBe(2);
expect(calls).toBe(2);
});

test("a test send carries the label into the spawned message", async () => {
const store = memoryStore();
let message = "";
const spawn: SpawnFn = async (m) => {
message = m;
return { ok: true, taskId: "task-test"};
};
await startChatShare(deps(store, spawn), SESSION, { test: true});
expect(message).toContain("");
});
});

describe("confirmChatShare", () => {
test("delivered confirmation settles the attempt", async () => {
const store = memoryStore();
const spawn: SpawnFn = async () => ({ ok: true, taskId: "task-1"});
const { attemptId} = await startChatShare(deps(store, spawn), SESSION);
const ok = await confirmChatShare(store, attemptId?? "", true, "main-forwarded");
expect(ok).toBe(true);
const attempt = store.attempts.get(attemptId?? "");
expect(attempt?.status).toBe("delivered");
expect(attempt?.detail).toBe("main-forwarded");
});

test("failed confirmation records the reason", async () => {
const store = memoryStore();
const spawn: SpawnFn = async () => ({ ok: true, taskId: "task-1"});
const { attemptId} = await startChatShare(deps(store, spawn), SESSION);
await confirmChatShare(store, attemptId?? "", false, "forward failed");
const attempt = store.attempts.get(attemptId?? "");
expect(attempt?.status).toBe("failed");
expect(attempt?.detail).toBe("forward failed");
});

test("confirming an unknown attempt reports false", async () => {
const store = memoryStore();
expect(await confirmChatShare(store, "nope", true, "main-forwarded")).toBe(false);
});
});

describe("resolveShareStatus", () => {
const pending: ShareAttempt = {
attemptId: "share-42-1-r1",
sessionId: 42,
taskId: "task-1",
status: "pending",
detail: null,
createdAtMs: 0,
};

test("running relay stays pending", () => {
expect(resolveShareStatus(pending, "running", 60_000).status).toBe("pending");
});

test("completed relay stays pending while the main agent forwards", () => {
expect(resolveShareStatus(pending, "completed", 60_000).status).toBe("pending");
const timedOut = resolveShareStatus(pending, "completed", 11 * 60_000);
expect(timedOut.status).toBe("failed");
expect(timedOut.persistFailed).toBe(true);
});

test("failed and vanished tasks resolve to failed", () => {
expect(resolveShareStatus(pending, "failed", 60_000).status).toBe("failed");
expect(resolveShareStatus(pending, "not_found", 60_000).status).toBe("failed");
});

test("an attempt that never got a task times out to failed", () => {
const noTask = {...pending, taskId: null};
expect(resolveShareStatus(noTask, null, 30_000).status).toBe("pending");
expect(resolveShareStatus(noTask, null, 120_000).status).toBe("failed");
});

test("settled attempts keep their status", () => {
const delivered = {...pending, status: "delivered" as const, detail: "main-forwarded"};
expect(resolveShareStatus(delivered, "completed", 999_999).status).toBe("delivered");
expect(resolveShareStatus(null, null, 0).status).toBe("unknown");
});
});
