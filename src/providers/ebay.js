// Source de prix : annonces eBay en cours, lues avec l'API Browse officielle (compte développeur eBay).
//
// Ce sont des prix DEMANDÉS, pas des prix de vente : ils sont presque toujours au-dessus de ce qui se paie.
// La source ne doit donc servir qu'après un calibrage (scripts/calibrate.mjs … ebay, puis MARKET_SCALE=ebay=0.xx).
//
// Chaque annonce est reconnue avec les mêmes règles que les titres de boutique : seules celles du bon
// produit (même extension, même type), en français, à l'unité et en euros comptent. Le prix retenu est la
// médiane des annonces restantes (au moins MIN_LISTINGS).
import { median } from '../pricing.js';
import { language } from '../filter.js';
import { kindOf, setOf } from '../recognize.js';

const TOKEN_URL = 'https://api.ebay.com/identity/v1/oauth2/token';
const SEARCH_URL = 'https://api.ebay.com/buy/browse/v1/item_summary/search';
const SCOPE = 'https://api.ebay.com/oauth/api_scope';
const UA = 'PokeShopBot/0.1 (price reference)';

export const MIN_LISTINGS = 3;
const MAX_AGE = 6 * 60 * 60 * 1000;   // les annonces bougent peu : une lecture par produit et par 6 h
const MISS_AGE = 60 * 60 * 1000;      // produit sans assez d'annonces : on réessaie dans l'heure
const BLOCKED = 15 * 60 * 1000;       // eBay limite ou plante : pause avant de réessayer
const MIN_FEEDBACK = { percent: 95, score: 5 };
// Bornes de prix envoyées à eBay, très larges : elles écartent seulement les accessoires et les lots géants.
const PRICE_RANGE = { booster: [1, 80], bundle: [10, 400], etb: [20, 1500], display: [50, 4000] };
const WORDS = { booster: 'booster', display: 'display', etb: 'ETB', bundle: 'bundle' };

const money = (n) => Math.round(n * 100) / 100;

/** Mots-clés de la recherche : « pokemon display Chaos Ascendant ». */
export function queryFor({ set, kind }) {
  return `pokemon ${WORDS[kind]} ${set.fr ?? set.en}`.normalize('NFD').replace(/\p{Diacritic}/gu, '');
}

export function filterFor({ kind }) {
  const [min, max] = PRICE_RANGE[kind];
  return `buyingOptions:{FIXED_PRICE},conditions:{NEW},priceCurrency:EUR,price:[${min}..${max}]`;
}

/**
 * @param sets  extensions connues (src/market-data/sets.json), pour reconnaître le produit de chaque annonce
 */
export function createEbay({ clientId, clientSecret, marketplace = 'EBAY_FR', sets, fetchImpl = fetch, now = () => Date.now(), log = () => {} }) {
  let token = null;       // { value, until }
  let blockedUntil = 0;
  const memo = new Map(); // « extension:type » → { at, result }

  async function accessToken(force = false) {
    if (!force && token && now() < token.until) return token.value;
    const res = await fetchImpl(TOKEN_URL, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        Authorization: `Basic ${Buffer.from(`${clientId}:${clientSecret}`).toString('base64')}`,
        'User-Agent': UA,
      },
      body: `grant_type=client_credentials&scope=${encodeURIComponent(SCOPE)}`,
      signal: AbortSignal.timeout(15_000),
    });
    // Le message ne contient jamais les clés : seulement le code HTTP.
    if (!res.ok) throw new Error(`jeton refusé (HTTP ${res.status})`);
    const body = await res.json();
    if (!body.access_token) throw new Error('jeton absent de la réponse');
    token = { value: body.access_token, until: now() + Math.max((Number(body.expires_in) || 3600) - 120, 60) * 1000 };
    return token.value;
  }

  async function fetchListings(target) {
    const url = `${SEARCH_URL}?q=${encodeURIComponent(queryFor(target))}&limit=50&filter=${encodeURIComponent(filterFor(target))}`;
    for (let attempt = 0; attempt < 2; attempt++) {
      const res = await fetchImpl(url, {
        headers: { Authorization: `Bearer ${await accessToken(attempt > 0)}`, 'X-EBAY-C-MARKETPLACE-ID': marketplace, 'User-Agent': UA },
        signal: AbortSignal.timeout(15_000),
      });
      if (res.status === 401 && attempt === 0) continue; // jeton expiré avant l'heure : on en demande un neuf
      if (res.status === 429 || res.status >= 500) {
        blockedUntil = now() + BLOCKED;
        throw new Error(`eBay indisponible (HTTP ${res.status}), pause de ${BLOCKED / 60_000} min`);
      }
      if (!res.ok) throw new Error(`recherche refusée (HTTP ${res.status})`);
      return (await res.json()).itemSummaries ?? [];
    }
    throw new Error('jeton refusé');
  }

  /** Raison pour laquelle une annonce est écartée, ou null si elle compte. */
  function reject(item, { set, kind }) {
    const title = item.title ?? '';
    if (kindOf(title) !== kind) return 'autre type de produit ou lot';
    if (setOf(title, sets)?.id !== set.id) return 'autre extension';
    if (!['FR', '?'].includes(language({ title, tags: [], collections: [] }))) return 'autre langue';
    if (item.price?.currency !== 'EUR' || !(Number(item.price?.value) > 0)) return 'prix illisible ou hors euro';
    const country = item.itemLocation?.country;
    if (country && country !== 'FR') return `vendeur hors de France (${country})`;
    const percent = Number(item.seller?.feedbackPercentage);
    const score = Number(item.seller?.feedbackScore);
    if ((Number.isFinite(percent) && percent < MIN_FEEDBACK.percent) || (Number.isFinite(score) && score < MIN_FEEDBACK.score)) return 'vendeur peu fiable';
    return null;
  }

  /** Annonces lues, triées en retenues / écartées, avec le prix médian (pour le diagnostic et pour quote). */
  async function search(target) {
    const items = await fetchListings(target);
    const verdicts = items.map((item) => ({ title: item.title ?? '', price: Number(item.price?.value), why: reject(item, target) }));
    let kept = verdicts.filter((v) => !v.why);
    if (kept.length >= MIN_LISTINGS) {
      // Écarte les annonces trop loin de la médiane (erreur de prix, pièce incomplète, spéculation).
      const m = median(kept.map((v) => v.price));
      for (const v of kept) if (v.price < m / 2 || v.price > m * 2) v.why = 'prix très éloigné des autres annonces';
      kept = kept.filter((v) => !v.why);
    }
    return { query: queryFor(target), listings: verdicts, price: kept.length >= MIN_LISTINGS ? money(median(kept.map((v) => v.price))) : null, kept };
  }

  return {
    id: 'ebay',
    label: 'eBay',
    search,
    async quote({ set, kind }) {
      if (!PRICE_RANGE[kind] || now() < blockedUntil) return null;
      const key = `${set.id}:${kind}`;
      const hit = memo.get(key);
      if (hit && now() - hit.at < (hit.result ? MAX_AGE : MISS_AGE)) return hit.result;
      const found = await search({ set, kind });
      const result = found.price
        ? { price: found.price, low: money(Math.min(...found.kept.map((v) => v.price))), samples: found.kept.length, note: 'annonces eBay en cours (prix demandés)' }
        : null;
      memo.set(key, { at: now(), result });
      return result;
    },
  };
}
