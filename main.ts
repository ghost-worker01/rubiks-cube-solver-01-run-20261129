// Rubik's Cube solver — Kociemba two-phase, written from scratch for
// make.fun rubiks-cube-solver-01-run-20261129.
//
// Design (my own implementation):
//   * Cubie model + the 6 basic quarter turns are the cube definition
//     shared by the kit's generator/checker (cube.mjs BASIC tables).
//   * Phase 1 reaches the G1 subgroup (twist=0, flip=0, slice=0) with an
//     IDA* search guided by two combined pruning tables built at runtime
//     by BFS: flip+slice and twist+slice. Phase-1 depth is deepened from
//     its lower bound upward, so shallow G1 states are tried first.
//   * Phase 2 solves inside G1 with an IDA* search guided by two combined
//     pruning tables built at runtime: UD-edge-perm+slice-perm and
//     corner-perm+slice-perm. A phase-2 attempt that burns too many nodes
//     is abandoned in favour of the next G1 state.
//   * The cube is solved in up to six views (3 phase-1 axes x original /
//     inverse), sharing one fixed node budget; the shortest verified
//     solution wins. Views are how hard cubes for one axis get solved.
//   * All tables are generated at runtime (nothing precomputed is shipped,
//     so the repo stays far under the 1 MiB cap). The search budget is a
//     fixed node count, never the wall clock, so two runs write identical
//     bytes. Every candidate solution is replayed on the original cube and
//     only kept when it really solves it.
//
// Input:  /input/<id>/cube.txt (54-letter facelet string, Kociemba order)
// Output: /output/<id>/solution.txt (moves separated by spaces)
// Env overrides (local runs only): MAKEFUN_INPUT_DIR, MAKEFUN_OUTPUT_DIR
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// ---------------------------------------------------------------------------
// Cube definition (the kit's cube model): faces U,R,F,D,L,B.
// Corner order: URF UFL ULB UBR DFR DLF DBL DRB  (0..7)
// Edge order:   UR UF UL UB DR DF DL DB FR FL BL BR (0..11)
// A move number is face*3 + power, power 0=quarter, 1=half, 2=prime.
const FACES = 'URFDLB';
// BASIC[face] = { cp, co, ep, eo } for one clockwise quarter turn.
const BASIC = [
  { cp: [3, 0, 1, 2, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [3, 0, 1, 2, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // U
  { cp: [4, 1, 2, 0, 7, 5, 6, 3], co: [2, 0, 0, 1, 1, 0, 0, 2], ep: [8, 1, 2, 3, 11, 5, 6, 7, 4, 9, 10, 0], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // R
  { cp: [1, 5, 2, 3, 0, 4, 6, 7], co: [1, 2, 0, 0, 2, 1, 0, 0], ep: [0, 9, 2, 3, 4, 8, 6, 7, 1, 5, 10, 11], eo: [0, 1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0] }, // F
  { cp: [0, 1, 2, 3, 5, 6, 7, 4], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [0, 1, 2, 3, 5, 6, 7, 4, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // D
  { cp: [0, 2, 6, 3, 4, 1, 5, 7], co: [0, 1, 2, 0, 0, 2, 1, 0], ep: [0, 1, 10, 3, 4, 5, 9, 7, 8, 2, 6, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // L
  { cp: [0, 1, 3, 7, 4, 5, 2, 6], co: [0, 0, 1, 2, 0, 0, 2, 1], ep: [0, 1, 2, 11, 4, 5, 6, 10, 8, 9, 3, 7], eo: [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 1] }, // B
];
// Facelet tables (Kociemba order, from the same cube definition).
const FL = (face, n) => 9 * FACES.indexOf(face) + n - 1;
const CORNER_FACELET = [
  [FL('U', 9), FL('R', 1), FL('F', 3)], [FL('U', 7), FL('F', 1), FL('L', 3)],
  [FL('U', 1), FL('L', 1), FL('B', 3)], [FL('U', 3), FL('B', 1), FL('R', 3)],
  [FL('D', 3), FL('F', 9), FL('R', 7)], [FL('D', 1), FL('L', 9), FL('F', 7)],
  [FL('D', 7), FL('B', 9), FL('L', 7)], [FL('D', 9), FL('R', 9), FL('B', 7)],
];
const EDGE_FACELET = [
  [FL('U', 6), FL('R', 2)], [FL('U', 8), FL('F', 2)], [FL('U', 4), FL('L', 2)], [FL('U', 2), FL('B', 2)],
  [FL('D', 6), FL('R', 8)], [FL('D', 2), FL('F', 8)], [FL('D', 4), FL('L', 8)], [FL('D', 8), FL('B', 8)],
  [FL('F', 6), FL('R', 4)], [FL('F', 4), FL('L', 6)], [FL('B', 6), FL('L', 4)], [FL('B', 4), FL('R', 6)],
];
const CORNER_COLOR = ['URF', 'UFL', 'ULB', 'UBR', 'DFR', 'DLF', 'DBL', 'DRB'];
const EDGE_COLOR = ['UR', 'UF', 'UL', 'UB', 'DR', 'DF', 'DL', 'DB', 'FR', 'FL', 'BL', 'BR'];

// ---------------------------------------------------------------------------
// Cubie helpers. A cube is {cp, co, ep, eo} (plain arrays).
function solvedCube() {
  return { cp: [0, 1, 2, 3, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] };
}
function cloneCube(c) {
  return { cp: c.cp.slice(), co: c.co.slice(), ep: c.ep.slice(), eo: c.eo.slice() };
}
function quarterTurn(c, face) {
  const b = BASIC[face];
  const cp = new Array(8), co = new Array(8), ep = new Array(12), eo = new Array(12);
  for (let to = 0; to < 8; to++) { const from = b.cp[to]; cp[to] = c.cp[from]; co[to] = (c.co[from] + b.co[to]) % 3; }
  for (let to = 0; to < 12; to++) { const from = b.ep[to]; ep[to] = c.ep[from]; eo[to] = (c.eo[from] + b.eo[to]) % 2; }
  c.cp = cp; c.co = co; c.ep = ep; c.eo = eo;
}
function applyMove(c, m) {
  const face = (m / 3) | 0;
  const times = (m % 3) + 1;
  for (let k = 0; k < times; k++) quarterTurn(c, face);
}
function applyMoves(c, moves) { for (const m of moves) applyMove(c, m); return c; }
function isSolved(c) {
  for (let i = 0; i < 8; i++) if (c.cp[i] !== i || c.co[i] !== 0) return false;
  for (let i = 0; i < 12; i++) if (c.ep[i] !== i || c.eo[i] !== 0) return false;
  return true;
}
function invertMove(m) { return (m % 3) === 1 ? m : (m - (m % 3)) + (2 - (m % 3)); }
function invertMoves(moves) {
  const out = new Array(moves.length);
  for (let i = 0; i < moves.length; i++) out[i] = invertMove(moves[moves.length - 1 - i]);
  return out;
}
function inverseCube(c) {
  const cp = new Array(8), co = new Array(8), ep = new Array(12), eo = new Array(12);
  for (let i = 0; i < 8; i++) { cp[c.cp[i]] = i; co[c.cp[i]] = (3 - c.co[i]) % 3; }
  for (let i = 0; i < 12; i++) { ep[c.ep[i]] = i; eo[c.ep[i]] = c.eo[i]; }
  return { cp, co, ep, eo };
}
function fromFacelets(s) {
  if (typeof s !== 'string' || !/^[URFDLB]{54}$/.test(s)) return null;
  for (let i = 0; i < 6; i++) if (s[9 * i + 4] !== FACES[i]) return null;
  const c = solvedCube();
  const seenC = new Set();
  for (let i = 0; i < 8; i++) {
    let ori = 0;
    while (ori < 3 && s[CORNER_FACELET[i][ori]] !== 'U' && s[CORNER_FACELET[i][ori]] !== 'D') ori++;
    if (ori === 3) return null;
    const col1 = s[CORNER_FACELET[i][(ori + 1) % 3]];
    const col2 = s[CORNER_FACELET[i][(ori + 2) % 3]];
    const j = CORNER_COLOR.findIndex((cc) => cc[0] === s[CORNER_FACELET[i][ori]] && cc[1] === col1 && cc[2] === col2);
    if (j < 0 || seenC.has(j)) return null;
    seenC.add(j);
    c.cp[i] = j; c.co[i] = ori;
  }
  const seenE = new Set();
  for (let i = 0; i < 12; i++) {
    const a = s[EDGE_FACELET[i][0]], b = s[EDGE_FACELET[i][1]];
    let j = EDGE_COLOR.findIndex((ec) => ec[0] === a && ec[1] === b);
    let o = 0;
    if (j < 0) { j = EDGE_COLOR.findIndex((ec) => ec[0] === b && ec[1] === a); o = 1; }
    if (j < 0 || seenE.has(j)) return null;
    seenE.add(j);
    c.ep[i] = j; c.eo[i] = o;
  }
  return c;
}
function toFacelets(c) {
  const out = new Array(54);
  for (let i = 0; i < 6; i++) out[9 * i + 4] = FACES[i];
  for (let i = 0; i < 8; i++) for (let n = 0; n < 3; n++) out[CORNER_FACELET[i][(n + c.co[i]) % 3]] = CORNER_COLOR[c.cp[i]][n];
  for (let i = 0; i < 12; i++) for (let n = 0; n < 2; n++) out[EDGE_FACELET[i][(n + c.eo[i]) % 2]] = EDGE_COLOR[c.ep[i]][n];
  return out.join('');
}
const moveName = (m) => FACES[(m / 3) | 0] + ['', '2', "'"][m % 3];
const movesToString = (moves) => moves.map(moveName).join(' ');

// ---------------------------------------------------------------------------
// Whole-cube rotations as facelet relabellings. A view is a rotation of the
// cube in space *with the face names carried along*: the sticker at
// position p moves to Rot(p) and its colour letter is renamed by the same
// face map, so the solved cube maps to itself. Solving the relabelled
// cube and mapping each move's face back through the inverse face map
// gives a solution of the original cube.
//
// Facelet 3D positions (x right, y up, z out of F), from the kit's net:
// U row 0 is the back, D row 0 is the front, side faces read top to bottom.
function faceletPos(i) {
  const face = (i / 9) | 0, r = ((i % 9) / 3) | 0, c = i % 3;
  switch (face) {
    case 0: return [c - 1, 1, r - 1];      // U
    case 1: return [1, 1 - r, 1 - c];      // R
    case 2: return [c - 1, 1 - r, 1];      // F
    case 3: return [c - 1, -1, 1 - r];     // D
    case 4: return [-1, 1 - r, c - 1];     // L
    default: return [1 - c, 1 - r, -1];    // B
  }
}
const FACE_NORMAL = [[0, 1, 0], [1, 0, 0], [0, 0, 1], [0, -1, 0], [-1, 0, 0], [0, 0, -1]];
// A facelet is identified by its position AND its outward normal (three
// facelets share one corner position, one per face).
const POS_INDEX = new Map();
for (let i = 0; i < 54; i++) POS_INDEX.set(faceletPos(i).join(',') + '|' + FACE_NORMAL[(i / 9) | 0].join(','), i);
// rotX: (x,y,z) -> (x,-z,y): U->F, F->D, D->B, B->U (FB becomes the UD axis)
// rotZ: (x,y,z) -> (-y,x,z): U->L, L->D, D->R, R->U (LR becomes the UD axis)
function makeRotation(rot) {
  const perm = new Array(54); // perm[i] = new index of the sticker at i
  for (let i = 0; i < 54; i++) {
    const [x, y, z] = faceletPos(i);
    const [nx, ny, nz] = FACE_NORMAL[(i / 9) | 0];
    const [px, py, pz] = rot(x, y, z);
    const [qx, qy, qz] = rot(nx, ny, nz);
    perm[i] = POS_INDEX.get([px, py, pz].join(',') + '|' + [qx, qy, qz].join(','));
  }
  const faceMap = new Array(6); // faceMap[f] = face holding f's centre after rotation
  for (let f = 0; f < 6; f++) {
    const centre = faceletPos(9 * f + 4);
    const dest = perm[9 * f + 4];
    faceMap[f] = (dest / 9) | 0;
    void centre;
  }
  const invFaceMap = new Array(6);
  for (let f = 0; f < 6; f++) invFaceMap[faceMap[f]] = f;
  return { perm, faceMap, invFaceMap };
}
const ROT_ID = { perm: Array.from({ length: 54 }, (_, i) => i), faceMap: [0, 1, 2, 3, 4, 5], invFaceMap: [0, 1, 2, 3, 4, 5] };
const ROT_X = makeRotation((x, y, z) => [x, -z, y]);
const ROT_Z = makeRotation((x, y, z) => [-y, x, z]);
const VIEWS = [ROT_ID, ROT_X, ROT_Z]; // UD, FB, LR as the phase-1 axis
function rotateFacelets(s, rot) {
  const out = new Array(54);
  for (let i = 0; i < 54; i++) out[rot.perm[i]] = FACES[rot.faceMap[FACES.indexOf(s[i])]];
  return out.join('');
}
function rotateCube(c, rot) { return fromFacelets(rotateFacelets(toFacelets(c), rot)); }
// Map a move of the rotated view back to a move of the original cube.
function unmapMove(m, rot) { return rot.invFaceMap[(m / 3) | 0] * 3 + (m % 3); }
function unmapMoves(moves, rot) { return moves.map((m) => unmapMove(m, rot)); }

// ---------------------------------------------------------------------------
// Coordinates.
const FACT = [1, 1, 2, 6, 24, 120, 720, 5040, 40320];
const Cnk = (n, k) => {
  if (k < 0 || k > n) return 0;
  let r = 1;
  for (let i = 0; i < k; i++) r = (r * (n - i)) / (i + 1);
  return r;
};
function permToIndex(p, n) {
  let idx = 0;
  for (let i = 0; i < n; i++) {
    let smaller = 0;
    for (let j = i + 1; j < n; j++) if (p[j] < p[i]) smaller++;
    idx += smaller * FACT[n - 1 - i];
  }
  return idx;
}
function indexToPerm(idx, n) {
  const p = new Array(n);
  const avail = [];
  for (let i = 0; i < n; i++) avail.push(i);
  for (let i = 0; i < n; i++) {
    const f = FACT[n - 1 - i];
    const d = (idx / f) | 0;
    idx -= d * f;
    p[i] = avail.splice(d, 1)[0];
  }
  return p;
}
function twistOf(c) { let idx = 0; for (let i = 0; i < 7; i++) idx = idx * 3 + c.co[i]; return idx; }
function flipOf(c) { let idx = 0; for (let i = 0; i < 11; i++) idx = idx * 2 + c.eo[i]; return idx; }
function sliceOf(c) {
  // Positions of the 4 E-slice edges (ep values 8..11), ranked by
  // C(p0,1)+C(p1,2)+C(p2,3)+C(p3,4); the solved arrangement (positions
  // 8,9,10,11) ranks 494, so the coordinate is 494 - rank and is 0
  // exactly when the E-slice edges are in the E slice.
  const pos = [];
  for (let i = 0; i < 12; i++) if (c.ep[i] >= 8) pos.push(i);
  return 494 - (Cnk(pos[0], 1) + Cnk(pos[1], 2) + Cnk(pos[2], 3) + Cnk(pos[3], 4));
}
function cpOf(c) { return permToIndex(c.cp, 8); }
function epUDOf(c) { return permToIndex(c.ep.slice(0, 8), 8); }
function slicePermOf(c) { return permToIndex(c.ep.slice(8, 12).map((v) => v - 8), 4); }
function twistToCo(idx) {
  const co = new Array(8).fill(0);
  let sum = 0;
  for (let i = 6; i >= 0; i--) { co[i] = idx % 3; sum += co[i]; idx = (idx / 3) | 0; }
  co[7] = (3 - (sum % 3)) % 3;
  return co;
}
function flipToEo(idx) {
  const eo = new Array(12).fill(0);
  let sum = 0;
  for (let i = 10; i >= 0; i--) { eo[i] = idx % 2; sum += eo[i]; idx = (idx / 2) | 0; }
  eo[11] = sum % 2;
  return eo;
}
function sliceToEp(idx) {
  // Inverse of sliceOf: unrank the combination whose rank is 494 - idx.
  let remaining = 494 - idx;
  const posDesc = [];
  for (let k = 4; k >= 1; k--) {
    let p = k - 1;
    while (p + 1 <= 11 && Cnk(p + 1, k) <= remaining) p++;
    posDesc.push(p);
    remaining -= Cnk(p, k);
  }
  const pos = posDesc.reverse();
  const ep = new Array(12);
  const sliceEdges = [8, 9, 10, 11];
  const other = [0, 1, 2, 3, 4, 5, 6, 7];
  let si = 0, oi = 0;
  for (let i = 0; i < 12; i++) {
    if (si < 4 && pos[si] === i) { ep[i] = sliceEdges[si]; si++; }
    else { ep[i] = other[oi]; oi++; }
  }
  return ep;
}

// ---------------------------------------------------------------------------
// Move tables (generated once at startup from the cubie model).
// Phase-1 moves: all 18. Phase-2 moves: U,U2,U',D,D2,D',R2,L2,F2,B2.
const P2_MOVES = [0, 1, 2, 9, 10, 11, 4, 13, 7, 16];
const P2_FACE = P2_MOVES.map((m) => (m / 3) | 0);
function buildMoveTables() {
  const twistMove = new Uint16Array(2187 * 18);
  const flipMove = new Uint16Array(2048 * 18);
  const sliceMove = new Uint16Array(495 * 18);
  const cpMove = new Uint16Array(40320 * 10);
  const epMove = new Uint16Array(40320 * 10);
  const slicePermMove = new Uint16Array(24 * 10);
  for (let idx = 0; idx < 2187; idx++) {
    const base = solvedCube(); base.co = twistToCo(idx);
    for (let m = 0; m < 18; m++) { const c = cloneCube(base); applyMove(c, m); twistMove[idx * 18 + m] = twistOf(c); }
  }
  for (let idx = 0; idx < 2048; idx++) {
    const base = solvedCube(); base.eo = flipToEo(idx);
    for (let m = 0; m < 18; m++) { const c = cloneCube(base); applyMove(c, m); flipMove[idx * 18 + m] = flipOf(c); }
  }
  for (let idx = 0; idx < 495; idx++) {
    const base = solvedCube(); base.ep = sliceToEp(idx);
    for (let m = 0; m < 18; m++) { const c = cloneCube(base); applyMove(c, m); sliceMove[idx * 18 + m] = sliceOf(c); }
  }
  for (let idx = 0; idx < 40320; idx++) {
    const base = solvedCube(); base.cp = indexToPerm(idx, 8);
    for (let k = 0; k < 10; k++) { const c = cloneCube(base); applyMove(c, P2_MOVES[k]); cpMove[idx * 10 + k] = cpOf(c); }
  }
  for (let idx = 0; idx < 40320; idx++) {
    const base = solvedCube(); base.ep = indexToPerm(idx, 8).concat([8, 9, 10, 11]);
    for (let k = 0; k < 10; k++) { const c = cloneCube(base); applyMove(c, P2_MOVES[k]); epMove[idx * 10 + k] = epUDOf(c); }
  }
  for (let idx = 0; idx < 24; idx++) {
    const base = solvedCube(); base.ep = [0, 1, 2, 3, 4, 5, 6, 7].concat(indexToPerm(idx, 4).map((v) => v + 8));
    for (let k = 0; k < 10; k++) { const c = cloneCube(base); applyMove(c, P2_MOVES[k]); slicePermMove[idx * 10 + k] = slicePermOf(c); }
  }
  return { twistMove, flipMove, sliceMove, cpMove, epMove, slicePermMove };
}
function bfsPair(aSize, bSize, aMove, bMove, nMoves) {
  const size = aSize * bSize;
  const prune = new Uint8Array(size).fill(255);
  const queue = new Int32Array(size);
  prune[0] = 0; queue[0] = 0;
  let head = 0, tail = 1;
  while (head < tail) {
    const cur = queue[head++];
    const d = prune[cur];
    const a = (cur / bSize) | 0;
    const b = cur % bSize;
    const aBase = a * nMoves, bBase = b * nMoves;
    for (let m = 0; m < nMoves; m++) {
      const nxt = aMove[aBase + m] * bSize + bMove[bBase + m];
      if (prune[nxt] === 255) { prune[nxt] = d + 1; queue[tail++] = nxt; }
    }
  }
  return prune;
}
function buildPruning(t) {
  const flipSlice = bfsPair(2048, 495, t.flipMove, t.sliceMove, 18);
  const twistSlice = bfsPair(2187, 495, t.twistMove, t.sliceMove, 18);
  const edgeSlice = bfsPair(40320, 24, t.epMove, t.slicePermMove, 10);
  const cornerSlice = bfsPair(40320, 24, t.cpMove, t.slicePermMove, 10);
  return { flipSlice, twistSlice, edgeSlice, cornerSlice };
}

// ---------------------------------------------------------------------------
// Search. Deterministic: budgets are node counts, never the clock.
// Opposite faces commute, so after a move on face f, a move on the
// opposite face is only allowed in one order (the lower-numbered face
// first) — this removes duplicate sequences without changing reachability.
const OPP = [3, 4, 5, 0, 1, 2]; // U<->D, R<->L, F<->B
function forbiddenAfter(prevFace, face) {
  if (face === prevFace) return true;
  if (OPP[prevFace] === face && face < prevFace) return true;
  return false;
}
let TABLES = null;
let PRUNE = null;
let nodes = 0;
let nodeCap = 0;
let capHit = false;
// Per-G1-state phase-2 node budget: a phase-2 attempt that burns this
// many nodes without a solution is abandoned (the next G1 state is tried
// instead). This keeps one unlucky state from eating the whole budget.
let p2Nodes = 0;
const P2_CAP = 40000;
let p2Abort = false;

function h1(tw, fl, sl) {
  const a = PRUNE.flipSlice[fl * 495 + sl];
  const b = PRUNE.twistSlice[tw * 495 + sl];
  return a > b ? a : b;
}
function h2(cp, ep, sp) {
  const a = PRUNE.edgeSlice[ep * 24 + sp];
  const b = PRUNE.cornerSlice[cp * 24 + sp];
  return a > b ? a : b;
}
function dfs2(cp, ep, sp, depth, limit, path, prevFace) {
  if (cp === 0 && ep === 0 && sp === 0) return true;
  if (depth === limit) return false;
  if (depth + h2(cp, ep, sp) > limit) return false;
  for (let k = 0; k < 10; k++) {
    const face = P2_FACE[k];
    if (prevFace >= 0 && forbiddenAfter(prevFace, face)) continue;
    const ncp = TABLES.cpMove[cp * 10 + k];
    const nep = TABLES.epMove[ep * 10 + k];
    const nsp = TABLES.slicePermMove[sp * 10 + k];
    if (++nodes > nodeCap) { capHit = true; return false; }
    if (++p2Nodes > P2_CAP) { p2Abort = true; return false; }
    path.push(P2_MOVES[k]);
    if (dfs2(ncp, nep, nsp, depth + 1, limit, path, face)) return true;
    path.pop();
    if (capHit || p2Abort) return false;
  }
  return false;
}
function phase2Solve(cp, ep, sp, maxDepth, path) {
  // Iterative deepening from the heuristic lower bound. One node budget
  // for the whole call (all limits together): a state that cannot be
  // solved cheaply is abandoned in favour of the next G1 state.
  p2Nodes = 0; p2Abort = false;
  const lb = h2(cp, ep, sp);
  for (let limit = lb; limit <= maxDepth; limit++) {
    const startLen = path.length;
    if (dfs2(cp, ep, sp, 0, limit, path, -1)) return true;
    if (capHit || p2Abort) return false;
    path.length = startLen;
  }
  return false;
}
// Phase-1 DFS to G1 states at exactly `acceptDepth` moves. G1 states
// reached shallower than that were already tried (with more phase-2 room)
// in an earlier deepening round, so phase 2 is only run at acceptDepth.
function dfs1(tw, fl, sl, depth, limit1, totalLimit, path, prevFace, cube0, acceptDepth) {
  if (depth === acceptDepth) {
    if (tw === 0 && fl === 0 && sl === 0) {
      const c = cloneCube(cube0);
      applyMoves(c, path);
      const cp = cpOf(c), ep = epUDOf(c), sp = slicePermOf(c);
      if (phase2Solve(cp, ep, sp, totalLimit - depth, path)) return true;
      if (capHit) return false;
    }
    return false;
  }
  if (depth + h1(tw, fl, sl) > limit1) return false;
  for (let m = 0; m < 18; m++) {
    const face = (m / 3) | 0;
    if (prevFace >= 0 && forbiddenAfter(prevFace, face)) continue;
    const ntw = TABLES.twistMove[tw * 18 + m];
    const nfl = TABLES.flipMove[fl * 18 + m];
    const nsl = TABLES.sliceMove[sl * 18 + m];
    if (++nodes > nodeCap) { capHit = true; return false; }
    path.push(m);
    if (dfs1(ntw, nfl, nsl, depth + 1, limit1, totalLimit, path, face, cube0, acceptDepth)) return true;
    path.pop();
    if (capHit) return false;
  }
  return false;
}

// One attempt: first solution of length <= totalLimit for cube0, with
// phase-1 depth between d1min and maxD1. Phase-1 depth is deepened from
// its lower bound upward, so shallow G1 states (most phase-2 room) are
// tried first. Returns the move array, or null (cap hit or proven none
// at this limit).
function attempt(cube0, totalLimit, maxD1, cap, d1min) {
  nodeCap = nodes + cap;
  capHit = false;
  const tw = twistOf(cube0), fl = flipOf(cube0), sl = sliceOf(cube0);
  const d1max = Math.min(totalLimit, maxD1);
  const d1lo = Math.max(h1(tw, fl, sl), d1min || 0);
  for (let d1 = d1lo; d1 <= d1max; d1++) {
    const path = [];
    if (dfs1(tw, fl, sl, 0, d1, totalLimit, path, -1, cube0, d1)) {
      const check = cloneCube(cube0);
      applyMoves(check, path);
      if (isSolved(check)) return path.slice();
      return null; // a "solution" that does not solve is a bug: stop loudly
    }
    if (capHit) return null;
  }
  return null;
}

// Solve one view (one rotated cube) with a node budget.
function solveView(cube, cap, maxTotal, maxD1) {
  if (isSolved(cube)) return [];
  return attempt(cube, maxTotal, maxD1, cap);
}

// Solve one cube across views, sharing `cap` nodes. Returns the best
// verified move array found, or null.
function solveCube(cube0, cap) {
  const startNodes = nodes;
  const budgetLeft = () => startNodes + cap - nodes;
  if (isSolved(cube0)) return [];
  let best = null;
  const consider = (cand, rot, inverted) => {
    if (!cand) return;
    let moves = cand;
    if (inverted) moves = invertMoves(moves);
    if (rot !== ROT_ID) moves = unmapMoves(moves, rot);
    const check = cloneCube(cube0);
    applyMoves(check, moves);
    if (isSolved(check) && (!best || moves.length < best.length)) best = moves;
  };
  // Six views: 3 axes x original/inverse. Views are tried in order; a
  // view that hits its node cap does NOT stop the others (each view
  // clusters its G1 states differently). Stop early once the solution
  // is <= 17 moves.
  const views = [];
  for (const rot of VIEWS) {
    views.push({ cube: rotateCube(cube0, rot), rot, inverted: false });
    views.push({ cube: inverseCube(rotateCube(cube0, rot)), rot, inverted: true });
  }
  for (let v = 0; v < views.length; v++) {
    if (best && best.length <= 17) break;
    const left = budgetLeft();
    if (left <= 20000) break;
    const share = Math.floor(left / (views.length - v));
    const sol = solveView(views[v].cube, share, 22, 11);
    consider(sol, views[v].rot, views[v].inverted);
  }
  // Desperate pass: no solution yet — allow total <= 24, phase-1 <= 12,
  // only re-trying phase-1 depths 11-12 (shallower depths were already
  // exhausted in the main pass).
  if (!best) {
    for (let v = 0; v < views.length; v++) {
      const left = budgetLeft();
      if (left <= 20000) break;
      const share = Math.floor(left / (views.length - v));
      const sol = attempt(views[v].cube, 24, 12, share, 11);
      consider(sol, views[v].rot, views[v].inverted);
      if (best) break;
    }
  }
  // Shortening pass: if the best is still long and budget remains, try
  // one total less across the views (at most two rounds).
  for (let round = 0; round < 2 && best && best.length > 18; round++) {
    let improved = false;
    for (let v = 0; v < views.length; v++) {
      const left = budgetLeft();
      if (left <= 20000) break;
      const share = Math.floor(left / (views.length - v));
      const sol = solveView(views[v].cube, share, best.length - 1, 11);
      const before = best ? best.length : 99;
      consider(sol, views[v].rot, views[v].inverted);
      if (best && best.length < before) { improved = true; break; }
    }
    if (!improved) break;
  }
  return best;
}

// ---------------------------------------------------------------------------
// Budgets (node counts — deterministic, independent of machine speed).
// Tuned from local measurement; see REPORT.md.
const TOTAL_NODES = 100000000;
const MIN_PER_CUBE = 1000000;

function main() {
  const I = process.env.MAKEFUN_INPUT_DIR ?? '/input';
  const O = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
  initSolver();
  const ids = readdirSync(I).sort();
  nodes = 0;
  for (let k = 0; k < ids.length; k++) {
    const id = ids[k];
    const text = readFileSync(join(I, id, 'cube.txt'), 'utf8').trim();
    const cube0 = fromFacelets(text);
    let moves = null;
    if (cube0) {
      // Equal split of the remaining node budget over the cubes left:
      // an early cube that finishes cheaply leaves its share to the rest.
      const remaining = ids.length - k;
      const cap = Math.max(MIN_PER_CUBE, Math.floor((TOTAL_NODES - nodes) / remaining));
      moves = solveCube(cube0, cap);
    }
    mkdirSync(join(O, id), { recursive: true });
    writeFileSync(join(O, id, 'solution.txt'), (moves ? movesToString(moves) : '') + '\n');
  }
}

// Exported for the local test harness (the grader only runs this file).
export { fromFacelets, toFacelets, solvedCube, cloneCube, applyMove, applyMoves, isSolved, invertMoves, inverseCube, twistOf, flipOf, sliceOf, cpOf, epUDOf, slicePermOf, twistToCo, flipToEo, sliceToEp, indexToPerm, permToIndex, moveName, movesToString, BASIC, buildMoveTables, buildPruning, rotateFacelets, rotateCube, unmapMoves, unmapMove, ROT_ID, ROT_X, ROT_Z, VIEWS, faceletPos, solveCube, attempt, solveView, initSolver };
function initSolver() {
  TABLES = buildMoveTables();
  PRUNE = buildPruning(TABLES);
}
export const getNodes = () => nodes;
export const resetNodes = () => { nodes = 0; };

// Run only when executed directly (node main.ts), not when imported by tests.
if (process.argv[1] && process.argv[1].endsWith('main.ts')) main();
