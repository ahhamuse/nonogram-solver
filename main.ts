// Nonogram solver for make.fun's "Build the best nonogram solver, 2 December 2026".
//
// One run answers a whole set of 10 puzzles: it reads /input/<id>/puzzle.txt
// (width, height, then one line of block lengths per row and per column, an
// empty clue written as 0) and writes /output/<id>/solution.txt, one line per
// row of '#' (filled) and '.' (empty).
//
// Method, per puzzle:
//   1. Exact line solving. For every row and column, a forward/backward
//      dynamic program over the clue's blocks finds the cells every
//      placement agrees on. Lines are re-solved only when a cell in them
//      changes (dirty-line propagation to a fixed point).
//   2. Probing. When line solving stalls, every unknown cell is tried both
//      ways on a copy; a value that contradicts is ruled out, and cells both
//      trials agree on are kept. This is what cracks the medium puzzles,
//      where a single guess cascades through the whole grid.
//   3. Depth-first search. Branch on the first unknown cell of the line with
//      the fewest unknowns, filled first, with probing at every node.
//      Backtracking is iterative (explicit frames), so no recursion limit.
//
// Determinism: the search is budgeted by counted work (line solves), never
// by the wall clock, and it uses no randomness, no dates and no environment
// value as a source of variation, so two executions write identical bytes.
// A puzzle whose budget runs out is still answered with its partial grid
// (unknown cells written empty), which is always in the stated format.
//
// Budgets are counted in line solves and split by puzzle size; the whole
// set shares one global budget so a hard puzzle cannot eat the run.

import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const UNKNOWN = 0;
const FILLED = 1;
const EMPTY = 2;

const INPUT_DIR = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const OUTPUT_DIR = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

// Work budgets (line solves). A puzzle that cannot be solved inside its
// budget is answered with its partial grid instead of timing out the run.
const GLOBAL_BUDGET = 700000;

function budgetFor(area) {
  if (area <= 1200) return 150000;
  if (area <= 2600) return 200000;
  return 80000;
}

function parsePuzzle(text) {
  const lines = text.trim().split('\n');
  const [width, height] = lines[0].split(' ').map(Number);
  const clue = (l) => (l.trim() === '0' ? [] : l.trim().split(/\s+/).map(Number));
  const rows = lines.slice(1, 1 + height).map(clue);
  const cols = lines.slice(1 + height, 1 + height + width).map(clue);
  return { width, height, rows, cols };
}

function gridText(puzzle, grid) {
  const out = [];
  for (let y = 0; y < puzzle.height; y++) {
    let row = '';
    for (let x = 0; x < puzzle.width; x++) {
      row += grid[y * puzzle.width + x] === FILLED ? '#' : '.';
    }
    out.push(row);
  }
  return out.join('\n') + '\n';
}

