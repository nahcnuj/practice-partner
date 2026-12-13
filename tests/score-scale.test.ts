// The feedback score's standard size (user, 2026-12-13): a bar of
// nothing but quarter notes in 4/4 is sized so about two such bars
// fit a portrait phone's width past the clef and time signature.
// Checked on a landscape screen before, four bars fit and the size
// read as the standard; the basis is the portrait width instead.
// Finer-note bars keep taking the wider spacing their contents
// need at this same scale (scoreLayout), so only the scale itself
// is pinned here.

import { describe, expect, test } from "bun:test";
import { QUARTER_ONLY_BAR_UNITS, scorePxPerUnit } from "../client/src/notation";

// Brace + clefs + time signature + first-note inset, as reserved
// in scorePxPerUnit.
const CLEF_RESERVE_PX = 124;
const quarterBarPx = (viewportW: number) =>
  QUARTER_ONLY_BAR_UNITS * scorePxPerUnit(viewportW);

describe("score standard scale", () => {
  test("portrait phone: about two quarter-only bars fit past the clefs", () => {
    // 390px phone, 20px page padding each side.
    const viewportW = 350;
    const usableW = viewportW - CLEF_RESERVE_PX;
    const barsAcross = usableW / quarterBarPx(viewportW);
    expect(barsAcross).toBeGreaterThan(1.9);
    expect(barsAcross).toBeLessThan(2.1);
  });

  test("wider screens fit more bars instead of blowing the bar up", () => {
    // Landscape / desktop width (the staff column caps at 672px):
    // the bar stays near the portrait size, so more bars fit.
    expect(scorePxPerUnit(672)).toBeLessThanOrEqual(38);
    expect(quarterBarPx(672)).toBeLessThan(quarterBarPx(350) * 1.15);
    expect((672 - CLEF_RESERVE_PX) / quarterBarPx(672)).toBeGreaterThan(4);
  });

  test("narrow phones keep the previous readable size", () => {
    expect(scorePxPerUnit(280)).toBe(31);
    expect(scorePxPerUnit(0)).toBe(scorePxPerUnit(350));
  });

  test("scale never shrinks as the viewport widens", () => {
    let prev = 0;
    for (const width of [280, 320, 350, 390, 430, 540, 672]) {
      const scale = scorePxPerUnit(width);
      expect(scale).toBeGreaterThanOrEqual(prev);
      prev = scale;
    }
  });
});
