// Unit tests (F6): the libraries and the middleware paths that need no database (session HMAC, password, rate keys, page
// cursors, the canonical /api path rule, CSRF, READONLY, the route table, 401 without a session, the error mapping, the
// key-only X-Query-Count). No network: DATABASE_URL points nowhere, and none of these paths reaches it.
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { load, request, ORIGIN } from './harness.mjs';

const SECRET = 'u'.repeat(40), SALT = 's'.repeat(32);
const env = { DATABASE_URL: 'postgres://nobody@127.0.0.1:9/none', SESSION_SECRET: SECRET, RATE_SALT: SALT, BUILD: 'unit123' };
const [session, password, page, db] = await Promise.all(['./_lib/session.js', './_lib/password.js', './_lib/page.js', './_lib/db.js'].map(load));
const hmac = (id, key = SECRET) => crypto.createHmac('sha256', key).update(id).digest('hex');
const ctxWith = (cookie, e = env) => ({ env: e, request: new Request(ORIGIN + '/api/me', { headers: cookie ? { cookie } : {} }), data: {} });

test('session.same: constant-time compare, length-aware', () => {
  assert.equal(session.same('abc', 'abc'), true);
  assert.equal(session.same('abc', 'abd'), false);
  assert.equal(session.same('abc', 'abcd'), false);
  assert.equal(session.same('', ''), true);
});

test('session.cookieId: a cookie whose HMAC matches gives its id; anything else gives null', async () => {
  const id = 'a'.repeat(64);
  assert.equal(await session.cookieId(ctxWith(`x=1; gd_s=${id}.${hmac(id)}`)), id);
  assert.equal(await session.cookieId(ctxWith(`gd_s=${id}.${hmac(id, 'other-secret-'.padEnd(40, 'x'))}`)), null, 'signed with another secret');
  assert.equal(await session.cookieId(ctxWith(`gd_s=${id}.${'0'.repeat(64)}`)), null, 'a forged signature');
  assert.equal(await session.cookieId(ctxWith(`gd_s=${id.toUpperCase()}.${hmac(id)}`)), null, 'not lower-case hex');
  assert.equal(await session.cookieId(ctxWith(`gd_s=${id}`)), null, 'no signature');
  assert.equal(await session.cookieId(ctxWith('')), null, 'no cookie');
});

test('session: no SESSION_SECRET (or a short one) fails closed', async () => {
  const id = 'b'.repeat(64);
  await assert.rejects(session.cookieId(ctxWith(`gd_s=${id}.${hmac(id)}`, { ...env, SESSION_SECRET: 'short' })), /SESSION_SECRET/);
});

test('session.clearCookie: expires the host-only, HttpOnly, Secure, SameSite=Lax cookie', () => {
  const c = session.clearCookie();
  assert.match(c, /^gd_s=; HttpOnly; Secure; SameSite=Lax; Path=\/; Max-Age=0$/);
  assert.doesNotMatch(c, /Domain=/i);
});

test('session.ipHash / userRateKey: salted SHA-256, no raw input, fail closed without RATE_SALT', async () => {
  const c = { env, request: new Request(ORIGIN, { headers: { 'cf-connecting-ip': '203.0.113.9' } }), data: {} };
  const h = await session.ipHash(c);
  assert.match(h, /^[0-9a-f]{64}$/);
  assert.ok(!h.includes('203'));
  assert.equal(await session.ipHash(c), h, 'stable within a day');
  assert.notEqual(await session.ipHash({ ...c, env: { ...env, RATE_SALT: 't'.repeat(32) } }), h, 'the salt changes it');
  const k = await session.userRateKey(c, 'draft', 'user-1');
  assert.match(k, /^[0-9a-f]{64}$/);
  assert.notEqual(k, await session.userRateKey(c, 'draft', 'user-2'));
  assert.notEqual(k, await session.userRateKey(c, 'other', 'user-1'));
  await assert.rejects(session.ipHash({ ...c, env: { ...env, RATE_SALT: '' } }), /RATE_SALT/);
  await assert.rejects(session.userRateKey({ ...c, env: { ...env, RATE_SALT: 'x' } }, 'draft', 'u'), /RATE_SALT/);
});

