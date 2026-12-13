// Run: node tests/engine.test.js
const assert = require('assert');
const E = require('../engine.js');
let passed = 0;
function check(name, fn) { fn(); passed++; console.log('ok -', name); }
const p = E.defaultParams();

// Mirror of the UI presets in app.js.
const PRESETS = {
  typical:  { people: 32, volumeM3: 210, activity: 'quiet',   lessons: 6, lessonMin: 50, breakMin: 10, windowAch: 8 },
  crowded:  { people: 48, volumeM3: 180, activity: 'quiet',   lessons: 4, lessonMin: 60, breakMin: 10, windowAch: 6 },
  tutoring: { people: 8,  volumeM3: 60,  activity: 'talking', lessons: 4, lessonMin: 60, breakMin: 10, windowAch: 5 },
  lab:      { people: 28, volumeM3: 260, activity: 'active',  lessons: 5, lessonMin: 55, breakMin: 10, windowAch: 10 }
};
function presetParams(name) {
  const pr = PRESETS[name];
  return Object.assign(E.defaultParams(), pr,
    { co2PerPersonLps: E.ACTIVITIES[pr.activity].co2Lps });
}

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

check('timeToThreshold matches simulation (9:07 headline: 17.0 min after 8:50)', () => {
  const t = E.timeToThreshold(p, p.baseAch, 1000);
  const c = E.segmentEnd(p.initialPpm, { minutes: t, ach: p.baseAch, peopleFactor: 1 }, p);
  assert.ok(Math.abs(c - 1000) < 0.5, 't=' + t + ' c=' + c);
  assert.ok(Math.abs(t - 17.0) < 0.1, 'crossing at ' + t + ' min, expected ~17.0 (9:07)');
});

check('headline numbers: closed 2,918 / breaks-only 1,999 / plan 966, 333/303/0 min above 1,000', () => {
  const closed = E.simulateDay(p, { lessonAch: p.baseAch, breakVentMin: 0, microMin: 0 });
  const breaks = E.simulateDay(p, { lessonAch: p.baseAch, breakVentMin: p.breakMin, microMin: 0 });
  const opt = E.optimizePlan(p, 1000);
  assert.strictEqual(Math.round(closed.peak), 2918);
  assert.strictEqual(Math.round(breaks.peak), 1999);
  assert.strictEqual(Math.round(opt.sim.peak), 966);
  assert.strictEqual(Math.round(closed.minutesAbove[1000]), 333);
  assert.strictEqual(Math.round(breaks.minutesAbove[1000]), 303);
  assert.strictEqual(opt.sim.minutesAbove[1000], 0);
  assert.ok(opt.feasible && opt.sim.peak <= 1000, 'peak ' + opt.sim.peak);
  assert.strictEqual(opt.candidates, 504); // 21 openings x 6 break options x 4 micro options
});

check('analytic minutesAbove matches fine-grained sampling', () => {
  const plan = { lessonAch: p.baseAch, breakVentMin: p.breakMin, microMin: 0 };
  const sim = E.simulateDay(p, plan);
  // Brute force at 0.01-min steps via segmentEnd on each segment.
  let brute = 0;
  let c = p.initialPpm;
  E.daySegments(p, plan).forEach(seg => {
    for (let t = 0.01; t <= seg.minutes + 1e-9; t += 0.01) {
      const ct = E.segmentEnd(c, { minutes: t, ach: seg.ach, peopleFactor: seg.peopleFactor }, p);
      if (ct > 1000) brute += 0.01;
    }
    c = E.segmentEnd(c, seg, p);
  });
  assert.ok(Math.abs(brute - sim.minutesAbove[1000]) < 0.2,
    'brute ' + brute + ' vs analytic ' + sim.minutesAbove[1000]);
});

check('lightweight simulation (no points) matches full simulation', () => {
  const plan = { lessonAch: 3.2, breakVentMin: 4, microMin: 3 };
  const full = E.simulateDay(p, plan);
  const light = E.simulateDay(p, plan, { points: false });
  assert.strictEqual(light.points, null);
  assert.ok(Math.abs(full.peak - light.peak) < 1e-9);
  assert.ok(Math.abs(full.minutesAbove[1000] - light.minutesAbove[1000]) < 1e-9);
  assert.ok(Math.abs(full.airExchangeM3 - light.airExchangeM3) < 1e-9);
});

