import { kv, EndpointError } from 'sdk';

export const SKINS = [
  { id: 'classic', name: 'Классика', stars: 0, light: '#eeeed2', dark: '#769656' },
  { id: 'ocean', name: 'Океан', stars: 10, light: '#d9edf1', dark: '#49869a' },
  { id: 'royal', name: 'Аметист', stars: 25, light: '#eee0f4', dark: '#865aa1' },
  { id: 'ember', name: 'Закат', stars: 50, light: '#f5e2bb', dark: '#b6614b' },
];
export const skinById = (id) => SKINS.find((skin) => skin.id === id) ?? null;
const key = (id) => `chess:profile:${id}`;
const validId = (id) => /^\d{1,16}$/.test(String(id)) && Number.isSafeInteger(Number(id)) && Number(id) > 0;
export function initialProfile(user) {
  return { id: String(user.id), name: String(user.first_name || user.username || 'Игрок').slice(0, 60), username: user.username ? String(user.username).slice(0, 32) : '', rating: 1000, won: 0, lost: 0, draw: 0, owned: ['classic'], skin: 'classic', contacts: [], match: null };
}
// Financial and friend checks need an up-to-date profile.
export async function getProfile(id) { return kv.get(key(id), { consistent: true }); }
export async function updateProfile(id, change, createUser = null) {
  if (!validId(id)) throw new EndpointError('Некорректный игрок.', { code: 'INVALID_USER' });
  let expected = await kv.get(key(id));
  // A normal read may be stale. CAS checks it atomically and returns the latest
  // value on conflict, avoiding a rate-limited consistent read on every move.
  if (!expected && !createUser) expected = await kv.get(key(id), { consistent: true });
  for (let i = 0; i < 30; i++) {
    if (!expected && !createUser) throw new EndpointError('Игрок не найден. Попросите его открыть игру.', { code: 'PROFILE_NOT_FOUND' });
    const current = expected ?? initialProfile(createUser);
    let changed;
    try { changed = change(JSON.parse(JSON.stringify(current))); }
    catch (error) {
      // A validation error against a stale profile must not reject a valid
      // move. Confirm the snapshot atomically before propagating the error.
      if (!(error instanceof EndpointError)) throw error;
      if (expected) {
        const checked = await kv.compareAndSwap(key(id), expected, expected);
        if (!checked.ok) { expected = checked.value; continue; }
      } else {
        const latest = await kv.get(key(id), { consistent: true });
        if (latest) { expected = latest; continue; }
      }
      throw error;
    }
    const next = changed ?? current;
    // Even an unchanged result must be checked: a stale read may contain an
    // old match or name. Never return it until the atomic comparison succeeds.
    const result = await kv.compareAndSwap(key(id), expected, next);
    if (result.ok) return next;
    expected = result.value;
  }
  throw new EndpointError('Слишком много одновременных запросов. Повторите.', { code: 'CONFLICT' });
}
export async function ensureProfile(user) {
  if (!validId(user?.id)) throw new EndpointError('Откройте игру в Telegram.', { code: 'TELEGRAM_REQUIRED' });
  return updateProfile(user.id, (profile) => {
    const name = String(user.first_name || user.username || 'Игрок').slice(0, 60);
    const username = user.username ? String(user.username).slice(0, 32) : '';
    if (profile.name === name && profile.username === username) return null;
    return { ...profile, name, username };
  }, user);
}
export function publicProfile(p) { return { id: p.id, name: p.name, username: p.username, rating: p.rating, won: p.won, lost: p.lost, draw: p.draw, skin: p.skin }; }
export async function leaderboard() {
  let cursor = null; const players = [];
  do {
    const page = await kv.entries({ prefix: 'chess:profile:', limit: 100, ...(cursor ? { cursor } : {}) });
    for (const [, profile] of page.entries) if (profile && typeof profile.rating === 'number') players.push(publicProfile(profile));
    cursor = page.cursor;
  } while (cursor);
  return players.sort((a, b) => b.rating - a.rating || Number(a.id) - Number(b.id)).slice(0, 50);
}
const pairKey = (a, b) => `chess:friends:${[String(a), String(b)].sort((x, y) => Number(x) - Number(y)).join(':')}`;
async function addContact(id, other) {
  return updateProfile(id, (p) => {
    if (p.contacts.includes(String(other))) return null;
    if (p.contacts.length >= 200) throw new EndpointError('Достигнут лимит контактов.', { code: 'CONTACT_LIMIT' });
    p.contacts.push(String(other)); return p;
  });
}
export async function requestFriend(me, other) {
  other = String(other ?? '').trim();
  if (!validId(other) || other === String(me)) throw new EndpointError('Введите ID другого игрока.', { code: 'INVALID_USER' });
  if (!await getProfile(other)) throw new EndpointError('Игрок не найден. Попросите его открыть игру.', { code: 'PROFILE_NOT_FOUND' });
  await addContact(me, other); await addContact(other, me);
  const key = pairKey(me, other); let expected = await kv.get(key, { consistent: true });
  for (let i = 0; i < 20; i++) {
    if (expected?.status === 'friends') return;
    if (expected?.status === 'pending' && expected.from === String(other)) throw new EndpointError('Этот игрок уже отправил вам запрос. Примите его в списке.', { code: 'INCOMING_REQUEST' });
    if (expected?.status === 'pending') return;
    const saved = await kv.compareAndSwap(key, expected, { status: 'pending', from: String(me), to: other });
    if (saved.ok) return; expected = saved.value;
  }
  throw new EndpointError('Повторите запрос.', { code: 'CONFLICT' });
}
export async function changeFriend(me, other, action) {
  other = String(other ?? '').trim();
  if (!validId(other) || other === String(me)) throw new EndpointError('Некорректный игрок.', { code: 'INVALID_USER' });
  const key = pairKey(me, other); let expected = await kv.get(key, { consistent: true });
  for (let i = 0; i < 20; i++) {
    if (action === 'accept') {
      if (expected?.status === 'friends') return;
      if (expected?.status !== 'pending' || expected.to !== String(me) || expected.from !== other) throw new EndpointError('Нет входящего запроса.', { code: 'NO_REQUEST' });
    } else if (!expected || ![expected.from, expected.to].includes(String(me))) return;
    const next = action === 'accept' ? { ...expected, status: 'friends' } : { ...expected, status: 'removed' };
    const result = await kv.compareAndSwap(key, expected, next); if (result.ok) return; expected = result.value;
  }
  throw new EndpointError('Повторите запрос.', { code: 'CONFLICT' });
}
export async function contactsFor(profile) {
  const result = { friends: [], incoming: [], outgoing: [] };
  for (const id of profile.contacts) {
    const [relation, other] = await Promise.all([kv.get(pairKey(profile.id, id), { consistent: true }), getProfile(id)]);
    if (!relation || !other) continue;
    if (relation.status === 'friends') result.friends.push(publicProfile(other));
    if (relation.status === 'pending') result[relation.to === profile.id ? 'incoming' : 'outgoing'].push(publicProfile(other));
  }
  return result;
}
