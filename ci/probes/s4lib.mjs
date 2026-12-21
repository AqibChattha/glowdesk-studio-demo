// s4lib.mjs: shared helpers for the HTTP probes, run against a local `wrangler pages dev` (127.0.0.1). The child gets
// exactly GD_BASE and PROBE_KEY in its env. Results go to ci/out/checks/<name>-<UTC date>[-n].json, never overwritten, and are
// refused if they hold the probe key, a session cookie or the seed password: only statuses, counts and booleans are written.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const BASE = process.env.GD_BASE, KEY = process.env.PROBE_KEY;
if (!BASE || !/^http:\/\/127\.0\.0\.1:\d+$/.test(BASE) || !KEY) { console.error('probe: needs GD_BASE (127.0.0.1) and PROBE_KEY'); process.exit(2); }
export const PW = 'sample-only-2026';                                   // the seed's synthetic password (seed/seed.ts)
export const SEEDS = ['lumen', 'fernandfade'];                          // A, B
export const studioId = (slug) => { const h = crypto.createHash('sha256').update(`glowdesk-seed:${slug}`).digest('hex');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-8${h.slice(17, 20)}-${h.slice(20, 32)}`; };

export async function call(p, { method = 'GET', cookie, body, origin = BASE, type = 'application/json', key } = {}) {
  const h = { ...(type && method !== 'GET' ? { 'content-type': type } : {}), ...(origin ? { origin } : {}), ...(cookie ? { cookie } : {}), ...(key ? { 'x-probe-key': key } : {}) };
  const r = await fetch(BASE + p, { method, headers: h, body: body === undefined ? undefined : JSON.stringify(body), redirect: 'manual' });
  let j = null; try { j = await r.json(); } catch {}
  return { status: r.status, json: j, setCookie: r.headers.get('set-cookie') || '', headers: r.headers };
}
export const cookieOf = (sc) => (sc.match(/gd_s=[0-9a-f]{64}\.[0-9a-f]{64}/) || [])[0] || null;
// logins are paced to at most 8 in any 60 s, under the app's 10 a minute per IP (so a probe never trips the login limit by accident)
const loginTimes = [];
export async function paceLogin() {
  for (;;) { const now = Date.now(); while (loginTimes.length && now - loginTimes[0] > 61000) loginTimes.shift();
    if (loginTimes.length < 8) { loginTimes.push(now); return; }
    await new Promise((r) => setTimeout(r, 61000 - (now - loginTimes[0]) + 50)); }
}
export const login = async (email, key = KEY) => { await paceLogin(); const r = await call('/api/auth/login', { method: 'POST', body: { email, password: PW }, key }); return { ...r, cookie: cookieOf(r.setCookie) }; };
// session ageing: asks the parent runner (over IPC) to move a seed user's fresh sessions; the child holds no DB credential
let ageSeq = 0;
export function age(op, email) {
  if (!process.send) throw new Error('age() needs devserve --rescue as the parent (IPC)');
  const id = ++ageSeq;
  return new Promise((resolve, reject) => {
    const on = (m) => { if (m?.id !== id) return; process.off('message', on); m.ok ? resolve(m.n) : reject(new Error(m.error)); };
    process.on('message', on); process.send({ id, op, email });
  });
}

export function recorder() {
  const rows = [];
  const check = (name, pass, detail = '') => { rows.push({ check: name, pass: !!pass, ...(detail !== '' ? { detail: String(detail) } : {}) });
    console.log(`${pass ? 'PASS' : 'FAIL'} ${name}${detail !== '' ? ` · ${detail}` : ''}`); return !!pass; };
  return { rows, check };
}
export function finish(name, rows, extra = {}) {
  const ok = rows.length > 0 && rows.every((r) => r.pass);
  const day = new Date().toISOString().slice(0, 10), dir = path.join(HERE, '../out/checks');
  let out = path.join(dir, `${name}-${day}.json`); for (let i = 2; fs.existsSync(out); i++) out = path.join(dir, `${name}-${day}-${i}.json`);
  const text = JSON.stringify({ probe: name, base: BASE, when: new Date().toISOString(), pass: ok, passed: rows.filter((r) => r.pass).length, of: rows.length, ...extra, rows }, null, 2);
  if (text.includes(KEY) || /gd_s=[0-9a-f]{20}/.test(text) || text.includes(PW)) { console.error(`${name}: the result holds a secret; not written`); process.exit(1); }
  fs.writeFileSync(out, text + '\n');
  console.log(`${name}: ${rows.filter((r) => r.pass).length}/${rows.length} ${ok ? 'PASS' : 'FAIL'} → ${path.basename(out)}`);
  process.exit(ok ? 0 : 1);
}
