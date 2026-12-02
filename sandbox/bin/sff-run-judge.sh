#!/usr/bin/env bash
# Runs the judge inside its sandbox. Archil coordination stays outside the LLM:
#   invalidate-cache (see every researcher's synced output) → checkout verdict.json → judge → validate JSON →
#   archil sync (non-zero ⇒ lost lock, exit 75) → checkin.
# Env: SFF_MNT SFF_MODEL SFF_BUDGET_USD SFF_TIMEOUT_S   Exit: 0 ok · 4 judge failed · 75 lost lock · 2 setup
set -uo pipefail
: "${SFF_MNT:?}"
AGENT=judge RUN_DIR=/opt/sff/run/judge
MODEL="${SFF_MODEL:-sonnet}" BUDGET="${SFF_BUDGET_USD:-1.00}" TIMEOUT_S="${SFF_TIMEOUT_S:-300}"
cd "$SFF_MNT" || exit 2

now_ms() { echo $(( $(date +%s%N) / 1000000 )); }
emit() { printf '@@sff {"type":"%s","agent":"%s","ts":"%s"%s}\n' "$1" "$AGENT" "$(date -u +%FT%T.%3NZ)" "${2:+,$2}"; }
timed() { local t0; t0=$(now_ms); "$@" >/tmp/sff-op.out 2>&1; local rc=$?; OP_MS=$(( $(now_ms) - t0 )); return $rc; }
esc() { sed 's/\\/\\\\/g; s/"/\\"/g' | tr '\n' ' ' | cut -c1-400; }

# Researchers synced before the orchestrator started us; drop anything this client cached earlier.
timed archil invalidate-cache "$SFF_MNT"; emit cache_invalidated "\"ms\":$OP_MS"

# Only the judge may write the verdict while judging. Creating a file and checking it out right away intermittently
# fails with "does not exist" (see sff-run-agent.sh): sync after creating, retry, and if it still fails judge without
# the lock (only the judge writes verdict.json) and record evidence.
if [[ ! -e verdict.json ]]; then : >verdict.json; archil sync "$SFF_MNT" >/dev/null 2>&1; fi
LOCKED=0
for try in 1 2 3 4; do
  if timed archil checkout "$SFF_MNT/verdict.json"; then LOCKED=1; break; fi
  grep -q "does not exist" /tmp/sff-op.out || break
  emit checkout_retry "\"path\":\"verdict.json\",\"try\":$try,\"ms\":$OP_MS"
  archil sync "$SFF_MNT" >/dev/null 2>&1; archil invalidate-cache "$SFF_MNT" >/dev/null 2>&1; sleep $try
done
if [[ $LOCKED -ne 1 ]]; then
  if grep -q "does not exist" /tmp/sff-op.out; then
    DIAG="$( { ls -la verdict.json 2>&1; stat -c 'stat %n size=%s inode=%i' verdict.json 2>&1; archil status "$SFF_MNT" 2>&1 | head -6; } | esc)"
    emit lock_skipped "\"path\":\"verdict.json\",\"ms\":$OP_MS,\"error\":\"$(esc </tmp/sff-op.out)\",\"diag\":\"$DIAG\""
  else
    emit error "\"op\":\"checkout_verdict\",\"ms\":$OP_MS,\"error\":\"$(esc </tmp/sff-op.out)\""; exit 2
  fi
fi
emit judge_started "\"checkout_ms\":$OP_MS,\"locked\":$LOCKED"

export IS_SANDBOX=1 DISABLE_TELEMETRY=1 CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1
T0=$(now_ms)
timeout --signal=TERM --kill-after=15 "$TIMEOUT_S" \
  claude -p "$(cat "$RUN_DIR/user.md")" \
    --system-prompt-file "$RUN_DIR/system.md" \
    --tools "Read,Glob,Grep,Write,Edit" \
    --model "$MODEL" \
    --max-budget-usd "$BUDGET" \
    --output-format stream-json --verbose \
    --dangerously-skip-permissions
RC=$?
JUDGE_MS=$(( $(now_ms) - T0 ))

if [[ $RC -eq 0 ]] && node -e 'JSON.parse(require("fs").readFileSync("verdict.json","utf8"))' 2>/dev/null; then OK=1; else OK=0; fi
emit agent_exited "\"exit\":$RC,\"ms\":$JUDGE_MS,\"valid_json\":$OK"

if ! timed archil sync "$SFF_MNT"; then
  emit lost_lock "\"ms\":$OP_MS,\"error\":\"$(esc </tmp/sff-op.out)\""; exit 75
fi
emit synced "\"sync_ms\":$OP_MS"
if [[ $LOCKED -eq 1 ]]; then timed archil checkin "$SFF_MNT/verdict.json"; emit checked_in "\"checkin_ms\":$OP_MS"; fi
[[ $OK -eq 1 ]] && { emit verdict_written; exit 0; } || exit 4
