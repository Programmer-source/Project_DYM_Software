import { useEffect, useState } from 'react';
import { api, usePoll, fmt } from '../api';
import { advise } from '../../../ml/advice';
import { TH } from '../../../ml/types';
import type { Ctx } from '../App';
import DistrictsSection from './Districts';

const M = ({ m }: { m: any }) => (m ? <span className="muted">{m.ok === false ? m.reason : null}</span> : null);

export default function Advice({ ctx }: { ctx: Ctx }) {
  const L = ctx.latest;
  const site = L?.site;
  const [plan, setPlan] = useState<any>(null);
  useEffect(() => { if (site) api(`plan?lat=${site.lat}&lon=${site.lon}`).then(setPlan).catch(() => setPlan(null)); }, [site?.lat, site?.lon]);
  const status = usePoll(() => api('ml/status'), 60000, [ctx.settings.server], 'mlstatus');
  const best = plan?.ok ? plan.spots?.[0] : null;
  const tips = L ? advise({ derived: L.derived, onlineA: !!L.nodes?.A?.online, onlineB: !!L.nodes?.B?.online, wind: L.wind, entranceBearing: site?.entrance_bearing ?? null, plan: best }) : null;
  const S: any = status.data;

  return (
    <div className="screen">
      {!tips && [0, 1].map((i) => <div key={i} className="skel" style={{ height: 96, marginBottom: 14 }} />)}
      {ctx.replay && tips && <div className="note">Поради побудовано на повторі реального запису (сенсори зараз офлайн).</div>}
      {tips?.map((t) => (
        <div key={t.id} className={`card tip ${t.level}`}>
          <h3>{t.title}</h3>
          <div className="muted"><b>Чому:</b> {t.why}</div>
        </div>
      ))}

      <DistrictsSection ctx={ctx} />

      <h2>Як це працює</h2>
      <div className="card">
        <p style={{ marginTop: 0 }}>Два вузли ESP32 кожні 5 с вимірюють CO (MQ-7), шум, а біля входу ще пил PM2.5, температуру й вологість. Сирі значення MQ-7 і мікрофона <b>відносні</b>, тому їх обробляють моделі нижче. <b>Усі метрики рахуються тільки на реальних даних наших сенсорів</b>, з перевіркою на пізнішому за часом відрізку (time split 80/20, без випадкового перемішування). Синтетичних даних немає.</p>
        {S?.trained_at ? (
          <p className="muted">Останнє навчання: {new Date(S.trained_at * 1000).toLocaleString('uk-UA')} · зразків A: {S.samples.A}, B: {S.samples.B}{S.samples.reference_points ? `, еталонних точок: ${S.samples.reference_points}` : ''}{S.samples.from < 1e11 && S.samples.to ? ` · дані з ${new Date(S.samples.from * 1000).toLocaleString('uk-UA')} до ${new Date(S.samples.to * 1000).toLocaleString('uk-UA')}` : ''}</p>
        ) : <p className="muted">Моделі ще не навчались на реальних даних — працюють прості резервні правила. Навчання: щодня автоматично або кнопкою в налаштуваннях.</p>}
      </div>

      <div className="card">
        <h3 style={{ marginTop: 0 }}>M1 · Калібрування CO</h3>
        <p className="muted">Гребенева регресія з ознак MQ-7 (Rs/R0, log, напруга) + температура й вологість (вузол B) → ppm. Еталон: {S?.m1?.B?.target === 'reference' ? 'завантажені вимірювання еталонного приладу' : <>поки що <b>ppm_est прошивки</b> (не лабораторний прилад) — модель лише додає температурно-вологісну поправку; завантажте CSV еталона в налаштуваннях для справжнього калібрування</>}. PM2.5 коригується на вологість: pm/(1+0.25·rh²/(1−rh)).</p>
        {['A', 'B'].map((n) => { const m = S?.m1?.[n]; return m ? <div key={n}><b>Вузол {n}:</b> {m.ok ? <>MAE {fmt(m.mae, 2)} ppm, R² {fmt(m.r2, 2)} (навч. {m.n_train}, тест {m.n_test}){m.mae_firmware != null ? `; формула прошивки: MAE ${fmt(m.mae_firmware, 2)} ppm` : ''}</> : <M m={m} />}</div> : null; })}
      </div>
      <div className="card">
        <h3 style={{ marginTop: 0 }}>M2 · Стан генератора</h3>
        <p className="muted">Поріг шуму вузла A вчиться з розподілу реальних даних (якщо є чіткі «тихо/гучно»), плюс z-оцінка відхилення від звичної роботи (шум, його нестабільність, рівень і ріст CO). Розмічених станів немає, тому F1 не рахуємо — показуємо частку вікон, позначених аномальними на тестовому відрізку.</p>
        {S?.m2 && (S.m2.ok ? <div>Метод: {S.m2.method === 'learned' ? 'вивчений поріг' : 'правила'} · вікон {S.m2.n_windows} · шум p10/p90: {fmt(S.m2.noise_p10)}/{fmt(S.m2.noise_p90)} дБ(відн.) · генератор працював {Math.round((S.m2.running_share || 0) * 100)}% часу{S.m2.anomaly_rate_test != null ? ` · аномалій у тесті ${(S.m2.anomaly_rate_test * 100).toFixed(1)}%` : ''}{S.m2.reason ? <div className="muted">{S.m2.reason}</div> : null}</div> : <M m={S.m2} />)}
      </div>
      <div className="card">
        <h3 style={{ marginTop: 0 }}>M3 · Прогноз CO біля входу</h3>
        <p className="muted">Гребенева регресія на лагах B і A (30-секундні інтервали), нахилах і вітрі Open-Meteo відносно входу. Інтервал — ±1.96·σ залишків. Порівнюємо чесно з двома простими базовими методами.</p>
        {S?.m3 && (S.m3.ok ? S.m3.per_h.map((h: any) => <div key={h.h}><b>+{h.h} хв:</b> MAE {fmt(h.mae, 2)} ppm · «як зараз» {fmt(h.mae_persistence, 2)} · лінійний тренд {fmt(h.mae_linear, 2)} <span className="muted">(тест {S.m3.n_test})</span></div>) : <M m={S.m3} />)}
        {!S?.m3?.ok && <div className="muted">Доки модель не навчена — лінійна екстраполяція останніх 2 хв.</div>}
      </div>
      <div className="card">
        <h3 style={{ marginTop: 0 }}>M4 · Поле забруднення</h3>
        <p className="muted">Гаусів шлейф (Briggs, міська забудова) від кожного генератора з реальним вітром → виправлення за реальними точками вимірювань (гаусів процес/крігінг, IDW при &lt; 5 точках). Якість — leave-one-out на точках; видно на карті.</p>
      </div>
      <div className="card">
        <h3 style={{ marginTop: 0 }}>M5 · Де поставити генератор</h3>
        <p className="muted">Для будь-якої будівлі з OpenStreetMap: сітка місць до 30 м (довжина кабелю), без тротуарів, ≥ 5 м від входів, не з навітряного боку від шкіл/садочків. Оцінка — вихлоп біля входів, чутливих місць і на тротуарах при поточному та типовому вітрі за 7 днів, плюс шум.</p>
        {best && <div>Для вашого сенсора: найкраще місце дає <b>−{best.reduction_pct}%</b> вихлопу біля входу ({best.reason}).</div>}
      </div>
      <div className="card">
        <h3 style={{ marginTop: 0 }}>M6 · Зони ризику міста</h3>
        <p className="muted">Шестикутники H3 (~0.1 км²): живі генератори (сенсори + позначки людей), OSM-генератори з меншою вагою, людність (заклади, тротуари, зупинки), школи/садочки/лікарні й вітер. DBSCAN знаходить скупчення генераторів на вулиці. Бал 0–100 і головна причина.</p>
      </div>
      <div className="card">
        <h3 style={{ marginTop: 0 }}>Пороги</h3>
        <p className="muted" style={{ margin: 0 }}>CO: увага від {TH.coAttention} ppm (ВООЗ, 8 год), небезпечно від {TH.coDanger} ppm (EPA, 1 год). PM2.5: увага від {TH.pmAttention}, небезпечно від {TH.pmDanger} мкг/м³ (проміжні цілі ВООЗ). MQ-7 без циклу нагріву — це оцінка, не сертифікований прилад.</p>
      </div>
    </div>
  );
}
