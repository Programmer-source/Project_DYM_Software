// Derived metrics for /api/latest from recent real records of nodes A and B.
import { Rec, TH, Status, WindAt } from './types';
import { M1Model, coPpm, pmCorr } from './m1';
import { M3Model, forecastM3, Forecast, Pt } from './m3';
import { M2Model, stateM2, windowAt } from './m2';
import { mean, round, clamp } from './linalg';

export type Models = { m1A?: M1Model | null; m1B?: M1Model | null; m3?: M3Model | null; m2?: M2Model | null; trained_at?: number };

export type Derived = {
  co_a_ppm: number | null; co_b_ppm: number | null; pm25_corr: number | null;
  share_at_entrance: number | null; exposure_10min: { co_ppm: number | null; pm25: number | null; minutes: number };
  status: Status | null; status_reason: string; forecast: Forecast[]; early_warning: string | null;
  generator: { state: string | null; reason: string; method: string };
  calibration: { A: string; B: string };
};

const m1 = (pts: Pt[], t0: number, t1: number) => {
  const v = pts.filter((p) => p.t > t0 && p.t <= t1).map((p) => p.v);
  return v.length ? mean(v) : null;
};

export function computeDerived(
  a: Rec[], b: Rec[], now: number, onlineA: boolean, onlineB: boolean, models: Models, windAt: WindAt | null,
): Derived {
  const coA = (r: Rec) => coPpm(r, 'A', models.m1A);
  const coB = (r: Rec) => coPpm(r, 'B', models.m1B);
  const aPts: Pt[] = a.map((r) => ({ t: r.ts, v: coA(r) as number })).filter((p) => p.v != null);
  const bPts: Pt[] = b.map((r) => ({ t: r.ts, v: coB(r) as number })).filter((p) => p.v != null);
  const pmPts: Pt[] = b.map((r) => ({ t: r.ts, v: r.pm && r.pm.ok !== false ? (pmCorr(r.pm.pm25, r.env?.rh) as number) : (null as any) })).filter((p) => p.v != null);
  const coA1 = onlineA ? m1(aPts, now - 60, now) : null;
  const coB1 = onlineB ? m1(bPts, now - 60, now) : null;
  const pm1 = onlineB ? m1(pmPts, now - 60, now) : null;
  const lastA = a[a.length - 1], lastB = b[b.length - 1];
  const warm = !!(lastA?.co?.warming_up || lastB?.co?.warming_up);

  let share: number | null = null;
  if (onlineA && onlineB && !warm && coA1 != null && coB1 != null && coA1 >= 1) share = clamp(coB1 / coA1, 0, 1);

  let status: Status | null = null, reason = 'Вузол B (вхід) офлайн';
  if (onlineB && (coB1 != null || pm1 != null)) {
    const co = coB1 ?? 0, pm = pm1 ?? 0;
    if (co >= TH.coDanger || pm >= TH.pmDanger) { status = 'danger'; reason = co >= TH.coDanger ? `CO ${co.toFixed(0)} ppm ≥ ${TH.coDanger}` : `PM2.5 ${pm.toFixed(0)} мкг/м³ ≥ ${TH.pmDanger}`; }
    else if (co >= TH.coAttention || pm >= TH.pmAttention) { status = 'attention'; reason = co >= TH.coAttention ? `CO ${co.toFixed(0)} ppm ≥ ${TH.coAttention}` : `PM2.5 ${pm.toFixed(0)} мкг/м³ ≥ ${TH.pmAttention}`; }
    else { status = 'good'; reason = `CO ${co.toFixed(1)} ppm, PM2.5 ${pm.toFixed(0)} мкг/м³ — нижче порогів`; }
    if (lastB?.alert === 'red' && status !== 'danger') { status = 'danger'; reason = 'Вузол B сам подав червоний сигнал'; }
  }

  const forecast = onlineB ? forecastM3(models.m3 ?? null, bPts, aPts, now, windAt) : [];
  let early: string | null = null;
  for (const f of forecast) if (status !== 'danger' && f.value >= TH.coDanger) { early = `Через ${f.h} хв CO біля входу може досягти ${f.value.toFixed(0)} ppm`; break; }
  if (!early) for (const f of forecast) if (status === 'good' && f.value >= TH.coAttention) { early = `Через ${f.h} хв CO може перевищити ${TH.coAttention} ppm`; break; }

  const gw = onlineA ? windowAt(a, coA, now) : null;
  const gen = stateM2(models.m2 ?? null, gw);

  return {
    co_a_ppm: round(coA1, 1), co_b_ppm: round(coB1, 1), pm25_corr: round(pm1, 1),
    share_at_entrance: round(share, 3),
    exposure_10min: { co_ppm: round(m1(bPts, now - 600, now), 1), pm25: round(m1(pmPts, now - 600, now), 1), minutes: 10 },
    status, status_reason: reason,
    forecast: forecast.map((f) => ({ ...f, value: round(f.value, 1)!, lo: round(f.lo, 1)!, hi: round(f.hi, 1)! })),
    early_warning: early,
    generator: { state: gen.state, reason: gen.reason, method: gen.method },
    calibration: { A: models.m1A ? `M1 (${models.m1A.target})` : 'ppm_est прошивки', B: models.m1B ? `M1 (${models.m1B.target})` : 'ppm_est прошивки' },
  };
}
