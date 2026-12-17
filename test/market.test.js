import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { assess, createMarket, formatMarket, kindOf, setOf, THRESHOLDS } from '../src/market.js';
import { robustPrice } from '../src/providers/cardmarket.js';
import { parseWeights, trendOf, weightedMean } from '../src/pricing.js';
import { embed } from '../src/discord.js';

const SETS = JSON.parse(await readFile(new URL('../src/market-data/sets.json', import.meta.url), 'utf8'));
const MAP = JSON.parse(await readFile(new URL('../src/market-data/map.json', import.meta.url), 'utf8'));
const id = (title) => setOf(title, SETS)?.id ?? null;
const DAY = 24 * 60 * 60 * 1000;

test('kindOf : reconnaît les formats standard et écarte les autres', () => {
  assert.equal(kindOf('Display - Pokémon - Chaos Ascendants - ME04 - Scellé - Français'), 'display');
  assert.equal(kindOf('ETB Pokémon EV9 Aventures Ensemble - Français - Scellé'), 'etb');
  assert.equal(kindOf('Coffret Dresseur d’Élite - Pokémon - Nuit Noire'), 'etb');
  assert.equal(kindOf('Bundle - Pokémon - Evolutions Prismatiques - EV8.5 - Scellé - Français'), 'bundle');
  assert.equal(kindOf('Booster - Pokémon - Nuit Noire - ME05 - Scellé - Français'), 'booster');
  for (const title of [
    'Tripack - Pokémon - Chaos Ascendants - ME04', 'Blister - Pokémon - Nuit Noire - ME05', 'Coffret - Pokemon - Collection Premium Méga-Amphinobi ex',
    'Pokébox - Pokémon - Méga-Zeraora', 'Minitin - Pokémon', 'ETB Pokémon Center - Évolutions Prismatiques', 'Display 18 boosters - Pokémon', 'Carton de 6 displays - Pokémon', 'Deck - Pokémon',
  ]) assert.equal(kindOf(title), null, title);
});

test('setOf : le code prime, puis le nom', () => {
  assert.equal(id('Booster - Pokémon - Chaos Ascendants - ME04'), 'me4');
  assert.equal(id('ETB Pokémon EV9 Aventures Ensemble'), 'sv9');
  assert.equal(id('Booster - Pokémon - 151 - EV3.5'), 'sv3pt5');
  assert.equal(id('Display Pokémon EV03 Flammes Obsidiennes'), 'sv3'); // zéro initial
  assert.equal(id('Blister - Pokémon - Tempête Argentée - EB12'), 'swsh12');
  assert.equal(id('Display Évolutions Prismatiques'), 'sve');           // pas « Évolutions »
  assert.equal(id('Display Pokémon Chaos Ascendants'), 'me4');         // sans code, « Ascendants » ~ « Ascendant »
  assert.equal(id('Display Pokémon EV10.5 Flamme Blanche'), 'rsv10pt5');
  assert.equal(id('Display Pokémon EV10.5 Foudre Noire'), 'zsv10pt5');
  assert.equal(id('Display Pokémon EV10.5'), null);                     // deux extensions possibles, rien pour trancher
  assert.equal(id('Display Pokémon Extension Inconnue'), null);
});

test('robustPrice préfère la moyenne quand la tendance est aberrante', () => {
  assert.equal(robustPrice({ trend: 100, avg: 110 }), 100);
  assert.equal(robustPrice({ trend: 500, avg: 100 }), 100);
  assert.equal(robustPrice({ trend: 0, avg: 80 }), 80);
  assert.equal(robustPrice({ trend: null, avg: null }), null);
});

test('trendOf : prix du dernier point connu, historique trop court ignoré', () => {
  const now = Date.UTC(2026, 11, 17);
  const pts = [{ t: now - 40 * DAY, v: 100 }, { t: now - 10 * DAY, v: 90 }];
  // Il y a 30 jours, le prix était celui du point de J-40.
  assert.deepEqual(trendOf(pts, 110, now), { pct: 0.1, days: 40 });
  // Historique plus court que 30 jours : on part du plus ancien point.
  assert.deepEqual(trendOf([{ t: now - 20 * DAY, v: 200 }], 190, now), { pct: -0.05, days: 20 });
  assert.equal(trendOf([{ t: now - 3 * DAY, v: 100 }], 120, now), null);
  assert.equal(trendOf([], 100, now), null);
  assert.equal(trendOf(pts, 0, now), null);
});

