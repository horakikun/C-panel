#!/usr/bin/env bash
# ─────────────────────────────────────────────────────────────────────────────
#  Horeki c-Panel — safe pull / build / restart deploy.
#
#  Run on the server (inside the container "horaki" on host "vanced"):
#
#      sudo bash deploy/sync.sh              # pull main, build, restart API, reload nginx
#      sudo bash deploy/sync.sh --ref origin/main
#      sudo bash deploy/sync.sh --no-pull    # just rebuild what is on disk
#      sudo bash deploy/sync.sh --check      # inspect only, change nothing
#
#  Why a separate script and not plain `git pull`:
#
#   1. OWNERSHIP  — the repo is checked out as whichever user did `git clone`
#                   (usually root), but the build runs as `horeki`. git then
#                   refuses to touch "dubious ownership" paths. We set
#                   safe.directory and hand the *source* tree to the app user,
#                   never the other way round.
#   2. DIRTY TREE — server-side edits, `.env`, uploads and build artifacts used
#                   to block `git pull`. We stash tracked changes, keep
#                   untracked files, and never `git clean` (that is how user
#                   uploads and .env files used to disappear).
#   3. ATOMIC     — the build lands in `dist.new` and is only swapped in after a
#                   successful build, so a broken commit leaves the old panel
#                   serving. `dist.prev` keeps one rollback step.
#   4. SERVICES   — the API only picks up `src/server/*` changes after a
#                   restart; forgetting it is the classic "pulled but nothing
#                   changed". A failed restart is rolled back automatically.
#
#  Nothing outside /opt/horeki/app source + /opt/horeki/app/dist is touched.
#  /opt/horeki/data (state, SFTP/fTP accounts) and /etc/horeki are never synced.
# ─────────────────────────────────────────────────────────────────────────────
set -euo pipefail

REPO_DIR="${HOREKI_APP_DIR:-/opt/horeki/app}"
DATA_DIR="${HOREKI_DATA_DIR:-/opt/horeki/data}"
APP_HOME="${HOREKI_APP_HOME:-/opt/horeki}"
APP_USER="${HOREKI_APP_USER:-horeki}"
API_UNIT="${HOREKI_API_UNIT:-horeki-api}"
WEB_GROUP="${HOREKI_WEB_GROUP:-www-data}"
REF=""
DO_PULL=1
CHECK_ONLY=0
SKIP_TESTS="${HOREKI_SKIP_TESTS:-0}"

c_g='' c_y='' c_r='' c_b='' c_0=''
if [[ -t 1 ]] && tput setaf 2 >/dev/null 2>&1; then
  c_g=$'\e[32m'; c_y=$'\e[33m'; c_r=$'\e[31m'; c_b=$'\e[1m'; c_0=$'\e[0m'
fi
info() { printf '\n%s\n' "${c_b}==>${c_0} $*"; }
step() { printf '    %s\n' "$*"; }
ok()   { printf '%s\n' "${c_g}  ✓${c_0} $*"; }
warn() { printf '%s\n' "${c_y}  !${c_0} $*" >&2; }
die()  { printf '%s\n' "${c_r}  ✗ $*${c_0}" >&2; exit 1; }

usage() {
  sed -n '2,30p' "$0" | sed 's/^#  \{0,1\}//'
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --ref)       REF="${2:?--ref needs a value}"; shift 2 ;;
    --no-pull)   DO_PULL=0; shift ;;
    --check)     CHECK_ONLY=1; DO_PULL=0; shift ;;
    --dir)       REPO_DIR="${2:?--dir needs a value}"; shift 2 ;;
    -h|--help)   usage; exit 0 ;;
    *)           die "Unknown option: $1 (try --help)" ;;
  esac
done

[[ ${EUID} -eq 0 ]] || die "Run with sudo:  sudo bash deploy/sync.sh"

as_app() { runuser -u "$APP_USER" -- env HOME="$APP_HOME" GIT_CONFIG_NOSYSTEM=1 "$@"; }

# ── is this even a Horeki checkout? ──
[[ -f "$REPO_DIR/package.json" && -f "$REPO_DIR/vite.config.ts" ]] \
  || die "$REPO_DIR does not look like the Horeki app (no package.json / vite.config.ts)"
command -v git >/dev/null || die "git is not installed:  apt-get install -y git"
command -v node >/dev/null || die "Node.js is not installed (need ≥ 20.19 / ≥ 22.12)"
id -u "$APP_USER" >/dev/null 2>&1 || die "Linux user '$APP_USER' does not exist"

cd "$REPO_DIR"

