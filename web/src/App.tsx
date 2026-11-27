import { useEffect, useMemo, useRef, useState, lazy, Suspense } from 'react';
import { api, loadSettings, saveSettings, setApiSettings, usePoll, Settings, STATUS_UA, useAuth } from './api';
import Onboarding from './screens/Onboarding';
import { warmAi } from './screens/AiCard';
import Now from './screens/Now';
import Advice from './screens/Advice';
import SettingsScreen from './screens/Settings';
const MapScreen = lazy(() => import('./screens/MapScreen'));

const Icon = ({ d }: { d: string }) => (<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d={d} /></svg>);
const I = {
  now: 'M3 12c3-4 6-4 9 0s6 4 9 0M3 7c3-4 6-4 9 0s6 4 9 0M3 17c3-4 6-4 9 0s6 4 9 0',
  map: 'M9 4 3 6v14l6-2 6 2 6-2V4l-6 2-6-2zM9 4v14M15 6v14',
  tips: 'M9 18h6M10 22h4M12 2a7 7 0 0 0-4 12.7V17h8v-2.3A7 7 0 0 0 12 2z',
  gear: 'M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z',
  back: 'M15 18l-6-6 6-6',
};

async function notify(title: string, body: string) {
  try {
    const cap = (window as any).Capacitor;
    if (cap?.isNativePlatform?.()) {
      const { LocalNotifications } = await import('@capacitor/local-notifications');
      await LocalNotifications.requestPermissions();
      await LocalNotifications.schedule({ notifications: [{ id: Date.now() % 100000, title, body }] });
    } else if ('Notification' in window && Notification.permission === 'granted') new Notification(title, { body, icon: './icon.svg' });
  } catch {}
}

