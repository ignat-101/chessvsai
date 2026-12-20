import { EndpointError } from 'sdk';
import { accessState, reserveGame } from '../lib/access.js';
import { validGameId } from '../lib/monetization.js';

export default async function (input = {}, ctx = {}) {
  const userId = ctx.initData?.user?.id;
  if (userId == null) throw new EndpointError('Откройте мини-приложение в Telegram.', { code: 'TELEGRAM_REQUIRED' });
  const action = input?.action ?? 'state';
  // Legacy actions remain compatible with older cached clients, without checking membership.
  if (action === 'state' || action === 'check') return accessState(userId);
  if (action === 'start' || action === 'checkAndStart') {
    if (!validGameId(input?.gameId)) throw new EndpointError('Некорректный идентификатор партии.', { code: 'INVALID_GAME_ID' });
    return reserveGame(userId, input.gameId);
  }
  throw new EndpointError('Неизвестное действие.', { code: 'INVALID_ACTION' });
}
