import { useEffect, useRef, useState } from 'react';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import { api, fmt, ago, STATUS_UA, GEN_UA, idbGet, idbSet, useAuth } from '../api';
import { AuthForm } from './Account';
import { TAGS } from '../../../ml/m8';
import { exposureGrid } from '../../../ml/m4';
import { mapAdvice } from '../../../ml/advice';
import type { Ctx } from '../App';
import GenDetail from './GenDetail';
import { DistrictBody, GRADE_COL } from './Districts';

(window as any).L = L;
const heatReady = import('leaflet.heat');
const KYIV: [number, number] = [50.4501, 30.5234];
const COL: Record<string, string> = { owned: '#4f46e5', good: '#16a34a', attention: '#d97706', danger: '#dc2626', report: '#7c3aed', osm: '#64748b', none: '#94a3b8' };
const TYPES: [string, string][] = [['cafe', 'Кафе'], ['shop', 'Магазин'], ['house', 'Будинок'], ['other', 'Інше']];
const icon = (c: string, cls = '', html = '') => L.divIcon({ className: '', html: `<div class="mk ${cls}" style="background:${c}">${html}</div>`, iconSize: [24, 24], iconAnchor: [12, 12] });

type Sheet = null | { kind: 'add' } | { kind: 'rate' } | { kind: 'rating'; r: any } | { kind: 'owned'; g: any } | { kind: 'demo'; g: any } | { kind: 'district'; d: any } | { kind: 'sensor'; g: any } | { kind: 'report'; g: any } | { kind: 'osm'; g: any } | { kind: 'zone'; z: any } | { kind: 'plan'; lat: number; lon: number; res?: any; err?: string } | { kind: 'new' } | { kind: 'msg'; text: string };

function Ring({ p }: { p: number }) {
  const r = 50, c = 2 * Math.PI * r;
  return (<svg className="ring" viewBox="0 0 120 120"><circle cx="60" cy="60" r={r} stroke="var(--line)" strokeWidth="10" fill="none" /><circle cx="60" cy="60" r={r} stroke="var(--accent)" strokeWidth="10" fill="none" strokeDasharray={c} strokeDashoffset={c * (1 - p)} strokeLinecap="round" transform="rotate(-90 60 60)" style={{ transition: 'stroke-dashoffset 1s linear' }} /><text x="60" y="67" textAnchor="middle" fontSize="22" fontWeight="700" fill="var(--text)">{Math.round(p * 60)} с</text></svg>);
}