test('password: PBKDF2 hash verifies the right password only, with a per-user salt', async () => {
  const a = await password.hashPassword('correct horse');
  const b = await password.hashPassword('correct horse');
  assert.match(a.salt, /^[0-9a-f]{32}$/);
  assert.match(a.hash, /^[0-9a-f]{64}$/);
  assert.notEqual(a.salt, b.salt);
  assert.notEqual(a.hash, b.hash);
  assert.equal(await password.verifyPassword('correct horse', a.salt, a.hash), true);
  assert.equal(await password.verifyPassword('correct horsE', a.salt, a.hash), false);
  assert.equal(await password.verifyPassword('correct horse', b.salt, a.hash), false);
  assert.equal(await password.verifyPassword('correct horse', a.salt, a.hash.slice(0, 62)), false, 'a truncated hash');
});

test('page.cursor / paged / prefix / expired', async () => {
  const u = (q) => new URLSearchParams(q);
  assert.equal(page.cursor(u('')), null);
  assert.equal(page.cursor(u('after=')), null);
  assert.equal(page.cursor(u('after=0f8fad5b-d9cb-469f-a165-70867728950e')), '0f8fad5b-d9cb-469f-a165-70867728950e');
  assert.equal(page.cursor(u('after=1 or 1=1')), 'bad');
  assert.equal(page.cursor(u('after=0F8FAD5B-D9CB-469F-A165-70867728950E')), 'bad');
  const rows = Array.from({ length: page.PAGE + 1 }, (_, i) => ({ id: `id${i}` }));
  const full = page.paged(rows);
  assert.equal((await full.json()).length, page.PAGE);
  assert.equal(full.headers.get('x-next-cursor'), `id${page.PAGE - 1}`);
  const last = page.paged(rows.slice(0, 3));
  assert.equal((await last.json()).length, 3);
  assert.equal(last.headers.get('x-next-cursor'), null);
  assert.equal(page.prefix('Ann'), 'Ann%');
  assert.equal(page.prefix('50%_off\\'), '50\\%\\_off\\\\%');
  assert.equal(page.prefix('x'.repeat(300)).length, 101);
  const ex = page.expired();
  assert.equal(ex.status, 400);
  assert.match((await ex.json()).error, /start again/i);
});

test('db.tenant: no session throws (the middleware answers 401 before a route runs)', () => {
  assert.throws(() => db.tenant({ data: {} }), /no session/);
  assert.equal(db.tenant({ data: { session: { studioId: 's1' } } }), 's1');
});

test('db.body: bad JSON is an empty object, never a throw', async () => {
  assert.deepEqual(await db.body(new Request(ORIGIN, { method: 'POST', body: '{nope' })), {});
  assert.deepEqual(await db.body(new Request(ORIGIN, { method: 'POST', body: '{"a":1}' })), { a: 1 });
});

test('middleware: every response carries X-Glowdesk-Build', async () => {
  for (const p of ['/api/nope', '/API/me', '/calendar']) assert.equal((await request(env, 'GET', p)).headers.get('x-glowdesk-build'), 'unit123', p);
  assert.equal((await request({ ...env, BUILD: '' }, 'GET', '/api/nope')).headers.get('x-glowdesk-build'), 'unknown');
});

test('middleware 4c F-1: only the canonical /api path form is served; every variant is a JSON 404', async () => {
  // (dot segments such as /api/./me or /api/x/../me are removed by URL parsing before any handler runs, in Workers and here)
  for (const raw of ['/API/me', '/api//me', '/api/%6de', '/api/me/', '/Api/me', '/api/me;x', '/x/..%2Fapi%2Fme']) {
    const r = await request(env, 'GET', null, { raw: ORIGIN + raw });
    assert.equal(r.status, 404, raw);
    assert.equal(r.json?.error, 'Not found', raw);
  }
  const spa = await request(env, 'GET', '/calendar');
  assert.equal(spa.status, 200, 'a non-API path is the SPA');
});

