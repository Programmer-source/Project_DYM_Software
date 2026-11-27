// Rule-based "analyst": turns a forecast into plain-language conclusions + what-if numbers.
// Not an LLM — every sentence is a template filled with numbers from the forecast (no invented facts).
export type Fc = {
  ok: boolean; source: 'real' | 'demo' | 'scenario'; horizon: 'week' | 'month' | 'year'; hours_per_day: number; note?: string | null;
  metrics: Record<string, { mae: number; mae_baseline: number }>;
  totals: { gen_hours: number; fuel_l: number; co2_kg: number; co_hours_over: number; pm_hours_over: number; co_mean: number; noise_mean: number | null };
  periods: { label: string; co_b: { mean: number; hi: number }; gen_hours: number }[];
  assumptions: { fuel_l_per_h: number; co2_kg_per_l: number };
};
const H_UA: Record<string, string> = { week: 'тиждень', month: 'місяць', year: 'рік' };
const CAR_KG_PER_KM = 0.17, TREE_KG_PER_YEAR = 22, FUEL_UAH_PER_L = 55;

export function analyse(f: Fc): { summary: string; points: string[]; whatIf: string[]; trust: string } {
  const t = f.totals, per = H_UA[f.horizon];
  const worst = [...f.periods].sort((a, b) => b.co_b.mean - a.co_b.mean)[0];
  const points: string[] = [];
  points.push(`За ${per} генератор працюватиме ~${Math.round(t.gen_hours)} год і спалить ~${Math.round(t.fuel_l)} л пального (≈ ${Math.round(t.fuel_l * FUEL_UAH_PER_L).toLocaleString('uk-UA')} грн).`);
  points.push(`Викиди CO₂ ≈ ${Math.round(t.co2_kg)} кг — як ${Math.round(t.co2_kg / CAR_KG_PER_KM).toLocaleString('uk-UA')} км на легковику; щоб це поглинути, потрібно ~${Math.max(1, Math.round(t.co2_kg / TREE_KG_PER_YEAR))} дерев протягом року.`);
  points.push(`Біля входу CO в середньому ${t.co_mean.toFixed(1)} ppm; понад поріг 9 ppm — ~${Math.round(t.co_hours_over)} год${t.pm_hours_over ? `, PM2.5 понад 25 мкг/м³ — ~${Math.round(t.pm_hours_over)} год` : ''}.`);
  if (t.noise_mean != null) points.push(`Шум біля генератора ~${t.noise_mean.toFixed(0)} дБ (відн.)${t.noise_mean >= 65 ? ' — рівень, що заважає розмові поруч' : ''}.`);
  if (worst) points.push(`Найгірший період: ${worst.label} (CO у середньому ${worst.co_b.mean.toFixed(1)} ppm, піки до ${worst.co_b.hi.toFixed(0)} ppm).`);
  const h = f.hours_per_day, cut = Math.min(2, h);
  const k = h > 0 ? (h - cut) / h : 0;
  const whatIf = [
    `Якщо скоротити роботу на ${cut} год/добу (до ${(h - cut).toFixed(0)}), економія ≈ ${Math.round(t.fuel_l * (1 - k))} л пального і ${Math.round(t.co2_kg * (1 - k))} кг CO₂ за ${per}; годин над порогом CO стане ~${Math.round(t.co_hours_over * k)}.`,
    'Акумулятор з інвертором для каси, роутера й світла дозволяє вмикати генератор лише під великі навантаження — це найбільший виграш для повітря біля входу.',
    'Перенесення генератора за порадою планувальника (≥ 5 м, вихлоп від дверей) зменшує концентрацію біля входу в рази — див. «Якщо перенести генератор» вище.',
  ];
  const m = f.metrics.co_b;
  const trust = `${f.source === 'real' ? 'Навчено на реальних вимірах сенсора' : f.source === 'demo' ? 'Навчено на ДЕМО-профілі (синтетичні дані)' : 'Для цього генератора вимірів немає — це сценарій на типовому профілі генератора'}. Точність на тестовому відрізку: MAE ${m ? `${m.mae} ppm проти ${m.mae_baseline} ppm у простої «середньої за годиною» моделі` : 'н/д'}.${f.note ? ' ' + f.note : ''}`;
  const summary = t.co_hours_over > t.gen_hours * 0.5
    ? `Поки генератор працює, біля входу здебільшого понад безпечний поріг CO — варто діяти.`
    : `Більшу частину часу CO біля входу нижче порогу, але під час роботи генератора бувають перевищення.`;
  return { summary, points, whatIf, trust };
}