test('assess : position par rapport à la cote', () => {
  const at = (shop, cote = 100) => assess({ shopCents: shop * 100, cote })?.position;
  assert.equal(at(85), 'under');
  assert.equal(at(95), 'slightly');
  assert.equal(at(100), 'fair');
  assert.equal(at(105), 'fair');
  assert.equal(at(110), 'above');
  assert.equal(at(130), 'far');
  assert.ok(THRESHOLDS.fair > 0);
});

test('assess : un écart incohérent ne produit pas d’avis', () => {
  assert.equal(assess({ shopCents: 1000, cote: 100 }), null);   // −90 % : sûrement un autre produit
  assert.equal(assess({ shopCents: 100_000, cote: 100 }), null); // ×10
  assert.equal(assess({ shopCents: 0, cote: 100 }), null);
  assert.equal(assess({ shopCents: 1000, cote: 0 }), null);
});

test('assess : l’avis tient compte de la tendance', () => {
  const run = (shop, pct) => assess({ shopCents: shop * 100, cote: 100, trend: pct == null ? null : { pct, days: 21 }, age: 200 });
  assert.match(run(85, 0.1).advice, /Bon plan/);
  assert.match(run(85, -0.2).advice, /en baisse/);
  assert.match(run(100, 0.2).advice, /porteur/);
  assert.match(run(100, -0.2).advice, /attendre/);
  assert.match(run(115, -0.2).advice, /la cote baisse/);
  assert.match(run(140, null).advice, /Trop cher/);
  assert.match(run(100, 0.2).outlook, /haussière/);
  assert.match(run(100, -0.2).outlook, /Baisse/);
  assert.match(run(100, 0.01).outlook, /Stable/);
  assert.match(run(100, null).outlook, /trop court/);
  assert.equal(run(100, 0.2).trend.dir, 'up');
  assert.equal(run(100, 0.04).trend.dir, 'flat'); // sous 5 % : dans le bruit
});

test('assess : set récent ou pas encore sorti', () => {
  const recent = assess({ shopCents: 10_000, cote: 100, trend: { pct: 0, days: 14 }, age: 20 });
  assert.match(recent.outlook, /récent/);
  assert.match(assess({ shopCents: 10_000, cote: 100, age: -5 }).outlook, /Pas encore sortie/);
});

test('formatMarket : montants et mise en garde', () => {
  const text = formatMarket(assess({ shopCents: 18_990, cote: 165.02, low: 120, sources: [{ label: 'Cardmarket', price: 165.02, weight: 1 }], notes: ['cote toutes langues'], trend: { pct: -0.035, days: 21 }, age: 100 }));
  assert.match(text, /Cote Cardmarket : 165,02/);
  assert.match(text, /\+15,1/);
  assert.match(text, /-3,5|−3,5/);
  assert.match(text, /sur 21 j/);
  assert.match(text, /conseil financier/);
  assert.ok(text.length < 1024);
});

test('embed : le bloc marché n’apparaît que s’il existe', () => {
  const product = { title: 'Display Pokémon', url: 'https://x.test/p', tags: [], collections: [], variants: [] };
  const alert = { kind: 'new', product, variants: [{ title: '', price: 18_990, currency: 'EUR' }] };
  assert.equal(embed('Boutique', alert).fields, undefined);
  const market = assess({ shopCents: 18_990, cote: 165, sources: [{ label: 'Cardmarket', price: 165, weight: 1 }] });
  const withMarket = embed('Boutique', { ...alert, market });
  assert.equal(withMarket.fields.length, 1);
  assert.match(withMarket.fields[0].value, /Cote Cardmarket/);
});

// ── Chaîne complète avec un faux réseau ──
const display = MAP.me4.display;
const frDisplay = { id: 'p1', title: 'Display - Pokémon - Chaos Ascendants - ME04 - Scellé - Français', tags: [], collections: [], variants: [{ id: 'v1', price: 18_990, currency: 'EUR', available: true }] };
const jpDisplay = { ...frDisplay, id: 'p2', title: 'Display - Pokémon - Chaos Ascendants - ME04 - Japonais', lang: undefined };

