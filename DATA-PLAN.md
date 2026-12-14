# Data Plan

No external data sources: the artifact is populated by user input and its own actions. If that changes, finalize the plan again with a `data_plan` object carrying the `markdown` body.

One external data source, for auto-update: `version.json` in the
distribution repository
(https://raw.githubusercontent.com/mahcmuj/practice-partner/main/version.json),
fetched by the `checkForUpdate` action on open (throttled to
once per 6 hours) and daily by schedule. It carries only the
newest released version number and a one-line change note; the
installed version is `APP_VERSION` in `server/src/version.ts`.
A failed fetch records the error and never invents a version.

One external asset: the Noto Music font from Google Fonts
(https://fonts.googleapis.com/css2?family=Noto+Music&display=swap),
loaded in `client/index.html` to render the Unicode Musical Symbols
glyphs (clefs, noteheads, rests, accidentals, barlines) on the grand
staff. It is a font, not data; when it cannot load, the identical
glyphs are filled from outlines embedded in `client/src/glyphs.ts`
(Noto Music, SIL Open Font License 1.1), so no symbol can render as
tofu.
