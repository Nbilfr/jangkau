import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from 'react';
import { project, stopIndex, unproject, type Day } from '../engine/network.ts';
import { areaKm2, gridFor, type Journey } from '../engine/reach.ts';
import { isBaseline, type NewLine, type Point } from '../engine/scenario.ts';
import { Engine, type City, type Fields } from './engine.ts';
import { minutes } from './format.ts';
import { MapView, type Draft } from './map.ts';
import { JourneyCard, Panel, Ruler, type Place } from './Panel.tsx';
import { Doc, type Transport } from './sync.ts';

const CELL = 125, START = 'mrt:MRT12';
const COLORS = ['#6b2fb3', '#00857c', '#b0106a', '#5a6b00', '#0b4f9e', '#8a4b00'];

const send: Transport = async (path, init) => {
  const r = await fetch(`/api${path}`, init ? { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Kunci': init.key ?? '' }, body: JSON.stringify(init.body) } : { cache: 'no-store' });
  return { status: r.status, body: await r.json().catch(() => null) };
};

const saved = { get: (k: string) => { try { return localStorage.getItem(k); } catch { return null; } }, set: (k: string, v: string) => { try { localStorage.setItem(k, v); } catch { /* mode privat */ } } };

function fromAddress() {
  const q = new URLSearchParams(location.search), n = (k: string, lo: number, hi: number, or: number) => { const v = Number(q.get(k) ?? NaN); return v >= lo && v <= hi ? v : or; };
  const di = q.get('di')?.split(',').map(Number);
  return { at: di?.length === 2 && di.every(Number.isFinite) ? di as [number, number] : null, hour: Math.round(n('jam', 5, 23, 8)), limit: Math.round(n('mnt', 10, 60, 45)), day: (q.get('hari') === 'minggu' ? 'minggu' : 'kerja') as Day };
}

export function App() {
  const [engine, setEngine] = useState<Engine | null>(null), [failed, setFailed] = useState('');
  useEffect(() => { Engine.load().then(setEngine, (e: Error) => setFailed(e.message)); }, []);
  if (failed) return <main className="stop"><h1>Peta tidak bisa dibuka</h1><p>{failed}</p><button onClick={() => location.reload()}>Coba lagi</button></main>;
  if (!engine) return (
    <div className="app" aria-busy="true">
      <header><a className="mark" href="/">Jangkau</a></header>
      <div className="map"><p className="notice" role="status">Mengambil jadwal Jabodetabek…</p></div>
      <div className="ruler" />
      <aside className="panel"><section className="sum"><p className="big">… km²</p><p>Sejauh mana kereta dan bus membawa Anda dari satu titik di Jabodetabek.</p></section></aside>
    </div>
  );
  return <Studio engine={engine} />;
}

function Studio({ engine }: { engine: Engine }) {
  const { net } = engine, first = useMemo(fromAddress, []);
  const grid = useMemo(() => gridFor(net.x, net.y, CELL), [net]);
  const [, redraw] = useReducer((n: number) => n + 1, 0);
  const [doc] = useState(() => new Doc(send, redraw));
  const [day, setDay] = useState(first.day), [hour, setHour] = useState(first.hour), [limit, setLimit] = useState(first.limit);
  const [origin, setOrigin] = useState<[number, number]>(() => { if (first.at) return project(net, ...first.at); const i = net.stopKey.indexOf(START); return [net.x[i], net.y[i]]; });
  const [target, setTarget] = useState<[number, number] | null>(null);
  const [route, setRoute] = useState<{ base: Journey | null; now: Journey | null } | null>(null);
  const [fields, setFields] = useState<Fields | null>(null);
  const [draft, setDraft] = useState<{ points: { at: [number, number]; point: Point }[]; color: string } | null>(null);
  const [city, setCity] = useState<{ data: City; limit: number } | null>(null), [progress, setProgress] = useState<number | null>(null);
  const [notice, setNotice] = useState(''), [crash, setCrash] = useState('');
  const box = useRef<HTMLDivElement>(null), under = useRef<HTMLCanvasElement>(null), over = useRef<HTMLCanvasElement>(null), tip = useRef<HTMLDivElement>(null);
  const map = useRef<MapView | null>(null), cursor = useRef<[number, number] | null>(null);
  const state = doc.view;
  const say = useCallback((text: string) => { setNotice(text); }, []);
  useEffect(() => { if (!notice) return; const t = setTimeout(() => setNotice(''), 4500); return () => clearTimeout(t); }, [notice]);

  /* Membuka skenario dari alamat. Kunci ubah ada di bagian #, yang tidak pernah dikirim ke server web. */
  useEffect(() => {
    const id = /^\/s\/([2-9a-z]{10})$/.exec(location.pathname)?.[1];
    if (!id) return;
    const key = new URLSearchParams(location.hash.slice(1)).get('kunci') ?? saved.get(`kunci:${id}`) ?? '';
    doc.open(id, key).then(() => { if (key) saved.set(`kunci:${id}`, key); if (location.hash) history.replaceState(null, '', location.pathname + location.search); }, (e: Error) => say(e.message));
  }, [doc, say]);

  useEffect(() => {
    const beat = () => { if (doc.id && document.visibilityState === 'visible') void doc.sync(); };
    const timer = setInterval(beat, 3000); document.addEventListener('visibilitychange', beat); addEventListener('online', beat);
    const leave = (e: BeforeUnloadEvent) => { if (doc.unsent) e.preventDefault(); }; addEventListener('beforeunload', leave);
    return () => { clearInterval(timer); document.removeEventListener('visibilitychange', beat); removeEventListener('online', beat); removeEventListener('beforeunload', leave); };
  }, [doc]);
  useEffect(() => { if (doc.problem) { say(doc.problem); doc.problem = null; } });

  useEffect(() => {
    const [lat, lon] = unproject(net, ...origin);
    const t = setTimeout(() => history.replaceState(null, '', `${location.pathname}?${new URLSearchParams({ di: `${lat.toFixed(4)},${lon.toFixed(4)}`, jam: `${hour}`, mnt: `${limit}`, ...(day === 'minggu' ? { hari: day } : {}) })}${location.hash}`), 250);
    return () => clearTimeout(t);
  }, [net, origin, hour, limit, day]);

  /* Judul tidak mengubah perjalanan, jadi tidak ikut memicu hitung ulang. */
  const signature = JSON.stringify([[...state.closedLines].sort(), [...state.closedStations].sort(), [...state.headways].sort(), state.added]);
  const jobs = useRef<{ busy: boolean; next: { at: [number, number]; n: number } | null }>({ busy: false, next: null });
  const hourNow = useRef(hour); hourNow.current = hour;
  const compute = useCallback((at: [number, number], n: number) => {
    // Paling banyak satu hitungan berjalan; hanya permintaan terakhir yang menunggu.
    const q = jobs.current; q.next = { at, n };
    if (q.busy) return;
    q.busy = true;
    void (async () => {
      while (q.next) { const job = q.next; q.next = null; try { setFields(await engine.field(...job.at, hourNow.current, job.n)); } catch (e) { say((e as Error).message); } }
      q.busy = false;
    })();
  }, [engine, say]);
  const dragging = useRef(false);

  useEffect(() => { engine.setScenario(state, day); setCity(null); setProgress(null); }, [engine, signature, day]); // eslint-disable-line
  useEffect(() => { compute(origin, dragging.current ? 1 : 12); }, [compute, origin, signature, day, hour]);
  useEffect(() => { setCity(null); }, [hour, limit]);
  useEffect(() => {
    if (!target) { setRoute(null); return; }
    let live = true; const t = setTimeout(() => engine.journey(origin, target, hour).then((r) => { if (live) setRoute(r); }, () => {}), 60);
    return () => { live = false; clearTimeout(t); };
  }, [engine, origin, target, hour, signature, day]);

  /* Peta */
  useEffect(() => {
    try { map.current = new MapView(box.current!, under.current!, over.current!, net, grid); map.current.center(...origin); if (import.meta.env.DEV || location.search.includes('uji')) (window as any).peta = map.current; void document.fonts.load('700 13px "Overpass Variable"').then(() => map.current?.render()); }
    catch (e) { setCrash((e as Error).message); }
  }, [net, grid]); // eslint-disable-line
  useEffect(() => { if (fields) map.current?.setFields(fields.base, fields.now); }, [fields]);
  const byKey = useMemo(() => stopIndex(net), [net]);
  const locate = useCallback((p: Point): [number, number] | null => { if ('stop' in p) { const i = byKey.get(p.stop); return i === undefined ? null : [net.x[i], net.y[i]]; } return project(net, p.lat, p.lon); }, [byKey, net]);
  const added = useMemo(() => state.added.map((l) => ({ color: l.color, points: l.points.flatMap((p) => { const at = locate(p); return at ? [at] : []; }) })), [state.added, locate]);
  const change = useMemo(() => (city ? { points: city.data.points, change: city.data.now.map((v, i) => (city.data.base[i] ? v / city.data.base[i] - 1 : 0)) } : null), [city]);
  const paint = useCallback(() => {
    const m = map.current; if (!m) return;
    const d: Draft | null = draft && { points: draft.points.map((p) => p.at), color: draft.color, cursor: cursor.current };
    m.scene = { state, limit: limit * 60, origin, target, draft: d, added, city: change }; m.render();
  }, [state, limit, origin, target, draft, added, change]);
  useEffect(paint, [paint]);

  const pick = useCallback((px: number, py: number, radius: number): { at: [number, number]; point: Point } => {
    const m = map.current!, s = m.stationNear(px, py, radius);
    if (s) return { at: [s.x, s.y], point: { stop: s.key } };
    const at = m.toWorld(px, py), [lat, lon] = unproject(net, ...at);
    return { at, point: { lat: +lat.toFixed(5), lon: +lon.toFixed(5) } };
  }, [net]);

  /* Penunjuk: geser peta, geser titik awal, cubit untuk zoom, klik untuk tujuan atau titik jalur baru. */
  const fingers = useRef(new Map<number, [number, number]>()), gesture = useRef<{ kind: 'peta' | 'awal'; moved: number } | null>(null);
  const local = (e: { clientX: number; clientY: number }): [number, number] => { const r = box.current!.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top]; };
  const down = (e: React.PointerEvent) => {
    if (e.button || !map.current) return;
    const p = local(e); over.current!.setPointerCapture(e.pointerId); fingers.current.set(e.pointerId, p);
    const [ox, oy] = map.current.toScreen(...origin), onOrigin = !draft && Math.hypot(ox - p[0], oy - p[1]) < (e.pointerType === 'touch' ? 28 : 18);
    if (fingers.current.size === 1) gesture.current = { kind: onOrigin ? 'awal' : 'peta', moved: 0 }; else gesture.current = { kind: 'peta', moved: 99 };
    dragging.current = gesture.current.kind === 'awal';
  };
  const move = (e: React.PointerEvent) => {
    const m = map.current; if (!m) return;
    const p = local(e), old = fingers.current.get(e.pointerId), g = gesture.current;
    if (!old || !g) { hover(p, e.pointerType); return; }
    if (fingers.current.size === 2) {
      const other = [...fingers.current].find(([id]) => id !== e.pointerId)![1], before = Math.hypot(old[0] - other[0], old[1] - other[1]), now = Math.hypot(p[0] - other[0], p[1] - other[1]);
      if (before > 1) m.zoomAt((p[0] + other[0]) / 2, (p[1] + other[1]) / 2, now / before);
      m.panBy((p[0] - old[0]) / 2, (p[1] - old[1]) / 2);
    } else {
      g.moved += Math.hypot(p[0] - old[0], p[1] - old[1]);
      if (g.kind === 'awal') { if (g.moved > 3) setOrigin(m.toWorld(...p)); } else if (g.moved > 5) m.panBy(p[0] - old[0], p[1] - old[1]);
    }
    fingers.current.set(e.pointerId, p); if (tip.current) tip.current.hidden = true;
  };
  const up = (e: React.PointerEvent, cancelled = false) => {
    const p = fingers.current.get(e.pointerId), g = gesture.current;
    fingers.current.delete(e.pointerId);
    if (fingers.current.size || !g || !p) return;
    gesture.current = null;
    if (tip.current) tip.current.hidden = true;
    if (g.kind === 'awal') { dragging.current = false; if (g.moved > 3) compute(origin, 12); return; }
    if (cancelled || g.moved > 5) return;
    const hit = pick(p[0], p[1], e.pointerType === 'touch' ? 20 : 12);
    if (!draft) { setTarget(hit.at); return; }
    const last = draft.points.at(-1);
    if (last && last.at[0] === hit.at[0] && last.at[1] === hit.at[1]) return;
    if (draft.points.length >= 40) { say('Satu jalur paling banyak 40 titik.'); return; }
    setDraft({ ...draft, points: [...draft.points, hit] });
  };
  const hover = (p: [number, number], type: string) => {
    const m = map.current!, el = tip.current; if (type === 'touch' || !el || !fields) return;
    const at = m.toWorld(...p);
    if (draft) { cursor.current = pick(p[0], p[1], 12).at; paint(); el.hidden = true; return; }
    const i = Math.floor((at[0] - grid.x0) / grid.cell), j = Math.floor((at[1] - grid.y0) / grid.cell), f = fields.now ?? fields.base, t = i < 0 || j < 0 || i >= grid.w || j >= grid.h ? 5400 : f[j * grid.w + i];
    const s = m.stationNear(p[0], p[1], 12), [ox, oy] = m.toScreen(...origin), grab = Math.hypot(ox - p[0], oy - p[1]) < 18;
    over.current!.style.cursor = grab ? 'grab' : 'crosshair';
    el.textContent = grab ? 'Geser titik awal' : `${s ? `${s.name}, ` : ''}${t < 4500 ? minutes(t) : 'lebih dari 75 mnt'}`;
    el.hidden = false; el.style.transform = `translate(${Math.min(p[0] + 14, box.current!.clientWidth - el.offsetWidth - 6)}px, ${Math.max(6, p[1] - 34)}px)`;
  };
  useEffect(() => {
    const el = over.current!, wheel = (e: WheelEvent) => { e.preventDefault(); map.current?.zoomAt(...local(e), Math.exp(-e.deltaY * (e.deltaMode ? 0.05 : 0.0016))); };
    el.addEventListener('wheel', wheel, { passive: false }); return () => el.removeEventListener('wheel', wheel);
  }, []);
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement).matches('input, select, textarea')) return;
      if (e.key === 'Escape') { if (draft) setDraft(null); else setTarget(null); }
      if (e.key === 'Backspace' && draft) setDraft({ ...draft, points: draft.points.slice(0, -1) });
      if (e.key.toLowerCase() === 'z' && (e.ctrlKey || e.metaKey) && !draft) { e.preventDefault(); doc.undo(); }
    };
    addEventListener('keydown', key); return () => removeEventListener('keydown', key);
  }, [doc, draft]);

  const go = (p: Place) => { setOrigin([p.x, p.y]); setTarget(null); map.current?.center(p.x, p.y); };
  const nearest = useMemo(() => { let best = 0, near = Infinity; for (let i = 0; i < net.x.length; i++) { const d = Math.hypot(net.x[i] - origin[0], net.y[i] - origin[1]) - (net.station[i] >= 0 ? 250 : 0); if (d < near) { near = d; best = i; } } return net.stopName[best]; }, [net, origin]);
  const areas = useMemo(() => (fields ? { base: areaKm2(fields.base, CELL, limit * 60), now: fields.now ? areaKm2(fields.now, CELL, limit * 60) : null } : null), [fields, limit]);

  const share = async (edit: boolean) => {
    try {
      if (doc.mode === 'lokal') { await doc.publish(); saved.set(`kunci:${doc.id}`, doc.editKey); history.replaceState(null, '', `/s/${doc.id}${location.search}`); }
      const url = `${location.origin}/s/${doc.id}${location.search}${edit ? `#kunci=${doc.editKey}` : ''}`;
      await navigator.clipboard.writeText(url).then(() => say(edit ? 'Tautan ubah disalin. Siapa pun yang memilikinya bisa mengubah skenario ini.' : 'Tautan lihat disalin.'), () => say(url));
    } catch (e) { say((e as Error).message); }
  };
  const copy = async () => { try { await doc.publish(); saved.set(`kunci:${doc.id}`, doc.editKey); history.replaceState(null, '', `/s/${doc.id}${location.search}`); say('Salinan dibuat. Sekarang Anda bisa mengubahnya.'); } catch (e) { say((e as Error).message); } };
  const finish = (l: Pick<NewLine, 'name' | 'headway' | 'speed'>) => { if (!draft) return; doc.apply({ type: 'tambah', line: { ...l, id: Math.random().toString(36).slice(2, 10).padEnd(8, '0'), color: draft.color, points: draft.points.map((p) => p.point) } }); setDraft(null); };
  const runCity = async () => { setProgress(0); try { const data = await engine.city(hour, limit * 60, setProgress); if (data) { setCity({ data, limit }); } } catch (e) { say((e as Error).message); } setProgress(null); };
  const stationKey = target && map.current ? map.current.stationNear(...map.current.toScreen(...target), 3)?.key ?? null : null;

  return (
    <div className="app">
      <header>
        <a className="mark" href="/">Jangkau</a>
        {doc.mode === 'lihat' ? <span className="title">{state.title || 'Skenario tanpa judul'}</span>
          : <input className="title" key={state.title} aria-label="Judul skenario" placeholder="Beri judul skenario ini" maxLength={80} defaultValue={state.title} onBlur={(e) => { const title = e.target.value.trim(); if (title !== state.title) doc.apply({ type: 'judul', title }); }} onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur(); }} />}
        {doc.id && <span className={`link ${doc.link}`} role="status">{doc.mode === 'lihat' ? 'Hanya lihat' : doc.link === 'tersimpan' ? 'Tersimpan' : doc.link === 'menyimpan' ? 'Menyimpan' : 'Terputus, akan dicoba lagi'}</span>}
        <nav>
          <button disabled={!doc.canUndo} onClick={() => doc.undo()}>Urungkan</button>
          {doc.mode === 'lihat' ? <button className="main" onClick={copy}>Salin dan ubah</button> : <><button className="wide" onClick={() => share(true)}>Tautan ubah</button><button className="main" onClick={() => share(false)}>Bagikan</button></>}
        </nav>
      </header>
      <div className="map" ref={box}>
        <canvas ref={under} aria-hidden="true" />
        <canvas ref={over} aria-label="Peta jangkauan. Klik untuk memilih tujuan, geser titik hitam untuk memindahkan titik awal." onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={(e) => up(e, true)} onPointerLeave={() => { if (tip.current) tip.current.hidden = true; }} />
        <div className="tip" ref={tip} hidden />
        <div className="zoom"><button aria-label="Perbesar" onClick={() => map.current?.zoom(1.5)}>+</button><button aria-label="Perkecil" onClick={() => map.current?.zoom(1 / 1.5)}>−</button></div>
        {(fields?.now || change) && <ul className="legend">{change ? <><li><i className="sq" />Jangkauan menyusut</li><li><i className="ci" />Jangkauan meluas</li></> : <><li><i className="lost" />Tidak lagi terjangkau</li><li><i className="won" />Jadi terjangkau</li></>}</ul>}
        {crash && <div className="stop"><p>{crash}</p></div>}
        {notice && <p className="notice" role="status">{notice}</p>}
      </div>
      {target && !draft && <JourneyCard route={route} hasScenario={!isBaseline(state)} readOnly={doc.mode === 'lihat'} station={stationKey ? { key: stationKey, closed: state.closedStations.has(stationKey) } : null}
        onToggleStation={(k, closed) => doc.apply({ type: 'stasiun', station: k, closed })} onStart={() => { setOrigin(target); setTarget(null); }} onClose={() => setTarget(null)} />}
      <Ruler value={limit} onChange={setLimit} />
      <Panel {...{ net, state, areas, limit, day, hour, nearest, progress }} readOnly={doc.mode === 'lihat'} city={city?.data ?? null} setDay={setDay} setHour={setHour} apply={(op) => doc.apply(op)} go={go} runCity={runCity} closeCity={() => setCity(null)}
        draft={draft ? draft.points.length : null} startDraft={() => { setTarget(null); setCity(null); cursor.current = null; setDraft({ points: [], color: COLORS[state.added.length % COLORS.length] }); }} cancelDraft={() => setDraft(null)} finishDraft={finish} />
    </div>
  );
}
