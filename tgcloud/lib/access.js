import { kv } from 'sdk';
import { normalizeAccess, publicAccess, startAccess } from './monetization.js';
const keyFor = (userId) => `chess:access:${userId}`;

/** @param {string | number} userId */
export async function readAccess(userId) { return normalizeAccess(await kv.get(keyFor(userId), { consistent: true })); }
/** @param {string | number} userId */
export async function accessState(userId) { return publicAccess(await readAccess(userId)); }

// Confirmation is intentionally a stub: no Telegram membership query is made.
/** @param {string | number} userId @param {string | undefined} gameId @param {boolean} confirm */
async function updateAccess(userId, gameId, confirm) {
  const key = keyFor(userId);
  let expected = await kv.get(key, { consistent: true });
  for (let attempt = 0; attempt < 12; attempt++) {
    const current = normalizeAccess(expected);
    const confirmed = confirm ? { ...current, confirmed: true } : current;
    const result = gameId ? startAccess(confirmed, gameId) : { access: confirmed, allowed: true };
    if (!result.allowed) return publicAccess(current, undefined, false);
    if (JSON.stringify(result.access) === JSON.stringify(current)) return publicAccess(current);
    const saved = await kv.compareAndSwap(key, expected, result.access);
    if (saved.ok) return publicAccess(result.access);
    expected = saved.value;
  }
  throw new Error('Could not update game access after concurrent updates');
}
/** @param {string | number} userId */
export async function confirmAccess(userId) { return updateAccess(userId, undefined, true); }
/** @param {string | number} userId @param {string} gameId @param {boolean} [confirm] */
export async function reserveGame(userId, gameId, confirm = false) { return updateAccess(userId, gameId, confirm); }
