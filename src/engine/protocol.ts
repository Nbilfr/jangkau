/** Bentuk operasi yang boleh masuk, diperiksa server sebelum disimpan. */
import { z } from 'zod';
import manifest from './manifest.json' with { type: 'json' };
import { LIMITS } from './limits.ts';
import type { Op } from './scenario.ts';

const lines = new Set(manifest.jalur), stations = new Set(manifest.stasiun);

const line = z.string().refine((k) => lines.has(k), 'jalur tidak dikenal');
const text = (max: number) => z.string().trim().max(max).refine((s) => !/[\u0000-\u001f\u007f]/.test(s), 'karakter kendali');
const headway = z.number().int().min(LIMITS.headway[0]).max(LIMITS.headway[1]);
const id = z.string().regex(/^[a-z0-9]{6,12}$/);
const point = z.union([
  z.strictObject({ stop: z.string().regex(/^(rel|bus|pengumpan):[\w-]{1,24}$/) }),
  z.strictObject({ lat: z.number().min(2.6).max(3.5), lon: z.number().min(101.2).max(102.1) }),
]);

export const opSchema = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('jalur'), line, closed: z.boolean() }),
  z.strictObject({ type: z.literal('selang'), line, seconds: headway.nullable() }),
  z.strictObject({ type: z.literal('stasiun'), station: z.string().refine((k) => stations.has(k), 'stasiun tidak dikenal'), closed: z.boolean() }),
  z.strictObject({ type: z.literal('tambah'), line: z.strictObject({
    id, name: text(40).min(1), color: z.string().regex(/^#[0-9a-f]{6}$/), points: z.array(point).min(2).max(LIMITS.points), headway, speed: z.number().min(LIMITS.speed[0]).max(LIMITS.speed[1]),
  }) }),
  z.strictObject({ type: z.literal('hapus'), id }),
  z.strictObject({ type: z.literal('judul'), title: text(LIMITS.title) }),
]) satisfies z.ZodType<Op>;

export const envelopeSchema = z.strictObject({ id: z.uuid(), op: opSchema });
