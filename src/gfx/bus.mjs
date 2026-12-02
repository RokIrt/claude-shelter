// The staff bus and its stop on the surface strip. Drawn in code like everything else.
import { C } from './palette.mjs';

export const BUS_LEN = 46;       // bumper to bumper
export const BUS_H = 21;         // roof to the ground line
export const BUS_DOOR_DX = 9;    // door centre, measured from the front bumper

const WINDOWS = [15, 23, 31, 39];   // left edge of each side window (6 wide)
const WHEELS = [19, 37];            // wheel centres
const DOOR_X = 6, DOOR_W = 7;

/**
 * A small staff bus facing left, anchored at its front bumper on the ground line
 * (the tyres rest on the row above groundY, like a walker's soles).
 * @param {import('./fb.mjs').Framebuffer} fb
 * @param {number} x        left edge (front bumper)
 * @param {number} groundY  ground line of the surface strip
 * @param {{odo?:number, open?:boolean, heads?:number, moving?:boolean, lights?:boolean}} [o]
 *   odo: distance driven in px (turns the wheels); open: door open; heads: passengers
 *   seen through the windows; lights: headlight beam (on unless false).
 */
export function drawBus(fb, x, groundY, t, o = {}) {
  x = Math.floor(x); groundY = Math.floor(groundY);
  const odo = o.odo ?? 0;
  const y = groundY - BUS_H;       // top row of the roof
  const L = BUS_LEN;

  // headlight beam and its glow on the grass
  if (o.lights !== false) {
    fb.dither(x - 9, y + 12, 8, 3, C.AMBER_L, 0);
    fb.dither(x - 13, y + 13, 4, 1, C.AMBER, 1);
    for (let i = 2; i < 12; i += 2) fb.px(x - i, groundY, C.AMBER_D);
  }

  // silhouette (1px dark rim, as the residents have), then the body inside it
  fb.rect(x + 3, y - 1, L - 3, 1, C.INK);
  fb.rect(x + 1, y, L, 19, C.INK);
  fb.rect(x - 1, y + 9, 3, 10, C.INK);

  fb.hline(x + 5, y, L - 7, C.AMBER_L);                      // roof highlight
  fb.rect(x + 3, y + 1, L - 4, 2, C.HAZARD);                 // roof
  fb.rect(x + 2, y + 3, L - 3, 14, C.HAZARD);                // side
  fb.rect(x + 2, y + 15, L - 3, 2, C.AMBER);                 // shaded lower panel
  fb.hline(x + 3, y + 17, L - 5, C.AMBER_D);                 // skirt
  fb.hline(x + 13, y + 11, L - 14, C.INK);                   // belt stripe
  fb.vline(x + L - 1, y + 3, 14, C.AMBER);                   // rear end in shade
  fb.px(x + L - 1, y + 12, C.RED_L); fb.px(x + L - 1, y + 13, C.RED);   // tail light
  // nose: windshield, hood, headlight, bumper
  fb.rect(x + 2, y + 4, 3, 6, C.GLASS_L); fb.px(x + 2, y + 4, C.HAZARD); fb.vline(x + 4, y + 4, 6, C.GLASS);
  fb.rect(x, y + 10, 2, 7, C.HAZARD);
  fb.rect(x, y + 12, 2, 2, C.CREAM);
  fb.hline(x - 1, y + 17, 4, C.STEEL_L); fb.hline(x - 1, y + 18, 4, C.STEEL);
  // destination board
  fb.rect(x + 14, y + 1, 12, 2, C.INK);
  for (let i = 0; i < 5; i++) fb.px(x + 15 + i * 2 + (i & 1), y + 1 + (i & 1), C.AMBER_L);

  // side windows, with the passengers' heads
  const heads = Math.max(0, Math.min(WINDOWS.length, o.heads ?? 0));
  WINDOWS.forEach((wx, i) => {
    const w = i === WINDOWS.length - 1 ? 5 : 6;
    fb.rect(x + wx, y + 4, w, 6, C.GLASS);
    fb.hline(x + wx, y + 4, w, C.GLASS_L);
    if (i < heads) {
      const hx = x + wx + 1 + (i & 1);
      fb.px(hx + 1, y + 5, C.STEEL_L);                        // antenna
      fb.rect(hx, y + 6, 4, 4, C.STEEL_LL);
      fb.hline(hx, y + 7, 3, C.TEAL_D);                       // visor, looking ahead
    }
  });

  // door
  fb.rect(x + DOOR_X, y + 3, DOOR_W, 15, C.INK);
  if (o.open) {
    fb.rect(x + DOOR_X + 1, y + 4, DOOR_W - 2, 13, C.AMBER_D);
    fb.rect(x + DOOR_X + 1, y + 4, DOOR_W - 2, 2, C.CREAM);  // cabin light
    fb.rect(x + DOOR_X + 1, y + 6, DOOR_W - 2, 3, C.AMBER_L);
    fb.hline(x + DOOR_X + 1, y + 16, DOOR_W - 2, C.STEEL);   // step
  } else {
    fb.rect(x + DOOR_X + 1, y + 4, DOOR_W - 2, 6, C.GLASS);
    fb.hline(x + DOOR_X + 1, y + 4, DOOR_W - 2, C.GLASS_L);
    fb.rect(x + DOOR_X + 1, y + 10, DOOR_W - 2, 7, C.AMBER);
    fb.vline(x + DOOR_X + 3, y + 4, 13, C.INK);              // seam between the two leaves
  }

  // wheels: arch, tyre, hub with a spoke that turns with the distance driven
  const spoke = Math.floor(odo / 2.5) & 3;
  for (const wx of WHEELS) {
    const cx = x + wx, cy = y + 17;
    fb.disc(cx, cy, 4, C.INK);
    fb.disc(cx, cy, 3, C.SMOKE_D);
    fb.disc(cx, cy, 1, C.STEEL);
    fb.px(cx + [1, 0, -1, 0][spoke], cy + [0, 1, 0, -1][spoke], C.STEEL_LL);
  }

  // exhaust while driving
  if (o.moving) {
    const ph = Math.floor(odo / 5);
    for (let k = 0; k < 3; k++) {
      const a = (ph + k) % 3;
      fb.px(x + L + 2 + a * 3, y + 16 - a - (k & 1), a === 2 ? C.SMOKE : C.SMOKE_L);
    }
  }
}

/** The bus stop: a pole with a small sign, anchored at its foot on the ground line. */
export function drawBusStop(fb, x, groundY) {
  x = Math.floor(x); groundY = Math.floor(groundY);
  fb.vline(x, groundY - 13, 13, C.STEEL_D);
  fb.px(x - 1, groundY - 1, C.STEEL_DD); fb.px(x + 1, groundY - 1, C.STEEL_DD);
  fb.rect(x - 3, groundY - 19, 7, 6, C.INK);
  fb.rect(x - 2, groundY - 18, 5, 4, C.BLUE);
  fb.rect(x - 1, groundY - 17, 3, 2, C.CREAM);               // a tiny bus on the sign
  fb.px(x - 1, groundY - 15, C.INK); fb.px(x + 1, groundY - 15, C.INK);
}