check('optimizer respects tighter target with more air (strict feasibility)', () => {
  const o800 = E.optimizePlan(p, 800);
  const o1500 = E.optimizePlan(p, 1500);
  assert.ok(o800.feasible && o800.sim.peak <= 800, 'peak ' + o800.sim.peak);
  assert.ok(o1500.feasible && o1500.sim.peak <= 1500, 'peak ' + o1500.sim.peak);
  assert.ok(o800.sim.airExchangeM3 > o1500.sim.airExchangeM3);
});

check('science lab preset: plan truly inside 1,000 ppm target (no tolerance fudge)', () => {
  const lab = presetParams('lab');
  const opt = E.optimizePlan(lab, 1000);
  assert.ok(opt.feasible, 'expected a feasible plan');
  assert.ok(opt.sim.peak <= 1000, 'peak ' + opt.sim.peak);
  assert.strictEqual(opt.sim.minutesAbove[1000], 0);
});

check('all presets x targets: feasible implies peak <= target, display numbers consistent', () => {
  Object.keys(PRESETS).forEach(name => {
    const q = presetParams(name);
    [800, 1000, 1500].forEach(target => {
      const opt = E.optimizePlan(q, target);
      if (opt.feasible) {
        assert.ok(opt.sim.peak <= target,
          name + ' target ' + target + ' peak ' + opt.sim.peak);
      } else {
        assert.ok(opt.sim.peak > target,
          name + ' target ' + target + ' infeasible but peak ' + opt.sim.peak);
      }
      if (opt.sim.peak <= 1000) assert.strictEqual(opt.sim.minutesAbove[1000], 0);
      if (opt.sim.minutesAbove[1000] > 0) assert.ok(opt.sim.peak > 1000);
    });
  });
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
  // Headline: default plan costs ~18.2 kWh/day extra vs closed at dT=15.
  const closed = E.simulateDay(p, { lessonAch: p.baseAch, breakVentMin: 0, microMin: 0 });
  const opt = E.optimizePlan(p, 1000);
  const kwh = E.conditioningKwh(opt.sim.airExchangeM3 - closed.airExchangeM3, 15);
  assert.ok(Math.abs(kwh - 18.2) < 0.1, 'kwh ' + kwh);
});

check('bell schedule has clock-consistent actions', () => {
  const opt = E.optimizePlan(p, 1000); // half-open lessons, 2-min break bursts
  const sched = E.buildSchedule(p, opt.plan);
  assert.strictEqual(sched[0].offsetMin, 0);
  assert.strictEqual(sched[0].type, 'lesson-start');
  const vent = sched.find(a => a.type === 'break-vent-start');
  assert.strictEqual(vent.offsetMin, 50); // 9:40, end of lesson 1
  const ventEnd = sched.find(a => a.type === 'break-vent-end');
  assert.strictEqual(ventEnd.offsetMin, 52);
  const last = sched[sched.length - 1];
  assert.strictEqual(last.type, 'day-end');
  assert.strictEqual(last.offsetMin, 350);
  for (let i = 1; i < sched.length; i++) {
    assert.ok(sched[i].offsetMin >= sched[i - 1].offsetMin, 'schedule not sorted');
  }
});

check('sensitivity: adverse swings raise the peak, favourable swings lower it', () => {
  const opt = E.optimizePlan(p, 1000);
  const s = E.sensitivity(p, opt.plan, 1000);
  const gen = s.rows.find(r => r.key === 'generation');
  const win = s.rows.find(r => r.key === 'window');
  assert.ok(gen.high > opt.sim.peak && gen.low < opt.sim.peak);
  assert.ok(win.low > opt.sim.peak && win.high < opt.sim.peak);
  assert.ok(s.worstPeak > opt.sim.peak && s.bestPeak < opt.sim.peak);
  assert.strictEqual(s.holdsTargetInWorstCase, s.worstPeak <= 1000);
});

check('CSV parser handles clock times, headers and junk', () => {
  const csv = 'time,ppm\n8:50,452\n09:00,700\n9:10:00, 905\nbad,line\n10:00,1200\n';
  const r = E.parseCsvReadings(csv, p.startMin);
  assert.strictEqual(r.length, 4);
  assert.strictEqual(r[0].min, 0);
  assert.strictEqual(r[1].min, 10);
  assert.strictEqual(r[3].ppm, 1200);
  const mins = E.parseCsvReadings('0,450\n5,620\n', p.startMin);
  assert.strictEqual(mins.length, 2);
  assert.strictEqual(mins[1].min, 5);
});