function makeSolver(puzzle) {
  const { width: W, height: H, rows, cols } = puzzle;
  const N = W * H;
  const maxL = Math.max(W, H);
  let work = 0;

  // Scratch buffers reused by every line solve. They are re-initialised on
  // each call: fwd[j][0] and bwd[j][L] are never written by the recurrences,
  // so they are zeroed explicitly (a stale value there would invent
  // placements that do not exist).
  const fwd = new Uint8Array(64 * (maxL + 1));
  const bwd = new Uint8Array(64 * (maxL + 2));
  const emptyBefore = new Int32Array(maxL + 1);
  const filledBefore = new Int32Array(maxL + 1);
  const canEmpty = new Uint8Array(maxL);
  const fillMark = new Int32Array(maxL + 1);
  const lineBuf = new Int8Array(maxL);
  const outBuf = new Int8Array(maxL);

  // Solve one line exactly: `line` (UNKNOWN/FILLED/EMPTY) against `clue`.
  // Writes the cells every consistent placement agrees on into `out`
  // (leaving the rest UNKNOWN) and answers true, or false on contradiction.
  function solveLine(line, L, clue, out) {
    const k = clue.length;
    const W1 = L + 1;
    const W2 = L + 2;
    for (let j = 1; j <= k; j++) fwd[j * W1] = 0;
    for (let j = 0; j < k; j++) bwd[j * W2 + L] = 0;
    for (let i = 0; i < L; i++) {
      emptyBefore[i + 1] = emptyBefore[i] + (line[i] === EMPTY ? 1 : 0);
      filledBefore[i + 1] = filledBefore[i] + (line[i] === FILLED ? 1 : 0);
    }
    // fwd[j][i]: the first j blocks fit in the first i cells.
    for (let i = 0; i <= L; i++) fwd[i] = filledBefore[i] === 0 ? 1 : 0;
    for (let j = 1; j <= k; j++) {
      const len = clue[j - 1];
      const base = j * W1;
      const prev = (j - 1) * W1;
      for (let i = 1; i <= L; i++) {
        let ok = fwd[base + i - 1] === 1 && line[i - 1] !== FILLED;
        const s = i - len;
        if (!ok && s >= 0 && emptyBefore[i] - emptyBefore[s] === 0) {
          if (j === 1) ok = fwd[s] === 1;
          else ok = s >= 1 && line[s - 1] !== FILLED && fwd[prev + s - 1] === 1;
        }
        fwd[base + i] = ok ? 1 : 0;
      }
    }
    if (fwd[k * W1 + L] !== 1) return false;
    // bwd[j][i]: blocks j..k-1 fit in cells [i, L).
    for (let i = 0; i <= L; i++) bwd[k * W2 + i] = filledBefore[L] - filledBefore[i] === 0 ? 1 : 0;
    for (let j = k - 1; j >= 0; j--) {
      const len = clue[j];
      const base = j * W2;
      const next = (j + 1) * W2;
      for (let i = L - 1; i >= 0; i--) {
        let ok = line[i] !== FILLED && bwd[base + i + 1] === 1;
        const e = i + len;
        if (!ok && e <= L && emptyBefore[e] - emptyBefore[i] === 0) {
          if (j === k - 1) ok = bwd[k * W2 + e] === 1;
          else ok = e < L && line[e] !== FILLED && bwd[next + e + 1] === 1;
        }
        bwd[base + i] = ok ? 1 : 0;
      }
    }
    // A cell can be empty when some split of the blocks leaves it out.
    for (let c = 0; c < L; c++) canEmpty[c] = 0;
    for (let c = 0; c < L; c++) {
      if (line[c] === FILLED) continue;
      for (let j = 0; j <= k; j++) {
        if (fwd[j * W1 + c] === 1 && bwd[j * W2 + c + 1] === 1) {
          canEmpty[c] = 1;
          break;
        }
      }
    }
    // A cell can be filled when some block covers it; mark every such span.
    for (let c = 0; c <= L; c++) fillMark[c] = 0;
    for (let j = 0; j < k; j++) {
      const len = clue[j];
      for (let s = 0; s + len <= L; s++) {
        if (emptyBefore[s + len] - emptyBefore[s] !== 0) continue;
        const left = j === 0
          ? fwd[s] === 1
          : s >= 1 && line[s - 1] !== FILLED && fwd[j * W1 + s - 1] === 1;
        if (!left) continue;
        const e = s + len;
        const right = j === k - 1
          ? bwd[k * W2 + e] === 1
          : e < L && line[e] !== FILLED && bwd[(j + 1) * W2 + e + 1] === 1;
        if (!right) continue;
        fillMark[s]++;
        fillMark[e]--;
      }
    }
    let run = 0;
    for (let c = 0; c < L; c++) {
      run += fillMark[c];
      const f = run > 0;
      const e = canEmpty[c] === 1;
      if (!f && !e) return false;
      out[c] = line[c] !== UNKNOWN ? line[c] : f && e ? UNKNOWN : f ? FILLED : EMPTY;
    }
    return true;
  }

  // Line solving to a fixed point on `grid` (changed in place), starting
  // from the dirty rows/columns given. Answers 'solved', 'stuck' or
  // 'contradiction'.
  function propagate(grid, rd, cd) {
    for (let more = true; more;) {
      more = false;
      for (let y = 0; y < H; y++) {
        if (!rd[y]) continue;
        rd[y] = 0;
        let unk = 0;
        for (let x = 0; x < W; x++) {
          lineBuf[x] = grid[y * W + x];
          if (lineBuf[x] === UNKNOWN) unk++;
        }
        if (!unk) continue;
        work++;
        if (!solveLine(lineBuf, W, rows[y], outBuf)) return 'contradiction';
        for (let x = 0; x < W; x++) {
          if (outBuf[x] !== lineBuf[x] && outBuf[x] !== UNKNOWN) {
            grid[y * W + x] = outBuf[x];
            cd[x] = 1;
            more = true;
          }
        }
      }
      for (let x = 0; x < W; x++) {
        if (!cd[x]) continue;
        cd[x] = 0;
        let unk = 0;
        for (let y = 0; y < H; y++) {
          lineBuf[y] = grid[y * W + x];
          if (lineBuf[y] === UNKNOWN) unk++;
        }
        if (!unk) continue;
        work++;
        if (!solveLine(lineBuf, H, cols[x], outBuf)) return 'contradiction';
        for (let y = 0; y < H; y++) {
          if (outBuf[y] !== lineBuf[y] && outBuf[y] !== UNKNOWN) {
            grid[y * W + x] = outBuf[y];
            rd[y] = 1;
            more = true;
          }
        }
      }
    }
    for (let i = 0; i < N; i++) if (grid[i] === UNKNOWN) return 'stuck';
    return 'solved';
  }

  function allDirty() {
    return [new Uint8Array(H).fill(1), new Uint8Array(W).fill(1)];
  }

  // Probing on `grid` (changed in place): line solving, then each unknown
  // cell tried filled and empty; a value that contradicts is ruled out, and
  // cells both trials agree on are kept. Repeats until a full pass moves
  // nothing, or the work budget is spent (then 'stuck').
  function probe(grid, budget) {
    const st = propagate(grid, ...allDirty());
    if (st !== 'stuck') return st;
    for (let moved = true; moved;) {
      moved = false;
      for (let cell = 0; cell < N; cell++) {
        if (grid[cell] !== UNKNOWN) continue;
        if (work > budget) return 'stuck';
        const y = (cell / W) | 0;
        const x = cell % W;
        const gA = grid.slice();
        gA[cell] = FILLED;
        const rdA = new Uint8Array(H);
        const cdA = new Uint8Array(W);
        rdA[y] = 1;
        cdA[x] = 1;
        const sA = propagate(gA, rdA, cdA);
        if (sA === 'solved') {
          grid.set(gA);
          return 'solved';
        }
        const gB = grid.slice();
        gB[cell] = EMPTY;
        const rdB = new Uint8Array(H);
        const cdB = new Uint8Array(W);
        rdB[y] = 1;
        cdB[x] = 1;
        const sB = propagate(gB, rdB, cdB);
        if (work > budget) return 'stuck';
        if (sB === 'solved' && sA === 'contradiction') {
          grid.set(gB);
          return 'solved';
        }
        if (sA === 'contradiction' && sB === 'contradiction') return 'contradiction';
        let changed = false;
        if (sA === 'contradiction') {
          grid.set(gB);
          changed = true;
        } else if (sB === 'contradiction') {
          grid.set(gA);
          changed = true;
        } else {
          for (let i = 0; i < N; i++) {
            if (grid[i] === UNKNOWN && gA[i] !== UNKNOWN && gA[i] === gB[i]) {
              grid[i] = gA[i];
              changed = true;
            }
          }
          if (changed) {
            const s = propagate(grid, ...allDirty());
            if (s !== 'stuck') return s;
          }
        }
        if (changed) moved = true;
      }
    }
    return 'stuck';
  }

  // The unknown cell to branch on: the first unknown cell of the line with
  // the fewest unknown cells.
  function branchCell(grid) {
    let best = -1;
    let bestCount = Infinity;
    for (let y = 0; y < H; y++) {
      let n = 0;
      let first = -1;
      for (let x = 0; x < W; x++) {
        if (grid[y * W + x] === UNKNOWN) {
          n++;
          if (first < 0) first = y * W + x;
        }
      }
      if (n > 0 && n < bestCount) {
        bestCount = n;
        best = first;
      }
    }
    for (let x = 0; x < W; x++) {
      let n = 0;
      let first = -1;
      for (let y = 0; y < H; y++) {
        if (grid[y * W + x] === UNKNOWN) {
          n++;
          if (first < 0) first = y * W + x;
        }
      }
      if (n > 0 && n < bestCount) {
        bestCount = n;
        best = first;
      }
    }
    return best;
  }

  // Depth-first search within `budget` line solves. Returns the solved grid,
  // or null when the budget runs out or the tree is exhausted (the caller
  // then answers with the partial grid).
  function solve(budget) {
    const root = new Int8Array(N);
    const settle = (g) => probe(g, budget);
    const st0 = settle(root);
    if (st0 === 'solved') return root;
    if (st0 === 'contradiction') return null;
    const frames = [];
    let cur = root;
    while (true) {
      if (work > budget) return cur; // budget spent: answer with the partial grid
      const cell = branchCell(cur);
      if (cell < 0) return cur;
      const y = (cell / W) | 0;
      const x = cell % W;
      const g1 = cur.slice();
      g1[cell] = FILLED;
      const rd1 = new Uint8Array(H);
      const cd1 = new Uint8Array(W);
      rd1[y] = 1;
      cd1[x] = 1;
      const s1 = settle(g1);
      if (s1 === 'solved') return g1;
      if (s1 === 'stuck') {
        frames.push({ grid: cur, cell, val: EMPTY });
        cur = g1;
        continue;
      }
      const g2 = cur.slice();
      g2[cell] = EMPTY;
      const rd2 = new Uint8Array(H);
      const cd2 = new Uint8Array(W);
      rd2[y] = 1;
      cd2[x] = 1;
      const s2 = settle(g2);
      if (s2 === 'solved') return g2;
      if (s2 === 'stuck') {
        frames.push({ grid: cur, cell, val: -1 });
        cur = g2;
        continue;
      }
      let back = false;
      while (frames.length) {
        const f = frames.pop();
        if (f.val === -1) continue;
        const g = f.grid.slice();
        g[f.cell] = f.val;
        const yy = (f.cell / W) | 0;
        const xx = f.cell % W;
        const rdd = new Uint8Array(H);
        const cdd = new Uint8Array(W);
        rdd[yy] = 1;
        cdd[xx] = 1;
        const s = settle(g);
        if (s === 'solved') return g;
        if (s === 'stuck') {
          frames.push({ grid: f.grid, cell: f.cell, val: -1 });
          cur = g;
          back = true;
          break;
        }
      }
      if (!back) return null;
    }
  }

  return { solve, getWork: () => work };
}

let spent = 0;
for (const id of readdirSync(INPUT_DIR).sort()) {
  const puzzle = parsePuzzle(readFileSync(join(INPUT_DIR, id, 'puzzle.txt'), 'utf8'));
  const area = puzzle.width * puzzle.height;
  const budget = Math.min(budgetFor(area), GLOBAL_BUDGET - spent);
  const solver = makeSolver(puzzle);
  const solved = budget > 0 ? solver.solve(budget) : null;
  spent += solver.getWork();
  // An unsolved puzzle is answered with its partial grid (unknown cells
  // empty): always in the stated format, worth 0 points but never unanswered.
  const grid = solved ?? new Int8Array(area);
  mkdirSync(join(OUTPUT_DIR, id), { recursive: true });
  writeFileSync(join(OUTPUT_DIR, id, 'solution.txt'), gridText(puzzle, grid));
}
