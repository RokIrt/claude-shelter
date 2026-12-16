import { test } from 'node:test';
import assert from 'node:assert/strict';
import { estimateRate, projectLimit, heatOf, smokeOf, smokeStage, formatDuration, formatCountdown, formatTokens } from '../src/shared/forecast.mjs';
import { contextWindowOf, contextLimitOf, contextPct, angerStage, ANGER_WORD } from '../src/shared/context.mjs';
import { CONTEXT_WINDOW_1M, CONTEXT_WINDOW_200K, CONTEXT_LIMIT_1M } from '../src/shared/contract.mjs';
import { derive, diffStates, speedOf } from '../src/shared/derive.mjs';
import { scenarioSnapshot, SCENARIOS, SCENARIO_INFO } from '../src/shared/scenarios.mjs';
import { modelKeyOf, modelDef } from '../src/shared/models.mjs';
import { normalizeQuestion, QUESTION_LIMITS } from '../src/shared/question.mjs';

const MIN = 60_000, HOUR = 3_600_000, DAY = 86_400_000;
const NOW = 1_794_790_000_000;
const row = (o) => ({ id: 'model:fable', scope: 'model', modelKey: 'fable', label: 'Fable weekly', percent: 50, resetsAt: NOW + 2 * DAY, ratePctPerHour: null, severity: 'normal', active: true, ...o });

test('estimateRate needs enough history', () => {
  assert.equal(estimateRate([], NOW), null);
  assert.equal(estimateRate([{ at: NOW, percent: 10 }], NOW), null);
  // two readings only 5 minutes apart: too short to trust
  assert.equal(estimateRate([{ at: NOW - 5 * MIN, percent: 10 }, { at: NOW, percent: 12 }], NOW, { scope: 'session' }), null);
});

test('estimateRate measures a steady burn', () => {
  const samples = [];
  for (let m = 60; m >= 0; m -= 5) samples.push({ at: NOW - m * MIN, percent: 20 + (60 - m) / 6 });   // 10 %/h
  const r = estimateRate(samples, NOW, { scope: 'session' });
  assert.ok(Math.abs(r - 10) < 0.5, `expected about 10 %/h, got ${r}`);
});

test('estimateRate is zero when nothing changes and never negative', () => {
  const flat = [0, 10, 20, 30].map((m) => ({ at: NOW - m * MIN, percent: 40 }));
  assert.equal(estimateRate(flat, NOW, { scope: 'session' }), 0);
  const falling = [{ at: NOW - 30 * MIN, percent: 40 }, { at: NOW, percent: 30 }];
  assert.equal(estimateRate(falling, NOW, { scope: 'session' }), 0);
});

test('estimateRate ignores readings outside the lookback and discounts idle time', () => {
  const old = [{ at: NOW - 5 * HOUR, percent: 0 }, { at: NOW - 4 * HOUR, percent: 50 }];
  assert.equal(estimateRate(old, NOW, { scope: 'session' }), null);
  // burned 10% in the first half hour, then went quiet for half an hour (no later readings)
  const burst = [{ at: NOW - 60 * MIN, percent: 10 }, { at: NOW - 30 * MIN, percent: 20 }];
  const r = estimateRate(burst, NOW, { scope: 'session' });
  assert.ok(r > 5 && r < 15, `idle time should lower the rate from 20, got ${r}`);
});

test('estimateRate gives the true average of a bursty workday, whatever the hour', () => {
  // 1.5 %/h from 09:00 to 17:00, nothing at night: 12 % a day, 0.5 %/h on average.
  // Readings every minute in whole percents, as the plan reports them.
  const day0 = Date.UTC(2026, 10, 2);
  const pct = (t) => {
    const d = Math.floor((t - day0) / DAY), h = ((t - day0) % DAY) / HOUR;
    return Math.floor(d * 12 + Math.min(8, Math.max(0, h - 9)) * 1.5);
  };
  const samples = [];
  for (let t = day0; t <= day0 + 5 * DAY; t += MIN) samples.push({ at: t, percent: pct(t) });
  for (let hour = 0; hour < 24; hour++) {
    const now = day0 + 4 * DAY + hour * HOUR;
    const r = estimateRate(samples.filter((s) => s.at <= now), now, { scope: 'weekly' });
    assert.ok(Math.abs(r - 0.5) <= 0.075, `at ${hour}:00 the weekly rate is ${r} %/h, expected 0.5 ± 15 %`);
  }
});

test('estimateRate does not extrapolate a weekly window from a few minutes of history', () => {
  // One whole-percent tick in the first 12 minutes must not predict the week.
  const tick = [{ at: NOW - 12 * MIN, percent: 40 }, { at: NOW - 5 * MIN, percent: 41 }, { at: NOW, percent: 41 }];
  assert.equal(estimateRate(tick, NOW, { scope: 'weekly' }), null);
  assert.equal(estimateRate(tick, NOW, { scope: 'model' }), null);
  const twoHours = [{ at: NOW - 2 * HOUR, percent: 40 }, { at: NOW, percent: 42 }];
  assert.equal(estimateRate(twoHours, NOW, { scope: 'weekly' }), null, 'two hours is still too little for a week');
  const fourHours = [{ at: NOW - 4 * HOUR, percent: 40 }, { at: NOW, percent: 42 }];
  assert.equal(estimateRate(fourHours, NOW, { scope: 'weekly' }), 0.5);
  // the session window keeps its short minimum
  assert.equal(estimateRate([{ at: NOW - 12 * MIN, percent: 40 }, { at: NOW, percent: 42 }], NOW, { scope: 'session' }), 10);
});

test('estimateRate reads a reading from before the lookback as the level at its start', () => {
  // Compacted history keeps only the ends of a flat stretch: 12 % from 30 hours ago until now.
  assert.equal(estimateRate([{ at: NOW - 30 * HOUR, percent: 12 }, { at: NOW, percent: 12 }], NOW, { scope: 'weekly' }), 0);
  // flat since 30 hours ago, then 2 % in the last two hours: 2 % over the 24-hour lookback
  const rose = [{ at: NOW - 30 * HOUR, percent: 10 }, { at: NOW - 2 * HOUR, percent: 10 }, { at: NOW, percent: 12 }];
  assert.equal(estimateRate(rose, NOW, { scope: 'weekly' }), 0.083);
});

