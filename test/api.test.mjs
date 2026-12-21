// API tests (F6): every route of the route table through the real middleware (CSRF, route table, session, role) and the real handlers,
// against a real database: status, role and tenant per route. Tenant = studio A's session can't read or change studio B's rows
// (ids taken from B's own session). Runs in CI on the run's throwaway Neon branch (migrated + seeded + keyed by ci/run.mjs); writes
// stay there. Needs GD_TEST_DATABASE_URL (gd_app), SESSION_SECRET and PROBE_KEY (its hash is in app.probe_keys); without them every
// test is SKIPPED with the reason, and CI fails a run that skipped any (ci/run.mjs).
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { request } from './harness.mjs';

const DB = process.env.GD_TEST_DATABASE_URL, SECRET = process.env.SESSION_SECRET, KEY = process.env.PROBE_KEY;
const skip = !(DB && SECRET && KEY) && 'needs GD_TEST_DATABASE_URL, SESSION_SECRET and PROBE_KEY (CI sets them on the run branch)';
const env = { DATABASE_URL: DB, SESSION_SECRET: SECRET, RATE_SALT: crypto.randomBytes(16).toString('hex'), BUILD: 'apitest', AI_KEY: 'sk-demo-glowdesk-NOT-A-REAL-KEY',
  PROBE_KEY_SHA256: KEY ? crypto.createHash('sha256').update(KEY).digest('hex') : '' };
const PW = 'sample-only-2026';
const go = (m, p, o = {}) => request(env, m, p, o);
const t = (name, fn) => test(name, { skip }, fn);

const S = {};   // sessions: aO, aS, aD (Lumen owner/staff/desk), bO (Fern & Fade owner)
const B = {};   // studio B's ids, read with B's own session
const A = {};   // studio A's ids
async function login(email, { key = KEY, ip = '198.51.100.1' } = {}) {
  return go('POST', '/api/auth/login', { body: { email, password: PW }, headers: { ...(key ? { 'x-probe-key': key } : {}), 'cf-connecting-ip': ip } });
}

test.before(async () => {
  if (skip) return;
  for (const [k, e] of [['aO', 'owner@lumen.test'], ['aS', 'staff@lumen.test'], ['aD', 'desk@lumen.test'], ['bO', 'owner@fernandfade.test']]) {
    const r = await login(e);
    assert.equal(r.status, 200, `login ${e}`);
    S[k] = r.cookie;
  }
  const g = async (k, p) => (await go('GET', p, { cookie: S[k] })).json;
  for (const [who, store] of [['bO', B], ['aO', A]]) {
    store.staff = (await g(who, '/api/staff'))[0].id;
    store.service = (await g(who, '/api/services'))[0].id;
    store.client = (await g(who, '/api/clients'))[0].id;
    store.booking = (await g(who, '/api/bookings?from=2026-12-07&to=2026-12-13'))[0].id;
    store.invoice = (await g(who, '/api/invoices'))[0].id;
    store.shift = (await g(who, '/api/shifts'))[0].id;
  }
});

t('health: public, 200 with a database round trip and the build', async () => {
  const r = await go('GET', '/api/health');
  assert.equal(r.status, 200);
  assert.equal(r.json.ok, true);
  assert.equal(r.json.build, 'apitest');
  assert.equal(r.headers.get('x-glowdesk-build'), 'apitest');
});

