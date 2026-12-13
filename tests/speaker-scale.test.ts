// Regression test for the quiet-speaker scale recording of
// 2026-12-13 (the user's own debug recording, committed as a test
// fixture with their permission; see tests/README.md).
//
// What was played: a one-octave C major scale up and down,
// ド4→レ4→ミ4→ファ4→ソ4→ラ4→シ4→ド5→シ4→ラ4→ソ4→ファ4→ミ4→レ4→ド4,
// quietly through a small speaker into the phone microphone.
//
// What used to go wrong: the speaker's resonance inflated ミ4's
// 3rd partial until it was detected as a separate note (シ5, and
// at times ミ6 and a subharmonic ミ2), and the legato decay
// between notes was written as rests. The fix strengthened
// harmonic suppression and legato fill; this test pins the
// result so neither regression can come back unnoticed.

import { describe, expect, test } from "bun:test";
import { replayFixture } from "./replay";

const FIXTURE = "speaker-scale-2026-12-13.webm.b64";
const FIXTURE_SHA256 =
  "372f233c04ce1b9f02d636ee7d50f9f6187f0e1b975865e4327a30e9f69bcbb1";

// ド4 レ4 ミ4 ファ4 ソ4 ラ4 シ4 ド5 シ4 ラ4 ソ4 ファ4 ミ4 レ4 ド4
const SCALE_MIDIS = [60, 62, 64, 65, 67, 69, 71, 72, 71, 69, 67, 65, 64, 62, 60];

describe("speaker scale recording (2026-12-13)", () => {
  const { features, fixtureSha256 } = replayFixture(FIXTURE);

  test("fixture is the exact recording it claims to be", () => {
    expect(fixtureSha256).toBe(FIXTURE_SHA256);
  });

  test("detects the 15 scale notes and nothing else", () => {
    expect(features.notes.map((note) => note.midi)).toEqual(SCALE_MIDIS);
  });

  test("no harmonic or subharmonic phantom notes", () => {
    const midis = features.notes.map((note) => note.midi);
    expect(midis).not.toContain(83); // シ5, ミ4's resonating 3rd partial
    expect(midis).not.toContain(88); // ミ6
    expect(midis).not.toContain(40); // ミ2 subharmonic shadow
  });

  test("legato notes run into the next note, with no rest gaps", () => {
    for (let i = 0; i + 1 < features.notes.length; i++) {
      const note = features.notes[i];
      const next = features.notes[i + 1];
      if (!note || !next) throw new Error("note list changed shape");
      // A decay gap written as a rest would show up here as the
      // note ending well before the next attack.
      expect(note.start + note.dur).toBeGreaterThanOrEqual(next.start - 0.06);
    }
  });

  test("contour words carry the whole scale", () => {
    expect(features.pitchContour).toContain(
      "ド4→レ4→ミ4→ファ4→ソ4→ラ4→シ4→ド5→シ4→ラ4→ソ4→ファ4→ミ4→レ4→ド4",
    );
  });

  test("tempo is in the played range", () => {
    expect(features.tempoBpm).not.toBeNull();
    expect(features.tempoBpm ?? 0).toBeGreaterThan(78);
    expect(features.tempoBpm ?? 0).toBeLessThan(92);
  });

  // The meter used to come back null: the accents are even and
  // dragged by the resonating ミ4, so the best 4/4 fit scored
  // 0.141 against a fixed 0.16 threshold and the score was drawn
  // without barlines. Judged relative to this performance, with
  // the ordinary four-grouping prior, it reads as 4/4 — at a
  // confidence that admits the accents said little.
  test("meter reads as 4/4 from the first note, at modest confidence", () => {
    expect(features.meter?.beatsPerBar).toBe(4);
    expect(features.meter?.phase).toBe(0);
    expect(features.meter?.confidence).toBeGreaterThan(0.45);
    expect(features.meter?.confidence).toBeLessThan(0.75);
  });
});