test('normalizeQuestion keeps a well-formed AskUserQuestion and trims what is too long', () => {
  const long = 'x'.repeat(1000);
  const q = normalizeQuestion({
    questions: [
      { question: `  Pick   a\nname ${long}`, header: 'A very long header indeed', multiSelect: true,
        options: [{ label: 'One', description: long }, { label: '' }, { description: 'no label' }, 'junk', { label: 'Two' }] },
      { question: '' , options: [{ label: 'skipped: no question' }] },
      ...Array.from({ length: 6 }, (_, i) => ({ question: `Q${i}?`, options: [{ label: 'a' }, { label: 'b' }] })),
    ],
  }, 'toolu_x', NOW);
  assert.equal(q.id, 'toolu_x');
  assert.equal(q.at, NOW);
  assert.equal(q.items.length, QUESTION_LIMITS.items, 'at most four questions, as AskUserQuestion allows');
  const [first] = q.items;
  assert.ok(first.question.startsWith('Pick a name x'), 'whitespace collapsed to one line');
  assert.ok(first.question.length <= QUESTION_LIMITS.question);
  assert.ok(first.header.length <= QUESTION_LIMITS.header);
  assert.equal(first.multiSelect, true);
  assert.deepEqual(first.options.map((o) => o.label), ['One', 'Two']);
  assert.ok(first.options[0].description.length <= QUESTION_LIMITS.description);
  assert.equal(first.options[1].description, null);
  assert.equal(q.items[1].question, 'Q0?');
  assert.equal(normalizeQuestion(q, q.id, q.at).items.length, q.items.length, 'normalising a normalised question changes nothing');
  assert.deepEqual(normalizeQuestion({ items: q.items }, 'toolu_x', NOW), q, 'the normalised shape is accepted too');
});

test('normalizeQuestion: no questions, no question', () => {
  for (const input of [null, undefined, 'text', [], {}, { questions: [] }, { questions: [{ question: '' }] }, { questions: [null, 5] }]) {
    assert.equal(normalizeQuestion(input, 'toolu_x', NOW), null, JSON.stringify(input));
  }
});

test('derive: a resident with an open question carries it and waits in the control room', () => {
  const snap = scenarioSnapshot('calm', 50, NOW);
  const main = snap.agents.find((a) => a.id === 'sim-main-1');
  main.status = 'waiting'; main.activity = 'idle';
  main.question = { id: 'toolu_q', at: NOW - 1000, items: [{ header: 'Deploy', question: 'Deploy now?', multiSelect: false, options: [{ label: 'Yes', description: null }, { label: 'No', description: 'Later' }] }] };
  const r = derive(snap, { now: NOW }).residents.find((x) => x.id === 'sim-main-1');
  assert.equal(r.place, 'control');
  assert.equal(r.icon, 'ask');
  assert.deepEqual(r.question, main.question);
  // a question asked hours ago still waits for the user: it stays at the console, not in the lounge
  const docs = snap.agents.find((a) => a.id === 'sim-main-2');   // a session of its own, quiet for 3 hours
  docs.status = 'waiting'; docs.lastActiveAt = NOW - 3 * HOUR; docs.question = { ...main.question, id: 'toolu_old' };
  const old = derive(snap, { now: NOW }).residents.find((x) => x.id === 'sim-main-2');
  assert.equal(old.place, 'control');
  assert.equal(old.icon, 'ask');
  // a hostile or broken question from a snapshot is cleaned or dropped, never trusted
  main.question = { id: 'toolu_q', items: 'nope' };
  assert.equal(derive(snap, { now: NOW }).residents.find((x) => x.id === 'sim-main-1').question, null);
  // everyone else has none
  assert.ok(derive(scenarioSnapshot('busy', 30, NOW), { now: NOW }).residents.every((x) => x.question === null));
});

test('a new question is an event and an alert that points at the agent who asks', () => {
  const snap = scenarioSnapshot('calm', 50, NOW);   // the simulation asks nothing at this point
  const before = derive(snap, { now: NOW });
  const docs = snap.agents.find((a) => a.id === 'sim-main-2');
  docs.question = { id: 'toolu_a', at: NOW, items: [{ header: 'Deploy', question: 'Deploy the docs site now?', multiSelect: false, options: [{ label: 'Yes', description: null }] }] };
  const asked = derive(snap, { now: NOW + 1000 });
  assert.deepEqual(diffStates(before, asked).filter((e) => e.type === 'agent_asked'), [{ type: 'agent_asked', id: 'sim-main-2' }]);
  assert.deepEqual(diffStates(asked, derive(snap, { now: NOW + 2000 })).filter((e) => e.type === 'agent_asked'), [], 'the same question is not news twice');
  docs.question = { ...docs.question, id: 'toolu_b' };
  assert.equal(diffStates(asked, derive(snap, { now: NOW + 3000 })).filter((e) => e.type === 'agent_asked').length, 1, 'a next question is');
  const alert = asked.alerts.find((a) => a.scope === 'agent');
  assert.deepEqual(alert, { id: 'agent:sim-main-2:toolu_a', level: 'warn', scope: 'agent', modelKey: null, agentId: 'sim-main-2', text: 'docs-site asks: Deploy the docs site now?' });
  assert.ok(!before.alerts.some((a) => a.scope === 'agent'));
});

test('the simulation has an agent asking a question part of the time, but not in a rush', () => {
  const asking = (name, t) => derive(scenarioSnapshot(name, t, NOW), { now: NOW }).residents.filter((r) => r.question);
  const [docs] = asking('calm', 20);
  assert.equal(docs?.id, 'sim-main-2', 'the docs session asks');
  assert.equal(docs.place, 'control');
  assert.ok(docs.question.items[0].options.length >= 2);
  assert.equal(asking('calm', 50).length, 0, 'and later it has its answer');
  assert.equal(asking('busy', 20).length, 0, 'everyone is busy working');
});

test('estimateRate: before the first reading, the level follows the window from 0 % at its start', () => {
  // The case that prompted this (2026-12-02): history only since 09:28 today, a busy morning.
  // Weekly window from Mon 30.11. 13:00 (resets 7.12. 13:00), 4 % at 09:28, 16 % at 12:48.
  const start = Date.UTC(2026, 10, 30, 12, 0), now = Date.UTC(2026, 11, 2, 11, 55);
  const at = (h, m) => Date.UTC(2026, 11, 2, h - 1, m);   // CET wall clock
  const weekly = [{ at: at(9, 28), percent: 4 }, { at: at(11, 0), percent: 9 }, { at: at(12, 48), percent: 16 }];
  const r = estimateRate(weekly, now, { scope: 'weekly', windowStartMs: start });
  // 24 h ago the level was about 4 % x 23.9/44.5 = 2.1 %, so 13.9 % in a day
  assert.ok(r > 0.5 && r < 0.65, `weekly ${r} %/h, expected ~0.58 (not the 3.6 %/h of the morning alone)`);
  assert.ok(estimateRate(weekly, now, { scope: 'weekly' }) > 3, 'without the window start it can only extrapolate the morning');
  const view = projectLimit({ id: 'weekly', scope: 'weekly', modelKey: null, label: 'Weekly (all models)', percent: 16, resetsAt: start + 7 * DAY, ratePctPerHour: r }, now);
  assert.equal(view.survives, true, view.forecast);

  const fable = [{ at: at(9, 28), percent: 0 }, { at: at(12, 48), percent: 13 }];
  const f = estimateRate(fable, now, { scope: 'model', windowStartMs: start });
  assert.ok(f > 0.45 && f < 0.6, `fable ${f} %/h, expected ~0.54`);

  // A window that began inside the lookback starts at exactly 0 % then.
  const fresh = now - 4 * HOUR;
  assert.equal(estimateRate([{ at: fresh + HOUR, percent: 2 }, { at: now, percent: 8 }], now, { scope: 'weekly', windowStartMs: fresh }), 2, '8 % in its 4 hours');
  // ... and too short a window is still too short
  assert.equal(estimateRate([{ at: now - 30 * MIN, percent: 2 }, { at: now, percent: 3 }], now, { scope: 'weekly', windowStartMs: now - HOUR }), null);
  // a full day of readings does not need it, and is not changed by it
  const day = [{ at: now - 25 * HOUR, percent: 10 }, { at: now - 12 * HOUR, percent: 14 }, { at: now, percent: 22 }];
  assert.equal(estimateRate(day, now, { scope: 'weekly', windowStartMs: start }), estimateRate(day, now, { scope: 'weekly' }));
});