t('login: a seed user needs the probe key; a wrong password or an unknown email is the same 401; success sets the session cookie', async () => {
  const noKey = await login('owner@lumen.test', { key: null, ip: '198.51.100.2' });
  assert.equal(noKey.status, 401, 'auth_lookup refuses seed users');
  const wrongKey = await login('owner@lumen.test', { key: 'not-the-key-' + 'x'.repeat(20), ip: '198.51.100.2' });
  assert.equal(wrongKey.status, 401);
  const wrongPw = await go('POST', '/api/auth/login', { body: { email: 'owner@lumen.test', password: 'nope' }, headers: { 'x-probe-key': KEY, 'cf-connecting-ip': '198.51.100.2' } });
  const unknown = await go('POST', '/api/auth/login', { body: { email: 'nobody@nowhere.test', password: PW }, headers: { 'cf-connecting-ip': '198.51.100.2' } });
  assert.equal(wrongPw.status, 401);
  assert.equal(unknown.status, 401);
  assert.equal(wrongPw.json.error, unknown.json.error, 'no account enumeration');
  const junk = await go('POST', '/api/auth/login', { body: { email: 42, password: ['x'] }, headers: { 'cf-connecting-ip': '198.51.100.2' } });
  assert.equal(junk.status, 401, 'non-string fields');
  const ok = await login('staff@lumen.test', { ip: '198.51.100.2' });
  assert.equal(ok.status, 200);
  assert.match(ok.cookie, /^gd_s=[0-9a-f]{64}\.[0-9a-f]{64}$/);
  assert.match(ok.headers.get('set-cookie'), /HttpOnly; Secure; SameSite=Lax; Path=\/; Max-Age=86400/);
  assert.equal(ok.json.user.role, 'staff');
  assert.ok(!('pw_hash' in ok.json.user) && !('pw_salt' in ok.json.user));
});

t('login: 10 a minute per caller, then 429 (a fresh caller hash for this test)', async () => {
  const ip = '198.51.100.' + (100 + Math.floor(Math.random() * 100));
  const codes = [];
  for (let i = 0; i < 11; i++) codes.push((await go('POST', '/api/auth/login', { body: { email: 'x@y.test', password: 'z' }, headers: { 'cf-connecting-ip': ip } })).status);
  assert.deepEqual(codes.slice(0, 10), Array(10).fill(401));
  assert.equal(codes[10], 429);
});

t('me: every role sees itself and its own studio', async () => {
  for (const [k, role] of [['aO', 'owner'], ['aS', 'staff'], ['aD', 'front_desk']]) {
    const r = await go('GET', '/api/me', { cookie: S[k] });
    assert.equal(r.status, 200);
    assert.equal(r.json.role, role);
    assert.equal(r.json.studio_name, 'Lumen');
  }
  assert.equal((await go('GET', '/api/me', { cookie: S.bO })).json.studio_name, 'Fern & Fade');
});

t('logout: revokes the session server-side (the same cookie is 401 after) and clears the cookie', async () => {
  const s = (await login('desk@lumen.test', { ip: '198.51.100.3' })).cookie;
  assert.equal((await go('GET', '/api/me', { cookie: s })).status, 200);
  const r = await go('POST', '/api/auth/logout', { cookie: s, body: {} });
  assert.equal(r.status, 200);
  assert.match(r.headers.get('set-cookie'), /gd_s=; .*Max-Age=0/);
  assert.equal((await go('GET', '/api/me', { cookie: s })).status, 401);
});

t('staff: all roles read; only the owner writes; B\'s staff member is invisible to A', async () => {
  for (const k of ['aO', 'aS', 'aD']) assert.equal((await go('GET', '/api/staff', { cookie: S[k] })).status, 200);
  assert.equal((await go('POST', '/api/staff', { cookie: S.aS, body: { name: 'X' } })).status, 403);
  assert.equal((await go('POST', '/api/staff', { cookie: S.aD, body: { name: 'X' } })).status, 403);
  const c = await go('POST', '/api/staff', { cookie: S.aO, body: { name: 'Test Stylist' } });
  assert.equal(c.status, 201);
  assert.equal(c.json.title, 'Stylist');
  const p = await go('PATCH', `/api/staff/${c.json.id}`, { cookie: S.aO, body: { title: 'Senior' } });
  assert.equal(p.status, 200);
  assert.equal(p.json.title, 'Senior');
  assert.equal(p.json.name, 'Test Stylist', 'coalesce keeps the rest');
  assert.equal((await go('PATCH', `/api/staff/${B.staff}`, { cookie: S.aO, body: { name: 'pwned' } })).status, 404);
  assert.equal((await go('DELETE', `/api/staff/${B.staff}`, { cookie: S.aO })).status, 404);
  assert.equal((await go('DELETE', `/api/staff/${A.staff}`, { cookie: S.aO })).status, 409, 'a staff member with bookings');
  assert.equal((await go('DELETE', `/api/staff/${c.json.id}`, { cookie: S.aO })).status, 200);
  assert.equal((await go('DELETE', `/api/staff/${c.json.id}`, { cookie: S.aO })).status, 404, 'already gone');
  assert.ok(!(await go('GET', '/api/staff', { cookie: S.aO })).json.some((x) => x.id === B.staff));
});

