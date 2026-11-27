// API client + settings + tiny IndexedDB cache + polling hook.
import { useEffect, useRef, useState } from 'react';

export type Settings = { theme: 'auto' | 'light' | 'dark'; server: string; replay: 'auto' | 'on' | 'off'; key: string; notify: boolean; demo: boolean };
const DEF: Settings = { theme: 'auto', server: (import.meta as any).env?.VITE_API_BASE || '', replay: 'auto', key: '', notify: false, demo: true };
export function loadSettings(): Settings {
  try { return { ...DEF, ...JSON.parse(localStorage.getItem('dym.settings') || '{}') }; } catch { return DEF; }
}
export function saveSettings(s: Settings) { localStorage.setItem('dym.settings', JSON.stringify(s)); }

let S = loadSettings();
export const setApiSettings = (s: Settings) => { S = s; };
export const base = () => (S.server || '').replace(/\/$/, '');
export const apiUrl = (p: string) => `${base()}/api/${p}`;

// ---- account session (username + token; no personal data) ----
export type Auth = { token: string; user: { id: string; name: string } };
export const getAuth = (): Auth | null => { try { return JSON.parse(localStorage.getItem('dym.auth') || 'null'); } catch { return null; } };
export const setAuth = (a: Auth | null) => { a ? localStorage.setItem('dym.auth', JSON.stringify(a)) : localStorage.removeItem('dym.auth'); window.dispatchEvent(new Event('dym-auth')); };
export function useAuth() {
  const [a, setA] = useState<Auth | null>(getAuth);
  useEffect(() => { const f = () => setA(getAuth()); window.addEventListener('dym-auth', f); return () => window.removeEventListener('dym-auth', f); }, []);
  return a;
}
export async function api<T = any>(p: string, init: RequestInit & { auth?: boolean } = {}): Promise<T> {
  const headers: Record<string, string> = { ...(init.headers as any) };
  if (init.body && !headers['Content-Type']) headers['Content-Type'] = 'application/json';
  if (init.auth) headers['X-Device-Key'] = S.key;
  const A = getAuth();
  if (A) headers['Authorization'] = 'Bearer ' + A.token;
  const r = await fetch(apiUrl(p), { ...init, headers });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || `HTTP ${r.status}`);
  return j;
}

// ---- IndexedDB key/value (last data for offline open) ----
function db(): Promise<IDBDatabase> {
  return new Promise((res, rej) => { const o = indexedDB.open('dym', 1); o.onupgradeneeded = () => o.result.createObjectStore('kv'); o.onsuccess = () => res(o.result); o.onerror = () => rej(o.error); });
}
export async function idbSet(k: string, v: any) { try { const d = await db(); d.transaction('kv', 'readwrite').objectStore('kv').put(v, k); } catch {} }
export async function idbGet<T = any>(k: string): Promise<T | null> {
  try { const d = await db(); return await new Promise((res) => { const r = d.transaction('kv').objectStore('kv').get(k); r.onsuccess = () => res(r.result ?? null); r.onerror = () => res(null); }); } catch { return null; }
}

/** Poll fn every ms; pause when hidden; exponential back-off on errors; cache last good value in IndexedDB. */
export function usePoll<T>(fn: () => Promise<T>, ms: number, deps: any[], cacheKey?: string) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [stale, setStale] = useState(false);
  const fails = useRef(0);
  useEffect(() => {
    let alive = true, timer: any;
    if (cacheKey) idbGet<T>(cacheKey).then((c) => { if (alive && c) setData((d) => d ?? c); });
    const tick = async () => {
      if (document.hidden) { timer = setTimeout(tick, 1000); return; }
      try {
        const v = await fn();
        if (!alive) return;
        setData(v); setError(null); setStale(false); fails.current = 0;
        if (cacheKey) idbSet(cacheKey, v);
      } catch (e: any) {
        if (!alive) return;
        fails.current++; setError(e.message || 'Помилка мережі'); setStale(true);
      }
      timer = setTimeout(tick, Math.min(ms * 2 ** fails.current, 60000));
    };
    tick();
    const vis = () => { if (!document.hidden) { clearTimeout(timer); tick(); } };
    document.addEventListener('visibilitychange', vis);
    return () => { alive = false; clearTimeout(timer); document.removeEventListener('visibilitychange', vis); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);
  return { data, error, stale };
}

export const fmt = (v: number | null | undefined, d = 1) => (v == null || !isFinite(v) ? '—' : v.toFixed(d));
export const ago = (t: number | null | undefined) => {
  if (!t) return 'ніколи';
  const s = Math.max(0, Date.now() / 1000 - t);
  if (s < 60) return `${Math.round(s)} с тому`;
  if (s < 3600) return `${Math.round(s / 60)} хв тому`;
  if (s < 86400) return `${Math.round(s / 3600)} год тому`;
  return new Date(t * 1000).toLocaleString('uk-UA');
};
export const STATUS_UA: Record<string, string> = { good: 'добре', attention: 'увага', danger: 'небезпечно' };
export const GEN_UA: Record<string, string> = { off: 'вимкнений', warming: 'прогрівається', running: 'працює', anomaly: 'незвична робота' };
