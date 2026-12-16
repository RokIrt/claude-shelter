// The shelter's life: residents, the elevator and token items, driven through the real
// world pipeline (scenario -> derive -> diff -> createWorld) in both layouts.
//   node --test test/life.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Framebuffer } from '../src/gfx/fb.mjs';
import * as G from '../src/gfx/geom.mjs';
import { createWorld } from '../src/world/world.mjs';
import { C } from '../src/gfx/palette.mjs';
import { computeLayout, machineRoom } from '../src/world/layout.mjs';
import { lifeDebug } from '../src/world/life.mjs';
import { drawResident, drawTemper } from '../src/gfx/actors.mjs';
import { busDoorX, groundY, LEAVERS_PER_BUS, MAX_HOUSE_WAIT } from '../src/world/life-bus.mjs';
import { scenarioSnapshot, SCENARIOS } from '../src/shared/scenarios.mjs';
import { derive, diffStates } from '../src/shared/derive.mjs';
import { modelDef, modelKeyOf } from '../src/shared/models.mjs';

const EPOCH = 1_794_790_000_000;
const LAYOUTS = ['full', 'compact'];
const ARRIVAL_BOUND = 15;    // seconds from agent_arrived to standing in the right room

/**
 * Step a fresh world like tools/snap.mjs (30 fps, a new state every 0.25 s).
 * onFrame(world, t, state, events, layout) runs after every update.
 */
function drive({ scenario = 'calm', layout = 'full', t0 = 0, t1, fps = 30, snap, onFrame, world = createWorld({ layout }) }) {
  const dt = 1 / fps;
  const snapAt = snap ?? ((t) => scenarioSnapshot(scenario, t, EPOCH + t * 1000));
  let prev = null, state = null, last = -1;
  for (let t = t0; t <= t1 + 1e-9; t += dt) {
    let events = [];
    if (t - last >= 0.25) {
      last = t;
      state = derive(snapAt(t), { now: EPOCH + t * 1000 });
      events = diffStates(prev, state);
      prev = state;
    }
    world.update(dt, state, events);
    if (onFrame && onFrame(world, t, state, events, layoutOf(world, state)) === false) break;
  }
  return { world, state };
}

const layoutOf = (world, state) => computeLayout(world.layout, state.machines.map((m) => m.modelKey));

/** The room a resident's place implies (null for 'exit'). */
function roomFor(L, r) {
  if (r.place === 'control') return L.byId.control;
  if (r.place === 'lounge') return L.byId.lounge;
  if (r.place === 'machine') return machineRoom(L, r.modelKey) ?? L.byId.lounge;
  return null;
}

const inside = (b, rm) => !!b && !!rm && b.x >= rm.x && b.x + b.w <= rm.x + rm.w && b.y >= rm.y && b.y + b.h <= rm.y + rm.h;
const contains = (b, x, y) => x >= b.x && x < b.x + b.w && y >= b.y && y < b.y + b.h;

function render(world) {
  const { w, h } = world.size;
  const fb = new Framebuffer(w, h);
  world.render(fb);
  return fb;
}

/** Every listed resident (place != exit) stands inside the room its place implies. */
function assertPlaced(world, state, L, label) {
  for (const r of state.residents) {
    if (r.place === 'exit') continue;
    const b = world.locate({ type: 'resident', id: r.id });
    assert.ok(inside(b, roomFor(L, r)), `${label}: ${r.id} (${r.place} ${r.modelKey}) box ${JSON.stringify(b)} not in ${roomFor(L, r)?.id}`);
  }
}

/** pick() at the centre of a resident's box returns it, unless another resident covers that spot. */
function assertPickable(world, state, label) {
  const boxes = state.residents.map((r) => [r.id, world.locate({ type: 'resident', id: r.id })]).filter(([, b]) => b);
  for (const [id, b] of boxes) {
    const cx = b.x + (b.w >> 1), cy = b.y + (b.h >> 1);
    if (boxes.some(([o, ob]) => o !== id && contains({ x: ob.x - 2, y: ob.y - 2, w: ob.w + 4, h: ob.h + 4 }, cx, cy))) continue;
    assert.deepEqual(world.pick(cx, cy), { type: 'resident', id }, `${label}: pick at the centre of ${id}`);
  }
}

