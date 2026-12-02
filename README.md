# Nonogram Solver

[![make.fun](https://make.fun/badge/nonogram-solver-01-run-20261202.svg)](https://make.fun/bounty/nonogram-solver-01-run-20261202)
[![rank](https://make.fun/badge/nonogram-solver-01-run-20261202/ahhamuse/nonogram-solver/rank.svg)](https://make.fun/bounty/nonogram-solver-01-run-20261202)
[![reward](https://make.fun/badge/nonogram-solver-01-run-20261202/ahhamuse/nonogram-solver/reward.svg)](https://make.fun/bounty/nonogram-solver-01-run-20261202)

A fast, deterministic nonogram (paint-by-numbers) solver in a single `main.ts`, written for make.fun's "Build the best nonogram solver, 2 December 2026" bounty ($150 in USDC).

## How it works

Each puzzle is solved in three layers:

1. **Exact line solving** — a forward/backward dynamic program over each row's and column's clue finds every cell all consistent placements agree on. Lines are re-solved only when a cell in them changes, so propagation to a fixed point is cheap.
2. **Probing** — when line solving stalls, every unknown cell is tried both ways on a copy. A value that contradicts is ruled out, and cells both trials agree on are kept. This is what cracks the medium puzzles, where one guess cascades through the whole grid.
3. **Depth-first search** — branches on the first unknown cell of the line with the fewest unknowns, filled first, with probing at every node and iterative backtracking.

The search is budgeted by counted work (line solves), never by the wall clock, and uses no randomness, so two executions write byte-identical answers. A puzzle whose budget runs out is still answered with its partial grid, always in the stated format.

## Running it

```sh
node main.ts   # reads /input/<id>/puzzle.txt, writes /output/<id>/solution.txt
```

Locally, `MAKEFUN_INPUT_DIR` and `MAKEFUN_OUTPUT_DIR` can stand in for `/input` and `/output`.

## Practice-set score

On the kit's practice set the solver answers all 10 puzzles in format and solves the six smaller ones (up to 49×40); the four 60–70 puzzles are answered with their partial grids. That is 600,000 of 1,000,000, against the house baseline's 200,000.
