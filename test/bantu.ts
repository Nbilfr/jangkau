import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import manifest from '../src/engine/manifest.json' with { type: 'json' };
import { decode, type Network } from '../src/engine/network.ts';
export function network(): Network {
  const b = gunzipSync(readFileSync(new URL(`../public/jaringan/${manifest.hash}.jngk`, import.meta.url)));
  return decode(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer, manifest.hash);
}
/** Acak tapi bisa diulang (mulberry32). */
export function random(seed: number) {
  return () => { seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
export const findStop = (net: Network, key: string) => { const i = net.stopKey.indexOf(key); if (i < 0) throw new Error(key); return i; };
