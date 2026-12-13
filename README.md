# practice-partner

練習相手 — a one-tap music practice companion that listens through
the smartphone or tablet microphone and gives encouraging coaching
suggestions. It runs as a Muse web artifact (Space); this
repository holds its source.

## Dependencies and CI

The app imports `@hatch/space-sdk`, which is only available inside
Muse (a local `file:` tarball there), so it is deliberately not
listed in this repository's `package.json` / `bun.lock`: with it,
`bun ci` cannot run anywhere else, including CI. Everything else
is locked in `bun.lock` and CI installs it with `bun ci` before
running `bun test tests/`. The tests import only
`client/src/audio.ts` and `client/src/notation.ts`, neither of
which depends on React or the SDK. Building or typechecking the
full app requires the Muse environment, where the SDK is present.
