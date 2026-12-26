import assert from 'node:assert/strict';
import test from 'node:test';
import { splitOvertaking } from '../pipeline/build.ts';
import { INF, ROUNDS, Router, type Access, type Timetable } from '../src/engine/raptor.ts';
import { random } from './bantu.ts';

interface Small { stops: number; patterns: { stops: number[]; trips: { arr: number[]; dep: number[] }[] }[]; walks: [number, number, number][]; closed: Set<number> }

function make(rnd: () => number): Small {
  const int = (n: number) => Math.floor(rnd() * n), stops = 5 + int(14);
  const patterns = Array.from({ length: 2 + int(7) }, () => {
    const seq = Array.from({ length: 2 + int(6) }, () => int(stops)).filter((s, i, a) => s !== a[i - 1]);
    if (seq.length < 2) seq.push((seq[0] + 1) % stops);
    const run = seq.map(() => [int(5), int(3)]);
    const trips = Array.from({ length: 1 + int(6) }, () => {
      let t = int(90); const slow = 1 + int(3), arr: number[] = [], dep: number[] = [];
      for (const [ride, dwell] of run) { t += ride * slow; arr.push(t); t += dwell; dep.push(t); }
      return { arr, dep };
    });
    return { stops: seq, trips };
  });
  const walks: Small['walks'] = [];
  for (let a = 0; a < stops; a++) for (let b = 0; b < stops; b++) if (a !== b && rnd() < 0.12) walks.push([a, b, 1 + int(9)]);
  return { stops, patterns, walks, closed: new Set(rnd() < 0.4 ? [int(stops)] : []) };
}

/** Jaringan acak lewat jalur yang sama dengan data asli: pola yang saling menyalip dipecah lebih dulu. */
function compile(n: Small): Timetable {
  const pats = n.patterns.flatMap((p) => splitOvertaking(p.trips.map((t) => ({ start: t.dep[0], arrive: t.arr.map((v, i) => (i ? v - t.dep[0] : 0)), depart: t.dep.map((v) => v - t.dep[0]) }))).map((trips) => ({ stops: p.stops, trips })));
  const sum = (f: (p: (typeof pats)[number]) => number) => Int32Array.from([0, ...pats.map(((t) => (p) => (t += f(p)))(0))]);
  const at = Array.from({ length: n.stops }, (_, s) => pats.flatMap((p, i) => p.stops.flatMap((q, pos) => (q === s ? [[i, pos]] : []))));
  const walk = Array.from({ length: n.stops }, (_, s) => n.walks.filter((w) => w[0] === s));
  const csr = (l: unknown[][]) => Int32Array.from([0, ...l.map(((t) => (e) => (t += e.length))(0))]);
  return {
    stops: n.stops, patterns: pats.length, patStart: sum((p) => p.stops.length), patStop: Uint16Array.from(pats.flatMap((p) => p.stops)), patLine: new Int32Array(pats.length),
    tripStart: sum((p) => p.trips.length), tripTime: Int32Array.from(pats.flatMap((p) => p.trips.map((t) => t.start))), tripProfile: Uint16Array.from(pats.flatMap((p) => p.trips.map((_, i) => i))),
    profStart: sum((p) => p.trips.length * p.stops.length), arrive: Uint16Array.from(pats.flatMap((p) => p.trips.flatMap((t) => t.arrive))), depart: Uint16Array.from(pats.flatMap((p) => p.trips.flatMap((t) => t.depart))),
    atIndex: csr(at), atPattern: Int32Array.from(at.flat(), (e) => e[0]), atPos: Uint16Array.from(at.flat(), (e) => e[1]),
    walkIndex: csr(walk), walkStop: Uint16Array.from(walk.flat(), (w) => w[1]), walkSec: Uint16Array.from(walk.flat(), (w) => w[2]), closed: Uint8Array.from({ length: n.stops }, (_, s) => +n.closed.has(s)),
  };
}

