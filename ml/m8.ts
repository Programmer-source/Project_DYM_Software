// M8 — community area classifier: is the air in this circle "good" or "bad"?
// Inputs: people's ratings (1–5, tags, comment text) weighted by recency and distance + objective data
// (live generators, risk-zone score, measured CO). Logistic combination → probability "bad" + reasons.
import { haversine } from './geo';

export type Rating = { id: string; user: string; lat: number; lon: number; r: number; score: number; tags: string[]; comment?: string; ts: number };
export type Objective = { gens_in_radius: number; zone_score: number | null; walk_co: number | null; sensitive_near: number };
export type AreaClass = { cls: 'good' | 'bad' | 'unknown'; p_bad: number; n: number; mean_score: number | null; sentiment: number; reasons: string[] };

const NEG = ['дим', 'диму', 'вихлоп', 'смерд', 'воня', 'запах', 'гар', 'кашл', 'задуха', 'душно', 'шум', 'гучн', 'гуде', 'гул', 'чад', 'бензин', 'дизел', 'голова', 'нудот', 'брудн', 'жах', 'погано', 'неможливо', 'діти', 'візоч', 'smoke', 'smell', 'noise', 'bad'];
const POS = ['чисто', 'свіж', 'тихо', 'добре', 'нормально', 'норм', 'приємно', 'немає диму', 'без диму', 'не чути', 'ok', 'good', 'clean'];
export const TAGS: Record<string, { ua: string; w: number }> = {
  smoke: { ua: 'Дим/вихлоп', w: -1.2 }, smell: { ua: 'Запах палива', w: -1 }, noise: { ua: 'Шум', w: -0.6 },
  kids: { ua: 'Поруч діти', w: -0.4 }, door: { ua: 'Біля входу', w: -0.5 }, clean: { ua: 'Чисто', w: 1 }, quiet: { ua: 'Тихо', w: 0.6 },
};

/** Lexicon sentiment of a Ukrainian comment, −1 … +1 (negations like "немає диму" handled by POS phrases first). */
export function sentiment(text = ''): number {
  let t = text.toLowerCase();
  let s = 0;
  for (const p of POS) if (t.includes(p)) { s += 1; t = t.split(p).join(' '); }
  for (const n of NEG) if (t.includes(n)) s -= 1;
  return Math.max(-1, Math.min(1, s / 2));
}

const sigmoid = (x: number) => 1 / (1 + Math.exp(-x));

export function classifyArea(lat: number, lon: number, radius: number, ratings: Rating[], obj: Objective, nowTs = Date.now() / 1000): AreaClass {
  const reasons: string[] = [];
  let wsum = 0, ssum = 0, sent = 0, tagScore = 0;
  const near = ratings.filter((r) => haversine([r.lat, r.lon], [lat, lon]) <= radius + r.r);
  for (const r of near) {
    const age = (nowTs - r.ts) / 3600;
    const w = Math.exp(-age / 24) * Math.exp(-haversine([r.lat, r.lon], [lat, lon]) / Math.max(radius, 50)); // 1-day memory
    wsum += w; ssum += w * r.score;
    sent += w * sentiment(r.comment);
    tagScore += w * (r.tags || []).reduce((s, t) => s + (TAGS[t]?.w || 0), 0);
  }
  const mean = wsum > 0 ? ssum / wsum : null;
  const sentW = wsum > 0 ? sent / wsum : 0, tagW = wsum > 0 ? tagScore / wsum : 0;
  // logit of "bad": community evidence (shrunk toward 0 with few ratings) + objective evidence
  const conf = wsum / (wsum + 1);
  let z = -0.5;
  if (mean != null) z += conf * (1.3 * (3 - mean) - 0.8 * sentW - 0.6 * tagW);
  z += 0.35 * Math.min(obj.gens_in_radius, 6) + 1.2 * Math.min(obj.sensitive_near, 2) * (obj.gens_in_radius > 0 ? 1 : 0);
  if (obj.zone_score != null) z += (obj.zone_score - 40) / 30;
  if (obj.walk_co != null) z += (obj.walk_co - 9) / 6;
  const p = sigmoid(z);
  if (mean != null) reasons.push(`Оцінки людей: ${mean.toFixed(1)}/5 (${near.length} відгуків за останню добу${near.length ? ', давніші важать менше' : ''})`);
  if (Math.abs(sentW) >= 0.25) reasons.push(sentW < 0 ? 'У коментарях скарги на дим/запах/шум' : 'У коментарях пишуть, що чисто');
  if (obj.gens_in_radius) reasons.push(`Генераторів у радіусі: ${obj.gens_in_radius}`);
  if (obj.sensitive_near && obj.gens_in_radius) reasons.push(`Поруч чутливі місця (школи, садочки, майданчики): ${obj.sensitive_near}`);
  if (obj.zone_score != null) reasons.push(`Зона ризику: ${obj.zone_score}/100`);
  if (obj.walk_co != null) reasons.push(`Виміряний CO: ${obj.walk_co.toFixed(1)} ppm`);
  const unknown = near.length === 0 && obj.gens_in_radius === 0 && obj.zone_score == null && obj.walk_co == null;
  return { cls: unknown ? 'unknown' : p >= 0.5 ? 'bad' : 'good', p_bad: Math.round(p * 100) / 100, n: near.length, mean_score: mean == null ? null : Math.round(mean * 10) / 10, sentiment: Math.round(sentW * 100) / 100, reasons };
}

/** Rule-based assistant text for a generator owner (not an LLM: every number comes from the data). */
export function ownerAdvice(a: { genName: string; area: AreaClass; plan?: { reduction_pct: number; dist_entrance_m: number; reason: string } | null; wind?: { speed: number; dirFrom: number } | null; tags: string[] }) {
  const steps: string[] = [];
  if (a.plan) steps.push(`Перенесіть генератор у точку, яку показує карта: ${a.plan.reason}. Модель шлейфу дає −${a.plan.reduction_pct}% вихлопу біля входу.`);
  else steps.push('Поставте генератор щонайменше за 5 м від входу і не на тротуар; вихлопом — від дверей і пішоходів.');
  if (a.wind) steps.push(`Зараз вітер ${a.wind.speed.toFixed(1)} м/с з ${Math.round(a.wind.dirFrom)}° — розверніть вихлоп за вітром, від входу.`);
  if (a.tags.includes('smell') || a.tags.includes('smoke')) steps.push('Перевірте повітряний фільтр і свічки; чорний дим чи сильний запах — ознака неповного згоряння.');
  if (a.tags.includes('noise')) steps.push('Поставте генератор на гумові опори і закрийте шумозахисним екраном (не перекриваючи вентиляцію).');
  if (a.tags.includes('kids')) steps.push('Поруч ходять діти: на час роботи огородіть місце і не ставте генератор біля візочків і лавок.');
  steps.push('Для каси, роутера й світла достатньо акумулятора з інвертором — тоді генератор можна вмикати рідше.');
  const head = `Люди поруч з «${a.genName}» оцінили повітря як погане (ймовірність ${Math.round(a.area.p_bad * 100)}%). ${a.area.reasons.slice(0, 2).join('; ')}.`;
  return { title: 'Скарга на повітря біля вашого генератора', text: head, steps: steps.slice(0, 4) };
}
