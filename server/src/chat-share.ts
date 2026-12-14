// "チャットで話す" handoff: handing one saved practice session to
// Muse in the side chat so the user can talk it over there.
//
// Why this module exists (2026-12-13): the handoff kept not
// arriving and there were no tests around it. Diagnosis from the
// recorded attempts: every attempt failed because the detached
// background agent started by ctx.agent.spawnTask has no
// chat-instruction tool (chat list/read only), so it cannot send
// to the side chat itself — and when the message told it to
// confirm delivery, it confirmed failure itself, closing the
// attempt before anyone could forward the summary.
//
// The relay agent's final answer alone does not reach the chat
// either (verified 2026-12-13: attempt stayed pending, nothing
// arrived). The working path: the relay agent instructs the
// side chat directly if it has that tool, otherwise it creates
// a one-off immediate cron job whose delivery target is the
// side chat, so the job's result is delivered there; then it
// confirms through confirmChatShare. Verified end to end
// 2026-12-13: a 【テスト送信】 test arrived in the side chat
// and the attempt resolved to delivered (cron-delivery).
//
// Rules pinned by tests/chat-share.test.ts with the external send
// replaced by a test double:
// - Every tap is a fresh attempt with its own id; a re-send is
// never single-flighted into an earlier attempt.
// - The message names the destination chat and orders the main
// agent to forward first and confirm only after forwarding.
// - A spawn failure is recorded on the attempt and reported.
// - A pending attempt whose task failed or vanished resolves to
// failed so the UI offers a re-send; a completed relay task
// stays pending while the main agent forwards, until the
// confirmation or the overall timeout.
// - A test send is labelled as one in the message itself, so if
// it arrives in the chat it is recognisable as a test.
//
// The summary follows the same reading order as the coaching
// words (see coaching.ts): title, practice shape, next practice
// step — not a list of note names. The 「通しで弾けたね」
// confirmation is the Space's job and is not repeated in chat;
// the chat starts from turning the run into practice.

import {
MODE_LABEL,
interpretPracticeShape,
musicalObservation,
type PracticeMode,
} from "./coaching";

export const SIDE_CHAT_ID = "da400e8e-afa4-4688-bc92-59674435ab3b";

// The player's timezone, used for the summary date and the
// relay cron schedule. Installers replace this one value (and
// SIDE_CHAT_ID above) with their own; see README step 3.
export const TIME_ZONE = "Asia/Tokyo";

export interface ShareSession {
id: number;
mode: PracticeMode;
memo: string | null;
durationSec: number;
longestStretchSec: number;
tempoBpm: number | null;
pitchContour: string | null;
/** Measure landmarks in words (measures.ts), when counted. */
measureSummary?: string | null;
/** Stored meter columns, when the session was counted in one. */
meterBeatsPerBar?: number | null;
meterBeatUnit?: number | null;
meterCorrected?: boolean | null;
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
options: { allowParallel: boolean},
) => Promise<SpawnResult>;

