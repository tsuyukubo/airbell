// AirBell engine — classroom CO2 mass-balance model + ventilation-plan optimizer.
// Pure functions, no DOM. Runs in the browser and under Node (tests).
//
// Model: well-mixed single zone. For a segment with constant air-change rate
// (ACH) and constant CO2 generation G, concentration follows the analytic
// solution of  V dC/dt = G + Q (C_out - C),  Q = ACH * V / 3600  [m3/s]
//   C(t) = C_ss + (C0 - C_ss) * exp(-Q t / V),  C_ss = C_out + G/Q * 1e6 [ppm]

(function (root) {
  'use strict';

  var ACTIVITIES = {
    quiet:  { label: 'Quiet lesson (seated, listening)', co2Lps: 0.0040 },
    talking:{ label: 'Group work (talking)',             co2Lps: 0.0060 },
    active: { label: 'Active / PE / music',              co2Lps: 0.0090 }
  };

  function segmentEnd(c0, seg, p) {
    // seg: {minutes, ach, peopleFactor}  p: params (see simulateDay)
    var V = p.volumeM3;
    var G = p.people * (seg.peopleFactor == null ? 1 : seg.peopleFactor) *
            p.co2PerPersonLps * 1e-3; // m3/s of CO2
    var Q = seg.ach * V / 3600;       // m3/s of fresh air
    var t = seg.minutes * 60;
    if (Q < 1e-9) {
      return c0 + (G / V) * t * 1e6; // sealed room: linear rise
    }
    var css = p.outdoorPpm + (G / Q) * 1e6;
    return css + (c0 - css) * Math.exp(-Q * t / V);
  }

  // Build the segment list for one school day under a ventilation plan.
  // plan: {lessonAch, breakVentMin, microMin} — microMin is a mid-lesson
  // full-open burst (0 = none), centred in the lesson.
  function daySegments(p, plan) {
    var segs = [];
    for (var i = 0; i < p.lessons; i++) {
      if (plan.microMin > 0) {
        var before = (p.lessonMin - plan.microMin) / 2;
        segs.push({ kind: 'lesson', lesson: i, minutes: before, ach: plan.lessonAch, peopleFactor: 1 });
        segs.push({ kind: 'micro', lesson: i, minutes: plan.microMin, ach: p.windowAch, peopleFactor: 1 });
        segs.push({ kind: 'lesson', lesson: i, minutes: p.lessonMin - before - plan.microMin, ach: plan.lessonAch, peopleFactor: 1 });
      } else {
        segs.push({ kind: 'lesson', lesson: i, minutes: p.lessonMin, ach: plan.lessonAch, peopleFactor: 1 });
      }
      if (i < p.lessons - 1) {
        var vent = Math.min(plan.breakVentMin, p.breakMin);
        if (vent > 0) segs.push({ kind: 'break-vent', lesson: i, minutes: vent, ach: p.windowAch, peopleFactor: p.breakPeopleFactor });
        if (p.breakMin - vent > 0) segs.push({ kind: 'break', lesson: i, minutes: p.breakMin - vent, ach: p.baseAch, peopleFactor: p.breakPeopleFactor });
      }
    }
    return segs;
  }

  // Simulate a day minute-by-minute (analytic within each segment).
  // Returns {points:[{min, ppm}], peak, peakMin, minutesAbove:{800,1000,1500},
  //          airExchangeM3, endPpm}
  function simulateDay(p, plan) {
    var segs = daySegments(p, plan);
    var c = p.initialPpm;
    var minute = 0;
    var points = [{ min: 0, ppm: c }];
    var peak = c, peakMin = 0;
    var above = { 800: 0, 1000: 0, 1500: 0 };
    var airExchange = 0;
    segs.forEach(function (seg) {
      var whole = Math.floor(seg.minutes);
      var frac = seg.minutes - whole;
      var steps = [];
      for (var s = 0; s < whole; s++) steps.push(1);
      if (frac > 1e-9) steps.push(frac);
      steps.forEach(function (dt) {
        c = segmentEnd(c, { minutes: dt, ach: seg.ach, peopleFactor: seg.peopleFactor }, p);
        minute += dt;
        points.push({ min: minute, ppm: c });
        if (c > peak) { peak = c; peakMin = minute; }
        [800, 1000, 1500].forEach(function (th) { if (c > th) above[th] += dt; });
      });
      airExchange += seg.ach * p.volumeM3 * (seg.minutes / 60); // m3 of outdoor air
    });
    return { points: points, peak: peak, peakMin: peakMin, minutesAbove: above,
             airExchangeM3: airExchange, endPpm: c, totalMin: minute };
  }

  // Steady-state ACH needed to hold `targetPpm` with everyone present.
  function requiredAch(p, targetPpm) {
    var G = p.people * p.co2PerPersonLps * 1e-3;
    var headroom = (targetPpm - p.outdoorPpm) / 1e6;
    if (headroom <= 0) return Infinity;
    var Q = G / headroom;
    return Q * 3600 / p.volumeM3;
  }

  // Minutes from a fresh room (initialPpm) until CO2 crosses `threshold`
  // during a lesson at `ach`. Infinity if it never crosses.
  function timeToThreshold(p, ach, threshold) {
    var V = p.volumeM3;
    var G = p.people * p.co2PerPersonLps * 1e-3;
    var Q = ach * V / 3600;
    if (p.initialPpm >= threshold) return 0;
    if (Q < 1e-9) return ((threshold - p.initialPpm) / 1e6) * V / G / 60;
    var css = p.outdoorPpm + (G / Q) * 1e6;
    if (css <= threshold) return Infinity;
    var t = -(V / Q) * Math.log((css - threshold) / (css - p.initialPpm));
    return t / 60;
  }

  // Heating/cooling energy to condition the exchanged air, kWh.
  // rho*cp for air ≈ 1.2 kg/m3 * 1005 J/(kg·K).
  function conditioningKwh(airExchangeM3, deltaT) {
    return airExchangeM3 * 1.2 * 1005 * Math.abs(deltaT) / 3.6e6;
  }

  var LESSON_FRACTIONS = []; // of windowAch, floored at baseAch
  for (var f = 0; f <= 20; f++) LESSON_FRACTIONS.push(f / 20);
  var MICRO_OPTIONS = [0, 2, 3, 5];

  // Search plans: lesson window opening × break ventilation × micro-break.
  // Objective: keep the day's peak at/under target while minimising total
  // air exchange (energy) plus a disruption penalty per micro-break minute.
  // If no plan reaches the target, return the lowest-peak plan found.
  function optimizePlan(p, targetPpm) {
    var best = null;
    var breakOptions = [];
    for (var b = 0; b <= p.breakMin; b += 2) breakOptions.push(b);
    if (breakOptions[breakOptions.length - 1] !== p.breakMin) breakOptions.push(p.breakMin);

    LESSON_FRACTIONS.forEach(function (frac) {
      var lessonAch = Math.max(p.baseAch, frac * p.windowAch);
      breakOptions.forEach(function (breakVentMin) {
        MICRO_OPTIONS.forEach(function (microMin) {
          if (microMin >= p.lessonMin) return;
          var plan = { lessonAch: lessonAch, lessonFraction: frac,
                       breakVentMin: breakVentMin, microMin: microMin };
          var sim = simulateDay(p, plan);
          var feasible = sim.peak <= targetPpm + 1; // 1 ppm tolerance
          var cost = sim.airExchangeM3 + microMin * p.lessons * 25; // disruption ~25 m3-equiv/min
          var cand = { plan: plan, sim: sim, feasible: feasible, cost: cost };
          if (!best) { best = cand; return; }
          if (feasible && !best.feasible) { best = cand; return; }
          if (!feasible && best.feasible) return;
          if (feasible) { if (cost < best.cost) best = cand; }
          else if (sim.peak < best.sim.peak - 1 ||
                   (Math.abs(sim.peak - best.sim.peak) <= 1 && cost < best.cost)) best = cand;
        });
      });
    });
    return best;
  }

  function defaultParams() {
    return {
      people: 32,
      volumeM3: 210,          // ~8.5 m × 8 m × 3.1 m classroom
      co2PerPersonLps: ACTIVITIES.quiet.co2Lps,
      outdoorPpm: 420,
      initialPpm: 450,
      baseAch: 0.8,           // closed windows / infiltration + door leakage
      windowAch: 8,           // windows fully open, cross-ventilation
      lessons: 6,
      lessonMin: 50,
      breakMin: 10,
      breakPeopleFactor: 0.3, // most students leave during breaks
      startMin: 8 * 60 + 50   // 08:50
    };
  }

  var api = {
    ACTIVITIES: ACTIVITIES,
    segmentEnd: segmentEnd,
    daySegments: daySegments,
    simulateDay: simulateDay,
    requiredAch: requiredAch,
    timeToThreshold: timeToThreshold,
    conditioningKwh: conditioningKwh,
    optimizePlan: optimizePlan,
    defaultParams: defaultParams
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.AirBell = api;
})(typeof window !== 'undefined' ? window : globalThis);
