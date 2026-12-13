// Actions for 練習相手 (one-tap practice companion).
//
// The client listens through the microphone and translates the performance
// into a small feature summary on-device (duration, note onsets, pauses,
// low/high register balance, pulse). No audio ever reaches the server.
// `finishSession` turns that summary into warm coaching words with
// ctx.inference and, for real microphone sessions, stores the summary and
// the words so the next visit can pick up from the previous "next step".

import { defineAction, z, type ActionsModule, type Ctx } from "@hatch/space-sdk";
import { desc, eq } from "drizzle-orm";
import * as schema from "./schema";

const modeSchema = z.enum(["piano", "band", "voice", "other"]);

const featuresSchema = z.object({
  durationSec: z.number().min(0).max(60 * 60 * 3),
  onsetCount: z.number().int().min(0).max(100000),
  pauseCount: z.number().int().min(0).max(10000),
  longestPauseSec: z.number().min(0).max(60 * 60),
  longestStretchSec: z.number().min(0).max(60 * 60 * 3),
  lowRatio: z.number().min(0).max(1),
  highRatio: z.number().min(0).max(1),
  tempoBpm: z.number().min(20).max(400).nullable(),
  intervalCv: z.number().min(0).max(5).nullable(),
  dynamicsCv: z.number().min(0).max(5).nullable(),
  firstSoundDelaySec: z.number().min(0).max(60 * 60),
  pitchContour: z.string().trim().max(600).nullable().default(null),
  // Per-note estimates for the feedback staff overlay; not stored.
  notes: z
    .array(
      z.object({
        midi: z.number().min(0).max(127),
        start: z.number().min(0).max(60 * 60 * 3),
        dur: z.number().min(0).max(60),
      }),
    )
    .max(200)
    .default([]),
  meter: z
    .object({
      beatsPerBar: z.number().int().min(2).max(12),
      confidence: z.number().min(0).max(1),
      phase: z.number().int().min(0).max(11).default(0),
    })
    .nullable()
    .default(null),
});

type Features = z.infer<typeof featuresSchema>;
type Mode = z.infer<typeof modeSchema>;

const feedbackSchema = z.object({
  heard: z.string().min(1).max(600),
  nextStep: z.string().min(1).max(400),
  closing: z.string().min(1).max(200),
});

type Feedback = z.infer<typeof feedbackSchema>;

const sessionShape = z.object({
  id: z.number(),
  mode: modeSchema,
  memo: z.string().nullable(),
  durationSec: z.number(),
  onsetCount: z.number(),
  pauseCount: z.number(),
  longestPauseSec: z.number(),
  longestStretchSec: z.number(),
  lowRatio: z.number(),
  highRatio: z.number(),
  tempoBpm: z.number().nullable(),
  pitchContour: z.string().nullable(),
  heard: z.string(),
  nextStep: z.string(),
  closing: z.string(),
  createdAt: z.string(),
});

function toSession(row: typeof schema.sessions.$inferSelect) {
  return {
    id: row.id,
    mode: row.mode,
    memo: row.memo,
    durationSec: row.durationSec,
    onsetCount: row.onsetCount,
    pauseCount: row.pauseCount,
    longestPauseSec: row.longestPauseSec,
    longestStretchSec: row.longestStretchSec,
    lowRatio: row.lowRatio,
    highRatio: row.highRatio,
    tempoBpm: row.tempoBpm,
    pitchContour: row.pitchContour,
    heard: row.heard,
    nextStep: row.nextStep,
    closing: row.closing,
    createdAt: row.createdAt.toISOString(),
  };
}

const MODE_LABEL: Record<Mode, string> = {
  piano: "ピアノ",
  band: "軽音楽（バンド）",
  voice: "声・発声",
  other: "楽器の練習",
};

