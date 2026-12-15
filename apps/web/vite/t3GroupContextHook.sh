#!/bin/bash
# Claude Code hook (UserPromptSubmit + SessionStart) for T3 Code fork shared group context.
# Queries the local fork Vite middleware to inject the thread's sidebar group CONTEXT.md
# into Claude's context invisibly (without modifying the visible user chat bubble).
# Always fails open (exit 0) so non-T3 sessions or an offline frontend never break Claude.

set -u

[ -n "${T3CODE_THREAD_ID:-}" ] || exit 0
command -v curl >/dev/null 2>&1 || exit 0
command -v jq >/dev/null 2>&1 || exit 0

INPUT="$(cat 2>/dev/null || true)"
EVENT="$(jq -r '.hook_event_name // "UserPromptSubmit"' <<<"$INPUT" 2>/dev/null || echo "UserPromptSubmit")"
SESSION_ID="$(jq -r '.session_id // ""' <<<"$INPUT" 2>/dev/null || true)"
SOURCE="$(jq -r '.source // ""' <<<"$INPUT" 2>/dev/null || true)"

SAFE_SESSION="$(printf '%s' "${SESSION_ID:-$T3CODE_THREAD_ID}" | tr -cd 'A-Za-z0-9_.-')"
[ -n "$SAFE_SESSION" ] || SAFE_SESSION="default"

STATE_DIR="${TMPDIR:-/tmp}/t3-group-context-state-$(id -u)"
mkdir -p -m 700 "$STATE_DIR" 2>/dev/null || exit 0
STATE_FILE="$STATE_DIR/$SAFE_SESSION.txt"

if [ "$EVENT" = "SessionStart" ]; then
  case "$SOURCE" in
    clear)
      rm -f "$STATE_FILE" 2>/dev/null || true
      exit 0
      ;;
    compact)
      rm -f "$STATE_FILE" 2>/dev/null || true
      ;;
    *)
      # Let UserPromptSubmit handle initial startup/resume to avoid injecting twice on turn 1.
      exit 0
      ;;
  esac
fi

BASE_URL="${T3CODE_FORK_FRONTEND_URL:-http://127.0.0.1:5733}"
ENCODED_TID="$(jq -rn --arg v "$T3CODE_THREAD_ID" '$v | @uri' 2>/dev/null || true)"
[ -n "$ENCODED_TID" ] || exit 0

RESP="$(curl -sf --max-time 2 "${BASE_URL}/__fork/group-context/resolve?threadId=${ENCODED_TID}" 2>/dev/null || true)"
[ -n "$RESP" ] || exit 0

ENABLED="$(jq -r '.enabled // false' <<<"$RESP" 2>/dev/null || echo "false")"
[ "$ENABLED" = "true" ] || exit 0

GROUP_ID="$(jq -r '.group.id // ""' <<<"$RESP" 2>/dev/null || true)"
if [ -z "$GROUP_ID" ]; then
  if [ -f "$STATE_FILE" ]; then
    rm -f "$STATE_FILE" 2>/dev/null || true
    jq -cn --arg ev "$EVENT" \
      '{hookSpecificOutput:{hookEventName:$ev,additionalContext:"Note: This thread is no longer in a T3 sidebar group."}}'
  fi
  exit 0
fi

FINGERPRINT="$(jq -r '.group.fingerprint // ""' <<<"$RESP" 2>/dev/null || true)"
MARKER="${GROUP_ID} ${FINGERPRINT}"

if [ -f "$STATE_FILE" ] && [ "$(cat "$STATE_FILE" 2>/dev/null || true)" = "$MARKER" ]; then
  exit 0
fi

CONTEXT="$(jq -r '.group.additionalContext // ""' <<<"$RESP" 2>/dev/null || true)"
[ -n "$CONTEXT" ] || exit 0

printf '%s' "$MARKER" > "$STATE_FILE" 2>/dev/null || true

jq -cn --arg ev "$EVENT" --arg ctx "$CONTEXT" \
  '{hookSpecificOutput:{hookEventName:$ev,additionalContext:$ctx}}'
exit 0
