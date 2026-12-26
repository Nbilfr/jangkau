/**
 * Dokumen skenario di sisi klien.
 * Tampilan = operasi yang sudah diakui server, lalu operasi sendiri yang masih dalam perjalanan.
 * Server yang menentukan urutan, jadi semua layar berakhir di keadaan yang sama.
 */
import { LIMITS, type Envelope, type Logged } from '../engine/limits.ts';
import { EMPTY, invert, reduce, type Op, type State } from '../engine/scenario.ts';

export type Mode = 'lokal' | 'ubah' | 'lihat';
export type Link = 'tersimpan' | 'menyimpan' | 'terputus';
export interface Transport { (path: string, init?: { body: unknown; key?: string }): Promise<{ status: number; body: any }> }

/** Operasi sesedikit mungkin yang menghasilkan keadaan ini. */
export function toOps(s: State): Op[] {
  return [
    ...(s.title ? [{ type: 'judul', title: s.title } as const] : []),
    ...[...s.closedLines].map((line) => ({ type: 'jalur', line, closed: true }) as const),
    ...[...s.closedStations].map((station) => ({ type: 'stasiun', station, closed: true }) as const),
    ...[...s.headways].map(([line, seconds]) => ({ type: 'selang', line, seconds }) as const),
    ...s.added.map((line) => ({ type: 'tambah', line }) as const),
  ];
}

export class Doc {
  id: string | null = null;
  mode: Mode = 'lokal';
  link: Link = 'tersimpan';
  problem: string | null = null;
  view: State = EMPTY;
  private key = '';
  private confirmed: State = EMPTY;
  private urut = 0;
  private pending: Envelope[] = [];
  private undos: Op[] = [];
  private busy: Promise<void> | null = null;
  private publishing: Promise<void> | null = null;
  /** Operasi yang dibuat selagi skenario sedang disimpan untuk pertama kali. */
  private meanwhile: Op[] | null = null;
  private readonly send: Transport;
  private readonly changed: () => void;

  constructor(send: Transport, changed: () => void) { this.send = send; this.changed = changed; }

  get canUndo() { return this.undos.length > 0 && this.mode !== 'lihat'; }
  get editKey() { return this.key; }
  get unsent() { return this.pending.length; }

  private refresh() { this.view = this.pending.reduce((s, e) => reduce(s, e.op), this.confirmed); this.changed(); }

  start(state: State) { this.confirmed = state; this.refresh(); }

  apply(op: Op, remember = true) {
    if (this.mode === 'lihat') return;
    const back = invert(this.view, op);
    if (remember && back) this.undos.push(back);
    this.meanwhile?.push(op);
    if (this.mode === 'lokal') this.confirmed = reduce(this.confirmed, op);
    else { this.pending.push({ id: crypto.randomUUID(), op }); this.link = 'menyimpan'; }
    this.refresh();
    if (this.mode === 'ubah') void this.sync();
  }

  undo() { const op = this.undos.pop(); if (op) this.apply(op, false); }

  async open(id: string, key: string) {
    const r = await this.send(`/skenario/${id}?sejak=0`);
    if (r.status !== 200) throw new Error(r.body?.pesan ?? 'Skenario tidak bisa dibuka.');
    this.id = id; this.busy = null; this.key = key; this.mode = key ? 'ubah' : 'lihat'; this.confirmed = EMPTY; this.urut = 0; this.pending = []; this.undos = [];
    this.accept(r.body.ops);
  }

  /** Menyimpan keadaan sekarang sebagai skenario baru. Riwayat lama tidak ikut, hanya hasilnya. */
  publish(): Promise<void> { this.publishing ??= this.save().finally(() => { this.publishing = null; this.meanwhile = null; }); return this.publishing; }

  private async save() {
    this.meanwhile = [];
    const ops = toOps(this.view).map((op) => ({ id: crypto.randomUUID(), op }));
    const r = await this.send('/skenario', { body: { ops, asal: this.id } });
    if (r.status !== 201) throw new Error(r.body?.pesan ?? 'Skenario tidak bisa disimpan.');
    this.id = r.body.id as string; this.busy = null; this.key = r.body.key as string; this.mode = 'ubah'; this.link = 'tersimpan';
    this.confirmed = EMPTY; this.urut = 0; this.pending = this.meanwhile.map((op) => ({ id: crypto.randomUUID(), op }));
    this.accept(r.body.ops);
    if (this.pending.length) { this.link = 'menyimpan'; void this.sync(); }
  }

  private accept(ops: Logged[]) {
    const mine = new Set<string>();
    for (const o of ops) {
      if (o.urut <= this.urut) continue;
      this.confirmed = reduce(this.confirmed, o.op); this.urut = o.urut; mine.add(o.id);
    }
    if (mine.size) this.pending = this.pending.filter((p) => !mine.has(p.id));
    this.refresh();
  }

  /** Mengirim yang tertunda dan mengambil perubahan orang lain. Hanya satu yang berjalan pada satu waktu. */
  sync(): Promise<void> {
    if (!this.id) return Promise.resolve();
    if (!this.busy) { const run = this.exchange(this.id).finally(() => { if (this.busy === run) this.busy = null; }); this.busy = run; }
    return this.busy;
  }

  /** Dokumen bisa berganti selagi menunggu jawaban (disalin atau dibuka ulang). Jawaban untuk dokumen lama dibuang. */
  private async exchange(id: string) {
    try {
      do {
        const batch = this.pending.slice(0, LIMITS.batch);
        const r = batch.length
          ? await this.send(`/skenario/${id}/operasi`, { body: { ops: batch, sejak: this.urut }, key: this.key })
          : await this.send(`/skenario/${id}?sejak=${this.urut}`);
        if (id !== this.id) return;
        if (r.status === 200) { this.problem = null; this.accept(r.body.ops); }
        else if (r.status === 429 || r.status >= 500) throw new Error(r.body?.pesan);
        else {
          // Ditolak untuk selamanya: buang kiriman ini supaya tampilan tidak menjanjikan yang tidak tersimpan.
          const gone = new Set(batch.map((b) => b.id));
          this.pending = this.pending.filter((p) => !gone.has(p.id));
          this.problem = r.body?.pesan ?? 'Perubahan ditolak server.';
          if (r.status === 403) this.mode = 'lihat';
        }
      } while (this.pending.length);
      this.link = 'tersimpan';
    } catch { if (id !== this.id) return; this.link = 'terputus'; }
    this.refresh();
  }
}
