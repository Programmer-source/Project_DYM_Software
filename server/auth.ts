// Accounts: username + password only (no e-mail / personal data). scrypt hashes, random session tokens in Redis.
import { scryptSync, randomBytes, timingSafeEqual, createHash } from 'crypto';
import { store, J } from './store';

export type User = { id: string; name: string; salt: string; hash: string; created: number };
const NAME = /^[A-Za-z0-9_А-Яа-яІіЇїЄєҐґ'.-]{3,24}$/;
const now = () => Date.now() / 1000;
const ukey = (name: string) => `user:${name.toLowerCase()}`;
const SESSION_TTL = 30 * 86400;

const hashPw = (pw: string, salt: string) => scryptSync(pw, salt, 32).toString('hex');

export async function register(name: string, pw: string, ipHash: string) {
  name = String(name || '').trim();
  if (!NAME.test(name)) throw Object.assign(new Error('Ім’я: 3–24 символи (літери, цифри, _ . -)'), { status: 400 });
  if (String(pw || '').length < 8) throw Object.assign(new Error('Пароль: щонайменше 8 символів'), { status: 400 });
  const st = store();
  if ((await st.incr(`rl:reg:${ipHash}`, 3600)) > 5) throw Object.assign(new Error('Забагато реєстрацій, спробуйте пізніше'), { status: 429 });
  const salt = randomBytes(16).toString('hex');
  const u: User = { id: randomBytes(8).toString('hex'), name, salt, hash: hashPw(pw, salt), created: now() };
  if (!(await st.setNx(ukey(name), JSON.stringify(u), 10 * 365 * 86400 * 1000))) throw Object.assign(new Error('Таке ім’я вже зайняте'), { status: 409 });
  return session(u);
}

export async function login(name: string, pw: string, ipHash: string) {
  const st = store();
  if ((await st.incr(`rl:login:${ipHash}`, 900)) > 20) throw Object.assign(new Error('Забагато спроб, зачекайте 15 хв'), { status: 429 });
  const u = J<User>(await st.get(ukey(String(name || '').trim())));
  const ok = u && timingSafeEqual(Buffer.from(hashPw(String(pw || ''), u.salt), 'hex'), Buffer.from(u.hash, 'hex'));
  if (!u || !ok) throw Object.assign(new Error('Неправильне ім’я або пароль'), { status: 401 });
  return session(u);
}

async function session(u: User) {
  const token = randomBytes(24).toString('hex');
  await store().set(`sess:${createHash('sha256').update(token).digest('hex')}`, JSON.stringify({ id: u.id, name: u.name }), SESSION_TTL);
  return { token, user: { id: u.id, name: u.name } };
}

export async function userFrom(headers: Record<string, any>): Promise<{ id: string; name: string } | null> {
  const h = headers['authorization'] || headers['Authorization'];
  const m = /^Bearer ([a-f0-9]{48})$/.exec(String(Array.isArray(h) ? h[0] : h || ''));
  if (!m) return null;
  return J(await store().get(`sess:${createHash('sha256').update(m[1]).digest('hex')}`));
}

export async function logout(headers: Record<string, any>) {
  const h = String(headers['authorization'] || '');
  const m = /^Bearer ([a-f0-9]{48})$/.exec(h);
  if (m) await store().del(`sess:${createHash('sha256').update(m[1]).digest('hex')}`);
}
