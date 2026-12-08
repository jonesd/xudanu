#!/usr/bin/env bash
# Pre-push validation: fast static checks. CI runs the full test suites.
#
# Rationale: the full lib test suite takes 10-15 min; CI runs it on every
# push anyway (ci.yml), so running it in the hook duplicates work and makes
# pushes painfully slow. Run tests explicitly before tagging/releasing:
#
# Usage:
#   ./scripts/pre-push.sh            # fast: scan + fmt + clippy + audit + deny + lint + tsc
#   ./scripts/pre-push.sh --tests    # also run lib + integration tests
#   ./scripts/pre-push.sh --quick    # skip vite build
#   ./scripts/pre-push.sh --release  # also verify --release compiles
set -euo pipefail

QUICK=false
RELEASE=false
TESTS=false
for arg in "$@"; do
    case "$arg" in
        --quick)   QUICK=true ;;
        --release) RELEASE=true ;;
        --tests)   TESTS=true ;;
    esac
done

# Resolve from the pushing worktree when invoked as a git hook (cwd is
# the worktree root); fall back to the script's own location for manual
# runs. Required because this repo is used through linked worktrees.
REPO_ROOT="$(git rev-parse --show-toplevel 2>/dev/null || (cd "$(dirname "$0")/.." && pwd))"
SRC_RUST="$REPO_ROOT/original-code/xanadugold/src-rust"
WEB_APP="$REPO_ROOT/web/app"

PASSED=0; SKIPPED=0

step() { echo ""; echo "=== $1 ==="; }
ok()   { echo "OK"; PASSED=$((PASSED + 1)); }
skip() { echo "SKIP: $1"; SKIPPED=$((SKIPPED + 1)); }

# ── 0. Security scan — catch plaintext credentials before push ──────────────
step "0/10. Security scan (plaintext credentials)"
if rg -q 'localStorage\.setItem.*password|localStorage\.setItem.*secret|localStorage\.setItem.*credential|sessionStorage\.setItem.*password' \
    "$WEB_APP/src/" --type ts -i 2>/dev/null; then
    echo "FAIL: Plaintext credentials detected in localStorage/sessionStorage:"
    rg -n 'localStorage\.setItem.*password|localStorage\.setItem.*secret|localStorage\.setItem.*credential' \
        "$WEB_APP/src/" --type ts -i
    exit 1
fi
ok

# ── 1. cargo check with DEFAULT features (AGENTS.md convention) ────────────
# The bare library build (default = []) must stay green — it broke for
# ~3 months (May-Aug 2026, 378 accumulated errors) because nothing
# exercised it. cargo check is fast (no codegen); failures here are
# ungated serde/tracing/crypto references, fixable on the spot with
# cfg_attr. The wasm target builds on the same foundation.
step "1/10. cargo check (default features — AGENTS.md convention)"
cd "$SRC_RUST"
if cargo check --quiet 2>&1; then ok; else
    echo ""
    echo "FAIL: default-features build broken."
    echo "Fix on the spot: gate the failing refs with"
    echo '  #[cfg_attr(feature = "serde", serde(...))]  (attributes)'
    echo '  #[cfg(feature = "server")]                  (server-only items)'
    exit 1
fi

# ── 2. cargo fmt --check (ci.yml: fmt job) ──────────────────────────────────
step "2/10. cargo fmt --check"
cd "$SRC_RUST"
if cargo fmt --check 2>&1; then ok; else
    echo ""; echo "FAIL: Run 'cargo fmt' to fix."; exit 1
fi

# ── 3. cargo clippy (ci.yml: clippy job) ────────────────────────────────────
step "3/10. cargo clippy --features server"
if cargo clippy --features server -- -W clippy::all \
    -A clippy::large-enum-variant \
    -A clippy::manual-range-contains \
    -A clippy::borrowed-box \
    -A clippy::unnecessary-sort-by \
    -A clippy::indexing_slicing 2>&1; then ok
else
    echo ""; echo "FAIL: Clippy errors."; exit 1
fi
echo "(warnings above are informational — CI does not fail on them)"

