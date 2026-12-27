import { useMemo, useState } from 'react';
import { isBrt, type Day, type Line, type Network } from '../engine/network.ts';
import type { Journey } from '../engine/reach.ts';
import { isBaseline, type NewLine, type Op, type State } from '../engine/scenario.ts';
import type { City } from './engine.ts';
import { clock, inkOn, km2, minutes, percent } from './format.ts';

export interface Place { name: string; detail: string; x: number; y: number }

const Badge = ({ code, color }: { code: string; color: string }) => <b className="badge" style={{ background: color, color: inkOn(color) }}>{code}</b>;

export function Ruler({ value, onChange }: { value: number; onChange: (n: number) => void }) {
  return (
    <div className="ruler" style={{ '--at': (value - 10) / 50 } as React.CSSProperties}>
      <output htmlFor="waktu">{value} menit</output>
      <div className="track">
        <input id="waktu" type="range" min={10} max={60} step={1} value={value} aria-label="Batas waktu tempuh dalam menit" onChange={(e) => onChange(+e.target.value)} />
        <div className="ticks" aria-hidden="true">{[10, 15, 20, 30, 40, 45, 50, 60].map((m) => <span key={m} style={{ left: `${(m - 10) * 2}%` }}>{m}</span>)}</div>
      </div>
    </div>
  );
}

function Steps({ j }: { j: Journey }) {
  return (
    <ol className="steps">
      {j.steps.filter((s) => s.type === 'naik' || s.seconds >= 30).map((s, i) => s.type === 'jalan'
        ? <li key={i} className="walk">Jalan kaki {minutes(s.seconds)}{s.to !== 'tujuan' && <> ke {s.to}</>}</li>
        : <li key={i}><Badge code={s.code} color={s.color} /><span>{s.from} ke {s.to}<small>{clock(s.departs)} sampai {clock(s.arrives)}, {s.hops} {s.kind === 'rel' ? 'stasiun' : 'halte'}</small></span></li>)}
    </ol>
  );
}

export function JourneyCard({ route, hasScenario, station, readOnly, onToggleStation, onStart, onClose }: {
  route: { base: Journey | null; now: Journey | null } | null; hasScenario: boolean; readOnly: boolean; station: { key: string; closed: boolean } | null;
  onToggleStation: (key: string, closed: boolean) => void; onStart: () => void; onClose: () => void;
}) {
  const j = route && (hasScenario ? route.now : route.base), took = (x: Journey | null) => (x ? minutes(x.arrives - x.departs) : 'lebih dari 75 mnt');
  return (
    <section className="journey" aria-label="Perjalanan ke titik ini">
      <button className="x" aria-label="Tutup" onClick={onClose}>×</button>
      {!route ? <p className="big">Mencari rute…</p> : <>
        <p className="big">{j ? took(j) : 'Lebih dari 75 mnt'}</p>
        {hasScenario && route.now !== route.base && took(route.base) !== took(route.now) && <p className="was">Jadwal asli: {took(route.base)}</p>}
        {j ? <Steps j={j} /> : <p>Tidak ada rute kendaraan umum yang sampai ke sini dalam 75 menit.</p>}
      </>}
      <div className="row"><button onClick={onStart}>Mulai dari sini</button>{station && !readOnly && <button onClick={() => onToggleStation(station.key, !station.closed)}>{station.closed ? 'Buka' : 'Tutup'} {isBrt(station.key) ? 'halte' : 'stasiun'}</button>}</div>
    </section>
  );
}

const HEADWAYS = [90, 120, 180, 240, 300, 420, 600, 900, 1200, 1800, 2700, 3600];
const every = (sec: number) => (sec % 60 ? `${Math.floor(sec / 60)},5 mnt` : `${sec / 60} mnt`);

function LineRow({ line, state, readOnly, apply }: { line: Line; state: State; readOnly: boolean; apply: (op: Op) => void }) {
  const closed = state.closedLines.has(line.key), set = state.headways.get(line.key);
  return (
    <li className={closed ? 'closed' : ''}>
      <Badge code={line.code} color={line.color} />
      <span className="name">{line.name}</span>
      <select aria-label={`Selang keberangkatan ${line.name || line.code}`} disabled={closed || readOnly} className={set ? 'set' : ''} value={set ?? ''} onChange={(e) => apply({ type: 'selang', line: line.key, seconds: e.target.value ? +e.target.value : null })}>
        <option value="">{line.headway ? `${every(Math.round(line.headway / 30) * 30)}, asli` : 'Jadwal asli'}</option>
        {HEADWAYS.map((s) => <option key={s} value={s}>{every(s)}</option>)}
      </select>
      <button aria-pressed={closed} disabled={readOnly} onClick={() => apply({ type: 'jalur', line: line.key, closed: !closed })}>{closed ? 'Buka' : 'Tutup'}</button>
    </li>
  );
}

