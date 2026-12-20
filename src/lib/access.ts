import { emptyAccess, normalizeAccess, publicAccess, startAccess } from '../../tgcloud/lib/monetization.js';
import type { AccessRecord, PublicAccess } from '../../tgcloud/lib/monetization.js';
import { callEndpoint, cloudAvailable, telegramContext, readStored, storageKey, writeStored } from './telegram';

export type { PublicAccess } from '../../tgcloud/lib/monetization.js';

function localAccess(): AccessRecord { return normalizeAccess(readStored<AccessRecord>(storageKey('access')) ?? emptyAccess()); }

function saveLocalAccess(access: AccessRecord) { writeStored(storageKey('access'), access); }

export async function requestAccess(action: 'state' | 'start' | 'check' | 'checkAndStart', gameId?: string): Promise<PublicAccess> {
  if (cloudAvailable() || telegramContext()) return callEndpoint<PublicAccess>('access', { action, ...(gameId ? { gameId } : {}) });
  const stored = localAccess();
  const current = action === 'check' || action === 'checkAndStart' ? { ...stored, confirmed: true } : stored;
  if ((action === 'start' || action === 'checkAndStart') && gameId) {
    const result = startAccess(current, gameId);
    if (result.allowed) saveLocalAccess(result.access);
    return publicAccess(result.access, undefined, result.allowed);
  }
  if (action === 'check') saveLocalAccess(current);
  return publicAccess(current);
}

export async function requestDonation(optionId: string): Promise<{ invoiceUrl: string; optionId: string; stars: number }> {
  return callEndpoint('donate', { optionId });
}