// ───────────────────────────── scenarios ─────────────────────────────

for (const layout of LAYOUTS) {
  test(`every scenario runs in the ${layout} layout; residents are at their posts and pickable`, () => {
    for (const scenario of SCENARIOS) {
      let checked = false;
      drive({
        scenario, layout, t1: 75,
        onFrame(world, t, state, events, L) {
          if (Math.abs(t - Math.round(t)) < 1e-6) {             // once a second: draw, pick, select
            const sel = state.residents[0] ? { type: 'resident', id: state.residents[0].id } : null;
            world.setSelection(sel);
            render(world);
            world.pick(L.w / 2, L.h / 2);
          }
          if (!checked && t >= 42) {
            checked = true;
            assertPlaced(world, state, L, `${scenario}/${layout} t=42`);
            assertPickable(world, state, `${scenario}/${layout} t=42`);
          }
        },
      });
      assert.ok(checked);
    }
  });
}

for (const [layout, fps] of [['full', 30], ['compact', 30], ['full', 10], ['compact', 60]]) {
  test(`arrivals get off the bus, come down in the car and reach their post in time (busy, ${layout}, ${fps} fps)`, () => {
    const L0 = computeLayout(layout, []);
    const watch = new Map();   // id -> {at, first, done}
    drive({
      scenario: 'busy', layout, t1: 110, fps,
      onFrame(world, t, state, events, L) {
        for (const e of events) if (e.type === 'agent_arrived' && t > 58) watch.set(e.id, { at: t, first: null, done: null });
        for (const [id, w] of watch) {
          if (w.done !== null) continue;
          const b = world.locate({ type: 'resident', id });
          const r = state.residents.find((q) => q.id === id);
          if (b && !w.first) w.first = b;
          if (r && r.place !== 'exit' && inside(b, roomFor(L, r))) w.done = t;
        }
      },
    });
    assert.ok(watch.size >= 12, `expected a rush of arrivals, got ${watch.size}`);
    const shaft = L0.shaft;
    for (const [id, w] of watch) {
      if (w.at > 110 - ARRIVAL_BOUND) continue;
      assert.ok(w.first, `${id} never appeared`);
      // first seen on the surface, on the way from the bus door to the hatch house
      const cx = w.first.x + w.first.w / 2;
      assert.ok(cx >= shaft.cx - 1 && cx <= busDoorX(L0) + 1, `${id} first seen at x=${cx}, not between the hatch house and the bus door`);
      assert.equal(w.first.y + w.first.h, groundY(L0), `${id} first seen off the ground line (box ${JSON.stringify(w.first)})`);
      assert.ok(w.done !== null && w.done - w.at <= ARRIVAL_BOUND, `${id} took ${w.done === null ? 'forever' : (w.done - w.at).toFixed(1) + ' s'} to reach its post`);
    }
  });
}

for (const layout of LAYOUTS) {
  test(`departed agents ride out and stop being locatable (calm + busy, ${layout})`, () => {
    for (const scenario of ['calm', 'busy']) {
      const left = new Map();   // id -> {at, goneAt}
      drive({
        scenario, layout, t1: 100,
        onFrame(world, t, state, events) {
          for (const e of events) if (e.type === 'agent_left' && t > 1) left.set(e.id, { at: t, goneAt: null });
          for (const [id, w] of left) {
            const b = world.locate({ type: 'resident', id });
            if (b && w.goneAt !== null && state.residents.some((r) => r.id === id && r.place === 'exit')) {
              assert.fail(`${id} came back after leaving`);
            }
            if (!b && w.goneAt === null) w.goneAt = t;
          }
        },
      });
      assert.ok(left.size >= 6, `${scenario}: expected departures, got ${left.size}`);
      for (const [id, w] of left) {
        if (w.at > 100 - 30) continue;
        assert.ok(w.goneAt !== null && w.goneAt - w.at < 30, `${scenario}/${layout}: ${id} still in the shelter ${w.goneAt === null ? 'at the end' : (w.goneAt - w.at).toFixed(1) + ' s'} after leaving`);
        assert.ok(w.goneAt - w.at > 0.5, `${scenario}/${layout}: ${id} vanished on the spot instead of walking out`);
      }
    }
  });
}

