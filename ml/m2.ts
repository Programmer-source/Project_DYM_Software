// M2 — generator state from node A (noise level, its variability, CO level and slope).
// Unsupervised: noise threshold learned from the bimodal distribution of real data + z-score anomaly on "running" windows.
import { Rec, GenState } from './types';
import { mean, std, percentile, slope, timeSplit, round } from './linalg';

export type Win = { t: number; nMean: number; nStd: number; coMean: number; coSlope: number };
export type M2Model = { thr: number | null; mu: number[]; sd: number[]; zMax: number };
export type M2Metrics = { ok: boolean; reason?: string; method?: 'learned' | 'rules'; n_windows?: number; noise_p10?: number; noise_p90?: number; running_share?: number; anomaly_rate_test?: number };
export const MIN_M2 = 60;

/** One 3-min window ending at time t. co = calibrated ppm series for node A. */
export function windowAt(recs: Rec[], co: (r: Rec) => number | null, t: number, span = 180): Win | null {
  const w = recs.filter((r) => r.ts > t - span && r.ts <= t);
  const n = w.map((r) => r.noise?.level_db_rel).filter((v): v is number => v != null);
  const c = w.map((r) => ({ t: r.ts, v: co(r) })).filter((p): p is { t: number; v: number } => p.v != null);
  if (n.length < 5 && c.length < 5) return null;
  return {
    t,
    nMean: n.length ? mean(n) : NaN,
    nStd: n.length > 1 ? std(n) : 0,
    coMean: c.length ? mean(c.map((p) => p.v)) : NaN,
    coSlope: c.length > 2 ? slope(c) * 60 : 0, // ppm/min
  };
}

const vec = (w: Win) => [w.nMean, w.nStd, w.coMean, w.coSlope];

export function trainM2(recs: Rec[], co: (r: Rec) => number | null): { model: M2Model | null; metrics: M2Metrics } {
  if (!recs.length) return { model: null, metrics: { ok: false, method: 'rules', reason: 'Немає даних вузла A' } };
  const wins: Win[] = [];
  let next = recs[0].ts + 180;
  for (const r of recs) {
    if (r.ts < next) continue;
    const w = windowAt(recs, co, r.ts);
    if (w && isFinite(w.nMean) && isFinite(w.coMean)) wins.push(w);
    next = r.ts + 30;
  }
  if (wins.length < MIN_M2)
    return { model: null, metrics: { ok: false, method: 'rules', n_windows: wins.length, reason: `Недостатньо вікон: ${wins.length} (потрібно ≥ ${MIN_M2}); працюють правила` } };
  const nm = wins.map((w) => w.nMean);
  const p10 = percentile(nm, 0.1), p90 = percentile(nm, 0.9);
  const thr = p90 - p10 >= 4 ? (p10 + p90) / 2 : null;
  const [tr, te] = timeSplit(wins);
  const isRun = (w: Win) => (thr != null ? w.nMean > thr : w.coMean >= 10);
  const run = tr.filter(isRun);
  if (run.length < 20)
    return { model: { thr, mu: [], sd: [], zMax: 3.5 }, metrics: { ok: true, method: 'rules', n_windows: wins.length, noise_p10: round(p10, 1)!, noise_p90: round(p90, 1)!, running_share: round(wins.filter(isRun).length / wins.length, 2)!, reason: 'Замало вікон роботи генератора для моделі аномалій' } };
  const cols = [0, 1, 2, 3].map((j) => run.map((w) => vec(w)[j]));
  const model: M2Model = { thr, mu: cols.map(mean), sd: cols.map((c) => Math.max(std(c), 1e-3)), zMax: 3.5 };
  const teRun = te.filter(isRun);
  const flagged = teRun.filter((w) => maxZ(model, w).z > model.zMax).length;
  return {
    model,
    metrics: {
      ok: true, method: thr != null ? 'learned' : 'rules', n_windows: wins.length,
      noise_p10: round(p10, 1)!, noise_p90: round(p90, 1)!, running_share: round(wins.filter(isRun).length / wins.length, 2)!,
      anomaly_rate_test: teRun.length ? round(flagged / teRun.length, 3)! : null,
    },
  };
}

const NAMES = ['рівень шуму', 'нестабільність шуму', 'рівень CO', 'швидкість росту CO'];
function maxZ(m: M2Model, w: Win) {
  let z = 0, j = -1;
  vec(w).forEach((v, i) => { const zi = Math.abs((v - m.mu[i]) / m.sd[i]); if (isFinite(zi) && zi > z) { z = zi; j = i; } });
  return { z, feature: NAMES[j] };
}

export function stateM2(model: M2Model | null, w: Win | null): { state: GenState | null; reason: string; method: 'learned' | 'rules' } {
  if (!w) return { state: null, reason: 'Немає даних вузла A', method: 'rules' };
  const thr = model?.thr ?? null;
  const on = thr != null && isFinite(w.nMean) ? w.nMean > thr : (w.coMean >= 10 || w.coSlope >= 1);
  const method = thr != null ? 'learned' : 'rules';
  if (!on) return { state: 'off', reason: thr != null ? `шум ${w.nMean.toFixed(1)} дБ(відн.) < поріг ${thr.toFixed(1)}` : `CO ${w.coMean.toFixed(1)} ppm, без росту`, method };
  if (w.coSlope >= 2 && (model?.mu?.length ? w.coMean < model.mu[2] : w.coMean < 10))
    return { state: 'warming', reason: `CO росте на ${w.coSlope.toFixed(1)} ppm/хв`, method };
  if (model && model.mu.length) {
    const { z, feature } = maxZ(model, w);
    if (z > model.zMax) return { state: 'anomaly', reason: `${feature} відхиляється на ${z.toFixed(1)}σ від звичної роботи`, method };
  }
  return { state: 'running', reason: thr != null ? `шум ${w.nMean.toFixed(1)} дБ(відн.) > поріг ${thr.toFixed(1)}` : `CO ${w.coMean.toFixed(1)} ppm`, method };
}
