// Generator detail: live readings, 2-hour charts, statistics and context analytics (zone, sensitive places, planner, wind).
import { useState } from 'react';
import { api, usePoll, fmt, ago, STATUS_UA, GEN_UA } from '../api';
import { Spark } from './Now';
import type { Ctx } from '../App';
import Forecast from './Forecast';
import AiCard from './AiCard';

type P = { t: number; v: number };
const NOM: Record<string, string> = { school: 'школа', kindergarten: 'дитсадок', hospital: 'лікарня', clinic: 'поліклініка', playground: 'дитмайданчик', doctors: 'медзаклад' };
const stats = (s: P[]) => (s.length ? { now: s[s.length - 1].v, mean: s.reduce((a, p) => a + p.v, 0) / s.length, max: Math.max(...s.map((p) => p.v)) } : null);

function Chart({ title, unit, series, colors, legend }: { title: string; unit: string; series: P[][]; colors: string[]; legend?: string }) {
  const [open, setOpen] = useState(false);
  const st = stats(series[series.length - 1] || []);
  return (
    <button className="card spark" style={{ width: '100%', marginBottom: 10 }} onClick={() => setOpen(!open)} aria-expanded={open}>
      <div className="row sp"><span className="muted" style={{ fontSize: 13 }}>{title}</span><span className="v">{st ? `${fmt(st.now)} ${unit}` : '—'}</span></div>
      <Spark series={series} colors={colors} h={open ? 130 : 44} axes={open} />
      {st && <div className="muted" style={{ fontSize: 12, marginTop: 4 }}>середнє {fmt(st.mean)} · макс {fmt(st.max)} {unit}{legend ? ` · ${legend}` : ''}</div>}
    </button>
  );
}

