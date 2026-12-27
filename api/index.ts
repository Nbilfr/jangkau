import { createApp } from '../src/server/app.ts';
import { postgres, traced } from '../src/server/db.ts';
import { network } from '../src/server/network.ts';
import { Store } from '../src/server/store.ts';
import { createTelemetry } from '../src/server/telemetry.ts';

const url = process.env.DATABASE_URL;
if (!url) throw new Error('DATABASE_URL belum diisi');
const telemetry = createTelemetry({ service: 'jangkau', home: { site: 'jangkau-indol.vercel.app', telusur: 'https://telusur-ivory.vercel.app/api/v1/traces' } });
const app = createApp({ store: new Store(traced(await postgres(url), telemetry)), telemetry, network, clientIp: (c) => c.req.header('x-real-ip') ?? 'tidak-diketahui', salt: process.env.VERCEL_PROJECT_ID ?? 'jangkau' });
const handle = (r: Request) => app.fetch(r);
export { handle as GET, handle as POST };