function describeFeatures(mode: Mode, memo: string | null, f: Features): string {
  const lines = [
    `楽器・形態: ${MODE_LABEL[mode]}`,
    memo ? `曲名・メモ: ${memo}` : null,
    // The pitch contour is the center of the verbalization: which notes,
    // in what order, moving how. Register ratios and counts are only
    // background and are deliberately not described.
    f.pitchContour
      ? `音程の流れ（中心の材料）: ${f.pitchContour}`
      : `音程の流れ: はっきり読み取れなかった`,
    `演奏時間: 約${Math.round(f.durationSec)}秒`,
    // Pause counts are deliberately not described: stopping to check or
    // think is ordinary practice, and surfacing the gaps made every
    // segment's words fixate on them.
    `一番長く続いた流れ: 約${Math.round(f.longestStretchSec)}秒`,
    f.tempoBpm
      ? `音の間隔から見たテンポの目安: およそ BPM ${Math.round(f.tempoBpm)}（細かい音符を含む可能性があり、あくまで目安）`
      : null,
    // A weak reading leans on the ordinary grouping (an even
    // sequence heard in four); pass it on as that kind of musical
    // common sense, not as a finding, so the words can group the
    // playing the way a listener would without asserting a meter.
    f.meter
      ? f.meter.confidence >= 0.6
        ? `拍子の推定: ${f.meter.beatsPerBar}/4 拍子あたり（アクセントからの推定で、断定はしないこと）`
        : `拍子の捉え方: アクセントの手がかりは弱く、よくある${f.meter.beatsPerBar}/4として区切って捉えた目安（確信度は低め）。拍子を断定せず、触れるなら「${f.meter.beatsPerBar}つずつのまとまり」のように軽く触れる程度にすること`
      : null,
    f.intervalCv != null
      ? `音の間隔のばらつき: ${f.intervalCv < 0.25 ? "小さい（安定している）" : f.intervalCv < 0.5 ? "中くらい" : "大きい（揺れがある）"}`
      : null,
    f.dynamicsCv != null
      ? `音量の変化: ${f.dynamicsCv < 0.35 ? "控えめで均一" : f.dynamicsCv < 0.7 ? "ほどよくある" : "大きく動いている"}`
      : null,
  ];
  return lines.filter(Boolean).join("\n");
}

// Deterministic fallback so the companion always answers, even if the
// model call fails. Grounded only in the measured summary. `midPractice`
// words are spoken while the player keeps playing, so they never close
// the session.
function fallbackFeedback(mode: Mode, f: Features, midPractice = false): Feedback {
  const mins = f.durationSec >= 90 ? `約${Math.round(f.durationSec / 60)}分` : `約${Math.round(f.durationSec)}秒`;
  const heardParts: string[] = [
    f.pitchContour
      ? `${mins}、聴かせてくれてありがとう。${f.pitchContour}、という流れだったよ。`
      : `${mins}、聴かせてくれてありがとう。流れができていたよ。`,
  ];
  if (f.longestStretchSec >= 20) {
    heardParts.push(`約${Math.round(f.longestStretchSec)}秒続いた流れは、いい集中だったと思う。`);
  }

  let nextStep: string;
  if (mode === "voice" && f.longestStretchSec >= 8) {
    nextStep = "次は同じ音を母音を変えて（あ・え・い・お・う）一度ずつ伸ばしてみようか。息を細く長く、喉は楽なまま。";
  } else if (mode === "voice") {
    nextStep = "次は楽な高さの音を一つ選んで、息を細く長く伸ばしてみようか。無理に高くしなくて大丈夫。";
  } else if (f.lowRatio < 0.12 && mode === "piano") {
    nextStep = "次は左手だけを一度通して、低音の入る場所を確認してみよう。そのあと両手で、左手の音を少しだけ意識して弾くとバランスが変わるはず。";
  } else if (f.intervalCv != null && f.intervalCv >= 0.5) {
    nextStep = "次はテンポを落として、拍を声に出しながら（1・2・3・4）短い範囲だけ繰り返してみよう。安定したら少しずつ戻して。";
  } else if (midPractice && f.longestStretchSec >= 15) {
    nextStep = "この流れのまま、もう一度同じところを通してみようか。そのままの調子で大丈夫、聴いてるよ。";
  } else {
    nextStep = "次は今の流れのまま、もう一度だけ通してみよう。2回目で楽になるところと、まだ引っかかるところの違いを感じてみて。";
  }

  return {
    heard: heardParts.join(""),
    nextStep,
    closing: midPractice
      ? "そのまま続けて大丈夫。聴き続けてるよ。"
      : "今日はここまででも十分。気が向いたら、もう一回だけ聴かせて。",
  };
}