export default function App() {
  const [s, setS] = useState<Settings>(loadSettings);
  const [tab, setTab] = useState<'now' | 'map' | 'tips' | 'settings'>('now');
  const upd = (p: Partial<Settings>) => { const n = { ...s, ...p }; setS(n); saveSettings(n); setApiSettings(n); };
  useEffect(() => { setApiSettings(s); }, []);

  // theme: auto from system + manual toggle
  const [sysDark, setSysDark] = useState(() => matchMedia('(prefers-color-scheme: dark)').matches);
  useEffect(() => { const m = matchMedia('(prefers-color-scheme: dark)'); const f = () => setSysDark(m.matches); m.addEventListener('change', f); return () => m.removeEventListener('change', f); }, []);
  const dark = s.theme === 'dark' || (s.theme === 'auto' && sysDark);
  useEffect(() => { document.documentElement.dataset.theme = dark ? 'dark' : 'light'; }, [dark]);
  useEffect(() => { const sp = document.getElementById('splash'); if (sp) { sp.style.opacity = '0'; setTimeout(() => sp.remove(), 400); } }, []);

  // live data
  const live = usePoll(() => api('latest'), 4000, [s.server], 'latest');
  // owner inbox: unread complaints → badge on the gear + notification
  const auth = useAuth();
  const box = usePoll(async () => (auth ? (await api('inbox')).messages : []), 30000, [auth?.token, s.server]);
  const unread = ((box.data as any[]) || []).filter((m) => !m.read);
  useEffect(() => {
    const newest = unread[0]; if (!newest) return;
    if (localStorage.getItem('dym.lastInbox') === newest.id) return;
    localStorage.setItem('dym.lastInbox', newest.id);
    notify('ДИМ: ' + newest.title, newest.gen.name + ' — ' + newest.steps[0]);
  }, [unread[0]?.id]);
  const [onb, setOnb] = useState(() => !localStorage.getItem('dym.onboarded'));
  useEffect(() => { const t = setTimeout(warmAi, 3000); return () => clearTimeout(t); }, []);
  const L = live.data as any;
  const lastSeen = Math.max(L?.nodes?.A?.last_seen || 0, L?.nodes?.B?.last_seen || 0);
  const anyOnline = !!(L?.nodes?.A?.online || L?.nodes?.B?.online);
  const offlineLong = !!L && !anyOnline && lastSeen > 0 && Date.now() / 1000 - lastSeen > 120;
  const replay = !!lastSeen && (s.replay === 'on' || (s.replay === 'auto' && offlineLong));

  // replay of a REAL recorded session: the last 30 min before the sensors went silent, looped
  const startWall = useRef(Date.now() / 1000);
  useEffect(() => { startWall.current = Date.now() / 1000; }, [replay]);
  const rp = usePoll(async () => {
    if (!replay) return null;
    const end = lastSeen, span = 1800;
    const pos = end - span + ((Date.now() / 1000 - startWall.current) % span);
    return api(`latest?at=${pos.toFixed(1)}`);
  }, 4000, [replay, lastSeen, s.server]);
  const latest = replay ? (rp.data as any) || null : L;

  // alerts (live only): in-app banner + notification with 10 min cooldown
  const d = latest?.derived;
  const alertText = !replay && d ? (d.status === 'danger' ? `Небезпечно біля входу: ${d.status_reason}` : d.early_warning) : null;
  useEffect(() => {
    if (!alertText || !s.notify) return;
    const last = Number(localStorage.getItem('dym.lastNotify') || 0);
    if (Date.now() - last < 10 * 60 * 1000) return;
    localStorage.setItem('dym.lastNotify', String(Date.now()));
    notify('ДИМ: ' + (d.status === 'danger' ? 'повітря ' + STATUS_UA.danger : 'прогноз'), alertText);
  }, [alertText, s.notify]);

  const ctx = useMemo(() => ({ latest, replay, offline: live.stale, error: live.error, settings: s, lastSeen }), [latest, replay, live.stale, live.error, s, lastSeen]);
  const titles = { now: 'Зараз', map: 'Карта', tips: 'Поради', settings: 'Налаштування' };

  return (
    <div className="app">
      {onb && <Onboarding onDone={() => { localStorage.setItem('dym.onboarded', '1'); setOnb(false); }} />}
      {tab !== 'map' && (
        <div className="top">
          {tab === 'settings' && <button className="icon-btn" aria-label="Назад" onClick={() => setTab('now')}><Icon d={I.back} /></button>}
          <h1>{titles[tab]}</h1>
          {replay && <span className="badge" title="Повтор реального запису">ПОВТОР</span>}
          {tab !== 'settings' && <button className="icon-btn" aria-label="Налаштування" onClick={() => setTab('settings')} style={{ position: 'relative' }}><Icon d={I.gear} />{unread.length > 0 && <span style={{ position: 'absolute', top: 6, right: 6, minWidth: 18, height: 18, borderRadius: 9, background: 'var(--bad)', color: '#fff', fontSize: 11, fontWeight: 700, display: 'grid', placeItems: 'center' }}>{unread.length}</span>}</button>}
        </div>
      )}
      {alertText && tab !== 'map' && <div className="banner" role="alert">⚠ {alertText}</div>}
      <main className={tab === 'map' ? 'map-main' : ''}>
        {tab === 'now' && <Now ctx={ctx} />}
        {tab === 'map' && <Suspense fallback={<div className="skel" style={{ position: 'absolute', inset: 0, borderRadius: 0 }} />}><MapScreen ctx={ctx} openSettings={() => setTab('settings')} /></Suspense>}
        {tab === 'tips' && <Advice ctx={ctx} />}
        {tab === 'settings' && <SettingsScreen s={s} upd={upd} ctx={ctx} />}
      </main>
      <nav className="tabs">
        {([['now', 'Зараз', I.now], ['map', 'Карта', I.map], ['tips', 'Поради', I.tips]] as const).map(([k, t, ic]) => (
          <button key={k} className={tab === k ? 'on' : ''} onClick={() => setTab(k)} aria-current={tab === k}><Icon d={ic} />{t}</button>
        ))}
      </nav>
    </div>
  );
}
export type Ctx = { latest: any; replay: boolean; offline: boolean; error: string | null; settings: Settings; lastSeen: number };
