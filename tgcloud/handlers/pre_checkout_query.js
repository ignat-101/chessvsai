import { api } from 'sdk';
import { storage } from '../lib/storage.js';
import { donationOption, parseDonationPayload } from '../lib/monetization.js';
import { parseSkinPayment } from '../lib/skin-payments.js';
import { getProfile } from '../lib/profiles.js';

export default async function (query) {
  const parsed = parseDonationPayload(query.invoice_payload, query.from?.id);
  const option = parsed ? donationOption(parsed.optionId) : null;
  const skin = parseSkinPayment(query.invoice_payload, query.from?.id);
  const profile = skin ? await getProfile(query.from.id) : null;
  let ok = query.currency === 'XTR' && ((!!option && query.total_amount === option.stars) || (!!skin && !!profile && !profile.owned.includes(skin.id) && query.total_amount === skin.stars));
  if (ok && skin) {
    const key = `chess:skin-checkout:${query.from.id}:${skin.id}`;
    const reserved = await storage.add(key, String(query.id), { ttl: 300 });
    if (!reserved) ok = (await storage.get(key, { consistent: true })) === String(query.id);
  }
  await api.answerPreCheckoutQuery({
    pre_checkout_query_id: query.id,
    ok,
    ...(ok ? {} : { error_message: 'Этот счёт недействителен. Откройте поддержку в игре ещё раз.' }),
  });
}
