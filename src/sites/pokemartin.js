// PokeMartin (scellé chinois) : pages /catalogue/<rayon>/, robots.txt sans restriction.
// « Choisir » = en vente ; « Me prévenir » (is-out) ou « M’alerter » (pas encore sorti) = indisponible.
import { decode, text, cents, single } from '../web.js';

export function parse(html, origin) {
  const products = [];
  for (const m of html.matchAll(/<a href="(\/produit\/[^"]+)" class="(prod-card[^"]*)">([\s\S]*?)<\/a>/g)) {
    const [, href, cls, card] = m;
    const cta = text(card.match(/class="prod-cta">([\s\S]*?)<\/span>/)?.[1]);
    products.push(single({
      id: href,
      title: text(card.match(/class="prod-name">([\s\S]*?)<\/div>/)?.[1]),
      url: new URL(href, origin).href,
      image: decode(card.match(/<img[^>]*src="([^"]+)"/)?.[1]),
      price: cents(text(card.match(/class="prod-price-val">([\s\S]*?)<\/span>/)?.[1])),
      available: !/\bis-out\b/.test(cls) && /choisir|ajouter|commander/i.test(cta),
      lang: 'CN',
    }));
  }
  return products;
}

export async function read(web, shop) {
  const origin = `https://${shop.domain}`;
  const found = new Map();
  for (const path of shop.pages) {
    for (const p of parse(await web.page(`${origin}${path}`), origin)) found.set(p.id, p);
  }
  return found;
}
