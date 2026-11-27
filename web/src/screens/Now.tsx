import { useState } from 'react';
import { api, usePoll, fmt, ago, STATUS_UA, GEN_UA } from '../api';
import type { Ctx } from '../App';

type P = { t: number; v: number };
export function Spark({ series, colors, h = 46, axes = false }: { series: P[][]; colors: string[]; h?: number; axes?: boolean }) {
  const all = series.flat();
  if (all.length < 2) return <div className="muted" style={{ height: h, display: 'grid', placeItems: 'center' }}>немає даних</div>;
  const t0 = Math.min(...all.map((p) => p.t)), t1 = Math.max(...all.map((p) => p.t));
  const lo = Math.min(0, ...all.map((p) => p.v)), hi = Math.max(...all.map((p) => p.v)) || 1;
  const W = 300, X = (t: number) => ((t - t0) / (t1 - t0 || 1)) * W, Y = (v: number) => h - 4 - ((v - lo) / (hi - lo || 1)) * (h - 8);
  return (
    <div>
      <svg viewBox={`0 0 ${W} ${h}`} width="100%" height={h} preserveAspectRatio="none" role="img">
        {series.map((s, i) => s.length > 1 && <path key={i} d={s.map((p, j) => `${j ? 'L' : 'M'}${X(p.t).toFixed(1)},${Y(p.v).toFixed(1)}`).join('')} fill="none" stroke={colors[i]} strokeWidth={axes ? 2 : 1.6} vectorEffect="non-scaling-stroke" />)}
      </svg>
      {axes && <div className="row sp muted" style={{ fontSize: 12 }}><span>{new Date(t0 * 1000).toLocaleTimeString('uk-UA', { hour: '2-digit', minute: '2-digit' })}</span><span>мін {fmt(lo)} · макс {fmt(hi)}</span><span>{new Date(t1 * 1000).toLocaleTimeString('uk-UA', { hour: '2-digit', minute: '2-digit' })}</span></div>}
    </div>
  );
}

