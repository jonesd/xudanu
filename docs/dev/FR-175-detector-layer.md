# FR-175: The Detector Layer — deny Gate, Codec Fuzzing, Audit in the Hook

- **ID:** FR-175
- **Status:** Implemented 2026-12-07; the pre-push fuzz smoke caught the
  varint canonicality bug (2026-12-08) — fixed same day, regression seed
  committed, all gates green on a quiet machine (full suite incl. 12/12
  ws_stress, fmt, post-fix rerun of the decode-path fuzz targets)
- **Parent:** none (tooling/infra FR)
- **Lineage:** the CI audit job (2026-11-22, after 5 live advisories
  sailed through green checks), the repo dependency-hygiene discipline
  (AGENTS.md: dependabot merges leave locks stale), FR-45's transport
  sweep (defined ops, well-formed payloads — the complement of fuzzing)

## Problem

The Rust side ran exactly one detector layer: compiler + fmt + clippy
(hook and CI) plus the CI cargo-audit job added 2026-11-22. The survey
this FR started from found four gaps:

1. **`deny.toml` existed but was wired to nothing and had drifted.**
   Committed at some point, referenced by no CI job and no hook step,
   its first run in months failed: `bzip2-1.0.6` (via zip's default
   features) had entered the license graph unannounced, and its epub
   GPL exception had gone stale (the crate left the tree with the
   in-house importer).
2. **No fuzzing of the untrusted-input parsers.** `fuzz/` existed
   (crypto verification targets — signed responses, key rotation,
   introductions) but the wire codec — the code that parses arbitrary
   bytes from any network client, and the transport the MCP relay
   speaks — had zero coverage-guided testing.
