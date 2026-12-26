/// <reference lib="webworker" />
import { decode, type Day, type Network } from '../engine/network.ts';
import { areaKm2, gridFor, journey, Reach, type Grid, type Journey } from '../engine/reach.ts';
import { build, EMPTY, isBaseline, type Built, type State } from '../engine/scenario.ts';

export const CELL = 125;
const COARSE = 500;

export type Ask =
  | { type: 'siap'; buffer: ArrayBuffer; hash: string }
  | { type: 'skenario'; state: State; day: Day }
  | { type: 'bidang'; id: number; x: number; y: number; hour: number; n: number }
  | { type: 'rute'; id: number; from: [number, number]; to: [number, number]; hour: number }
  | { type: 'kota'; id: number; points: Float32Array; hour: number; limit: number; which: 'asli' | 'skenario' };
export type Answer =
  | { id: number; type: 'bidang'; base: Float32Array; now: Float32Array | null }
  | { id: number; type: 'rute'; base: Journey | null; now: Journey | null }
  | { id: number; type: 'kota'; areas: Float32Array }
  | { id: number; type: 'gagal'; message: string };

let net: Network, grid: Grid, coarse: Grid;
const plans = new Map<Day, { built: Built; fine: Reach; rough: Reach }>();
let now: { built: Built; fine: Reach; rough: Reach } | null = null, day: Day = 'kerja';

const plan = (state: State) => { const built = build(net, state, day); return { built, fine: new Reach(built, grid), rough: new Reach(built, coarse) }; };
const base = () => { let p = plans.get(day); if (!p) plans.set(day, (p = plan(EMPTY))); return p; };

function answer(m: Ask): Answer | null {
  switch (m.type) {
    case 'siap': net = decode(m.buffer, m.hash); grid = gridFor(net.x, net.y, CELL); coarse = gridFor(net.x, net.y, COARSE); return null;
    case 'skenario': day = m.day; now = isBaseline(m.state) ? null : plan(m.state); return null;
    case 'bidang': return { id: m.id, type: 'bidang', base: base().fine.field(m.x, m.y, m.hour, m.n), now: now ? now.fine.field(m.x, m.y, m.hour, m.n) : null };
    case 'rute': return { id: m.id, type: 'rute', base: journey(base().built, m.from, m.to, m.hour, 12), now: now ? journey(now.built, m.from, m.to, m.hour, 12) : null };
    case 'kota': {
      const { rough } = m.which === 'asli' || !now ? base() : now, areas = new Float32Array(m.points.length / 2);
      for (let i = 0; i < areas.length; i++) areas[i] = areaKm2(rough.field(m.points[i * 2], m.points[i * 2 + 1], m.hour, 4, m.limit), COARSE, m.limit);
      return { id: m.id, type: 'kota', areas };
    }
  }
}

self.onmessage = ({ data }: MessageEvent<Ask>) => {
  try {
    const out = answer(data);
    if (!out) return;
    const move = out.type === 'bidang' ? [out.base.buffer, ...(out.now ? [out.now.buffer] : [])] : out.type === 'kota' ? [out.areas.buffer] : [];
    self.postMessage(out, move);
  } catch (e) { self.postMessage({ id: 'id' in data ? data.id : -1, type: 'gagal', message: (e as Error).message } satisfies Answer); }
};
