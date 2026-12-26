import { readFileSync } from 'node:fs';
import { unzipSync } from 'fflate';

export type Row = Record<string, string>;

/** CSV menurut RFC 4180: kutip ganda, koma dan baris baru di dalam kutip, CRLF, LF, atau CR saja. */
export function parseCsv(text: string): Row[] {
  const rows: string[][] = [];
  let row: string[] = [], cell = '', quoted = false;
  const src = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  const endRow = () => { row.push(cell); cell = ''; if (row.length > 1 || row[0] !== '') rows.push(row); row = []; };
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (quoted) {
      if (c !== '"') cell += c;
      else if (src[i + 1] === '"') { cell += '"'; i++; }
      else quoted = false;
    } else if (c === '"') quoted = true;
    else if (c === ',') { row.push(cell); cell = ''; }
    else if (c === '\n') endRow();
    else if (c === '\r') { if (src[i + 1] === '\n') i++; endRow(); }
    else cell += c;
  }
  if (quoted) throw new Error('CSV berakhir di dalam kutip');
  if (cell !== '' || row.length) endRow();
  const [head, ...body] = rows;
  return body.map((r) => Object.fromEntries(head.map((h, i) => [h.trim(), (r[i] ?? '').trim()])));
}

/** Jam GTFS boleh lewat 24:00:00 untuk perjalanan yang melewati tengah malam. */
export function seconds(text: string): number {
  const m = /^(\d{1,2}):([0-5]\d):([0-5]\d)$/.exec(text);
  if (!m) throw new Error(`Jam tidak sah: "${text}"`);
  return +m[1] * 3600 + +m[2] * 60 + +m[3];
}

export interface Feed { file: string; table(name: string): Row[] }

export function openFeed(path: string): Feed {
  // Arsip Prasarana memuat folder __MACOSX berisi salinan metadata dengan nama berkas yang sama.
  const files = unzipSync(readFileSync(path), { filter: (f) => !f.name.startsWith('__MACOSX/') && f.name.endsWith('.txt') });
  return {
    file: path,
    table: (name) => (files[`${name}.txt`] ? parseCsv(new TextDecoder('utf-8', { fatal: true }).decode(files[`${name}.txt`])) : []),
  };
}

const DAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];

/** Layanan yang berjalan pada satu tanggal, termasuk pengecualian di calendar_dates. */
export function servicesOn(feed: Feed, date: string): Set<string> {
  const weekday = DAYS[new Date(`${date.slice(0, 4)}-${date.slice(4, 6)}-${date.slice(6)}T00:00:00Z`).getUTCDay()];
  const on = new Set(feed.table('calendar').filter((c) => c[weekday] === '1' && c.start_date <= date && date <= c.end_date).map((c) => c.service_id));
  for (const e of feed.table('calendar_dates')) if (e.date === date) { if (e.exception_type === '1') on.add(e.service_id); else on.delete(e.service_id); }
  return on;
}
