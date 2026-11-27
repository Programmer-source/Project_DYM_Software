// M3 — CO forecast at node B, +5 and +10 min. Ridge on lag features (30 s bins). Fallback: linear extrapolation.
import { Ridge, ridgeFitCV, ridgePredict, mae, std, timeSplit, round, slope } from './linalg';
import { WindAt } from './types';

export const BIN = 30;
export const HORIZONS = [5, 10]; // minutes
export const MIN_M3 = 120;
export type Pt = { t: number; v: number };
export type M3Model = { horizons: { h: number; ridge: Ridge; resid_sd: number }[]; bearing: number | null };
export type M3Metrics = {
  ok: boolean; reason?: string; n_train?: number; n_test?: number;
  per_h?: { h: number; mae: number; mae_persistence: number; mae_linear: number }[];
};

export function binSeries(pts: Pt[], step = BIN): Map<number, number> {
  const acc = new Map<number, [number, number]>();
  for (const p of pts) {
    if (p.v == null || !isFinite(p.v)) continue;
    const k = Math.floor(p.t / step);
    const a = acc.get(k) || [0, 0];
    a[0] += p.v; a[1]++;
    acc.set(k, a);
  }
  const out = new Map<number, number>();
  acc.forEach((a, k) => out.set(k, a[0] / a[1]));
  return out;
}

export function windFeat(windAt: WindAt | null, t: number, bearing: number | null): [number, number] {
  const w = windAt?.(t);
  if (!w) return [0, 0];
  if (bearing == null) return [w.speed, 0];
  const to = (w.dirFrom + 180) % 360;
  return [w.speed, w.speed * Math.cos(((to - bearing) * Math.PI) / 180)];
}

function feat(B: Map<number, number>, A: Map<number, number>, k: number, wf: [number, number]): number[] | null {
  const b0 = B.get(k), b2 = B.get(k - 2), b4 = B.get(k - 4), a0 = A.get(k), a2 = A.get(k - 2), a4 = A.get(k - 4);
  if ([b0, b2, b4, a0, a2, a4].some((v) => v == null)) return null;
  return [b0!, b2!, b4!, a0!, a2!, a4!, (b0! - b4!) / 2, (a0! - a4!) / 2, wf[0], wf[1]];
}

/** Linear extrapolation of the last 2 min (fallback). */
export function linearForecast(b: Pt[], now: number, hMin: number) {
  const pts = b.filter((p) => p.t >= now - 120 && p.v != null);
  if (pts.length < 3) return null;
  const s = slope(pts);
  const last = pts[pts.length - 1].v;
  return Math.max(0, last + s * hMin * 60);
}

export function trainM3(bPts: Pt[], aPts: Pt[], windAt: WindAt | null, bearing: number | null): { model: M3Model | null; metrics: M3Metrics } {
  const B = binSeries(bPts), A = binSeries(aPts);
  const keys = [...B.keys()].sort((x, y) => x - y);
  const rows: { k: number; x: number[]; ys: number[] }[] = [];
  for (const k of keys) {
    const x = feat(B, A, k, windFeat(windAt, k * BIN, bearing));
    if (!x) continue;
    const ys = HORIZONS.map((h) => B.get(k + (h * 60) / BIN));
    if (ys.some((v) => v == null)) continue;
    rows.push({ k, x, ys: ys as number[] });
  }
  if (rows.length < MIN_M3)
    return { model: null, metrics: { ok: false, reason: `Недостатньо безперервних реальних рядів A+B: ${rows.length} (потрібно ≥ ${MIN_M3}, ≈ ${Math.ceil((MIN_M3 * BIN) / 3600 + 0.2)} год синхронних даних)` } };
  const [tr, te] = timeSplit(rows);
  const per_h: M3Metrics['per_h'] = [];
  const horizons: M3Model['horizons'] = [];
  HORIZONS.forEach((h, i) => {
    const m = ridgeFitCV(tr.map((r) => r.x), tr.map((r) => r.ys[i]));
    const pred = te.map((r) => Math.max(0, ridgePredict(m, r.x)));
    const y = te.map((r) => r.ys[i]);
    const persist = te.map((r) => r.x[0]);
    const lin = te.map((r) => Math.max(0, r.x[0] + r.x[6] * h));
    per_h.push({ h, mae: round(mae(y, pred), 2)!, mae_persistence: round(mae(y, persist), 2)!, mae_linear: round(mae(y, lin), 2)! });
    const full = ridgeFitCV(rows.map((r) => r.x), rows.map((r) => r.ys[i]));
    horizons.push({ h, ridge: full, resid_sd: std(y.map((v, j) => v - pred[j])) });
  });
  return { model: { horizons, bearing }, metrics: { ok: true, n_train: tr.length, n_test: te.length, per_h } };
}

export type Forecast = { h: number; value: number; lo: number; hi: number; method: 'ml' | 'linear' };

export function forecastM3(model: M3Model | null, bPts: Pt[], aPts: Pt[], now: number, windAt: WindAt | null): Forecast[] {
  const B = binSeries(bPts), A = binSeries(aPts);
  const k = Math.floor(now / BIN);
  // use the latest complete bin (k or k-1)
  const kk = B.has(k) && A.has(k) ? k : k - 1;
  const out: Forecast[] = [];
  for (const h of HORIZONS) {
    const mh = model?.horizons.find((x) => x.h === h);
    const x = mh ? feat(B, A, kk, windFeat(windAt, kk * BIN, model!.bearing)) : null;
    if (mh && x) {
      const v = Math.max(0, ridgePredict(mh.ridge, x));
      out.push({ h, value: v, lo: Math.max(0, v - 1.96 * mh.resid_sd), hi: v + 1.96 * mh.resid_sd, method: 'ml' });
    } else {
      const v = linearForecast(bPts, now, h);
      if (v == null) continue;
      const recent = bPts.filter((p) => p.t >= now - 120).map((p) => p.v);
      const sd = Math.max(std(recent), 0.5);
      out.push({ h, value: v, lo: Math.max(0, v - 2 * sd * (h / 5)), hi: v + 2 * sd * (h / 5), method: 'linear' });
    }
  }
  return out;
}
