// Coaching words for 練習相手: how a measured practice summary is
// verbalized. Kept free of SDK imports so tests can pin the reading
// directly (tests/coaching.test.ts).
//
// The reading order matters, and it was learned the hard way
// (2026-12-13): a session titled 「小さな世界」 — a short 8.6s check,
// then 97s of near-continuous two-handed playing — came back as a
// list of note names ("レとド♯を行き来して…") that never mentioned
// the title or that the piece had been played through. The user
// knows the title is entered, and a through-play is obvious from
// the length. So the verbalization leads with what a person sitting
// beside the player would say first:
//
//   1. the piece by its entered title,
//   2. the shape of the practice read from duration and the longest
//      continuous stretch (played through / short sections repeated
//      / a brief check),
//   3. how that compares with the previous session of the same
//      piece, when there is one,
//   4. at most one musical observation in words — never a list of
//      note names as the substance of the comment,
//   5. places named by measure number from the notation (see
//      measures.ts): 「後半で高いほうへ上がっていくところ」
//      without a bar number is not a place the player can find,
//      and the score they are shown now prints the same numbers.
//
// And it does not stop at 「通しで弾けたね」: playing through once is
// playing, not yet practicing. The next step turns the run into
// practice — take the spot that caught, repeat a short span, check
// one hand at a time, slow the tempo — chosen from what this
// performance actually showed. No scores, and gaps or stops are
// ordinary practice, never something to point at repeatedly.

import {
  barTopsLine,
  meterLabel,
  meterNumerator,
  type MeasureMeter,
  type MeasureSummary,
  type Retake,
} from "./measures";

export type PracticeMode = "piano" | "band" | "voice" | "other";

export interface CoachingFeatures {
  durationSec: number;
  longestStretchSec: number;
  lowRatio: number;
  highRatio: number;
  tempoBpm: number | null;
  intervalCv: number | null;
  dynamicsCv: number | null;
  pitchContour: string | null;
  meter: MeasureMeter | null;
  /** 弾き直し detected in this performance (retakes.ts). */
  retakes?: Retake[];
  /**
   * Measure landmarks counted from the same notes/tempo/meter the
   * score is written from (measures.ts), so a place can be named
   * 「第○小節」. Null/absent when no meter could be read — then
   * no measure number may be invented.
   */
  measures?: MeasureSummary | null;
}

export interface PreviousPractice {
  memo: string | null;
  durationSec: number;
  longestStretchSec: number;
  nextStep: string;
  /** True when this is the previous session of the same entered title. */
  sameSong: boolean;
}

/** A phrase the player chose to practice (not a whole-song run). */
export interface TargetPhrase {
  label: string;
  startBar: number;
  endBar: number;
}

export interface Feedback {
  heard: string;
  nextStep: string;
  closing: string;
}

export const MODE_LABEL: Record<PracticeMode, string> = {
  piano: "ピアノ",
  band: "軽音楽（バンド）",
  voice: "声・発声",
  other: "楽器の練習",
};

export type PracticeShapeKind =
  | "through"
  | "sections"
  | "short-check"
  | "steady";

export interface PracticeShape {
  kind: PracticeShapeKind;
  /** How the shape is named to the coach model / in the summary. */
  label: string;
}

/**
 * Read the shape of the practice from its length and its longest
 * continuous stretch. A long session whose longest stretch covers
 * most of it was played through; a long session built from short
 * stretches was section work; a brief session was a check. The
 * thresholds are deliberately coarse — this names what any listener
 * would hear, it does not grade the playing.
 */
export function interpretPracticeShape(f: {
  durationSec: number;
  longestStretchSec: number;
}): PracticeShape {
  const duration = Math.max(0, f.durationSec);
  const stretch = Math.min(Math.max(0, f.longestStretchSec), duration || f.longestStretchSec);
  const ratio = duration > 0 ? stretch / duration : 0;
  if (duration >= 45 && ratio >= 0.65) {
    return { kind: "through", label: "通しで弾いた（長くほぼ連続して弾き続けた）" };
  }
  if (duration >= 60 && stretch >= 40 && ratio >= 0.5) {
    return { kind: "through", label: "長めに通して弾いた" };
  }
  if (duration < 20) {
    return { kind: "short-check", label: "短く確かめた" };
  }
  if (duration >= 30 && ratio <= 0.45) {
    return {
      kind: "sections",
      label: "短い部分を区切って繰り返す練習だった",
    };
  }
  return { kind: "steady", label: "まとまった長さで弾き続けた" };
}

