import assert from 'node:assert/strict';
import test, { after, before } from 'node:test';
import { Doc, toOps, type Transport } from '../src/client/sync.ts';
import { EMPTY, invert, reduce, type Op, type State } from '../src/engine/scenario.ts';
import { createApp } from '../src/server/app.ts';
import { embedded, migrate, type Db } from '../src/server/db.ts';
import { Store } from '../src/server/store.ts';
import { random } from './bantu.ts';

let db: Db, app: ReturnType<typeof createApp>;
before(async () => { db = await embedded(); await migrate(db); app = createApp({ store: new Store(db), network: () => { throw new Error('tidak dipakai'); }, clientIp: () => 'x', salt: '' }); });
after(() => db.close());
const direct: Transport = async (path, init) => { const r = await app.request(`/api${path}`, init ? { method: 'POST', body: JSON.stringify(init.body), headers: { 'X-Kunci': init.key ?? '' } } : {}); return { status: r.status, body: await r.json() }; };
const plain = (s: State) => ({ ...s, closedLines: [...s.closedLines].sort(), closedStations: [...s.closedStations].sort(), headways: [...s.headways].sort(), added: [...s.added].sort((a, b) => (a.id < b.id ? -1 : 1)) });
const LINES = ['krl:R_BOGOR', 'mrt:MRT-M1', 'lrtb:LRT_BLUE', 'krl:R_CIKARANG'], STATIONS = ['krl:ST_4963295116', 'mrt:MRT12'];
const anyOp = (rnd: () => number): Op => {
  const pick = <T>(a: T[]) => a[Math.floor(rnd() * a.length)], id = pick(['aaaaaa', 'bbbbbb', 'cccccc']);
  return pick<() => Op>([
    () => ({ type: 'jalur', line: pick(LINES), closed: rnd() < 0.5 }), () => ({ type: 'stasiun', station: pick(STATIONS), closed: rnd() < 0.5 }),
    () => ({ type: 'selang', line: pick(LINES), seconds: rnd() < 0.3 ? null : 60 * (1 + Math.floor(rnd() * 30)) }), () => ({ type: 'judul', title: `t${Math.floor(rnd() * 99)}` }),
    () => ({ type: 'hapus', id }), () => ({ type: 'tambah', line: { id, name: 'N', color: '#112233', headway: 300, speed: 40, points: [{ lat: -6.2, lon: 106.8 }, { stop: 'mrt:MRT12' }] } }),
  ])();
};

test('tiga layar dengan jaringan buruk berakhir di keadaan yang sama', async () => {
  const rnd = random(42);
  // Permintaan hilang sebelum sampai, atau sampai tetapi jawabannya hilang: kasus kedua memaksa pengiriman ulang.
  const flaky: Transport = async (p, i) => { const r = rnd(); if (r < 0.2) throw new Error('putus'); const out = await direct(p, i); if (r < 0.4) throw new Error('jawaban hilang'); return out; };
  const a = new Doc(direct, () => {}); a.apply(anyOp(rnd)); await a.publish();
  const b = new Doc(flaky, () => {}), c = new Doc(flaky, () => {});
  for (const d of [b, c]) for (;;) try { await d.open(a.id!, a.editKey); break; } catch { /* coba lagi */ }
  let sent = 0;
  for (let i = 0; i < 60; i++) { const d = [a, b, c][i % 3]; d.apply(anyOp(rnd)); sent++; if (rnd() < 0.15 && d.canUndo) { d.undo(); sent++; } if (rnd() < 0.5) await d.sync(); }
  for (let i = 0; i < 40 || [a, b, c].some((d) => d.unsent); i++) for (const d of [a, b, c]) await d.sync();
  assert.deepEqual(plain(b.view), plain(a.view)); assert.deepEqual(plain(c.view), plain(a.view));
  const log = (await direct(`/skenario/${a.id}`)).body.ops;
  assert.ok(log.length >= sent && log.length <= sent + 1, `${log.length} tercatat dari ${sent}`);
});