for (const [layout, fps] of [['full', 30], ['compact', 30], ['full', 60], ['compact', 10]]) {
  test(`nobody gets stuck in the rush (busy, ${layout}, ${fps} fps)`, () => {
    const since = new Map();   // id -> time its expected room last changed
    let worst = 0, worstId = '';
    drive({
      scenario: 'busy', layout, t1: 130, fps,
      onFrame(world, t, state, events, L) {
        for (const r of state.residents) {
          if (r.place === 'exit') { since.delete(r.id); continue; }
          const rm = roomFor(L, r);
          const key = `${rm?.id}`;
          const s = since.get(r.id);
          if (!s || s.key !== key) since.set(r.id, { key, at: t, ok: false });
          const cur = since.get(r.id);
          const b = world.locate({ type: 'resident', id: r.id });
          if (inside(b, rm)) { cur.ok = true; cur.at = t; continue; }
          // foremen walk off to operate a newly selected machine for a while: allow them longer
          const allow = r.kind === 'main' ? 45 : 20;
          const late = t - cur.at;
          if (late > worst) { worst = late; worstId = r.id; }
          assert.ok(late <= allow, `${r.id} has been out of ${key} for ${late.toFixed(1)} s at t=${t.toFixed(1)}`);
        }
      },
    });
    assert.ok(worst < 45, `${worstId} ${worst}`);
  });
}

test('a foreman works at its model\'s machine and moves when the agent switches model', () => {
  for (const layout of LAYOUTS) {
    let atFable = null, visited = null, back = null, climbed = false;
    drive({
      scenario: 'calm', layout, t1: 125,
      onFrame(world, t, state, events, L) {
        const b = world.locate({ type: 'resident', id: 'sim-main-1' });
        const r = state.residents.find((q) => q.id === 'sim-main-1');
        if (t < 68) {
          if (atFable === null && inside(b, machineRoom(L, 'fable'))) atFable = t;
          if (t > 30) assert.ok(!inside(b, L.byId.control), `${layout}: the foreman should not be at the console (t=${t})`);
          return;
        }
        if (r.place === 'machine' && t > 70 && t < 92) assert.ok(state.machines.find((m) => m.modelKey === 'opus').residentIds.includes('sim-main-1'));
        if (visited === null && inside(b, machineRoom(L, 'opus'))) visited = t;
        if (visited !== null && back === null && t > 92 && inside(b, machineRoom(L, 'fable'))) back = t;
        if (lifeDebug.last.debug().residents.some((q) => q.id === 'sim-main-1' && q.mode === 'ladder')) climbed = true;
      },
    });
    assert.ok(atFable !== null && atFable < 30, `${layout}: the foreman never reached the fable machine (${atFable})`);
    assert.ok(visited !== null && visited < 92, `${layout}: the foreman never reached the opus machine (${visited})`);
    assert.ok(back !== null, `${layout}: the foreman never went back to the fable machine`);
    assert.ok(!climbed, `${layout}: in a calm shift the foreman should not need the service ladder`);
  }
});

