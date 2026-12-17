#!/usr/bin/env bash
# Exécuté sur le serveur (Debian ou Ubuntu) par deploy.sh, avec les droits root.
set -euo pipefail

src="$(cd "$(dirname "$0")/.." && pwd)"
app=/opt/pokeshopbot
# La copie contient le webhook : elle est effacée même en cas d'échec.
[[ "$(basename "$src")" == pokeshopbot-upload ]] || { echo "Passer par deploy.sh depuis le Mac." >&2; exit 1; }
trap 'rm -rf "$src"' EXIT

if ! command -v node >/dev/null; then
  apt-get update
  DEBIAN_FRONTEND=noninteractive apt-get install -y nodejs
fi
if ! node -e 'const [a, b] = process.versions.node.split(".").map(Number); process.exit(a > 20 || (a === 20 && b >= 9) ? 0 : 1)'; then
  echo "Node $(node -v) est trop ancien (20.9 minimum). Debian 13 convient tel quel." >&2
  exit 1
fi

id pokeshop >/dev/null 2>&1 || useradd --system --home-dir "$app" --shell /usr/sbin/nologin pokeshop

systemctl stop pokeshopbot 2>/dev/null || true
install -d -m 755 "$app"
rm -rf "$app/src"
cp -R "$src/src" "$app/src"
chmod -R u=rwX,go=rX "$app/src"
install -m 644 "$src/shops.json" "$src/package.json" "$app/"
# Le .env du serveur (webhook, mention du rôle…) est conservé s'il existe déjà.
if [[ -f "$app/.env" ]]; then
  chown pokeshop:pokeshop "$app/.env" && chmod 600 "$app/.env"
  echo ".env du serveur conservé."
else
  install -m 600 -o pokeshop -g pokeshop "$src/.env" "$app/.env"
fi
install -d -m 700 -o pokeshop -g pokeshop "$app/data"
# La mémoire du serveur, plus récente, n'est jamais écrasée.
if [[ -f "$src/data/state.json" && ! -f "$app/data/state.json" ]]; then
  install -m 600 -o pokeshop -g pokeshop "$src/data/state.json" "$app/data/state.json"
fi

sed "s|/usr/bin/node|$(command -v node)|" "$src/deploy/pokeshopbot.service" >/etc/systemd/system/pokeshopbot.service
systemctl daemon-reload
systemctl enable pokeshopbot
systemctl restart pokeshopbot
sleep 5
if ! systemctl is-active --quiet pokeshopbot; then
  journalctl -u pokeshopbot -n 30 --no-pager
  exit 1
fi
echo "PokeShopBot tourne. Journal : sudo journalctl -u pokeshopbot -f"
