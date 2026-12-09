// E.Leclerc : page catégorie /cat/cartes-pokemon (robots.txt interdit /recherche et
// /catalogue, pas /cat). La plupart des offres viennent de revendeurs de la marketplace,
// souvent bien au-dessus du prix public : seul « Vendu par E.Leclerc » compte comme en stock.
import { decode, text, cents, single } from '../web.js';

export function parse(html, origin) {
  const products = [];
  for (const m of html.matchAll(/<article\b([^>]*data-product-card[^>]*)>([\s\S]*?)<\/article>/g)) {
    const [, attrs, card] = m;
    const ean = attrs.match(/data-ean="(\d+)"/)?.[1];
    const link = card.match(/<a[^>]*href="(\/fp\/[^"]+)"[^>]*data-product-card-title[^>]*title="([^"]*)"/) ?? card.match(/<a[^>]*href="(\/fp\/[^"]+)"[^>]*title="([^"]*)"/);
    if (!ean || !link) continue;
    const seller = text(card.match(/Vendu par\s*<span[^>]*>([\s\S]*?)<\/span>/)?.[1]);
    products.push(single({
      id: ean,
      title: decode(link[2]).trim(),
      url: new URL(decode(link[1]), origin).href,
      image: decode(card.match(/<img[^>]*src="([^"]+)"/)?.[1]),
      price: cents(card.match(/Prix\s*([\d\s ]+,\d{2})\s*€/)?.[1]),
      available: /^E\.?\s?Leclerc$/i.test(seller),
      lang: 'FR',
      collections: ['pokemon'],
    }));
  }
  return products;
}

export async function read(web, shop) {
  const origin = `https://${shop.domain}`;
  const found = new Map();
  for (const path of shop.pages) {
    for (let n = 1; n <= 10; n++) {
      const items = parse(await web.page(`${origin}${path}${n > 1 ? `?page=${n}` : ''}`), origin).filter((p) => !found.has(p.id));
      for (const p of items) found.set(p.id, p);
      if (!items.length) break;
    }
  }
  return found;
}
