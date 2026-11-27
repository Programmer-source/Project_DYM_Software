// Data layer: readings, latest, site, models.
import { store, J } from './store';
import type { Rec } from '../ml/types';
import type { Models } from '../ml/derived';
import { computeDerived } from '../ml/derived';
import { weather, windAtFrom } from './external';

export const CAP = 50000;
export const ONLINE_S = 30;
export type Site = { lat: number; lon: number; name?: string; entrance_bearing?: number | null };

export const now = () => Date.now() / 1000;
export const rkey = (dev: string) => `r:${dev}`;

/** Real devices only: ids starting with "sim-" (smoke tests) are never shown, exported or used for training. */
export const isSim = (d: string) => d.startsWith('sim-');
export async function devices(includeSim = false): Promise<string[]> { return (await store().smembers('devices')).filter((d) => includeSim || !isSim(d)); }

export async function history(dev: string, since: number, until: number, limit = 5000): Promise<Rec[]> {
  const raw = await store().zrangeByScore(rkey(dev), since, until, 0, limit);
  return raw.map((s) => J<Rec>(s)).filter(Boolean) as Rec[];
}

/** Latest records in [since, until], keeping the most recent `limit`. */
export async function historyTail(dev: string, since: number, until: number, limit = 5000): Promise<Rec[]> {
  const all = await history(dev, since, until, 20000);
  return all.slice(-limit);
}

export async function loadAll(dev: string): Promise<Rec[]> {
  const out: Rec[] = [];
  for (let off = 0; off < CAP + 5000; off += 5000) {
    const raw = await store().zrangeByScore(rkey(dev), 0, 1e11, off, 5000);
    out.push(...(raw.map((s) => J<Rec>(s)).filter(Boolean) as Rec[]));
    if (raw.length < 5000) break;
  }
  return out;
}

export type NodeInfo = { device_id: string; node: 'A' | 'B'; role: string; fw: string; last_seen: number; record: Rec };
/** Device per node = the most recently seen device with that node letter. */
export async function nodeDevices(): Promise<{ A: NodeInfo | null; B: NodeInfo | null }> {
  const devs = await devices();
  const lat = (await store().mget(devs.map((d) => `latest:${d}`))).map((s) => J<NodeInfo>(s)).filter(Boolean) as NodeInfo[];
  const pick = (n: 'A' | 'B') => lat.filter((x) => x.node === n).sort((a, b) => b.last_seen - a.last_seen)[0] || null;
  return { A: pick('A'), B: pick('B') };
}

export const getSite = async () => J<Site>(await store().get('site'));
export const getModels = async () => J<Models>(await store().get('ml:models')) || {};

/** Everything the "Зараз" screen needs, at time `at` (replay) or now. */
export async function computeLatest(at?: number) {
  const replay = at != null;
  const T = at ?? now();
  const nd = await nodeDevices();
  const [site, models] = await Promise.all([getSite(), getModels()]);
  const wx = site ? await weather(site.lat, site.lon) : null;
  const win = async (n: NodeInfo | null) => (n ? historyTail(n.device_id, T - 900, T, 400) : []);
  const [a, b] = await Promise.all([win(nd.A), win(nd.B)]);
  const lastA = a[a.length - 1] || null, lastB = b[b.length - 1] || null;
  const seen = (r: Rec | null) => (r ? (replay ? r.ts : r.received_at ?? r.ts) : null);
  const onA = !!lastA && T - (seen(lastA) as number) < ONLINE_S;
  const onB = !!lastB && T - (seen(lastB) as number) < ONLINE_S;
  const derived = computeDerived(a, b, T, onA, onB, models, windAtFrom(wx));
  const node = (n: NodeInfo | null, last: Rec | null, on: boolean) =>
    n ? { device_id: n.device_id, role: n.role, fw: n.fw, online: on, last_seen: replay ? seen(last) : n.last_seen, record: replay ? last : n.record } : null;
  return {
    server_time: now(), at: T, replay,
    nodes: { A: node(nd.A, lastA, onA), B: node(nd.B, lastB, onB) },
    derived,
    ml: { trained_at: models.trained_at ?? null, m1: { A: models.m1A?.target ?? null, B: models.m1B?.target ?? null }, m3: !!models.m3, m2: models.m2 ? (models.m2.thr != null ? 'learned' : 'rules') : 'rules' },
    site, wind: wx ? { speed: wx.current.speed, dirFrom: wx.current.dirFrom, t_c: wx.current.t_c, source: wx.source } : null,
  };
}