t('shifts: read by all; created and deleted by the owner; B\'s staff and shifts are off limits', async () => {
  assert.equal((await go('GET', '/api/shifts', { cookie: S.aD })).status, 200);
  assert.equal((await go('POST', '/api/shifts', { cookie: S.aS, body: {} })).status, 403);
  const c = await go('POST', '/api/shifts', { cookie: S.aO, body: { staffId: A.staff, weekday: 2, starts: '09:00', ends: '13:00' } });
  assert.equal(c.status, 201);
  assert.equal((await go('POST', '/api/shifts', { cookie: S.aO, body: { staffId: B.staff, weekday: 2, starts: '09:00', ends: '13:00' } })).status, 400, 'B\'s staff id fails the composite FK');
  assert.equal((await go('POST', '/api/shifts', { cookie: S.aO, body: { staffId: A.staff, weekday: 9, starts: 'x', ends: 'y' } })).status, 400, 'bad input');
  assert.equal((await go('DELETE', `/api/shifts/${B.shift}`, { cookie: S.aO })).status, 404);
  assert.equal((await go('DELETE', `/api/shifts/${c.json.id}`, { cookie: S.aO })).status, 200);
});

t('services: read by all; the owner creates and edits; B\'s service is invisible', async () => {
  assert.equal((await go('GET', '/api/services', { cookie: S.aS })).status, 200);
  assert.equal((await go('POST', '/api/services', { cookie: S.aD, body: { name: 'X' } })).status, 403);
  const c = await go('POST', '/api/services', { cookie: S.aO, body: { name: 'Test Trim' } });
  assert.equal(c.status, 201);
  assert.equal(c.json.minutes, 30);
  const p = await go('PATCH', `/api/services/${c.json.id}`, { cookie: S.aO, body: { priceCents: 2500 } });
  assert.equal(p.status, 200);
  assert.equal(p.json.price_cents, 2500);
  assert.equal((await go('PATCH', `/api/services/${B.service}`, { cookie: S.aO, body: { priceCents: 1 } })).status, 404);
  assert.equal((await go('PATCH', `/api/services/${c.json.id}`, { cookie: S.aS, body: { priceCents: 1 } })).status, 403);
});

t('clients: paged 50 with a cursor; prefix search; notes hidden from the front desk; B\'s clients invisible; bad and foreign cursors 400', async () => {
  const p1 = await go('GET', '/api/clients', { cookie: S.aO });
  assert.equal(p1.status, 200);
  assert.equal(p1.json.length, 50);
  const next = p1.headers.get('x-next-cursor');
  assert.equal(next, p1.json[49].id);
  const p2 = await go('GET', `/api/clients?after=${next}`, { cookie: S.aO });
  assert.equal(p2.status, 200);
  assert.ok(p2.json.length > 0);
  assert.ok(!p2.json.some((c) => p1.json.some((x) => x.id === c.id)), 'no overlap');
  const first = p1.json[0];
  const s = await go('GET', `/api/clients?q=${encodeURIComponent(first.name.slice(0, 4).toLowerCase())}`, { cookie: S.aO });
  assert.ok(s.json.some((c) => c.id === first.id), 'case-insensitive prefix');
  const pre = first.name.slice(0, 4).toLowerCase();   // the start of ANY word of the name, or of the email
  assert.ok(s.json.every((c) => c.name.toLowerCase().split(' ').some((w) => w.startsWith(pre)) || c.email.toLowerCase().startsWith(pre)));
  const two = p1.json.find((c) => /^\S+ \S{4,}/.test(c.name));
  const sur = await go('GET', `/api/clients?q=${encodeURIComponent(two.name.split(' ')[1].slice(0, 4))}`, { cookie: S.aO });
  assert.ok(sur.json.some((c) => c.id === two.id), 'a surname prefix finds its client');
  assert.equal((await go('GET', '/api/clients?q=%25', { cookie: S.aO })).json.length, 0, 'a literal %');
  assert.ok((await go('GET', '/api/clients', { cookie: S.aD })).json.every((c) => c.notes === ''), 'front desk: no notes');
  assert.ok((await go('GET', '/api/clients', { cookie: S.aS })).json.some((c) => c.notes !== ''), 'staff: notes');
  assert.equal((await go('GET', '/api/clients?after=nope', { cookie: S.aO })).status, 400);
  const foreign = await go('GET', `/api/clients?after=${B.client}`, { cookie: S.aO });
  assert.equal(foreign.status, 400);
  assert.ok(!Array.isArray(foreign.json));
  assert.ok(!p1.json.some((c) => c.id === B.client));
});

