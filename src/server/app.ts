import { createHash } from 'node:crypto';
import { context } from '@opentelemetry/api';
import { Hono, type Context } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { routePath } from 'hono/route';
import { z } from 'zod';
import { project, type Network } from '../engine/network.ts';
import { BOUNDS, LIMITS } from '../engine/limits.ts';
import { envelopeSchema } from '../engine/protocol.ts';
import { areaKm2, gridFor, Reach } from '../engine/reach.ts';
import { build, EMPTY, isBaseline, reduce } from '../engine/scenario.ts';
import { Refused, Store } from './store.ts';
import type { Telemetry } from './telemetry.ts';

const ID = /^[2-9a-z]{10}$/;
const batch = z.array(envelopeSchema).max(LIMITS.batch);
const createBody = z.strictObject({ ops: z.array(envelopeSchema).max(LIMITS.log), asal: z.string().regex(ID).nullable().default(null) });
const pushBody = z.strictObject({ ops: batch, sejak: z.number().int().min(0) });
const reachQuery = z.object({
  lat: z.coerce.number().min(BOUNDS.lat[0]).max(BOUNDS.lat[1]), lon: z.coerce.number().min(BOUNDS.lon[0]).max(BOUNDS.lon[1]),
  jam: z.coerce.number().int().min(5).max(23).default(8), hari: z.enum(['kerja', 'minggu']).default('kerja'), skenario: z.string().regex(ID).optional(),
});

function parse<T>(schema: z.ZodType<T>, value: unknown): T {
  const r = schema.safeParse(value);
  if (r.success) return r.data;
  const issue = r.error.issues[0];
  throw new Refused(400, `Isi permintaan tidak sah: ${issue.path.join('.') || 'isi'} (${issue.message})`);
}

export interface Deps { store: Store; network: () => Promise<Network>; clientIp: (c: Context) => string; salt: string; telemetry?: Telemetry }

export function createApp({ store, network, clientIp, salt, telemetry }: Deps) {
  const app = new Hono().basePath('/api');
  const id = (c: Context) => { const v = c.req.param('id') ?? ''; if (!ID.test(v)) throw new Refused(404, 'Skenario tidak ditemukan.'); return v; };
  const json = async (c: Context) => { try { return await c.req.json(); } catch { throw new Refused(400, 'Isi permintaan bukan JSON.'); } };
  // Alamat IP tidak disimpan, hanya sidik bergaram untuk menghitung kuota.
  const spend = (c: Context, what: string, max: number, seconds: number) => store.spend(`${what}:${createHash('sha256').update(salt + clientIp(c)).digest('base64url').slice(0, 16)}`, max, seconds);

  if (telemetry) app.use(async (c, next) => {
    const request = telemetry.start(c.req.method);
    try { await (request.context ? context.with(request.context, next) : next()); }
    finally { const route = routePath(c, -1); request.end(route.includes('*') ? undefined : route, c.res.status); }
  });
  app.use(bodyLimit({ maxSize: 512 * 1024, onError: (c) => c.json({ pesan: 'Permintaan terlalu besar.' }, 413) }));
  app.use(async (c, next) => { await next(); if (!c.res.headers.has('Cache-Control')) c.header('Cache-Control', 'no-store'); });
  app.onError((e, c) => {
    if (e instanceof Refused) return c.json({ pesan: e.message }, e.status);
    console.error(e);
    return c.json({ pesan: 'Server sedang bermasalah. Coba lagi.' }, 500);
  });
  app.notFound((c) => c.json({ pesan: 'Alamat tidak ada.' }, 404));

  app.post('/skenario', async (c) => {
    const body = parse(createBody, await json(c));
    await spend(c, 'buat', 20, 3600);
    return c.json(await store.create(body.ops, body.asal), 201);
  });

  app.get('/skenario/:id', async (c) => {
    const after = Math.max(0, Number.parseInt(c.req.query('sejak') ?? '0', 10) || 0);
    return c.json(await store.since(id(c), after));
  });

  app.post('/skenario/:id/operasi', async (c) => {
    const body = parse(pushBody, await json(c));
    await spend(c, 'ubah', 240, 60);
    return c.json(await store.push(id(c), c.req.header('X-Kunci') ?? '', body.ops, body.sejak));
  });

  app.get('/jangkauan', async (c) => {
    const q = parse(reachQuery, c.req.query());
    await spend(c, 'hitung', 30, 60);
    const net = await network(), grid = gridFor(net.x, net.y, 125), [x, y] = project(net, q.lat, q.lon);
    const state = q.skenario ? (await store.since(q.skenario, 0)).ops.reduce((s, o) => reduce(s, o.op), EMPTY) : EMPTY;
    const areas = (s: typeof state) => { const f = new Reach(build(net, s, q.hari), grid).field(x, y, q.jam, 12); return Object.fromEntries([15, 30, 45, 60].map((m) => [m, +areaKm2(f, grid.cell, m * 60).toFixed(1)])); };
    const now = areas(EMPTY);
    return c.json({ jaringan: net.hash, jam: q.jam, hari: q.hari, satuan: 'km2', jadwalAsli: now, ...(q.skenario ? { skenario: isBaseline(state) ? now : areas(state) } : {}) });
  });
  return app;
}
