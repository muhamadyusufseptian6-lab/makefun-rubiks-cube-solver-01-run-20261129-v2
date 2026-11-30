// SPDX-License-Identifier: MIT
// Rubik's Cube solver v2 — fresh Kociemba two-phase search, written from the
// kit spec (competition.yaml / RULES.txt / generator subject model) and the
// published two-phase pattern: orient + place slice edges (phase 1), then
// solve inside the G1 subgroup (phase 2). No code copied from any repo or
// from the v1 entry; move tables and pruning tables are generated at runtime
// from the cube geometry, and the search is budgeted by node counts only,
// never by the wall clock, so two runs write byte-identical output.
//
// Usage (kit contract): node main.ts, reads /input/<id>/cube.txt (or
// MAKEFUN_INPUT_DIR), writes /output/<id>/solution.txt (or
// MAKEFUN_OUTPUT_DIR). One run answers all 10 instances inside 60 s.
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// ---------------------------------------------------------------------------
// Cube geometry (spec): faces U R F D L B; corners URF UFL ULB UBR DFR DLF
// DBL DRB; edges UR UF UL UB DR DF DL DB FR FL BL BR. A move is face*3+power
// (power 0 quarter, 1 half, 2 counter-quarter). The six quarter turns below
// are the geometry of the cube: for each, cp[to] is the corner that moves
// into slot `to`, co[to] its twist change, ep/eo the same for edges.
// ---------------------------------------------------------------------------
const FACES = 'URFDLB';
const MOVE_SUFFIX = ['', '2', "'"];

