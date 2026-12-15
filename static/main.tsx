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
