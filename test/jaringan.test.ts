import assert from 'node:assert/strict';
import test from 'node:test';
import { isBrt, stopIndex } from '../src/engine/network.ts';
import { INF, Router } from '../src/engine/raptor.ts';
import { build, EMPTY, reduce, respace } from '../src/engine/scenario.ts';
import { findStop, network, random } from './bantu.ts';

const net = network();
const walk = (a: number, b: number) => { for (let i = net.walkIndex[a]; i < net.walkIndex[a + 1]; i++) if (net.walkStop[i] === b) return net.walkSec[i]; return null; };

test('pindah kereta di Manggarai memakai waktu pindah dari data, bukan nol', () => {
  const at = net.stopKey.flatMap((k, i) => (k.startsWith('krl:ST_11179200351.') ? [i] : []));
  assert.equal(at.length, 2);
  assert.equal(walk(at[0], at[1]), 300); assert.equal(walk(at[1], at[0]), 300);
  assert.equal(net.station[at[0]], net.station[at[1]]);
});

test('Manggarai satu stasiun untuk KRL, LRT, dan kereta bandara', () => {
  const id = net.station[findStop(net, 'lrtj:ST_LJ_MANGGARAI')];
  assert.deepEqual(new Set(net.stopKey.filter((_, i) => net.station[i] === id).map((k) => k.split(':')[0])), new Set(['krl', 'lrtj', 'ka']));
});

test('semua peron dalam satu stasiun tersambung jalan kaki', () => {
  net.stationKey.forEach((k, s) => { const at = [...net.station].flatMap((v, i) => (v === s ? [i] : [])); for (const a of at) for (const b of at) if (a !== b) assert.ok(walk(a, b) !== null, `${k}: ${net.stopKey[a]} ke ${net.stopKey[b]}`); });
});

test('stasiun LRT yang belum melayani penumpang tidak bisa dipakai', () => {
  for (const k of ['lrtj:ST_LJ_MATRAMAN', 'lrtj:ST_LJ_PROKLAMASI']) assert.equal(net.stopKey.indexOf(k), -1, k);
});

test('setiap kunci stasiun menunjuk satu haltenya sendiri, juga setelah ditutup', () => {
  const at = stopIndex(net);
  net.stationKey.forEach((k, s) => { const i = at.get(k); assert.ok(i !== undefined, k); assert.equal(net.station[i], s, k); });
  const key = net.stationKey.find(isBrt)!, b = build(net, reduce(EMPTY, { type: 'stasiun', station: key, closed: true }), 'kerja');
  assert.deepEqual([...b.tt.closed].flatMap((c, i) => (c ? [net.station[i]] : [])).every((s) => net.stationKey[s] === key), true);
  assert.ok(b.tt.closed.some(Boolean));
});

test('jalur baru yang menyambung ke stasiun gabungan benar-benar tersambung', () => {
  const line = { id: 'abc123', name: 'Uji', color: '#112233', headway: 300, speed: 40, points: [{ stop: 'krl:ST_11179200351' }, { stop: 'mrt:MRT13' }] };
  const b = build(net, reduce(EMPTY, { type: 'tambah', line }), 'kerja'), stops = b.tt.patStop.subarray(b.tt.patStart[b.tt.patterns - 2], b.tt.patStart[b.tt.patterns - 1]);
  assert.deepEqual([...stops].map((s) => b.name[s]), ['Manggarai', 'Bundaran HI Bank Jakarta']);
});

test('mengubah selang mengubah jumlah perjalanan sebanding, termasuk jalur dengan banyak variasi', () => {
  const trips = (key: string, seconds: number | null) => { const l = net.lines.findIndex((v) => v.key === key), { tt } = build(net, reduce(EMPTY, { type: 'selang', line: key, seconds }), 'kerja'); let n = 0; for (let p = 0; p < tt.patterns; p++) if (tt.patLine[p] === l) n += tt.tripStart[p + 1] - tt.tripStart[p]; return n; };
  for (const key of ['tj:1', 'tj:13', 'krl:R_BOGOR', 'krl:R_CIKARANG', 'mrt:MRT-M1', 'ka:KAB_SHIA']) {
    const own = net.lines.find((l) => l.key === key)!.headway, before = trips(key, null);
    for (const f of [0.5, 1, 2, 3]) { const n = trips(key, Math.round(own * f)); assert.ok(Math.abs(n - before / f) <= 2 + before / f / 100, `${key} x${f}: ${before} menjadi ${n}`); }
  }
});

test('selang baru tetap terurut dan tidak lewat jauh dari jam layanan', () => {
  const rnd = random(5);
  for (let c = 0; c < 2000; c++) {
    const n = 1 + Math.floor(rnd() * 9), start = Array.from({ length: n }, () => Math.floor(rnd() * 9000)).sort((a, b) => a - b), factor = 0.2 + rnd() * 4;
    const { raw } = respace({ line: 0, stops: [0, 1], arrive: [0, 60], depart: [0, 60], start, profile: start.map(() => 0) }, factor, 600, 0);
    const out = Array.from(raw!.start); assert.deepEqual(out, [...out].sort((a, b) => a - b)); assert.ok(out[0] >= start[0]);
  }
});

test('jadwal bisa dipakai: Bogor sampai Jakarta Kota sekitar satu setengah jam dengan KRL', () => {
  const b = build(net, EMPTY, 'kerja'), r = new Router(b.tt), from = findStop(net, 'krl:ST_7880147174'), to = net.stopName.flatMap((n, i) => (n === 'Jakarta Kota' ? [i] : []));
  r.run([{ stop: from, sec: 0 }], 6 * 3600, 9 * 3600);
  const took = (Math.min(...to.map((s) => r.best[s])) - 6 * 3600) / 60;
  assert.ok(took < INF && took > 75 && took < 115, `${took} menit`);
});
