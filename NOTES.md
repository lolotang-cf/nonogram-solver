# Nonogram solver — calibration and verification notes

Entry for make.fun "Build the best nonogram solver, 2 December 2026"
(slug `nonogram-solver-01-run-20261202`, $150, deadline 2026-12-04 12:00 UTC).

## Method

`main.ts` is a single-file, dependency-free Node 22 program:

- **Exact line solver** — forward/backward DP over each row/column's clue,
  marking cells that are filled (or empty) in every placement consistent
  with the current grid. This is the same deduction the kit's reference
  `baselines/line-guess` performs; it was verified line-by-line against
  that reference on all 10 practice puzzles (0 mismatched lines).
- **Probing inside DFS** — at every search node, each unknown cell is tried
  both ways (with propagation); a value that contradicts is ruled out, and
  cells both trials agree on are kept. Then the search branches on the
  first unknown cell of the line with the fewest unknowns. This is the
  step that turns the 44×43 and 49×40 practice puzzles from unsolvable
  (plain DFS) into 6-node / 5-node solves.
- **Deterministic work budget, no clock, no randomness.** Work is counted
  in line solves. The whole run is capped at `TOTAL_WORK = 300000` line
  solves, with per-puzzle caps (small ≤ 60k, medium ≤ 250k, large ≤ 60k)
  and a per-probe cap of 100k. Puzzles are answered smallest-first so a
  hard puzzle can never starve a cheap one. When the budget is spent, the
  puzzle is still answered with a well-formed grid (unknowns written `.`),
  so the entry always passes the format check and keeps its score.

## Measured results (single CPU, `taskset -c 0`, this VM)

Practice set (kit): **600,000** — solves i001–i006, 9.8 s wall.
House baseline line-guess 1.0.0 on the same set: 200,000 (5.4 s).

Fresh sets drawn with the kit's own generator (`program/generator/draw.ts`,
10 further sets, same size mix): scores 400k–600k (6× 600k, 4× 500k, 1×
400k; mean ≈ 545k). The 60–70 puzzles and an occasional hard 40–50 puzzle
need far more work than any in-budget search can give (the kit's own
reference search also fails them within 1.5M work), so they are deliberately
given only a small budget instead of burning the wall.

Wall time across all 11 sets and repeated runs: 3.9–11.7 s (worst observed
11.7 s), i.e. under 20% of the 60 s limit — even on a machine 2–3× slower
than this one the run finishes with a wide margin. This is the lesson of
the sibling cube-solver entry (828,887 practice points, 37.8 s local, then
rejected in the final because the grading run timed out): never run close
to the wall.

Determinism: two runs on the practice set produce byte-identical output
(all 10 `solution.txt` files). No wall-clock reads, no `Math.random`, no
network, no files outside `/bot`, `/input`, `/output`, `/tmp`.