test('a layout switch re-places everyone at once, and a render before the next update is safe', () => {
  const world = createWorld({ layout: 'full' });
  let state = null;
  drive({ scenario: 'busy', layout: 'full', t1: 40, world, onFrame(w, t, s) { state = s; } });
  world.setLayout('compact');
  render(world);                                     // stale geometry: must not throw or draw garbage
  assert.equal(world.locate({ type: 'resident', id: 'sim-main-1' }), null);
  world.update(1 / 30, state, []);
  const L = layoutOf(world, state);
  assertPlaced(world, state, L, 'after switching to compact');
  render(world);
  world.setLayout('full');
  world.update(1 / 30, state, []);
  assertPlaced(world, state, layoutOf(world, state), 'after switching back to full');
});

// ───────────────────────────── hand-built situations ─────────────────────────────

/**
 * A calm snapshot whose agents are replaced by `agentsAt(t)` ([{id, model, status?}]) and whose
 * machines are the default four plus `extraModels`.
 */
function customSnap(agentsAt, extraModels = []) {
  return (t) => {
    const base = scenarioSnapshot('calm', 40, EPOCH + t * 1000);
    const tpl = base.agents.find((a) => a.kind === 'sub');
    const main = base.agents.filter((a) => a.kind === 'main');
    const agents = [...main, ...agentsAt(t).map((s) => ({
      ...tpl, id: s.id, model: s.model, modelKey: modelKeyOf(s.model), status: s.status ?? 'working',
      finishedAt: null, activity: 'code', tool: 'Edit',
    }))];
    const keys = ['fable', 'opus', 'sonnet', 'haiku', ...extraModels];
    for (const a of agents) if (!keys.includes(a.modelKey)) keys.push(a.modelKey);
    const models = keys.map((key) => {
      const own = agents.filter((a) => a.modelKey === key);
      const rate = { input: 0, output: 0, cacheRead: 0 }, tokens = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
      for (const a of own) { for (const k in rate) rate[k] += a.rate[k]; for (const k in tokens) tokens[k] += a.tokens[k]; }
      return { ...modelDef(key), tokens, rate, activeAgents: own.length };
    });
    return { ...base, agents, models };
  };
}

for (const layout of LAYOUTS) {
  test(`more than six on one machine: everyone stays visible in the room (${layout})`, () => {
    // the first ten come in on the first bus, three more join later
    const crowd = (t) => Array.from({ length: t < 25 ? 10 : 13 }, (_, i) => ({ id: `crowd-${i}`, model: 'claude-sonnet-5-5' }));
    drive({
      layout, t1: 55, snap: customSnap(crowd),
      onFrame(world, t, state, events, L) {
        if (Math.abs(t - 22) < 1e-6 || Math.abs(t - 50) < 1e-6) {
          assertPlaced(world, state, L, `crowd t=${t.toFixed(0)}`);
          const xs = state.residents.filter((r) => r.id.startsWith('crowd')).map((r) => world.locate({ type: 'resident', id: r.id }).x);
          assert.equal(new Set(xs).size, xs.length, `two crowd members share a spot: ${xs}`);
          render(world);
        }
      },
    });
  });
}

test('a subagent switching to the machine across the shaft rides across and settles in', () => {
  for (const layout of LAYOUTS) {
    let arrivedAt = null;
    drive({
      layout, t1: 40,
      snap: customSnap((t) => [{ id: 'hopper', model: t < 10 ? 'claude-fable-5-2' : 'claude-opus-5-5' }, { id: 'stay', model: 'claude-fable-5-2' }]),
      onFrame(world, t, state, events, L) {
        if (t < 10.3 || arrivedAt !== null) return;
        if (inside(world.locate({ type: 'resident', id: 'hopper' }), machineRoom(L, 'opus'))) arrivedAt = t;
      },
    });
    assert.ok(arrivedAt !== null && arrivedAt - 10 < ARRIVAL_BOUND, `${layout}: hopper reached opus at ${arrivedAt}`);
  }
});

