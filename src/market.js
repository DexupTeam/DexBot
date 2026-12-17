// Compare le prix d'une boutique à la cote du marché, regarde la tendance récente et en tire un avis.
//
// La cote vient d'une ou plusieurs sources de prix (src/providers/) ; plusieurs sources se combinent en
// moyenne pondérée (MARKET_WEIGHTS="cardmarket=1,ebay=2"). Seuls les produits français reconnus
// (extension + type) sont comparés. L'avis suit des règles simples : ni prévision ni conseil financier.
//
// Ajouter une source : un objet { id, label, refresh?(), quote({ set, kind, now }) } qui renvoie
//   { price (€), low?, versions?, trend?: { pct, days }, note? }  ou null s'il ne connaît pas le produit,
// puis le passer dans `providers`. Voir src/providers/cardmarket.js.
import { readFile } from 'node:fs/promises';
import { language } from './filter.js';
import { createCardmarket } from './providers/cardmarket.js';
import { createEbay } from './providers/ebay.js';
import { DAY, TREND, weightedMean } from './pricing.js';

// Seuils de l'avis (écart entre le prix de la boutique et la cote).
export const THRESHOLDS = { under: -0.1, slightlyUnder: -0.03, fair: 0.05, above: 0.2, mismatch: [-0.6, 2.5] };

export { kindOf, setOf } from './recognize.js';
import { kindOf, setOf } from './recognize.js';

// ───────────────────────── Avis ─────────────────────────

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
 * @param cote      cote de référence en euros (déjà combinée si plusieurs sources)
 * @param sources   [{ label, price, weight }] : d'où vient la cote
 * @param trend     { pct, days } ou null
 * @param age       jours depuis la sortie de l'extension (négatif : pas encore sortie), ou null
 */
