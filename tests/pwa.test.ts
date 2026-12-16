// PWA support for the static (GitHub Pages) build only: manifest,
// service worker precaching the app shell, and registration from
// the static entry point. The Space (main) build must not gain
// any of it. Ads are cross-origin and must never be cached.

import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const root = join(import.meta.dir, "..");
const read = (path: string) => readFileSync(join(root, path), "utf8");

describe("manifest", () => {
  const manifest = JSON.parse(read("static/manifest.webmanifest"));

  test("names the app and installs standalone", () => {
    expect(manifest.name).toBe("練習相手");
    expect(manifest.short_name).toBe("練習相手");
    expect(manifest.display).toBe("standalone");
    expect(manifest.theme_color).toMatch(/^#[0-9a-f]{6}$/i);
    expect(manifest.background_color).toMatch(/^#[0-9a-f]{6}$/i);
  });

  test("start_url and scope are relative for the sub-path", () => {
    expect(manifest.start_url).toBe("./");
    expect(manifest.scope).toBe("./");
    expect(manifest.id).toBe("./");
  });

  test("icons are the existing 512px icon plus a 192px one", () => {
    expect(manifest.icons).toContainEqual(
      expect.objectContaining({ src: "./icon.png", sizes: "512x512" }),
    );
    expect(manifest.icons).toContainEqual(
      expect.objectContaining({ src: "./icon-192.png", sizes: "192x192" }),
    );
  });

  test("icon files really are 512x512 and 192x192 PNGs", () => {
    const size = (path: string) => {
      const png = readFileSync(join(root, path));
      expect(png.subarray(1, 4).toString()).toBe("PNG");
      return [png.readUInt32BE(16), png.readUInt32BE(20)];
    };
    expect(size("assets/icon.png")).toEqual([512, 512]);
    expect(size("assets/icon-192.png")).toEqual([192, 192]);
  });
});

describe("static index.html", () => {
  const html = read("static/index.html");

  test("links the manifest, theme colors and apple touch icon", () => {
    expect(html).toContain('<link rel="manifest" href="./manifest.webmanifest" />');
    expect(html).toContain('name="theme-color"');
    expect(html).toContain('<link rel="apple-touch-icon" href="./icon-192.png" />');
    expect(html).toContain('name="apple-mobile-web-app-capable"');
  });
});

describe("service worker", () => {
  const sw = read("static/sw.js");

  test("cache name is versioned by the build stamp", () => {
    expect(sw).toContain('"practice-partner-__CACHE_VERSION__"');
    expect(sw).toContain("const PRECACHE_URLS = __PRECACHE_URLS__;");
    expect(sw).toContain("cache.addAll(PRECACHE_URLS)");
  });

  test("old caches are deleted on activate", () => {
    expect(sw).toContain("caches.delete(name)");
    expect(sw).toContain("name !== CACHE_NAME");
  });

  test("only same-origin GETs are handled, so ads are never cached", () => {
    expect(sw).toContain('request.method !== "GET"');
    expect(sw).toContain("url.origin !== self.location.origin");
  });

  test("navigations fall back to the cached shell offline", () => {
    expect(sw).toContain('request.mode === "navigate"');
    expect(sw).toContain('cache.match("./index.html")');
  });
});

describe("build and registration", () => {
  test("build copies manifest/icons and stamps the service worker", () => {
    const build = read("static/build.mjs");
    expect(build).toContain('"icon-192.png"');
    expect(build).toContain('join(outdir, "manifest.webmanifest")');
    expect(build).toContain('join(outdir, "sw.js")');
    expect(build).toContain('createHash("sha256")');
    expect(build).toContain('"./index.html"');
    expect(build).toContain('"./assets/main.css"');
    expect(build).toContain("`./assets/${jsName}`");
  });

  test("static entry registers the worker relative to the bundle", () => {
    const main = read("static/main.tsx");
    expect(main).toContain('"serviceWorker" in navigator');
    expect(main).toContain('new URL("../sw.js", import.meta.url)');
  });

  test("the Space build carries no PWA wiring", () => {
    expect(read("client/index.html")).not.toContain("manifest.webmanifest");
    expect(read("client/index.html")).not.toContain("serviceWorker");
  });
});
