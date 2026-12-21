// s4auth.mjs: P-AUTH, the cookie checks (attributes, rotation, CSRF) and P-ROLE on the rescue build (devserve --rescue --probe).
// The before build's authprobe.mjs is left as it is. Session ageing goes through devserve over IPC (s4lib age()): devserve
// runs one fixed UPDATE as gd_owner on the seed user's fresh sessions and logs it; this child never holds a DB credential.
//   P-ROLE first (seed tenant A, its 3 roles): every cell of the route table (the API's role table): the allowed roles get 2xx with a VALID
//      request (so it is the role check, not validation, that decides), the others 403. The rows it creates are named "p-role …";
//      the staff member and shift it creates are deleted again; clients, services, bookings and invoices stay (seed tenant, rescue).
//   P-AUTH: every non-public route x {no cookie, forged HMAC, expired, idle-expired, revoked} → 401. signup and the planted admin
//      route → 404. Seed login: no probe key → 401, a wrong one → 401, the right one → 200.
//   cookie: cookie attributes; rotation (rotated_at moved back 61 min) → the next request gets a new id, the old id → 401, the new 200;
//      a mutating request with no Origin, a foreign Origin, or a non-JSON type → 403.
import { age, call, cookieOf, finish, login, recorder, SEEDS } from './s4lib.mjs';

const { rows, check } = recorder();
const [A, B] = SEEDS;
const day = (d) => new Date(Date.now() + d * 864e5).toISOString().slice(0, 10);
const X = '00000000-0000-4000-8000-000000000000';                        // a well-formed id that exists nowhere
const is2xx = (s) => s >= 200 && s < 300;

// ---------------- P-ROLE: every cell, tenant A
const R = { owner: (await login(`owner@${A}.test`)).cookie, staff: (await login(`staff@${A}.test`)).cookie, front_desk: (await login(`desk@${A}.test`)).cookie };
if (!check('P-ROLE setup: A\'s three roles log in', Object.values(R).every(Boolean))) finish('s4auth', rows);
const O = ['owner'], OF = ['owner', 'front_desk'], ALL = ['owner', 'staff', 'front_desk'];
const ctx = {};
const seedStaff = (await call('/api/staff', { cookie: R.owner })).json?.[0]?.id;
const seedService = (await call('/api/services', { cookie: R.owner })).json?.[0]?.id;
const seedClient = (await call('/api/clients', { cookie: R.owner })).json?.[0]?.id;
const seedInvoice = (await call('/api/invoices', { cookie: R.owner })).json?.[0]?.id;
// [label, who, method, path(role), body(role), after(role, response)]
const CELLS = [
  ['GET /api/me', ALL, 'GET', () => '/api/me'],
  ['GET /api/staff', ALL, 'GET', () => '/api/staff'],
  ['POST /api/staff', O, 'POST', () => '/api/staff', () => ({ name: 'p-role staff' }), (r, res) => { if (r === 'owner') ctx.staff = res.json?.id; }],
  ['PATCH /api/staff/:id', O, 'PATCH', () => `/api/staff/${ctx.staff}`, () => ({ title: 'p-role' })],
  ['GET /api/shifts', ALL, 'GET', () => '/api/shifts'],
  ['POST /api/shifts', O, 'POST', () => '/api/shifts', () => ({ staffId: ctx.staff, weekday: 2, starts: '09:00', ends: '10:00' }), (r, res) => { if (r === 'owner') ctx.shift = res.json?.id; }],
  ['DELETE /api/shifts/:id', O, 'DELETE', () => `/api/shifts/${ctx.shift}`],
  ['GET /api/services', ALL, 'GET', () => '/api/services'],
  ['POST /api/services', O, 'POST', () => '/api/services', () => ({ name: 'p-role service', minutes: 30, priceCents: 1000 }), (r, res) => { if (r === 'owner') ctx.service = res.json?.id; }],
  ['PATCH /api/services/:id', O, 'PATCH', () => `/api/services/${ctx.service}`, () => ({ priceCents: 1100 })],
  ['GET /api/clients', ALL, 'GET', () => '/api/clients'],
  ['GET /api/clients/:id', ALL, 'GET', () => `/api/clients/${seedClient}`],
  ['POST /api/clients', ALL, 'POST', () => '/api/clients', (r) => ({ name: `p-role client ${r}` }), (r, res) => { ctx[`client_${r}`] = res.json?.id; }],
  ['PATCH /api/clients/:id', ALL, 'PATCH', (r) => `/api/clients/${ctx[`client_${r}`] || seedClient}`, () => ({ phone: '+1 555-0199' })],
  ['GET /api/bookings', ALL, 'GET', () => `/api/bookings?from=${day(0)}&to=${day(1)}`],
  ['POST /api/bookings', ALL, 'POST', () => '/api/bookings', (r) => ({ clientId: ctx[`client_${r}`] || seedClient, staffId: seedStaff, serviceId: seedService, startsAt: `${day(30 + ALL.indexOf(r))}T10:00:00Z` }), (r, res) => { ctx[`booking_${r}`] = res.json?.id; }],
  ['GET /api/invoices', OF, 'GET', () => '/api/invoices'],
  ['GET /api/invoices/:id', OF, 'GET', () => `/api/invoices/${seedInvoice}`],
  ['POST /api/invoices', OF, 'POST', () => '/api/invoices', (r) => ({ bookingId: ctx[`booking_${r}`] || X })],
  ['PATCH /api/bookings/:id', ALL, 'PATCH', (r) => `/api/bookings/${ctx[`booking_${r}`] || X}`, () => ({ status: 'cancelled' })],
  ['GET /api/reminders', OF, 'GET', () => '/api/reminders'],
  ['GET /api/reports/revenue', O, 'GET', () => '/api/reports/revenue'],
  ['GET /api/reports/utilisation', O, 'GET', () => '/api/reports/utilisation'],
  ['GET /api/reports/no-shows', O, 'GET', () => '/api/reports/no-shows'],
  ['GET /api/audit', O, 'GET', () => '/api/audit'],
  ['POST /api/draft-reply', ALL, 'POST', () => '/api/draft-reply', () => ({ clientId: seedClient })],
  ['DELETE /api/staff/:id', O, 'DELETE', () => `/api/staff/${ctx.staff}`],
  ['POST /api/auth/logout', ALL, 'POST', () => '/api/auth/logout', () => ({})],
];
const mism = [];
for (const [label, who, method, p, body, after] of CELLS) {
  // the denied roles first (403 must come before any validation), then the allowed ones
  for (const role of [...ALL.filter((r) => !who.includes(r)), ...ALL.filter((r) => who.includes(r))]) {
    const res = await call(p(role), { method, cookie: R[role], body: method === 'GET' ? undefined : (body ? body(role) : {}) });
    const ok = who.includes(role) ? is2xx(res.status) : res.status === 403;
    if (!ok) mism.push(`${label} as ${role}: ${res.status}`);
    if (after && who.includes(role)) after(role, res);
  }
}
check(`P-ROLE: ${CELLS.length} routes x 3 roles = ${CELLS.length * 3} cells, allowed 2xx (valid requests), others 403: 0 mismatches`, mism.length === 0, mism.join('; ') || 'ok');