function durationWords(sec: number): string {
  if (sec >= 75 && sec < 105) return "約1分半";
  if (sec >= 105) return `約${Math.round(sec / 60)}分`;
  return `約${Math.round(sec)}秒`;
}

/**
 * One musical observation in words, distilled from the contour
 * summary without its note names. Returns null when the contour
 * says nothing that can be phrased musically — silence is better
 * than reciting ドレミ at the player.
 */
export function musicalObservation(
  pitchContour: string | null,
  mode: PracticeMode,
): string | null {
  if (!pitchContour) return null;
  const bothHands =
    pitchContour.includes("右手") && pitchContour.includes("左手");
  if (bothHands && mode !== "voice") {
    return "右手の旋律に左手が下から重なって、両手で曲の形になっていた";
  }
  if (pitchContour.includes("上がっていく")) {
    return mode === "voice"
      ? "声が少しずつ上がっていく流れだった"
      : "旋律が少しずつ上がっていく流れだった";
  }
  if (pitchContour.includes("下がっていく")) {
    return mode === "voice"
      ? "声が少しずつ下がっていく流れだった"
      : "旋律が少しずつ下がっていく流れだった";
  }
  if (pitchContour.includes("同じ高さ") && pitchContour.includes("繰り返")) {
    return "同じ高さを繰り返しながら進む流れだった";
  }
  if (pitchContour.includes("上がったり下がったり")) {
    return "旋律が上がったり下がったりしながら進んでいた";
  }
  if (pitchContour.includes("伸ばし")) {
    return "音を伸ばしながら進む流れだった";
  }
  return null;
}

/** The measured summary as the coach model should read it: title and
 *  practice shape first, note-level detail last and explicitly
 *  demoted to background. */
