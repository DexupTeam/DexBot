import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createEbay, filterFor, queryFor, MIN_LISTINGS } from '../src/providers/ebay.js';
import { createMarket } from '../src/market.js';

const SETS = JSON.parse(await readFile(new URL('../src/market-data/sets.json', import.meta.url), 'utf8'));
const me4 = SETS.find((s) => s.id === 'me4');
const target = { set: me4, kind: 'display' };

const listing = (title, value, extra = {}) => ({ title, price: { value: String(value), currency: 'EUR' }, itemLocation: { country: 'FR' }, seller: { feedbackPercentage: '99.5', feedbackScore: 400 }, ...extra });
const GOOD = [
  listing('Display Pokémon Chaos Ascendants ME04 Français scellé', 170),
  listing('Display Pokémon ME04 Chaos Ascendants FR neuf', 180),
  listing('Pokémon Display Chaos Ascendant ME04 Booster Box', 190),
  listing('Display Pokémon Chaos Ascendants ME04', 175),
];

function fakeEbay(items, { tokenStatus = 200, searchStatus = 200, expiresIn = 7200 } = {}) {
  const calls = { token: [], search: [] };
  const fetchImpl = async (url, init = {}) => {
    if (String(url).includes('oauth2/token')) {
      calls.token.push({ url: String(url), init });
      return { ok: tokenStatus === 200, status: tokenStatus, json: async () => ({ access_token: `jeton-${calls.token.length}`, expires_in: expiresIn }) };
    }
    calls.search.push({ url: String(url), init });
    const status = typeof searchStatus === 'function' ? searchStatus(calls.search.length) : searchStatus;
    return { ok: status === 200, status, json: async () => ({ itemSummaries: items }) };
  };
  return { fetchImpl, calls };
}
const make = (net, extra = {}) => createEbay({ clientId: 'ID', clientSecret: 'SECRET', sets: SETS, fetchImpl: net.fetchImpl, ...extra });

test('requête : mots-clés sans accents, filtres documentés, jeton Basic', async () => {
  assert.equal(queryFor(target), 'pokemon display Chaos Ascendant');
  assert.match(filterFor(target), /buyingOptions:\{FIXED_PRICE\},conditions:\{NEW\},priceCurrency:EUR,price:\[50\.\.4000\]/);
  const net = fakeEbay(GOOD);
  await make(net).quote(target);
  const { init } = net.calls.token[0];
  assert.equal(init.method, 'POST');
  assert.equal(init.headers.Authorization, `Basic ${Buffer.from('ID:SECRET').toString('base64')}`);
  assert.match(init.body, /grant_type=client_credentials&scope=https%3A%2F%2Fapi\.ebay\.com%2Foauth%2Fapi_scope/);
  const search = net.calls.search[0];
  assert.match(search.url, /^https:\/\/api\.ebay\.com\/buy\/browse\/v1\/item_summary\/search\?q=pokemon%20display%20Chaos%20Ascendant&limit=50&filter=/);
  assert.equal(search.init.headers['X-EBAY-C-MARKETPLACE-ID'], 'EBAY_FR');
  assert.equal(search.init.headers.Authorization, 'Bearer jeton-1');
});

test('quote : médiane des annonces du bon produit', async () => {
  const q = await make(fakeEbay(GOOD)).quote(target);
  assert.equal(q.price, 177.5); // médiane de 170, 175, 180, 190
  assert.equal(q.low, 170);
  assert.equal(q.samples, 4);
  assert.match(q.note, /prix demandés/);
});

test('annonces écartées : autre extension, type, langue, lot, devise, pays, vendeur', async () => {
  const noisy = [
    ...GOOD,
    listing('Display Pokémon Mascarade Crépusculaire EV6 Français', 250),            // autre extension
    listing('ETB Pokémon Chaos Ascendants ME04 Français', 70),                        // autre type
    listing('Display Pokémon Chaos Ascendants ME04 English', 120),                   // autre langue
    listing('Display Pokémon Chaos Ascendants ME04 Japonais', 90),                   // autre langue
    listing('Lot de 3 displays Pokémon Chaos Ascendants ME04', 500),                 // lot
    listing('Display Pokémon Chaos Ascendants ME04 Français', 150, { price: { value: '150', currency: 'GBP' } }),
    listing('Display Pokémon Chaos Ascendants ME04 Français', 140, { itemLocation: { country: 'DE' } }),
    listing('Display Pokémon Chaos Ascendants ME04 Français', 100, { seller: { feedbackPercentage: '80', feedbackScore: 900 } }),
    listing('Display Pokémon Chaos Ascendants ME04 Français', 100, { seller: { feedbackPercentage: '100', feedbackScore: 1 } }),
    listing('Display Pokémon Chaos Ascendants ME04 Français', 9999),                  // très éloigné
  ];
  const r = await make(fakeEbay(noisy)).search(target);
  assert.equal(r.kept.length, 4);
  assert.equal(r.price, 177.5);
  const why = (needle) => r.listings.find((v) => v.title.includes(needle))?.why;
  assert.match(why('Mascarade'), /autre extension/);
  assert.match(why('ETB'), /autre type/);
  assert.match(why('English'), /autre langue/);
  assert.match(why('Japonais'), /autre langue/);
  assert.match(why('Lot de 3'), /lot/);
  assert.equal(r.listings.filter((v) => /hors euro/.test(v.why ?? '')).length, 1);
  assert.equal(r.listings.filter((v) => /hors de France/.test(v.why ?? '')).length, 1);
  assert.equal(r.listings.filter((v) => /peu fiable/.test(v.why ?? '')).length, 2);
  assert.equal(r.listings.filter((v) => /très éloigné/.test(v.why ?? '')).length, 1);
});