test('a dozen machines in both layouts: arrivals still reach their posts', () => {
  const extra = ['m01', 'm02', 'm03', 'm04', 'm05', 'm06', 'm07', 'm08'];
  const agents = (t) => {
    const out = [];
    extra.forEach((k, i) => { if (t >= 2) out.push({ id: `early-${k}`, model: `claude-${k}` }); if (t >= 8 + i) out.push({ id: `late-${k}`, model: `claude-${k}` }); });
    return out;
  };
  for (const layout of LAYOUTS) {
    const watch = new Map();
    drive({
      layout, t1: 45, snap: customSnap(agents, extra),
      onFrame(world, t, state, events, L) {
        for (const e of events) if (e.type === 'agent_arrived' && e.id.startsWith('late')) watch.set(e.id, null);
        for (const [id, done] of watch) {
          if (done !== null) continue;
          const r = state.residents.find((q) => q.id === id);
          if (inside(world.locate({ type: 'resident', id }), roomFor(L, r))) watch.set(id, t);
        }
        if (Math.abs(t - 44) < 1e-6) { render(world); assertPlaced(world, state, L, `dozen/${layout}`); }
      },
    });
    assert.equal(watch.size, extra.length);
    for (const [id, done] of watch) assert.ok(done !== null && done - (8 + extra.indexOf(id.slice(5))) <= ARRIVAL_BOUND + 1, `${layout}: ${id} at ${done}`);
  }
});

test('a machine resident whose model has no machine room waits in the lounge', () => {
  for (const layout of LAYOUTS) {
    drive({
      layout, t1: 25,
      snap: (t) => { const s = customSnap(() => [{ id: 'orphan', model: 'claude-ghost-1' }])(t); s.models = s.models.filter((m) => m.key !== 'ghost'); return s; },
      onFrame(world, t, state, events, L) {
        if (Math.abs(t - 24) > 1e-6) return;
        const r = state.residents.find((q) => q.id === 'orphan');
        assert.equal(r.place, 'machine');
        assert.ok(inside(world.locate({ type: 'resident', id: 'orphan' }), L.byId.lounge), `${layout}: orphan not in the lounge`);
        render(world);
      },
    });
  }
});

test('an agent that is already done when first seen never appears; a recurring id arrives again', () => {
  const agents = (t) => (t < 5 ? [] : t < 8 ? [{ id: 'flash', model: 'claude-haiku-5-5', status: 'done' }] : t < 12 ? [] : [{ id: 'flash', model: 'claude-haiku-5-5' }]);
  let seenDone = false, seenAgain = false;
  drive({
    layout: 'full', t1: 30, snap: customSnap(agents),
    onFrame(world, t) {
      const b = world.locate({ type: 'resident', id: 'flash' });
      if (t >= 5 && t < 8 && b) seenDone = true;
      if (t >= 12 && b) seenAgain = true;
    },
  });
  assert.ok(!seenDone, 'a finished agent popped up');
  assert.ok(seenAgain, 'the recurring id never arrived');
});

// ───────────────────────────── questions ─────────────────────────────

for (const layout of LAYOUTS) {
  test(`an agent with an open question gets a speech bubble that can be clicked (${layout})`, () => {
    const QUESTION = { id: 'toolu_q', at: EPOCH, items: [{ header: 'Deploy', question: 'Deploy the docs site now?', multiSelect: false, options: [{ label: 'Yes', description: null }, { label: 'Later', description: null }] }] };
    const snap = (t) => {
      const s = scenarioSnapshot('calm', 40, EPOCH + t * 1000);
      const docs = s.agents.find((a) => a.id === 'sim-main-2');   // waits at the console in a calm shift
      if (t < 30) docs.question = QUESTION;
      return s;
    };
    let seen = null, after = null;
    drive({
      layout, t1: 36, snap,
      onFrame(world, t, state, events, L) {
        const speech = lifeDebug.last.debug().speech;
        if (Math.abs(t - 25) < 1e-6) {
          seen = speech;
          const fb = render(world);
          const b = speech.find((q) => q.id === 'sim-main-2');
          assert.ok(b, `${layout}: no speech bubble over the agent that asks`);
          assert.equal(speech.length, 1, 'only the agent that asks has one');
          const box = world.locate({ type: 'resident', id: 'sim-main-2' });
          assert.ok(b.y + b.h <= box.y + 1 && b.x <= box.x + box.w && b.x + b.w >= box.x, `${layout}: the bubble sits above its agent (${JSON.stringify(b)} vs ${JSON.stringify(box)})`);
          assert.ok(b.w > G.BUBBLE_W, 'wide enough for words');
          let white = 0;
          for (let y = b.y; y < b.y + b.h; y++) for (let x = b.x; x < b.x + b.w; x++) if ((fb.get(x, y) & 63) === C.WHITE) white++;
          assert.ok(white > b.w * 2, `${layout}: the bubble is drawn (${white} white pixels)`);
          assert.deepEqual(world.pick(b.x + (b.w >> 1), b.y + 2), { type: 'resident', id: 'sim-main-2' }, 'clicking the bubble picks its agent');
        }
        if (Math.abs(t - 35) < 1e-6) after = speech;
      },
    });
    assert.ok(seen, 'checked');
    assert.deepEqual(after, [], 'answered: the bubble is gone');
  });
}

