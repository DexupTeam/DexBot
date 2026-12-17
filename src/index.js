// Point d'entrée.
//   --once       un seul passage puis arrêt
//   --dry-run    lit les boutiques et affiche le résultat, sans Discord ni mémoire
//   --test-ping  envoie un message de test sur Discord
//   --market "titre" prix   affiche la comparaison à la cote Cardmarket, sans Discord
import { readFile, writeFile, rename, mkdir } from 'node:fs/promises';
import { createClient, sleep } from './ucp.js';
import { createWeb } from './web.js';
import * as prestashop from './sites/prestashop.js';
import * as pokemartin from './sites/pokemartin.js';
import * as joueclub from './sites/joueclub.js';
import * as leclerc from './sites/leclerc.js';
import * as philibert from './sites/philibert.js';
import { isWanted, language } from './filter.js';
import { detect } from './detect.js';
import { blockedNotice, nextDelay, recoveredNotice } from './backoff.js';
import { mention, post, sendAlerts } from './discord.js';
import { createMarket, formatMarket } from './market.js';
import { parseWeights } from './pricing.js';

const ROOT = new URL('..', import.meta.url);
const STATE = new URL('data/state.json', ROOT);
const FAILURES_BEFORE_WARNING = 5;

const flags = new Set(process.argv.slice(2));
const dryRun = flags.has('--dry-run');
const webhook = process.env.DISCORD_WEBHOOK_URL;
const target = process.env.DISCORD_MENTION || 'here';
const intervalMs = Math.max(Number(process.env.INTERVAL_MINUTES) || 5, 2) * 60_000;
const profile = process.env.UCP_AGENT_PROFILE || 'https://shopify.dev/ucp/agent-profiles/examples/2026-04-08/valid-with-capabilities.json';

// Boutiques sans interface catalogue Shopify : lecture de leurs pages publiques.
const SITES = { prestashop, pokemartin, joueclub, leclerc, philibert };

const log = (...args) => console.log(new Date().toISOString(), ...args);

// Comparaison avec la cote Cardmarket (MARKET=off pour la couper). L'historique des prix est facultatif.
let market = null;
async function startMarket() {
  if (process.env.MARKET === 'off') return;
  try {
    const { weights, ignored } = parseWeights(process.env.MARKET_WEIGHTS);
    if (ignored.length) log(`MARKET_WEIGHTS : « ${ignored.join(', ')} » ignoré (attendu : source=poids, poids > 0)`);
    // Calibrage : MARKET_SCALE=cardmarket=0.92 (voir scripts/calibrate.mjs). Entre 0,5 et 1,5, sinon on le croit faux.
    const scale = parseWeights(process.env.MARKET_SCALE, { min: 0.5, max: 1.5 });
    if (scale.ignored.length) log(`MARKET_SCALE : « ${scale.ignored.join(', ')} » ignoré (attendu : source=coefficient entre 0.5 et 1.5)`);
    // eBay (annonces en cours, prix demandés) : seulement une fois calibré, sinon il gonflerait la cote.
    let ebay;
    if (process.env.EBAY_CLIENT_ID && process.env.EBAY_CLIENT_SECRET) {
      if (scale.weights.ebay) ebay = { clientId: process.env.EBAY_CLIENT_ID, clientSecret: process.env.EBAY_CLIENT_SECRET, marketplace: process.env.EBAY_MARKETPLACE || 'EBAY_FR' };
      else log('eBay : clés présentes mais source non calibrée, elle n\'est pas utilisée (voir scripts/calibrate.mjs, puis MARKET_SCALE=ebay=…)');
    }
    market = await createMarket({
      ebay,
      weights,
      scales: scale.weights,
      cacheFile: new URL('data/market.json', ROOT),
      supabase: { url: process.env.SUPABASE_URL, key: process.env.SUPABASE_ANON_KEY },
      log,
    });
  } catch (e) {
    log(`Marché désactivé (${e.message})`);
  }
}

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
const challenged = new Set(); // boutiques qui répondent par une vérification anti-robot
const announced = new Set(); // boutiques dont la panne a été signalée sur Discord

async function checkShop({ client, web }, state, shop) {
  const { name, domain } = shop;
  const previous = state.shops[domain];
  const started = Date.now();
  const site = SITES[shop.type];
  const count = () => (site ? web.requests(domain) : client.requests(domain));
  const before = count();
  let found, again = new Map(), gone;
  if (site) {
    // La lecture couvre toute la liste : un produit disparu n'est plus en vente.
    found = await site.read(web, shop);
    if (!found.size) throw new Error('catalogue vide');
    gone = Object.keys(previous?.products ?? {}).filter((id) => !found.has(id));
  } else {
    found = await client.search(domain, { queries: shop.queries, pageSize: shop.pageSize, full: !previous });
    if (!found.size) throw new Error('catalogue vide');
    // Un produit qui était en stock et n'apparaît plus est revérifié : épuisé, ou
    // simplement oublié par la recherche.
    const missing = Object.entries(previous?.products ?? {})
      .filter(([id, p]) => !found.has(id) && Object.values(p.variants).some((v) => v.available))
      .map(([id]) => id);
    again = missing.length ? await client.lookup(domain, missing) : new Map();
    gone = missing.filter((id) => !again.has(id));
  }
  const products = [...found.values(), ...again.values()].filter((p) => isWanted(p, shop));
  const inStock = products.filter((p) => p.variants.some((v) => v.available));

  if (dryRun) {
    log(`${name} : ${found.size} produits lus, ${products.length} retenus, ${inStock.length} en stock`);
    for (const p of inStock) console.log(`   [${language(p)}] ${p.title}${market ? ` — ${await market.summary(p)}` : ''}`);
    if (!inStock.length) for (const p of products.slice(0, 10)) console.log(`   [${language(p)}] ${p.title} (stock inconnu)`);
    return;
  }

  const result = detect(previous, products, { gone });
  // L'état n'est enregistré qu'après l'envoi : un échec Discord sera retenté.
  if (result.alerts.length) {
    await market?.annotate(result.alerts);
    await sendAlerts(webhook, target, name, result.alerts);
  }
  state.shops[domain] = result.state;
  await saveState(state);
  log(`${name} : ${products.length} suivis, ${inStock.length} en stock, ${result.alerts.length} alerte(s)${previous ? '' : ' (premier passage, mémorisation)'}, ${count() - before} requêtes en ${Math.round((Date.now() - started) / 1000)} s`);
}

