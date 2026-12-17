// Relie chaque extension (src/market-data/sets.json) à ses produits scellés Cardmarket.
//
//   node scripts/build-market-map.mjs                      → télécharge le catalogue public de Cardmarket
//   node scripts/build-market-map.mjs catalogue.json       → lit un catalogue déjà téléchargé
//
// Écrit src/market-data/map.json : { "<setId>": { "booster": idProduct, "display": …, "etb": …, "bundle": … } }
// Produit standard (nom exact) : « Booster Box » et non « Booster Box (18 Boosters) ». Pour les boîtes dresseur
// déclinées par Pokémon, plusieurs identifiants (liste).
import { readFile, writeFile } from 'node:fs/promises';

const CATALOG = 'https://downloads.s3.cardmarket.com/productCatalog/productList/products_nonsingles_6.json';
const SETS = new URL('../src/market-data/sets.json', import.meta.url);
const OUT = new URL('../src/market-data/map.json', import.meta.url);

const norm = (s) => s.toLowerCase().normalize('NFD').replace(/\p{Diacritic}/gu, '').replace(/&/g, 'and').replace(/[^a-z0-9]+/g, ' ').trim();
const KINDS = {
  booster: { category: 'Pokémon Booster', suffix: 'booster' },
  display: { category: 'Pokémon Display', suffix: 'booster box' },
  etb: { category: 'Pokémon Elite Trainer Boxes', suffix: 'elite trainer box' },
  bundle: { category: 'Pokémon Display', suffix: 'booster bundle' },
};

const file = process.argv[2];
const { products } = file
  ? JSON.parse(await readFile(file, 'utf8'))
  : await (await fetch(CATALOG, { headers: { 'User-Agent': 'PokeShopBot/0.1 (price reference)' } })).json();
const sets = JSON.parse(await readFile(SETS, 'utf8'));

// Chaque produit appartient à l'extension dont le nom est le plus long au début du sien
// (« Scarlet & Violet 151 … » n'est pas « Scarlet & Violet … »).
const names = sets.map((s) => ({ id: s.id, name: norm(s.en) })).sort((x, y) => y.name.length - x.name.length);
const owner = (p) => names.find((s) => norm(p.name) === s.name || norm(p.name).startsWith(`${s.name} `))?.id;
const EXCLUDED = /\b(case|empty|pokemon center|plus|sleeved|jp|chinese|korean|indonesian|thai|bundle)\b/;

const map = {};
for (const set of sets) {
  const mine = products.filter((p) => owner(p) === set.id);
  for (const [kind, { category, suffix }] of Object.entries(KINDS)) {
    const inCategory = mine.filter((p) => p.categoryName === category);
    const exact = inCategory.filter((p) => norm(p.name) === `${norm(set.en)} ${suffix}`);
    if (exact.length === 1) { (map[set.id] ??= {})[kind] = exact[0].idProduct; continue; }
    if (exact.length > 1) { console.warn(`${set.id} ${kind} : ${exact.length} produits de même nom, ignoré`); continue; }
    // Sans produit standard, seules les boîtes dresseur se déclinent (une par Pokémon à l'affiche) :
    // on garde toutes les versions, le prix de référence sera leur médiane.
    if (kind !== 'etb') continue;
    const rest = (p) => norm(p.name).slice(norm(set.en).length + 1);
    const versions = inCategory.filter((p) => !EXCLUDED.test(norm(p.name)) && /^(?:[a-z0-9]+ ){0,4}elite trainer box(?: [a-z0-9 ]+)?$/.test(rest(p)));
    if (versions.length) (map[set.id] ??= {})[kind] = versions.length === 1 ? versions[0].idProduct : versions.map((p) => p.idProduct);
  }
}
await writeFile(OUT, `${JSON.stringify(map, null, 1)}\n`);
const count = Object.values(map).reduce((n, k) => n + Object.keys(k).length, 0);
console.log(`${Object.keys(map).length} extensions, ${count} produits reliés.`);
for (const kind of Object.keys(KINDS)) console.log(`  ${kind} : ${Object.values(map).filter((k) => k[kind]).length}`);
