// Input validation for score submissions. Everything the browser sends is untrusted.

export const NAME_RE = /^[A-Za-z0-9 _.-]{1,16}$/;
export const MIN_RACE_MS = 60_000;          // 3 laps of Cityscape can't be faster than this
export const MAX_RACE_MS = 30 * 60_000;
export const MIN_LAP_MS = 15_000;
export const LAP_COUNT = 3;
const LAP_SUM_TOLERANCE_MS = 2_000;

export function cleanName(raw) {
  return String(raw ?? '').trim().replace(/\s+/g, ' ');
}

/**
 * @returns {{ ok: true, value: { name: string, timeMs: number, laps: number[] } } | { ok: false, error: string }}
 */
export function validateScore(body) {
  if (!body || typeof body !== 'object') return { ok: false, error: 'body must be a JSON object' };

  const name = cleanName(body.name);
  if (!NAME_RE.test(name)) return { ok: false, error: 'name must be 1-16 letters, digits, space, _ . -' };

  const timeMs = Number(body.timeMs);
  if (!Number.isInteger(timeMs) || timeMs < MIN_RACE_MS || timeMs > MAX_RACE_MS) {
    return { ok: false, error: 'timeMs out of range' };
  }

  const laps = Array.isArray(body.laps) ? body.laps.map(Number) : [];
  if (laps.length !== LAP_COUNT || laps.some((l) => !Number.isInteger(l) || l < MIN_LAP_MS)) {
    return { ok: false, error: `laps must be ${LAP_COUNT} integers of at least ${MIN_LAP_MS} ms` };
  }
  const sum = laps.reduce((a, b) => a + b, 0);
  if (Math.abs(sum - timeMs) > LAP_SUM_TOLERANCE_MS) {
    return { ok: false, error: 'lap times do not add up to the race time' };
  }

  return { ok: true, value: { name, timeMs, laps } };
}

export function clampLimit(raw, def = 10, max = 50) {
  const n = Number.parseInt(raw, 10);
  if (!Number.isFinite(n) || n < 1) return def;
  return Math.min(n, max);
}
