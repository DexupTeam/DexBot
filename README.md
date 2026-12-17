# DexBot

Prévient sur Discord quand un produit Pokémon scellé (FR, JP, CN, KR) sort ou revient en stock.

Boutiques suivies : Kairyu, Hikaru, KiraCartes, Vcollect, NewAsia (voir `shops.json`).

## Utilisation

Node 20.9 ou plus récent, aucune dépendance.

```bash
cp .env.example .env   # puis renseigner DISCORD_WEBHOOK_URL
npm run test-ping      # message de test sur Discord
npm run dry-run        # affiche ce qui est en stock, sans rien envoyer
npm start              # surveillance continue
```

Le premier passage mémorise l'existant sans alerter. Ensuite une alerte part pour :

- une **nouveauté** disponible ;
- un **restock** (produit ou variante qui redevient disponible) ;
- une **précommande** ouverte (titre contenant « préco »).

Une même variante n'est pas réannoncée pendant 30 minutes.
La mémoire est dans `data/state.json` (la supprimer repart de zéro).

## Réglages (`.env`)

| Variable | Rôle |
|---|---|
| `DISCORD_WEBHOOK_URL` | adresse secrète du webhook |
| `DISCORD_MENTION` | `here`, `role:<id du rôle>`, ton identifiant Discord (chiffres) ou `none` |
| `INTERVAL_MINUTES` | délai entre deux passages (défaut 5, minimum 2) |
| `UCP_AGENT_PROFILE` | profil d'agent annoncé aux boutiques |

## Accès aux boutiques

Le bot lit les catalogues par l'interface UCP/MCP que Shopify ouvre aux agents
(`search_catalog`, `lookup_catalog`, lecture seule), s'identifie comme `PokeShopBot`,
envoie une requête à la fois par boutique et attend quand on le lui demande (429).
Il n'achète rien.

Par défaut, `UCP_AGENT_PROFILE` pointe sur le profil **d'exemple** publié par Shopify.
Il convient pour les essais ; pour un usage durable, héberger son propre profil et
mettre son adresse ici.

La lecture passe par une recherche : plusieurs requêtes sont croisées pour couvrir
le catalogue, sans garantie d'exhaustivité chez les très grosses boutiques. Après le
premier passage, seuls les produits en stock sont relus. `queries` dans `shops.json`
réduit les requêtes d'une boutique (Kairyu préfixe son scellé par `[SCELLE]`).

## Marché

Pour les produits français reconnus (extension + booster, display, ETB ou bundle), l'alerte ajoute un bloc
« Marché » : la cote du jour, l'écart avec le prix de la boutique, la tendance sur ~30 jours, un avis
(bon plan, prix correct, trop cher) et un pronostic.

- **Sources de prix** (`src/providers/`) : aujourd'hui Cardmarket seul. Plusieurs sources se combinent en moyenne
  pondérée, avec `MARKET_WEIGHTS=cardmarket=1,ebay=2` (poids 1 par défaut, décimales avec un point) ; le message
  affiche alors le détail de chaque source. Une source en panne ou qui ne connaît pas le produit est ignorée.
- **Ajouter une source** : un objet `{ id, label, refresh?(), quote({ set, kind, now }) }` qui renvoie
  `{ price (€), low?, versions?, trend?: { pct, days }, note? }` ou `null`, puis l'ajouter à `providers` dans
  `createMarket` (`src/market.js`). `src/providers/cardmarket.js` sert de modèle. Il n'y a pas de source eBay :
  les ventes terminées ne sont pas dans l'API publique d'eBay, et le bot ne contourne pas ses protections.