test('projectLimit: the spec examples', () => {
  // "Fable machine projected to overheat in 2 hours"
  const fable = projectLimit(row({ percent: 80, ratePctPerHour: 10 }), NOW);
  assert.equal(fable.survives, false);
  assert.equal(Math.round(fable.exhaustInMs / HOUR), 2);
  assert.equal(fable.forecast, 'Fable machine projected to overheat in 2 hours');
  // "Central power will run out 18 hours before reset"
  const weekly = projectLimit(row({ id: 'weekly', scope: 'weekly', modelKey: null, label: 'Weekly (all models)', percent: 88, ratePctPerHour: 1, resetsAt: NOW + 30 * HOUR }), NOW);
  assert.equal(weekly.forecast, 'Central power will run out 18 hours before reset');
  assert.equal(Math.round(weekly.shortfallMs / HOUR), 18);
});

test('projectLimit levels', () => {
  assert.equal(projectLimit(row({ percent: 10 }), NOW).level, 'ok');
  assert.equal(projectLimit(row({ percent: 85 }), NOW).level, 'warn');
  assert.equal(projectLimit(row({ percent: 95 }), NOW).level, 'critical');
  const done = projectLimit(row({ percent: 100 }), NOW);
  assert.equal(done.level, 'exhausted');
  assert.equal(done.exhaustInMs, 0);
  // low percent but about to run out: the forecast alone raises the level
  assert.equal(projectLimit(row({ percent: 60, ratePctPerHour: 40 }), NOW).level, 'critical');
  // unknown rate: no forecast, no invented numbers
  const unknown = projectLimit(row({ percent: 50, ratePctPerHour: null }), NOW);
  assert.equal(unknown.exhaustInMs, null);
  assert.equal(unknown.survives, null);
  assert.match(unknown.forecast, /Not enough history/);
});

test('what-if scales the forecast but not the percentage', () => {
  const base = projectLimit(row({ percent: 50, ratePctPerHour: 0.5 }), NOW, 1);
  const fast = projectLimit(row({ percent: 50, ratePctPerHour: 0.5 }), NOW, 4);
  assert.equal(base.percent, fast.percent);
  assert.equal(base.survives, true);
  assert.equal(fast.survives, false);
  assert.ok(heatOf(fast) > heatOf(base));
});

test('heat rises with usage and is 1 when exhausted', () => {
  const heats = [0, 40, 60, 80, 95, 100].map((p) => heatOf(projectLimit(row({ percent: p }), NOW)));
  for (let i = 1; i < heats.length; i++) assert.ok(heats[i] >= heats[i - 1], `heat must not fall: ${heats}`);
  assert.equal(heats[0], 0);
  assert.equal(heats[heats.length - 1], 1);
  assert.equal(heatOf(null), 0);
});

// ───────────────────────────── smoke: projected to run out ─────────────────────────────

test('smoke: only an allowance projected to run out before its reset smokes', () => {
  const smoke = (o, whatIf = 1) => smokeOf(projectLimit(row(o), NOW, whatIf));   // the reset is 48 hours away
  assert.equal(smokeOf(null), 0);
  assert.equal(smoke({ percent: 50, ratePctPerHour: 0.5 }), 0, 'reaches the reset');
  assert.equal(smoke({ percent: 50, ratePctPerHour: 0 }), 0, 'not burning');
  assert.equal(smoke({ percent: 90, ratePctPerHour: null }), 0, 'no forecast, no smoke (heat shows a full allowance)');
  assert.equal(smoke({ percent: 100, ratePctPerHour: 5 }), 0, 'used up: that is fire, not smoke');
  assert.ok(smoke({ percent: 50, ratePctPerHour: 1.5 }) > 0, '33 hours left of 48: it will not make it');
  // the what-if preview makes it smoke too
  assert.equal(smoke({ percent: 50, ratePctPerHour: 0.5 }, 1), 0);
  assert.ok(smoke({ percent: 50, ratePctPerHour: 0.5 }, 4) > 0);
});

test('smoke escalates in three stages as the end comes nearer or the allowance fills', () => {
  const view = (o) => projectLimit(row(o), NOW);
  const far = view({ percent: 40, ratePctPerHour: 1.5 });      // 40 hours left
  const near = view({ percent: 60, ratePctPerHour: 5 });       // 8 hours
  const now = view({ percent: 60, ratePctPerHour: 40 });       // 1 hour
  assert.deepEqual([far.level, near.level, now.level], ['ok', 'warn', 'critical']);
  assert.deepEqual([far, near, now].map((v) => smokeStage(smokeOf(v))), [1, 2, 3], 'a wisp, a column, billowing');
  // a faster burn never means less smoke
  const byRate = [1.3, 1.5, 2, 3, 4, 6, 8, 12, 20, 40, 200].map((r) => smokeOf(view({ percent: 40, ratePctPerHour: r })));
  for (let i = 1; i < byRate.length; i++) assert.ok(byRate[i] >= byRate[i - 1], `smoke must not fall with the rate: ${byRate}`);
  assert.ok(byRate[0] > 0 && byRate[byRate.length - 1] <= 1);
  // nor does a fuller allowance, at the same distance from the end
  const byFill = [30, 50, 70, 79, 80, 85, 91, 92, 96, 99].map((p) => smokeOf(view({ percent: p, ratePctPerHour: (100 - p) / 40 })));   // always 40 hours left
  for (let i = 1; i < byFill.length; i++) assert.ok(byFill[i] >= byFill[i - 1], `smoke must not fall as it fills: ${byFill}`);
  assert.deepEqual([0, -1, 0.15, 0.39, 0.4, 0.69, 0.7, 1].map(smokeStage), [0, 0, 1, 1, 2, 2, 3, 3]);
});

