// Entry point for the static (GitHub Pages) build. Same App as the
// Space; the differences are wired in static/build.mjs (api aliased
// to the browser-only implementation, SDK pieces shimmed) and in
// App.tsx's isStaticBuild flag (chat handoff and auto-update hidden).

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "../client/src/App";
import "../client/src/theme.css";

const queryClient = new QueryClient({
  defaultOptions: {
    queries: { retry: 1, refetchOnWindowFocus: false },
  },
});

// PWA: register the service worker that precaches the app shell
// for offline use. Resolved from this bundle's URL
// (assets/main-<hash>.js) so it works under a sub-path such as
// /practice-partner/ without knowing the base path. Registration
// failure (unsupported browser, file://, …) must never block the
// app itself.
if ("serviceWorker" in navigator) {
  navigator.serviceWorker
    .register(new URL("../sw.js", import.meta.url))
    .catch((error) => console.warn("service worker registration failed", error));
}

const rootEl = document.querySelector<HTMLElement>("[data-static-root]");
if (!rootEl) {
  throw new Error("missing static root element");
}

createRoot(rootEl).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <App />
    </QueryClientProvider>
  </StrictMode>,
);
