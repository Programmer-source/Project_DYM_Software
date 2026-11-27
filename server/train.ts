// Retrain all models from REAL stored data only. Time-split validation; metrics stored honestly.
import { store, J } from './store';
import { nodeDevices, loadAll, getSite, now } from './data';
import { weather, windAtFrom } from './external';
import { trainM1, coPpm, RefPoint } from '../ml/m1';
import { trainM3 } from '../ml/m3';
import { trainM2 } from '../ml/m2';
import type { Models } from '../ml/derived';

export async function trainAll() {
  const t0 = Date.now();
  const nd = await nodeDevices();
  const [a, b] = await Promise.all([nd.A ? loadAll(nd.A.device_id) : [], nd.B ? loadAll(nd.B.device_id) : []]);
  const refs = J<RefPoint[]>(await store().get('ml:refs')) || [];
  const site = await getSite();
  const wx = site ? await weather(site.lat, site.lon) : null;
  const m1A = trainM1(a, 'A'), m1B = trainM1(b, 'B', refs);
  const aPts = a.map((r) => ({ t: r.ts, v: coPpm(r, 'A', m1A.model) as number })).filter((p) => p.v != null);
  const bPts = b.map((r) => ({ t: r.ts, v: coPpm(r, 'B', m1B.model) as number })).filter((p) => p.v != null);
  const m3 = trainM3(bPts, aPts, windAtFrom(wx), site?.entrance_bearing ?? null);
  const m2 = trainM2(a, (r) => coPpm(r, 'A', m1A.model));
  const models: Models = { m1A: m1A.model, m1B: m1B.model, m3: m3.model, m2: m2.model, trained_at: now() };
  const status = {
    trained_at: models.trained_at, took_ms: Date.now() - t0, data: 'real',
    samples: { A: a.length, B: b.length, reference_points: refs.length, from: Math.min(a[0]?.ts ?? Infinity, b[0]?.ts ?? Infinity), to: Math.max(a[a.length - 1]?.ts ?? 0, b[b.length - 1]?.ts ?? 0) },
    wind: wx ? 'Open-Meteo (годинні дані, 7 днів)' : 'немає (не задано розташування сенсора)',
    m1: { A: m1A.metrics, B: m1B.metrics }, m3: m3.metrics, m2: m2.metrics,
  };
  await store().set('ml:models', JSON.stringify(models));
  await store().set('ml:status', JSON.stringify(status));
  return status;
}

export function parseRefCsv(csv: string): RefPoint[] {
  const out: RefPoint[] = [];
  for (const line of csv.split(/\r?\n/)) {
    const [t, v] = line.split(/[,;\t]/).map((s) => s?.trim());
    if (!t || !v || isNaN(Number(v))) continue;
    let ts = Number(t);
    if (isNaN(ts)) ts = Date.parse(t) / 1000;
    else if (ts > 1e12) ts /= 1000;
    if (isFinite(ts) && ts > 1.6e9) out.push({ ts, co_ref_ppm: Number(v) });
  }
  return out;
}
