// Mesure l'écart entre des ventes réelles (par exemple réussies sur eBay) et la cote d'une source de prix.
//
//   node --env-file=.env scripts/calibrate.mjs ventes.csv [source]      (source : cardmarket par défaut, ou ebay)
//
// ventes.csv : une vente par ligne, prix en € hors frais d'envoi, un seul exemplaire (pas de lot) :
//   titre;prix;date
//   Display Pokémon Chaos Ascendants ME04 Français;172,50;2026-12-10
//
// Propose un coefficient à mettre dans le .env (MARKET_SCALE=cardmarket=0.92). Rien n'est modifié.
import { readFile } from 'node:fs/promises';
import { createMarket } from '../src/market.js';
import { parseSales, summarize } from '../src/calibrate.js';

const [file, sourceId = 'cardmarket'] = process.argv.slice(2);
if (!file) { console.error('Usage : node --env-file=.env scripts/calibrate.mjs ventes.csv [source]'); process.exit(1); }

const { rows, errors } = parseSales(await readFile(file, 'utf8'));
for (const e of errors) console.warn(`  ! ${e}`);
const ebay = process.env.EBAY_CLIENT_ID && process.env.EBAY_CLIENT_SECRET ? { clientId: process.env.EBAY_CLIENT_ID, clientSecret: process.env.EBAY_CLIENT_SECRET, marketplace: process.env.EBAY_MARKETPLACE || 'EBAY_FR' } : undefined;
if (sourceId === 'ebay' && !ebay) { console.error('EBAY_CLIENT_ID et EBAY_CLIENT_SECRET manquent dans le .env'); process.exit(1); }
const market = await createMarket({ ebay, cacheFile: new URL('../data/market.json', import.meta.url), log: console.log }); // sans coefficient : on mesure la cote brute
await market.refresh();

const eur = (n) => new Intl.NumberFormat('fr-FR', { style: 'currency', currency: 'EUR' }).format(n);
const samples = [];
for (const r of rows) {
  const q = await market.quote(r.title);
  const quote = q?.quotes.find((x) => x.provider.id === sourceId);
  if (!quote) { console.warn(`  ? non reconnu ou sans cote : ${r.title}`); continue; }
  const ratio = r.price / quote.raw;
  samples.push({ kind: q.kind, ratio });
  console.log(`  ${q.kind.padEnd(8)} ${(q.set.fr ?? q.set.en).padEnd(24)} vente ${eur(r.price).padStart(10)}  cote ${eur(quote.raw).padStart(10)}  → ×${ratio.toFixed(2)}`);
}
const s = summarize(samples);
console.log(`\n${s.n} vente(s) exploitable(s).`);
if (s.n) {
  console.log(`Rapport vente / cote : médiane ×${s.median}, de ×${s.min} à ×${s.max}, dispersion ${Math.round(s.spread * 100)} %.`);
  for (const [k, v] of Object.entries(s.byKind)) console.log(`  ${k} : ${v.n} vente(s), médiane ×${v.median}`);
}
console.log(s.advice);
if (s.factor && s.factor !== 1) console.log(`\nDans le .env du serveur :\nMARKET_SCALE=${sourceId}=${s.factor}`);
