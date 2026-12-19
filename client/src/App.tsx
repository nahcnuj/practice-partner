import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { OneScreen, SafeAreaTopScrim, fileToBase64 } from "@hatch/space-sdk/client";
import { actionFields } from "@hatch/space-sdk/fields" with { type: "macro" };
import type { Actions } from "../../server/src/actions";
import { api, isStaticBuild, scoreAdHtml, type ApiResponse } from "./api";
import {
DEMO_DURATION_SEC,
ListeningEngine,
estimatePhaseFromNotes,
playDemo,
type FeatureSummary,
type ListenEvent,
type LiveState,
type MeterHint,
} from "./audio";
import {
  GrandStaff,
  PHRASE_PRACTICE_SYSTEM_HEIGHT_PX,
  PHRASE_SCORE_SCALE,
  PHRASE_SYSTEM_HEIGHT_PX,
  SCORE_STAFF_GAP_STEPS,
  type ScoreCaption,
} from "./GrandStaff";
import {
  phraseSystemRanges,
  quantizeNotes,
  sliceQuantizedSystem,
  splitScoreSegments,
  type QuantizedOverlay,
} from "./notation";
import { suggestPhrase, type PhraseSuggestion } from "./phrase";
import { analyzeRecordingUrl, type ReplayResult } from "./replay";
import { summarizeMeasures } from "../../server/src/measures";
import { msUntilNextDailyCheck, shouldRunUpdateCheck } from "../../server/src/updateCheck";
import { APP_VERSION } from "../../server/src/version";

const FIELDS = actionFields<typeof Actions>();

// Ad slot. The HTML comes from the SCORE_AD_HTML environment
// variable, embedded statically into the bundle at static-build
// time; when unset (and always in the Space build) nothing
// renders. The closable form (the records tab) is a modal
// <dialog> with an unmistakable close affordance: a "とじる"
// button under the ad and a ✕ at the top right. It is shown with
// the open attribute (not showModal, which would make the whole
// page inert): the backdrop stops above the bottom tab bar, so
// the tabs stay tappable while the ad is up.
function AdSlot({
  closable = false,
  onClose,
}: {
  closable?: boolean;
  onClose?: () => void;
}) {
  if (!scoreAdHtml) return null;
  // The slot frame is the card's inner width, and the ad must fit
  // inside it. AdSense's full-width-responsive mode deliberately
  // breaks out of its container to the full screen width (fixed
  // pixel widths and negative margins in inline styles), which
  // stylesheet max-width alone cannot hold back. So: turn that
  // mode off before the loader reads the <ins>, and keep forcing
  // width/max-width/margins on the elements the loader inserts,
  // at inline !important priority, so the frame governs the size.
  // The ad is never clipped with overflow:hidden.
  const fitAdToFrame = (host: HTMLElement) => {
    const fit = (el: HTMLElement) => {
      const style = el.style;
      const set = (prop: string, value: string) => {
        if (
          style.getPropertyValue(prop) !== value ||
          style.getPropertyPriority(prop) !== "important"
        ) {
          style.setProperty(prop, value, "important");
        }
      };
      set("width", "100%");
      set("max-width", "100%");
      set("min-width", "0");
      set("margin-left", "0");
      set("margin-right", "0");
    };
    for (const el of Array.from(host.children)) {
      if (el instanceof HTMLElement && el.tagName !== "SCRIPT") fit(el);
    }
    for (const el of Array.from(host.querySelectorAll("ins, iframe, div"))) {
      if (el instanceof HTMLElement) fit(el);
    }
  };
  // Ref callback (no effect): innerHTML alone never executes
  // <script>, so re-create script elements to run the ad loader.
  const mountAd = (host: HTMLDivElement | null) => {
    if (!host || host.dataset.adMounted) return;
    host.dataset.adMounted = "1";
    host.innerHTML = scoreAdHtml;
    for (const ins of Array.from(host.querySelectorAll("ins"))) {
      if (ins.dataset.fullWidthResponsive === "true") {
        ins.dataset.fullWidthResponsive = "false";
      }
    }
    fitAdToFrame(host);
    const observer = new MutationObserver(() => fitAdToFrame(host));
    observer.observe(host, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["style"],
    });
    for (const old of Array.from(host.querySelectorAll("script"))) {
      const script = document.createElement("script");
      for (const attr of Array.from(old.attributes)) {
        script.setAttribute(attr.name, attr.value);
      }
      script.textContent = old.textContent;
      old.replaceWith(script);
    }
    return () => observer.disconnect();
  };
  const ad = (
    <div
      ref={mountAd}
      className="relative min-h-0 w-full max-w-full min-w-0 flex-1 [&>*]:!mx-0 [&>*]:!w-full [&>*]:!max-w-full [&>*]:!min-w-0 [&_div]:!mx-0 [&_div]:!w-full [&_div]:!max-w-full [&_div]:!min-w-0 [&_iframe]:!mx-0 [&_iframe]:!block [&_iframe]:!w-full [&_iframe]:!max-h-full [&_iframe]:!max-w-full [&_iframe]:!min-w-0 [&_ins]:!mx-0 [&_ins]:!block [&_ins]:!h-full [&_ins]:!w-full [&_ins]:!max-h-full [&_ins]:!max-w-full [&_ins]:!min-w-0"
    />
  );
  if (!closable) {
    return (
      <div
        aria-label="広告"
        className="relative mx-auto mt-3 flex min-h-0 w-full max-w-[720px] min-w-0 flex-1"
      >
        {ad}
      </div>
    );
  }
  return (
    <div
      className="fixed inset-x-0 top-0 z-40 flex items-center justify-center bg-black/40 px-5"
      style={{ bottom: "calc(76px + env(safe-area-inset-bottom))" }}
      onClick={onClose}
    >
      <dialog
        open
        aria-label="広告"
        className="relative m-0 box-border flex max-h-full w-[min(720px,100%)] max-w-[720px] min-w-0 flex-col rounded-3xl border-0 bg-[var(--surface)] p-4 text-[var(--text)] shadow-xl"
        onClick={(event) => event.stopPropagation()}
        onCancel={onClose}
      >
        {/* Header row reserves card margin for the ✕ so it never
            sits on top of the ad. */}
        <div className="flex h-11 shrink-0 items-center justify-end">
          <button
            type="button"
            aria-label="広告をとじる"
            onClick={onClose}
            className="flex h-11 w-11 items-center justify-center rounded-full bg-[var(--surface-2)] text-xl leading-none text-[var(--dim)]"
          >
            {"\u2715\uFE0E"}
          </button>
        </div>
        {ad}
        <button
          type="button"
          onClick={onClose}
          className="mt-2 min-h-11 w-full shrink-0 rounded-full bg-[var(--surface-2)] px-4 text-sm font-medium text-[var(--dim)]"
        >
          とじる
        </button>
      </dialog>
    </div>
  );
}

type Mode = "piano" | "band" | "voice" | "other";
type Phase = "idle" | "requesting" | "listening" | "thinking" | "feedback" | "micError";
type Session = ApiResponse<typeof api, "listSessions">["sessions"][number];
type Feedback = ApiResponse<typeof api, "finishSession">["feedback"];
type Recording = ApiResponse<typeof api, "listRecordings">["recordings"][number];
type SongMeter = NonNullable<
  ApiResponse<typeof api, "listSessions">["songs"][number]["meter"]
>;
type ShareState = "idle" | "sending" | "sent" | "error";
type UpdateState = ApiResponse<typeof api, "checkForUpdate">["state"];
// Recording lifecycle, shown on screen whenever it is not idle
// so it is always clear whether the microphone audio is being kept.
type RecordingState =
  | "idle"
  | "recording"
  | "capped"
  | "saving"
  | "saved"
  | "error"
  | "unavailable";

// Mid-practice verbalization: words arrive without stopping the listening,
// either at a phrase break (a few seconds of silence after real playing)
// or after this much continuous playing, whichever comes first.
const SEGMENT_MAX_SEC = 45;
const SEGMENT_BREAK_SILENCE_SEC = 3.2;
const SEGMENT_MIN_ONSETS = 6;
const SEGMENT_MIN_SEC = 4.5;

interface SegmentWords {
  id: number;
  index: number;
  feedback: Feedback;
  features: FeatureSummary;
}

function formatDuration(sec: number): string {
  if (sec < 90) return `約${Math.round(sec)}秒`;
  const min = Math.floor(sec / 60);
  const rest = Math.round(sec % 60);
  return rest > 0 ? `約${min}分${rest}秒` : `約${min}分`;
}

function formatClock(sec: number): string {
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  return `${m}:${String(s).padStart(2, "0")}`;
}

const MODE_OPTIONS: { value: Mode; label: string }[] = [
  { value: "piano", label: "ピアノ" },
  { value: "band", label: "軽音楽" },
  { value: "voice", label: "声・発声" },
  { value: "other", label: "その他" },
];

const MODE_LABEL: Record<Mode, string> = {
  piano: "ピアノ",
  band: "軽音楽",
  voice: "声・発声",
  other: "その他",
};

// "チャットで話す" handoff state. Delivery is only claimed once the
// background agent confirms it reached the chat; until then it stays
// "sending", and a failure (or a long silence) is shown with a re-send.
function useChatShare() {
  const [state, setState] = useState<ShareState>("idle");
  const [error, setError] = useState<string | null>(null);
  const timerRef = useRef<number | null>(null);
  useEffect(
    () => () => {
      if (timerRef.current != null) window.clearInterval(timerRef.current);
    },
    [],
  );
  const reset = useCallback(() => {
    if (timerRef.current != null) window.clearInterval(timerRef.current);
    timerRef.current = null;
    setState("idle");
    setError(null);
  }, []);
  const send = useCallback((sessionId: number) => {
    if (timerRef.current != null) window.clearInterval(timerRef.current);
    setState("sending");
    setError(null);
    const startedAt = Date.now();
    api
      .shareSessionToChat({ id: sessionId })
      .then((data) => {
        if (!data.ok || !data.attemptId) {
          setState("error");
          setError(data.error ?? "チャットへ渡せなかった。もう一度送ってみて。");
          return;
        }
        const attemptId = data.attemptId;
        timerRef.current = window.setInterval(() => {
          if (Date.now() - startedAt > 600_000) {
            if (timerRef.current != null) window.clearInterval(timerRef.current);
            timerRef.current = null;
            setState("error");
            setError("届いたかどうか確認できなかった。もう一度送れるよ。");
            return;
          }
          api
            .getChatShareStatus({ attemptId })
            .then((status) => {
              if (status.status === "delivered") {
                if (timerRef.current != null) window.clearInterval(timerRef.current);
                timerRef.current = null;
                setState("sent");
              } else if (status.status === "failed" || status.status === "unknown") {
                if (timerRef.current != null) window.clearInterval(timerRef.current);
                timerRef.current = null;
                setState("error");
                setError("チャットに届かなかったみたい。もう一度送ってみて。");
              }
            })
            .catch(() => undefined);
        }, 3000);
      })
      .catch(() => {
        setState("error");
        setError("チャットへ渡せなかった。もう一度送ってみて。");
      });
  }, []);
  return { state, error, send, reset };
}