async function coach(
  ctx: Ctx,
  mode: Mode,
  memo: string | null,
  f: Features,
  previous: { nextStep: string; durationSec: number } | null,
  midPractice = false,
): Promise<Feedback> {
  const previousNote = previous
    ? previous.durationSec > 0
      ? `\n\n前回の練習: 約${Math.round(previous.durationSec)}秒。前回提案した次の一手は「${previous.nextStep}」だった。変化があれば自然に触れてよいが、無理に比べなくてよい。`
      : `\n\n直前の区切りで提案した次の一手は「${previous.nextStep}」だった。同じ提案を繰り返さず、変化があれば自然に触れてよい。`
    : "";
  const voiceNote =
    mode === "voice"
      ? `\n\nこれは声・発声の練習です。右手・左手や楽器の話はしないこと。次の一手は発声向けに（息を細く長く伸ばす、母音を変えて同じ音を出す、楽な音域から少しずつ移る、など）。音程の正確さは判定せず、喉に負担のかかる提案（無理に高い・大きい声など）はしないこと。`
      : "";
  const midNote = midPractice
    ? `\n\nこれは練習の途中で、演奏を止めずに届ける声かけです。相手はこの言葉を読みながら弾き続けているかもしれないので、短く、邪魔にならないように。練習の終わりのような言い方はしないこと。流れがよければ、次の一手は「そのままもう一度通してみようか」のような続ける提案でよい。`
    : "";
  const prompt = `あなたは音楽練習に付き合う、隣で聴いている練習相手です。演奏そのものではなく、端末が音から読み取った要約だけが渡されます。

${describeFeatures(mode, memo, f)}${previousNote}${voiceNote}${midNote}

この要約をもとに、演奏を聴いたうえでの声かけを日本語で作ってください。
- 点数・採点・順位は付けない。正確さの判定もしない。速さのことは「脈拍」ではなく「テンポ」と言う。
- 練習では、区切って止まることや間が空くことは普通です（確認したり考えたりするため）。間や停止を指摘したり、問題として扱ったりしないこと。「間が空いた」「止まった」「つまずき」のような言い方はしない。次の一手も、間をなくすことを前提にしない。
- 声かけの中心は音程の流れです。どの音をどういう順序・動きで鳴らしたか（同じ高さの繰り返し、少しずつ上がる／下がる、伸ばしながら動く、など）を聴いたうえで言葉にすること。音名は端末の推定による近似なので「ソ4あたり」のように幅を持たせ、正確な採譜としては断定しない。間違えた箇所や楽譜との一致も断定しない。音程の流れに「ド3＋ミ4」のような＋表記や右手・左手の並びが含まれる場合は、同時に鳴った和音・両手の重なりとして扱い、和音の構成音を順番に弾いた旋律のように語らないこと。右手と左手の両方が聴こえたら、両方に自然に触れ、次の一手は必要に応じて片手ずつの確認や両手の合わせ方に結びつけてよい。ただし音の振り分けは高さによる推定なので、どちらの手がどうだったかは断定しない。
- heard: 聴いた感じを${midPractice ? "1〜2" : "2〜3"}文で。音程の流れ（同じ音の繰り返しか、上がっていったか、など）に必ず自然に触れる。具体的な数字は1つまで。励ましは大げさにせず、実際に聴こえた流れに触れる。
- nextStep: 次にやることを1つだけ、音程の流れを踏まえて具体的に（同じ高さが続いたなら隣の音へ移ってみる、上がっていく流れならその先を伸ばす、短い範囲を繰り返す、片手ずつ、テンポを落とす、など）。1〜2文。「次は〜してみようか」のような誘う言い方で。
- closing: ${midPractice ? "弾き続けながら受け取れる、短い相づち一言。「聴いてるよ」のような安心感があってよい。" : "練習を続ける気が起きにくい人にも届く、短い一言。5分で終えてもいい、という軽さがあってよい。"}
- 言葉遣いは親しい相手への自然な日本語。敬語に寄せすぎない。`;

  try {
    return await ctx.inference.complete(prompt, {
      schema: feedbackSchema,
      timeout_secs: 60,
    });
  } catch {
    return fallbackFeedback(mode, f, midPractice);
  }
}