- **eBay** (`src/providers/ebay.js`) : lit les annonces eBay en cours avec l'API Browse officielle et prend la médiane
  des annonces du bon produit (même extension et même type, en français, à l'unité, en euros, vendeur fiable, au moins 3).
  Ce sont des **prix demandés**, pas des prix de vente : la source reste inutilisée tant que `MARKET_SCALE=ebay=0.xx`
  n'est pas réglé. Mise en route :
  1. Créer un compte développeur eBay et récupérer le jeu de clés *Production* (App ID = `EBAY_CLIENT_ID`,
     Cert ID = `EBAY_CLIENT_SECRET`) ; les API « Buy » peuvent demander une licence en plus (à vérifier chez eBay).
  2. Mettre les clés dans le `.env`, puis regarder ce que la recherche trouve :
     `node --env-file=.env scripts/ebay-check.mjs "Display Pokémon Chaos Ascendants ME04"` (annonces retenues ou écartées).
  3. Calibrer avec des ventes réussies : `node --env-file=.env scripts/calibrate.mjs ventes.csv ebay`,
     puis mettre le coefficient proposé dans `MARKET_SCALE`.
  Les enchères ne sont pas lues, les frais d'envoi ne sont pas comptés, et une pause de 15 min suit tout refus d'eBay.
- **Calibrage** : si la cote d'une source s'écarte des prix réellement pratiqués (par exemple des ventes réussies
  sur eBay), `scripts/calibrate.mjs` mesure l'écart et propose un coefficient :

  ```
  node --env-file=.env scripts/calibrate.mjs ventes.csv
  ```

  `ventes.csv` : une vente par ligne, prix en € **hors frais d'envoi**, un seul exemplaire (pas de lot), produits
  français, ventes de moins de 60 jours, sans « ; » dans le titre :

  ```
  titre;prix;date
  Display Pokémon Chaos Ascendants ME04 Français;172,50;2026-12-10
  ```

  Il faut au moins 5 ventes, et pas trop dispersées. Le coefficient se règle ensuite avec `MARKET_SCALE=cardmarket=0.92`
  (entre 0.5 et 1.5) ; le message affiche alors la cote ajustée et la cote brute. Le coefficient est global : s'il diffère
  d'un type de produit à l'autre (display, ETB, booster), le script le signale. Il ne corrige pas la tendance.
- **Cardmarket** : relevé public, téléchargé au plus une fois toutes les 12 h et gardé dans `data/market.json`.
  Cote *toutes langues* d'un même produit, hors frais d'envoi. La tendance et la moyenne des ventes de Cardmarket
  sont presque identiques, mais l'offre la plus basse est souvent 30 à 40 % sous la cote.
- **Tendance** : lue dans l'historique des prix de Dexup (`SUPABASE_URL` et `SUPABASE_ANON_KEY`, lecture publique).
  Sans ces réglages, l'alerte garde la cote et l'avis, sans tendance. L'historique est jeune (relevé depuis fin
  novembre 2026) : en dessous de 7 jours de recul, aucune tendance n'est affichée.
- **Avis et pronostic** : règles simples, seuils dans `THRESHOLDS` (`src/market.js`) et `TREND` (`src/pricing.js`).
  Un écart absurde (−60 % ou +250 %) trahit un mauvais rapprochement et ne produit aucun avis. Indicatif, pas une prévision.
- **Pas de comparaison** pour le japonais, le chinois, le coréen, les blisters, tripacks, coffrets et tins.
- Les extensions et leurs produits Cardmarket sont dans `src/market-data/` ; `node scripts/build-market-map.mjs`
  régénère `map.json` quand de nouveaux produits apparaissent.
- `MARKET=off` coupe la fonction. `node --env-file=.env src/index.js --market "Display - Pokémon - Chaos Ascendants - ME04 - Français" 189,90`
  affiche la comparaison sans rien envoyer sur Discord.

## Serveur (VPS)

Un petit VPS sous Debian 13 suffit (Node y est assez récent). Y ajouter ta clé SSH
publique à la création, puis, depuis le Mac :

```bash
./deploy/deploy.sh utilisateur@adresse-ip
```

La même commande met le bot à jour. Elle copie le code, installe Node si besoin et
crée le service `pokeshopbot`, relancé automatiquement. Le `.env` n'est copié qu'à la
première installation : ensuite celui du serveur est conservé (à modifier sur place).

```bash
ssh utilisateur@adresse-ip sudo journalctl -u pokeshopbot -n 50
```

Ne lancer qu'une seule instance (arrêter `npm start` sur le Mac), sinon les alertes
sont en double.

## Tests

```bash
npm test
```
