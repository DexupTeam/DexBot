import { test } from 'node:test';
import assert from 'node:assert/strict';
import { blockedNotice, nextDelay, recoveredNotice } from '../src/backoff.js';
import { createWeb } from '../src/web.js';

const MIN = 60_000;

test('délai normal sans vérification anti-robot', () => {
  assert.equal(nextDelay({ every: 15 * MIN, failures: 0 }), 15 * MIN);
  assert.equal(nextDelay({ every: 15 * MIN, failures: 7, challenged: false }), 15 * MIN);
});

test('face à une vérification : le délai double, plafonné à ×16 et à 6 h', () => {
  const d = (failures, every = 15) => nextDelay({ every: every * MIN, failures, challenged: true }) / MIN;
  assert.deepEqual([1, 2, 3, 4, 5].map((n) => d(n)), [15, 30, 60, 120, 240]);
  assert.equal(d(6), 240);
  assert.equal(d(88), 240);
  assert.equal(d(88, 60), 360);
});

test('le message de blocage donne la raison et les délais', () => {
  const m = blockedNotice('Philibert', 15 * MIN);
  assert.match(m, /Philibert/);
  assert.match(m, /vérification anti-robot/);
  assert.match(m, /Nouvel essai dans 15 min/);
  assert.match(m, /jusqu'à 4 h/);
});

test('le message de retour à la normale', () => {
  assert.match(recoveredNotice('Philibert', 88), /✅ \*\*Philibert\*\* répond de nouveau après 88 essais manqués/);
  assert.doesNotMatch(recoveredNotice('Philibert', 1), /essais manqués/);
});

test('la page de vérification est signalée comme telle', async () => {
  const web = createWeb({ delayMs: 0, fetchImpl: async () => ({ status: 403, headers: new Headers(), text: async () => 'human_verification_required' }) });
  await assert.rejects(web.page('https://exemple.test/x'), (e) => e.challenge === true);
});
