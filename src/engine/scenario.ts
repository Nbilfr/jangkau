import { project, walkSeconds, type Day, type Network } from './network.ts';
import type { Timetable } from './raptor.ts';

/** Titik jalur baru: stasiun atau halte yang sudah ada, atau titik bebas di peta. */
export type Point = { stop: string } | { lat: number; lon: number };
export interface NewLine { id: string; name: string; color: string; points: Point[]; headway: number; speed: number }

export type Op =
  | { type: 'jalur'; line: string; closed: boolean }
  | { type: 'selang'; line: string; seconds: number | null }
  | { type: 'stasiun'; station: string; closed: boolean }
  | { type: 'tambah'; line: NewLine }
  | { type: 'hapus'; id: string }
  | { type: 'judul'; title: string };

export interface State {
  title: string;
  closedLines: ReadonlySet<string>;
  closedStations: ReadonlySet<string>;
  headways: ReadonlyMap<string, number>;
  added: readonly NewLine[];
}

export const EMPTY: State = { title: '', closedLines: new Set(), closedStations: new Set(), headways: new Map(), added: [] };

const toggled = <T>(set: ReadonlySet<T>, value: T, on: boolean) => { const next = new Set(set); if (on) next.add(value); else next.delete(value); return next; };

/** Setiap operasi menulis satu hal saja, jadi menerapkan operasi yang sama dua kali tidak mengubah hasil. */
export function reduce(state: State, op: Op): State {
  switch (op.type) {
    case 'jalur': return { ...state, closedLines: toggled(state.closedLines, op.line, op.closed) };
    case 'stasiun': return { ...state, closedStations: toggled(state.closedStations, op.station, op.closed) };
    case 'selang': { const headways = new Map(state.headways); if (op.seconds === null) headways.delete(op.line); else headways.set(op.line, op.seconds); return { ...state, headways }; }
    case 'tambah': return { ...state, added: [...state.added.filter((l) => l.id !== op.line.id), op.line] };
    case 'hapus': return { ...state, added: state.added.filter((l) => l.id !== op.id) };
    case 'judul': return { ...state, title: op.title };
  }
}

/** Operasi kebalikan, dihitung terhadap keadaan sebelum operasi diterapkan. */
export function invert(state: State, op: Op): Op | null {
  switch (op.type) {
    case 'jalur': return { ...op, closed: state.closedLines.has(op.line) };
    case 'stasiun': return { ...op, closed: state.closedStations.has(op.station) };
    case 'selang': return { ...op, seconds: state.headways.get(op.line) ?? null };
    case 'judul': return { ...op, title: state.title };
    case 'tambah': { const old = state.added.find((l) => l.id === op.line.id); return old ? { type: 'tambah', line: old } : { type: 'hapus', id: op.line.id }; }
    case 'hapus': { const old = state.added.find((l) => l.id === op.id); return old ? { type: 'tambah', line: old } : null; }
  }
}

export const isBaseline = (s: State) => !s.closedLines.size && !s.closedStations.size && !s.headways.size && !s.added.length;

export interface Built { tt: Timetable; x: Float32Array; y: Float32Array; name: string[]; lineLabel(line: number): { code: string; name: string; color: string; kind: string } }

const DWELL = 25;
const FIRST = 6 * 3600, LAST = 24 * 3600;

interface Raw { line: number; stops: ArrayLike<number>; arrive: ArrayLike<number>; depart: ArrayLike<number>; start: ArrayLike<number>; profile: ArrayLike<number> }

/** Mengganti selang: jam pertama dan terakhir tetap, waktu tempuh memakai profil perjalanan tengah. */
function respace(p: Raw, every: number): Raw {
  const n = p.stops.length, first = p.start[0], last = p.start[p.start.length - 1], mid = p.profile[p.profile.length >> 1];
  const start: number[] = [];
  for (let t = first; t <= last; t += every) start.push(t);
  const cut = (a: ArrayLike<number>) => Array.prototype.slice.call(a, mid * n, (mid + 1) * n) as number[];
  return { ...p, start, profile: start.map(() => 0), arrive: cut(p.arrive), depart: cut(p.depart) };
}

