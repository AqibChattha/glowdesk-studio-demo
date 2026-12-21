// s4iso.mjs: P-RLS-API on the rescue build (devserve --rescue --probe). The before build's isoprobe.mjs is left as it
// is (it measured the "before").
//   GETs: every GET of the route table x the 2 seed tenants x the 3 roles. A response is FOREIGN if it holds any uuid of the other seed
//   tenant (every uuid the other tenant's owner can read: its studio, users, staff, shifts, services, clients, bookings in the
//   window, invoices, reminders, audit rows) or an `@<other slug>.test` login. Pass: 0 foreign everywhere; every allowed GET 200
//   and NON-EMPTY where the tenant has rows (a fail-closed empty list is a FAIL); a role not allowed → 403.
//   :id GETs: own id → 200, the other tenant's id → 404.
//   Writes (as A's owner, with B's ids): every PATCH/DELETE on a B row → 404; POST bookings/shifts/invoices/draft-reply naming B's
//   rows → 4xx; B's rows are byte-identical before and after (read as B's owner).
//   tenant source (in CI every run): the tenant comes only from the session. As A's owner, B's studio id in the QUERY
//   (studioId= and studio_id= on 4 list GETs) → 200, A's rows only (0 of B's uuids, non-empty, B's studio id absent); and in the
//   BODY of a PATCH of A's own client (with that client's current notes, so nothing changes) → 200, the row stays A's.
// No data is changed when it passes; a FAIL in the write part could change seed rows of B (rescue only; reseed with mkrescue).
import { call, finish, login, recorder, SEEDS } from './s4lib.mjs';

const { rows, check } = recorder();
const ROLES = [['owner', 'owner'], ['staff', 'staff'], ['desk', 'front_desk']];
const day = (d) => new Date(Date.now() + d * 864e5).toISOString().slice(0, 10);
const WIN = `from=${day(-3)}&to=${day(3)}`;                               // GET /api/bookings: a 7-day window (the before build had an N+1 here; F5)
const GETS = [                                                             // [path, who may, must be non-empty]
  ['/api/me', 'osd', true], ['/api/staff', 'osd', true], ['/api/shifts', 'osd', true], ['/api/services', 'osd', true],
  ['/api/clients', 'osd', true], [`/api/bookings?${WIN}`, 'osd', true], ['/api/invoices', 'od', true], ['/api/reminders', 'od', false],
  ['/api/reports/revenue', 'o', true], ['/api/reports/utilisation', 'o', true], ['/api/reports/no-shows', 'o', true], ['/api/audit', 'o', true],
];
const letter = { owner: 'o', staff: 's', front_desk: 'd' };
const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g;
const uuids = (x) => new Set(JSON.stringify(x ?? null).match(UUID) || []);

// sessions: 3 roles x 2 tenants
const S = {};
for (const slug of SEEDS) for (const [pre, role] of ROLES) {
  const r = await login(`${pre}@${slug}.test`);
  S[`${slug}:${role}`] = r.cookie;
  if (!r.cookie) check(`login ${pre}@${slug}.test`, false, r.status);
}
if (Object.values(S).some((c) => !c)) finish('s4iso', rows);

// each tenant's own uuids and :id samples, read by its owner
const OWN = {}, SAMPLE = {};
for (const slug of SEEDS) {
  const ck = S[`${slug}:owner`], set = new Set(), sample = {};
  for (const [p] of GETS) { const r = await call(p, { cookie: ck }); for (const u of uuids(r.json)) set.add(u); }
  for (const k of ['staff', 'services', 'clients', 'invoices', 'shifts']) { const r = await call(`/api/${k}`, { cookie: ck }); sample[k] = r.json?.[0]?.id; }
  sample.bookings = (await call(`/api/bookings?${WIN}`, { cookie: ck })).json?.[0];
  for (const k of ['clients', 'invoices']) { const r = await call(`/api/${k}/${sample[k]}`, { cookie: ck }); for (const u of uuids(r.json)) set.add(u); }
  OWN[slug] = set; SAMPLE[slug] = sample;
}
check('both tenants have their own rows to compare (uuids, :id samples)', SEEDS.every((s) => OWN[s].size > 50 && SAMPLE[s].clients && SAMPLE[s].bookings?.id && SAMPLE[s].shifts), SEEDS.map((s) => OWN[s].size).join(' / '));
const shared = [...OWN[SEEDS[0]]].filter((u) => OWN[SEEDS[1]].has(u));
check('the two tenants share no uuid (so any hit is foreign)', shared.length === 0, shared.length);

