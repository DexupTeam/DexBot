// JouéClub : les listes de produits passent par des adresses que robots.txt interdit
// (ajax.php…). On découvre donc les fiches /pokemon/ par le sitemap (relu une fois par
// jour), puis on lit chaque fiche, qui porte un Product schema.org (prix, disponibilité).
import { decode, single } from '../web.js';
import { isSealedPokemon } from '../filter.js';

const SITEMAP_TTL_MS = 24 * 60 * 60 * 1000;
let cache = { at: 0, urls: [] };

// « .../pokemon/pokemon-mini-tin-0820650550874.html » → « pokemon mini tin »
export const slugTitle = (url) => url.split('/').pop().replace(/-?\d{8,14}\.html$/, '').replace(/-/g, ' ');

export function parseProduct(html, url) {
  for (const m of html.matchAll(/<script[^>]*application\/ld\+json[^>]*>([\s\S]*?)<\/script>/g)) {
    let data;
    try { data = JSON.parse(m[1]); } catch { continue; }
    const product = [data].flat().find((d) => d?.['@type'] === 'Product');
    if (!product) continue;
    const offer = [product.offers].flat()[0] ?? {};
    return single({
      id: String(product.sku ?? url),
      title: decode(product.name ?? ''),
      url,
      image: [product.image].flat()[0],
      price: offer.price == null ? undefined : Math.round(Number(offer.price) * 100),
      available: /InStock|PreOrder|LimitedAvailability/i.test(offer.availability ?? ''),
      lang: 'FR',
      collections: ['pokemon'],
    });
  }
  return undefined;
}

async function productUrls(web, shop) {
  if (Date.now() - cache.at < SITEMAP_TTL_MS && cache.urls.length) return cache.urls;
  const index = await web.page(`https://${shop.domain}/Assets/Rbs/Seo/sitemap-index.xml`);
  const maps = [...index.matchAll(/<loc>([^<]*Rbs_Catalog_Product[^<]*)<\/loc>/g)].map((m) => decode(m[1]));
  const urls = [];
  for (const map of maps) {
    for (const m of (await web.page(map)).matchAll(/<loc>([^<]*\/pokemon\/[^<]*)<\/loc>/g)) urls.push(decode(m[1]));
  }
  // Tri par le nom dans l'adresse : seules les fiches de scellé sont lues ensuite.
  const wanted = [...new Set(urls)].filter((u) => isSealedPokemon({ title: slugTitle(u), tags: [], collections: ['pokemon'] }));
  if (!wanted.length) throw new Error('aucune fiche Pokémon dans le sitemap');
  cache = { at: Date.now(), urls: wanted };
  return wanted;
}

export async function read(web, shop) {
  const found = new Map();
  for (const url of await productUrls(web, shop)) {
    const { status, text } = await web.get(url);
    if (status === 404 || status === 410) continue; // fiche retirée
    if (status >= 400) throw new Error(`HTTP ${status} sur ${shop.domain}`);
    const p = parseProduct(text, url);
    if (p) found.set(p.id, p);
  }
  return found;
}
