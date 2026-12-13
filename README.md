# AirBell — the classroom ventilation planner

**Your classroom air goes stale by 9:07 a.m. AirBell rings before it does.**

**Ventilation is a scheduling problem, not a hardware problem.** Students
exhale CO₂ all day; in a closed classroom it quietly climbs past 2,000 ppm,
far above the 1,000 ppm level widely used as a ventilation indicator for
occupied rooms. AirBell simulates a whole school day with a physics
mass-balance model, then searches hundreds of ventilation plans to find the
least-disruptive one that keeps the air fresh — when to open windows, and by
how much.

- **Try it:** https://tsuyukubo.github.io/airbell/
- **Video:** https://youtu.be/XgQ4uxkhb-s *(demo video; a refreshed cut is planned)*
- **Code:** https://github.com/tsuyukubo/airbell

![Simulated school day: windows closed peak at 2,918 ppm, break-time bursts only at 1,999 ppm, and the AirBell plan at 966 ppm](docs/chart.svg)

Built solo during **STEM for Tomorrow 2026** (Computer Science & AI track).

## What it does

- Pick a preset (typical classroom / crowded exam room / tutoring room /
  science lab) or set people, room dimensions (length × width × ceiling),
  activity, timetable, window strength (with an estimator from window area
  and layout), and closed-window leakage yourself.
- See the full school day simulated three ways: windows closed, break-time
  bursts only, and the AirBell plan.
- Get a plain-language plan — e.g. *"Open windows about half during every
  lesson. At each break, open windows fully for the first 2 minutes."* —
  plus a clock-timed **bell schedule** (8:50 lesson starts…, 9:40 break —
  open fully, 9:42 …), a printable **door poster**, downloadable **.ics
  reminders**, and a copy-the-plan button.
- Compare the **energy trade-off** of 800 / 1,000 / 1,500 ppm targets
  (peak, minutes above 1,000, extra kWh/day vs a sealed room) and a
  **sensitivity table** showing what happens if generation, leakage, or
  window strength are off by ±30%.
- **Calibrate with a real CO₂ sensor:** paste or load a `time,ppm` CSV log
  and AirBell fits your room's leakage ACH and full-open window ACH by
  least squares, reports the fit RMSE, and applies the measured values to
  the planner. A synthetic sample log is built in so you can watch it
  recover known values (true 0.60 / 9.0 ACH → fitted ≈0.60 / ≈9.0,
  RMSE ≈9 ppm). Nothing leaves the browser.

Default classroom result (32 people, 210 m³, six 50-minute lessons):
closed windows peak at **2,918 ppm** with **333 minutes** above 1,000 ppm;
break-time bursts alone still peak at **1,999 ppm** (303 minutes above);
the AirBell plan holds the peak at **966 ppm** with **zero** minutes above
1,000 — a 67% lower peak than the sealed room. Holding that 1,000 ppm peak
costs about **18.2 kWh/day** of extra heating/cooling energy at a 15 °C
indoor–outdoor gap (≈0.57 kWh per person per day, no heat recovery);
break bursts alone cost only 6.3 kWh/day extra but fail the target, while
tightening to 800 ppm costs 28.7 kWh/day and loosening to 1,500 ppm costs
7.6 kWh/day but leaves 328 minutes above 1,000 ppm.

## Why not just a sensor, or a ventilation calculator?

| Tool | What it tells you | What it can't do |
| --- | --- | --- |
| CO₂ sensor / monitor | The concentration right now (measurement only) | Plan ahead — it reacts after the air is already stale, and says nothing about energy cost |
| Steady-state ventilation calculator | The constant ACH needed to hold a target forever | Model a real timetable of lessons and breaks, or compare schedules |
| **AirBell** | A whole-day, clock-timed ventilation schedule optimized for peak, energy and disruption — calibrated to your room if you have sensor data | Measure anything itself; it is a model, with assumptions stated below |

## How it works

**Mass-balance physics.** The room is one well-mixed zone:
`V·dC/dt = G + Q·(C_out − C)`, where `V` is room volume, `Q` fresh-air flow,
and `G` CO₂ generation from everyone breathing. The engine uses the exact
analytic solution per lesson/break segment, and computes peaks and
minutes-above-threshold from analytic crossing times, so the reported
numbers carry no time-stepping error. (The chart line is drawn from
per-minute samples of the same analytic curve.)

