import { validGameId } from './monetization.js';
import { skinById } from './profiles.js';
export function parseSkinPayment(payload, userId) {
  if (typeof payload !== 'string') return null;
  const p = payload.split(':');
  if (p.length !== 5 || p[0] !== 'chessvsai' || p[1] !== 'skin' || p[2] !== String(userId) || !validGameId(p[4])) return null;
  const skin = skinById(p[3]); return skin?.stars ? skin : null;
}

// Payments and refunds issued before the price change may arrive after deployment.
const LEGACY_PRICES = { ocean: 75, royal: 125, ember: 175 };
export function validSettledSkinAmount(skin, amount) {
  return amount === skin.stars || amount === LEGACY_PRICES[skin.id];
}
