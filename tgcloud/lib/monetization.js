export const CHANNEL_URL = 'https://t.me/chessagainstai';
export const CHANNEL_CHAT_ID = '@chessagainstai';
export const FREE_GAMES = 3;

export const DONATION_OPTIONS = [
  { id: 'coffee', stars: 50, label: 'На кофе', icon: '☕', description: 'Чтобы бот бодрствовал и придумывал новые читы.' },
  { id: 'snack', stars: 100, label: 'На зарядку', icon: '⚡', description: 'Заряд энергии для особенно наглых ходов.' },
  { id: 'patron', stars: 250, label: 'Меценат', icon: '👑', description: 'Почётное звание спонсора шахматного хаоса.' },
];

/** @typedef {{gamesStarted: number, gameId: string | null, startedIds: string[]}} AccessRecord */
/** @typedef {'unknown' | 'subscribed' | 'not_subscribed' | 'unavailable' | 'error' | 'demo'} MembershipStatus */
/** @typedef {{status: MembershipStatus, message?: string}} Membership */
/** @typedef {{gamesStarted: number, freeGames: number, remaining: number, locked: boolean, subscribed: boolean, allowed: boolean, membership: Membership, channelUrl: string, gameId: string | null}} PublicAccess */

/** @returns {AccessRecord} */
export function emptyAccess() {
  return { gamesStarted: 0, gameId: null, startedIds: [] };
}

/** @param {unknown} value @returns {AccessRecord} */
export function normalizeAccess(value) {
  if (!value || typeof value !== 'object') return emptyAccess();
  const record = /** @type {Partial<AccessRecord>} */ (value);
  const gamesStarted = typeof record.gamesStarted === 'number' && Number.isSafeInteger(record.gamesStarted) && record.gamesStarted >= 0 ? record.gamesStarted : 0;
  const gameId = typeof record.gameId === 'string' ? record.gameId : null;
  const startedIds = Array.isArray(record.startedIds) ? record.startedIds.filter((id) => typeof id === 'string').slice(-50) : [];
  if (gameId && !startedIds.includes(gameId)) startedIds.push(gameId);
  return { gamesStarted, gameId, startedIds: startedIds.slice(-50) };
}

/** @param {unknown} value @returns {value is string} */
export function validGameId(value) {
  return typeof value === 'string' && /^[A-Za-z0-9_-]{8,80}$/.test(value);
}

/** @returns {string} */
export function createGameId() {
  if (typeof globalThis.crypto?.randomUUID === 'function') return globalThis.crypto.randomUUID();
  return `game-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
}

/** @param {AccessRecord} current @param {string} gameId @param {boolean} subscribed */
export function startAccess(current, gameId, subscribed = false) {
  const access = normalizeAccess(current);
  if (access.gameId === gameId || access.startedIds.includes(gameId)) return { access, allowed: true };
  if (access.gamesStarted >= FREE_GAMES && !subscribed) return { access, allowed: false };
  return {
    access: {
      gamesStarted: access.gamesStarted + 1,
      gameId,
      startedIds: [...access.startedIds, gameId].slice(-50),
    },
    allowed: true,
  };
}

/** @param {AccessRecord} current @param {Membership} membership @param {boolean} [allowed] @returns {PublicAccess} */
export function publicAccess(current, membership = { status: 'unknown' }, allowed = true) {
  const access = normalizeAccess(current);
  const subscribed = membership.status === 'subscribed';
  return {
    gamesStarted: access.gamesStarted,
    freeGames: FREE_GAMES,
    remaining: Math.max(0, FREE_GAMES - access.gamesStarted),
    locked: access.gamesStarted >= FREE_GAMES && !subscribed,
    subscribed,
    allowed,
    membership,
    channelUrl: CHANNEL_URL,
    gameId: access.gameId,
  };
}

/** @param {{status?: string, is_member?: boolean} | null | undefined} member @returns {Membership} */
export function membershipFromTelegram(member) {
  if (member?.status === 'creator' || member?.status === 'administrator' || member?.status === 'member' ||
      (member?.status === 'restricted' && member.is_member === true)) {
    return { status: 'subscribed' };
  }
  if (member?.status === 'left' || member?.status === 'kicked' || (member?.status === 'restricted' && member.is_member === false)) {
    return { status: 'not_subscribed' };
  }
  return { status: 'unknown' };
}

/** @param {unknown} id */
export function donationOption(id) {
  return DONATION_OPTIONS.find((option) => option.id === id) ?? null;
}

/** @param {string | number} userId @param {string} optionId @returns {string} */
export function donationPayload(userId, optionId) {
  return `chessvsai:donation:${userId}:${optionId}:${createGameId()}`;
}

/** @param {unknown} payload @param {unknown} userId @returns {{optionId: string} | null} */
export function parseDonationPayload(payload, userId) {
  if (typeof payload !== 'string') return null;
  const parts = payload.split(':');
  if (parts.length !== 5 || parts[0] !== 'chessvsai' || parts[1] !== 'donation' || parts[2] !== String(userId) ||
      !donationOption(parts[3]) || !validGameId(parts[4])) return null;
  return { optionId: parts[3] };
}
