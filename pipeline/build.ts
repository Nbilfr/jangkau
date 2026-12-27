/** Mengolah enam berkas GTFS Jabodetabek menjadi satu berkas jaringan. Hasilnya deterministik: masukan sama, hash sama. */
import { createHash } from 'node:crypto';
import { gzipSync } from 'fflate';
import { mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { DETOUR, encode, MAX_WALK_METRES, project, SHAPE_UNIT, walkSeconds, WALK_SPEED, type Day, type Line, type Pattern, type Shape } from '../src/engine/network.ts';
import { openFeed, seconds, servicesOn, type Feed } from './gtfs.ts';

const DATES: Record<Day, string> = { kerja: '20261228', minggu: '20261227' };
/** Titik tengah antara Rangkasbitung dan Cikarang, supaya bentuk jalur muat di Int16. */
const ORIGIN = { lat0: -6.3, lon0: 106.71 };
/** Jalan kaki antar kendaraan paling jauh 400 meter garis lurus. */
const TRANSFER_METRES = 400;
const MIN_TRANSFER_SEC = 60;
/** Bagian jalur yang berjarak kurang dari ini dari garis yang sudah ada tidak digambar lagi. */
const SAME_ROAD_METRES = 120;

type Row = Record<string, string>;
interface Source { file: string; id: string; line(r: Row): Pick<Line, 'code' | 'name' | 'kind'> }
const rail = (id: string, file: string, code: string, name: (r: Row) => string): Source => ({ file, id, line: (r) => ({ code, name: name(r), kind: 'rel' }) });
const FEEDS: Source[] = [
  rail('mrt', 'mrt-jakarta.zip', 'MRT', () => 'Utara-Selatan'),
  rail('krl', 'krl-jabodetabek.zip', 'KRL', (r) => r.route_long_name.replace(/^Commuter Line /, '')),
  rail('lrtb', 'lrt-jabodebek.zip', 'LRT', (r) => r.route_short_name.replace(/^Lini /, 'Jabodebek ')),
  rail('lrtj', 'lrt-jakarta.zip', 'LRT', () => 'Jakarta'),
  rail('ka', 'ka-bandara.zip', 'KA', () => 'Bandara Soekarno-Hatta'),
  { file: 'transjakarta.zip', id: 'tj', line: (r) => ({ code: r.route_short_name.replace(/^JAK\./, 'JAK '), name: r.route_long_name, kind: r.route_desc === 'BRT' ? 'brt' : r.route_desc === 'Mikrotrans' ? 'mikro' : 'bus' }) },
];

const report: Record<string, number> = {};
const note = (what: string, n = 1) => { report[what] = (report[what] ?? 0) + n; };
const tidy = (s: string) => s.replace(/\s+/g, ' ').trim();

interface Trip { start: number; arrive: number[]; depart: number[] }
interface RawStop {
  key: string; name: string; x: number; y: number;
  /** Stasiun kereta digabung menurut nama; halte BRT menurut halte induknya. Halte bus biasa kosong. */
  station: { kind: 'rel' } | { kind: 'brt'; key: string; name: string } | null;
  /** Peron berbeda di stasiun yang sama, dengan waktu pindah yang tertulis di transfers.txt. */
  platform: { station: string; change: number } | null;
}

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

/** Jarak titik ke garis patah, berhenti begitu lebih dekat dari `enough`. */
function distanceTo(line: [number, number][], [x, y]: [number, number], enough: number): number {
  let best = Infinity;
  for (let i = 1; i < line.length && best > enough; i++) {
    const [ax, ay] = line[i - 1], dx = line[i][0] - ax, dy = line[i][1] - ay, l2 = dx * dx + dy * dy, t = l2 ? Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / l2)) : 0;
    best = Math.min(best, Math.hypot(x - ax - t * dx, y - ay - t * dy));
  }
  return best;
}

/** Bagian-bagian `line` yang belum dilewati garis mana pun di `kept`. */
function uncovered(line: [number, number][], kept: [number, number][][]): [number, number][][] {
  if (!kept.length) return [line];
  const dense: [number, number][] = [line[0]];
  for (let i = 1; i < line.length; i++) {
    const [ax, ay] = line[i - 1], [bx, by] = line[i], n = Math.max(1, Math.ceil(Math.hypot(bx - ax, by - ay) / 60));
    for (let k = 1; k <= n; k++) dense.push([ax + ((bx - ax) * k) / n, ay + ((by - ay) * k) / n]);
  }
  const fresh = dense.map((p) => kept.every((k) => distanceTo(k, p, SAME_ROAD_METRES) > SAME_ROAD_METRES));
  const out: [number, number][][] = [];
  for (let i = 0; i < dense.length; i++) {
    if (!fresh[i]) continue;
    let j = i; while (j + 1 < dense.length && fresh[j + 1]) j++;
    // Satu titik sebelum dan sesudahnya ikut, supaya cabang menempel ke garis utama.
    if (j - i >= 5) out.push(dense.slice(Math.max(0, i - 2), j + 3));
    i = j;
  }
  return out;
}

