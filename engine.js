// AirBell engine — classroom CO2 mass-balance model, ventilation-plan
// optimizer, and sensor-CSV calibration. Pure functions, no DOM.
// Runs in the browser and under Node (tests).
//
// Model: well-mixed single zone. For a segment with constant air-change rate
// (ACH) and constant CO2 generation G, concentration follows the analytic
// solution of  V dC/dt = G + Q (C_out - C),  Q = ACH * V / 3600  [m3/s]
//   C(t) = C_ss + (C0 - C_ss) * exp(-Q t / V),  C_ss = C_out + G/Q * 1e6 [ppm]
// Concentration is monotonic within a segment, so the day's peak and the
// minutes above any threshold are computed analytically from segment
// endpoints and threshold-crossing times — not by sampling.

(function (root) {
  'use strict';

  var ACTIVITIES = {
    quiet:  { label: 'Quiet lesson (seated, listening)', co2Lps: 0.0040 },
    talking:{ label: 'Group work (talking)',             co2Lps: 0.0060 },
    active: { label: 'Active / PE / music',              co2Lps: 0.0090 }
  };

  var THRESHOLDS = [800, 1000, 1500];
  // Disruption price of a mid-lesson micro-break, in m3-of-fresh-air
  // equivalents per micro-break minute per lesson. Stated in the app.
  var DISRUPTION_M3_PER_MIN = 25;

  function generationM3s(p, peopleFactor) {
    return p.people * (peopleFactor == null ? 1 : peopleFactor) *
           p.co2PerPersonLps * 1e-3; // m3/s of CO2
  }

  // Concentration after `seg.minutes` starting from c0.
  // seg: {minutes, ach, peopleFactor}
  function segmentEnd(c0, seg, p) {
    var V = p.volumeM3;
    var G = generationM3s(p, seg.peopleFactor);
    var Q = seg.ach * V / 3600;       // m3/s of fresh air
    var t = seg.minutes * 60;
    if (Q < 1e-9) {
      return c0 + (G / V) * t * 1e6; // sealed room: linear rise
    }
    var css = p.outdoorPpm + (G / Q) * 1e6;
    return css + (c0 - css) * Math.exp(-Q * t / V);
  }

  // Minutes within one segment spent strictly above `threshold`, solved
  // analytically from the crossing time. c0/c1 are segment endpoint values.
  function segmentMinutesAbove(c0, c1, seg, p, threshold) {
    var above0 = c0 > threshold, above1 = c1 > threshold;
    if (above0 && above1) return seg.minutes;
    if (!above0 && !above1) return 0;
    var tCross; // minutes from segment start where C = threshold
    if (seg.ach < 1e-9) {
      var slope = generationM3s(p, seg.peopleFactor) / p.volumeM3 * 1e6 * 60; // ppm/min
      if (Math.abs(slope) < 1e-12) return above0 ? seg.minutes : 0;
      tCross = (threshold - c0) / slope;
    } else {
      var Q = seg.ach * p.volumeM3 / 3600;
      var css = p.outdoorPpm + (generationM3s(p, seg.peopleFactor) / Q) * 1e6;
      // C(t) = css + (c0-css) exp(-ach*t/60), t in minutes
      tCross = -(60 / seg.ach) * Math.log((threshold - css) / (c0 - css));
    }
    if (!(tCross >= 0)) tCross = 0;
    if (tCross > seg.minutes) tCross = seg.minutes;
    return above0 ? tCross : seg.minutes - tCross;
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

  // Simulate a day. Peak and minutesAbove are analytic (segment endpoints /
  // crossing times). opts.points === false skips building the per-minute
  // chart points — the optimizer uses that lightweight path for candidates.
  // Returns {points, peak, peakMin, minutesAbove:{800,1000,1500},
  //          airExchangeM3, endPpm, totalMin}
  function simulateDay(p, plan, opts) {
    var wantPoints = !opts || opts.points !== false;
    var segs = daySegments(p, plan);
    var c = p.initialPpm;
    var minute = 0;
    var points = wantPoints ? [{ min: 0, ppm: c }] : null;
    var peak = c, peakMin = 0;
    var above = { 800: 0, 1000: 0, 1500: 0 };
    var airExchange = 0;
    segs.forEach(function (seg) {
      var cEnd = segmentEnd(c, seg, p);
      THRESHOLDS.forEach(function (th) {
        above[th] += segmentMinutesAbove(c, cEnd, seg, p, th);
      });
      if (wantPoints) {
        var whole = Math.floor(seg.minutes);
        for (var s = 1; s <= whole; s++) {
          points.push({ min: minute + s,
            ppm: segmentEnd(c, { minutes: s, ach: seg.ach, peopleFactor: seg.peopleFactor }, p) });
        }
        if (seg.minutes - whole > 1e-9) {
          points.push({ min: minute + seg.minutes, ppm: cEnd });
        }
      }
      minute += seg.minutes;
      c = cEnd;
      if (c > peak) { peak = c; peakMin = minute; }
      airExchange += seg.ach * p.volumeM3 * (seg.minutes / 60); // m3 of outdoor air
    });
    return { points: points, peak: peak, peakMin: peakMin, minutesAbove: above,
             airExchangeM3: airExchange, endPpm: c, totalMin: minute };
  }

  // Steady-state ACH needed to hold `targetPpm` with everyone present.
  function requiredAch(p, targetPpm) {
    var G = generationM3s(p, 1);
    var headroom = (targetPpm - p.outdoorPpm) / 1e6;
    if (headroom <= 0) return Infinity;
    var Q = G / headroom;
    return Q * 3600 / p.volumeM3;
  }

  // Minutes from a fresh room (initialPpm) until CO2 crosses `threshold`
  // during a lesson at `ach`. Infinity if it never crosses.
  function timeToThreshold(p, ach, threshold) {
    var V = p.volumeM3;
    var G = generationM3s(p, 1);
    var Q = ach * V / 3600;
    if (p.initialPpm >= threshold) return 0;
    if (Q < 1e-9) return ((threshold - p.initialPpm) / 1e6) * V / G / 60;
    var css = p.outdoorPpm + (G / Q) * 1e6;
    if (css <= threshold) return Infinity;
    var t = -(V / Q) * Math.log((css - threshold) / (css - p.initialPpm));
    return t / 60;
  }

  // Heating/cooling energy to condition the exchanged air, kWh.
  // rho*cp for air ≈ 1.2 kg/m3 * 1005 J/(kg·K). No heat recovery assumed.
  function conditioningKwh(airExchangeM3, deltaT) {
    return airExchangeM3 * 1.2 * 1005 * Math.abs(deltaT) / 3.6e6;
  }

  var LESSON_FRACTIONS = []; // of windowAch, floored at baseAch
  for (var f = 0; f <= 20; f++) LESSON_FRACTIONS.push(f / 20);
  var MICRO_OPTIONS = [0, 2, 3, 5];

  function effectiveLessonAch(p, fraction) {
    return Math.max(p.baseAch, fraction * p.windowAch);
  }

  // Constrained optimization over a discrete plan grid:
  //   minimize    airExchangeM3 + DISRUPTION_M3_PER_MIN * microMin * lessons
  //   subject to  simulated peak <= targetPpm        (strict, no tolerance)
  // Grid: lesson opening 0-100% in 5% steps x break ventilation in 2-min
  // steps x micro-break 0/2/3/5 min. If no grid plan satisfies the peak
  // constraint, return the lowest-peak plan found (feasible: false).
  // This is an exhaustive search over the stated grid, not a claim of a
  // continuous global optimum.
  function optimizePlan(p, targetPpm) {
    var best = null;
    var candidates = 0;
    var breakOptions = [];
    for (var b = 0; b <= p.breakMin; b += 2) breakOptions.push(b);
    if (breakOptions[breakOptions.length - 1] !== p.breakMin) breakOptions.push(p.breakMin);

    LESSON_FRACTIONS.forEach(function (frac) {
      var lessonAch = effectiveLessonAch(p, frac);
      breakOptions.forEach(function (breakVentMin) {
        MICRO_OPTIONS.forEach(function (microMin) {
          if (microMin >= p.lessonMin) return;
          candidates++;
          var plan = { lessonAch: lessonAch, lessonFraction: frac,
                       breakVentMin: breakVentMin, microMin: microMin };
          var sim = simulateDay(p, plan, { points: false });
          var feasible = sim.peak <= targetPpm;
          var cost = sim.airExchangeM3 + microMin * p.lessons * DISRUPTION_M3_PER_MIN;
          var cand = { plan: plan, sim: sim, feasible: feasible, cost: cost };
          if (!best) { best = cand; return; }
          if (feasible && !best.feasible) { best = cand; return; }
          if (!feasible && best.feasible) return;
          if (feasible) { if (cost < best.cost) best = cand; }
          else if (sim.peak < best.sim.peak - 0.5 ||
                   (Math.abs(sim.peak - best.sim.peak) <= 0.5 && cost < best.cost)) best = cand;
        });
      });
    });
    // Re-simulate the winner with chart points for display.
    best.sim = simulateDay(p, best.plan);
    best.candidates = candidates;
    return best;
  }

  // Clock-time action list for a plan: [{offsetMin, type, lesson}] where
  // type is lesson-start / micro-start / micro-end / break-vent-start /
  // break-vent-end / day-end. The UI turns these into words and times.
  function buildSchedule(p, plan) {
    var actions = [];
    var t = 0;
    for (var i = 0; i < p.lessons; i++) {
      actions.push({ offsetMin: t, type: 'lesson-start', lesson: i });
      if (plan.microMin > 0) {
        var before = (p.lessonMin - plan.microMin) / 2;
        actions.push({ offsetMin: t + before, type: 'micro-start', lesson: i });
        actions.push({ offsetMin: t + before + plan.microMin, type: 'micro-end', lesson: i });
      }
      t += p.lessonMin;
      if (i < p.lessons - 1) {
        if (plan.breakVentMin > 0 && p.breakMin > 0) {
          actions.push({ offsetMin: t, type: 'break-vent-start', lesson: i });
          if (plan.breakVentMin < p.breakMin) {
            actions.push({ offsetMin: t + plan.breakVentMin, type: 'break-vent-end', lesson: i });
          }
        }
        t += p.breakMin;
      }
    }
    actions.push({ offsetMin: t, type: 'day-end', lesson: p.lessons - 1 });
    return actions;
  }

  // Sensitivity of a fixed plan to ±30% swings in the three least-certain
  // inputs. Lesson ACH is re-derived from the opening fraction so a change
  // in window strength or leakage flows through the same physical plan.
  function sensitivity(p, plan, targetPpm) {
    function peakWith(mutate) {
      var q = Object.assign({}, p);
      mutate(q);
      var pl = { lessonAch: effectiveLessonAch(q, plan.lessonFraction),
                 lessonFraction: plan.lessonFraction,
                 breakVentMin: plan.breakVentMin, microMin: plan.microMin };
      return simulateDay(q, pl, { points: false }).peak;
    }
    var rows = [
      { key: 'generation', label: 'CO2 generation per person',
        low: peakWith(function (q) { q.co2PerPersonLps *= 0.7; }),
        high: peakWith(function (q) { q.co2PerPersonLps *= 1.3; }) },
      { key: 'leakage', label: 'Closed-window leakage (base ACH)',
        low: peakWith(function (q) { q.baseAch *= 0.7; }),
        high: peakWith(function (q) { q.baseAch *= 1.3; }) },
      { key: 'window', label: 'Window strength (full-open ACH)',
        low: peakWith(function (q) { q.windowAch *= 0.7; }),
        high: peakWith(function (q) { q.windowAch *= 1.3; }) }
    ];
    var worst = peakWith(function (q) {
      q.co2PerPersonLps *= 1.3; q.windowAch *= 0.7; q.baseAch *= 0.7;
    });
    var bestCase = peakWith(function (q) {
      q.co2PerPersonLps *= 0.7; q.windowAch *= 1.3; q.baseAch *= 1.3;
    });
    return { rows: rows, worstPeak: worst, bestPeak: bestCase,
             holdsTargetInWorstCase: worst <= targetPpm };
  }

  // ---- Sensor CSV calibration -------------------------------------------
  // Parse "time,ppm" lines. Time may be a clock time (8:50 / 08:50:00) or
  // minutes since the school day start. Header / junk lines are skipped.
  // Returns [{min, ppm}] sorted by min, min relative to p.startMin for
  // clock times. Readings before the day start are dropped.
  function parseCsvReadings(text, startMin) {
    var out = [];
    String(text || '').split(/\r?\n/).forEach(function (line) {
      var parts = line.split(/[,;\t]/).map(function (s) { return s.trim(); });
      if (parts.length < 2) return;
      var ppm = parseFloat(parts[parts.length - 1]);
      if (!isFinite(ppm) || ppm < 300 || ppm > 10000) return;
      var tRaw = parts.slice(0, parts.length - 1).join(' ');
      var min = null;
      var clock = tRaw.match(/(\d{1,2}):(\d{2})(?::(\d{2}))?/);
      if (clock) {
        min = (+clock[1]) * 60 + (+clock[2]) + (+(clock[3] || 0)) / 60 - startMin;
      } else {
        var num = parseFloat(tRaw);
        if (isFinite(num)) min = num;
      }
      if (min == null || min < 0) return;
      out.push({ min: min, ppm: ppm });
    });
    out.sort(function (a, b) { return a.min - b.min; });
    // De-duplicate identical timestamps (keep the last).
    var dedup = [];
    out.forEach(function (r) {
      if (dedup.length && Math.abs(dedup[dedup.length - 1].min - r.min) < 1e-9) {
        dedup[dedup.length - 1] = r;
      } else dedup.push(r);
    });
    return dedup;
  }

  // Measurement-day plan assumed while the sensor was logging:
  //  'breaks' — windows closed in lessons, fully open for whole breaks
  //  'closed' — windows closed all day (window ACH not identifiable)
  function measurementPlan(p, pattern) {
    return { lessonAch: p.baseAch,
             breakVentMin: pattern === 'breaks' ? p.breakMin : 0,
             microMin: 0 };
  }

  // Predicted ppm at each reading time, starting from the first reading as
  // the initial condition (so an unknown starting level does not bias fit).
  function predictReadings(p, pattern, readings) {
    var segs = daySegments(p, measurementPlan(p, pattern));
    var bounds = []; // {start, end, seg}
    var t = 0;
    segs.forEach(function (seg) {
      bounds.push({ start: t, end: t + seg.minutes, seg: seg });
      t += seg.minutes;
    });
    var preds = [];
    var c = readings[0].ppm;
    var curMin = readings[0].min;
    var si = 0;
    readings.forEach(function (r, idx) {
      if (idx === 0) { preds.push(c); return; }
      while (curMin < r.min - 1e-9) {
        while (si < bounds.length && bounds[si].end <= curMin + 1e-9) si++;
        if (si >= bounds.length) { curMin = r.min; break; }
        var stepEnd = Math.min(bounds[si].end, r.min);
        var seg = bounds[si].seg;
        c = segmentEnd(c, { minutes: stepEnd - curMin, ach: seg.ach,
                            peopleFactor: seg.peopleFactor }, p);
        curMin = stepEnd;
      }
      preds.push(c);
    });
    return preds;
  }

  function fitRmse(p, pattern, readings, baseAch, windowAch) {
    var q = Object.assign({}, p, { baseAch: baseAch, windowAch: windowAch });
    var preds = predictReadings(q, pattern, readings);
    var sse = 0;
    for (var i = 0; i < readings.length; i++) {
      var d = preds[i] - readings[i].ppm;
      sse += d * d;
    }
    return Math.sqrt(sse / readings.length);
  }

  // Least-squares fit of leakage ACH and full-open window ACH to sensor
  // readings, by coarse grid search plus two local refinement rounds.
  // Returns {baseAch, windowAch, rmse, n, windowIdentifiable} or null when
  // there are too few readings to fit.
  function fitCalibration(p, pattern, readings) {
    if (!readings || readings.length < 6) return null;
    var windowIdentifiable = pattern === 'breaks' && p.breakMin > 0 && p.lessons > 1;
    var best = null;
    function consider(baseAch, windowAch) {
      if (baseAch < 0.02 || baseAch > 4 || windowAch < 0.5 || windowAch > 30) return;
      var rmse = fitRmse(p, pattern, readings, baseAch, windowAch);
      if (!best || rmse < best.rmse) {
        best = { baseAch: baseAch, windowAch: windowAch, rmse: rmse };
      }
    }
    var baseStep = 0.1, winStep = 0.5;
    for (var b = 0.1; b <= 3.001; b += baseStep) {
      if (windowIdentifiable) {
        for (var w = 1; w <= 20.001; w += winStep) consider(b, w);
      } else {
        consider(b, p.windowAch);
      }
    }
    for (var round = 0; round < 3; round++) {
      baseStep /= 5; winStep /= 5;
      var cb = best.baseAch, cw = best.windowAch;
      for (var db = -5; db <= 5; db++) {
        if (windowIdentifiable) {
          for (var dw = -5; dw <= 5; dw++) consider(cb + db * baseStep, cw + dw * winStep);
        } else {
          consider(cb + db * baseStep, cw);
        }
      }
    }
    return { baseAch: best.baseAch, windowAch: best.windowAch, rmse: best.rmse,
             n: readings.length, windowIdentifiable: windowIdentifiable };
  }

  // Synthetic sensor log for trying calibration without a real sensor:
  // readings every 5 minutes from a known "true" room, with small
  // deterministic pseudo-noise (seeded LCG) so the demo is reproducible.
  function syntheticReadings(p, pattern, trueBaseAch, trueWindowAch, noisePpm, seed) {
    var q = Object.assign({}, p, { baseAch: trueBaseAch, windowAch: trueWindowAch });
    var total = p.lessons * p.lessonMin + (p.lessons - 1) * p.breakMin;
    var times = [];
    for (var t = 0; t <= total; t += 5) times.push({ min: t, ppm: 0 });
    times[0].ppm = p.initialPpm;
    var preds = predictReadings(q, pattern, times);
    var s = (seed == null ? 12345 : seed) >>> 0;
    function rand() { // LCG, returns [-1, 1)
      s = (s * 1664525 + 1013904223) >>> 0;
      return (s / 4294967296) * 2 - 1;
    }
    return times.map(function (r, i) {
      var noise = i === 0 ? 0 : rand() * (noisePpm || 0);
      return { min: r.min, ppm: Math.round(preds[i] + noise) };
    });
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
    DISRUPTION_M3_PER_MIN: DISRUPTION_M3_PER_MIN,
    segmentEnd: segmentEnd,
    segmentMinutesAbove: segmentMinutesAbove,
    daySegments: daySegments,
    simulateDay: simulateDay,
    requiredAch: requiredAch,
    timeToThreshold: timeToThreshold,
    conditioningKwh: conditioningKwh,
    effectiveLessonAch: effectiveLessonAch,
    optimizePlan: optimizePlan,
    buildSchedule: buildSchedule,
    sensitivity: sensitivity,
    parseCsvReadings: parseCsvReadings,
    fitCalibration: fitCalibration,
    syntheticReadings: syntheticReadings,
    defaultParams: defaultParams
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.AirBell = api;
})(typeof window !== 'undefined' ? window : globalThis);