function fakeNetwork({ guide = true, history = true } = {}) {
  const calls = [];
  const fetchImpl = async (url) => {
    calls.push(String(url));
    if (String(url).includes('price_guide')) {
      if (!guide) throw new Error('réseau coupé');
      const ids = Object.values(MAP).flatMap((k) => Object.values(k).flat());
      return { ok: true, json: async () => ({ priceGuides: ids.map((i) => ({ idProduct: i, trend: i === display ? 160 : 50, avg: i === display ? 158 : 50, low: 120 })) }) };
    }
    if (!history) return { ok: false, status: 500, json: async () => [] };
    const now = Date.now();
    const d = new Date(now - 20 * DAY);
    return { ok: true, json: async () => [{ month: `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-01`, days: [d.getUTCDate()], cents: [20_000] }] };
  };
  return { fetchImpl, calls };
}

async function market(network, extra = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'market-'));
  return createMarket({ cacheFile: pathToFileURL(join(dir, 'market.json')), supabase: { url: 'https://db.test', key: 'k' }, fetchImpl: network.fetchImpl, ...extra });
}

test('annotate : cote, tendance et avis sur un produit français', async () => {
  const net = fakeNetwork();
  const m = await market(net);
  const alerts = [{ kind: 'new', product: frDisplay, variants: frDisplay.variants }, { kind: 'new', product: jpDisplay, variants: frDisplay.variants }];
  await m.annotate(alerts);
  assert.equal(alerts[0].market.cote, 160);
  assert.equal(alerts[0].market.position, 'above'); // 189,90 € contre 160 €
  assert.equal(alerts[0].market.trend.dir, 'down'); // 200 € il y a 20 jours → 160 €
  assert.equal(alerts[1].market, undefined);        // pas de comparaison hors français
  assert.equal(net.calls.filter((u) => u.includes('price_guide')).length, 1);
});

test('annotate : le relevé est mis en cache sur disque et réutilisé', async () => {
  const net = fakeNetwork();
  const dir = await mkdtemp(join(tmpdir(), 'market-'));
  const cacheFile = pathToFileURL(join(dir, 'market.json'));
  await (await createMarket({ cacheFile, fetchImpl: net.fetchImpl })).annotate([{ product: frDisplay, variants: frDisplay.variants }]);
  const second = fakeNetwork();
  const again = await createMarket({ cacheFile, fetchImpl: second.fetchImpl });
  const alerts = [{ product: frDisplay, variants: frDisplay.variants }];
  await again.annotate(alerts);
  assert.equal(alerts[0].market.cote, 160);
  assert.equal(second.calls.filter((u) => u.includes('price_guide')).length, 0); // cache encore frais
});

test('annotate : sans historique, l’avis reste mais sans tendance', async () => {
  const m = await market(fakeNetwork({ history: false }));
  const alerts = [{ product: frDisplay, variants: frDisplay.variants }];
  await m.annotate(alerts);
  assert.equal(alerts[0].market.trend, null);
  assert.match(alerts[0].market.outlook, /trop court|récent/);
});

test('annotate : réseau coupé, les alertes partent sans marché et sans erreur', async () => {
  const logs = [];
  const m = await market(fakeNetwork({ guide: false }), { log: (x) => logs.push(x) });
  const alerts = [{ product: frDisplay, variants: frDisplay.variants }];
  await assert.doesNotReject(m.annotate(alerts));
  assert.equal(alerts[0].market, undefined);
  assert.ok(logs.some((l) => /indisponible/.test(l)));
});

test('annotate : variantes trop différentes ou en devise étrangère, pas de comparaison', async () => {
  const m = await market(fakeNetwork());
  const mixed = [{ product: frDisplay, variants: [{ price: 5000, currency: 'EUR' }, { price: 40_000, currency: 'EUR' }] }];
  const usd = [{ product: frDisplay, variants: [{ price: 18_990, currency: 'USD' }] }];
  await m.annotate(mixed);
  await m.annotate(usd);
  assert.equal(mixed[0].market, undefined);
  assert.equal(usd[0].market, undefined);
});

test('annotate : une cote trop ancienne n’est pas utilisée', async () => {
  const net = fakeNetwork();
  const dir = await mkdtemp(join(tmpdir(), 'market-'));
  const cacheFile = pathToFileURL(join(dir, 'market.json'));
  await (await createMarket({ cacheFile, fetchImpl: net.fetchImpl, now: () => Date.now() - 5 * DAY })).annotate([{ product: frDisplay, variants: frDisplay.variants }]);
  const offline = fakeNetwork({ guide: false });
  const alerts = [{ product: frDisplay, variants: frDisplay.variants }];
  await (await createMarket({ cacheFile, fetchImpl: offline.fetchImpl })).annotate(alerts);
  assert.equal(alerts[0].market, undefined);
});