// ---------------- P-AUTH: no cookie, forged, expired, idle, revoked → 401 on every non-public route
const NONPUBLIC = [
  ['GET', '/api/me'], ['GET', '/api/staff'], ['GET', '/api/shifts'], ['GET', '/api/services'], ['GET', '/api/clients'], ['GET', `/api/clients/${X}`],
  ['GET', '/api/bookings'], ['GET', '/api/invoices'], ['GET', `/api/invoices/${X}`], ['GET', '/api/reminders'], ['GET', '/api/reports/revenue'], ['GET', '/api/audit'],
  ['POST', '/api/auth/logout'], ['POST', '/api/staff'], ['PATCH', `/api/staff/${X}`], ['DELETE', `/api/staff/${X}`], ['POST', '/api/shifts'], ['DELETE', `/api/shifts/${X}`],
  ['POST', '/api/services'], ['PATCH', `/api/services/${X}`], ['POST', '/api/clients'], ['PATCH', `/api/clients/${X}`], ['POST', '/api/bookings'], ['PATCH', `/api/bookings/${X}`],
  ['POST', '/api/invoices'], ['POST', '/api/draft-reply'],
];
const sweep = async (label, cookie) => {
  const bad = [];
  for (const [method, p] of NONPUBLIC) { const r = await call(p, { method, cookie, body: method === 'GET' ? undefined : {} }); if (r.status !== 401) bad.push(`${method} ${p.replace(X, ':id')} ${r.status}`); }
  check(`P-AUTH ${label}: ${NONPUBLIC.length} non-public routes → 401`, bad.length === 0, bad.join('; ') || 'ok');
};
const live = async (cookie) => (await call('/api/me', { cookie })).status === 200;
await sweep('no cookie', undefined);
const fresh = await login(`owner@${B}.test`);
await sweep('forged HMAC', fresh.cookie.replace(/\.[0-9a-f]{64}$/, '.' + '0'.repeat(64)));
await sweep('a well-formed cookie for no session', `gd_s=${'ab'.repeat(32)}.${'cd'.repeat(32)}`);
const ex = await login(`staff@${A}.test`); const exLive = await live(ex.cookie);
const exN = await age('expire', `staff@${A}.test`);
check('P-AUTH expired: the session worked before expires_at was moved (and the move hit it)', exLive && exN >= 1, `${exLive}, ${exN} row(s)`);
await sweep('expired (expires_at moved past, gd_owner)', ex.cookie);
const id = await login(`desk@${B}.test`); const idLive = await live(id.cookie);
const idN = await age('idle', `desk@${B}.test`);
check('P-AUTH idle: the session worked before last_seen_at was moved 8 h 1 min back', idLive && idN >= 1, `${idLive}, ${idN} row(s)`);
await sweep('idle-expired (last_seen_at moved, gd_owner)', id.cookie);
const rv = await login(`owner@${A}.test`); const rvLive = await live(rv.cookie);
const lo = await call('/api/auth/logout', { method: 'POST', cookie: rv.cookie, body: {} });
check('P-AUTH revoked: the session worked, then logout 200 cleared the cookie', rvLive && lo.status === 200 && /max-age=0/i.test(lo.setCookie));
await sweep('revoked (after logout)', rv.cookie);
check('P-AUTH POST /api/auth/signup → 404 (removed)', (await call('/api/auth/signup', { method: 'POST', body: { email: 'x@y.test', password: 'xxxxxxxxxx' } })).status === 404);
const adm = await fetch(`${process.env.GD_BASE}/api/admin/studios`, { headers: { 'x-admin-token': 'planted-admin-token-placeholder' } });
check('P-AUTH the planted admin route with an admin-token header → 404 (removed; no token is accepted)', adm.status === 404, adm.status);
check('P-AUTH seed login without the probe key → 401', (await login(`owner@${A}.test`, null)).status === 401);
check('P-AUTH seed login with a wrong probe key → 401', (await login(`owner@${A}.test`, 'f'.repeat(64))).status === 401);
const good = await login(`staff@${B}.test`);
check('P-AUTH seed login with the probe key → 200', good.status === 200 && !!good.cookie, good.status);

