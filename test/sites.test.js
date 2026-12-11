import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as prestashop from '../src/sites/prestashop.js';
import * as pokemartin from '../src/sites/pokemartin.js';
import * as leclerc from '../src/sites/leclerc.js';
import { parseProduct, slugTitle } from '../src/sites/joueclub.js';
import { mention } from '../src/discord.js';
import { language, isWanted } from '../src/filter.js';
import { cents } from '../src/web.js';

test('prix en centimes', () => {
  assert.equal(cents(' 249,99 € '), 24999);
  assert.equal(cents('Dès 69,99&nbsp;€'.replace('&nbsp;', ' ')), 6999);
  assert.equal(cents(''), undefined);
});

test('PrestaShop : nom, prix, stock', () => {
  const card = (id, stock) => `<article class="product-miniature js-product-miniature" data-id-product="${id}" data-id-product-attribute="1"><a href="https://shop.test/${id}-display.html"></a><img src="https://shop.test/${id}.jpg" data-full-size-image-url="https://shop.test/${id}-big.jpg"><p class="product-miniature__title">Pokémon – Display – EV09 – en français</p><span class="product-miniature__price" aria-label="Prix"> 249,99 € </span>${stock ? '' : '<span class="badge out_of_stock">Indisponible</span>'}</article>`;
  const [a, b] = prestashop.parse(card(1, true) + card(2, false), 'https://shop.test');
  assert.equal(a.title, 'Pokémon – Display – EV09 – en français');
  assert.equal(a.url, 'https://shop.test/1-display.html');
  assert.equal(a.image, 'https://shop.test/1-big.jpg');
  assert.deepEqual([a.variants[0].price, a.variants[0].available, b.variants[0].available], [24999, true, false]);
});

test('PokeMartin : « Choisir » en vente, « Me prévenir » et « M’alerter » non', () => {
  const card = (cls, cta, price) => `<a href="/produit/c1-${cta.length}/" class="${cls}"><img src="https://img.test/a.jpg"><div class="prod-name">Display Pokémon chinois CSV10C</div><div class="prod-price"><span class="prod-price-val">${price}</span><span class="prod-cta">${cta}</span></div></a>`;
  const items = pokemartin.parse(card('prod-card', 'Choisir', 'Dès 69,99&nbsp;€') + card('prod-card is-out', 'Me prévenir', '59,99 €') + card('prod-card', 'M’alerter', ''), 'https://pm.test');
  assert.deepEqual(items.map((p) => p.variants[0].available), [true, false, false]);
  assert.equal(items[0].variants[0].price, 6999);
  assert.equal(language(items[0]), 'CN');
});

test('Leclerc : seul « Vendu par E.Leclerc » est en stock', () => {
  const card = (ean, seller) => `<article data-offer-id="o-${ean}" data-ean="${ean}" data-product-card class="x"><img src="https://media.test/${ean}"><h3><a tabindex="0" href="/fp/pokemon-me06-${ean}" class="t" data-product-card-title title="Pokémon ME06 : pack 3 boosters">x</a></h3><span>Prix 19,99€ </span><p>Vendu par <span class="s">${seller}</span></p></article>`;
  const [own, market] = leclerc.parse(card('0196214144071', 'E.Leclerc') + card('0196214143913', 'TCG-DISTRI'), 'https://www.e.leclerc');
  assert.equal(own.url, 'https://www.e.leclerc/fp/pokemon-me06-0196214144071');
  assert.deepEqual([own.variants[0].available, own.variants[0].price, market.variants[0].available], [true, 1999, false]);
  assert.ok(isWanted(own, {}));
  assert.equal(language(own), 'FR');
});

test('JouéClub : fiche schema.org et tri par adresse', () => {
  const ld = (availability) => `<script type="application/ld+json">{"@context":"https://schema.org","@type":"Product","name":"POKEMON - MINI TIN","sku":"0820650550874","image":["https://img.test/t.jpg"],"offers":{"@type":"Offer","price":9.99,"availability":"https:\\/\\/schema.org\\/${availability}"}}</script>`;
  const url = 'https://www.joueclub.fr/pokemon/pokemon-mini-tin-0820650550874.html';
  assert.equal(parseProduct(ld('InStock'), url).variants[0].available, true);
  assert.equal(parseProduct(ld('OutOfStock'), url).variants[0].available, false);
  assert.equal(parseProduct(ld('InStock'), url).variants[0].price, 999);
  assert.equal(slugTitle(url), 'pokemon mini tin');
  assert.ok(!isWanted({ title: 'cahier range cartes pokemon ev10', tags: [], collections: ['pokemon'] }));
});

test('mention d’un rôle', () => {
  assert.deepEqual(mention('role:1580213650290122752'), { content: '<@&1580213650290122752>', allowed_mentions: { roles: ['1580213650290122752'] } });
  assert.equal(mention('123').content, '<@123>');
});

test('Philibert : nom, prix, langue, stock inconnu ; une seule alerte à l’apparition', async () => {
  const { parse } = await import('../src/sites/philibert.js');
  const { detect } = await import('../src/detect.js');
  const card = (pid, lang) => `<div class="col-6"><div class="product-card shadow-light rounded-lg product-card--full" data-pid="${pid}" data-x="1"><div class="product-card__thumbs"><img class="product-card__thumb img-fluid" width="500" src="https://cdn.test/${pid}.jpg"></div><p class="product-card__features"><span class="product-card__feature">${lang}</span></p><a class="h6 mb-0 product-card__title stretched-link d-block" href="/fr/pokemon/${pid}-display.html">Pokemon - Ninja Spinner - 30 Boosters Display</a><p class="product-card__price text-large font-weight-semibold color-text">114,95€</p></div></div>`;
  const [a, b] = parse(card(1, 'Japonais') + card(2, 'Français'), 'https://www.philibertnet.com');
  assert.equal(a.url, 'https://www.philibertnet.com/fr/pokemon/1-display.html');
  assert.equal(a.image, 'https://cdn.test/1.jpg');
  assert.deepEqual([a.variants[0].price, a.variants[0].available, language(a), language(b)], [11495, null, 'JP', 'FR']);
  const first = detect(undefined, [a]);
  assert.equal(first.alerts.length, 0);
  const second = detect(first.state, [a, b], { gone: [] });
  assert.deepEqual(second.alerts.map((x) => [x.kind, x.product.id]), [['listed', '2']]);
  const third = detect(second.state, [b], { gone: ['1'] });
  assert.equal(third.alerts.length, 0);
  assert.equal(detect(third.state, [a, b]).alerts.length, 0);
});
