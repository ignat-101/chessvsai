export interface TelegramUser { id?: number; first_name?: string; username?: string; photo_url?: string; }
interface ServerlessError { message?: string; type?: string; parameters?: { code?: string; channelUrl?: string }; }
export interface TgWebApp {
  ready(): void;
  expand(): void;
  setHeaderColor?(c: string): void;
  setBackgroundColor?(c: string): void;
  disableVerticalSwipes?(): void;
  viewportHeight?: number;
  viewportStableHeight?: number;
  safeAreaInset?: { top: number; bottom: number; left: number; right: number };
  contentSafeAreaInset?: { top: number; bottom: number; left: number; right: number };
  onEvent?(event: 'viewportChanged' | 'safeAreaChanged' | 'contentSafeAreaChanged' | 'fullscreenChanged', callback: () => void): void;
  offEvent?(event: 'viewportChanged' | 'safeAreaChanged' | 'contentSafeAreaChanged' | 'fullscreenChanged', callback: () => void): void;
  HapticFeedback?: { impactOccurred(s: 'light' | 'medium' | 'heavy'): void; notificationOccurred(t: 'error' | 'success' | 'warning'): void; };
  initData?: string;
  initDataUnsafe?: { user?: TelegramUser };
  Serverless?: { call<T>(name: string, input: Record<string, unknown>, callback: (error: ServerlessError | null, result?: T) => void): void };
  openTelegramLink?(url: string): void;
  openLink?(url: string, options?: { try_instant_view?: boolean }): void;
  openInvoice?(url: string, callback?: (status: 'paid' | 'cancelled' | 'failed' | 'pending') => void): void;
}

export const tg = (): TgWebApp | undefined => typeof window === 'undefined' ? undefined : (window as unknown as { Telegram?: { WebApp?: TgWebApp } }).Telegram?.WebApp;

export function cloudAvailable(): boolean {
  const webApp = tg();
  return !!(webApp?.Serverless?.call && webApp.initDataUnsafe?.user?.id != null);
}

// Do not silently switch a Telegram user to an unrelated local demo if its bridge is still loading.
export function telegramContext(): boolean {
  if (typeof window === 'undefined') return false;
  const webApp = tg();
  if (webApp?.initData || webApp?.initDataUnsafe?.user?.id != null) return true;
  const launch = `${window.location.search}&${window.location.hash}`;
  const native = window as unknown as { TelegramWebviewProxy?: unknown; TelegramWebviewProxyProto?: unknown };
  return /(?:^|[?#&])tgWebAppData=/.test(launch) || !!native.TelegramWebviewProxy || !!native.TelegramWebviewProxyProto;
}

export async function waitForTelegramBridge(): Promise<void> {
  if (!telegramContext() || cloudAvailable()) return;
  const deadline = Date.now() + 4000;
  while (!cloudAvailable() && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 100));
  if (!cloudAvailable()) throw new Error('Не удалось подключиться к Telegram. Откройте игру из бота и обновите Telegram.');
}

export class EndpointCallError extends Error {
  readonly code?: string;
  constructor(error: ServerlessError) {
    super(error.message || 'Ошибка Telegram. Попробуйте снова.');
    this.name = 'EndpointCallError';
    this.code = error.parameters?.code;
  }
}

export function callEndpoint<T>(name: string, input: Record<string, unknown>): Promise<T> {
  const webApp = tg();
  if (!webApp?.Serverless?.call || webApp.initDataUnsafe?.user?.id == null) return Promise.reject(new Error('Не удалось подключиться к Telegram. Откройте игру из бота и обновите Telegram.'));
  return new Promise((resolve, reject) => {
    let settled = false;
    const timer = setTimeout(() => { if (!settled) { settled = true; reject(new Error('Telegram не ответил. Проверьте соединение и попробуйте снова.')); } }, 12000);
    try {
      webApp.Serverless!.call<T>(name, input, (error, result) => {
        if (settled) return;
        settled = true; clearTimeout(timer);
        if (error) { reject(new EndpointCallError(error)); return; }
        if (result === undefined) { reject(new Error('Telegram не вернул ответ. Попробуйте снова.')); return; }
        resolve(result);
      });
    } catch (error) { if (!settled) { settled = true; clearTimeout(timer); reject(error); } }
  });
}

export function openExternal(url: string) {
  const webApp = tg();
  if (webApp?.openTelegramLink) { webApp.openTelegramLink(url); return; }
  if (webApp?.openLink) { webApp.openLink(url); return; }
  window.open(url, '_blank', 'noopener,noreferrer');
}

export function storageKey(name: string) { return `chessvsai:${name}:v1:${tg()?.initDataUnsafe?.user?.id ?? 'browser'}`; }

export function readStored<T>(key: string): T | null {
  try { const value = window.localStorage.getItem(key); return value ? JSON.parse(value) as T : null; }
  catch { return null; }
}

export function writeStored(key: string, value: unknown) {
  try { window.localStorage.setItem(key, JSON.stringify(value)); } catch { /* приватный режим */ }
}
