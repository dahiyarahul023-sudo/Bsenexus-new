// Browser vibration is optional. Never synthesize audio for ordinary UI taps.
function vibrate(pattern: number | number[]) {
  if (typeof navigator === 'undefined' || !navigator.vibrate) return;
  if (typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return;
  try { navigator.vibrate(pattern); } catch { /* Visual feedback remains available. */ }
}

export function triggerThresholdTick() { vibrate(10); }
export function triggerSuccessHaptic() { vibrate([8, 30, 12]); }
export function triggerNavigationHaptic() { vibrate(8); }
export function triggerTapHaptic() { vibrate(6); }