export const Actions = {
  listSessions: defineAction({
    description: "Lists past practice sessions with their coaching words, newest first, plus totals.",
    request: z.object({
      limit: z.number().int().positive().max(100).default(30),
    }),
    response: z.object({
      sessions: z.array(sessionShape),
      totalSessions: z.number(),
      totalMinutes: z.number(),
      // Every distinct song/memo ever practiced, most recent first, so
      // the start form can offer them as choices that pile up over time.
      songs: z.array(
        z.object({
          memo: z.string(),
          mode: modeSchema,
          count: z.number(),
          lastAt: z.string(),
        }),
      ),
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const rows = await db
        .select()
        .from(schema.sessions)
        .orderBy(desc(schema.sessions.id))
        .limit(args.limit);
      const all = await db
        .select()
        .from(schema.sessions)
        .orderBy(desc(schema.sessions.id));
      const songs: { memo: string; mode: Mode; count: number; lastAt: string }[] = [];
      for (const row of all) {
        const memo = row.memo?.trim();
        if (!memo) continue;
        const existing = songs.find((song) => song.memo === memo);
        if (existing) {
          existing.count += 1;
        } else {
          songs.push({
            memo,
            mode: row.mode,
            count: 1,
            lastAt: row.createdAt.toISOString(),
          });
        }
      }
      return {
        sessions: rows.map(toSession),
        totalSessions: all.length,
        totalMinutes: Math.round(all.reduce((sum, r) => sum + r.durationSec, 0) / 60),
        songs,
      };
    },
  }),

  verbalizeSegment: defineAction({
    description:
      "Turns one mid-practice segment summary into brief coaching words while listening continues; nothing is stored.",
    request: z.object({
      mode: modeSchema,
      memo: z.string().trim().max(120).nullable().default(null),
      features: featuresSchema,
      segmentIndex: z.number().int().min(1).max(1000),
      previousNextStep: z.string().trim().max(400).nullable().default(null),
    }),
    response: z.object({
      feedback: feedbackSchema,
    }),
    async handler(ctx, args) {
      const memo = args.memo?.trim() ? args.memo.trim() : null;
      const previous = args.previousNextStep
        ? { nextStep: args.previousNextStep, durationSec: 0 }
        : null;
      const feedback = await coach(ctx, args.mode, memo, args.features, previous, true);
      return { feedback };
    },
  }),

  finishSession: defineAction({
    description:
      "Turns an on-device performance summary into coaching words and stores the session (demo summaries are not stored).",
    request: z.object({
      source: z.enum(["mic", "demo"]),
      mode: modeSchema,
      memo: z.string().trim().max(120).nullable().default(null),
      features: featuresSchema,
    }),
    response: z.object({
      feedback: feedbackSchema,
      saved: z.boolean(),
      session: sessionShape.nullable(),
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const memo = args.memo?.trim() ? args.memo.trim() : null;

      const [latest] = await db
        .select()
        .from(schema.sessions)
        .orderBy(desc(schema.sessions.id))
        .limit(1);
      const previous = latest
        ? { nextStep: latest.nextStep, durationSec: latest.durationSec }
        : null;

      const feedback = await coach(ctx, args.mode, memo, args.features, previous);

      if (args.source === "demo") {
        return { feedback, saved: false, session: null };
      }

      const f = args.features;
      const [inserted] = await db
        .insert(schema.sessions)
        .values({
          mode: args.mode,
          memo,
          durationSec: f.durationSec,
          onsetCount: f.onsetCount,
          pauseCount: f.pauseCount,
          longestPauseSec: f.longestPauseSec,
          longestStretchSec: f.longestStretchSec,
          lowRatio: f.lowRatio,
          highRatio: f.highRatio,
          tempoBpm: f.tempoBpm,
          pitchContour: f.pitchContour,
          intervalCv: f.intervalCv,
          heard: feedback.heard,
          nextStep: feedback.nextStep,
          closing: feedback.closing,
        })
        .returning();
      ctx.invalidateQueries();
      return { feedback, saved: true, session: inserted ? toSession(inserted) : null };
    },
  }),

  // Manual, one-shot handoff: the user taps "チャットで話す" after a
  // session (or on a past record) and Muse picks the summary up in chat.
  // Never fired automatically per segment — the conversation should not
  // fill up while the user is playing.
  //
  // spawnTask starts a detached background agent whose own reply is NOT
  // shown to the user, and it has no chat-destination option. The first
  // version only asked that agent, in passing, to speak in the side chat;
  // nothing arrived and the UI still claimed success. So now the message
  // spells out the exact steps (instruct the side chat's agent through
  // the chat-instruction tool), every tap is a fresh attempt with its own
  // id (no dedupe key that could swallow a re-send), and the agent must
  // confirm delivery back through confirmChatShare. The UI polls the
  // attempt and shows sending / delivered / failed with a re-send button.
  shareSessionToChat: defineAction({
    description:
      "Hands one saved practice session's verbalized summary to Muse in chat so the user can talk it over there; only runs when the user asks. Returns an attempt id whose delivery can be polled.",
    request: z.object({
      id: z.number().int().positive(),
    }),
    response: z.object({
      ok: z.boolean(),
      attemptId: z.string().nullable(),
      error: z.string().nullable(),
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const [row] = await db
        .select()
        .from(schema.sessions)
        .where(eq(schema.sessions.id, args.id))
        .limit(1);
      if (!row) {
        return { ok: false, attemptId: null, error: "その記録が見つからなかった。" };
      }
      const attemptId = `share-${row.id}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
      await db.insert(schema.chatShares).values({
        attemptId,
        sessionId: row.id,
        status: "pending",
      });
      const dateLabel = row.createdAt.toLocaleString("ja-JP", {
        timeZone: "Asia/Tokyo",
        month: "numeric",
        day: "numeric",
        hour: "numeric",
        minute: "2-digit",
      });
      const numbers = [
        row.pitchContour
          ? `音程の流れ（近似の音名と動き）: ${row.pitchContour}`
          : `音程の流れ: はっきり読み取れなかった`,
        `演奏時間: 約${Math.round(row.durationSec)}秒`,
        `一番長く続いた流れ: 約${Math.round(row.longestStretchSec)}秒`,
        row.tempoBpm ? `テンポの目安: BPM ${Math.round(row.tempoBpm)}` : null,
      ]
        .filter(Boolean)
        .join("\n");
      const summary = [
        `日時: ${dateLabel}`,
        `楽器・形態: ${MODE_LABEL[row.mode]}`,
        row.memo ? `曲名・メモ: ${row.memo}` : null,
        numbers,
        `スペースで伝えた声かけ: ${row.heard}`,
        `提案した次の一手: ${row.nextStep}`,
      ]
        .filter(Boolean)
        .join("\n");
      const message = [
        "【要対応】「練習相手」スペースで、ユーザーが「チャットで話す」ボタンを押し、練習の要約をチャットで話したいと依頼しました。あなたはバックグラウンドタスクとして起動されており、あなた自身の最終回答はユーザーには表示されません。次の手順を必ず実行してください。",
        [
          "手順:",
          "1. チャットへ指示を送るツール（chat の instruction 送信）を使い、サイドチャット chat_id: da400e8e-afa4-4688-bc92-59674435ab3b の担当エージェントへ、下の「渡す内容」をそのまま渡して指示してください。指示文には「この要約をもとに、このサイドチャットでユーザーに短く声をかけて会話を始めてください。無言で作業を始めないでください」と明記すること。",
          "2. サイドチャットへ送れない場合のみ、メインチャットへ同じ内容を送ってください。",
          `3. 送信できたら、このスペースの confirmChatShare アクションを attemptId: "${attemptId}"、delivered: true、detail: 送り先（"side" または "main"）で呼び出してください。どちらにも送れなかった場合は delivered: false、detail: 失敗の理由、で呼び出してください。確認の呼び出しなしにタスクを終えないでください。ユーザーはスペース画面でこの確認を待っています。`,
        ].join("\n"),
        `渡す内容:\n${summary}`,
        "話し方の注意（渡す内容に含めてください）: 要約をそのまま貼り直すのではなく、隣で聴いていた相手として会話を始める。音名や数字はマイク音から端末が読み取った近似で、正確な採譜ではない。ただし音程の流れ（同じ高さの繰り返しか、少しずつ上がっていったか、など）は会話の中心として触れてよい。「ド3＋ミ4」のような＋表記は同時に鳴った和音、右手・左手の並びは両手の重なりとして扱い、和音の構成音を旋律のように語らないこと。間違えた箇所は断定しない。点数や採点はしない。練習で区切って止まる・間が空くのは普通なので、そこを指摘しない。次の一手の感触を聞くなど、ユーザーが返しやすい問いかけを1つ添えるとよい。記録の編集や削除はしない。",
      ].join("\n\n");
      try {
        const result = await ctx.agent.spawnTask(message, {
          expectsAction: "confirmChatShare",
          // Every tap is a new attempt; never single-flight a re-send
          // into an earlier attempt that may have died invisibly.
          allowParallel: true,
        });
        if (!result.ok) {
          await db
            .update(schema.chatShares)
            .set({ status: "failed", detail: result.error, updatedAt: new Date() })
            .where(eq(schema.chatShares.attemptId, attemptId));
          return {
            ok: false,
            attemptId,
            error: "チャットへ渡せなかった。もう一度送ってみて。",
          };
        }
        await db
          .update(schema.chatShares)
          .set({ taskId: result.taskId, updatedAt: new Date() })
          .where(eq(schema.chatShares.attemptId, attemptId));
        return { ok: true, attemptId, error: null };
      } catch {
        await db
          .update(schema.chatShares)
          .set({ status: "failed", detail: "spawnTask threw", updatedAt: new Date() })
          .where(eq(schema.chatShares.attemptId, attemptId));
        return {
          ok: false,
          attemptId,
          error: "チャットへ渡せなかった。もう一度送ってみて。",
        };
      }
    },
  }),

  // Called by the spawned handoff agent once it has (or has not) reached
  // the chat. This is the only signal that turns "sending" into
  // "delivered" on screen.
  confirmChatShare: defineAction({
    description:
      "Records whether a chat handoff attempt actually reached the chat; called by the background handoff agent.",
    request: z.object({
      attemptId: z.string().min(1).max(120),
      delivered: z.boolean(),
      detail: z.string().trim().max(300).nullable().default(null),
    }),
    response: z.object({ ok: z.boolean() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const updated = await db
        .update(schema.chatShares)
        .set({
          status: args.delivered ? "delivered" : "failed",
          detail: args.detail,
          updatedAt: new Date(),
        })
        .where(eq(schema.chatShares.attemptId, args.attemptId))
        .returning();
      ctx.invalidateQueries();
      return { ok: updated.length > 0 };
    },
  }),

  getChatShareStatus: defineAction({
    description: "Reports whether a chat handoff attempt is still sending, delivered, or failed.",
    request: z.object({
      attemptId: z.string().min(1).max(120),
    }),
    response: z.object({
      status: z.enum(["pending", "delivered", "failed", "unknown"]),
      detail: z.string().nullable(),
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const [row] = await db
        .select()
        .from(schema.chatShares)
        .where(eq(schema.chatShares.attemptId, args.attemptId))
        .limit(1);
      if (!row) return { status: "unknown" as const, detail: null };
      if (row.status === "pending" && row.taskId) {
        // If the background agent ended without confirming, the handoff
        // is not coming: fail it now so the UI can offer a re-send
        // instead of spinning until the client-side timeout.
        try {
          const task = await ctx.agent.status(row.taskId);
          if (task.status === "failed" || task.status === "completed") {
            const detail =
              task.status === "failed"
                ? "受け渡しの作業が失敗した"
                : "受け渡しの確認が返ってこなかった";
            await db
              .update(schema.chatShares)
              .set({ status: "failed", detail, updatedAt: new Date() })
              .where(eq(schema.chatShares.attemptId, args.attemptId));
            return { status: "failed" as const, detail };
          }
        } catch {
          // Status lookup is best-effort; the client timeout still applies.
        }
      }
      return { status: row.status, detail: row.detail };
    },
  }),

  updateMemo: defineAction({
    description: "Updates the song name or memo attached to a past practice session.",
    request: z.object({
      id: z.number().int().positive(),
      memo: z.string().trim().max(120),
    }),
    response: z.object({ ok: z.boolean() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      await db
        .update(schema.sessions)
        .set({ memo: args.memo.trim() ? args.memo.trim() : null })
        .where(eq(schema.sessions.id, args.id));
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  deleteSession: defineAction({
    description: "Deletes one past practice session record and its debug recording, if any.",
    request: z.object({ id: z.number().int().positive() }),
    response: z.object({ ok: z.boolean() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const linked = await db
        .select()
        .from(schema.recordings)
        .where(eq(schema.recordings.sessionId, args.id));
      for (const recording of linked) {
        await ctx.blobs.delete(recording.blobKey).catch(() => undefined);
      }
      await db
        .delete(schema.recordings)
        .where(eq(schema.recordings.sessionId, args.id));
      await db.delete(schema.sessions).where(eq(schema.sessions.id, args.id));
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  // Debug recording: only ever called when the user left the
  // visible debug-recording toggle on. The audio is stored as a
  // blob linked to the practice session it belongs to, so a
  // detection miss can be checked against what was actually played.
  saveRecording: defineAction({
    description:
      "Stores one debug recording of a practice session's microphone audio, linked to its session record when there is one.",
    request: z.object({
      sessionId: z.number().int().positive().nullable().default(null),
      dataBase64: z.string().min(1).max(24_000_000),
      mimeType: z.string().trim().min(1).max(80),
      durationSec: z.number().min(0).max(60 * 60 * 3),
    }),
    response: z.object({
      ok: z.boolean(),
      recording: z
        .object({
          id: z.number(),
          sessionId: z.number().nullable(),
          mimeType: z.string(),
          sizeBytes: z.number(),
          durationSec: z.number(),
          createdAt: z.string(),
          url: z.string(),
        })
        .nullable(),
      error: z.string().nullable(),
    }),
    async handler(ctx, args) {
      if (!args.mimeType.startsWith("audio/")) {
        return { ok: false, recording: null, error: "音声ファイルではないみたい。" };
      }
      const binary = atob(args.dataBase64);
      const bytes = new Uint8Array(binary.length);
      for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
      const ext = args.mimeType.includes("mp4")
        ? "m4a"
        : args.mimeType.includes("ogg")
          ? "ogg"
          : "webm";
      const blobKey = `debug-recordings/${Date.now()}-${Math.random()
        .toString(36)
        .slice(2, 10)}.${ext}`;
      await ctx.blobs.put(blobKey, bytes, { contentType: args.mimeType });
      const db = ctx.db<typeof schema>();
      const [inserted] = await db
        .insert(schema.recordings)
        .values({
          sessionId: args.sessionId,
          blobKey,
          mimeType: args.mimeType,
          sizeBytes: bytes.length,
          durationSec: args.durationSec,
        })
        .returning();
      ctx.invalidateQueries();
      if (!inserted) return { ok: false, recording: null, error: "録音を保存できなかった。" };
      return {
        ok: true,
        recording: {
          id: inserted.id,
          sessionId: inserted.sessionId,
          mimeType: inserted.mimeType,
          sizeBytes: inserted.sizeBytes,
          durationSec: inserted.durationSec,
          createdAt: inserted.createdAt.toISOString(),
          url: await ctx.blobs.getUrl(blobKey),
        },
        error: null,
      };
    },
  }),

  listRecordings: defineAction({
    description:
      "Lists saved debug recordings with playback URLs, newest first, each linked to its practice session when there is one.",
    request: z.object({
      limit: z.number().int().positive().max(100).default(50),
    }),
    response: z.object({
      recordings: z.array(
        z.object({
          id: z.number(),
          sessionId: z.number().nullable(),
          mimeType: z.string(),
          sizeBytes: z.number(),
          durationSec: z.number(),
          createdAt: z.string(),
          url: z.string(),
        }),
      ),
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const rows = await db
        .select()
        .from(schema.recordings)
        .orderBy(desc(schema.recordings.id))
        .limit(args.limit);
      const recordings = [];
      for (const row of rows) {
        recordings.push({
          id: row.id,
          sessionId: row.sessionId,
          mimeType: row.mimeType,
          sizeBytes: row.sizeBytes,
          durationSec: row.durationSec,
          createdAt: row.createdAt.toISOString(),
          url: await ctx.blobs.getUrl(row.blobKey),
        });
      }
      return { recordings };
    },
  }),

  deleteRecording: defineAction({
    description: "Deletes one debug recording's audio and its metadata row.",
    request: z.object({ id: z.number().int().positive() }),
    response: z.object({ ok: z.boolean() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const [row] = await db
        .select()
        .from(schema.recordings)
        .where(eq(schema.recordings.id, args.id))
        .limit(1);
      if (row) {
        await ctx.blobs.delete(row.blobKey).catch(() => undefined);
        await db.delete(schema.recordings).where(eq(schema.recordings.id, args.id));
      }
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),
} satisfies ActionsModule;