export function describeForCoach(
  mode: PracticeMode,
  memo: string | null,
  f: CoachingFeatures,
  previous: PreviousPractice | null,
  midPractice = false,
  targetPhrase: TargetPhrase | null = null,
): string {
  const shape = interpretPracticeShape(f);
  const lines: (string | null)[] = [
    memo
      ? `曲名（ユーザーが入力した題名。この名前で呼ぶこと）: 「${memo}」`
      : `曲名: 入力なし`,
    `楽器・形態: ${MODE_LABEL[mode]}`,
    targetPhrase
      ? `練習のねらい: 今回は曲全体の通しではなく、「${targetPhrase.label}」（第${targetPhrase.startBar}〜${targetPhrase.endBar}小節あたり）のフレーズを抜き出して練習したテイク。このフレーズに絞った練習として読むこと。通しで弾いた/弾けたとは言わないこと。`
      : `練習の形（長さと最長連続演奏からの読み取り。これが声かけの中心）: ${shape.label}`,
    targetPhrase
      ? `演奏時間: ${durationWords(f.durationSec)}（このフレーズ練習テイクの長さ。最長連続 ${durationWords(f.longestStretchSec)}）`
      : `演奏時間: ${durationWords(f.durationSec)}（最長連続 ${durationWords(f.longestStretchSec)}）`,
  ];
  if (previous?.sameSong && memo) {
    const prevShape = interpretPracticeShape(previous);
    lines.push(
      `前回の同じ曲「${memo}」: ${prevShape.label}（${durationWords(previous.durationSec)}、最長連続 ${durationWords(previous.longestStretchSec)}）。前回提案した次の一手は「${previous.nextStep}」だった。形の変化（短い確認から通しへ、など）があれば自然に触れること。同じ提案をそのまま繰り返さないこと。`,
    );
  } else if (previous && previous.durationSec > 0) {
    lines.push(
      `前回の練習: ${durationWords(previous.durationSec)}。前回提案した次の一手は「${previous.nextStep}」だった。変化があれば自然に触れてよいが、無理に比べなくてよい。`,
    );
  } else if (previous) {
    lines.push(
      `直前の区切りで提案した次の一手は「${previous.nextStep}」だった。同じ提案を繰り返さず、変化があれば自然に触れてよい。`,
    );
  }
  const observation = musicalObservation(f.pitchContour, mode);
  lines.push(
    observation
      ? `音の流れ（音楽的な言葉に直したもの。触れるのはこの範囲まで）: ${observation}`
      : `音の流れ: 音名の羅列にできる材料しかないので、音の並びには触れなくてよい`,
  );
  // The raw contour is background for the model's own reading only.
  // It is labelled as such so it cannot become the comment.
  if (f.pitchContour) {
    lines.push(
      `（参考・音名の近似の並び。声かけに音名を並べたり引用したりしないこと）: ${f.pitchContour}`,
    );
  }
  if (f.tempoBpm) {
    lines.push(
      `音の間隔から見たテンポの目安: およそ BPM ${Math.round(f.tempoBpm)}（細かい音符を含む可能性があり、あくまで目安）`,
    );
  }
  if (f.meter) {
    if (f.meter.corrected) {
      // The player's own knowledge of their sheet music. This
      // piece was read as 4/4, then 3/4, before the player said
      // 「この曲は2/2だ」 — from then on the taught meter is
      // fact, and the words must never re-estimate it away.
      lines.push(
        `拍子: ${meterLabel(f.meter)}拍子（ユーザーが教えてくれた拍子で、補正済み。小節はこの拍子で数えること。推定し直したり、別の拍子に触れたりしないこと）`,
      );
    } else {
      // A weak reading leans on the ordinary grouping (an even
      // sequence heard in four); pass it on as that kind of
      // musical common sense, not as a finding.
      lines.push(
        f.meter.confidence >= 0.6
          ? `拍子の推定: ${meterLabel(f.meter)} 拍子あたり（アクセントからの推定で、断定はしないこと）`
          : `拍子の捉え方: アクセントの手がかりは弱く、よくある${meterLabel(f.meter)}として区切って捉えた目安（確信度は低め）。拍子を断定せず、触れるなら「${meterNumerator(f.meter)}つずつのまとまり」のように軽く触れる程度にすること`,
      );
    }
  }
  if (f.retakes && f.retakes.length > 0) {
    // Going back and replaying is this player's natural practice
    // shape. Name it as the practice working — where they went
    // back to, whether it joined up — never as a failure, a
    // mistake, or a break to be eliminated.
    const places = f.measures?.retakes ?? [];
    const detail =
      places.length > 0
        ? places
            .map((retake) =>
              retake.connected
                ? `第${retake.fromBar}小節あたりへ戻って弾き直し、重なった部分を越えてつながった`
                : `第${retake.fromBar}小節あたりへ戻って弾き直した`,
            )
            .join("。")
        : "少し手前へ戻って弾き直した";
    lines.push(
      `弾き直し: ${detail}。詰まったら少し手前へ戻って重ねて弾き直すのは、この人の自然な練習の形で、重なりは構わない。失敗・間違い・中断として扱わず、どこから戻ったか、つながったかを練習が進んだ形として言葉にすること。`,
    );
  }
  if (f.measures) {
    // The notation's own counting, handed to the words: a place
    // is named by its bar number, the same number printed over
    // that bar in the score the player sees. Mid-practice the
    // counting starts at the segment, so it is labelled relative
    // rather than passed off as the piece's bar numbers.
    lines.push(
      midPractice
        ? `記譜の小節（この区切りの冒頭を第1小節とした相対の数え方で、曲全体の小節番号とはずれることがある。場所に触れるなら「この区切りでは第○小節あたり」と言うこと）: ${f.measures.text}`
        : `記譜の小節（結果画面の楽譜に印刷される小節番号と同じ数え方。場所に触れるなら必ず「第○小節」と番号で言うこと。「後半の上がっていくところ」のような番号のない場所の言い方をしないこと）: ${f.measures.text}`,
    );
    const tops = barTopsLine(f.measures);
    if (tops) lines.push(tops);
  }
  if (f.intervalCv != null) {
    lines.push(
      `音の間隔のばらつき: ${f.intervalCv < 0.25 ? "小さい（安定している）" : f.intervalCv < 0.5 ? "中くらい" : "大きい（揺れがある）"}`,
    );
  }
  if (f.dynamicsCv != null) {
    lines.push(
      `音量の変化: ${f.dynamicsCv < 0.35 ? "控えめで均一" : f.dynamicsCv < 0.7 ? "ほどよくある" : "大きく動いている"}`,
    );
  }
  return lines.filter(Boolean).join("\n");
}