t('clients: create (any role), profile with bookings, notes rule, edit; B\'s client is 404 to A', async () => {
  const c = await go('POST', '/api/clients', { cookie: S.aD, body: { name: 'Zed Test', notes: 'allergic to tests' } });
  assert.equal(c.status, 201);
  const own = await go('GET', `/api/clients/${A.client}`, { cookie: S.aO });
  assert.equal(own.status, 200);
  assert.ok(Array.isArray(own.json.bookings));
  assert.equal((await go('GET', `/api/clients/${c.json.id}`, { cookie: S.aD })).json.notes, '', 'front desk: no notes on the profile');
  assert.equal((await go('GET', `/api/clients/${c.json.id}`, { cookie: S.aS })).json.notes, 'allergic to tests');
  assert.equal((await go('GET', `/api/clients/${B.client}`, { cookie: S.aO })).status, 404);
  assert.equal((await go('GET', '/api/clients/not-a-uuid', { cookie: S.aO })).status, 404);
  const e = await go('PATCH', `/api/clients/${c.json.id}`, { cookie: S.aS, body: { phone: '+1 555-0199' } });
  assert.equal(e.status, 200);
  assert.equal(e.json.name, 'Zed Test');
  assert.equal((await go('PATCH', `/api/clients/${B.client}`, { cookie: S.aO, body: { name: 'pwned' } })).status, 404);
});

t('bookings: the week in one range; range and date checks; create with its reminder; B\'s ids refused; moves and status changes', async () => {
  const w = await go('GET', '/api/bookings?from=2026-12-07&to=2026-12-13', { cookie: S.aS, headers: { 'x-probe-key': KEY } });
  assert.equal(w.status, 200);
  assert.ok(w.json.length > 0);
  assert.ok(Number(w.headers.get('x-query-count')) <= 5, `queries ${w.headers.get('x-query-count')}`);
  assert.ok(w.json.every((b) => b.client && b.service && b.staff), 'joined');
  const f = await go('GET', `/api/bookings?from=2026-12-07&to=2026-12-13&staff=${w.json[0].staff_id}`, { cookie: S.aS });
  assert.ok(f.json.length > 0 && f.json.every((b) => b.staff_id === w.json[0].staff_id));
  for (const q of ['from=2026-01-01&to=2026-03-15', 'from=2026-12-13&to=2026-12-07', 'from=x&to=y', 'from=2026-02-30&to=2026-03-01'])
    assert.equal((await go('GET', `/api/bookings?${q}`, { cookie: S.aO })).status, 400, q);
  assert.equal((await go('GET', '/api/bookings', { cookie: S.aO })).status, 200, 'default: today');
  const c = await go('POST', '/api/bookings', { cookie: S.aD, body: { clientId: A.client, staffId: A.staff, serviceId: A.service, startsAt: '2027-01-05T10:00:00Z' } });
  assert.equal(c.status, 201);
  for (const bad of [{ clientId: B.client }, { staffId: B.staff }, { serviceId: B.service }]) {
    const r = await go('POST', '/api/bookings', { cookie: S.aO, body: { clientId: A.client, staffId: A.staff, serviceId: A.service, startsAt: '2027-01-05T11:00:00Z', ...bad } });
    assert.equal(r.status, 400, JSON.stringify(Object.keys(bad)));
  }
  const m = await go('PATCH', `/api/bookings/${c.json.id}`, { cookie: S.aS, body: { startsAt: '2027-01-06T10:00:00Z' } });
  assert.equal(m.status, 200);
  assert.equal(new Date(m.json.starts_at).toISOString(), '2027-01-06T10:00:00.000Z');
  assert.equal((await go('PATCH', `/api/bookings/${c.json.id}`, { cookie: S.aS, body: { status: 'no-show' } })).json.status, 'no-show');
  assert.equal((await go('PATCH', `/api/bookings/${c.json.id}`, { cookie: S.aS, body: { status: 'eaten' } })).status, 400, 'the status check');
  assert.equal((await go('PATCH', `/api/bookings/${B.booking}`, { cookie: S.aO, body: { status: 'cancelled' } })).status, 404);
  assert.ok(!w.json.some((b) => b.id === B.booking));
});

