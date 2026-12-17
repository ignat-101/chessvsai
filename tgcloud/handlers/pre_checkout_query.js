import { api } from 'sdk';
import { donationOption, parseDonationPayload } from '../lib/monetization.js';

export default async function (query) {
  const parsed = parseDonationPayload(query.invoice_payload, query.from?.id);
  const option = parsed ? donationOption(parsed.optionId) : null;
  const ok = !!option && query.currency === 'XTR' && query.total_amount === option.stars;
  await api.answerPreCheckoutQuery({
    pre_checkout_query_id: query.id,
    ok,
    ...(ok ? {} : { error_message: 'Этот счёт недействителен. Откройте поддержку в игре ещё раз.' }),
  });
}
