import { storage } from './storage.js';
import { normalizeAccess, publicAccess, startAccess } from './monetization.js';
const keyFor = (userId) => `chess:access:${userId}`;

/** @param {string | number} userId */
export async function readAccess(userId) { return normalizeAccess(await storage.get(keyFor(userId))); }
/** @param {string | number} userId */
export async function accessState(userId) { return publicAccess(await readAccess(userId)); }

// Confirmation is intentionally a stub: no Telegram membership query is made.
/** @param {string | number} userId @param {string | undefined} gameId @param {boolean} confirm */
async function updateAccess(userId, gameId, confirm) {
  const key = keyFor(userId);
  let expected = await storage.get(key);
  for (let attempt = 0; attempt < 12; attempt++) {
    const current = normalizeAccess(expected);
    const confirmed = confirm ? { ...current, confirmed: true } : current;
    const result = gameId ? startAccess(confirmed, gameId) : { access: confirmed, allowed: true };
    // Verify even an idempotent start or denial against the latest record.
    // A stale read must not grant a game or deny a confirmed player.
    const next = result.allowed ? result.access : current;
    const saved = await storage.compareAndSwap(key, expected, next);
    if (saved.ok) return publicAccess(next, undefined, result.allowed);
    expected = saved.value;
  }
  throw new Error('Could not update game access after concurrent updates');
}
/** @param {string | number} userId */
export async function confirmAccess(userId) { return updateAccess(userId, undefined, true); }
/** @param {string | number} userId @param {string} gameId @param {boolean} [confirm] */
export async function reserveGame(userId, gameId, confirm = false) { return updateAccess(userId, gameId, confirm); }

// Verify the reservation against an atomic snapshot. Ordinary reads may lag
// just after a player starts a game; compareAndSwap confirms the latest value
// without consuming the platform's limited consistent-read quota.
/** @param {string | number} userId @param {string} gameId */
export async function hasReservedGame(userId, gameId) {
  const key = keyFor(userId);
  let expected = await storage.get(key);
  for (let attempt = 0; attempt < 12; attempt++) {
    const current = normalizeAccess(expected);
    // An absent key can be atomically compared only by creating the empty
    // record. This grants nothing and does not increment gamesStarted.
    const checked = await storage.compareAndSwap(key, expected, expected ?? current);
    if (checked.ok) return current.startedIds.includes(gameId);
    expected = checked.value;
  }
  throw new Error('Could not verify game access after concurrent updates');
}
