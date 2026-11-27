// Small numeric toolkit: ridge regression, stats, time split. No external deps.
export type Ridge = { mu: number[]; sd: number[]; w: number[]; b: number; lambda: number; logTarget?: boolean };

export function solve(A: number[][], b: number[]): number[] {
  const n = b.length;
  const M = A.map((r, i) => [...r, b[i]]);
  for (let c = 0; c < n; c++) {
    let p = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(M[r][c]) > Math.abs(M[p][c])) p = r;
    [M[c], M[p]] = [M[p], M[c]];
    const d = M[c][c] || 1e-12;
    for (let r = 0; r < n; r++) {
      if (r === c) continue;
      const f = M[r][c] / d;
      if (f) for (let k = c; k <= n; k++) M[r][k] -= f * M[c][k];
    }
  }
  return M.map((r, i) => r[n] / (r[i] || 1e-12));
}

export const mean = (a: number[]) => (a.length ? a.reduce((s, v) => s + v, 0) / a.length : NaN);
export const std = (a: number[]) => {
  if (a.length < 2) return 0;
  const m = mean(a);
  return Math.sqrt(a.reduce((s, v) => s + (v - m) ** 2, 0) / (a.length - 1));
};
export const mae = (y: number[], p: number[]) => mean(y.map((v, i) => Math.abs(v - p[i])));
export function r2(y: number[], p: number[]) {
  const m = mean(y);
  const ss = y.reduce((s, v) => s + (v - m) ** 2, 0);
  const se = y.reduce((s, v, i) => s + (v - p[i]) ** 2, 0);
  return ss > 0 ? 1 - se / ss : NaN;
}
export function percentile(a: number[], q: number) {
  if (!a.length) return NaN;
  const s = [...a].sort((x, y) => x - y);
  const i = (s.length - 1) * q;
  const lo = Math.floor(i), hi = Math.ceil(i);
  return s[lo] + (s[hi] - s[lo]) * (i - lo);
}
export function timeSplit<T>(rows: T[], frac = 0.8): [T[], T[]] {
  const k = Math.floor(rows.length * frac);
  return [rows.slice(0, k), rows.slice(k)];
}

export function ridgeFit(X: number[][], y: number[], lambda = 1): Ridge {
  const n = X.length, p = X[0].length;
  const mu: number[] = [], sd: number[] = [];
  for (let j = 0; j < p; j++) {
    const col = X.map((r) => r[j]);
    mu.push(mean(col));
    const s = std(col);
    sd.push(s > 1e-9 ? s : 1);
  }
  const ym = mean(y);
  const A = Array.from({ length: p }, () => new Array(p).fill(0));
  const c = new Array(p).fill(0);
  for (let i = 0; i < n; i++) {
    const z = X[i].map((v, j) => (v - mu[j]) / sd[j]);
    const yi = y[i] - ym;
    for (let a = 0; a < p; a++) {
      c[a] += z[a] * yi;
      for (let b = a; b < p; b++) A[a][b] += z[a] * z[b];
    }
  }
  for (let a = 0; a < p; a++) {
    A[a][a] += lambda;
    for (let b = 0; b < a; b++) A[a][b] = A[b][a];
  }
  return { mu, sd, w: solve(A, c), b: ym, lambda };
}

export function ridgePredict(m: Ridge, x: number[]) {
  let s = m.b;
  for (let j = 0; j < m.w.length; j++) s += (m.w[j] * (x[j] - m.mu[j])) / m.sd[j];
  return s;
}

/** Picks lambda on the last 20% of the TRAIN part (time-ordered), then refits on all train rows. */
export function ridgeFitCV(X: number[][], y: number[]): Ridge {
  const [xa, xb] = timeSplit(X), [ya, yb] = timeSplit(y);
  let best = 1, bestErr = Infinity;
  if (xb.length >= 5 && xa.length >= 10) {
    for (const l of [0.01, 0.1, 1, 10, 100]) {
      const m = ridgeFit(xa, ya, l);
      const e = mae(yb, xb.map((x) => ridgePredict(m, x)));
      if (e < bestErr) { bestErr = e; best = l; }
    }
  }
  return ridgeFit(X, y, best);
}

/** Least-squares slope (units per second) of points {t (s), v}. */
export function slope(pts: { t: number; v: number }[]) {
  if (pts.length < 2) return 0;
  const mt = mean(pts.map((p) => p.t)), mv = mean(pts.map((p) => p.v));
  let num = 0, den = 0;
  for (const p of pts) { num += (p.t - mt) * (p.v - mv); den += (p.t - mt) ** 2; }
  return den > 0 ? num / den : 0;
}

export const clamp = (v: number, a: number, b: number) => Math.max(a, Math.min(b, v));
export const round = (v: number, d = 1) => (v == null || !isFinite(v) ? null : Math.round(v * 10 ** d) / 10 ** d);
