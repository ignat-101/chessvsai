import { EndpointError } from 'sdk';
import { ensureProfile } from '../lib/profiles.js';
import { startRated, moveRated, resignRated } from '../lib/rated-game.js';
export default async function (input = {}, ctx = {}) {
  const user = ctx.initData?.user;
  if (!user?.id) throw new EndpointError('Откройте игру в Telegram.', { code: 'TELEGRAM_REQUIRED' });
  await ensureProfile(user);
  if (input.action === 'start') return startRated(user.id, input.gameId, input.level);
  if (input.action === 'move') return moveRated(user.id, input.gameId, input.revision, input.from, input.to, input.level, input.previous);
  if (input.action === 'resign') return resignRated(user.id, input.gameId, input.revision);
  throw new EndpointError('Неизвестное действие.', { code: 'INVALID_ACTION' });
}