/** Menyusun jadwal siap hitung dari jaringan asli dan keadaan skenario. */
export function build(net: Network, state: State, day: Day): Built {
  const x = [...net.x], y = [...net.y], name = [...net.stopName];
  const raws: Raw[] = [], byKey = new Map(net.stopKey.map((k, i) => [k, i]));
  for (const p of net.patterns) {
    const key = net.lines[p.line].key;
    if (p.day !== day || state.closedLines.has(key)) continue;
    const every = state.headways.get(key);
    raws.push(every ? respace(p, every) : p);
  }

  const base = x.length, added = state.added.filter((l) => l.points.length > 1);
  added.forEach((l, i) => {
    const ids = l.points.flatMap((p, n) => {
      // Halte bisa hilang ketika data jadwal diperbarui. Skenario lama tetap terbuka tanpa titik itu.
      if ('stop' in p) return byKey.get(p.stop) ?? [];
      const [px, py] = project(net, p.lat, p.lon);
      name.push(`${l.name} ${n + 1}`); y.push(py);
      return x.push(px) - 1;
    });
    if (ids.length < 2) return;
    for (const dir of [ids, [...ids].reverse()]) {
      const arrive = [0], depart = [0];
      for (let s = 1; s < dir.length; s++) {
        const metres = Math.hypot(x[dir[s]] - x[dir[s - 1]], y[dir[s]] - y[dir[s - 1]]);
        arrive.push(Math.round(depart[s - 1] + (metres * 3.6) / l.speed)); depart.push(arrive[s] + DWELL);
      }
      const start: number[] = [];
      for (let t = FIRST; t < LAST; t += l.headway) start.push(t);
      raws.push({ line: net.lines.length + i, stops: dir, arrive, depart, start, profile: start.map(() => 0) });
    }
  });

  const S = x.length, P = raws.length;
  const patStart = new Int32Array(P + 1), tripStart = new Int32Array(P + 1), profStart = new Int32Array(P + 1);
  raws.forEach((p, i) => { patStart[i + 1] = patStart[i] + p.stops.length; tripStart[i + 1] = tripStart[i] + p.start.length; profStart[i + 1] = profStart[i] + p.arrive.length; });
  const patStop = new Uint16Array(patStart[P]), tripTime = new Int32Array(tripStart[P]), tripProfile = new Uint16Array(tripStart[P]);
  const arrive = new Uint16Array(profStart[P]), depart = new Uint16Array(profStart[P]), atIndex = new Int32Array(S + 1);
  raws.forEach((p, i) => {
    patStop.set(p.stops, patStart[i]); tripTime.set(p.start, tripStart[i]); tripProfile.set(p.profile, tripStart[i]);
    arrive.set(p.arrive, profStart[i]); depart.set(p.depart, profStart[i]);
  });
  for (const s of patStop) atIndex[s + 1]++;
  for (let s = 0; s < S; s++) atIndex[s + 1] += atIndex[s];
  const fill = atIndex.slice(), atPattern = new Int32Array(patStop.length), atPos = new Uint16Array(patStop.length);
  for (let p = 0; p < P; p++) for (let i = patStart[p]; i < patStart[p + 1]; i++) { const at = fill[patStop[i]]++; atPattern[at] = p; atPos[at] = i - patStart[p]; }

  const closed = new Uint8Array(S);
  for (let s = 0; s < base; s++) if (net.station[s] >= 0 && state.closedStations.has(net.stationKey[net.station[s]])) closed[s] = 1;

  let { walkIndex, walkStop, walkSec } = net;
  if (S > base) {
    const near: [number, number][][] = Array.from({ length: S }, (_, s) => (s < base ? Array.from(net.walkStop.subarray(net.walkIndex[s], net.walkIndex[s + 1]), (u, i): [number, number] => [u, net.walkSec[net.walkIndex[s] + i]]) : []));
    for (let a = base; a < S; a++) for (let b = 0; b < S; b++) {
      const d = Math.hypot(x[a] - x[b], y[a] - y[b]);
      if (a === b || d > 400) continue;
      const sec = Math.max(60, Math.round(walkSeconds(d)));
      near[a].push([b, sec]); if (b < base) near[b].push([a, sec]);
    }
    walkIndex = new Int32Array(S + 1); near.forEach((l, s) => { walkIndex[s + 1] = walkIndex[s] + l.length; });
    walkStop = Uint16Array.from(near.flat(), (e) => e[0]); walkSec = Uint16Array.from(near.flat(), (e) => e[1]);
  }

  return {
    tt: { stops: S, patterns: P, patStart, patStop, patLine: Int32Array.from(raws, (p) => p.line), tripStart, tripTime, tripProfile, profStart, arrive, depart, atIndex, atPattern, atPos, walkIndex, walkStop, walkSec, closed },
    x: Float32Array.from(x), y: Float32Array.from(y), name,
    lineLabel: (l) => (l < net.lines.length ? net.lines[l] : { code: added[l - net.lines.length].name, name: '', color: added[l - net.lines.length].color, kind: 'baru' }),
  };
}