// Quarter-turn tables, faces in U R F D L B order.
const QT_CP: number[][] = [
  [3, 0, 1, 2, 4, 5, 6, 7], // U
  [4, 1, 2, 0, 7, 5, 6, 3], // R
  [1, 5, 2, 3, 0, 4, 6, 7], // F
  [0, 1, 2, 3, 5, 6, 7, 4], // D
  [0, 2, 6, 3, 4, 1, 5, 7], // L
  [0, 1, 3, 7, 4, 5, 2, 6], // B
];
const QT_CO: number[][] = [
  [0, 0, 0, 0, 0, 0, 0, 0],
  [2, 0, 0, 1, 1, 0, 0, 2],
  [1, 2, 0, 0, 2, 1, 0, 0],
  [0, 0, 0, 0, 0, 0, 0, 0],
  [0, 1, 2, 0, 0, 2, 1, 0],
  [0, 0, 1, 2, 0, 0, 2, 1],
];
const QT_EP: number[][] = [
  [3, 0, 1, 2, 4, 5, 6, 7, 8, 9, 10, 11], // U
  [8, 1, 2, 3, 11, 5, 6, 7, 4, 9, 10, 0], // R
  [0, 9, 2, 3, 4, 8, 6, 7, 1, 5, 10, 11], // F
  [0, 1, 2, 3, 5, 6, 7, 4, 8, 9, 10, 11], // D
  [0, 1, 10, 3, 4, 5, 9, 7, 8, 2, 6, 11], // L
  [0, 1, 2, 11, 4, 5, 6, 10, 8, 9, 3, 7], // B
];
const QT_EO: number[][] = [
  [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  [0, 1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0],
  [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 1],
];

// Opposite faces, for the canonical move-order rule (U<->D, R<->L, F<->B).
const OPP = [3, 4, 5, 0, 1, 2];

// Facelet positions of each corner / edge (Kociemba net order U R F D L B,
// 9 facelets a face). Corner i lists its 3 facelets in the order of the
// corner's colour name; edge i its 2 facelets.
const FL = (face: string, n: number): number => 9 * FACES.indexOf(face) + n - 1;
const CORNER_FL: number[][] = [
  [FL('U', 9), FL('R', 1), FL('F', 3)], [FL('U', 7), FL('F', 1), FL('L', 3)],
  [FL('U', 1), FL('L', 1), FL('B', 3)], [FL('U', 3), FL('B', 1), FL('R', 3)],
  [FL('D', 3), FL('F', 9), FL('R', 7)], [FL('D', 1), FL('L', 9), FL('F', 7)],
  [FL('D', 7), FL('B', 9), FL('L', 7)], [FL('D', 9), FL('R', 9), FL('B', 7)],
];
const EDGE_FL: number[][] = [
  [FL('U', 6), FL('R', 2)], [FL('U', 8), FL('F', 2)], [FL('U', 4), FL('L', 2)], [FL('U', 2), FL('B', 2)],
  [FL('D', 6), FL('R', 8)], [FL('D', 2), FL('F', 8)], [FL('D', 4), FL('L', 8)], [FL('D', 8), FL('B', 8)],
  [FL('F', 6), FL('R', 4)], [FL('F', 4), FL('L', 6)], [FL('B', 6), FL('L', 4)], [FL('B', 4), FL('R', 6)],
];
const CORNER_COL = ['URF', 'UFL', 'ULB', 'UBR', 'DFR', 'DLF', 'DBL', 'DRB'];
const EDGE_COL = ['UR', 'UF', 'UL', 'UB', 'DR', 'DF', 'DL', 'DB', 'FR', 'FL', 'BL', 'BR'];

// ---------------------------------------------------------------------------
// Facelet string -> cubie state. Same geometry as the kit header, own code.
// ---------------------------------------------------------------------------
function faceletsToCubie(s: string): { cp: number[]; co: number[]; ep: number[]; eo: number[] } | null {
  if (!/^[URFDLB]{54}$/.test(s)) return null;
  for (let i = 0; i < 6; i++) if (s[9 * i + 4] !== FACES[i]) return null;
  const cp = new Array<number>(8);
  const co = new Array<number>(8);
  const seenC = new Set<number>();
  for (let i = 0; i < 8; i++) {
    let ori = 0;
    while (ori < 3 && s[CORNER_FL[i][ori]] !== 'U' && s[CORNER_FL[i][ori]] !== 'D') ori++;
    if (ori === 3) return null;
    const a = s[CORNER_FL[i][ori]];
    const b = s[CORNER_FL[i][(ori + 1) % 3]];
    const c = s[CORNER_FL[i][(ori + 2) % 3]];
    const j = CORNER_COL.findIndex((cc) => cc[0] === a && cc[1] === b && cc[2] === c);
    if (j < 0 || seenC.has(j)) return null;
    seenC.add(j);
    cp[i] = j;
    co[i] = ori;
  }
  const ep = new Array<number>(12);
  const eo = new Array<number>(12);
  const seenE = new Set<number>();
  for (let i = 0; i < 12; i++) {
    const a = s[EDGE_FL[i][0]];
    const b = s[EDGE_FL[i][1]];
    let j = EDGE_COL.findIndex((ec) => ec[0] === a && ec[1] === b);
    let o = 0;
    if (j < 0) {
      j = EDGE_COL.findIndex((ec) => ec[0] === b && ec[1] === a);
      o = 1;
    }
    if (j < 0 || seenE.has(j)) return null;
    seenE.add(j);
    ep[i] = j;
    eo[i] = o;
  }
  return { cp, co, ep, eo };
}

// ---------------------------------------------------------------------------
// Coordinates. Twist 3^7, flip 2^11, slice C(12,4), corner perm 8!,
// UD-edge perm 8!. Binomial table for the slice coordinate.
// ---------------------------------------------------------------------------
const POW3 = [1, 3, 9, 27, 81, 243, 729];
const FACT = [1, 1, 2, 6, 24, 120, 720, 5040, 40320];
const BINOM: number[][] = [];
for (let n = 0; n <= 12; n++) {
  BINOM.push(new Array<number>(13).fill(0));
  for (let k = 0; k <= 12; k++) {
    BINOM[n][k] = k === 0 || k === n ? 1 : k > n ? 0 : BINOM[n - 1][k - 1] + BINOM[n - 1][k];
  }
}

function twistOf(co: number[]): number {
  let t = 0;
  for (let i = 0; i < 7; i++) t += co[i] * POW3[6 - i];
  return t;
}
function flipOf(eo: number[]): number {
  let f = 0;
  for (let i = 0; i < 11; i++) f += eo[i] * (1 << (10 - i));
  return f;
}
function sliceOf(ep: number[]): number {
  // Combination index of the 4 slice-edge slots (edges 8..11), counted
  // from the D end so the solved state (slice edges in slots 8..11)
  // has index 0.
  let idx = 0;
  let seen = 0;
  for (let slot = 11; slot >= 0; slot--) {
    if (ep[slot] >= 8) {
      idx += BINOM[11 - slot][seen + 1];
      seen++;
    }
  }
  return idx;
}
function permIndex(p: number[]): number {
  // Lehmer code of a permutation of 0..n-1.
  let idx = 0;
  const n = p.length;
  for (let i = 0; i < n; i++) {
    let smaller = 0;
    for (let j = i + 1; j < n; j++) if (p[j] < p[i]) smaller++;
    idx += smaller * FACT[n - 1 - i];
  }
  return idx;
}
// Permutation of the 4 slice edges (ep values 8..11) among the slice
// slots 8..11, as a Lehmer code 0..23. Needed in phase 2: the corner and
// UD-edge permutations alone do not determine the slice edges.
function slicePermOf(ep: number[]): number {
  return permIndex([ep[8] - 8, ep[9] - 8, ep[10] - 8, ep[11] - 8]);
}
function permFromIndex(idx: number, n: number): number[] {
  const pool = Array.from({ length: n }, (_, i) => i);
  const out = new Array<number>(n);
  for (let i = 0; i < n; i++) {
    const f = FACT[n - 1 - i];
    const q = (idx / f) | 0;
    out[i] = pool.splice(q, 1)[0];
    idx -= q * f;
  }
  return out;
}

// Apply one quarter turn (face f) to cubie arrays in place. Scratch
// buffers keep the hot search loop allocation-free (single-threaded).
const _scp = new Array<number>(8);
const _sco = new Array<number>(8);
const _sep = new Array<number>(12);
const _seo = new Array<number>(12);
function applyQuarter(cp: number[], co: number[], ep: number[], eo: number[], f: number): void {
  for (let i = 0; i < 8; i++) { _scp[i] = cp[i]; _sco[i] = co[i]; }
  for (let to = 0; to < 8; to++) {
    cp[to] = _scp[QT_CP[f][to]];
    co[to] = (_sco[QT_CP[f][to]] + QT_CO[f][to]) % 3;
  }
  for (let i = 0; i < 12; i++) { _sep[i] = ep[i]; _seo[i] = eo[i]; }
  for (let to = 0; to < 12; to++) {
    ep[to] = _sep[QT_EP[f][to]];
    eo[to] = (_seo[QT_EP[f][to]] + QT_EO[f][to]) % 2;
  }
}
// Apply move m (face*3+power) to cubie arrays in place.
function applyMove(cp: number[], co: number[], ep: number[], eo: number[], m: number): void {
  const f = (m / 3) | 0;
  const times = (m % 3) + 1;
  for (let k = 0; k < times; k++) applyQuarter(cp, co, ep, eo, f);
}
function inverseMove(m: number): number {
  const f = (m / 3) | 0;
  const p = m % 3;
  return f * 3 + (p === 1 ? 1 : 2 - p);
}

// ---------------------------------------------------------------------------
// Runtime tables. Move tables are built by decoding each coordinate value,
// applying the move to the decoded cubie fragment, and re-encoding.
// Pruning tables are BFS distances from the solved coordinate.
// ---------------------------------------------------------------------------
const N_TWIST = 2187;
const N_FLIP = 2048;
const N_SLICE = 495;
const N_PERM = 40320;

// Phase-2 moves: U/D quarter+half+counter (6) and R/L/F/B half turns (4).
const P2_MOVES = [0, 1, 2, 9, 10, 11, 4, 13, 7, 16]; // U U2 U' D D2 D' R2 L2 F2 B2

function buildTwistMove(): Int32Array {
  const t = new Int32Array(N_TWIST * 18);
  for (let idx = 0; idx < N_TWIST; idx++) {
    const co = new Array<number>(8).fill(0);
    let tmp = idx;
    let sum = 0;
    for (let i = 6; i >= 0; i--) { co[i] = tmp % 3; sum += co[i]; tmp = (tmp / 3) | 0; }
    co[7] = (3 - (sum % 3)) % 3;
    const cp = [0, 1, 2, 3, 4, 5, 6, 7];
    const ep = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];
    const eo = new Array<number>(12).fill(0);
    for (let m = 0; m < 18; m++) {
      const c2 = co.slice();
      const e2 = eo.slice();
      applyMove(cp.slice(), c2, ep.slice(), e2, m);
      t[idx * 18 + m] = twistOf(c2);
    }
  }
  return t;
}
function buildFlipMove(): Int32Array {
  const t = new Int32Array(N_FLIP * 18);
  for (let idx = 0; idx < N_FLIP; idx++) {
    const eo = new Array<number>(12).fill(0);
    let tmp = idx;
    let sum = 0;
    for (let i = 10; i >= 0; i--) { eo[i] = tmp & 1; sum += eo[i]; tmp >>= 1; }
    eo[11] = sum % 2;
    const cp = [0, 1, 2, 3, 4, 5, 6, 7];
    const co = new Array<number>(8).fill(0);
    const ep = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];
    for (let m = 0; m < 18; m++) {
      const e2 = eo.slice();
      applyMove(cp.slice(), co.slice(), ep.slice(), e2, m);
      t[idx * 18 + m] = flipOf(e2);
    }
  }
  return t;
}
function buildSliceMove(): Int32Array {
  const t = new Int32Array(N_SLICE * 18);
  for (let idx = 0; idx < N_SLICE; idx++) {
    // Decode: the 4 slice-edge slots (same end-counted convention as
    // sliceOf, so index 0 is the solved state).
    const slots: number[] = [];
    let rest = idx;
    for (let k = 3; k >= 0; k--) {
      let q = k;
      while (BINOM[q + 1][k + 1] <= rest) q++;
      slots.push(11 - q);
      rest -= BINOM[q][k + 1];
    }
    slots.sort((a, b) => a - b);
    const inSlice = new Array<boolean>(12).fill(false);
    for (const s of slots) inSlice[s] = true;
    const ep = new Array<number>(12);
    for (let s = 0; s < 12; s++) ep[s] = inSlice[s] ? 8 : 0;
    const cp = [0, 1, 2, 3, 4, 5, 6, 7];
    const co = new Array<number>(8).fill(0);
    const eo = new Array<number>(12).fill(0);
    for (let m = 0; m < 18; m++) {
      const e2 = ep.slice();
      applyMove(cp.slice(), co.slice(), e2, eo.slice(), m);
      t[idx * 18 + m] = sliceOf(e2);
    }
  }
  return t;
}
function buildPermMove2(isCorner: boolean): Int32Array {
  const t = new Int32Array(N_PERM * 10);
  for (let idx = 0; idx < N_PERM; idx++) {
    const p = permFromIndex(idx, 8);
    for (let mi = 0; mi < 10; mi++) {
      const m = P2_MOVES[mi];
      const f = (m / 3) | 0;
      const times = (m % 3) + 1;
      if (isCorner) {
        let q = p.slice();
        for (let k = 0; k < times; k++) {
          const nq = new Array<number>(8);
          for (let to = 0; to < 8; to++) nq[to] = q[QT_CP[f][to]];
          q = nq;
        }
        t[idx * 10 + mi] = permIndex(q);
      } else {
        // Edges: apply the move on the full 12-edge array (a quarter
        // turn of R/L/F/B moves UD edges out of the UD slots, so the
        // 8-element array alone is not closed under it), then restrict
        // to the 8 UD slots — phase-2 moves keep them there.
        const full = p.concat([8, 9, 10, 11]);
        for (let k = 0; k < times; k++) {
          const nq = new Array<number>(12);
          for (let to = 0; to < 12; to++) nq[to] = full[QT_EP[f][to]];
          for (let i = 0; i < 12; i++) full[i] = nq[i];
        }
        t[idx * 10 + mi] = permIndex(full.slice(0, 8));
      }
    }
  }
  return t;
}
// Slice-edge permutation move table for phase 2 (24 states x 10 moves).
function buildSlicePermMove2(): Int32Array {
  const t = new Int32Array(24 * 10);
  for (let idx = 0; idx < 24; idx++) {
    const p = permFromIndex(idx, 4).map((v) => v + 8);
    for (let mi = 0; mi < 10; mi++) {
      const m = P2_MOVES[mi];
      const f = (m / 3) | 0;
      const times = (m % 3) + 1;
      const full = [0, 1, 2, 3, 4, 5, 6, 7].concat(p);
      for (let k = 0; k < times; k++) {
        const nq = new Array<number>(12);
        for (let to = 0; to < 12; to++) nq[to] = full[QT_EP[f][to]];
        for (let i = 0; i < 12; i++) full[i] = nq[i];
      }
      t[idx * 10 + mi] = slicePermOf(full);
    }
  }
  return t;
}

