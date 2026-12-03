// Nonogram solver for make.fun "Build the best nonogram solver, 2 December 2026".
// v2: line propagation + probing inside DFS (the kit's reference search showed
// probing at every node solves 44x43 in 76k work and 49x40 in 9k work, where
// plain DFS fails). All deterministic: work is counted in line solves, never
// the clock; no randomness. An unsolved puzzle is still answered with a
// well-formed grid (unknowns written empty) so the entry stays "passed".

import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const UNKNOWN = 0;
const FILLED = 1;
const EMPTY = 2;

// Work budget: the whole run may spend at most this many line solves.
// Calibrated so the slowest execution stays well inside the 60 s wall even
// on a machine several times slower than this one (see NOTES.md).
const TOTAL_WORK = 300000;
// Per-node probe cap: one probing call may spend at most this many line
// solves, so a node where probing finds nothing cannot eat the run.
const PROBE_CAP = 100000;

function puzzleCap(cells) {
  if (cells <= 900) return 60000; // up to ~30x30
  if (cells <= 2600) return 250000; // up to ~50x50
  return 60000; // 60-70 a side
}

// ---------------------------------------------------------------------------
// Input
// ---------------------------------------------------------------------------
function readPuzzle(text) {
  const lines = text.split('\n').filter((l) => l.length > 0);
  const [width, height] = lines[0].split(' ').map(Number);
  const rows = [];
  const cols = [];
  for (let y = 0; y < height; y++) {
    const s = lines[1 + y].trim();
    rows.push(s === '0' ? [] : s.split(' ').map(Number));
  }
  for (let x = 0; x < width; x++) {
    const s = lines[1 + height + x].trim();
    cols.push(s === '0' ? [] : s.split(' ').map(Number));
  }
  return { width, height, rows, cols };
}

function gridText(puzzle, grid) {
  const { width, height } = puzzle;
  const out = [];
  for (let y = 0; y < height; y++) {
    let line = '';
    for (let x = 0; x < width; x++) line += grid[y * width + x] === FILLED ? '#' : '.';
    out.push(line);
  }
  return out.join('\n') + '\n';
}

