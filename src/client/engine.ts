import manifest from '../engine/manifest.json';
import { decode, type Day, type Network } from '../engine/network.ts';
import type { Journey } from '../engine/reach.ts';
import type { State } from '../engine/scenario.ts';
import type { Answer, Ask } from './worker.ts';

type Body = Ask extends infer A ? (A extends { id: number } ? Omit<A, 'id'> : never) : never;
export interface Fields { base: Float32Array; now: Float32Array | null }

class Remote {
  private readonly worker = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' });
  private readonly waiting = new Map<number, { resolve: (a: any) => void; reject: (e: Error) => void }>();
  private last = 0;
  constructor(buffer: ArrayBuffer) {
    this.worker.onmessage = ({ data }: MessageEvent<Answer>) => { const w = this.waiting.get(data.id); this.waiting.delete(data.id); if (data.type === 'gagal') w?.reject(new Error(data.message)); else w?.resolve(data); };
    this.worker.onerror = (e) => { for (const w of this.waiting.values()) w.reject(new Error(e.message || 'Mesin hitung berhenti')); this.waiting.clear(); };
    const copy = buffer.slice(0);
    this.worker.postMessage({ type: 'siap', buffer: copy, hash: manifest.hash } satisfies Ask, [copy]);
  }
  tell(m: Ask) { this.worker.postMessage(m); }
  ask<T extends Answer['type']>(m: Body & { type: T }): Promise<Extract<Answer, { type: T }>> {
    const id = ++this.last;
    return new Promise((resolve, reject) => { this.waiting.set(id, { resolve, reject }); this.worker.postMessage({ ...m, id }); });
  }
}

export interface City { points: Float32Array; base: Float32Array; now: Float32Array }

export class Engine {
  readonly net: Network;
  private readonly main: Remote;
  private readonly buffer: ArrayBuffer;
  private pool: Remote[] = [];
  private state: { state: State; day: Day } | null = null;
  private baseCity = new Map<string, Float32Array>();
  private version = 0;

  private constructor(buffer: ArrayBuffer) { this.buffer = buffer; this.net = decode(buffer, manifest.hash); this.main = new Remote(buffer); }

  static async load(): Promise<Engine> {
    const r = await fetch(`/jaringan/${manifest.hash}.jngk`);
    // Ekstensi .bin dicegat pengelola unduhan seperti IDM dan dibalas 204, karena itu berkasnya berakhiran .jngk.
    if (r.status !== 200) throw new Error('Data jaringan tidak bisa diambil.');
    return new Engine(await new Response(r.body!.pipeThrough(new DecompressionStream('gzip'))).arrayBuffer());
  }

  setScenario(state: State, day: Day) { this.version++; this.state = { state, day }; for (const w of [this.main, ...this.pool]) w.tell({ type: 'skenario', state, day }); }
  field(x: number, y: number, hour: number, n: number): Promise<Fields> { return this.main.ask({ type: 'bidang', x, y, hour, n }); }
  journey(from: [number, number], to: [number, number], hour: number): Promise<{ base: Journey | null; now: Journey | null }> { return this.main.ask({ type: 'rute', from, to, hour }); }

  /** Titik awal contoh: setiap satu kilometer yang punya halte dalam jarak jalan kaki. */
  private origins(): Float32Array {
    const seen = new Set<string>(), out: number[] = [];
    for (let i = 0; i < this.net.x.length; i++) {
      const cx = Math.floor(this.net.x[i] / 1000), cy = Math.floor(this.net.y[i] / 1000), key = `${cx},${cy}`;
      if (!seen.has(key)) { seen.add(key); out.push(cx * 1000 + 500, cy * 1000 + 500); }
    }
    return Float32Array.from(out);
  }

  /** Menghitung seluruh kota di beberapa pekerja. Mengembalikan null bila skenario berubah di tengah jalan. */
  async city(hour: number, limit: number, progress: (part: number) => void): Promise<City | null> {
    const version = this.version, { state, day } = this.state!, points = this.origins(), count = points.length / 2, step = 24;
    const size = Math.max(1, Math.min(4, (navigator.hardwareConcurrency || 2) - 1));
    while (this.pool.length < size) { const w = new Remote(this.buffer); w.tell({ type: 'skenario', state, day }); this.pool.push(w); }
    const key = `${day}|${hour}|${limit}`, known = this.baseCity.get(key), base = known ?? new Float32Array(count), now = new Float32Array(count);
    const jobs: { which: 'asli' | 'skenario'; at: number }[] = [];
    for (const which of known ? ['skenario' as const] : ['asli' as const, 'skenario' as const]) for (let at = 0; at < count; at += step) jobs.push({ which, at });
    let done = 0; const total = jobs.length;
    await Promise.all(this.pool.map(async (w) => {
      for (let j = jobs.shift(); j && version === this.version; j = jobs.shift()) {
        const { areas } = await w.ask({ type: 'kota', points: points.slice(j.at * 2, (j.at + step) * 2), hour, limit, which: j.which });
        (j.which === 'asli' ? base : now).set(areas, j.at); progress(++done / total);
      }
    }));
    if (version !== this.version) return null;
    this.baseCity.set(key, base);
    return { points, base, now };
  }
}