export default function MapScreen({ ctx, openSettings }: { ctx: Ctx; openSettings: () => void }) {
  const el = useRef<HTMLDivElement>(null);
  const map = useRef<L.Map | null>(null);
  const lay = useRef<Record<string, L.LayerGroup>>({});
  const heat = useRef<any>(null);
  const [sheet, setSheet] = useState<Sheet>(null);
  const [show, setShow] = useState({ districts: true, zones: true, gens: true, ratings: true, meas: true });
  const auth = useAuth();
  const [rate, setRate] = useState({ score: 3, r: 150, tags: [] as string[], comment: '' });
  const [preview, setPreview] = useState<any>(null);
  const [rateRes, setRateRes] = useState<any>(null);
  const circle = useRef<L.Circle | null>(null);
  const [menu, setMenu] = useState(false);
  const [q, setQ] = useState('');
  const [results, setResults] = useState<any[]>([]);
  const [hint, setHint] = useState('');
  const [tick, setTick] = useState(0);
  const data = useRef<{ gens?: any; zones?: any; points?: any[]; wind?: any; districts?: any; ratings?: any[] }>({});
  const [walk, setWalk] = useState<{ p: number; msg?: string } | null>(null);

  // init map
  useEffect(() => {
    const m = L.map(el.current!, { zoomControl: false, attributionControl: true }).setView(KYIV, 16);
    L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19, attribution: '© OpenStreetMap' }).addTo(m);
    for (const k of ['districts', 'zones', 'ratings', 'plume', 'gens', 'meas', 'plan']) lay.current[k] = L.layerGroup().addTo(m);
    map.current = m;
    idbGet<[number, number, number]>('mapview').then((v) => v && m.setView([v[0], v[1]], v[2]));
    navigator.geolocation?.getCurrentPosition((p) => { const ll: [number, number] = [p.coords.latitude, p.coords.longitude]; if (ll[0] > 44 && ll[0] < 53) m.setView(ll, 16); }, () => {}, { timeout: 8000 });
    let t: any;
    m.on('moveend', () => { clearTimeout(t); t = setTimeout(() => setTick((x) => x + 1), 400); const c = m.getCenter(); idbSet('mapview', [c.lat, c.lng, m.getZoom()]); });
    m.on('click', (e: L.LeafletMouseEvent) => {
      if (m.getZoom() < 16) { setSheet({ kind: 'msg', text: 'Наблизьте карту до будівлі, щоб підібрати місце для генератора.' }); return; }
      const s: Sheet = { kind: 'plan', lat: e.latlng.lat, lon: e.latlng.lng };
      setSheet(s);
      api(`plan?lat=${e.latlng.lat.toFixed(6)}&lon=${e.latlng.lng.toFixed(6)}`).then((res) => setSheet((cur) => (cur && cur.kind === 'plan' && cur.lat === s.lat ? { ...s, res } : cur))).catch((err) => setSheet((cur) => (cur && cur.kind === 'plan' && cur.lat === s.lat ? { ...s, err: err.message } : cur)));
    });
    const iv = setInterval(() => !document.hidden && setTick((x) => x + 1), 15000);
    return () => { clearInterval(iv); m.remove(); };
  }, []);

  // fetch + draw
  useEffect(() => {
    const m = map.current; if (!m) return;
    const b = m.getBounds(), z = m.getZoom();
    const bbox = [b.getSouth(), b.getWest(), b.getNorth(), b.getEast()].map((v) => v.toFixed(5)).join(',');
    const c = m.getCenter();
    let alive = true;
    (async () => {
      const [gens, wind, pts, dists, zones, rts] = await Promise.all([
        z >= 12 ? api(`generators?bbox=${bbox}${ctx.settings.demo ? "&demo=1" : ""}`).catch(() => data.current.gens) : null,
        api(`weather?lat=${c.lat.toFixed(3)}&lon=${c.lng.toFixed(3)}`).catch(() => null),
        api('points').then((r) => r.points).catch(() => data.current.points || []),
        data.current.districts && data.current.districts.demo === !!ctx.settings.demo && Date.now() / 1000 - data.current.districts.computed_at < 300 ? data.current.districts : api(`districts${ctx.settings.demo ? '?demo=1' : ''}`).catch(() => data.current.districts),
        z >= 15 ? api(`zones?bbox=${[Math.max(b.getSouth(), c.lat - 0.005), Math.max(b.getWest(), c.lng - 0.005), Math.min(b.getNorth(), c.lat + 0.005), Math.min(b.getEast(), c.lng + 0.005)].map((v) => v.toFixed(5)).join(",")}${ctx.settings.demo ? "&demo=1" : ""}`).catch((e) => ({ error: e.message })) : null,
        z >= 12 ? api(`ratings?bbox=${bbox}`).then((r) => r.ratings).catch(() => data.current.ratings || []) : [],
      ]);
      if (!alive) return;
      data.current = { gens, wind: wind?.current || null, points: pts, zones, districts: dists, ratings: rts };
      setHint(z < 12 ? 'Наблизьте карту, щоб побачити генератори' : z < 15 ? 'Наблизьте, щоб побачити зони ризику' : zones?.error ? `Зони: ${zones.error}` : '');
      draw();
    })();
    return () => { alive = false; };
  }, [tick]);

  useEffect(() => { draw(); }, [show, ctx.latest?.derived?.status]);
  useEffect(() => { setTick((x) => x + 1); }, [ctx.settings.demo]);

  async function draw() {
    const m = map.current; if (!m) return;
    const { gens, zones, points, wind } = data.current;
    const Lg = lay.current;
    Object.entries({ districts: show.districts, ratings: show.ratings, zones: show.zones, gens: show.gens, plume: show.gens, meas: show.meas }).forEach(([k, on]) => (on ? Lg[k].addTo(m) : Lg[k].remove()));
    Lg.districts.clearLayers(); Lg.zones.clearLayers(); Lg.gens.clearLayers();
    const far = m.getZoom() <= 13;
    for (const d of data.current.districts?.districts || []) {
      const b = data.current.districts.boundaries.find((x: any) => x.name === d.name); if (!b) continue;
      const col = d.grade ? GRADE_COL[d.grade] : '#94a3b8';
      L.polygon(b.rings, { color: col, weight: far ? 2 : 1, dashArray: far ? undefined : '4 6', fillOpacity: far ? 0.18 : 0, interactive: far })
        .bindTooltip(`${d.name}: ${d.rating != null ? d.rating + '/100 (' + d.grade + ')' : 'мало даних'}`, { sticky: true })
        .on('click', (e) => { L.DomEvent.stopPropagation(e); setSheet({ kind: 'district', d }); }).addTo(Lg.districts);
    }
    Lg.plume.clearLayers(); Lg.meas.clearLayers(); Lg.ratings.clearLayers();
    for (const r of data.current.ratings || []) {
      const col = r.score <= 2 ? '#dc2626' : r.score === 3 ? '#f59e0b' : '#16a34a';
      L.circle([r.lat, r.lon], { radius: r.r, color: col, weight: 1, fillOpacity: 0.07 }).addTo(Lg.ratings);
      L.circleMarker([r.lat, r.lon], { radius: 9, color: '#fff', weight: 2, fillColor: col, fillOpacity: 1 }).bindTooltip(`${'★'.repeat(r.score)} ${r.comment ? '— ' + r.comment.slice(0, 40) : ''}`).on('click', (e) => { L.DomEvent.stopPropagation(e); setSheet({ kind: 'rating', r } as any); }).addTo(Lg.ratings);
    }
    for (const zn of zones?.zones || []) {
      const col = zn.score >= 70 ? '#dc2626' : zn.score >= 40 ? '#f59e0b' : '#facc15';
      L.polygon(zn.boundary, { color: col, weight: 1, fillOpacity: 0.12 + zn.score / 400 }).on('click', (e) => { L.DomEvent.stopPropagation(e); setSheet({ kind: 'zone', z: zn }); }).addTo(Lg.zones);
    }
    const all = [...(gens?.sensors || []), ...(gens?.owned || []), ...(gens?.reports || []), ...(gens?.osm || []), ...(ctx.settings.demo ? gens?.demo || [] : [])];
    for (const g of all) {
      const c = g.kind === 'sensor' ? COL[g.status || 'none'] : g.kind === 'demo' ? (g.running ? '#f97316' : '#cbd5e1') : COL[g.kind];
      L.marker([g.lat, g.lon], { icon: icon(c, g.kind === 'sensor' ? 'sensor' : g.kind === 'demo' ? 'demo' : ''), title: g.kind }).on('click', (e) => { L.DomEvent.stopPropagation(e); setSheet({ kind: g.kind, g } as any); }).addTo(Lg.gens);
      const live = g.kind === 'report' || g.kind === 'owned' || (g.kind === 'demo' && g.running) || (g.kind === 'sensor' && g.generator && g.generator !== 'off');
      if (wind && live) { // plume direction from current wind
        const th = (((wind.dirFrom + 180) % 360) * Math.PI) / 180, d = 45;
        const end: [number, number] = [g.lat + (d * Math.cos(th)) / 111320, g.lon + (d * Math.sin(th)) / (111320 * Math.cos((g.lat * Math.PI) / 180))];
        L.polyline([[g.lat, g.lon], end], { color: '#64748b', weight: 6, opacity: 0.35, lineCap: 'round' }).addTo(Lg.plume);
      }
    }
    // M4 exposure field (plume + walk-point correction)
    await heatReady;
    if (heat.current) { heat.current.remove(); heat.current = null; }
    if (show.meas && m.getZoom() >= 14) {
      const b = m.getBounds();
      const src = all.filter((g) => g.kind === 'report' || g.kind === 'owned' || (g.kind === 'demo' && g.running) || (g.kind === 'sensor' && g.generator && g.generator !== 'off') || g.kind === 'osm').map((g) => ({ lat: g.lat, lon: g.lon, q: g.kind === 'osm' ? 0.3 : 1 }));
      const walk = (points || []).filter((p: any) => p.co_b_ppm != null && b.contains([p.lat, p.lon])).map((p: any) => ({ lat: p.lat, lon: p.lon, co: p.co_b_ppm }));
      if (src.length || walk.length) {
        const g = exposureGrid([b.getSouth(), b.getWest(), b.getNorth(), b.getEast()], src, wind, walk);
        const mx = Math.max(...g.cells.map((c2) => c2.v), 1e-6);
        heat.current = (L as any).heatLayer(g.cells.map((c2) => [c2.lat, c2.lon, c2.v / mx]), { radius: 28, blur: 22, maxZoom: 18, minOpacity: 0.15 }).addTo(m);
      }
      for (const p of points || []) L.circleMarker([p.lat, p.lon], { radius: 6, color: '#fff', weight: 2, fillColor: '#0ea5e9', fillOpacity: 1 }).bindPopup(`Точка ${new Date(p.ts * 1000).toLocaleString('uk-UA')}<br>CO ${fmt(p.co_b_ppm)} ppm · PM2.5 ${fmt(p.pm25)} мкг/м³<br>${p.n} записів вузла B за ${Math.round(p.t1 - p.t0)} с`).addTo(Lg.meas);
    }
  }

  // plan overlay
  useEffect(() => {
    const g = lay.current.plan; if (!g) return;
    g.clearLayers();
    if (sheet?.kind !== 'plan' || !sheet.res?.ok) return;
    const r = sheet.res;
    L.polygon(r.building.poly, { color: '#4f46e5', weight: 2, fillOpacity: 0.08 }).addTo(g);
    r.entrances.forEach((e: any) => L.circleMarker([e.lat, e.lon], { radius: 6, color: '#4f46e5', fillOpacity: 1 }).bindTooltip(e.assumed ? 'Вхід (припущення)' : 'Вхід (OSM)').addTo(g));
    L.marker([r.naive.lat, r.naive.lon], { icon: icon('#dc2626', '', '') }).bindTooltip('Зараз: 1–2 м від входу').addTo(g);
    r.spots.forEach((s: any, i: number) => L.marker([s.lat, s.lon], { icon: icon('#16a34a', 'sensor', `<b style="color:#fff;font-size:12px;display:grid;place-items:center;height:100%">${i + 1}</b>`) }).addTo(g));
  }, [sheet]);

  async function search(e: React.FormEvent) {
    e.preventDefault();
    if (q.trim().length < 3) return;
    try { setResults((await api(`geocode?q=${encodeURIComponent(q)}`)).results); } catch (err: any) { setResults([{ name: err.message }]); }
  }

  async function report(type: string) {
    const c = map.current!.getCenter();
    try { await api('reports', { method: 'POST', body: JSON.stringify({ lat: c.lat, lon: c.lng, type }) }); setSheet({ kind: 'msg', text: 'Дякуємо! Позначка діє 6 годин. Інші люди можуть підтвердити, що генератор ще працює.' }); setTick((x) => x + 1); }
    catch (err: any) { setSheet({ kind: 'msg', text: err.message }); }
  }

  async function confirm(g: any) {
    try { await api('reports', { method: 'POST', body: JSON.stringify({ lat: g.lat, lon: g.lon, type: g.type }) }); setSheet({ kind: 'msg', text: 'Підтверджено: генератор ще працює (+1).' }); setTick((x) => x + 1); }
    catch (err: any) { setSheet({ kind: 'msg', text: err.message }); }
  }

  async function savePoint() {
    if (!ctx.settings.key) { setWalk({ p: 0, msg: 'Додайте ключ пристрою в налаштуваннях.' }); return; }
    const t0 = Date.now() / 1000;
    let pos: GeolocationPosition | null = null, levels: number[] = [], stream: MediaStream | null = null, ac: AudioContext | null = null;
    const wid = navigator.geolocation.watchPosition((p) => { if (!pos || p.coords.accuracy <= pos.coords.accuracy) pos = p; }, () => {}, { enableHighAccuracy: true });
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false } as any });
      ac = new AudioContext(); const an = ac.createAnalyser(); an.fftSize = 2048; ac.createMediaStreamSource(stream).connect(an);
      const buf = new Float32Array(an.fftSize);
      const iv = setInterval(() => { an.getFloatTimeDomainData(buf); const rms = Math.sqrt(buf.reduce((s, v) => s + v * v, 0) / buf.length); if (rms > 0) levels.push(20 * Math.log10(rms)); }, 500);
      setTimeout(() => clearInterval(iv), 60000);
    } catch { /* mic optional */ }
    for (let i = 1; i <= 60; i++) { await new Promise((r) => setTimeout(r, 1000)); setWalk({ p: i / 60 }); }
    navigator.geolocation.clearWatch(wid); stream?.getTracks().forEach((t) => t.stop()); ac?.close();
    if (!pos) { setWalk({ p: 1, msg: 'Немає GPS — точку не збережено.' }); return; }
    const p = pos as GeolocationPosition;
    const phone = levels.length ? levels.reduce((s, v) => s + v, 0) / levels.length : null;
    try {
      const r = await api('points', { method: 'POST', auth: true, body: JSON.stringify({ lat: p.coords.latitude, lon: p.coords.longitude, acc: p.coords.accuracy, t0, t1: Date.now() / 1000, phone_db: phone }) });
      setWalk({ p: 1, msg: `Збережено: CO ${fmt(r.point.co_b_ppm)} ppm, PM2.5 ${fmt(r.point.pm25)} мкг/м³ (${r.point.n} записів, GPS ±${Math.round(p.coords.accuracy)} м)` });
      setTick((x) => x + 1);
    } catch (err: any) { setWalk({ p: 1, msg: err.message }); }
  }

  // live circle + debounced M8 preview while the user picks a place and radius
  useEffect(() => {
    const m = map.current; if (!m) return;
    if (sheet?.kind !== 'rate') { circle.current?.remove(); circle.current = null; setPreview(null); setRateRes(null); return; }
    const c = m.getCenter();
    if (!circle.current) circle.current = L.circle(c, { radius: rate.r, color: '#4f46e5', weight: 2, dashArray: '6 6', fillOpacity: 0.08 }).addTo(m);
    circle.current.setLatLng(c).setRadius(rate.r);
    const mv = () => circle.current?.setLatLng(m.getCenter());
    m.on('move', mv);
    const t = setTimeout(() => api(`classify?lat=${c.lat.toFixed(5)}&lon=${c.lng.toFixed(5)}&r=${rate.r}`).then(setPreview).catch(() => setPreview(null)), 500);
    return () => { m.off('move', mv); clearTimeout(t); };
  }, [sheet?.kind, rate.r, tick]);

  async function submitRating() {
    const c = map.current!.getCenter();
    try { const r = await api('ratings', { method: 'POST', body: JSON.stringify({ lat: c.lat, lon: c.lng, ...rate }) }); setRateRes(r); setTick((x) => x + 1); }
    catch (err: any) { setRateRes({ error: err.message }); }
  }
  const CLS = (a: any) => (!a ? null : a.cls === 'unknown' ? { t: 'недостатньо даних', c: 'var(--muted)' } : a.cls === 'bad' ? { t: `погано (${Math.round(a.p_bad * 100)}%)`, c: 'var(--bad)' } : { t: `добре (${Math.round((1 - a.p_bad) * 100)}%)`, c: 'var(--good)' });

  const sh = sheet as any;
  return (
    <div className="screen" style={{ position: 'absolute', inset: 0 }}>
      <div id="map" ref={el} />
      <form className="map-top" onSubmit={search}>
        <input value={q} onChange={(e) => { setQ(e.target.value); if (!e.target.value) setResults([]); }} placeholder="Пошук адреси в Києві" aria-label="Пошук адреси" enterKeyHint="search" />
        <button className="icon-btn" type="button" aria-label="Налаштування" onClick={openSettings} style={{ background: 'var(--card)', boxShadow: 'var(--shadow)' }}>⚙</button>
      </form>
      {results.length > 0 && <div className="results">{results.map((r, i) => <button key={i} onClick={() => { if (r.lat) map.current!.setView([r.lat, r.lon], 17); setResults([]); }}>{r.name}</button>)}</div>}
      {(sheet?.kind === 'new' || sheet?.kind === 'rate') && <div className="crosshair" />}
      {ctx.settings.demo && <span className="badge" style={{ position: 'absolute', top: 66, right: 12, zIndex: 500 }} title="Помаранчеві генератори — синтетичні">ДЕМО</span>}
      {hint && !sheet && <div className="chip" style={{ position: 'absolute', top: 66, left: '50%', transform: 'translateX(-50%)', zIndex: 500, boxShadow: 'var(--shadow)', whiteSpace: 'nowrap' }}>{hint}</div>}
      {!sheet && (
        <>
          <div className="layers">
            {menu && <div className="layer-menu">
              {([['districts', 'Еко-рейтинг районів'], ['zones', 'Зони ризику'], ['gens', 'Генератори'], ['ratings', 'Відгуки людей'], ['meas', 'Виміри й поле']] as const).map(([k, t]) => <label key={k}><input type="checkbox" checked={show[k]} onChange={() => setShow({ ...show, [k]: !show[k] })} />{t}</label>)}
            </div>}
            <button className="chip" onClick={() => setMenu(!menu)} aria-expanded={menu}>☰ Шари</button>
          </div>
          <button className="btn fab" onClick={() => setSheet({ kind: 'add' })}>+ Додати</button>
        </>
      )}
      {sheet && (
        <div className="sheet" role="dialog">
          <div className="grab" />
          {sh.kind === 'add' && <>
            <h3>Що ви хочете зробити?</h3>
            <div style={{ display: 'grid', gap: 10 }}>
              <button className="btn" onClick={() => setSheet({ kind: 'new' })}>🔌 Тут працює генератор</button>
              <button className="btn sec" onClick={() => setSheet({ kind: 'rate' })}>⭐ Оцінити повітря тут</button>
            </div>
            <p className="muted" style={{ fontSize: 13 }}>Позначка генератора — анонімна. Оцінка повітря — з акаунтом: модель M8 вирішить, чи погано в цьому районі, і сповістить власників генераторів поруч.</p>
          </>}
          {sh.kind === 'rate' && <>
            <h3>Як повітря тут?</h3>
            {!auth ? <><p className="muted">Щоб оцінювати, увійдіть — так ми захищаємось від спаму.</p><AuthForm /></> : rateRes && !rateRes.error ? <>
              <p className="line">Дякуємо! Модель M8 класифікувала район як <b style={{ color: CLS(rateRes.area)?.c }}>{CLS(rateRes.area)?.t}</b>.</p>
              <ul className="muted" style={{ paddingLeft: 18 }}>{rateRes.area.reasons.map((x: string) => <li key={x}>{x}</li>)}</ul>
              {rateRes.notified_owners > 0 ? <div className="note">Сповіщено власників генераторів поруч: {rateRes.notified_owners}. Вони отримали поради, що зробити.</div> : rateRes.area.cls === 'bad' ? <div className="note">Зареєстрованих власників генераторів у цьому колі поки немає.</div> : null}
            </> : <>
              <p className="muted" style={{ marginTop: 0 }}>Наведіть коло на місце. Оцінка стосується всього кола.</p>
              <div className="row" style={{ justifyContent: 'center', gap: 4, margin: '4px 0 8px' }} role="radiogroup" aria-label="Оцінка">
                {[1, 2, 3, 4, 5].map((s) => <button key={s} role="radio" aria-checked={rate.score === s} onClick={() => setRate({ ...rate, score: s })} style={{ fontSize: 34, background: 'none', border: 0, cursor: 'pointer', color: s <= rate.score ? '#f59e0b' : 'var(--line)', padding: 2 }}>★</button>)}
              </div>
              <div className="muted" style={{ textAlign: 'center', marginTop: -6 }}>{['', 'Жахливо', 'Погано', 'Так собі', 'Добре', 'Чисто'][rate.score]}</div>
              <label className="f">Радіус: <b>{rate.r} м</b><input type="range" min={50} max={500} step={25} value={rate.r} onChange={(e) => setRate({ ...rate, r: Number(e.target.value) })} style={{ padding: 0, minHeight: 32 }} /></label>
              <div className="row" style={{ flexWrap: 'wrap', gap: 6 }}>{Object.entries(TAGS).map(([k, t]) => <button key={k} className="chip" aria-pressed={rate.tags.includes(k)} onClick={() => setRate({ ...rate, tags: rate.tags.includes(k) ? rate.tags.filter((x) => x !== k) : [...rate.tags, k] })} style={{ cursor: 'pointer', background: rate.tags.includes(k) ? 'var(--accent)' : undefined, color: rate.tags.includes(k) ? '#fff' : undefined }}>{t.ua}</button>)}</div>
              <label className="f">Коментар (необов’язково)<input value={rate.comment} maxLength={280} onChange={(e) => setRate({ ...rate, comment: e.target.value })} placeholder="напр. «смердить вихлопом біля кав’ярні»" /></label>
              <div className="note">Модель зараз: <b style={{ color: CLS(preview)?.c }}>{preview ? CLS(preview)!.t : '…'}</b>{preview?.reasons?.length ? <div className="muted" style={{ fontSize: 13 }}>{preview.reasons.slice(0, 3).join(' · ')}</div> : null}</div>
              <button className="btn" onClick={submitRating}>Надіслати оцінку</button>
              {rateRes?.error && <div className="note" role="alert">{rateRes.error}</div>}
            </>}
          </>}
          {sh.kind === 'rating' && <>
            <h3>{'★'.repeat(sh.r.score)}{'☆'.repeat(5 - sh.r.score)} · {sh.r.user}</h3>
            <p className="muted">{ago(sh.r.ts)} · радіус {sh.r.r} м{sh.r.tags?.length ? ' · ' + sh.r.tags.map((t: string) => TAGS[t]?.ua).join(', ') : ''}</p>
            {sh.r.comment && <p className="line">«{sh.r.comment}»</p>}
          </>}
          {sh.kind === 'owned' && <><h3>{sh.g.name}</h3><p className="muted">Генератор зареєстрував власник — він отримує скарги людей і поради.</p><GenDetail g={sh.g} ctx={ctx} /></>}
          {sh.kind === 'new' && <>
            <h3>Тут працює генератор?</h3>
            <p className="muted">Наведіть коло в центрі карти на місце і оберіть тип. Анонімно, точність ~10 м.</p>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>{TYPES.map(([k, t]) => <button key={k} className="btn sec" onClick={() => report(k)}>{t}</button>)}</div>
          </>}
          {sh.kind === 'sensor' && <>
            <h3>{sh.g.name}</h3>
            <p className="line">Повітря біля входу: <b>{sh.g.status ? STATUS_UA[sh.g.status] : '—'}</b>{sh.g.share_at_entrance != null && <> · до входу доходить <b>{Math.round(sh.g.share_at_entrance * 100)}%</b></>}</p>
            <p className="muted">Генератор: {sh.g.generator ? GEN_UA[sh.g.generator] : 'невідомо'} · CO біля входу {fmt(sh.g.co_b_ppm)} ppm · {sh.g.online ? 'онлайн' : 'офлайн'}, {ago(sh.g.last_seen)}</p>
            {walk && walk.p < 1 ? <Ring p={walk.p} /> : <button className="btn" onClick={() => { setWalk({ p: 0 }); savePoint(); }}>Зберегти точку</button>}
            {walk?.msg && <div className="note" style={{ marginTop: 10 }}>{walk.msg}</div>}
            <p className="muted">Режим прогулянки: стійте з вузлом B 60 с — збережемо середнє вузла B, GPS і рівень мікрофона телефону (відносний).</p>
            <GenDetail g={sh.g} ctx={ctx} />
          </>}
          {sh.kind === 'report' && <>
            <h3>Генератор (позначка людей)</h3>
            <button className="btn" style={{ marginBottom: 10 }} onClick={() => confirm(sh.g)}>Ще працює (+1)</button>
            <GenDetail g={sh.g} ctx={ctx} />
          </>}
          {sh.kind === 'demo' && <><h3>{sh.g.name || (sh.g.type === 'cafe' ? 'Кафе' : 'Магазин')} · генератор <span className="badge">ДЕМО</span></h3><GenDetail g={sh.g} ctx={ctx} /></>}
          {sh.kind === 'osm' && <><h3>Генератор з OpenStreetMap</h3>{sh.g.source && <p className="muted">Паливо: {sh.g.source}</p>}<GenDetail g={sh.g} ctx={ctx} /></>}
          {sh.kind === 'district' && <>
            <h3>{sh.d.name} район · {sh.d.rating != null ? `${sh.d.rating}/100 (${sh.d.grade})` : 'мало даних'}</h3>
            <DistrictBody d={sh.d} />
          </>}
          {sh.kind === 'zone' && <>
            <h3>Ризик {sh.z.score}/100</h3>
            <p className="line">{sh.z.reason}</p>
            {mapAdvice(sh.z) && <div className="note">{mapAdvice(sh.z)}</div>}
            <p className="muted">Генераторів у зоні: {sh.z.gens}. Метод: {data.current.zones?.method}.</p>
          </>}
          {sh.kind === 'plan' && <>
            <h3>Де краще поставити генератор?</h3>
            {!sh.res && !sh.err && <><div className="skel" style={{ height: 22, marginBottom: 10 }} /><div className="skel" style={{ height: 60 }} /></>}
            {sh.err && <p className="muted">{sh.err}</p>}
            {sh.res && !sh.res.ok && <p className="muted">{sh.res.reason}</p>}
            {sh.res?.ok && <>
              <p className="muted" style={{ marginTop: 0 }}>{sh.res.building.name || 'Будівля'} · {sh.res.entrances[0]?.assumed ? 'вхід припущено (немає в OSM)' : `входів в OSM: ${sh.res.entrances.length}`} · вітер {sh.res.wind ? `${fmt(sh.res.wind.speed)} м/с з ${Math.round(sh.res.wind.dirFrom)}° + типовий за 7 днів` : 'невідомий'}</p>
              {sh.res.spots.map((s: any, i: number) => <div key={i} className="row" style={{ alignItems: 'flex-start', margin: '10px 0' }}><span className="chip" style={{ background: '#16a34a', color: '#fff', border: 0 }}>{i + 1}</span><div><b>−{s.reduction_pct}% вихлопу біля входу</b><div className="muted">{s.reason}</div></div></div>)}
              <p className="muted">Червона точка — типове місце зараз (1–2 м від входу). Розрахунок: модель шлейфу M5, не вимірювання.</p>
            </>}
          </>}
          {sh.kind === 'msg' && <p className="line">{sh.text}</p>}
          <button className="btn sec" style={{ marginTop: 12 }} onClick={() => { setSheet(null); setWalk(null); }}>Закрити</button>
        </div>
      )}
    </div>
  );
}
