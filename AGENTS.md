# Building this web artifact

This directory is a web artifact — a TypeScript space: a React client in
`client/`, server actions in `server/src/actions.ts`, the schema in
`server/src/schema.ts`, and Drizzle SQL migrations in `drizzle/` (see
`space.json` for its runtime and slug).

Build, audit, and ship it only through the web-artifact tools your builder
instructions describe. Do not hand-edit the built bundle under
`~/workspace/ts-spaces/<slug>/.space-build/`, and do not `bun run build`:
neither publishes the artifact.

If you are not the builder subagent (for example, the main assistant landed
here), do not build from this directory. List the existing artifacts and
request a change by describing the edit — that spawns a builder to do the
work.

## This artifact's data

This artifact's data lives in `~/workspace/ts-spaces/<slug>/app.db`, managed by
the app. If you are the main agent, follow your own Artifacts instructions for
reading and changing a web artifact's records. Do not run sqlite or scripts
against `~/workspace/ts-spaces/<slug>/app.db`.

## GitHub push policy

The app source is mirrored to github.com/mahcmuj/practice-partner
(source files only; never screenshots or practice records). Standing
user instruction (2026-12-13): a change that does not resolve an
issue needs no pull request — push it straight to `main`. Use a PR
when the change resolves an issue (so review happens there), and
merge only with the user's permission. Before pushing, run the same
check CI runs locally (`bun test tests/`, with ffmpeg available) and
confirm it passes in the development environment first; do not push
and wait for CI to find out.

## Version bump rule (auto-update)

Installed Spaces auto-update from the GitHub repository: they
compare `APP_VERSION` in `server/src/version.ts` against
`version.json` at the repository root (README「更新」). So every
push meant to reach installed Spaces must bump BOTH to the same
new version, with a one-line `notes` in `version.json` saying
what changed for the player. A push without a bump reaches
nobody until the next bump carries it. tests/update.test.ts
fails if the two disagree. Note the author's own Space is the
development copy: if it holds changes not yet pushed, an
auto-update from the repository must not clobber them — the
update request says so, and pushing promptly after each edit
keeps the two in step.

## Score component review rule

Whenever the score component changes (`client/src/GrandStaff.tsx`, `client/src/notation.ts`, or
`client/src/glyphs.ts` — notation, spacing, glyphs, stems, rests,
accidentals, time signature, or the pitch trace under the score), a
professional-pianist reviewer must look at rendered screenshots of it
before the change ships. This is a standing user instruction
(2026-12-13): 「楽譜コンポーネントは常にピアノ奏者に見てもらうようにして」.

- Show the reviewer at least the demo result screen (scrolled so the
  final bar and final barline are visible) and a notation check that
  covers chord accidentals, dotted values, flags, and whole/half
  rests in one view.
- Fix the reviewer's findings, re-render, and show the result again;
  repeat until the reviewer accepts it as a readable score.
- Do not ship a score-component change on the builder's own visual
  check alone, and do not compromise on the demo: it is our own
  material, so its sound and detection must be made to work, not
  excused.

## Auto-drive (conahcnuj)

`.github/workflows/auto-drive.yml` is pinned to `conahcnuj/conahcnuj`
release `v2026.12.17.1` (commit
`e2600fca9ef147d9e70aa9412c3ba2398649e95f`).

Both workflows are pinned to the same `conahcnuj/conahcnuj` release
(`v2026.12.17.1`, commit `e2600fca9ef147d9e70aa9412c3ba2398649e95f`). When
updating the pin, update the `uses:` in both
`.github/workflows/auto-drive.yml` and `.github/workflows/auto-merge.yml`,
and this note, together.

Issue auto-drive is enabled via `.github/workflows/auto-drive.yml`
(conahcnuj/conahcnuj reusable `issue-driver.yml`, environment `conahcnuj`).
Owner-approved auto-merge is enabled via `.github/workflows/auto-merge.yml`
(conahcnuj reusable `owner-approved-auto-merge.yml`, pinned to
v2026.12.17.1, squash): a PR approved by the repository owner
(@mahcmuj) merges automatically once CI is green. Without owner
approval, merging remains the user's decision.

Rules the driver must follow in this repository:

- `main` is the Space version only; never add static-version code to `main`.
  The static version lives on the `static-pages` branch and reaches the
  public site through a PR to the nahcnuj fork — do not merge that PR.
- Commits must be signed/Verified. Run `bun test tests/` (CI equivalent)
  and confirm it passes before pushing or requesting review.
- Score-component changes (`GrandStaff.tsx`, `notation.ts`, `glyphs.ts`)
  require professional-pianist review of rendered screenshots before
  shipping, per the rule above.
- Never commit practice records, recordings, personal data, screenshots,
  `app.db`, `node_modules`, or `.bun-cache`. Check `git ls-files` before
  pushing.
- Bump `version.json` and `server/src/version.ts` together for any change
  meant to reach installed Spaces (see version bump rule above).
