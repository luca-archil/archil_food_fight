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

# Only the judge may write the verdict while judging.
[[ -e verdict.json ]] || : >verdict.json
if ! timed archil checkout "$SFF_MNT/verdict.json"; then
  emit error "\"op\":\"checkout_verdict\",\"ms\":$OP_MS,\"error\":\"$(esc </tmp/sff-op.out)\""; exit 2
fi
emit judge_started "\"checkout_ms\":$OP_MS"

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
timed archil checkin "$SFF_MNT/verdict.json"
emit checked_in "\"checkin_ms\":$OP_MS"
[[ $OK -eq 1 ]] && { emit verdict_written; exit 0; } || exit 4
