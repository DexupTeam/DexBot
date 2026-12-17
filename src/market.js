// Compare le prix d'une boutique à la cote Cardmarket, regarde la tendance récente et en tire un avis.
//
// Sources, toutes publiques :
//  - le relevé de prix de Cardmarket (un fichier par jour) : cote « tendance » de chaque produit scellé ;
//  - en option, l'historique des prix tenu par Dexup (Supabase, lecture publique) pour la tendance.
//
// Limites assumées : la cote Cardmarket regroupe toutes les langues d'un même produit ; seuls les
// produits français reconnus (extension + type) sont comparés ; l'avis suit des règles simples, ce n'est
// ni une prévision ni un conseil financier.
import { readFile, writeFile, rename, mkdir } from 'node:fs/promises';
import { language } from './filter.js';

const GUIDE_URL = 'https://downloads.s3.cardmarket.com/productCatalog/priceGuide/price_guide_6.json';
const DAY = 24 * 60 * 60 * 1000;
const GUIDE_MAX_AGE = 12 * 60 * 60 * 1000; // Cardmarket publie une fois par jour
const GUIDE_USABLE = 3 * DAY;              // au-delà, une cote ancienne trompe plus qu'elle n'aide
const RETRY_AFTER = 60 * 60 * 1000;        // après un échec de téléchargement
const HISTORY_MAX_AGE = 6 * 60 * 60 * 1000;
const UA = 'PokeShopBot/0.1 (price reference)';

// Seuils de l'avis (écart entre le prix de la boutique et la cote).
export const THRESHOLDS = { under: -0.1, slightlyUnder: -0.03, fair: 0.05, above: 0.2, mismatch: [-0.6, 2.5] };
// Moins de 5 % d'écart sur ~30 jours reste dans le bruit des cotes (peu de ventes sur le scellé).
export const TREND = { minDays: 7, flat: 0.05 };

const norm = (s) => s.normalize('NFD').replace(/\p{Diacritic}/gu, '').toLowerCase().replace(/&/g, ' and ').replace(/[^a-z0-9.,]+/g, ' ').trim();
// « Chaos Ascendants » (boutique) et « Chaos Ascendant » (catalogue) : on ignore le « s » final de chaque mot.
const stem = (s) => norm(s).split(' ').map((w) => (w.length > 3 ? w.replace(/s$/, '') : w)).join(' ');

// ───────────────────────── Reconnaissance du produit ─────────────────────────

const CODE = /(?:^|\s)(me|ev|eb|sl|xy)-?0*(\d{1,2}(?:[.,]5)?)(?=\s|$)/;

// Formats qui n'ont pas de produit Cardmarket « standard » (ou dont le prix ne se compare pas).
const NOT_STANDARD = /pokemon center|centre pokemon|\bcase\b|\bcarton de\b|\blot de \d|\bx ?\d{2,}\b|\b10 etb\b|\b18 boosters?\b|demi/;
const OTHER_FORMATS = /blister|tri ?pack|duo ?pack|coffret|pokebox|poke box|\btins?\b|minitin|deck|\bupc\b|ultra|premium|calendrier|valise|\bkit\b|\bcollection\b/;

/** Type de produit scellé d'un titre : booster | display | etb | bundle | null. */
export function kindOf(title) {
  const t = norm(title);
  if (NOT_STANDARD.test(t)) return null;
  if (/\betb\b|elite trainer|dresseur d elite/.test(t)) return 'etb';
  if (/\bdisplay\b|booster box|boite de 36/.test(t)) return 'display';
  if (/\bbundle\b/.test(t)) return 'bundle';
  if (OTHER_FORMATS.test(t)) return null;
  return /\bbooster\b/.test(t) ? 'booster' : null;
}

/** Extension d'un titre : d'abord son code (ME04, EV3.5, EB12…), sinon son nom français ou anglais. */
export function setOf(title, sets) {
  const t = norm(title);
  const names = (set) => [set.fr, set.en].filter(Boolean).map(stem).filter((n) => n.length > 3 || n === '151');
  const byName = () => {
    const stemmed = ` ${stem(title)} `;
    const hits = sets
      .flatMap((set) => names(set).map((n) => ({ set, n })))
      .filter(({ n }) => stemmed.includes(` ${n} `))
      .sort((a, b) => b.n.length - a.n.length);
    // Le nom le plus long l'emporte (« Évolutions Prismatiques » avant « Évolutions »).
    return hits.length && hits.filter((h) => h.n.length === hits[0].n.length).every((h) => h.set === hits[0].set) ? hits[0].set : null;
  };
  const m = t.match(CODE);
  if (m) {
    const code = `${m[1].toUpperCase()}${m[2].replace(',', '.')}`;
    const found = sets.filter((s) => s.code === code);
    if (found.length === 1) return found[0];
    if (found.length > 1) {
      const named = byName();
      return found.find((s) => s === named) ?? null; // « EV10.5 » : Flamme Blanche ou Foudre Noire
    }
  }
  return byName();
}

// ───────────────────────── Calculs (purs) ─────────────────────────

