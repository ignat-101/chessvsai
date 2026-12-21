import { withStorageErrors } from '../lib/storage-errors.js';
import { EndpointError } from 'sdk';
import { accessState, confirmAccess, reserveGame } from '../lib/access.js';
import { validGameId } from '../lib/monetization.js';

export default async function (input = {}, ctx = {}) {
  return withStorageErrors(async () => {
    const userId = ctx.initData?.user?.id;
    if (userId == null) throw new EndpointError('Откройте мини-приложение в Telegram.', { code: 'TELEGRAM_REQUIRED' });
    const action = input?.action ?? 'state';
    if (action === 'state') return accessState(userId);
    if (action === 'check') return confirmAccess(userId);
    if (action === 'start' || action === 'checkAndStart') {
      if (!validGameId(input?.gameId)) throw new EndpointError('Некорректный идентификатор партии.', { code: 'INVALID_GAME_ID' });
      return reserveGame(userId, input.gameId, action === 'checkAndStart');
    }
    throw new EndpointError('Неизвестное действие.', { code: 'INVALID_ACTION' });
  });
}
