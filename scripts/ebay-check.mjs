// Montre ce que la source eBay lit pour un produit : chaque annonce, retenue ou écartée (et pourquoi), puis le prix médian.
// À lancer une fois les clés eBay dans le .env, pour juger si la recherche est bonne avant de s'en servir.
//
//   node --env-file=.env scripts/ebay-check.mjs "Display Pokémon Chaos Ascendants ME04"
import { readFile } from 'node:fs/promises';
import { createEbay } from '../src/providers/ebay.js';
import { kindOf, setOf } from '../src/recognize.js';

const title = process.argv[2];
const { EBAY_CLIENT_ID: clientId, EBAY_CLIENT_SECRET: clientSecret, EBAY_MARKETPLACE: marketplace } = process.env;
if (!title) { console.error('Usage : node --env-file=.env scripts/ebay-check.mjs "titre du produit"'); process.exit(1); }
if (!clientId || !clientSecret) { console.error('EBAY_CLIENT_ID et EBAY_CLIENT_SECRET manquent dans le .env'); process.exit(1); }

const sets = JSON.parse(await readFile(new URL('../src/market-data/sets.json', import.meta.url), 'utf8'));
const kind = kindOf(title);
const set = kind && setOf(title, sets);
if (!set) { console.error('Produit non reconnu (extension ou type introuvable).'); process.exit(1); }

const ebay = createEbay({ clientId, clientSecret, marketplace: marketplace || 'EBAY_FR', sets, log: console.log });
const r = await ebay.search({ set, kind });
const eur = (n) => new Intl.NumberFormat('fr-FR', { style: 'currency', currency: 'EUR' }).format(n);
console.log(`Recherche : « ${r.query} » → ${r.listings.length} annonce(s)`);
for (const v of r.listings) console.log(`  ${v.why ? '✗' : '✓'} ${Number.isFinite(v.price) ? eur(v.price).padStart(10) : '         ?'}  ${v.title.slice(0, 80)}${v.why ? `   (${v.why})` : ''}`);
console.log(r.price ? `\nPrix médian des ${r.kept.length} annonces retenues : ${eur(r.price)} (prix demandés, avant calibrage)` : `\nPas assez d'annonces retenues (${r.kept.length}, il en faut 3) : pas de prix.`);
