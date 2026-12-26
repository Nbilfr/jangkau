import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { LIMITS, type Envelope, type Logged } from '../engine/limits.ts';
import type { Db, Sql } from './db.ts';

export class Refused extends Error {
  readonly status: 400 | 403 | 404 | 409 | 429;
  constructor(status: Refused['status'], message: string) { super(message); this.status = status; }
}

const hash = (key: string) => createHash('sha256').update(key).digest();
const ALPHABET = '23456789abcdefghjkmnpqrstuvwxyz';
/** Undian ditolak bila melewati kelipatan 31, supaya semua huruf berpeluang sama. */
function shortId(length: number) {
  let out = '';
  while (out.length < length) for (const b of randomBytes(16)) if (b < 248 && out.length < length) out += ALPHABET[b % 31];
  return out;
}

const SINCE = 'select urut, id, isi as op from operasi where skenario = $1 and urut > $2 order by urut';

/**
 * Menambahkan operasi di ujung log.
 * Baris skenario dikunci, jadi dua orang yang menyimpan bersamaan mendapat nomor urut berbeda tanpa celah.
 * Operasi yang id-nya sudah tercatat dilewati: klien aman mengirim ulang setelah koneksi putus.
 */
async function append(tx: Sql, id: string, ops: readonly Envelope[]) {
  const [row] = await tx.query<{ urut: number }>('select urut from skenario where id = $1 for update', [id]);
  const known = new Set((await tx.query<{ id: string }>('select id from operasi where skenario = $1 and id = any($2::uuid[])', [id, ops.map((o) => o.id)])).map((r) => r.id));
  const fresh = ops.filter((o) => { const seen = known.has(o.id); known.add(o.id); return !seen; });
  if (!fresh.length) return;
  if (row.urut + fresh.length > LIMITS.log) throw new Refused(409, 'Riwayat skenario ini sudah penuh. Buat salinannya untuk melanjutkan.');
  await tx.query(
    `insert into operasi (skenario, urut, id, isi) select $1, $2 + o.n, o.id, o.isi from unnest($3::uuid[], $4::jsonb[]) with ordinality as o(id, isi, n)`,
    [id, row.urut, fresh.map((o) => o.id), fresh.map((o) => JSON.stringify(o.op))],
  );
  await tx.query('update skenario set urut = urut + $2 where id = $1', [id, fresh.length]);
}

export class Store {
  private readonly db: Db;
  constructor(db: Db) { this.db = db; }

  async create(ops: readonly Envelope[], from: string | null) {
    const id = shortId(10), key = randomBytes(24).toString('base64url');
    return this.db.transaction(async (tx) => {
      if (from && !(await tx.query('select 1 from skenario where id = $1', [from])).length) throw new Refused(404, 'Skenario asal tidak ditemukan.');
      await tx.query('insert into skenario (id, kunci_hash, asal) values ($1, $2, $3)', [id, hash(key), from]);
      await append(tx, id, ops);
      return { id, key, ops: await tx.query<Logged>(SINCE, [id, 0]) };
    });
  }

  async since(id: string, after: number): Promise<{ urut: number; ops: Logged[] }> {
    const [row] = await this.db.query<{ urut: number }>('select urut from skenario where id = $1', [id]);
    if (!row) throw new Refused(404, 'Skenario tidak ditemukan.');
    const ops = row.urut > after ? await this.db.query<Logged>(SINCE, [id, after]) : [];
    return { urut: ops.at(-1)?.urut ?? row.urut, ops };
  }

  async push(id: string, key: string, ops: readonly Envelope[], after: number) {
    return this.db.transaction(async (tx) => {
      const [row] = await tx.query<{ kunci_hash: Uint8Array }>('select kunci_hash from skenario where id = $1', [id]);
      if (!row) throw new Refused(404, 'Skenario tidak ditemukan.');
      if (!timingSafeEqual(hash(key), row.kunci_hash)) throw new Refused(403, 'Tautan ini hanya untuk melihat.');
      await append(tx, id, ops);
      return { ops: await tx.query<Logged>(SINCE, [id, after]) };
    });
  }

  /** Penghitung jendela tetap di database, karena proses server bisa lebih dari satu. */
  async spend(bucket: string, max: number, seconds: number) {
    const window = Math.floor(Date.now() / 1000 / seconds);
    const [row] = await this.db.query<{ jumlah: number }>(
      'insert into kuota (ember, jendela, jumlah) values ($1, $2, 1) on conflict (ember, jendela) do update set jumlah = kuota.jumlah + 1 returning jumlah', [bucket, window]);
    if (row.jumlah === 1) await this.db.query('delete from kuota where ember = $1 and jendela < $2', [bucket, window]);
    if (row.jumlah > max) throw new Refused(429, 'Terlalu banyak permintaan. Coba lagi sebentar lagi.');
  }
}