function DraftForm({ count, onDone, onCancel }: { count: number; onDone: (l: Pick<NewLine, 'name' | 'headway' | 'speed'>) => void; onCancel: () => void }) {
  const [name, setName] = useState('Jalur baru'), [headway, setHeadway] = useState(300), [speed, setSpeed] = useState(40);
  return (
    <form className="draft" onSubmit={(e) => { e.preventDefault(); onDone({ name: name.trim() || 'Jalur baru', headway, speed }); }}>
      <p>{count === 0 ? 'Klik di peta untuk menaruh stasiun pertama. Klik di atas stasiun yang ada untuk menyambungkannya.' : `${count} stasiun. Klik lagi untuk melanjutkan, Backspace untuk menghapus yang terakhir.`}</p>
      <label>Nama<input value={name} maxLength={40} onChange={(e) => setName(e.target.value)} /></label>
      <label>Selang<select value={headway} onChange={(e) => setHeadway(+e.target.value)}>{HEADWAYS.map((s) => <option key={s} value={s}>{every(s)}</option>)}</select></label>
      <label>Jenis<select value={speed} onChange={(e) => setSpeed(+e.target.value)}><option value={18}>Bus, 18 km/jam</option><option value={28}>BRT, 28 km/jam</option><option value={40}>LRT, 40 km/jam</option><option value={55}>MRT, 55 km/jam</option></select></label>
      <div className="row"><button type="button" onClick={onCancel}>Batal</button><button className="main" disabled={count < 2}>Simpan jalur</button></div>
    </form>
  );
}

function CityResult({ net, city, limit, onClose }: { net: Network; city: City; limit: number; onClose: () => void }) {
  const r = useMemo(() => {
    const n = city.now.length; let base = 0, now = 0, worse = 0;
    const list = Array.from(city.now, (v, i) => { base += city.base[i]; now += v; const loss = city.base[i] ? v / city.base[i] - 1 : 0; if (loss < -0.1) worse++; return { i, loss, gone: city.base[i] - v }; });
    const near = (i: number) => { const x = city.points[i * 2], y = city.points[i * 2 + 1]; let best = 0, d = Infinity; for (let s = 0; s < net.x.length; s++) { if (net.station[s] < 0) continue; const e = Math.hypot(net.x[s] - x, net.y[s] - y); if (e < d) { d = e; best = s; } } return net.stopName[best]; };
    const worst: { name: string; loss: number }[] = [];
    for (const l of list.filter((v) => v.gone > 0).sort((a, b) => b.gone - a.gone)) { const name = near(l.i); if (!worst.some((w) => w.name === name)) worst.push({ name, loss: l.loss }); if (worst.length === 5) break; }
    return { n, base: base / n, now: now / n, worse, worst };
  }, [net, city]);
  const diff = r.base ? r.now / r.base - 1 : 0;
  return (
    <div className="city">
      <p><strong>{Math.abs(diff) < 0.005 ? 'Hampir tidak berubah' : `${diff < 0 ? 'Turun' : 'Naik'} ${percent(diff)}`}</strong> rata-rata luas yang terjangkau dalam {limit} menit, dari {km2(r.n)} titik di seluruh kota.</p>
      {r.worse > 0 && <p>{km2(r.worse)} titik kehilangan lebih dari 10% jangkauannya.</p>}
      {r.worst.length > 0 && diff < 0 && <><h3>Paling banyak kehilangan</h3><ol>{r.worst.map((w) => <li key={w.name}><span>{w.name}</span><b>−{percent(w.loss)}</b></li>)}</ol></>}
      <button onClick={onClose}>Kembali ke satu titik</button>
    </div>
  );
}

interface Props {
  net: Network; state: State; areas: { base: number; now: number | null } | null; limit: number; day: Day; hour: number; nearest: string; progress: number | null; readOnly: boolean; city: City | null; draft: number | null;
  setDay: (d: Day) => void; setHour: (h: number) => void; apply: (op: Op) => void; go: (p: Place) => void; runCity: () => void; closeCity: () => void;
  startDraft: () => void; cancelDraft: () => void; finishDraft: (l: Pick<NewLine, 'name' | 'headway' | 'speed'>) => void;
}

