// Single entry for all /api/* routes (one Vercel function keeps us under the Hobby function limit).
import { gzipSync } from 'zlib';
import { createHash as ch } from 'crypto';
import { store, J } from './store';
import { CAP, rkey, devices, history, historyTail, loadAll, nodeDevices, computeLatest, getSite, getModels, now, Site } from './data';
import { osmFor, weather, windScenarios, geocode } from './external';
import { trainAll, parseRefCsv } from './train';
import { plan } from '../ml/m5';
import { zones, Gen } from '../ml/m6';
import { rating as districtRating } from './districts';
import { genContext, demoSeries } from './gen';
import { register, login, logout, userFrom } from './auth';
import { allRatings, ownedGens, classify, postRating, addOwnedGen, deleteOwnedGen, inbox, markRead } from './community';
const ipHashOf = (req: Req) => ch('sha256').update(String(hdr(req.headers, 'x-forwarded-for') || 'local').split(',')[0].trim() + (process.env.DEVICE_KEY || 's')).digest('hex').slice(0, 16);
async function needUser(req: Req) { const u = await userFrom(req.headers); if (!u) throw Object.assign(new Error('Увійдіть в акаунт'), { status: 401 }); return u; }
import type { Rec } from '../ml/types';

export type Req = { method: string; url: string; headers: Record<string, any>; body: any };
export type Res = { status: number; headers: Record<string, string>; body: string | Buffer };

const CORS = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Methods': 'GET,POST,OPTIONS', 'Access-Control-Allow-Headers': 'Content-Type,X-Device-Key,Authorization' };
const json = (status: number, data: any, extra: Record<string, string> = {}): Res => ({ status, headers: { 'Content-Type': 'application/json; charset=utf-8', ...CORS, ...extra }, body: JSON.stringify(data) });
const err = (status: number, error: string) => json(status, { ok: false, error });
const gz = (body: string, type: string, name: string): Res => ({ status: 200, headers: { 'Content-Type': type, 'Content-Encoding': 'gzip', 'Content-Disposition': `attachment; filename="${name}"`, 'Cache-Control': 'no-store', ...CORS }, body: gzipSync(Buffer.from(body)) });
const hdr = (h: Record<string, any>, k: string) => { const v = h[k] ?? h[k.toLowerCase()]; return Array.isArray(v) ? v[0] : v; };
const authed = (req: Req) => !!process.env.DEVICE_KEY && hdr(req.headers, 'x-device-key') === process.env.DEVICE_KEY;
const num = (v: any) => (v == null || v === '' ? null : Number(v));
const bboxOf = (q: URLSearchParams) => {
  const b = (q.get('bbox') || '').split(',').map(Number);
  if (b.length !== 4 || b.some((v) => !isFinite(v)) || b[0] >= b[2] || b[1] >= b[3]) throw Object.assign(new Error('bbox=s,w,n,e'), { status: 400 });
  return b;
};
const inUA = (lat: number, lon: number) => isFinite(lat) && isFinite(lon) && lat > 44 && lat < 53 && lon > 22 && lon < 41;

function parseBody(b: any) {
  if (b == null || b === '') return null;
  if (Buffer.isBuffer(b)) b = b.toString('utf8');
  if (typeof b === 'string') { try { return JSON.parse(b); } catch { return undefined; } }
  return b;
}

