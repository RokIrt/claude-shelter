// The staff bus on the surface. New residents arrive on it and walk into the hatch house,
// where the elevator picks them up; residents who have clocked off wait in the hatch house
// until enough of them have gathered, then a bus collects them.
//
// The road runs behind the hatch house: the bus comes in from the right, stands at the stop
// beside the house, and drives off to the left behind it.
//
// Motion, scheduling and drawing. life.mjs decides who rides: it hands arrivals to board()
// and everyone who reaches the surface on the way out to addLeaver(). An arrival is still a
// resident (life.mjs walks it from the bus door to the house once onBus is cleared);
// leavers are no longer residents, only a look that is drawn walking to the bus.
import { drawResident } from '../gfx/actors.mjs';
import { drawBus, drawBusStop, BUS_LEN, BUS_DOOR_DX } from '../gfx/bus.mjs';

/** This many leavers waiting in the hatch house call a bus. */
export const LEAVERS_PER_BUS = 3;
/** Seconds after which a bus comes for whoever is waiting, however few. */
export const MAX_HOUSE_WAIT = 90;

const GROUND_H = 8;        // grass + topsoil at the bottom of the surface strip (gfx/env.mjs)
const VMAX = 170;          // px/s
const ACC = 260;           // px/s^2
const CREEP = 12;          // px/s: slowest speed while pulling up to the stop
const FIRST_STEP = 0.25;   // s after stopping before the first passenger moves
const STEP_GAP = 0.3;      // s between passengers through the door
const DWELL = 0.6;         // s the bus stays after the last passenger
const WALK = 36;           // px/s, the same pace as inside the shelter
const HOUSE_HALF = 22;     // hatch house half-width including the roof overhang

/** Ground line of the surface strip: where walkers' feet go. */
export const groundY = (L) => L.surface.y + L.surface.h - GROUND_H;
/** Front bumper of the bus when it stands at the stop. */
export const busStopX = (L) => L.shaft.x + L.shaft.w + 14;
/** Where passengers step on and off. */
export const busDoorX = (L) => busStopX(L) + BUS_DOOR_DX;

export function createBus() {
  /** @type {import('./layout.mjs').Layout|null} */
  let L = null;
  const bus = { phase: 'away', x: 0, v: 0, odo: 0, idleSince: 0, nextStep: 0, aboard: 0 };
  const riders = [];    // arrivals still aboard, in boarding order (resident entities)
  const house = [];     // leavers waiting in the hatch house: {id, look, at}
  const walkers = [];   // leavers on their way from the house to the bus: {look, x}
  const drawOpts = { odo: 0, open: false, heads: 0, moving: false, lights: true };

  return {
    /** New geometry: the bus is taken off the road; whoever waits in the house keeps waiting. */
    reset(layout) {
      L = layout;
      bus.phase = 'away'; bus.v = 0; bus.aboard = 0;
      for (const r of riders) r.onBus = false;
      riders.length = 0; walkers.length = 0;
    },

    /** An arriving resident rides the next bus in. */
    board(r) { r.onBus = true; riders.push(r); },

    /** An arrival that will not get off after all (it left before the bus got here). */
    cancel(r) {
      const i = riders.indexOf(r);
      if (i >= 0) riders.splice(i, 1);
      r.onBus = false;
    },

    /** Someone reached the surface on the way out and now waits in the hatch house. */
    addLeaver(id, look, t) { house.push({ id, look: { ...look, pose: 'walk', facing: 1 }, at: t }); },

    /** Is this id waiting in the hatch house? If so it stops waiting (it went back to work). */
    takeLeaver(id) {
      const i = house.findIndex((p) => p.id === id);
      if (i < 0) return false;
      house.splice(i, 1);
      return true;
    },

    update(t, dt) {
      if (!L) return;
      const doorX = busDoorX(L);
      switch (bus.phase) {
        case 'away':
          if (riders.length || house.length >= LEAVERS_PER_BUS || (house.length && t - house[0].at > MAX_HOUSE_WAIT)) {
            bus.phase = 'in'; bus.x = L.w + 2; bus.v = VMAX; bus.aboard = 0;
          }
          break;
        case 'in': {
          const d = bus.x - busStopX(L);
          bus.v = Math.max(CREEP, Math.min(VMAX, Math.sqrt(2 * ACC * Math.max(0, d))));   // brake to a halt at the stop
          const s = bus.v * dt;
          if (d <= s) { bus.x = busStopX(L); bus.v = 0; bus.phase = 'stop'; bus.nextStep = t + FIRST_STEP; bus.idleSince = t; }
          else { bus.x -= s; bus.odo += s; }
          break;
        }
        case 'stop':
          // Arrivals get off first, then whoever waits in the house comes out and gets on.
          if (t >= bus.nextStep && (riders.length || house.length)) {
            if (riders.length) { const r = riders.shift(); r.onBus = false; r.x = doorX; r.facing = -1; }
            else walkers.push({ look: house.shift().look, x: L.shaft.cx });
            bus.nextStep = t + STEP_GAP; bus.idleSince = t;
          }
          if (walkers.length) bus.idleSince = t;
          if (!riders.length && !house.length && !walkers.length && t - bus.idleSince >= DWELL) bus.phase = 'out';
          break;
        case 'out': {
          bus.v = Math.min(VMAX, bus.v + ACC * dt);
          const s = bus.v * dt;
          bus.x -= s; bus.odo += s;
          if (bus.x + BUS_LEN < -2) { bus.phase = 'away'; bus.v = 0; bus.aboard = 0; }
          break;
        }
      }
      for (let i = walkers.length - 1; i >= 0; i--) {
        walkers[i].x += WALK * dt;
        if (walkers[i].x >= doorX) { walkers.splice(i, 1); bus.aboard++; }
      }
    },

    /**
     * The stop sign and the bus. The road is behind the hatch house, so the bus is hidden there.
     * @param {boolean} [lights] headlights on (after dark)
     */
    drawBack(fb, t, lights = true) {
      if (!L) return;
      const gy = groundY(L);
      drawBusStop(fb, busDoorX(L) + 9, gy);
      if (bus.phase === 'away') return;
      drawOpts.odo = bus.odo; drawOpts.open = bus.phase === 'stop'; drawOpts.moving = bus.v > 0;
      drawOpts.heads = riders.length + bus.aboard; drawOpts.lights = lights;
      const top = L.surface.y, h = L.surface.h, left = L.shaft.cx - HOUSE_HALF, right = L.shaft.cx + HOUSE_HALF;
      fb.setClip(right, top, fb.w - right, h);
      drawBus(fb, bus.x, gy, t, drawOpts);
      if (bus.x < right && left > 0) {
        fb.setClip(0, top, left, h);
        drawBus(fb, bus.x, gy, t, drawOpts);
      }
      fb.clearClip();
    },

    /** Leavers walking from the house to the bus (in front of the bus). */
    drawWalkers(fb, t) {
      if (!L) return;
      const gy = groundY(L);
      for (const w of walkers) drawResident(fb, w.x, gy, t, w.look);
    },

    /** Diagnostics for tools and tests. */
    debug() {
      return { phase: bus.phase, x: bus.x, riders: riders.map((r) => r.id), house: house.map((p) => p.id), walkers: walkers.length, aboard: bus.aboard };
    },
  };
}
