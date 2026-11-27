// Eco rating of Kyiv districts (M7) + how to improve the city-wide and local impact.
import { useEffect, useState } from 'react';
import { api, usePoll, idbGet } from '../api';
import { inPoly } from '../../../ml/geo';
import type { Ctx } from '../App';
import AiCard from './AiCard';

export const GRADE_COL: Record<string, string> = { A: '#16a34a', B: '#65a30d', C: '#ca8a04', D: '#ea580c', E: '#dc2626' };

export function DistrictBody({ d }: { d: any }) {
  return (
    <div>
      <p className="line" style={{ marginTop: 0 }}>{d.reason}</p>
      <div className="kv" style={{ marginBottom: 10 }}>
        <span>Живих генераторів</span><b>{d.gens_live}{d.demo_share > 0 ? ` (ДЕМО ${Math.round(d.demo_share * 100)}%)` : ''}</b>
        <span>Щільність</span><b>{d.density_per_km2 != null ? `${d.density_per_km2} / км²` : '—'}</b>
        <span>Скупчень</span><b>{d.clusters}{d.biggest_cluster ? ` (до ${d.biggest_cluster})` : ''}</b>
        <span>Чутливих місць &lt; 50 м</span><b>{d.near_sensitive}</b>
        {d.walk_points > 0 && <><span>Виміряний CO</span><b>{d.walk_co_mean} ppm ({d.walk_points} точок)</b></>}
        <span>Покриття даними</span><b>{Math.round(d.coverage * 100)}% площі · довіра {d.confidence}</b>
      </div>
      <AiCard task="district" title="ШІ про район" draftEn={d.rating == null ? 'There is not enough data about this district yet. Mark running generators on the map and rate the air to improve the estimate.' : `This district has an air quality score of ${d.rating} out of 100. There are ${d.gens_live} active generators and ${d.clusters} groups of generators standing close together. In total, ${d.near_sensitive} schools, kindergartens, clinics or playgrounds have a generator closer than 50 m. The most important step is to move generators away from these places and away from building entrances.`} fallback={`${d.reason}. ${d.tips[0] ? d.tips[0].title + '.' : ''}`} facts={{ 'Район': d.name, 'Еко-рейтинг зі 100': d.rating ?? 'немає даних', 'Клас': d.grade ?? 'н/д', 'Причина': d.reason, 'Живих генераторів': d.gens_live, 'Скупчень генераторів': d.clusters, 'Чутливих місць з генератором ближче 50 м': d.near_sensitive, 'Покриття даними, %': Math.round(d.coverage * 100), 'Головна порада': d.tips[0]?.title ?? 'додати дані' }} />
      {d.tips.length > 0 && <><b>Як покращити тут</b>{d.tips.map((t: any, i: number) => <div key={i} style={{ margin: '8px 0' }}><div>{i + 1}. {t.title}</div><div className="muted">Чому: {t.why}</div></div>)}</>}
    </div>
  );
}

export function useDistricts(demo: boolean) {
  return usePoll(() => api(`districts${demo ? '?demo=1' : ''}`), 300000, [demo], `districts-${demo}`);
}