test('derive: a machine smokes with its forecast, only while it is powered, and says so once per stage', () => {
  const fable = (s) => s.machines.find((m) => m.modelKey === 'fable');
  const at = (name, t) => derive(scenarioSnapshot(name, t, NOW + t * 1000));
  assert.ok(at('calm', 20).machines.every((m) => m.smoke === 0), 'everything reaches its reset: no smoke anywhere');
  assert.deepEqual([3, 10, 26].map((t) => smokeStage(fable(at('model-warn', t)).smoke)), [1, 2, 3]);
  assert.equal(fable(at('model-warn', 3)).status, 'running', 'the first wisp comes long before the machine runs hot');
  assert.equal(fable(at('model-cap', 30)).smoke, 0, 'on fire: no smoke of this kind');
  assert.equal(at('model-warn', 26).machines.find((m) => m.modelKey === 'haiku').smoke, 0, 'no allowance of its own: nothing to project');
  // the switchboard trips: the machine is dark, and so is its smoke
  const snap = scenarioSnapshot('model-warn', 26, NOW);
  snap.limits.rows.find((r) => r.id === 'session').percent = 100;
  const dark = derive(snap, { now: NOW });
  assert.deepEqual([fable(dark).status, fable(dark).smoke], ['pitstop', 0]);
  // ... and when the power is back it smokes as before, without announcing it again
  assert.deepEqual(diffStates(dark, at('model-warn', 26)).filter((e) => e.type === 'machine_smoking'), []);

  const stages = [];
  let prev = null;
  for (let t = 0; t < 40; t += 0.25) {
    const s = at('model-warn', t);
    for (const e of diffStates(prev, s)) if (e.type === 'machine_smoking') stages.push(`${e.modelKey}:${e.stage}`);
    prev = s;
  }
  assert.deepEqual(stages, ['fable:2', 'fable:3'], 'it already smoked a little at the start; each thicker stage is news once');
  const first = diffStates(at('tour', 4.75), at('tour', 5)).filter((e) => e.type === 'machine_smoking');
  assert.deepEqual(first, [{ type: 'machine_smoking', modelKey: 'fable', stage: 1 }], 'the tour shows the first wisp');
});

test('derive: a session or a week projected to run out smokes from the central reactor, a model from its own machine', () => {
  const at = (name, t, whatIf = 1) => derive(scenarioSnapshot(name, t, NOW + t * 1000), { now: NOW + t * 1000, whatIf });
  assert.deepEqual([at('calm', 20).reactor.smoke, at('calm', 20).reactor.smokeFrom], [0, null]);
  // the session: no machine of its own, so the central reactor smokes, and no model machine does
  assert.deepEqual([5, 20, 34].map((t) => smokeStage(at('session-warn', t).reactor.smoke)), [1, 2, 3]);
  const s = at('session-warn', 20);
  assert.equal(s.reactor.smokeFrom, 'session');
  assert.equal(s.reactor.status, 'ok', 'the week itself is fine');
  // ... and so does every machine an agent is on, for that is where the session is spent
  const inUse = (st, m) => st.residents.some((r) => r.modelKey === m.modelKey && r.status !== 'done' && !r.stale);
  const busy = s.machines.filter((m) => inUse(s, m)), idle = s.machines.filter((m) => !inUse(s, m));
  assert.ok(busy.length > 0);
  for (const m of busy) assert.deepEqual([m.smoke, m.smokeFrom], [s.reactor.smoke, 'session'], `${m.modelKey} has an agent: it smokes for the session`);
  for (const m of idle) assert.deepEqual([m.smoke, m.smokeFrom], [0, null], `${m.modelKey} has no agent: it does not`);
  {
    const snap = scenarioSnapshot('session-warn', 20, NOW + 20_000);
    const key = snap.agents[0].modelKey;
    snap.agents = snap.agents.filter((a) => a.modelKey !== key);
    const none = derive(snap, { now: NOW + 20_000 }).machines.find((m) => m.modelKey === key);
    assert.deepEqual([none.smoke, none.smokeFrom], [0, null], 'once its agents are gone it stops');
  }
  // that is the reactor's news, not the machine's: no machine_smoking for a shared allowance
  for (let t = 0.25; t < 40; t += 0.25) {
    assert.deepEqual(diffStates(at('session-warn', t - 0.25), at('session-warn', t)).filter((e) => e.type === 'machine_smoking'), []);
  }
  // a model with its own limit smokes at its machine, not at the reactor
  const m = at('model-warn', 26);
  assert.deepEqual([m.reactor.smoke, m.machines.find((x) => x.modelKey === 'fable').smoke > 0, m.machines.find((x) => x.modelKey === 'fable').smokeFrom], [0, true, 'model']);
  // the week is the reactor's own allowance: it smokes for that too, and the worse of the two is named
  const snap = scenarioSnapshot('session-warn', 5, NOW);
  Object.assign(snap.limits.rows.find((r) => r.id === 'weekly'), { percent: 60, ratePctPerHour: 1 });   // 40 hours left of 77
  assert.equal(derive(snap, { now: NOW }).reactor.smokeFrom, 'session');
  Object.assign(snap.limits.rows.find((r) => r.id === 'weekly'), { percent: 90, ratePctPerHour: 4 });   // 2.5 hours left
  const week = derive(snap, { now: NOW }).reactor;
  assert.deepEqual([week.smokeFrom, smokeStage(week.smoke)], ['weekly', 3]);
  Object.assign(snap.limits.rows.find((r) => r.id === 'session'), { percent: 10, ratePctPerHour: 1 });
  assert.equal(derive(snap, { now: NOW }).reactor.smokeFrom, 'weekly', 'the week alone');
  // used up is not smoke: the switchboard has tripped, the reactor has melted down
  assert.equal(at('session-cap', 30).reactor.smoke, 0);
  assert.equal(at('weekly-cap', 30).reactor.smoke, 0);
  // the what-if preview reaches it too
  assert.ok(at('calm', 20, 5).reactor.smoke > 0);

  const events = [];
  let prev = null;
  for (let t = 0; t < 40; t += 0.25) {
    const next = at('session-warn', t);
    for (const e of diffStates(prev, next)) if (/smoking/.test(e.type)) events.push(e);
    prev = next;
  }
  assert.deepEqual(events, [
    { type: 'reactor_smoking', scope: 'session', stage: 2 },
    { type: 'reactor_smoking', scope: 'session', stage: 3 },
  ], 'it already smoked a little at the start; each thicker stage is news once');
  assert.ok(diffStates(at('tour', 43.75), at('tour', 44.25)).some((e) => e.type === 'reactor_smoking' && e.scope === 'session' && e.stage === 1), 'the tour shows it before the power trip');
});