test('middleware CSRF: a mutating request needs Content-Type: application/json AND this Origin', async () => {
  const p = '/api/clients';
  assert.equal((await request(env, 'POST', p, { body: {}, origin: 'https://evil.test' })).status, 403, 'foreign origin');
  assert.equal((await request(env, 'POST', p, { body: {}, origin: null })).status, 403, 'no origin');
  assert.equal((await request(env, 'POST', p, { body: 'a=1', type: 'application/x-www-form-urlencoded' })).status, 403, 'a form post');
  assert.equal((await request(env, 'POST', p, { body: 'x', type: 'text/plain' })).status, 403, 'text/plain');
  assert.equal((await request(env, 'DELETE', '/api/staff/x', { origin: 'https://evil.test' })).status, 403, 'DELETE too');
  // the right origin and type pass CSRF and reach the session check (no cookie → 401)
  assert.equal((await request(env, 'POST', p, { body: {} })).status, 401);
});

test('middleware READONLY: writes answer 503, reads still go through', async () => {
  const ro = { ...env, READONLY: '1' };
  assert.equal((await request(ro, 'POST', '/api/clients', { body: {} })).status, 503);
  assert.equal((await request(ro, 'GET', '/api/clients')).status, 401, 'a GET is not blocked by READONLY');
});

test('middleware route table: an unlisted route or method is 404; a listed one without a session is 401', async () => {
  for (const [m, p] of [['GET', '/api/nope'], ['GET', '/api/staff/x'], ['GET', '/api/services/x'], ['PUT', '/api/clients'], ['DELETE', '/api/clients/x'], ['GET', '/api/auth/login']]) {
    assert.equal((await request(env, m, p, m === 'GET' ? {} : { body: {} })).status, 404, `${m} ${p}`);
  }
  for (const [m, p] of [['GET', '/api/me'], ['GET', '/api/clients'], ['GET', '/api/reports/revenue'], ['POST', '/api/auth/logout'], ['PATCH', '/api/bookings/x']]) {
    const r = await request(env, m, p, m === 'GET' ? {} : { body: {} });
    assert.equal(r.status, 401, `${m} ${p}`);
    assert.equal(r.json?.error, 'Sign in again');
  }
  const id = 'c'.repeat(64);
  assert.equal((await request(env, 'GET', '/api/me', { cookie: `gd_s=${id}.${'0'.repeat(64)}` })).status, 401, 'a forged cookie never reaches the database');
});

test('middleware error mapping: GD001 → 422, constraint/input codes → 400, anything else → 500 (no detail leaks)', async () => {
  const mw = (await load('./_middleware.js')).onRequest;
  const run = async (err) => {
    const ctx = { request: new Request(ORIGIN + '/calendar'), env, data: {}, next: async () => { throw err; } };
    const r = await mw(ctx); return { status: r.status, body: await r.json() };
  };
  assert.equal((await run(Object.assign(new Error('cap'), { code: 'GD001' }))).status, 422);
  for (const code of ['23503', '23514', '23502', '22P02', '22007', '22008', '22003', '22001']) {
    const r = await run(Object.assign(new Error('secret detail'), { code }));
    assert.equal(r.status, 400, code);
    assert.equal(r.body.error, 'Check the input');
  }
  const r = await run(new Error('connection string postgres://x'));
  assert.equal(r.status, 500);
  assert.equal(r.body.error, 'Something went wrong');
});

