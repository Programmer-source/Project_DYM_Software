// Per-generator analytics for the map sheet: live series + context (zone, sensitive places, planner, wind).
import { osmFor, weather, windScenarios } from './external';
import { plan } from '../ml/m5';
import { zones } from '../ml/m6';
import { toXY, dist, LL } from '../ml/geo';
import { plume } from '../ml/m4';

const rnd = (seed: number) => { let s = seed >>> 0 || 1; return () => ((s = Math.imul(s ^ (s >>> 15), 2246822507) ^ Math.imul(s ^ (s >>> 13), 3266489909)), ((s ^= s >>> 16) >>> 0) / 4294967296); };

/** ДЕМО: synthetic but physically plausible 2-hour series for a demo generator (deterministic per id + time bin). */
export function demoSeries(id: string, now = Date.now() / 1000, hours = 2, step = 30) {
  const seed = Number(String(id).replace(/\D/g, '').slice(0, 9)) || 7;
  const share = 0.12 + (seed % 30) / 100; // 12–41% of exhaust reaches the door
  const out: { ts: number; co_a: number; co_b: number; pm25: number; noise_a: number; noise_b: number; running: boolean }[] = [];
  const end = Math.floor(now / step) * step;
  for (let t = end - hours * 3600; t <= end; t += step) {
    const r = rnd(seed * 31 + t / 30);
    const slot = Math.floor((t + (seed % 7) * 3600) / (4 * 3600)); // 4-hour blackout slots
    const running = rnd(seed + slot)() < 0.7;
    const sinceSlot = (t + (seed % 7) * 3600) % (4 * 3600);
    const warm = running && sinceSlot < 600 ? sinceSlot / 600 : 1;
    const coA = running ? (45 + 25 * Math.sin(t / 900 + seed) + 10 * r()) * warm + 2 : 1.5 + r();
    const coB = 1.2 + share * coA * (0.7 + 0.6 * r());
    out.push({ ts: t, co_a: +coA.toFixed(1), co_b: +coB.toFixed(1), pm25: +(9 + (running ? 40 * share * (0.6 + 0.8 * r()) : 2 * r())).toFixed(1), noise_a: +((running ? 70 : 44) + 3 * r()).toFixed(1), noise_b: +((running ? 56 : 41) + 3 * r()).toFixed(1), running });
  }
  return { share, series: out };
}

export async function genContext(lat: number, lon: number) {
  const d = 0.0016;
  const [osm, wx] = await Promise.all([osmFor([lat - d, lon - d * 1.5, lat + d, lon + d * 1.5], 6, 20000), weather(lat, lon)]);
  const o: LL = [lat, lon];
  const near = (arr: { lat: number; lon: number }[], m: number) => arr.map((p) => ({ ...p, d: dist(toXY([p.lat, p.lon], o), [0, 0]) })).filter((p) => p.d <= m).sort((a, b) => a.d - b.d);
  const sens = near(osm.sensitive, 150).map((s: any) => ({ kind: s.kind, name: s.name || null, d: Math.round(s.d) }));
  const ent = near(osm.entrances, 40);
  const stops = near(osm.stops, 150).length, pois = near(osm.pois, 100).length;
  // exhaust index at the nearest entrance relative to 1 m from the exhaust, under the current wind
  let entranceIndex: number | null = null;
  if (ent.length && wx) { const e = toXY([ent[0].lat, ent[0].lon], o); const th = (((wx.current.dirFrom + 180) % 360) * Math.PI) / 180; entranceIndex = plume([0, 0], 1, e, wx.current) / plume([0, 0], 1, [Math.sin(th), Math.cos(th)], wx.current); }
  const z = zones({ gens: [{ lat, lon, w: 1, kind: 'report' }], pois: osm.pois, stops: osm.stops, footways: osm.footways, sensitive: osm.sensitive, wind: wx?.current ?? null });
  const p = plan([lat, lon], osm, windScenarios(wx));
  return {
    wind: wx?.current ?? null,
    sensitive: sens.slice(0, 5), nearest_entrance_m: ent.length ? Math.round(ent[0].d) : null,
    entrance_exhaust_index: entranceIndex == null ? null : Math.round(Math.min(1, entranceIndex) * 100) / 100,
    footfall: { pois_100m: pois, stops_150m: stops },
    zone: z.zones[0] ? { score: z.zones[0].score, reason: z.zones[0].reason } : null,
    plan: p.ok ? { best: p.spots![0], building: p.building!.name || null } : { reason: p.reason },
  };
}