// ---------------------------------------------------------------------------
// Line solver: exact DP. `line` is an Int8Array-like of 0/1/2, `clue` an array
// of block lengths. Writes the forced cells into `out`. Returns false on
// contradiction. Scratch buffers in `ws` are reused.
// ---------------------------------------------------------------------------
function solveLine(line, clue, out, ws) {
  const L = line.length;
  const k = clue.length;
  const emptyBefore = ws.emptyBefore;
  const filledBefore = ws.filledBefore;
  // The DP writes fwd[j][i] for i >= 1 (j >= 1) and bwd[j][i] for i < L,
  // leaving fwd[j][0] and bwd[j][L] untouched; the buffers are reused across
  // calls, so zero them first or stale values corrupt the DP.
  const W1 = L + 1;
  const fwd = ws.fwd;
  const W2 = L + 2;
  const bwd = ws.bwd;
  fwd.fill(0, 0, (k + 1) * W1);
  bwd.fill(0, 0, (k + 1) * W2);
  emptyBefore[0] = 0;
  filledBefore[0] = 0;
  for (let i = 0; i < L; i++) {
    emptyBefore[i + 1] = emptyBefore[i] + (line[i] === EMPTY ? 1 : 0);
    filledBefore[i + 1] = filledBefore[i] + (line[i] === FILLED ? 1 : 0);
  }
  const noEmpty = (a, b) => emptyBefore[b] - emptyBefore[a] === 0;
  const noFilled = (a, b) => filledBefore[b] - filledBefore[a] === 0;

  for (let i = 0; i <= L; i++) fwd[i] = noFilled(0, i) ? 1 : 0;
  for (let j = 1; j <= k; j++) {
    const len = clue[j - 1];
    const base = j * W1;
    const prev = (j - 1) * W1;
    for (let i = 1; i <= L; i++) {
      let ok = fwd[base + i - 1] === 1 && line[i - 1] !== FILLED;
      const s = i - len;
      if (!ok && s >= 0 && noEmpty(s, i)) {
        if (j === 1) ok = fwd[s] === 1;
        else ok = s >= 1 && line[s - 1] !== FILLED && fwd[prev + s - 1] === 1;
      }
      fwd[base + i] = ok ? 1 : 0;
    }
  }
  if (fwd[k * W1 + L] !== 1) return false;

  for (let i = 0; i <= L; i++) bwd[k * W2 + i] = noFilled(i, L) ? 1 : 0;
  for (let j = k - 1; j >= 0; j--) {
    const len = clue[j];
    const base = j * W2;
    const next = (j + 1) * W2;
    for (let i = L - 1; i >= 0; i--) {
      let ok = line[i] !== FILLED && bwd[base + i + 1] === 1;
      const e = i + len;
      if (!ok && e <= L && noEmpty(i, e)) {
        if (j === k - 1) ok = bwd[k * W2 + e] === 1;
        else ok = e < L && line[e] !== FILLED && bwd[next + e + 1] === 1;
      }
      bwd[base + i] = ok ? 1 : 0;
    }
  }

  const canEmpty = ws.canEmpty;
  for (let c = 0; c < L; c++) {
    if (line[c] === FILLED) {
      canEmpty[c] = 0;
      continue;
    }
    let e = 0;
    for (let j = 0; j <= k; j++) {
      if (fwd[j * W1 + c] === 1 && bwd[j * W2 + c + 1] === 1) {
        e = 1;
        break;
      }
    }
    canEmpty[c] = e;
  }
  const fillMark = ws.fillMark;
  for (let i = 0; i <= L; i++) fillMark[i] = 0;
  for (let j = 0; j < k; j++) {
    const len = clue[j];
    for (let s = 0; s + len <= L; s++) {
      if (!noEmpty(s, s + len)) continue;
      const left = j === 0 ? fwd[s] === 1 : s >= 1 && line[s - 1] !== FILLED && fwd[j * W1 + s - 1] === 1;
      if (!left) continue;
      const e = s + len;
      const right =
        j === k - 1 ? bwd[k * W2 + e] === 1 : e < L && line[e] !== FILLED && bwd[(j + 1) * W2 + e + 1] === 1;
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
    out[c] = f && e ? UNKNOWN : f ? FILLED : EMPTY;
  }
  return true;
}

function makeWs(maxL, maxK) {
  return {
    emptyBefore: new Int32Array(maxL + 1),
    filledBefore: new Int32Array(maxL + 1),
    fwd: new Uint8Array((maxK + 1) * (maxL + 1)),
    bwd: new Uint8Array((maxK + 1) * (maxL + 2)),
    canEmpty: new Uint8Array(maxL),
    fillMark: new Int32Array(maxL + 1),
    rowBuf: new Int8Array(maxL),
    rowOut: new Int8Array(maxL),
    colBuf: new Int8Array(maxL),
    colOut: new Int8Array(maxL),
    dr: new Uint8Array(maxL),
    dc: new Uint8Array(maxL),
    seen: new Uint8Array((maxL + 2) * (maxL + 2)),
    trialA: new Int8Array(maxL * maxL),
    trialB: new Int8Array(maxL * maxL),
    chA: [],
    chB: [],
  };
}

// ---------------------------------------------------------------------------
// Propagation to a fixed point. `S` is the solver state {work, limit, ws}.
// `dirtyRows`/`dirtyCols` restrict the first pass; null means all dirty.
// `changed` (optional) collects indices of cells this call set, for the
// probe's agreement check. Returns 'solved' | 'stuck' | 'contradiction'.
// Sets S.exhausted when the work limit is hit.
// ---------------------------------------------------------------------------
function propagate(puzzle, grid, S, dirtyRows, dirtyCols, changed) {
  const { width: W, height: H, rows, cols } = puzzle;
  const ws = S.ws;
  const rowDirty = dirtyRows ?? new Uint8Array(H).fill(1);
  const colDirty = dirtyCols ?? new Uint8Array(W).fill(1);
  for (let more = true; more; ) {
    more = false;
    for (let y = 0; y < H; y++) {
      if (!rowDirty[y]) continue;
      rowDirty[y] = 0;
      let unknown = 0;
      for (let x = 0; x < W; x++) {
        ws.rowBuf[x] = grid[y * W + x];
        if (ws.rowBuf[x] === UNKNOWN) unknown++;
      }
      if (unknown === 0) continue;
      if (++S.work > S.limit) {
        S.exhausted = true;
        return 'stuck';
      }
      if (!solveLine(ws.rowBuf.subarray(0, W), rows[y], ws.rowOut, ws)) return 'contradiction';
      for (let x = 0; x < W; x++) {
        if (ws.rowOut[x] !== ws.rowBuf[x]) {
          grid[y * W + x] = ws.rowOut[x];
          if (changed) changed.push(y * W + x);
          colDirty[x] = 1;
          more = true;
        }
      }
    }
    for (let x = 0; x < W; x++) {
      if (!colDirty[x]) continue;
      colDirty[x] = 0;
      let unknown = 0;
      for (let y = 0; y < H; y++) {
        ws.colBuf[y] = grid[y * W + x];
        if (ws.colBuf[y] === UNKNOWN) unknown++;
      }
      if (unknown === 0) continue;
      if (++S.work > S.limit) {
        S.exhausted = true;
        return 'stuck';
      }
      if (!solveLine(ws.colBuf.subarray(0, H), cols[x], ws.colOut, ws)) return 'contradiction';
      for (let y = 0; y < H; y++) {
        if (ws.colOut[y] !== ws.colBuf[y]) {
          grid[y * W + x] = ws.colOut[y];
          if (changed) changed.push(y * W + x);
          rowDirty[y] = 1;
          more = true;
        }
      }
    }
  }
  for (let i = 0; i < grid.length; i++) if (grid[i] === UNKNOWN) return 'stuck';
  return verify(puzzle, grid) ? 'solved' : 'contradiction';
}

function verify(puzzle, grid) {
  const { width: W, height: H, rows, cols } = puzzle;
  for (let y = 0; y < H; y++) {
    if (!sameClue(lineClueOf(grid, y * W, W, 1), rows[y])) return false;
  }
  for (let x = 0; x < W; x++) {
    if (!sameClue(lineClueOf(grid, x, H, W), cols[x])) return false;
  }
  return true;
}

function lineClueOf(grid, start, len, stride) {
  const out = [];
  let run = 0;
  for (let i = 0; i < len; i++) {
    const c = grid[start + i * stride];
    if (c === FILLED) run++;
    else if (run > 0) {
      out.push(run);
      run = 0;
    }
  }
  if (run > 0) out.push(run);
  return out;
}

function sameClue(a, b) {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

// ---------------------------------------------------------------------------
// Probing on `grid` (changed in place), capped at `cap` work units for this
// call: try every unknown cell both ways; rule out contradicting values,
// keep cells both trials agree on. The grid must already be propagated to a
// fixed point on entry. Returns 'solved' | 'stuck' | 'contradiction'.
// Deterministic: cells are tried in row-major order.
// ---------------------------------------------------------------------------
function probe(puzzle, grid, S, cap) {
  const { width: W, height: H } = puzzle;
  const ws = S.ws;
  const startWork = S.work;
  for (let moved = true; moved; ) {
    moved = false;
    for (let cell = 0; cell < grid.length; cell++) {
      if (grid[cell] !== UNKNOWN) continue;
      if (S.exhausted || S.work - startWork >= cap) return 'stuck';
      // Trial FILLED.
      const gA = ws.trialA;
      gA.set(grid);
      gA[cell] = FILLED;
      ws.dr.fill(0);
      ws.dc.fill(0);
      ws.dr[(cell / W) | 0] = 1;
      ws.dc[cell % W] = 1;
      ws.chA.length = 0;
      const a = propagate(puzzle, gA, S, ws.dr, ws.dc, ws.chA);
      if (a === 'solved') {
        grid.set(gA.subarray(0, grid.length));
        return 'solved';
      }
      // Trial EMPTY.
      const gB = ws.trialB;
      gB.set(grid);
      gB[cell] = EMPTY;
      ws.dr.fill(0);
      ws.dc.fill(0);
      ws.dr[(cell / W) | 0] = 1;
      ws.dc[cell % W] = 1;
      ws.chB.length = 0;
      const b = propagate(puzzle, gB, S, ws.dr, ws.dc, ws.chB);
      if (b === 'solved' && a === 'contradiction') {
        grid.set(gB.subarray(0, grid.length));
        return 'solved';
      }
      if (a === 'contradiction' && b === 'contradiction') return 'contradiction';
      let changed = false;
      let changedRows = null;
      let changedCols = null;
      if (a === 'contradiction') {
        grid.set(gB.subarray(0, grid.length));
        changed = true;
        changedRows = ws.chB;
      } else if (b === 'contradiction') {
        grid.set(gA.subarray(0, grid.length));
        changed = true;
        changedRows = ws.chA;
      } else {
        // Cells both trials agree on (only those either trial changed).
        const seen = ws.seen;
        const agree = [];
        for (const i of ws.chA) {
          if (seen[i]) continue;
          seen[i] = 1;
          if (grid[i] === UNKNOWN && gA[i] !== UNKNOWN && gA[i] === gB[i]) agree.push(i);
        }
        for (const i of ws.chB) {
          if (seen[i]) continue;
          seen[i] = 1;
          if (grid[i] === UNKNOWN && gA[i] !== UNKNOWN && gA[i] === gB[i]) agree.push(i);
        }
        for (const i of ws.chA) seen[i] = 0;
        for (const i of ws.chB) seen[i] = 0;
        if (agree.length > 0) {
          changed = true;
          changedRows = agree;
          for (const i of agree) grid[i] = gA[i];
        }
      }
      if (changed) {
        // Re-propagate only the rows/cols the new cells touch (plus the
        // trial cell itself, which the trial's changed list does not hold).
        const dr = ws.dr;
        const dc = ws.dc;
        dr.fill(0);
        dc.fill(0);
        dr[(cell / W) | 0] = 1;
        dc[cell % W] = 1;
        for (const i of changedRows) {
          dr[(i / W) | 0] = 1;
          dc[i % W] = 1;
        }
        const r = propagate(puzzle, grid, S, dr, dc, null);
        if (r !== 'stuck') return r;
        moved = true;
      }
      if (S.exhausted || S.work - startWork >= cap) return 'stuck';
    }
  }
  return 'stuck';
}

// ---------------------------------------------------------------------------
// Depth-first search: at each node, propagate + probe (capped), then branch
// on the first unknown cell of the line with the fewest unknown cells.
// ---------------------------------------------------------------------------
function branchCell(puzzle, grid) {
  const { width: W, height: H } = puzzle;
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

function dfs(puzzle, grid, S) {
  // The grid arrives already propagated to a fixed point.
  if (S.exhausted) return null;
  const st = probe(puzzle, grid, S, PROBE_CAP);
  if (st === 'solved') return grid;
  if (st === 'contradiction' || S.exhausted) return null;
  const { width: W, height: H } = puzzle;
  const cell = branchCell(puzzle, grid);
  if (cell < 0) return verify(puzzle, grid) ? grid : null;
  for (const v of [FILLED, EMPTY]) {
    const g = grid.slice();
    g[cell] = v;
    // Propagate only the branched cell's row and column, then recurse.
    const ws = S.ws;
    ws.dr.fill(0);
    ws.dc.fill(0);
    ws.dr[(cell / W) | 0] = 1;
    ws.dc[cell % W] = 1;
    const st2 = propagate(puzzle, g, S, ws.dr, ws.dc, null);
    if (st2 === 'solved') return g;
    if (st2 === 'contradiction' || S.exhausted) continue;
    const r = dfs(puzzle, g, S);
    if (r) return r;
    if (S.exhausted) return null;
  }
  return null;
}

function solvePuzzle(puzzle, S) {
  const grid = new Int8Array(puzzle.width * puzzle.height);
  const st = propagate(puzzle, grid, S, null, null, null);
  if (st === 'solved') return { grid, solved: true };
  if (st === 'contradiction' || S.exhausted) return { grid, solved: false };
  const found = dfs(puzzle, grid, S);
  if (found) return { grid: found, solved: true };
  return { grid, solved: false };
}

// ---------------------------------------------------------------------------
// Main: answer every instance in /input, smallest first so cheap puzzles can
// never be starved by a hard one. Always writes a well-formed grid.
// ---------------------------------------------------------------------------
const I = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const O = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

const ids = readdirSync(I).sort();
const puzzles = ids.map((id) => {
  const puzzle = readPuzzle(readFileSync(join(I, id, 'puzzle.txt'), 'utf8'));
  return { id, puzzle, cells: puzzle.width * puzzle.height };
});
puzzles.sort((a, b) => a.cells - b.cells);

const maxL = Math.max(...puzzles.map((p) => Math.max(p.puzzle.width, p.puzzle.height)));
const maxK = Math.max(
  ...puzzles.flatMap((p) => [...p.puzzle.rows, ...p.puzzle.cols].map((c) => c.length)),
);
const S = { work: 0, limit: TOTAL_WORK, exhausted: false, ws: makeWs(maxL + 2, maxK + 2) };

for (const { id, puzzle, cells } of puzzles) {
  let text;
  if (S.work < TOTAL_WORK) {
    S.exhausted = false;
    S.limit = Math.min(S.work + puzzleCap(cells), TOTAL_WORK);
    const { grid } = solvePuzzle(puzzle, S);
    text = gridText(puzzle, grid);
  } else {
    text = gridText(puzzle, new Int8Array(cells));
  }
  mkdirSync(join(O, id), { recursive: true });
  writeFileSync(join(O, id, 'solution.txt'), text);
}
