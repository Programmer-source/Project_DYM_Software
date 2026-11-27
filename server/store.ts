// Storage: Upstash Redis (Vercel Marketplace env vars) or in-memory fallback.
import { Redis } from '@upstash/redis';

export interface Store {
  kind: 'redis' | 'memory';
  get(k: string): Promise<string | null>;
  set(k: string, v: string, ttlSec?: number): Promise<void>;
  setNx(k: string, v: string, ttlMs: number): Promise<boolean>;
  del(k: string): Promise<void>;
  mget(keys: string[]): Promise<(string | null)[]>;
  incr(k: string, ttlSec: number): Promise<number>;
  zadd(k: string, items: { score: number; member: string }[]): Promise<void>;
  zrangeByScore(k: string, min: number, max: number, offset?: number, count?: number): Promise<string[]>;
  zlast(k: string, n: number): Promise<string[]>;
  zremByScore(k: string, min: number, max: number): Promise<void>;
  ztrim(k: string, cap: number): Promise<void>;
  zcard(k: string): Promise<number>;
  hsetnxMany(k: string, fields: string[], ttlSec: number): Promise<boolean[]>;
  sadd(k: string, m: string): Promise<void>;
  smembers(k: string): Promise<string[]>;
  keys(prefix: string): Promise<string[]>;
}

function redisStore(url: string, token: string): Store {
  const r = new Redis({ url, token, automaticDeserialization: false });
  const s = (v: any) => (v == null ? null : typeof v === 'string' ? v : JSON.stringify(v));
  return {
    kind: 'redis',
    get: async (k) => s(await r.get(k)),
    set: async (k, v, ttl) => { ttl ? await r.set(k, v, { ex: ttl }) : await r.set(k, v); },
    setNx: async (k, v, ttlMs) => (await r.set(k, v, { nx: true, px: ttlMs })) === 'OK',
    del: async (k) => { await r.del(k); },
    mget: async (keys) => (keys.length ? ((await r.mget(...keys)) as any[]).map(s) : []),
    incr: async (k, ttl) => { const p = r.pipeline(); p.incr(k); p.expire(k, ttl); const [n] = await p.exec(); return Number(n); },
    zadd: async (k, items) => { if (items.length) await (r.zadd as any)(k, ...items); },
    zrangeByScore: async (k, min, max, offset, count) =>
      ((await (r.zrange as any)(k, min, max, offset != null ? { byScore: true, offset, count } : { byScore: true })) as any[]).map(s) as string[],
    zlast: async (k, n) => ((await r.zrange(k, -n, -1)) as any[]).map(s) as string[],
    zremByScore: async (k, min, max) => { await r.zremrangebyscore(k, min, max); },
    ztrim: async (k, cap) => { await r.zremrangebyrank(k, 0, -(cap + 1)); },
    zcard: async (k) => Number(await r.zcard(k)),
    hsetnxMany: async (k, fields, ttl) => {
      if (!fields.length) return [];
      const p = r.pipeline();
      fields.forEach((f) => p.hsetnx(k, f, '1'));
      p.expire(k, ttl);
      const res = await p.exec();
      return res.slice(0, fields.length).map((x) => Number(x) === 1);
    },
    sadd: async (k, m) => { await r.sadd(k, m); },
    smembers: async (k) => ((await r.smembers(k)) as any[]).map(String),
    keys: async (prefix) => {
      const out: string[] = [];
      let cursor: any = 0;
      do { const [c, ks] = await r.scan(cursor, { match: prefix + '*', count: 500 }); cursor = c; out.push(...(ks as string[])); } while (String(cursor) !== '0');
      return out;
    },
  };
}

type Mem = { kv: Map<string, { v: string; exp: number }>; z: Map<string, { score: number; member: string }[]>; h: Map<string, Set<string>>; s: Map<string, Set<string>> };
function memStore(): Store {
  const g = globalThis as any;
  const m: Mem = (g.__dymMem ||= { kv: new Map(), z: new Map(), h: new Map(), s: new Map() });
  const live = (k: string) => { const e = m.kv.get(k); if (!e) return null; if (e.exp && e.exp < Date.now()) { m.kv.delete(k); return null; } return e.v; };
  const zs = (k: string) => { let a = m.z.get(k); if (!a) m.z.set(k, (a = [])); return a; };
  return {
    kind: 'memory',
    get: async (k) => live(k),
    set: async (k, v, ttl) => { m.kv.set(k, { v, exp: ttl ? Date.now() + ttl * 1000 : 0 }); },
    setNx: async (k, v, ttlMs) => { if (live(k) != null) return false; m.kv.set(k, { v, exp: Date.now() + ttlMs }); return true; },
    del: async (k) => { m.kv.delete(k); m.z.delete(k); },
    mget: async (keys) => keys.map(live),
    incr: async (k, ttl) => { const n = Number(live(k) || 0) + 1; const e = m.kv.get(k); m.kv.set(k, { v: String(n), exp: e?.exp || Date.now() + ttl * 1000 }); return n; },
    zadd: async (k, items) => {
      const a = zs(k);
      for (const it of items) { const i = a.findIndex((x) => x.member === it.member); if (i >= 0) a.splice(i, 1); a.push(it); }
      a.sort((x, y) => x.score - y.score);
    },
    zrangeByScore: async (k, min, max, offset = 0, count) => { const r = zs(k).filter((x) => x.score >= min && x.score <= max).slice(offset); return (count != null ? r.slice(0, count) : r).map((x) => x.member); },
    zlast: async (k, n) => zs(k).slice(-n).map((x) => x.member),
    zremByScore: async (k, min, max) => { m.z.set(k, zs(k).filter((x) => x.score < min || x.score > max)); },
    ztrim: async (k, cap) => { const a = zs(k); if (a.length > cap) a.splice(0, a.length - cap); },
    zcard: async (k) => zs(k).length,
    hsetnxMany: async (k, fields) => { let h = m.h.get(k); if (!h) m.h.set(k, (h = new Set())); return fields.map((f) => (h!.has(f) ? false : (h!.add(f), true))); },
    sadd: async (k, v) => { let s = m.s.get(k); if (!s) m.s.set(k, (s = new Set())); s.add(v); },
    smembers: async (k) => [...(m.s.get(k) || [])],
    keys: async (prefix) => [...m.kv.keys(), ...m.z.keys()].filter((k) => k.startsWith(prefix)),
  };
}

let cached: Store | null = null;
export function store(): Store {
  if (cached) return cached;
  const url = process.env.UPSTASH_REDIS_REST_URL || process.env.KV_REST_API_URL;
  const token = process.env.UPSTASH_REDIS_REST_TOKEN || process.env.KV_REST_API_TOKEN;
  cached = url && token ? redisStore(url, token) : memStore();
  return cached;
}

export const J = <T = any>(s: string | null): T | null => { if (s == null) return null; try { return JSON.parse(s); } catch { return null; } };
