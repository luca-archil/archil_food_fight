#!/usr/bin/env bash
# Runs one research task inside an agent sandbox. All Archil coordination is here, deterministic, outside the LLM:
#   claim task (checkout tasks/locks/<task>) → lock own evidence folder (checkout) → run the agent →
#   archil sync (non-zero ⇒ we lost our lock: stop, never report done) → checkin.
#
# Prints "@@sff {json}" event lines (with Archil op timings) interleaved with the agent's stream-json on stdout.
# Env: SFF_MNT SFF_SIDE SFF_AGENT_ID SFF_TASK_ID SFF_MODEL SFF_BUDGET_USD SFF_TIMEOUT_S [SFF_DRY=1]
# Exit: 0 done · 3 task already claimed/done · 4 agent failed · 75 lost lock (taken over) · 2 bad setup
set -uo pipefail

: "${SFF_MNT:?}" "${SFF_SIDE:?}" "${SFF_AGENT_ID:?}" "${SFF_TASK_ID:?}"
MODEL="${SFF_MODEL:-sonnet}"
BUDGET="${SFF_BUDGET_USD:-1.00}"
TIMEOUT_S="${SFF_TIMEOUT_S:-360}"
RUN_DIR="/opt/sff/run/${SFF_AGENT_ID}"
EVID="evidence/${SFF_SIDE}/${SFF_AGENT_ID}"
LOCK="tasks/locks/${SFF_TASK_ID}"
cd "$SFF_MNT" || exit 2

now_ms() { echo $(( $(date +%s%N) / 1000000 )); }
emit() { printf '@@sff {"type":"%s","agent":"%s","task":"%s","ts":"%s"%s}\n' "$1" "$SFF_AGENT_ID" "$SFF_TASK_ID" "$(date -u +%FT%T.%3NZ)" "${2:+,$2}"; }
timed() { local t0; t0=$(now_ms); "$@" >/tmp/sff-op.out 2>&1; local rc=$?; OP_MS=$(( $(now_ms) - t0 )); return $rc; }
esc() { sed 's/\\/\\\\/g; s/"/\\"/g' | tr '\n' ' ' | cut -c1-400; }

# Other researchers may have finished tasks since this client last looked: refresh before reading status.json.
archil invalidate-cache "$SFF_MNT" >/dev/null 2>&1

# Directories are created server-side immediately in conditional mode; no lock needed.
mkdir -p "$LOCK" "$EVID/snapshots"

# 1. Claim the task. Skip if someone already finished it.
if [[ -f "$LOCK/status.json" ]] && grep -q '"done"' "$LOCK/status.json"; then
  emit task_skipped '"reason":"already done"'; exit 3
fi
if ! timed archil checkout "$LOCK"; then
  emit claim_failed "\"ms\":$OP_MS,\"error\":\"$(esc </tmp/sff-op.out)\""; exit 3
fi
emit task_claimed "\"checkout_ms\":$OP_MS"

# 2. Lock our evidence folder for the whole run: only this agent can write it (spec §4).
if ! timed archil checkout "$EVID"; then
  emit error "\"op\":\"checkout_evidence\",\"ms\":$OP_MS,\"error\":\"$(esc </tmp/sff-op.out)\""
  archil checkin "$LOCK" >/dev/null 2>&1; exit 2
fi
emit evidence_locked "\"checkout_ms\":$OP_MS,\"path\":\"$EVID\""

STARTED=$(date -u +%FT%TZ)
printf '{"task":"%s","status":"in_progress","owner":"%s","started_at":"%s"}\n' "$SFF_TASK_ID" "$SFF_AGENT_ID" "$STARTED" >"$LOCK/status.json"

# 3. Run the agent from inside its evidence folder.
export SFF_AGENT_DIR="$SFF_MNT/$EVID" IS_SANDBOX=1 PATH="/opt/sff/bin:$PATH"
cd "$SFF_AGENT_DIR"
T0=$(now_ms)
if [[ "${SFF_DRY:-0}" == "1" ]]; then
  bash "$RUN_DIR/dry-agent.sh"; AGENT_RC=$?
else
  timeout --signal=TERM --kill-after=15 "$TIMEOUT_S" \
    claude -p "$(cat "$RUN_DIR/user.md")" \
      --system-prompt-file "$RUN_DIR/system.md" \
      --tools "WebSearch,Bash,Read,Write,Edit,Glob,Grep" \
      --model "$MODEL" \
      --max-budget-usd "$BUDGET" \
      --output-format stream-json --verbose \
      --dangerously-skip-permissions
  AGENT_RC=$?
fi
AGENT_MS=$(( $(now_ms) - T0 ))
cd "$SFF_MNT"

if [[ $AGENT_RC -eq 0 && -s "$EVID/${SFF_TASK_ID}.claims.json" ]]; then STATUS=done; else STATUS=failed; fi
printf '{"task":"%s","status":"%s","owner":"%s","started_at":"%s","finished_at":"%s","agent_exit":%d}\n' \
  "$SFF_TASK_ID" "$STATUS" "$SFF_AGENT_ID" "$STARTED" "$(date -u +%FT%TZ)" "$AGENT_RC" >"$LOCK/status.json"
emit agent_exited "\"exit\":$AGENT_RC,\"ms\":$AGENT_MS,\"status\":\"$STATUS\""
# Report output files here, not from the agent's tool calls: agents write via Write, Edit or a Bash heredoc.
for f in "$EVID/$SFF_TASK_ID.claims.json" "$EVID/$SFF_TASK_ID.md"; do
  [[ -s "$f" ]] && emit evidence_written "\"file\":\"$f\",\"bytes\":$(stat -c %s "$f")"
done

# 4. Make everything durable. A failed sync means our delegation was revoked (forced takeover): our unsent writes
#    are gone, so we must not claim the task is done (M0 finding: local writes still "succeed" after revoke).
if ! timed archil sync "$SFF_MNT"; then
  emit lost_lock "\"ms\":$OP_MS,\"error\":\"$(esc </tmp/sff-op.out)\""; exit 75
fi
emit synced "\"sync_ms\":$OP_MS"

timed archil checkin "$EVID"; CI1=$OP_MS
timed archil checkin "$LOCK"; CI2=$OP_MS
emit task_done "\"status\":\"$STATUS\",\"checkin_ms\":$((CI1 + CI2))"
[[ $STATUS == done ]] && exit 0 || exit 4
