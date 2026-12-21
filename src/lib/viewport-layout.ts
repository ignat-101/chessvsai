/** Compact modes must reflect the space left after Telegram's safe areas. */
export function viewportLayout(height: number, width: number, insets: { top: number; bottom: number; left: number; right: number }) {
  const availableHeight = Math.max(0, height - insets.top - insets.bottom);
  const availableWidth = Math.max(0, width - insets.left - insets.right);
  const landscape = availableWidth >= 480 && availableWidth > availableHeight && availableHeight <= 600;
  return {
    compact: availableHeight <= 700,
    tiny: availableHeight <= 540,
    ultra: availableHeight <= 390,
    landscape,
    // At extreme sizes scrolling is preferable to covering essential controls.
    cramped: availableHeight < (landscape ? 230 : 300),
  };
}
