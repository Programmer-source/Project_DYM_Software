// AI explanation card: real local LLM on our server (Qwen2.5-0.5B via llama.cpp), rule-based text as a safety net.
// No "thinking" shown — a calm animated loader, then the answer fades in.
import { useEffect, useState } from 'react';
// AI service: a separate Vercel project (llama.cpp + Qwen) because its bundle can't share a function with scikit-learn
export const LLM_URL = (import.meta as any).env?.VITE_LLM_URL || 'https://dym-llm.vercel.app/api/llm';

const LINES = ['ШІ уточнює пояснення…', 'Дивиться на вітер і людей поруч…', 'Зважує ризики…', 'Формулює просто і по суті…', 'Майже готово…'];
const mem = new Map<string, any>();

/** Warm the model in the background when the app opens (so the first answer is fast). */
let warmed = false;
export function warmAi() { if (warmed) return; warmed = true; fetch(`${LLM_URL}?warm=1`).catch(() => {}); }

function Loader() {
  const [i, setI] = useState(0);
  useEffect(() => { const t = setInterval(() => setI((x) => (x + 1) % LINES.length), 1800); return () => clearInterval(t); }, []);
  return (
    <div className="ai-loader" role="status" aria-live="polite">
      <svg viewBox="0 0 64 32" width="36" height="18" aria-hidden>
        {[0, 1, 2].map((k) => <path key={k} d="M2 16c7-8 13-8 20 0s13 8 20 0 13-8 20 0" fill="none" stroke="var(--accent)" strokeWidth="3" strokeLinecap="round" style={{ animation: `ai-wave 1.6s ${k * 0.2}s ease-in-out infinite`, opacity: 0.35 + k * 0.3, transformOrigin: 'center' }} />)}
      </svg>
      <span key={i} className="ai-line">{LINES[i]}</span>
    </div>
  );
}

export default function AiCard({ task, facts, fallback, draftEn = '', title = 'ШІ-пояснення' }: { task: string; facts: Record<string, any> | null; fallback: string; draftEn?: string; title?: string }) {
  const k = facts ? task + JSON.stringify(facts) : '';
  const [r, setR] = useState<any>(() => mem.get(k) || null);
  useEffect(() => {
    if (!facts) return;
    if (mem.has(k)) { setR(mem.get(k)); return; }
    let alive = true;
    setR(null);
    const ac = new AbortController();
    const to = setTimeout(() => ac.abort(), 100000);
    fetch(LLM_URL, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ task, facts, fallback, draft_en: draftEn }), signal: ac.signal })
      .then((x) => x.json()).catch(() => ({ source: 'rules', text: '' }))
      .then((j) => { const v = { ...j, text: j.text || fallback, source: j.text ? j.source : 'rules' }; mem.set(k, v); if (alive) setR(v); });
    return () => { alive = false; clearTimeout(to); ac.abort(); };
  }, [k]);
  return (
    <div className="card ai-card">
      <div className="row sp" style={{ marginBottom: 6 }}>
        <b>✨ {title}</b>
        {r && <span className="muted" style={{ fontSize: 11 }}>{r.source === 'llm' ? `${r.cached ? 'збережено · ' : ''}Qwen 0.5B + переклад OPUS-MT` : 'на правилах'}</span>}
      </div>
      {/* instant rule-based text first; the AI version replaces it with a soft cross-fade when ready */}
      <p key={r ? 'ai' : 'rules'} className={r ? 'ai-text' : 'ai-text ai-pending'}>{r ? r.text : fallback}</p>
      {!r && <Loader />}
      {r?.source === 'llm' && <div className="muted" style={{ fontSize: 13, marginTop: 8, borderTop: '1px solid var(--line)', paddingTop: 8 }}><b>Перевірені дані:</b> {fallback}<div style={{ fontSize: 11, marginTop: 4 }}>ШІ може помилятися — орієнтуйтеся на перевірені дані.</div></div>}
    </div>
  );
}