// Combined phase-1 pruning table: BFS over the product of two
// coordinates. Its distance is a strictly stronger lower bound than the
// max of the two single-coordinate distances, which is what makes the
// phase-1 tree affordable (the single-coordinate bound leaves the
// depth-10 tree at ~38M nodes for a typical cube).
function buildCombinedPrun(moveA: Int32Array, sizeA: number, moveB: Int32Array, sizeB: number, moves: number): Int8Array {
  const total = sizeA * sizeB;
  const dist = new Int8Array(total).fill(-1);
  dist[0] = 0;
  const queue = new Int32Array(total);
  let head = 0;
  let tail = 0;
  queue[tail++] = 0;
  while (head < tail) {
    const cur = queue[head++];
    const a = (cur / sizeB) | 0;
    const b = cur % sizeB;
    const d = dist[cur];
    for (let m = 0; m < moves; m++) {
      const nxt = moveA[a * moves + m] * sizeB + moveB[b * moves + m];
      if (dist[nxt] < 0) {
        dist[nxt] = d + 1;
        queue[tail++] = nxt;
      }
    }
  }
  return dist;
}

function bfsPrune(moveTable: Int32Array, size: number, moves: number): Int8Array {
  const dist = new Int8Array(size).fill(-1);
  dist[0] = 0;
  const queue = new Int32Array(size);
  let head = 0;
  let tail = 0;
  queue[tail++] = 0;
  while (head < tail) {
    const cur = queue[head++];
    const d = dist[cur];
    for (let m = 0; m < moves; m++) {
      const nxt = moveTable[cur * moves + m];
      if (dist[nxt] < 0) {
        dist[nxt] = d + 1;
        queue[tail++] = nxt;
      }
    }
  }
  return dist;
}

