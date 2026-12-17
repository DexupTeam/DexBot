// Délai avant le prochain passage d'une boutique.
// Un site qui répond par une vérification anti-robot n'est pas contourné ; on le
// laisse tranquille de plus en plus longtemps (×2 à chaque échec, plafonné).
const MAX_FACTOR = 16;
const MAX_DELAY_MS = 6 * 60 * 60_000;

// Message Discord envoyé une fois, quand un site se met à afficher la vérification.
export function blockedNotice(name, every) {
  const minutes = (ms) => Math.round(ms / 60_000);
  const longest = nextDelay({ every, failures: 99, challenged: true });
  return `🛑 **${name}** affiche une vérification anti-robot (« vérification humaine »). Je ne la contourne pas : la boutique n'est plus surveillée pour l'instant. Nouvel essai dans ${minutes(every)} min, puis de plus en plus espacé (jusqu'à ${minutes(longest) / 60} h), et la surveillance reprend toute seule dès que le site répond.`;
}

// Message Discord envoyé quand une boutique signalée en panne répond de nouveau.
export const recoveredNotice = (name, failures) =>
  `✅ **${name}** répond de nouveau${failures > 1 ? ` après ${failures} essais manqués` : ''} : la surveillance a repris. Les produits apparus entre-temps peuvent être signalés comme nouveautés.`;

export function nextDelay({ every, failures = 0, challenged = false }) {
  if (!challenged || failures < 1) return every;
  return Math.min(every * Math.min(2 ** (failures - 1), MAX_FACTOR), MAX_DELAY_MS);
}