test('middleware: X-Query-Count only for the right probe key (PROBE_KEY_SHA256), never otherwise', async () => {
  const key = 'probe-key-for-unit-tests-' + 'k'.repeat(20);
  const e = { ...env, PROBE_KEY_SHA256: crypto.createHash('sha256').update(key).digest('hex') };
  assert.equal((await request(e, 'GET', '/api/nope', { headers: { 'x-probe-key': key } })).headers.get('x-query-count'), '0');
  assert.equal((await request(e, 'GET', '/api/nope', { headers: { 'x-probe-key': key + 'x' } })).headers.get('x-query-count'), null, 'a wrong key');
  assert.equal((await request(e, 'GET', '/api/nope')).headers.get('x-query-count'), null, 'no key');
  assert.equal((await request(env, 'GET', '/api/nope', { headers: { 'x-probe-key': key } })).headers.get('x-query-count'), null, 'no binding');
  assert.equal((await request({ ...env, PROBE_KEY_SHA256: 'not-hex' }, 'GET', '/api/nope', { headers: { 'x-probe-key': key } })).headers.get('x-query-count'), null, 'a malformed binding');
  assert.equal((await request({ ...env, QUERY_COUNT: '1' }, 'GET', '/api/nope')).headers.get('x-query-count'), null, 'QUERY_COUNT is no longer read');
});

test('draft-reply without the demo AI key: 503 before any database call', async () => {
  const mod = await load('./api/draft-reply.js');
  const r = await mod.onRequestPost({ env: { ...env, AI_KEY: '' }, request: new Request(ORIGIN, { method: 'POST', body: '{}' }), data: { session: { userId: 'u' } } });
  assert.equal(r.status, 503);
  const r2 = await mod.onRequestPost({ env: { ...env, AI_KEY: 'sk-live-real' }, request: new Request(ORIGIN, { method: 'POST', body: '{}' }), data: { session: { userId: 'u' } } });
  assert.equal(r2.status, 503, 'only an sk-demo- key is accepted');
});

test('health: an unreachable database answers 503 ok=false with no detail', async () => {
  const r = await request({ ...env, DATABASE_URL: 'postgresql://u:p@127.0.0.1:9/db' }, 'GET', '/api/health');
  assert.equal(r.status, 503);
  assert.deepEqual(Object.keys(r.json).sort(), ['env_probe', 'ok']);
});

