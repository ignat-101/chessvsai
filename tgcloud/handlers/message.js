import { api } from 'sdk';

export default async function (message) {
  await api.sendMessage({
    chat_id: message.chat.id,
    text: 'Открой шахматы против хаотичного AI 👇',
  });
}