export function buildChatShareMessage(
session: ShareSession,
attemptId: string,
options: { test?: boolean} = {},
): string {
const shape = interpretPracticeShape(session);
const observation = musicalObservation(session.pitchContour, session.mode);
const dateLabel = session.createdAt.toLocaleString("ja-JP", {
timeZone: TIME_ZONE,
month: "numeric",
day: "numeric",
hour: "numeric",
minute: "2-digit",
});
const summary = [
options.test
? "【テスト送信】これは「練習相手」スペースからサイドチャットへの送信が届くかを確認するテストです。届いたら、テスト送信であることが分かる形で短く声をかけてください。"
: null,
`日時: ${dateLabel}`,
session.memo? `曲名: 「${session.memo}」`: `曲名: 入力なし`,
`楽器・形態: ${MODE_LABEL[session.mode]}`,
`練習の形: ${shape.label}（演奏時間 約${Math.round(session.durationSec)}秒、最長連続 約${Math.round(session.longestStretchSec)}秒）`,
observation? `音の流れ: ${observation}`: null,
session.meterBeatsPerBar != null
? `拍子: ${session.meterBeatUnit === 2 && session.meterBeatsPerBar === 4 ? "2/2" : `${session.meterBeatsPerBar}/${session.meterBeatUnit ?? 4}`}拍子${session.meterCorrected ? "（ユーザーが教えてくれた拍子で補正済み。この拍子で小節を数えること）" : "（推定）"}`
: null,
session.measureSummary? `記譜の小節: ${session.measureSummary}`: null,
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
? "「練習相手」スペースから、サイドチャットへの送信経路のテストです。"
: "「練習相手」スペースで、ユーザーが「チャットで話す」ボタンを押し、練習の要約をサイドチャットで話したいと依頼しました。",
"あなたの仕事は、この要約をサイドチャットへ実際に届けることです。手順: (1) chatへ指示を送るツールがあれば、chat_id: " + SIDE_CHAT_ID + " へ下の「渡す内容」を渡し、このサイドチャットでユーザーに短く声をかけて会話を始めるよう指示してください。(2) そのツールがなければ（過去の試行ではchatは一覧・閲覧のみでした）、cron.add で即時実行の1回限りジョブを作ってください: id は \"practice-chat-share-\" + attemptId、mode: \"task\", enabled: true、predicted_connector_permissions: []、schedule: {kind: \"runonce\", at: 現在時刻の1分前（YYYY-MM-DDTHH:MM、過去時刻は即時実行されます）, timezone: \"" + TIME_ZONE + "\", timing: \"exact\"}、delivery: [{chat_id: \"" + SIDE_CHAT_ID + "\"}]、body には「下の内容をもとに、このチャットでユーザーに短く声をかけて会話を始めてください。無言で作業を始めないでください」と「渡す内容」と「話し方の注意」をそのまま含めてください。ジョブの実行結果がこのサイドチャットへ配送されます。(3) どちらかで送れたら、このスペースの confirmChatShare アクションを attemptId: \"" + attemptId + "\"、delivered: true、detail: 使った経路（chat-instruction か cron-delivery）で呼び出してください。送れなければ delivered: false、detail: 失敗の理由で呼び出してください。最終回答だけでは届きません。必ず上記のどちらかを実行してください。",
`渡す内容:\n${summary}`,
"話し方の注意（渡す内容に含めてください）: 要約をそのまま貼り直すのではなく、隣で聴いていた相手として会話を始める。曲名があればその名前で呼ぶ。「通しで弾けたね」のような確認はスペースで済んでいるので、チャットで繰り返さない。通して弾いただけでは練習にはなっていないので、提案した次の一手（引っかかった部分を取り出す、片手ずつ確かめる、テンポを落とす、など）の感触を聞く、どこが引っかかったか聞くなど、練習に変える話から始める。場所に触れるなら記譜の小節番号で言う（例:「第38小節あたり」）。「後半で高いほうへ上がっていくところ」のような番号のない場所の言い方だけで済ませず、小節番号の材料がない場所は推測して番号を作らない。音名の羅列を感想にしない。数字はマイク音から端末が読み取った近似で、正確な採譜ではない。間違えた箇所は断定しない。点数や採点はしない。練習で区切って止まる・間が空くのは普通なので、そこを指摘しない。記録の編集や削除はしない。",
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
* failure is recorded on the attempt and reported, never
* swallowed; the caller can simply tap again, which starts a
* new attempt.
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
// No expectsAction: delivery runs through the relay agent's
// final answer reaching the main agent as a handoff; a
// return contract would swallow that. Every tap is a new
// attempt; never single-flight a re-send into an earlier
// attempt that may have died invisibly.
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

/** Record the delivery confirmation (from the forwarding agent). */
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
* attempt whose relay task failed or vanished is a failure the
* user can re-send from. A completed relay task is not a
* failure: its final answer is on its way to the main agent,
* which forwards and confirms, so it stays pending until the
* confirmation or the overall timeout.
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
if (taskStatus === "completed" && ageMs <= PENDING_TIMEOUT_MS) {
return { status: "pending", detail: attempt.detail, persistFailed: false};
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
