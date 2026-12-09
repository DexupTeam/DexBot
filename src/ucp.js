// Lecture du catalogue par l'interface que Shopify ouvre aux agents (UCP / MCP).
// On n'utilise que les outils de lecture : search_catalog et lookup_catalog.

export const USER_AGENT = 'PokeShopBot/0.1 (restock monitor)';

const QUERIES = ['pokemon', 'display', 'booster', 'coffret', 'etb elite trainer box', 'bundle tripack blister', 'pokebox tin', 'japonais', 'chinois', 'coréen', 'précommande'];

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export function createClient({ profile, delayMs = 3000, fetchImpl = fetch }) {
  const endpoints = new Map();
  const counts = new Map();

  // Réessaie après un 429 en respectant Retry-After.
  async function request(url, init = {}) {
    for (let attempt = 0; ; attempt++) {
      const res = await fetchImpl(url, {
        ...init,
        headers: { 'User-Agent': USER_AGENT, ...init.headers },
        signal: AbortSignal.timeout(30_000),
      });
      if (res.status === 429 && attempt < 2) {
        const wait = Number(res.headers.get('retry-after')) || 60;
        console.log(`${new URL(url).host} : limite atteinte, pause de ${Math.min(wait, 300)} s`);
        await sleep(Math.min(wait, 300) * 1000);
        continue;
      }
      if (!res.ok) throw new Error(`HTTP ${res.status} sur ${new URL(url).host}`);
      return res.json();
    }
  }

  async function endpoint(domain) {
    if (!endpoints.has(domain)) {
      const doc = await request(`https://${domain}/.well-known/ucp`);
      const url = doc?.ucp?.services?.['dev.ucp.shopping']?.find((s) => s.transport === 'mcp')?.endpoint;
      if (!url?.startsWith('https://')) throw new Error(`${domain} n'annonce pas d'interface catalogue`);
      endpoints.set(domain, url);
    }
    return endpoints.get(domain);
  }

  async function call(domain, name, catalog) {
    counts.set(domain, (counts.get(domain) ?? 0) + 1);
    const body = await request(await endpoint(domain), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
      body: JSON.stringify({
        jsonrpc: '2.0', id: 1, method: 'tools/call',
        params: { name, arguments: { meta: { 'ucp-agent': { profile } }, catalog: { context: { address_country: 'FR', currency: 'EUR', language: 'fr' }, ...catalog } } },
      }),
    });
    await sleep(delayMs);
    if (body.error || body.result?.isError) {
      throw new Error(`${name} refusé par ${domain} : ${body.error?.message ?? body.result.content?.[0]?.text?.slice(0, 200)}`);
    }
    const data = body.result.structuredContent ?? JSON.parse(body.result.content[0].text);
    if (!Array.isArray(data.products)) throw new Error(`Réponse inattendue de ${domain}`);
    return data;
  }

  // La recherche est triée par pertinence : on croise plusieurs requêtes. Par défaut
  // elle ne renvoie que les produits en stock, ce qui suffit à voir les restocks.
  // `full` ajoute les épuisés (premier passage, pour les mémoriser).
  async function search(domain, { queries = QUERIES, full = false, pageSize = 250 } = {}) {
    const found = new Map();
    for (const query of queries) {
      for (const filters of full ? [undefined, { available: false }] : [undefined]) {
        let cursor;
        for (let page = 0; page < 10; page++) {
          const data = await call(domain, 'search_catalog', {
            query, ...(filters && { filters }), pagination: { limit: pageSize, ...(cursor && { cursor }) },
          });
          for (const raw of data.products) merge(found, normalize(raw));
          cursor = data.pagination?.cursor;
          if (!data.pagination?.has_next_page || !cursor) break;
        }
      }
    }
    return found;
  }

  async function lookup(domain, ids) {
    const found = new Map();
    for (let i = 0; i < ids.length; i += 10) {
      const data = await call(domain, 'lookup_catalog', { ids: ids.slice(i, i + 10), filters: { available: false } });
      for (const raw of data.products) merge(found, normalize(raw));
    }
    return found;
  }

  const requests = (domain) => counts.get(domain) ?? 0;

  return { search, lookup, requests };
}

export function normalize(raw) {
  return {
    id: raw.id,
    title: raw.title ?? '',
    url: raw.url,
    image: raw.media?.find((m) => m.type === 'image')?.url,
    tags: raw.tags ?? [],
    collections: (raw.collections ?? []).map((c) => `${c.handle} ${c.title}`),
    variants: (raw.variants ?? []).map((v) => ({
      id: v.id,
      title: v.title === 'Default Title' ? '' : (v.title ?? ''),
      price: v.price?.amount,
      currency: v.price?.currency,
      available: v.availability?.available === true,
    })),
  };
}

function merge(map, product) {
  const known = map.get(product.id);
  if (!known) return map.set(product.id, product);
  const variants = new Map([...known.variants, ...product.variants].map((v) => [v.id, v]));
  map.set(product.id, { ...known, ...product, variants: [...variants.values()] });
}
