import { api, kv } from 'sdk';
import { CHANNEL_CHAT_ID, FREE_GAMES, membershipFromTelegram, normalizeAccess, publicAccess, startAccess } from './monetization.js';

const keyFor = (userId) => `chess:access:${userId}`;

/** @param {string | number} userId */
export async function readAccess(userId) {
  return normalizeAccess(await kv.get(keyFor(userId)));
}

/** @param {string | number} userId */
export async function checkMembership(userId) {
  if (userId === 'demo') return { status: 'demo', message: 'Проверка подписки доступна в Telegram.' };
  try {
    const member = await api.getChatMember({ chat_id: CHANNEL_CHAT_ID, user_id: userId });
    const membership = membershipFromTelegram(member);
    if (membership.status === 'unknown') return { status: 'error', message: 'Telegram не смог подтвердить подписку. Попробуйте ещё раз.' };
    return membership;
  } catch (error) {
    return { status: 'error', message: 'Telegram сейчас не смог проверить подписку. Попробуйте ещё раз; если ошибка повторяется, сообщите администратору.' };
  }
}

/** @param {string | number} userId @param {string} [gameId] @param {boolean} [forceCheck] */
export async function accessState(userId, gameId, forceCheck = false) {
  const current = await readAccess(userId);
  const membership = forceCheck || current.gamesStarted >= FREE_GAMES ? await checkMembership(userId) : { status: 'unknown' };
  const allowed = current.gamesStarted < FREE_GAMES || membership.status === 'subscribed' || (!!gameId && current.startedIds.includes(gameId));
  return publicAccess(current, membership, allowed);
}

/** @param {string | number} userId @param {string} gameId */
export async function reserveGame(userId, gameId) {
  const key = keyFor(userId);
  let expected = await kv.get(key);
  let membership = null;
  for (let attempt = 0; attempt < 12; attempt++) {
    const current = normalizeAccess(expected);
    if (current.gamesStarted >= FREE_GAMES && (!membership || membership.status === 'unknown')) membership = await checkMembership(userId);
    if (current.gamesStarted < FREE_GAMES) membership = { status: 'unknown' };
    if (current.startedIds.includes(gameId)) return publicAccess(current, membership ?? { status: 'unknown' }, true);
    const result = startAccess(current, gameId, membership?.status === 'subscribed');
    if (!result.allowed) return publicAccess(current, membership ?? { status: 'unknown' }, false);
    const saved = await kv.compareAndSwap(key, expected, result.access);
    if (saved.ok) return publicAccess(result.access, membership ?? { status: 'unknown' }, true);
    expected = saved.value;
  }
  throw new Error('Could not reserve a game after concurrent updates');
}