// ── Plusieurs sources de prix ──
const source = (id, price, extra = {}) => ({ id, label: id.toUpperCase(), quote: async () => (price == null ? null : { price, ...extra }) });
const frAlert = () => [{ product: frDisplay, variants: frDisplay.variants }];

test('parseWeights : « source=poids », le reste est signalé', () => {
  assert.deepEqual(parseWeights('cardmarket=1, EBAY=2'), { weights: { cardmarket: 1, ebay: 2 }, ignored: [] });
  assert.deepEqual(parseWeights('ebay=2.5').weights, { ebay: 2.5 }); // la virgule sépare les sources : décimales avec un point
  const bad = parseWeights('ebay=0,cardmarket,x=abc,y=-1,z=3');
  assert.deepEqual(bad.weights, { z: 3 });
  assert.equal(bad.ignored.length, 4);
  assert.deepEqual(parseWeights(undefined), { weights: {}, ignored: [] });
});

test('weightedMean', () => {
  assert.equal(weightedMean([100, 160], [1, 1]), 130);
  assert.equal(weightedMean([100, 160], [1, 2]), 140);
  assert.equal(weightedMean([42], [5]), 42);
});

test('plusieurs sources : cote en moyenne pondérée, détail dans le message', async () => {
  const m = await createMarket({ providers: [source('cardmarket', 160), source('ebay', 130)], weights: { ebay: 2 } });
  const alerts = frAlert();
  await m.annotate(alerts);
  const found = alerts[0].market;
  assert.equal(found.cote, 140); // (160×1 + 130×2) / 3 = 140
  assert.deepEqual(found.sources.map((s) => [s.label, s.price, s.weight]), [['CARDMARKET', 160, 1], ['EBAY', 130, 2]]);
  assert.equal(found.low, null);
  const text = formatMarket(found);
  assert.match(text, /Cote combinée : 140,00/);
  assert.match(text, /EBAY 130,00.*×2/);
  assert.deepEqual(m.sources.map((s) => s.weight), [1, 2]);
});

test('plusieurs sources : une source muette ou en panne ne change pas la cote des autres', async () => {
  const logs = [];
  const broken = { id: 'cassee', label: 'Cassée', quote: async () => { throw new Error('boum'); } };
  const m = await createMarket({ providers: [source('cardmarket', 160), source('muette', null), broken], log: (x) => logs.push(x) });
  const alerts = frAlert();
  await m.annotate(alerts);
  assert.equal(alerts[0].market.cote, 160);
  assert.equal(alerts[0].market.sources.length, 1);
  assert.match(formatMarket(alerts[0].market), /Cote CARDMARKET : 160,00/);
  assert.ok(logs.some((l) => /Cassée ignoré \(boum\)/.test(l)));
});

test('plusieurs sources : aucune ne connaît le produit, pas d’avis', async () => {
  const m = await createMarket({ providers: [source('a', null), source('b', null)] });
  const alerts = frAlert();
  await m.annotate(alerts);
  assert.equal(alerts[0].market, undefined);
});

test('plusieurs sources : la tendance se pondère comme la cote', async () => {
  const m = await createMarket({
    providers: [source('a', 150, { trend: { pct: 0.3, days: 30 } }), source('b', 150, { trend: { pct: -0.3, days: 10 } }), source('c', 150)],
    weights: { a: 1, b: 2 },
  });
  const alerts = frAlert();
  await m.annotate(alerts);
  assert.equal(alerts[0].market.trend.pct, -0.1); // (0,3×1 − 0,3×2) / 3
  assert.equal(alerts[0].market.trend.days, 10);  // le recul le plus court
  assert.equal(alerts[0].market.trend.dir, 'down');
});

test('une source seule garde l’offre la plus basse et les versions', async () => {
  const m = await createMarket({ providers: [source('cardmarket', 160, { low: 120, versions: 2, note: 'cote toutes langues' })] });
  const alerts = frAlert();
  await m.annotate(alerts);
  const text = formatMarket(alerts[0].market);
  assert.match(text, /médiane de 2 versions/);
  assert.match(text, /offre la plus basse 120,00/);
  assert.match(text, /cote toutes langues, hors frais d'envoi/);
});
