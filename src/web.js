// Lecture de pages publiques pour les boutiques sans interface catalogue.
// Une requête à la fois par site, une pause entre deux, et seulement des adresses
// que le robots.txt du site autorise (voir src/sites/).
import { USER_AGENT, sleep } from './ucp.js';

export function createWeb({ delayMs = 3000, fetchImpl = fetch } = {}) {
  const counts = new Map();

  async function get(url) {
    const host = new URL(url).host;
    for (let attempt = 0; ; attempt++) {
      counts.set(host, (counts.get(host) ?? 0) + 1);
      const res = await fetchImpl(url, {
        headers: { 'User-Agent': USER_AGENT, Accept: 'text/html,application/xml;q=0.9,*/*;q=0.8', 'Accept-Language': 'fr-FR,fr;q=0.9' },
        redirect: 'follow',
        signal: AbortSignal.timeout(30_000),
      });
      if (res.status === 429 && attempt < 2) {
        const wait = Math.min(Number(res.headers.get('retry-after')) || 60, 300);
        console.log(`${host} : limite atteinte, pause de ${wait} s`);
        await sleep(wait * 1000);
        continue;
      }
      const text = await res.text();
      await sleep(delayMs);
      // Une page de vérification anti-robot n'est pas contournée : la boutique est en échec.
      if (res.status === 403 || /human_verification_required|cf-mitigated|captcha-delivery/i.test(text.slice(0, 2000))) {
        throw Object.assign(new Error(`${host} demande une vérification humaine`), { challenge: true });
      }
      return { status: res.status, text };
    }
  }

  // Une page qui doit exister.
  async function page(url) {
    const { status, text } = await get(url);
    if (status >= 400) throw new Error(`HTTP ${status} sur ${new URL(url).host}`);
    return text;
  }

  const requests = (host) => counts.get(host) ?? 0;
  return { get, page, requests };
}

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', rsquo: '’', lsquo: '‘', eacute: 'é', egrave: 'è', ecirc: 'ê', agrave: 'à', ccedil: 'ç' };

export function decode(s = '') {
  return s
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d)))
    .replace(/&([a-z]+);/gi, (m, n) => ENTITIES[n.toLowerCase()] ?? m);
}

// Texte visible d'un fragment HTML.
export const text = (html = '') => decode(html.replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim();

// « 1 249,99 € » → 124999 (centimes)
export function cents(s) {
  const m = String(s ?? '').replace(/\s| /g, '').match(/(\d+(?:[.,]\d{1,2})?)/);
  return m ? Math.round(Number(m[1].replace(',', '.')) * 100) : undefined;
}

// Un produit à une seule variante, au format de ucp.normalize.
export function single({ id, title, url, image, price, available, lang, collections = [] }) {
  return {
    id, title, url, image, lang, tags: [], collections,
    variants: [{ id, title: '', price, currency: 'EUR', available }],
  };
}
