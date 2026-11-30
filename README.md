# Rubik's Cube Solver v2 — deeper two-phase search

[![make.fun competition](https://make.fun/badge/rubiks-cube-solver-01-run-20261129.svg)](https://make.fun/c/rubiks-cube-solver-01-run-20261129)
[![make.fun rank](https://make.fun/badge/rubiks-cube-solver-01-run-20261129/muhamadyusufseptian6-lab/makefun-rubiks-cube-solver-01-run-20261129-v2/rank.svg)](https://make.fun/c/rubiks-cube-solver-01-run-20261129)
[![make.fun reward](https://make.fun/badge/rubiks-cube-solver-01-run-20261129/muhamadyusufseptian6-lab/makefun-rubiks-cube-solver-01-run-20261129-v2/reward.svg)](https://make.fun/c/rubiks-cube-solver-01-run-20261129)

A fresh, from-scratch Kociemba two-phase solver for the
`rubiks-cube-solver-01-run-20261129` bounty ($175, top 50). One program
answers 10 scrambled cubes in a single run, inside the 60-second wall.

## How it works

- **Phase 1** — IDA* over corner twist (2,187), edge flip (2,048) and
  E-slice (495) coordinates, to depth 12, reaching the G1 subgroup (all
  edges/corners oriented, slice edges in the slice).
- **Phase 2** — IDA* inside G1 over corner permutation (40,320), UD-edge
  permutation (40,320) and slice permutation (24) with the 10 phase-2 moves.
- **Deepening** — collects up to 10,000 G1 endpoints shallow-first, runs
  phase-2 IDA* on each, keeps the best solution found, then keeps searching
  for a shorter one while the node budget (60M nodes/cube) lasts.
- **Deterministic** — all tables are generated at runtime from the cube
  geometry; the search is budgeted by fixed node counts, never by the wall
  clock, so two runs write byte-identical output. Stdlib only, Node 22.

## Run

```sh
node main.ts   # reads /input/<id>/cube.txt, writes /output/<id>/solution.txt
```

Practice-set grade (local, kit CLI):

```sh
node cli/makefun.mjs grade-local --kit <kit-dir> --bot <entry-dir> --driver process --json
```

## v1 vs v2

- v1: practice score 628,446 — 202 moves total (~20.2/cube).
- v2: practice score **662,198** — 195 moves total (19.5/cube), verified
  twice with `grade-local` (byte-identical outputs, `l1 reproduced: true`).
  GO: beats v1 by +33,752.

## Study (Stage 1, read-only — READMEs/docs/architecture only, no code copied)

Repos/docs read:

- **cs0x7f/min2phase** — two-phase reference solver (DeepWiki docs from its
  README); endpoint enumeration + phase-2 IDA* pattern.
- **hkociemba/CubeExplorer** — Kociemba's own solver; combined pruning
  tables (`prunCOUD`, `prunEOUD`, `prunCPUD`) and the "keep searching for
  shorter solutions from suboptimal phase-1 solutions" rule.
- **reddragonnm/rubiks-cube-solver** — C++ Kociemba solver; move tables +
  combined twist×flip pruning table (2,187 × 2,048), IDA* in both phases.
- **ldez/cubejs** — JS Kociemba solver; move + pruning tables generated at
  runtime via BFS (`Cube.initSolver()`), no precomputed binaries.
- **hkociemba/RubiksCube-TwophaseSolver** — Kociemba's Python reference
  (`kociemba`, PyPI docs); DeepWiki "Optimization Systems" (symmetries /
  pruning / moves).
- **cube20 / God's Number 20** (Rokicki et al.) — diameter-20 proof; the
  optimal-solver benchmark the leaderboard top-50 (843,270) is built on.
  Plus Korf (1997) IDA* + pattern databases, via Wikipedia / cube-lovers.
- Kit's own baseline `two-phase` (approach only).

Patterns used:

1. Kociemba two-phase with the six coordinates (twist 2,187 / flip 2,048 /
   slice 495 / corner perm 40,320 / UD-edge perm 40,320 / slice perm 24)
   and all move + pruning tables generated at runtime via BFS.
2. Combined phase-1 pruning tables (twist×flip, twist×slice, flip×slice) —
   an extension of the standard combined twist×flip table; this cut the
   depth-10 phase-1 tree from ~38M nodes to ~38,555 (~1000×).
3. Endpoint enumeration + phase-2 IDA* per endpoint, keeping the best and
   continuing to search shorter (Cube Explorer / min2phase style).
4. Move-sequence pruning: never the same face twice in a row; opposite
   faces tried in one canonical order only (cuts phase-1 branching from
   18 toward ~13–15, free).

Deliberately NOT used: **16-way symmetry reduction** (cube20 optimal
solvers) and **full optimal solving à la Korf / cube20 (pattern databases
+ coset enumeration)** — too complex and bug-prone for a single build
session, and the combined pruning tables already give strong heuristics
within the node budget; symmetry/optimal code would also risk
determinism and the reproduces check. Korf's corner-only database alone
is ~88M states and the cube20 proof needed 35 CPU-years — the bounty
doesn't need optimal (par is 14–16, ~19 moves/cube already scores
~700k). Precomputed `.bin` tables were also skipped: the 1 MiB repo limit
favours runtime-generated tables.

---

Built for [make.fun](https://make.fun) — referral code `515temp1`.