// ---------- ingest ----------
const isObjOrNull = (v: any) => v === null || v === undefined || (typeof v === 'object' && !Array.isArray(v));
function validate(b: any): string | null {
  if (!b || typeof b !== 'object') return 'body must be JSON object';
  if (b.schema !== 'dym.v1') return 'schema must be dym.v1';
  if (typeof b.device_id !== 'string' || !/^[\w.-]{1,64}$/.test(b.device_id)) return 'bad device_id';
  if (b.node !== 'A' && b.node !== 'B') return 'node must be A or B';
  if (!Array.isArray(b.readings) || b.readings.length < 1 || b.readings.length > 50) return 'readings must be 1..50 records';
  for (const [i, r] of b.readings.entries()) {
    if (!r || typeof r !== 'object') return `readings[${i}] not an object`;
    if (!Number.isInteger(r.seq) || r.seq < 0) return `readings[${i}].seq must be integer ≥ 0`;
    if (typeof r.uptime_ms !== 'number' || r.uptime_ms < 0) return `readings[${i}].uptime_ms must be number`;
    if (r.ts != null && typeof r.ts !== 'number') return `readings[${i}].ts must be number|null`;
    for (const k of ['co', 'noise', 'pm', 'env', 'sys']) if (!isObjOrNull(r[k])) return `readings[${i}].${k} must be object|null`;
    if (r.alert != null && !['green', 'yellow', 'red'].includes(r.alert)) return `readings[${i}].alert invalid`;
  }
  return null;
}

async function ingest(req: Req) {
  if (!process.env.DEVICE_KEY) return err(503, 'DEVICE_KEY not configured on server');
  if (!authed(req)) return err(401, 'wrong X-Device-Key');
  const b = parseBody(req.body);
  const bad = validate(b);
  if (bad) return err(400, bad);
  const rcv = now();
  const maxUp = Math.max(...b.readings.map((r: any) => r.uptime_ms));
  const st = store();
  const recs: Rec[] = b.readings.map((r: any) => {
    let ts = r.ts;
    if (ts != null && ts > 1e12) ts /= 1000;
    const valid = r.ts_valid !== false && ts != null && ts > 1.7e9 && ts < rcv + 300;
    const out: any = { ...r, device_id: b.device_id, node: b.node, role: b.role ?? null, fw: b.fw ?? null, received_at: rcv };
    if (valid) out.ts = ts;
    else { out.ts = Math.round((rcv - (maxUp - r.uptime_ms) / 1000) * 1000) / 1000; out.ts_fixed = true; }
    return out;
  });
  const day = new Date(rcv * 1000).toISOString().slice(0, 10);
  const fresh = await st.hsetnxMany(`seen:${b.device_id}:${day}`, recs.map((r) => `${r.seq}:${r.uptime_ms}`), 3 * 86400);
  const keep = recs.filter((_, i) => fresh[i]);
  if (keep.length) {
    await st.zadd(rkey(b.device_id), keep.map((r) => ({ score: r.ts, member: JSON.stringify(r) })));
    await st.ztrim(rkey(b.device_id), CAP);
    const last = [...keep].sort((x, y) => x.ts - y.ts)[keep.length - 1];
    const prev = J<any>(await st.get(`latest:${b.device_id}`));
    if (!prev || last.ts >= (prev.record?.ts ?? 0))
      await st.set(`latest:${b.device_id}`, JSON.stringify({ device_id: b.device_id, node: b.node, role: b.role, fw: b.fw, last_seen: rcv, record: last }));
    else await st.set(`latest:${b.device_id}`, JSON.stringify({ ...prev, last_seen: rcv }));
    await st.sadd('devices', b.device_id);
  }
  return json(200, { ok: true, accepted: keep.length, duplicates: recs.length - keep.length });
}

