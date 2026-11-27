// Account: register / login, my generators (owners get notified about community complaints), inbox.
import { useState } from 'react';
import { api, setAuth, useAuth, usePoll, ago, idbGet } from '../api';
import AiCard from './AiCard';

export function AuthForm({ onDone }: { onDone?: () => void }) {
  const [mode, setMode] = useState<'login' | 'register'>('login');
  const [name, setName] = useState(''), [pw, setPw] = useState('');
  const [err, setErr] = useState(''), [busy, setBusy] = useState(false);
  const submit = async (e: React.FormEvent) => {
    e.preventDefault(); setBusy(true); setErr('');
    try { const r = await api(`auth/${mode}`, { method: 'POST', body: JSON.stringify({ name, password: pw }) }); setAuth(r); onDone?.(); }
    catch (x: any) { setErr(x.message); }
    setBusy(false);
  };
  return (
    <form onSubmit={submit}>
      <div className="seg" style={{ marginBottom: 8 }}>
        <button type="button" className={mode === 'login' ? 'on' : ''} onClick={() => setMode('login')}>Вхід</button>
        <button type="button" className={mode === 'register' ? 'on' : ''} onClick={() => setMode('register')}>Реєстрація</button>
      </div>
      <label className="f">Ім’я користувача<input value={name} onChange={(e) => setName(e.target.value)} autoComplete="username" required minLength={3} maxLength={24} /></label>
      <label className="f">Пароль (≥ 8 символів)<input value={pw} onChange={(e) => setPw(e.target.value)} type="password" autoComplete={mode === 'login' ? 'current-password' : 'new-password'} required minLength={8} /></label>
      {err && <div className="note" role="alert">{err}</div>}
      <button className="btn" disabled={busy}>{mode === 'login' ? 'Увійти' : 'Створити акаунт'}</button>
      <p className="muted" style={{ fontSize: 12 }}>Без e-mail і телефону: зберігаємо лише ім’я і захешований пароль. Акаунт потрібен, щоб оцінювати повітря і отримувати сповіщення як власник генератора.</p>
    </form>
  );
}

export default function Account() {
  const auth = useAuth();
  const [msg, setMsg] = useState('');
  const [gname, setGname] = useState('');
  const gens = usePoll(async () => (auth ? (await api('owner/gens')).gens : []), 60000, [auth?.token]);
  const box = usePoll(async () => (auth ? (await api('inbox')).messages : []), 30000, [auth?.token]);
  if (!auth) return <div className="card"><AuthForm /></div>;
  const msgs = (box.data as any[]) || [];
  const unread = msgs.filter((m) => !m.read).length;

  const addGen = async () => {
    setMsg('');
    const fromMap = async () => { const v = await idbGet<number[]>('mapview'); return v ? ([v[0], v[1]] as [number, number]) : null; };
    const where = await new Promise<[number, number] | null>((res) => {
      if (!navigator.geolocation) { fromMap().then(res); return; }
      navigator.geolocation.getCurrentPosition((p) => res([p.coords.latitude, p.coords.longitude]), () => { fromMap().then(res); }, { timeout: 8000, enableHighAccuracy: true });
    });
    if (!where) { setMsg('Не вдалося визначити місце: увімкніть GPS або відкрийте карту на потрібному місці.'); return; }
    try { await api('owner/gens', { method: 'POST', body: JSON.stringify({ lat: where[0], lon: where[1], name: gname || 'Мій генератор', type: 'cafe' }) }); setGname(''); setMsg('Генератор додано: тепер ви отримуватимете скарги людей поруч і поради, що робити.'); }
    catch (e: any) { setMsg(e.message); }
  };

  return (
    <>
      <div className="card">
        <div className="row sp"><div><div className="muted">Ви увійшли як</div><b style={{ fontSize: 18 }}>{auth.user.name}</b></div>
          <button className="btn sec" style={{ width: 'auto' }} onClick={async () => { await api('auth/logout', { method: 'POST' }).catch(() => {}); setAuth(null); }}>Вийти</button></div>
      </div>

      <h2>Сповіщення {unread > 0 && <span className="badge" style={{ background: 'var(--bad-bg)', color: 'var(--bad)' }}>{unread} нових</span>}</h2>
      {!box.data && <div className="skel" style={{ height: 80, marginBottom: 14 }} />}
      {box.data && !msgs.length && <div className="card muted">Поки що скарг немає. Коли люди поруч з вашим генератором оцінять повітря як погане, тут з’явиться повідомлення з порадами.</div>}
      {msgs.map((m) => (
        <div key={m.id} className={`card tip ${m.read ? '' : 'danger'}`}>
          <h3>{m.title}</h3>
          <div className="muted" style={{ marginBottom: 6 }}>{m.gen.name} · {ago(m.ts)}</div>
          <p style={{ margin: '0 0 8px' }}>{m.text}</p>
          <AiCard task="owner" title="ШІ-порада власнику" draftEn={`People nearby rated the air around your generator as bad, with a probability of ${Math.round(m.area.p_bad * 100)}%. Move the generator to the spot shown on the map, at least 5 m from the entrance and away from the sidewalk, and turn the exhaust away from the door. A battery with an inverter can cover small loads so the generator runs less.`} fallback={m.steps[0]} facts={{ 'Генератор': m.gen.name, 'Ймовірність, що повітря погане, %': Math.round(m.area.p_bad * 100), 'Причини': m.area.reasons.join('; '), 'Радіус оцінки, м': m.area.r, 'Крок 1': m.steps[0], 'Крок 2': m.steps[1] ?? '' }} />
          <b>Що зробити (помічник на правилах, з реальних даних):</b>
          <ol style={{ paddingLeft: 20, margin: '6px 0 0' }}>{m.steps.map((s: string, i: number) => <li key={i} style={{ marginBottom: 4 }}>{s}</li>)}</ol>
        </div>
      ))}
      {unread > 0 && <button className="btn sec" onClick={async () => { await api('inbox/read', { method: 'POST' }); setMsg('Позначено прочитаним'); }}>Позначити все прочитаним</button>}

      <h2>Мої генератори</h2>
      <div className="card">
        {(gens.data as any[] | null)?.map((g) => (
          <div key={g.id} className="row sp" style={{ padding: '6px 0', borderBottom: '1px solid var(--line)' }}>
            <span>{g.name}<span className="muted" style={{ display: 'block', fontSize: 12 }}>{g.lat.toFixed(5)}, {g.lon.toFixed(5)}</span></span>
            <button className="btn sec" style={{ width: 'auto', minHeight: 40 }} onClick={async () => { await api('owner/gens/delete', { method: 'POST', body: JSON.stringify({ id: g.id }) }); setMsg('Видалено'); }}>Видалити</button>
          </div>
        ))}
        <label className="f">Назва (напр. «Кав’ярня на Хрещатику»)<input value={gname} onChange={(e) => setGname(e.target.value)} maxLength={60} /></label>
        <button className="btn" onClick={addGen}>Мій генератор стоїть тут</button>
        <p className="muted" style={{ fontSize: 12 }}>Місце береться з GPS телефону (або з центру карти). Генератор з’явиться на карті з назвою, без вашого імені.</p>
        {msg && <div className="note">{msg}</div>}
      </div>
    </>
  );
}
