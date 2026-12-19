// The installed version of this Space, and where the newest
// released version is announced.
//
// Release discipline (AGENTS.md): every push to the distribution
// repository that installed Spaces should pick up bumps BOTH this
// constant and version.json at the repository root to the same
// version, with a one-line note in version.json. Installed Spaces
// fetch version.json from the raw URL below (the GitHub API is
// rate-limited for unauthenticated callers; raw is not), compare
// it with APP_VERSION, and offer — or, when auto-update is on,
// start — the update. tests/update.test.ts pins the two files to
// the same version so they cannot drift apart silently.

export const APP_VERSION = "1.5.10";

export const UPDATE_MANIFEST_URL =
  "https://raw.githubusercontent.com/mahcmuj/practice-partner/main/version.json";

export const UPDATE_REPO_URL = "https://github.com/mahcmuj/practice-partner";
