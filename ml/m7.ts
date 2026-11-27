// M7 — eco rating of Kyiv districts (0–100, higher = cleaner air near entrances) + global/local improvement tips.
import { LL, toXY, dist, inPoly } from './geo';
import { dbscan, gensWord } from './m6';
import { SENS_UA } from './m5';

export type DGen = { lat: number; lon: number; w: number; kind: 'sensor' | 'report' | 'osm' | 'demo' };
export type DistrictIn = {
  name: string; rings: LL[][]; // outer rings [lat, lon]
};
export type CityData = {
  gens: DGen[];
  sensitive: { lat: number; lon: number; kind: string }[];
  pois: { lat: number; lon: number }[];
  stops: { lat: number; lon: number }[];
  covered: { lat: number; lon: number; km2: number }[]; // centres of OSM tiles we have data for
  points: { lat: number; lon: number; co: number | null }[]; // real walk measurements
  sensors: { lat: number; lon: number; status: string | null; share: number | null }[];
};
export type Tip = { title: string; why: string };
export type DistrictRating = {
  name: string; rating: number | null; grade: string | null; confidence: 'висока' | 'середня' | 'низька';
  area_km2: number; coverage: number; gens_live: number; gens_osm: number; demo_share: number;
  density_per_km2: number | null; clusters: number; biggest_cluster: number; near_sensitive: number; sensitive_kind: string | null;
  footfall: number; walk_co_mean: number | null; walk_points: number; reason: string; tips: Tip[];
};

const inside = (p: { lat: number; lon: number }, rings: LL[][]) => rings.some((r) => inPoly([p.lat, p.lon], r));
function areaKm2(rings: LL[][]) {
  let a = 0;
  for (const r of rings) {
    const o = r[0];
    const xy = r.map((p) => toXY(p, o));
    let s = 0;
    for (let i = 0, j = xy.length - 1; i < xy.length; j = i++) s += (xy[j][0] + xy[i][0]) * (xy[j][1] - xy[i][1]);
    a += Math.abs(s / 2);
  }
  return a / 1e6;
}
const GRADE = (r: number) => (r >= 85 ? 'A' : r >= 70 ? 'B' : r >= 55 ? 'C' : r >= 40 ? 'D' : 'E');