// ───────────────────────────── context and temper ─────────────────────────────

test('context: the window follows the model, and the limit follows the window', () => {
  assert.deepEqual([CONTEXT_WINDOW_1M, CONTEXT_WINDOW_200K, CONTEXT_LIMIT_1M], [1_000_000, 200_000, 400_000]);
  const large = [
    'claude-fable-5-2', 'claude-fable-5-1', 'claude-fable-5', 'claude-mythos-5-2', 'claude-mythos-preview',
    'claude-opus-5-5', 'claude-opus-5', 'claude-opus-4-8', 'claude-opus-4-7',
    'claude-sonnet-5-5', 'claude-sonnet-5', 'claude-haiku-5-5', 'Opus 4.8', 'us.anthropic.claude-opus-4-7-v1:0',
  ];
  const small = [
    'claude-opus-4-6', 'claude-sonnet-4-6', 'claude-haiku-4-5', 'claude-haiku-4-5-20251001',
    'claude-opus-4-5-20251101', 'claude-opus-4-1-20250805', 'claude-opus-4-20250514', 'claude-sonnet-4-20250514',
    'claude-sonnet-4-5-20250929', 'claude-sonnet-4@20250514', 'claude-3-7-sonnet-20250219', 'claude-3-5-haiku-20241022',
    'claude-3-opus-20240229', 'us.anthropic.claude-opus-4-6-v1:0', 'Sonnet 4.6',
  ];
  for (const m of large) assert.deepEqual([contextWindowOf(m), contextLimitOf(m)], [1_000_000, 400_000], m);
  for (const m of small) assert.deepEqual([contextWindowOf(m), contextLimitOf(m)], [200_000, 200_000], m);
  // asked for by name, an alias of the current model, or a name nobody knows
  for (const m of ['claude-opus-4-6[1m]', 'sonnet[1m]', 'opus', 'sonnet', 'haiku', 'opusplan', 'claude-nova-1', '', null, undefined]) {
    assert.equal(contextWindowOf(m), 1_000_000, String(m));
  }
  // holding more than 200k proves the large window, whatever the name says
  assert.deepEqual([150_000, 200_000, 200_001, 600_000].map((c) => contextLimitOf('claude-sonnet-4-6', c)), [200_000, 200_000, 400_000, 400_000]);
});

test('context: the temper rises at 80 % and 92 % of the limit and once it is exceeded', () => {
  assert.deepEqual([0, 200_000, 400_000, 1_000_000].map((c) => contextPct(c, 400_000)), [0, 50, 100, 250]);
  assert.deepEqual([null, undefined, NaN, -5].map((c) => contextPct(c, 400_000)), [null, null, null, null]);
  assert.equal(contextPct(50_000, undefined), null);
  const on = (limit) => (c) => angerStage(c, limit);
  // a 1M window: the limit is 400k
  assert.deepEqual([0, 250_000, 319_999].map(on(400_000)), [0, 0, 0], 'calm below 320k');
  assert.deepEqual([320_000, 350_000, 367_999].map(on(400_000)), [1, 1, 1], 'angry from 320k');
  assert.deepEqual([368_000, 390_000, 400_000].map(on(400_000)), [2, 2, 2], 'furious from 368k up to the limit itself');
  assert.deepEqual([400_001, 581_000, 967_000].map(on(400_000)), [3, 3, 3], 'raging once it exceeds 400k');
  // a 200k window: the limit is the window
  assert.deepEqual([100_000, 159_999, 160_000, 183_999, 184_000, 200_000].map(on(200_000)), [0, 0, 1, 1, 2, 2]);
  assert.deepEqual([null, undefined, NaN].map(on(400_000)), [0, 0, 0], 'not known: calm');
  assert.deepEqual(ANGER_WORD, ['calm', 'angry', 'furious', 'raging']);
});

test('derive: an agent gets angry as its context nears the limit of its model, and rages once it is over', () => {
  const agent = (o) => ({ sessionId: o.id, parentId: null, kind: 'main', name: o.id, model: 'claude-sonnet-5-5', modelKey: 'sonnet', status: 'working', activity: 'code', startedAt: NOW - 5 * HOUR, lastActiveAt: NOW, ...o });
  const models = ['sonnet', 'fable'].map((key) => ({ key, label: key, design: key, style: {}, tokens: {}, rate: {}, activeAgents: 0 }));
  const rows = [{ id: 'model:fable', scope: 'model', modelKey: 'fable', label: 'Fable weekly', percent: 100, resetsAt: NOW + DAY, ratePctPerHour: 0 }];
  const stateOf = (agents) => derive({ v: 1, at: NOW, source: 'live', limits: { at: NOW, stale: false, rows }, models, agents }, { now: NOW });
  const s = stateOf([
    agent({ id: 'fresh' }),                                                   // context not known yet
    agent({ id: 'small', context: 170_000 }),
    agent({ id: 'angry', context: 340_000 }),
    agent({ id: 'furious', context: 380_000 }),
    agent({ id: 'raging', context: 581_000 }),
    // an older model has a 200k window: what 'small' does not notice wears on this one
    agent({ id: 'old-model', context: 170_000, model: 'claude-haiku-4-5', modelKey: 'haiku' }),
    agent({ id: 'old-furious', context: 190_000, model: 'claude-haiku-4-5', modelKey: 'haiku' }),
    agent({ id: 'waits', context: 380_000, status: 'waiting', activity: 'idle', lastActiveAt: NOW - 10 * MIN }),
    agent({ id: 'sleeps', context: 581_000, status: 'waiting', activity: 'idle', lastActiveAt: NOW - 2 * HOUR }),
    agent({ id: 'burning', context: 581_000, model: 'claude-fable-5-2', modelKey: 'fable' }),
    agent({ id: 'boss', context: 20_000 }),
    agent({ id: 'boss:done', sessionId: 'boss', parentId: 'boss', kind: 'sub', context: 581_000, status: 'done', finishedAt: NOW }),
  ]);
  const by = Object.fromEntries(s.residents.map((r) => [r.id, r]));
  const look = (id) => [by[id].mood, by[id].angerStage];
  const budget = (id) => [by[id].contextWindow, by[id].contextLimit];
  assert.deepEqual([by.fresh.context, ...look('fresh'), ...budget('fresh')], [null, 'focused', 0, 1_000_000, 400_000]);
  assert.deepEqual(look('small'), ['focused', 0]);
  assert.deepEqual(look('angry'), ['angry', 1]);
  assert.deepEqual(look('furious'), ['angry', 2]);
  assert.deepEqual([...look('raging'), by.raging.context, ...budget('raging')], ['angry', 3, 581_000, 1_000_000, 400_000]);
  assert.deepEqual([...look('old-model'), ...budget('old-model')], ['angry', 1, 200_000, 200_000]);
  assert.deepEqual(look('old-furious'), ['angry', 2]);
  // waiting at the console it is too cross to doze off; asleep in the lounge it does not show
  assert.deepEqual([by.waits.place, by.waits.icon, ...look('waits')], ['control', 'wait', 'angry', 2]);
  assert.deepEqual([by.sleeps.place, by.sleeps.icon, ...look('sleeps')], ['lounge', 'zzz', 'sleepy', 3]);
  // its machine on fire is the bigger problem; and one clocking out is past caring
  assert.deepEqual([by.burning.blocked, ...look('burning')], [true, 'shocked', 3]);
  assert.deepEqual(look('boss:done'), ['happy', 0]);

  // furious is noted, raging is a warning that points at the agent; angry only shows on the robot
  const alerts = s.alerts.filter((a) => a.scope === 'agent').map((a) => [a.id, a.level, a.agentId]);
  assert.deepEqual(alerts.sort(), [
    ['agent:burning:context:3', 'warn', 'burning'],
    ['agent:furious:context:2', 'info', 'furious'],
    ['agent:old-furious:context:2', 'info', 'old-furious'],
    ['agent:raging:context:3', 'warn', 'raging'],
    ['agent:waits:context:2', 'info', 'waits'],
  ]);
  assert.equal(s.alerts.find((a) => a.id === 'agent:raging:context:3').text, 'raging is raging: its context is over the limit (581k of 400k tokens)');
  assert.equal(s.alerts.find((a) => a.id === 'agent:furious:context:2').text, 'furious is furious: its context is almost at the limit (380k of 400k tokens)');
  assert.equal(s.alerts.find((a) => a.id === 'agent:old-furious:context:2').text, 'old-furious is furious: its context is almost at the limit (190k of 200k tokens)');

  // events: each higher stage once; calming down (a compaction) is no event
  const grown = (context) => stateOf([agent({ id: 'a', context })]);
  const angrier = (from, to) => diffStates(grown(from), grown(to)).filter((e) => e.type === 'agent_angrier');
  assert.deepEqual(angrier(240_000, 340_000), [{ type: 'agent_angrier', id: 'a', stage: 1 }]);
  assert.deepEqual(angrier(340_000, 352_000), []);
  assert.deepEqual(angrier(340_000, 520_000), [{ type: 'agent_angrier', id: 'a', stage: 3 }]);
  assert.deepEqual(angrier(520_000, 30_000), []);
  assert.deepEqual(diffStates(null, grown(520_000)).map((e) => e.type), ['agent_arrived'], 'arriving angry is not news');
});