export default function DistrictsSection({ ctx }: { ctx: Ctx }) {
  const q = useDistricts(ctx.settings.demo);
  const R: any = q.data;
  const [open, setOpen] = useState<string | null>(null);
  const [mine, setMine] = useState<string | null>(null);
  useEffect(() => {
    if (!R?.boundaries) return;
    (async () => {
      const site = ctx.latest?.site;
      const v = site ? [site.lat, site.lon] : await idbGet<number[]>('mapview');
      if (!v) return;
      const d = R.boundaries.find((b: any) => b.rings.some((r: any) => inPoly([v[0], v[1]], r)));
      if (d) { setMine(d.name); setOpen((o) => o ?? d.name); }
    })();
  }, [R?.computed_at, ctx.latest?.site?.lat]);

  if (!R) return <><h2>Еко-рейтинг районів Києва</h2>{q.error ? <div className="card muted">Не вдалося завантажити: {q.error}</div> : <div className="skel" style={{ height: 220, marginBottom: 14 }} />}</>;
  return (
    <>
      <h2>Еко-рейтинг районів Києва</h2>
      <div className="card">
        <div className="row sp"><div><div className="muted">Місто загалом</div><div style={{ fontSize: 30, fontWeight: 750 }}>{R.city.rating != null ? `${R.city.rating}/100` : '—'}</div></div>{R.city.grade && <span className="chip" style={{ background: GRADE_COL[R.city.grade], color: '#fff', border: 0, fontSize: 20, fontWeight: 700 }}>{R.city.grade}</span>}</div>
        <div className="muted" style={{ fontSize: 13 }}>Чим вище — тим чистіше повітря біля входів. Живих генераторів: {R.city.gens_live}, біля шкіл/садочків/лікарень: {R.city.near_sensitive}, скупчень: {R.city.clusters}.{R.demo ? ' Враховано ДЕМО-генератори.' : ''}</div>
        <div style={{ marginTop: 12 }}><AiCard task="city" title="ШІ про місто" draftEn={`Near generators, Kyiv has an air quality score of ${R.city.rating ?? 0} out of 100. There are ${R.city.gens_live} active generators and ${R.city.clusters} groups of generators standing close together, and ${R.city.near_sensitive} schools, kindergartens or hospitals have a generator closer than 50 m. The two key steps are a city rule to keep generators at least 5 m from entrances and away from schools, and shared generators or batteries on streets where many generators work at once.`} fallback={R.city.tips.slice(0, 2).map((t: any) => t.title + '.').join(' ')} facts={{ 'Еко-рейтинг Києва зі 100': R.city.rating ?? 'н/д', 'Клас': R.city.grade ?? 'н/д', 'Живих генераторів': R.city.gens_live, 'Шкіл, садочків, лікарень з генератором ближче 50 м': R.city.near_sensitive, 'Скупчень генераторів': R.city.clusters, 'Найгірший район': [...R.districts].filter((x: any) => x.rating != null).sort((a: any, b: any) => a.rating - b.rating)[0]?.name ?? 'н/д', 'Крок 1': R.city.tips[0]?.title ?? '', 'Крок 2': R.city.tips[1]?.title ?? '' }} /></div>
        <b style={{ display: 'block', marginTop: 12 }}>Як покращити для всього міста</b>
        {R.city.tips.map((t: any, i: number) => <div key={i} style={{ margin: '8px 0' }}><div>{i + 1}. {t.title}</div><div className="muted">Чому: {t.why}</div></div>)}
      </div>
      {R.districts.map((d: any) => (
        <div key={d.name} className="card" style={{ padding: 14, outline: mine === d.name ? '2px solid var(--accent)' : 'none' }}>
          <button style={{ all: 'unset', cursor: 'pointer', display: 'block', width: '100%' }} onClick={() => setOpen(open === d.name ? null : d.name)} aria-expanded={open === d.name}>
            <div className="row sp">
              <b>{d.name}{mine === d.name ? ' · ваш район' : ''}</b>
              <span className="chip" style={{ background: d.grade ? GRADE_COL[d.grade] : 'var(--line)', color: d.grade ? '#fff' : 'var(--muted)', border: 0, fontWeight: 700 }}>{d.rating != null ? `${d.rating} · ${d.grade}` : 'мало даних'}</span>
            </div>
            <div style={{ height: 6, borderRadius: 3, background: 'var(--line)', margin: '8px 0 4px', overflow: 'hidden' }}><div style={{ width: `${d.rating ?? 0}%`, height: '100%', background: d.grade ? GRADE_COL[d.grade] : 'transparent', transition: 'width .5s' }} /></div>
            <div className="muted" style={{ fontSize: 13 }}>{d.reason} · довіра {d.confidence}</div>
          </button>
          {open === d.name && <div style={{ marginTop: 10 }}><DistrictBody d={d} /></div>}
        </div>
      ))}
      <div className="muted" style={{ fontSize: 12 }}>Модель M7: межі районів — OpenStreetMap (Nominatim); генератори (сенсори, позначки людей, OSM{R.demo ? ', ДЕМО' : ''}), школи/садочки/лікарні/майданчики поруч, скупчення (DBSCAN), людність і виміряний CO. Рахується на площі, для якої є дані; «мало даних» — чесно, без вигаданих оцінок.</div>
    </>
  );
}
