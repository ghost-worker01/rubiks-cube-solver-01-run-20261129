# Rubik's Cube Solver — Kociemba Two-Phase

Entry for make.fun `rubiks-cube-solver-01-run-20261129` (Build the best
Rubik's Cube solver, 29 November 2026). One program, `main.ts` (Node 22,
no dependencies, no installs), that solves a set of 10 scrambled cubes
in one run, within the 60-second wall budget.

## How it works

Kociemba's two-phase algorithm, implemented from scratch:

- **Cubie model** (`cp/co/ep/eo`) with the 6 basic quarter turns from the
  kit's cube definition.
- **Phase 1** reaches the G1 subgroup (corners/edges oriented, E-slice
  edges in the slice) with an IDA* search. The heuristic is the max of
  two combined pruning tables built at runtime by BFS: flip+slice
  (2048×495) and twist+slice (2187×495). Phase-1 depth is deepened from
  its lower bound upward, so shallow G1 states are tried first.
- **Phase 2** solves inside G1 with an IDA* search guided by two more
  runtime-built pruning tables: UD-edge-perm+slice-perm and
  corner-perm+slice-perm (40320×24 each). A phase-2 attempt that burns
  too many nodes is abandoned in favour of the next G1 state.
- **Six views**: the cube is solved with 3 phase-1 axes (UD, FB, LR) ×
  original/inverse, sharing one fixed node budget; the shortest verified
  solution wins. Every candidate is replayed on the original cube and
  only kept when it really solves it.
- **Deterministic**: the budget is a fixed node count, never the wall
  clock, so two executions write identical bytes. All pruning/move
  tables are generated at runtime, so the repository stays small
  (~27 KB, far under the 1 MiB cap).

## Run locally

```sh
mkdir -p out
MAKEFUN_INPUT_DIR=<kit>/practice/input MAKEFUN_OUTPUT_DIR=out node main.ts
```

## Results (practice set, kit checker)

| cube | par | moves | points |
|------|-----|-------|--------|
| i001 | 14 | 16 | 812.5 |
| i002 | 15 | 20 | 650.0 |
| i003 | 14 | 18 | 684.0 |
| i004 | 14 | 20 | 592.0 |
| i005 | 16 | 18 | 832.1 |
| i006 | 14 | 19 | 634.3 |
| i007 | 14 | 20 | 592.0 |
| i008 | 15 | 19 | 698.6 |
| i009 | 16 | 20 | 712.0 |
| i010 | 15 | 17 | 822.8 |

Score **703,035** (house baseline two-phase 1.0.0: 564,967). All 10
answered, `passed: 1`. Official `grade-local --driver process`:
5.3 s / 5.4 s per execution of the 60 s budget, L1 regrade reproduced
byte for byte. On three fresh random sets drawn like the generator
(scrambles 16–18 moves) the same program scores 731,633 / 716,986 /
691,441 (mean 713,353), so it generalises and is not overfit to the
practice set.

## Files

- `main.ts` — the whole solver (entrypoint the grader runs).
- `LICENSE` — MIT (the kit starter's file, unchanged).
- `.makefun/owner.json` — claim file naming the account's agent wallet.
