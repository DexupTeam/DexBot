// Source de prix : Cardmarket (relevé public quotidien), avec l'historique des prix de Dexup pour la tendance.
//
// Une source de prix est un objet { id, label, refresh?(), quote({ set, kind, now }) } où quote() renvoie
//   { price (€), low?, versions?, trend?: { pct, days }, note? }   ou null si elle ne connaît pas ce produit.
// Voir src/market.js pour la façon dont plusieurs sources sont combinées.
import { readFile, writeFile, rename, mkdir } from 'node:fs/promises';
import { DAY, median, trendOf } from '../pricing.js';

const GUIDE_URL = 'https://downloads.s3.cardmarket.com/productCatalog/priceGuide/price_guide_6.json';
const GUIDE_MAX_AGE = 12 * 60 * 60 * 1000; // Cardmarket publie une fois par jour
const GUIDE_USABLE = 3 * DAY;              // au-delà, une cote ancienne trompe plus qu'elle n'aide
const RETRY_AFTER = 60 * 60 * 1000;        // après un échec de téléchargement
const HISTORY_MAX_AGE = 6 * 60 * 60 * 1000;
const UA = 'PokeShopBot/0.1 (price reference)';

// La tendance est la référence ; quand elle s'écarte fortement de la moyenne (une vente isolée), on lui préfère la moyenne.
export function robustPrice({ trend, avg }) {
  if (!(trend > 0)) return avg > 0 ? avg : null;
  if (avg > 0 && (trend > avg * 3 || trend < avg / 3)) return avg;
  return trend;
}

/**
 * @param cacheFile  URL du cache des cotes (écrit dans data/)
 * @param supabase   { url, key } de l'historique des prix, facultatif
 * @param map        { setId: { booster, display, etb, bundle } } → identifiant(s) de produit Cardmarket
 */
export function createCardmarket({ cacheFile, supabase, map, fetchImpl = fetch, now = () => Date.now(), log = () => {} }) {
  const wanted = new Set(Object.values(map).flatMap((k) => Object.values(k).flat()));
  let guide = null;        // { fetchedAt, prices: { idProduct: [cote, offre la plus basse] } }
  let loaded = false;
  let lastTry = 0;
  const memo = new Map();  // idProduct → { at, points }

  async function refresh() {
    if (!loaded) {
      loaded = true;
      try { guide = JSON.parse(await readFile(cacheFile, 'utf8')); } catch { /* pas encore de cache */ }
    }
    const t = now();
    if (guide && t - guide.fetchedAt < GUIDE_MAX_AGE) return;
    if (t - lastTry < RETRY_AFTER) return;
    lastTry = t;
    try {
      const res = await fetchImpl(GUIDE_URL, { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(120_000) });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const { priceGuides } = await res.json();
      const prices = {};
      for (const g of priceGuides) {
        if (!wanted.has(g.idProduct)) continue;
        const cote = robustPrice(g);
        if (cote) prices[g.idProduct] = [Math.round(cote * 100) / 100, g.low ?? null];
      }
      if (Object.keys(prices).length < wanted.size / 2) throw new Error('relevé suspect');
      guide = { fetchedAt: t, prices };
      await mkdir(new URL('.', cacheFile), { recursive: true });
      const tmp = new URL(`${cacheFile.pathname.split('/').pop()}.tmp`, cacheFile);
      await writeFile(tmp, JSON.stringify(guide));
      await rename(tmp, cacheFile);
      log(`Cardmarket : cotes mises à jour (${Object.keys(prices).length} produits)`);
    } catch (e) {
      log(`Cardmarket : relevé indisponible (${e.message})${guide ? ', ancienne cote conservée' : ''}`);
    }
  }

  async function history(id) {
    if (!supabase?.url || !supabase?.key) return [];
    const hit = memo.get(id);
    if (hit && now() - hit.at < HISTORY_MAX_AGE) return hit.points;
    const d = new Date(now());
    const since = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() - 2, 1)).toISOString().slice(0, 10);
    const url = `${supabase.url.replace(/\/$/, '')}/rest/v1/price_months?select=month,days,cents&product=eq.${id}&month=gte.${since}`;
    try {
      const res = await fetchImpl(url, { headers: { apikey: supabase.key, Authorization: `Bearer ${supabase.key}`, 'User-Agent': UA }, signal: AbortSignal.timeout(10_000) });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const points = (await res.json()).flatMap((r) => {
        const [y, mo] = r.month.split('-').map(Number);
        return r.days.map((day, i) => ({ t: Date.UTC(y, mo - 1, day), v: r.cents[i] / 100 }));
      });
      memo.set(id, { at: now(), points });
      return points;
    } catch (e) {
      log(`Cardmarket : historique indisponible (${e.message})`);
      return []; // sans historique, on garde le prix sans tendance
    }
  }

  return {
    id: 'cardmarket',
    label: 'Cardmarket',
    refresh,
    /** true si le produit existe chez Cardmarket (sans aucune requête). */
    knows: ({ set, kind }) => [].concat(map[set.id]?.[kind] ?? []).length > 0,
    async quote({ set, kind, now: t = now() }) {
      if (!guide || t - guide.fetchedAt > GUIDE_USABLE) return null;
      const rows = [].concat(map[set.id]?.[kind] ?? []).map((id) => ({ id, row: guide.prices[id] })).filter((r) => r.row);
      if (!rows.length) return null;
      const trends = (await Promise.all(rows.map(async ({ id, row }) => trendOf(await history(id), row[0], t)))).filter(Boolean);
      return {
        price: median(rows.map((r) => r.row[0])),
        low: rows.length === 1 ? rows[0].row[1] : null,
        versions: rows.length, // plusieurs boîtes dresseur (une par Pokémon) : on retient la médiane
        trend: trends.length ? { pct: median(trends.map((x) => x.pct)), days: Math.min(...trends.map((x) => x.days)) } : null,
        note: 'cote toutes langues',
      };
    },
  };
}
