// Fills the server-side OSM cache (Redis: 24 h fresh, 30 d fallback copy) for central Kyiv, gently (1 request / 5 s).
// Run after Upstash Redis is connected: node scripts/prewarm_osm.mjs https://dym-kyiv.vercel.app
const base = (process.argv[2] || 'https://dym-kyiv.vercel.app').replace(/\/$/, '');
const S = 50.435, N = 50.465, W = 30.495, E = 30.545, STEP = 0.005; // one server tile per request // ≈ Old Town → Pechersk
const todo = [];
for (let la = S; la < N; la += STEP) for (let lo = W; lo < E; lo += STEP) todo.push([la, lo]);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
for (let pass = 1; pass <= 4 && todo.length; pass++) {
  for (const [la, lo] of [...todo]) {
    const bbox = [la + 1e-4, lo + 1e-4, la + STEP - 1e-4, lo + STEP - 1e-4].map((v) => v.toFixed(6)).join(',');
    const r = await fetch(`${base}/api/osm?bbox=${bbox}`).catch((e) => ({ ok: false, status: e.message }));
    const j = r.ok ? await r.json() : null;
    console.log(`pass ${pass} ${bbox} → ${r.status}${j ? ` buildings ${j.buildings.length}, entrances ${j.entrances.length}, generators ${j.generators.length}${j.partial ? ' (partial)' : ''}` : ''}`);
    if (j && !j.partial) todo.splice(todo.findIndex((t) => t[0] === la && t[1] === lo), 1);
    await sleep(5000);
  }
  if (todo.length) { console.log(`${todo.length} areas left, waiting 60 s (Overpass back-off)…`); await sleep(60000); }
}
console.log(todo.length ? `Not cached: ${todo.length} areas — run again later.` : 'All areas cached.');
