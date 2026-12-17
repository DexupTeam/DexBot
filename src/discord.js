import { sleep } from './ucp.js';
import { language } from './filter.js';
import { formatMarket } from './market.js';

const KINDS = {
  new: { label: '🆕 Nouveauté', color: 0x5865f2 },
  listed: { label: '🆕 Nouveau produit (stock non vérifié)', color: 0x5865f2 },
  restock: { label: '🔁 Restock', color: 0x57f287 },
  preorder: { label: '📅 Précommande', color: 0xfee75c },
};
const FLAGS = { FR: '🇫🇷', JP: '🇯🇵', CN: '🇨🇳', KR: '🇰🇷', '?': '❔' };
const MAX_EMBEDS = 30;

const price = (v) => (v.price == null ? '?' : new Intl.NumberFormat('fr-FR', { style: 'currency', currency: v.currency || 'EUR' }).format(v.price / 100));
const cut = (s, n) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
// Les titres viennent des boutiques : on neutralise la mise en forme et les mentions.
const escape = (s) => s.replace(/([\\*_~`|>\[\]()@<])/g, '\\$1');

export function embed(shop, { kind, product, variants, market }) {
  const lang = language(product);
  return {
    title: cut(`${FLAGS[lang] ?? '❔'} ${escape(product.title)}`, 256),
    url: product.url?.startsWith('https://') ? product.url : undefined,
    color: KINDS[kind].color,
    description: cut(variants.map((v) => `${v.title ? `${escape(v.title)} : ` : ''}**${price(v)}**`).join('\n'), 1000),
    footer: { text: `${KINDS[kind].label} · ${shop}` },
    thumbnail: product.image?.startsWith('https://') ? { url: product.image } : undefined,
    fields: market ? [{ name: '📊 Marché Cardmarket', value: cut(formatMarket(market), 1024) }] : undefined,
    timestamp: new Date().toISOString(),
  };
}

export function mention(target) {
  if (!target || target === 'none') return { content: '', allowed_mentions: { parse: [] } };
  const role = target.match(/^(?:role:|&)(\d+)$/)?.[1];
  if (role) return { content: `<@&${role}>`, allowed_mentions: { roles: [role] } };
  if (/^\d+$/.test(target)) return { content: `<@${target}>`, allowed_mentions: { users: [target] } };
  return { content: '@here', allowed_mentions: { parse: ['everyone'] } };
}

export async function post(webhook, payload, fetchImpl = fetch) {
  for (let attempt = 0; attempt < 5; attempt++) {
    const res = await fetchImpl(webhook, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'PokeShop', ...payload }),
      signal: AbortSignal.timeout(15_000),
    });
    if (res.ok) return;
    // Le message d'erreur ne doit jamais contenir l'adresse du webhook (secrète).
    if (res.status !== 429) throw new Error(`Discord a répondu ${res.status}`);
    const body = await res.json().catch(() => ({}));
    await sleep((body.retry_after ?? 2) * 1000 + 200);
  }
  throw new Error('Discord limite toujours les envois');
}

export async function sendAlerts(webhook, target, shop, alerts) {
  const shown = alerts.slice(0, MAX_EMBEDS);
  for (let i = 0; i < shown.length; i += 5) {
    const first = i === 0;
    const base = mention(first ? target : 'none');
    const extra = first && alerts.length > shown.length ? ` (+${alerts.length - shown.length} autres)` : '';
    await post(webhook, {
      ...base,
      content: first ? `${base.content} ${alerts.length} alerte(s) chez **${shop}**${extra}`.trim() : '',
      embeds: shown.slice(i, i + 5).map((a) => embed(shop, a)),
    });
  }
}
