// Compare le catalogue lu à l'état mémorisé et en déduit les alertes.

export const COOLDOWN_MS = 30 * 60 * 1000;

const isPreorder = (title) => /pr[ée]-?co(mmande)?/i.test(title);

/**
 * @param previous état mémorisé de la boutique (undefined au premier passage)
 * @param products produits déjà filtrés, lus pendant ce passage
 * @param gone     identifiants connus que la boutique ne renvoie plus
 */
export function detect(previous, products, { gone = [], now = Date.now() } = {}) {
  const state = structuredClone(previous ?? { products: {} });
  const alerts = [];

  for (const product of products) {
    const known = state.products[product.id];
    const variants = { ...known?.variants };
    const back = [];
    // Stock inconnu (available: null) : une seule alerte, quand le produit apparaît.
    if (product.variants.every((v) => v.available == null)) {
      state.products[product.id] = { title: product.title, url: product.url, variants: Object.fromEntries(product.variants.map((v) => [v.id, { available: null, price: v.price }])) };
      if (previous && !known) alerts.push({ kind: isPreorder(product.title) ? 'preorder' : 'listed', product, variants: product.variants });
      continue;
    }
    for (const v of product.variants) {
      const before = variants[v.id];
      const restocked = v.available && !before?.available;
      const quiet = before?.alertedAt && now - before.alertedAt < COOLDOWN_MS;
      variants[v.id] = { available: v.available, price: v.price, alertedAt: before?.alertedAt };
      // Premier passage : on mémorise sans rien envoyer.
      if (previous && restocked && !quiet) {
        back.push(v);
        variants[v.id].alertedAt = now;
      }
    }
    state.products[product.id] = { title: product.title, url: product.url, variants };
    if (back.length) {
      const kind = isPreorder(product.title) ? 'preorder' : known ? 'restock' : 'new';
      alerts.push({ kind, product, variants: back });
    }
  }

  for (const id of gone) {
    for (const v of Object.values(state.products[id]?.variants ?? {})) if (v.available != null) v.available = false;
  }
  return { state, alerts };
}
