/** Dari waktu tiba di halte menjadi bidang waktu tempuh, ringkasan luas, dan rincian perjalanan. */
import { DETOUR, MAX_WALK_METRES, MAX_WALK_SEC, walkSeconds, WALK_SPEED } from './network.ts';
import { INF, Router, type Access, type Leg } from './raptor.ts';
import type { Built } from './scenario.ts';

/** Batas perhitungan: 60 menit di layar, ditambah cadangan supaya tepi bidang bisa dihaluskan. */
export const HORIZON = 75 * 60;
export const UNREACHED = 5400;
const PACE = DETOUR / WALK_SPEED;

export interface Grid { x0: number; y0: number; cell: number; w: number; h: number }
/** Mencakup seluruh halte, ditambah jarak jalan kaki terjauh. */
export function gridFor(x: Float32Array, y: Float32Array, cell: number): Grid {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (let i = 0; i < x.length; i++) { x0 = Math.min(x0, x[i]); x1 = Math.max(x1, x[i]); y0 = Math.min(y0, y[i]); y1 = Math.max(y1, y[i]); }
  const pad = MAX_WALK_METRES + cell;
  return { x0: x0 - pad, y0: y0 - pad, cell, w: Math.ceil((x1 - x0 + 2 * pad) / cell), h: Math.ceil((y1 - y0 + 2 * pad) / cell) };
}

export function accessFrom(b: Built, x: number, y: number): Access[] {
  const out: Access[] = [];
  for (let s = 0; s < b.x.length; s++) {
    const d = Math.hypot(b.x[s] - x, b.y[s] - y);
    if (d <= MAX_WALK_METRES) out.push({ stop: s, sec: Math.round(walkSeconds(d)) });
  }
  return out;
}

/** Menorehkan kerucut jalan kaki dari satu titik: tiap sel menyimpan waktu tercepat. */
function splat(out: Float32Array, g: Grid, x: number, y: number, t0: number, maxSec: number) {
  const r = maxSec / PACE, cx = (x - g.x0) / g.cell - 0.5, cy = (y - g.y0) / g.cell - 0.5, rc = r / g.cell, scale = g.cell * PACE;
  const i0 = Math.max(0, Math.ceil(cx - rc)), i1 = Math.min(g.w - 1, Math.floor(cx + rc));
  const j0 = Math.max(0, Math.ceil(cy - rc)), j1 = Math.min(g.h - 1, Math.floor(cy + rc)), rc2 = rc * rc;
  for (let j = j0; j <= j1; j++) {
    const dy2 = (j - cy) * (j - cy), row = j * g.w;
    for (let i = i0; i <= i1; i++) {
      const d2 = (i - cx) * (i - cx) + dy2;
      if (d2 > rc2) continue;
      const t = t0 + Math.sqrt(d2) * scale;
      if (t < out[row + i]) out[row + i] = t;
    }
  }
}

function fieldOf(b: Built, g: Grid, ride: Int32Array, x: number, y: number, departAt: number, horizon: number, out: Float32Array) {
  out.fill(UNREACHED);
  splat(out, g, x, y, 0, horizon);
  for (let s = 0; s < ride.length; s++) {
    if (ride[s] >= INF) continue;
    const t = ride[s] - departAt;
    if (t < horizon) splat(out, g, b.x[s], b.y[s], t, Math.min(MAX_WALK_SEC, horizon - t));
  }
}

/** Waktu berangkat yang disampel dalam satu jam, merata dan di tengah selangnya. */
export const samples = (hour: number, n: number) => Array.from({ length: n }, (_, i) => hour * 3600 + Math.round(((i + 0.5) * 3600) / n));

/** Median waktu tempuh per sel untuk orang yang berangkat kapan saja dalam jam itu. */
export class Reach {
  readonly built: Built;
  readonly grid: Grid;
  private readonly router: Router;
  private layers: Float32Array[] = [];

  constructor(built: Built, grid: Grid) { this.built = built; this.grid = grid; this.router = new Router(built.tt); }

