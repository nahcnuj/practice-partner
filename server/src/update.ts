// Auto-update: noticing a newer release of this Space and
// getting it installed.
//
// A Space cannot rewrite its own source; only Muse can, through
// the artifact edit flow. So "auto-update" here is three parts:
// (1) this Space periodically fetches version.json from the
// distribution repository and compares it with APP_VERSION
// (version.ts) — on open, throttled, and once a day from a
// scheduled action even when the Space is never opened;
// (2) when a newer version exists, the user is told in the Space
// (banner) and once in the side chat; with auto-update on
// (the default) the update is requested without waiting for a
// tap; (3) the request reaches the side chat through the same
// relay that 「チャットで話す」 uses (chat-share.ts: the detached
// background agent has no chat-instruction tool, so it creates a
// one-off cron job whose delivery target is the side chat), and
// the Muse in that chat performs the update following the
// repository README's 「更新」 procedure — preserving practice
// records, the SIDE_CHAT_ID, and the timezone, and refusing to
// clobber local changes that are not in the repository yet.
//
// The pure logic lives here and is pinned by tests/update.test.ts
// with fetch/spawn replaced by doubles; actions.ts wires it to
// the database, fetch, and ctx.agent.spawnTask.

import { SIDE_CHAT_ID, TIME_ZONE, type SpawnFn } from "./chat-share";
import { APP_VERSION, UPDATE_REPO_URL } from "./version";

/** Parse "1.2.3" (an optional leading v is tolerated). */
export function parseVersion(text: string): [number, number, number] | null {
  const match = /^v?(\d+)\.(\d+)\.(\d+)$/.exec(text.trim());
  if (!match) return null;
  return [Number(match[1]), Number(match[2]), Number(match[3])];
}

/** Negative when a < b, 0 when equal, positive when a > b. */
export function compareVersions(a: string, b: string): number | null {
  const pa = parseVersion(a);
  const pb = parseVersion(b);
  if (!pa || !pb) return null;
  for (let i = 0; i < 3; i++) {
    const diff = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (diff !== 0) return diff;
  }
  return 0;
}

export function isNewerVersion(candidate: string, current: string): boolean {
  const cmp = compareVersions(candidate, current);
  return cmp != null && cmp > 0;
}

export interface UpdateManifest {
  version: string;
  notes: string | null;
}

/**
 * Read the fetched version.json. Anything malformed is "no
 * manifest", never a guessed version: a broken announcement must
 * not trigger an update (or a downgrade).
 */
export function parseManifest(text: string): UpdateManifest | null {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    return null;
  }
  if (typeof data !== "object" || data === null) return null;
  const record = data as Record<string, unknown>;
  const version = record.version;
  if (typeof version !== "string" || !parseVersion(version)) return null;
  const notes =
    typeof record.notes === "string" && record.notes.trim()
      ? record.notes.trim().slice(0, 300)
      : null;
  return { version: version.trim().replace(/^v/, ""), notes };
}

export type UpdateDecision =
  /** Nothing newer (or nothing readable) — stay quiet. */
  | "none"
  /** Newer exists; the banner shows it, nothing is sent. */
  | "available"
  /** Newer exists and the side chat has not been told yet. */
  | "notify"
  /** Newer exists, auto-update is on, start it now. */
  | "auto-request";

export interface UpdateDecisionInput {
  currentVersion: string;
  latestVersion: string | null;
  autoUpdate: boolean;
  /** The version the side chat was already told about, if any. */
  notifiedVersion: string | null;
  /** A request for this version is already pending or delivered. */
  hasActiveRequest: boolean;
}

export function decideUpdate(input: UpdateDecisionInput): UpdateDecision {
  if (!input.latestVersion) return "none";
  if (!isNewerVersion(input.latestVersion, input.currentVersion)) return "none";
  if (input.hasActiveRequest) return "available";
  if (input.autoUpdate) return "auto-request";
  if (input.notifiedVersion !== input.latestVersion) return "notify";
  return "available";
}

// --- The request that reaches the side chat --------------------

export interface UpdateRequestAttempt {
  attemptId: string;
  fromVersion: string;
  toVersion: string;
  taskId: string | null;
  status: "pending" | "delivered" | "failed";
  detail: string | null;
  createdAtMs: number;
}

