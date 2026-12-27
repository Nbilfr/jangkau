import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test, { after, before } from 'node:test';
import type { Op } from '../src/engine/scenario.ts';
import { createApp } from '../src/server/app.ts';
import { embedded, migrate, postgres, type Db } from '../src/server/db.ts';
import { Store } from '../src/server/store.ts';
import { network } from './bantu.ts';

let db: Db, ip = 'a', app: ReturnType<typeof createApp>;
before(async () => { db = process.env.TEST_DATABASE_URL ? await postgres(process.env.TEST_DATABASE_URL) : await embedded(); await migrate(db); const net = network(); app = createApp({ store: new Store(db), network: async () => net, clientIp: () => ip, salt: randomUUID() }); });
after(() => db.close());
const post = async (path: string, body: unknown, key = '') => { const r = await app.request(`/api${path}`, { method: 'POST', body: typeof body === 'string' ? body : JSON.stringify(body), headers: { 'X-Kunci': key } }); return { status: r.status, body: await r.json() as any }; };
const get = async (path: string) => { const r = await app.request(`/api${path}`); return { status: r.status, body: await r.json() as any }; };
const env = (op: Op, id: string = randomUUID()) => ({ id, op });
const close = (line: string, closed = true): Op => ({ type: 'jalur', line, closed });
const make = async (ops: ReturnType<typeof env>[] = []) => (await post('/skenario', { ops })).body as { id: string; key: string; ops: any[] };

test('skenario dibuat, dibaca, dan diubah pemegang kunci', async () => {
  const s = await make([env(close('mrt:MRT-M1'))]);
  assert.equal(s.ops[0].urut, 1);
  const r = await post(`/skenario/${s.id}/operasi`, { ops: [env({ type: 'judul', title: 'Tanpa Kelana Jaya' })], sejak: 1 }, s.key);
  assert.equal(r.status, 200); assert.deepEqual(r.body.ops.map((o: any) => o.urut), [2]);
  const all = await get(`/skenario/${s.id}`);
  assert.equal(all.body.urut, 2); assert.deepEqual(all.body.ops.map((o: any) => o.op.type), ['jalur', 'judul']);
  assert.deepEqual((await get(`/skenario/${s.id}?sejak=2`)).body, { urut: 2, ops: [] });
  assert.ok(!JSON.stringify(all.body).includes(s.key));
});

test('kunci salah, kunci kosong, dan kunci skenario lain ditolak', async () => {
  const a = await make(), b = await make();
  for (const key of ['', 'salah', b.key]) assert.equal((await post(`/skenario/${a.id}/operasi`, { ops: [env(close('mrt:MRT-M1'))], sejak: 0 }, key)).status, 403);
  assert.equal((await get(`/skenario/${a.id}`)).body.urut, 0);
});

test('operasi yang dikirim ulang hanya tercatat sekali', async () => {
  const s = await make(), op = env(close('krl:R_BOGOR'));
  for (let i = 0; i < 3; i++) assert.equal((await post(`/skenario/${s.id}/operasi`, { ops: [op, op], sejak: 0 }, s.key)).body.ops.length, 1);
  assert.equal((await get(`/skenario/${s.id}`)).body.urut, 1);
});

test('40 penyimpanan serentak mendapat nomor urut tanpa celah dan tanpa kembar', async () => {
  const s = await make();
  const r = await Promise.all(Array.from({ length: 40 }, (_, i) => post(`/skenario/${s.id}/operasi`, { ops: [env({ type: 'judul', title: `t${i}` }), env(close('krl:R_CIKARANG', i % 2 === 0))], sejak: 0 }, s.key)));
  assert.ok(r.every((x) => x.status === 200));
  const { ops } = (await get(`/skenario/${s.id}`)).body;
  assert.deepEqual(ops.map((o: any) => o.urut), Array.from({ length: 80 }, (_, i) => i + 1));
  assert.equal(new Set(ops.map((o: any) => o.id)).size, 80);
});