function load({ file, id: source, line: describe }: Source) {
  const feed: Feed = openFeed(`data/gtfs/${file}`);
  const stopRow = new Map(feed.table('stops').map((s) => [s.stop_id, s]));
  const tripRow = new Map(feed.table('trips').map((t) => [t.trip_id, t]));
  // Stasiun yang belum melayani penumpang tetap dilewati kereta, tapi tidak bisa dipakai naik atau turun.
  const times = Map.groupBy(feed.table('stop_times').filter((s) => { const shut = s.pickup_type === '1' && s.drop_off_type === '1'; if (shut) note('pemberhentian tanpa naik-turun dilewati'); return !shut; }), (s) => s.trip_id);
  const windows = Map.groupBy(feed.table('frequencies'), (f) => f.trip_id);
  const change = new Map(feed.table('transfers').filter((t) => t.from_stop_id === t.to_stop_id && t.transfer_type === '2').map((t) => [t.from_stop_id, +t.min_transfer_time]));
  const active = { kerja: servicesOn(feed, DATES.kerja), minggu: servicesOn(feed, DATES.minggu) };
  const lineOf = new Map<string, number>();

  for (const r of feed.table('routes')) {
    const { code, name, kind } = describe(r);
    lineOf.set(r.route_id, lines.length);
    lines.push({ key: `${source}:${r.route_id}`, code: tidy(code), name: tidy(name), kind, headway: 0, color: `#${r.route_color.toLowerCase()}` });
  }

  const stopId = (id: string, line: Line): number => {
    // Jalur berwarna sama berbagi peron, misalnya KRL Bogor dan Nambo.
    const wait = change.get(id), key = `${source}:${id}${wait ? `.${line.color.slice(1)}` : ''}`, known = stopIndex.get(key);
    const s = stopRow.get(id);
    if (!s) throw new Error(`${file}: halte ${id} tidak ada di stops.txt`);
    const parent = source === 'tj' ? stopRow.get(s.parent_station) : undefined;
    const station: RawStop['station'] = source !== 'tj' ? { kind: 'rel' } : line.kind === 'brt' && parent ? { kind: 'brt', key: `tj:${parent.stop_id}`, name: tidy(parent.stop_name) } : null;
    if (known !== undefined) { stops[known].station ??= station; return known; }
    const [x, y] = project(ORIGIN, +s.stop_lat, +s.stop_lon);
    stopIndex.set(key, stops.length);
    stops.push({ key, name: tidy(s.stop_name), x, y, station, platform: wait ? { station: `${source}:${id}`, change: wait } : null });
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
      const ids = rows.map((r) => stopId(r.stop_id, lines[line])), key = `${line}|${ids.join()}`;
      let p = byPattern.get(key);
      if (!p) byPattern.set(key, (p = { line, stops: ids, trips: [] }));
      const w = windows.get(id);
      if (!w) p.trips.push({ start: zero, arrive, depart });
      else for (const f of w) {
        // Layanan 24 jam diteruskan lewat tengah malam, supaya perjalanan pukul 23.00 tidak kehabisan bus.
        const from = seconds(f.start_time), to = from === 0 && f.end_time === '23:59:59' ? 26 * 3600 : seconds(f.end_time);
        for (let t = from; t < to; t += +f.headway_secs) p.trips.push({ start: t, arrive, depart });
      }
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

  const points = Map.groupBy(feed.table('shapes'), (s) => s.shape_id), byLine = new Map<number, Map<string, [number, number][]>>();
  for (const t of tripRow.values()) {
    const line = lineOf.get(t.route_id);
    if (line === undefined || !(active.kerja.has(t.service_id) || active.minggu.has(t.service_id))) continue;
    const group = byLine.get(line) ?? new Map<string, [number, number][]>(); byLine.set(line, group);
    if (group.has(t.shape_id)) continue;
    const raw = points.get(t.shape_id)?.sort((a, b) => +a.shape_pt_sequence - +b.shape_pt_sequence);
    if (!raw) { note('bentuk jalur tidak ada'); continue; }
    note('titik bentuk mentah', raw.length);
    group.set(t.shape_id, simplify(raw.map((r) => project(ORIGIN, +r.shape_pt_lat, +r.shape_pt_lon)), 4));
  }
  const length = (p: [number, number][]) => p.reduce((n, [x, y], i) => (i ? n + Math.hypot(x - p[i - 1][0], y - p[i - 1][1]) : 0), 0);
  for (const [line, group] of byLine) {
    // Variasi terpanjang digambar utuh, sisanya hanya cabang yang belum tergambar.
    const kept: [number, number][][] = [], ordered = [...group].map(([id, p]) => ({ id, p, n: length(p) })).sort((a, b) => b.n - a.n || (a.id < b.id ? -1 : 1));
    for (const { p } of ordered) kept.push(...uncovered(p, kept));
    for (const k of kept) {
      const thin = simplify(k, lines[line].kind === 'rel' ? 4 : lines[line].kind === 'brt' ? 6 : 12), flat = thin.flat().map((v) => Math.round(v / SHAPE_UNIT));
      if (flat.some((v) => Math.abs(v) > 32767)) throw new Error(`${lines[line].key}: bentuk jalur di luar jangkauan Int16`);
      note('titik bentuk disimpan', thin.length); shapes.push({ line, points: Int16Array.from(flat) });
    }
  }
}

/** Jumlah keberangkatan pukul 07.00-09.00 di ruas tersibuk, dijadikan selang rata-rata. */
function peakHeadways() {
  const count = lines.map(() => new Map<string, number>());
  for (const p of patterns) {
    if (p.day !== 'kerja') continue;
    const n = p.stops.length, hops = new Map<string, number>();
    for (let i = 0; i < n - 1; i++) {
      let trips = 0;
      p.start.forEach((t, k) => { const at = t + p.depart[p.profile[k] * n + i]; if (at >= 7 * 3600 && at < 9 * 3600) trips++; });
      const hop = `${p.stops[i]}>${p.stops[i + 1]}`; hops.set(hop, Math.max(hops.get(hop) ?? 0, trips));
    }
    for (const [hop, trips] of hops) count[p.line].set(hop, (count[p.line].get(hop) ?? 0) + trips);
  }
  lines.forEach((l, i) => { const most = Math.max(0, ...count[i].values()); l.headway = most ? Math.round(7200 / most) : 0; });
}

function stations(): { station: Int16Array; names: string[]; keys: string[] } {
  const station = new Int16Array(stops.length).fill(-1), names: string[] = [], keys: string[] = [], brt = new Map<string, number>();
  stops.forEach((s, i) => {
    if (!s.station || station[i] >= 0) return;
    if (s.station.kind === 'brt') {
      const { key, name } = s.station; let id = brt.get(key);
      if (id === undefined) { id = names.push(name) - 1; keys.push(key); brt.set(key, id); }
      station[i] = id; return;
    }
    const id = names.push(s.name) - 1;
    keys.push(s.platform?.station ?? s.key);
    // Operator berbeda memakai kode berbeda untuk stasiun yang sama, misalnya Manggarai.
    stops.forEach((o, j) => { if (o.station?.kind === 'rel' && station[j] < 0 && o.name === s.name && Math.hypot(o.x - s.x, o.y - s.y) < 600) station[j] = id; });
  });
  return { station, names, keys };
}

function transfers(station: Int16Array) {
  const index = new Int32Array(stops.length + 1), to: number[] = [], sec: number[] = [];
  stops.forEach((a, i) => {
    stops.forEach((b, j) => {
      const d = Math.hypot(a.x - b.x, a.y - b.y);
      // Peron di satu stasiun selalu tersambung, walaupun titiknya di peta berjauhan.
      if (i === j || (d > TRANSFER_METRES && (station[i] < 0 || station[i] !== station[j]))) return;
      const least = a.platform && a.platform.station === b.platform?.station ? a.platform.change : MIN_TRANSFER_SEC;
      to.push(j); sec.push(Math.max(least, Math.round(walkSeconds(d))));
    });
    index[i + 1] = to.length;
  });
  return { index, stop: Uint16Array.from(to), sec: Uint16Array.from(sec) };
}

if (import.meta.main) {
  FEEDS.forEach(load);
  peakHeadways();
  const { station, names, keys } = stations(), walk = transfers(station);
  const bytes = encode({
    ...ORIGIN, stopKey: stops.map((s) => s.key), stopName: stops.map((s) => s.name), station, stationName: names, stationKey: keys,
    x: Float32Array.from(stops, (s) => s.x), y: Float32Array.from(stops, (s) => s.y),
    lines, patterns, shapes, walkIndex: walk.index, walkStop: walk.stop, walkSec: walk.sec,
  });
  const hash = createHash('sha256').update(bytes).digest('hex').slice(0, 12);
  mkdirSync('public/jaringan', { recursive: true });
  for (const f of readdirSync('public/jaringan')) rmSync(`public/jaringan/${f}`);
  // fflate, bukan zlib bawaan Node: hasilnya sama persis di semua versi dan sistem operasi.
  const packed = gzipSync(bytes, { level: 9, mtime: 0 });
  writeFileSync(`public/jaringan/${hash}.jngk`, packed);
  writeFileSync('src/engine/manifest.json', `${JSON.stringify({ hash, tanggal: DATES, jalur: lines.map((l) => l.key), stasiun: keys }, null, 1)}\n`);
  console.log({ hash, kB: Math.round(bytes.length / 1024), 'kB terkompres': Math.round(packed.length / 1024), halte: stops.length, stasiun: names.length, jalur: lines.length, pola: patterns.length, 'jalan kaki': walk.stop.length, 'meter jalan kaki': Math.round(MAX_WALK_METRES), kmPerJam: WALK_SPEED * 3.6, DETOUR, ...report });
}