t('invoices: owner and front desk only; paged; create from a booking; detail with lines; B\'s are 404', async () => {
  assert.equal((await go('GET', '/api/invoices', { cookie: S.aS })).status, 403);
  const l = await go('GET', '/api/invoices', { cookie: S.aD });
  assert.equal(l.status, 200);
  assert.equal(l.json.length, 50);
  const p2 = await go('GET', `/api/invoices?after=${l.headers.get('x-next-cursor')}`, { cookie: S.aD });
  assert.equal(p2.status, 200);
  assert.ok(new Date(p2.json[0].issued_at) <= new Date(l.json[49].issued_at));
  assert.equal((await go('GET', `/api/invoices?after=${B.invoice}`, { cookie: S.aO })).status, 400);
  const c = await go('POST', '/api/invoices', { cookie: S.aO, body: { bookingId: A.booking } });
  assert.equal(c.status, 201);
  assert.ok(c.json.number > 1000);
  const d = await go('GET', `/api/invoices/${c.json.id}`, { cookie: S.aD });
  assert.equal(d.status, 200);
  assert.equal(d.json.lines.length, 1);
  assert.equal(d.json.lines[0].unit_cents, c.json.total_cents);
  assert.equal((await go('POST', '/api/invoices', { cookie: S.aO, body: { bookingId: B.booking } })).status, 404);
  assert.equal((await go('POST', '/api/invoices', { cookie: S.aS, body: { bookingId: A.booking } })).status, 403);
  assert.equal((await go('GET', `/api/invoices/${B.invoice}`, { cookie: S.aO })).status, 404);
  assert.equal((await go('GET', `/api/invoices/${A.invoice}`, { cookie: S.aS })).status, 403);
});

t('reminders: owner and front desk; staff 403', async () => {
  assert.equal((await go('GET', '/api/reminders', { cookie: S.aO })).status, 200);
  assert.equal((await go('GET', '/api/reminders', { cookie: S.aD })).status, 200);
  assert.equal((await go('GET', '/api/reminders', { cookie: S.aS })).status, 403);
  // tenant, with a B marker: B's own reminders (read with B's session) are non-empty and none is in A's list
  const a = (await go('GET', '/api/reminders', { cookie: S.aO })).json, b = (await go('GET', '/api/reminders', { cookie: S.bO })).json;
  assert.ok(a.length > 0 && b.length > 0, 'both studios have reminders (else the check would be empty)');
  const bIds = new Set(b.map((r) => r.id));
  assert.ok(!a.some((r) => bIds.has(r.id)), "none of B's reminders in A's list");
});

t('reports: the owner\'s three reports, one row per staff member, in at most 5 queries; unknown kind 404; others 403', async () => {
  const staff = (await go('GET', '/api/staff', { cookie: S.aO })).json.length;
  for (const k of ['revenue', 'utilisation', 'no-shows']) {
    const r = await go('GET', `/api/reports/${k}`, { cookie: S.aO, headers: { 'x-probe-key': KEY } });
    assert.equal(r.status, 200, k);
    assert.equal(r.json.kind, k);
    assert.equal(r.json.rows.length, staff, 'zero-booking staff included');
    assert.ok(Number(r.headers.get('x-query-count')) <= 5);
  }
  assert.equal((await go('GET', '/api/reports/salaries', { cookie: S.aO })).status, 404);
  assert.equal((await go('GET', '/api/reports/revenue', { cookie: S.aS })).status, 403);
  assert.equal((await go('GET', '/api/reports/revenue', { cookie: S.aD })).status, 403);
  // tenant: A's report rows are exactly A's staff (names as a multiset); B's staff (read with B's session) add no row
  const names = (k) => go('GET', '/api/staff', { cookie: S[k] }).then((r) => r.json.map((x) => x.name).sort());
  const [aNames, bNames] = [await names('aO'), await names('bO')];
  assert.ok(bNames.some((n) => !aNames.includes(n)), 'B has a staff name A lacks (a usable marker)');
  for (const k of ['revenue', 'utilisation', 'no-shows']) {
    const rows = (await go('GET', `/api/reports/${k}`, { cookie: S.aO })).json.rows;
    assert.deepEqual(rows.map((r) => r.staff).sort(), aNames, `${k}: exactly A's staff`);
  }
});

