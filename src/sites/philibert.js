// Philibert : la liste /fr/212-pokemon est publique (pagination ?p=N autorisée par
// robots.txt) et triée du plus récent au plus ancien. Le stock, lui, n'est chargé
// que par une adresse protégée (Akamai) : on ne le lit pas. Les produits ont donc
// un stock inconnu (available: null) et le bot n'alerte que sur les nouveaux
// produits référencés (voir detect.js).
import { decode, text, cents, single } from '../web.js';

const LANGS = { français: 'FR', japonais: 'JP', chinois: 'CN', coréen: 'KR', anglais: 'EN' };

export function parse(html, origin) {
  const products = [];
  for (const card of html.split(/<div\s+class="product-card shadow-light[^"]*"/).slice(1)) {
    const id = card.match(/^\s*data-pid="(\d+)"/)?.[1];
    const link = card.match(/class="[^"]*product-card__title[^"]*" href="([^"]+)">([\s\S]*?)<\/a>/);
    if (!id || !link) continue;
    const features = [...card.matchAll(/class="product-card__feature">([^<]+)</g)].map((m) => text(m[1]).toLowerCase());
    products.push(single({
      id,
      title: text(link[2]),
      url: new URL(decode(link[1]), origin).href,
      image: decode(card.match(/<img class="product-card__thumb[^"]*"[^>]*src="([^"]+)"/)?.[1]),
      price: cents(text(card.match(/class="product-card__price [^"]*">([\s\S]*?)<\/p>/)?.[1])),
      available: null,
      lang: features.map((f) => LANGS[f]).find(Boolean),
    }));
  }
  return products;
}

export async function read(web, shop) {
  const origin = `https://${shop.domain}`;
  const found = new Map();
  for (const path of shop.pages) {
    for (let page = 1; page <= (shop.maxPages ?? 2); page++) {
      const items = parse(await web.page(`${origin}${path}${page > 1 ? `?p=${page}` : ''}`), origin);
      const before = found.size;
      for (const p of items) found.set(p.id, p);
      if (found.size === before) break;
    }
  }
  return found;
}
