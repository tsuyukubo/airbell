// Run: node tests/engine.test.js
const assert = require('assert');
const E = require('../engine.js');
let passed = 0;
function check(name, fn) { fn(); passed++; console.log('ok -', name); }
const p = E.defaultParams();

check('sealed room rises linearly', () => {
  const c = E.segmentEnd(420, { minutes: 60, ach: 0, peopleFactor: 1 }, p);
  const expected = 420 + (p.people * p.co2PerPersonLps * 1e-3 / p.volumeM3) * 3600 * 1e6;
  assert.ok(Math.abs(c - expected) < 1e-6);
});

check('segment approaches steady state', () => {
  const c = E.segmentEnd(420, { minutes: 100000, ach: 2, peopleFactor: 1 }, p);
  const css = p.outdoorPpm + (p.people * p.co2PerPersonLps * 1e-3) / (2 * p.volumeM3 / 3600) * 1e6;
  assert.ok(Math.abs(c - css) < 0.01);
});

check('empty ventilated room decays toward outdoor', () => {
  const c = E.segmentEnd(2000, { minutes: 30, ach: 8, peopleFactor: 0 }, p);
  assert.ok(c > p.outdoorPpm && c < 600, 'got ' + c);
});

check('requiredAch holds target at steady state', () => {
  const ach = E.requiredAch(p, 1000);
  const c = E.segmentEnd(450, { minutes: 100000, ach, peopleFactor: 1 }, p);
  assert.ok(Math.abs(c - 1000) < 0.5, 'got ' + c);
});

check('timeToThreshold matches simulation', () => {
  const t = E.timeToThreshold(p, p.baseAch, 1000);
  const c = E.segmentEnd(p.initialPpm, { minutes: t, ach: p.baseAch, peopleFactor: 1 }, p);
  assert.ok(Math.abs(c - 1000) < 0.5, 't=' + t + ' c=' + c);
});

check('closed day peaks far above breaks-only, which peaks above optimized', () => {
  const closed = E.simulateDay(p, { lessonAch: p.baseAch, breakVentMin: 0, microMin: 0 });
  const breaks = E.simulateDay(p, { lessonAch: p.baseAch, breakVentMin: p.breakMin, microMin: 0 });
  const opt = E.optimizePlan(p, 1000);
  assert.ok(closed.peak > breaks.peak, closed.peak + ' vs ' + breaks.peak);
  assert.ok(breaks.peak > opt.sim.peak);
  assert.ok(opt.feasible && opt.sim.peak <= 1001, 'peak ' + opt.sim.peak);
});

check('optimizer respects tighter target with more air', () => {
  const o800 = E.optimizePlan(p, 800);
  const o1500 = E.optimizePlan(p, 1500);
  assert.ok(o800.sim.peak <= 801);
  assert.ok(o1500.sim.peak <= 1501);
  assert.ok(o800.sim.airExchangeM3 > o1500.sim.airExchangeM3);
});

check('optimizer reports infeasible honestly', () => {
  const hard = Object.assign({}, p, { people: 60, volumeM3: 60, windowAch: 2 });
  const opt = E.optimizePlan(hard, 800);
  assert.strictEqual(opt.feasible, false);
  assert.ok(opt.sim.peak > 800);
});

check('day length and points are consistent', () => {
  const sim = E.simulateDay(p, { lessonAch: 2, breakVentMin: 5, microMin: 3 });
  assert.strictEqual(sim.totalMin, p.lessons * p.lessonMin + (p.lessons - 1) * p.breakMin);
  assert.strictEqual(sim.points[sim.points.length - 1].min, sim.totalMin);
});

check('conditioning energy scales with volume and deltaT', () => {
  assert.ok(Math.abs(E.conditioningKwh(1000, 10) - 3.35) < 0.01);
  assert.strictEqual(E.conditioningKwh(1000, 0), 0);
});

console.log(passed + ' tests passed');