test('quote : pas assez d’annonces, pas de prix', async () => {
  assert.ok(MIN_LISTINGS >= 3);
  assert.equal(await make(fakeEbay(GOOD.slice(0, 2))).quote(target), null);
  assert.equal(await make(fakeEbay([])).quote(target), null);
});

test('jeton et résultats sont réutilisés', async () => {
  const net = fakeEbay(GOOD);
  let t = 1_000_000;
  const ebay = make(net, { now: () => t });
  await ebay.quote(target);
  await ebay.quote(target);                    // même produit : résultat gardé en mémoire
  await ebay.quote({ set: me4, kind: 'etb' }); // autre produit : nouvelle recherche, même jeton
  assert.equal(net.calls.token.length, 1);
  assert.equal(net.calls.search.length, 2);
  t += 3 * 60 * 60_000;                        // 3 h : la lecture est encore valable
  await ebay.quote(target);
  assert.equal(net.calls.search.length, 2);
  t += 4 * 60 * 60_000;                        // 7 h en tout : la lecture et le jeton ont expiré
  await ebay.quote(target);
  assert.equal(net.calls.search.length, 3);
  assert.equal(net.calls.token.length, 2);
});

test('jeton refusé par la recherche : un nouveau est demandé une fois', async () => {
  const net = fakeEbay(GOOD, { searchStatus: (n) => (n === 1 ? 401 : 200) });
  const q = await make(net).quote(target);
  assert.equal(q.price, 177.5);
  assert.equal(net.calls.token.length, 2);
  assert.equal(net.calls.search[1].init.headers.Authorization, 'Bearer jeton-2');
});

test('eBay limite ou plante : pause, puis plus aucun appel pendant 15 min', async () => {
  const net = fakeEbay(GOOD, { searchStatus: 429 });
  let t = 1_000_000;
  const ebay = make(net, { now: () => t });
  await assert.rejects(ebay.quote(target), /HTTP 429\), pause de 15 min/);
  assert.equal(await ebay.quote({ set: me4, kind: 'etb' }), null); // pause : on ne réessaie pas
  assert.equal(net.calls.search.length, 1);
  t += 16 * 60_000;
  await assert.rejects(ebay.quote(target), /HTTP 429/);
  assert.equal(net.calls.search.length, 2);
});

test('erreurs : jamais les clés dans le message', async () => {
  const bad = await make(fakeEbay(GOOD, { tokenStatus: 401 })).quote(target).catch((e) => e);
  assert.match(bad.message, /jeton refusé \(HTTP 401\)/);
  assert.doesNotMatch(bad.message, /SECRET|ID:/);
  const refused = await make(fakeEbay(GOOD, { searchStatus: 400 })).quote(target).catch((e) => e);
  assert.match(refused.message, /recherche refusée \(HTTP 400\)/);
});

// ── Avec le reste du marché ──
const cardmarket = { id: 'cardmarket', label: 'Cardmarket', quote: async () => ({ price: 165, low: 120, note: 'cote toutes langues' }) };
const frDisplay = { id: 'p1', title: 'Display - Pokémon - Chaos Ascendants - ME04 - Scellé - Français', tags: [], collections: [], variants: [{ price: 16_000, currency: 'EUR', available: true }] };

test('eBay calibré : prix demandé ajusté, combiné à Cardmarket', async () => {
  const ebay = make(fakeEbay(GOOD));
  const m = await createMarket({ providers: [cardmarket, ebay], scales: { ebay: 0.9 } });
  const alert = { product: frDisplay, variants: frDisplay.variants };
  await m.annotate([alert]);
  const found = alert.market;
  assert.equal(found.sources.find((s) => s.label === 'eBay').raw, 177.5);
  assert.equal(found.sources.find((s) => s.label === 'eBay').price, 159.75); // 177,50 × 0,9
  assert.equal(found.cote, 162.38);                                        // (165 + 159,75) / 2
  assert.deepEqual(found.notes, ['cote toutes langues', 'annonces eBay en cours (prix demandés)']);
});

test('createMarket : la source eBay n’est ajoutée que si les clés sont données', async () => {
  const dir = new URL('file:///tmp/ebay-test-market.json');
  const without = await createMarket({ cacheFile: dir, fetchImpl: async () => { throw new Error('hors ligne'); } });
  assert.deepEqual(without.sources.map((s) => s.id), ['cardmarket']);
  const withKeys = await createMarket({ cacheFile: dir, ebay: { clientId: 'a', clientSecret: 'b' }, fetchImpl: async () => { throw new Error('hors ligne'); } });
  assert.deepEqual(withKeys.sources.map((s) => s.id), ['cardmarket', 'ebay']);
});