// ---------- export ----------
const COLS = ['device_id', 'node', 'role', 'fw', 'seq', 'ts', 'ts_iso', 'ts_fixed', 'received_at', 'uptime_ms', 'co_v_pin_mv', 'co_v_ao', 'co_rs_kohm', 'co_r0_kohm', 'co_ratio', 'co_ppm_est', 'co_warming_up', 'noise_rms_mv', 'noise_p2p_mv', 'noise_level_db_rel', 'pm1', 'pm25', 'pm10', 'pm_ok', 't_c', 'rh', 'env_ok', 'alert', 'rssi', 'heap', 'outbox'];
export function flat(r: Rec): Record<string, any> {
  return {
    device_id: r.device_id, node: r.node, role: r.role, fw: r.fw, seq: r.seq, ts: r.ts, ts_iso: new Date(r.ts * 1000).toISOString(), ts_fixed: !!r.ts_fixed, received_at: r.received_at, uptime_ms: r.uptime_ms,
    co_v_pin_mv: r.co?.v_pin_mv, co_v_ao: r.co?.v_ao, co_rs_kohm: r.co?.rs_kohm, co_r0_kohm: r.co?.r0_kohm, co_ratio: r.co?.ratio, co_ppm_est: r.co?.ppm_est, co_warming_up: r.co?.warming_up,
    noise_rms_mv: r.noise?.rms_mv, noise_p2p_mv: r.noise?.p2p_mv, noise_level_db_rel: r.noise?.level_db_rel,
    pm1: r.pm?.pm1, pm25: r.pm?.pm25, pm10: r.pm?.pm10, pm_ok: r.pm?.ok, t_c: r.env?.t_c, rh: r.env?.rh, env_ok: r.env?.ok, alert: r.alert, rssi: r.sys?.rssi, heap: r.sys?.heap, outbox: r.sys?.outbox,
  };
}
async function allRecords(q: URLSearchParams) {
  const devs = q.get('device_id') ? [q.get('device_id')!] : await devices();
  const since = num(q.get('since')) ?? 0, until = num(q.get('until')) ?? 1e11;
  const out: Rec[] = [];
  for (const d of devs) out.push(...(since || until < 1e11 ? await history(d, since, until, CAP) : await loadAll(d)));
  return out.sort((a, b) => a.ts - b.ts);
}

// ---------- reports ----------
async function liveReports() {
  const st = store();
  await st.zremByScore('reports', 0, now());
  const ids = await st.zrangeByScore('reports', now(), 1e11, 0, 3000);
  const vals = await st.mget(ids.map((i) => `rep:${i}`));
  return vals.map((v) => J<any>(v)).filter(Boolean);
}
async function postReport(req: Req) {
  const b = parseBody(req.body) || {};
  const lat = Number(b.lat), lon = Number(b.lon);
  if (!inUA(lat, lon)) return err(400, 'Координати поза Україною або некоректні');
  const ip = String(hdr(req.headers, 'x-forwarded-for') || hdr(req.headers, 'x-real-ip') || 'local').split(',')[0].trim();
  const day = new Date().toISOString().slice(0, 10);
  const ipH = ch('sha256').update(ip + day + (process.env.DEVICE_KEY || 'salt')).digest('hex').slice(0, 16);
  const st = store();
  if ((await st.incr(`rl:rep:${ipH}`, 3600)) > 10) return err(429, 'Ліміт: 10 позначок на годину');
  if ((await st.incr(`rl:rep:burst:${Math.floor(now() / 60)}`, 120)) > 60) return err(429, 'Забагато позначок у місті за хвилину, спробуйте пізніше');
  const la = Math.round(lat * 1e4) / 1e4, lo = Math.round(lon * 1e4) / 1e4; // ≈ 10 m
  const id = `${la.toFixed(4)},${lo.toFixed(4)}`;
  const types = ['cafe', 'shop', 'house', 'other'];
  const prev = J<any>(await st.get(`rep:${id}`));
  const exp = now() + 6 * 3600;
  const rep = prev ? { ...prev, confirmations: prev.confirmations + 1, last_confirmed: now(), expires: exp } : { id, lat: la, lon: lo, type: types.includes(b.type) ? b.type : 'other', confirmations: 1, created: now(), last_confirmed: now(), expires: exp };
  await st.set(`rep:${id}`, JSON.stringify(rep), 6 * 3600);
  await st.zadd('reports', [{ score: exp, member: id }]);
  return json(200, { ok: true, report: rep });
}

// ---------- generators / zones ----------
async function sensorSites() {
  const [site, L] = await Promise.all([getSite(), computeLatest()]);
  if (!site) return { sites: [], latest: L };
  const anyNode = L.nodes.A || L.nodes.B;
  return {
    latest: L,
    sites: anyNode ? [{ kind: 'sensor', lat: site.lat, lon: site.lon, name: site.name || 'Сенсор ДИМ', status: L.derived.status, share_at_entrance: L.derived.share_at_entrance, generator: L.derived.generator.state, online: !!(L.nodes.A?.online || L.nodes.B?.online), last_seen: Math.max(L.nodes.A?.last_seen || 0, L.nodes.B?.last_seen || 0), co_b_ppm: L.derived.co_b_ppm }] : [],
  };
}
const inBox = (b: number[]) => (p: { lat: number; lon: number }) => p.lat >= b[0] && p.lat <= b[2] && p.lon >= b[1] && p.lon <= b[3];

