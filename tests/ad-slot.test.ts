// The ad-slot HTML must be embedded statically at build time:
// static/build.mjs reads SCORE_AD_HTML from the environment and
// defines __SCORE_AD_HTML__ into the bundle. Nothing fetches it
// at runtime, and the Space build never carries it.

import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const root = join(import.meta.dir, "..");
const read = (path: string) => readFileSync(join(root, path), "utf8");

describe("ad slot static embedding", () => {
  test("build defines the env HTML into the bundle", () => {
    const build = read("static/build.mjs");
    expect(build).toContain(
      '__SCORE_AD_HTML__: JSON.stringify(process.env.SCORE_AD_HTML ?? "")',
    );
  });

  test("static client reads the defined constant, not the network", () => {
    const api = read("client/src/static-api.ts");
    expect(api).toContain("declare const __SCORE_AD_HTML__: string;");
    expect(api).toContain("export const scoreAdHtml");
    expect(api).not.toContain("fetch(");
  });

  test("space client carries no ad HTML", () => {
    expect(read("client/src/api.ts")).toContain(
      "export const scoreAdHtml: string | null = null;",
    );
  });

  test("pages workflow passes the repository variable at build time", () => {
    expect(read(".github/workflows/pages.yml")).toContain(
      "SCORE_AD_HTML: ${{ vars.SCORE_AD_HTML }}",
    );
  });
});

describe("ad slot frame", () => {
  const app = read("client/src/App.tsx");
  const slot = app.slice(app.indexOf("function AdSlot"), app.indexOf("type Mode"));

  test("full-width responsive breakout is turned off before the loader runs", () => {
    expect(slot).toContain('ins.dataset.fullWidthResponsive = "false"');
  });

  test("host, ins, iframe and wrapper divs are forced to the frame width", () => {
    expect(slot).toContain('set("width", "100%")');
    expect(slot).toContain('set("max-width", "100%")');
    expect(slot).toContain('set("margin-left", "0")');
    expect(slot).toContain('set("margin-right", "0")');
    expect(slot).toContain("[&_iframe]:!w-full");
    expect(slot).toContain("[&_ins]:!w-full");
    expect(slot).toContain("new MutationObserver");
  });

  test("the modal card width is the explicit ad frame", () => {
    expect(slot).toContain("w-[min(720px,100%)]");
  });

  test("the ad is not clipped with overflow hidden", () => {
    expect(slot).not.toContain("overflow-hidden");
  });
});
