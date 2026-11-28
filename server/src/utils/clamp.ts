/**
 * Parse a numeric query param and keep it within [min, max].
 * Protects list endpoints from `?limit=1000000` style memory/DB exhaustion.
 */
export function clampInt(value: unknown, fallback: number, max: number, min = 1): number {
  const n = parseInt(String(value ?? ''), 10);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

/** Offsets: non-negative, bounded. */
export function clampOffset(value: unknown): number {
  return clampInt(value, 0, 1_000_000, 0);
}