check('calibration recovers true leakage and window ACH from clean synthetic data', () => {
  const readings = E.syntheticReadings(p, 'breaks', 0.6, 9, 0, 42);
  const fit = E.fitCalibration(p, 'breaks', readings);
  assert.ok(fit, 'fit returned null');
  assert.ok(Math.abs(fit.baseAch - 0.6) < 0.05, 'baseAch ' + fit.baseAch);
  assert.ok(Math.abs(fit.windowAch - 9) < 0.25, 'windowAch ' + fit.windowAch);
  assert.ok(fit.rmse < 2, 'rmse ' + fit.rmse);
  assert.strictEqual(fit.windowIdentifiable, true);
});

check('calibration recovers parameters from noisy synthetic data (RMSE reported)', () => {
  const readings = E.syntheticReadings(p, 'breaks', 0.6, 9, 15, 42);
  const fit = E.fitCalibration(p, 'breaks', readings);
  assert.ok(Math.abs(fit.baseAch - 0.6) < 0.15, 'baseAch ' + fit.baseAch);
  assert.ok(Math.abs(fit.windowAch - 9) < 0.75, 'windowAch ' + fit.windowAch);
  assert.ok(fit.rmse > 3 && fit.rmse < 20, 'rmse ' + fit.rmse);
});

check('calibration with closed windows fits leakage only, says window ACH is not identifiable', () => {
  const readings = E.syntheticReadings(p, 'closed', 0.5, 9, 10, 7);
  const fit = E.fitCalibration(p, 'closed', readings);
  assert.ok(Math.abs(fit.baseAch - 0.5) < 0.1, 'baseAch ' + fit.baseAch);
  assert.strictEqual(fit.windowIdentifiable, false);
  assert.strictEqual(E.fitCalibration(p, 'breaks', readings.slice(0, 3)), null);
});

check('robust plan holds target in combined +/-30% worst case (normal plan worst = 1,428)', () => {
  const normal = E.optimizePlan(p, 1000);
  assert.strictEqual(Math.round(normal.worstPeak), 1428);
  assert.ok(normal.worstPeak > 1000, 'normal plan should not survive worst case');
  const robust = E.optimizeRobustPlan(p, 1000);
  assert.strictEqual(robust.feasible, true);
  assert.ok(robust.worstPeak <= 1000, 'robust worst ' + robust.worstPeak);
  assert.strictEqual(Math.round(robust.worstPeak), 990);
  assert.strictEqual(Math.round(robust.sim.peak), 730);
  assert.ok(robust.sim.airExchangeM3 > normal.sim.airExchangeM3, 'robustness costs air');
  const extraKwh = E.conditioningKwh(robust.sim.airExchangeM3 - normal.sim.airExchangeM3, 15);
  assert.ok(Math.abs(extraKwh - 16.9) < 0.2, 'extra kWh ' + extraKwh);
});

check('robust plan reports infeasible honestly when even full-open cannot guarantee target', () => {
  const robust800 = E.optimizeRobustPlan(p, 800);
  assert.strictEqual(robust800.feasible, false);
  assert.ok(robust800.worstPeak > 800);
  assert.strictEqual(Math.round(robust800.worstPeak), 928);
});

check('long break (lunch) extends the day, schedule and segments consistently', () => {
  const q = Object.assign({}, p, { longBreakAfter: 3, longBreakMin: 45 });
  assert.strictEqual(E.dayLengthMin(q), 350 - 10 + 45);
  assert.strictEqual(E.gapAfter(q, 2), 45);
  assert.strictEqual(E.gapAfter(q, 1), 10);
  const opt = E.optimizePlan(q, 1000);
  assert.strictEqual(opt.sim.totalMin, E.dayLengthMin(q));
  const sched = E.buildSchedule(q, opt.plan);
  const lunch = sched.find(a => a.longBreak && a.type === 'break-vent-start');
  assert.ok(lunch, 'long-break vent action missing');
  assert.strictEqual(lunch.offsetMin, 3 * 50 + 2 * 10); // after lesson 3
  for (let i = 1; i < sched.length; i++) assert.ok(sched[i].offsetMin >= sched[i - 1].offsetMin);
  // A long ventilated lunch cannot hurt vs the same plan without it.
  const simLong = E.simulateDay(q, opt.plan);
  assert.ok(simLong.peak <= 1000 || !opt.feasible);
});

check('long-break ventilation is in the search grid (options up to the longest gap)', () => {
  const q = Object.assign({}, p, { longBreakAfter: 3, longBreakMin: 45 });
  const robust = E.optimizeRobustPlan(q, 1000);
  // 21 openings x 24 break options (0..44 in 2-min steps, plus 45) x 4 micro.
  assert.strictEqual(robust.candidates, 2016);
  assert.ok(robust.plan.breakVentMin > q.breakMin,
    'robust plan should use the long break, got ' + robust.plan.breakVentMin);
  assert.strictEqual(robust.feasible, true);
  assert.ok(robust.worstPeak <= 1000, 'robust worst ' + robust.worstPeak);
  // Default (no long break) grid is unchanged.
  assert.strictEqual(E.optimizePlan(p, 1000).candidates, 504);
});