interface Tables {
  twistMove: Int32Array;
  flipMove: Int32Array;
  sliceMove: Int32Array;
  cornerMove2: Int32Array;
  edgeMove2: Int32Array;
  slicePermMove2: Int32Array;
  twistPrun: Int8Array;
  flipPrun: Int8Array;
  slicePrun: Int8Array;
  cornerPrun: Int8Array;
  edgePrun: Int8Array;
  slicePermPrun: Int8Array;
  // Combined phase-1 bounds (stronger than the max of the singles).
  twistFlipPrun: Int8Array;
  twistSlicePrun: Int8Array;
  flipSlicePrun: Int8Array;
}

function buildTables(): Tables {
  const twistMove = buildTwistMove();
  const flipMove = buildFlipMove();
  const sliceMove = buildSliceMove();
  const cornerMove2 = buildPermMove2(true);
  const edgeMove2 = buildPermMove2(false);
  const slicePermMove2 = buildSlicePermMove2();
  return {
    twistMove,
    flipMove,
    sliceMove,
    cornerMove2,
    edgeMove2,
    slicePermMove2,
    twistPrun: bfsPrune(twistMove, N_TWIST, 18),
    flipPrun: bfsPrune(flipMove, N_FLIP, 18),
    slicePrun: bfsPrune(sliceMove, N_SLICE, 18),
    cornerPrun: bfsPrune(cornerMove2, N_PERM, 10),
    edgePrun: bfsPrune(edgeMove2, N_PERM, 10),
    slicePermPrun: bfsPrune(slicePermMove2, 24, 10),
    twistFlipPrun: buildCombinedPrun(twistMove, N_TWIST, flipMove, N_FLIP, 18),
    twistSlicePrun: buildCombinedPrun(twistMove, N_TWIST, sliceMove, N_SLICE, 18),
    flipSlicePrun: buildCombinedPrun(flipMove, N_FLIP, sliceMove, N_SLICE, 18),
  };
}

