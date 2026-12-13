# Tests

Run with:

```sh
bun test tests/
```

(or `bun run test`). The only external tool needed is `ffmpeg`,
used to decode the recorded fixtures; CI installs it. The tests
import the app's own `client/src/audio.ts` and
`client/src/notation.ts` directly — neither imports React or any
package — so they run the same with or without `node_modules`.
CI still runs `bun ci` first, so the locked dependency versions
are what is installed when the tests run.

`coaching.test.ts` and `chat-share.test.ts` import the pure logic
in `server/src/coaching.ts` / `server/src/chat-share.ts` (no SDK
imports). The chat-share tests replace the external send
(`ctx.agent.spawnTask` and the background agent's relay into the
side chat) with a test double and pin destination, step order,
success/failure recording, and re-send behaviour; real delivery
is verified by a labelled test send (`shareSessionToChat` with
`test: true`), not in CI.

## How the replay works

`replay.ts` plays a recorded session back through the real
`ListeningEngine` without a browser. The engine only talks to an
`AnalyserNode`, so the harness supplies a stand-in that reproduces
the Web Audio analyser algorithm (8192-point FFT, Blackman window,
0.55 smoothing, −115 dB floor) and steps it at 60 frames per
second, at the microphone path's ×2 makeup gain — the debug
recording holds the raw microphone signal, before that gain. The
result is the same `FeatureSummary` the result screen is built
from, so a test can assert on detected notes, the contour words,
and tempo exactly as the user would see them.

## Fixtures

Fixtures are stored base64-encoded (`*.webm.b64`) because the
push tooling used for this repository carries text files only.
The bytes are otherwise untouched: each test checks the SHA-256
of the decoded fixture against the original recording, so the
audio under test is provably the recording it claims to be. To
listen to one:

```sh
base64 -d fixtures/speaker-scale-2026-12-13.webm.b64 > /tmp/scale.webm
```

### speaker-scale-2026-12-13.webm.b64

The user's own debug recording from 2026-12-13, committed as a
test input with their permission. A one-octave C major scale up
and down (15 notes), played quietly through a small speaker into
the phone microphone. It caught two real bugs: the speaker's
resonance inflating ミ4's 3rd partial into phantom notes
(シ5 / ミ6 / ミ2), and legato decay being written as rests.
SHA-256 of the decoded file:
`372f233c04ce1b9f02d636ee7d50f9f6187f0e1b975865e4327a30e9f69bcbb1`
