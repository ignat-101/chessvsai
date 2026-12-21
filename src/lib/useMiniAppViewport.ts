import { useEffect, useRef, useState } from 'react';
import { tg } from './telegram';
import { viewportLayout } from './viewport-layout';

const positive = (value?: number) => typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : undefined;
const inset = (value?: number) => typeof value === 'number' && Number.isFinite(value) ? Math.max(0, value) : 0;

export function useMiniAppViewport() {
  const shellRef = useRef<HTMLDivElement>(null);
  const boardAreaRef = useRef<HTMLDivElement>(null);
  const [boardSize, setBoardSize] = useState<number | null>(null);

  useEffect(() => {
    const shell = shellRef.current;
    const boardArea = boardAreaRef.current;
    if (!shell || !boardArea) return;
    let webApp = tg();
    let frame = 0;
    const events = ['viewportChanged', 'safeAreaChanged', 'contentSafeAreaChanged', 'fullscreenChanged'] as const;

    function schedule() {
      if (frame) cancelAnimationFrame(frame);
      frame = requestAnimationFrame(apply);
    }

    function subscribe(current: typeof webApp, enabled: boolean) {
      for (const event of events) {
        try { if (enabled) current?.onEvent?.(event, schedule); else current?.offEvent?.(event, schedule); } catch { /* старые версии Telegram */ }
      }
    }

    function bind(current: typeof webApp) {
      if (current === webApp) return;
      subscribe(webApp, false);
      webApp = current;
      subscribe(webApp, true);
    }

    function apply() {
      frame = 0;
      const current = tg() ?? webApp;
      bind(current);
      const browserHeight = positive(window.visualViewport?.height) ?? positive(window.innerHeight);
      const telegramHeight = positive(current?.viewportHeight) ?? positive(current?.viewportStableHeight);
      const height = Math.floor(Math.min(telegramHeight ?? Infinity, browserHeight ?? Infinity));
      const safe = {
        top: Math.round(Math.max(inset(current?.safeAreaInset?.top), inset(current?.contentSafeAreaInset?.top))),
        bottom: Math.round(Math.max(inset(current?.safeAreaInset?.bottom), inset(current?.contentSafeAreaInset?.bottom))),
        left: Math.round(Math.max(inset(current?.safeAreaInset?.left), inset(current?.contentSafeAreaInset?.left))),
        right: Math.round(Math.max(inset(current?.safeAreaInset?.right), inset(current?.contentSafeAreaInset?.right))),
      };
      for (const side of ['top', 'bottom', 'left', 'right'] as const) {
        shell!.style.setProperty(`--tg-safe-${side}`, `${safe[side]}px`);
      }
      if (Number.isFinite(height) && height > 0) {
        shell!.style.setProperty('--app-height', `${height}px`);
        const layout = viewportLayout(height, window.innerWidth, safe);
        shell!.dataset.compact = String(layout.compact);
        shell!.dataset.tiny = String(layout.tiny);
        shell!.dataset.ultra = String(layout.ultra);
        shell!.dataset.landscape = String(layout.landscape);
        shell!.dataset.cramped = String(layout.cramped);
      }

      const rect = boardArea!.getBoundingClientRect();
      const size = Math.floor(Math.min(rect.width, rect.height));
      if (size > 0) setBoardSize((previous) => previous === size ? previous : size);
    }

    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(schedule);
    observer?.observe(shell);
    observer?.observe(boardArea);
    window.addEventListener('resize', schedule);
    window.addEventListener('orientationchange', schedule);
    window.addEventListener('load', schedule);
    window.visualViewport?.addEventListener('resize', schedule);
    subscribe(webApp, true);
    apply();
    schedule();

    return () => {
      if (frame) cancelAnimationFrame(frame);
      observer?.disconnect();
      window.removeEventListener('resize', schedule);
      window.removeEventListener('orientationchange', schedule);
      window.removeEventListener('load', schedule);
      window.visualViewport?.removeEventListener('resize', schedule);
      subscribe(webApp, false);
    };
  }, []);

  return { shellRef, boardAreaRef, boardSize };
}
