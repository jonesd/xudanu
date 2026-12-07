# FR-170 — One-click install: the DMG and the first-run app

> **Status:** Proposed (2026-11-30). Queued as the first build after
> FR-63 Phase 1. The requirement was set from first-hand install
> friction the same week the agent experiment was chosen — this is
> the pivot memo's Step 3 ("one-command packaging"), promoted from
> "half a day, nice-to-have" to the requirement.
>
> **Related:** FR-141 (the MCP surface this eventually feeds),
> `.github/workflows/release.yml` (where it builds), QUICKSTART.md
> (the Terminal path it wraps), FR-148/FR-149 (the mobile shipping
> path — same class of problem, different substrate).

## Motivation

The release is correct and complete — and installation is a
five-decision Terminal ritual: download, extract, clear the
quarantine flag, choose a directory, choose a port, know which URL
to open. On 2026-11-30 the project owner failed his own install:
extracted beside a months-old source checkout of the same name, ran
without `--static-dir`, and read the fresh empty instance as "old."
If the person who built the engine trips on the stairs, a
non-technical reader does not get up them at all.

The bar, stated by the owner: **a non-technical person must install
and be running within a few minutes.** Concretely: download one
file, double-click it, be reading something — Terminal never opened.

The engine already meets this bar internally: one binary, zero
dependencies, frontend served by the binary itself, and
`--seed-links-demo` fills a fresh docuverse with the Links Course
and the Curator's Tour (guided content, not a blank screen). The
gap is purely packaging.

## Evidence addendum — the tarball audit (2026-12-01)

The v1.22.6 tarball was run exactly as a first-timer would
(extracted release, fresh data dir, the seed flags). Verified
findings:

- `/` serves the **modern app** (title "Xudanu — transclusion-
  native collaborative editing") — not the classic client — with
  or without the release-notes command's `--static-dir dist`.
- `/classic/` is an SPA fallback serving the same modern index —
  **the classic client is unreachable from the tarball through
  any documented command.**
- Root cause (reproduced locally, both the old and new packaging
  scripts): the workflow's `cp -r web/app/dist dist/` nests the
  app one level deep — staging `dist/dist/`, which IS the
  archive's `./dist/` — while `cp -r web/classic/dist
  dist/classic` lands classic **beside** it as `./classic/`. The
  classic-first 307 redirect (already in the server) fires only
  when the `--static-dir` tree carries `classic/index.html`; the
  shipped tree is one directory short. The dist+classic merge
  exists in `pre-push.sh` (local only) and in the Dockerfile
  (since v1.22.x) — the tarball packaging never got it.
- The v1.22.6 artifacts do match the workflow lines as committed
  (Release run 93e64b3a, success). An earlier draft of this audit
  read the same facts as "artifacts don't match the lines" — that
  was a misread of `tar -C dist .`: staging `dist/dist` is the
  archive's `./dist/`. No re-tag mystery; a one-directory-short
  tree.
- Three instruction sources give three different commands
  (release notes: no data dir, no seed, `--static-dir dist`;
  QUICKSTART.md: seed flags, promises classic; README dev flow:
  `data`), and the release page offers five platform assets with
  no human-readable which-file mapping.
- The owner's 2026-11-30 "started from the wrong end" experience
  was the system as designed: several entry points, none marked.

## Interim: release-path streamlining (before the DMG)

Two cheap fixes close most of the gap while the DMG is pending:

1. **Tier 1 (load-bearing, release pipeline):** restructure the
   `release.yml` packaging to pin ONE archive layout — binaries
   and docs at the root, modern app at `dist/`, classic client at
   `dist/classic/` — using content-copy (`cp -a src/. dst/`,
   portable across GNU and BSD cp) into a staging directory named
   `pkg/`, NOT `dist/` (the name collision is what produced the
   v1.22.6 tree). No server code change: with classic inside the
   static tree, `/` redirects classic-first automatically, and
   `/workspace` still serves the modern app.
2. **Tier 0 (release-notes template):** a which-file table
   (Mac Apple Silicon → `aarch64-macos`; Mac Intel →
   `x86_64-macos`; Linux → `x86_64-linux-musl`; Linux ARM →
   `aarch64-linux-gnu`; Windows → the zip) plus ONE golden
   command, identical in the release notes and QUICKSTART.md:
   `./xudanu-server run 127.0.0.1:8080 demo-data
   --edit-policy public-sandbox --seed-links-demo --static-dir dist`

Plus a **release smoke** (verify-as-a-reader, applied to
releases): on every tag, in-workflow, extract the packaged
artifact, run the golden command, assert `/` → 307 `/classic/`
and the classic title — the same discipline that caught the
classic-missing-in-image gap on production. CI green is not
users served.


## What ships (the free tier — no Apple account needed)

**`Xudanu.app` in a DMG**, built by the existing Release workflow's
macOS (aarch64) job as an *additional* artifact. The tarball stays
unchanged alongside it for technical users.

```
Xudanu.app/
  Contents/
    Info.plist               bundle id, version, icon reference
    MacOS/Xudanu             the launcher
    Resources/
      xudanu-server
      dist/                  React frontend + classic/ merged
      xudanu.icns            generated from dist/icon.svg
```

### The launcher (Phase 1: shell script in Contents/MacOS)

1. **Data dir** — `~/Library/Application Support/Xudanu/data`,
   always absolute.
   Never `./data`: an app launched from /Applications has `/` as
   its working directory.
2. **Port** — 8080 unless already bound, then the next free port
   upward. The chosen port persists in a small file under app
   support so bookmarked URLs survive restarts.
3. **First run only** — `--seed-links-demo`: the empty room becomes
   the Links Course. Re-seeding is idempotent but skip it on
   existing data dirs.
4. **Static dir** — `--static-dir <Resources>/dist`, explicit and
   deterministic. The dist tree carries `classic/`, so `/` lands in
   the classic reading posture — the correct first-run surface for
   a non-technical reader.
5. **Open the browser** — poll `/health` until 200, then
   `open http://127.0.0.1:<port>/`. No "now visit this URL" step.
6. **Quit** — Dock right-click → Quit sends SIGTERM; the launcher
   forwards it and waits for the server's existing checkpoint-and-
   flush shutdown path. No orphaned processes.

### The DMG

Drag-to-Applications layout. The window background is an
**instruction card** for the one unavoidable gate: unsigned apps
downloaded from the internet show "unidentified developer," and
recent macOS removed the right-click→Open shortcut. The card says,
in plain steps with no jargon:

> If Mac says it can't be opened: **System Settings → Privacy &
> Security** → scroll down → **Open Anyway** → open Xudanu again.

That is the standard indie-Mac route and still lands inside "a few
minutes." The DMG itself mounts without any gate; only the first
launch of the app inside does.

### Signing

**Ad-hoc codesign** (`codesign -s -`) in CI: makes the bundle
structurally valid (prevents "damaged / can't be opened" errors)
but does not clear Gatekeeper for downloaded apps — only Apple
notarization does. Fine for Phase 1.

## Phases

**Phase 1 — the app and the DMG (macOS ARM).** Launcher,
Info.plist, icon generation (`icon.svg` → `.icns` via `iconutil`),
`hdiutil` DMG construction as a new step in the release workflow's
macOS job, instruction card, ad-hoc signing. Release workflow
gains one artifact: `xudanu-vX.Y.Z-aarch64-macos.dmg`.
*Acceptance: from the GitHub release page, a person who has never
opened Terminal reaches Lesson 1 of the Links Course in under five
minutes.*

**Phase 2 — Windows parity.** The Windows zip gains a
`Start Xudanu.bat` (same logic: port, seed, open browser, clean
stop on window close) and a SmartScreen card ("More info → Run
anyway"). *Acceptance: the same friend test on Windows.*

**Phase 3 — notarization (decision-gated, $99/yr).** Apple
Developer Program identity + notarization secrets in CI, turning
the gate into a true double-click. **Gate: only when real
non-technical installers are demonstrably stopped by the
Open-Anyway step.** Until a real human is blocked, the card carries
them and the $99 stays unspent.

## Non-goals

- No auto-update machinery (Sparkle etc.) — later, if ever
- No PKG installer — the drag-to-Applications DMG is the Mac ritual
- No hosted accounts — demo.xudanu.com already serves the
  zero-install reading path; the DMG is for the own-your-data
  person
- The tarball assets stay — technical users and the MCP audience
  keep the unpack-and-run path

## Acceptance (the definition of done)

The friend test, timed: hand the DMG to one real non-technical
person. From "clicked the release page" to "reading Lesson 1 of the
Links Course": **under five minutes, no Terminal, no assistant.**
The instruction card may be read; it must not need explaining.

Second-launch test: quit, relaunch — data persists, no re-seed, the
 remembered port opens. Orphan-process test: quit → `lsof` shows
 nothing listening.
