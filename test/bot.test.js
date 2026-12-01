import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isWanted, language } from '../src/filter.js';
import { detect, COOLDOWN_MS } from '../src/detect.js';
import { embed, mention, post } from '../src/discord.js';

const product = (title, over = {}) => ({ id: title, title, url: 'https://x.test/p', tags: [], collections: ['pokemon Pokémon'], variants: [], ...over });
const withStock = (available, title = 'Display 151 - Japonais') => product(title, { variants: [{ id: 'v1', title: '', price: 12990, currency: 'EUR', available }] });

test('garde le scellé Pokémon FR / JP / CN / KR', () => {
  for (const t of ['[SCELLE] Display EV09 - Aventures Ensemble [FR]', "Coffret Dresseur d'Élite (ETB) Nuit Noire", 'Display Gem Pack Volume 4', 'Pokébox Méga-Zeraora ex', 'Display M6 - Storm Emeralda [JAP]', 'Coffret figurine Dracaufeu 30th Celebration']) {
    assert.ok(isWanted(product(t)), t);
  }
});

test('écarte accessoires, cartes, autres jeux et anglais', () => {
  for (const t of ['Protection acrylique ETB Pokémon 8 mm', 'Sleeves de booster', 'Mewtwo ex Team Rocket 237/193 – PSA 10 (JP)', 'Ronflex AR 181/165 - SV2A', 'Display 18 Boosters Naruto Kayou [CN]', 'Booster One Piece Saikyo Jump', 'Display radiance anglais', 'Lot de 10 AR TG Jap 0 doubles']) {
    assert.ok(!isWanted(product(t)), t);
  }
});

test('un produit sans mention de Pokémon est ignoré', () => {
  assert.ok(!isWanted(product('Display mystère', { collections: [] })));
});

test('boutique sans mention Pokémon : option par boutique, autres jeux exclus', () => {
  const shop = { pokemonByDefault: true };
  assert.ok(isWanted(product('[SCELLE] Display EV09 - Aventures Ensemble [FR]', { collections: [] }), shop));
  assert.ok(!isWanted(product('[SCELLE] Display OP05 [JAP]', { collections: [] }), shop));
  assert.ok(!isWanted(product('[SCELLE] Display Naruto Kayou [CN]', { collections: [] }), shop));
  assert.ok(!isWanted(product('[SCELLE] Display S1V3 - Les Terres d’Encres [FR]', { collections: ['fr-lorcana Lorcana'] }), shop));
  assert.ok(!isWanted(product('[SCELLE] Bundle Costco ETB [US]', { collections: [] }), shop));
});

test('détecte la langue', () => {
  assert.equal(language(product('Display X [FR]')), 'FR');
  assert.equal(language(product('Display SV9 : Japonais')), 'JP');
  assert.equal(language(product('Display CSV10C slim pack')), 'CN');
  assert.equal(language(product('Display X', { collections: ['pokemon-japonais Pokémon Japonais'] })), 'JP');
  assert.equal(language(product('Display X')), '?');
});

test('premier passage silencieux, puis restock, puis anti-répétition', () => {
  const first = detect(undefined, [withStock(false)], { now: 0 });
  assert.equal(first.alerts.length, 0);
  const second = detect(first.state, [withStock(true)], { now: 1000 });
  assert.equal(second.alerts[0].kind, 'restock');
  const off = detect(second.state, [withStock(false)], { now: 2000 });
  assert.equal(detect(off.state, [withStock(true)], { now: 3000 }).alerts.length, 0);
  assert.equal(detect(off.state, [withStock(true)], { now: 1000 + COOLDOWN_MS }).alerts.length, 1);
});

test('nouveauté seulement si disponible ; précommande signalée', () => {
  const base = detect(undefined, [withStock(true)]).state;
  assert.equal(detect(base, [withStock(false, 'Display B')]).alerts.length, 0);
  assert.equal(detect(base, [withStock(true, 'Display C')]).alerts[0].kind, 'new');
  assert.equal(detect(base, [withStock(true, 'Précommande Display D')]).alerts[0].kind, 'preorder');
  assert.equal(detect(base, [withStock(true)]).alerts.length, 0);
});

test('un produit disparu puis revenu redéclenche une alerte', () => {
  const base = detect(undefined, [withStock(true)]).state;
  const gone = detect(base, [], { gone: ['Display 151 - Japonais'] }).state;
  assert.equal(detect(gone, [withStock(true)]).alerts[0].kind, 'restock');
});

test('les titres des boutiques ne peuvent pas mentionner', () => {
  const e = embed('Boutique', { kind: 'new', product: product('@everyone Display'), variants: [] });
  assert.ok(e.title.includes('\\@everyone'));
  assert.deepEqual(mention('none').allowed_mentions, { parse: [] });
  assert.deepEqual(mention('123').allowed_mentions, { users: ['123'] });
});

test("l'erreur Discord ne divulgue pas le webhook", async () => {
  await assert.rejects(post('https://discord.com/api/webhooks/1/secret', {}, async () => ({ ok: false, status: 404 })), (e) => !e.message.includes('secret'));
});
