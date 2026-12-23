#!/bin/bash
# Runs the real `t3 service` commands of a checkout against the real launchd, and checks what each
# command did. The service runs the released t3 server. None is released for Intel Macs, so there it
# runs the server of the same checkout.
#
#   service-on-launchd.sh <checkout> commands|killed|stuck
#
# It uses the real service name and ~/.t3, so it only runs on a throwaway CI machine.
set -u
[ "${GITHUB_ACTIONS:-}" = true ] && [ "$HOME" = /Users/runner ] || {
  echo "This deletes ~/.t3 and replaces the T3 Code service. It only runs on a GitHub machine."
  exit 2
}

repo=$1 part=$2
nightly=0.1.18-nightly.20261223.6652
domain=gui/$(id -u) label=com.t3tools.t3code.service
target=$domain/$label
plist=$HOME/Library/LaunchAgents/$label.plist
failures=0

title() { printf '\n== %s\n' "$*"; }
t3() {
  echo "\$ t3 $*"
  local start=$SECONDS
  node "$repo/apps/server/src/bin.ts" "$@" > /tmp/out 2>&1
  code=$? took=$((SECONDS - start))
  tr '\r' '\n' < /tmp/out | grep -v '^ *$' | tail -4 | cut -c1-200 | sed 's/^/    /'
  echo "    [exit $code after $took s]"
}
check() {
  local what=$1; shift
  if "$@"; then echo "  ok      $what"; else echo "  NOT OK  $what"; failures=$((failures + 1)); fi
}
within() {
  local end=$((SECONDS + $1)); shift
  until "$@"; do [ "$SECONDS" -lt "$end" ] || return 1; sleep 0.5; done
}
patience() { [ "$code" = 0 ] && echo 40 || echo 2; }

loaded() { launchctl print "$target" > /dev/null 2>&1; }
unloaded() { ! loaded; }
launcher_pid() { launchctl print "$target" 2> /dev/null | awk '$1 == "pid" { print $3; exit }'; }
server_pid() { lsof -nP -iTCP:3773 -sTCP:LISTEN -t 2> /dev/null | head -1; }
version() { curl -s -m 2 http://127.0.0.1:3773/.well-known/t3/environment | jq -r '.serverVersion // empty' 2> /dev/null; }
answers() { [ "$(version)" = "$1" ]; }
silent() { [ -z "$(version)" ]; }
replaced() { local pid; pid=$(server_pid); [ -n "$pid" ] && [ "$pid" != "$1" ] && [ -n "$(version)" ]; }
state() {
  local running; running=$(version)
  echo "  now     launchd job $(loaded && echo loaded || echo gone), $([ -n "$running" ] && echo "t3@$running running as pid $(server_pid)" || echo "no server"), plist $([ -e "$plist" ] && echo there || echo deleted)"
}
stop_by_hand() { launchctl bootout "$target" 2> /dev/null; within 100 unloaded; }

# What `t3 service install` would have downloaded.
provide_runtime() {
  [ "$(uname -m)" = x86_64 ] || return 0
  local dir=$HOME/.t3/runtime/versions/$1
  mkdir -p "$dir"
  printf '#!/bin/sh\nexec "%s" "%s" "$@"\n' "$(node -p process.execPath)" "$repo/apps/server/src/bin.ts" > "$dir/t3"
  chmod +x "$dir/t3"
  echo "$1" > "$dir/.install-complete"
}
# An earlier part can have left its service behind.
start_clean() {
  stop_by_hand
  rm -rf "$plist" "$HOME/.t3"
  git -C "$repo" checkout -q -- apps/server/package.json
}

install_release() {
  title "Install"
  provide_runtime "$release"
  t3 service install
  check "t3@$release answers" within 60 answers "$release"
  state
}
restart_and_check() {
  local before; before=$(server_pid)
  t3 service restart
  check "it succeeds" test "$code" = 0
  check "a new server replaced pid ${before:-none}" within "$(patience)" replaced "${before:-none}"
}

start_clean
release=$(node -p "require('$repo/apps/server/package.json').version")
echo "macOS $(sw_vers -productVersion) ($(sw_vers -buildVersion), $(uname -m)), node $(node --version), commit $(git -C "$repo" rev-parse --short=9 HEAD)"
install_release

case $part in
commands)
  title "Restart"
  restart_and_check
  state

  title "Restart while the old service needs 15 s to stop"
  pid=$(launcher_pid); kill -STOP "$pid"; (sleep 15; kill -CONT "$pid") &
  restart_and_check
  state

  title "Update from $release to $nightly"
  sed -i '' "s/\"version\": \"$release\"/\"version\": \"$nightly\"/" "$repo/apps/server/package.json"
  provide_runtime "$nightly"
  t3 service install
  check "it succeeds" test "$code" = 0
  check "t3@$nightly answers" within "$(patience)" answers "$nightly"
  state

  title "Restart from a terminal inside the service"
  export T3_BOOT_SERVICE_UNIT=$label.plist
  restart_and_check
  unset T3_BOOT_SERVICE_UNIT
  state

  title "Restart after the service was stopped by hand"
  stop_by_hand
  restart_and_check
  state

  title "Uninstall"
  t3 service uninstall
  check "it succeeds" test "$code" = 0
  check "launchd no longer has the job" unloaded
  check "no server is left running" silent
  check "the plist is deleted" test ! -e "$plist"
  state
  ;;
killed)
  title "Restart when the service ignores the stop, so launchd kills it after 90 s"
  kill -STOP "$(launcher_pid)"
  restart_and_check
  state
  ;;
stuck)
  title "Uninstall when the service cannot be stopped in time"
  stop_by_hand
  sed -i '' 's#<integer>90</integer>#<integer>300</integer>#' "$plist"
  launchctl bootstrap "$domain" "$plist"
  within 60 answers "$release"
  pid=$(launcher_pid); kill -STOP "$pid"
  t3 service uninstall
  check "it reports the failure" test "$code" != 0
  check "the plist is kept, so uninstall can run again" test -e "$plist"
  state

  title "Uninstall again, now that the service can stop"
  kill -CONT "$pid"
  t3 service uninstall
  check "it succeeds" test "$code" = 0
  check "launchd no longer has the job" within 10 unloaded
  check "no server is left running" silent
  check "the plist is deleted" test ! -e "$plist"
  state
  ;;
esac

title "boot-service.log, lines from the commands above"
grep -E 'Background setup failed|Boot-?out failed|Bootstrap failed|Usage: launchctl' "$HOME/.t3/userdata/logs/boot-service.log" 2> /dev/null | cut -c1-170 || echo "(no errors)"

printf '\n%s\n' "$([ "$failures" = 0 ] && echo "All checks passed." || echo "$failures checks failed.")"
[ "$failures" = 0 ]