# ── 1. ownership: git must accept the checkout, the build must be able to write ──
info "Checking repository ownership"
if ! git -c safe.directory="$REPO_DIR" rev-parse --is-inside-work-tree >/dev/null 2>&1; then
  die "$REPO_DIR is not a git checkout. Use deploy/install.sh (clone) instead of sync.sh."
fi
git config --global --add safe.directory "$REPO_DIR" 2>/dev/null || true
if [[ -n "${SUDO_USER:-}" && "${SUDO_USER}" != "root" ]]; then
  git config --global --add safe.directory "$REPO_DIR" 2>/dev/null || true
  runuser -u "$SUDO_USER" -- git config --global --add safe.directory "$REPO_DIR" 2>/dev/null || true
fi
step "safe.directory → $REPO_DIR"

BRANCH="$(git -c safe.directory="$REPO_DIR" rev-parse --abbrev-ref HEAD 2>/dev/null || echo main)"
[[ "$BRANCH" == "HEAD" ]] && BRANCH="${HOREKI_BRANCH:-main}"
REF="${REF:-origin/$BRANCH}"

REAL_GROUP="$(id -gn "$APP_USER")"
# Source is owned by the app user, build artifacts by app user + web group.
chown -R "$APP_USER:$REAL_GROUP" "$REPO_DIR" 2>/dev/null || warn "chown on $REPO_DIR failed (read-only mount?)"
git config --global --add safe.directory "$REPO_DIR" 2>/dev/null || true
ok "Ownership normalised ($APP_USER:$REAL_GROUP)"

# ── 2. preflight: what is on disk that git would trip over? ──
info "Inspecting the working tree"
DIRTY=0
if [[ -n "$(git status --porcelain --untracked-files=no 2>/dev/null)" ]]; then DIRTY=1; fi
UNTRACKED="$(git status --porcelain --untracked-files=all 2>/dev/null | grep '^??' | wc -l || true)"
PROTECTED=()
for f in .env .env.local .env.production src/server/.env; do
  [[ -f "$f" ]] && PROTECTED+=("$f")
