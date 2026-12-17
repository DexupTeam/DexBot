import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseSales, summarize } from '../src/calibrate.js';
import { createMarket, formatMarket } from '../src/market.js';
import { parseWeights } from '../src/pricing.js';

const NOW = Date.UTC(2026, 11, 17);

test('parseSales : séparateur « ; » et décimales à virgule', () => {
  const { rows, errors } = parseSales('titre;prix;date\nDisplay ME04;172,50;10/12/2026\n"ETB EV9 Français";59,9 €;2026-12-01\n', { now: NOW });
  assert.deepEqual(errors, []);
  assert.equal(rows[0].price, 172.5);
  assert.equal(rows[0].date, Date.UTC(2026, 11, 10));
  assert.equal(rows[1].title, 'ETB EV9 Français');
  assert.equal(rows[1].price, 59.9);
});

test('parseSales : séparateur « , » et décimales à point, date facultative', () => {
  const { rows, errors } = parseSales('titre,prix\nBooster ME05,4.5\n', { now: NOW });
  assert.deepEqual(errors, []);
  assert.deepEqual(rows, [{ title: 'Booster ME05', price: 4.5, date: null }]);
});

test('parseSales : lignes illisibles ou trop anciennes signalées, le reste est gardé', () => {
  const text = 'titre;prix;date\nOK;10;2026-12-10\n;12;2026-12-10\nSans prix;abc;2026-12-10\nVieille;10;2026-01-02\nDate;10;hier\n# commentaire\n';
  const { rows, errors } = parseSales(text, { now: NOW });
  assert.equal(rows.length, 1);
  assert.equal(errors.length, 4);
  assert.match(errors.join('\n'), /plus de 60 jours/);
  assert.match(errors.join('\n'), /date illisible/);
});

test('parseSales : en-tête manquant ou fichier vide', () => {
  assert.match(parseSales('Display;12').errors[0], /en-tête attendu/);
  assert.match(parseSales('').errors[0], /vide/);
});

const sample = (kind, ratio) => ({ kind, ratio });

test('summarize : coefficient proposé quand les ventes sont cohérentes', () => {
  const s = summarize([0.9, 0.92, 0.88, 0.91, 0.9, 0.93].map((r) => sample('display', r)));
  assert.equal(s.n, 6);
  assert.equal(s.factor, 0.91); // médiane 0,905
  assert.match(s.advice, /Coefficient proposé : 0.91/);
  assert.ok(s.spread < 0.2);
});

test('summarize : trop peu de ventes, aucun coefficient', () => {
  const s = summarize([0.8, 0.8, 0.8].map((r) => sample('display', r)));
  assert.equal(s.factor, null);
  assert.match(s.advice, /Trop peu de ventes \(3\)/);
});

test('summarize : ventes dispersées, aucun coefficient', () => {
  const s = summarize([0.5, 0.7, 0.9, 1.1, 1.3, 1.5].map((r) => sample('etb', r)));
  assert.equal(s.factor, null);
  assert.match(s.advice, /dispersées/);
});

test('summarize : proche de la cote, aucun ajustement', () => {
  const s = summarize([0.99, 1, 1.01, 1, 0.98, 1.02].map((r) => sample('booster', r)));
  assert.equal(s.factor, 1);
  assert.match(s.advice, /aucun ajustement utile/);
});

test('summarize : types de produits qui divergent, signalé', () => {
  const s = summarize([...[0.8, 0.82, 0.81].map((r) => sample('display', r)), ...[0.98, 1, 0.99].map((r) => sample('etb', r))]);
  assert.match(s.advice, /diffère selon le type/);
  assert.equal(summarize([]).factor, null);
});

test('parseWeights : plage autorisée pour un coefficient', () => {
  const p = parseWeights('cardmarket=0.92,ebay=0.3,x=2', { min: 0.5, max: 1.5 });
  assert.deepEqual(p.weights, { cardmarket: 0.92 });
  assert.equal(p.ignored.length, 2);
});

// ── Le coefficient s'applique à la cote ──
const MAP = JSON.parse(await readFile(new URL('../src/market-data/map.json', import.meta.url), 'utf8'));
const frDisplay = { id: 'p1', title: 'Display - Pokémon - Chaos Ascendants - ME04 - Scellé - Français', tags: [], collections: [], variants: [{ price: 15_000, currency: 'EUR', available: true }] };
const cardmarket = (price) => ({ id: 'cardmarket', label: 'Cardmarket', quote: async () => ({ price, low: 120, note: 'cote toutes langues' }) });

test('coefficient : la cote est ajustée, le brut reste visible', async () => {
  const m = await createMarket({ providers: [cardmarket(165)], scales: { cardmarket: 0.9 } });
  const alert = { product: frDisplay, variants: frDisplay.variants };
  await m.annotate([alert]);
  assert.equal(alert.market.cote, 148.5);             // 165 × 0,9
  assert.equal(alert.market.sources[0].raw, 165);
  assert.equal(alert.market.sources[0].scale, 0.9);
  assert.equal(alert.market.position, 'fair');        // 150 € contre 148,50 € (+1 %), alors que la cote brute donnait « sous la cote »
  assert.match(formatMarket(alert.market), /Cote Cardmarket ajustée : 148,50.*165,00.*×0,9/);
});

test('coefficient : sans calibrage, aucun changement', async () => {
  const m = await createMarket({ providers: [cardmarket(165)] });
  const alert = { product: frDisplay, variants: frDisplay.variants };
  await m.annotate([alert]);
  assert.equal(alert.market.cote, 165);
  assert.doesNotMatch(formatMarket(alert.market), /ajustée/);
});

test('quote : cote brute d’un titre, sans prix de boutique', async () => {
  const m = await createMarket({ providers: [cardmarket(165)], scales: { cardmarket: 0.9 } });
  const q = await m.quote('Display Pokémon Chaos Ascendants ME04');
  assert.equal(q.kind, 'display');
  assert.equal(q.quotes[0].raw, 165);
  assert.equal(q.quotes[0].price, 148.5);
  assert.equal(await m.quote('Tripack Pokémon ME04'), null);
  assert.ok(MAP.me4.display);
});
