#!/usr/bin/env bash
# Generic single-shot agent (planner, side leads). Archil coordination stays outside the LLM:
#   invalidate-cache → checkout each path in SFF_LOCKS (creating it if missing) → Claude Code → check SFF_OUTPUTS
#   exist (and parse, for .json) → archil sync (non-zero ⇒ lost lock, exit 75) → checkin.
# Env: SFF_MNT SFF_AGENT_ID SFF_LOCKS SFF_OUTPUTS SFF_TOOLS [SFF_CWD] [SFF_AGENT_DIR] SFF_MODEL SFF_BUDGET_USD SFF_TIMEOUT_S
# Exit: 0 ok · 3 lock held by someone else · 4 agent failed / bad output · 75 lost lock · 2 setup
set -uo pipefail
: "${SFF_MNT:?}" "${SFF_AGENT_ID:?}" "${SFF_OUTPUTS:?}" "${SFF_TOOLS:?}"
RUN_DIR="/opt/sff/run/${SFF_AGENT_ID}"
MODEL="${SFF_MODEL:-sonnet}" BUDGET="${SFF_BUDGET_USD:-1.00}" TIMEOUT_S="${SFF_TIMEOUT_S:-300}"
cd "$SFF_MNT" || exit 2

now_ms() { echo $(( $(date +%s%N) / 1000000 )); }
emit() { printf '@@sff {"type":"%s","agent":"%s","ts":"%s"%s}\n' "$1" "$SFF_AGENT_ID" "$(date -u +%FT%T.%3NZ)" "${2:+,$2}"; }
timed() { local t0; t0=$(now_ms); "$@" >/tmp/sff-op.out 2>&1; local rc=$?; OP_MS=$(( $(now_ms) - t0 )); return $rc; }
esc() { sed 's/\\/\\\\/g; s/"/\\"/g' | tr '\n' ' ' | cut -c1-400; }

timed archil invalidate-cache "$SFF_MNT"; emit cache_invalidated "\"ms\":$OP_MS"

LOCKED=()
release() { for p in "${LOCKED[@]}"; do archil checkin "$SFF_MNT/$p" >/dev/null 2>&1; done; }
for p in ${SFF_LOCKS:-}; do
  if [[ ! -e "$p" ]]; then
    if [[ "$p" == *.* ]]; then mkdir -p "$(dirname "$p")"; : >"$p"; else mkdir -p "$p"; fi
    # A file created on this mount isn't known to the Archil server until it's synced, and checkout is a server
    # operation: sync first so the new file is known before we check it out.
    archil sync "$SFF_MNT" >/dev/null 2>&1
  fi
  # M2: a checkout right after creating the file once failed with "does not exist" (not reproducible). Refresh and
  # retry that case; any other failure means someone else holds the lock.
  ok=0
  for try in 1 2 3 4; do
    if timed archil checkout "$SFF_MNT/$p"; then ok=1; break; fi
    grep -q "does not exist" /tmp/sff-op.out || break
    emit checkout_retry "\"path\":\"$p\",\"try\":$try,\"ms\":$OP_MS"
    archil sync "$SFF_MNT" >/dev/null 2>&1; archil invalidate-cache "$SFF_MNT" >/dev/null 2>&1; sleep $try
  done
  if [[ $ok -ne 1 ]]; then
    if grep -q "does not exist" /tmp/sff-op.out; then
      # The server keeps saying a file this client just created and synced "does not exist" (seen only in the
      # rebuttal round, never reproduced in isolation). Each lead only writes its own output file, so continue
      # without this lock rather than fail the run, and record diagnostics.
      DIAG="$( { ls -la "$p" "$(dirname "$p")" 2>&1 | head -8; stat -c 'stat %n size=%s inode=%i' "$p" 2>&1; archil status "$SFF_MNT" 2>&1 | head -6; } | esc)"
      emit lock_skipped "\"path\":\"$p\",\"ms\":$OP_MS,\"error\":\"$(esc </tmp/sff-op.out)\",\"diag\":\"$DIAG\""
      continue
    fi
    emit claim_failed "\"path\":\"$p\",\"ms\":$OP_MS,\"error\":\"$(esc </tmp/sff-op.out)\""; release
    exit 3
  fi
  LOCKED+=("$p")
  emit locked "\"path\":\"$p\",\"checkout_ms\":$OP_MS"
done

export IS_SANDBOX=1 PATH="/opt/sff/bin:$PATH"
[[ -n "${SFF_AGENT_DIR:-}" ]] && export SFF_AGENT_DIR="$SFF_MNT/$SFF_AGENT_DIR" && mkdir -p "$SFF_AGENT_DIR"
cd "$SFF_MNT/${SFF_CWD:-.}" || { release; exit 2; }
T0=$(now_ms)
timeout --signal=TERM --kill-after=15 "$TIMEOUT_S" \
  claude -p "$(cat "$RUN_DIR/user.md")" \
    --system-prompt-file "$RUN_DIR/system.md" \
    --tools "$SFF_TOOLS" \
    --model "$MODEL" \
    --max-budget-usd "$BUDGET" \
    --output-format stream-json --verbose \
    --dangerously-skip-permissions
RC=$?
AGENT_MS=$(( $(now_ms) - T0 ))
cd "$SFF_MNT"

OK=1
for o in $SFF_OUTPUTS; do
  if [[ ! -s "$o" ]]; then OK=0; emit error "\"op\":\"output_missing\",\"path\":\"$o\""; continue; fi
  if [[ "$o" == *.json ]] && ! node -e 'JSON.parse(require("fs").readFileSync(process.argv[1],"utf8"))' "$o" 2>/dev/null; then
    OK=0; emit error "\"op\":\"output_invalid_json\",\"path\":\"$o\""
  fi
done
[[ $RC -ne 0 ]] && OK=0
emit agent_exited "\"exit\":$RC,\"ms\":$AGENT_MS,\"ok\":$OK"

if ! timed archil sync "$SFF_MNT"; then
  emit lost_lock "\"ms\":$OP_MS,\"error\":\"$(esc </tmp/sff-op.out)\""; exit 75
fi
emit synced "\"sync_ms\":$OP_MS"
T0=$(now_ms); release; emit checked_in "\"checkin_ms\":$(( $(now_ms) - T0 ))"
[[ $OK -eq 1 ]] && exit 0 || exit 4