// ───────────────────────────── the staff bus ─────────────────────────────

const busOf = () => lifeDebug.last.debug().bus;
const busAgents = (present) => (t) => present(t).map((k) => ({ id: `bus-${k}`, model: 'claude-haiku-5-5' }));

for (const layout of LAYOUTS) {
  test(`the first population arrives by bus instead of being put in place (${layout})`, () => {
    let sawBus = false, early = 0, first = null, checked = 0;
    drive({
      scenario: 'calm', layout, t1: 21,
      onFrame(world, t, state, events, L) {
        first ??= new Set(state.residents.filter((r) => r.place !== 'exit').map((r) => r.id));
        if (busOf().phase !== 'away') sawBus = true;
        if (t < 1) for (const r of state.residents) if (world.locate({ type: 'resident', id: r.id })) early++;
        if (Math.abs(t - 20) > 1e-6) return;
        for (const r of state.residents) {
          if (!first.has(r.id) || r.place === 'exit') continue;
          assert.ok(inside(world.locate({ type: 'resident', id: r.id }), roomFor(L, r)), `${layout}: ${r.id} is not at its post 20 s after the first bus`);
          checked++;
        }
      },
    });
    assert.ok(sawBus, 'no bus came');
    assert.equal(early, 0, 'someone was in the shelter before the bus got there');
    assert.ok(first.size >= 3 && checked >= 3, `expected a first population (${first.size}, checked ${checked})`);
  });

  test(`leavers wait in the hatch house until ${LEAVERS_PER_BUS} have gathered, then a bus takes them (${layout})`, () => {
    // five subagents; two finish at t=20, a third at t=45
    const present = (t) => ['a', 'b', 'c', 'd', 'e'].filter((k, i) => t < 20 || (i >= 2 && (t < 45 || i >= 3)));
    let waitingTwo = 0, calledEarly = false, taken = 0, emptied = null;
    drive({
      layout, t1: 75, snap: customSnap(busAgents(present)),
      onFrame(world, t) {
        const b = busOf();
        if (t > 35 && t < 45) {
          if (b.house.length === 2 && b.house.includes('bus-a') && b.house.includes('bus-b')) waitingTwo++;
          if (b.phase !== 'away') calledEarly = true;
        }
        if (t > 45) {
          taken = Math.max(taken, b.aboard);
          if (emptied === null && b.house.length === 0 && b.walkers === 0 && b.aboard === 3) emptied = t;
        }
      },
    });
    assert.ok(waitingTwo > 100, `two leavers should be waiting in the hatch house (${waitingTwo} frames)`);
    assert.ok(!calledEarly, 'a bus came for two leavers');
    assert.equal(taken, 3, 'the bus should leave with all three');
    assert.ok(emptied !== null && emptied < 70, `the hatch house was not emptied in time (${emptied})`);
    assert.equal(busOf().phase, 'away', 'the bus should have driven off');
  });
}

