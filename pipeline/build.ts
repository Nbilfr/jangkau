/** Mengolah tiga berkas GTFS Prasarana menjadi satu berkas jaringan. Hasilnya deterministik: masukan sama, hash sama. */
import { createHash } from 'node:crypto';
import { mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { DETOUR, encode, MAX_WALK_METRES, project, SHAPE_UNIT, walkSeconds, WALK_SPEED, type Day, type Kind, type Line, type Pattern, type Shape } from '../src/engine/network.ts';
import { openFeed, seconds, servicesOn, type Feed } from './gtfs.ts';

const DATES: Record<Day, string> = { kerja: '20261228', minggu: '20261227' };
const ORIGIN = { lat0: 3.09, lon0: 101.65 };
/** Jalan kaki antar kendaraan paling jauh 400 meter garis lurus. */
const TRANSFER_METRES = 400;
const MIN_TRANSFER_SEC = 60;
const FEEDS: { file: string; kind: Kind }[] = [
  { file: 'rapid-rail-kl.zip', kind: 'rel' },
  { file: 'rapid-bus-kl.zip', kind: 'bus' },
  { file: 'rapid-bus-mrtfeeder.zip', kind: 'pengumpan' },
];
/** BRT Sunway ada di berkas rel dan berkas bus. Dipakai yang dari berkas rel supaya tidak terhitung dua kali. */
const DUPLICATES = new Set(['bus:B1000']);

const report: Record<string, number> = {};
const note = (what: string, n = 1) => { report[what] = (report[what] ?? 0) + n; };

const KEEP_UPPER = new Set(['KL', 'USJ', 'KLCC', 'MRT', 'LRT', 'BRT', 'UOB', 'PWTC', 'SS', 'UIA', 'UKM', 'UPM', 'KTM', 'PPR', 'TTDI', 'IOI', 'JKR', 'SMK', 'SK', 'II', 'III', 'IV', 'BK', 'SA', 'TRX', 'UITM', 'CGC', 'PJ', 'KWSP', 'HUKM', 'LDP', 'AEON', 'TNB']);
const title = (s: string) => s.replace(/\s+/g, ' ').trim().toUpperCase().replace(/[A-Z][A-Z']*/g, (w) => (KEEP_UPPER.has(w) ? w : w[0] + w.slice(1).toLowerCase()));

interface Trip { start: number; arrive: number[]; depart: number[] }
interface RawStop { key: string; name: string; x: number; y: number; rail: boolean }

const stops: RawStop[] = [], stopIndex = new Map<string, number>();
const lines: Line[] = [], patterns: Pattern[] = [], shapes: Shape[] = [];

function simplify(pts: [number, number][], tolerance: number): [number, number][] {
  const keep = new Uint8Array(pts.length); keep[0] = keep[pts.length - 1] = 1;
  const stack = [[0, pts.length - 1]];
  while (stack.length) {
    const [a, b] = stack.pop()!;
    const [ax, ay] = pts[a], dx = pts[b][0] - ax, dy = pts[b][1] - ay, l2 = dx * dx + dy * dy;
    let far = 0, at = -1;
    for (let i = a + 1; i < b; i++) {
      const px = pts[i][0] - ax, py = pts[i][1] - ay, t = l2 ? Math.max(0, Math.min(1, (px * dx + py * dy) / l2)) : 0;
      const d = Math.hypot(px - t * dx, py - t * dy);
      if (d > far) { far = d; at = i; }
    }
    if (far > tolerance) { keep[at] = 1; stack.push([a, at], [at, b]); }
  }
  return pts.filter((_, i) => keep[i]);
}

/** RAPTOR mengandaikan tidak ada perjalanan yang menyalip. Pola yang melanggar dipecah menjadi beberapa pola. */
export function splitOvertaking(trips: Trip[]): Trip[][] {
  const groups: Trip[][] = [];
  const time = (t: Trip, i: number) => [t.start + t.arrive[i], t.start + t.depart[i]];
  for (const t of [...trips].sort((a, b) => a.start - b.start || a.arrive.at(-1)! - b.arrive.at(-1)!)) {
    const fits = groups.find((g) => t.arrive.every((_, i) => { const a = time(g.at(-1)!, i), b = time(t, i); return a[0] <= b[0] && a[1] <= b[1]; }));
    if (fits) fits.push(t); else groups.push([t]);
  }
  return groups;
}

function load({ file, kind }: (typeof FEEDS)[number]) {
  const feed: Feed = openFeed(`data/gtfs/${file}`);
  const stopRow = new Map(feed.table('stops').map((s) => [s.stop_id, s]));
  const tripRow = new Map(feed.table('trips').map((t) => [t.trip_id, t]));
  const times = Map.groupBy(feed.table('stop_times'), (s) => s.trip_id);
  const windows = Map.groupBy(feed.table('frequencies'), (f) => f.trip_id);
  const active = { kerja: servicesOn(feed, DATES.kerja), minggu: servicesOn(feed, DATES.minggu) };
  const lineOf = new Map<string, number>();

  for (const r of feed.table('routes')) {
    if (DUPLICATES.has(`${kind}:${r.route_id}`)) { note('jalur ganda dibuang'); continue; }
    const code = r.route_short_name || r.route_long_name;
    lineOf.set(r.route_id, lines.length);
    lines.push({
      key: `${kind}:${r.route_id}`, code, kind, headway: 0,
      name: kind === 'rel' ? r.route_long_name.replace(/ Line$/, '') : r.route_short_name ? title(r.route_long_name) : '',
      color: kind === 'rel' ? `#${r.route_color.toLowerCase()}` : kind === 'bus' ? '#2b5f8a' : '#2f7a55',
    });
  }

  const stopId = (id: string): number => {
    const key = `${kind}:${id}`, known = stopIndex.get(key);
    if (known !== undefined) return known;
    const s = stopRow.get(id);
    if (!s) throw new Error(`${file}: halte ${id} tidak ada di stops.txt`);
    const [x, y] = project(ORIGIN, +s.stop_lat, +s.stop_lon);
    stopIndex.set(key, stops.length);
    stops.push({ key, name: kind === 'rel' ? title(s.stop_name.replace(/\s+-\s+.*$/, '').replace(/\b(USJ|SS)(\d)/, '$1 $2')) : title(s.stop_name.replace(/^[A-Z]{2,3}\d{2,5}\s+/, '')), x, y, rail: kind === 'rel' });
    return stops.length - 1;
  };

  for (const day of ['kerja', 'minggu'] as const) {
    const byPattern = new Map<string, { line: number; stops: number[]; trips: Trip[] }>();
    for (const [id, trip] of tripRow) {
      if (!active[day].has(trip.service_id)) continue;
      const line = lineOf.get(trip.route_id);
      if (line === undefined) continue;
      const rows = times.get(id)?.sort((a, b) => +a.stop_sequence - +b.stop_sequence);
      if (!rows || rows.length < 2) { note('perjalanan tanpa jadwal halte'); continue; }
      const zero = seconds(rows[0].departure_time);
      // Tiba di halte pertama disamakan dengan berangkat, supaya semua waktu relatif tidak negatif.
      const arrive = rows.map((r, i) => (i ? seconds(r.arrival_time) - zero : 0)), depart = rows.map((r) => seconds(r.departure_time) - zero);
      for (let i = 1; i < rows.length; i++) if (arrive[i] < depart[i - 1] || depart[i] < arrive[i]) throw new Error(`${file}: jadwal ${id} berjalan mundur`);
      const ids = rows.map((r) => stopId(r.stop_id)), key = `${line}|${ids.join()}`;
      let p = byPattern.get(key);
      if (!p) byPattern.set(key, (p = { line, stops: ids, trips: [] }));
      const w = windows.get(id);
      if (!w) p.trips.push({ start: zero, arrive, depart });
      else for (const f of w) for (let t = seconds(f.start_time); t < seconds(f.end_time); t += +f.headway_secs) p.trips.push({ start: t, arrive, depart });
    }
    for (const p of byPattern.values()) {
      const groups = splitOvertaking(p.trips);
      if (groups.length > 1) note('pola dipecah karena ada yang menyalip');
      for (const g of groups) {
        const profiles = new Map<string, number>(), arrive: number[] = [], depart: number[] = [];
        const profile = g.map((t) => {
          const key = `${t.arrive}|${t.depart}`;
          if (!profiles.has(key)) { profiles.set(key, profiles.size); arrive.push(...t.arrive); depart.push(...t.depart); }
          return profiles.get(key)!;
        });
        if (Math.max(...depart) > 0xffff) throw new Error('Perjalanan lebih dari 18 jam');
        patterns.push({ line: p.line, day, stops: Uint16Array.from(p.stops), arrive: Uint16Array.from(arrive), depart: Uint16Array.from(depart), start: Int32Array.from(g, (t) => t.start), profile: Uint16Array.from(profile) });
        note(`perjalanan ${day}`, g.length);
      }
    }
  }

  const points = Map.groupBy(feed.table('shapes'), (s) => s.shape_id);
  const used = new Map([...tripRow.values()].filter((t) => lineOf.has(t.route_id) && (active.kerja.has(t.service_id) || active.minggu.has(t.service_id))).map((t) => [t.shape_id, t.route_id]));
  for (const [shape, route] of used) {
    const raw = points.get(shape)?.sort((a, b) => +a.shape_pt_sequence - +b.shape_pt_sequence);
    if (!raw) { note('bentuk jalur tidak ada'); continue; }
    const thin = simplify(raw.map((r) => project(ORIGIN, +r.shape_pt_lat, +r.shape_pt_lon)), kind === 'rel' ? 4 : 12);
    note('titik bentuk mentah', raw.length); note('titik bentuk disimpan', thin.length);
    shapes.push({ line: lineOf.get(route)!, points: Int16Array.from(thin.flat(), (v) => Math.round(v / SHAPE_UNIT)) });
  }
}

/** Selang terpendek yang umum pukul 07.00-09.00: median jarak antar perjalanan pada pola tersibuk. */
function peakHeadway(line: number): number {
  let best = 0, most = 0;
  for (const p of patterns) {
    if (p.line !== line || p.day !== 'kerja') continue;
    const peak = [...p.start].filter((t) => t >= 7 * 3600 && t < 9 * 3600);
    if (peak.length > most) { most = peak.length; const gaps = peak.slice(1).map((t, i) => t - peak[i]).sort((a, b) => a - b); best = gaps.length ? gaps[gaps.length >> 1] : 7200; }
  }
  return best;
}

function stations(): { station: Int16Array; names: string[]; keys: string[] } {
  const station = new Int16Array(stops.length).fill(-1), names: string[] = [], keys: string[] = [];
  stops.forEach((s, i) => {
    if (!s.rail || station[i] >= 0) return;
    const id = names.push(s.name) - 1;
    keys.push(s.key);
    stops.forEach((o, j) => { if (o.rail && station[j] < 0 && o.name === s.name && Math.hypot(o.x - s.x, o.y - s.y) < 600) station[j] = id; });
  });
  return { station, names, keys };
}

function transfers() {
  const index = new Int32Array(stops.length + 1), to: number[] = [], sec: number[] = [];
  stops.forEach((a, i) => {
    stops.forEach((b, j) => {
      const d = Math.hypot(a.x - b.x, a.y - b.y);
      if (i !== j && d <= TRANSFER_METRES) { to.push(j); sec.push(Math.max(MIN_TRANSFER_SEC, Math.round(walkSeconds(d)))); }
    });
    index[i + 1] = to.length;
  });
  return { index, stop: Uint16Array.from(to), sec: Uint16Array.from(sec) };
}

if (import.meta.main) {
  FEEDS.forEach(load);
  lines.forEach((l, i) => { l.headway = peakHeadway(i); });
  const walk = transfers(), { station, names, keys } = stations();
  const bytes = encode({
    ...ORIGIN, stopKey: stops.map((s) => s.key), stopName: stops.map((s) => s.name), station, stationName: names, stationKey: keys,
    x: Float32Array.from(stops, (s) => s.x), y: Float32Array.from(stops, (s) => s.y),
    lines, patterns, shapes, walkIndex: walk.index, walkStop: walk.stop, walkSec: walk.sec,
  });
  const hash = createHash('sha256').update(bytes).digest('hex').slice(0, 12);
  mkdirSync('public/jaringan', { recursive: true });
  for (const f of readdirSync('public/jaringan')) rmSync(`public/jaringan/${f}`);
  writeFileSync(`public/jaringan/${hash}.jngk`, bytes);
  writeFileSync('src/engine/manifest.json', `${JSON.stringify({ hash, tanggal: DATES, jalur: lines.map((l) => l.key), stasiun: keys }, null, 1)}\n`);
  console.log({ hash, kB: Math.round(bytes.length / 1024), halte: stops.length, stasiun: names.length, jalur: lines.length, pola: patterns.length, 'jalan kaki': walk.stop.length, 'meter jalan kaki': Math.round(MAX_WALK_METRES), kmPerJam: WALK_SPEED * 3.6, DETOUR, ...report });
}