// ---------------------------------------------------------------------------
// Solver: two-phase search with node budgets (never the wall clock).
// Stage A collects G1 endpoints (phase-1 solutions) shallow first, by
// iterative deepening on the phase-1 depth 0..12, de-duplicated by state.
// Stage B runs a phase-2 IDA* (iterative deepening on the phase-2 depth,
// so each endpoint contributes its SHORTEST completion) on the endpoints,
// first for any solution up to 22 moves, then for one move shorter, and
// so on while the node budget lasts. Phase 2 tracks corner permutation,
// UD-edge permutation AND slice-edge permutation (24 states): the first two
// alone do not determine the cube. Trying many endpoints matters: the
// max(corner, edge, slice) phase-2 bound is weak, so most single endpoints
// need more phase-2 moves than the bound suggests, but among hundreds of
// endpoints some complete in 8-9 moves.
// ---------------------------------------------------------------------------
const PHASE1_DEPTH = 12;
const MAX_ENDPOINTS = 10000;
const START_LEN = 22;
const FALLBACK_LEN = 25;
const FLOOR_LEN = 16;
const P2_ATTEMPT_CAP = 2000000;

interface Endpoint {
  d1: number;
  path: number[];
  cp: number;
  ep: number;
  sp: number; // slice-edge permutation (0..23), 0 = solved
  d2min: number; // -1 unknown, else minimal phase-2 distance found
  failLimit: number; // largest phase-2 limit proven to have no solution
}