export interface UpdateRequestStore {
  insert(attempt: UpdateRequestAttempt): Promise<void>;
  update(
    attemptId: string,
    patch: Partial<Pick<UpdateRequestAttempt, "taskId" | "status" | "detail">>,
  ): Promise<void>;
  get(attemptId: string): Promise<UpdateRequestAttempt | null>;
  /** The newest attempt for one target version, if any. */
  latestForVersion(toVersion: string): Promise<UpdateRequestAttempt | null>;
}

/**
 * The relay instructions shared by the update request and the
 * new-version notice: deliver to the side chat, then confirm.
 * The delivery path is the one verified for chat-share
 * (chat instruction if available, else a one-off cron job
 * addressed to the side chat).
 */
function relayInstructions(attemptId: string, body: string): string {
  return [
    "あなたの仕事は、下の内容をサイドチャットへ実際に届けることです。手順: (1) chatへ指示を送るツールがあれば、chat_id: " +
      SIDE_CHAT_ID +
      " へ下の「渡す内容」を渡し、そのサイドチャットで実行するよう指示してください。(2) そのツールがなければ（過去の試行ではchatは一覧・閲覧のみでした）、cron.add で即時実行の1回限りジョブを作ってください: id は \"practice-update-\" + \"" +
      attemptId +
      "\"、mode: \"task\"、enabled: true、predicted_connector_permissions: []、schedule: {kind: \"runonce\", at: 現在時刻の1分前（YYYY-MM-DDTHH:MM、過去時刻は即時実行されます）, timezone: \"" + TIME_ZONE + "\", timing: \"exact\"}、delivery: [{chat_id: \"" +
      SIDE_CHAT_ID +
      "\"}]、body には「渡す内容」をそのまま含めてください。ジョブの実行結果がこのサイドチャットへ配送されます。(3) どちらかで送れたら、このスペースの confirmUpdateRequest アクションを attemptId: \"" +
      attemptId +
      "\"、delivered: true、detail: 使った経路（chat-instruction か cron-delivery）で呼び出してください。送れなければ delivered: false、detail: 失敗の理由で呼び出してください。最終回答だけでは届きません。必ず上記のどちらかを実行してください。アップデート作業そのものはあなたではなく、サイドチャットのClaudeが行います。",
    `渡す内容:\n${body}`,
  ].join("\n\n");
}

export function buildUpdateRequestMessage(
  attempt: { attemptId: string; fromVersion: string; toVersion: string },
  notes: string | null,
  options: { automatic?: boolean } = {},
): string {
  const body = [
    options.automatic
      ? `「練習相手」スペースの自動アップデートです。新しいバージョン v${attempt.toVersion} が公開されていたので、自動アップデート設定に従って更新をお願いします（現在は v${attempt.fromVersion}）。`
      : `「練習相手」スペースで、ユーザーがアップデートボタンを押しました。v${attempt.fromVersion} から v${attempt.toVersion} へ更新をお願いします。`,
    notes ? `変更内容: ${notes}` : null,
    `手順は配布リポジトリ ${UPDATE_REPO_URL} の README「更新」に従ってください。要点: (1) 更新前に現在の SIDE_CHAT_ID（${SIDE_CHAT_ID}）とタイムゾーン、練習記録の件数を控える。(2) リポジトリの最新を取得し、既存スペースへの編集として取り込む。スペースを削除・作り直さない。練習記録・録音のデータベースは消さず、マイグレーションは追加分だけ適用する。(3) server/src/chat-share.ts の SIDE_CHAT_ID とタイムゾーンは現在の値を維持する（配布元の値で上書きしない）。(4) スペース側にリポジトリへ未反映の変更がある場合は、それを消さないこと。取り込む前に差分を確認し、未反映の変更を上書きしそうなら更新を止めてユーザーに知らせる。(5) 更新後、スペースが開けること・記録の件数が減っていないこと・バージョン表示が v${attempt.toVersion} になっていることを確認し、このチャットでユーザーに短く知らせる。`,
    "ユーザーが練習中かもしれないので、更新の作業で練習を止めさせないでください。確認が要る判断（未反映の変更の扱いなど）だけ聞いてください。",
  ]
    .filter(Boolean)
    .join("\n\n");
  return [
    "「練習相手」スペースからのアップデート依頼です。",
    relayInstructions(attempt.attemptId, body),
  ].join("\n\n");
}

