/**
 * RAPTOR (Delling, Pajor, Werneck 2012) satu-ke-semua, dengan varian rentang waktu (rRAPTOR).
 *
 * Aturan jalan kaki: satu kali dari titik awal, satu kali di antara dua kendaraan, satu kali ke tujuan.
 * Karena jalan kaki tidak boleh disambung jalan kaki, waktu tiba "turun dari kendaraan" (ride) disimpan terpisah
 * dari waktu tiba terbaik (tau). Tanpa itu, halte yang lebih cepat dicapai dengan berjalan akan menutupi
 * sambungan jalan kaki dari kendaraan yang turun di halte yang sama.
 */
export const INF = 0x3fffffff;
export const ROUNDS = 5;

/** Jadwal siap hitung: semua pola diratakan ke larik datar. */
export interface Timetable {
  stops: number;
  patterns: number;
  /** awal halte tiap pola di patStop */
  patStart: Int32Array;
  patStop: Uint16Array;
  patLine: Int32Array;
  tripStart: Int32Array;
  tripTime: Int32Array;
  tripProfile: Uint16Array;
  /** awal profil tiap pola di arrive dan depart */
  profStart: Int32Array;
  arrive: Uint16Array;
  depart: Uint16Array;
  /** pola yang lewat tiap halte, CSR */
  atIndex: Int32Array;
  atPattern: Int32Array;
  atPos: Uint16Array;
  walkIndex: Int32Array;
  walkStop: Uint16Array;
  walkSec: Uint16Array;
  closed: Uint8Array;
}

export interface Access { stop: number; sec: number }

export interface Ride { pattern: number; trip: number; board: number; alight: number; departs: number; arrives: number }
export type Leg = { walk: number; from: number; to: number } | { ride: Ride };

export class Router {
  readonly tt: Timetable;
  /** Waktu tiba terbaik di tiap halte setelah pencarian terakhir. */
  readonly best: Int32Array;
  private readonly tau: Int32Array;
  private readonly ride: Int32Array;
  private readonly first: Int32Array;
  private readonly queue: Int32Array;
  private marked: Int32Array;
  private next: Int32Array;
  private readonly isMarked: Uint8Array;
  private readonly rode: Int32Array;
  private readonly isRode: Uint8Array;
  private readonly trace: { pattern: Int32Array; trip: Int32Array; board: Uint16Array; alight: Uint16Array; walkedFrom: Int32Array } | null;

  constructor(tt: Timetable, trace = false) {
    const n = tt.stops, size = n * (ROUNDS + 1);
    this.tt = tt;
    this.tau = new Int32Array(size);
    this.ride = new Int32Array(size);
    this.best = this.tau.subarray(n * ROUNDS);
    this.first = new Int32Array(tt.patterns).fill(-1);
    this.queue = new Int32Array(tt.patterns);
    this.marked = new Int32Array(n);
    this.next = new Int32Array(n);
    this.isMarked = new Uint8Array(n);
    this.rode = new Int32Array(n);
    this.isRode = new Uint8Array(n);
    this.trace = trace ? { pattern: new Int32Array(size), trip: new Int32Array(size), board: new Uint16Array(size), alight: new Uint16Array(size), walkedFrom: new Int32Array(size) } : null;
    this.reset();
  }

  reset() { this.tau.fill(INF); this.ride.fill(INF); }

