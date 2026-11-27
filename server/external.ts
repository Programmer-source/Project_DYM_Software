// Keyless external services with Redis caching: Overpass (24 h), Nominatim (24 h, ≤1 req/s), Open-Meteo (15 min).
import { store, J } from './store';
import type { OsmData } from '../ml/m5';
import type { Wind } from '../ml/types';

export const UA = `DYM-CityOfTheFuture/1.0 (Kyiv school project; +https://${process.env.VERCEL_PROJECT_PRODUCTION_URL || 'localhost'})`;
const OVERPASS = ['https://overpass-api.de/api/interpreter', 'https://overpass.kumi.systems/api/interpreter', 'https://overpass.private.coffee/api/interpreter'];
export const TILE = 0.005; // degrees (~550 × 390 m in Kyiv)

async function fetchJson(url: string, init: RequestInit = {}, timeoutMs = 25000) {
  const ac = new AbortController();
  const t = setTimeout(() => ac.abort(), timeoutMs);
  try {
    const r = await fetch(url, { ...init, signal: ac.signal, headers: { 'User-Agent': UA, Accept: 'application/json', ...(init.headers || {}) } });
    if (!r.ok) throw new Error(`${new URL(url).host} HTTP ${r.status}`);
    return await r.json();
  } finally { clearTimeout(t); }
}

const SENS = /^(school|kindergarten|hospital|clinic|doctors)$/;
function normalize(els: any[]): OsmData {
  const d: OsmData = { buildings: [], entrances: [], pois: [], footways: [], sensitive: [], stops: [], generators: [] };
  const r6 = (v: number) => Math.round(v * 1e6) / 1e6;
  for (const e of els) {
    const t = e.tags || {};
    const pt = e.type === 'node' ? { lat: r6(e.lat), lon: r6(e.lon) } : e.geometry?.length
      ? { lat: r6(e.geometry.reduce((s: number, g: any) => s + g.lat, 0) / e.geometry.length), lon: r6(e.geometry.reduce((s: number, g: any) => s + g.lon, 0) / e.geometry.length) } : null;
    if (!pt) continue;
    if (t.power === 'generator') {
      const src = t['generator:source'];
      if (!src || /diesel|gasoline|petrol|oil|gas|fossil/.test(src)) d.generators.push({ id: e.id, ...pt, source: src });
      continue;
    }
    if (e.type === 'way' && t.building && e.geometry) {
      d.buildings.push({ id: e.id, poly: e.geometry.map((g: any) => [r6(g.lat), r6(g.lon)]), name: t.name, kind: t.shop ? 'shop' : t.amenity });
      if (t.amenity && SENS.test(t.amenity)) d.sensitive.push({ ...pt, kind: t.amenity, name: t.name });
      continue;
    }
    if (t.entrance) { d.entrances.push(pt); continue; }
    if (e.type === 'way' && (t.highway || t.footway) && e.geometry) { d.footways.push(e.geometry.map((g: any) => [r6(g.lat), r6(g.lon)])); continue; }
    if ((t.amenity && SENS.test(t.amenity)) || t.leisure === 'playground') { d.sensitive.push({ ...pt, kind: t.amenity || 'playground', name: t.name }); continue; }
    if (t.highway === 'bus_stop' || t.railway === 'tram_stop' || t.public_transport === 'platform') { d.stops.push(pt); continue; }
    if (t.shop || t.amenity) d.pois.push({ ...pt, kind: t.shop ? 'shop' : t.amenity, name: t.name });
  }
  return d;
}