**Constrained optimization.** AirBell solves a small constrained
optimization over a discrete plan grid:

```
minimize   air exchange + 25 m³-equivalent × micro-break minutes
subject to simulated peak ≤ target (800 / 1,000 / 1,500 ppm)
```

It enumerates lesson-time window opening (0–100% in 5% steps) × break-time
ventilation (2-minute steps) × optional mid-lesson micro-breaks
(0/2/3/5 min) — **504 candidate days** for the default timetable (the count
changes with break length) — simulates each one, and keeps the
least-energy, least-disruptive plan that holds the target. If no
window-only plan can hold it, AirBell says so honestly and shows the best
achievable peak. The product's "intelligence" is exhaustive search over a
transparent physics model, not a black box: every candidate is scored by
the same formula above. (That is separate from the AI assistance used to
*build* AirBell, disclosed below — the shipped app contains no AI model
and makes no network calls.)

**Calibration.** Given a sensor log and the window pattern used while
measuring (closed in lessons / open at breaks, or closed all day), AirBell
grid-searches leakage ACH and full-open window ACH to minimize the
least-squares error against the log (coarse grid + local refinement),
starting from the first reading so an unknown starting level does not bias
the fit. It reports RMSE and says plainly when window strength is not
identifiable from the log.

**Assumptions** (all stated in the app): CO₂ generation 0.004 L/s per
person seated quietly (0.006 talking, 0.009 active); outdoor air 420 ppm;
room starts at 450 ppm; closed-window leakage 0.8 ACH by default
(adjustable/calibratable); ~30% of people stay during breaks; window
opening fraction maps linearly to ACH; disruption penalty 25 m³-equivalent
per micro-break minute per lesson; energy via ρc_p ≈ 1.2 kg/m³ ×
1005 J/(kg·K) with no heat recovery; well-mixed air, no mechanical
ventilation or filtration. CO₂ is a ventilation indicator, not a medical
measurement.

**Sources.** CO₂ generation rates: Persily & de Jonge, "Carbon dioxide
generation rates for building occupants", *Indoor Air* 2017;27:868–879
([doi:10.1111/ina.12383](https://doi.org/10.1111/ina.12383)) — ASTM D6245
examples there span 0.0029 L/s (child) to 0.0052 L/s (adult, office work),
and 0.004 L/s for seated students sits between them. Ventilation guidance:
CDC, "Improving Ventilation in Buildings" (updated 11 May 2023) — monitor
readings above 800 ppm suggest bringing in more fresh air. School bands:
UK Department for Education, "Ventilation and air quality in education and
childcare settings" — under 800 ppm good, 800–1,500 adequate, over 1,500
poor. Interpretation: ASHRAE Position Document on Indoor Carbon Dioxide
(approved 2 Feb 2022) — indoor CO₂ is a useful ventilation indicator but
not an overall indoor-air-quality measure, and 1,000 ppm is a widely used
indicator level, not an ASHRAE health limit; AirBell's targets are
planning choices, presented that way.

## Run it

Static site, no build step, no dependencies, works offline:

```sh
python3 -m http.server 8000   # then open http://127.0.0.1:8000/
# or just open index.html in a browser
```

## Tests

```sh
node tests/engine.test.js     # 20 tests
```

The suite checks the analytic solution, steady state, the pinned headline
numbers (2,918 / 1,999 / 966 ppm; 333 / 303 / 0 minutes above 1,000; the
9:07 crossing), analytic minutes-above against fine-grained sampling,
strict optimizer feasibility across all presets × targets, the bell
schedule, sensitivity ordering, CSV parsing, calibration recovery of known
parameters from clean and noisy synthetic logs, and the energy figure.
These tests verify that the implementation computes the stated model
correctly; they do not by themselves validate the model's assumptions
against a real classroom — that is what the sensor calibration is for.

## Acknowledgments

AI-assisted development tools were used and are disclosed here as required:
**Muse** (Anthropic) assisted with planning, implementation, tests,
writing, and demo-video subtitles during the hackathon. External tools
used to produce demo assets: ffmpeg, the DejaVu font, and a headless
browser for screenshots. No third-party libraries, APIs, or datasets are
used at runtime. All work was created during the hackathon period
(2026-12-13), solo.

## License

MIT
