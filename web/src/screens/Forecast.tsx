// Long-horizon forecast (scikit-learn, Python function) + rule-based analyst, for ANY generator.
import { useEffect, useState } from 'react';
import { apiUrl, fmt } from '../api';
import { analyse } from '../../../ml/analyst';
import AiCard from './AiCard';

const HOR: [string, string][] = [['week', 'Тиждень'], ['month', 'Місяць'], ['year', 'Рік']];

function Bars({ periods, k, unit, th }: { periods: any[]; k: string; unit: string; th?: number }) {
  const vals = periods.map((p) => p[k]).filter(Boolean);
  if (!vals.length) return null;
  const max = Math.max(...vals.map((v: any) => v.hi), th || 0, 1e-6);
  const W = 300, H = 90, bw = W / vals.length;
  return (
    <svg viewBox={`0 0 ${W} ${H + 14}`} width="100%" role="img" aria-label={`Прогноз ${k}`}>
      {th != null && <><line x1="0" x2={W} y1={H - (th / max) * H} y2={H - (th / max) * H} stroke="var(--bad)" strokeDasharray="4 4" strokeWidth="1" /><text x={W - 2} y={H - (th / max) * H - 3} textAnchor="end" fontSize="9" fill="var(--bad)">поріг {th} {unit}</text></>}
      {vals.map((v: any, i: number) => (
        <g key={i}>
          <rect x={i * bw + bw * 0.38} width={Math.max(1, bw * 0.24)} y={H - (v.hi / max) * H} height={Math.max(1, ((v.hi - v.lo) / max) * H)} fill="var(--accent)" opacity="0.18" rx="1" />
          <rect x={i * bw + bw * 0.15} width={Math.max(2, bw * 0.7)} y={H - (v.mean / max) * H} height={Math.max(1, (v.mean / max) * H)} fill="var(--accent)" rx="2"><title>{`${periods[i].label}: ${v.mean} ${unit} (${v.lo}–${v.hi})`}</title></rect>
        </g>
      ))}
      <text x="0" y={H + 12} fontSize="9" fill="var(--muted)">{periods[0].label}</text>
      <text x={W} y={H + 12} fontSize="9" textAnchor="end" fill="var(--muted)">{periods[periods.length - 1].label}</text>
    </svg>
  );
}