export function buildUpdateNoticeMessage(
  attempt: { attemptId: string; fromVersion: string; toVersion: string },
  notes: string | null,
): string {
  const body = [
    `「練習相手」スペースの新しいバージョン v${attempt.toVersion} が公開されています（現在は v${attempt.fromVersion}）。自動アップデートはオフになっているので、まだ更新していません。`,
    notes ? `変更内容: ${notes}` : null,
    "このチャットでユーザーに短く知らせてください。更新はスペース内の「アップデートする」ボタンから頼めますし、ここで頼まれても構いません（その場合は配布リポジトリのREADME「更新」の手順で、記録・SIDE_CHAT_ID・タイムゾーンを保って更新してください）。勝手に更新を始めないでください。",
  ]
    .filter(Boolean)
    .join("\n\n");
  return [
    "「練習相手」スペースからの新しいバージョンのお知らせです。",
    relayInstructions(attempt.attemptId, body),
  ].join("\n\n");
}

export interface StartUpdateDeps {
  store: UpdateRequestStore;
  spawn: SpawnFn;
  now: () => number;
  random: () => string;
}

export interface StartUpdateResult {
  ok: boolean;
  attemptId: string | null;
  error: string | null;
  /** True when an existing active request was reused instead. */
  reused: boolean;
}

/**
 * Record one update request (or notice) and start the relay.
 * Unlike a chat share, a second request for the same version is
 * not a fresh attempt: while one is pending or already
 * delivered, asking again reuses it, so the daily check, the
 * banner button, and auto-update cannot stack duplicate updates.
 * A failed attempt may be retried as a new attempt.
 */
export async function startUpdateRequest(
  deps: StartUpdateDeps,
  input: {
    toVersion: string;
    notes: string | null;
    kind: "update" | "notice";
    automatic?: boolean;
  },
): Promise<StartUpdateResult> {
  const existing = await deps.store.latestForVersion(input.toVersion);
  // A delivered notice is not an update request: tapping the
  // banner after being told must still send the real request.
  const existingIsNotice = existing != null && isNoticeAttempt(existing);
  if (
    existing &&
    existing.status !== "failed" &&
    !(input.kind === "update" && existingIsNotice)
  ) {
    return { ok: true, attemptId: existing.attemptId, error: null, reused: true };
  }
  const attempt: UpdateRequestAttempt = {
    attemptId: `update-${input.toVersion}-${deps.now()}-${deps.random()}`,
    fromVersion: APP_VERSION,
    toVersion: input.toVersion,
    taskId: null,
    status: "pending",
    detail: input.kind === "notice" ? "notice" : input.automatic ? "auto" : "manual",
    createdAtMs: deps.now(),
  };
  await deps.store.insert(attempt);
  const message =
    input.kind === "notice"
      ? buildUpdateNoticeMessage(attempt, input.notes)
      : buildUpdateRequestMessage(attempt, input.notes, {
          automatic: input.automatic,
        });
  let result;
  try {
    result = await deps.spawn(message, { allowParallel: true });
  } catch {
    result = { ok: false as const, error: "spawnTask threw" };
  }
  if (!result.ok) {
    await deps.store.update(attempt.attemptId, {
      status: "failed",
      detail: result.error,
    });
    return {
      ok: false,
      attemptId: attempt.attemptId,
      error: "アップデートを頼めなかった。もう一度試してみて。",
      reused: false,
    };
  }
  await deps.store.update(attempt.attemptId, { taskId: result.taskId });
  return { ok: true, attemptId: attempt.attemptId, error: null, reused: false };
}

/** Record the delivery confirmation (from the forwarding agent). */
export async function confirmUpdateRequest(
  store: UpdateRequestStore,
  attemptId: string,
  delivered: boolean,
  detail: string | null,
): Promise<boolean> {
  const existing = await store.get(attemptId);
  if (!existing) return false;
  // Keep the kind marker in detail ("notice", "auto", "manual")
  // alongside the delivery route: later checks tell a delivered
  // notice apart from a delivered update request by it.
  const kind = existing.detail?.split(":")[0] ?? null;
  await store.update(attemptId, {
    status: delivered ? "delivered" : "failed",
    detail: kind ? (detail ? `${kind}:${detail}` : kind) : detail,
  });
  return true;
}

/** Whether an attempt was a new-version notice, not a request. */
export function isNoticeAttempt(attempt: UpdateRequestAttempt): boolean {
  return attempt.detail === "notice" || (attempt.detail?.startsWith("notice:") ?? false);
}