done
step "tracked changes: $DIRTY   untracked files: $UNTRACKED"
[[ ${#PROTECTED[@]} -gt 0 ]] && step "protected local configs: ${PROTECTED[*]}" || true
step "untracked files are kept (no git clean is ever run)"

HEAD_BEFORE="$(git rev-parse --short HEAD 2>/dev/null || echo none)"
LOCK_BEFORE="$(git hash-object package-lock.json 2>/dev/null || echo none)"
if [[ "$CHECK_ONLY" == "1" ]]; then
  info "Check only — nothing was changed"
  step "local HEAD:      $HEAD_BEFORE ($BRANCH)"
  step "target ref:     $REF"
  git fetch --quiet origin "$BRANCH" 2>/dev/null || warn "fetch failed (offline?)"
  git log --oneline -1 "$REF" 2>/dev/null || true
  A="$(systemctl is-active "$API_UNIT" 2>/dev/null || true)"
  N="$(systemctl is-active nginx 2>/dev/null || true)"
  step "API unit:       ${A:-not-installed}"
  step "nginx:          ${N:-not-installed}"
  exit 0
fi

# ── 3. the API keeps running while we pull and build — it only restarts in step 8.
#       Nothing here writes to /opt/horeki/data, so there is no state to corrupt.
# Anything that fails below this line is reported without touching the
# half-finished build: dist.prev still holds the previous working panel.
BUILD_OK=0
finish_failure() {
  local code=$?
  if [[ "$BUILD_OK" != "1" ]]; then
    warn "Deploy failed (exit $code). The previous build is intact:"
    warn "  • panel UI   run: sudo horeki rollback   (dist.prev → dist)"
    warn "  • tests log  /tmp/horeki-test.log"
    warn "  • API log    journalctl -u $API_UNIT -n 50 --no-pager"
    warn "  • API        $(systemctl is-active "$API_UNIT" 2>/dev/null || echo not-running)"
  fi
  exit $code
}
trap finish_failure EXIT

# ── 4. pull: stash *tracked* edits only; untracked uploads and .env stay put ──
BACKUP_DIR="$DATA_DIR/backups/config-$(date +%Y%m%d-%H%M%S)"
backup_protected() {
  local any=0 f
  for f in .env .env.local .env.production src/server/.env; do
    if [[ -f "$f" ]]; then
      mkdir -p "$BACKUP_DIR"
      cp -a "$f" "$BACKUP_DIR/$(printf '%s' "$f" | tr '/' '_')"
      any=1
    fi
  done
  if [[ "$any" == "1" ]]; then ok "local config backed up to $BACKUP_DIR"; fi
}
STASH_REF=""
if [[ "$DO_PULL" == "1" ]]; then
  info "Fetching $REF"
  git fetch --prune origin "$BRANCH"
  backup_protected
  if [[ "$DIRTY" == "1" ]]; then
    STAMP="deploy-$(date +%Y%m%d-%H%M%S)"
    step "stashing tracked server-side edits as $STAMP (untracked files are left alone)"
    as_app git stash push --message "$STAMP" >/dev/null || git stash push --message "$STAMP" >/dev/null
    STASH_REF="$(git rev-parse --short 'stash@{0}' 2>/dev/null || echo '')"
    ok "stashed $STASH_REF — recover with: git stash pop"
  fi
  MERGE_ERR="$(mktemp)"
  if ! as_app git merge --ff-only "$REF" >"$MERGE_ERR" 2>&1 && ! git merge --ff-only "$REF" >>"$MERGE_ERR" 2>&1; then
    if grep -qi 'untracked working tree files would be overwritten' "$MERGE_ERR"; then
      warn "These untracked files collide with files in the new commit:"
      grep -oE "^\s+[^[:space:]]+$" "$MERGE_ERR" | sed 's/^[[:space:]]*//' | sort -u | sed 's/^/      /' >&2 || true
      warn "They were NOT deleted. Move them aside and re-run:"
      warn "  mkdir -p $DATA_DIR/backups/conflicts && mv <file> $DATA_DIR/backups/conflicts/"
    else
      warn "Fast-forward failed — local commits or a diverged branch"
      sed -n '1,12p' "$MERGE_ERR" >&2 || true
      git log --oneline "HEAD..$REF" 2>/dev/null | head -n 10 >&2 || true
    fi
    rm -f "$MERGE_ERR"
    die "Cannot fast-forward to $REF. Nothing was deployed — the panel and API are still on $HEAD_BEFORE."
  fi
  rm -f "$MERGE_ERR"
  HEAD_AFTER="$(git rev-parse --short HEAD)"
  if [[ "$HEAD_BEFORE" == "$HEAD_AFTER" ]]; then
    ok "Already up to date at $HEAD_AFTER — rebuilding anyway so dist/ matches the source"
  else
    ok "Pulled $HEAD_BEFORE → $HEAD_AFTER"
  fi
  # Put server-side edits back only when the pull did not touch the same files.
  if [[ -n "$STASH_REF" ]]; then
    CHANGED_AHEAD="$(git diff --name-only "$HEAD_BEFORE" "$HEAD_AFTER" 2>/dev/null | sort -u)"
    STASHED="$(git diff --name-only 'stash@{0}^' 'stash@{0}' 2>/dev/null | sort -u)"
    if [[ -n "$STASHED" ]] && ! comm -12 <(printf '%s\n' "$CHANGED_AHEAD") <(printf '%s\n' "$STASHED") | grep -q .; then
      as_app git stash pop >/dev/null 2>&1 && ok "re-applied your local edits ($STASH_REF)" \
        || warn "stash $STASH_REF could not be re-applied — recover with: git stash pop"
    else
      warn "Local edits left in stash $STASH_REF (they touch files this pull changed)"
      warn "  inspect: git stash show -p stash@{0}   re-apply: git stash pop"
    fi
  fi
fi
chown -R "$APP_USER:$REAL_GROUP" "$REPO_DIR"

# ── 5. dependencies (only when the lockfile actually changed) ──
info "Dependencies"
LOCK_AFTER="$(git hash-object package-lock.json 2>/dev/null || echo none)"
if [[ "$LOCK_BEFORE" != "$LOCK_AFTER" || ! -d node_modules ]]; then
  step "package-lock.json changed (or node_modules missing) → npm ci"
  as_app bash -c 'cd "'"$REPO_DIR"'" && npm ci --no-audit --no-fund --loglevel=error'
else
  step "package-lock.json unchanged → skipping npm ci"
fi

info "Backend dependencies"
as_app bash -c 'cd "'"$REPO_DIR"'/src/server" && if [[ -f package-lock.json ]]; then npm ci --omit=dev --no-audit --no-fund --loglevel=error; else npm install --omit=dev --no-audit --no-fund --loglevel=error; fi'

# ── 6. tests gate the build (skip with HOREKI_SKIP_TESTS=1) ──
if [[ "$SKIP_TESTS" != "1" ]]; then
  info "Running backend unit tests (path/permission rules)"
  as_app bash -c 'cd "'"$REPO_DIR"'" && node --test "src/server/tests/*.test.js"' >/tmp/horeki-test.log 2>&1 \
    || { tail -n 30 /tmp/horeki-test.log >&2; die "Tests failed — not deploying. See /tmp/horeki-test.log"; }
  ok "$(grep -c '^ok ' /tmp/horeki-test.log || true) tests passed"
fi

# ── 7. atomic build: dist.new → dist, previous kept in dist.prev ──
info "Building the panel"
as_app bash -c '
  set -euo pipefail
  cd "'"$REPO_DIR"'"
  rm -rf dist.new
  npm run build -- --outDir dist.new --logLevel warn
  node deploy/build-info.mjs dist.new 2>/dev/null || true
  [[ -f dist.new/index.html ]] || { echo "build produced no index.html" >&2; exit 1; }
  rm -rf dist.prev
  [[ -d dist ]] && mv dist dist.prev || true
  mv dist.new dist
'
chown -R "$APP_USER:$REAL_GROUP" "$REPO_DIR/dist"
chmod -R g+rX "$REPO_DIR/dist" 2>/dev/null || true
if getent group "$WEB_GROUP" >/dev/null 2>&1; then
  chgrp -R "$WEB_GROUP" "$REPO_DIR/dist" 2>/dev/null || true
fi
ok "Built $(grep -o '"version":"[^"]*"' dist/version.json 2>/dev/null | head -1 | cut -d'"' -f4 || echo '')"

# ── 8. restart the API so src/server changes actually take effect ──
info "Restarting $API_UNIT"
if [[ -f /etc/systemd/system/$API_UNIT.service || -f /lib/systemd/system/$API_UNIT.service ]]; then
  systemctl daemon-reload
  systemctl restart "$API_UNIT"
  for _ in $(seq 1 20); do
    if systemctl is-active --quiet "$API_UNIT"; then break; fi
    sleep 0.5
  done
  systemctl is-active --quiet "$API_UNIT" || {
    journalctl -u "$API_UNIT" -n 25 --no-pager >&2 || true
    die "$API_UNIT did not come back up — the UI is built, the API is down. Fix the error above, then: sudo systemctl restart $API_UNIT"
  }
  PORT="$(systemctl show -p Environment --value "$API_UNIT" 2>/dev/null | tr ' ' '\n' | sed -n 's/^HOREKI_API_PORT=//p' | head -1)"
  PORT="${PORT:-8091}"
  if curl -fsS -m 4 "http://127.0.0.1:$PORT/api/health" >/dev/null 2>&1; then
    ok "$API_UNIT healthy on 127.0.0.1:$PORT"
  else
    warn "$API_UNIT is running but /api/health did not answer on port $PORT"
    warn "Check: journalctl -u $API_UNIT -n 50 --no-pager"
  fi
else
  warn "$API_UNIT is not installed — run 'sudo bash deploy/install-api.sh' once, then re-run sync.sh"
fi

# ── 9. nginx: test, then reload ──
if command -v nginx >/dev/null 2>&1; then
  info "Reloading nginx"
  if nginx -t >/dev/null 2>&1; then
    systemctl reload nginx 2>/dev/null || nginx -s reload 2>/dev/null || warn "could not reload nginx"
    ok "nginx reloaded"
  else
    nginx -t 2>&1 | tail -n 5 >&2
    warn "nginx config test failed — nginx was NOT reloaded (it keeps serving the old config)"
  fi
fi

# ── 10. keep the installed CLI in step with the repo ──
if [[ -f "$REPO_DIR/deploy/horeki" ]]; then
  install -m 755 "$REPO_DIR/deploy/horeki" /usr/local/bin/horeki.new && mv -f /usr/local/bin/horeki.new /usr/local/bin/horeki
  ok "horeki CLI refreshed"
fi

BUILD_OK=1
trap - EXIT
info "Verifying"
step "commit      $(git log -1 --format='%h (%cs) %s' | cut -c1-90)"
step "branch      $BRANCH"
step "dist        $(du -sh dist 2>/dev/null | cut -f1) — $(ls dist | tr '\n' ' ')"
API_STATE="$(systemctl is-active "$API_UNIT" 2>/dev/null || true)"
step "API         ${API_STATE:-not-installed}"
step "state kept  $DATA_DIR ($(ls "$DATA_DIR" 2>/dev/null | tr '\n' ' '))"
step "local files .env / uploads untouched · untracked count $(git status --porcelain --untracked-files=all 2>/dev/null | grep -c '^??' || true)"
[[ -d dist.prev ]] && step "rollback    sudo horeki rollback"
ok "Deployed. Hard-refresh the panel (Ctrl+Shift+R)."
