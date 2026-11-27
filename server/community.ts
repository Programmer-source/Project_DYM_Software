// Community: area ratings (logged-in users), generator owners, M8 classification, owner inbox notifications.
import { randomBytes } from 'crypto';
import { store, J } from './store';
import { osmFor, weather, windScenarios } from './external';
import { classifyArea, ownerAdvice, Rating, TAGS } from '../ml/m8';
import { plan } from '../ml/m5';
import { haversine } from '../ml/geo';

const now = () => Date.now() / 1000;
const E = (status: number, msg: string) => Object.assign(new Error(msg), { status });
const inKyivRegion = (lat: number, lon: number) => lat > 44 && lat < 53 && lon > 22 && lon < 41;

export async function allRatings(since = now() - 30 * 86400): Promise<Rating[]> {
  return (await store().zrangeByScore('ratings', since, 1e11)).map((s) => J<Rating>(s)).filter(Boolean) as Rating[];
}
export async function ownedGens(): Promise<any[]> {
  return (await store().zrangeByScore('ogens', 0, 1e11)).map((s) => J(s)).filter(Boolean);
}

async function objective(lat: number, lon: number, r: number, extraGens: { lat: number; lon: number }[]) {
  const st = store();
  const reps = (await st.mget((await st.zrangeByScore('reports', now(), 1e11, 0, 3000)).map((i) => `rep:${i}`))).map((v) => J<any>(v)).filter(Boolean);
  const gens = [...reps, ...(await ownedGens()), ...extraGens].filter((g) => haversine([g.lat, g.lon], [lat, lon]) <= r);
  let sens = 0;
  try { const d = 0.0016 + r / 111000; const o = await osmFor([lat - d, lon - d * 1.5, lat + d, lon + d * 1.5], 9, 6000); sens = o.sensitive.filter((s) => haversine([s.lat, s.lon], [lat, lon]) <= r).length; } catch {}
  const pts = (await st.zrangeByScore('points', now() - 7 * 86400, 1e11)).map((s) => J<any>(s)).filter((p) => p && p.co_b_ppm != null && haversine([p.lat, p.lon], [lat, lon]) <= r);
  return { gens_in_radius: gens.length, zone_score: null, walk_co: pts.length ? pts.reduce((s, p) => s + p.co_b_ppm, 0) / pts.length : null, sensitive_near: sens };
}

export async function classify(lat: number, lon: number, r: number, extraGens: { lat: number; lon: number }[] = []) {
  if (!inKyivRegion(lat, lon)) throw E(400, 'bad lat/lon');
  r = Math.max(50, Math.min(500, r || 150));
  const [ratings, obj] = await Promise.all([allRatings(now() - 7 * 86400), objective(lat, lon, r, extraGens)]);
  return { ...classifyArea(lat, lon, r, ratings, obj), radius: r, objective: obj };
}

export async function postRating(user: { id: string; name: string }, b: any, extraGens: { lat: number; lon: number }[]) {
  const lat = Number(b.lat), lon = Number(b.lon), r = Math.max(50, Math.min(500, Number(b.r) || 150)), score = Math.round(Number(b.score));
  if (!inKyivRegion(lat, lon)) throw E(400, 'Координати поза Україною');
  if (!(score >= 1 && score <= 5)) throw E(400, 'Оцінка 1–5');
  const st = store();
  if ((await st.incr(`rl:rate:${user.id}:${new Date().toISOString().slice(0, 10)}`, 86400)) > 20) throw E(429, 'Ліміт: 20 оцінок на добу');
  const tags = (Array.isArray(b.tags) ? b.tags : []).filter((t: string) => TAGS[t]).slice(0, 6);
  const rating: Rating = { id: randomBytes(6).toString('hex'), user: user.name, lat: Math.round(lat * 1e4) / 1e4, lon: Math.round(lon * 1e4) / 1e4, r, score, tags, comment: String(b.comment || '').slice(0, 280), ts: now() };
  await st.zadd('ratings', [{ score: rating.ts, member: JSON.stringify(rating) }]);
  await st.zremByScore('ratings', 0, now() - 60 * 86400);
  const area = await classify(lat, lon, r, extraGens);
  // notify owners of generators inside the circle when the area is classified "bad" (1 h cooldown per generator)
  const notified: string[] = [];
  if (area.cls === 'bad') {
    const owned = (await ownedGens()).filter((g) => haversine([g.lat, g.lon], [lat, lon]) <= r + 20);
    for (const g of owned) {
      if (!(await st.setNx(`notif:${g.id}`, '1', 3600 * 1000))) continue;
      let best: any = null;
      try { const d = 0.0016; const o = await osmFor([g.lat - d, g.lon - d * 1.5, g.lat + d, g.lon + d * 1.5], 6, 8000); const wx = await weather(g.lat, g.lon); const p = plan([g.lat, g.lon], o, windScenarios(wx)); if (p.ok) best = p.spots![0]; } catch {}
      const wx = await weather(g.lat, g.lon);
      const adv = ownerAdvice({ genName: g.name, area, plan: best, wind: wx?.current ?? null, tags });
      const msg = { id: randomBytes(6).toString('hex'), ts: now(), gen: { id: g.id, name: g.name, lat: g.lat, lon: g.lon }, area: { lat, lon, r, p_bad: area.p_bad, reasons: area.reasons }, ...adv, spot: best, read: false };
      await st.zadd(`inbox:${g.owner}`, [{ score: msg.ts, member: JSON.stringify(msg) }]);
      notified.push(g.name);
    }
  }
  return { rating, area, notified_owners: notified.length };
}

export async function addOwnedGen(user: { id: string; name: string }, b: any) {
  const lat = Number(b.lat), lon = Number(b.lon);
  if (!inKyivRegion(lat, lon)) throw E(400, 'Координати поза Україною');
  const mine = (await ownedGens()).filter((g) => g.owner === user.id);
  if (mine.length >= 5) throw E(400, 'Максимум 5 генераторів на акаунт');
  const g = { id: 'own-' + randomBytes(6).toString('hex'), owner: user.id, owner_name: user.name, name: String(b.name || 'Мій генератор').slice(0, 60), type: ['cafe', 'shop', 'house', 'other'].includes(b.type) ? b.type : 'other', lat: Math.round(lat * 1e5) / 1e5, lon: Math.round(lon * 1e5) / 1e5, created: now() };
  await store().zadd('ogens', [{ score: g.created, member: JSON.stringify(g) }]);
  return g;
}
export async function deleteOwnedGen(user: { id: string }, id: string) {
  const st = store();
  const all = await ownedGens();
  const g = all.find((x) => x.id === id && x.owner === user.id);
  if (!g) throw E(404, 'Не знайдено');
  await st.zremByScore('ogens', g.created, g.created);
  for (const x of all) if (x.created === g.created && x.id !== g.id) await st.zadd('ogens', [{ score: x.created, member: JSON.stringify(x) }]);
}
export async function inbox(user: { id: string }) {
  return (await store().zrangeByScore(`inbox:${user.id}`, now() - 30 * 86400, 1e11)).map((s) => J(s)).filter(Boolean).reverse();
}
export async function markRead(user: { id: string }) {
  const st = store();
  const items = (await st.zrangeByScore(`inbox:${user.id}`, 0, 1e11)).map((s) => J<any>(s)).filter(Boolean);
  await st.del(`inbox:${user.id}`);
  if (items.length) await st.zadd(`inbox:${user.id}`, items.map((m) => ({ score: m.ts, member: JSON.stringify({ ...m, read: true }) })));
}
