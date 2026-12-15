// Stand-ins for the @hatch/space-sdk/client pieces App.tsx uses, for
// the static (GitHub Pages) build where there is no Muse host. The
// static bundler (static/build.mjs) aliases the SDK import to this
// file. Only the layout behaviour the app relies on is reproduced:
// one screen tall, an inner region that either fits or scrolls, and
// a safe-area scrim. Nothing here talks to a server.

import type { CSSProperties, ReactNode } from "react";

export function SafeAreaTopScrim({
  backgroundColor,
}: {
  backgroundColor?: string;
}) {
  return (
    <div
      aria-hidden
      style={{
        position: "fixed",
        inset: "0 0 auto 0",
        height: "env(safe-area-inset-top)",
        backgroundColor,
        zIndex: 40,
        pointerEvents: "none",
      }}
    />
  );
}

function Fill({
  children,
  scroll = false,
  className,
}: {
  children: ReactNode;
  scroll?: boolean;
  className?: string;
}) {
  const style: CSSProperties = {
    flex: "1 1 auto",
    minHeight: 0,
    overflowY: scroll ? "auto" : "hidden",
    WebkitOverflowScrolling: "touch",
  };
  return (
    <div className={className} style={style}>
      {children}
    </div>
  );
}

export function OneScreen({
  children,
  className,
  maxWidth,
}: {
  children: ReactNode;
  className?: string;
  maxWidth?: string;
}) {
  const style: CSSProperties = {
    display: "flex",
    flexDirection: "column",
    height: "100%",
    flex: "1 1 auto",
    minHeight: 0,
    maxWidth,
    marginInline: "auto",
    width: "100%",
    boxSizing: "border-box",
    paddingTop: "env(safe-area-inset-top)",
    paddingBottom: "env(safe-area-inset-bottom)",
  };
  return (
    <div className={className} style={style}>
      {children}
    </div>
  );
}
OneScreen.Fill = Fill;

/** Same contract as the SDK helper: base64 + MIME type of a Blob. */
export async function fileToBase64(
  blob: Blob,
): Promise<{ dataBase64: string; mimeType: string }> {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return { dataBase64: btoa(binary), mimeType: blob.type };
}
