// "チャットで話す" handoff: handing one saved practice session to
// Muse in the side chat so the user can talk it over there.
//
// Why this module exists (2026-12-13): the handoff kept not
// arriving and there were no tests around it. The delivery chain
// has three links — record the attempt, start a detached background
// agent (ctx.agent.spawnTask has no chat-destination option), and
// that agent relaying the summary into the side chat and confirming
// back through confirmChatShare. The old message asked for the
// relay only in passing and let the confirmation stand in for
// delivery, so a task could end "successfully" with nothing in the
// chat and no signal anywhere. The rules now, pinned by
// tests/chat-share.test.ts with the external send replaced by a
// test double:
//
// - Every tap is a fresh attempt with its own id; a re-send is
// never single-flighted into an earlier attempt.
// - The message orders the steps: send to the side chat FIRST,
// confirm only after that send succeeds. Confirming is not
// delivery and must never happen before it.
// - If the background agent cannot reach the chat (no
// chat-instruction tool, send refused), it must confirm
// delivered: false with the reason AND put the summary in its
// final answer, which reaches the main agent as a handoff so
// the main agent can forward it to the side chat itself.
// - A pending attempt whose task ended (or vanished) without a
// confirmation resolves to failed, so the UI offers a re-send
// instead of spinning.
// - A test send is labelled as one in the message itself, so if
// it arrives in the chat it is recognisable as a test.
//
// The summary follows the same reading order as the coaching words
// (see coaching.ts): title, practice shape, next practice step —
// not a list of note names. The 「通しで弾けたね」 confirmation is
// the Space's job and is not repeated in chat; the chat starts
// from turning the run into practice.

import {
MODE_LABEL,
interpretPracticeShape,
musicalObservation,
type PracticeMode,
} from "./coaching";

export const SIDE_CHAT_ID = "da400e8e-afa4-4688-bc92-59674435ab3b";

export interface ShareSession {
id: number;
mode: PracticeMode;
memo: string | null;
durationSec: number;
longestStretchSec: number;
tempoBpm: number | null;
pitchContour: string | null;
heard: string;
nextStep: string;
createdAt: Date;
}

export type ShareStatus = "pending" | "delivered" | "failed";

export interface ShareAttempt {
attemptId: string;
sessionId: number;
taskId: string | null;
status: ShareStatus;
detail: string | null;
createdAtMs: number;
}

export interface ShareStore {
insert(attempt: ShareAttempt): Promise<void>;
update(
attemptId: string,
patch: Partial<Pick<ShareAttempt, "taskId" | "status" | "detail">>,
): Promise<void>;
get(attemptId: string): Promise<ShareAttempt | null>;
}

export type SpawnResult =
| { ok: true; taskId: string}
| { ok: false; error: string};

export type SpawnFn = (
message: string,
options: { expectsAction: string; allowParallel: boolean},
) => Promise<SpawnResult>;

export function buildChatShareMessage(
session: ShareSession,
attemptId: string,
options: { test?: boolean} = {},
): string {
const shape = interpretPracticeShape(session);
const observation = musicalObservation(session.pitchContour, session.mode);
const dateLabel = session.createdAt.toLocaleString("ja-JP", {
timeZone: "Asia/Tokyo",
month: "numeric",
day: "numeric",
hour: "numeric",
minute: "2-digit",
});
const summary = [
options.test
? "これは「練習相手」スペースからサイドチャットへの送信が届くかを確認するテストです。届いたら、テスト送信であることが分かる形で短く声をかけてください。"
: null,
`日時: ${dateLabel}`,
session.memo? `曲名: 「${session.memo}」`: `曲名: 入力なし`,
`楽器・形態: ${MODE_LABEL[session.mode]}`,
`練習の形: ${shape.label}（演奏時間 約${Math.round(session.durationSec)}秒、最長連続 約${Math.round(session.longestStretchSec)}秒）`,
observation? `音の流れ: ${observation}`: null,
session.tempoBpm
? `テンポの目安: BPM ${Math.round(session.tempoBpm)}（近似）`
: null,
`スペースで伝えた声かけ: ${session.heard}`,
`スペースで提案した次の一手: ${session.nextStep}`,
]
.filter(Boolean)
.join("\n");
const message = [
options.test
? "「練習相手」スペースから、サイドチャットへの送信経路のテストです。次の手順を必ずこの順序で実行してください。"
: "「練習相手」スペースで、ユーザーが「チャットで話す」ボタンを押し、練習の要約をサイドチャットで話したいと依頼しました。次の手順を必ずこの順序で実行してください。",
[
"手順（順序厳守）:",
`1. まず、チャットへ指示を送るツールを使い、サイドチャット chat_id: ${SIDE_CHAT_ID} の担当エージェントへ、下の「渡す内容」をそのまま渡して指示してください。指示文には「この要約をもとに、このサイドチャットでユーザーに短く声をかけて会話を始めてください。無言で作業を始めないでください」と明記すること。`,
"2. サイドチャットへの送信が実際に成功したあとでのみ、このスペースの confirmChatShare アクションを " +
`attemptId: "${attemptId}"、delivered: true、detail: "side" で呼び出してください。確認の呼び出しは到達の代わりにはなりません。送信前に delivered: true で確認しないでください。`,
"3. チャットへ指示を送るツールが使えない、または送信が失敗した場合は、confirmChatShare を delivered: false、detail: 失敗の理由（使えるツールがなかった場合はその旨）で呼び出し、あわせてあなたの最終回答に「渡す内容」と失敗の理由をそのまま書いてください。最終回答はメインエージェントへの受け渡しとして届くので、メインエージェントがサイドチャットへ転送できます。無言でタスクを終えないでください。",
"ユーザーはスペース画面でこの確認を待っています。確認の呼び出しなしにタスクを終えないでください。",
].join("\n"),
`渡す内容:\n${summary}`,
"話し方の注意（渡す内容に含めてください）: 要約をそのまま貼り直すのではなく、隣で聴いていた相手として会話を始める。曲名があればその名前で呼ぶ。「通しで弾けたね」のような確認はスペースで済んでいるので、チャットで繰り返さない。通して弾いただけでは練習にはなっていないので、提案した次の一手（引っかかった部分を取り出す、片手ずつ確かめる、テンポを落とす、など）の感触を聞く、どこが引っかかったか聞くなど、練習に変える話から始める。音名の羅列を感想にしない。数字はマイク音から端末が読み取った近似で、正確な採譜ではない。間違えた箇所は断定しない。点数や採点はしない。練習で区切って止まる・間が空くのは普通なので、そこを指摘しない。記録の編集や削除はしない。",
].join("\n\n");
return message;
}