// ДЕМО: synthetic generators, computed on the fly (never stored), placed at REAL cafés/shops from OSM.
// Deterministic: the same place is always chosen (hash of coordinates), ~30% of cafés/restaurants/shops.
const hash = (s: string) => { let h = 2166136261; for (const c of s) h = Math.imul(h ^ c.charCodeAt(0), 16777619) >>> 0; return h; };
const DEMO_KINDS: Record<string, string> = { cafe: 'cafe', restaurant: 'cafe', fast_food: 'cafe', bar: 'cafe', pub: 'cafe', shop: 'shop', pharmacy: 'shop', bank: 'shop' };
function demoGens(osm: { pois: { lat: number; lon: number; kind: string; name?: string }[] }) {
  const out: any[] = [];
  const hourSeed = Math.floor(Date.now() / 3600000); // set changes slowly, like real blackout schedules
  for (const p of osm.pois) {
    const t = DEMO_KINDS[p.kind];
    if (!t) continue;
    const h = hash(`${p.lat.toFixed(5)},${p.lon.toFixed(5)}`);
    if (h % 100 >= 30) continue;
    const on = hash(`${h}:${hourSeed}`) % 100 < 85;
    out.push({ kind: 'demo', id: `demo-${h}`, lat: p.lat, lon: p.lon, type: t, name: p.name || null, running: on, confirmations: 1 + (h % 5), label: 'ДЕМО — синтетичний генератор' });
  }
  return out;
}

async function generators(q: URLSearchParams) {
  const bb = bboxOf(q);
  const demo = q.get('demo') === '1';
  const [{ sites }, reps] = await Promise.all([sensorSites(), liveReports()]);
  let osm: any[] = [], osmNote: string | null = null, dem: any[] = [];
  try { const o = await osmFor(bb, 6, demo ? 20000 : 7000); osm = o.generators.map((g) => ({ kind: 'osm', ...g, label: 'OSM, може бути застарілим' })); if (demo) dem = demoGens(o); }
  catch (e: any) { osmNote = e.message; }
  const owned = (await ownedGens()).filter(inBox(bb)).map(({ owner, ...g }) => ({ ...g, kind: 'owned' }));
  return json(200, { sensors: sites.filter(inBox(bb)), reports: reps.filter(inBox(bb)).map((r) => ({ kind: 'report', ...r })), owned, osm: osm.filter(inBox(bb)), demo: dem.filter(inBox(bb)), osm_note: osmNote }, { 'Cache-Control': 'no-store' });
}

async function zonesRoute(q: URLSearchParams) {
  const bb = bboxOf(q);
  const [osm, { sites }, reps] = await Promise.all([osmFor(bb, 9), sensorSites(), liveReports()]);
  const wx = await weather((bb[0] + bb[2]) / 2, (bb[1] + bb[3]) / 2);
  const gens: Gen[] = [
    ...sites.filter((s) => s.online && s.generator && s.generator !== 'off').map((s) => ({ lat: s.lat, lon: s.lon, w: 1, kind: 'sensor' as const })),
    ...reps.filter(inBox(bb)).map((r) => ({ lat: r.lat, lon: r.lon, w: Math.min(1 + 0.2 * (r.confirmations - 1), 2), kind: 'report' as const })),
    ...osm.generators.map((g) => ({ lat: g.lat, lon: g.lon, w: 0.3, kind: 'osm' as const })),
    ...(await ownedGens()).filter(inBox(bb)).map((g) => ({ lat: g.lat, lon: g.lon, w: 1, kind: 'report' as const })),
    ...(q.get('demo') === '1' ? demoGens(osm).filter((g) => g.running).map((g) => ({ lat: g.lat, lon: g.lon, w: 1, kind: 'report' as const })) : []),
  ];
  const z = zones({ gens, pois: osm.pois, stops: osm.stops, footways: osm.footways, sensitive: osm.sensitive, wind: wx ? wx.current : null });
  return json(200, { ...z, demo: q.get('demo') === '1', inputs: { generators: gens.length, live: gens.filter((g) => g.kind !== 'osm').length, osm_partial: osm.partial }, wind: wx?.current ?? null });
}

