#!/usr/bin/env bash
# Builds the newest index and uploads it if it changed. Nothing is uploaded if the pools could not be built. If only another
# pack failed, its last version stays online, the rest is uploaded and the exit status is 2.
# With --dry-run everything but the upload is done.
set -euo pipefail
umask 077
cd "$(dirname "$0")/../.."
exec 9> publish.lock
flock -n 9 || { echo 'Already running.' >&2; exit 1; }

# Not an argument, since other users can see those and the URL may hold an API key.
export RPC_URL="${RPC_URL:-$(cat rpc.url 2>/dev/null || echo http://127.0.0.1:8545)}"
index=(_headers pools notes relayers governance)
for name in "${index[@]}"; do
  [ ! -e "pages/$name" ] || { echo "pages/$name would replace a part of the index, rename it." >&2; exit 1; }
done
status=0
node app/bin/tornado-index.ts build --out data --key key.pem || status=$?
[ "$status" = 0 ] || [ "$status" = 2 ] || exit "$status"

# Put together from scratch each time, so that a removed page goes offline too
rm -rf upload
mkdir upload
for name in "${index[@]}"; do [ ! -e "data/$name" ] || cp -al "data/$name" upload/; done # hard links
cp app/site/* app/dist/tornado-index.js upload/ # the web page
[ ! -d pages ] || cp -RL pages/. upload/ # optional pages of whoever runs this copy
now=$(cd upload; find . -type f -print0 | sort -z | xargs -0 sha256sum | sha256sum)
[ "$now" != "$(cat published.sha256 2>/dev/null)" ] || { echo 'Nothing new to publish.'; exit "$status"; }

[ "${1:-}" = --dry-run ] || { set -a; . ./cloudflare.env; set +a; }
export WRANGLER_SEND_METRICS=false WRANGLER_HIDE_BANNER=true CI=1
wrangler/node_modules/.bin/wrangler deploy --assets upload --name tornado-index --compatibility-date 2026-12-26 "$@"
[ "${1:-}" = --dry-run ] || echo "$now" > published.sha256
[ ! -e address.txt ] || echo "Address for the UI and the CLI: $(cat address.txt)"
exit "$status"
