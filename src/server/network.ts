import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import manifest from '../engine/manifest.json' with { type: 'json' };
import { gunzipSync } from 'node:zlib';
import { decode, type Network } from '../engine/network.ts';

let loaded: Promise<Network> | undefined;
export function network(): Promise<Network> {
  loaded ??= readFile(join(process.cwd(), 'public', 'jaringan', `${manifest.hash}.jngk`)).then((f) => { const b = gunzipSync(f); return decode(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer, manifest.hash); });
  loaded.catch(() => { loaded = undefined; });
  return loaded;
}
