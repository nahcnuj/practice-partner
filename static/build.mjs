// Static build for GitHub Pages: the same client as the Space, with
// the server replaced by browser storage. Output goes to
// static/dist/ with only relative asset paths, so it works under a
// project-site path such as www.nahcnuj.work/practice-partner/
// without knowing the base path at build time.
//
//   bun run build:static
//
// What differs from the Space bundle:
// - "./api" (imported by App.tsx) is aliased to
//   client/src/static-api.ts: localStorage + IndexedDB instead of
//   server actions, rule-based coaching words instead of a model.
// - "@hatch/space-sdk/client" and ".../fields" are aliased to the
//   small shims in this directory; the SDK is not a dependency of
//   this repository and is not needed here.
// - Tailwind CSS is compiled with the tailwindcss package's own
//   programmatic API (already a devDependency), scanning the client
//   sources for utility candidates the way the SDK build does.

import { compile } from "tailwindcss";
import { createHash } from "node:crypto";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const outdir = join(root, "static", "dist");

const aliasPlugin = {
  name: "static-aliases",
  setup(build) {
    build.onResolve({ filter: /^\.\/api$/ }, (args) => {
      if (args.importer.endsWith(join("client", "src", "App.tsx"))) {
        return { path: join(root, "client", "src", "static-api.ts") };
      }
      return undefined;
    });
    build.onResolve({ filter: /^@hatch\/space-sdk\/client$/ }, () => ({
      path: join(root, "static", "sdk-shim.tsx"),
    }));
    build.onResolve({ filter: /^@hatch\/space-sdk\/fields$/ }, () => ({
      path: join(root, "static", "fields-shim.ts"),
    }));
    // App.tsx imports actionFields with { type: "macro" }, which
    // Bun resolves before plugins see it; rewrite that one import
    // to the shim. The CSS import is compiled separately below
    // (Tailwind), so the bundle gets an empty module for it.
    build.onLoad({ filter: /App\.tsx$/ }, (args) => ({
      contents: readFileSync(args.path, "utf8").replace(
        'import { actionFields } from "@hatch/space-sdk/fields" with { type: "macro" };',
        'import { actionFields } from "../../static/fields-shim";',
      ),
      loader: "tsx",
    }));
    build.onLoad({ filter: /\.css$/ }, () => ({
      contents: "",
      loader: "js",
    }));
  },
};

async function buildCss() {
  const themePath = join(root, "client", "src", "theme.css");
  const compiler = await compile(readFileSync(themePath, "utf8"), {
    base: dirname(themePath),
    loadStylesheet: async (id, base) => {
      const path =
        id === "tailwindcss"
          ? join(root, "node_modules", "tailwindcss", "index.css")
          : id === "tailwindcss-safe-area"
            ? join(root, "node_modules", "tailwindcss-safe-area", "index.css")
            : resolve(base, id);
      return { path, base: dirname(path), content: readFileSync(path, "utf8") };
    },
  });

  // Utility candidates: every whitespace/quote-delimited token in
  // the client and static sources. Over-inclusive on purpose —
  // Tailwind ignores tokens that are not utilities, and conditional
  // class strings are plain literals in this codebase.
  const candidates = new Set();
  const scanDirs = [join(root, "client", "src"), join(root, "static")];
  for (const dir of scanDirs) {
    for (const name of readdirSync(dir)) {
      if (!/\.(tsx?|html)$/.test(name)) continue;
      const text = readFileSync(join(dir, name), "utf8");
      for (const token of text.split(/[\s"'`]+/)) {
        if (token) candidates.add(token);
      }
    }
  }
  return compiler.build([...candidates]);
}

rmSync(outdir, { recursive: true, force: true });
mkdirSync(join(outdir, "assets"), { recursive: true });

const result = await Bun.build({
  entrypoints: [join(root, "static", "main.tsx")],
  outdir: join(outdir, "assets"),
  target: "browser",
  format: "esm",
  minify: true,
  define: {
    "process.env.NODE_ENV": '"production"',
    // Ad-slot HTML injected under the generated score. Set the
    // SCORE_AD_HTML environment variable at build time; empty
    // means no slot is rendered.
    __SCORE_AD_HTML__: JSON.stringify(process.env.SCORE_AD_HTML ?? ""),
  },
  naming: { entry: "main-[hash].js" },
  plugins: [aliasPlugin],
});
if (!result.success) {
  for (const log of result.logs) console.error(log);
  process.exit(1);
}
const jsName = result.outputs[0].path.split("/").pop();

const css = await buildCss();
writeFileSync(join(outdir, "assets", "main.css"), css);

const template = readFileSync(join(root, "static", "index.html"), "utf8");
writeFileSync(
  join(outdir, "index.html"),
  template
    .replace("__MAIN_JS__", `./assets/${jsName}`)
    .replace("__MAIN_CSS__", "./assets/main.css"),
);

// GitHub Pages serves this for unknown paths under the project site;
// the app is a single page, so the same document is the fallback.
copyFileSync(join(outdir, "index.html"), join(outdir, "404.html"));
for (const name of ["icon.png", "icon-192.png", "ogp.png"]) {
  copyFileSync(join(root, "assets", name), join(outdir, name));
}

// PWA: manifest as-is (all paths relative, so the sub-path scope
// works), and the service worker stamped with a cache version
// hashed from the built shell plus the precache list. Any shell
// change therefore produces a new sw.js and a new cache name;
// the worker deletes the old cache on activate.
copyFileSync(
  join(root, "static", "manifest.webmanifest"),
  join(outdir, "manifest.webmanifest"),
);
const precacheUrls = [
  "./",
  "./index.html",
  `./assets/${jsName}`,
  "./assets/main.css",
  "./manifest.webmanifest",
  "./icon.png",
  "./icon-192.png",
];
const cacheVersion = createHash("sha256")
  .update(readFileSync(join(outdir, "assets", jsName)))
  .update(css)
  .update(readFileSync(join(outdir, "index.html")))
  .update(readFileSync(join(outdir, "manifest.webmanifest")))
  .update(readFileSync(join(outdir, "icon.png")))
  .update(readFileSync(join(outdir, "icon-192.png")))
  .digest("hex")
  .slice(0, 16);
writeFileSync(
  join(outdir, "sw.js"),
  readFileSync(join(root, "static", "sw.js"), "utf8")
    .replaceAll("__CACHE_VERSION__", cacheVersion)
    .replaceAll("__PRECACHE_URLS__", JSON.stringify(precacheUrls)),
);

// Keep Pages from running the output through Jekyll.
writeFileSync(join(outdir, ".nojekyll"), "");

if (!existsSync(join(outdir, "index.html"))) {
  console.error("static build produced no index.html");
  process.exit(1);
}
console.log(`static build written to ${outdir} (js: ${jsName})`);
