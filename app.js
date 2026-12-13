// AirBell UI — wires controls to the engine, draws the day chart.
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
  var lastPlanText = '';

  function fmt(n) { return Math.round(n).toLocaleString('en-US'); }
  function clock(startMin, offset) {
    var t = startMin + offset;
    var h = Math.floor(t / 60), m = Math.round(t % 60);
    if (m === 60) { h += 1; m = 0; }
    return h + ':' + (m < 10 ? '0' : '') + m;
  }
  function openingWords(frac) {
    if (frac <= 0) return 'Keep windows closed';
    if (frac <= 0.2) return 'Crack the windows open a little (~' + Math.round(frac * 100) + '%)';
    if (frac <= 0.4) return 'Open windows about a quarter (~' + Math.round(frac * 100) + '%)';
    if (frac <= 0.65) return 'Open windows about half (~' + Math.round(frac * 100) + '%)';
    if (frac <= 0.85) return 'Open windows most of the way (~' + Math.round(frac * 100) + '%)';
    return 'Open windows fully';
  }

  function readParams() {
    var p = E.defaultParams();
    p.people = +$('people').value;
    p.volumeM3 = +$('volume').value;
    p.co2PerPersonLps = E.ACTIVITIES[$('activity').value].co2Lps;
    p.lessons = +$('lessons').value;
    p.lessonMin = +$('lessonMin').value;
    p.breakMin = +$('breakMin').value;
    p.windowAch = +$('windowAch').value;
    return p;
  }

  function syncOutputs(p) {
    $('peopleOut').textContent = p.people + ' people';
    $('volumeOut').textContent = p.volumeM3 + ' m³';
    $('lessonsOut').textContent = p.lessons;
    $('lessonMinOut').textContent = p.lessonMin + ' min';
    $('breakMinOut').textContent = p.breakMin + ' min';
    $('windowAchOut').textContent = p.windowAch + ' ACH';
    $('deltaTOut').textContent = $('deltaT').value + ' °C';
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
    var yMax = Math.max(1600, Math.ceil(Math.max.apply(null, series.map(function (s) { return s.sim.peak; })) / 500) * 500);
    function X(min) { return padL + (W - padL - padR) * min / totalMin; }
    function Y(ppm) { return padT + (H - padT - padB) * (1 - ppm / yMax); }

    // lesson shading
    var t = 0;
    for (var i = 0; i < p.lessons; i++) {
      if (i % 2 === 0) { ctx.fillStyle = 'rgba(14,124,116,0.05)'; ctx.fillRect(X(t), padT, X(t + p.lessonMin) - X(t), H - padT - padB); }
      ctx.fillStyle = '#5b7371'; ctx.font = '11px system-ui';
      ctx.fillText('L' + (i + 1), X(t) + 4, padT + 12);
      t += p.lessonMin + (i < p.lessons - 1 ? p.breakMin : 0);
    }
    // gridlines + y labels
    ctx.font = '11px system-ui';
    for (var ppm = 0; ppm <= yMax; ppm += 500) {
      ctx.strokeStyle = '#e2efec'; ctx.beginPath(); ctx.moveTo(padL, Y(ppm)); ctx.lineTo(W - padR, Y(ppm)); ctx.stroke();
      ctx.fillStyle = '#5b7371'; ctx.textAlign = 'right';
      ctx.fillText(fmt(ppm), padL - 6, Y(ppm) + 4);
    }
    ctx.textAlign = 'left';
    
    // thresholds
    [[1000, '#d97706', '1,000 ppm'], [1500, '#c2410c', '1,500 ppm']].forEach(function (th) {
      if (th[0] > yMax) return;
      ctx.strokeStyle = th[1]; ctx.setLineDash([5, 5]);
      ctx.beginPath(); ctx.moveTo(padL, Y(th[0])); ctx.lineTo(W - padR, Y(th[0])); ctx.stroke();
      ctx.setLineDash([]);
      ctx.fillStyle = th[1]; ctx.fillText(th[2], W - padR - 52, Y(th[0]) - 5);
    });
    // x labels (clock times each lesson start + end)
    ctx.fillStyle = '#5b7371';
    t = 0;
    for (var j = 0; j < p.lessons; j++) {
      ctx.fillText(clock(p.startMin, t), X(t) - 12, H - 10);
      t += p.lessonMin + (j < p.lessons - 1 ? p.breakMin : 0);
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
      // peak dot
      ctx.fillStyle = s.color;
      ctx.beginPath(); ctx.arc(X(s.sim.peakMin), Y(s.sim.peak), 4, 0, Math.PI * 2); ctx.fill();
    });
  }

  function render() {
    var p = readParams();
    syncOutputs(p);
    var closed = E.simulateDay(p, { lessonAch: p.baseAch, breakVentMin: 0, microMin: 0 });
    var breaks = E.simulateDay(p, { lessonAch: p.baseAch, breakVentMin: p.breakMin, microMin: 0 });
    var opt = E.optimizePlan(p, target);
    var plan = opt.plan, planSim = opt.sim;
    var deltaT = +$('deltaT').value;
    var tStale = E.timeToThreshold(p, p.baseAch, 1000);

    drawChart(p, [
      { sim: closed, color: '#c2410c', width: 2 },
      { sim: breaks, color: '#d97706', width: 2 },
      { sim: planSim, color: '#0e7c74', width: 3 }
    ]);

    $('heroStats').innerHTML =
      '<div class="hero-stat"><b class="bad">' + (isFinite(tStale) ? clock(p.startMin, tStale) : '—') + '</b>when a closed room crosses 1,000 ppm</div>' +
      '<div class="hero-stat"><b class="bad">' + fmt(closed.peak) + ' ppm</b>peak with windows closed all day</div>' +
      '<div class="hero-stat"><b class="good">' + fmt(planSim.peak) + ' ppm</b>peak with the AirBell plan</div>';

    $('insight').textContent = breaks.peak > target
      ? 'Break-time bursts alone still peak at ' + fmt(breaks.peak) + ' ppm — the room re-fills faster than breaks can empty it. A steady trickle during lessons beats dramatic bursts.'
      : 'In this room, break-time bursts alone already hold the peak at ' + fmt(breaks.peak) + ' ppm. AirBell still checks whether a gentler plan uses less energy.';

    var extraKwh = E.conditioningKwh(Math.max(0, planSim.airExchangeM3 - closed.airExchangeM3), deltaT);
    $('kpis').innerHTML = [
      ['Closed peak', fmt(closed.peak) + ' ppm', fmt(closed.minutesAbove[1000]) + ' min above 1,000', 'bad'],
      ['Breaks-only peak', fmt(breaks.peak) + ' ppm', fmt(breaks.minutesAbove[1000]) + ' min above 1,000', breaks.peak > 1500 ? 'bad' : 'mid'],
      ['AirBell plan peak', fmt(planSim.peak) + ' ppm', fmt(planSim.minutesAbove[1000]) + ' min above 1,000', planSim.peak <= target + 1 ? 'good' : 'mid'],
      ['Steady air needed', E.requiredAch(p, target).toFixed(1) + ' ACH', 'to hold ' + fmt(target) + ' ppm continuously', ''],
      ['Fresh-air energy', extraKwh.toFixed(1) + ' kWh/day', 'extra vs closed, at ΔT ' + deltaT + ' °C', '']
    ].map(function (k) {
      return '<div class="kpi ' + k[3] + '"><div class="k-label">' + k[0] + '</div><div class="k-value">' + k[1] + '</div><div class="k-sub">' + k[2] + '</div></div>';
    }).join('');

    var steps = [];
    steps.push(openingWords(plan.lessonFraction) + ' during every lesson (≈' + plan.lessonAch.toFixed(1) + ' ACH).');
    if (plan.microMin > 0) steps.push('Halfway through each lesson, open windows fully for ' + plan.microMin + ' minutes — a short "air bell" — then back to the lesson setting.');
    if (p.breakMin > 0) {
      steps.push(plan.breakVentMin > 0
        ? 'At each break, open windows fully for the first ' + plan.breakVentMin + ' of ' + p.breakMin + ' minutes while students are out.'
        : 'Breaks need no special ventilation under this plan — the lesson setting already does the work.');
    }
    $('planSteps').innerHTML = steps.map(function (s) { return '<li>' + s + '</li>'; }).join('');
    $('planNote').textContent = opt.feasible
      ? 'Simulated peak ' + fmt(planSim.peak) + ' ppm, inside your ' + fmt(target) + ' ppm target, using ' + fmt(planSim.airExchangeM3) + ' m³ of fresh air across the day — the least-energy plan AirBell found that holds the target.'
      : 'Even the strongest plan AirBell searched peaks at ' + fmt(planSim.peak) + ' ppm in this room — above your ' + fmt(target) + ' ppm target. Fewer people, a bigger room, or mechanical ventilation would be needed; this is the best window-only plan.';

    lastPlanText = 'AirBell plan (target peak ' + fmt(target) + ' ppm, simulated peak ' + fmt(planSim.peak) + ' ppm)\n' +
      steps.map(function (s, i) { return (i + 1) + '. ' + s; }).join('\n');
  }

  function applyPreset(name) {
    var pr = PRESETS[name];
    $('people').value = pr.people; $('volume').value = pr.volume;
    $('activity').value = pr.activity; $('lessons').value = pr.lessons;
    $('lessonMin').value = pr.lessonMin; $('breakMin').value = pr.breakMin;
    $('windowAch').value = pr.windowAch;
    document.querySelectorAll('.preset').forEach(function (b) {
      b.classList.toggle('is-active', b.dataset.preset === name);
    });
    render();
  }

  ['people', 'volume', 'activity', 'lessons', 'lessonMin', 'breakMin', 'windowAch', 'deltaT']
    .forEach(function (id) { $(id).addEventListener('input', render); });
  document.querySelectorAll('.preset').forEach(function (b) {
    b.addEventListener('click', function () { applyPreset(b.dataset.preset); });
  });
  document.querySelectorAll('[data-target]').forEach(function (b) {
    b.addEventListener('click', function () {
      target = +b.dataset.target;
      document.querySelectorAll('[data-target]').forEach(function (x) {
        x.classList.toggle('is-active', x === b);
      });
      render();
    });
  });
  $('copyPlan').addEventListener('click', function () {
    var btn = $('copyPlan');
    function done() { btn.textContent = 'Copied!'; setTimeout(function () { btn.textContent = 'Copy plan'; }, 1600); }
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(lastPlanText).then(done, done);
    } else { done(); }
  });
  window.addEventListener('resize', render);

  $('deltaT').value = 15;
  applyPreset('typical');
})();
