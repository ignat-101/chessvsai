import { api } from 'sdk';
import { storage } from '../lib/storage.js';
import { CHANNEL_URL, donationOption, parseDonationPayload } from '../lib/monetization.js';
import { parseSkinPayment, validSettledSkinAmount } from '../lib/skin-payments.js';
import { updateProfile } from '../lib/profiles.js';

export default async function (message) {
  if (message.successful_payment) {
    const payment = message.successful_payment;
    const skin = parseSkinPayment(payment.invoice_payload, message.from?.id);
    if (skin && payment.currency === 'XTR' && validSettledSkinAmount(skin, payment.total_amount) && payment.telegram_payment_charge_id) {
      const charge = String(payment.telegram_payment_charge_id);
      let notify = false; let duplicate = false;
      await updateProfile(message.from.id, (profile) => {
        profile.skinPayments ??= [];
        if (profile.skinPayments.some((item) => item.charge === charge)) { notify = false; return null; }
        notify = true; duplicate = profile.owned.includes(skin.id);
        profile.skinPayments.push({ charge, skinId: skin.id, refunded: false });
        if (!duplicate) profile.owned.push(skin.id);
        return profile;
      });
      if (notify) await api.sendMessage({ chat_id: message.chat.id, text: duplicate ? `Этот скин уже куплен. Если Stars списались повторно, отправьте /paysupport для помощи.` : `Скин «${skin.name}» приобретён! Выберите его в профиле игры.` });
      return;
    }
    const parsed = parseDonationPayload(payment.invoice_payload, message.from?.id);
    const option = parsed ? donationOption(parsed.optionId) : null;
    if (option && payment.currency === 'XTR' && payment.total_amount === option.stars && payment.telegram_payment_charge_id) {
      const charge = String(payment.telegram_payment_charge_id).replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 90);
      const recorded = await storage.add(`chess:donation:${charge}`, {
        userId: message.from.id, optionId: option.id, stars: option.stars, date: message.date,
      });
      if (recorded) {
        await api.sendMessage({ chat_id: message.chat.id, text: 'Спасибо за поддержку! ⭐ Даже ЧитБот иногда умеет говорить «спасибо».' });
      }
    }
    return;
  }

  if (message.refunded_payment) {
    const payment = message.refunded_payment;
    const skin = parseSkinPayment(payment.invoice_payload, message.from?.id);
    if (skin && payment.currency === 'XTR' && validSettledSkinAmount(skin, payment.total_amount) && payment.telegram_payment_charge_id) {
      const charge = String(payment.telegram_payment_charge_id);
      await updateProfile(message.from.id, (profile) => {
        profile.skinPayments ??= [];
        let record = profile.skinPayments.find((item) => item.charge === charge);
        if (!record) { record = { charge, skinId: skin.id, refunded: true }; profile.skinPayments.push(record); }
        else record.refunded = true;
        if (!profile.skinPayments.some((item) => item.skinId === skin.id && !item.refunded)) {
          profile.owned = profile.owned.filter((id) => id !== skin.id);
          if (profile.skin === skin.id) profile.skin = 'classic';
        }
        return profile;
      });
    }
    return;
  }
  if (typeof message.text === 'string' && /^\/paysupport(?:@\w+)?(?:\s|$)/i.test(message.text)) {
    await api.sendMessage({ chat_id: message.chat.id, text: 'По вопросам оплаты и возврата Stars свяжитесь с администрацией через канал @chessagainstai. Укажите дату покупки и название скина; не отправляйте секретные данные.' });
    return;
  }

  await api.sendMessage({
    chat_id: message.chat.id,
    text: 'Открой шахматы против хаотичного AI 👇\nИграйте без ограничений.',
    reply_markup: { inline_keyboard: [[{ text: 'Канал ЧитБота', url: CHANNEL_URL }]] },
  });
}