test('the simulation fills contexts: tempers rise in "context" and in the tour, and nowhere else', () => {
  const stages = (name, t) => Object.fromEntries(derive(scenarioSnapshot(name, t, NOW)).residents.map((r) => [r.name, r.angerStage]));
  for (const name of SCENARIOS.filter((n) => n !== 'context' && n !== 'tour')) {
    for (const t of [0, 20, 50, 59, 110]) assert.ok(Object.values(stages(name, t)).every((v) => v === 0), `${name}@${t}: everyone calm`);
  }
  assert.deepEqual([5, 20, 40, 70, 80].map((t) => stages('context', t)['shelter-dev']), [0, 1, 2, 3, 0], 'the foreman nears the limit, goes over it, and is compacted');
  assert.equal(stages('context', 50)['Implement telemetry collector'], 3, 'a long-running subagent gets there too');
  // the docs session runs an older model there: 172k is close to the limit of a 200k window
  const docs = (name) => derive(scenarioSnapshot(name, 50, NOW)).residents.find((r) => r.name === 'docs-site');
  assert.deepEqual([docs('context').model, docs('context').context, docs('context').contextLimit, docs('context').angerStage], ['claude-haiku-4-5', 172_000, 200_000, 1]);
  assert.deepEqual([docs('calm').model, docs('calm').contextLimit], ['claude-sonnet-5-5', 400_000]);
  assert.deepEqual([20, 50, 70, 110, 120].map((t) => stages('tour', t)['shelter-dev']), [0, 1, 2, 3, 0]);
  assert.ok(scenarioSnapshot('context', 70, NOW).agents[0].context > 400_000);
});

test('formatters', () => {
  assert.equal(formatDuration(2 * HOUR), '2 hours');
  assert.equal(formatDuration(25 * MIN), '25 minutes');
  assert.equal(formatDuration(3 * DAY), '3 days');
  assert.equal(formatDuration(1000), '1 second');
  assert.equal(formatCountdown(2 * DAY + 4 * HOUR), '2d 4h');
  assert.equal(formatCountdown(80 * MIN), '1h 20m');
  assert.equal(formatCountdown(45_000), '45s');
  assert.equal(formatCountdown(null), '--');
  assert.equal(formatTokens(950), '950');
  assert.equal(formatTokens(12_300), '12k');
  assert.equal(formatTokens(4_100_000), '4.1M');
});

test('model keys and machine definitions', () => {
  assert.equal(modelKeyOf('claude-fable-5-2'), 'fable');
  assert.equal(modelKeyOf('claude-opus-5-5'), 'opus');
  assert.equal(modelKeyOf('Fable'), 'fable');
  assert.equal(modelKeyOf('claude-nova-9-1'), 'nova');
  assert.equal(modelDef('fable').design, 'fable');
  const nova = modelDef('nova');
  assert.equal(nova.design, 'generic');
  assert.deepEqual(nova, modelDef('nova'), 'generic styles must be deterministic');
  const custom = modelDef('nova', [{ key: 'nova', label: 'Nova X', style: { accent: 41 } }]);
  assert.equal(custom.label, 'Nova X');
  assert.equal(custom.style.accent, 41);
});

test('every scenario produces a valid snapshot and state at any time', () => {
  for (const name of SCENARIOS) {
    assert.ok(SCENARIO_INFO[name].label);
    for (const t of [0, 1.5, 10, 33.3, 59.99, 60, 100, 123.9, 500]) {
      const snap = scenarioSnapshot(name, t, NOW + t * 1000);
      assert.equal(snap.v, 1);
      assert.equal(snap.source, 'simulation');
      const s = derive(snap);
      assert.ok(s.machines.length >= 4);
      for (const m of s.machines) {
        assert.ok(m.heat >= 0 && m.heat <= 1);
        assert.ok(m.speed >= 0 && m.speed <= 1);
        assert.equal(m.powered, ['idle', 'running', 'hot'].includes(m.status));
      }
      const ids = new Set(s.residents.map((r) => r.id));
      assert.equal(ids.size, s.residents.length, 'resident ids must be unique');
      for (const m of s.machines) for (const id of m.residentIds) assert.ok(ids.has(id));
      for (const r of s.residents) assert.ok(['control', 'lounge', 'machine', 'exit'].includes(r.place));
    }
  }
});