  /**
   * Hitung waktu tiba untuk satu waktu berangkat.
   * Untuk rentang waktu, panggil berurutan dari berangkat paling akhir ke paling awal tanpa reset():
   * label dari keberangkatan yang lebih akhir tetap sah dan memangkas pencarian berikutnya.
   */
  run(access: readonly Access[], departAt: number, limit: number) {
    const { tt, tau, ride, first, queue, isMarked, rode, isRode, trace } = this;
    const { stops: S, patStart, patStop, tripStart, tripTime, tripProfile, profStart, arrive, depart, atIndex, atPattern, atPos, walkIndex, walkStop, walkSec, closed } = tt;
    let marks = 0;
    for (const { stop, sec } of access) {
      const t = departAt + sec;
      if (t > limit || t >= tau[stop]) continue;
      tau[stop] = t;
      if (!isMarked[stop]) { isMarked[stop] = 1; this.marked[marks++] = stop; }
    }

    for (let k = 1; k <= ROUNDS; k++) {
      const now = k * S, prev = now - S;
      for (let s = 0; s < S; s++) {
        if (tau[prev + s] < tau[now + s]) tau[now + s] = tau[prev + s];
        if (ride[prev + s] < ride[now + s]) ride[now + s] = ride[prev + s];
      }
      if (marks === 0) continue;

      let queued = 0;
      for (let i = 0; i < marks; i++) {
        const s = this.marked[i];
        isMarked[s] = 0;
        if (closed[s]) continue;
        for (let j = atIndex[s]; j < atIndex[s + 1]; j++) {
          const p = atPattern[j], pos = atPos[j];
          if (first[p] < 0) { first[p] = pos; queue[queued++] = p; }
          else if (pos < first[p]) first[p] = pos;
        }
      }

      let nextMarks = 0, rodeCount = 0;
      for (let q = 0; q < queued; q++) {
        const p = queue[q];
        const base = patStart[p], len = patStart[p + 1] - base, from = tripStart[p], until = tripStart[p + 1];
        let trip = -1, boardedAt = 0, start = 0, prof = 0;
        for (let i = first[p]; i < len; i++) {
          const s = patStop[base + i];
          if (closed[s]) continue;
          if (trip >= 0) {
            const t = start + arrive[prof + i];
            if (t <= limit && t < ride[now + s]) {
              ride[now + s] = t;
              if (!isRode[s]) { isRode[s] = 1; rode[rodeCount++] = s; }
              if (trace) { trace.pattern[now + s] = p; trace.trip[now + s] = trip; trace.board[now + s] = boardedAt; trace.alight[now + s] = i; }
              if (t < tau[now + s]) {
                tau[now + s] = t;
                if (trace) trace.walkedFrom[now + s] = -1;
                if (!isMarked[s]) { isMarked[s] = 1; this.next[nextMarks++] = s; }
              }
            }
          }
          const ready = tau[prev + s];
          if (ready <= limit && (trip < 0 || ready <= start + depart[prof + i])) {
            // Tidak ada yang menyalip dalam satu pola, jadi waktu berangkat di halte ini juga terurut.
            let lo = from, hi = trip < 0 ? until : trip;
            while (lo < hi) {
              const mid = (lo + hi) >> 1;
              if (tripTime[mid] + depart[profStart[p] + tripProfile[mid] * len + i] >= ready) hi = mid; else lo = mid + 1;
            }
            if (lo < until && lo !== trip) {
              trip = lo; boardedAt = i; start = tripTime[lo]; prof = profStart[p] + tripProfile[lo] * len;
            }
          }
        }
        first[p] = -1;
      }

      for (let r = 0; r < rodeCount; r++) {
        const s = rode[r], t0 = ride[now + s];
        isRode[s] = 0;
        for (let j = walkIndex[s]; j < walkIndex[s + 1]; j++) {
          const u = walkStop[j], t = t0 + walkSec[j];
          if (t > limit || t >= tau[now + u]) continue;
          tau[now + u] = t;
          if (trace) trace.walkedFrom[now + u] = s;
          if (!isMarked[u]) { isMarked[u] = 1; this.next[nextMarks++] = u; }
        }
      }
      [this.marked, this.next] = [this.next, this.marked];
      marks = nextMarks;
    }
    for (let i = 0; i < marks; i++) isMarked[this.marked[i]] = 0;
  }

  /**
   * Rangkai perjalanan menuju halte. `walkOn` berarti dari halte itu masih berjalan ke tujuan,
   * sehingga halte harus dicapai dengan kendaraan, bukan dengan berjalan.
   */
  legs(target: number, walkOn: boolean): Leg[] {
    const { tau, ride, trace, tt } = this;
    if (!trace) throw new Error('Router dibuat tanpa jejak');
    const S = tt.stops, out: Leg[] = [];
    let s = target, k = ROUNDS, onlyRide = walkOn;
    while (true) {
      if (onlyRide) { while (k > 1 && ride[(k - 1) * S + s] === ride[k * S + s]) k--; }
      else {
        while (k > 0 && tau[(k - 1) * S + s] === tau[k * S + s]) k--;
        if (k === 0) return out.reverse();
        const from = trace.walkedFrom[k * S + s];
        if (from >= 0) {
          out.push({ walk: tau[k * S + s] - ride[k * S + from], from, to: s });
          s = from; onlyRide = true;
          continue;
        }
      }
      const at = k * S + s;
      if (ride[at] >= INF) return [];
      const p = trace.pattern[at], trip = trace.trip[at], board = trace.board[at], alight = trace.alight[at];
      const len = tt.patStart[p + 1] - tt.patStart[p], prof = tt.profStart[p] + tt.tripProfile[trip] * len;
      out.push({ ride: { pattern: p, trip, board, alight, departs: tt.tripTime[trip] + tt.depart[prof + board], arrives: ride[at] } });
      s = tt.patStop[tt.patStart[p] + board];
      k--; onlyRide = false;
    }
  }

  /** Waktu tiba dengan kendaraan, tanpa jalan kaki sesudahnya: hanya dari sini orang boleh berjalan ke tujuan. */
  get rideBest(): Int32Array { return this.ride.subarray(this.tt.stops * ROUNDS); }
}
