// Reconnaissance d'un produit scellé d'après son titre : type (booster, display, ETB, bundle) et extension.
//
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
