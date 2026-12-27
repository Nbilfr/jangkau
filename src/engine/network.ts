/** Format jaringan hasil olahan GTFS: satu berkas biner yang dibaca langsung sebagai typed array, tanpa parsing. */

/** brt: koridor Transjakarta. mikro: Mikrotrans. bus: layanan bus lainnya. */
export type Kind = 'rel' | 'brt' | 'bus' | 'mikro';
export type Day = 'kerja' | 'minggu';

export interface Line {
  key: string;
  code: string;
  name: string;
  kind: Kind;
  color: string;
  /** Selang rata-rata pukul 07.00-09.00 hari kerja di ruas tersibuk, gabungan semua variasi rute, dalam detik. Nol bila tidak beroperasi. */
  headway: number;
}

/** Urutan halte yang sama persis. Setiap perjalanan adalah waktu mulai ditambah satu profil waktu relatif. */
export interface Pattern {
  line: number;
  day: Day;
  stops: Uint16Array;
  /** profil x halte, detik sejak perjalanan mulai */
  arrive: Uint16Array;
  depart: Uint16Array;
  /** terurut naik; tidak ada perjalanan yang menyalip dalam satu pola */
  start: Int32Array;
  profile: Uint16Array;
}

export interface Shape { line: number; points: Int16Array }

export interface Network {
  hash: string;
  lat0: number;
  lon0: number;
  stopKey: string[];
  stopName: string[];
  /** indeks stasiun kereta atau halte BRT, atau -1 untuk halte bus biasa */
  station: Int16Array;
  stationName: string[];
  /** kunci halte pertama di stasiun itu: tetap sama walaupun data diolah ulang */
  stationKey: string[];
  /** meter dari titik (lat0, lon0) */
  x: Float32Array;
  y: Float32Array;
  lines: Line[];
  patterns: Pattern[];
  shapes: Shape[];
  /** jalan kaki antar halte, bentuk CSR */
  walkIndex: Int32Array;
  walkStop: Uint16Array;
  walkSec: Uint16Array;
}

/** Titik bentuk jalur disimpan sebagai Int16 dengan satuan dua meter. */
export const SHAPE_UNIT = 2;
/** 4,5 km/jam, dan jarak jalan kaki nyata sekitar 1,3 kali garis lurus. */
export const WALK_SPEED = 1.25;
export const DETOUR = 1.3;
export const walkSeconds = (metres: number) => (metres * DETOUR) / WALK_SPEED;
export const MAX_WALK_SEC = 900;
export const MAX_WALK_METRES = (MAX_WALK_SEC * WALK_SPEED) / DETOUR;

const M_PER_LAT = 110_574;
const M_PER_LON = 111_320;
/** Kunci halte, atau kunci stasiun yang diwakili halte pertamanya. */
export function stopIndex(net: Pick<Network, 'stopKey' | 'station' | 'stationKey'>): Map<string, number> {
  const at = new Map<string, number>();
  net.station.forEach((s, i) => { if (s >= 0 && !at.has(net.stationKey[s])) at.set(net.stationKey[s], i); });
  net.stopKey.forEach((k, i) => at.set(k, i));
  return at;
}

/** Halte Transjakarta memakai awalan tj:, sisanya stasiun kereta. */
export const isBrt = (stationKey: string) => stationKey.startsWith('tj:');

export const project = (net: { lat0: number; lon0: number }, lat: number, lon: number): [number, number] =>
  [(lon - net.lon0) * M_PER_LON * Math.cos((net.lat0 * Math.PI) / 180), (lat - net.lat0) * M_PER_LAT];
export const unproject = (net: { lat0: number; lon0: number }, x: number, y: number): [number, number] =>
  [net.lat0 + y / M_PER_LAT, net.lon0 + x / (M_PER_LON * Math.cos((net.lat0 * Math.PI) / 180))];

const MAGIC = 0x4b474e4a; // "JNGK"
const VERSION = 1;
const ARRAYS = { u16: Uint16Array, i16: Int16Array, i32: Int32Array, f32: Float32Array } as const;
type Ref = [type: keyof typeof ARRAYS, offset: number, length: number];

/** Semua larik dijajarkan 4 bait supaya bisa dibuka sebagai view tanpa menyalin. */
export function encode(net: Omit<Network, 'hash'>): Uint8Array {
  const chunks: Uint8Array[] = [];
  let size = 0;
  const put = (type: keyof typeof ARRAYS, a: Uint16Array | Int16Array | Int32Array | Float32Array): Ref => {
    const ref: Ref = [type, size, a.length];
    const padded = new Uint8Array(Math.ceil(a.byteLength / 4) * 4);
    padded.set(new Uint8Array(a.buffer, a.byteOffset, a.byteLength));
    chunks.push(padded);
    size += padded.length;
    return ref;
  };
  const head = new TextEncoder().encode(JSON.stringify({
    lat0: net.lat0, lon0: net.lon0, stopKey: net.stopKey, stopName: net.stopName, stationName: net.stationName, stationKey: net.stationKey, lines: net.lines,
    station: put('i16', net.station), x: put('f32', net.x), y: put('f32', net.y),
    walkIndex: put('i32', net.walkIndex), walkStop: put('u16', net.walkStop), walkSec: put('u16', net.walkSec),
    patterns: net.patterns.map((p) => ({ line: p.line, day: p.day, stops: put('u16', p.stops), arrive: put('u16', p.arrive), depart: put('u16', p.depart), start: put('i32', p.start), profile: put('u16', p.profile) })),
    shapes: net.shapes.map((s) => ({ line: s.line, points: put('i16', s.points) })),
  }));
  const headSize = Math.ceil(head.length / 4) * 4;
  const out = new Uint8Array(12 + headSize + size).fill(32, 12, 12 + headSize);
  new Uint32Array(out.buffer, 0, 3).set([MAGIC, VERSION, headSize]);
  out.set(head, 12);
  let at = 12 + headSize;
  for (const c of chunks) { out.set(c, at); at += c.length; }
  return out;
}

export function decode(buffer: ArrayBuffer, hash: string): Network {
  if (buffer.byteLength < 12) throw new Error('Berkas jaringan terpotong');
  const [magic, version, headSize] = new Uint32Array(buffer, 0, 3);
  if (magic !== MAGIC) throw new Error('Bukan berkas jaringan Jangkau');
  if (version !== VERSION) throw new Error(`Versi berkas jaringan ${version} tidak dikenal`);
  const head = JSON.parse(new TextDecoder().decode(new Uint8Array(buffer, 12, headSize)));
  const base = 12 + headSize;
  const get = ([type, offset, length]: Ref): any => new ARRAYS[type](buffer, base + offset, length);
  return {
    ...head, hash,
    station: get(head.station), x: get(head.x), y: get(head.y),
    walkIndex: get(head.walkIndex), walkStop: get(head.walkStop), walkSec: get(head.walkSec),
    patterns: head.patterns.map((p: any) => ({ line: p.line, day: p.day, stops: get(p.stops), arrive: get(p.arrive), depart: get(p.depart), start: get(p.start), profile: get(p.profile) })),
    shapes: head.shapes.map((s: any) => ({ line: s.line, points: get(s.points) })),
  };
}
