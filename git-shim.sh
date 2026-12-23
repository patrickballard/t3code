#!/bin/sh
# Logs each Git command, then runs the real Git.
line=$(printf '%s ' "$@" | tr '\n' ' ')
printf '%s\n' "$line" >> "$GIT_SHIM_LOG"
exec /usr/bin/git "$@"