export function App() {
  const queryClient = useQueryClient();
  const sessionsQuery = useQuery({
    queryKey: ["sessions"],
    queryFn: () => api.listSessions({ limit: 30 }),
  });
  const recordingsQuery = useQuery({
    queryKey: ["recordings"],
    queryFn: () => api.listRecordings({ limit: 50 }),
  });
  // The display state is fetched independently of the check: a
  // failed or slow check must never hide the installed version or
  // an update we already heard about. Every fetch of this query
  // forces a fresh look; the wake/morning scheduler below
  // invalidates it when it is time to look again.
  const updateQuery = useQuery({
    queryKey: ["update"],
    // The static (GitHub Pages) build has no Muse to request an
    // update from; reloading the page is the update there.
    enabled: !isStaticBuild,
    queryFn: async () => {
      try {
        return await api.checkForUpdate({ force: true });
      } catch {
        // Keep the last known version and any announced update on
        // screen even when the check itself cannot run.
        return api.getUpdateState({});
      }
    },
    staleTime: 60 * 1000,
    retry: false,
  });
  const displayVersion = updateQuery.data?.state.currentVersion ?? APP_VERSION;

  // A Space is often opened once and left in a tab. Alongside the
  // forced check on open, look again when it wakes from a
  // background tab and at 9:00 local time each day. If it was
  // closed at 9:00, the forced check on the next open catches up.
  useEffect(() => {
    if (isStaticBuild) return;
    const refresh = () => void queryClient.invalidateQueries({ queryKey: ["update"] });
    const onWake = () => {
      if (document.visibilityState !== "visible") return;
      const cached = queryClient.getQueryData<{ state: UpdateState }>(["update"])?.state;
      if (
        shouldRunUpdateCheck({
          force: false,
          lastCheckedAt: cached?.lastCheckedAt ?? null,
          checkError: cached?.checkError ?? null,
        })
      ) {
        refresh();
      }
    };
    let timer = 0;
    const scheduleNextMorning = () => {
      timer = window.setTimeout(() => {
        void queryClient.invalidateQueries({ queryKey: ["update"] });
        scheduleNextMorning();
      }, msUntilNextDailyCheck(new Date()));
    };
    scheduleNextMorning();
    window.addEventListener("focus", onWake);
    document.addEventListener("visibilitychange", onWake);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener("focus", onWake);
      document.removeEventListener("visibilitychange", onWake);
    };
  }, [queryClient]);
  const recordings = recordingsQuery.data?.recordings ?? [];
  const sessions = sessionsQuery.data?.sessions ?? [];
  const songs = sessionsQuery.data?.songs ?? [];
  const lastSession = sessions[0] ?? null;
  const todaySec = sessions
    .filter((s) => new Date(s.createdAt).toDateString() === new Date().toDateString())
    .reduce((sum, s) => sum + s.durationSec, 0);

  const [tab, setTab] = useState<"practice" | "records">("practice");
  const [recordsAdOpen, setRecordsAdOpen] = useState(false);
  const openRecords = () => {
    setRecordsAdOpen(true);
    setTab("records");
  };
  const [phase, setPhase] = useState<Phase>("idle");
  const [mode, setMode] = useState<Mode>("piano");
  const [memo, setMemo] = useState("");
  const [songsOpen, setSongsOpen] = useState(false);
  const [bubble, setBubble] = useState<string | null>(null);
  const [live, setLive] = useState<LiveState | null>(null);
  // The last heard stretch, frozen on the pitch bar after finishing so
  // the bar does not blank out under the feedback card.
  const [finalLive, setFinalLive] = useState<LiveState | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [micError, setMicError] = useState<string | null>(null);
  const [result, setResult] = useState<{
    feedback: Feedback;
    features: FeatureSummary;
    source: "mic" | "demo";
    saved: boolean;
    sessionId: number | null;
    measureSummary: string | null;
    memo: string | null;
  } | null>(null);
  const [correctionBusy, setCorrectionBusy] = useState(false);
  const [correctionNotice, setCorrectionNotice] = useState<string | null>(null);
  const [pendingFeatures, setPendingFeatures] = useState<{
    features: FeatureSummary;
    source: "mic" | "demo";
  } | null>(null);
  const [segments, setSegments] = useState<SegmentWords[]>([]);
  // Imagined phrase chosen as the next step: its notation stays
  // on the practice screen while listening, so the phrase itself
  // is what is being practiced, not just words about it.
  const [targetPhrase, setTargetPhrase] = useState<PhraseSuggestion | null>(null);
  // Recording always runs with a mic session (no on/off
  // toggle); the on-screen indicator shows it throughout, and
  // the saved file can be played, downloaded, or deleted in
  // the records tab.
  const [recordingState, setRecordingState] = useState<RecordingState>("idle");
  const [savedRecordingId, setSavedRecordingId] = useState<number | null>(null);
  const [verbalizing, setVerbalizing] = useState(false);
  const [failedSegment, setFailedSegment] = useState<FeatureSummary | null>(null);
  const chatShare = useChatShare();
  const shareState = chatShare.state;
  const shareError = chatShare.error;

  const audioCtxRef = useRef<AudioContext | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const engineRef = useRef<ListeningEngine | null>(null);
  const demoRef = useRef<{ stop: () => void } | null>(null);
  const demoTimerRef = useRef<number | null>(null);
  const sourceRef = useRef<"mic" | "demo">("mic");
  const verbalizingRef = useRef(false);
  const segmentIndexRef = useRef(0);
  const lastSegmentAttemptRef = useRef(-100);
  const runIdRef = useRef(0);
  const segmentsRef = useRef<SegmentWords[]>([]);
  segmentsRef.current = segments;
  const liveRef = useRef<LiveState | null>(null);
  liveRef.current = live;
  const recorderRef = useRef<MediaRecorder | null>(null);
  const recordingChunksRef = useRef<Blob[]>([]);
  const recordingStartedAtRef = useRef(0);
  const recordingCapTimerRef = useRef<number | null>(null);
  const pendingRecordingRef = useRef<{
    blob: Blob;
    durationSec: number;
    sessionId: number | null;
  } | null>(null);
  const finishingRef = useRef(false);

  const invalidate = useCallback(async () => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ["sessions"] }),
      queryClient.invalidateQueries({ queryKey: ["recordings"] }),
    ]);
  }, [queryClient]);

  const songsRef = useRef(songs);
  songsRef.current = songs;
  // A taught meter correction applies to the song's past
  // sessions too. The correction panel does that when the
  // player teaches it in the app; this covers a correction
  // recorded another way (the player said 「この曲は2/2だ」 in
  // chat) — on load, past sessions of a corrected song that
  // have not been re-derived yet are re-analysed from their
  // recordings and updated once. After that their meter
  // is marked corrected with a re-derived summary, so this
  // never runs for them again.
  const autoRepairRef = useRef<Set<number>>(new Set());
  useEffect(() => {
    if (!sessionsQuery.data || !recordingsQuery.data) return;
    const taughtByMemo = new Map(
      songs.filter((song) => song.meter).map((song) => [song.memo, song.meter]),
    );
    if (taughtByMemo.size === 0) return;
    const pending = sessions.filter((session) => {
      if (!session.memo || !taughtByMemo.has(session.memo)) return false;
      if (autoRepairRef.current.has(session.id)) return false;
      const rederived =
        session.meter?.corrected &&
        (session.measureSummary?.includes("教えてもらった拍子") ?? false);
      if (rederived) return false;
      // Without a recording there is nothing to re-derive from;
      // once the corrected meter is recorded, leave it alone.
      const hasRecording = recordings.some(
        (entry) => entry.sessionId === session.id,
      );
      if (!hasRecording && session.meter?.corrected) return false;
      return true;
    });
    if (pending.length === 0) return;
    for (const session of pending) autoRepairRef.current.add(session.id);
    void (async () => {
      let repaired = 0;
      for (const session of pending) {
        const taught = session.memo ? taughtByMemo.get(session.memo) : null;
        if (!taught) continue;
        const recording =
          recordings.find((entry) => entry.sessionId === session.id) ?? null;
        try {
          await applyCorrectionToPastSession(
            session,
            recording,
            {
              beatsPerBar: taught.beatsPerBar,
              beatUnit: taught.beatUnit,
              label: taught.label,
            },
            taught.pickupBeats,
          );
          repaired += 1;
        } catch {
          // Leave it for the correction panel in the records tab.
        }
      }
      if (repaired > 0) await invalidate();
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sessionsQuery.data, recordingsQuery.data]);

  const modeRef = useRef(mode);
  modeRef.current = mode;
  const memoRef = useRef(memo);
  memoRef.current = memo;
  const targetPhraseRef = useRef<PhraseSuggestion | null>(targetPhrase);
  targetPhraseRef.current = targetPhrase;

  // Upload the finished recording, linked to its session when
  // one was saved. Kept in a ref until it succeeds so a failed
  // upload can be retried from the screen instead of losing the
  // very audio that was meant to be kept.
  const uploadRecording = useCallback(
    async (sessionId: number | null) => {
      const pending = pendingRecordingRef.current;
      if (!pending) return;
      pending.sessionId = sessionId ?? pending.sessionId;
      setRecordingState("saving");
      try {
        const { dataBase64, mimeType } = await fileToBase64(pending.blob);
        const data = await api.saveRecording({
          sessionId: pending.sessionId,
          dataBase64,
          mimeType: mimeType || pending.blob.type || "audio/webm",
          durationSec: pending.durationSec,
        });
        if (!data.ok || !data.recording) throw new Error(data.error ?? "save failed");
        pendingRecordingRef.current = null;
        setSavedRecordingId(data.recording.id);
        setRecordingState("saved");
        void invalidate();
      } catch {
        setRecordingState("error");
      }
    },
    [invalidate],
  );

  const stopRecorder = useCallback((): Promise<Blob | null> => {
    if (recordingCapTimerRef.current != null) {
      window.clearTimeout(recordingCapTimerRef.current);
      recordingCapTimerRef.current = null;
    }
    const recorder = recorderRef.current;
    recorderRef.current = null;
    if (!recorder || recorder.state === "inactive") {
      return Promise.resolve(
        recordingChunksRef.current.length > 0
          ? new Blob(recordingChunksRef.current, {
              type: recorder?.mimeType || "audio/webm",
            })
          : null,
      );
    }
    return new Promise((resolve) => {
      recorder.onstop = () => {
        resolve(
          recordingChunksRef.current.length > 0
            ? new Blob(recordingChunksRef.current, {
                type: recorder.mimeType || "audio/webm",
              })
            : null,
        );
      };
      try {
        recorder.stop();
      } catch {
        resolve(null);
      }
    });
  }, []);

  const finishMutation = useMutation({
    mutationFn: (args: { features: FeatureSummary; source: "mic" | "demo" }) =>
      api.finishSession({
        source: args.source,
        mode: modeRef.current,
        memo: memoRef.current.trim() ? memoRef.current.trim() : null,
        features: args.features,
        targetPhrase: targetPhraseRef.current
          ? {
              label: targetPhraseRef.current.label,
              startBar: targetPhraseRef.current.startBar,
              endBar: targetPhraseRef.current.endBar,
            }
          : null,
      }),
    onSuccess: (data, args) => {
      setResult({
        feedback: data.feedback,
        features: args.features,
        source: args.source,
        saved: data.saved,
        sessionId: data.session?.id ?? null,
        measureSummary: data.measureSummary,
        memo: memoRef.current.trim() ? memoRef.current.trim() : null,
      });
      setCorrectionNotice(null);
      setPendingFeatures(null);
      chatShare.reset();
      setPhase("feedback");
      setBubble(null);
      void invalidate();
      void uploadRecording(data.session?.id ?? null);
    },
    onError: (_error, args) => {
      setPendingFeatures(args);
      setPhase("idle");
      setNotice("声かけを作るところでつまずいてしまった。もう一度試すと、聴いた内容から言葉にできるよ。");
      // Keep the recording even if the words failed.
      void uploadRecording(null);
    },
  });

  // One manual handoff to chat, only when the user taps for it (see
  // useChatShare). Segments are never sent automatically.

  // Ask for words about the segment just heard, while the microphone and
  // the engine keep running. The segment boundary moves either way, so
  // playing during the wait belongs to the next segment.
  const verbalize = useCallback((features: FeatureSummary) => {
    if (verbalizingRef.current) return;
    verbalizingRef.current = true;
    setVerbalizing(true);
    setFailedSegment(null);
    segmentIndexRef.current += 1;
    const index = segmentIndexRef.current;
    const runId = runIdRef.current;
    const previous = segmentsRef.current[segmentsRef.current.length - 1];
    api
      .verbalizeSegment({
        mode: modeRef.current,
        memo: memoRef.current.trim() ? memoRef.current.trim() : null,
        features,
        segmentIndex: index,
        previousNextStep: previous ? previous.feedback.nextStep : null,
      })
      .then((data) => {
        if (runIdRef.current !== runId) return; // session already ended
        setSegments((prev) => [...prev, { id: index, index, feedback: data.feedback, features }]);
        setBubble(data.feedback.closing);
      })
      .catch(() => {
        if (runIdRef.current !== runId) return;
        setFailedSegment(features);
      })
      .finally(() => {
        verbalizingRef.current = false;
        setVerbalizing(false);
      });
  }, []);

  const verbalizeNow = useCallback(() => {
    const engine = engineRef.current;
    if (!engine || verbalizingRef.current) return;
    const features = engine.takeSegment();
    if (!features) {
      setBubble("もう少し聴かせて。あと少しで言葉にできるよ。");
      return;
    }
    verbalize(features);
  }, [verbalize]);

  const cleanupAudio = useCallback(() => {
    if (demoTimerRef.current != null) {
      window.clearTimeout(demoTimerRef.current);
      demoTimerRef.current = null;
    }
    if (recordingCapTimerRef.current != null) {
      window.clearTimeout(recordingCapTimerRef.current);
      recordingCapTimerRef.current = null;
    }
    demoRef.current?.stop();
    demoRef.current = null;
    streamRef.current?.getTracks().forEach((track) => track.stop());
    streamRef.current = null;
    const ctx = audioCtxRef.current;
    audioCtxRef.current = null;
    if (ctx && ctx.state !== "closed") void ctx.close().catch(() => undefined);
  }, []);

  useEffect(() => cleanupAudio, [cleanupAudio]);

  const handleEvent = useCallback((event: ListenEvent) => {
    if (event.kind === "sound") {
      setBubble("うん、聴こえてる。そのままどうぞ。");
    } else if (event.kind === "flow") {
      setBubble(event.text);
    } else if (event.kind === "resume") {
      setBubble("戻ってきたね。その調子。");
    }
  }, []);

  // Automatic verbalization while listening continues: at a phrase break,
  // or after a good stretch of continuous playing. No tap needed.
  useEffect(() => {
    if (phase !== "listening" || !live || verbalizingRef.current) return;
    const phraseBreak =
      live.silenceSec >= SEGMENT_BREAK_SILENCE_SEC &&
      live.segmentOnsetCount >= SEGMENT_MIN_ONSETS &&
      live.segmentSec >= SEGMENT_MIN_SEC;
    const longStretch =
      live.segmentSec >= SEGMENT_MAX_SEC && live.segmentOnsetCount >= SEGMENT_MIN_ONSETS;
    if (!phraseBreak && !longStretch) return;
    if (live.elapsedSec - lastSegmentAttemptRef.current < 3) return;
    lastSegmentAttemptRef.current = live.elapsedSec;
    const features = engineRef.current?.takeSegment();
    if (features) verbalize(features);
  }, [live, phase, verbalize]);

  const finishListening = useCallback(async () => {
    const engine = engineRef.current;
    if (!engine || finishingRef.current) return;
    finishingRef.current = true;
    engineRef.current = null;
    runIdRef.current += 1; // a segment still being worded is superseded by the whole-session words
    const features = engine.stop();
    const source = sourceRef.current;
    setFinalLive(liveRef.current);
    // Stop the recorder before the microphone tracks close,
    // and keep the blob until it is uploaded with its session id.
    const recordingBlob = source === "mic" ? await stopRecorder() : null;
    if (recordingBlob && recordingBlob.size > 0) {
      pendingRecordingRef.current = {
        blob: recordingBlob,
        durationSec: Math.max(
          0,
          (Date.now() - recordingStartedAtRef.current) / 1000,
        ),
        sessionId: null,
      };
    }
    cleanupAudio();
    setLive(null);
    finishingRef.current = false;

    // Even a short, quiet test counts: two detected notes are
    // enough for words. Only a session with essentially no musical
    // sound (touch noise alone is filtered out before this point)
    // gets the "couldn't hear" notice.
    const heardEnough =
      features.notes.length >= 2 ||
      (features.onsetCount >= 3 && features.durationSec >= 3);
    if (!heardEnough) {
      setPhase("idle");
      setBubble(null);
      setNotice(
        source === "mic"
          ? "音がほとんど拾えなかったみたい。スマホをスピーカーや楽器の近くに置いて、もう一度聴かせてみて。小さな音でも大丈夫だよ。"
          : "もう少し長く聴くと、声かけができるよ。",
      );
      // A detection miss is exactly what the recording is
      // for: save it unlinked so it can be checked afterwards.
      void uploadRecording(null);
      return;
    }
    setNotice(null);
    setPhase("thinking");
    setBubble("うん、聴いたよ。少し言葉にするね。");
    finishMutation.mutate({ features, source });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cleanupAudio, stopRecorder, uploadRecording]);

  const startListening = useCallback(
    async (source: "mic" | "demo", keepTargetPhrase = false) => {
      if (!keepTargetPhrase) setTargetPhrase(null);
      setNotice(null);
      setMicError(null);
      setResult(null);
      setLive(null);
      setFinalLive(null);
      setSegments([]);
      setFailedSegment(null);
      setRecordingState("idle");
      setSavedRecordingId(null);
      pendingRecordingRef.current = null;
      chatShare.reset();
      segmentIndexRef.current = 0;
      lastSegmentAttemptRef.current = -100;
      runIdRef.current += 1;
      sourceRef.current = source;
      setPhase("requesting");
      setBubble(source === "mic" ? "マイクを開くね…" : "デモの音を流すね。聴いてみるよ。");

      try {
        const AudioCtor =
          window.AudioContext ??
          (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
        if (!AudioCtor) throw new Error("no-audio-context");
        // Listen at 48 kHz where the browser allows it: the
        // detector is tuned and tested at that rate, and at a
        // device-default 44.1 kHz the same playing can read at a
        // different tempo, which would move every measure number.
        let ctx: AudioContext;
        try {
          ctx = new AudioCtor({ sampleRate: 48000 });
        } catch {
          ctx = new AudioCtor();
        }
        audioCtxRef.current = ctx;
        await ctx.resume();

        const analyser = ctx.createAnalyser();
        analyser.fftSize = 8192; // long window: bass semitones need the frequency resolution
        analyser.smoothingTimeConstant = 0.55;
        // Keep faint harmonic peaks visible in the spectrum instead
        // of clipped at the default -100dB floor: tonality judging
        // for quiet speaker playing reads those peaks.
        analyser.minDecibels = -115;
        const input = ctx.createGain();
        // Makeup gain for the microphone only, so quiet playing
        // through a small speaker clears the detector's absolute
        // floors. It scales room and touch noise equally; those
        // are rejected by spectral shape, not loudness. The demo
        // path is unchanged.
        input.gain.value = source === "mic" ? 2 : 1;
        input.connect(analyser);
        const monitor = ctx.createGain();
        monitor.gain.value = source === "demo" ? 0.85 : 0;
        analyser.connect(monitor);
        monitor.connect(ctx.destination);

        if (source === "mic") {
          if (!navigator.mediaDevices?.getUserMedia) throw new Error("no-mic-api");
          // Browser noise suppression / AGC stay off: they are tuned
          // for speech and eat quiet sustained notes or pump the
          // dynamics. Touch noise is removed by the engine's own
          // tonality judging instead, which knows what a note's
          // harmonic structure looks like.
          const stream = await navigator.mediaDevices.getUserMedia({
            audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false },
          });
          streamRef.current = stream;
          const micSource = ctx.createMediaStreamSource(stream);
          micSource.connect(input);

          // Recording of the raw microphone audio always
          // runs with a mic session. The indicator in the status
          // line shows it for the whole session; the file is
          // saved with the session record at the end and can be
          // played, downloaded, or deleted in the records tab.
          try {
            if (typeof MediaRecorder === "undefined") {
              throw new Error("no-media-recorder");
            }
            const mimeType = [
              "audio/webm;codecs=opus",
              "audio/webm",
              "audio/mp4",
              "audio/ogg;codecs=opus",
            ].find((candidate) => MediaRecorder.isTypeSupported(candidate));
            const recorder = new MediaRecorder(stream, {
              ...(mimeType ? { mimeType } : {}),
              audioBitsPerSecond: 48000,
            });
            recordingChunksRef.current = [];
            recorder.ondataavailable = (event) => {
              if (event.data.size > 0) recordingChunksRef.current.push(event.data);
            };
            recorderRef.current = recorder;
            recordingStartedAtRef.current = Date.now();
            recorder.start(1000);
            setRecordingState("recording");
            // Cap the recording file at 40 minutes; listening itself
            // continues either way.
            recordingCapTimerRef.current = window.setTimeout(() => {
              void stopRecorder().then((blob) => {
                if (blob && blob.size > 0) {
                  pendingRecordingRef.current = {
                    blob,
                    durationSec: 40 * 60,
                    sessionId: null,
                  };
                }
                setRecordingState("capped");
              });
            }, 40 * 60 * 1000);
          } catch {
            recorderRef.current = null;
            setRecordingState("unavailable");
          }
        }

        // Both hands / chords are detected polyphonically, except
        // in voice practice where one sung line's harmonics would
        // be mistaken for extra notes. The demo is piano, so it
        // always listens polyphonically. Touch-noise rejection is
        // relaxed only for band practice, where percussive sounds
        // are the music rather than noise.
        const engine = new ListeningEngine(
          analyser,
          ctx.sampleRate,
          () => ctx.currentTime,
          handleEvent,
          setLive,
          {
            polyphonic: source === "demo" || modeRef.current !== "voice",
            touchReject: source === "demo" || modeRef.current !== "band",
            // A meter taught for this song is the reading from
            // the start, not something to re-estimate away.
            meterHint: ((): MeterHint | null => {
              const title = memoRef.current.trim();
              const taught = title
                ? songsRef.current.find((song) => song.memo === title)?.meter
                : null;
              return taught
                ? {
                    beatsPerBar: taught.beatsPerBar,
                    beatUnit: taught.beatUnit,
                    pickupBeats: taught.pickupBeats,
                  }
                : null;
            })(),
          },
        );
        engineRef.current = engine;
        engine.start();
        setPhase("listening");
        setBubble(
          source === "mic"
            ? "聴いてるよ。小さな音でも大丈夫。そのままどうぞ。"
            : "デモ演奏を聴いてるよ。止めずに、途中の切れ目でも言葉にするね。",
        );

        if (source === "demo") {
          demoRef.current = playDemo(ctx, input);
          demoTimerRef.current = window.setTimeout(() => void finishListening(), DEMO_DURATION_SEC * 1000);
        }
      } catch (error) {
        cleanupAudio();
        engineRef.current = null;
        const name = error instanceof DOMException ? error.name : "";
        setPhase("micError");
        setBubble(null);
        setMicError(
          name === "NotAllowedError" || name === "SecurityError"
            ? "マイクの許可が出なかったみたい。ブラウザやアプリの設定で、この画面のマイクを許可してからもう一度試してみて。"
            : name === "NotFoundError"
              ? "マイクが見つからなかった。端末のマイクが使えるか確認してみて。"
              : "マイクを開けなかった。少し置いてもう一度試すか、下のデモで雰囲気だけ見てみて。",
        );
      }
    },
    [cleanupAudio, finishListening, handleEvent, stopRecorder],
  );

  const cancelListening = useCallback(() => {
    setTargetPhrase(null);
    engineRef.current?.stop();
    engineRef.current = null;
    runIdRef.current += 1;
    setSegments([]);
    setFailedSegment(null);
    // Cancelling discards the recording too.
    void stopRecorder();
    recordingChunksRef.current = [];
    pendingRecordingRef.current = null;
    setRecordingState("idle");
    cleanupAudio();
    setLive(null);
    setFinalLive(null);
    setBubble(null);
    setPhase("idle");
  }, [cleanupAudio, stopRecorder]);

  // The greeting never leads with a number, and never assumes an
  // instrument verb: voice practice is not 弾く. It follows the mode
  // the user has selected, so picking 声・発声 changes the words too.
  const idleBubble =
    todaySec >= 60
      ? mode === "voice"
        ? "今日ももう声を出したね。続きでも、短くても。"
        : "今日ももう練習したね。続きでも、短くても。"
      : lastSession
        ? mode === "voice"
          ? "おかえり。今日は短くても大丈夫。声を聴かせて。"
          : "おかえり。今日は短くても大丈夫。聴かせて。"
        : "はじめまして。好きなところだけでも。聴かせて。";

  const latestSegment = segments[segments.length - 1] ?? null;
  const barLive = live ?? finalLive;
  const currentRecording =
    recordings.find((recording) => recording.id === savedRecordingId) ??
    (result?.sessionId != null
      ? recordings.find((recording) => recording.sessionId === result.sessionId)
      : undefined) ??
    null;
  const orphanRecordings = recordings.filter(
    (recording) =>
      recording.sessionId == null ||
      !sessions.some((session) => session.id === recording.sessionId),
  );

  // Feedback only: quantized noteheads over the raw bar, on the
  // estimated beat grid. Wording keeps it an estimate; a meter
  // reading with weak accent support is named as the ordinary
  // grouping it leans on, not as a finding.
  const quantized = useMemo(
    () => (phase === "feedback" && result ? quantizeNotes(result.features) : null),
    [phase, result],
  );
  // Next step as a phrase to practice, notation shown: imagined
  // from what was played (retake / hesitation / mountain /
  // repeated figure), never claimed as the score itself.
  const phraseSuggestion = useMemo(
    () => (phase === "feedback" && result ? suggestPhrase(result.features, mode) : null),
    [phase, result],
  );
  const targetQuantized = useMemo(() => {
    if (!targetPhrase) return null;
    const quantized = quantizeNotes(targetPhrase.features, {
      barNumberOffset: targetPhrase.startBar - 1,
    });
    // Partial practice starts slow: no tempo mark to chase.
    return quantized ? { ...quantized, showTempoMark: false } : null;
  }, [targetPhrase]);
  // Short summary always visible, reading notes folded behind
  // it (ScoreCaption): on a phone the full explanation ran to
  // seven lines under the score.
  const staffCaption: ScoreCaption | null =
    phase === "feedback" && result
      ? quantized && result.features.tempoBpm != null
        ? {
            summary:
              quantized.beatsPerBar != null && result.features.meter
                ? result.features.meter.corrected
                  ? `推定テンポ BPM ${Math.round(result.features.tempoBpm)}、教えてもらった ${meterLabelOf(result.features.meter)} 拍子で書いたよ。横にスクロールして辿れるよ。`
                  : result.features.meter.confidence >= 0.6
                    ? `推定テンポ BPM ${Math.round(result.features.tempoBpm)}・${meterLabelOf(result.features.meter)} 拍子の推定で書いた目安だよ。横にスクロールして辿れるよ。`
                    : `推定テンポ BPM ${Math.round(result.features.tempoBpm)}、拍子は手がかりが弱く ${meterLabelOf(result.features.meter)} として区切った目安だよ。横にスクロールして辿れるよ。`
                : `推定テンポ BPM ${Math.round(result.features.tempoBpm)} で書いた目安だよ。拍子を読み取れなかったので小節線はないよ。`,
            detail: `テンポは4分音符で BPM ${Math.round(result.features.tempoBpm)}${result.features.meter?.beatUnit === 2 ? `（2分音符の拍では約 ${Math.round(result.features.tempoBpm / 2)}）` : ""}の推定で、その拍に合わせて書いてあるよ。${
              quantized.beatsPerBar != null && result.features.meter
                ? result.features.meter.corrected
                  ? ""
                  : "拍子が違っていたら下で直せるよ。"
                : "下で拍子を教えてもらえれば、その拍子で書き直すよ。"
            }${quantized.beatsPerBar != null ? "小節番号は譜表の上に書いてあるよ（最初の完全な小節が第1小節で、弱起には番号を付けていないよ）。" : ""}${result.features.retakes.length > 0 ? "弾き直しの区切りごとに大譜表を分けて、戻った先の小節番号で書いてあるよ。" : ""}音がない側の譜表にも休符を書いてあるよ。薄い色の線は検出した音の高さそのままだよ。`,
          }
        : {
            summary:
              "テンポを推定できなかったので、音符の重ね表示はしていないよ。",
          }
      : null;

  // The player teaches us the meter: re-notate this result under
  // it, regenerate the words from the corrected counting, keep
  // the correction for the song, and — when asked — apply it to
  // past sessions of the same song by re-analysing their
  // recordings. Sessions without a recording get the corrected
  // meter recorded; their old summary is not rewritten from
  // nothing, and the notice says so.
  const applyMeterCorrection = useCallback(
    async (
      choice: MeterChoice,
      pickupBeats: number | null,
      applyToPast: boolean,
    ) => {
      if (!result || correctionBusy) return;
      setCorrectionBusy(true);
      setCorrectionNotice(null);
      try {
        const corrected = correctedFeatures(result.features, choice, pickupBeats);
        if (result.sessionId == null) {
          // Demo: re-notate locally; nothing is saved.
          const summary = summarizeMeasures({
            notes: corrected.notes,
            tempoBpm: corrected.tempoBpm,
            meter: corrected.meter,
            retakes: corrected.retakes,
          });
          setResult({
            ...result,
            features: corrected,
            measureSummary: summary?.text ?? result.measureSummary,
          });
          setCorrectionNotice(
            `${choice.label} 拍子で記譜し直したよ（デモなので記録には残らないよ）。`,
          );
          return;
        }
        const data = await api.applyMeterCorrection({
          sessionId: result.sessionId,
          memo: result.memo,
          meter: {
            beatsPerBar: choice.beatsPerBar,
            beatUnit: choice.beatUnit,
            pickupBeats,
            phase: corrected.meter?.phase ?? null,
          },
          features: corrected,
        });
        if (!data.ok) throw new Error(data.error ?? "correction failed");
        setResult({
          ...result,
          features: corrected,
          feedback: data.feedback ?? result.feedback,
          measureSummary: data.measureSummary ?? result.measureSummary,
        });
        let pastNote = "";
        if (applyToPast && result.memo) {
          const past = sessions.filter(
            (session) =>
              session.memo === result.memo && session.id !== result.sessionId,
          );
          let rederived = 0;
          let recordedOnly = 0;
          for (const session of past) {
            const recording =
              recordings.find((entry) => entry.sessionId === session.id) ?? null;
            try {
              const done = await applyCorrectionToPastSession(
                session,
                recording,
                choice,
                pickupBeats,
              );
              if (done) rederived += 1;
              else recordedOnly += 1;
            } catch {
              recordedOnly += 1;
            }
          }
          if (past.length > 0) {
            pastNote = `過去の同じ曲${past.length}件にも適用したよ（録音から記譜し直せたのが${rederived}件${recordedOnly > 0 ? `、録音がない${recordedOnly}件は拍子の記録だけ更新したよ` : ""}）。`;
          }
        }
        setCorrectionNotice(
          `${choice.label} 拍子で記譜し直して、小節数と声かけも更新したよ。${result.memo ? `「${result.memo}」の拍子として覚えたから、次回もその拍子で読むね。` : ""}${pastNote}`,
        );
        await invalidate();
      } finally {
        setCorrectionBusy(false);
      }
    },
    [result, correctionBusy, sessions, recordings, invalidate],
  );

  // Every slot on the practice screen has a fixed height and only its
  // contents swap, so starting, verbalizing, or finishing never moves
  // anything the player is looking at.
  const voiceSubline =
    phase === "idle" && lastSession
      ? `前回の次の一手：${lastSession.nextStep}`
      : phase === "listening" || phase === "thinking"
        ? targetPhrase
          ? `${targetPhrase.label}を練習中${memo.trim() ? `・${memo.trim()}` : ""}`
          : `${MODE_LABEL[mode]}${memo.trim() ? `・${memo.trim()}` : ""}`
        : phase === "feedback" && result
          ? result.saved
            ? "記録に残したよ"
            : "デモのお試しだよ"
          : "";

  const recordingStatusText =
    recordingState === "recording"
      ? "● 録音中"
      : recordingState === "capped"
        ? "録音は40分で止めたよ（聴くのは続けてる）"
        : recordingState === "saving"
          ? "録音を保存してる…"
          : recordingState === "saved"
            ? "録音を保存したよ（記録タブで再生・削除できる）"
            : recordingState === "error"
              ? "録音を保存できなかった"
              : recordingState === "unavailable"
                ? "この端末では録音が使えなかった"
                : null;
  // Everything that used to sit in a card under the pitch bar now floats
  // on the bar itself. The grand staff is only a background image for
  // the flowing pitch bar, so it stays modest and faint; the coaching
  // words and the bar are the main elements. The overlay is absolutely
  // positioned: swapping its contents (choices -> segment words) never moves anything else.
  const panelStyle = {
    background: "color-mix(in srgb, var(--surface) 85%, transparent)",
  } as const;

  const barOverlay: ReactNode =
    phase === "feedback" ? null : notice ? (
      <div className="pointer-events-none absolute inset-0 flex items-center justify-center p-4">
        <div
          className="pointer-events-auto w-full max-w-sm rounded-3xl border border-[var(--border)] px-5 py-4 text-center shadow-sm backdrop-blur-[2px]"
          style={panelStyle}
          aria-live="polite"
        >
          <p className="text-sm leading-relaxed">{notice}</p>
          {recordingStatusText && recordingState !== "recording" && (
            <p className="mt-2 text-sm text-[var(--dim)]" aria-live="polite">
              {recordingStatusText}
            </p>
          )}
          {recordingState === "error" && (
            <button
              type="button"
              onClick={() => void uploadRecording(null)}
              className="mt-3 min-h-11 rounded-full bg-[var(--accent)] px-6 text-sm font-medium text-[var(--on-accent)]"
            >
              もう一度、録音を保存する
            </button>
          )}
          {pendingFeatures ? (
            <button
              type="button"
              onClick={() => {
                setNotice(null);
                setPhase("thinking");
                finishMutation.mutate(pendingFeatures);
              }}
              className="mt-3 min-h-11 rounded-full bg-[var(--accent)] px-6 text-sm font-medium text-[var(--on-accent)]"
            >
              もう一度、言葉にしてもらう
            </button>
          ) : (
            <button
              type="button"
              onClick={() => setNotice(null)}
              className="mt-3 min-h-11 rounded-full bg-[var(--surface-2)] px-6 text-sm text-[var(--dim)]"
            >
              わかった
            </button>
          )}
        </div>
      </div>
    ) : phase === "micError" && micError ? (
      <div className="pointer-events-none absolute inset-0 flex items-center justify-center p-4">
        <div
          className="pointer-events-auto w-full max-w-sm rounded-3xl border border-[var(--border)] px-5 py-4 text-center shadow-sm backdrop-blur-[2px]"
          style={panelStyle}
          role="alert"
        >
          <p className="text-sm leading-relaxed">{micError}</p>
        </div>
      </div>
    ) : phase === "listening" || phase === "thinking" ? (
      <>
        {/* Once listening starts the instrument choices are gone:
            the mode was picked before starting, and chips over the
            flowing pitch bar only distract while playing. */}
        {latestSegment && !targetPhrase && (
          <div
            className="pointer-events-none absolute bottom-3 left-3 right-3 rounded-2xl border border-[var(--border)] px-5 py-3.5 backdrop-blur-[2px]"
            style={panelStyle}
            aria-label="途中の声かけ"
            aria-live="polite"
          >
            <p className="text-[11px] font-medium tracking-wide text-[var(--dim)]">
              途中の声かけ {latestSegment.index}・
              {formatDuration(latestSegment.features.durationSec)}聴いたところ
            </p>
            <p className="font-voice mt-0.5 line-clamp-2 text-base leading-snug">
              {latestSegment.feedback.heard}
            </p>
            <p className="mt-0.5 line-clamp-2 text-sm leading-snug text-[var(--dim)]">
              次の一手：
              <span className="text-[var(--text)]">{latestSegment.feedback.nextStep}</span>
            </p>
          </div>
        )}
      </>
    ) : targetPhrase ? null : (
      /* Before starting, the choice form is the main element and the
         pitch bar is just its backdrop: the panel covers the bar's
         whole area (an inset panel left staff lines and clefs peeking
         out cut off at its edges on a real phone) and is nearly
         opaque, so the staff is only a faint ghost behind it. Sizes
         scale with the viewport height, because the shell's header
         leaves much less height on a real device than in a desktop
         audit: fixed tall choices overflowed the bar and pushed the
         memo field half out of sight. Once listening starts the bar
         takes over and the choices disappear.
         The footprint is the same either way, so nothing else moves. */
      <div className="pointer-events-none absolute inset-0">
        <div
          className="pointer-events-auto flex h-full w-full rounded-3xl px-5 py-4 sm:px-7"
          style={{
            background: "color-mix(in srgb, var(--surface) 94%, transparent)",
          }}
        >
          <div className="m-auto w-full max-w-[560px]">
            {/* A folded combobox for the song: one line to type a new
                name into, opening to the songs practiced before, which
                pile up as more are added. The list overlays the mode
                choices below it, so opening it moves nothing. Picking a
                song fills the memo and selects that song's mode. */}
            <div
              className="relative w-full"
              onBlur={(event) => {
                if (!event.currentTarget.contains(event.relatedTarget)) {
                  setSongsOpen(false);
                }
              }}
            >
              <input
                {...FIELDS.finishSession.memo}
                id="memo"
                aria-label="曲名やメモ（任意）"
                value={memo}
                disabled={phase === "requesting"}
                onChange={(event) => {
                  setMemo(event.target.value);
                  setSongsOpen(true);
                }}
                onFocus={() => setSongsOpen(true)}
                onKeyDown={(event) => {
                  if (event.key === "Escape") setSongsOpen(false);
                }}
                placeholder="今日は何の練習？"
                className="min-h-[clamp(50px,7.5dvh,60px)] w-full rounded-full border border-[var(--border)] bg-[var(--bg)] py-2 pl-5 pr-[7.5rem] text-[clamp(15px,2.3dvh,18px)] text-[var(--text)] placeholder:text-base placeholder:text-[var(--dim)]"
              />
              <button
                type="button"
                aria-expanded={songsOpen}
                aria-label={
                  songsOpen
                    ? "これまでの曲の一覧を閉じる"
                    : "これまでの曲から選ぶ"
                }
                disabled={phase === "requesting"}
                onClick={() => setSongsOpen((open) => !open)}
                className="absolute right-2 top-1/2 flex min-h-9 -translate-y-1/2 items-center gap-0.5 whitespace-nowrap rounded-full bg-[var(--surface-2)] px-2.5 text-xs text-[var(--dim)]"
              >
                これまで{songs.length}曲
                <span aria-hidden>{songsOpen ? "▴" : "▾"}</span>
              </button>
              {songsOpen && (
                <div
                  className="absolute inset-x-0 top-full z-10 mt-2 max-h-[clamp(150px,26dvh,240px)] overflow-y-auto rounded-3xl border border-[var(--border)] bg-[var(--surface)] p-2 shadow-lg"
                  role="group"
                  aria-label="これまでに練習した曲"
                >
                  <p className="px-3 pb-1 pt-1.5 text-xs text-[var(--dim)]">
                    {songs.length > 0
                      ? `これまでの曲・${songs.length}曲`
                      : "これまでの曲"}
                  </p>
                  {songs.length === 0 ? (
                    <p className="px-3 pb-2 text-sm leading-relaxed text-[var(--dim)]">
                      曲名を入れて練習すると、ここに覚えていくよ。そのまま新しい曲名を入れても大丈夫。
                    </p>
                  ) : (
                    (() => {
                      const query = memo.trim();
                      const shown = query
                        ? songs.filter(
                            (song) =>
                              song.memo.includes(query) || song.memo === query,
                          )
                        : songs;
                      if (shown.length === 0) {
                        return (
                          <p className="px-3 pb-2 text-sm leading-relaxed text-[var(--dim)]">
                            新しい曲だね。そのまま練習を始めて大丈夫。
                          </p>
                        );
                      }
                      return shown.map((song) => {
                        const selected = query === song.memo;
                        return (
                          <button
                            key={song.memo}
                            type="button"
                            aria-pressed={selected}
                            onClick={() => {
                              setMemo(song.memo);
                              setMode(song.mode);
                              setSongsOpen(false);
                            }}
                            className={`flex min-h-11 w-full items-center justify-between gap-3 rounded-2xl px-3.5 text-left text-base ${
                              selected
                                ? "bg-[var(--accent-soft)] font-medium text-[var(--text)]"
                                : "text-[var(--text)]"
                            }`}
                          >
                            <span className="min-w-0 truncate">{song.memo}</span>
                            <span className="shrink-0 text-xs text-[var(--dim)]">
                              {MODE_LABEL[song.mode]}
                              {song.count > 1 ? `・${song.count}回` : ""}
                              {song.meter ? `・${song.meter.label}拍子` : ""}
                            </span>
                          </button>
                        );
                      });
                    })()
                  )}
                </div>
              )}
            </div>
            <div
              className="mt-3 grid grid-cols-2 gap-2.5 sm:grid-cols-4"
              role="group"
              aria-label="楽器の種類"
            >
              {MODE_OPTIONS.map((option) => (
                <button
                  key={option.value}
                  type="button"
                  aria-pressed={mode === option.value}
                  disabled={phase === "requesting"}
                  onClick={() => setMode(option.value)}
                  className={`min-h-[clamp(50px,7.5dvh,60px)] whitespace-nowrap rounded-full px-4 text-[clamp(16px,2.5dvh,19px)] font-medium ${
                    mode === option.value
                      ? "bg-[var(--accent)] text-[var(--on-accent)]"
                      : "bg-[var(--surface-2)] text-[var(--dim)]"
                  }`}
                >
                  {option.label}
                </button>
              ))}
            </div>
          </div>
        </div>
      </div>
    );


  return (
    <div className="flex h-dvh min-h-0 flex-col overflow-hidden bg-[var(--bg)] text-[var(--text)]">
      <SafeAreaTopScrim backgroundColor="var(--bg)" />
      {/* Wide screens get the width: the practice column and the
          records list keep their own narrow measure inside, but a
          retake score can spread its grand staves side by side
          instead of stacking into a tall strip. */}
      <OneScreen className="px-5 pb-[76px]" maxWidth="min(1800px, 100%)">
        {/* Practice fits one screen without scrolling; the feedback
            (振り返り) and the records list scroll. */}
        <OneScreen.Fill scroll={tab === "records" || phase === "feedback"} className="min-h-0">
          {tab === "practice" ? (
            <main
              className={
                phase === "feedback"
                  ? "flex flex-col items-center pb-4 pt-2"
                  : "flex h-full min-h-0 flex-col items-center overflow-hidden pt-2"
              }
            >
              {/* Companion's voice: fixed slot, text swaps in place. */}
              {/* No fixed height on the subline itself: h-8 plus
                  line-clamp-2 painted a half-visible third line on a
                  real phone. The slot is fixed; inside it the previous
                  next step gets up to three full lines. */}
              {!(!bubble && phase !== "feedback") && (
              <section
                aria-live="polite"
                className="flex h-[clamp(104px,15dvh,128px)] w-full max-w-md shrink-0 flex-col items-center justify-center overflow-hidden px-2 text-center"
              >
                <p className="font-voice line-clamp-2 text-xl leading-snug">
                  {bubble ?? (phase === "feedback" ? "聴かせてくれてありがとう。" : idleBubble)}
                </p>
                <p className="mt-1 line-clamp-3 text-xs leading-relaxed text-[var(--dim)]">
                  {voiceSubline}
                </p>
              </section>
              )}

              {phase === "feedback" && result && result.features.retakes.length > 0 ? (
                <ScoreSegments
                  features={result.features}
                  history={barLive?.history ?? []}
                  caption={staffCaption}
                />
              ) : targetPhrase && phase !== "feedback" ? (
                <div className="relative flex w-full max-w-[720px] shrink flex-col items-center">
                  <PhraseSystems
                    quantized={targetQuantized}
                    heightPx={PHRASE_PRACTICE_SYSTEM_HEIGHT_PX}
                    caption={{
                      summary: `${targetPhrase.label}（想像したフレーズ。ゆっくりでいいよ）${targetPhrase.imaginedNotes > 0 ? "。下の譜表の頭の音は想像で足した目安だよ" : ""}`,
                    }}
                  />
                  {/* The model score above stays as it was; while a
                      take runs, the live pitch flow gets its own strip
                      underneath — exactly the flow rendering ordinary
                      practice uses. Only during a take, so the idle /
                      error layout (and its ad slot) is untouched. Kept
                      at a definite height (not flex-1): a flex item
                      with no definite parent height collapses its
                      canvas to the note-label row. It shrinks before
                      the score when the screen is short. */}
                  {(phase === "requesting" || phase === "listening" || phase === "thinking") && (
                    <div className="flex h-[clamp(160px,26dvh,240px)] w-full shrink justify-center">
                      <GrandStaff
                        staffGapSteps={0}
                        live={barLive}
                        active={phase === "listening"}
                        compact={false}
                        quantized={null}
                        caption={null}
                        noteLabel={phase === "listening" ? (live?.noteLabel ?? null) : null}
                        placeholder={
                          phase === "listening"
                            ? mode === "voice"
                              ? "声を出すと、音の高さが流れていくよ"
                              : "弾き始めると、音の高さが流れていくよ"
                            : phase === "requesting"
                              ? "準備してるよ…"
                              : null
                        }
                      />
                    </div>
                  )}
                  {barOverlay}
                  {targetPhrase && phase === "idle" && !notice && (
                    <div className="absolute inset-x-3 bottom-10 flex justify-center">
                      <div
                        className="flex w-full max-w-md items-center gap-3 rounded-2xl border border-[var(--border)] px-4 py-2.5 backdrop-blur-[2px]"
                        style={panelStyle}
                      >
                        <p className="min-w-0 flex-1 text-sm leading-snug">
                          <span className="font-medium">{targetPhrase.label}</span>
                          <span className="text-[var(--dim)]">
                            を練習するよ。下のボタンで聴き始めるね。
                          </span>
                        </p>
                        <button
                          type="button"
                          onClick={() => setTargetPhrase(null)}
                          className="min-h-11 shrink-0 rounded-full bg-[var(--surface-2)] px-4 text-sm text-[var(--dim)]"
                        >
                          やめる
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              ) : (
                <div className="flex h-[clamp(220px,42dvh,340px)] min-h-0 w-full shrink justify-center">
                  <GrandStaff
                    staffGapSteps={
                      phase === "feedback" ? SCORE_STAFF_GAP_STEPS : 0
                    }
                    live={barLive}
                    active={phase === "listening"}
                    compact={phase === "feedback"}
                    quantized={quantized}
                    caption={staffCaption}
                    noteLabel={phase === "listening" ? (live?.noteLabel ?? null) : null}
                    placeholder={
                      phase === "listening"
                        ? mode === "voice"
                          ? "声を出すと、音の高さが流れていくよ"
                          : "弾き始めると、音の高さが流れていくよ"
                        : null
                    }
                  >
                    {barOverlay}
                  </GrandStaff>
                </div>
              )}

              {phase === "feedback" && result ? <AdSlot /> : null}

              {phase === "feedback" && result ? (
                <section className="mt-3 flex w-full max-w-md flex-col rounded-3xl bg-[var(--surface)] px-5 py-4">
                  {result.source === "demo" && (
                    <p className="mb-2 text-center text-xs text-[var(--dim)]">
                      デモの音でのお試しです（記録には残りません）
                    </p>
                  )}
                  {result.features.pitchContour && (
                    <p className="mb-3 rounded-2xl bg-[var(--surface-2)] px-4 py-3 text-sm leading-relaxed">
                      <span className="font-medium text-[var(--dim)]">音程の流れ　</span>
                      {result.features.pitchContour}
                    </p>
                  )}
                  {result.measureSummary && (
                    <p className="mb-3 text-sm leading-relaxed text-[var(--dim)]">
                      <span className="font-medium">記譜の小節　</span>
                      {result.measureSummary}
                    </p>
                  )}
                  <MeterCorrectionPanel
                    currentMeter={result.features.meter}
                    memo={result.memo}
                    pastCount={
                      result.memo
                        ? sessions.filter(
                            (session) =>
                              session.memo === result.memo &&
                              session.id !== result.sessionId,
                          ).length
                        : 0
                    }
                    busy={correctionBusy}
                    notice={correctionNotice}
                    onApply={applyMeterCorrection}
                  />
                  <p className="font-voice leading-relaxed">{result.feedback.heard}</p>
                  <div className="mt-2 rounded-2xl bg-[var(--accent-soft)] px-4 py-2">
                    <p className="text-xs font-medium tracking-wide text-[var(--dim)]">次の一手</p>
                    <p className="font-voice mt-1 leading-relaxed">{result.feedback.nextStep}</p>
                    {phraseSuggestion && (
                      <div className="mt-3">
                        <p className="font-voice text-base font-medium">
                          {phraseSuggestion.title}
                        </p>
                        <p className="mt-1 text-sm leading-relaxed text-[var(--dim)]">
                          {phraseSuggestion.prompt}
                        </p>
                        <div className="mt-2 flex w-full justify-center">
                          <PhraseStaff phrase={phraseSuggestion} />
                        </div>
                        <button
                          type="button"
                          onClick={() => {
                            setTargetPhrase(phraseSuggestion);
                            if (result.memo) setMemo(result.memo);
                            void startListening("mic", true);
                          }}
                          className="mt-3 min-h-12 w-full rounded-full bg-[var(--accent)] px-6 font-medium text-[var(--on-accent)]"
                        >
                          {result.source === "demo"
                            ? "このフレーズをマイクで練習する"
                            : "このフレーズを練習する"}
                        </button>
                      </div>
                    )}
                  </div>
                  <p className="font-voice mt-2 leading-relaxed text-[var(--dim)]">
                    {result.feedback.closing}
                  </p>

                  <ul className="mt-2 flex flex-wrap gap-1.5" aria-label="聴いた要約">
                    <li className="rounded-full bg-[var(--surface-2)] px-3 py-1 text-xs">
                      {formatDuration(result.features.durationSec)}
                    </li>
                    <li className="rounded-full bg-[var(--surface-2)] px-3 py-1 text-xs">
                      一番長い流れ {formatDuration(result.features.longestStretchSec)}
                    </li>
                    {result.features.tempoBpm != null && (
                      <li className="rounded-full bg-[var(--surface-2)] px-3 py-1 text-xs">
                        テンポの目安 BPM {Math.round(result.features.tempoBpm)}
                      </li>
                    )}
                  </ul>

                  {result.source === "mic" &&
                    (recordingState !== "idle" || currentRecording) && (
                      <div className="mt-3 rounded-2xl bg-[var(--surface-2)] px-4 py-3">
                        <p className="text-xs font-medium tracking-wide text-[var(--dim)]">
                          録音
                        </p>
                        {recordingStatusText && (
                          <p className="mt-1 text-sm" aria-live="polite">
                            {recordingStatusText}
                          </p>
                        )}
                        {recordingState === "error" && (
                          <button
                            type="button"
                            onClick={() => void uploadRecording(result.sessionId)}
                            className="mt-2 min-h-11 rounded-full bg-[var(--accent)] px-5 text-sm font-medium text-[var(--on-accent)]"
                          >
                            もう一度、録音を保存する
                          </button>
                        )}
                        {currentRecording && (
                          <RecordingControls
                            recording={currentRecording}
                            mode={mode}
                            onChanged={invalidate}
                          />
                        )}
                      </div>
                    )}

                  {segments.length > 0 && (
                    <div className="mt-4">
                      <p className="text-xs font-medium tracking-wide text-[var(--dim)]">
                        途中の声かけ
                      </p>
                      <ul className="mt-2 flex flex-col gap-3">
                        {segments.map((segment) => (
                          <li key={segment.id} className="border-t border-[var(--border)] pt-3">
                            {segment.features.pitchContour && (
                              <p className="text-sm leading-relaxed text-[var(--dim)]">
                                音程の流れ：{segment.features.pitchContour}
                              </p>
                            )}
                            <p className="font-voice mt-1 leading-relaxed">
                              {segment.feedback.heard}
                            </p>
                            <p className="mt-1 text-sm leading-relaxed text-[var(--dim)]">
                              次の一手：
                              <span className="text-[var(--text)]">
                                {segment.feedback.nextStep}
                              </span>
                            </p>
                          </li>
                        ))}
                      </ul>
                    </div>
                  )}

                  <div className="mt-4 flex shrink-0 flex-col gap-2">
                    {targetPhrase && (
                      <button
                        type="button"
                        onClick={() => void startListening("mic", true)}
                        className="min-h-12 rounded-full bg-[var(--accent)] px-6 font-medium text-[var(--on-accent)]"
                      >
                        もう一度このフレーズを練習する
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => void startListening(result.source)}
                      className="min-h-12 rounded-full bg-[var(--accent)] px-6 font-medium text-[var(--on-accent)]"
                    >
                      もう一度練習する
                    </button>
                    {!isStaticBuild && result.sessionId != null && (
                      <button
                        type="button"
                        disabled={shareState === "sending" || shareState === "sent"}
                        onClick={() => {
                          if (result.sessionId != null) chatShare.send(result.sessionId);
                        }}
                        className="min-h-12 rounded-full bg-[var(--accent-soft)] px-6 text-[var(--text)] disabled:opacity-70"
                      >
                        {shareState === "sent"
                          ? "チャットに届いたよ"
                          : shareState === "sending"
                            ? "チャットへ渡してる…届いたら知らせるね"
                            : shareState === "error"
                              ? "もう一度チャットへ送る"
                              : "この要約をチャットで話す"}
                      </button>
                    )}
                    <p className="h-5 text-center text-xs text-[var(--dim)]" aria-live="polite">
                      {shareState === "sent"
                        ? "サイドチャットで声をかけるね。そちらで話そう。"
                        : shareState === "error"
                          ? (shareError ?? "")
                          : shareState === "sending"
                            ? "受け渡しを確認してるよ。少し待ってね。"
                            : ""}
                    </p>
                    <div className="flex gap-2">
                      <button
                        type="button"
                        onClick={() => {
                          setTargetPhrase(null);
                          setResult(null);
                          setPhase("idle");
                        }}
                        className="min-h-11 flex-1 rounded-full bg-[var(--surface-2)] px-4 text-[var(--dim)]"
                      >
                        今日はここまで
                      </button>
                      <button
                        type="button"
                        onClick={openRecords}
                        className="min-h-11 flex-1 rounded-full bg-[var(--surface-2)] px-4 text-sm text-[var(--dim)]"
                      >
                        記録タブで見る
                      </button>
                    </div>
                  </div>
                </section>
              ) : (
                <>
                  {/* The one tap. Same size in every phase; the rings are
                      still — nothing pulses or scales while playing. */}
                  <section className="relative z-10 mt-2 flex shrink-0 flex-col items-center">
                    <div
                      className="relative flex items-center justify-center"
                      style={{ width: "min(88vw, 720px)" }}
                    >
                      {phase === "thinking" ? (
                        <div
                          role="status"
                          className="font-voice relative flex min-h-16 w-full items-center justify-center rounded-full bg-[var(--surface)] text-center text-lg text-[var(--dim)]"
                        >
                          言葉にしてる…
                        </div>
                      ) : (
                        <button
                          type="button"
                          aria-label={
                            phase === "listening"
                              ? "練習を終えて、全体の声かけをもらう"
                              : phase === "requesting"
                                ? "マイクを開いています"
                                : "練習を始める。ワンタップで聴き始めます"
                          }
                          disabled={phase === "requesting"}
                          onClick={() =>
                            phase === "listening" ? finishListening() : void startListening("mic", targetPhrase != null)
                          }
                          className="relative flex min-h-16 w-full items-center justify-center gap-3 rounded-full bg-[var(--accent)] px-6 text-[var(--on-accent)] shadow-md disabled:opacity-70"
                        >
                          {phase === "listening" ? (
                            <>
                              <span className="font-voice whitespace-nowrap text-[clamp(18px,3dvh,30px)]">
                                ここまで
                              </span>
                              <span className="text-sm tabular-nums opacity-80">
                                {formatClock(live?.elapsedSec ?? 0)} 聴いてる
                              </span>
                            </>
                          ) : (
                            <>
                              <span className="font-voice whitespace-nowrap text-[clamp(22px,3.4dvh,27px)]">
                                練習を始める
                              </span>
                              {phase === "requesting" && (
                                <span className="whitespace-nowrap text-xs opacity-85">
                                  マイクを開くね…
                                </span>
                              )}
                            </>
                          )}
                        </button>
                      )}
                    </div>
                  </section>

                  {phase === "idle" || phase === "micError" ? (
                    <div className="mx-auto mt-3 flex min-h-0 w-full max-w-[720px] flex-1 justify-center">
                      <AdSlot />
                    </div>
                  ) : null}

                  {/* Controls row: fixed height in every phase. */}
                  <div
                    className={`mt-1 flex shrink-0 items-center justify-center gap-2 ${
                      isStaticBuild && phase !== "listening" ? "h-0" : "h-11"
                    }`}
                  >
                    {phase === "listening" ? (
                      <>
                        <button
                          type="button"
                          onClick={() =>
                            failedSegment && !verbalizing ? verbalize(failedSegment) : verbalizeNow()
                          }
                          disabled={verbalizing}
                          className="min-h-11 rounded-full bg-[var(--surface)] px-5 text-sm text-[var(--text)] disabled:opacity-60"
                        >
                          {failedSegment && !verbalizing
                            ? "もう一度、言葉にして"
                            : "止めずに、今のところを言葉にして"}
                        </button>
                        <button
                          type="button"
                          onClick={cancelListening}
                          className="min-h-11 px-2 text-sm text-[var(--dim)] underline underline-offset-4"
                        >
                          やめる
                        </button>
                      </>
                    ) : (phase === "idle" || phase === "micError") && !isStaticBuild ? (
                      <>
                        <button
                          type="button"
                          onClick={() => void startListening("demo")}
                          className="min-h-11 whitespace-nowrap rounded-full bg-[var(--surface)] px-4 text-sm text-[var(--dim)]"
                        >
                          デモの音で試す
                        </button>
                      </>
                    ) : null}
                  </div>

                </>
              )}
            </main>
          ) : (
            <section
              className="mx-auto max-w-md pb-6 pt-3 xl:has-[[data-score-segments]]:max-w-[1760px]"
              aria-label="これまでの練習の記録"
            >
              <div className="flex items-baseline justify-between">
                <h2 className="font-voice text-lg">これまでの練習</h2>
                {sessionsQuery.data && sessionsQuery.data.totalSessions > 0 && (
                  <p className="text-sm text-[var(--dim)]">
                    {sessionsQuery.data.totalSessions}回・約{sessionsQuery.data.totalMinutes}分
                  </p>
                )}
              </div>

              {recordsAdOpen && (
                <AdSlot closable onClose={() => setRecordsAdOpen(false)} />
              )}

              {sessionsQuery.isPending && <p className="mt-4 text-sm text-[var(--dim)]">読み込んでる…</p>}
              {sessionsQuery.isError && (
                <div className="mt-4 rounded-2xl bg-[var(--surface)] px-5 py-4">
                  <p className="text-sm">記録を読み込めなかった。</p>
                  <button
                    type="button"
                    onClick={() => void sessionsQuery.refetch()}
                    className="mt-2 min-h-11 rounded-full bg-[var(--surface-2)] px-5 text-sm"
                  >
                    もう一度読み込む
                  </button>
                </div>
              )}
              {sessionsQuery.data && sessions.length === 0 && (
                <p className="mt-4 rounded-2xl bg-[var(--surface)] px-5 py-5 text-center text-sm leading-relaxed text-[var(--dim)]">
                  まだ記録はないよ。最初の1回は、30秒でも十分。
                  <br />
                  練習タブのボタンを押して、そのまま弾いてみて。
                </p>
              )}

              <ul className="mt-4 flex flex-col gap-3">
                {sessions.map((session) => (
                  <SessionCard
                    key={session.id}
                    session={session}
                    recording={
                      recordings.find(
                        (recording) => recording.sessionId === session.id,
                      ) ?? null
                    }
                    allSessions={sessions}
                    allRecordings={recordings}
                    songMeter={
                      session.memo
                        ? (songs.find((song) => song.memo === session.memo)
                            ?.meter ?? null)
                        : null
                    }
                    onChanged={invalidate}
                  />
                ))}
              </ul>

              {orphanRecordings.length > 0 && (
                <div className="mt-6">
                  <h3 className="font-voice text-base">録音</h3>
                  <p className="mt-1 text-sm leading-relaxed text-[var(--dim)]">
                    練習記録に紐付いていない録音だよ（検出できなかった回など）。不要になったら消してね。
                  </p>
                  <ul className="mt-3 flex flex-col gap-3">
                    {orphanRecordings.map((recording) => (
                      <li
                        key={recording.id}
                        className="rounded-3xl bg-[var(--surface)] px-3 py-3 sm:px-4 xl:mx-auto xl:w-full xl:max-w-md xl:has-[[data-score-segments]]:max-w-none"
                      >
                        <p className="text-sm">
                          {new Date(recording.createdAt).toLocaleString("ja-JP", {
                            month: "numeric",
                            day: "numeric",
                            weekday: "short",
                            hour: "numeric",
                            minute: "2-digit",
                          })}
                          <span className="text-[var(--dim)]">
                            ・{formatDuration(recording.durationSec)}
                          </span>
                        </p>
                        <RecordingControls
                          recording={recording}
                          onChanged={invalidate}
                        />
                      </li>
                    ))}
                  </ul>
                </div>
              )}

              {updateQuery.data && <UpdateSettings state={updateQuery.data.state} />}
            </section>
          )}
        </OneScreen.Fill>

        {updateQuery.data && (
          <UpdateBanner
            state={updateQuery.data.state}
            busy={phase === "listening" || phase === "requesting" || phase === "thinking"}
          />
        )}

        {/* The tab bar is the footer: always at the very bottom,
            below the scrolling/fixed content and the ad. */}
        <footer className="fixed inset-x-0 bottom-0 z-50 shrink-0 bg-[var(--bg)] px-5" style={{ paddingBottom: "env(safe-area-inset-bottom)" }} >
          <nav
            className="mx-auto grid w-full max-w-[720px] grid-cols-2 gap-2 py-2"
            aria-label="画面の切り替え"
          >
            {(
              [
                { value: "practice", label: "練習" },
                { value: "records", label: "記録" },
              ] as const
            ).map((option) => (
              <button
                key={option.value}
                type="button"
                aria-pressed={tab === option.value}
                onClick={() => (option.value === "records" ? openRecords() : setTab(option.value))}
                className={`min-h-12 rounded-full text-sm font-medium ${
                  tab === option.value
                    ? "bg-[var(--accent)] text-[var(--on-accent)]"
                    : "bg-[var(--surface)] text-[var(--dim)]"
                }`}
              >
                {option.label}
                {option.value === "records" && (
                  <span className="block text-[10px] font-normal leading-none opacity-70">
                    v{displayVersion}
                  </span>
                )}
              </button>
            ))}
          </nav>
        </footer>
      </OneScreen>
    </div>
  );
}

// --- Auto-update -------------------------------------------------
//
// The app forces a check on open and again each morning; the
// server remembers what it found. This banner is where the player
// sees it. With
// auto-update on, the request has usually already been sent by
// the time the banner appears, so it reports that instead of
// asking for a tap. The update itself is done by the Muse in
// the side chat, preserving records — the banner only requests
// it and follows the handoff, like 「チャットで話す」.

function useUpdateRequest(state: UpdateState) {
  const queryClient = useQueryClient();
  const [phase, setPhase] = useState<"idle" | "sending" | "sent" | "error">(
    state.request?.status === "delivered"
      ? "sent"
      : state.request?.status === "pending"
        ? "sending"
        : "idle",
  );
  const [error, setError] = useState<string | null>(null);
  const timerRef = useRef<number | null>(null);

  const poll = useCallback(
    (attemptId: string) => {
      if (timerRef.current != null) window.clearInterval(timerRef.current);
      const startedAt = Date.now();
      timerRef.current = window.setInterval(() => {
        if (Date.now() - startedAt > 600_000) {
          if (timerRef.current != null) window.clearInterval(timerRef.current);
          timerRef.current = null;
          setPhase("error");
          setError("届いたかどうか確認できなかった。もう一度頼めるよ。");
          return;
        }
        api
          .getUpdateRequestStatus({ attemptId })
          .then((status) => {
            if (status.status === "delivered") {
              if (timerRef.current != null) window.clearInterval(timerRef.current);
              timerRef.current = null;
              setPhase("sent");
              void queryClient.invalidateQueries({ queryKey: ["update"] });
            } else if (status.status === "failed" || status.status === "unknown") {
              if (timerRef.current != null) window.clearInterval(timerRef.current);
              timerRef.current = null;
              setPhase("error");
              setError("アップデートを頼めなかったみたい。もう一度試してみて。");
              void queryClient.invalidateQueries({ queryKey: ["update"] });
            }
          })
          .catch(() => undefined);
      }, 3000);
    },
    [queryClient],
  );

  // A request the server already started (auto-update) is
  // followed from here so the banner can say when it lands.
  const pendingAttemptId =
    state.request?.status === "pending" ? state.request.attemptId : null;
  useEffect(() => {
    if (pendingAttemptId) {
      setPhase("sending");
      poll(pendingAttemptId);
    }
    return () => {
      if (timerRef.current != null) window.clearInterval(timerRef.current);
      timerRef.current = null;
    };
  }, [pendingAttemptId, poll]);

  const request = useCallback(() => {
    setPhase("sending");
    setError(null);
    api
      .requestUpdate({})
      .then((data) => {
        void queryClient.invalidateQueries({ queryKey: ["update"] });
        if (!data.ok || !data.attemptId) {
          setPhase("error");
          setError(data.error ?? "アップデートを頼めなかった。もう一度試してみて。");
          return;
        }
        poll(data.attemptId);
      })
      .catch(() => {
        setPhase("error");
        setError("アップデートを頼めなかった。もう一度試してみて。");
      });
  }, [poll, queryClient]);

  return { phase, error, request };
}

function UpdateBanner({ state, busy }: { state: UpdateState; busy: boolean }) {
  const { phase, error, request } = useUpdateRequest(state);
  const [dismissedVersion, setDismissedVersion] = useState<string | null>(() => {
    try {
      return window.localStorage.getItem("practice-partner.dismissedUpdate");
    } catch {
      return null;
    }
  });
  if (!state.updateAvailable || !state.latestVersion) return null;
  // Once a request is in flight or delivered, the banner stays
  // as the receipt; "あとで" only hides an unrequested update.
  const requested = phase === "sending" || phase === "sent";
  if (!requested && dismissedVersion === state.latestVersion) return null;

  const dismiss = () => {
    try {
      window.localStorage.setItem(
        "practice-partner.dismissedUpdate",
        state.latestVersion ?? "",
      );
    } catch {
      // Hiding for this visit is enough if storage is unavailable.
    }
    setDismissedVersion(state.latestVersion);
  };

  return (
    <section
      aria-label="アップデートのお知らせ"
      className="mx-auto w-full max-w-xl shrink-0 rounded-3xl bg-[var(--accent-soft)] px-5 py-3.5"
    >
      <p className="text-sm leading-relaxed">
        <span className="font-medium">
          新しいバージョン v{state.latestVersion} が出てるよ
        </span>
        <span className="text-[var(--dim)]">（今は v{state.currentVersion}）</span>
      </p>
      {state.notes && (
        <p className="mt-1 text-sm leading-relaxed text-[var(--dim)]">{state.notes}</p>
      )}
      <p className="mt-1 text-sm leading-relaxed" aria-live="polite">
        {phase === "sent"
          ? "アップデートを頼んだよ。サイドチャットで進めるね。練習記録はそのまま残るよ。"
          : phase === "sending"
            ? "アップデートを頼んでる…届いたら知らせるね。"
            : phase === "error"
              ? (error ?? "")
              : busy
                ? "練習が終わったらアップデートできるよ。"
                : "記録はそのまま、アプリだけ新しくなるよ。"}
      </p>
      {phase !== "sent" && (
        <div className="mt-2.5 flex gap-2">
          <button
            type="button"
            disabled={busy || phase === "sending"}
            onClick={request}
            className="min-h-11 flex-1 rounded-full bg-[var(--accent)] px-5 text-sm font-medium text-[var(--on-accent)] disabled:opacity-60"
          >
            {phase === "sending"
              ? "頼んでる…"
              : phase === "error"
                ? "もう一度アップデートを頼む"
                : `v${state.latestVersion} にアップデートする`}
          </button>
          {!requested && (
            <button
              type="button"
              onClick={dismiss}
              className="min-h-11 rounded-full bg-[var(--surface)] px-4 text-sm text-[var(--dim)]"
            >
              あとで
            </button>
          )}
        </div>
      )}
    </section>
  );
}

function UpdateSettings({ state }: { state: UpdateState }) {
  const queryClient = useQueryClient();
  const [notice, setNotice] = useState<string | null>(null);
  const refresh = () => queryClient.invalidateQueries({ queryKey: ["update"] });

  const toggle = useMutation({
    mutationFn: (enabled: boolean) => api.setAutoUpdate({ enabled }),
    onSuccess: async (data) => {
      setNotice(
        data.state.autoUpdate
          ? data.state.updateAvailable
            ? "自動アップデートをオンにしたよ。待っていた更新を頼んだよ。"
            : "自動アップデートをオンにしたよ。新しいバージョンが出たら、そのまま更新を頼むね。"
          : "自動アップデートをオフにしたよ。新しいバージョンが出たら、知らせるだけにするね。",
      );
      await refresh();
    },
    onError: () => setNotice("設定を変えられなかった。もう一度試してみて。"),
  });
  const recheck = useMutation({
    mutationFn: () => api.checkForUpdate({ force: true }),
    onSuccess: async (data) => {
      setNotice(
        data.state.checkError
          ? `確認できなかったみたい（${data.state.checkError}）。`
          : data.state.updateAvailable
            ? `v${data.state.latestVersion} が出てるよ。下のバナーからアップデートできる。`
            : "今のバージョンが最新だよ。",
      );
      await refresh();
    },
    onError: () => setNotice("確認できなかった。もう一度試してみて。"),
  });

  return (
    <section aria-label="バージョンとアップデート" className="mt-8 pb-2">
      <h3 className="font-voice text-base">アップデート</h3>
      <p className="mt-1 text-sm leading-relaxed text-[var(--dim)]">
        今のバージョンは v{state.currentVersion}。
        {state.lastCheckedAt
          ? `最後に確認したのは ${new Date(state.lastCheckedAt).toLocaleString("ja-JP", {
              month: "numeric",
              day: "numeric",
              hour: "numeric",
              minute: "2-digit",
            })}。`
          : "まだ確認していないよ。"}
        {state.updateAvailable && state.latestVersion
          ? ` v${state.latestVersion} が出てるよ。`
          : ""}
      </p>
      <div className="mt-3 flex flex-wrap gap-2">
        <button
          type="button"
          aria-pressed={state.autoUpdate}
          disabled={toggle.isPending}
          onClick={() => toggle.mutate(!state.autoUpdate)}
          className={`min-h-11 rounded-full px-4 text-sm disabled:opacity-60 ${
            state.autoUpdate
              ? "bg-[var(--accent-soft)] font-medium text-[var(--text)]"
              : "bg-[var(--surface)] text-[var(--dim)]"
          }`}
        >
          {state.autoUpdate
            ? "● 自動アップデート：する"
            : "自動アップデート：しない"}
        </button>
        <button
          type="button"
          disabled={recheck.isPending}
          onClick={() => recheck.mutate()}
          className="min-h-11 rounded-full bg-[var(--surface)] px-4 text-sm text-[var(--dim)] disabled:opacity-60"
        >
          {recheck.isPending ? "確認してる…" : "今すぐ確認する"}
        </button>
      </div>
      <p className="mt-2 text-sm leading-relaxed text-[var(--dim)]">
        自動アップデートがオンだと、新しいバージョンが出たときにサイドチャットへ更新を頼んで、記録を保ったまま新しくするよ。オフだと知らせるだけ。
      </p>
      <p className="mt-1 min-h-5 text-sm" aria-live="polite">
        {notice ?? ""}
      </p>
    </section>
  );
}

// --- Meter correction （拍子の補正） and retake score segments ---

export interface MeterChoice {
  beatsPerBar: number;
  beatUnit: 2 | 4;
  label: string;
}

const METER_OPTIONS: MeterChoice[] = [
  { beatsPerBar: 4, beatUnit: 2, label: "2/2" },
  { beatsPerBar: 4, beatUnit: 4, label: "4/4" },
  { beatsPerBar: 3, beatUnit: 4, label: "3/4" },
  { beatsPerBar: 2, beatUnit: 4, label: "2/4" },
];

function meterLabelOf(meter: NonNullable<FeatureSummary["meter"]>): string {
  const numerator = Math.round((meter.beatsPerBar * (meter.beatUnit ?? 4)) / 4);
  return `${numerator}/${meter.beatUnit ?? 4}`;
}

/**
 * The same performance re-read under a taught meter: signature
 * from the player, phase from the taught pickup when given,
 * else kept when the bar length is unchanged (2/2 and 4/4 share
 * barlines), else read from where the notes' weight falls.
 */
function correctedFeatures(
  features: FeatureSummary,
  choice: MeterChoice,
  pickupBeats: number | null,
): FeatureSummary {
  const phase =
    pickupBeats != null
      ? (choice.beatsPerBar - (pickupBeats % choice.beatsPerBar)) %
        choice.beatsPerBar
      : features.meter && features.meter.beatsPerBar === choice.beatsPerBar
        ? features.meter.phase
        : estimatePhaseFromNotes(features.notes, features.tempoBpm, choice.beatsPerBar);
  return {
    ...features,
    meter: {
      beatsPerBar: choice.beatsPerBar,
      beatUnit: choice.beatUnit,
      confidence: 0.95,
      phase,
      corrected: true,
    },
  };
}

/**
 * Apply a taught meter to one past session: re-analyse its
 * recording when there is one so measures and words are
 * re-derived, otherwise record the corrected meter alone.
 * Returns whether the counting was re-derived.
 */
async function applyCorrectionToPastSession(
  session: Session,
  recording: Recording | null,
  choice: MeterChoice,
  pickupBeats: number | null,
): Promise<boolean> {
  if (recording) {
    const analysis = await analyzeRecordingUrl(recording.url, {
      polyphonic: session.mode !== "voice",
      touchReject: session.mode !== "band",
    });
    const features = correctedFeatures(analysis.features, choice, pickupBeats);
    const data = await api.applyMeterCorrection({
      sessionId: session.id,
      memo: session.memo,
      meter: {
        beatsPerBar: choice.beatsPerBar,
        beatUnit: choice.beatUnit,
        pickupBeats,
        phase: features.meter?.phase ?? null,
      },
      features,
    });
    return data.rederived;
  }
  await api.applyMeterCorrection({
    sessionId: session.id,
    memo: session.memo,
    meter: {
      beatsPerBar: choice.beatsPerBar,
      beatUnit: choice.beatUnit,
      pickupBeats,
      phase: null,
    },
    features: null,
  });
  return false;
}

/**
 * 「この曲は2/2だ」と教えてもらう場所. The estimate is shown for
 * what it is; picking the real meter re-notates under it, and
 * the correction is remembered for the song.
 */
function MeterCorrectionPanel({
  currentMeter,
  memo,
  pastCount,
  busy,
  notice,
  onApply,
}: {
  currentMeter: FeatureSummary["meter"];
  memo: string | null;
  pastCount: number;
  busy: boolean;
  notice: string | null;
  onApply: (
    choice: MeterChoice,
    pickupBeats: number | null,
    applyToPast: boolean,
  ) => Promise<void>;
}) {
  const [open, setOpen] = useState(false);
  const [choice, setChoice] = useState<MeterChoice>(
    () =>
      METER_OPTIONS.find(
        (option) =>
          currentMeter &&
          option.beatsPerBar === currentMeter.beatsPerBar &&
          option.beatUnit === (currentMeter.beatUnit ?? 4),
      ) ??
      METER_OPTIONS[0] ?? { beatsPerBar: 4, beatUnit: 2, label: "2/2" },
  );
  const [pickup, setPickup] = useState<number | null>(null);
  const [applyToPast, setApplyToPast] = useState(true);
  const [error, setError] = useState<string | null>(null);

  if (!open) {
    return (
      <div className="mt-3">
        <button
          type="button"
          onClick={() => setOpen(true)}
          className="min-h-11 rounded-full bg-[var(--surface-2)] px-5 text-sm text-[var(--text)]"
        >
          {currentMeter?.corrected
            ? `拍子は ${meterLabelOf(currentMeter)} で覚えてるよ（直す）`
            : "拍子が違っていたら教えて"}
        </button>
        {notice && (
          <p className="mt-2 text-sm leading-relaxed text-[var(--dim)]" aria-live="polite">
            {notice}
          </p>
        )}
      </div>
    );
  }
  return (
    <div className="mt-3 rounded-2xl bg-[var(--surface-2)] px-4 py-3">
      <p className="text-sm font-medium">この曲の拍子を教えて</p>
      <p className="mt-1 text-sm leading-relaxed text-[var(--dim)]">
        {currentMeter
          ? currentMeter.corrected
            ? `今は教えてもらった ${meterLabelOf(currentMeter)} 拍子で書いてるよ。`
            : `今は ${meterLabelOf(currentMeter)} 拍子の推定で書いてるよ。`
          : "今は拍子を読み取れていないよ。"}
        教えてもらった拍子で記譜し直して、小節数も声かけも更新するね。
        {memo ? `「${memo}」の拍子として覚えて、次回もその拍子で読むよ。` : ""}
      </p>
      <div className="mt-2 flex flex-wrap gap-2" role="group" aria-label="拍子の選択">
        {METER_OPTIONS.map((option) => (
          <button
            key={option.label}
            type="button"
            aria-pressed={choice.label === option.label}
            onClick={() => {
              setChoice(option);
              setPickup((value) =>
                value != null && value >= option.beatsPerBar ? null : value,
              );
            }}
            className={`min-h-11 rounded-full px-5 text-base font-medium ${
              choice.label === option.label
                ? "bg-[var(--accent)] text-[var(--on-accent)]"
                : "bg-[var(--surface)] text-[var(--dim)]"
            }`}
          >
            {option.label}
          </button>
        ))}
      </div>
      <p className="mt-3 text-sm text-[var(--dim)]">冒頭の弱起（任意）</p>
      <div className="mt-1 flex flex-wrap gap-2" role="group" aria-label="弱起の長さ">
        <button
          type="button"
          aria-pressed={pickup === null}
          onClick={() => setPickup(null)}
          className={`min-h-11 rounded-full px-4 text-sm ${
            pickup === null
              ? "bg-[var(--accent)] font-medium text-[var(--on-accent)]"
              : "bg-[var(--surface)] text-[var(--dim)]"
          }`}
        >
          自動で読む
        </button>
        {Array.from({ length: choice.beatsPerBar }, (_, beats) => (
          <button
            key={beats}
            type="button"
            aria-pressed={pickup === beats}
            onClick={() => setPickup(beats)}
            className={`min-h-11 rounded-full px-4 text-sm ${
              pickup === beats
                ? "bg-[var(--accent)] font-medium text-[var(--on-accent)]"
                : "bg-[var(--surface)] text-[var(--dim)]"
            }`}
          >
            {beats === 0 ? "弱起なし" : `弱起${beats}拍`}
          </button>
        ))}
      </div>
      {memo && pastCount > 0 && (
        <label className="mt-3 flex min-h-11 items-center gap-2 text-sm">
          <input
            type="checkbox"
            checked={applyToPast}
            onChange={(event) => setApplyToPast(event.target.checked)}
            className="h-5 w-5"
          />
          同じ曲の過去の記録（{pastCount}件）にも適用する
        </label>
      )}
      {error && (
        <p role="alert" className="mt-2 text-sm text-red-600 dark:text-red-400">
          {error}
        </p>
      )}
      {notice && (
        <p className="mt-2 text-sm leading-relaxed text-[var(--dim)]" aria-live="polite">
          {notice}
        </p>
      )}
      <div className="mt-3 flex flex-wrap gap-2">
        <button
          type="button"
          disabled={busy}
          onClick={() => {
            setError(null);
            void onApply(choice, pickup, applyToPast)
              .then(() => setOpen(false))
              .catch(() =>
                setError("拍子の補正を保存できなかった。もう一度試してみて。"),
              );
          }}
          className="min-h-11 rounded-full bg-[var(--accent)] px-6 font-medium text-[var(--on-accent)] disabled:opacity-60"
        >
          {busy ? "記譜し直してる…" : `${choice.label} で記譜し直す`}
        </button>
        <button
          type="button"
          disabled={busy}
          onClick={() => setOpen(false)}
          className="min-h-11 rounded-full bg-[var(--surface)] px-5 text-sm text-[var(--dim)] disabled:opacity-60"
        >
          やめる
        </button>
      </div>
    </div>
  );
}

/**
 * Imagined phrase notation for the next step, wrapped into
 * systems (段組み, user 2026-12-17) only as density demands:
 * an ordinary two-bar phrase is one system, a dense phrase
 * wraps onto further 段 at readable size. Clefs repeat on
 * every system, the time signature stays on the first only,
 * and bar numbers keep the whole performance's counting.
 * The result score above stays one horizontally scrolling
 * staff; only the phrase wraps.
 */
function PhraseSystems({
  quantized,
  caption,
  heightPx,
}: {
  quantized: QuantizedOverlay | null;
  caption: ScoreCaption;
  heightPx: number;
}) {
  const systems = useMemo(() => {
    if (!quantized) return [];
    const ranges = phraseSystemRanges(quantized);
    return ranges.map((range, i) =>
      sliceQuantizedSystem(quantized, range.startBeat, range.endBeat, {
        isFirst: i === 0,
        isLast: i === ranges.length - 1,
      }),
    );
  }, [quantized]);
  if (!quantized || systems.length === 0) return null;
  return (
    <div className="flex w-full flex-col">
      {systems.map((system, i) => (
        <GrandStaff
          key={i}
          staffGapSteps={SCORE_STAFF_GAP_STEPS}
          live={null}
          active={false}
          compact
          fitToWidth
          scoreScale={PHRASE_SCORE_SCALE}
          compactHeightPx={heightPx}
          quantized={system}
          caption={i === systems.length - 1 ? caption : null}
          noteLabel={null}
          placeholder={null}
        />
      ))}
    </div>
  );
}

function PhraseStaff({ phrase }: { phrase: PhraseSuggestion }) {
  const quantized = useMemo(() => {
    const written = quantizeNotes(phrase.features, {
      barNumberOffset: phrase.startBar - 1,
    });
    return written ? { ...written, showTempoMark: false } : null;
  }, [phrase]);
  return (
    <PhraseSystems
      quantized={quantized}
      heightPx={PHRASE_SYSTEM_HEIGHT_PX}
      caption={{
        summary: `${phrase.label}。弾きたかった形を想像して書いた目安だよ。${phrase.imaginedNotes > 0 ? "下の譜表の頭の音は想像で足した目安だよ。" : ""}`,
      }}
    />
  );
}

/**
 * The written score, one grand staff per take. A retake
 * （弾き直し） starts a new staff under the bar numbers it
 * returned to, with a heading saying where the player went
 * back to — the overlap is drawn again, not counted on.
 */
function ScoreSegments({
  features,
  history,
  caption,
}: {
  features: FeatureSummary;
  history: LiveState["history"];
  caption: ScoreCaption | null;
}) {
  const segments = useMemo(() => splitScoreSegments(features), [features]);
  return (
    // Takes stack full-width, each one grand staff scrolling
    // sideways (user correction, 2026-12-13: no wrapping into
    // systems). The same bars appear under the same numbers
    // in each take and can be read against each other. The
    // records list widens to match while a score like this is
    // open (see data-score-segments).
    <div data-score-segments className="flex w-full flex-col items-center">
      {segments.map((segment, index) => {
        const startSec = segment.retake?.atSec ?? -Infinity;
        const endSec = segments[index + 1]?.retake?.atSec ?? Infinity;
        const segmentHistory = history.filter(
          (point) => point.t >= startSec - 0.05 && point.t < endSec,
        );
        const live: LiveState = {
          elapsedSec: features.durationSec,
          level: 0,
          sounding: false,
          onsetCount: features.onsetCount,
          pauseCount: 0,
          noteLabel: null,
          midi: null,
          midis: [],
          history: segmentHistory,
          segmentSec: 0,
          segmentOnsetCount: 0,
          silenceSec: 0,
        };
        const overlapBars = segment.retake
          ? Math.round(
              (segment.retake.overlapBeats /
                (features.meter?.beatsPerBar ?? 4)) *
                10,
            ) / 10
          : 0;
        return (
          <div key={index} className="flex w-full flex-col items-center">
            {segments.length > 1 && (
              // The heading's bar number matches the small
              // accent-pilled number printed at the first bar
              // below it, so the place can be found at a glance.
              <p className="mt-4 w-full px-1 text-base font-semibold">
                {segment.retake
                  ? `${index + 1}つ目の捉え直し：第${segment.returnedToBarNumber ?? segment.firstBarNumber}小節あたりへ戻って弾き直し（重なり約${overlapBars}小節${segment.retake.connected ? "、重なった部分を越えてつながった" : ""}）`
                  : `1つ目の捉え直し：第${segment.firstBarNumber}小節から`}
              </p>
            )}
            <SegmentStaff
              features={segment.features}
              live={live}
              barNumberOffset={segment.barNumberOffset}
              caption={index === segments.length - 1 ? caption : null}
            />
          </div>
        );
      })}
    </div>
  );
}

function SegmentStaff({
  features,
  live,
  barNumberOffset,
  caption,
}: {
  features: FeatureSummary;
  live: LiveState;
  barNumberOffset: number;
  caption: ScoreCaption | null;
}) {
  const quantized = useMemo(
    () => quantizeNotes(features, { barNumberOffset }),
    [features, barNumberOffset],
  );
  return (
    <GrandStaff
      staffGapSteps={SCORE_STAFF_GAP_STEPS}
      live={live}
      active={false}
      compact
      quantized={quantized}
      caption={caption}
      noteLabel={null}
      placeholder={null}
    />
  );
}

// Playback / download / delete for one recording, plus
// re-analysis: the recording is replayed through the listening
// engine on-device and its written score (bar numbers included)
// is shown again, so a past session's notation can be looked at
// and a place named by bar number. Deleting is two-step so a
// stray tap cannot erase the recorded audio.
function RecordingControls({
  recording,
  mode,
  sessionMeter,
  taughtMeter,
  onChanged,
}: {
  recording: Recording;
  mode?: Mode;
  // The session's stored meter; when it is the player's
  // correction, re-analysis is written under it, not under a
  // fresh estimate that would undo the teaching.
  sessionMeter?: Session["meter"];
  // The meter taught for the song itself. It wins over the
  // session's stored meter: a session saved before the
  // teaching (or not yet re-derived by the on-load repair)
  // would otherwise be re-analysed under a fresh estimate —
  // the score showed 4/4 while its own caption said the
  // taught 2/2.
  taughtMeter?: SongMeter | null;
  onChanged: () => Promise<unknown>;
}) {
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [analysis, setAnalysis] = useState<ReplayResult | null>(null);
  const [analyzing, setAnalyzing] = useState(false);
  const [analyzeProgress, setAnalyzeProgress] = useState(0);
  const [analysisError, setAnalysisError] = useState<string | null>(null);
  const [filledSummary, setFilledSummary] = useState<string | null>(null);

  const runAnalysis = async () => {
    if (analyzing) return;
    setAnalyzing(true);
    setAnalyzeProgress(0);
    setAnalysisError(null);
    try {
      const result = await analyzeRecordingUrl(
        recording.url,
        {
          polyphonic: mode !== "voice",
          touchReject: mode !== "band",
        },
        setAnalyzeProgress,
      );
      if (taughtMeter) {
        const estimated = result.features.meter;
        result.features = {
          ...result.features,
          meter: {
            beatsPerBar: taughtMeter.beatsPerBar,
            beatUnit: taughtMeter.beatUnit,
            confidence: 0.95,
            phase:
              taughtMeter.pickupBeats != null
                ? (taughtMeter.beatsPerBar -
                    (taughtMeter.pickupBeats % taughtMeter.beatsPerBar)) %
                  taughtMeter.beatsPerBar
                : (estimated?.phase ?? 0) % taughtMeter.beatsPerBar,
            corrected: true,
          },
        };
      } else if (sessionMeter?.corrected) {
        result.features = {
          ...result.features,
          meter: {
            beatsPerBar: sessionMeter.beatsPerBar,
            beatUnit: sessionMeter.beatUnit,
            confidence: 0.95,
            phase: sessionMeter.phase,
            corrected: true,
          },
        };
      }
      setAnalysis(result);
      // A session saved before measure summaries existed gains
      // one from this re-analysis, so its record and any chat
      // handoff can name places by bar number from now on.
      if (recording.sessionId != null) {
        try {
          const filled = await api.fillMeasureSummary({
            id: recording.sessionId,
            features: result.features,
          });
          if (filled.measureSummary) setFilledSummary(filled.measureSummary);
          if (filled.updated) await onChanged();
        } catch {
          // The score on screen is the point; filling the record
          // can be retried by analysing again.
        }
      }
    } catch {
      setAnalysisError(
        "この録音をこの端末で再解析できなかった。音声の形式を読み取れなかったみたい。",
      );
    } finally {
      setAnalyzing(false);
    }
  };

  const analysisQuantized = useMemo(
    () => (analysis ? quantizeNotes(analysis.features) : null),
    [analysis],
  );
  const analysisSummary = useMemo(
    () =>
      analysis
        ? summarizeMeasures({
            notes: analysis.features.notes,
            tempoBpm: analysis.features.tempoBpm,
            meter: analysis.features.meter,
            retakes: analysis.features.retakes,
          })
        : null,
    [analysis],
  );
  const analysisLive: LiveState | null = analysis
    ? {
        elapsedSec: analysis.features.durationSec,
        level: 0,
        sounding: false,
        onsetCount: analysis.features.onsetCount,
        pauseCount: 0,
        noteLabel: null,
        midi: null,
        midis: [],
        history: analysis.history,
        segmentSec: 0,
        segmentOnsetCount: 0,
        silenceSec: 0,
      }
    : null;
  const deleteRecording = useMutation({
    mutationFn: () => api.deleteRecording({ id: recording.id }),
    onSuccess: async () => {
      setError(null);
      setConfirmingDelete(false);
      await onChanged();
    },
    onError: () => setError("録音を消せなかった。もう一度試してみて。"),
  });
  const ext = recording.mimeType.includes("mp4")
    ? "m4a"
    : recording.mimeType.includes("ogg")
      ? "ogg"
      : "webm";
  return (
    <div className="mt-2">
      <audio
        controls
        preload="none"
        src={recording.url}
        aria-label="録音を再生する"
        className="w-full"
      />
      <p className="mt-1 text-xs text-[var(--dim)]">
        {formatDuration(recording.durationSec)}・
        {(recording.sizeBytes / 1024 / 1024).toFixed(1)}MB
      </p>
      {confirmingDelete ? (
        <div className="mt-2 flex flex-wrap items-center gap-2">
          <p className="text-sm text-[var(--dim)]">この録音を消す？</p>
          <button
            type="button"
            disabled={deleteRecording.isPending}
            onClick={() => deleteRecording.mutate()}
            className="min-h-11 rounded-full bg-red-700 px-5 text-sm font-medium text-white disabled:opacity-60"
          >
            録音を消す
          </button>
          <button
            type="button"
            onClick={() => setConfirmingDelete(false)}
            className="min-h-11 rounded-full bg-[var(--surface)] px-4 text-sm text-[var(--dim)]"
          >
            やめる
          </button>
        </div>
      ) : (
        <div className="mt-2 flex flex-wrap gap-2">
          <a
            href={recording.url}
            download={`recording-${recording.id}.${ext}`}
            className="flex min-h-11 items-center rounded-full bg-[var(--surface)] px-5 text-sm text-[var(--text)]"
          >
            ダウンロード
          </a>
          <button
            type="button"
            disabled={analyzing}
            onClick={() => void runAnalysis()}
            className="min-h-11 rounded-full bg-[var(--accent-soft)] px-5 text-sm font-medium text-[var(--text)] disabled:opacity-60"
          >
            {analyzing
              ? `録音を再解析してる…${Math.round(analyzeProgress * 100)}%`
              : analysis
                ? "もう一度、録音から記譜を見る"
                : "録音から記譜を見る"}
          </button>
          <button
            type="button"
            onClick={() => setConfirmingDelete(true)}
            className="min-h-11 rounded-full bg-[var(--surface)] px-5 text-sm text-[var(--dim)]"
          >
            録音を削除
          </button>
        </div>
      )}
      {error && (
        <p className="mt-2 text-sm text-red-700" aria-live="polite">
          {error}
        </p>
      )}
      {analysisError && (
        <p className="mt-2 text-sm text-red-700" aria-live="polite">
          {analysisError}
        </p>
      )}
      {analysis && (
        <div className="mt-3">
          <p className="text-xs font-medium tracking-wide text-[var(--dim)]">
            録音を再解析した記譜（推定）
          </p>
          {(filledSummary ?? analysisSummary?.text) && (
            <p className="mt-1 text-sm leading-relaxed">
              <span className="font-medium text-[var(--dim)]">記譜の小節　</span>
              {filledSummary ?? analysisSummary?.text}
            </p>
          )}
          <ScoreSegments
            features={analysis.features}
            history={analysisLive?.history ?? []}
            caption={
              analysisQuantized && analysis.features.tempoBpm != null
                ? {
                    summary: `推定テンポ BPM ${Math.round(analysis.features.tempoBpm)}${analysis.features.meter ? (analysis.features.meter.corrected ? `、教えてもらった ${meterLabelOf(analysis.features.meter)} 拍子で書いたよ` : `・${meterLabelOf(analysis.features.meter)} 拍子の推定で書いた目安だよ`) : "で書いた目安だよ。拍子を読み取れなかったので小節線はないよ"}。横にスクロールして辿れるよ。`,
                    detail: `テンポは4分音符で BPM ${Math.round(analysis.features.tempoBpm)} の推定で、その拍に合わせて書いてあるよ。${
                      analysisQuantized.beatsPerBar != null
                        ? "小節番号は譜表の上に書いてあるよ（最初の完全な小節が第1小節で、弱起には番号を付けていないよ）。"
                        : ""
                    }${analysis.features.retakes.length > 0 ? "弾き直しの区切りごとに大譜表を分けてあるよ。" : ""}音がない側の譜表にも休符を書いてあるよ。薄い色の線は検出した音の高さそのままだよ。`,
                  }
                : {
                    summary:
                      "テンポを推定できなかったので、音符の重ね表示はしていないよ。",
                  }
            }
          />
          {analysis.features.pitchContour && (
            <p className="mt-2 text-sm leading-relaxed text-[var(--dim)]">
              <span className="font-medium">音程の流れ　</span>
              {analysis.features.pitchContour}
            </p>
          )}
        </div>
      )}
    </div>
  );
}

function SessionCard({
  session,
  recording,
  allSessions,
  allRecordings,
  songMeter,
  onChanged,
}: {
  session: Session;
  recording: Recording | null;
  allSessions: Session[];
  allRecordings: Recording[];
  // A meter the player taught us for this song, if any.
  songMeter: SongMeter | null;
  onChanged: () => Promise<unknown>;
}) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(session.memo ?? "");
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const chatShare = useChatShare();
  const shareState = chatShare.state;
  const shareError = chatShare.error;
  const [correctionBusy, setCorrectionBusy] = useState(false);
  const [correctionNotice, setCorrectionNotice] = useState<string | null>(null);

  const applyCorrection = async (
    choice: MeterChoice,
    pickupBeats: number | null,
    applyToPast: boolean,
  ) => {
    setCorrectionBusy(true);
    setCorrectionNotice(null);
    try {
      const rederived = await applyCorrectionToPastSession(
        session,
        recording,
        choice,
        pickupBeats,
      );
      let pastNote = "";
      if (applyToPast && session.memo) {
        const past = allSessions.filter(
          (entry) => entry.memo === session.memo && entry.id !== session.id,
        );
        let done = 0;
        let recordedOnly = 0;
        for (const entry of past) {
          const entryRecording =
            allRecordings.find((item) => item.sessionId === entry.id) ?? null;
          try {
            if (
              await applyCorrectionToPastSession(
                entry,
                entryRecording,
                choice,
                pickupBeats,
              )
            ) {
              done += 1;
            } else {
              recordedOnly += 1;
            }
          } catch {
            recordedOnly += 1;
          }
        }
        if (past.length > 0) {
          pastNote = `同じ曲の他の記録${past.length}件にも適用したよ（記譜し直せたのが${done}件${recordedOnly > 0 ? `、録音がない${recordedOnly}件は拍子の記録だけ更新したよ` : ""}）。`;
        }
      }
      setCorrectionNotice(
        rederived
          ? `${choice.label} 拍子で記譜し直して、小節数と声かけも更新したよ。${pastNote}`
          : `${choice.label} 拍子として記録したよ。録音がないので、この記録の小節数は書き直せていないよ。${pastNote}`,
      );
      await onChanged();
    } finally {
      setCorrectionBusy(false);
    }
  };

  const updateMemo = useMutation({
    mutationFn: (memo: string) => api.updateMemo({ id: session.id, memo }),
    onSuccess: async () => {
      setEditing(false);
      setError(null);
      await onChanged();
    },
    onError: () => setError("メモを保存できなかった。もう一度試してみて。"),
  });
  const deleteSession = useMutation({
    mutationFn: () => api.deleteSession({ id: session.id }),
    onSuccess: async () => {
      setError(null);
      await onChanged();
    },
    onError: () => setError("消せなかった。もう一度試してみて。"),
  });

  const date = new Date(session.createdAt);
  const dateLabel = date.toLocaleString("ja-JP", {
    month: "numeric",
    day: "numeric",
    weekday: "short",
    hour: "numeric",
    minute: "2-digit",
  });

  return (
    <li className="rounded-3xl bg-[var(--surface)] px-3 py-3 sm:px-4 xl:mx-auto xl:w-full xl:max-w-md xl:has-[[data-score-segments]]:max-w-none">
      <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1 text-sm">
        <span className="font-medium">{dateLabel}</span>
        <span className="text-[var(--dim)]">{MODE_LABEL[session.mode]}</span>
        <span className="text-[var(--dim)]">{formatDuration(session.durationSec)}</span>
        {session.memo && !editing && <span className="text-[var(--accent)]">{session.memo}</span>}
        {session.meter && (
          <span className="text-[var(--dim)]">
            {session.meter.label}拍子{session.meter.corrected ? "（教えてもらった拍子）" : ""}
          </span>
        )}
      </div>

      {session.pitchContour && (
        <p className="mt-3 rounded-2xl bg-[var(--surface-2)] px-4 py-2.5 text-sm leading-relaxed">
          <span className="font-medium text-[var(--dim)]">音程の流れ　</span>
          {session.pitchContour}
        </p>
      )}
      {session.measureSummary && (
        <p className="mt-2 text-sm leading-relaxed text-[var(--dim)]">
          <span className="font-medium">記譜の小節　</span>
          {session.measureSummary}
        </p>
      )}
      <p className="font-voice mt-3 leading-loose">{session.heard}</p>
      <p className="mt-2 text-sm leading-relaxed text-[var(--dim)]">
        次の一手：<span className="text-[var(--text)]">{session.nextStep}</span>
      </p>

      {recording && (
        <div className="mt-3 rounded-2xl bg-[var(--surface-2)] px-4 py-3">
          <p className="text-xs font-medium tracking-wide text-[var(--dim)]">
            録音
          </p>
          <RecordingControls
            recording={recording}
            mode={session.mode}
            sessionMeter={session.meter}
            taughtMeter={songMeter}
            onChanged={onChanged}
          />
        </div>
      )}

      <MeterCorrectionPanel
        currentMeter={
          session.meter
            ? {
                beatsPerBar: session.meter.beatsPerBar,
                beatUnit: session.meter.beatUnit,
                confidence: session.meter.confidence,
                phase: session.meter.phase,
                corrected: session.meter.corrected,
              }
            : null
        }
        memo={session.memo}
        pastCount={
          session.memo
            ? allSessions.filter(
                (entry) => entry.memo === session.memo && entry.id !== session.id,
              ).length
            : 0
        }
        busy={correctionBusy}
        notice={correctionNotice}
        onApply={applyCorrection}
      />

      {editing ? (
        <form
          className="mt-3 flex gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            updateMemo.mutate(draft.trim());
          }}
        >
          <label htmlFor={`memo-${session.id}`} className="sr-only">
            曲名やメモ
          </label>
          <input
            {...FIELDS.updateMemo.memo}
            id={`memo-${session.id}`}
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
            placeholder="曲名やメモ"
            className="min-h-11 min-w-0 flex-1 rounded-full border border-[var(--border)] bg-[var(--bg)] px-4 text-sm"
          />
          <button
            type="submit"
            disabled={updateMemo.isPending}
            className="min-h-11 shrink-0 rounded-full bg-[var(--accent)] px-5 text-sm font-medium text-[var(--on-accent)] disabled:opacity-60"
          >
            保存
          </button>
          <button
            type="button"
            onClick={() => {
              setDraft(session.memo ?? "");
              setEditing(false);
            }}
            className="min-h-11 shrink-0 rounded-full bg-[var(--surface-2)] px-4 text-sm text-[var(--dim)]"
          >
            やめる
          </button>
        </form>
      ) : confirmingDelete ? (
        <div className="mt-3 flex items-center gap-2">
          <p className="text-sm text-[var(--dim)]">この記録を消す？</p>
          <button
            type="button"
            disabled={deleteSession.isPending}
            onClick={() => deleteSession.mutate()}
            className="min-h-11 rounded-full bg-red-700 px-5 text-sm font-medium text-white disabled:opacity-60"
          >
            消す
          </button>
          <button
            type="button"
            onClick={() => setConfirmingDelete(false)}
            className="min-h-11 rounded-full bg-[var(--surface-2)] px-4 text-sm text-[var(--dim)]"
          >
            やめる
          </button>
        </div>
      ) : (
        <div className="mt-2 flex flex-wrap gap-1">
          {!isStaticBuild && (
          <button
            type="button"
            disabled={shareState === "sending" || shareState === "sent"}
            onClick={() => chatShare.send(session.id)}
            className="min-h-11 px-3 text-sm text-[var(--accent)] underline underline-offset-4 disabled:opacity-60"
          >
            {shareState === "sent"
              ? "チャットに届いたよ"
              : shareState === "sending"
                ? "チャットへ渡してる…"
                : shareState === "error"
                  ? "もう一度チャットへ送る"
                  : "チャットで話す"}
          </button>
          )}
          <button
            type="button"
            onClick={() => setEditing(true)}
            className="min-h-11 px-3 text-sm text-[var(--dim)] underline underline-offset-4"
          >
            メモを編集
          </button>
          <button
            type="button"
            onClick={() => setConfirmingDelete(true)}
            className="min-h-11 px-3 text-sm text-[var(--dim)] underline underline-offset-4"
          >
            記録を消す
          </button>
        </div>
      )}
      <p className="h-5 text-xs text-[var(--dim)]" aria-live="polite">
        {shareState === "sent"
          ? "サイドチャットで声をかけるね。そちらで話そう。"
          : shareState === "error"
            ? (shareError ?? "")
            : shareState === "sending"
              ? "受け渡しを確認してるよ。少し待ってね。"
              : ""}
      </p>
      {error && (
        <p role="alert" className="mt-2 text-sm text-red-600 dark:text-red-400">
          {error}
        </p>
      )}
    </li>
  );
}