check('windowAch below leakage is floored: opening never ventilates less than closed', () => {
  const q = Object.assign({}, p, { baseAch: 2, windowAch: 1 });
  assert.strictEqual(E.fullOpenAch(q), 2);
  assert.strictEqual(E.effectiveLessonAch(q, 1), 2);
  assert.strictEqual(E.effectiveLessonAch(q, 0), 2);
  const segs = E.daySegments(q, { lessonAch: E.effectiveLessonAch(q, 0.5), breakVentMin: 10, microMin: 3 });
  segs.forEach(seg => assert.ok(seg.ach >= 2 - 1e-9, 'segment ach ' + seg.ach));
});

check('calibration: first-lesson-only log cannot identify window ACH', () => {
  const full = E.syntheticReadings(p, 'breaks', 0.6, 9, 0, 42);
  const firstLesson = full.filter(r => r.min <= p.lessonMin);
  assert.ok(firstLesson.length >= 6);
  const fit = E.fitCalibration(p, 'breaks', firstLesson);
  assert.strictEqual(fit.windowIdentifiable, false);
  assert.strictEqual(E.windowObserved(p, 'breaks', firstLesson), false);
  assert.strictEqual(E.windowObserved(p, 'breaks', full), true);
});

check('calibration decimates per-second logs to a bounded fit size', () => {
  const dense = [];
  for (let i = 0; i <= 5000; i++) dense.push({ min: i / 60, ppm: 450 + i / 10 });
  const dec = E.decimateReadings(dense);
  assert.ok(dec.length <= E.MAX_FIT_READINGS);
  assert.strictEqual(dec[0].min, 0);
  assert.strictEqual(dec[dec.length - 1].min, dense[dense.length - 1].min);
  const readings = E.syntheticReadings(p, 'breaks', 0.6, 9, 15, 42);
  const many = [];
  readings.forEach(r => { for (let k = 0; k < 60; k++) many.push({ min: r.min + k / 60, ppm: r.ppm }); });
  const fit = E.fitCalibration(p, 'breaks', many);
  assert.strictEqual(fit.n, many.length);
  assert.ok(fit.nUsed <= E.MAX_FIT_READINGS, 'nUsed ' + fit.nUsed);
  assert.ok(Math.abs(fit.baseAch - 0.6) < 0.2, 'baseAch ' + fit.baseAch);
});

check('clock formatting wraps past midnight, never 24:20', () => {
  assert.strictEqual(E.formatClock(8 * 60 + 50, 17), '9:07');
  assert.strictEqual(E.formatClock(23 * 60 + 50, 30), '0:20 (+1d)');
  assert.strictEqual(E.formatClock(0, 0), '0:00');
});

check('ICS folding keeps every line within 75 octets (RFC 5545)', () => {
  const line = 'DESCRIPTION:' + 'AirBell plan — open windows about half during every lesson. '.repeat(6) + '日本語テキスト'.repeat(10);
  const folded = E.foldIcsLine(line);
  folded.split('\r\n').forEach(l => {
    assert.ok(Buffer.byteLength(l, 'utf8') <= 75, 'line ' + Buffer.byteLength(l, 'utf8') + ' octets');
  });
  assert.strictEqual(folded.replace(/\r\n /g, ''), line);
  assert.strictEqual(E.foldIcsLine('SUMMARY:short'), 'SUMMARY:short');
});

check('all presets x targets x robust on/off: feasibility claims are consistent', () => {
  Object.keys(PRESETS).forEach(name => {
    const q = presetParams(name);
    [800, 1000, 1500].forEach(target => {
      const normal = E.optimizePlan(q, target);
      const robust = E.optimizeRobustPlan(q, target);
      assert.strictEqual(normal.feasible, normal.sim.peak <= target, name + ' ' + target);
      assert.strictEqual(robust.feasible, robust.worstPeak <= target, name + ' robust ' + target);
      assert.ok(robust.worstPeak <= normal.worstPeak + 0.5,
        name + ' ' + target + ': robust worst ' + robust.worstPeak + ' > normal worst ' + normal.worstPeak);
      if (robust.feasible) assert.ok(robust.sim.peak <= target);
    });
  });
});


console.log(passed + ' tests passed');
