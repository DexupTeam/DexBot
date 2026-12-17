// Calculs communs aux sources de prix (voir src/providers/).

export const DAY = 24 * 60 * 60 * 1000;
// Moins de 5 % d'écart sur ~30 jours reste dans le bruit des cotes (peu de ventes sur le scellé).
export const TREND = { minDays: 7, flat: 0.05 };

export const median = (xs) => {
  const s = [...xs].sort((a, b) => a - b);
  const mid = s.length >> 1;
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
};

/** Moyenne pondérée : weights[i] est le poids de values[i]. */
export function weightedMean(values, weights) {
  const total = weights.reduce((a, b) => a + b, 0);
  return values.reduce((sum, v, i) => sum + v * weights[i], 0) / total;
}

/**
 * Poids des sources, depuis « cardmarket=1,ebay=2 » (décimales avec un point). Une source absente pèse 1 ; une entrée illisible,
 * nulle, négative ou hors de [min, max] est ignorée (renvoyée dans `ignored`, pour que l'appelant puisse le dire).
 */
export function parseWeights(text = '', { min = 0, max = Infinity } = {}) {
  const weights = {};
  const ignored = [];
  for (const part of text.split(',').map((p) => p.trim()).filter(Boolean)) {
    const [id, raw] = part.split('=').map((x) => x.trim());
    const w = Number(raw); // la virgule sépare les sources : décimales avec un point
    if (id && Number.isFinite(w) && w > 0 && w >= min && w <= max) weights[id.toLowerCase()] = w;
    else ignored.push(part);
  }
  return { weights, ignored };
}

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
