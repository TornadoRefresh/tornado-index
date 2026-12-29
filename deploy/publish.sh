#!/usr/bin/env bash
# Builds the newest index and uploads it if it changed. Nothing is uploaded if the build reports a problem.
# With --dry-run everything but the upload is done.
set -euo pipefail
umask 077
cd "$(dirname "$0")/../.."
exec 9> publish.lock
flock -n 9 || { echo 'Already running.' >&2; exit 1; }

# Not an argument, since other users can see those and the URL may hold an API key.
export RPC_URL="${RPC_URL:-$(cat rpc.url 2>/dev/null || echo http://127.0.0.1:8545)}"
node app/bin/tornado-index.ts build --out data --key key.pem

cp app/site/* app/dist/tornado-index.js data/ # the web page
[ ! -d pages ] || cp -R pages/. data/ # optional pages of whoever runs this copy
now=$(cd data; find . -maxdepth 1 -type f -print0 | sort -z | xargs -0 sha256sum */manifest.jsonl | sha256sum)
[ "$now" != "$(cat published.sha256 2>/dev/null)" ] || { echo 'Nothing new to publish.'; exit 0; }

[ "${1:-}" = --dry-run ] || { set -a; . ./cloudflare.env; set +a; }
export WRANGLER_SEND_METRICS=false WRANGLER_HIDE_BANNER=true CI=1
wrangler/node_modules/.bin/wrangler deploy --assets data --name tornado-index --compatibility-date 2026-12-26 "$@"
[ "${1:-}" = --dry-run ] || echo "$now" > published.sha256
[ ! -e address.txt ] || echo "Address for the UI and the CLI: $(cat address.txt)"