export default function Forecast({ g }: { g: any }) {
  const [hor, setHor] = useState('week');
  const [hours, setHours] = useState<number | null>(null);
  const [f, setF] = useState<any>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let alive = true;
    setBusy(true);
    const t = setTimeout(async () => {
      try {
        const u = `${apiUrl('forecast')}?lat=${g.lat}&lon=${g.lon}&kind=${g.kind}&id=${encodeURIComponent(g.id || '')}&horizon=${hor}${hours != null ? `&hours=${hours}` : ''}`;
        const j = await (await fetch(u)).json();
        if (alive) { setF(j); if (hours == null && j.hours_per_day != null) setHours(Math.round(j.hours_per_day)); }
      } catch (e: any) { if (alive) setF({ ok: false, reason: e.message }); }
      if (alive) setBusy(false);
    }, hours == null ? 0 : 600);
    return () => { alive = false; clearTimeout(t); };
  }, [hor, hours, g.lat, g.lon]);
  const A = f?.ok ? analyse(f) : null;
  return (
    <div className="card">
      <div className="row sp"><b>Прогноз шуму й забруднення</b>{f?.source && <span className="badge" style={f.source === 'real' ? { background: 'var(--good-bg)', color: 'var(--good)' } : undefined}>{f.source === 'real' ? 'РЕАЛЬНІ ДАНІ' : f.source === 'demo' ? 'ДЕМО' : 'СЦЕНАРІЙ'}</span>}</div>
      <div className="seg" style={{ margin: '10px 0' }}>{HOR.map(([k, t]) => <button key={k} className={hor === k ? 'on' : ''} onClick={() => setHor(k)}>{t}</button>)}</div>
      {hours != null && <label className="f" style={{ marginTop: 0 }}>Генератор працює <b>{hours} год/добу</b> (рухайте — «що як»)<input type="range" min={0} max={24} value={hours} onChange={(e) => setHours(Number(e.target.value))} style={{ padding: 0, minHeight: 32 }} /></label>}
      {busy && !f && <><div className="skel" style={{ height: 90, marginBottom: 8 }} /><div className="muted" style={{ fontSize: 13 }}>scikit-learn навчає модель на 30 днях погодинних даних…</div></>}
      {f && !f.ok && <div className="note">{f.reason}</div>}
      {f?.ok && <div style={{ opacity: busy ? 0.5 : 1, transition: 'opacity .2s' }}>
        <div className="muted" style={{ fontSize: 13, marginTop: 4 }}>CO біля входу, ppm ({hor === 'year' ? 'по місяцях' : 'по днях'}; світла смуга — діапазон 10–90%)</div>
        <Bars periods={f.periods} k="co_b" unit="ppm" th={9} />
        {f.periods[0].noise && <><div className="muted" style={{ fontSize: 13 }}>Шум, дБ (відн.)</div><Bars periods={f.periods} k="noise" unit="дБ" /></>}
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8, margin: '10px 0' }}>
          {[['Пальне', `${fmt(f.totals.fuel_l, 0)} л`], ['CO₂', `${fmt(f.totals.co2_kg, 0)} кг`], ['Годин CO > 9 ppm', `${fmt(f.totals.co_hours_over, 0)}`], ['Середній CO', `${fmt(f.totals.co_mean)} ppm`]].map(([k, v]) => (
            <div key={k} style={{ background: 'var(--bg)', borderRadius: 12, padding: '10px 12px' }}><div className="muted" style={{ fontSize: 12 }}>{k}</div><b style={{ fontSize: 18 }}>{v}</b></div>
          ))}
        </div>
        {A && <AiCard task="forecast" title="ШІ-аналіз прогнозу" draftEn={`Over the next ${hor} the generator will run about ${Math.round(f.totals.gen_hours)} hours, burn about ${Math.round(f.totals.fuel_l)} liters of fuel and emit about ${Math.round(f.totals.co2_kg)} kg of CO2. The average carbon monoxide level near the front door will be ${f.totals.co_mean} ppm. It will be above the safe limit of 9 ppm for about ${Math.round(f.totals.co_hours_over)} hours. The best steps are a battery with an inverter for small loads and moving the generator away from the door.`} fallback={`${A.summary} ${A.points[0]} ${A.whatIf[0]}`} facts={{
          'Горизонт': HOR.find((h) => h[0] === hor)![1], 'Дані': f.source === 'real' ? 'реальні виміри сенсора' : f.source === 'demo' ? 'ДЕМО-профіль' : 'типовий сценарій',
          'Годин роботи генератора на добу': f.hours_per_day, 'Годин роботи за період': f.totals.gen_hours, 'Пальне, л': f.totals.fuel_l, 'CO2, кг': f.totals.co2_kg,
          'Середній CO біля входу, ppm': f.totals.co_mean, 'Годин з CO понад 9 ppm': f.totals.co_hours_over, 'Шум біля генератора, дБ (відн.)': f.totals.noise_mean ?? 'н/д',
          'Поріг CO, ppm': 9, 'Порада': 'акумулятор з інвертором для малих навантажень і перенесення генератора від входу' }} />}
        {A && <>
          <b>Аналітик</b> <span className="muted" style={{ fontSize: 12 }}>(на правилах, з цифр прогнозу)</span>
          <p style={{ margin: '6px 0' }}>{A.summary}</p>
          <ul style={{ paddingLeft: 18, margin: '0 0 8px' }}>{A.points.map((p, i) => <li key={i} style={{ marginBottom: 4 }}>{p}</li>)}</ul>
          <b>Що якщо</b>
          <ul style={{ paddingLeft: 18, margin: '6px 0 8px' }}>{A.whatIf.map((p, i) => <li key={i} style={{ marginBottom: 4 }}>{p}</li>)}</ul>
          <div className="muted" style={{ fontSize: 12 }}>{A.trust} Модель: {f.model}; погода — {f.assumptions.weather}.</div>
        </>}
      </div>}
    </div>
  );
}
