// M6 — city risk zones: H3 res 9 hexagons, DBSCAN generator clusters, 0–100 score + top reason.
import { latLngToCell, cellToBoundary, cellToLatLng, gridDisk } from 'h3-js';
import { LL, toXY, dist, lineLength } from './geo';
import { Wind } from './types';
import { SENS_UA } from './m5';

export type Gen = { lat: number; lon: number; w: number; kind: 'sensor' | 'report' | 'osm' };
export type ZoneIn = {
  gens: Gen[]; pois: { lat: number; lon: number }[]; stops: { lat: number; lon: number }[];
  footways: LL[][]; sensitive: { lat: number; lon: number; kind: string; name?: string }[]; wind: Wind | null;
};
export type Zone = { h3: string; boundary: LL[]; score: number; reason: string; gens: number; cluster: number | null };

export function dbscan(pts: [number, number][], eps: number, minPts: number): number[] {
  const lab = new Array(pts.length).fill(-2); // -2 unvisited, -1 noise
  let c = 0;
  const nb = (i: number) => pts.map((_, j) => j).filter((j) => dist(pts[i], pts[j]) <= eps);
  for (let i = 0; i < pts.length; i++) {
    if (lab[i] !== -2) continue;
    const N = nb(i);
    if (N.length < minPts) { lab[i] = -1; continue; }
    lab[i] = c;
    const q = [...N];
    while (q.length) {
      const j = q.pop()!;
      if (lab[j] === -1) lab[j] = c;
      if (lab[j] !== -2) continue;
      lab[j] = c;
      const Nj = nb(j);
      if (Nj.length >= minPts) q.push(...Nj);
    }
    c++;
  }
  return lab;
}

const plural = (n: number, a: string, b: string, c: string) => { const m = n % 10, h = n % 100; return m === 1 && h !== 11 ? a : m >= 2 && m <= 4 && (h < 12 || h > 14) ? b : c; };
export const gensWord = (n: number) => `${n} ${plural(n, 'генератор', 'генератори', 'генераторів')}`;

export function zones(inp: ZoneIn, res = 9): { zones: Zone[]; clusters: { id: number; size: number; lat: number; lon: number }[]; method: string } {
  const live = inp.gens.filter((g) => g.kind !== 'osm');
  if (!inp.gens.length) return { zones: [], clusters: [], method: 'none' };
  const o: LL = [inp.gens[0].lat, inp.gens[0].lon];
  const gxy = inp.gens.map((g) => toXY([g.lat, g.lon], o));
  // DBSCAN on live generators (sensors + reports) only
  const liveIdx = inp.gens.map((g, i) => (g.kind !== 'osm' ? i : -1)).filter((i) => i >= 0);
  const useDb = live.length >= 3;
  const lab = useDb ? dbscan(liveIdx.map((i) => gxy[i]), 60, 3) : [];
  const clusterOf = new Map<number, number>();
  liveIdx.forEach((gi, k) => { if (lab[k] >= 0) clusterOf.set(gi, lab[k]); });
  const clusters: { id: number; size: number; lat: number; lon: number }[] = [];
  new Set(lab.filter((l) => l >= 0)).forEach((id) => {
    const m = liveIdx.filter((_, k) => lab[k] === id).map((i) => inp.gens[i]);
    clusters.push({ id, size: m.length, lat: m.reduce((s, g) => s + g.lat, 0) / m.length, lon: m.reduce((s, g) => s + g.lon, 0) / m.length });
  });

  const cells = new Set<string>();
  inp.gens.forEach((g) => gridDisk(latLngToCell(g.lat, g.lon, res), 1).forEach((c) => cells.add(c)));
  const sxy = inp.sensitive.map((s) => ({ ...s, xy: toXY([s.lat, s.lon], o) }));
  const pxy = inp.pois.map((p) => toXY([p.lat, p.lon], o));
  const stxy = inp.stops.map((p) => toXY([p.lat, p.lon], o));
  const fxy = inp.footways.map((l) => l.map((q) => toXY(q, o)));
  const th = inp.wind ? (((inp.wind.dirFrom + 180) % 360) * Math.PI) / 180 : null;
  const out: Zone[] = [];
  cells.forEach((cell) => {
    const [la, lo] = cellToLatLng(cell);
    const c = toXY([la, lo], o);
    const R = 180; // ≈ hex radius at res 9
    const near = inp.gens.map((g, i) => ({ g, i, d: dist(gxy[i], c) })).filter((x) => x.d < R);
    let gw = 0, windE = 0;
    for (const x of near) {
      gw += x.g.w * Math.exp(-x.d / 120);
      if (th != null) { const dx = c[0] - gxy[x.i][0], dy = c[1] - gxy[x.i][1]; const al = dx * Math.sin(th) + dy * Math.cos(th); if (al > 0) windE += x.g.w * 0.5 * Math.exp(-x.d / 100); }
    }
    if (gw < 0.05) return;
    const pois = pxy.filter((p) => dist(p, c) < R).length, stops = stxy.filter((p) => dist(p, c) < R).length;
    const footLen = fxy.reduce((s, l) => s + (l.some((q) => dist(q, c) < R) ? lineLength(l) : 0), 0);
    const footfall = pois + 3 * stops + footLen / 100;
    // sensitive places within 50 m of any generator in this hex
    let sensHit = 0, sensKind = '';
    let gensNearSens = 0;
    for (const s of sxy) {
      if (dist(s.xy, c) > R) continue;
      const k = near.filter((x) => dist(gxy[x.i], s.xy) <= 50).length;
      if (k) { sensHit++; if (k > gensNearSens) { gensNearSens = k; sensKind = s.kind; } }
    }
    const cl = near.map((x) => clusterOf.get(x.i)).find((v) => v != null) ?? null;
    const clSize = cl != null ? clusters.find((k) => k.id === cl)!.size : 0;
    const raw = gw * (1 + 0.3 * Math.log1p(footfall)) + 1.5 * sensHit + (cl != null ? 1 + 0.2 * clSize : 0) + windE;
    const score = Math.round(100 * (1 - Math.exp(-raw / 4)));
    const ng = near.length;
    let reason: string;
    if (sensHit) reason = `${gensWord(gensNearSens)} в межах 50 м від ${SENS_UA[sensKind] || 'чутливого місця'}`;
    else if (cl != null) reason = `Скупчення: ${gensWord(clSize)} працюють поруч на одній вулиці`;
    else if (footfall >= 10) reason = `${gensWord(ng)} у людному місці (${pois} закладів, ${stops} зупинок)`;
    else reason = `${gensWord(ng)} поруч`;
    if (score >= 5) out.push({ h3: cell, boundary: cellToBoundary(cell) as LL[], score, reason, gens: ng, cluster: cl });
  });
  out.sort((a, b) => b.score - a.score);
  return { zones: out, clusters, method: useDb ? 'dbscan+weighted' : 'weighted (мало живих генераторів для кластерів)' };
}
