// Coaching verbalization, pinned against the real example that
// exposed it (2026-12-13): memo 「小さな世界」, a short 8.6s check,
// then 97s of near-continuous two-handed playing. The old words
// listed note names ("レとド♯を行き来して…") and mentioned neither
// the title nor the through-play. The reading must lead with the
// title and the practice shape, compare with the previous session
// of the same piece, and not stop at 「通しで弾けたね」 — playing
// through is not yet practicing, so the next step turns the run
// into practice (take the spot that caught, one hand at a time,
// slower tempo, join the surroundings).

import { describe, expect, test } from "bun:test";
import {
  buildCoachPrompt,
  fallbackFeedback,
  interpretPracticeShape,
  musicalObservation,
  type CoachingFeatures,
  type PreviousPractice,
} from "../server/src/coaching";

const THROUGH_97S: CoachingFeatures = {
  durationSec: 97,
  longestStretchSec: 92,
  lowRatio: 0.3,
  highRatio: 0.2,
  tempoBpm: 96,
  intervalCv: 0.3,
  dynamicsCv: 0.4,
  pitchContour:
    "右手: レ5→ド♯5→レ5→ド♯5…、左手: ファ♯3→レ3→ソ3→シ3…（近似）",
  meter: { beatsPerBar: 4, confidence: 0.7, phase: 0 },
};

const PREVIOUS_CHECK: PreviousPractice = {
  memo: "小さな世界",
  durationSec: 8.6,
  longestStretchSec: 8.6,
  nextStep: "次は冒頭から少し先まで通してみようか。",
  sameSong: true,
};

describe("interpretPracticeShape", () => {
  test("97s near-continuous is a through-play", () => {
    expect(
      interpretPracticeShape({ durationSec: 97, longestStretchSec: 92 }).kind,
    ).toBe("through");
  });

  test("8.6s is a short check", () => {
    expect(
      interpretPracticeShape({ durationSec: 8.6, longestStretchSec: 8.6 }).kind,
    ).toBe("short-check");
  });

  test("a long session of short stretches is section work", () => {
    expect(
      interpretPracticeShape({ durationSec: 180, longestStretchSec: 25 }).kind,
    ).toBe("sections");
  });

  test("a long run with some breaks still reads as through", () => {
    expect(
      interpretPracticeShape({ durationSec: 150, longestStretchSec: 80 }).kind,
    ).toBe("through");
  });
});

describe("fallbackFeedback: 小さな世界, 97s through-play", () => {
  const feedback = fallbackFeedback(
    "piano",
    "小さな世界",
    THROUGH_97S,
    PREVIOUS_CHECK,
  );

  test("calls the piece by its entered title and names the through-play", () => {
    expect(feedback.heard).toContain("「小さな世界」");
    expect(feedback.heard).toContain("通しで弾けたね");
  });

  test("compares with the previous session of the same piece", () => {
    expect(feedback.heard).toContain("前回は短く確かめるところまで");
    expect(feedback.heard).toContain("通しまで進んだ");
  });

  test("does not list note names as the comment", () => {
    expect(feedback.heard).not.toContain("レ5");
    expect(feedback.heard).not.toContain("ド♯");
    expect(feedback.heard).not.toContain("→");
    expect(feedback.nextStep).not.toContain("→");
  });

  test("next step turns the run into practice, concretely", () => {
    // Not "もう一度通してみよう" alone: take a short span out,
    // check hands separately, repeat slowly, join surroundings.
    expect(feedback.nextStep).toContain("取り出して");
    expect(feedback.nextStep).toContain("片手ずつ");
    expect(feedback.nextStep).toContain("前後をつなげて");
  });

  test("no score, no pointing at gaps", () => {
    const all = feedback.heard + feedback.nextStep + feedback.closing;
    expect(all).not.toMatch(/点|スコア|間が空|止まった|つまず/);
  });
});

describe("fallbackFeedback: other shapes", () => {
  test("section work is named as such and joins outward", () => {
    const feedback = fallbackFeedback("piano", "小さな世界", {
      ...THROUGH_97S,
      durationSec: 180,
      longestStretchSec: 25,
    });
    expect(feedback.heard).toContain("区切って繰り返してた");
    expect(feedback.nextStep).toContain("前後を2小節ずつ広げて");
  });

  test("a short check leads to playing a little further through", () => {
    const feedback = fallbackFeedback("piano", "小さな世界", {
      ...THROUGH_97S,
      durationSec: 8.6,
      longestStretchSec: 8.6,
    });
    expect(feedback.heard).toContain("短く確かめてた");
    expect(feedback.nextStep).toContain("通してみようか");
  });

  test("without a title nothing is invented", () => {
    const feedback = fallbackFeedback("piano", null, THROUGH_97S);
    expect(feedback.heard).toContain("通しで弾けたね");
    expect(feedback.heard).not.toContain("「");
  });

  test("an unsteady through-play gets a slower-tempo span practice", () => {
    const feedback = fallbackFeedback("piano", "小さな世界", {
      ...THROUGH_97S,
      intervalCv: 0.7,
    });
    expect(feedback.nextStep).toContain("取り出して");
    expect(feedback.nextStep).toContain("ゆっくり3回");
  });
});

describe("buildCoachPrompt: 小さな世界, 97s through-play", () => {
  const prompt = buildCoachPrompt(
    "piano",
    "小さな世界",
    THROUGH_97S,
    PREVIOUS_CHECK,
  );

  test("title and shape lead the material", () => {
    expect(prompt).toContain("曲名（ユーザーが入力した題名。この名前で呼ぶこと）: 「小さな世界」");
    expect(prompt).toContain("練習の形");
    expect(prompt).toContain("通しで弾いた");
    expect(prompt.indexOf("練習の形")).toBeLessThan(
      prompt.indexOf("参考・音名の近似の並び"),
    );
  });

  test("previous same-piece session is in the material", () => {
    expect(prompt).toContain("前回の同じ曲「小さな世界」");
    expect(prompt).toContain("短く確かめた");
  });

  test("note-name listing is explicitly demoted", () => {
    expect(prompt).toContain("音名の羅列を感想にしない");
    expect(prompt).toContain("声かけに音名を並べたり引用したりしない");
  });

  test("next step must turn playing into practice", () => {
    expect(prompt).toContain("「通しで弾けたね」の確認で終わらせない");
    expect(prompt).toContain("ただ弾いた状態から練習に変える");
  });
});

describe("musicalObservation", () => {
  test("both hands become words, not note names", () => {
    const observation = musicalObservation(THROUGH_97S.pitchContour, "piano");
    expect(observation).toContain("両手");
    expect(observation).not.toContain("レ5");
  });

  test("a bare note sequence says nothing rather than reciting", () => {
    expect(musicalObservation("ド4→レ4→ミ4（近似）", "piano")).toBeNull();
    expect(musicalObservation(null, "piano")).toBeNull();
  });
});