// ---------- backup ----------
async function buildBackup(sinceTs = 0) {
  const st = store();
  const devs = await devices();
  const dv: Record<string, any> = {};
  for (const d of devs) dv[d] = { latest: J(await st.get(`latest:${d}`)), readings: sinceTs ? await history(d, sinceTs, 1e11, CAP) : await loadAll(d) };
  const pts = (await st.zrangeByScore('points', 0, 1e11)).map((s) => J(s));
  return { schema: 'dym.backup.v1', created_at: now(), site: J(await st.get('site')), devices: dv, points: pts, reports: await liveReports(), ml: { models: J(await st.get('ml:models')), status: J(await st.get('ml:status')), refs: J(await st.get('ml:refs')) } };
}
async function snapshot() {
  const b = await buildBackup(now() - 86400);
  const day = new Date().toISOString().slice(0, 10);
  const st = store();
  await st.set(`backup:${day}`, gzipSync(Buffer.from(JSON.stringify(b))).toString('base64'));
  await st.zadd('backups', [{ score: now(), member: day }]);
  const all = await st.zrangeByScore('backups', 0, 1e11);
  for (const old of all.slice(0, Math.max(0, all.length - 7))) await st.del(`backup:${old}`);
  await st.ztrim('backups', 7);
  return day;
}
async function restore(req: Req) {
  const b = parseBody(req.body);
  if (!b || b.schema !== 'dym.backup.v1') return err(400, 'expected dym.backup.v1 JSON (can be sent in parts)');
  const st = store();
  let n = 0;
  for (const [d, v] of Object.entries<any>(b.devices || {})) {
    const rs: Rec[] = v.readings || [];
    for (let i = 0; i < rs.length; i += 500) await st.zadd(rkey(d), rs.slice(i, i + 500).map((r) => ({ score: r.ts, member: JSON.stringify(r) })));
    n += rs.length;
    if (v.latest) { const cur = J<any>(await st.get(`latest:${d}`)); if (!cur || v.latest.last_seen > cur.last_seen) await st.set(`latest:${d}`, JSON.stringify(v.latest)); }
    await st.sadd('devices', d);
  }
  for (const p of b.points || []) if (p) await st.zadd('points', [{ score: p.ts, member: JSON.stringify(p) }]);
  if (b.site) await st.set('site', JSON.stringify(b.site));
  if (b.ml?.models) await st.set('ml:models', JSON.stringify(b.ml.models));
  if (b.ml?.status) await st.set('ml:status', JSON.stringify(b.ml.status));
  if (b.ml?.refs) await st.set('ml:refs', JSON.stringify(b.ml.refs));
  return json(200, { ok: true, readings: n, points: (b.points || []).length });
}