test('urung mengembalikan keadaan persis, untuk setiap jenis operasi', () => {
  const rnd = random(5); let s = EMPTY;
  for (let i = 0; i < 3000; i++) { const op = anyOp(rnd), back = invert(s, op), next = reduce(s, op); assert.deepEqual(plain(back ? reduce(next, back) : next), plain(s)); assert.deepEqual(plain(reduce(next, op)), plain(next)); s = next; }
  assert.deepEqual(plain(toOps(s).reduce(reduce, EMPTY)), plain(s));
});

test('pemegang tautan lihat tidak bisa mengubah, dan kunci palsu dikembalikan ke mode lihat', async () => {
  const a = new Doc(direct, () => {}); a.apply({ type: 'judul', title: 'Asli' }); await a.publish();
  const look = new Doc(direct, () => {}); await look.open(a.id!, ''); look.apply({ type: 'judul', title: 'Usil' }); assert.equal(look.view.title, 'Asli');
  const fake = new Doc(direct, () => {}); await fake.open(a.id!, 'palsu'); fake.apply({ type: 'judul', title: 'Usil' }); await fake.sync();
  assert.equal(fake.mode, 'lihat'); assert.equal(fake.view.title, 'Asli'); assert.ok(fake.problem);
});

test('jawaban untuk skenario lama tidak masuk ke salinannya', async () => {
  const a = new Doc(direct, () => {}); a.apply({ type: 'jalur', line: 'mrt:MRT-M1', closed: true }); await a.publish();
  let release = () => {}; let hold = false;
  const slow: Transport = async (p, i) => { const r = await direct(p, i); if (hold && !i) { hold = false; await new Promise<void>((ok) => { release = ok; }); } return r; };
  const b = new Doc(slow, () => {}); await b.open(a.id!, '');
  a.apply({ type: 'judul', title: 'Hanya di asalnya' }); await a.sync();
  hold = true; const old = b.sync(); await new Promise((ok) => setTimeout(ok, 30));
  await b.publish(); release(); await old; await b.sync();
  assert.notEqual(b.id, a.id); assert.equal(b.view.title, ''); assert.ok(b.view.closedLines.has('mrt:MRT-M1')); assert.equal(b.mode, 'ubah');
});

test('perubahan selagi menyimpan tidak hilang, dan dua klik hanya membuat satu skenario', async () => {
  const sent: string[] = [];
  const slow: Transport = async (p, i) => { sent.push(p); await new Promise((ok) => setTimeout(ok, 20)); return direct(p, i); };
  const a = new Doc(slow, () => {}); a.apply({ type: 'jalur', line: 'mrt:MRT-M1', closed: true });
  const first = a.publish(), second = a.publish();
  a.apply({ type: 'judul', title: 'Sambil menunggu' }); await Promise.all([first, second]); await a.sync();
  const b = new Doc(direct, () => {}); await b.open(a.id!, '');
  assert.equal(b.view.title, 'Sambil menunggu'); assert.ok(b.view.closedLines.has('mrt:MRT-M1')); assert.equal(sent.filter((p) => p === '/skenario').length, 1); assert.equal(a.unsent, 0);
});

test('jawaban lama yang datang terlambat tidak menimpa keadaan yang lebih baru', async () => {
  const a = new Doc(direct, () => {}); a.apply({ type: 'judul', title: 'Satu' }); await a.publish();
  let release = () => {}, hold = false;
  const slow: Transport = async (p, i) => { const r = await direct(p, i); if (hold) { hold = false; await new Promise<void>((ok) => { release = ok; }); } return r; };
  const b = new Doc(slow, () => {}); await b.open(a.id!, '');
  a.apply({ type: 'judul', title: 'Dua' }); await a.sync();
  hold = true; const old = b.sync(); await new Promise((ok) => setTimeout(ok, 30));
  a.apply({ type: 'judul', title: 'Tiga' }); await a.sync();
  await b.open(a.id!, ''); assert.equal(b.view.title, 'Tiga');
  release(); await old; assert.equal(b.view.title, 'Tiga');
});
