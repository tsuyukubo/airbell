// AirBell UI — wires controls to the engine, draws the day chart, renders
// the bell schedule / trade-off / sensitivity tables, and handles the
// sensor-CSV calibration panel.
(function () {
  'use strict';
  var E = window.AirBell;
  var $ = function (id) { return document.getElementById(id); };

  var PRESETS = {
    typical:  { people: 32, volume: 210, activity: 'quiet',   lessons: 6, lessonMin: 50, breakMin: 10, windowAch: 8 },
    crowded:  { people: 48, volume: 180, activity: 'quiet',   lessons: 4, lessonMin: 60, breakMin: 10, windowAch: 6 },
    tutoring: { people: 8,  volume: 60,  activity: 'talking', lessons: 4, lessonMin: 60, breakMin: 10, windowAch: 5 },
    lab:      { people: 28, volume: 260, activity: 'active',  lessons: 5, lessonMin: 55, breakMin: 10, windowAch: 10 }
  };
  var target = 1000;
  var robustMode = false;
  var lastPlanText = '';
  var lastSchedule = [];   // [{offsetMin, text}]
  var lastFit = null;
  var bundleCache = { key: null, bundle: null };

  function fmt(n) { return Math.round(n).toLocaleString('en-US'); }
  function fmt1(n) { return (Math.round(n * 10) / 10).toLocaleString('en-US', { minimumFractionDigits: 1 }); }
  function clock(startMin, offset) { return E.formatClock(startMin, offset); }
  function openingWords(frac) {
    if (frac <= 0) return 'Keep windows closed';
    if (frac <= 0.2) return 'Crack the windows open a little (~' + Math.round(frac * 100) + '%)';
    if (frac <= 0.4) return 'Open windows about a quarter (~' + Math.round(frac * 100) + '%)';
    if (frac <= 0.65) return 'Open windows about half (~' + Math.round(frac * 100) + '%)';
    if (frac <= 0.85) return 'Open windows most of the way (~' + Math.round(frac * 100) + '%)';
    if (frac < 1) return 'Open windows almost fully (~' + Math.round(frac * 100) + '%)';
    return 'Open windows fully';
  }
  function lowerFirst(s) { return s.charAt(0).toLowerCase() + s.slice(1); }

  function readParams() {
    var p = E.defaultParams();
    p.people = +$('people').value;
    p.volumeM3 = +$('volume').value;
    p.co2PerPersonLps = E.ACTIVITIES[$('activity').value].co2Lps;
    p.lessons = +$('lessons').value;
    p.lessonMin = +$('lessonMin').value;
    p.breakMin = +$('breakMin').value;
    p.windowAch = +$('windowAch').value;
    p.baseAch = +$('baseAch').value;
    var startParts = String($('startTime').value || '08:50').split(':');
    if (startParts.length === 2 && isFinite(+startParts[0]) && isFinite(+startParts[1])) {
      p.startMin = (+startParts[0]) * 60 + (+startParts[1]);
    }
    p.longBreakAfter = +$('longBreakAfter').value;
    if (p.longBreakAfter >= p.lessons) p.longBreakAfter = 0; // no gap after last lesson
    p.longBreakMin = +$('longBreakMin').value;
    return p;
  }

  // Closed / breaks-only / optimized-for-each-target simulations depend only
  // on the room parameters (not on target choice or ΔT), so cache the whole
  // bundle: target and ΔT changes then re-render without re-optimizing.
  function getBundle(p) {
    var key = JSON.stringify(p);
    if (bundleCache.key === key) return bundleCache.bundle;
    var maxGap = p.breakMin;
    for (var gi = 0; gi < p.lessons - 1; gi++) maxGap = Math.max(maxGap, E.gapAfter(p, gi));
    var bundle = {
      closed: E.simulateDay(p, { lessonAch: p.baseAch, breakVentMin: 0, microMin: 0 }),
      breaks: E.simulateDay(p, { lessonAch: p.baseAch, breakVentMin: maxGap, microMin: 0 }),
      opts: {},
      robustOpts: {},
      sensitivity: {}
    };
    [800, 1000, 1500].forEach(function (t) {
      bundle.opts[t] = E.optimizePlan(p, t);
      bundle.robustOpts[t] = E.optimizeRobustPlan(p, t);
    });
    bundleCache = { key: key, bundle: bundle };
    return bundle;
  }

  function windowGuideEstimate(p) {
    var veff = $('winSides').value === 'cross' ? 0.12 : 0.05;
    var wind = { calm: 0.6, typical: 1, breezy: 1.6 }[$('winWind').value];
    var area = Math.max(0, +$('winArea').value || 0);
    return 3600 * veff * area / p.volumeM3 * wind;
  }

  function syncOutputs(p) {
    $('peopleOut').textContent = p.people + ' people';
    $('volumeOut').textContent = p.volumeM3 + ' m³';
    $('lessonsOut').textContent = p.lessons;
    $('lessonMinOut').textContent = p.lessonMin + ' min';
    $('breakMinOut').textContent = p.breakMin + ' min';
    $('windowAchOut').textContent = fmt1(p.windowAch) + ' ACH';
    $('baseAchOut').textContent = p.baseAch.toFixed(2) + ' ACH';
    $('deltaTOut').textContent = $('deltaT').value + ' °C';
    $('longBreakMinOut').textContent = $('longBreakMin').value + ' min';
    var warn = $('windowWarn');
    if (p.windowAch < p.baseAch) {
      warn.hidden = false;
      warn.textContent = 'Note: full-open window strength is below closed-window leakage, ' +
        'so ventilation bursts are treated as ' + fmt1(p.baseAch) + ' ACH (opening windows ' +
        'cannot ventilate less than leaving them shut). Check these two sliders.';
    } else warn.hidden = true;
    $('winEstimate').textContent = 'Estimated full-open strength for this room: ≈' +
      fmt1(windowGuideEstimate(p)) + ' ACH.';
  }

  function drawChart(p, series) {
    var canvas = $('chart');
    var dpr = window.devicePixelRatio || 1;
    var W = canvas.clientWidth, H = 340;
    canvas.width = W * dpr; canvas.height = H * dpr;
    canvas.style.height = H + 'px';
    var ctx = canvas.getContext('2d');
    ctx.scale(dpr, dpr);
    var padL = 52, padR = 14, padT = 14, padB = 30;
    var totalMin = series[0].sim.totalMin;
    var rawMax = Math.max.apply(null, series.map(function (s) { return s.sim.peak; }));
    // Adaptive grid step so the axis stays readable from a tutoring room
    // (~1,000 ppm peaks) to a crowded hall (~5,000+ ppm).
    var step = rawMax <= 1200 ? 200 : rawMax <= 2400 ? 500 :
               rawMax <= 6000 ? 1000 : rawMax <= 12000 ? 2000 : 5000;
    var yMax = Math.max(1200, Math.ceil(rawMax / step) * step);
    function X(min) { return padL + (W - padL - padR) * min / totalMin; }
    function Y(ppm) { return padT + (H - padT - padB) * (1 - ppm / yMax); }

    // lesson shading
    var t = 0;
    for (var i = 0; i < p.lessons; i++) {
      if (i % 2 === 0) { ctx.fillStyle = 'rgba(14,124,116,0.05)'; ctx.fillRect(X(t), padT, X(t + p.lessonMin) - X(t), H - padT - padB); }
      ctx.fillStyle = '#5b7371'; ctx.font = '11px system-ui';
      ctx.fillText('L' + (i + 1), X(t) + 4, padT + 12);
      if (E.isLongBreakAfter(p, i)) {
        ctx.fillText('long break', X(t + p.lessonMin) + 4, padT + 12);
      }
      t += p.lessonMin + E.gapAfter(p, i);
    }
    // gridlines + y labels
    ctx.font = '11px system-ui';
    for (var ppm = 0; ppm <= yMax; ppm += step) {
      ctx.strokeStyle = '#e2efec'; ctx.beginPath(); ctx.moveTo(padL, Y(ppm)); ctx.lineTo(W - padR, Y(ppm)); ctx.stroke();
      ctx.fillStyle = '#5b7371'; ctx.textAlign = 'right';
      ctx.fillText(fmt(ppm), padL - 6, Y(ppm) + 4);
    }
    ctx.textAlign = 'left';

    // threshold lines (selected target highlighted when it is 800)
    var lines = [[1000, '#d97706', '1,000 ppm'], [1500, '#c2410c', '1,500 ppm']];
    if (target === 800) lines.unshift([800, '#0e7c74', '800 ppm target']);
    lines.forEach(function (th) {
      if (th[0] > yMax) return;
      ctx.strokeStyle = th[1]; ctx.setLineDash([5, 5]);
      ctx.beginPath(); ctx.moveTo(padL, Y(th[0])); ctx.lineTo(W - padR, Y(th[0])); ctx.stroke();
      ctx.setLineDash([]);
      ctx.fillStyle = th[1]; ctx.fillText(th[2], W - padR - 70, Y(th[0]) - 5);
    });
    // x labels (clock times each lesson start + end)
    ctx.fillStyle = '#5b7371';
    t = 0;
    for (var j = 0; j < p.lessons; j++) {
      ctx.fillText(clock(p.startMin, t), X(t) - 12, H - 10);
      t += p.lessonMin + E.gapAfter(p, j);
    }
    ctx.fillText(clock(p.startMin, totalMin), X(totalMin) - 28, H - 10);
    // lines
    series.forEach(function (s) {
      ctx.strokeStyle = s.color; ctx.lineWidth = s.width; ctx.lineJoin = 'round';
      ctx.beginPath();
      s.sim.points.forEach(function (pt, idx) {
        if (idx === 0) ctx.moveTo(X(pt.min), Y(pt.ppm)); else ctx.lineTo(X(pt.min), Y(pt.ppm));
      });
      ctx.stroke();
      ctx.fillStyle = s.color;
      ctx.beginPath(); ctx.arc(X(s.sim.peakMin), Y(s.sim.peak), 4, 0, Math.PI * 2); ctx.fill();
    });
  }

  function scheduleRows(p, plan) {
    return E.buildSchedule(p, plan).map(function (a) {
      var text;
      switch (a.type) {
        case 'lesson-start':
          text = 'Lesson ' + (a.lesson + 1) + ' starts — ' + lowerFirst(openingWords(plan.lessonFraction));
          break;
        case 'micro-start':
          text = 'Air bell — open windows fully for ' + plan.microMin + ' min';
          break;
        case 'micro-end':
          text = 'Back to lesson setting — ' + lowerFirst(openingWords(plan.lessonFraction));
          break;
        case 'break-vent-start':
          text = (a.longBreak ? 'Long break (lunch) — open windows fully' : 'Break — open windows fully');
          break;
        case 'break-vent-end':
          text = (a.longBreak ? 'Long-break ventilation done — windows can close until the next lesson'
                              : 'Break ventilation done — windows can close until the next lesson');
          break;
        case 'long-break-start':
          text = 'Long break (lunch) — no ventilation needed under this plan';
          break;
        default:
          text = 'Lessons end — close windows';
      }
      return { offsetMin: a.offsetMin, time: clock(p.startMin, a.offsetMin), text: text };
    });
  }

  function planSummary(plan, p) {
    var parts = [Math.round(plan.lessonFraction * 100) + '% open in lessons'];
    if (plan.microMin > 0) parts.push(plan.microMin + '-min air bell mid-lesson');
    if (plan.breakVentMin <= 0) {
      parts.push('no break ventilation');
    } else if (p && p.longBreakAfter && plan.breakVentMin > p.breakMin) {
      // Each gap is ventilated for its first min(vent, gap) minutes: regular
      // breaks in full, the long break for its first breakVentMin minutes.
      parts.push('full-open regular breaks, first ' + plan.breakVentMin + ' min of long break');
    } else {
      parts.push(plan.breakVentMin + ' min full-open at breaks');
    }
    return parts.join(', ');
  }

  function render() {
    var p = readParams();
    syncOutputs(p);
    var bundle = getBundle(p);
    var closed = bundle.closed, breaks = bundle.breaks;
    var normalOpt = bundle.opts[target];
    var robustOpt = bundle.robustOpts[target];
    var opt = robustMode ? robustOpt : normalOpt;
    var plan = opt.plan, planSim = opt.sim;
    var deltaT = +$('deltaT').value;
    var tStale = E.timeToThreshold(p, p.baseAch, 1000);

    drawChart(p, [
      { sim: closed, color: '#c2410c', width: 2 },
      { sim: breaks, color: '#d97706', width: 2 },
      { sim: planSim, color: '#0e7c74', width: 3 }
    ]);

    $('heroTitle').innerHTML = isFinite(tStale)
      ? 'Your classroom air goes stale by ' + clock(p.startMin, tStale) + '.<br>' +
        '<span class="accent">AirBell rings before it does.</span>'
      : 'Your classroom air stays fresh in a closed room.<br>' +
        '<span class="accent">AirBell checks whether it really does.</span>';
    var planClass = opt.feasible ? 'good' : (planSim.peak <= 1500 ? 'mid' : 'bad');
    $('heroStats').innerHTML =
      '<div class="hero-stat"><b class="bad">' + (isFinite(tStale) ? clock(p.startMin, tStale) : '—') + '</b>when a closed room crosses 1,000 ppm</div>' +
      '<div class="hero-stat"><b class="bad">' + fmt(closed.peak) + ' ppm</b>peak with windows closed all day</div>' +
      '<div class="hero-stat"><b class="' + planClass + '">' + fmt(planSim.peak) + ' ppm</b>peak with the AirBell plan' +
      (robustMode ? ' (worst case ' + fmt(opt.worstPeak) + ' ppm)' : '') + '</div>';

    $('insight').textContent = breaks.peak > target
      ? 'Break-time bursts alone still peak at ' + fmt(breaks.peak) + ' ppm (' +
        fmt(breaks.minutesAbove[1000]) + ' min above 1,000) — the room re-fills faster than breaks can empty it. A steady trickle during lessons beats dramatic bursts.'
      : 'In this room, break-time bursts alone already hold the peak at ' + fmt(breaks.peak) + ' ppm. AirBell still checks whether a gentler plan uses less energy.';

    var extraKwh = E.conditioningKwh(Math.max(0, planSim.airExchangeM3 - closed.airExchangeM3), deltaT);
    $('kpis').innerHTML = [
      ['Closed peak', fmt(closed.peak) + ' ppm', fmt(closed.minutesAbove[1000]) + ' min above 1,000', 'bad'],
      ['Breaks-only peak', fmt(breaks.peak) + ' ppm', fmt(breaks.minutesAbove[1000]) + ' min above 1,000', breaks.peak > 1500 ? 'bad' : 'mid'],
      ['AirBell plan peak', fmt(planSim.peak) + ' ppm',
       fmt(planSim.minutesAbove[1000]) + ' min above 1,000' +
       (robustMode ? ' · worst case ' + fmt(opt.worstPeak) + ' ppm' : ''),
       planClass], // same colour logic as the hero stat
      ['Steady air needed', E.requiredAch(p, target).toFixed(1) + ' ACH', 'to hold ' + fmt(target) + ' ppm continuously', ''],
      ['Fresh-air energy', extraKwh.toFixed(1) + ' kWh/day', 'extra vs closed, at ΔT ' + deltaT + ' °C', '']
    ].map(function (k) {
      return '<div class="kpi ' + k[3] + '"><div class="k-label">' + k[0] + '</div><div class="k-value">' + k[1] + '</div><div class="k-sub">' + k[2] + '</div></div>';
    }).join('');

    var steps = [];
    steps.push(openingWords(plan.lessonFraction) + ' during every lesson (≈' + fmt1(plan.lessonAch) + ' ACH).');
    if (plan.microMin > 0) steps.push('Halfway through each lesson, open windows fully for ' + plan.microMin + ' minutes — a short "air bell" — then back to the lesson setting.');
    if (p.breakMin > 0 || p.longBreakAfter) {
      // Each gap is ventilated for its first min(breakVentMin, gap) minutes.
      var breakStep;
      if (plan.breakVentMin <= 0) {
        breakStep = 'Breaks need no special ventilation under this plan — the lesson setting already does the work.';
      } else if (p.longBreakAfter && p.breakMin <= 0) {
        breakStep = 'At the ' + p.longBreakMin + '-minute long break after lesson ' +
          p.longBreakAfter + ', open windows fully for its first ' +
          Math.min(plan.breakVentMin, p.longBreakMin) + ' minutes, then windows can close.';
      } else if (p.longBreakAfter && plan.breakVentMin > p.breakMin) {
        breakStep = 'At each regular break, open windows fully for the whole ' + p.breakMin +
          '-minute break while students are out. At the ' + p.longBreakMin +
          '-minute long break after lesson ' + p.longBreakAfter +
          ', open windows fully for its first ' + plan.breakVentMin +
          ' minutes, then windows can close.';
      } else {
        breakStep = 'At each break, open windows fully for the first ' + plan.breakVentMin +
          ' minutes while students are out.';
        if (p.longBreakAfter) {
          breakStep += ' Same for the ' + p.longBreakMin + '-minute long break after lesson ' +
            p.longBreakAfter + ': ventilate its first ' + plan.breakVentMin + ' minutes, then windows can close.';
        }
      }
      steps.push(breakStep);
    }
    $('planSteps').innerHTML = steps.map(function (s) { return '<li>' + s + '</li>'; }).join('');
    if (robustMode) {
      $('planNote').textContent = opt.feasible
        ? 'Robust plan: simulated peak ' + fmt(planSim.peak) + ' ppm normally, and ' +
          fmt(opt.worstPeak) + ' ppm in the combined ±30% worst case — inside your ' +
          fmt(target) + ' ppm target either way. It is the lowest-cost plan (air exchange ' +
          'plus disruption penalty) among the ' + fmt(opt.candidates) + ' candidate days ' +
          'searched that guarantees the target under that worst case.'
        : 'No window-only plan among the ' + fmt(opt.candidates) + ' candidate days searched ' +
          'can guarantee ' + fmt(target) + ' ppm in the ±30% worst case: even the strongest ' +
          'peaks at ' + fmt(opt.worstPeak) + ' ppm then (' + fmt(planSim.peak) + ' ppm ' +
          'normally). This is the plan that minimises the worst-case peak; fewer people, a ' +
          'bigger room, or mechanical ventilation would be needed for a guarantee.';
    } else {
      $('planNote').textContent = opt.feasible
        ? 'Simulated peak ' + fmt(planSim.peak) + ' ppm, inside your ' + fmt(target) + ' ppm target, using ' +
          fmt(planSim.airExchangeM3) + ' m³ of fresh air across the day — the lowest-cost plan ' +
          '(air exchange plus disruption penalty) among the ' + fmt(opt.candidates) +
          ' candidate days AirBell searched that holds the target.'
        : 'Even the strongest plan among the ' + fmt(opt.candidates) + ' candidate days AirBell searched peaks at ' +
          fmt(planSim.peak) + ' ppm in this room — above your ' + fmt(target) + ' ppm target. Fewer people, a bigger room, or mechanical ventilation would be needed; this is the best window-only plan.';
    }
    // Robust vs normal comparison, shown either way so the price of
    // insurance is visible before toggling.
    var robustExtraKwh = E.conditioningKwh(
      Math.max(0, robustOpt.sim.airExchangeM3 - normalOpt.sim.airExchangeM3), deltaT);
    $('robustNote').textContent =
      'Normal plan: peak ' + fmt(normalOpt.sim.peak) + ' ppm, but ' + fmt(normalOpt.worstPeak) +
      ' ppm in the ±30% worst case. Robust plan: peak ' + fmt(robustOpt.sim.peak) + ' ppm, ' +
      fmt(robustOpt.worstPeak) + ' ppm worst case' +
      (robustOpt.feasible ? ' (holds the target)' : ' (still above target — no guarantee possible)') +
      ', costing about +' + robustExtraKwh.toFixed(1) + ' kWh/day extra at ΔT ' + deltaT +
      ' °C versus the normal plan.';
    $('robustHint').textContent = robustMode
      ? 'Showing the robust plan above. Worst case = generation +30%, leakage −30%, window strength −30%, all at once.'
      : '';

    // Bell schedule + poster
    lastSchedule = scheduleRows(p, plan);
    var schedHtml = lastSchedule.map(function (r) {
      return '<tr><td>' + r.time + '</td><td>' + r.text + '</td></tr>';
    }).join('');
    $('scheduleBody').innerHTML = schedHtml;
    $('posterSchedule').innerHTML = schedHtml;
    $('posterSteps').innerHTML = $('planSteps').innerHTML;
    $('posterMeta').textContent = 'Target peak ' + fmt(target) + ' ppm · simulated peak ' +
      fmt(planSim.peak) + ' ppm' +
      (robustMode ? ' (worst case ' + fmt(opt.worstPeak) + ' ppm)' : '') +
      ' · ' + fmt(planSim.minutesAbove[1000]) + ' min above 1,000 ppm · ' +
      p.people + ' people, ' + p.volumeM3 + ' m³ room · first lesson ' + clock(p.startMin, 0);

    lastPlanText = 'AirBell plan (target peak ' + fmt(target) + ' ppm, simulated peak ' + fmt(planSim.peak) + ' ppm' +
      (robustMode ? ', ±30% worst case ' + fmt(opt.worstPeak) + ' ppm' : '') + ')\n' +
      steps.map(function (s, i) { return (i + 1) + '. ' + s; }).join('\n') +
      '\n\nBell schedule:\n' +
      lastSchedule.map(function (r) { return r.time + '  ' + r.text; }).join('\n');

    // Energy trade-off table
    function kwhOf(sim) {
      return E.conditioningKwh(Math.max(0, sim.airExchangeM3 - closed.airExchangeM3), deltaT);
    }
    var rows = [
      { name: 'Windows closed', sim: closed, planText: '—', selected: false },
      { name: 'Break-time bursts only', sim: breaks, planText: 'Closed in lessons, full-open breaks', selected: false }
    ];
    [1500, 1000, 800].forEach(function (t) {
      var o = bundle.opts[t];
      rows.push({ name: 'AirBell plan · target ' + fmt(t) + ' ppm' + (o.feasible ? '' : ' (not reachable)'),
                  sim: o.sim, planText: planSummary(o.plan, p), selected: t === target });
    });
    $('tradeoffBody').innerHTML = rows.map(function (r) {
      return '<tr' + (r.selected ? ' class="is-selected"' : '') + '><td>' + r.name + '</td><td>' +
        fmt(r.sim.peak) + ' ppm</td><td>' + fmt(r.sim.minutesAbove[1000]) + ' min</td><td>' +
        (r.sim === closed ? 'baseline' : '+' + kwhOf(r.sim).toFixed(1) + ' kWh/day') + '</td><td>' +
        r.planText + '</td></tr>';
    }).join('');
    var k800 = kwhOf(bundle.opts[800].sim), k1000 = kwhOf(bundle.opts[1000].sim),
        k1500 = kwhOf(bundle.opts[1500].sim), kBreaks = kwhOf(breaks);
    function targetSentence(t, kwh) {
      var o = bundle.opts[t];
      return o.feasible
        ? 'holding ' + (t === 800 ? 'an ' : 'a ') + fmt(t) + ' ppm peak costs about ' +
          kwh.toFixed(1) + ' kWh/day beyond a sealed room'
        : (t === 800 ? 'an ' : 'a ') + fmt(t) + ' ppm peak is not reachable with windows ' +
          'alone (best ' + fmt(o.sim.peak) + ' ppm, at ' + kwh.toFixed(1) +
          ' kWh/day beyond a sealed room)';
    }
    var tradeoffText = 'At ΔT ' + deltaT + ' °C, ' + targetSentence(1000, k1000);
    if (bundle.opts[1000].feasible) {
      tradeoffText += ' — roughly ' + (k1000 / Math.max(1, p.people)).toFixed(2) +
        ' kWh per person per day, or a 1 kW heater running for ' + k1000.toFixed(0) + ' hours';
    }
    tradeoffText += '. Tightening: ' + targetSentence(800, k800) +
      (bundle.opts[800].feasible && bundle.opts[1000].feasible
        ? ' (+' + Math.max(0, k800 - k1000).toFixed(1) + ' vs 1,000 ppm)' : '') +
      '; loosening: ' + targetSentence(1500, k1500) +
      ', leaving ' + fmt(bundle.opts[1500].sim.minutesAbove[1000]) + ' min above 1,000 ppm. ' +
      'Break-time bursts alone use only ' + kBreaks.toFixed(1) + ' kWh/day extra, yet still ' +
      'peak at ' + fmt(breaks.peak) + ' ppm — cheap, but not effective. ' +
      'Energy assumes no heat recovery; a heat-recovery ventilator would cut these figures substantially.';
    $('tradeoffNote').textContent = tradeoffText;

    // Sensitivity table
    var sens = E.sensitivity(p, plan, target);
    $('sensitivityBody').innerHTML = sens.rows.map(function (r) {
      return '<tr><td>' + r.label + '</td><td>' + fmt(r.low) + ' ppm</td><td>' +
        fmt(planSim.peak) + ' ppm</td><td>' + fmt(r.high) + ' ppm</td></tr>';
    }).join('');
    var leakNote = ' The leakage row barely moves because lesson-time opening already ' +
      'overrides leakage (lesson ACH = max(leakage, fraction × full-open)), so ±30% leakage ' +
      'only affects closed-window periods.';
    if (!opt.feasible && robustMode) {
      // Robust mode already on and no plan can guarantee the target: do not
      // advise switching the robust plan on, or picking a stricter target.
      $('sensitivityNote').textContent =
        'No window-only plan can guarantee this target in the combined ±30% worst case: ' +
        'even the strongest plan peaks at ' + fmt(sens.worstPeak) + ' ppm then (' +
        fmt(planSim.peak) + ' ppm normally; best case ' + fmt(sens.bestPeak) +
        ' ppm), so sensitivity here is about how much worse it could get. A stricter ' +
        'target cannot create a guarantee — fewer people, a bigger room, stronger ' +
        'windows, or mechanical ventilation would be needed for one.' + leakNote;
    } else if (!opt.feasible) {
      $('sensitivityNote').textContent =
        'This target is already unreachable with windows alone in this room (best peak ' +
        fmt(planSim.peak) + ' ppm), so sensitivity is about how much worse it could get: ' +
        'the combined ±30% worst case reaches ' + fmt(sens.worstPeak) + ' ppm (best case ' +
        fmt(sens.bestPeak) + ' ppm). A stricter target cannot help here — fewer people, a ' +
        'bigger room, stronger windows, or mechanical ventilation would be needed.' + leakNote;
    } else if (sens.holdsTargetInWorstCase) {
      $('sensitivityNote').textContent =
        'Even if generation is 30% higher and both leakage and window strength are 30% weaker at once, the peak stays at ' +
        fmt(sens.worstPeak) + ' ppm, inside the ' + fmt(target) + ' ppm target. This plan has real margin.' + leakNote;
    } else {
      $('sensitivityNote').textContent =
        'If generation is 30% higher and both leakage and window strength are 30% weaker at once, the peak would reach ' +
        fmt(sens.worstPeak) + ' ppm — above the ' + fmt(target) + ' ppm target (best case ' +
        fmt(sens.bestPeak) + ' ppm). For margin, switch on the robust plan, pick the ' +
        'next-stricter target, or calibrate leakage and window strength from a sensor log ' +
        'below so the inputs stop being guesses.' + leakNote;
    }
  }

  // Coalesce bursts of input/resize events into one render per frame.
  var renderQueued = false;
  function scheduleRender() {
    if (renderQueued) return;
    renderQueued = true;
    requestAnimationFrame(function () { renderQueued = false; render(); });
  }

  function applyPreset(name) {
    var pr = PRESETS[name];
    $('people').value = pr.people; $('volume').value = pr.volume;
    $('activity').value = pr.activity; $('lessons').value = pr.lessons;
    $('lessonMin').value = pr.lessonMin; $('breakMin').value = pr.breakMin;
    $('windowAch').value = pr.windowAch; $('baseAch').value = 0.8;
    $('longBreakAfter').value = '0'; $('longBreakMin').value = 45;
    robustMode = false; $('robustToggle').checked = false;
    document.querySelectorAll('.preset').forEach(function (b) {
      b.classList.toggle('is-active', b.dataset.preset === name);
    });
    render();
  }

  ['people', 'volume', 'activity', 'lessons', 'lessonMin', 'breakMin', 'windowAch', 'baseAch',
   'deltaT', 'startTime', 'longBreakAfter', 'longBreakMin']
    .forEach(function (id) { $(id).addEventListener('input', scheduleRender); });
  $('robustToggle').addEventListener('change', function () {
    robustMode = $('robustToggle').checked;
    scheduleRender();
  });
  document.querySelectorAll('.preset').forEach(function (b) {
    b.addEventListener('click', function () { applyPreset(b.dataset.preset); });
  });
  document.querySelectorAll('[data-target]').forEach(function (b) {
    b.addEventListener('click', function () {
      target = +b.dataset.target;
      document.querySelectorAll('[data-target]').forEach(function (x) {
        x.classList.toggle('is-active', x === b);
      });
      scheduleRender();
    });
  });
  window.addEventListener('resize', scheduleRender);

  // Room dimensions -> volume slider
  $('dimApply').addEventListener('click', function () {
    var L = +$('dimL').value, W = +$('dimW').value, H = +$('dimH').value;
    if (!(L > 0 && W > 0 && H > 0)) {
      $('dimHint').textContent = 'Enter positive length, width and ceiling height.';
      return;
    }
    var exact = L * W * H;
    var applied = Math.min(600, Math.max(40, Math.round(exact / 5) * 5));
    $('volume').value = applied;
    $('dimHint').textContent = L + ' × ' + W + ' × ' + H + ' m = ' + fmt1(exact) + ' m³' +
      (applied !== Math.round(exact) ? ' → slider set to ' + applied + ' m³ (slider range/step).' : '.');
    scheduleRender();
  });

  // Window ACH guide
  ['winSides', 'winArea', 'winWind'].forEach(function (id) {
    $(id).addEventListener('input', function () { syncOutputs(readParams()); });
  });
  $('winApply').addEventListener('click', function () {
    var est = windowGuideEstimate(readParams());
    var applied = Math.min(20, Math.max(1, Math.round(est * 4) / 4));
    $('windowAch').value = applied;
    $('winEstimate').textContent = 'Estimated ≈' + fmt1(est) + ' ACH → slider set to ' +
      fmt1(applied) + ' ACH' + (applied !== Math.round(est * 4) / 4 ? ' (slider range)' : '') + '.';
    scheduleRender();
  });

  // Shareable setup URL: every control encoded in the query string.
  function shareUrl() {
    var q = new URLSearchParams();
    q.set('people', $('people').value);
    q.set('volume', $('volume').value);
    q.set('activity', $('activity').value);
    q.set('lessons', $('lessons').value);
    q.set('lessonMin', $('lessonMin').value);
    q.set('breakMin', $('breakMin').value);
    q.set('windowAch', $('windowAch').value);
    q.set('baseAch', $('baseAch').value);
    q.set('deltaT', $('deltaT').value);
    q.set('start', $('startTime').value);
    q.set('longAfter', $('longBreakAfter').value);
    q.set('longMin', $('longBreakMin').value);
    q.set('target', target);
    if (robustMode) q.set('robust', '1');
    return location.origin + location.pathname + '?' + q.toString();
  }
  function applyQuery() {
    var q = new URLSearchParams(location.search);
    if (![...q.keys()].length) return false;
    function setNum(id, key) {
      if (!q.has(key)) return;
      var el = $(id), v = parseFloat(q.get(key));
      if (!isFinite(v)) return;
      var min = parseFloat(el.min), max = parseFloat(el.max);
      if (isFinite(min)) v = Math.max(min, v);
      if (isFinite(max)) v = Math.min(max, v);
      el.value = v;
    }
    setNum('people', 'people'); setNum('volume', 'volume');
    setNum('lessons', 'lessons'); setNum('lessonMin', 'lessonMin');
    setNum('breakMin', 'breakMin'); setNum('windowAch', 'windowAch');
    setNum('baseAch', 'baseAch'); setNum('deltaT', 'deltaT');
    setNum('longBreakMin', 'longMin');
    if (E.ACTIVITIES[q.get('activity')]) $('activity').value = q.get('activity');
    if (/^\d{1,2}:\d{2}$/.test(q.get('start') || '')) $('startTime').value = q.get('start');
    var la = parseInt(q.get('longAfter'), 10);
    if (la >= 0 && la <= 7) $('longBreakAfter').value = String(la);
    var t = parseInt(q.get('target'), 10);
    if ([800, 1000, 1500].indexOf(t) >= 0) {
      target = t;
      document.querySelectorAll('[data-target]').forEach(function (x) {
        x.classList.toggle('is-active', +x.dataset.target === t);
      });
    }
    robustMode = q.get('robust') === '1';
    $('robustToggle').checked = robustMode;
    document.querySelectorAll('.preset').forEach(function (b) {
      b.classList.remove('is-active');
    });
    return true;
  }

  // Copy plan, with honest failure reporting
  function fallbackCopy(text) {
    var ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', '');
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    var ok = false;
    try { ok = document.execCommand('copy'); } catch (e) { ok = false; }
    document.body.removeChild(ta);
    return ok;
  }
  $('copyPlan').addEventListener('click', function () {
    var btn = $('copyPlan');
    function show(ok) {
      btn.textContent = ok ? 'Copied!' : 'Copy failed — try again';
      setTimeout(function () { btn.textContent = 'Copy plan'; }, 2200);
    }
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(lastPlanText).then(
        function () { show(true); },
        function () { show(fallbackCopy(lastPlanText)); });
    } else {
      show(fallbackCopy(lastPlanText));
    }
  });

  $('shareLink').addEventListener('click', function () {
    var btn = $('shareLink');
    var url = shareUrl();
    function show(ok) {
      btn.textContent = ok ? 'Link copied!' : 'Copy failed — URL is in the address bar';
      if (ok && window.history && history.replaceState) {
        history.replaceState(null, '', url);
      }
      setTimeout(function () { btn.textContent = 'Copy link to this setup'; }, 2600);
    }
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(url).then(
        function () { show(true); },
        function () { show(fallbackCopy(url)); });
    } else {
      show(fallbackCopy(url));
    }
  });

  $('printPoster').addEventListener('click', function () { window.print(); });

  // .ics reminders for the bell schedule
  function icsEscape(s) {
    return s.replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\n/g, '\\n');
  }
  $('downloadIcs').addEventListener('click', function () {
    var p = readParams();
    var dateVal = $('icsDate').value;
    var base = dateVal ? new Date(dateVal + 'T00:00:00') : new Date();
    function stamp(offsetMin) {
      var d = new Date(base.getFullYear(), base.getMonth(), base.getDate(),
                       0, p.startMin + Math.round(offsetMin), 0);
      function pad(n) { return (n < 10 ? '0' : '') + n; }
      return d.getFullYear() + pad(d.getMonth() + 1) + pad(d.getDate()) + 'T' +
             pad(d.getHours()) + pad(d.getMinutes()) + '00';
    }
    var now = new Date();
    function pad2(n) { return (n < 10 ? '0' : '') + n; }
    var dtstamp = now.getUTCFullYear() + pad2(now.getUTCMonth() + 1) + pad2(now.getUTCDate()) +
      'T' + pad2(now.getUTCHours()) + pad2(now.getUTCMinutes()) + pad2(now.getUTCSeconds()) + 'Z';
    var lines = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//AirBell//Ventilation Planner//EN'];
    lastSchedule.forEach(function (r, i) {
      lines.push('BEGIN:VEVENT',
        'UID:airbell-' + stamp(r.offsetMin) + '-' + i + '@airbell.local',
        'DTSTAMP:' + dtstamp,
        'DTSTART:' + stamp(r.offsetMin),
        'DTEND:' + stamp(r.offsetMin + 2),
        'SUMMARY:' + icsEscape('AirBell: ' + r.text),
        'DESCRIPTION:' + icsEscape(lastPlanText),
        'BEGIN:VALARM', 'TRIGGER:PT0M', 'ACTION:DISPLAY',
        'DESCRIPTION:' + icsEscape('AirBell: ' + r.text),
        'END:VALARM', 'END:VEVENT');
    });
    lines.push('END:VCALENDAR');
    // RFC 5545: fold every content line to at most 75 octets.
    var folded = lines.map(function (l) { return E.foldIcsLine(l); }).join('\r\n');
    var blob = new Blob([folded + '\r\n'], { type: 'text/calendar' });
    var a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = 'airbell-schedule.ics';
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(function () { URL.revokeObjectURL(a.href); }, 4000);
  });

  // ---- Sensor CSV calibration ----
  $('csvSample').addEventListener('click', function () {
    var p = readParams();
    $('csvPattern').value = 'breaks';
    var readings = E.syntheticReadings(p, 'breaks', 0.6, 9, 15, 42);
    $('csvText').value = 'time,ppm\n' + readings.map(function (r) {
      return clock(p.startMin, r.min) + ',' + r.ppm;
    }).join('\n');
    $('csvResult').innerHTML = 'Sample log generated (true leakage 0.60 ACH, true window ' +
      'strength 9.0 ACH, ±15 ppm noise). Now press “Fit”.';
    $('csvApply').hidden = true;
    lastFit = null;
  });
  $('csvFile').addEventListener('change', function () {
    var file = $('csvFile').files && $('csvFile').files[0];
    if (!file) return;
    var reader = new FileReader();
    reader.onload = function () { $('csvText').value = String(reader.result || ''); };
    reader.readAsText(file);
  });
  $('csvFit').addEventListener('click', function () {
    var p = readParams();
    var pattern = $('csvPattern').value;
    var readings = E.parseCsvReadings($('csvText').value, p.startMin);
    var result = $('csvResult');
    $('csvApply').hidden = true;
    lastFit = null;
    if (readings.length < 6) {
      result.innerHTML = '<span class="fit-warn">Only ' + readings.length +
        ' usable reading(s) found — paste at least 6 lines of <code>time,ppm</code> ' +
        '(clock times from ' + clock(p.startMin, 0) + ' onward, or minutes since the first lesson).</span>';
      return;
    }
    var fit = E.fitCalibration(p, pattern, readings);
    if (!fit) {
      result.innerHTML = '<span class="fit-warn">Could not fit those readings.</span>';
      return;
    }
    lastFit = fit;
    var quality = fit.rmse < 30 ? 'a close fit — the model explains this log well'
      : fit.rmse < 80 ? 'a rough fit — check the timetable, class size and window pattern above'
      : 'a poor fit — the assumed timetable/pattern probably does not match the measurement day';
    var notIdentifiable = pattern === 'closed'
      ? 'Window strength cannot be identified from a closed-windows log; only leakage was ' +
        'fitted. Log a day with break-time ventilation to fit both.'
      : 'Window strength cannot be identified from this log: the readings do not span a ' +
        'break-ventilation interval, so they say nothing about open windows. Only leakage ' +
        'was fitted — log across at least one ventilated break to fit both.';
    result.innerHTML =
      '<div class="fit-numbers">Leakage ≈ ' + fit.baseAch.toFixed(2) + ' ACH' +
      (fit.windowIdentifiable ? ' · Windows fully open ≈ ' + fmt1(fit.windowAch) + ' ACH' : '') +
      '</div>Fit RMSE ' + fmt1(fit.rmse) + ' ppm over ' + fit.n + ' readings' +
      (fit.nUsed < fit.n ? ' (decimated to ' + fit.nUsed + ' evenly spaced readings for fitting)' : '') +
      ' — ' + quality + '.' +
      (fit.windowIdentifiable ? '' : '<br><span class="fit-warn">' + notIdentifiable + '</span>');
    $('csvApply').hidden = false;
  });
  $('csvApply').addEventListener('click', function () {
    if (!lastFit) return;
    var notes = [];
    var appliedBase = Math.min(3, Math.max(0.1, lastFit.baseAch));
    $('baseAch').value = appliedBase;
    if (Math.abs(appliedBase - lastFit.baseAch) > 1e-9) {
      notes.push('fitted leakage ' + lastFit.baseAch.toFixed(2) +
        ' ACH is outside the slider range, applied ' + appliedBase.toFixed(2) + ' ACH');
    }
    if (lastFit.windowIdentifiable) {
      var appliedWin = Math.min(20, Math.max(1, lastFit.windowAch));
      $('windowAch').value = appliedWin;
      if (Math.abs(appliedWin - lastFit.windowAch) > 1e-9) {
        notes.push('fitted window strength ' + fmt1(lastFit.windowAch) +
          ' ACH is outside the slider range, applied ' + fmt1(appliedWin) + ' ACH');
      }
    }
    $('csvResult').innerHTML += '<br>Applied to the planner (sliders above)' +
      (notes.length ? ' — note: ' + notes.join('; ') + '.' : '') +
      ' The plan, trade-off and sensitivity tables now use your measured room.';
    scheduleRender();
  });

  // Init
  var today = new Date();
  function pad(n) { return (n < 10 ? '0' : '') + n; }
  $('icsDate').value = today.getFullYear() + '-' + pad(today.getMonth() + 1) + '-' + pad(today.getDate());
  $('deltaT').value = 15;
  applyPreset('typical');
  if (applyQuery()) render();
})();
