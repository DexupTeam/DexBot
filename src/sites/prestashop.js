// Boutiques PrestaShop (Blazing Tail) : pages catégorie, `?page=N`.
// robots.txt interdit la recherche (?q=, ?search_query=) mais pas les catégories.
import { decode, text, cents, single } from '../web.js';

export function parse(html, origin) {
  const products = [];
  for (const m of html.matchAll(/<article[^>]*class="[^"]*product-miniature[^"]*"[^>]*data-id-product="(\d+)"[^>]*>([\s\S]*?)<\/article>/g)) {
    const [, id, card] = m;
    const href = card.match(/href="([^"]+)"/)?.[1];
    const title = text(card.match(/class="product-miniature__title"[^>]*>([\s\S]*?)<\/p>/)?.[1]) || decode(card.match(/\stitle="([^"]+)"/)?.[1]);
    products.push(single({
      id,
      title,
      url: href && new URL(decode(href), origin).href,
      image: card.match(/data-full-size-image-url="([^"]+)"/)?.[1] ?? card.match(/<img[^>]*src="([^"]+)"/)?.[1],
      price: cents(text(card.match(/class="product-miniature__price"[^>]*>([\s\S]*?)<\/span>/)?.[1])),
      available: !/out_of_stock|Indisponible/.test(card),
    }));
  }
  return products;
}

export async function read(web, shop) {
  const origin = `https://${shop.domain}`;
  const found = new Map();
  // Une page est « /chemin » ou { "path": "/chemin", "lang": "JP" } : les titres des
  // listes sont parfois tronqués avant la langue.
  for (const entry of shop.pages) {
    const { path, lang = shop.lang } = typeof entry === 'string' ? { path: entry } : entry;
    for (let n = 1; n <= 10; n++) {
      const html = await web.page(`${origin}${path}${n > 1 ? `?page=${n}` : ''}`);
      const items = parse(html, origin).filter((p) => !found.has(p.id));
      for (const p of items) found.set(p.id, { ...p, lang });
      if (!items.length || !html.includes(`page=${n + 1}`)) break;
    }
  }
  return found;
}
