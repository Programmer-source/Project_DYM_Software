// Deterministic advice engine (Ukrainian). Every tip carries the number that triggered it.
import { TH } from './types';
import type { Derived } from './derived';

export type Tip = { id: string; title: string; why: string; level: 'info' | 'attention' | 'danger'; prio: number };
export type AdviceIn = {
  derived: Derived | null; onlineA: boolean; onlineB: boolean;
  wind?: { speed: number; dirFrom: number } | null; entranceBearing?: number | null;
  plan?: { reduction_pct: number; dist_entrance_m: number } | null;
};

export function advise(a: AdviceIn): Tip[] {
  const d = a.derived;
  const tips: Tip[] = [];
  if (!d || (!a.onlineA && !a.onlineB))
    return [{ id: 'nodata', title: 'Немає свіжих даних сенсорів', why: 'Жоден вузол не надсилав дані останні 30 с. Перевірте живлення та Wi-Fi вузлів.', level: 'info', prio: 0 }];
  const co = d.co_b_ppm, pm = d.pm25_corr, sh = d.share_at_entrance;
  if (d.status === 'danger')
    tips.push({ id: 'close', title: 'Зачиніть вхідні двері зараз', why: `${d.status_reason}. Вихлоп заходить у приміщення.`, level: 'danger', prio: 100 });
  if (sh != null && sh >= 0.1) {
    const p = a.plan;
    tips.push({
      id: 'move',
      title: p ? `Перенесіть генератор щонайменше на ${Math.max(p.dist_entrance_m, 5)} м від входу` : 'Перенесіть генератор далі від входу (≥ 5 м, не на тротуар)',
      why: `До входу доходить ${(sh * 100).toFixed(0)}% вихлопу (CO біля входу ${co ?? '—'} ppm проти ${d.co_a_ppm ?? '—'} ppm біля генератора).` + (p ? ` Планувальник: −${p.reduction_pct}% вихлопу біля входу.` : ' Точку підбере вкладка «Карта» — торкніться своєї будівлі.'),
      level: sh >= 0.25 ? 'danger' : 'attention', prio: 80 + sh * 20,
    });
  }
  if (a.wind && a.entranceBearing != null && d.generator.state && d.generator.state !== 'off') {
    const to = (a.wind.dirFrom + 180) % 360;
    const cos = Math.cos(((to - a.entranceBearing) * Math.PI) / 180);
    if (cos > 0.5 && a.wind.speed >= 0.5)
      tips.push({ id: 'turn', title: 'Розверніть вихлопну трубу від дверей', why: `Вітер ${a.wind.speed.toFixed(1)} м/с дме від генератора прямо до входу (кут ${Math.round((Math.acos(cos) * 180) / Math.PI)}°).`, level: 'attention', prio: 60 });
  }
  if (d.early_warning && d.status !== 'danger')
    tips.push({ id: 'forecast', title: 'Підготуйтеся зачинити двері', why: d.early_warning + ` (прогноз M3, ${d.forecast[0]?.method === 'ml' ? 'модель' : 'лінійна екстраполяція'}).`, level: 'attention', prio: 70 });
  if (d.generator.state === 'anomaly')
    tips.push({ id: 'service', title: 'Перевірте генератор: робота незвична', why: `M2: ${d.generator.reason}. Можливі проблеми зі згорянням палива або фільтром.`, level: 'attention', prio: 65 });
  if (pm != null && pm >= TH.pmAttention && d.status !== 'danger')
    tips.push({ id: 'pm', title: 'Тримайте двері зачиненими, дітей — подалі від входу', why: `PM2.5 біля входу ${pm.toFixed(0)} мкг/м³ (поріг ВООЗ ${TH.pmAttention}).`, level: 'attention', prio: 55 });
  if (d.generator.state === 'off' && d.status === 'good' && co != null)
    tips.push({ id: 'air', title: 'Добрий момент провітрити приміщення', why: `Генератор вимкнений (${d.generator.reason}), CO біля входу ${co.toFixed(1)} ppm.`, level: 'info', prio: 30 });
  if (!tips.length)
    tips.push({ id: 'ok', title: 'Усе гаразд — нічого робити не треба', why: d.status_reason + (sh != null ? `; до входу доходить ${(sh * 100).toFixed(0)}% вихлопу.` : '.'), level: 'info', prio: 1 });
  return tips.sort((x, y) => y.prio - x.prio).slice(0, 3);
}

export function mapAdvice(zone: { reason: string; cluster: number | null; score: number } | null): string | null {
  if (!zone) return null;
  if (zone.cluster != null) return `На цій вулиці скупчення генераторів — перейдіть на інший бік вулиці. (${zone.reason})`;
  if (zone.score >= 60) return `Ризикована зона (${zone.score}/100): ${zone.reason}. Обирайте інший маршрут з дитячим візочком.`;
  return null;
}
