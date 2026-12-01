// Point d'entrée.
//   --once       un seul passage puis arrêt
//   --dry-run    lit les boutiques et affiche le résultat, sans Discord ni mémoire
//   --test-ping  envoie un message de test sur Discord
import { readFile, writeFile, rename, mkdir } from 'node:fs/promises';
import { createClient, sleep } from './ucp.js';
import { isWanted, language } from './filter.js';
import { detect } from './detect.js';
import { mention, post, sendAlerts } from './discord.js';

const ROOT = new URL('..', import.meta.url);
const STATE = new URL('data/state.json', ROOT);
const FAILURES_BEFORE_WARNING = 5;

const flags = new Set(process.argv.slice(2));
const dryRun = flags.has('--dry-run');
const webhook = process.env.DISCORD_WEBHOOK_URL;
const target = process.env.DISCORD_MENTION || 'here';
const intervalMs = Math.max(Number(process.env.INTERVAL_MINUTES) || 5, 2) * 60_000;
const profile = process.env.UCP_AGENT_PROFILE || 'https://shopify.dev/ucp/agent-profiles/examples/2026-04-08/valid-with-capabilities.json';

const log = (...args) => console.log(new Date().toISOString(), ...args);

async function loadState() {
  try {
    return JSON.parse(await readFile(STATE, 'utf8'));
  } catch (e) {
    if (e.code === 'ENOENT') return { shops: {} };
    throw e; // un fichier abîmé ne doit pas être écrasé en silence
  }
}

let saving = Promise.resolve();
// Les écritures se suivent : les boutiques sont lues en parallèle.
function saveState(state) {
  saving = saving.catch(() => {}).then(() => writeState(state));
  return saving;
}

async function writeState(state) {
  await mkdir(new URL('data/', ROOT), { recursive: true });
  const tmp = new URL('data/state.json.tmp', ROOT);
  await writeFile(tmp, JSON.stringify(state));
  await rename(tmp, STATE);
}

const failures = new Map();

async function checkShop(client, state, shop) {
  const { name, domain } = shop;
  const previous = state.shops[domain];
  const started = Date.now();
  const before = client.requests(domain);
  const found = await client.search(domain, { queries: shop.queries, full: !previous });
  if (!found.size) throw new Error('catalogue vide');

  // Un produit qui était en stock et n'apparaît plus est revérifié : épuisé, ou
  // simplement oublié par la recherche.
  const missing = Object.entries(previous?.products ?? {})
    .filter(([id, p]) => !found.has(id) && Object.values(p.variants).some((v) => v.available))
    .map(([id]) => id);
  const again = missing.length ? await client.lookup(domain, missing) : new Map();
  const gone = missing.filter((id) => !again.has(id));
  const products = [...found.values(), ...again.values()].filter((p) => isWanted(p, shop));
  const inStock = products.filter((p) => p.variants.some((v) => v.available));

  if (dryRun) {
    log(`${name} : ${found.size} produits lus, ${products.length} retenus, ${inStock.length} en stock`);
    for (const p of inStock) console.log(`   [${language(p)}] ${p.title}`);
    return;
  }

  const result = detect(previous, products, { gone });
  // L'état n'est enregistré qu'après l'envoi : un échec Discord sera retenté.
  if (result.alerts.length) await sendAlerts(webhook, target, name, result.alerts);
  state.shops[domain] = result.state;
  await saveState(state);
  log(`${name} : ${products.length} suivis, ${inStock.length} en stock, ${result.alerts.length} alerte(s)${previous ? '' : ' (premier passage, mémorisation)'}, ${client.requests(domain) - before} requêtes en ${Math.round((Date.now() - started) / 1000)} s`);
}

// Renvoie false si la boutique a échoué.
async function attempt(client, state, shop) {
  try {
    await checkShop(client, state, shop);
    failures.delete(shop.domain);
    return true;
  } catch (e) {
    const count = (failures.get(shop.domain) ?? 0) + 1;
    failures.set(shop.domain, count);
    log(`${shop.name} : échec ${count} (${e.message})`);
    if (count === FAILURES_BEFORE_WARNING && !dryRun) {
      await post(webhook, { ...mention('none'), content: `⚠️ **${shop.name}** ne répond plus depuis ${count} passages.` }).catch((err) => log(err.message));
    }
    return false;
  }
}

// Chaque boutique a sa propre boucle : une boutique lente ne retarde pas les autres.
async function watch(client, state, shop) {
  for (;;) {
    const started = Date.now();
    await attempt(client, state, shop);
    await sleep(Math.max(intervalMs - (Date.now() - started), 60_000));
  }
}

async function main() {
  if (!dryRun && !webhook?.startsWith('https://discord.com/api/webhooks/')) {
    throw new Error('DISCORD_WEBHOOK_URL manquant ou invalide (voir .env.example)');
  }
  if (flags.has('--test-ping')) {
    const base = mention(target);
    await post(webhook, { ...base, content: `${base.content} ✅ PokeShopBot est bien relié à ce salon (message de test).`.trim() });
    log('Message de test envoyé');
    return;
  }
  const shops = JSON.parse(await readFile(new URL('shops.json', ROOT), 'utf8'));
  const client = createClient({ profile });
  const state = await loadState();
  if (flags.has('--once') || dryRun) {
    const results = await Promise.all(shops.map((shop) => attempt(client, state, shop)));
    if (results.includes(false)) process.exitCode = 1;
    return;
  }
  await Promise.all(shops.map((shop) => watch(client, state, shop)));
}

main().catch((e) => {
  console.error(e.message);
  process.exit(1);
});
