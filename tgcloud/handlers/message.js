import { api, kv } from 'sdk';
import { CHANNEL_URL, donationOption, parseDonationPayload } from '../lib/monetization.js';

export default async function (message) {
  if (message.successful_payment) {
    const payment = message.successful_payment;
    const parsed = parseDonationPayload(payment.invoice_payload, message.from?.id);
    const option = parsed ? donationOption(parsed.optionId) : null;
    if (option && payment.currency === 'XTR' && payment.total_amount === option.stars && payment.telegram_payment_charge_id) {
      const charge = String(payment.telegram_payment_charge_id).replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 90);
      const recorded = await kv.add(`chess:donation:${charge}`, {
        userId: message.from.id, optionId: option.id, stars: option.stars, date: message.date,
      });
      if (recorded) {
        await api.sendMessage({ chat_id: message.chat.id, text: 'Спасибо за поддержку! ⭐ Даже ЧитБот иногда умеет говорить «спасибо». Подписка на канал для продолжения нужна отдельно.' });
      }
    }
    return;
  }

  await api.sendMessage({
    chat_id: message.chat.id,
    text: 'Открой шахматы против хаотичного AI 👇\nПервые 3 партии бесплатно. Дальше — подписка на канал.',
    reply_markup: { inline_keyboard: [[{ text: 'Канал ЧитБота', url: CHANNEL_URL }]] },
  });
}
