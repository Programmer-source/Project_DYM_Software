// M5 — generator placement planner around a real OSM building.
import { LL, XY, toXY, toLL, dist, lineDist, inPoly, centroid, segDist } from './geo';
import { plume } from './m4';
import { Wind } from './types';

export type OsmData = {
  buildings: { id: number; poly: LL[]; name?: string; kind?: string }[];
  entrances: { lat: number; lon: number }[];
  pois: { lat: number; lon: number; kind: string; name?: string }[];
  footways: LL[][];
  sensitive: { lat: number; lon: number; kind: string; name?: string }[];
  stops: { lat: number; lon: number }[];
  generators: { id: number; lat: number; lon: number; source?: string }[];
  fetched_at?: number;
};

export const SENS_UA: Record<string, string> = {
  school: 'школи', kindergarten: 'дитсадка', hospital: 'лікарні', clinic: 'поліклініки', playground: 'дитмайданчика', doctors: 'медзакладу',
};

export type WindScenario = Wind & { w: number };
export type Spot = { lat: number; lon: number; reduction_pct: number; dist_entrance_m: number; reason: string };
export type PlanResult = {
  ok: boolean; reason?: string; building?: { id: number; name?: string; poly: LL[] };
  entrances?: { lat: number; lon: number; assumed: boolean }[]; naive?: { lat: number; lon: number };
  spots?: Spot[]; winds_used?: number; method: string;
};

function nearestEdgePoint(p: XY, poly: XY[]): { pt: XY; d: number } {
  let best = { pt: poly[0], d: Infinity };
  for (let i = 1; i < poly.length; i++) {
    const a = poly[i - 1], b = poly[i];
    const dx = b[0] - a[0], dy = b[1] - a[1], L = dx * dx + dy * dy;
    const t = L ? Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / L)) : 0;
    const q: XY = [a[0] + t * dx, a[1] + t * dy];
    const d = dist(p, q);
    if (d < best.d) best = { pt: q, d };
  }
  return best;
}
const polyDist = (p: XY, poly: XY[]) => nearestEdgePoint(p, poly).d;

