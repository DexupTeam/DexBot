#!/usr/bin/env bash
# À lancer depuis le Mac : installe ou met à jour le bot sur le serveur.
#   ./deploy/deploy.sh utilisateur@adresse-ip
set -euo pipefail

host="${1:-}"
if [[ -z "$host" || "$host" == -* ]]; then
  echo "Usage : $0 utilisateur@adresse-ip" >&2
  exit 1
fi
cd "$(dirname "$0")/.."
[[ -f .env ]] || { echo "Fichier .env introuvable (voir .env.example)" >&2; exit 1; }

files=(src shops.json package.json deploy .env)
# La mémoire locale évite de repartir de zéro à la première installation.
[[ -f data/state.json ]] && files+=(data/state.json)

echo "Copie vers ${host}…"
COPYFILE_DISABLE=1 tar czf - "${files[@]}" |
  ssh "$host" 'umask 077 && rm -rf pokeshopbot-upload && mkdir pokeshopbot-upload && tar xzf - -C pokeshopbot-upload'

echo "Installation…"
ssh -t "$host" 'if [ "$(id -u)" = 0 ]; then bash pokeshopbot-upload/deploy/setup.sh; else sudo bash pokeshopbot-upload/deploy/setup.sh; fi'
