#!/bin/bash
# sessions.sh <codex version> <exec|live> <history mode or ->: real Codex sessions against the stand-in model, then T3 Code's import before and after.
set -uo pipefail
v="$1"; how="$2"; mode="$3"; here="$(cd "$(dirname "$0")" && pwd)"; work="$RUNNER_TEMP/codex-$v-$how-$mode"; project="$work/project"; home="$work/home"
mkdir -p "$project" "$home" "$work/cli"
printf 'Private project rules\n' > "$project/AGENTS.md"
printf 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8Dwn4GBgYGJgYGBgQEAFwQCAAE4vqEAAAAASUVORK5CYII=' | base64 -d > "$project/shot.png"
npm install --silent --no-fund --no-audit --prefix "$work/cli" "@openai/codex@$v" >/dev/null 2>&1
codex="$work/cli/node_modules/.bin/codex"
run() {
  (cd "$project" && CODEX_HOME="$home" STANDIN_KEY=x timeout 60 "$codex" exec --skip-git-repo-check -m gpt-5 \
    -c 'model_provider="standin"' \
    -c 'model_providers.standin={name="standin",base_url="http://127.0.0.1:9123/v1",wire_api="responses",env_key="STANDIN_KEY"}' "$@" </dev/null > "$work/out.txt" 2>&1) || { echo "codex failed:"; tail -15 "$work/out.txt"; }
}
echo "################ $("$codex" --version 2>&1 | tail -1), $how, history mode $mode"
if [ "$how" = exec ]; then
  run "Fix the login test"
  run resume --last "Also the docs"
  sleep 1
  run "Why is this red?" -i "$project/shot.png"
else
  [ "$mode" = - ] || export HISTORY_MODE="$mode"
  (cd "$project" && CODEX_HOME="$home" STANDIN_KEY=x timeout 90 node "$here/live-session.mjs" "$codex" "$project" "$project/shot.png" 9124 2>&1 | tail -20)
fi
node "$here/record-shapes.mjs" "$home" | grep -vE "token_count|token_usage|world_state|thread_settings|message developer|turn_context"
for side in main fix; do
  echo "== imported by $side"
  (cd "$RUNNER_TEMP/$side/apps/server" && node import-codex-home.mjs "$home" "$project" 2>&1 | grep -E '^(Importable|Skipped|Duplicate|AlreadyImported|  user|  assistant)|Error')
done
