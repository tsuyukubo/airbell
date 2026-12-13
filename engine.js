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
  // equivalents per micro-break minute per lesson. This is an arbitrary
  // planning weight chosen by the author (not a measured quantity); it is
  // stated in the app so users can judge it. Likewise the window-ACH
  // estimator's effective air speeds in the UI are rules of thumb.
  var DISRUPTION_M3_PER_MIN = 25;

  // Full-open window ACH, floored at closed-window leakage: opening the
  // windows can never ventilate *less* than leaving them shut, so a
  // contradictory windowAch < baseAch input cannot produce a plan that
  // prefers closing windows during a ventilation burst.
  function fullOpenAch(p) { return Math.max(p.windowAch, p.baseAch); }

  // Minutes in the gap after lesson i (0-based). One gap may be a long
  // break (e.g. lunch): p.longBreakAfter is the 1-based lesson number
  // after which the long break falls (0 = none) and p.longBreakMin its
  // length, replacing the normal break. During any break, breakPeopleFactor
  // of the class is assumed to stay in the room (conservative for lunch),
  // and the plan's break ventilation runs for its first minutes.
  function gapAfter(p, i) {
    if (i >= p.lessons - 1) return 0;
    if (p.longBreakAfter && p.longBreakAfter === i + 1) {
      return Math.max(0, p.longBreakMin || 0);
    }
    return p.breakMin;
  }
  function isLongBreakAfter(p, i) {
    return !!(p.longBreakAfter && p.longBreakAfter === i + 1 && i < p.lessons - 1);
  }
  function dayLengthMin(p) {
    var total = p.lessons * p.lessonMin;
    for (var i = 0; i < p.lessons - 1; i++) total += gapAfter(p, i);
    return total;
  }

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
        segs.push({ kind: 'micro', lesson: i, minutes: plan.microMin, ach: fullOpenAch(p), peopleFactor: 1 });
        segs.push({ kind: 'lesson', lesson: i, minutes: p.lessonMin - before - plan.microMin, ach: plan.lessonAch, peopleFactor: 1 });
      } else {
        segs.push({ kind: 'lesson', lesson: i, minutes: p.lessonMin, ach: plan.lessonAch, peopleFactor: 1 });
      }
      if (i < p.lessons - 1) {
        var gap = gapAfter(p, i);
        var vent = Math.min(plan.breakVentMin, gap);
        if (vent > 0) segs.push({ kind: 'break-vent', lesson: i, minutes: vent, ach: fullOpenAch(p), peopleFactor: p.breakPeopleFactor, longBreak: isLongBreakAfter(p, i) });
        if (gap - vent > 0) segs.push({ kind: 'break', lesson: i, minutes: gap - vent, ach: p.baseAch, peopleFactor: p.breakPeopleFactor, longBreak: isLongBreakAfter(p, i) });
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

  // Lesson-time ACH for an opening fraction: max(base, fraction x full-open).
  // At fraction 0 this is exactly the leakage rate; small fractions whose
  // product is below leakage therefore change nothing (which is also why
  // the leakage row of the sensitivity table barely moves when lessons
  // already run with windows partly open).
  function effectiveLessonAch(p, fraction) {
    return Math.max(p.baseAch, fraction * fullOpenAch(p));
  }

  // Constrained optimization over a discrete plan grid:
  //   minimize    airExchangeM3 + DISRUPTION_M3_PER_MIN * microMin * lessons
  //   subject to  simulated peak <= targetPpm        (strict, no tolerance)
  // Grid: lesson opening 0-100% in 5% steps x break ventilation in 2-min
  // steps (up to the longest gap, so a long lunch break can be ventilated
  // for longer than a regular break; each gap is ventilated for its first
  // min(breakVentMin, gap) minutes) x micro-break 0/2/3/5 min. If no grid
  // plan satisfies the peak
  // constraint, return the lowest-peak plan found (feasible: false).
  // This is an exhaustive search over the stated grid, not a claim of a
  // continuous global optimum.
  // Combined +/-30% worst case: generation +30%, leakage -30%, window
  // strength -30% at once. This is the single dominant adverse corner
  // (each input moved in the direction that raises the peak), so checking
  // it covers the whole +/-30% box for peak purposes.
  function worstCaseParams(p) {
    return Object.assign({}, p, {
      co2PerPersonLps: p.co2PerPersonLps * 1.3,
      baseAch: p.baseAch * 0.7,
      windowAch: p.windowAch * 0.7
    });
  }
  // Peak of a fixed physical plan (opening fraction etc.) under worst-case
  // parameters; lesson ACH is re-derived from the fraction.
  function worstCasePeak(p, plan) {
    var q = worstCaseParams(p);
    var pl = { lessonAch: effectiveLessonAch(q, plan.lessonFraction),
               lessonFraction: plan.lessonFraction,
               breakVentMin: plan.breakVentMin, microMin: plan.microMin };
    return simulateDay(q, pl, { points: false }).peak;
  }

  function searchPlans(p, targetPpm, robust) {
    var best = null;
    var candidates = 0;
    // Break-ventilation options run up to the longest actual gap:
    // max(breakMin, longBreakMin) when a long break is enabled, otherwise
    // just breakMin (so the default grid stays 504 candidates). A chosen
    // breakVentMin longer than a regular break simply ventilates that
    // break in full — daySegments caps each gap at min(vent, gap).
    var maxGap = p.breakMin;
    for (var gi = 0; gi < p.lessons - 1; gi++) maxGap = Math.max(maxGap, gapAfter(p, gi));
    var breakOptions = [];
    for (var b = 0; b <= maxGap; b += 2) breakOptions.push(b);
    if (breakOptions[breakOptions.length - 1] !== maxGap) breakOptions.push(maxGap);

    LESSON_FRACTIONS.forEach(function (frac) {
      var lessonAch = effectiveLessonAch(p, frac);
      breakOptions.forEach(function (breakVentMin) {
        MICRO_OPTIONS.forEach(function (microMin) {
          if (microMin >= p.lessonMin) return;
          candidates++;
          var plan = { lessonAch: lessonAch, lessonFraction: frac,
                       breakVentMin: breakVentMin, microMin: microMin };
          var sim = simulateDay(p, plan, { points: false });
          // Robust mode: feasibility is judged on the worst-case peak,
          // while cost stays the nominal air-exchange-plus-disruption cost.
          var worstPeak = robust ? worstCasePeak(p, plan) : null;
          var judgePeak = robust ? worstPeak : sim.peak;
          var feasible = judgePeak <= targetPpm;
          var cost = sim.airExchangeM3 + microMin * p.lessons * DISRUPTION_M3_PER_MIN;
          var cand = { plan: plan, sim: sim, feasible: feasible, cost: cost,
                       worstPeak: worstPeak, robust: !!robust,
                       nominalFeasible: sim.peak <= targetPpm };
          if (!best) { best = cand; return; }
          if (feasible && !best.feasible) { best = cand; return; }
          if (!feasible && best.feasible) return;
          if (feasible) { if (cost < best.cost) best = cand; }
          else {
            var bestJudge = robust ? best.worstPeak : best.sim.peak;
            if (judgePeak < bestJudge - 0.5 ||
                (Math.abs(judgePeak - bestJudge) <= 0.5 && cost < best.cost)) best = cand;
          }
        });
      });
    });
    // Re-simulate the winner with chart points for display.
    best.sim = simulateDay(p, best.plan);
    if (!robust) best.worstPeak = worstCasePeak(p, best.plan);
    best.candidates = candidates;
    return best;
  }

  function optimizePlan(p, targetPpm) { return searchPlans(p, targetPpm, false); }

  // Robust plan: cheapest plan (same cost function) whose peak still holds
  // the target in the combined +/-30% worst case above. feasible=false
  // means no grid plan can guarantee the target under that worst case;
  // the returned plan then minimises the worst-case peak instead.
  function optimizeRobustPlan(p, targetPpm) { return searchPlans(p, targetPpm, true); }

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
        var gap = gapAfter(p, i);
        if (plan.breakVentMin > 0 && gap > 0) {
          actions.push({ offsetMin: t, type: 'break-vent-start', lesson: i, longBreak: isLongBreakAfter(p, i) });
          if (plan.breakVentMin < gap) {
            actions.push({ offsetMin: t + plan.breakVentMin, type: 'break-vent-end', lesson: i, longBreak: isLongBreakAfter(p, i) });
          }
        } else if (isLongBreakAfter(p, i)) {
          actions.push({ offsetMin: t, type: 'long-break-start', lesson: i, longBreak: true });
        }
        t += gap;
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
    var worst = worstCasePeak(p, plan);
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
    var maxGap = p.breakMin;
    for (var i = 0; i < p.lessons - 1; i++) maxGap = Math.max(maxGap, gapAfter(p, i));
    return { lessonAch: p.baseAch,
             breakVentMin: pattern === 'breaks' ? maxGap : 0,
             microMin: 0 };
  }

  // Window ACH is identifiable only if the readings actually observe a
  // break-ventilation interval: some consecutive pair of readings must
  // span at least 2 minutes of a vent segment (or sit inside one). A log
  // covering only the first lesson, however clean, says nothing about
  // window strength and must not produce a confident window estimate.
  function windowObserved(p, pattern, readings) {
    if (pattern !== 'breaks' || !readings || readings.length < 2) return false;
    var segs = daySegments(p, measurementPlan(p, pattern));
    var vents = [], t = 0;
    segs.forEach(function (seg) {
      if (seg.kind === 'break-vent') vents.push({ start: t, end: t + seg.minutes });
      t += seg.minutes;
    });
    if (!vents.length) return false;
    for (var i = 1; i < readings.length; i++) {
      var a = readings[i - 1].min, b = readings[i].min;
      for (var j = 0; j < vents.length; j++) {
        var overlap = Math.min(b, vents[j].end) - Math.max(a, vents[j].start);
        if (overlap >= 2) return true;
      }
    }
    return false;
  }

  // Cap the number of readings fed to the grid search (a per-second log
  // is ~5,000 points and would block the UI). Even decimation keeps the
  // first and last reading; the fit reports how many were used.
  var MAX_FIT_READINGS = 600;
  function decimateReadings(readings, max) {
    max = max || MAX_FIT_READINGS;
    if (!readings || readings.length <= max) return readings;
    var out = [];
    for (var i = 0; i < max; i++) {
      out.push(readings[Math.round(i * (readings.length - 1) / (max - 1))]);
    }
    return out;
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
    var nTotal = readings.length;
    readings = decimateReadings(readings);
    var windowIdentifiable = windowObserved(p, pattern, readings);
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
             n: nTotal, nUsed: readings.length,
             windowIdentifiable: windowIdentifiable };
  }

  // Synthetic sensor log for trying calibration without a real sensor:
  // readings every 5 minutes from a known "true" room, with small
  // deterministic pseudo-noise (seeded LCG) so the demo is reproducible.
  function syntheticReadings(p, pattern, trueBaseAch, trueWindowAch, noisePpm, seed) {
    var q = Object.assign({}, p, { baseAch: trueBaseAch, windowAch: trueWindowAch });
    var total = dayLengthMin(p);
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
      longBreakAfter: 0,      // 0 = no long break; else lesson number it follows
      longBreakMin: 45,       // long-break (lunch) length when enabled
      startMin: 8 * 60 + 50   // 08:50
    };
  }

  // Clock label for startMin + offset, wrapping past midnight with an
  // explicit next-day marker (never "24:20").
  function formatClock(startMin, offset) {
    var t = Math.round(startMin + offset);
    var days = Math.floor(t / 1440);
    var within = t - days * 1440;
    var h = Math.floor(within / 60), m = within % 60;
    return h + ':' + (m < 10 ? '0' : '') + m + (days > 0 ? ' (+' + days + 'd)' : '');
  }

  // RFC 5545 line folding: content lines must not exceed 75 octets;
  // continuation lines start with a single space. Folds on character
  // boundaries, counting UTF-8 octets.
  function utf8Octets(ch) {
    var code = ch.codePointAt(0);
    return code < 0x80 ? 1 : code < 0x800 ? 2 : code < 0x10000 ? 3 : 4;
  }
  function foldIcsLine(line) {
    var out = [], cur = '', octets = 0, limit = 75;
    for (var ch of String(line)) {
      var n = utf8Octets(ch);
      if (octets + n > limit) {
        out.push(cur);
        cur = ' ' + ch;
        octets = 1 + n;
        limit = 75;
      } else {
        cur += ch;
        octets += n;
      }
    }
    out.push(cur);
    return out.join('\r\n');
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
    fullOpenAch: fullOpenAch,
    gapAfter: gapAfter,
    isLongBreakAfter: isLongBreakAfter,
    dayLengthMin: dayLengthMin,
    optimizePlan: optimizePlan,
    optimizeRobustPlan: optimizeRobustPlan,
    worstCasePeak: worstCasePeak,
    worstCaseParams: worstCaseParams,
    windowObserved: windowObserved,
    decimateReadings: decimateReadings,
    MAX_FIT_READINGS: MAX_FIT_READINGS,
    formatClock: formatClock,
    foldIcsLine: foldIcsLine,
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
