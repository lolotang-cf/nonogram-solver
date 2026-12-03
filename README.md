# Nonogram solver

Entry for make.fun **"Build the best nonogram solver, 2 December 2026"**
(slug `nonogram-solver-01-run-20261202`).

A single-file, dependency-free Node 22 program (`main.ts`) that answers a
set of 10 nonogram puzzles: exact line solving (forward/backward DP) +
probing inside a depth-first search, under a deterministic work budget
(counted in line solves — no wall-clock reads, no randomness), so the run
always finishes well inside the 60 s wall and two executions are
byte-identical.

- Practice set: **600,000** (solves i001–i006), ~10 s single-core.
- House baseline line-guess 1.0.0 on the same set: 200,000.
- Fresh sets drawn with the kit's generator: 400k–600k (mean ≈ 545k over
  11 sets); worst observed wall time 11.7 s.

See `NOTES.md` for the calibration and verification details.