/** Fallback: main OSM API (same real data, XML). Converted to Overpass-like elements with geometry, filtered like the Overpass query. */
async function osmApi(s: number, w: number, n: number, e: number, timeoutMs: number) {
  const ac = new AbortController();
  const t = setTimeout(() => ac.abort(), timeoutMs);
  let xml: string;
  try {
    const r = await fetch(`https://api.openstreetmap.org/api/0.6/map?bbox=${w},${s},${e},${n}`, { signal: ac.signal, headers: { "User-Agent": UA } });
    if (!r.ok) throw new Error(`OSM API HTTP ${r.status}`);
    xml = await r.text();
  } finally { clearTimeout(t); }
  const unesc = (v: string) => v.replace(/&quot;/g, "\"").replace(/&apos;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
  const tagsOf = (body: string) => { const o: Record<string, string> = {}; for (const m of body.matchAll(/<tag k="([^"]*)" v="([^"]*)"\s*\/>/g)) o[unesc(m[1])] = unesc(m[2]); return o; };
  const attr = (h: string, k: string) => (h.match(new RegExp(`\\b${k}="([^"]*)"`)) || [])[1];
  const nodes = new Map<string, { lat: number; lon: number }>();
  const els: any[] = [];
  for (const m of xml.matchAll(/<node\b([^>]*?)(\/>|>([\s\S]*?)<\/node>)/g)) {
    const id = attr(m[1], "id"), lat = Number(attr(m[1], "lat")), lon = Number(attr(m[1], "lon"));
    nodes.set(id, { lat, lon });
    if (m[3]) { const tags = tagsOf(m[3]); if (tags.entrance || tags.amenity || tags.shop || tags.leisure === "playground" || tags.highway === "bus_stop" || tags.railway === "tram_stop" || tags.power === "generator") els.push({ type: "node", id: Number(id), lat, lon, tags }); }
  }
  for (const m of xml.matchAll(/<way\b([^>]*)>([\s\S]*?)<\/way>/g)) {
    const tags = tagsOf(m[2]);
    const keep = tags.building || /^(footway|pedestrian|path|steps|living_street)$/.test(tags.highway || "") || tags.footway === "sidewalk" || /^(school|kindergarten|hospital|clinic)$/.test(tags.amenity || "") || tags.leisure === "playground" || tags.power === "generator";
    if (!keep) continue;
    const geometry = [...m[2].matchAll(/<nd ref="(\d+)"/g)].map((r) => nodes.get(r[1])).filter(Boolean);
    if (geometry.length >= 2) els.push({ type: "way", id: Number(attr(m[1], "id")), tags, geometry });
  }
  return els;
}

async function tile(ix: number, iy: number, deadline: number): Promise<OsmData> {
  const key = `osm:${TILE}:${ix}:${iy}`;
  const st = store();
  const c = J<OsmData>(await st.get(key));
  if (c) return c;
  const s = iy * TILE, w = ix * TILE, n = s + TILE, e = w + TILE;
  const bb = `(${s},${w},${n},${e})`;
  const q = `[out:json][timeout:25];(way["building"]${bb};node["entrance"]${bb};node["amenity"]${bb};way["amenity"~"^(school|kindergarten|hospital|clinic)$"]${bb};node["shop"]${bb};way["highway"~"^(footway|pedestrian|path|steps|living_street)$"]${bb};way["footway"="sidewalk"]${bb};nwr["leisure"="playground"]${bb};node["highway"="bus_stop"]${bb};node["railway"="tram_stop"]${bb};nwr["power"="generator"]${bb};);out geom qt;`;
  let lastErr: any;
  // overpass-api.de asks for exponential back-off when at capacity; then mirrors
  const plan: [string, number][] = [[OVERPASS[0], 0], ['osmapi', 0], [OVERPASS[1], 0], [OVERPASS[0], 1500], [OVERPASS[2], 0]];
  if (Date.now() >= deadline - 1500) { const st0 = J<OsmData>(await st.get(`osm-stale:${TILE}:${ix}:${iy}`)); if (st0) return st0; throw new Error("time budget"); }
  for (const [ep, wait] of plan) {
    if (Date.now() + wait > deadline) break;
    if (wait) await new Promise((r) => setTimeout(r, wait));
    try {
      const j = ep === 'osmapi' ? { elements: await osmApi(s, w, n, e, Math.min(25000, deadline - Date.now())) } : await fetchJson(ep, { method: 'POST', body: 'data=' + encodeURIComponent(q), headers: { 'Content-Type': 'application/x-www-form-urlencoded' } }, Math.min(25000, deadline - Date.now()));
      const d = { ...normalize(j.elements || []), fetched_at: Date.now() / 1000 } as OsmData;
      await st.set(key, JSON.stringify(d), 86400);
      await st.set(`osm-stale:${TILE}:${ix}:${iy}`, JSON.stringify(d), 30 * 86400); // real OSM copy for outages
      return d;
    } catch (e) { lastErr = e; }
  }
  const stale = J<OsmData>(await st.get(`osm-stale:${TILE}:${ix}:${iy}`));
  if (stale) return stale;
  throw lastErr;
}

export function tilesFor(bbox: number[]) {
  const [s, w, n, e] = bbox;
  const out: [number, number][] = [];
  for (let ix = Math.floor(w / TILE); ix <= Math.floor(e / TILE); ix++) for (let iy = Math.floor(s / TILE); iy <= Math.floor(n / TILE); iy++) out.push([ix, iy]);
  return out;
}

/** Merged OSM data for a bbox (≤ maxTiles tiles, fetched 2 at a time). */
export async function osmFor(bbox: number[], maxTiles = 6, budgetMs = 45000): Promise<OsmData & { tiles: number; partial: boolean }> {
  const deadline = Date.now() + budgetMs;
  const ts = tilesFor(bbox);
  if (ts.length > maxTiles) throw Object.assign(new Error(`Область завелика: ${ts.length} тайлів (макс. ${maxTiles}). Наблизьте карту.`), { status: 400 });
  const res: OsmData[] = [];
  let partial = false;
  for (let i = 0; i < ts.length; i += 2) {
    const got = await Promise.allSettled(ts.slice(i, i + 2).map(([x, y]) => tile(x, y, deadline)));
    got.forEach((g) => (g.status === 'fulfilled' ? res.push(g.value) : (partial = true)));
  }
  if (!res.length && partial) throw Object.assign(new Error('Overpass API недоступний, спробуйте пізніше'), { status: 502 });
  const m: OsmData = { buildings: [], entrances: [], pois: [], footways: [], sensitive: [], stops: [], generators: [] };
  const seenB = new Set<number>(), seenG = new Set<number>();
  for (const d of res) {
    d.buildings.forEach((b) => { if (!seenB.has(b.id)) { seenB.add(b.id); m.buildings.push(b); } });
    d.generators.forEach((g) => { if (!seenG.has(g.id)) { seenG.add(g.id); m.generators.push(g); } });
    m.entrances.push(...d.entrances); m.pois.push(...d.pois); m.footways.push(...d.footways); m.sensitive.push(...d.sensitive); m.stops.push(...d.stops);
  }
  return { ...m, tiles: ts.length, partial };
}

export type Weather = { current: Wind & { t_c?: number; time: number }; hourly: { t: number; speed: number; dirFrom: number }[]; source: string };
export async function weather(lat: number, lon: number): Promise<Weather | null> {
  const la = Math.round(lat * 20) / 20, lo = Math.round(lon * 20) / 20;
  const key = `wx:${la}:${lo}`;
  const st = store();
  const c = J<Weather>(await st.get(key));
  if (c) return c;
  try {
    const j = await fetchJson(`https://api.open-meteo.com/v1/forecast?latitude=${la}&longitude=${lo}&current=wind_speed_10m,wind_direction_10m,temperature_2m&hourly=wind_speed_10m,wind_direction_10m&past_days=7&forecast_days=1&wind_speed_unit=ms&timezone=UTC&timeformat=unixtime`, {}, 10000);
    const w: Weather = {
      current: { speed: j.current.wind_speed_10m, dirFrom: j.current.wind_direction_10m, t_c: j.current.temperature_2m, time: j.current.time },
      hourly: j.hourly.time.map((t: number, i: number) => ({ t, speed: j.hourly.wind_speed_10m[i], dirFrom: j.hourly.wind_direction_10m[i] })).filter((h: any) => h.speed != null),
      source: 'Open-Meteo',
    };
    await st.set(key, JSON.stringify(w), 900);
    return w;
  } catch { return null; }
}

/** Wind at time t (s) from cached hourly data (nearest hour). */
export const windAtFrom = (w: Weather | null) => (t: number): Wind | null => {
  if (!w || !w.hourly.length) return null;
  let best = w.hourly[0];
  for (const h of w.hourly) if (Math.abs(h.t - t) < Math.abs(best.t - t)) best = h;
  return Math.abs(best.t - t) <= 5400 ? { speed: best.speed, dirFrom: best.dirFrom } : null;
};

/** Current wind (w 0.5) + typical wind at this hour ±2 h over the past 7 days (w 0.5 total). */
export function windScenarios(w: Weather | null) {
  if (!w) return [];
  const hr = new Date(w.current.time * 1000).getUTCHours();
  const typ = w.hourly.filter((h) => { const d = Math.abs(new Date(h.t * 1000).getUTCHours() - hr); return Math.min(d, 24 - d) <= 2 && h.t < w.current.time; });
  return [{ speed: w.current.speed, dirFrom: w.current.dirFrom, w: typ.length ? 0.5 : 1 }, ...typ.map((h) => ({ speed: h.speed, dirFrom: h.dirFrom, w: 0.5 / typ.length }))];
}

export async function geocode(q: string) {
  const key = 'geo:' + q.toLowerCase().trim().slice(0, 120);
  const st = store();
  const c = J<any[]>(await st.get(key));
  if (c) return c;
  // global ≤ 1 request/s lock for Nominatim
  if (!(await st.setNx('nominatim:lock', '1', 1100))) {
    await new Promise((r) => setTimeout(r, 1150));
    if (!(await st.setNx('nominatim:lock', '1', 1100))) throw Object.assign(new Error('Забагато запитів пошуку, спробуйте за секунду'), { status: 429 });
  }
  const j = await fetchJson(`https://nominatim.openstreetmap.org/search?format=jsonv2&limit=5&countrycodes=ua&accept-language=uk&viewbox=30.2,50.6,30.85,50.2&bounded=1&q=${encodeURIComponent(q)}`, {}, 10000);
  const out = (j as any[]).map((r) => ({ name: r.display_name, lat: Number(r.lat), lon: Number(r.lon) }));
  await st.set(key, JSON.stringify(out), 86400);
  return out;
}
