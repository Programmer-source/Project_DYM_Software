// Unit tests of the algorithms (deterministic fixtures — test inputs only, never stored or shown in the app).
import { describe, it, expect } from 'vitest';
import { ridgeFit, ridgePredict, mae } from './linalg';
import { pmCorr, trainM1 } from './m1';
import { trainM3, linearForecast } from './m3';
import { plume } from './m4';
import { dbscan, zones } from './m6';
import { advise } from './advice';
import { plan } from './m5';
import { stateM2 } from './m2';

describe('linalg', () => {
  it('ridge recovers a linear relation', () => {
    const X = Array.from({ length: 50 }, (_, i) => [i, (i * 7) % 11]);
    const y = X.map(([a, b]) => 2 * a - 3 * b + 5);
    const m = ridgeFit(X, y, 1e-6);
    expect(mae(y, X.map((x) => ridgePredict(m, x)))).toBeLessThan(1e-3);
  });
});

describe('M1', () => {
  it('humidity correction lowers PM in humid air and is clamped', () => {
    expect(pmCorr(20, 0)).toBe(20);
    expect(pmCorr(20, 90)!).toBeLessThan(20);
    expect(pmCorr(20, 100)!).toBeGreaterThan(0);
    expect(pmCorr(null, 50)).toBeNull();
  });
  it('refuses to train on too little data', () => {
    const r = trainM1([], 'B');
    expect(r.model).toBeNull();
    expect(r.metrics.ok).toBe(false);
  });
});

describe('M3', () => {
  it('needs enough synchronous data, falls back to linear extrapolation', () => {
    expect(trainM3([], [], null, null).model).toBeNull();
    const pts = Array.from({ length: 25 }, (_, i) => ({ t: 1000 + i * 5, v: 10 + i * 0.5 }));
    expect(linearForecast(pts, 1120, 5)!).toBeGreaterThan(10 + 24 * 0.5);
  });
});

describe('M2', () => {
  it('rules: quiet + flat CO → off', () => {
    expect(stateM2(null, { t: 0, nMean: 30, nStd: 1, coMean: 2, coSlope: 0 }).state).toBe('off');
    expect(stateM2(null, { t: 0, nMean: 30, nStd: 1, coMean: 40, coSlope: 0 }).state).toBe('running');
  });
});

describe('M4 plume', () => {
  it('downwind > upwind, symmetric across the wind axis', () => {
    const w = { speed: 2, dirFrom: 180 }; // blows to the north
    const down = plume([0, 0], 1, [0, 10], w), up = plume([0, 0], 1, [0, -10], w);
    expect(down).toBeGreaterThan(up * 5);
    expect(plume([0, 0], 1, [3, 10], w)).toBeCloseTo(plume([0, 0], 1, [-3, 10], w), 9);
  });
});

describe('M5 planner', () => {
  it('moves the generator away from the entrance with a positive reduction', () => {
    const o = [50.45, 30.52];
    const d = 0.0001; // ~11 m
    const poly: [number, number][] = [[o[0], o[1]], [o[0] + d, o[1]], [o[0] + d, o[1] + 2 * d], [o[0], o[1] + 2 * d], [o[0], o[1]]];
    const r = plan([o[0] + d / 2, o[1] + d], { buildings: [{ id: 1, poly }], entrances: [{ lat: o[0], lon: o[1] + d }], pois: [], footways: [], sensitive: [], stops: [], generators: [] }, [{ speed: 2, dirFrom: 0, w: 1 }]);
    expect(r.ok).toBe(true);
    expect(r.spots!.length).toBeGreaterThan(0);
    expect(r.spots![0].reduction_pct).toBeGreaterThan(50);
    expect(r.spots![0].dist_entrance_m).toBeGreaterThanOrEqual(5);
  });
});

describe('M6 zones', () => {
  it('dbscan finds one cluster and a noise point', () => {
    const lab = dbscan([[0, 0], [20, 0], [40, 0], [1000, 0]], 60, 3);
    expect(lab.slice(0, 3).every((l) => l === 0)).toBe(true);
    expect(lab[3]).toBe(-1);
  });
  it('generators near a kindergarten score higher and name the reason', () => {
    const g = (lat: number, lon: number) => ({ lat, lon, w: 1, kind: 'report' as const });
    const base = { pois: [], stops: [], footways: [], wind: null };
    const gens = [g(50.45, 30.52), g(50.4501, 30.5202), g(50.4502, 30.5204)];
    const a = zones({ ...base, gens, sensitive: [] });
    const b = zones({ ...base, gens, sensitive: [{ lat: 50.4501, lon: 30.5201, kind: 'kindergarten' }] });
    expect(Math.max(...b.zones.map((z) => z.score))).toBeGreaterThan(Math.max(...a.zones.map((z) => z.score)));
    expect(b.zones[0].reason).toContain('дитсадка');
    expect(a.clusters.length).toBe(1);
  });
});