test('the five usage consequences', () => {
  const at = (name, t) => derive(scenarioSnapshot(name, t, NOW));
  const fable = (s) => s.machines.find((m) => m.modelKey === 'fable');

  const warn = at('model-warn', 35);                       // approaching a model limit
  assert.equal(fable(warn).status, 'hot');
  assert.ok(fable(warn).heat >= 0.6);
  assert.equal(warn.power, 'normal');

  const cap = at('model-cap', 30);                         // model limit reached: local fire only
  assert.equal(fable(cap).status, 'fire');
  assert.equal(fable(cap).powered, false);
  assert.equal(cap.power, 'normal');
  assert.ok(cap.machines.filter((m) => m.modelKey !== 'fable').every((m) => m.powered), 'other machines stay operational');
  assert.ok(cap.residents.some((r) => r.modelKey === 'fable' && r.blocked));

  const trip = at('session-cap', 30);                      // session limit: switchboard trips
  assert.equal(trip.switchboard.status, 'tripped');
  assert.equal(trip.power, 'pitstop');
  assert.ok(trip.machines.every((m) => m.status === 'pitstop'));
  assert.ok(trip.switchboard.limit.resetInMs > 0, 'pit stop has a reset countdown');

  const hot = at('weekly-warn', 40);                       // weekly limit approaching
  assert.ok(['hot', 'critical'].includes(hot.reactor.status));
  assert.ok(hot.reactor.heat >= 0.6);
  assert.equal(hot.power, 'normal');

  const melt = at('weekly-cap', 30);                       // weekly limit reached
  assert.equal(melt.reactor.status, 'meltdown');
  assert.equal(melt.power, 'emergency');
  assert.ok(melt.machines.every((m) => m.status === 'emergency'));
  assert.equal(melt.alerts[0].level, 'critical');
});

test('backup generator keeps machines turning on extra usage credits', () => {
  const s = derive(scenarioSnapshot('generator', 30, NOW));
  assert.equal(s.power, 'pitstop');
  assert.equal(s.generator.present, true);
  assert.equal(s.generator.running, true);
  assert.ok(s.machines.every((m) => m.powered));
  assert.ok(s.alerts.some((a) => a.scope === 'generator'));
  const none = derive(scenarioSnapshot('session-cap', 30, NOW));
  assert.equal(none.generator.present, false);
});

test('machines without a reported allowance get no heat of their own', () => {
  const s = derive(scenarioSnapshot('calm', 20, NOW));
  const haiku = s.machines.find((m) => m.modelKey === 'haiku');
  assert.equal(haiku.limit, null);
  assert.equal(haiku.heat, 0);
});

test('missing or stale telemetry is reported, never shown as zero', () => {
  const snap = scenarioSnapshot('calm', 20, NOW);
  const none = derive({ ...snap, limits: { at: null, stale: true, error: 'probe failed', rows: [], extra: null } });
  assert.equal(none.telemetry.known, false);
  assert.equal(none.switchboard.limit, null);
  assert.equal(none.reactor.limit, null);
  assert.equal(none.power, 'normal');
  assert.ok(none.alerts.some((a) => a.scope === 'telemetry'));
  const stale = derive({ ...snap, limits: { ...snap.limits, stale: true, at: NOW - 10 * MIN } }, { now: NOW });
  assert.equal(stale.telemetry.stale, true);
  assert.equal(stale.switchboard.limit.stale, true);
  assert.ok(stale.alerts.some((a) => a.id === 'telemetry:stale'));
});

test('diffStates: the tour fires each warning, limit and reset exactly once', () => {
  const counts = {};
  let prev = null;
  for (let t = 0; t < 124; t += 0.25) {
    const s = derive(scenarioSnapshot('tour', t, NOW + t * 1000));
    for (const e of diffStates(prev, s)) {
      if (e.type.startsWith('limit_')) {
        const k = `${e.type}:${e.scope}`;
        counts[k] = (counts[k] ?? 0) + 1;
      }
    }
    prev = s;
  }
  for (const scope of ['model', 'session', 'weekly']) {
    assert.equal(counts[`limit_reached:${scope}`], 1, `limit_reached:${scope} ${JSON.stringify(counts)}`);
    assert.equal(counts[`limit_reset:${scope}`], 1, `limit_reset:${scope} ${JSON.stringify(counts)}`);
    assert.ok(counts[`limit_warning:${scope}`] >= 1, `limit_warning:${scope}`);
  }
});

test('diffStates: an agent that gets to work or stops to wait is an event; stopping to ask is the question alone', () => {
  const agent = (o) => ({ id: 'a', sessionId: 'a', parentId: null, kind: 'main', name: 'a', model: 'claude-sonnet-5-5', modelKey: 'sonnet', status: 'working', activity: 'code', startedAt: NOW - HOUR, lastActiveAt: NOW, ...o });
  const stateOf = (...agents) => derive({ v: 1, at: NOW, source: 'live', limits: { at: NOW, stale: false, rows: [] }, models: [], agents }, { now: NOW });
  const working = stateOf(agent({})), waiting = stateOf(agent({ status: 'waiting', activity: 'idle' }));
  const turns = (from, to) => diffStates(from, to).filter((e) => /^agent_(started|stopped|asked|left|arrived)$/.test(e.type));
  assert.deepEqual(turns(working, waiting), [{ type: 'agent_stopped', id: 'a' }]);
  assert.deepEqual(turns(waiting, working), [{ type: 'agent_started', id: 'a' }]);
  assert.deepEqual(turns(working, working), []);
  assert.deepEqual(turns(waiting, waiting), []);
  const question = { id: 'toolu_q', at: NOW, items: [{ header: 'Go', question: 'Go on?', multiSelect: false, options: [{ label: 'Yes', description: null }] }] };
  const asking = stateOf(agent({ status: 'waiting', activity: 'idle', question }));
  assert.deepEqual(turns(working, asking), [{ type: 'agent_asked', id: 'a' }], 'it stopped to ask: one event, not two');
  assert.deepEqual(turns(asking, working), [{ type: 'agent_started', id: 'a' }], 'answered: back to work');
  // arriving and leaving have their own events: a newcomer does not also "start", a finished one does not "stop"
  assert.deepEqual(turns(null, working), [{ type: 'agent_arrived', id: 'a' }]);
  assert.deepEqual(turns(stateOf(), working), [{ type: 'agent_arrived', id: 'a' }]);
  assert.deepEqual(turns(working, stateOf(agent({ status: 'done', finishedAt: NOW }))), [{ type: 'agent_left', id: 'a' }]);
});

