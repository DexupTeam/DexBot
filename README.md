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
