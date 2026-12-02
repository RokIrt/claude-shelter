// Day and night on the surface. Pure: the wall clock decides, so every view of the same
// moment (two browser tabs, a reload, a headless snapshot) shows the same sky.

/** One full day on the surface, in minutes of real time: half of it daylight, half night. */
export const DAY_CYCLE_MIN = 40;
/** How long dawn and dusk each take, in minutes. */
export const TWILIGHT_MIN = 2.5;

/**
 * Daylight level at a wall-clock time: 0 = night, 2 = the sun on the horizon, 4 = full day,
 * in steps of a quarter (the surface is baked per step, see drawSurface in gfx/env.mjs).
 * Day is the first half of each cycle; dawn and dusk straddle the two boundaries.
 * @param {number} nowMs epoch ms
 * @returns {number} 0..4
 */
export function daylight(nowMs) {
  if (!Number.isFinite(nowMs)) return 0;
  const cycle = DAY_CYCLE_MIN * 60_000;
  const p = (((nowMs % cycle) + cycle) % cycle) / cycle;
  const half = TWILIGHT_MIN / DAY_CYCLE_MIN / 2;          // half a twilight, as a share of the cycle
  const day = p < 0.5;
  const edge = day ? Math.min(p, 0.5 - p) : Math.min(p - 0.5, 1 - p);   // distance to the nearest boundary
  const k = Math.min(1, edge / half);
  return Math.round((day ? 2 + 2 * k : 2 - 2 * k) * 4) / 4;
}

/** Dark enough for headlights and lamps. */
export const isDark = (level) => level < 2.5;
