import { kv } from 'sdk';
import { normalizeAccess, publicAccess, startAccess } from './monetization.js';

const keyFor = (userId) => `chess:access:${userId}`;

/** @param {string | number} userId */
export async function readAccess(userId) {
  return normalizeAccess(await kv.get(keyFor(userId), { consistent: true }));
}

/** @param {string | number} userId */
export async function accessState(userId) {
  return publicAccess(await readAccess(userId));
}

/** Reserve an ID for the authoritative rated game, without subscription checks.
 * @param {string | number} userId @param {string} gameId */
export async function reserveGame(userId, gameId) {
  const key = keyFor(userId);
  let expected = await kv.get(key, { consistent: true });
  for (let attempt = 0; attempt < 12; attempt++) {
    const current = normalizeAccess(expected);
    if (current.startedIds.includes(gameId)) return publicAccess(current);
    const result = startAccess(current, gameId);
    const saved = await kv.compareAndSwap(key, expected, result.access);
    if (saved.ok) return publicAccess(result.access);
    expected = saved.value;
  }
  throw new Error('Could not reserve a game after concurrent updates');
}
