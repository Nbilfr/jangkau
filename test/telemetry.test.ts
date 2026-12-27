import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import type { ReadableSpan } from '@opentelemetry/sdk-trace-node';
import { createApp } from '../src/server/app.ts';
import { embedded, migrate, traced, type Db } from '../src/server/db.ts';
import { Store } from '../src/server/store.ts';
import { createTelemetry } from '../src/server/telemetry.ts';
import { network } from './bantu.ts';

const got: ReadableSpan[] = []; let db: Db, app: ReturnType<typeof createApp>;
const telemetry = createTelemetry({ service: 'jangkau', exporter: { export: (spans, done) => { got.push(...spans); done({ code: 0 }); }, shutdown: async () => undefined } });
before(async () => { db = await embedded(); await migrate(db); const net = network(); app = createApp({ store: new Store(traced(db, telemetry)), telemetry, network: async () => net, clientIp: () => '203.0.113.9', salt: 'uji' }); });
after(() => db.close());

test('jejak berisi pola rute dan nama kueri, bukan id skenario, kunci, atau isinya', async () => {
  const made = await app.request('/api/skenario', { method: 'POST', body: '{"ops":[]}' }); assert.equal(made.status, 201); const s = await made.json() as { id: string; key: string };
  assert.equal((await app.request(`/api/skenario/${s.id}?sejak=0`)).status, 200); assert.equal((await app.request('/api/wp-login.php')).status, 404); assert.equal((await app.request('/api/skenario', { method: 'POST', body: 'rusak' })).status, 400);
  await telemetry.flush(); const roots = got.filter((x) => !x.parentSpanContext);
  assert.deepEqual(roots.map((x) => `${x.name} ${x.attributes['http.response.status_code']}`), ['POST /api/skenario 201', 'GET /api/skenario/:id 200', 'GET rute tidak dikenal 404', 'POST /api/skenario 400']);
  assert.ok(got.some((x) => x.name === 'INSERT skenario' && x.parentSpanContext?.spanId === roots[0].spanContext().spanId));
  const text = JSON.stringify(got.map((x) => [x.name, x.attributes, x.status, x.resource.attributes])); for (const secret of [s.id, s.key, '203.0.113.9', 'wp-login', 'sejak']) assert.ok(!text.includes(secret), secret);
});
