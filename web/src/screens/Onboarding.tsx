// First-launch walkthrough: what ДИМ is and how to use each tab. Swipe or tap.
import { useRef, useState } from 'react';

const SLIDES = [
  { e: '〰', t: 'Що таке ДИМ', b: 'Під час відключень кафе й магазини ставлять генератори просто біля входу. Вихлоп (чадний газ CO, дрібний пил PM2.5) і шум потрапляють на перехожих, дітей у візочках і всередину приміщень. ДИМ це вимірює, пояснює і підказує, що робити.' },
  { e: '🟢', t: 'Вкладка «Зараз»', b: 'Наш сенсор біля входу: велика картка показує «добре / увага / небезпечно», скільки відсотків вихлопу доходить до дверей і прогноз на 10 хв. Торкніться будь-якого графіка, щоб розгорнути.' },
  { e: '🗺', t: 'Вкладка «Карта»', b: 'Генератори міста, зони ризику, еко-рейтинг районів. Торкніться генератора — побачите його показники наживо, аналітику і прогноз. Торкніться будівлі — підберемо краще місце для генератора.' },
  { e: '⭐', t: 'Ваш голос', b: 'Кнопка «+ Додати»: позначте генератор (анонімно) або оцініть повітря в колі на карті. Модель вирішить, чи погано в цьому місці, і сповістить власників генераторів поруч з порадами.' },
  { e: '💡', t: 'Вкладка «Поради»', b: '1–3 конкретні дії зараз, рейтинг районів Києва і як усе працює: кожна модель і її чесна точність. Помаранчеві пунктирні генератори з позначкою «ДЕМО» — синтетичні, їх можна вимкнути в налаштуваннях.' },
];

export default function Onboarding({ onDone }: { onDone: () => void }) {
  const [i, setI] = useState(0);
  const x0 = useRef<number | null>(null);
  const s = SLIDES[i], last = i === SLIDES.length - 1;
  return (
    <div role="dialog" aria-modal="true" aria-label="Як користуватись ДИМ" style={{ position: 'fixed', inset: 0, zIndex: 2000, background: 'var(--bg)', display: 'flex', flexDirection: 'column', padding: 'calc(env(safe-area-inset-top) + 20px) 24px calc(env(safe-area-inset-bottom) + 24px)', maxWidth: 640, margin: '0 auto' }}
      onTouchStart={(e) => (x0.current = e.touches[0].clientX)}
      onTouchEnd={(e) => { if (x0.current == null) return; const dx = e.changedTouches[0].clientX - x0.current; if (dx < -50 && !last) setI(i + 1); if (dx > 50 && i > 0) setI(i - 1); x0.current = null; }}>
      <div className="row sp"><span className="muted">{i + 1} / {SLIDES.length}</span><button className="icon-btn" style={{ width: 'auto', padding: '0 12px', color: 'var(--muted)' }} onClick={onDone}>Пропустити</button></div>
      <div key={i} className="screen" style={{ flex: 1, display: 'flex', flexDirection: 'column', justifyContent: 'center', textAlign: 'center' }}>
        <div style={{ fontSize: 72, lineHeight: 1, marginBottom: 20 }} aria-hidden>{s.e}</div>
        <h2 style={{ fontSize: 26, textTransform: 'none', letterSpacing: '-.02em', color: 'var(--text)', margin: '0 0 12px' }}>{s.t}</h2>
        <p style={{ fontSize: 17, color: 'var(--muted)', margin: 0 }}>{s.b}</p>
      </div>
      <div className="row" style={{ justifyContent: 'center', gap: 8, marginBottom: 18 }}>{SLIDES.map((_, k) => <button key={k} aria-label={`Крок ${k + 1}`} onClick={() => setI(k)} style={{ width: k === i ? 22 : 8, height: 8, borderRadius: 4, border: 0, background: k === i ? 'var(--accent)' : 'var(--line)', transition: 'width .25s', cursor: 'pointer', padding: 0 }} />)}</div>
      <button className="btn" onClick={() => (last ? onDone() : setI(i + 1))}>{last ? 'Почати' : 'Далі'}</button>
    </div>
  );
}