// La tendance est la référence ; quand elle s'écarte fortement de la moyenne (une vente isolée), on lui préfère la moyenne.
export function robustPrice({ trend, avg }) {
  if (!(trend > 0)) return avg > 0 ? avg : null;
  if (avg > 0 && (trend > avg * 3 || trend < avg / 3)) return avg;
  return trend;
}

const median = (xs) => {
  const s = [...xs].sort((a, b) => a - b);
  const mid = s.length >> 1;
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
};

/**
 * Évolution de la cote sur ~30 jours. `points` : [{ t, v }] (l'historique ne note que les jours où le prix a
 * bougé : le prix d'un jour est celui du dernier point connu). Renvoie null si l'historique est trop court.
 */
export function trendOf(points, current, now) {
  if (!(current > 0)) return null;
  const sorted = points.filter((p) => p.t <= now && p.v > 0).sort((a, b) => a.t - b.t);
  if (!sorted.length) return null;
  const from = now - 30 * DAY;
  const base = [...sorted].reverse().find((p) => p.t <= from) ?? sorted[0];
  const days = Math.round((now - base.t) / DAY);
  if (days < TREND.minDays) return null;
  return { pct: Math.round((current / base.v - 1) * 10_000) / 10_000, days };
}

const position = (premium) => {
  const T = THRESHOLDS;
  if (premium <= T.under) return 'under';
  if (premium <= T.slightlyUnder) return 'slightly';
  if (premium <= T.fair) return 'fair';
  return premium <= T.above ? 'above' : 'far';
};

const direction = (pct) => (pct >= TREND.flat ? 'up' : pct <= -TREND.flat ? 'down' : 'flat');

function adviceOf(pos, dir) {
  if (pos === 'under' || pos === 'slightly') {
    return dir === 'down' ? '🤔 Sous la cote mais en baisse : la cote peut encore reculer' : '✅ Bon plan : sous la cote';
  }
  if (pos === 'fair') return dir === 'up' ? '👌 Prix correct, marché porteur' : dir === 'down' ? '⏳ Prix correct mais en baisse : tu peux attendre' : '👌 Prix correct';
  if (pos === 'above') return dir === 'down' ? '❌ Plus cher que le marché, et la cote baisse' : '❌ Plus cher que le marché';
  return '❌ Trop cher : bien au-dessus de la cote';
}

function outlookOf(dir, age) {
  const fresh = age != null && age < 60;
  if (age != null && age < 0) return '❔ Pas encore sortie : la cote est spéculative';
  if (dir === 'down') return `↘ Baisse en cours${fresh ? ', fréquent juste après la sortie' : ''} : le prix peut encore reculer`;
  if (dir === 'up') return fresh ? '↗ Hausse sur un set tout neuf : à confirmer, la cote bouge vite' : '↗ Dynamique haussière';
  if (dir === 'flat') return fresh ? '→ Stable, mais set récent : cote encore instable (réimpressions possibles)' : '→ Stable';
  return fresh ? '❔ Historique trop court ; set récent, cote encore instable' : '❔ Historique trop court pour dégager une tendance';
}

/**
 * @param shopCents prix de la boutique, en centimes d'euro
 * @param cote      cote Cardmarket en euros
 * @param trend     résultat de trendOf, ou null
 * @param age       jours depuis la sortie de l'extension (négatif : pas encore sortie), ou null
 */
export function assess({ shopCents, cote, low = null, versions = 1, trend = null, age = null }) {
  const shop = shopCents / 100;
  if (!(shop > 0) || !(cote > 0)) return null;
  const premium = Math.round((shop / cote - 1) * 10_000) / 10_000; // évite 105/100 − 1 = 0,0500000004
  // Un écart énorme trahit presque toujours un mauvais rapprochement (lot, autre version) : mieux vaut se taire.
  if (premium < THRESHOLDS.mismatch[0] || premium > THRESHOLDS.mismatch[1]) return null;
  const pos = position(premium);
  const dir = trend ? direction(trend.pct) : null;
  return {
    shop, cote, low, versions, premium, position: pos, trend: trend && { ...trend, dir },
    advice: adviceOf(pos, dir),
    outlook: outlookOf(dir, age),
  };
}

const eur = (n) => new Intl.NumberFormat('fr-FR', { style: 'currency', currency: 'EUR' }).format(n);
const pct = (n) => new Intl.NumberFormat('fr-FR', { style: 'percent', maximumFractionDigits: 1, signDisplay: 'exceptZero' }).format(n);
const POSITIONS = {
  under: '🟢 bien sous la cote', slightly: '🟢 un peu sous la cote', fair: '🟡 au prix du marché', above: '🟠 au-dessus de la cote', far: '🔴 très au-dessus de la cote',
};
const ARROWS = { up: '↗', down: '↘', flat: '→' };

