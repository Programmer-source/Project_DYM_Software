// District boundaries (Nominatim, real OSM admin polygons, cached 30 d) + M7 rating over all data we hold.
import { store, J } from './store';
import { UA } from './external';
import { rateDistricts, DistrictIn, CityData, DGen } from '../ml/m7';
import type { LL } from '../ml/geo';

export const DISTRICTS = ['Голосіївський', 'Дарницький', 'Деснянський', 'Дніпровський', 'Оболонський', 'Печерський', 'Подільський', 'Святошинський', 'Солом’янський', 'Шевченківський'];

async function nominatimPolygon(name: string): Promise<LL[][] | null> {
  const st = store();
  for (let i = 0; i < 4 && !(await st.setNx('nominatim:lock', '1', 1100)); i++) await new Promise((r) => setTimeout(r, 1150));
  const q = encodeURIComponent(`${name.replace('’', "'")} район, Київ`);
  const r = await fetch(`https://nominatim.openstreetmap.org/search?format=jsonv2&polygon_geojson=1&polygon_threshold=0.0005&limit=5&accept-language=uk&q=${q}`, { headers: { 'User-Agent': UA } });
  if (!r.ok) return null;
  const arr = (await r.json()) as any[];
  const hit = arr.find((x) => x.geojson && /Polygon/.test(x.geojson.type) && (x.addresstype === 'borough' || x.addresstype === 'city_district' || x.type === 'administrative'));
  if (!hit) return null;
  const polys = hit.geojson.type === 'Polygon' ? [hit.geojson.coordinates] : hit.geojson.coordinates;
  return polys.map((p: number[][][]) => p[0].map(([lon, lat]) => [Math.round(lat * 1e5) / 1e5, Math.round(lon * 1e5) / 1e5] as LL));
}

export async function districtBoundaries(): Promise<DistrictIn[]> {
  const st = store();
  const cached = J<DistrictIn[]>(await st.get('districts:v1'));
  if (cached && cached.length === DISTRICTS.length) return cached;
  const out: DistrictIn[] = cached ? [...cached] : [];
  for (const name of DISTRICTS) {
    if (out.some((d) => d.name === name)) continue;
    try { const rings = await nominatimPolygon(name); if (rings) out.push({ name, rings }); } catch {}
  }
  if (out.length) await st.set('districts:v1', JSON.stringify(out), 30 * 86400);
  return out;
}

/** All cached OSM tiles (fresh or 30-day copy). */
export async function cachedTiles() {
  const st = store();
  const keys = (await st.keys('osm-stale:')).filter((k) => k.split(':').length === 4);
  const tiles: any[] = [];
  for (let i = 0; i < keys.length; i += 20) {
    const vals = await st.mget(keys.slice(i, i + 20));
    vals.forEach((v, j) => { const d = J<any>(v); if (d) { const [, t, ix, iy] = keys[i + j].split(':'); tiles.push({ ...d, ix: Number(ix), iy: Number(iy), t: Number(t) }); } });
  }
  return tiles;
}

export async function rating(input: { reports: any[]; sensors: any[]; demo: boolean; demoGens: (osm: any) => any[] }) {
  const st = store();
  const key = `districts:rating:v2:${input.demo ? 'demo' : 'real'}`;
  const c = J<any>(await st.get(key));
  if (c) return c;
  const [ds, tiles] = await Promise.all([districtBoundaries(), cachedTiles()]);
  const gens: DGen[] = [];
  const data: CityData = { gens, sensitive: [], pois: [], stops: [], covered: [], points: [], sensors: [] };
  const seenG = new Set<number>();
  for (const t of tiles) {
    const km2 = (t.t * 111.32) * (t.t * 111.32 * Math.cos(((t.iy + 0.5) * t.t * Math.PI) / 180));
    data.covered.push({ lat: (t.iy + 0.5) * t.t, lon: (t.ix + 0.5) * t.t, km2 });
    data.sensitive.push(...t.sensitive); data.pois.push(...t.pois); data.stops.push(...t.stops);
    for (const g of t.generators) if (!seenG.has(g.id)) { seenG.add(g.id); gens.push({ lat: g.lat, lon: g.lon, w: 0.3, kind: 'osm' }); }
    if (input.demo) for (const g of input.demoGens(t)) if (g.running) gens.push({ lat: g.lat, lon: g.lon, w: 1, kind: 'demo' });
  }
  for (const r of input.reports) gens.push({ lat: r.lat, lon: r.lon, w: Math.min(1 + 0.2 * (r.confirmations - 1), 2), kind: 'report' });
  for (const s of input.sensors) {
    data.sensors.push({ lat: s.lat, lon: s.lon, status: s.status, share: s.share_at_entrance });
    if (s.online && s.generator && s.generator !== 'off') gens.push({ lat: s.lat, lon: s.lon, w: 1, kind: 'sensor' });
  }
  data.points = (await st.zrangeByScore('points', 0, 1e11)).map((s) => J<any>(s)).filter(Boolean).map((p) => ({ lat: p.lat, lon: p.lon, co: p.co_b_ppm }));
  const res = { ...rateDistricts(ds, data), boundaries: ds, demo: input.demo, tiles: tiles.length, computed_at: Date.now() / 1000 };
  await st.set(key, JSON.stringify(res), 300);
  return res;
}
