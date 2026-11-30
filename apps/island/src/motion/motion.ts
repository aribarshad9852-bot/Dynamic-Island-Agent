/**
 * Motion system (spec §3). Durations and easings live as CSS custom
 * properties; this module manages reduced-motion detection and the single
 * place where motion preference is resolved:
 *   settings override ("on"/"off") > Windows "Show animations" (prefers-reduced-motion).
 * Reduced motion replaces morphs with an 80 ms fade and disables waveform
 * motion. This is an accessibility requirement, not an optional theme.
 */
export type MotionPreference = "system" | "on" | "off";

const REDUCED_QUERY = "(prefers-reduced-motion: reduce)";

export function systemReducedMotion(): boolean {
  if (typeof window === "undefined" || !window.matchMedia) return false;
  return window.matchMedia(REDUCED_QUERY).matches;
}

export function resolveReducedMotion(pref: MotionPreference): boolean {
  if (pref === "on") return true;
  if (pref === "off") return false;
  return systemReducedMotion();
}

/** Subscribe to OS-level reduce-motion changes (used with "system"). */
export function watchSystemReducedMotion(cb: (reduced: boolean) => void): () => void {
  if (typeof window === "undefined" || !window.matchMedia) return () => undefined;
  const mq = window.matchMedia(REDUCED_QUERY);
  const listener = (e: MediaQueryListEvent) => cb(e.matches);
  mq.addEventListener("change", listener);
  return () => mq.removeEventListener("change", listener);
}

/** Apply the resolved mode to the document root for CSS tokens. */
export function applyMotionMode(reduced: boolean): void {
  if (typeof document === "undefined") return;
  document.documentElement.dataset.motion = reduced ? "reduced" : "full";
}

/**
 * Motion constants mirrored from tokens.css for JS-driven timing
 * (hover intent delay, collapse scheduling).
 */
export const MOTION = {
  pressMs: 80,
  hoverIntentMs: 100,
  expandMs: 280,
  contractMs: 170,
  swapMs: 120,
  progressMs: 100,
  approvalMs: 180,
  completeMs: 220,
  waveformLoopMs: 1100,
  errorSettleMs: 140,
  reducedMs: 80,
  /** Hover-intent debounce before expansion (spec: 100 ms). */
  hoverIntentDelayMs: 100,
} as const;