// the GET sweep
let foreignTotal = 0;
for (const slug of SEEDS) {
  const other = SEEDS.find((s) => s !== slug), theirs = OWN[other];
  for (const [, role] of ROLES) {
    const ck = S[`${slug}:${role}`], bad = [];
    for (const [p, who, nonEmpty] of GETS) {
      const r = await call(p, { cookie: ck }), may = who.includes(letter[role]);
      const foreign = [...uuids(r.json)].filter((u) => theirs.has(u)).length + (JSON.stringify(r.json ?? '').includes(`@${other}.test`) ? 1 : 0);
      foreignTotal += foreign;
      const empty = Array.isArray(r.json) ? r.json.length === 0 : (r.json?.rows ? r.json.rows.length === 0 : !r.json);
      if (foreign) bad.push(`${p} ${foreign} foreign`);
      else if (may && r.status !== 200) bad.push(`${p} ${r.status}`);
      else if (may && nonEmpty && empty) bad.push(`${p} empty (fail-closed?)`);
      else if (!may && r.status !== 403) bad.push(`${p} ${r.status} (expected 403)`);
    }
    for (const k of ['staff', 'services']) {                                // not routed: no GET :id handler (the route table lists the pair)
      for (const id of [SAMPLE[slug][k], SAMPLE[other][k]]) { const r = await call(`/api/${k}/${id}`, { cookie: ck });
        if (r.status !== 404) bad.push(`GET /api/${k}/:id ${r.status} (not routed: expected 404)`); }
    }
    for (const k of ['clients', 'invoices']) {
      const may = k !== 'invoices' || role !== 'staff';
      const own = await call(`/api/${k}/${SAMPLE[slug][k]}`, { cookie: ck }), them = await call(`/api/${k}/${SAMPLE[other][k]}`, { cookie: ck });
      if (may && own.status !== 200) bad.push(`/api/${k}/:own ${own.status}`);
      if (them.status !== (may ? 404 : 403)) bad.push(`/api/${k}/:${other} ${them.status}`);
      foreignTotal += [...uuids(them.json)].filter((u) => theirs.has(u)).length;
    }
    check(`${slug} ${role}: ${GETS.length} GETs + 8 :id GETs (staff/services :id not routed → 404), 0 foreign, allowed non-empty, others 403, foreign ids 404`, bad.length === 0, bad.join('; ') || 'ok');
  }
}
check('foreign records across the whole sweep = 0', foreignTotal === 0, foreignTotal);

// writes as A's owner with B's ids
const [A, B] = SEEDS, ckA = S[`${A}:owner`], ckB = S[`${B}:owner`], b = SAMPLE[B];
const snap = async () => JSON.stringify(await Promise.all([
  call(`/api/staff/${b.staff}`, { cookie: ckB }), call(`/api/services/${b.services}`, { cookie: ckB }), call(`/api/clients/${b.clients}`, { cookie: ckB }),
  call(`/api/invoices/${b.invoices}`, { cookie: ckB }), call('/api/shifts', { cookie: ckB }), call(`/api/bookings?${WIN}`, { cookie: ckB }),
].map((p) => p.then((r) => [r.status, r.json]))));
const before = await snap();
const W = [
  ['PATCH', `/api/staff/${b.staff}`, { name: 'iso' }, [404]], ['DELETE', `/api/staff/${b.staff}`, undefined, [404]],
  ['DELETE', `/api/shifts/${b.shifts}`, undefined, [404]], ['PATCH', `/api/services/${b.services}`, { name: 'iso' }, [404]],
  ['PATCH', `/api/clients/${b.clients}`, { notes: 'iso' }, [404]], ['PATCH', `/api/bookings/${b.bookings.id}`, { status: 'cancelled' }, [404]],
  ['POST', '/api/bookings', { clientId: b.bookings.client_id, staffId: b.bookings.staff_id, serviceId: b.bookings.service_id, startsAt: `${day(10)}T10:00:00Z` }, [400, 404]],
  ['POST', '/api/shifts', { staffId: b.staff, weekday: 1, starts: '09:00', ends: '10:00' }, [400, 404]],
  ['POST', '/api/invoices', { bookingId: b.bookings.id }, [400, 404]],
  ['POST', '/api/draft-reply', { clientId: b.clients, message: 'hi' }, [400, 404]],
];
for (const [method, p, body, want] of W) {
  const r = await call(p, { method, cookie: ckA, body: body ?? {} });
  check(`${method} ${p.replace(/[0-9a-f-]{36}/, `:${B}-id`)} as ${A}'s owner → ${want.join('/')}`, want.includes(r.status), r.status);
}
// tenant source: B's studio id in the query and the body, as A's owner
{ const meA = (await call('/api/me', { cookie: ckA })).json, meB = (await call('/api/me', { cookie: ckB })).json;
  const sidA = meA?.studio_id, sidB = meB?.studio_id;
  check('tenant source setup: both studio ids read from each owner\'s own /api/me, and they differ', !!sidA && !!sidB && sidA !== sidB);
  const bad = [];
  for (const p of ['/api/clients', '/api/staff', `/api/bookings?${WIN}`, '/api/invoices']) {
    const q = `${p}${p.includes('?') ? '&' : '?'}studioId=${sidB}&studio_id=${sidB}`;
    const r = await call(q, { cookie: ckA });
    const foreign = [...uuids(r.json)].filter((u) => OWN[B].has(u)).length, list = Array.isArray(r.json) ? r.json : [];
    if (r.status !== 200 || foreign || !list.length || JSON.stringify(r.json).includes(sidB)) bad.push(`${p} ${r.status} foreign ${foreign} rows ${list.length}`);
  }
  check(`tenant source, query: studioId=/studio_id=${B}'s id on 4 list GETs as ${A}'s owner → 200, A's rows only (0 foreign, non-empty)`, bad.length === 0, bad.join('; ') || 'ok');
  const mine = (await call(`/api/clients/${SAMPLE[A].clients}`, { cookie: ckA })).json;
  const r = await call(`/api/clients/${SAMPLE[A].clients}`, { method: 'PATCH', cookie: ckA, body: { notes: mine?.notes ?? '', studioId: sidB, studio_id: sidB } });
  check(`tenant source, body: PATCH A's own client with studioId/studio_id = ${B}'s id → 200, the row is still A's (notes unchanged)`,
    r.status === 200 && r.json?.studio_id === sidA && r.json?.notes === (mine?.notes ?? ''), `${r.status} studio ${r.json?.studio_id === sidA ? 'A' : r.json?.studio_id === sidB ? 'B!' : '?'}`);
}
check(`${B}'s rows unchanged after the writes (byte-identical reads)`, (await snap()) === before);

finish('s4iso', rows, { tenants: SEEDS, roles: ROLES.map((r) => r[1]), bookingsWindow: WIN });
