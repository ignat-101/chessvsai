import { emptyAccess, normalizeAccess, publicAccess, startAccess } from '../../tgcloud/lib/monetization.js';
import type { AccessRecord, Membership, PublicAccess } from '../../tgcloud/lib/monetization.js';
import { callEndpoint, cloudAvailable, telegramContext, readStored, storageKey, writeStored } from './telegram';

export type { PublicAccess } from '../../tgcloud/lib/monetization.js';

const fallbackMembership = (): Membership => ({ status: 'demo', message: 'Проверка подписки доступна в Telegram. Откройте мини-приложение в Telegram и нажмите «Проверить подписку».' });

function localAccess(): AccessRecord { return normalizeAccess(readStored<AccessRecord>(storageKey('access')) ?? emptyAccess()); }

function saveLocalAccess(access: AccessRecord) { writeStored(storageKey('access'), access); }

export async function requestAccess(action: 'state' | 'start' | 'check' | 'checkAndStart', gameId?: string): Promise<PublicAccess> {
  if (cloudAvailable() || telegramContext()) return callEndpoint<PublicAccess>('access', { action, ...(gameId ? { gameId } : {}) });
  const current = localAccess();
  const membership: Membership = (action === 'check' || action === 'checkAndStart') ? { status: 'unavailable', message: fallbackMembership().message } : current.gamesStarted >= 3 ? fallbackMembership() : { status: 'unknown' };
  if (action === 'start' && gameId) {
    const result = startAccess(current, gameId, false);
    if (result.allowed) saveLocalAccess(result.access);
    return publicAccess(result.access, membership, result.allowed);
  }
  return publicAccess(current, membership, current.gamesStarted < 3 || (!!gameId && current.startedIds.includes(gameId)));
}

export async function requestDonation(optionId: string): Promise<{ invoiceUrl: string; optionId: string; stars: number }> {
  return callEndpoint('donate', { optionId });
}