  field(x: number, y: number, hour: number, n: number, horizon = HORIZON): Float32Array {
    const { grid, router, built } = this, times = samples(hour, n), size = grid.w * grid.h, access = accessFrom(built, x, y);
    while (this.layers.length < n) this.layers.push(new Float32Array(size));
    router.reset();
    for (let i = n - 1; i >= 0; i--) {
      router.run(access, times[i], times[i] + horizon);
      fieldOf(built, grid, router.rideBest, x, y, times[i], horizon, this.layers[i]);
    }
    if (n === 1) return this.layers[0].slice();
    // Median bawah lewat pengurutan sisip: n kecil, dan sebagian besar sel sudah hampir terurut.
    const out = new Float32Array(size), v = new Float64Array(n), mid = (n - 1) >> 1;
    for (let c = 0; c < size; c++) {
      for (let i = 0; i < n; i++) { const t = this.layers[i][c]; let j = i - 1; while (j >= 0 && v[j] > t) { v[j + 1] = v[j]; j--; } v[j + 1] = t; }
      out[c] = v[mid];
    }
    return out;
  }
}

export const areaKm2 = (field: Float32Array, cell: number, limit: number) => { let n = 0; for (const t of field) if (t <= limit) n++; return (n * cell * cell) / 1e6; };

export interface Journey { departs: number; arrives: number; steps: Step[] }
export type Step =
  | { type: 'jalan'; seconds: number; to: string }
  | { type: 'naik'; code: string; name: string; color: string; kind: string; from: string; to: string; departs: number; arrives: number; hops: number };

/** Perjalanan ke satu titik, pada waktu berangkat yang lama tempuhnya berada di median jam tersebut. */
export function journey(b: Built, from: [number, number], to: [number, number], hour: number, n: number): Journey | null {
  const direct = Math.round(walkSeconds(Math.hypot(from[0] - to[0], from[1] - to[1])));
  const start = accessFrom(b, ...from), end = accessFrom(b, ...to), router = new Router(b.tt, true);
  const found = samples(hour, n).map((at) => {
    router.reset(); router.run(start, at, at + HORIZON);
    const ride = router.rideBest;
    let best = direct, stop = -1, sec = 0;
    for (const e of end) { const t = ride[e.stop] - at + e.sec; if (t < best) { best = t; stop = e.stop; sec = e.sec; } }
    const legs: Leg[] = stop < 0 ? [] : router.legs(stop, true);
    return { at, best, stop, sec, legs, first: legs.length ? start.find((a) => a.stop === boardStop(b, legs[0]))!.sec : 0 };
  }).sort((p, q) => p.best - q.best)[(n - 1) >> 1];
  if (found.best > HORIZON) return null;
  if (found.stop < 0) return { departs: found.at, arrives: found.at + direct, steps: [{ type: 'jalan', seconds: direct, to: 'tujuan' }] };
  const steps: Step[] = [{ type: 'jalan', seconds: found.first, to: b.name[boardStop(b, found.legs[0])] }];
  for (const leg of found.legs) {
    if ('walk' in leg) { steps.push({ type: 'jalan', seconds: leg.walk, to: b.name[leg.to] }); continue; }
    const r = leg.ride, at = b.tt.patStart[r.pattern], l = b.lineLabel(b.tt.patLine[r.pattern]);
    steps.push({ type: 'naik', code: l.code, name: l.name, color: l.color, kind: l.kind, from: b.name[b.tt.patStop[at + r.board]], to: b.name[b.tt.patStop[at + r.alight]], departs: r.departs, arrives: r.arrives, hops: r.alight - r.board });
  }
  steps.push({ type: 'jalan', seconds: found.sec, to: 'tujuan' });
  return { departs: found.at, arrives: found.at + found.best, steps };
}

const boardStop = (b: Built, leg: Leg) => { if ('walk' in leg) return leg.from; return b.tt.patStop[b.tt.patStart[leg.ride.pattern] + leg.ride.board]; };