// ---- F9, ADR-008: the ops segment rule, the drill's two locks, the log line
const ops = await load('./_lib/ops.js');
test('opsLike: a whole "ops" segment in any form is caught; look-alikes are not', () => {
  for (const p of ['/ops', '/OPS', '/Ops/', '/%6fps', '/%6F%70%73', '//ops', '/./ops', '/x/../ops', '/ops/feed', '/ops;x', '/x/ops', '/api/ops', '/api/ops/drill', '/\\ops'])
    assert.equal(ops.opsLike(ORIGIN + p), true, p);
  for (const p of ['/', '/shops', '/api/stopsx', '/opsx', '/devops', '/api/clients', '/clients/ops-team', '/calendar?ops=1', '/calendar#ops'])
    assert.equal(ops.opsLike(ORIGIN + p), false, p);
});
test('middleware: /ops forms → 404 JSON (never the SPA), every SPA route still 200', async () => {
  for (const p of ['/ops', '/OPS', '/%6fps', '//ops', '/./ops', '/ops/feed', '/api/ops', '/api/ops/drill']) {
    const r = await request(env, 'GET', p, { raw: ORIGIN + p });
    assert.equal(r.status, 404, p); assert.deepEqual(r.json, { error: 'Not found' }, p);
  }
  const id = crypto.randomUUID();
  for (const p of ['/', '/audit', `/bookings/${id}`, '/bookings/new', '/calendar', '/clients', `/clients/${id}`, '/invoices', `/invoices/${id}`, '/login',
    '/onboarding', '/reminders', '/reports', '/services', '/settings', '/signup', '/staff', '/shops'])
    assert.equal((await request(env, 'GET', p)).status, 200, p);
});
test('drill: routed only with DRILL_ENABLED=1 AND a loopback URL hostname', async () => {
  const on = { ...env, DRILL_ENABLED: '1' };
  const post = (e, base, headers = {}) => request(e, 'POST', '/api/ops/drill', { raw: base + '/api/ops/drill', origin: base, body: {}, headers });
  assert.equal((await post(env, 'http://127.0.0.1:8788')).status, 404, 'switch unset, loopback');
  assert.equal((await post(on, ORIGIN)).status, 404, 'switch set, public host');
  assert.equal((await post(on, 'https://glowdesk-studio.pages.dev')).status, 404, 'switch set, the pages.dev alias');
  // in workerd the URL hostname IS the Host header; the harness builds the URL from `raw`, so this only shows the lock
  // reads url.hostname. The real protection is the edge routing by Host plus the switch being unset in every deployment.
  assert.equal((await post(on, ORIGIN, { host: '127.0.0.1' })).status, 404, 'the lock reads url.hostname (here the public test host)');
  assert.equal((await request(on, 'GET', '/api/ops/drill', { raw: 'http://127.0.0.1:8788/api/ops/drill' })).status, 404, 'GET is not routed');
  for (const base of ['http://127.0.0.1:8788', 'http://localhost:8788']) {
    const r = await post(on, base);
    assert.equal(r.status, 500, base); assert.deepEqual(r.json, { error: 'Something went wrong' });   // the event write fails here (no DB) and is swallowed
  }
});
test('routeOf: templates of route-table routes only; anything else is /api/(unknown)', async () => {
  const id = crypto.randomUUID(), table = [/^\/api\/clients(\/[^/]+)?$/, /^\/api\/reports\/[^/]+$/, /^\/api\/auth\/login$/];
  const routed = (p) => table.some((r) => r.test(p));
  assert.equal(ops.routeOf(`/api/clients/${id}`, routed), '/api/clients/:id');
  assert.equal(ops.routeOf('/api/clients/someone-at-example', routed), '/api/clients/:id');
  assert.equal(ops.routeOf('/api/reports/revenue', routed), '/api/reports/revenue');
  assert.equal(ops.routeOf('/api/reports/whatever', routed), '/api/reports/:id');
  assert.equal(ops.routeOf('/api/auth/login', routed), '/api/auth/login');
  assert.equal(ops.routeOf('/api/clients', routed), '/api/clients');
  assert.equal(ops.routeOf('/api/jane-doe-at-example-dot-com', routed), '/api/(unknown)', 'visitor text in an unrouted path is never logged');
  assert.equal(ops.routeOf('/api/a/b/c', routed), '/api/(unknown)');
  // through the middleware: an unrouted /api path logs as /api/(unknown)
  const lines = [], orig = console.log; console.log = (s) => lines.push(s);
  try { await request(env, 'GET', '/api/jane-doe-example'); } finally { console.log = orig; }
  assert.equal(JSON.parse(lines[0]).route, '/api/(unknown)');
});
test('log line: one JSON line per /api request with exactly the ADR-008 fields; none for the SPA', async () => {
  const lines = [], orig = console.log;
  console.log = (s) => lines.push(s);
  try {
    await request(env, 'GET', `/api/clients/${crypto.randomUUID()}`);
    await request(env, 'GET', '/API/me', { raw: ORIGIN + '/API/me' });
    await request(env, 'GET', '/calendar');
  } finally { console.log = orig; }
  assert.equal(lines.length, 2, 'two API requests, one SPA page');
  const [a, b] = lines.map((l) => JSON.parse(l));
  assert.deepEqual(Object.keys(a).sort(), ['method', 'ms', 'queries', 'route', 'status', 'studio_id', 't']);
  assert.deepEqual({ route: a.route, method: a.method, status: a.status, studio_id: a.studio_id }, { route: '/api/clients/:id', method: 'GET', status: 401, studio_id: null });
  assert.equal(b.route, '(non-canonical)'); assert.equal(b.status, 404);
  assert.ok(!/\b\d{1,3}(\.\d{1,3}){3}\b|@/.test(lines.join('\n')), 'no IP shape, no email');
});