describe('advice', () => {
  const D: any = { co_a_ppm: 80, co_b_ppm: 40, pm25_corr: 10, share_at_entrance: 0.5, exposure_10min: { co_ppm: 30 }, status: 'danger', status_reason: 'CO 40 ppm ≥ 35', forecast: [], early_warning: null, generator: { state: 'running', reason: '', method: 'rules' }, calibration: {} };
  it('danger → close door first, max 3 tips, each with a number', () => {
    const t = advise({ derived: D, onlineA: true, onlineB: true, plan: { reduction_pct: 70, dist_entrance_m: 8 } });
    expect(t[0].id).toBe('close');
    expect(t.length).toBeLessThanOrEqual(3);
    expect(t.find((x) => x.id === 'move')!.why).toMatch(/50%/);
  });
  it('no data → honest message', () => {
    expect(advise({ derived: null, onlineA: false, onlineB: false })[0].id).toBe('nodata');
  });
});

import { rateDistricts } from './m7';
describe('M7 districts', () => {
  const sq = (la: number, lo: number, s = 0.02): [number, number][] => [[la, lo], [la + s, lo], [la + s, lo + s], [la, lo + s], [la, lo]];
  const ds = [{ name: 'Чистий', rings: [sq(50.40, 30.40)] }, { name: 'Брудний', rings: [sq(50.45, 30.50)] }, { name: 'Порожній', rings: [sq(50.50, 30.60)] }];
  const cov = (la: number, lo: number) => Array.from({ length: 16 }, (_, i) => ({ lat: la + 0.0025 + 0.005 * (i % 4), lon: lo + 0.0025 + 0.005 * Math.floor(i / 4), km2: 0.2 }));
  const gens = Array.from({ length: 8 }, (_, i) => ({ lat: 50.46 + i * 0.0002, lon: 30.51, w: 1, kind: 'report' as const }));
  const r = rateDistricts(ds, { gens, sensitive: [{ lat: 50.4601, lon: 30.5101, kind: 'school' }], pois: [], stops: [], covered: [...cov(50.40, 30.40), ...cov(50.45, 30.50)], points: [], sensors: [] });
  it('ranks the district with a generator cluster next to a school lower', () => {
    const c = r.districts.find((d) => d.name === 'Чистий')!, b = r.districts.find((d) => d.name === 'Брудний')!;
    expect(c.rating!).toBeGreaterThan(b.rating!);
    expect(b.near_sensitive).toBe(1);
    expect(b.clusters).toBeGreaterThan(0);
    expect(b.tips.length).toBeGreaterThan(0);
  });
  it('no data → no rating, honest', () => {
    const e = r.districts.find((d) => d.name === 'Порожній')!;
    expect(e.rating).toBeNull();
    expect(e.confidence).toBe('низька');
    expect(r.city.tips.length).toBeGreaterThan(0);
  });
});

import { classifyArea, sentiment, ownerAdvice } from './m8';
describe('M8 community classifier', () => {
  const base = { gens_in_radius: 0, zone_score: null, walk_co: null, sensitive_near: 0 };
  const R = (score: number, comment: string, tags: string[] = []) => ({ id: String(Math.random()), user: 'u', lat: 50.45, lon: 30.52, r: 100, score, tags, comment, ts: 1e9 });
  it('Ukrainian sentiment handles complaints and "без диму"', () => {
    expect(sentiment('Смердить вихлопом, діти кашляють')).toBeLessThan(0);
    expect(sentiment('Чисто, без диму, тихо')).toBeGreaterThan(0);
  });
  it('many bad ratings + generators → bad; good ratings, no generators → good', () => {
    const bad = classifyArea(50.45, 30.52, 100, [R(1, 'дим і сморід', ['smoke']), R(2, 'шумно, гуде генератор', ['noise'])], { ...base, gens_in_radius: 3 }, 1e9);
    const good = classifyArea(50.45, 30.52, 100, [R(5, 'чисто і тихо', ['clean']), R(4, 'нормально')], base, 1e9);
    expect(bad.cls).toBe('bad');
    expect(good.cls).toBe('good');
    expect(bad.p_bad).toBeGreaterThan(good.p_bad);
  });
  it('no data → unknown', () => { expect(classifyArea(50.45, 30.52, 100, [], base).cls).toBe('unknown'); });
  it('owner advice uses the planner numbers', () => {
    const a = classifyArea(50.45, 30.52, 100, [R(1, 'дим')], { ...base, gens_in_radius: 1 }, 1e9);
    const t = ownerAdvice({ genName: 'Кава', area: a, plan: { reduction_pct: 72, dist_entrance_m: 9, reason: '9 м від входу' }, wind: null, tags: ['smoke'] });
    expect(t.steps[0]).toContain('−72%');
  });
});

import { analyse } from './analyst';
describe('forecast analyst', () => {
  it('turns forecast numbers into text without inventing numbers', () => {
    const f: any = { ok: true, source: 'demo', horizon: 'month', hours_per_day: 6, note: null, metrics: { co_b: { mae: 1.9, mae_baseline: 6.5 } },
      totals: { gen_hours: 180, fuel_l: 108, co2_kg: 249, co_hours_over: 180, pm_hours_over: 0, co_mean: 5.8, noise_mean: 52 },
      periods: [{ label: '2026-11-30', co_b: { mean: 6, hi: 24 }, gen_hours: 6 }], assumptions: { fuel_l_per_h: 0.6, co2_kg_per_l: 2.31 } };
    const a = analyse(f);
    expect(a.points[0]).toContain('108 л');
    expect(a.points[1]).toContain('249 кг');
    expect(a.trust).toContain('ДЕМО');
    expect(a.whatIf[0]).toContain('36 л'); // 2 of 6 h cut → 1/3 of 108 l
  });
});