/** Pembanding: mencoba setiap pasangan naik dan turun pada setiap perjalanan. Lambat, tapi langsung dari definisi. */
function brute(n: Small, access: Access[], at: number, limit: number) {
  let tau = new Array<number>(n.stops).fill(INF); const ride = new Array<number>(n.stops).fill(INF);
  for (const a of access) if (at + a.sec <= limit) tau[a.stop] = Math.min(tau[a.stop], at + a.sec);
  for (let k = 0; k < ROUNDS; k++) {
    const next = [...tau];
    for (const p of n.patterns) for (const t of p.trips) for (let i = 0; i < p.stops.length; i++) {
      if (n.closed.has(p.stops[i]) || tau[p.stops[i]] > t.dep[i]) continue;
      for (let j = i + 1; j < p.stops.length; j++) if (!n.closed.has(p.stops[j]) && t.arr[j] <= limit) ride[p.stops[j]] = Math.min(ride[p.stops[j]], t.arr[j]);
    }
    for (let s = 0; s < n.stops; s++) next[s] = Math.min(next[s], ride[s]);
    for (const [a, b, w] of n.walks) if (ride[a] + w <= limit) next[b] = Math.min(next[b], ride[a] + w);
    tau = next;
  }
  return { tau, ride };
}

test('RAPTOR sama dengan pencarian menyeluruh di 4.000 jaringan acak', () => {
  const rnd = random(20261227);
  for (let c = 0; c < 4000; c++) {
    const n = make(rnd), tt = compile(n), r = new Router(tt);
    const access = Array.from({ length: 1 + Math.floor(rnd() * 3) }, () => ({ stop: Math.floor(rnd() * n.stops), sec: Math.floor(rnd() * 8) }));
    const at = Math.floor(rnd() * 60), limit = at + 20 + Math.floor(rnd() * 120);
    r.run(access, at, limit);
    const want = brute(n, access, at, limit);
    assert.deepEqual([...r.best], want.tau, `waktu tiba, jaringan ${c}`);
    assert.deepEqual([...r.rideBest], want.ride, `turun kendaraan, jaringan ${c}`);
  }
});

test('rentang waktu sama dengan menghitung tiap keberangkatan dari nol', () => {
  const rnd = random(7);
  for (let c = 0; c < 1500; c++) {
    const n = make(rnd), tt = compile(n), range = new Router(tt), access = [{ stop: 0, sec: 2 }, { stop: 1, sec: 5 }];
    for (let at = 60; at >= 0; at -= 6) {
      const limit = at + 50;
      range.run(access, at, limit);
      const fresh = new Router(tt); fresh.run(access, at, limit);
      // Label lama boleh melewati batas keberangkatan yang lebih awal; pemakai mengabaikannya.
      const cut = (a: Int32Array) => [...a].map((t) => (t > limit ? INF : t));
      assert.deepEqual(cut(range.best), [...fresh.best], `jaringan ${c}, berangkat ${at}`);
      assert.deepEqual(cut(range.rideBest), [...fresh.rideBest]);
    }
  }
});

test('rincian perjalanan bisa dijalani: naik setelah tiba, turun sesuai jadwal, jalan kaki tidak bersambung', () => {
  const rnd = random(99); let checked = 0;
  for (let c = 0; c < 2500; c++) {
    const n = make(rnd), tt = compile(n), r = new Router(tt, true), access = [{ stop: 0, sec: 3 }], at = 5;
    r.run(access, at, 300);
    for (let s = 0; s < n.stops; s++) for (const walkOn of [false, true]) {
      const goal = (walkOn ? r.rideBest : r.best)[s];
      if (goal >= INF || (!walkOn && s === 0 && goal === at + 3)) continue;
      const legs = r.legs(s, walkOn); let here = 0, t = at + 3, walked = true;
      assert.ok(legs.length, `jaringan ${c}: tidak ada rincian ke halte ${s}`);
      if (walkOn) assert.ok('ride' in legs.at(-1)!);
      for (const leg of legs) {
        if ('walk' in leg) {
          assert.ok(!walked, 'jalan kaki bersambung'); assert.equal(leg.from, here);
          assert.ok(n.walks.some(([a, b, w]) => a === leg.from && b === leg.to && w === leg.walk)); t += leg.walk; here = leg.to; walked = true; continue;
        }
        const { pattern: p, trip, board, alight, departs, arrives } = leg.ride, len = tt.patStart[p + 1] - tt.patStart[p], prof = tt.profStart[p] + tt.tripProfile[trip] * len;
        assert.equal(tt.patStop[tt.patStart[p] + board], here); assert.ok(alight > board); assert.ok(departs >= t, 'naik sebelum tiba');
        assert.equal(departs, tt.tripTime[trip] + tt.depart[prof + board]); assert.equal(arrives, tt.tripTime[trip] + tt.arrive[prof + alight]);
        here = tt.patStop[tt.patStart[p] + alight]; t = arrives; walked = false; assert.ok(!n.closed.has(here));
      }
      assert.equal(here, s); assert.equal(t, goal); checked++;
    }
  }
  assert.ok(checked > 5000, `hanya ${checked} perjalanan diperiksa`);
});