// ---- ADR-017: the security headers on every response the middleware returns
test('security headers: CSP, nosniff, Referrer-Policy on API 404, 401, 403, 503, the /ops 404 and a passed-through page', async () => {
  const { SECURITY_HEADERS } = await load('./_lib/headers.js');
  const fs = await import('node:fs');
  const file = fs.readFileSync(new URL('../public/_headers', import.meta.url), 'utf8');
  for (const [k, v] of Object.entries(SECURITY_HEADERS)) assert.ok(file.split(/\r?\n/).some((l) => l.trim() === `${k}: ${v}`), `public/_headers has the same ${k}`);
  // HSTS (13 Dec): exactly one year; never preload or includeSubDomains (the zone also serves hire.aqibchattha.com)
  assert.equal(SECURITY_HEADERS['Strict-Transport-Security'], 'max-age=31536000');
  assert.ok(!/preload|includeSubDomains/i.test(file), 'public/_headers: no preload, no includeSubDomains');
  const cases = [
    ['GET', '/api/nothing-here', {}, 404], ['GET', '/api/me', {}, 401], ['POST', '/api/clients', { origin: 'https://evil.test', body: {} }, 403],
    ['GET', '/api/health', {}, 503], ['GET', '/ops', { raw: ORIGIN + '/ops' }, 404], ['GET', '/API/me', { raw: ORIGIN + '/API/me' }, 404], ['GET', '/calendar', {}, 200],
  ];
  for (const [m, p, o, want] of cases) {
    const r = await request(env, m, p, o);
    assert.equal(r.status, want, `${m} ${p}`);
    for (const [k, v] of Object.entries(SECURITY_HEADERS)) assert.equal(r.headers.get(k), v, `${m} ${p}: ${k}`);
  }
});

// ---- 0014: the rate_hit rule, modelled over attempt times (seconds). STRICT (n + p <= limit, 0014): no 60 s window
// ever holds more than the limit accepted. CONTROL: 0010's estimate (n + p x (1 - f)) undercounts a burst at a minute's end.
//  - drafts (20): s4rate's series (one a second for 60 s) from every tenth of a second; from :52 0010 accepts 21 (as measured on rescue);
//  - logins (10): one a second never trips 0010 (the undercount stays < 1), so its control is 8 at :52–:59 + a burst of 10 at :30 → 14.
const strict = (n, p, f, lim) => n + p <= lim, estimate0010 = (n, p, f, lim) => n + p * (1 - f) <= lim;
const run = (rule, lim, times) => { const count = {}, ok = [];
  for (const t of times) { const m = Math.floor(t / 60), n = (count[m] = (count[m] || 0) + 1), p = count[m - 1] || 0;
    if (rule(n, p, (t % 60) / 60, lim)) ok.push(t); }
  return { accepted: ok.length, maxWindow: Math.max(0, ...ok.map((t) => ok.filter((u) => u > t - 60 && u <= t).length)) }; };
const perSecond = (start) => Array.from({ length: 60 }, (_, i) => start + i);
test('0014 strict rate_hit: never more than the limit in any 60 s window (drafts 20, logins 10); 0010 control exceeds', async () => {
  const fs = await import('node:fs');
  const sql = fs.readFileSync(new URL('../migrations/0014_rate_hit_strict.sql', import.meta.url), 'utf8');
  assert.match(sql, /_ret := n \+ p <= p_limit;/, '0014 states the strict rule');
  assert.doesNotMatch(sql.replace(/--.*$/gm, ''), /1 - f/, '0014 has no (1 - f) estimate');
  let worst0010 = 0;
  for (let s = 0; s < 60; s += 0.1) for (const lim of [20, 10]) {
    const st = run(strict, lim, perSecond(120 + s));
    assert.ok(st.maxWindow <= lim && st.accepted <= lim, `strict, limit ${lim}, one a second from :${s.toFixed(1)}: ${st.maxWindow} in 60 s`);
    if (lim === 20) worst0010 = Math.max(worst0010, run(estimate0010, 20, perSecond(120 + s)).maxWindow);
  }
  assert.ok(worst0010 > 20, `control: 0010 exceeds 20 drafts in 60 s for some start (worst ${worst0010})`);
  assert.equal(run(estimate0010, 20, perSecond(120 + 52)).accepted, 21, 'control: 0010 from :52 accepts 21 drafts (as on rescue)');
  assert.ok(run(strict, 20, perSecond(120 + 52)).maxWindow <= 20, 'strict from :52: at most 20 drafts in any 60 s');
  const burst = [...Array.from({ length: 8 }, (_, i) => 172 + i), ...Array(10).fill(210)];   // 8 at :52–:59, then 10 at :30
  assert.ok(run(strict, 10, burst).maxWindow <= 10, 'strict: logins after a burst of 8 stay <= 10 in any 60 s');
  assert.equal(run(estimate0010, 10, burst).maxWindow, 14, 'control: 0010 lets 14 logins into 60 s after a burst of 8 at a minute end');
  // the D5 seed in definerprobe: 8 in the previous minute → 12 more drafts, 2 more logins, whatever f is
  for (const [lim, more] of [[20, 12], [10, 2]]) for (const f of [0, 0.5, 0.99]) { let n = 0; while (strict(n + 1, 8, f, lim)) n++; assert.equal(n, more, `after 8, limit ${lim}, f ${f}: ${more} more`); }
});