# ── 3b. cargo-audit: RustSec advisories (CI: audit job) ─────────────────────
# FR-175: the same gate CI runs, locally — a fresh advisory landed
# between pushes once already (serde_json RUSTSEC-2026-0649/0650 on
# 2026-12-07); this step makes the local hook fail BEFORE the push,
# not after. Vulnerabilities fail; unmaintained/yanked warnings stay
# non-failing (.cargo/audit.toml policy). The workspace lock lives
# at the REPO ROOT — audit from there.
step "4/10. cargo audit (RustSec advisories)"
cd "$REPO_ROOT"
if command -v cargo-audit > /dev/null 2>&1; then
    if cargo audit 2>&1; then ok; else
        echo ""; echo "FAIL: vulnerable dependencies (cargo audit)."; exit 1
    fi
else
    skip "cargo-audit not installed (cargo install cargo-audit)"
fi

# ── 3c. cargo-deny: advisories + licenses + bans + sources ─────────────────
# FR-175: the policy gate CI's audit job does not cover — license
# posture (GPL discipline, deny.toml), duplicate-version drift,
# unknown sources. Skips when the tool is absent so clones without
# it still push; CI runs the same check unconditionally.
step "5/10. cargo deny (advisories/licenses/bans/sources)"
cd "$SRC_RUST"
if command -v cargo-deny > /dev/null 2>&1; then
    if cargo deny check 2>&1; then ok; else
        echo ""; echo "FAIL: cargo-deny (see deny.toml policy)."; exit 1
    fi
else
    skip "cargo-deny not installed (cargo install cargo-deny)"
fi

# ── 3. cargo test --lib (CI runs this on every push; opt in locally) ─────────
if [ "$TESTS" = true ]; then
    step "6/10. cargo test --features server --lib"
    if cargo test --features server --lib 2>&1; then ok; else
        echo ""; echo "FAIL: Lib tests failed."; exit 1
    fi
else
    step "6/10. cargo test --features server --lib"
    skip "(CI runs tests; use --tests to run locally)"
fi

# ── 4. cargo test --test integration (opt in via --tests) ───────────────────
if [ "$TESTS" = true ]; then
    step "7/10. cargo test --features server --test integration"
    if cargo test --features server --test integration 2>&1; then ok; else
        echo ""; echo "FAIL: Integration tests failed."; exit 1
    fi
else
    step "7/10. cargo test --features server --test integration"
    skip "(CI runs tests; use --tests to run locally)"
fi

# ── 5. ESLint with security rules (catches credential leaks, eval, etc.) ─────
step "8/10. ESLint (security + recommended)"
cd "$WEB_APP"
LINT_OUT=$(npx eslint . 2>&1 || true)
if echo "$LINT_OUT" | grep -q "security/"; then
    echo "FAIL: ESLint security rule violations:"
    echo "$LINT_OUT" | grep "security/"
    exit 1
fi
if [ -n "$LINT_OUT" ] && ! echo "$LINT_OUT" | grep -q "0 problems"; then
    echo "(non-security lint warnings — informational only)"
fi
ok

# ── 6. TypeScript type check (release.yml: tsc -b) ───────────────────────────
step "9/10. TypeScript type check (tsc -b)"
cd "$WEB_APP"
if npx tsc -b 2>&1; then ok; else
    echo ""; echo "FAIL: TypeScript errors. These WILL fail the release build."; exit 1
fi

# ── 6. Frontend build (release.yml: vite build) ─────────────────────────────
if [ "$QUICK" = true ]; then
    step "10/10. Frontend build (vite build)"
    skip "(--quick mode)"
else
    step "10/10. Frontend build (vite build)"
    if npx vite build 2>&1; then ok; else
        echo ""; echo "FAIL: Vite build failed. This WILL fail the release build."; exit 1
    fi
    # Vite empties the output dir — the classic client's deployed
    # bundle lives inside it and must be restored after every app
    # build, or the server's classic-first landing silently breaks.
    if [ -d "$REPO_ROOT/web/classic/dist" ]; then
        rsync -a --delete "$REPO_ROOT/web/classic/dist/" "$REPO_ROOT/web/app/dist/classic/"
        echo "classic client restored into web/app/dist/classic"
    fi
fi

# ── Optional: Release build check ───────────────────────────────────────────
if [ "$RELEASE" = true ]; then
    step "11. cargo build --release --features server"
    cd "$SRC_RUST"
    if cargo build --release --features server 2>&1; then ok; else
        echo ""; echo "FAIL: Release build failed."; exit 1
    fi
fi

# ── Summary ─────────────────────────────────────────────────────────────────
echo ""
echo "=========================================="
echo "  PASSED: $PASSED   SKIPPED: $SKIPPED"
echo "=========================================="
echo "  All checks passed. Safe to push."