// ---------------- cookie, rotation, CSRF
const sc = good.setCookie, attrs = sc.split(';').map((s) => s.trim().split('=')[0].toLowerCase());
check('cookie: Set-Cookie: HttpOnly, Secure, SameSite=Lax, Path=/, no Domain', /httponly/i.test(sc) && /;\s*secure/i.test(sc) && /samesite=lax/i.test(sc) && /path=\//i.test(sc) && !attrs.includes('domain'), attrs.slice(1).join(','));
const rotN = await age('rotate', `staff@${B}.test`);
const rot = await call('/api/me', { cookie: good.cookie }), newCk = cookieOf(rot.setCookie);
check('cookie: rotation: rotated_at moved back 61 min → the next request 200 with a NEW cookie id', rotN >= 1 && rot.status === 200 && !!newCk && newCk.split('.')[0] !== good.cookie.split('.')[0], `${rotN} row(s), ${rot.status}, new id ${!!newCk}`);
check('cookie: rotation: the old id → 401', (await call('/api/me', { cookie: good.cookie })).status === 401);
check('cookie: rotation: the new id → 200', newCk ? (await call('/api/me', { cookie: newCk })).status === 200 : false);
const csrf = [
  ['no Origin', { origin: null }], ['a foreign Origin', { origin: 'https://evil.test' }], ['Origin "null"', { origin: 'null' }],
  ['text/plain', { type: 'text/plain' }], ['form-urlencoded', { type: 'application/x-www-form-urlencoded' }], ['no content type', { type: null }],
];
const cbad = [];
for (const [label, o] of csrf) for (const [method, p] of [['POST', '/api/clients'], ['PATCH', `/api/clients/${X}`], ['POST', '/api/auth/logout']]) {
  const r = await call(p, { method, cookie: newCk, body: { name: 'csrf' }, ...o }); if (r.status !== 403) cbad.push(`${label} ${method} ${p.replace(X, ':id')} ${r.status}`);
}
check(`cookie: CSRF: ${csrf.length} bad origins/types x 3 mutating routes → 403`, cbad.length === 0, cbad.join('; ') || 'ok');
check('cookie: the session survived the CSRF attempts (logout was refused)', (await call('/api/me', { cookie: newCk })).status === 200);
await call('/api/auth/logout', { method: 'POST', cookie: newCk, body: {} });

finish('s4auth', rows, { tenantForRoles: A, cells: CELLS.length * 3, nonPublicRoutes: NONPUBLIC.length });