// ---- soft 404: a FILE path the SPA fallback answered is a plain 404; page routes keep the SPA
test('soft 404: fileLike names files, never an app route', async () => {
  const { fileLike } = await load('./_lib/static.js');
  for (const p of ['/assets/index-OLD.js', '/assets/x.css', '/assets/', '/favicon.ico', '/favicon.svg', '/robots.txt', '/a/b/c.PNG', '/x.webmanifest'])
    assert.equal(fileLike(p), true, p);
  for (const p of ['/', '/calendar', '/bookings/new', '/bookings/3f2a1c4e-0b9d-4e7a-9c1f-2a3b4c5d6e7f', '/clients/x', '/settings', '/index.html', '/a.html', '/v1.2/x', '/assetsx/y'])
    assert.equal(fileLike(p), false, p);
});
test('soft 404: a missing file → plain 404 with the security headers; pages, real API answers and the API backstop are unchanged', async () => {
  const { SECURITY_HEADERS } = await load('./_lib/headers.js');
  for (const p of ['/assets/index-OLD.js', '/assets/index-OLD.css', '/favicon.ico', '/robots.txt']) {
    const r = await request(env, 'GET', p);
    assert.equal(r.status, 404, p);
    assert.match(r.headers.get('content-type') || '', /^text\/plain/, `${p}: not a page`);
    assert.equal(r.text, 'Not found', p);
    for (const [k, v] of Object.entries(SECURITY_HEADERS)) assert.equal(r.headers.get(k), v, `${p}: ${k}`);
    assert.equal(r.headers.get('X-Glowdesk-Build'), 'unit123', `${p}: build header`);
  }
  for (const p of ['/', '/calendar', '/bookings/new', '/clients/3f2a1c4e-0b9d-4e7a-9c1f-2a3b4c5d6e7f', '/index.html', '/no-such-page']) {
    const r = await request(env, 'GET', p);
    assert.equal(r.status, 200, `${p}: the SPA still draws it`);
    assert.match(r.headers.get('content-type') || '', /^text\/html/, p);
  }
  const api = await request(env, 'GET', '/api/nothing-here');
  assert.equal(api.status, 404); assert.deepEqual(api.json, { error: 'Not found' }, 'the API backstop stays JSON');
  const head = await request(env, 'HEAD', '/assets/index-OLD.js');
  assert.equal(head.status, 404, 'HEAD too');
});
test('favicon: index.html links /favicon.svg and public/favicon.svg is an SVG', async () => {
  const fs = await import('node:fs');
  const html = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  assert.ok(html.includes('<link rel="icon" type="image/svg+xml" href="/favicon.svg" />'), 'index.html links the icon');
  const svg = fs.readFileSync(new URL('../public/favicon.svg', import.meta.url), 'utf8');
  assert.match(svg, /^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg"/);
  assert.ok(!/<script|href=|xlink/i.test(svg), 'no script or external reference in the icon');
});