test('a single leaver is not left in the hatch house for ever', () => {
  const present = (t) => (t < 20 ? ['a', 'b'] : ['b']);
  let inHouseAt = null, busAt = null;
  drive({
    layout: 'full', t1: 60 + MAX_HOUSE_WAIT, snap: customSnap(busAgents(present)),
    onFrame(world, t) {
      const b = busOf();
      if (inHouseAt === null && b.house.includes('bus-a')) inHouseAt = t;
      if (inHouseAt !== null && busAt === null && b.phase !== 'away') busAt = t;
    },
  });
  assert.ok(inHouseAt !== null && inHouseAt < 50, `the leaver never reached the hatch house (${inHouseAt})`);
  assert.ok(busAt !== null, 'no bus ever came');
  assert.ok(Math.abs(busAt - inHouseAt - MAX_HOUSE_WAIT) < 1, `bus after ${(busAt - inHouseAt).toFixed(1)} s, expected ${MAX_HOUSE_WAIT}`);
  assert.deepEqual(busOf().house, []);
});

test('someone who goes back to work while waiting for the bus walks back in without one', () => {
  const present = (t) => (t < 20 || t >= 40 ? ['a', 'b'] : ['b']);
  let waited = false, busAfter = false, back = null;
  drive({
    layout: 'full', t1: 60, snap: customSnap(busAgents(present)),
    onFrame(world, t, state, events, L) {
      const b = busOf();
      if (t > 30 && t < 40 && b.house.includes('bus-a')) waited = true;
      if (t >= 40) {
        if (b.phase !== 'away') busAfter = true;
        const r = state.residents.find((q) => q.id === 'bus-a');
        if (back === null && r && inside(world.locate({ type: 'resident', id: 'bus-a' }), roomFor(L, r))) back = t;
      }
    },
  });
  assert.ok(waited, 'bus-a should have been waiting in the hatch house');
  assert.ok(!busAfter, 'no bus is needed to come back in from the hatch house');
  assert.ok(back !== null && back - 40 < ARRIVAL_BOUND, `bus-a back at its post at ${back}`);
});

test('belts carry items at belt speed and freeze without power (debug view)', () => {
  // diagnostics only: the items are internal; check the world renders different pixels on a
  // running belt over time and identical ones on a frozen machine
  // only the columns by the wall hatch (no workstation bubble reaches that far left), and only
  // base colours (& 63): the scene may flicker the room lighting
  const crop = (fb, rm) => { const out = []; for (let x = rm.x + G.BELT_IN[0]; x < rm.x + 11; x++) for (let y = rm.y + G.BELT_Y - G.ITEM; y < rm.y + G.BELT_Y; y++) out.push(fb.get(x, y) & 63); return out.join(','); };
  for (const [scenario, key, moving] of [['calm', 'sonnet', true], ['model-cap', 'fable', false]]) {
    const shots = [];
    drive({
      scenario, layout: 'full', t1: 24,
      onFrame(world, t, state, events, L) {
        if (t > 19.99 && Math.abs(t * 2 - Math.round(t * 2)) < 1e-6) shots.push(crop(render(world), machineRoom(L, key)));
      },
    });
    assert.ok(shots.length >= 8);
    const distinct = new Set(shots).size;
    if (moving) assert.ok(distinct > 1, `${key} belt should move`);
    else assert.equal(distinct, 1, `${key} belt should be frozen`);
  }
  assert.ok(lifeDebug.last, 'debug hook available');
});


