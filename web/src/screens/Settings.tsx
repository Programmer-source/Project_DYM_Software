import { useState } from 'react';
import { api, apiUrl, Settings, ago, usePoll } from '../api';
import type { Ctx } from '../App';
import Account from './Account';

function Seg<T extends string>({ v, opts, on }: { v: T; opts: [T, string][]; on: (v: T) => void }) {
  return <div className="seg">{opts.map(([k, t]) => <button key={k} className={v === k ? 'on' : ''} onClick={() => on(k)}>{t}</button>)}</div>;
}

async function download(path: string, key: string, name: string) {
  const r = await fetch(apiUrl(path), { headers: { 'X-Device-Key': key } });
  if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || `HTTP ${r.status}`);
  const b = await r.blob();
  const a = document.createElement('a');
  a.href = URL.createObjectURL(b); a.download = name; a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}

export default function SettingsScreen({ s, upd, ctx }: { s: Settings; upd: (p: Partial<Settings>) => void; ctx: Ctx }) {
  const [msg, setMsg] = useState('');
  const [busy, setBusy] = useState(false);
  const [bearing, setBearing] = useState<string>(ctx.latest?.site?.entrance_bearing ?? '');
  const health = usePoll(() => api('health'), 30000, [s.server]);
  const H: any = health.data;
  const run = async (f: () => Promise<string>) => { setBusy(true); setMsg(''); try { setMsg(await f()); } catch (e: any) { setMsg('Помилка: ' + e.message); } setBusy(false); };
  const today = new Date().toISOString().slice(0, 10);

  const restore = (file: File) => run(async () => {
    const j = JSON.parse(await file.text());
    let n = 0;
    // send in parts (server body limit ≈ 4.5 MB)
    for (const [dev, v] of Object.entries<any>(j.devices || {})) {
      const rs = v.readings || [];
      for (let i = 0; i < Math.max(rs.length, 1); i += 3000) {
        const part = { schema: j.schema, devices: { [dev]: { latest: i === 0 ? v.latest : null, readings: rs.slice(i, i + 3000) } } };
        await api('restore', { method: 'POST', auth: true, body: JSON.stringify(part) }); n += part.devices[dev].readings.length;
      }
    }
    await api('restore', { method: 'POST', auth: true, body: JSON.stringify({ schema: j.schema, points: j.points, site: j.site, ml: j.ml }) });
    return `Відновлено ${n} записів і ${(j.points || []).length} точок`;
  });

  return (
    <div className="screen">
      <h2>Акаунт</h2>
      <Account />

      <button className="btn sec" style={{ marginTop: 14 }} onClick={() => { localStorage.removeItem('dym.onboarded'); location.reload(); }}>Як користуватись (показати інструкцію)</button>

      <h2>Вигляд</h2>
      <div className="card"><Seg v={s.theme} opts={[['auto', 'Авто'], ['light', 'День'], ['dark', 'Ніч']]} on={(theme) => upd({ theme })} /></div>

      <h2>Пристрій</h2>
      <div className="card">
        <div className="kv">
          <span>Сервер</span><span className="muted">{H ? `${H.storage === 'redis' ? 'Upstash Redis' : '⚠ пам’ять (без Redis)'}${H.device_key_configured ? '' : ' · ⚠ DEVICE_KEY не задано'}` : health.error || '…'}</span>
          {(['A', 'B'] as const).map((n) => { const x = ctx.latest?.nodes?.[n]; return [<span key={n}>Вузол {n}</span>, <span key={n + 'v'} className="muted">{x ? `${x.online ? 'онлайн' : 'офлайн'}, ${ago(x.last_seen)}, RSSI ${x.record?.sys?.rssi ?? '—'} дБм, fw ${x.fw ?? '—'}` : 'ще не підключався'}</span>]; })}
        </div>
        <label className="f">Повтор запису, коли сенсори офлайн
          <Seg v={s.replay} opts={[['auto', 'Авто (2 хв)'], ['on', 'Завжди'], ['off', 'Ніколи']]} on={(replay) => upd({ replay })} />
        </label>
        <label className="f">Демо-генератори на карті (синтетичні, позначка «ДЕМО»)
          <Seg v={s.demo ? 'on' : 'off'} opts={[['on', 'Показувати'], ['off', 'Лише реальні']]} on={(v) => upd({ demo: v === 'on' })} />
        </label>
        <label className="f">Сповіщення при небезпеці
          <Seg v={s.notify ? 'on' : 'off'} opts={[['on', 'Увімкнено'], ['off', 'Вимкнено']]} on={(v) => { if (v === 'on' && 'Notification' in window) Notification.requestPermission(); upd({ notify: v === 'on' }); }} />
        </label>
      </div>

      <h2>Доступ (для власника сенсора)</h2>
      <div className="card">
        <label className="f">Адреса сервера (порожньо = цей сайт)<input value={s.server} placeholder="https://….vercel.app" onChange={(e) => upd({ server: e.target.value.trim() })} inputMode="url" /></label>
        <label className="f">Ключ пристрою (DEVICE_KEY)<input value={s.key} type="password" autoComplete="off" onChange={(e) => upd({ key: e.target.value.trim() })} /></label>
        <label className="f">Напрям від генератора до входу, ° (необов’язково)<input value={bearing} inputMode="numeric" onChange={(e) => setBearing(e.target.value)} placeholder="напр. 90 = вхід на схід" /></label>
        <button className="btn sec" disabled={busy || !s.key} onClick={() => run(() => new Promise((res, rej) => navigator.geolocation.getCurrentPosition(
          (p) => api('site', { method: 'POST', auth: true, body: JSON.stringify({ lat: p.coords.latitude, lon: p.coords.longitude, entrance_bearing: bearing === '' ? null : Number(bearing) }) }).then(() => res(`Розташування сенсора збережено (±${Math.round(p.coords.accuracy)} м)`), rej),
          (e) => rej(new Error(e.message)), { enableHighAccuracy: true, timeout: 15000 })))}>Сенсор стоїть тут (GPS)</button>
      </div>

      <h2>Дані та моделі</h2>
      <div className="card" style={{ display: 'grid', gap: 10 }}>
        <button className="btn" disabled={busy || !s.key} onClick={() => run(async () => { const r = await api('ml/train', { method: 'POST', auth: true }); return `Моделі перенавчено на реальних даних (A: ${r.status.samples.A}, B: ${r.status.samples.B} зразків) за ${r.status.took_ms} мс`; })}>Перенавчити моделі</button>
        <div className="row">
          <button className="btn sec" disabled={busy} onClick={() => run(async () => { await download('export.csv', s.key, `dym-${today}.csv`); return 'CSV завантажено'; })}>CSV</button>
          <button className="btn sec" disabled={busy} onClick={() => run(async () => { await download('export.json', s.key, `dym-${today}.json`); return 'JSON завантажено'; })}>JSON</button>
        </div>
        <div className="row">
          <button className="btn sec" disabled={busy || !s.key} onClick={() => run(async () => { await download('backup', s.key, `dym-backup-${today}.json`); return 'Резервну копію завантажено'; })}>Резервна копія</button>
          <label className="btn sec" style={{ display: 'grid', placeItems: 'center', opacity: busy || !s.key ? 0.5 : 1 }}>Відновити<input type="file" accept="application/json" hidden disabled={busy || !s.key} onChange={(e) => e.target.files?.[0] && restore(e.target.files[0])} /></label>
        </div>
        <label className="btn sec" style={{ display: 'grid', placeItems: 'center', opacity: busy || !s.key ? 0.5 : 1 }}>Еталон CO (CSV: час, ppm)<input type="file" accept=".csv,text/csv,text/plain" hidden disabled={busy || !s.key} onChange={async (e) => { const f = e.target.files?.[0]; if (f) run(async () => { const r = await api('ml/reference', { method: 'POST', auth: true, body: JSON.stringify({ csv: await f.text() }) }); return `Додано ${r.added} еталонних точок (усього ${r.total}). Натисніть «Перенавчити».`; }); }} /></label>
        {msg && <div className="note" role="status">{msg}</div>}
        <div className="muted">Сервер щодня о 03:00 UTC сам перенавчає моделі й зберігає знімок за добу (останні 7).</div>
      </div>
    </div>
  );
}