export function buildCoachPrompt(
  mode: PracticeMode,
  memo: string | null,
  f: CoachingFeatures,
  previous: PreviousPractice | null,
  midPractice = false,
  targetPhrase: TargetPhrase | null = null,
): string {
  const voiceNote =
    mode === "voice"
      ? `\n\nこれは声・発声の練習です。右手・左手や楽器の話はしないこと。次の一手は発声向けに（息を細く長く伸ばす、母音を変えて同じ音を出す、楽な音域から少しずつ移る、など）。音程の正確さは判定せず、喉に負担のかかる提案（無理に高い・大きい声など）はしないこと。`
      : "";
  const midNote = midPractice
    ? `\n\nこれは練習の途中で、演奏を止めずに届ける声かけです。相手はこの言葉を読みながら弾き続けているかもしれないので、短く、邪魔にならないように。練習の終わりのような言い方はしないこと。`
    : "";
  const titleNote = memo
    ? `- 曲名「${memo}」が分かっているので、heard の最初でその名前で呼ぶこと（例:「${memo}、通しで弾けたね」）。「曲名・メモ」のような言い方をしない。`
    : `- 曲名は入力されていないので、名前を推測して呼ばないこと。`;
  const phraseNote = targetPhrase
    ? `\n\n今回はフレーズ練習のテイクです（対象: 「${targetPhrase.label}」、第${targetPhrase.startBar}〜${targetPhrase.endBar}小節あたり）。通し演奏としては扱わないこと。heard はこのフレーズを練習したことから入り、nextStep は「同じフレーズをもう一度どう繰り返すか」か「前後をどうつなげるか」のどちらか具体的に1つ提案すること（通しに戻すだけで終わらせない）。`
    : "";
  return `あなたは音楽練習に付き合う、隣で聴いている練習相手です。演奏そのものではなく、端末が音から読み取った要約だけが渡されます。

${describeForCoach(mode, memo, f, previous, midPractice, targetPhrase)}${voiceNote}${midNote}${phraseNote}

この要約をもとに、演奏を聴いたうえでの声かけを日本語で作ってください。
${titleNote}
- 声かけの中心は「練習の形」です。通しで弾いたなら通しで弾いたこと、短い部分を繰り返したならその区切り方、短い確認なら確認だったことを、長さから読み取った通りに言葉にすること。前回の同じ曲と形が変わっていれば、その変化にも触れること。
- 音名の羅列を感想にしないこと。ド・レ・ミなどの音名を並べたり、参考の音の並びを引用したりしない。音の流れに触れるのは、音楽的な言葉（旋律が上がっていく、両手が重なる、低音が支える、など）で一言だけ、必要なときだけ。
- 場所に触れるなら、記譜の小節番号で言うこと（例:「高いほうへ上がる山は第38小節あたりにあったね」）。「後半で上がっていくところ」「山の手前」のような、番号のない曖昧な場所の言い方だけで済ませないこと。小節番号の材料がないときは、番号を推測して作らないこと。
- 点数・採点・順位は付けない。正確さの判定もしない。間違えた箇所や楽譜との一致も断定しない。速さのことは「脈拍」ではなく「テンポ」と言う。
- 練習では、区切って止まることや間が空くことは普通です（確認したり考えたりするため）。間や停止を指摘したり、問題として扱ったりしないこと。「間が空いた」「止まった」「つまずき」のような言い方はしない。次の一手も、間をなくすことを前提にしない。
- 弾き直し（少し手前へ戻って、同じ部分を重ねて弾き直すこと）が材料にあるときは、それを失敗や間違いとして扱わないこと。どこから戻ったか、重なった部分を越えてつながったかを、練習が進んだ形として言葉にすること。次の一手も、戻ることをやめさせる方向ではなく、戻った場所の前後を取り出してつなげる方向にすること。
- heard: 聴いた感じを${midPractice ? "1〜2" : "2〜3"}文で。曲名と練習の形から入り、前回の同じ曲との変化があれば触れる。具体的な数字は1つまで。励ましは大げさにせず、実際に聴こえた形に触れる。
- nextStep: 「通しで弾けたね」の確認で終わらせないこと。通して弾いただけでは、まだ練習にはなっていない。ただ弾いた状態から練習に変える具体的な方法を1つ、今回の演奏から読み取れる形で提案すること。例えば、通しで弾けたなら、山の小節が分かっているときは「第36小節あたりから戻って、第38小節の山の前後だけ取り出して、動きの多い手だけで短くループし、もう一方の手は1音ずつ足して合わせ、合ったら前後をつなげてからもう一度通す」のように小節番号で範囲を示し、分からないときは「引っかかったと感じた数小節だけ取り出して、動きの多い手を短くループし、もう一方の手を1音ずつ足して合わせ、前後をつなげてからもう一度通す」、短い部分の繰り返しだったなら「前後を少し広げてつなげる」、短い確認だったなら「冒頭から少し先まで通してみる」。両手が合わない箇所では、片手に分ける練習を勧めないこと（ゆっくりなら片手で弾けるのに合わないのは、分けても直らないため）。代わりに、動きの多い方の手だけで短い範囲をループし、もう一方の手を1音ずつ足していく段階的な合わせ直しを勧めること。1〜2文。「次は〜してみようか」のような誘う言い方で、どこを・どう・何回くらいかが分かる具体さにすること。
- closing: ${midPractice ? "弾き続けながら受け取れる、短い相づち一言。「聴いてるよ」のような安心感があってよい。" : "練習を続ける気が起きにくい人にも届く、短い一言。5分で終えてもいい、という軽さがあってよい。"}
- 言葉遣いは親しい相手への自然な日本語。敬語に寄せすぎない。`;
}

