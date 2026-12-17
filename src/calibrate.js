// Calibrage d'une source de prix sur des ventes réelles (par exemple des ventes réussies sur eBay) :
// on mesure le rapport prix de vente / cote, et on en tire un coefficient (MARKET_SCALE).
import { DAY, median } from './pricing.js';

export const MIN_SALES = 5;     // en dessous, la mesure ne vaut rien
export const MAX_SPREAD = 0.2;  // écart interquartile / médiane au-delà duquel un seul coefficient trompe
export const MIN_EFFECT = 0.03; // sous 3 %, ajuster n'apporterait rien
export const MAX_AGE_DAYS = 60; // une vente trop ancienne ne se compare pas à la cote d'aujourd'hui

const toDate = (text) => {
  const t = text.trim();
  const iso = t.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  const fr = t.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
  const d = iso ? Date.UTC(+iso[1], +iso[2] - 1, +iso[3]) : fr ? Date.UTC(+fr[3], +fr[2] - 1, +fr[1]) : NaN;
  return Number.isFinite(d) ? d : null;
};

/**
 * Lit un CSV de ventes : colonnes `titre` et `prix` (en €, hors frais d'envoi), `date` facultative
 * (AAAA-MM-JJ ou JJ/MM/AAAA). Séparateur « ; » (décimales avec virgule) ou « , » (décimales avec point).
 */
export function parseSales(text, { now = Date.now() } = {}) {
  const lines = text.split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !l.startsWith('#'));
  const rows = [];
  const errors = [];
  if (!lines.length) return { rows, errors: ['fichier vide'] };
  const sep = lines[0].includes(';') ? ';' : ',';
  const header = lines[0].toLowerCase().split(sep).map((h) => h.trim().replace(/^"|"$/g, ''));
  const col = (...names) => header.findIndex((h) => names.includes(h));
  const [iTitle, iPrice, iDate] = [col('titre', 'produit', 'title'), col('prix', 'price'), col('date')];
  if (iTitle < 0 || iPrice < 0) return { rows, errors: ['en-tête attendu : titre;prix;date (date facultative)'] };
  lines.slice(1).forEach((line, i) => {
    const cells = line.split(sep).map((c) => c.trim().replace(/^"|"$/g, ''));
    const n = i + 2;
    const raw = (cells[iPrice] ?? '').replace(/[€\s]/g, '');
    const price = Number(sep === ';' ? raw.replace(',', '.') : raw);
    if (!cells[iTitle] || !(price > 0)) return errors.push(`ligne ${n} : titre ou prix illisible`);
    const date = iDate >= 0 && cells[iDate] ? toDate(cells[iDate]) : null;
    if (iDate >= 0 && cells[iDate] && date == null) return errors.push(`ligne ${n} : date illisible (« ${cells[iDate]} »)`);
    if (date != null && now - date > MAX_AGE_DAYS * DAY) return errors.push(`ligne ${n} : vente de plus de ${MAX_AGE_DAYS} jours, ignorée`);
    rows.push({ title: cells[iTitle], price, date });
  });
  return { rows, errors };
}

const quantile = (sorted, q) => {
  const pos = (sorted.length - 1) * q;
  const lo = Math.floor(pos);
  return sorted[lo] + (sorted[Math.min(lo + 1, sorted.length - 1)] - sorted[lo]) * (pos - lo);
};
const round = (x, digits) => Math.round(x * 10 ** digits) / 10 ** digits;

/** @param samples [{ kind, ratio }] avec ratio = prix de vente / cote */
export function summarize(samples) {
  const ratios = samples.map((s) => s.ratio).sort((a, b) => a - b);
  const n = ratios.length;
  const byKind = {};
  for (const s of samples) (byKind[s.kind] ??= []).push(s.ratio);
  const kinds = Object.fromEntries(Object.entries(byKind).map(([k, r]) => [k, { n: r.length, median: round(median(r), 3) }]));
  if (!n) return { n, factor: null, byKind: kinds, advice: 'Aucune vente exploitable.' };
  const med = median(ratios);
  const spread = (quantile(ratios, 0.75) - quantile(ratios, 0.25)) / med;
  const result = { n, median: round(med, 3), min: round(ratios[0], 3), max: round(ratios[n - 1], 3), spread: round(spread, 3), byKind: kinds, factor: null };
  const comparable = Object.values(kinds).filter((k) => k.n >= 2).map((k) => k.median);
  const kindsDiffer = comparable.length >= 2 && Math.max(...comparable) / Math.min(...comparable) > 1.1;
  if (n < MIN_SALES) return { ...result, advice: `Trop peu de ventes (${n}) : il en faut ${MIN_SALES} au minimum, idéalement une dizaine sur plusieurs produits.` };
  if (spread > MAX_SPREAD) return { ...result, advice: `Ventes trop dispersées (écart interquartile de ${Math.round(spread * 100)} % de la médiane) : un seul coefficient serait trompeur.` };
  const factor = round(med, 2);
  if (Math.abs(factor - 1) < MIN_EFFECT) return { ...result, factor: 1, advice: 'Les ventes sont proches de la cote : aucun ajustement utile.' };
  return {
    ...result,
    factor,
    advice: `Coefficient proposé : ${factor}.${kindsDiffer ? ' Attention : l\'écart diffère selon le type de produit (voir ci-dessus), un coefficient unique est approximatif.' : ''}`,
  };
}