export default function Now({ ctx }: { ctx: Ctx }) {
  const L = ctx.latest;
  const [open, setOpen] = useState<number | null>(null);
  const at = ctx.replay ? L?.at : null;
  const hist = usePoll(async () => {
    const u = at ? `history?since=${(at - 1800).toFixed(0)}&until=${at.toFixed(0)}&limit=1000` : `history?since=${(Date.now() / 1000 - 1800).toFixed(0)}&limit=1000`;
    return api(u);
  }, ctx.replay ? 8000 : 30000, [ctx.replay, Math.floor((at || 0) / 30), ctx.settings.server], ctx.replay ? undefined : 'hist');

  if (!L) return (<div className="screen"><div className="skel" style={{ height: 190, marginBottom: 14 }} /><div className="skel" style={{ height: 70, marginBottom: 14 }} /><div className="sparks">{[0, 1, 2].map((i) => <div key={i} className="skel" style={{ height: 90 }} />)}</div></div>);

  const d = L.derived, A = L.nodes?.A, B = L.nodes?.B;
  if (!A && !B) return (<div className="screen empty"><p style={{ fontSize: 40, margin: 0 }}>〰</p><p><b>Сенсори ще не надсилали даних.</b></p><p className="muted">Увімкніть вузли A і B. Як тільки прийде перший пакет на <code>/api/ingest</code>, тут з’явиться стан повітря біля входу.</p></div>);

  const st = d.status as string | null;
  const recs = Object.values((hist.data as any)?.devices || {}).flat() as any[];
  const ser = (node: string, k: string) => recs.filter((r) => r.node === node && r[k] != null).map((r) => ({ t: r.ts, v: r[k] }));
  const cards = [
    { t: 'CO, ppm', v: d.co_b_ppm, sub: 'A — генератор, B — вхід', s: [ser('A', 'co'), ser('B', 'co')], c: ['#9aa0b4', 'var(--accent)'] },
    { t: 'PM2.5, мкг/м³', v: d.pm25_corr, sub: 'вхід, з поправкою на вологість', s: [ser('B', 'pm25')], c: ['var(--accent)'] },
    { t: 'Шум, дБ (відн.)', v: B?.record?.noise?.level_db_rel ?? A?.record?.noise?.level_db_rel, sub: 'A — генератор, B — вхід (АРП, відносні)', s: [ser('A', 'noise'), ser('B', 'noise')], c: ['#9aa0b4', 'var(--accent)'] },
  ];
  const f10 = d.forecast?.find((f: any) => f.h === 10);

  return (
    <div className="screen">
      {ctx.replay && <div className="note">Сенсори офлайн з {new Date(ctx.lastSeen * 1000).toLocaleString('uk-UA')}. Показуємо <b>повтор реального запису</b> останніх 30 хв перед цим (зараз у записі {new Date(L.at * 1000).toLocaleTimeString('uk-UA')}).</div>}
      {ctx.offline && !ctx.replay && <div className="note">Немає зв’язку з сервером — показано останні збережені дані.</div>}
      <section className={`card status ${st || ''}`} aria-live="polite">
        <div className="lbl">Повітря біля входу</div>
        <div className="big">{st ? STATUS_UA[st] : 'немає даних'}</div>
        <div className="muted">{d.status_reason}</div>
        <p className="line">{d.share_at_entrance != null ? <>До входу доходить <b>{Math.round(d.share_at_entrance * 100)}%</b> вихлопу</> : <span className="muted">Частку вихлопу видно, коли обидва вузли онлайн і генератор працює</span>}</p>
        <p className="line">{f10 ? <>Через 10 хв: <b>{fmt(f10.value)} ppm</b> <span className="muted">({fmt(f10.lo)}–{fmt(f10.hi)}, {f10.method === 'ml' ? 'модель M3' : 'лінійний тренд'})</span></> : <span className="muted">Прогноз з’явиться після 2 хв даних вузла B</span>}</p>
        <div className="row" style={{ flexWrap: 'wrap', marginTop: 10 }}>
          <span className="chip"><span className={`dot ${d.generator.state === 'running' || d.generator.state === 'warming' ? 'attention' : d.generator.state === 'anomaly' ? 'danger' : d.generator.state === 'off' ? 'good' : ''}`} />Генератор: {d.generator.state ? GEN_UA[d.generator.state] : 'невідомо'}</span>
          <span className="chip">Експозиція 10 хв: {fmt(d.exposure_10min.co_ppm)} ppm</span>
        </div>
      </section>
      <details className="card" style={{ padding: '12px 18px' }}>
        <summary style={{ cursor: 'pointer', fontWeight: 600, minHeight: 28 }}>Що це означає?</summary>
        <ul className="muted" style={{ paddingLeft: 18, margin: '8px 0 0', fontSize: 14 }}>
          <li><b>Статус</b> — за чадним газом CO і пилом PM2.5 біля входу: «увага» від 9 ppm CO або 25 мкг/м³ PM2.5, «небезпечно» від 35 ppm або 75 мкг/м³.</li>
          <li><b>Частка вихлопу</b> — CO біля входу ÷ CO біля вихлопу. 30% означає: майже третина концентрації з труби доходить до дверей.</li>
          <li><b>Прогноз</b> — модель M3 на останніх хвилинах і вітрі; у дужках — діапазон, де значення буде з ймовірністю ~95%.</li>
          <li><b>Експозиція 10 хв</b> — середній CO, яким дихає людина біля входу за останні 10 хвилин.</li>
          <li><b>ppm</b> — частинок на мільйон; <b>мкг/м³</b> — мікрограмів пилу в кубометрі повітря; шум — відносні дБ (мікрофон з автопідсиленням).</li>
        </ul>
      </details>
      <div className="sparks">
        {cards.map((c, i) => (
          <button key={i} className={`card spark ${open === i ? 'open' : ''}`} onClick={() => setOpen(open === i ? null : i)} aria-expanded={open === i}>
            <div className="muted" style={{ fontSize: 12 }}>{c.t}</div>
            <div className="v">{fmt(c.v)}</div>
            {hist.data ? <Spark series={c.s} colors={c.c} h={open === i ? 140 : 40} axes={open === i} /> : <div className="skel" style={{ height: 40 }} />}
            {open === i && <div className="muted" style={{ fontSize: 12, marginTop: 6 }}>{c.sub} · останні 30 хв</div>}
          </button>
        ))}
      </div>
      <div className="card" style={{ marginTop: 14 }}>
        <div className="kv">
          {(['A', 'B'] as const).map((n) => { const x = L.nodes[n]; return [<span key={n + 'k'}><span className={`dot ${x?.online ? 'good' : 'danger'}`} /> Вузол {n}</span>, <span key={n + 'v'} className="muted">{x ? `${x.online ? 'онлайн' : 'офлайн'} · ${ago(x.last_seen)}${x.record?.sys?.rssi != null ? ` · RSSI ${x.record.sys.rssi} дБм` : ''}` : 'ще не підключався'}</span>]; })}
          <span>Калібрування</span><span className="muted">A: {d.calibration.A}; B: {d.calibration.B}</span>
          {L.wind && <><span>Вітер</span><span className="muted">{fmt(L.wind.speed)} м/с з {Math.round(L.wind.dirFrom)}° · Open-Meteo</span></>}
        </div>
      </div>
    </div>
  );
}