export function Panel(p: Props) {
  const { net, state, areas, limit, readOnly, apply } = p, [where, setWhere] = useState(''), [bus, setBus] = useState('');
  const places = useMemo(() => {
    const seen = new Set<string>(), out: (Place & { find: string; rank: number })[] = [];
    net.stopName.forEach((raw, i) => { const s = net.station[i], rank = s < 0 ? 2 : isBrt(net.stationKey[s]) ? 1 : 0, name = raw, key = `${rank}${name}`; if (seen.has(key)) return; seen.add(key); out.push({ name, detail: ['Stasiun', 'Halte BRT', 'Halte bus'][rank], rank, x: net.x[i], y: net.y[i], find: name.toLowerCase() }); });
    return out;
  }, [net]);
  const q = where.trim().toLowerCase(), hits = q.length < 2 ? [] : places.filter((o) => o.find.includes(q)).sort((a, b) => a.rank - b.rank || +b.find.startsWith(q) - +a.find.startsWith(q)).slice(0, 6);
  const rail = net.lines.filter((l) => l.kind === 'rel'), brt = net.lines.filter((l) => l.kind === 'brt').sort((a, b) => a.code.localeCompare(b.code, 'id', { numeric: true })), buses = net.lines.filter((l) => l.kind === 'bus' || l.kind === 'mikro');
  const main = brt.filter((l) => /^\d+$/.test(l.code)), extra = brt.filter((l) => !/^\d+$/.test(l.code));
  const b = bus.trim().toLowerCase(), touched = buses.filter((l) => state.closedLines.has(l.key) || state.headways.has(l.key));
  const shown = b ? buses.filter((l) => `${l.code} ${l.name}`.toLowerCase().includes(b)).slice(0, 8) : touched;
  const plain = isBaseline(state), now = areas?.now ?? areas?.base ?? 0, gap = areas?.now != null ? Math.round(areas.now) - Math.round(areas.base) : 0;
  const pickPlace = (o: Place) => { p.go(o); setWhere(''); };

  return (
    <aside className="panel">
      <section className="sum" aria-live="polite">
        <p className="big">{areas ? km2(now) : '…'} km²</p>
        <p>terjangkau dalam {limit} menit dari sekitar <strong>{p.nearest}</strong></p>
        {!plain && areas && <p className={`gap ${gap < 0 ? 'down' : gap > 0 ? 'up' : ''}`}>{gap === 0 ? 'Sama dengan jadwal asli' : `${gap < 0 ? 'Berkurang' : 'Bertambah'} ${km2(Math.abs(gap))} km² dari jadwal asli`}</p>}
      </section>

      <section className="from">
        <div className="search">
          <input type="search" placeholder="Cari stasiun atau halte" aria-label="Cari titik awal" value={where} onChange={(e) => setWhere(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter' && hits[0]) pickPlace(hits[0]); if (e.key === 'Escape') setWhere(''); }} />
          {q.length > 1 && <ul>{hits.length ? hits.map((o) => <li key={o.detail + o.name}><button onClick={() => pickPlace(o)}>{o.name}<small>{o.detail}</small></button></li>) : <li className="none">Tidak ada stasiun atau halte dengan nama itu.</li>}</ul>}
        </div>
        <p className="hint">Atau geser titik hitam di peta.</p>
        <div className="when">
          <label>Hari<select value={p.day} onChange={(e) => p.setDay(e.target.value as Day)}><option value="kerja">Senin</option><option value="minggu">Minggu</option></select></label>
          <label>Berangkat<select value={p.hour} onChange={(e) => p.setHour(+e.target.value)}>{Array.from({ length: 19 }, (_, i) => i + 5).map((h) => <option key={h} value={h}>{String(h).padStart(2, '0')}.00 sampai {String((h + 1) % 24).padStart(2, '0')}.00</option>)}</select></label>
        </div>
      </section>

      <section>
        <h2>Jalur kereta</h2>
        <ul className="lines">{rail.map((l) => <LineRow key={l.key} line={l} {...{ state, readOnly, apply }} />)}</ul>
      </section>

      <section>
        <h2>Transjakarta BRT</h2>
        <ul className="lines">{main.map((l) => <LineRow key={l.key} line={l} {...{ state, readOnly, apply }} />)}</ul>
        <details className="more"><summary>{extra.length} rute BRT lainnya</summary><ul className="lines">{extra.map((l) => <LineRow key={l.key} line={l} {...{ state, readOnly, apply }} />)}</ul></details>
      </section>

      {!readOnly && <section>
        <h2>Jalur baru</h2>
        {state.added.length > 0 && <ul className="lines">{state.added.map((l) => <li key={l.id}><i className="dot" style={{ background: l.color }} /><span className="name">{l.name}<small>{l.points.length} stasiun, tiap {every(l.headway)}, {l.speed} km/jam</small></span><button onClick={() => apply({ type: 'hapus', id: l.id })}>Hapus</button></li>)}</ul>}
        {p.draft === null ? <button className="block" disabled={state.added.length >= 12} onClick={p.startDraft}>Gambar jalur di peta</button> : <DraftForm count={p.draft} onDone={p.finishDraft} onCancel={p.cancelDraft} />}
      </section>}

      <section>
        <h2>Bus dan Mikrotrans</h2>
        <input type="search" placeholder={`Cari di ${buses.length} jalur, misalnya JAK 10`} aria-label="Cari jalur bus" value={bus} onChange={(e) => setBus(e.target.value)} />
        {shown.length > 0 && <ul className="lines">{shown.map((l) => <LineRow key={l.key} line={l} {...{ state, readOnly, apply }} />)}</ul>}
        {b && !shown.length && <p className="none">Tidak ada jalur bus dengan nomor atau nama itu.</p>}
      </section>

      {state.closedStations.size > 0 && <section>
        <h2>Stasiun dan halte ditutup</h2>
        <ul className="lines">{[...state.closedStations].map((k) => <li key={k}><span className="name">{net.stationName[net.stationKey.indexOf(k)] ?? 'Tidak ada lagi di jadwal ini'}</span><button disabled={readOnly} onClick={() => apply({ type: 'stasiun', station: k, closed: false })}>Buka</button></li>)}</ul>
      </section>}

      <section>
        <h2>Dampak ke seluruh kota</h2>
        {p.city ? <CityResult net={net} city={p.city} limit={limit} onClose={p.closeCity} />
          : p.progress !== null ? <div className="busy"><progress value={p.progress} aria-label="Kemajuan hitungan" /><span>{Math.round(p.progress * 100)}%</span></div>
          : <><p>{plain ? 'Tutup, ubah, atau tambah jalur dulu. Setelah itu jangkauan dari setiap kilometer kota bisa dibandingkan.' : 'Bandingkan jangkauan dari setiap kilometer kota, sebelum dan sesudah perubahan Anda.'}</p><button className="block" disabled={plain} onClick={p.runCity}>Hitung seluruh kota</button></>}
      </section>

      <details>
        <summary>Cara menghitung dan sumber data</summary>
        <p>Angka menit adalah median dari 12 waktu berangkat yang tersebar dalam jam yang dipilih, jadi waktu menunggu sudah termasuk. Jalan kaki dihitung 4,5 km/jam dengan jarak 1,3 kali garis lurus, paling lama 15 menit di ujung perjalanan.</p>
        <p>Transjakarta menerbitkan selang antarbus, bukan jam tiba di tiap halte. Keberangkatannya dihitung dari selang itu, jadi waktu bus adalah perkiraan. Kemacetan, sungai, dan jalan tol yang menghalangi pejalan kaki belum diperhitungkan.</p>
        <p>Bus: GTFS Static Transjakarta © 2026 oleh <a href="https://ppid.transjakarta.co.id/informasi/berkala">PT Transportasi Jakarta</a>, <a href="https://creativecommons.org/licenses/by/4.0/deed.id">CC BY 4.0</a>, diolah ulang.</p>
        <p>KRL, MRT, LRT, dan kereta bandara: <a href="https://github.com/ModaHub-PetakPeta/indonesia-train-gtfs">ModaHub by PetakPeta</a> dan © kontributor OpenStreetMap, <a href="https://opendatacommons.org/licenses/odbl/1-0/">ODbL 1.0</a>. Data ini disusun komunitas, bukan terbitan resmi operator kereta.</p>
        <p>Jadwal yang dipakai: Minggu 27 dan Senin 28 Desember 2026.</p>
        <p><a href="https://github.com/Nbilfr/jangkau">Kode sumber</a></p>
      </details>
    </aside>
  );
}
