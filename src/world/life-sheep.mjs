// Two sheep grazing on the meadow beside the hatch house. They nibble the grass, look up now
// and then, and amble a few steps to a fresh patch, keeping a little apart. Purely for show:
// nobody interacts with them. Everything is deterministic (hash of the sheep and its step).
import { C } from '../gfx/palette.mjs';
import { hash } from '../gfx/fb.mjs';
import { BUS_LEN } from '../gfx/bus.mjs';
import { groundY, busStopX } from './life-bus.mjs';

const HOUSE_HALF = 22;   // hatch house half-width including the roof overhang (as in life-bus.mjs)
const MARGIN = 6;        // px kept clear of the strip's edges, the house and the bus
const PACE = 5;          // px/s ambling to a fresh patch
const GAP = 14;          // px the two keep between them
const MIN_MEADOW = 48;   // px of free grass needed for the pair

/**
 * The widest stretch of grass that is free of the hatch house and the bus at its stop:
 * [x0, x1] for the sheep's centres, or null if there is no room.
 */
export function meadow(L) {
  const left = [MARGIN + 5, L.shaft.cx - HOUSE_HALF - MARGIN - 5];
  const right = [busStopX(L) + BUS_LEN + MARGIN + 5, L.w - MARGIN - 5];
  const best = left[1] - left[0] >= right[1] - right[0] ? left : right;
  return best[1] - best[0] >= MIN_MEADOW ? best : null;
}

export function createSheep() {
  /** @type {import('./layout.mjs').Layout|null} */
  let L = null;
  let span = null;
  /** @type {{seed:number, x:number, facing:number, act:'graze'|'look'|'walk', until:number, tx:number, n:number}[]} */
  const flock = [];

  /** What the sheep does next: graze, look up, or amble a few steps (not into the other one). */
  function next(s, other, t) {
    s.n++;
    const r = hash(s.seed, s.n, 801), d = hash(s.seed, s.n, 802);
    if (r < 0.3) {
      const dir = hash(s.seed, s.n, 803) < 0.5 ? -1 : 1;
      let tx = Math.max(span[0], Math.min(span[1], s.x + dir * (6 + d * 18)));
      const lo = Math.min(s.x, tx), hi = Math.max(s.x, tx);
      if (other && other.x > lo - GAP && other.x < hi + GAP) tx = s.x;   // the other one is in the way
      if (Math.abs(tx - s.x) >= 2) {
        s.act = 'walk'; s.tx = tx; s.facing = tx > s.x ? 1 : -1;
        return;
      }
    }
    if (r < 0.75) { s.act = 'graze'; s.until = t + 3 + d * 5; } else { s.act = 'look'; s.until = t + 1 + d * 1.5; }
  }

  return {
    /** New geometry: the pair is put back in the middle of the widest free meadow. */
    reset(layout, t = 0) {
      L = layout;
      span = meadow(L);
      flock.length = 0;
      if (!span) return;
      const mid = (span[0] + span[1]) / 2;
      flock.push({ seed: 1, x: mid - 10, facing: 1, act: 'graze', until: t + 2.5, tx: 0, n: 0 });
      flock.push({ seed: 2, x: mid + 10, facing: -1, act: 'graze', until: t + 4.2, tx: 0, n: 0 });
    },

    update(t, dt) {
      for (let i = 0; i < flock.length; i++) {
        const s = flock[i], other = flock[1 - i];
        if (s.act === 'walk') {
          const d = s.tx - s.x, step = PACE * dt;
          const ahead = s.x + Math.sign(d) * step;
          if (other && Math.abs(ahead - other.x) < GAP - 2 && Math.abs(ahead - other.x) < Math.abs(s.x - other.x)) {
            s.act = 'graze'; s.until = t + 2;   // came up to the other one: graze here instead
          }
          else if (Math.abs(d) <= step) { s.x = s.tx; next(s, other, t); } else s.x = ahead;
        } else if (t >= s.until) next(s, other, t);
      }
    },

    draw(fb, t) {
      if (!L) return;
      const gy = groundY(L);
      for (const s of flock) drawSheep(fb, Math.round(s.x), gy, s.facing, s.act, t + s.seed * 0.37);
    },

    /** Diagnostics for tools and tests. */
    debug() {
      return { meadow: span, sheep: flock.map((s) => ({ x: s.x, facing: s.facing, act: s.act })) };
    },
  };
}

/**
 * A sheep standing on the ground line gy (feet on the row above it), centred on x, facing
 * right (1) or left (-1): a woolly body with a dark outline, a dark face, four thin legs.
 */
function drawSheep(fb, x, gy, f, act, t) {
  const P = (dx, dy, c) => fb.px(x + dx * f, gy + dy, c);
  const K = C.INK, W = C.WHITE, S = C.STEEL_LL, D = C.STEEL_DD;
  // legs (two rows): the near pair and the far pair step in turn while walking
  const lift = act === 'walk' ? Math.floor(t * 6) & 1 : -1;
  for (const [dx, c, pair] of [[-3, K, 0], [1, K, 0], [-2, D, 1], [2, D, 1]]) {
    P(dx, -2, c);
    if (lift !== pair) P(dx, -1, c);
  }
  // woolly body: a rounded block with a dark outline, shaded underneath
  for (let dx = -3; dx <= 2; dx++) { P(dx, -8, K); P(dx, -3, K); }
  for (const dy of [-6, -5]) { P(-5, dy, K); P(4, dy, K); }
  P(-4, -7, K); P(3, -7, K); P(-4, -4, K); P(3, -4, K);
  for (let dx = -3; dx <= 2; dx++) { P(dx, -7, W); P(dx, -4, S); }
  for (let dx = -4; dx <= 3; dx++) { P(dx, -6, W); P(dx, -5, W); }
  P(-2, -6, S); P(1, -5, S);
  if (act === 'graze') {
    // head down in the grass, nibbling
    P(5, -5, K); P(5, -4, K); P(6, -4, K);
    P(5, -3, K); P(6, -3, D); P(7, -3, K);
    P(6, -2, K); P(7, -2, K);
    if (Math.floor(t * 3) & 1) P(7, -1, K);
  } else {
    // head up: a dark face with an ear laid back and an eye
    P(3, -8, K);
    P(4, -8, K); P(5, -8, K); P(6, -8, K);
    P(4, -7, K); P(5, -7, C.STEEL_L); P(6, -7, D); P(7, -7, K);
    P(5, -6, K); P(6, -6, K); P(7, -6, K);
  }
}