/**
 * Deterministic fallback so the companion always answers, even if
 * the model call fails. Grounded only in the measured summary, and
 * held to the same reading order as the prompt: title, practice
 * shape, same-song comparison, then a concrete way to turn the run
 * into practice. `midPractice` words are spoken while the player
 * keeps playing, so they never close the session.
 */
export function fallbackFeedback(
  mode: PracticeMode,
  memo: string | null,
  f: CoachingFeatures,
  previous: PreviousPractice | null = null,
  midPractice = false,
  targetPhrase: TargetPhrase | null = null,
): Feedback {
  const shape = interpretPracticeShape(f);
  const title = memo ? `「${memo}」` : null;
  const verb = mode === "voice" ? "歌えた" : "弾けた";
  const heardParts: string[] = [];

  if (targetPhrase) {
    const range = `第${targetPhrase.startBar}〜${targetPhrase.endBar}小節あたり`;
    heardParts.push(
      title
        ? `${title}の${targetPhrase.label}（${range}）を、フレーズとして取り出して練習してたね。${durationWords(f.durationSec)}、この部分に絞って確かめてたよ。`
        : `${targetPhrase.label}（${range}）を、フレーズとして取り出して練習してたね。${durationWords(f.durationSec)}、この部分に絞って確かめてたよ。`,
    );
  } else if (shape.kind === "through") {
    heardParts.push(
      title
        ? `${title}、通しで${verb}ね。${durationWords(f.durationSec)}、曲の形のまま最後まで行ってたよ。`
        : `通しで${verb}ね。${durationWords(f.durationSec)}、最後まで流れが続いてたよ。`,
    );
  } else if (shape.kind === "sections") {
    heardParts.push(
      title
        ? `${title}、短い部分を区切って繰り返してたね。${durationWords(f.durationSec)}、部分ごとに確かめる練習になってたよ。`
        : `短い部分を区切って繰り返してたね。${durationWords(f.durationSec)}、部分ごとに確かめる練習になってたよ。`,
    );
  } else if (shape.kind === "short-check") {
    heardParts.push(
      title
        ? `${title}、短く確かめてたね。まず音と手の感触を確かめる入り方だと思う。`
        : `短く確かめてたね。まず音と手の感触を確かめる入り方だと思う。`,
    );
  } else {
    heardParts.push(
      title
        ? `${title}、${durationWords(f.durationSec)}聴かせてくれてありがとう。まとまった流れができてたよ。`
        : `${durationWords(f.durationSec)}聴かせてくれてありがとう。まとまった流れができてたよ。`,
    );
  }

  if (previous?.sameSong && memo) {
    const prevShape = interpretPracticeShape(previous);
    if (prevShape.kind === "short-check" && shape.kind === "through") {
      heardParts.push(`前回は短く確かめるところまでだったから、今回は通しまで進んだね。`);
    } else if (prevShape.kind !== "through" && shape.kind === "through") {
      heardParts.push(`前回は区切っての練習だったから、通しで${verb}のは進み具合だね。`);
    } else if (f.longestStretchSec >= previous.longestStretchSec * 1.5 && previous.longestStretchSec >= 10) {
      heardParts.push(`前回の同じ曲より、長く続けて${verb}ようになってるね。`);
    }
  }

  // A place is named by its measure number, counted from the
  // notation (measures.ts) — 「後半で高いほうへ上がっていく
  // ところ」 alone left the player asking 「何小節目？」.
  // Mid-practice numbers are segment-relative, so the fallback
  // does not name a bar there rather than risk a wrong one.
  const latePeakBar =
    !midPractice && f.measures && f.measures.totalBars >= 8
      ? f.measures.latePeakBar
      : null;
  const observation = musicalObservation(f.pitchContour, mode);
  const retakePlaces = !midPractice ? (f.measures?.retakes ?? []) : [];
  const firstRetake = retakePlaces[0];
  if (firstRetake) {
    heardParts.push(
      firstRetake.connected
        ? `途中で第${firstRetake.fromBar}小節あたりへ戻って弾き直して、重なった部分を越えてつながったね。戻って重ねるのは、つながりを作る練習そのものだよ。`
        : `途中で第${firstRetake.fromBar}小節あたりへ戻って弾き直したね。少し手前から重ねて入るのは、つながりを作る入り方だよ。`,
    );
  }
  if (latePeakBar != null && shape.kind === "through" && heardParts.length < 3) {
    heardParts.push(
      `高いほうへ上がる山は第${latePeakBar}小節あたりにあって、全${f.measures?.totalBars}小節の記譜で辿れるよ。`,
    );
  } else if (observation && heardParts.length < 3) {
    heardParts.push(`${observation}。`);
  }

  let nextStep: string;
  if (targetPhrase) {
    const range = `第${targetPhrase.startBar}〜${targetPhrase.endBar}小節`;
    if (mode === "voice") {
      nextStep = `次は${range}の${targetPhrase.label}を、息の流れを一定にしてゆっくり2回繰り返してみようか。2回とも同じ楽さで出せたら、その前後の1小節を足してつなげてみて。`;
    } else if (mode === "piano") {
      nextStep = `次は${range}の${targetPhrase.label}を、ゆっくり3回繰り返してみようか。3回つながったら、片手ずつ1回ずつ確かめてから両手に戻し、その前後をつなげてみて。`;
    } else {
      nextStep = `次は${range}の${targetPhrase.label}を、テンポを落としてゆっくり3回繰り返してみようか。つながったら、その前後を少し広げてつなげてみて。`;
    }
  } else if (mode === "voice") {
    if (shape.kind === "through") {
      nextStep =
        "次は通しの中で息が浅くなったと感じたフレーズだけ取り出して、母音を「あ」だけにしてゆっくり2回、そのあと歌詞に戻して前後をつなげてみようか。";
    } else if (shape.kind === "short-check") {
      nextStep =
        "次は楽な高さの音を一つ選んで、息を細く長く伸ばしてみようか。無理に高くしなくて大丈夫。";
    } else {
      nextStep =
        "次は同じ音を母音を変えて（あ・え・い・お・う）一度ずつ伸ばしてみようか。息を細く長く、喉は楽なまま。";
    }
  } else if (shape.kind === "through") {
    // The run is done; now make it practice. When the notation
    // counted a mountain in the latter half, the span to take out
    // is named by bar number — from two bars before it, the way
    // this player naturally goes back and replays into a spot —
    // instead of 「引っかかった数小節」 with no address. Without
    // a counted mountain, which lever depends on what this
    // performance showed: an unsteady pulse asks for a slower
    // tempo on a short span, a thin low register for a left-hand
    // check, otherwise the spot that caught. When both hands are
    // present but won't come together (ゆっくりなら片手で弾けるのに
    // 合わない), splitting hands doesn't fix it; rebuild the join
    // by looping the busier hand and adding the easier hand one
    // note at a time.
    const bothHandsPresent =
      mode === "piano" && f.lowRatio >= 0.12 && f.highRatio >= 0.12;
    if (latePeakBar != null) {
      const fromBar = Math.max(1, latePeakBar - 2);
      nextStep =
        mode === "piano"
          ? bothHandsPresent
            ? `次は第${fromBar}小節あたりから戻って、第${latePeakBar}小節の前後だけ取り出して、動きの多い方の手だけで短くループし、もう一方の手は1音ずつ足して合わせてみようか。合ったら第${fromBar}小節から前後をつなげて、もう一度通してみよう。`
            : `次は第${fromBar}小節あたりから戻って、第${latePeakBar}小節で高いほうへ上がるところの前後だけ取り出して、片手ずつ1回ずつ確かめてから両手でゆっくり3回。そのあと第${fromBar}小節から前後をつなげて、もう一度通してみようか。`
          : `次は第${fromBar}小節あたりから戻って、第${latePeakBar}小節で高いほうへ上がるところの前後だけ取り出して、テンポを落としてゆっくり3回繰り返し、前後をつなげてからもう一度通してみようか。`;
    } else if (f.intervalCv != null && f.intervalCv >= 0.5) {
      nextStep =
        "次は通しの中でテンポが揺れたと感じた数小節だけ取り出して、拍を声に出しながら（1・2・3・4）ゆっくり3回繰り返し、前後をつなげてからもう一度通してみようか。";
    } else if (mode === "piano" && f.lowRatio < 0.12) {
      nextStep =
        "次は通しの中で左手が薄く感じた部分だけ取り出して、左手だけで2回確かめてから両手に戻し、その前後をつなげてみようか。";
    } else if (bothHandsPresent) {
      nextStep =
        "次は通しの中で一番合わなかった数小節だけ取り出して、動きの多い方の手だけで短くループし、もう一方の手は1音ずつ足して合わせてみようか。合ったら少し手前から戻って弾き直して、前後をつなげてからもう一度通してみよう。";
    } else if (mode === "piano") {
      nextStep =
        "次は通しの中で一番引っかかったと感じた数小節だけ取り出して、片手ずつ1回ずつ確かめてから両手でゆっくり3回。そのあと引っかかった場所の少し手前から戻って弾き直して、前後をつなげてからもう一度通してみようか。";
    } else {
      nextStep =
        "次は通しの中で一番引っかかったと感じた数小節だけ取り出して、テンポを落として3回繰り返し、前後をつなげてからもう一度通してみようか。";
    }
  } else if (shape.kind === "sections") {
    nextStep =
      "次は繰り返した部分の前後を2小節ずつ広げてつなげてみようか。つながったら、その範囲を通して1回弾いてみて。";
  } else if (shape.kind === "short-check") {
    nextStep = title
      ? `次は${title}の冒頭から、少し先まで止まらずに通してみようか。短くても通すと、次に取り出す部分が見えてくるはず。`
      : "次は冒頭から少し先まで、止まらずに通してみようか。短くても通すと、次に取り出す部分が見えてくるはず。";
  } else if (mode === "piano" && f.lowRatio < 0.12) {
    nextStep =
      "次は左手だけを一度通して、低音の入る場所を確認してみよう。そのあと両手で、左手の音を少しだけ意識して弾くとバランスが変わるはず。";
  } else if (f.intervalCv != null && f.intervalCv >= 0.5) {
    nextStep =
      "次はテンポを落として、拍を声に出しながら（1・2・3・4）短い範囲だけ繰り返してみよう。安定したら少しずつ戻して。";
  } else if (midPractice) {
    nextStep =
      "この流れのまま、もう一度同じところを通してみようか。そのままの調子で大丈夫、聴いてるよ。";
  } else {
    nextStep =
      "次は今の流れの中で引っかかったと感じた短い範囲だけ取り出して、ゆっくり3回繰り返してから前後をつなげてみようか。";
  }

  return {
    heard: heardParts.join(""),
    nextStep,
    closing: midPractice
      ? "そのまま続けて大丈夫。聴き続けてるよ。"
      : targetPhrase
        ? "このフレーズ、ここまでで十分。気が向いたらもう一回だけ同じところを聴かせて。"
        : "今日はここまででも十分。気が向いたら、もう一回だけ聴かせて。",
  };
}