export function assess({ shopCents, cote, low = null, versions = 1, sources = [], notes = [], trend = null, age = null }) {
  const shop = shopCents / 100;
  if (!(shop > 0) || !(cote > 0)) return null;
  const premium = Math.round((shop / cote - 1) * 10_000) / 10_000; // évite 105/100 − 1 = 0,0500000004
  // Un écart énorme trahit presque toujours un mauvais rapprochement (lot, autre version) : mieux vaut se taire.
  if (premium < THRESHOLDS.mismatch[0] || premium > THRESHOLDS.mismatch[1]) return null;
  const pos = position(premium);
  const dir = trend ? direction(trend.pct) : null;
  return {
    shop, cote, low, versions, sources, notes, premium, position: pos, trend: trend && { ...trend, dir },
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
const coef = (n) => new Intl.NumberFormat('fr-FR', { maximumFractionDigits: 3 }).format(n);

/** Texte du bloc « Marché » d'une alerte Discord. */
export function formatMarket(m) {
  const lines = [];
  if (m.sources.length > 1) {
    const detail = m.sources.map((s) => `${s.label} ${eur(s.price)}${s.scale !== 1 && s.scale != null ? ` (brut ${eur(s.raw)} ×${coef(s.scale)})` : ''}${s.weight !== 1 ? ` ×${coef(s.weight)}` : ''}`).join(' · ');
    lines.push(`**Cote combinée : ${eur(m.cote)}** (${detail})`);
  } else {
    const only = m.sources[0];
    const scaled = only?.scale != null && only.scale !== 1;
    lines.push(`**Cote ${only?.label ?? 'du marché'}${scaled ? ' ajustée' : ''} : ${eur(m.cote)}**${scaled ? ` (${eur(only.raw)} ×${coef(only.scale)})` : ''}${m.versions > 1 ? ` (médiane de ${m.versions} versions)` : ''}${m.low ? ` · offre la plus basse ${eur(m.low)}` : ''}`);
  }
  lines.push(`Boutique **${eur(m.shop)}** → **${pct(m.premium)}**, ${POSITIONS[m.position]}`);
  if (m.trend) lines.push(`Tendance : ${ARROWS[m.trend.dir]} ${pct(m.trend.pct)} sur ${m.trend.days} j`);
  lines.push(`Avis : ${m.advice}`, `Pronostic : ${m.outlook}`);
  lines.push(`*${[...m.notes, "hors frais d'envoi"].join(', ')}. Indicatif : ni prévision ni conseil financier.*`);
  return lines.join('\n');
}

// ───────────────────────── Assemblage des sources ─────────────────────────

const readJson = async (url) => JSON.parse(await readFile(url, 'utf8'));
const withTimeout = (promise, ms) => Promise.race([promise, new Promise((_, reject) => setTimeout(() => reject(new Error('délai dépassé')), ms).unref())]);

/**
 * @param providers  sources de prix ; par défaut Cardmarket (il faut alors `cacheFile`)
 * @param ebay       { clientId, clientSecret, marketplace? } : ajoute la source eBay (annonces en cours) aux sources par défaut
 * @param weights    { cardmarket: 1, ebay: 2 } : poids des sources (1 si absent)
 * @param scales     { cardmarket: 0.92 } : coefficient appliqué au prix d'une source (calibrage, 1 si absent)
 * @param cacheFile  URL du cache des cotes Cardmarket (écrit dans data/)
 * @param supabase   { url, key } de l'historique des prix, facultatif
 */
export async function createMarket({ providers, ebay, weights = {}, scales = {}, cacheFile, supabase, fetchImpl = fetch, now = () => Date.now(), log = () => {}, dataDir = new URL('./market-data/', import.meta.url) } = {}) {
  const sets = await readJson(new URL('sets.json', dataDir));
  const sources = providers ?? [
    createCardmarket({ cacheFile, supabase, map: await readJson(new URL('map.json', dataDir)), fetchImpl, now, log }),
    ...(ebay?.clientId && ebay?.clientSecret ? [createEbay({ ...ebay, sets, fetchImpl, now, log })] : []),
  ];
  const weightOf = (p) => weights[p.id] ?? 1;

  const refresh = () => Promise.allSettled(sources.map((p) => p.refresh?.()));

  /** Extension et type de produit d'un titre de boutique, ou null. */
  function identify(title) {
    const kind = kindOf(title);
    const set = kind && setOf(title, sets);
    return set ? { set, kind } : null;
  }

  /** Prix de chaque source pour ce produit, après coefficient de calibrage. Une source en panne est ignorée. */
  async function gather(found, t) {
    await refresh();
    return (await Promise.all(sources.map(async (p) => {
      try {
        const q = await p.quote({ ...found, now: t });
        if (!(q?.price > 0)) return null;
        const scale = scales[p.id] ?? 1;
        return { provider: p, ...q, raw: q.price, scale, price: Math.round(q.price * scale * 100) / 100 };
      } catch (e) {
        log(`Marché : ${p.label} ignoré (${e.message})`); // une source en panne ne bloque pas les autres
        return null;
      }
    }))).filter(Boolean);
  }

  /** Analyse d'un produit de boutique (prix en centimes d'euro) : objet « marché » ou null. */
  async function analyze(product, variants) {
    if (language(product) !== 'FR') return null;
    const found = identify(product.title);
    if (!found) return null;
    const prices = variants.filter((v) => v.price > 0 && (v.currency ?? 'EUR') === 'EUR').map((v) => v.price);
    if (!prices.length || Math.max(...prices) > Math.min(...prices) * 2) return null; // variantes trop différentes : ambigu
    const t = now();
    const quotes = await gather(found, t);
    if (!quotes.length) return null;
    const w = quotes.map((q) => weightOf(q.provider));
    const withTrend = quotes.map((q, i) => ({ trend: q.trend, w: w[i] })).filter((x) => x.trend);
    const trend = withTrend.length
      ? { pct: Math.round(weightedMean(withTrend.map((x) => x.trend.pct), withTrend.map((x) => x.w)) * 10_000) / 10_000, days: Math.min(...withTrend.map((x) => x.trend.days)) }
      : null;
    const single = quotes.length === 1 ? quotes[0] : null;
    const release = Date.parse(found.set.release);
    const result = assess({
      shopCents: Math.min(...prices),
      cote: Math.round(weightedMean(quotes.map((q) => q.price), w) * 100) / 100,
      low: single?.low ?? null,
      versions: single?.versions ?? 1,
      sources: quotes.map((q, i) => ({ label: q.provider.label, price: q.price, raw: q.raw, scale: q.scale, weight: w[i] })),
      notes: [...new Set(quotes.map((q) => q.note).filter(Boolean))],
      trend,
      age: Number.isFinite(release) ? Math.floor((t - release) / DAY) : null,
    });
    return result && { ...result, set: found.set.fr ?? found.set.en, kind: found.kind };
  }

  return {
    identify,
    refresh,
    analyze,
    sources: sources.map((p) => ({ id: p.id, label: p.label, weight: weightOf(p), scale: scales[p.id] ?? 1 })),
    /** Cote du marché d'un titre de produit, sans prix de boutique (sert au calibrage) : { set, kind, quotes } ou null. */
    async quote(title) {
      const found = identify(title);
      const quotes = found ? await gather(found, now()) : [];
      return quotes.length ? { ...found, quotes } : null;
    },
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
