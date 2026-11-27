// M1 — calibration of relative MQ-7 readings → CO ppm (ridge, log target) + PM2.5 humidity correction.
import { Rec } from './types';
import { Ridge, ridgeFitCV, ridgePredict, mae, r2, timeSplit, round, clamp } from './linalg';

export type RefPoint = { ts: number; co_ref_ppm: number };
export type M1Model = { node: 'A' | 'B'; ridge: Ridge; target: 'reference' | 'ppm_est' };
export type M1Metrics = {
  node: 'A' | 'B'; ok: boolean; reason?: string; target?: 'reference' | 'ppm_est';
  n_train?: number; n_test?: number; mae?: number; r2?: number; mae_firmware?: number | null;
};

export const MIN_M1 = 60;

export function pmCorr(pm25: number | null | undefined, rh: number | null | undefined) {
  if (pm25 == null) return null;
  if (rh == null) return pm25;
  const f = clamp(rh / 100, 0, 0.95);
  return pm25 / (1 + (0.25 * f * f) / (1 - f));
}

export function featM1(r: Rec, node: 'A' | 'B'): number[] | null {
  const c = r.co;
  if (!c || c.warming_up || c.ratio == null || c.v_ao == null || !(c.ratio > 0)) return null;
  const base = [c.ratio, Math.log(c.ratio), c.v_ao];
  if (node === 'A') return base;
  const e = r.env;
  if (!e || e.ok === false || e.t_c == null || e.rh == null) return null;
  return [...base, e.t_c, e.rh];
}

function nearestRef(refs: RefPoint[], ts: number, tol = 30) {
  let lo = 0, hi = refs.length - 1;
  while (lo < hi) { const m = (lo + hi) >> 1; if (refs[m].ts < ts) lo = m + 1; else hi = m; }
  let best: RefPoint | null = null;
  for (const i of [lo - 1, lo]) {
    const r = refs[i];
    if (r && Math.abs(r.ts - ts) <= tol && (!best || Math.abs(r.ts - ts) < Math.abs(best.ts - ts))) best = r;
  }
  return best;
}

export function trainM1(recs: Rec[], node: 'A' | 'B', refs: RefPoint[] = []): { model: M1Model | null; metrics: M1Metrics } {
  const sortedRefs = [...refs].sort((a, b) => a.ts - b.ts);
  const useRef = node === 'B' && sortedRefs.length > 0;
  const rows: { x: number[]; y: number; fw: number | null }[] = [];
  for (const r of recs) {
    const x = featM1(r, node);
    if (!x) continue;
    let y: number | null = null;
    if (useRef) y = nearestRef(sortedRefs, r.ts)?.co_ref_ppm ?? null;
    else y = r.co?.ppm_est ?? null;
    if (y == null || !isFinite(y) || y < 0) continue;
    rows.push({ x, y, fw: r.co?.ppm_est ?? null });
  }
  const target = useRef ? 'reference' : 'ppm_est';
  if (rows.length < MIN_M1)
    return { model: null, metrics: { node, ok: false, target, reason: `Недостатньо реальних зразків: ${rows.length} (потрібно ≥ ${MIN_M1})` } };
  const [tr, te] = timeSplit(rows);
  const ridge = ridgeFitCV(tr.map((r) => r.x), tr.map((r) => Math.log1p(r.y)));
  const pred = te.map((r) => Math.max(0, Math.expm1(ridgePredict(ridge, r.x))));
  const y = te.map((r) => r.y);
  const fwPairs = te.filter((r) => r.fw != null);
  // refit on all data for production use
  const full = ridgeFitCV(rows.map((r) => r.x), rows.map((r) => Math.log1p(r.y)));
  return {
    model: { node, ridge: full, target },
    metrics: {
      node, ok: true, target, n_train: tr.length, n_test: te.length,
      mae: round(mae(y, pred), 2), r2: round(r2(y, pred), 3),
      mae_firmware: useRef && fwPairs.length ? round(mae(fwPairs.map((r) => r.y), fwPairs.map((r) => r.fw as number)), 2) : null,
    },
  };
}

/** Calibrated CO ppm for one record; fallback = firmware ppm_est. */
export function coPpm(r: Rec | null | undefined, node: 'A' | 'B', model?: M1Model | null): number | null {
  if (!r || !r.co || r.co.warming_up) return null;
  if (model) {
    const x = featM1(r, node);
    if (x) return Math.max(0, Math.expm1(ridgePredict(model.ridge, x)));
  }
  return r.co.ppm_est ?? null;
}
