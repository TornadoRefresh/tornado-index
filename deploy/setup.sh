#!/usr/bin/env bash
# One-time setup: stores the Cloudflare access and creates the signing key. Nothing is uploaded.
set -euo pipefail
umask 077
cd "$(dirname "$0")/../.."

read -rp 'Cloudflare account ID: ' account
read -rsp 'API token (not shown): ' token
echo
[[ $account =~ ^[0-9a-f]{32}$ ]] || { echo 'The account ID must be 32 hex digits.' >&2; exit 1; }
[[ $token =~ ^[A-Za-z0-9_-]{30,}$ ]] || { echo 'This does not look like an API token.' >&2; exit 1; }

# The token goes in through stdin, since other users can see the arguments of a process.
api=${API:-https://api.cloudflare.com/client/v4}
subdomain() {
  curl -sS -m 20 -K - "$@" <<<"url = \"$api/accounts/$account/workers/subdomain\"
header = \"Authorization: Bearer $token\"" | node -e '
    const { success, result, errors } = JSON.parse(require("fs").readFileSync(0, "utf8"))
    if (success) console.log(result?.subdomain ?? "")
    else if (errors[0]?.code !== 10007) { // 10007: the account has none yet
      console.error("Cloudflare refused:", errors.map((e) => `${e.code} ${e.message}`).join("; "))
      process.exit(1)
    }'
}
subdomain=$(subdomain)
while [ -z "$subdomain" ]; do
  read -rp 'Public name for this account, <name>.workers.dev (nothing personal): ' name
  [[ $name =~ ^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$ ]] || { echo 'Use a-z, 0-9 and - only.' >&2; continue; }
  subdomain=$(subdomain -X PUT -H 'Content-Type: application/json' -d "{\"subdomain\":\"$name\"}") || subdomain=
done

printf 'CLOUDFLARE_ACCOUNT_ID=%s\nCLOUDFLARE_API_TOKEN=%s\n' "$account" "$token" > cloudflare.env
echo "Access works. The address will be https://tornado-index.$subdomain.workers.dev"

if [ -e key.pem ]; then echo 'key.pem exists already and was kept.'
else node app/bin/tornado-index.ts keygen --out key.pem | tee public-key.txt; fi