export interface StartShareDeps {
store: ShareStore;
spawn: SpawnFn;
now: () => number;
random: () => string;
}

export interface StartShareResult {
ok: boolean;
attemptId: string | null;
error: string | null;
}

/**
* Record one attempt and start the background relay. A spawn
* failure is recorded on the attempt and reported, never swallowed;
* the caller can simply tap again, which starts a new attempt.
*/
export async function startChatShare(
deps: StartShareDeps,
session: ShareSession,
options: { test?: boolean} = {},
): Promise<StartShareResult> {
const attemptId = `share-${session.id}-${deps.now()}-${deps.random()}`;
await deps.store.insert({
attemptId,
sessionId: session.id,
taskId: null,
status: "pending",
detail: options.test? "test": null,
createdAtMs: deps.now(),
});
const message = buildChatShareMessage(session, attemptId, options);
let result: SpawnResult;
try {
result = await deps.spawn(message, {
expectsAction: "confirmChatShare",
// Every tap is a new attempt; never single-flight a re-send
// into an earlier attempt that may have died invisibly.
allowParallel: true,
});
} catch {
result = { ok: false, error: "spawnTask threw"};
}
if (!result.ok) {
await deps.store.update(attemptId, {
status: "failed",
detail: result.error,
});
return {
ok: false,
attemptId,
error: "チャットへ渡せなかった。もう一度送ってみて。",
};
}
await deps.store.update(attemptId, { taskId: result.taskId});
return { ok: true, attemptId, error: null};
}

/** Record the background agent's delivery confirmation. */
export async function confirmChatShare(
store: ShareStore,
attemptId: string,
delivered: boolean,
detail: string | null,
): Promise<boolean> {
const existing = await store.get(attemptId);
if (!existing) return false;
await store.update(attemptId, {
status: delivered? "delivered": "failed",
detail,
});
return true;
}

export type TaskLifecycle =
| "queued"
| "running"
| "completed"
| "failed"
| "not_found"
| null;

const PENDING_TIMEOUT_MS = 10 * 60 * 1000;
const NO_TASK_TIMEOUT_MS = 60 * 1000;

/**
* Resolve what the UI should show for one attempt. A pending
* attempt whose relay task ended, vanished, or never started
* without confirming is a failure the user can re-send from, not
* an eternal "sending".
*/
export function resolveShareStatus(
attempt: ShareAttempt | null,
taskStatus: TaskLifecycle,
nowMs: number,
): { status: ShareStatus | "unknown"; detail: string | null; persistFailed: boolean} {
if (!attempt) return { status: "unknown", detail: null, persistFailed: false};
if (attempt.status!== "pending") {
return { status: attempt.status, detail: attempt.detail, persistFailed: false};
}
const ageMs = nowMs - attempt.createdAtMs;
if (taskStatus === "failed") {
return { status: "failed", detail: "受け渡しの作業が失敗した", persistFailed: true};
}
if (taskStatus === "completed") {
return {
status: "failed",
detail: "受け渡しの確認が返ってこなかった",
persistFailed: true,
};
}
if (taskStatus === "not_found" && attempt.taskId) {
return {
status: "failed",
detail: "受け渡しの作業が見つからなかった",
persistFailed: true,
};
}
if (!attempt.taskId && ageMs > NO_TASK_TIMEOUT_MS) {
return {
status: "failed",
detail: "受け渡しを開始できなかった",
persistFailed: true,
};
}
if (ageMs > PENDING_TIMEOUT_MS) {
return {
status: "failed",
detail: "受け渡しの確認が時間内に返ってこなかった",
persistFailed: true,
};
}
return { status: "pending", detail: attempt.detail, persistFailed: false};
}