export function rateDistricts(ds: DistrictIn[], c: CityData): { districts: DistrictRating[]; city: { rating: number | null; grade: string | null; gens_live: number; near_sensitive: number; clusters: number; tips: Tip[] } } {
  const out: DistrictRating[] = [];
  for (const d of ds) {
    const area = areaKm2(d.rings);
    const cov = c.covered.filter((t) => inside(t, d.rings));
    const covKm2 = Math.min(area, cov.reduce((s, t) => s + t.km2, 0));
    const coverage = area > 0 ? covKm2 / area : 0;
    const g = c.gens.filter((x) => inside(x, d.rings));
    const live = g.filter((x) => x.kind !== 'osm');
    const o: LL = [d.rings[0][0][0], d.rings[0][0][1]];
    const lxy = live.map((x) => toXY([x.lat, x.lon], o));
    const lab = live.length >= 3 ? dbscan(lxy, 60, 3) : [];
    const sizes = new Map<number, number>();
    lab.forEach((l) => l >= 0 && sizes.set(l, (sizes.get(l) || 0) + 1));
    let near = 0; const kinds: Record<string, number> = {};
    for (const s of c.sensitive) {
      if (!inside(s, d.rings)) continue;
      const sxy = toXY([s.lat, s.lon], o);
      if (lxy.some((p) => dist(p, sxy) <= 50)) { near++; kinds[s.kind] = (kinds[s.kind] || 0) + 1; }
    }
    const footfall = c.pois.filter((p) => inside(p, d.rings)).length + 3 * c.stops.filter((p) => inside(p, d.rings)).length;
    const pts = c.points.filter((p) => p.co != null && inside(p, d.rings));
    const walk = pts.length ? pts.reduce((s, p) => s + (p.co as number), 0) / pts.length : null;
    const sens = c.sensors.filter((s) => inside(s, d.rings));
    // density over the part of the district we actually have data for (reports can be anywhere → at least 5% of area)
    const effKm2 = Math.max(covKm2, area * 0.05, 0.25);
    const wLive = live.reduce((s, x) => s + x.w, 0) + 0.3 * g.filter((x) => x.kind === 'osm').length;
    const dens = wLive / effKm2;
    const ffDens = footfall / effKm2;
    const hasData = coverage >= 0.02 || live.length > 0 || pts.length > 0 || sens.length > 0;
    // per-km² intensities so big districts with more data are not punished for size
    let risk = dens / 40 + near / effKm2 / 8 + sizes.size / effKm2 / 4 + 0.1 * Math.log1p(ffDens) * Math.min(1, dens / 10);
    if (walk != null) risk += walk / 20; // measured CO near entrances, ppm
    for (const s of sens) if (s.status === 'danger') risk += 1.5; else if (s.status === 'attention') risk += 0.7;
    const rating = hasData ? Math.round(100 / (1 + risk / 2.5)) : null;
    const nearKind = Object.entries(kinds).sort((a, b) => b[1] - a[1])[0]?.[0] || null;
    const biggest = Math.max(0, ...sizes.values());
    let reason = 'Мало даних про цей район';
    if (hasData) {
      if (near) reason = `${near} чутливих місць мають генератор ближче 50 м (найчастіше біля ${SENS_UA[nearKind!] || 'шкіл'})`;
      else if (sizes.size) reason = `${sizes.size} скупчень генераторів, найбільше — ${gensWord(biggest)}`;
      else if (live.length) reason = `${gensWord(live.length)}, ${dens.toFixed(1)} на км² з даними`;
      else reason = 'Генераторів не помічено на ділянках з даними';
    }
    const tips: Tip[] = [];
    if (near) tips.push({ title: `Перенести генератори від ${SENS_UA[nearKind!] || 'шкіл і садочків'}`, why: `${near} чутливих місць мають генератор ближче 50 м. Планувальник на карті підбирає місце ≥ 5 м від входів і з підвітряного боку.` });
    if (sizes.size) tips.push({ title: 'Замінити скупчення генераторів одним спільним або батареєю', why: `${sizes.size} скупчень (до ${gensWord(biggest)} в радіусі ~60 м). Один генератор на квартал далі від тротуару дає менше вихлопу на пішоходів; пішоходам — інший бік вулиці.` });
    if (live.length && !near && !sizes.size) tips.push({ title: 'Розвернути вихлоп від дверей і тротуарів', why: `${gensWord(live.length)} у районі; найбільше вихлопу доходить, коли генератор стоїть 1–2 м від входу.` });
    if (walk != null && walk >= 9) tips.push({ title: 'Зачиняти двері під час роботи генераторів', why: `Середній виміряний CO біля входів ${walk.toFixed(1)} ppm (поріг 9 ppm).` });
    if (coverage < 0.1) tips.push({ title: 'Додати дані: позначки «Генератор тут» і сенсори', why: `Дані OSM є лише для ${(coverage * 100).toFixed(0)}% площі району, тому оцінка ${hasData ? 'неточна' : 'неможлива'}.` });
    out.push({
      name: d.name, rating, grade: rating == null ? null : GRADE(rating),
      confidence: !hasData ? 'низька' : coverage >= 0.3 || sens.length || pts.length >= 5 ? 'висока' : coverage >= 0.05 || live.length >= 5 ? 'середня' : 'низька',
      area_km2: Math.round(area * 10) / 10, coverage: Math.round(coverage * 1000) / 1000, gens_live: live.length, gens_osm: g.length - live.length,
      demo_share: live.length ? Math.round((100 * live.filter((x) => x.kind === 'demo').length) / live.length) / 100 : 0,
      density_per_km2: hasData ? Math.round(dens * 10) / 10 : null, clusters: sizes.size, biggest_cluster: biggest, near_sensitive: near, sensitive_kind: nearKind,
      footfall, walk_co_mean: walk == null ? null : Math.round(walk * 10) / 10, walk_points: pts.length, reason, tips: tips.slice(0, 3),
    });
  }
  out.sort((a, b) => (b.rating ?? -1) - (a.rating ?? -1));
  const rated = out.filter((d) => d.rating != null);
  const tot = (k: keyof DistrictRating) => out.reduce((s, d) => s + (Number(d[k]) || 0), 0);
  const cityRating = rated.length ? Math.round(rated.reduce((s, d) => s + d.rating! * d.area_km2, 0) / rated.reduce((s, d) => s + d.area_km2, 0)) : null;
  const worst = [...rated].sort((a, b) => a.rating! - b.rating!)[0];
  const low = out.filter((d) => d.coverage < 0.1).map((d) => d.name);
  const tips: Tip[] = [];
  if (worst) tips.push({ title: `Почати з району «${worst.name}»`, why: `Найнижчий еко-рейтинг ${worst.rating}/100 (${worst.reason}).` });
  if (tot('near_sensitive')) tips.push({ title: 'Правило для міста: генератор ≥ 5 м від входу, вихлоп — від тротуару, не біля шкіл', why: `${tot('near_sensitive')} шкіл, садочків, лікарень і майданчиків мають генератор ближче 50 м.` });
  if (tot('clusters')) tips.push({ title: 'Спільні генератори та батареї для вулиць-скупчень', why: `${tot('clusters')} скупчень генераторів по місту — там пішоходи йдуть крізь суцільний вихлоп.` });
  tips.push({ title: 'Акумулятори й інвертори замість генераторів для малих навантажень', why: 'Касі, роутеру й освітленню вистачає батареї — це нуль вихлопу й шуму біля входу.' });
  if (low.length) tips.push({ title: 'Розширити мережу датчиків і позначок', why: `Мало даних у районах: ${low.join(', ')}. Кожна позначка «Генератор тут» уточнює рейтинг.` });
  return { districts: out, city: { rating: cityRating, grade: cityRating == null ? null : GRADE(cityRating), gens_live: tot('gens_live'), near_sensitive: tot('near_sensitive'), clusters: tot('clusters'), tips: tips.slice(0, 4) } };
}
