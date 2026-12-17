#!/bin/zsh
set -eu
cd "$HOME/Library/Application Support/DSH-Studio-Preview"
if ! curl -fsS http://127.0.0.1:8792/healthz >/dev/null 2>&1; then
  launchctl submit -l com.airongce.dsh.preview -o "$PWD/stdout.log" -e "$PWD/stderr.log" -- /bin/zsh -c 'cd "$1" && exec /usr/local/bin/node dist/cli.js serve --host 127.0.0.1 --port 8792' preview "$PWD"
  for i in {1..15}; do
    sleep 1
    if curl -fsS http://127.0.0.1:8792/healthz >/dev/null 2>&1; then break; fi
  done
fi
curl -fsS http://127.0.0.1:8792/healthz >/dev/null && open http://127.0.0.1:8792/