class Solver {
  private T: Tables;
  // The cube being solved (phase 1 walks coordinates only; the cubie
  // state for a G1 endpoint is rebuilt from its path, so the hot DFS
  // loop does no cubie work at all).
  private baseCp: number[] = [];
  private baseCo: number[] = [];
  private baseEp: number[] = [];
  private baseEo: number[] = [];
  private tw = 0;
  private fl = 0;
  private sl = 0;
  private path1: number[] = [];
  private path2: number[] = [];
  private foundPath2: number[] = [];
  private nodes1 = 0;
  private nodes2 = 0;
  private budget = 0;
  private best: number[] | null = null;
  private bestLen = 99;
  private endpoints: Endpoint[] = [];
  private seenStates = new Set<number>();
  private stopAll = false;
  private collectCap = 0;
  private p2CallStart = 0;
  private p2Aborted = false;
  // Per-depth scratch for heuristic move ordering in collect().
  private ordH: number[][] = [];
  private ordTw: number[][] = [];
  private ordFl: number[][] = [];
  private ordSl: number[][] = [];

  constructor(T: Tables) {
    this.T = T;
    for (let d = 0; d <= PHASE1_DEPTH; d++) {
      this.ordH.push(new Array<number>(18).fill(99));
      this.ordTw.push(new Array<number>(18).fill(0));
      this.ordFl.push(new Array<number>(18).fill(0));
      this.ordSl.push(new Array<number>(18).fill(0));
    }
  }

  solve(cube: { cp: number[]; co: number[]; ep: number[]; eo: number[] }, nodeBudget: number): number[] {
    this.baseCp = cube.cp.slice();
    this.baseCo = cube.co.slice();
    this.baseEp = cube.ep.slice();
    this.baseEo = cube.eo.slice();
    this.tw = twistOf(this.baseCo);
    this.fl = flipOf(this.baseEo);
    this.sl = sliceOf(this.baseEp);
    this.best = null;
    this.bestLen = 99;
    this.budget = nodeBudget;
    this.nodes1 = 0;
    this.nodes2 = 0;
    this.endpoints = [];
    this.seenStates.clear();
    this.stopAll = false;

    // Stage A: collect G1 endpoints, shallow phase-1 depth first.
    // Collection gets at most 35% of the node budget; phase 2 needs the rest.
    this.collectCap = Math.floor(nodeBudget * 0.35);
    for (let d1lim = 0; d1lim <= PHASE1_DEPTH; d1lim++) {
      if (this.endpoints.length >= MAX_ENDPOINTS || this.stopAll) break;
      if (this.nodes1 >= this.collectCap && this.endpoints.length >= 50) break;
      this.collect(0, d1lim);
    }
    // Stage B: first solution at START_LEN, fallback longer if none.
    this.tryImprove(START_LEN);
    if (this.best === null) this.tryImprove(FALLBACK_LEN);
    // Stage C: shorten while budget lasts.
    while (this.best !== null && this.bestLen > FLOOR_LEN) {
      if (this.used() >= this.budget) break;
      if (!this.tryImprove(this.bestLen - 1)) break;
    }
    return this.best ?? [];
  }

  private used(): number {
    return this.nodes1 + this.nodes2;
  }

  private setBest(e: Endpoint, d2: number): void {
    this.bestLen = e.d1 + d2;
    this.best = e.path.concat(this.foundPath2);
  }

