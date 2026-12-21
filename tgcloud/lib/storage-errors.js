import { EndpointError } from 'sdk';

// The platform masks ordinary exceptions as a generic server error. Known
// transient storage errors can safely give the player an actionable message.
export async function withStorageErrors(operation) {
  try { return await operation(); }
  catch (error) {
    if (error?.type === 'RATE_LIMITED') {
      throw new EndpointError('Сервер занят. Подождите немного и повторите попытку.', { code: 'STORAGE_RATE_LIMITED' });
    }
    if (error?.type === 'UNAVAILABLE') {
      throw new EndpointError('Сервер временно недоступен. Проверьте соединение и повторите попытку.', { code: 'STORAGE_UNAVAILABLE' });
    }
    throw error;
  }
}