const intervalOf = (shop) => (shop.intervalMinutes ? Math.max(shop.intervalMinutes, 2) * 60_000 : intervalMs);

// Message de service sur Discord, sans mention. Renvoie false si l'envoi échoue.
async function notify(content) {
  try {
    await post(webhook, { ...mention('none'), content });
    return true;
  } catch (err) {
    log(err.message);
    return false;
  }
}

// Renvoie false si la boutique a échoué.
async function attempt(clients, state, shop) {
  try {
    await checkShop(clients, state, shop);
  } catch (e) {
    const count = (failures.get(shop.domain) ?? 0) + 1;
    failures.set(shop.domain, count);
    const newlyBlocked = e.challenge && !challenged.has(shop.domain);
    if (e.challenge) challenged.add(shop.domain);
    else challenged.delete(shop.domain);
    log(`${shop.name} : échec ${count} (${e.message})`);
    if (!dryRun) {
      // Un blocage anti-robot est signalé tout de suite, avec sa raison, une seule fois.
      if (newlyBlocked) {
        if (await notify(blockedNotice(shop.name, intervalOf(shop)))) announced.add(shop.domain);
      } else if (count === FAILURES_BEFORE_WARNING && !e.challenge) {
        if (await notify(`⚠️ **${shop.name}** ne répond plus depuis ${count} passages. Dernière erreur : \`${e.message}\``)) announced.add(shop.domain);
      }
    }
    return false;
  }
  const failed = failures.get(shop.domain) ?? 0;
  failures.delete(shop.domain);
  challenged.delete(shop.domain);
  // Le retour à la normale n'est annoncé que si la panne l'a été.
  if (!dryRun && announced.has(shop.domain) && (await notify(recoveredNotice(shop.name, failed)))) announced.delete(shop.domain);
  return true;
}

// Chaque boutique a sa propre boucle : une boutique lente ne retarde pas les autres.
async function watch(clients, state, shop) {
  const every = intervalOf(shop);
  for (;;) {
    const started = Date.now();
    await attempt(clients, state, shop);
    const delay = nextDelay({ every, failures: failures.get(shop.domain), challenged: challenged.has(shop.domain) });
    if (delay > every) log(`${shop.name} : vérification anti-robot, prochain essai dans ${Math.round(delay / 60_000)} min`);
    await sleep(Math.max(delay - (Date.now() - started), 60_000));
  }
}

async function main() {
  if (flags.has('--market')) {
    await startMarket();
    if (!market) throw new Error('marché indisponible');
    const [title, raw] = process.argv.slice(process.argv.indexOf('--market') + 1);
    const euros = Number(String(raw).replace(',', '.'));
    if (!title || !(euros > 0)) throw new Error('Usage : --market "titre du produit" prix-en-euros');
    const product = { title, tags: [], collections: [], variants: [{ price: Math.round(euros * 100), currency: 'EUR', available: true }] };
    console.log(market.identify(title) ? '' : 'Produit non reconnu (extension ou type introuvable).');
    await market.refresh();
    const m = await market.analyze(product, product.variants);
    console.log(m ? formatMarket(m) : 'Pas de comparaison possible (produit non français, non reconnu ou écart incohérent).');
    return;
  }
  if (!dryRun && !webhook?.startsWith('https://discord.com/api/webhooks/')) {
    throw new Error('DISCORD_WEBHOOK_URL manquant ou invalide (voir .env.example)');
  }
  if (flags.has('--test-ping')) {
    const base = mention(target);
    await post(webhook, { ...base, content: `${base.content} ✅ PokeShopBot est bien relié à ce salon (message de test).`.trim() });
    log('Message de test envoyé');
    return;
  }
  await startMarket();
  // « disabled » garde la boutique dans la liste, avec la raison, sans la lire.
  const shops = JSON.parse(await readFile(new URL('shops.json', ROOT), 'utf8')).filter((s) => !s.disabled);
  const clients = { client: createClient({ profile }), web: createWeb() };
  const state = await loadState();
  if (flags.has('--once') || dryRun) {
    const results = await Promise.all(shops.map((shop) => attempt(clients, state, shop)));
    if (results.includes(false)) process.exitCode = 1;
    return;
  }
  await Promise.all(shops.map((shop) => watch(clients, state, shop)));
}

main().catch((e) => {
  console.error(e.message);
  process.exit(1);
});
