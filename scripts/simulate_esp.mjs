// Smoke-test simulator: sends dym.v1 batches for nodes A and B exactly like the firmware.
// Uses device ids "sim-a-test"/"sim-b-test" — the server keeps them out of the real dashboard, exports and ML.
// Usage: node scripts/simulate_esp.mjs <BASE_URL> <DEVICE_KEY> [batches=3]
const [base = 'http://localhost:5173', key = process.env.DEVICE_KEY, nb = '3'] = process.argv.slice(2);
if (!key) { console.error('DEVICE_KEY missing'); process.exit(1); }
const t0 = Math.floor(Date.now() / 1000) - 5 * 10 * Number(nb);
let seq = 0;
function rec(node, i) {
  const ts = t0 + i * 5, ratio = node === 'A' ? 0.35 + Math.random() * 0.05 : 0.75 + Math.random() * 0.05;
  const r = {
    seq: seq++, ts, ts_valid: true, uptime_ms: 600000 + i * 5000,
    co: { v_pin_mv: 1800, v_ao: 2.7, rs_kohm: 8.5, r0_kohm: 12.1, ratio, ppm_est: Math.round(100 * 0.4 / ratio) / 10 * 10, warming_up: false },
    noise: { rms_mv: 40, p2p_mv: 300, level_db_rel: node === 'A' ? 55 : 35 },
    pm: null, env: null, alert: null, sys: { rssi: -60, heap: 180000, outbox: 0 },
  };
  if (node === 'B') { r.pm = { pm1: 8, pm25: 14, pm10: 19, ok: true }; r.env = { t_c: 6.4, rh: 81, ok: true }; r.alert = 'green'; }
  return r;
}
for (let b = 0; b < Number(nb); b++) {
  for (const node of ['A', 'B']) {
    const body = { schema: 'dym.v1', device_id: `sim-${node.toLowerCase()}-test`, node, role: node === 'A' ? 'exhaust' : 'entrance', fw: '1.0.0', readings: Array.from({ length: 10 }, (_, k) => rec(node, b * 10 + k)) };
    const r = await fetch(base.replace(/\/$/, '') + '/api/ingest', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Device-Key': key }, body: JSON.stringify(body) });
    console.log(node, r.status, await r.text());
  }
}
// duplicate re-send must be detected
const dup = { schema: 'dym.v1', device_id: 'sim-a-test', node: 'A', role: 'exhaust', fw: '1.0.0', readings: [] };
seq = 0; dup.readings = [rec('A', 0)];
let r = await fetch(base.replace(/\/$/, '') + '/api/ingest', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Device-Key': key }, body: JSON.stringify(dup) });
console.log('dup', r.status, await r.text());
r = await fetch(base.replace(/\/$/, '') + '/api/ingest', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Device-Key': 'wrong' }, body: JSON.stringify(dup) });
console.log('wrong key', r.status);
r = await fetch(base.replace(/\/$/, '') + '/api/ingest', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Device-Key': key }, body: '{"schema":"x"}' });
console.log('bad shape', r.status, await r.text());
