// M4 — exposure field: Gaussian plume (Briggs urban, neutral) per generator + GP/kriging residual correction on real walk points.
import { XY, LL, toXY, dist } from './geo';
import { solve, mean, round } from './linalg';
import { Wind } from './types';

export type Source = { xy: XY; q: number };

/** Relative ground-level concentration from a ground source. wind: m/s and "from" direction. */
export function plume(src: XY, q: number, p: XY, wind: Wind | null): number {
  const dx = p[0] - src[0], dy = p[1] - src[1];
  const r2 = dx * dx + dy * dy;
  const near = q * 0.5 * Math.exp(-r2 / 8); // near-field mixing within ~2 m of the exhaust
  if (!wind) return q / (1 + r2 / 9); // calm / unknown wind: isotropic decay
  const u = Math.max(wind.speed, 0.5);
  const th = (((wind.dirFrom + 180) % 360) * Math.PI) / 180; // direction the wind blows TO
  const along = dx * Math.sin(th) + dy * Math.cos(th);
  const cross = dx * Math.cos(th) - dy * Math.sin(th);
  if (along <= 0.3) return near;
  const sy = 0.5 + (0.16 * along) / Math.sqrt(1 + 0.0004 * along);
  const sz = 0.5 + (0.14 * along) / Math.sqrt(1 + 0.0003 * along);
  return near + (q / (Math.PI * u * sy * sz)) * Math.exp(-(cross * cross) / (2 * sy * sy));
}

export function baseField(sources: Source[], p: XY, wind: Wind | null) {
  let s = 0;
  for (const g of sources) if (dist(g.xy, p) < 400) s += plume(g.xy, g.q, p, wind);
  return s;
}

export type Obs = { xy: XY; v: number }; // measured value (ppm) at a walk point

const L = 25; // GP length scale, m
const kern = (a: XY, b: XY, sf2: number) => sf2 * Math.exp(-(dist(a, b) ** 2) / (2 * L * L));

export type Corrector = {
  scale: number; method: 'gp' | 'idw' | 'none'; n: number;
  predict: (xy: XY, base: number) => { v: number; unc: number };
  loo_mae: number | null; loo_mae_base: number | null;
};

/** Fit scale (ppm per plume unit) + residual GP (≥5 points) or IDW (<5). */
export function fitCorrector(obs: Obs[], baseAt: (xy: XY) => number): Corrector {
  const n = obs.length;
  const bases = obs.map((o) => baseAt(o.xy));
  if (n === 0) return { scale: 1, method: 'none', n, predict: (_, b) => ({ v: b, unc: 1 }), loo_mae: null, loo_mae_base: null };
  const num = obs.reduce((s, o, i) => s + o.v * bases[i], 0), den = bases.reduce((s, b) => s + b * b, 0);
  const scale = den > 1e-9 ? Math.max(0, num / den) : 1;
  const res = obs.map((o, i) => o.v - scale * bases[i]);
  if (n < 5) {
    const idw = (xy: XY, skip = -1) => {
      let ws = 0, s = 0;
      obs.forEach((o, i) => { if (i === skip) return; const w = 1 / Math.max(dist(o.xy, xy), 1) ** 2; ws += w; s += w * res[i]; });
      return ws ? s / ws : 0;
    };
    return {
      scale, method: 'idw', n,
      predict: (xy, b) => {
        const dmin = Math.min(...obs.map((o) => dist(o.xy, xy)));
        return { v: Math.max(0, scale * b + idw(xy) * Math.exp(-dmin / 50)), unc: 1 - Math.exp(-dmin / 30) };
      },
      loo_mae: null, loo_mae_base: null,
    };
  }
  const sf2 = Math.max(mean(res.map((r) => r * r)), 1e-6), sn2 = 0.1 * sf2;
  const K = obs.map((a) => obs.map((b) => kern(a.xy, b.xy, sf2)));
  const Kn = K.map((r, i) => r.map((v, j) => v + (i === j ? sn2 : 0)));
  const alpha = solve(Kn, res);
  // leave-one-out (honest, on real points)
  let loo = 0, looBase = 0;
  for (let i = 0; i < n; i++) {
    const idx = obs.map((_, j) => j).filter((j) => j !== i);
    const Ki = idx.map((a) => idx.map((b) => Kn[a][b]));
    const al = solve(Ki, idx.map((j) => res[j]));
    const ks = idx.map((j) => K[i][j]);
    const pr = scale * bases[i] + ks.reduce((s, k, j) => s + k * al[j], 0);
    loo += Math.abs(obs[i].v - pr); looBase += Math.abs(obs[i].v - scale * bases[i]);
  }
  return {
    scale, method: 'gp', n,
    predict: (xy, b) => {
      const ks = obs.map((o) => kern(o.xy, xy, sf2));
      const m = ks.reduce((s, k, i) => s + k * alpha[i], 0);
      const v = solve(Kn, ks);
      const varr = Math.max(0, sf2 - ks.reduce((s, k, i) => s + k * v[i], 0));
      return { v: Math.max(0, scale * b + m), unc: Math.sqrt(varr / sf2) };
    },
    loo_mae: round(loo / n, 2), loo_mae_base: round(looBase / n, 2),
  };
}

export type FieldCell = { lat: number; lon: number; v: number; unc: number };

export function exposureGrid(bbox: [number, number, number, number], gens: { lat: number; lon: number; q: number }[], wind: Wind | null, walk: { lat: number; lon: number; co: number }[], nx = 36, ny = 36) {
  const [s, w, n, e] = bbox;
  const o: LL = [(s + n) / 2, (w + e) / 2];
  const src = gens.map((g) => ({ xy: toXY([g.lat, g.lon], o), q: g.q }));
  const baseAt = (xy: XY) => baseField(src, xy, wind);
  const corr = fitCorrector(walk.map((p) => ({ xy: toXY([p.lat, p.lon], o), v: p.co })), baseAt);
  const cells: FieldCell[] = [];
  for (let i = 0; i < ny; i++)
    for (let j = 0; j < nx; j++) {
      const lat = s + ((i + 0.5) / ny) * (n - s), lon = w + ((j + 0.5) / nx) * (e - w);
      const xy = toXY([lat, lon], o);
      const r = corr.predict(xy, baseAt(xy));
      if (r.v > 1e-3) cells.push({ lat, lon, v: r.v, unc: r.unc });
    }
  return { cells, corrector: { method: corr.method, n: corr.n, scale: corr.scale, loo_mae: corr.loo_mae, loo_mae_base: corr.loo_mae_base } };
}