test('diffStates: arrivals, departures and model changes', () => {
  const a = derive(scenarioSnapshot('calm', 1, NOW));
  const first = diffStates(null, a);
  assert.ok(first.every((e) => e.type === 'agent_arrived'));
  assert.equal(first.length, a.residents.length);
  const b = derive(scenarioSnapshot('calm', 10, NOW + 9000));
  const arrived = diffStates(a, b).filter((e) => e.type === 'agent_arrived').map((e) => e.id);
  assert.ok(arrived.length >= 2);
  // the map-the-codebase subagent finishes at t=27
  const c = derive(scenarioSnapshot('calm', 26, NOW + 25_000));
  const d = derive(scenarioSnapshot('calm', 28, NOW + 27_000));
  assert.ok(diffStates(c, d).some((e) => e.type === 'agent_left' && /map/.test(e.id)));
  // the foreman changes model at t=68
  const e = derive(scenarioSnapshot('calm', 67, NOW + 66_000));
  const f = derive(scenarioSnapshot('calm', 69, NOW + 68_000));
  assert.ok(diffStates(e, f).some((x) => x.type === 'agent_model_changed' && x.id === 'sim-main-1' && x.to === 'opus'));
});

test('a real-looking reset is detected even when the reset time lags behind', () => {
  const snap = scenarioSnapshot('calm', 20, NOW);
  const withSession = (percent, resetsAt) => ({ ...snap, limits: { ...snap.limits, rows: snap.limits.rows.map((r) => (r.id === 'session' ? { ...r, percent, resetsAt } : r)) } });
  const before = derive(withSession(97, NOW + 30_000), { now: NOW });
  // reading after the window rolled over, but the plan still reports the old (now past) reset time
  const after = derive(withSession(1, NOW + 30_000), { now: NOW + 90_000 });
  assert.ok(diffStates(before, after).some((e) => e.type === 'limit_reset' && e.scope === 'session'));
  // a one-point wobble is not a reset
  const wobble = derive(withSession(96, NOW + 30_000), { now: NOW + 1000 });
  assert.equal(diffStates(before, wobble).filter((e) => e.type === 'limit_reset').length, 0);
});

test('speedOf', () => {
  assert.equal(speedOf({ input: 0, output: 0, cacheRead: 0 }, 0), 0);
  assert.equal(speedOf({ input: 0, output: 0, cacheRead: 0 }, 2), 0.25);
  const slow = speedOf({ input: 10, output: 50, cacheRead: 0 }, 1), fast = speedOf({ input: 500, output: 5000, cacheRead: 2_000_000 }, 3);
  assert.ok(fast > slow && fast <= 1);
});

test('placement: working at the machine, waiting for input in the control room, inactive in the lounge', () => {
  const agent = (o) => ({ sessionId: o.id, parentId: null, kind: 'main', name: o.id, model: 'claude-fable-5-2', modelKey: 'fable', status: 'working', activity: 'code', startedAt: NOW - 5 * HOUR, lastActiveAt: NOW, ...o });
  const models = ['fable', 'opus'].map((key) => ({ key, label: key, design: key, style: {}, tokens: {}, rate: {}, activeAgents: 0 }));
  const s = derive({ v: 1, at: NOW, source: 'live', limits: { at: NOW, stale: false, rows: [] }, models, agents: [
    agent({ id: 'boss' }),
    agent({ id: 'boss:sub', sessionId: 'boss', parentId: 'boss', kind: 'sub', model: 'claude-opus-5-5', modelKey: 'opus' }),
    agent({ id: 'between', status: 'waiting', activity: 'idle', lastActiveAt: NOW - 50 * MIN }),
    agent({ id: 'old', status: 'waiting', activity: 'idle', lastActiveAt: NOW - 61 * MIN }),
    agent({ id: 'hung', status: 'working', lastActiveAt: NOW - 2 * HOUR }),
    // Quiet itself, but its subagent is busy: the session is alive.
    agent({ id: 'waits', status: 'working', activity: 'delegate', lastActiveAt: NOW - 2 * HOUR }),
    agent({ id: 'waits:sub', sessionId: 'waits', parentId: 'waits', kind: 'sub', lastActiveAt: NOW - MIN }),
  ] }, { now: NOW });
  const by = Object.fromEntries(s.residents.map((r) => [r.id, r]));
  const place = Object.fromEntries(s.residents.map((r) => [r.id, r.place]));
  assert.deepEqual(place, { boss: 'machine', 'boss:sub': 'machine', between: 'control', old: 'lounge', hung: 'lounge', waits: 'machine', 'waits:sub': 'machine' });
  assert.deepEqual(s.machines.find((m) => m.modelKey === 'fable').residentIds, ['boss', 'waits', 'waits:sub'], 'working foremen are posted at their machine');
  assert.deepEqual(s.machines.find((m) => m.modelKey === 'opus').residentIds, ['boss:sub']);
  assert.deepEqual([by.between.stale, by.between.icon, by.old.stale, by.old.icon, by.hung.stale, by.hung.icon], [false, 'zzz', true, 'zzz', true, 'zzz']);
  assert.equal(by.hung.blocked, false);
});

test('a session idle for more than 24 hours leaves the shelter, subagents and all', () => {
  const at = (quietMs, o = {}) => ({ id: 'old', sessionId: 'old', parentId: null, kind: 'main', name: 'old', model: 'claude-opus-5-5', modelKey: 'opus', status: 'waiting', activity: 'idle', startedAt: NOW - 3 * DAY, lastActiveAt: NOW - quietMs, ...o });
  const sub = (quietMs) => ({ ...at(quietMs), id: 'old:s', parentId: 'old', kind: 'sub', status: 'working', activity: 'code' });
  const ids = (agents) => derive({ v: 1, at: NOW, source: 'live', limits: { at: NOW, stale: false, rows: [] }, models: [], agents }, { now: NOW }).residents.map((r) => r.id);

  assert.deepEqual(ids([at(DAY - MIN)]), ['old'], 'just under a day: still in the lounge');
  assert.deepEqual(ids([at(DAY + MIN)]), [], 'just over a day: gone');
  assert.deepEqual(ids([at(DAY + MIN), sub(DAY + 2 * MIN)]), [], 'its subagents go with it');
  assert.deepEqual(ids([at(DAY + MIN), sub(5 * MIN)]), ['old', 'old:s'], 'a subagent still at work keeps the session in the shelter');
  assert.deepEqual(ids([at(DAY + MIN, { status: 'working', lastActiveAt: NOW })]), ['old'], 'back as soon as it works again');
  assert.deepEqual(ids([at(MIN), sub(DAY + MIN)]), ['old'], 'a subagent silent for a day (killed, never finished) is dropped on its own');
  assert.deepEqual(ids([at(DAY + MIN, { status: 'working' })]), [], 'a session marked busy but silent for a day is gone too');
});
