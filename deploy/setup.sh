#!/usr/bin/env bash
# One-time setup: installs what is needed, checks the Ethereum node, stores the Cloudflare access and creates the signing key.
# Nothing is uploaded. It can be run again to change an answer.
set -euo pipefail
umask 077
cd "$(dirname "$0")/../.."

for tool in node npm curl flock sha256sum; do
  command -v "$tool" > /dev/null || { echo "$tool is not installed." >&2; exit 1; }
done
node -e 'const [a, b] = process.versions.node.split("."); process.exit(a > 22 || (a == 22 && b >= 19) ? 0 : 1)' ||
  { echo "Node 22.19 or newer is needed, this is $(node -v)." >&2; exit 1; }

echo 'Installing...'
(cd app && npm ci --include=dev --loglevel=error --no-audit --no-fund && npm run --silent bundle)
[ -x wrangler/node_modules/.bin/wrangler ] || npm install --loglevel=error --no-audit --no-fund --prefix wrangler wrangler@4.177.0

read -rp 'Ethereum archive node [http://127.0.0.1:8545]: ' rpc
rpc=${rpc:-http://127.0.0.1:8545}
RPC_URL=$rpc node app/bin/tornado-index.ts check
echo "$rpc" > rpc.url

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
rm -f published.sha256 # so that the next run of publish.sh uploads everything there
echo 'Access works.'

if [ -e key.pem ]; then echo 'key.pem exists already and was kept.'
else node app/bin/tornado-index.ts keygen --out key.pem > /dev/null; fi
key=$(node -p 'Buffer.from(crypto.createPublicKey(fs.readFileSync("key.pem")).export({ format: "jwk" }).x, "base64url").toString("hex")')
echo "https://tornado-index.$subdomain.workers.dev#$key" > address.txt

cat <<END

Address for the UI and the CLI: $(cat address.txt)
It works after the first upload:   bash "$PWD/app/deploy/publish.sh"
Then add this line to crontab -e:  17 */6 * * * PATH="$(dirname "$(command -v node)"):/usr/bin:/bin" "$PWD/app/deploy/publish.sh" >> "$PWD/publish.log" 2>&1
Back up key.pem and keep it private, like cloudflare.env and rpc.url.
END
