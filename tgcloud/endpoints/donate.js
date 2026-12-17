import { api, EndpointError } from 'sdk';
import { donationOption, donationPayload } from '../lib/monetization.js';

export default async function (input = {}, ctx = {}) {
  const userId = ctx.initData?.user?.id;
  if (userId == null) throw new EndpointError('Оплата доступна только в Telegram.', { code: 'TELEGRAM_REQUIRED' });
  const option = donationOption(input?.optionId);
  if (!option) throw new EndpointError('Выберите один из вариантов поддержки.', { code: 'INVALID_OPTION' });
  const payload = donationPayload(userId, option.id);
  try {
    const invoiceUrl = await api.createInvoiceLink({
      title: 'Поддержать ЧитБота',
      description: 'Добровольная поддержка шахматного хаоса. Подписка на канал для продолжения нужна отдельно.',
      payload,
      currency: 'XTR',
      prices: [{ label: option.label, amount: option.stars }],
    });
    return { invoiceUrl, optionId: option.id, stars: option.stars };
  } catch (error) {
    throw new EndpointError('Не удалось создать счёт. Попробуйте позже.', { code: 'INVOICE_UNAVAILABLE' });
  }
}