t('audit: the owner reads the trail (it holds this run\'s actions, by the session\'s user); others 403', async () => {
  const r = await go('GET', '/api/audit', { cookie: S.aO });
  assert.equal(r.status, 200);
  assert.ok(r.json.some((a) => a.action === 'client.create' && a.who === 'desk@lumen.test'));
  assert.equal((await go('GET', '/api/audit', { cookie: S.aS })).status, 403);
  // tenant, with a B marker: B writes one audited action now; B's trail shows it, A's never shows B's user or ids
  const mark = await go('POST', '/api/clients', { cookie: S.bO, body: { name: `B audit marker ${crypto.randomBytes(3).toString('hex')}` } });
  assert.equal(mark.status, 201, 'B creates a client');
  const bTrail = (await go('GET', '/api/audit', { cookie: S.bO })).json;
  assert.ok(bTrail.some((x) => x.action === 'client.create' && x.who === 'owner@fernandfade.test'), "B's trail has B's marker");
  const aTrail = (await go('GET', '/api/audit', { cookie: S.aO })).json, bIds = new Set(bTrail.map((x) => x.id));
  assert.ok(!aTrail.some((x) => x.who === 'owner@fernandfade.test' || bIds.has(x.id)), "none of B's audit rows in A's trail");
});

t('draft-reply: any role, own client only (B\'s is 404), with the demo key', async () => {
  const r = await go('POST', '/api/draft-reply', { cookie: S.aS, body: { clientId: A.client } });
  assert.equal(r.status, 200);
  assert.match(r.json.reply, /^Hi /);
  assert.equal((await go('POST', '/api/draft-reply', { cookie: S.aS, body: { clientId: B.client } })).status, 404);
  assert.equal((await go('POST', '/api/draft-reply', { cookie: S.aS, body: {} })).status, 404);
});

t('demo/start: a sandbox studio with a generated login, signed in as its owner, isolated from the seeds', async () => {
  const r = await go('POST', '/api/demo/start', { body: {}, headers: { 'cf-connecting-ip': '198.51.100.250' } });
  assert.equal(r.status, 201);
  assert.match(r.json.password, /^[0-9a-f]{24}$/);
  assert.ok(r.cookie);
  const me = await go('GET', '/api/me', { cookie: r.cookie });
  assert.equal(me.status, 200);
  assert.equal(me.json.studio_id, r.json.studioId);
  assert.equal(me.json.role, 'owner');
  assert.equal((await go('GET', `/api/clients/${A.client}`, { cookie: r.cookie })).status, 404, 'a seed client from the sandbox');
  const again = await go('POST', '/api/auth/login', { body: { email: r.json.login, password: r.json.password }, headers: { 'cf-connecting-ip': '198.51.100.251' } });
  assert.equal(again.status, 200, 'the generated login works (no probe key: a sandbox user)');
});

// the drill's 500 writes ONE error event as gd_app, with the error's name only. gd_app cannot read events, so
// ci/probes/opsprobe.mjs checks the row as gd_ops after this step. A signed-in drill writes its studio; this one is anonymous.
t('drill on a loopback host: 500 with no detail; the event write happens in the request (no stray error)', async () => {
  const on = { ...env, DRILL_ENABLED: '1' }, base = 'http://127.0.0.1:8788';
  const r = await request(on, 'POST', '/api/ops/drill', { raw: base + '/api/ops/drill', origin: base, body: {} });
  assert.equal(r.status, 500); assert.deepEqual(r.json, { error: 'Something went wrong' });
  assert.equal((await go('POST', '/api/ops/drill', { body: {} })).status, 404, 'the same switch on the test host → 404');
});
