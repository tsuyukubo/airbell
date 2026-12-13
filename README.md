# AirBell — the classroom ventilation planner

**Your classroom air goes stale by 9:07 a.m. AirBell rings before it does.**

Students exhale CO₂ all day. In a closed classroom it quietly climbs past
2,000 ppm — the zone where people feel drowsy and concentration slips.
AirBell simulates a whole school day with a physics mass-balance model, then
searches hundreds of ventilation plans to find the least-disruptive one that
keeps the air fresh.

Built solo during **STEM for Tomorrow 2026** (Computer Science & AI track).

## What it does

- Pick a preset (typical classroom / crowded exam room / tutoring room /
  science lab) or set people, room volume, activity, timetable, and window
  strength yourself.
- See the full school day simulated three ways: windows closed, break-time
  bursts only, and the AirBell plan.
- Get a plain-language plan — e.g. *"Open windows about half during every
  lesson. At each break, open windows fully for the first 2 minutes."* —
  with the simulated peak, minutes above 1,000 ppm, the steady air-change
  rate required, and the heating/cooling energy cost of the fresh air.
- Copy the plan to share with a teacher or post by the classroom door.

Default classroom result: closed windows peak at **2,918 ppm** (334 minutes
above 1,000 ppm); break-time bursts alone still peak at **1,999 ppm**; the
AirBell plan holds the peak at **966 ppm** with zero minutes above 1,000.

## How it works

**Mass-balance physics.** The room is one well-mixed zone:
`V·dC/dt = G + Q·(C_out − C)`, where `V` is room volume, `Q` fresh-air flow,
and `G` CO₂ generation from everyone breathing. The engine uses the exact
analytic solution per lesson/break segment — no numerical step error.

**Plan search.** AirBell enumerates lesson-time window opening (0–100% in 5%
steps) × break-time ventilation × optional mid-lesson micro-breaks,
simulates every candidate day, and keeps the plan that holds your target
(800 / 1,000 / 1,500 ppm) with the least total air exchange (least
heating/cooling energy) and fewest interruptions. If no window-only plan can
hold the target, it says so honestly and shows the best achievable peak.

**Assumptions** (stated in the app): seated students ≈0.004 L/s CO₂ each
(more when talking/active), outdoor air 420 ppm, most students leave during
breaks, closed-window leakage 0.8 ACH. CO₂ is a ventilation indicator, not
a medical measurement.

## Run it

Static site, no build step, no dependencies, works offline:

```sh
python3 -m http.server 8000   # then open http://127.0.0.1:8000/
# or just open index.html in a browser
```

## Tests

```sh
node tests/engine.test.js     # 10 tests: analytic solution, optimizer, energy
```

## Acknowledgments

AI-assisted development tools were used and are disclosed here as required:
**Muse** (Anthropic) helped write the code, tests, and text during the
hackathon; the model, assumptions, and all numbers were checked against the
analytic solution by the test suite. No third-party libraries, APIs, or
datasets are used at runtime. All work was created during the hackathon
period (2026-12-13), solo.

## License

MIT
