export type LL = [number, number]; // [lat, lon]
export type XY = [number, number]; // meters east, north
const R = 6371000;
export const toXY = (p: LL, o: LL): XY => [((p[1] - o[1]) * Math.PI / 180) * R * Math.cos((o[0] * Math.PI) / 180), ((p[0] - o[0]) * Math.PI / 180) * R];
export const toLL = (p: XY, o: LL): LL => [o[0] + (p[1] / R) * 180 / Math.PI, o[1] + (p[0] / (R * Math.cos((o[0] * Math.PI) / 180))) * 180 / Math.PI];
export const dist = (a: XY, b: XY) => Math.hypot(a[0] - b[0], a[1] - b[1]);
export const haversine = (a: LL, b: LL) => dist(toXY(a, b), [0, 0]);
export function segDist(p: XY, a: XY, b: XY) {
  const dx = b[0] - a[0], dy = b[1] - a[1];
  const L = dx * dx + dy * dy;
  const t = L ? Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / L)) : 0;
  return Math.hypot(p[0] - a[0] - t * dx, p[1] - a[1] - t * dy);
}
export function lineDist(p: XY, line: XY[]) {
  let d = Infinity;
  for (let i = 1; i < line.length; i++) d = Math.min(d, segDist(p, line[i - 1], line[i]));
  return line.length === 1 ? dist(p, line[0]) : d;
}
export function inPoly(p: XY | LL, poly: (XY | LL)[]) {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i], [xj, yj] = poly[j];
    if (yi > p[1] !== yj > p[1] && p[0] < ((xj - xi) * (p[1] - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}
export const centroid = (pts: XY[]): XY => [pts.reduce((s, p) => s + p[0], 0) / pts.length, pts.reduce((s, p) => s + p[1], 0) / pts.length];
export function lineLength(line: XY[]) { let s = 0; for (let i = 1; i < line.length; i++) s += dist(line[i - 1], line[i]); return s; }
export const bearing = (a: XY, b: XY) => ((Math.atan2(b[0] - a[0], b[1] - a[1]) * 180) / Math.PI + 360) % 360;