// ---------- router ----------
export async function handle(req: Req): Promise<Res> {
  const u = new URL(req.url, 'http://x');
  const q = u.searchParams;
  const p = (q.get('__p') ?? u.pathname.replace(/^\/api\/?/, '')).replace(/^\/+|\/+$/g, '');
  q.delete('__p');
  const M = req.method.toUpperCase();
  if (M === 'OPTIONS') return { status: 204, headers: CORS, body: '' };
  try {
    switch (`${M} ${p}`) {
      case 'POST ingest': return await ingest(req);
      case 'GET latest': return json(200, await computeLatest(num(q.get('at')) ?? undefined), { 'Cache-Control': 'no-store' });
      case 'GET history': {
        const lim = Math.min(num(q.get('limit')) ?? 5000, 5000);
        const until = num(q.get('until')) ?? now(), since = num(q.get('since')) ?? until - 3600;
        let devs = q.get('device_id') ? [q.get('device_id')!] : [];
        if (!devs.length) { const nd = await nodeDevices(); devs = [nd.A?.device_id, nd.B?.device_id].filter(Boolean) as string[]; }
        const out: Record<string, any[]> = {};
        const models = await getModels();
        const { coPpm, pmCorr } = await import('../ml/m1');
        for (const d of devs) {
          const rs = await historyTail(d, since, until, lim);
          // compact form + calibrated CO (M1) and humidity-corrected PM2.5 for charts
          out[d] = q.get('raw') ? rs : rs.map((r) => ({ ts: r.ts, node: r.node, co: coPpm(r, r.node as any, r.node === 'A' ? models.m1A : models.m1B), pm25: pmCorr(r.pm?.pm25, r.env?.rh), noise: r.noise?.level_db_rel ?? null }));
        }
        return json(200, { since, until, devices: out }, { 'Cache-Control': 'no-store' });
      }
      case 'GET export.csv': {
        const rs = await allRecords(q);
        const esc = (v: any) => (v == null ? '' : /[",\n]/.test(String(v)) ? `"${String(v).replace(/"/g, '""')}"` : String(v));
        return gz([COLS.join(','), ...rs.map((r) => { const f = flat(r); return COLS.map((c) => esc(f[c])).join(','); })].join('\n'), 'text/csv; charset=utf-8', 'dym-export.csv');
      }
      case 'GET export.json': {
        const rs = await allRecords(q);
        const pts = (await store().zrangeByScore('points', 0, 1e11)).map((s) => J(s));
        return gz(JSON.stringify({ schema: 'dym.export.v1', exported_at: now(), readings: rs.map(flat), points: pts }), 'application/json', 'dym-export.json');
      }
      case 'GET points': return json(200, { points: (await store().zrangeByScore('points', num(q.get('since')) ?? 0, 1e11)).map((s) => J(s)) });
      case 'POST points': {
        if (!authed(req)) return err(401, 'wrong X-Device-Key');
        const b = parseBody(req.body) || {};
        const lat = Number(b.lat), lon = Number(b.lon), t0 = Number(b.t0), t1 = Number(b.t1);
        if (!inUA(lat, lon) || !(t1 > t0) || t1 - t0 > 600) return err(400, 'need lat, lon, t0 < t1 (≤ 10 min)');
        const nd = await nodeDevices();
        if (!nd.B) return err(409, 'Вузол B ще не надсилав даних');
        const L = await computeLatest(); // models + calibration
        const rs = await history(nd.B.device_id, t0, t1 + 10);
        if (rs.length < 3) return err(409, `За ці ${Math.round(t1 - t0)} с вузол B надіслав лише ${rs.length} записів — точку не збережено`);
        const { coPpm, pmCorr } = await import('../ml/m1');
        const models = await getModels();
        const avg = (a: (number | null)[]) => { const v = a.filter((x): x is number => x != null && isFinite(x)); return v.length ? v.reduce((s, x) => s + x, 0) / v.length : null; };
        const pt = {
          id: `${Math.round(t1)}`, ts: t1, t0, t1, lat, lon, acc: num(b.acc), n: rs.length,
          co_b_ppm: avg(rs.map((r) => coPpm(r, 'B', models.m1B))), pm25: avg(rs.map((r) => pmCorr(r.pm?.pm25, r.env?.rh))),
          noise_b_db_rel: avg(rs.map((r) => r.noise?.level_db_rel ?? null)), phone_db_rel: num(b.phone_db), wind: L.wind,
        };
        await store().zadd('points', [{ score: pt.ts, member: JSON.stringify(pt) }]);
        return json(200, { ok: true, point: pt });
      }
      case 'POST ml/train': if (!authed(req)) return err(401, 'wrong X-Device-Key'); return json(200, { ok: true, status: await trainAll() });
      case 'GET ml/status': return json(200, J(await store().get('ml:status')) || { trained_at: null, note: 'Моделі ще не навчались на реальних даних' }, { 'Cache-Control': 'no-store' });
      case 'POST ml/reference': {
        if (!authed(req)) return err(401, 'wrong X-Device-Key');
        const b = parseBody(req.body) || {};
        const refs = parseRefCsv(String(b.csv || ''));
        if (!refs.length) return err(400, 'CSV: time,co_ref_ppm (unix s або ISO)');
        const prev = J<any[]>(await store().get('ml:refs')) || [];
        const all = [...prev, ...refs].sort((a, b2) => a.ts - b2.ts);
        await store().set('ml:refs', JSON.stringify(all));
        return json(200, { ok: true, added: refs.length, total: all.length });
      }
      case 'GET site': return json(200, { site: await getSite() });
      case 'POST site': {
        if (!authed(req)) return err(401, 'wrong X-Device-Key');
        const b = parseBody(req.body) || {};
        if (!inUA(Number(b.lat), Number(b.lon))) return err(400, 'bad lat/lon');
        const s: Site = { lat: Number(b.lat), lon: Number(b.lon), name: String(b.name || 'Сенсор ДИМ').slice(0, 60), entrance_bearing: b.entrance_bearing == null || b.entrance_bearing === '' ? null : ((Number(b.entrance_bearing) % 360) + 360) % 360 };
        await store().set('site', JSON.stringify(s));
        return json(200, { ok: true, site: s });
      }
      case 'GET health': {
        const st = store();
        let redisOk: boolean | null = null;
        if (st.kind === 'redis') { try { await st.get('ping'); redisOk = true; } catch { redisOk = false; } }
        return json(200, { ok: true, time: now(), storage: st.kind, redis_ok: redisOk, storage_note: st.kind === 'memory' ? 'Redis не налаштовано: дані в пам’яті функції і зникнуть' : 'Upstash Redis', device_key_configured: !!process.env.DEVICE_KEY, devices: (await devices()).length, sim_devices: (await devices(true)).length - (await devices()).length }, { 'Cache-Control': 'no-store' });
      }
      case 'GET weather': {
        const lat = Number(q.get('lat')), lon = Number(q.get('lon'));
        if (!inUA(lat, lon)) return err(400, 'bad lat/lon');
        const w = await weather(lat, lon);
        return w ? json(200, w, { 'Cache-Control': 'public, max-age=300' }) : err(502, 'Open-Meteo недоступний');
      }
      case 'GET backup': {
        if (!authed(req)) return err(401, 'wrong X-Device-Key');
        if (q.get('snapshot')) { const s = await store().get(`backup:${q.get('snapshot')}`); return s ? { status: 200, headers: { 'Content-Type': 'application/json', 'Content-Encoding': 'gzip', ...CORS }, body: Buffer.from(s, 'base64') } : err(404, 'no snapshot'); }
        if (q.get('list')) return json(200, { snapshots: await store().zrangeByScore('backups', 0, 1e11) });
        return gz(JSON.stringify(await buildBackup(num(q.get('since')) ?? 0)), 'application/json', `dym-backup-${new Date().toISOString().slice(0, 10)}.json`);
      }
      case 'POST restore': if (!authed(req)) return err(401, 'wrong X-Device-Key'); return await restore(req);
      case 'GET cron': {
        const ua = String(hdr(req.headers, 'user-agent') || '');
        const cs = process.env.CRON_SECRET;
        if (cs ? hdr(req.headers, 'authorization') !== `Bearer ${cs}` : !ua.includes('vercel-cron') && !authed(req)) return err(401, 'cron only');
        const status = await trainAll();
        const day = await snapshot();
        return json(200, { ok: true, trained_at: status.trained_at, backup: day });
      }
      case 'GET generators': return await generators(q);
      case 'POST auth/register': { const b = parseBody(req.body) || {}; return json(200, await register(b.name, b.password, ipHashOf(req))); }
      case 'POST auth/login': { const b = parseBody(req.body) || {}; return json(200, await login(b.name, b.password, ipHashOf(req))); }
      case 'POST auth/logout': await logout(req.headers); return json(200, { ok: true });
      case 'GET auth/me': return json(200, { user: await userFrom(req.headers) }, { 'Cache-Control': 'no-store' });
      case 'GET ratings': { const bb = bboxOf(q); return json(200, { ratings: (await allRatings(now() - 7 * 86400)).filter(inBox(bb)) }, { 'Cache-Control': 'no-store' }); }
      case 'POST ratings': { const u = await needUser(req); return json(200, await postRating(u, parseBody(req.body) || {}, [])); }
      case 'GET classify': return json(200, await classify(Number(q.get('lat')), Number(q.get('lon')), Number(q.get('r'))), { 'Cache-Control': 'no-store' });
      case 'GET owner/gens': { const u = await needUser(req); return json(200, { gens: (await ownedGens()).filter((g) => g.owner === u.id) }); }
      case 'POST owner/gens': { const u = await needUser(req); return json(200, { gen: await addOwnedGen(u, parseBody(req.body) || {}) }); }
      case 'POST owner/gens/delete': { const u = await needUser(req); await deleteOwnedGen(u, (parseBody(req.body) || {}).id); return json(200, { ok: true }); }
      case 'GET inbox': { const u = await needUser(req); return json(200, { messages: await inbox(u) }, { 'Cache-Control': 'no-store' }); }
      case 'POST inbox/read': { const u = await needUser(req); await markRead(u); return json(200, { ok: true }); }
      case 'GET districts': {
        const demo = q.get('demo') === '1';
        const [{ sites }, reps] = await Promise.all([sensorSites(), liveReports()]);
        return json(200, await districtRating({ reports: reps, sensors: sites, demo, demoGens }), { 'Cache-Control': 'no-store' });
      }
      case 'GET gen': {
        const lat = Number(q.get('lat')), lon = Number(q.get('lon'));
        if (!inUA(lat, lon)) return err(400, 'bad lat/lon');
        const ctx = await genContext(lat, lon).catch((e) => ({ error: e.message }));
        if (q.get('series')) { // long profile for the forecast trainer (ДЕМО id → demo profile; others → generic scenario profile)
          const hours = Math.min(Number(q.get('hours')) || 720, 24 * 60), step = Math.max(300, Number(q.get('step')) || 600);
          return json(200, { source: q.get('kind') === 'demo' ? 'demo' : 'scenario', ...demoSeries(q.get('id') || String(Math.round(lat * 1e4 + lon * 1e4)), Date.now() / 1000, hours, step) });
        }
        const demo = q.get('kind') === 'demo' ? demoSeries(q.get('id') || '1') : null;
        return json(200, { context: ctx, demo }, { 'Cache-Control': 'no-store' });
      }
      case 'POST reports': return await postReport(req);
      case 'GET reports': return json(200, { reports: await liveReports() });
      case 'GET osm': return json(200, await osmFor(bboxOf(q), 4), { 'Cache-Control': 'public, max-age=3600' });
      case 'GET zones': return await zonesRoute(q);
      case 'GET plan': {
        const lat = Number(q.get('lat')), lon = Number(q.get('lon'));
        if (!inUA(lat, lon)) return err(400, 'bad lat/lon');
        const d = 0.0016;
        const [osm, wx] = await Promise.all([osmFor([lat - d, lon - d * 1.5, lat + d, lon + d * 1.5], 6), weather(lat, lon)]);
        const ws = windScenarios(wx);
        return json(200, { ...plan([lat, lon], osm, ws), wind: wx?.current ?? null });
      }
      case 'GET geocode': {
        const s = (q.get('q') || '').trim();
        if (s.length < 3) return err(400, 'q ≥ 3 chars');
        return json(200, { results: await geocode(s) }, { 'Cache-Control': 'public, max-age=3600' });
      }
      default: return err(404, `unknown route ${M} /api/${p}`);
    }
  } catch (e: any) {
    return err(e.status || 500, e.message || 'server error');
  }
}