  // Search the collected endpoints for a solution with total <= target.
  // Returns true when the best improved.
  private tryImprove(target: number): boolean {
    let improved = false;
    for (const e of this.endpoints) {
      if (this.used() >= this.budget) break;
      const limit = target - e.d1;
      if (limit < 0) continue;
      if (e.d2min >= 0) {
        if (e.d1 + e.d2min <= target) {
          // Rebuild the phase-2 path for this endpoint at its minimal
          // distance (cheap: the distance is known, one bounded DFS).
          this.phase2Path(e, e.d2min);
          if (this.foundPath2.length === e.d2min) {
            this.setBest(e, e.d2min);
            improved = true;
          }
        }
        continue;
      }
      if (e.failLimit >= limit) continue; // proven no solution within limit
      const d2 = this.phase2Min(e, limit);
      if (d2 >= 0) {
        this.setBest(e, d2);
        improved = true;
        break;
      }
    }
    return improved;
  }

  private canMove(prevFace: number, face: number): boolean {
    if (prevFace < 0) return true;
    if (face === prevFace) return false;
    if (face === OPP[prevFace]) return face > prevFace;
    return true;
  }

  // Phase-1 lower bound from the combined pruning tables (stronger than
  // the max of the single-coordinate distances).
  private phase1H(tw: number, fl: number, sl: number): number {
    const a = this.T.twistFlipPrun[tw * N_FLIP + fl];
    const b = this.T.twistSlicePrun[tw * N_SLICE + sl];
    const c = this.T.flipSlicePrun[fl * N_SLICE + sl];
    return a > b ? (a > c ? a : c) : (b > c ? b : c);
  }

  // Phase-1 DFS to depth d1lim, collecting G1 states reached at exactly
  // that depth (shallower ones were collected at their own level).
  private collect(depth: number, d1lim: number): void {
    if (this.endpoints.length >= MAX_ENDPOINTS) return;
    if (this.nodes1 >= this.collectCap) return; // leave budget for phase 2
    if (this.used() >= this.budget) { this.stopAll = true; return; }
    this.nodes1++;
    const remain = d1lim - depth;
    const h = this.phase1H(this.tw, this.fl, this.sl);
    if (h > remain) return;
    if (this.tw === 0 && this.fl === 0 && this.sl === 0) {
      if (depth === d1lim) {
        // Rebuild the cubie state from the path (rare: only at G1 hits).
        const cp = this.baseCp.slice();
        const co = this.baseCo.slice();
        const ep = this.baseEp.slice();
        const eo = this.baseEo.slice();
        for (let i = 0; i < depth; i++) applyMove(cp, co, ep, eo, this.path1[i]);
        const cpIdx = permIndex(cp);
        const epIdx = permIndex(ep.slice(0, 8));
        const spIdx = slicePermOf(ep);
        const key = (cpIdx * N_PERM + epIdx) * 24 + spIdx;
        if (!this.seenStates.has(key)) {
          this.seenStates.add(key);
          this.endpoints.push({ d1: depth, path: this.path1.slice(0, depth), cp: cpIdx, ep: epIdx, sp: spIdx, d2min: -1, failLimit: -1 });
        }
      }
      // Keep expanding: deeper G1 states via phase-2 moves may lie below.
    }
    if (depth >= d1lim) return;
    const prevFace = depth === 0 ? -1 : (this.path1[depth - 1] / 3) | 0;
    // Order the child moves by their heuristic (ascending), ties by move
    // index: the DFS then descends toward G1 states instead of wandering
    // the lexicographic tree, where G1 states are rare.
    const oH = this.ordH[depth];
    const oTw = this.ordTw[depth];
    const oFl = this.ordFl[depth];
    const oSl = this.ordSl[depth];
    for (let m = 0; m < 18; m++) {
      const face = (m / 3) | 0;
      if (!this.canMove(prevFace, face)) { oH[m] = 99; continue; }
      const ctw = this.T.twistMove[this.tw * 18 + m];
      const cfl = this.T.flipMove[this.fl * 18 + m];
      const csl = this.T.sliceMove[this.sl * 18 + m];
      oTw[m] = ctw;
      oFl[m] = cfl;
      oSl[m] = csl;
      oH[m] = this.phase1H(ctw, cfl, csl);
    }
    for (let hLevel = 0; hLevel <= PHASE1_DEPTH; hLevel++) {
      for (let m = 0; m < 18; m++) {
        if (oH[m] !== hLevel) continue;
        const ot = this.tw;
        const of = this.fl;
        const os = this.sl;
        this.tw = oTw[m];
        this.fl = oFl[m];
        this.sl = oSl[m];
        this.path1[depth] = m;
        this.collect(depth + 1, d1lim);
        this.tw = ot;
        this.fl = of;
        this.sl = os;
        if (this.stopAll || this.endpoints.length >= MAX_ENDPOINTS || this.nodes1 >= this.collectCap) return;
      }
    }
  }