3. **No local advisory warning.** The audit gate lived in CI only, so
   a fresh advisory landing between pushes surfaces as a red main
   after the fact. Which is exactly what happened: the FR-174 push
   (2026-12-07 01:52 UTC) landed CI-red on `Cargo audit` —
   serde_json 1.0.151 with RUSTSEC-2026-0649 (RawValue map validation
   skip) and RUSTSEC-2026-0650 (**stack overflow parsing untrusted
   input** — our JSON wire codec's exact job).
4. **No unused-dependency detection** (cargo-machete): dead optional
   deps accumulate feature-list rot.

## What shipped (2026-12-07)

**Live catches healed first (the layer paying for itself on day one):**

- serde_json 1.0.151 → 1.0.157 (RUSTSEC-2026-0649/0650, both
  fixed; heals the red CI audit job on FR-174's push)
- zip: `default-features = false, features = ["deflate"]` — the OCF
  epub container defines Stored + Deflate only; zip's defaults were
  dragging in bzip2 (and its license), zstd, lzma, xz, ppmd, and
  aes-crypto (16 crates left the lock)
- Removed genuinely unused deps (machete-verified, each
  grep-confirmed, all three feature combos re-checked):
  `hmac`, `oauth2` (oauth.rs is hand-rolled), `tokio-rustls`
  (orphaned — enabled by no feature), and our direct `ring`
  (the only ring usage is `rustls::crypto::ring`, which is
  rustls's own feature-gated module)
- Lock regenerated through cargo (never hand-merged);
  `cargo metadata --locked` passes

**Gates wired:**

- `scripts/pre-push.sh`: new steps 4/10 (cargo audit — from the repo
  root where the workspace lock lives) and 5/10 (cargo deny check),
  both skip-if-not-installed so bare clones still push; step
  renumbering fixed (the old 0/7…8/8 had drifted into duplicates)
- `.github/workflows/ci.yml`: new `deny` job (cargo-deny, same
  skip-free policy as the audit job — licenses, bans, sources,
  advisories)
- `deny.toml`: unmaintained-class advisories ignored BY ID (six
  entries, each named in the comment — the same
  only-vulnerabilities-gate policy the audit job and
  `.cargo/audit.toml` document); stale epub GPL exception removed
  (any new GPL dependency now fails the gate, which is the policy)

**Fuzzing (the codec finally gets adversarial input):**

- Three new targets in the existing `fuzz/` crate:
  `fuzz_codec_binary` (arbitrary bytes → `BinaryCodec::decode_request`,
  never panics + decodes deterministically), `fuzz_codec_json`
  (arbitrary bytes → `JsonCodec::decode_request` — the `?format=json`
  transport), `fuzz_varint` (LEB128 roundtrip: decode must re-encode
  to the exact consumed prefix)
- Committed seed corpus `fuzz/seeds/` (9 binary frames, 6 JSON
  frames, 8 varints — valid, truncated, bad-version, bad-type,
  overflow cases); the grown corpus stays gitignored
- `.github/workflows/fuzz.yml`: weekly (Mon 03:00 UTC) +
  workflow_dispatch, all six targets, 5 min each — a
  sanitizer+coverage build of the whole tree is too slow per-push;
  failures are bug reports, not gate regressions
- **Local runs gotcha:** a globally exported `CARGO_TARGET_DIR`
  steers cargo-fuzz's sanitizer build into the shared dir, where it
  collides with normal artifacts. Override it:
  `CARGO_TARGET_DIR="$PWD/fuzz/target" RUSTUP_TOOLCHAIN=nightly
  cargo fuzz run <target> …`. CI runners have no such env and are
  unaffected. (The historical phantom `_rust_fuzzer_test_input`
  link failure turned out to have a deeper cause — the engine's
  native cdylib — fixed by the split below.)
- **Smoke-invocation conventions (mirror `fuzz.yml` exactly):**
  corpus and seeds dirs are keyed by the target name WITHOUT the
  `fuzz_` prefix (`fuzz/corpus/varint`, `fuzz/seeds/codec_json`);
  libFuzzer refuses to create positional corpus dirs, so
  `mkdir -p` first or the binary errors at startup; and capture
  exit codes by redirecting output to a file and reading `$?`
  directly — piping through `tail` reports `tail`'s exit code,
  not cargo-fuzz's. A six-target smoke is an *overnight* job
  locally: every `cargo fuzz run` invocation relinks the ~219MB
  ASAN binary (28–148 min per target, ~9.5 h total for six).
- **First catch (2026-12-08, in the pre-push smoke itself):**
  `fuzz_varint` crashed on `80 80 00` — the decoder accepted
  padded (non-minimal) LEB128 encodings: `80 80 00` decoded as
  `(0, 3)` while `encode_varint(0)` emits `00`, so decode-accepts
  did NOT imply encode-reproduces. Reading the loop also exposed a
  second, untriggered bug: at the 10th byte (`shift == 63`) the
  upper 6 bits of the byte were silently shifted out — a byte
  ≥ 0x02 claims bits at 64+ but wrapped into bit 63 instead of
  erroring. Fix: `decode_varint` is now canonical-form-only — a
  zero final byte after position 0 is a new
  `VarintError::NonCanonical`, and a 10th byte ≥ 0x02 is
  `Overflow`. Canonicality is exactly the fuzz oracle's contract,
  so the target is green by construction post-fix (verified by
  rerun). Regression seed committed
  (`fuzz/seeds/varint/padded-zero`), unit tests pin both rejected
  forms and the maximal minimal form (`u64::MAX`, 10 bytes).

**The wasm cdylib split (the fuzz-build link fix):**

The first sanitizer build of the new targets failed at link with a
phantom `undefined symbol _rust_fuzzer_test_input` — raised against
the *engine* crate's dylib, not against any fuzz target. Root
cause: `src-rust`'s historical `[lib] crate-type = ["cdylib",
"rlib"]`. The cdylib half existed for wasm-pack (wasm32), but on
native targets it linked a `libxudanu.dylib` nothing consumed —
and under cargo-fuzz, libfuzzer-sys's rlib (a *sibling* dependency
of the fuzz targets, not a dependency of this crate) ended up on
that dylib's link line, where its `rust_fuzzer_test_input`
reference is defined only by fuzz-target binaries. The dylib's
link fails and takes the whole sanitizer build with it.

Fix: the engine crate is now **rlib-only on every target**; the
wasm32 cdylib moved to a dedicated wrapper crate,
`original-code/xanadugold/src-wasm` (`xudanu-engine-wasm`), which
depends on xudanu only under `cfg(target_arch = "wasm32")` and
re-exports `src/wasm.rs`. On native targets that dependency — and
with it the whole re-export — vanishes, so the wrapper compiles to
an empty rlib, no native cdylib link ever happens, and cargo-fuzz
builds are unaffected. wasm-pack consumes the wrapper instead of
the engine.

Verified before commit:

- wasm-bindgen export-set equality, old engine cdylib vs the new
  wrapper cdylib: **1446 = 1446 exported names**, nothing added or
  lost
- `wasm-pack build` green from src-wasm — `web/app`'s
  `build:engine` retargeted in `package.json`; the engine still
  loads through the FR-148a dynamic loader and `src/engine-wasm/`
  stays gitignored, so CI and the release workflow never need
  wasm-pack
- native release build green, rlib only (the stale pre-fix
  `libxudanu.dylib` was removed from the shared target dir so the
  dir tells the truth)
- all six fuzz targets build under ASAN+coverage — the historical
  link failure did not recur, including on the pre-existing crypto
  targets

Companion edits the split forced: the workspace member list (root
`Cargo.toml`), the `Dockerfile` (stage 2 must COPY `src-wasm` —
cargo parses every member manifest or the image build fails), the
wasm build commands in `AGENTS.md` / `README.md` / both
integration guides, and `web/app`'s `build:engine` script.

**Guards:**

- New epub test `parses_deflate_compressed_epub` — every existing
  fixture wrote Stored entries, so a zip-feature regression would
  have passed the suite while breaking real-world imports

## Verification (2026-12-08, pre-push)

- Full suite green on a quiet machine (`cargo test --features server`):
  12/12 `ws_stress` including `stress_large_payload` — its earlier
  failure was load-induced (a concurrent sanitizer compile against the
  suite's 5s recv deadlines; the heavy gates now run serially)
- `cargo fmt --all --check` clean across the workspace;
  `cargo metadata --locked` passes
- Six-target smoke (pre-fix, overnight): five green — `codec_binary`
  20,656 execs/21s, `codec_json` 20,175/21s, `verify_signed_response`
  3,671/498s, `verify_key_rotation` 20,354/21s, `introduction_verify`
  20,389/21s — and one crash, the varint catch above; ~9.5 h wall
- Post-fix rerun of the three targets exercising the changed decode
  path: `varint` 21,662 execs/21s, `codec_binary` exit 0, `codec_json`
  20,027 runs/21s (coverage 1117→1242) — all green. The three crypto
  targets were not rerun post-fix: their harnesses decode no varints
  and their oracles (never-panic, deterministic) are insensitive to
  stricter decode errors; the weekly workflow re-exercises all six.

## Claims (honest)

What this adds: license-posture, duplicate-version, source, and
advisory gating in CI and locally; adversarial input coverage for
the wire parsers; dead-dependency detection (machete, local); the
engine/wasm crate split (rlib-only engine + wrapper cdylib) that
makes native sanitizer builds link while keeping the wasm-pack
surface byte-for-byte at the export level.

What it does NOT do: fuzzing is not continuous (5 min/week/target —
a determined fuzzing campaign needs hours); machete is not gated in
CI (installed locally at 0.9.1 — current 0.10.1 needs a rustc newer
than our stable); the deny unmaintained ignore-list is a documented
backlog, not a resolution.

## Deferred (deliberate, out of this commit)

- `cargo-semver-checks` on the release path — needs a tagging
  discipline decision first (the wire contract is hand-pinned in
  `wire_contract.rs`; the Rust public API has no version gate)
- The unmaintained-crate backlog: bincode, chrono, smallstr,
  rustls-pemfile, atomic-polyfill, paste (all transitive or
  low-risk, all failing loudly if ever escalated to vulnerabilities)
- loom/TSan concurrency exercise for the atomics files
  (`link_canopy`, `label`, `upgrade`, `transport/shared`) — one-off
  exercise, not a gate; Miri judged low-value (zero `unsafe` in src)
- Longer fuzzing campaigns + committing crash reproducers as
  regression seeds (the workflow documents the triage path)