test('tempers: a face per stage, and an anger mark and steam that grow with it', () => {
  // the figure itself: calm, angry, furious and raging all look different
  const figure = (anger, t = 0.5) => {
    const fb = new Framebuffer(40, 40);
    drawResident(fb, 20, 36, t, { role: 'operator', pose: 'idle', facing: 1, uniform: 'sonnet', mood: anger ? 'angry' : 'focused', anger, seed: 3 });
    return Buffer.from(fb.buf).toString('hex');
  };
  assert.equal(new Set([0, 1, 2, 3].map((a) => figure(a))).size, 4);
  assert.equal(figure(2), figure(2), 'deterministic');
  // around the head: nothing when calm, then more with every stage (averaged over 4 s)
  const around = (stage, facing = 1) => {
    let n = 0;
    for (let t = 0; t < 4; t += 0.05) {
      const fb = new Framebuffer(40, 40);
      drawTemper(fb, 20, 36, t, stage, { facing, seed: 3 });
      for (const c of fb.buf) if (c) n++;
    }
    return n;
  };
  const px = [0, 1, 2, 3].map((s) => around(s));
  assert.equal(px[0], 0);
  assert.ok(px[1] > 0 && px[2] > px[1] && px[3] > px[2], `mark and steam grow with the stage: ${px}`);
  // the mark sits on the side the resident is not facing (its workstation is on the other)
  const side = (facing) => {
    const fb = new Framebuffer(40, 40);
    drawTemper(fb, 20, 36, 0.1, 2, { facing, seed: 3 });
    let left = 0, right = 0;
    for (let y = 0; y < 40; y++) for (let x = 0; x < 40; x++) if ((fb.get(x, y) & 63) === C.RED_L || (fb.get(x, y) & 63) === C.ORANGE) (x < 20 ? left++ : right++);
    return [left > 0, right > 0];
  };
  assert.deepEqual([side(1), side(-1)], [[true, false], [false, true]]);
});

test('tempers in the world: the foreman rages at its post, and is calm again once its context is compacted', () => {
  for (const layout of LAYOUTS) {
    let raging = null, calm = null;
    drive({
      scenario: 'context', layout, t0: 40, t1: 88,
      onFrame(world, t, state, events, L) {
        const r = state.residents.find((x) => x.id === 'sim-main-1');
        if (Math.abs(t - 70) < 1e-6) {
          assert.deepEqual([r.mood, r.angerStage], ['angry', 3]);
          // trembling with rage, but still at its post
          assert.ok(inside(world.locate({ type: 'resident', id: r.id }), roomFor(L, r)), `${layout}: the foreman left its room`);
          raging = render(world);
        }
        if (Math.abs(t - 86) < 1e-6) { assert.deepEqual([r.mood === 'angry', r.angerStage], [false, 0], 'compacted: calm again'); calm = render(world); }
      },
    });
    assert.ok(raging && calm);
  }
});

for (const layout of LAYOUTS) {
  test(`two sheep graze on the meadow, clear of the hatch house and the bus (${layout})`, () => {
    const L0 = computeLayout(layout, []);
    const seen = [new Set(), new Set()];
    const acts = new Set();
    let frames = 0;
    drive({
      scenario: 'busy', layout, t1: 120,
      onFrame() {
        const { meadow, sheep } = lifeDebug.last.debug().sheep;
        assert.ok(meadow, 'there is a meadow');
        assert.equal(sheep.length, 2);
        assert.ok(meadow[0] > L0.shaft.cx + 22 + 5 || meadow[1] < L0.shaft.cx - 22 - 5, `meadow ${meadow} overlaps the hatch house`);
        sheep.forEach((s, i) => {
          assert.ok(s.x >= meadow[0] && s.x <= meadow[1], `sheep ${i} at ${s.x} left the meadow ${meadow}`);
          seen[i].add(Math.round(s.x)); acts.add(s.act);
        });
        assert.ok(Math.abs(sheep[0].x - sheep[1].x) >= 10, `the sheep overlap (${sheep[0].x}, ${sheep[1].x})`);
        frames++;
      },
    });
    assert.ok(frames > 0);
    for (const s of seen) assert.ok(s.size > 3, 'each sheep moves about');
    for (const a of ['graze', 'look', 'walk']) assert.ok(acts.has(a), `never saw a sheep ${a}`);
  });
}