export default function GenDetail({ g, ctx }: { g: any; ctx: Ctx }) {
  const kind = g.kind as string;
  // context analytics (same for all kinds; demo also returns its synthetic series)
  const det = usePoll(() => api(`gen?lat=${g.lat}&lon=${g.lon}&kind=${kind}&id=${encodeURIComponent(g.id || '')}`), kind === 'demo' ? 15000 : 60000, [g.lat, g.lon]);
  // our own sensor site: real history of A and B
  const hist = usePoll(async () => (kind === 'sensor' ? api(`history?since=${(Date.now() / 1000 - 7200).toFixed(0)}&limit=2000`) : null), 15000, [kind]);
  const D: any = det.data, C = D?.context;
  let charts: { title: string; unit: string; series: P[][]; colors: string[]; legend?: string }[] = [];
  let live: { k: string; v: string }[] = [];
  let analytics: string[] = [];
  const A2 = ['#9aa0b4', 'var(--accent)'];

  if (kind === 'sensor') {
    const recs = Object.values((hist.data as any)?.devices || {}).flat() as any[];
    const ser = (n: string, k: string) => recs.filter((r) => r.node === n && r[k] != null).map((r) => ({ t: r.ts, v: r[k] }));
    charts = [
      { title: 'CO, ppm', unit: 'ppm', series: [ser('A', 'co'), ser('B', 'co')], colors: A2, legend: 'сірий — генератор (A), синій — вхід (B)' },
      { title: 'PM2.5 біля входу', unit: 'мкг/м³', series: [ser('B', 'pm25')], colors: ['var(--accent)'] },
      { title: 'Шум (відн.)', unit: 'дБ', series: [ser('A', 'noise'), ser('B', 'noise')], colors: A2 },
    ];
    const d = ctx.latest?.derived, B = ctx.latest?.nodes?.B?.record;
    if (d) live = [
      { k: 'Стан біля входу', v: d.status ? STATUS_UA[d.status] : '—' }, { k: 'Генератор', v: d.generator.state ? GEN_UA[d.generator.state] : '—' },
      { k: 'CO генератор / вхід', v: `${fmt(d.co_a_ppm)} / ${fmt(d.co_b_ppm)} ppm` }, { k: 'До входу доходить', v: d.share_at_entrance != null ? `${Math.round(d.share_at_entrance * 100)}%` : '—' },
      { k: 'PM2.5 (корекція)', v: `${fmt(d.pm25_corr)} мкг/м³` }, { k: 'Темп. / вологість', v: B?.env ? `${fmt(B.env.t_c)} °C / ${fmt(B.env.rh, 0)}%` : '—' },
      { k: 'Прогноз +10 хв', v: d.forecast?.find((f: any) => f.h === 10) ? `${fmt(d.forecast.find((f: any) => f.h === 10).value)} ppm` : '—' }, { k: 'Експозиція 10 хв', v: `${fmt(d.exposure_10min.co_ppm)} ppm` },
    ];
    const coA = charts[0].series[0];
    if (coA.length > 10) analytics.push(`Генератор працював ~${Math.round((100 * coA.filter((p) => p.v >= 10).length) / coA.length)}% останніх 2 год (CO біля вихлопу ≥ 10 ppm).`);
  } else if (kind === 'demo' && D?.demo) {
    const s = D.demo.series as any[];
    const m = (k: string) => s.map((r) => ({ t: r.ts, v: r[k] }));
    charts = [
      { title: 'CO, ppm', unit: 'ppm', series: [m('co_a'), m('co_b')], colors: A2, legend: 'сірий — біля генератора, синій — біля входу' },
      { title: 'PM2.5 біля входу', unit: 'мкг/м³', series: [m('pm25')], colors: ['var(--accent)'] },
      { title: 'Шум', unit: 'дБ', series: [m('noise_a'), m('noise_b')], colors: A2 },
    ];
    const last = s[s.length - 1], run = s.filter((r) => r.running);
    live = [
      { k: 'Генератор', v: last.running ? 'працює' : 'вимкнений' }, { k: 'CO генератор / вхід', v: `${fmt(last.co_a)} / ${fmt(last.co_b)} ppm` },
      { k: 'До входу доходить', v: `${Math.round(D.demo.share * 100)}%` }, { k: 'PM2.5 біля входу', v: `${fmt(last.pm25)} мкг/м³` },
    ];
    analytics.push(`Працював ${Math.round((100 * run.length) / s.length)}% останніх 2 год; CO біля входу вище 9 ppm — ${Math.round((100 * s.filter((r) => r.co_b >= 9).length) / s.length)}% часу.`);
  } else if (kind === 'report') {
    live = [{ k: 'Тип', v: ({ cafe: 'кафе', shop: 'магазин', house: 'будинок' } as any)[g.type] || 'інше' }, { k: 'Підтверджень', v: String(g.confirmations) }, { k: 'Останнє', v: ago(g.last_confirmed) }, { k: 'Зникне через', v: `${Math.max(0, Math.round((g.expires - Date.now() / 1000) / 60))} хв` }];
  }

  if (C && !C.error) {
    if (C.zone) analytics.push(`Зона ризику: ${C.zone.score}/100 — ${C.zone.reason}.`);
    if (C.sensitive?.length) analytics.push(`Поруч: ${C.sensitive.slice(0, 3).map((s: any) => `${NOM[s.kind] || s.kind} ${s.name ? `«${s.name}» ` : ''}— ${s.d} м`).join('; ')}.`);
    analytics.push(`Людність: ${C.footfall.pois_100m} закладів у 100 м, ${C.footfall.stops_150m} зупинок у 150 м.`);
    if (C.wind) analytics.push(`Вітер ${fmt(C.wind.speed)} м/с з ${Math.round(C.wind.dirFrom)}° (Open-Meteo)${C.entrance_exhaust_index != null ? `; до найближчого входу (${C.nearest_entrance_m} м) доходить ~${Math.round(C.entrance_exhaust_index * 100)}% концентрації біля вихлопу (модель шлейфу)` : ''}.`);
    if (C.plan?.best) analytics.push(`Якщо перенести генератор${C.plan.building ? ` біля «${C.plan.building}»` : ''}: −${C.plan.best.reduction_pct}% вихлопу біля входу (${C.plan.best.reason}).`);
  } else if (C?.error) analytics.push(`Аналітика місця недоступна: ${C.error}`);

  return (
    <div>
      {kind === 'demo' && <div className="note"><b>ДЕМО.</b> Синтетичні дані для показу. Заклад справжній (OpenStreetMap), генератора може не бути.</div>}
      {kind === 'osm' && <div className="note">Об’єкт з OpenStreetMap — може бути застарілим, живих показників немає.</div>}
      {live.length > 0 && <div className="card" style={{ marginBottom: 10 }}>
        <div className="row sp" style={{ marginBottom: 6 }}><b>Наживо</b><span className="chip"><span className="dot good" />оновлюється</span></div>
        <div className="kv">{live.map((x) => [<span key={x.k}>{x.k}</span>, <b key={x.k + 'v'}>{x.v}</b>])}</div>
      </div>}
      {charts.length > 0 && <>{charts.map((c) => <Chart key={c.title} {...c} />)}<div className="muted" style={{ fontSize: 12, margin: '-4px 0 10px' }}>Останні 2 год. Торкніться графіка, щоб розгорнути.</div></>}
      {C && !C.error && <AiCard task="generator" draftEn={[C.zone ? `The air risk score around this generator is ${C.zone.score} out of 100.` : '', C.sensitive?.length ? `There are ${C.sensitive.length} sensitive places such as schools, kindergartens or playgrounds within 150 m, the nearest is ${C.sensitive[0].d} m away.` : 'There are no schools or kindergartens within 150 m.', `There are ${C.footfall.pois_100m} cafes and shops within 100 m, so many people walk past.`, C.plan?.best ? `Moving the generator to the spot suggested on the map would cut the exhaust at the entrance by ${C.plan.best.reduction_pct}%.` : 'Keep the generator at least 5 m from the entrance and turn the exhaust away from the door.'].filter(Boolean).join(' ')} fallback={analytics.slice(0, 3).join(' ')} facts={{
        'Тип': kind === 'demo' ? 'ДЕМО-генератор' : kind === 'sensor' ? 'наш сенсор' : kind === 'owned' ? 'генератор власника' : kind === 'osm' ? 'з OpenStreetMap' : 'позначка людей',
        ...Object.fromEntries(live.map((x) => [x.k, x.v])),
        'Зона ризику, бал зі 100': C.zone?.score ?? 'н/д', 'Причина ризику': C.zone?.reason ?? 'н/д',
        'Чутливі місця поруч': C.sensitive?.length ? C.sensitive.slice(0, 3).map((s: any) => `${NOM[s.kind] || s.kind} ${s.d} м`).join(', ') : 'немає в 150 м',
        'Закладів у 100 м': C.footfall.pois_100m, 'Вітер, м/с': C.wind?.speed ?? 'н/д',
        'Зменшення вихлопу біля входу при перенесенні, %': C.plan?.best?.reduction_pct ?? 'н/д' }} />}
      <div className="card">
        <b>Аналітика</b>
        {!D && <><div className="skel" style={{ height: 16, margin: '10px 0' }} /><div className="skel" style={{ height: 16 }} /></>}
        <ul style={{ paddingLeft: 18, margin: '8px 0 0' }}>{analytics.map((a, i) => <li key={i} style={{ marginBottom: 6 }}>{a}</li>)}</ul>
      </div>
      <Forecast g={g} />
    </div>
  );
}
