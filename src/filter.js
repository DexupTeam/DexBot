// Ne garde que le scellé Pokémon en français, japonais, chinois ou coréen.

const clean = (s) => s.normalize('NFD').replace(/\p{Diacritic}/gu, '').toLowerCase();

const OTHER_GAMES = /one ?piece|\b(op|prb)-?\d{2}\b|naruto|kayou|riftbound|lorcana|yu-?gi-?oh|magic|dragon ?ball|digimon|union arena|weiss|gundam|hololive|star wars|altered|flesh and blood|league of legends/;
const ACCESSORIES = /protection|protege|acryli|\bacry\b|etui|sleeves?\b|top ?loader|classeur|portfolio|binder|valisette|card ?saver|tapis|playmat|deck ?box|presentoir|support|boite vide|\bvide\b|porte[- ]cle|peluche|range[- ]?cartes|cahier/;
const SINGLES = /\b(psa|pca|cgc|bgs|ccc|collect ?aura)\b|\bgradee?s?\b|\d{1,3}\s?\/\s?\d{2,3}|\bcartes? (promo|a l'unite)|\bpromo card\b|\bfoil\b|\blot de \d+ (ar|sr|cartes)|code (en ligne|tcg)/;
const SEALED = /\[scelle\]|\bscelle|\bdisplay|\bbooster|\betb\b|elite trainer|dresseur d.elite|trainer box|\bcoffret|\bbundle|tri-?pack|duo-?pack|\bblister|\btin\b|\btins\b|poke ?box|\bdecks?\b|\bcollection\b|\bbox\b|\bupc\b|\bspc\b|\bpack\b|\bkit\b|valise|\bcalendrier/;

// pokemonByDefault : pour une boutique qui n'écrit pas « Pokémon » sur ses fiches.
export function isSealedPokemon(product, { pokemonByDefault = false } = {}) {
  const title = clean(product.title);
  const context = clean([...product.tags, ...product.collections].join(' | '));
  if (OTHER_GAMES.test(title) || ACCESSORIES.test(title) || SINGLES.test(title) || !SEALED.test(title)) return false;
  // Sans mention de Pokémon exigée, le rangement doit aussi exclure les autres jeux.
  if (pokemonByDefault && OTHER_GAMES.test(context)) return false;
  return pokemonByDefault || /pokemon|poke ?box/.test(title) || /pokemon/.test(context);
}

const LANGUAGES = [
  ['FR', /\[fr\]|\bfrancais(e)?\b|\bvf\b|\(fr\)|\bfr$/],
  ['JP', /\[jap?\]|\[jp\]|\bjaponais(e)?\b|\bjapanese\b|\bjap?\b|\(jp\)/],
  ['CN', /\[cn\]|\[ch\]|\bchinois(e)?\b|\bchinese\b|\(cn\)|\bcsv?\d|\bcbb\d/],
  ['KR', /\[kr\]|\bcoreen(ne)?\b|\bkorean\b|\(kr\)/],
  ['EN', /\[en\]|\[ang?\]|\banglais(e)?\b|\benglish\b|\(en\)|\[us\]/],
];

// Le titre prime ; à défaut, les collections si elles n'indiquent qu'une langue.
export function language(product) {
  const title = clean(product.title);
  const inTitle = LANGUAGES.find(([, re]) => re.test(title));
  if (inTitle) return inTitle[0];
  if (product.lang) return product.lang; // boutique d'une seule langue
  const context = clean([...product.tags, ...product.collections].join(' | '));
  const inContext = LANGUAGES.filter(([, re]) => re.test(context));
  return inContext.length === 1 ? inContext[0][0] : '?';
}

export const isWanted = (product, shop) => isSealedPokemon(product, shop) && language(product) !== 'EN';
