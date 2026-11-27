// Renders the ДИМ smoke-wave mark to PNG (no deps): rounded indigo square + two white waves. 4× supersampled.
import { deflateSync } from 'zlib';
import { writeFileSync, mkdirSync } from 'fs';
import { dirname } from 'path';

const crcT = new Uint32Array(256).map((_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
const crc = (b) => { let c = 0xffffffff; for (const x of b) c = crcT[(c ^ x) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
const chunk = (t, d) => { const l = Buffer.alloc(4); l.writeUInt32BE(d.length); const td = Buffer.concat([Buffer.from(t), d]); const c = Buffer.alloc(4); c.writeUInt32BE(crc(td)); return Buffer.concat([l, td, c]); };

function render(size, { full = false, bg = [79, 70, 229], pad = 0 } = {}) {
  const S = 4, px = Buffer.alloc(size * size * 4);
  const R = full ? 0 : 16;
  const waveD = (x, y, y0) => { // distance to wave path y = y0 - 6*sin, x in [12,48] (viewBox 64)
    let best = 1e9;
    for (let t = 12; t <= 48; t += 0.25) { const yy = y0 - 6 * Math.sin(((t - 12) / 18) * Math.PI); best = Math.min(best, Math.hypot(x - t, y - yy)); }
    return best;
  };
  for (let j = 0; j < size; j++) for (let i = 0; i < size; i++) {
    let a = 0, w = 0;
    for (let sj = 0; sj < S; sj++) for (let si = 0; si < S; si++) {
      const u = ((i + (si + 0.5) / S) / size) * 64, v = ((j + (sj + 0.5) / S) / size) * 64;
      const uu = pad ? (u - 32) / (1 - 2 * pad) + 32 : u, vv = pad ? (v - 32) / (1 - 2 * pad) + 32 : v;
      const dx = Math.max(R - uu, uu - (64 - R), 0), dy = Math.max(R - vv, vv - (64 - R), 0);
      const inside = full || (uu >= 0 && uu <= 64 && vv >= 0 && vv <= 64 && Math.hypot(dx, dy) <= R);
      if (inside) { a++; if (waveD(uu, vv, 40) <= 2.5 || waveD(uu, vv, 28) <= 2.5) w++; }
    }
    const A = a / (S * S), W = a ? w / a : 0, o = (j * size + i) * 4;
    px[o] = Math.round(bg[0] * (1 - W) + 255 * W); px[o + 1] = Math.round(bg[1] * (1 - W) + 255 * W); px[o + 2] = Math.round(bg[2] * (1 - W) + 255 * W); px[o + 3] = Math.round(255 * A);
  }
  const raw = Buffer.alloc(size * (size * 4 + 1));
  for (let j = 0; j < size; j++) px.copy(raw, j * (size * 4 + 1) + 1, j * size * 4, (j + 1) * size * 4);
  const ih = Buffer.alloc(13); ih.writeUInt32BE(size, 0); ih.writeUInt32BE(size, 4); ih[8] = 8; ih[9] = 6;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ih), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}
const out = (p, b) => { mkdirSync(dirname(p), { recursive: true }); writeFileSync(p, b); };
out('web/public/icon-192.png', render(192));
out('web/public/icon-512.png', render(512, { full: true, pad: 0.12 }));
const res = 'android/app/src/main/res';
const dens = { mdpi: 48, hdpi: 72, xhdpi: 96, xxhdpi: 144, xxxhdpi: 192 };
if (process.argv.includes('--android')) {
  for (const [d, s] of Object.entries(dens)) {
    out(`${res}/mipmap-${d}/ic_launcher.png`, render(s));
    out(`${res}/mipmap-${d}/ic_launcher_round.png`, render(s));
    out(`${res}/mipmap-${d}/ic_launcher_foreground.png`, render(Math.round(s * 2.25), { full: true, pad: 0.2 }));
  }
  out(`${res}/drawable/splash.png`, render(480, { full: true, pad: 0.3 }));
  for (const d of ['land-hdpi', 'land-mdpi', 'land-xhdpi', 'land-xxhdpi', 'land-xxxhdpi', 'port-hdpi', 'port-mdpi', 'port-xhdpi', 'port-xxhdpi', 'port-xxxhdpi'])
    out(`${res}/drawable-${d}/splash.png`, render(480, { full: true, pad: 0.3 }));
}
console.log('icons ok');