  // Minimal phase-2 distance for endpoint e within limit, or -1.
  // Iterative deepening on the phase-2 depth, so a success is minimal.
  private phase2Min(e: Endpoint, limit: number): number {
    const h0 = Math.max(this.T.cornerPrun[e.cp], this.T.edgePrun[e.ep], this.T.slicePermPrun[e.sp]);
    if (h0 > limit) {
      e.failLimit = Math.max(e.failLimit, limit);
      return -1;
    }
    for (let l2 = h0; l2 <= limit; l2++) {
      this.p2CallStart = this.nodes2;
      this.p2Aborted = false;
      this.foundPath2 = [];
      if (this.dfs2(e.cp, e.ep, e.sp, 0, l2)) {
        const d2 = this.foundPath2.length;
        e.d2min = d2;
        return d2;
      }
      if (this.p2Aborted || this.used() >= this.budget) return -1;
    }
    e.failLimit = Math.max(e.failLimit, limit);
    return -1;
  }

  // Rebuild the phase-2 path for an endpoint whose minimal distance is
  // already known (one bounded DFS at exactly that depth).
  private phase2Path(e: Endpoint, d2: number): void {
    this.p2CallStart = this.nodes2;
    this.p2Aborted = false;
    this.foundPath2 = [];
    this.dfs2(e.cp, e.ep, e.sp, 0, d2);
  }

  private dfs2(cpIdx: number, epIdx: number, spIdx: number, depth: number, limit: number): boolean {
    if (this.p2Aborted) return false;
    if (this.nodes2 - this.p2CallStart >= P2_ATTEMPT_CAP) { this.p2Aborted = true; return false; }
    if (this.used() >= this.budget) { this.stopAll = true; return false; }
    this.nodes2++;
    if (cpIdx === 0 && epIdx === 0 && spIdx === 0) {
      this.foundPath2 = this.path2.slice(0, depth);
      return true;
    }
    const remain = limit - depth;
    if (remain <= 0) return false;
    const h = Math.max(this.T.cornerPrun[cpIdx], this.T.edgePrun[epIdx], this.T.slicePermPrun[spIdx]);
    if (h > remain) return false;
    const prevFace = depth === 0 ? -1 : (this.path2[depth - 1] / 3) | 0;
    for (let mi = 0; mi < 10; mi++) {
      const m = P2_MOVES[mi];
      const face = (m / 3) | 0;
      if (!this.canMove(prevFace, face)) continue;
      const nc = this.T.cornerMove2[cpIdx * 10 + mi];
      const ne = this.T.edgeMove2[epIdx * 10 + mi];
      const ns = this.T.slicePermMove2[spIdx * 10 + mi];
      this.path2[depth] = m;
      if (this.dfs2(nc, ne, ns, depth + 1, limit)) return true;
      if (this.p2Aborted || this.stopAll) return false;
    }
    return false;
  }
}


function moveName(m: number): string {
  return FACES[(m / 3) | 0] + MOVE_SUFFIX[m % 3];
}

// ---------------------------------------------------------------------------
// Main: one run over the whole set. Node budget is fixed per cube, so the
// run is deterministic and independent of machine speed.
// ---------------------------------------------------------------------------
const INPUT = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const OUTPUT = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
const NODE_BUDGET_PER_CUBE = 60_000_000;

const tables = buildTables();
const solver = new Solver(tables);
for (const id of readdirSync(INPUT).sort()) {
  const text = readFileSync(join(INPUT, id, 'cube.txt'), 'utf8').trim();
  const cube = faceletsToCubie(text);
  if (cube === null) throw new Error(`${id}/cube.txt names no cube`);
  const moves = solver.solve(cube, NODE_BUDGET_PER_CUBE);
  mkdirSync(join(OUTPUT, id), { recursive: true });
  writeFileSync(join(OUTPUT, id, 'solution.txt'), moves.map(moveName).join(' ') + '\n');
}