export function plan(at: LL, osm: OsmData, winds: WindScenario[]): PlanResult {
  const b = osm.buildings.find((x) => inPoly([at[1], at[0]], x.poly.map((q) => [q[1], q[0]] as XY)));
  if (!b) return { ok: false, reason: 'Тут немає будівлі в OpenStreetMap. Торкніться контуру будівлі.', method: 'none' };
  const o = at;
  const poly = b.poly.map((q) => toXY(q, o));
  const c = centroid(poly);
  const others = osm.buildings.filter((x) => x.id !== b.id).map((x) => x.poly.map((q) => toXY(q, o))).filter((pl) => pl.some((q) => dist(q, c) < 120));
  const foot = osm.footways.map((l) => l.map((q) => toXY(q, o))).filter((l) => l.some((q) => dist(q, c) < 150));
  const sens = osm.sensitive.map((s) => ({ ...s, xy: toXY([s.lat, s.lon], o) })).filter((s) => dist(s.xy, c) < 150);
  // entrances: real OSM entrance nodes on this building, else assumed = edge point closest to a footway
  let ent = osm.entrances.map((e) => toXY([e.lat, e.lon], o)).filter((e) => polyDist(e, poly) < 3 || inPoly(e, poly));
  let assumed = false;
  if (!ent.length) {
    assumed = true;
    let best: { pt: XY; d: number } | null = null;
    for (const l of foot) for (const q of l) { const e = nearestEdgePoint(q, poly); const d = lineDist(e.pt, l); if (!best || d < best.d) best = { pt: e.pt, d }; }
    ent = [best ? best.pt : nearestEdgePoint([c[0], c[1] - 1000], poly).pt];
  }
  const out = (p: XY, m: number): XY => { const v = [p[0] - c[0], p[1] - c[1]]; const L = Math.hypot(v[0], v[1]) || 1; return [p[0] + (v[0] / L) * m, p[1] + (v[1] / L) * m]; };
  const naive = out(ent[0], 1.5);
  const ws: WindScenario[] = winds.length ? winds : [0, 45, 90, 135, 180, 225, 270, 315].map((d) => ({ dirFrom: d, speed: 2, w: 1 / 8 }));

  const footSamples: XY[] = [];
  for (const l of foot) for (let i = 1; i < l.length; i++) { const a = l[i - 1], bb = l[i]; const n = Math.max(1, Math.floor(dist(a, bb) / 5)); for (let k = 0; k <= n; k++) footSamples.push([a[0] + ((bb[0] - a[0]) * k) / n, a[1] + ((bb[1] - a[1]) * k) / n]); }

  const evalAt = (p: XY) => {
    let entE = 0, sensE = 0, footE = 0;
    for (const w of ws) {
      for (const e of ent) entE += w.w * plume(p, 1, e, w);
      for (const s of sens) sensE += w.w * plume(p, 1, s.xy, w);
      const near = footSamples.filter((f) => dist(f, p) < 60);
      if (near.length) footE += (w.w * near.reduce((s, f) => s + plume(p, 1, f, w), 0)) / near.length;
    }
    let noise = 0;
    for (const e of ent) noise += 1 / Math.max(dist(p, e), 1) ** 2;
    for (const s of sens) noise += 2 / Math.max(dist(p, s.xy), 1) ** 2;
    return { entE, sensE, footE, noise };
  };
  const n0 = evalAt(naive);
  const total = (r: ReturnType<typeof evalAt>) =>
    r.entE / (n0.entE || 1e-9) + (2 * r.sensE) / (n0.entE || 1e-9) + (0.5 * r.footE) / (n0.footE || n0.entE || 1e-9) + (0.3 * r.noise) / (n0.noise || 1e-9);

  const xs = poly.map((p) => p[0]), ys = poly.map((p) => p[1]);
  const cands: { p: XY; t: number; r: ReturnType<typeof evalAt> }[] = [];
  const domW = ws.reduce((a, b2) => (b2.w > a.w ? b2 : a), ws[0]);
  for (let x = Math.min(...xs) - 30; x <= Math.max(...xs) + 30; x += 2)
    for (let y = Math.min(...ys) - 30; y <= Math.max(...ys) + 30; y += 2) {
      const p: XY = [x, y];
      const db = polyDist(p, poly);
      if (inPoly(p, poly) || db < 1 || db > 30) continue; // cable reach ≤ 30 m
      if (others.some((pl) => inPoly(p, pl) || polyDist(p, pl) < 1)) continue;
      if (foot.some((l) => lineDist(p, l) < 2)) continue; // not on a footway
      if (ent.some((e) => dist(p, e) < 5)) continue; // ≥ 5 m from entrances
      const th = (((domW.dirFrom + 180) % 360) * Math.PI) / 180;
      const upwind = sens.some((s) => { const dx = s.xy[0] - p[0], dy = s.xy[1] - p[1]; const al = dx * Math.sin(th) + dy * Math.cos(th); const cr = Math.abs(dx * Math.cos(th) - dy * Math.sin(th)); return al > 0 && al < 60 && cr < al * 0.5; });
      if (upwind) continue;
      const r = evalAt(p);
      cands.push({ p, t: total(r) + 0.01 * db, r });
    }
  if (!cands.length) return { ok: false, reason: 'Поруч з будівлею немає безпечного місця (тротуари, входи, інші будівлі).', method: 'plume' };
  cands.sort((a, b2) => a.t - b2.t);
  const picks: typeof cands = [];
  for (const cnd of cands) { if (picks.every((p) => dist(p.p, cnd.p) >= 6)) picks.push(cnd); if (picks.length === 3) break; }
  const spots: Spot[] = picks.map((k) => {
    const dE = Math.min(...ent.map((e) => dist(e, k.p)));
    const red = Math.round(100 * (1 - k.r.entE / (n0.entE || 1e-9)));
    const ds = sens.length ? Math.min(...sens.map((s) => dist(s.xy, k.p))) : null;
    const fd = foot.length ? Math.min(...foot.map((l) => lineDist(k.p, l))) : null;
    const parts = [`${dE.toFixed(0)} м від входу`];
    if (fd != null) parts.push(`${fd.toFixed(0)} м від тротуару`);
    if (ds != null && ds < 150) { const s = sens.reduce((a, s2) => (dist(s2.xy, k.p) < dist(a.xy, k.p) ? s2 : a)); parts.push(`${ds.toFixed(0)} м від ${SENS_UA[s.kind] || 'чутливого місця'}`); }
    parts.push(`вітер (${domW.dirFrom.toFixed(0)}°) відносить вихлоп від входу`);
    const ll = toLL(k.p, o);
    return { lat: ll[0], lon: ll[1], reduction_pct: Math.max(0, Math.min(99, red)), dist_entrance_m: Math.round(dE), reason: parts.join(', ') };
  });
  const nl = toLL(naive, o);
  return {
    ok: true, building: { id: b.id, name: b.name, poly: b.poly },
    entrances: ent.map((e) => { const l = toLL(e, o); return { lat: l[0], lon: l[1], assumed }; }),
    naive: { lat: nl[0], lon: nl[1] }, spots, winds_used: ws.length, method: winds.length ? 'plume+wind' : 'plume (вітер невідомий — усі напрямки)',
  };
}
export { segDist };
