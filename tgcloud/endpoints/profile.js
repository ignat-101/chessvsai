import { withStorageErrors } from '../lib/storage-errors.js';
import { api, EndpointError } from 'sdk';
import { createGameId } from '../lib/monetization.js';
import { ensureProfile, updateProfile, publicProfile, leaderboard, contactsFor, requestFriend, changeFriend, SKINS, skinById } from '../lib/profiles.js';

export default async function (input = {}, ctx = {}) {
  return withStorageErrors(async () => {
    const user = ctx.initData?.user;
    if (!user?.id) throw new EndpointError('Профиль доступен в Telegram.', { code: 'TELEGRAM_REQUIRED' });
    let profile = await ensureProfile(user);
    const action = input.action ?? 'state';
    if (action === 'appearance') return { skin: skinById(profile.skin) ?? SKINS[0] };
    if (action === 'equip') {
      const skin = skinById(input.skinId);
      if (!skin || !profile.owned.includes(skin.id)) throw new EndpointError('Скин не приобретён.', { code: 'NOT_OWNED' });
      profile = await updateProfile(user.id, (p) => ({ ...p, skin: skin.id }));
    } else if (action === 'invoice') {
      const skin = skinById(input.skinId);
      if (!skin || !skin.stars) throw new EndpointError('Выберите скин.', { code: 'INVALID_SKIN' });
      if (profile.owned.includes(skin.id)) throw new EndpointError('Скин уже приобретён.', { code: 'ALREADY_OWNED' });
      try {
        const invoiceUrl = await api.createInvoiceLink({ title: `Скин доски «${skin.name}»`, description: 'Косметический скин шахматной доски. Не влияет на игру.', payload: `chessvsai:skin:${user.id}:${skin.id}:${createGameId()}`, currency: 'XTR', prices: [{ label: skin.name, amount: skin.stars }] });
        return { invoiceUrl };
      } catch { throw new EndpointError('Не удалось открыть счёт.', { code: 'INVOICE_UNAVAILABLE' }); }
    } else if (action === 'friend_request') await requestFriend(user.id, input.targetId);
    else if (action === 'friend_accept') await changeFriend(user.id, input.targetId, 'accept');
    else if (action === 'friend_remove' || action === 'friend_decline') await changeFriend(user.id, input.targetId, 'remove');
    else if (action !== 'state') throw new EndpointError('Неизвестное действие.', { code: 'INVALID_ACTION' });
    profile = (await ensureProfile(user));
    return { profile: publicProfile(profile), owned: profile.owned, skins: SKINS, contacts: await contactsFor(profile), leaderboard: await leaderboard() };
  });
}