/** Texte du bloc « Marché » d'une alerte Discord. */
export function formatMarket(m) {
  const lines = [
    `**Cote Cardmarket : ${eur(m.cote)}**${m.versions > 1 ? ` (médiane de ${m.versions} versions)` : ''}${m.low ? ` · offre la plus basse ${eur(m.low)}` : ''}`,
    `Boutique **${eur(m.shop)}** → **${pct(m.premium)}**, ${POSITIONS[m.position]}`,
  ];
  if (m.trend) lines.push(`Tendance : ${ARROWS[m.trend.dir]} ${pct(m.trend.pct)} sur ${m.trend.days} j`);
  lines.push(`Avis : ${m.advice}`, `Pronostic : ${m.outlook}`);
  lines.push('*Cote toutes langues, hors frais d\'envoi. Indicatif : ni prévision ni conseil financier.*');
  return lines.join('\n');
}

// ───────────────────────── Données (réseau et cache) ─────────────────────────

const readJson = async (url) => JSON.parse(await readFile(url, 'utf8'));
const withTimeout = (promise, ms) => Promise.race([promise, new Promise((_, reject) => setTimeout(() => reject(new Error('délai dépassé')), ms).unref())]);

/**
 * @param cacheFile  URL du cache des cotes (écrit dans data/)
 * @param supabase   { url, key } de l'historique des prix, facultatif
 */
export async function createMarket({ cacheFile, supabase, fetchImpl = fetch, now = () => Date.now(), log = () => {}, dataDir = new URL('./market-data/', import.meta.url) } = {}) {
  const sets = await readJson(new URL('sets.json', dataDir));
  const map = await readJson(new URL('map.json', dataDir));
  const wanted = new Set(Object.values(map).flatMap((k) => Object.values(k).flat()));
  let guide = null;        // { fetchedAt, prices: { idProduct: [cote, bas] } }
  let lastTry = 0;
  const memo = new Map();  // idProduct → { at, points }

  async function loadCache() {
    try { guide = await readJson(cacheFile); } catch { /* pas encore de cache */ }
  }
  await loadCache();

  async function refresh() {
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
      log(`Marché : cotes Cardmarket mises à jour (${Object.keys(prices).length} produits)`);
    } catch (e) {
      log(`Marché : relevé Cardmarket indisponible (${e.message})${guide ? ', ancienne cote conservée' : ''}`);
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
      log(`Marché : historique indisponible (${e.message})`);
      return []; // sans historique, on garde le prix et l'avis sans tendance
    }
  }

  /** Produits Cardmarket correspondant à un titre de boutique, ou null. */
  function identify(title) {
    const kind = kindOf(title);
    const set = kind && setOf(title, sets);
    const ids = set && [].concat(map[set.id]?.[kind] ?? []);
    return ids?.length ? { set, kind, ids } : null;
  }

  /** Analyse d'un produit de boutique (prix en centimes d'euro) : objet « marché » ou null. */
  async function analyze(product, variants) {
    if (language(product) !== 'FR') return null;
    const found = identify(product.title);
    if (!found || !guide || now() - guide.fetchedAt > GUIDE_USABLE) return null;
    const prices = variants.filter((v) => v.price > 0 && (v.currency ?? 'EUR') === 'EUR').map((v) => v.price);
    if (!prices.length || Math.max(...prices) > Math.min(...prices) * 2) return null; // variantes trop différentes : ambigu
    const rows = found.ids.map((id) => ({ id, row: guide.prices[id] })).filter((r) => r.row);
    if (!rows.length) return null;
    const t = now();
    const trends = (await Promise.all(rows.map(async ({ id, row }) => trendOf(await history(id), row[0], t)))).filter(Boolean);
    const trend = trends.length ? { pct: median(trends.map((x) => x.pct)), days: Math.min(...trends.map((x) => x.days)) } : null;
    const age = Number.isFinite(Date.parse(found.set.release)) ? Math.floor((t - Date.parse(found.set.release)) / DAY) : null;
    const result = assess({
      shopCents: Math.min(...prices), cote: median(rows.map((r) => r.row[0])), low: rows.length === 1 ? rows[0].row[1] : null, versions: rows.length, trend, age,
    });
    return result && { ...result, set: found.set.fr ?? found.set.en, kind: found.kind };
  }

  return {
    identify,
    refresh,
    analyze,
    /** Ajoute `alert.market` aux alertes reconnues. Ne lève jamais : sans marché, l'alerte part comme avant. */
    async annotate(alerts, { timeoutMs = 25_000 } = {}) {
      try {
        await withTimeout((async () => {
          await refresh();
          for (const alert of alerts) {
            const m = await analyze(alert.product, alert.variants).catch((e) => { log(`Marché : analyse impossible (${e.message})`); return null; });
            if (m) alert.market = m;
          }
        })(), timeoutMs);
      } catch (e) {
        log(`Marché : ignoré (${e.message})`);
      }
    },
    /** Une ligne pour le mode --dry-run. */
    async summary(product) {
      await refresh();
      const found = identify(product.title);
      if (!found) return language(product) === 'FR' ? 'marché : produit non reconnu' : '';
      const m = await analyze(product, product.variants.filter((v) => v.available !== false));
      return m ? `marché : ${found.set.fr ?? found.set.en} ${found.kind}, cote ${eur(m.cote)}, boutique ${eur(m.shop)} (${pct(m.premium)}) ${m.advice}` : 'marché : pas de comparaison';
    },
  };
}
