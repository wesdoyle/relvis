/** True when the reader asked the system for reduced motion; layout and camera changes then apply without animating. */
export function prefersReducedMotion(): boolean {
  try { return typeof window !== 'undefined' && !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches; } catch { return false; }
}
