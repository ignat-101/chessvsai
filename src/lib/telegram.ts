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

export function callEndpoint<T>(name: string, input: Record<string, unknown>): Promise<T> {
  const webApp = tg();
  if (!webApp?.Serverless?.call || webApp.initDataUnsafe?.user?.id == null) return Promise.reject(new Error('TELEGRAM_REQUIRED'));
  return new Promise((resolve, reject) => {
    webApp.Serverless!.call<T>(name, input, (error, result) => {
      if (error) { reject(new Error(error.message || 'SERVER_ERROR')); return; }
      if (result === undefined) { reject(new Error('SERVER_ERROR')); return; }
      resolve(result);
    });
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