test('salinan membawa isi, punya kunci sendiri, dan tidak mengubah asalnya', async () => {
  const a = await make([env(close('lrtb:LRT_BLUE'))]), b = (await post('/skenario', { ops: a.ops.map(({ id, op }) => ({ id, op })), asal: a.id })).body;
  await post(`/skenario/${b.id}/operasi`, { ops: [env(close('lrtb:LRT_BLUE', false))], sejak: 1 }, b.key);
  assert.equal((await get(`/skenario/${a.id}`)).body.urut, 1); assert.equal((await get(`/skenario/${b.id}`)).body.urut, 2);
  assert.equal((await post('/skenario', { ops: [], asal: 'zzzzzzzzzz' })).status, 404);
});

test('masukan tidak sah ditolak dengan 400, bukan 500', async () => {
  const s = await make(), line = { id: 'abc123', name: 'Baru', color: '#112233', headway: 300, speed: 40, points: [{ lat: -6.2, lon: 106.8 }, { stop: 'mrt:MRT12' }] };
  const bad: unknown[] = [
    close('krl:TIDAKADA'), { type: 'selang', line: 'mrt:MRT-M1', seconds: 5 }, { type: 'selang', line: 'mrt:MRT-M1', seconds: 90.5 }, { type: 'stasiun', station: 'krl:XX', closed: true }, { type: 'bom' }, null,
    { type: 'judul', title: 'x'.repeat(81) }, { type: 'judul', title: 'a\u0000b' }, { type: 'jalur', line: 'mrt:MRT-M1', closed: true, lebih: 1 },
    { type: 'tambah', line: { ...line, points: [line.points[0]] } }, { type: 'tambah', line: { ...line, points: Array(41).fill(line.points[0]) } }, { type: 'tambah', line: { ...line, speed: 900 } },
    { type: 'tambah', line: { ...line, color: 'red;}' } }, { type: 'tambah', line: { ...line, points: [{ lat: 90, lon: 0 }, line.points[1]] } },
  ];
  for (const op of bad) assert.equal((await post(`/skenario/${s.id}/operasi`, { ops: [{ id: randomUUID(), op }], sejak: 0 }, s.key)).status, 400, JSON.stringify(op));
  assert.equal((await post(`/skenario/${s.id}/operasi`, '{rusak', s.key)).status, 400);
  assert.equal((await post(`/skenario/${s.id}/operasi`, { ops: [env({ type: 'tambah', line })], sejak: 0 }, s.key)).status, 200);
  assert.equal((await get("/skenario/' or 1=1--")).status, 404); assert.equal((await get('/skenario/aaaaaaaaaa')).status, 404); assert.equal((await get('/entah')).status, 404);
  assert.equal((await post('/skenario', 'x'.repeat(600_000))).status, 413);
});

test('riwayat dibatasi dan tidak tersimpan setengah', async () => {
  const s = await make(Array.from({ length: 1999 }, () => env(close('mrt:MRT-M1'))));
  assert.equal((await post(`/skenario/${s.id}/operasi`, { ops: [env(close('mrt:MRT-M1')), env(close('krl:R_BOGOR'))], sejak: 1999 }, s.key)).status, 409);
  assert.equal((await get(`/skenario/${s.id}?sejak=1999`)).body.urut, 1999);
  assert.equal((await post(`/skenario/${s.id}/operasi`, { ops: [env(close('krl:R_BOGOR'))], sejak: 1999 }, s.key)).status, 200);
});

test('kuota dihitung per alamat', async () => {
  ip = 'boros'; const codes: number[] = [];
  for (let i = 0; i < 22; i++) codes.push((await post('/skenario', { ops: [] })).status);
  assert.deepEqual(codes.slice(18), [201, 201, 429, 429]);
  ip = 'lain'; assert.equal((await post('/skenario', { ops: [] })).status, 201);
});

test('jangkauan lewat API ikut berubah ketika jalur ditutup', async () => {
  const s = await make([env(close('mrt:MRT-M1'))]), r = await get(`/jangkauan?lat=-6.2007&lon=106.8228&jam=8&skenario=${s.id}`);
  assert.equal(r.status, 200); assert.ok(r.body.skenario[45] < r.body.jadwalAsli[45]); assert.ok(r.body.jadwalAsli[15] < r.body.jadwalAsli[60]);
  assert.equal((await get('/jangkauan?lat=60&lon=1')).status, 400);
});
