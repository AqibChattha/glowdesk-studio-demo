// neon.mjs: the few Neon API calls these tools need, with the key from NEON_API_KEY only.
// - need() stops before any request when the key or project id is missing OR malformed ( a CR/LF/NUL in a
//   header value makes fetch throw an error whose message holds the whole value).
// - guardProject() stops unless the project is the throwaway `glowdesk-studio`.
// - redact() removes every registered secret by exact value (the env secrets, and passwords added with addSecret), plus the
//   credential shapes (URIs, SCRAM verifiers, password literals, npg_ keys). Every log line goes through it.
// Connection URIs carry a password: callers keep them in memory and log only host and role names.
import { execFileSync } from 'node:child_process';
const API = 'https://console.neon.tech/api/v2';
// CI guards: CI may touch
// ONLY the ci project: its name must be glowdesk-studio-ci, and the glowdesk-studio project (production, rescue, broken) is refused
// by its pinned id even if it were renamed.
export const PROJECT_NAME = 'glowdesk-studio-ci';
export const DENIED_PROJECT_IDS = ['example-prod-00000000'];      // glowdesk-studio (production, rescue, broken): never from CI
export const ALLOWED_PROJECT_IDS = ['example-ci-000000000'];     // glowdesk-studio-ci, the ONLY project CI may touch (a sample id in this copy)

const secrets = new Set();
// CI: every value registered here (role passwords from the Neon API, throwaways) is also masked in the GitHub Actions log
export const addSecret = (v) => { if (!v || String(v).length < 6 || secrets.has(String(v))) return; secrets.add(String(v));
  if (process.env.GITHUB_ACTIONS === 'true') process.stdout.write(`::add-mask::${v}\n`); };

/** A var set at User scope after this shell started isn't in process.env: read it from the Windows user environment.
 *  The value stays in memory: it is never logged, written to a file or state, or put in an error. Returns true if found. */
export function fromUserScope(name) {
  if (!/^[A-Z0-9_]{2,64}$/.test(name)) throw new Error('fromUserScope: bad variable name');
  if (process.platform !== 'win32') return false;
  let out = '';
  try { out = execFileSync('reg', ['query', 'HKCU\\Environment', '/v', name], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true,
    env: { SystemRoot: process.env.SystemRoot, PATH: process.env.PATH || process.env.Path } }); }   // reg.exe gets no secrets
  catch { return false; }                                           // reg exits 1 when the value doesn't exist
  const line = out.split(/\r?\n/).find((l) => l.trim().startsWith(name + ' ') || l.trim().startsWith(name + '\t'));
  const m = line && line.match(/\sREG_(?:EXPAND_)?SZ\s+(.*)$/);
  if (!m || !m[1].trim()) return false;
  process.env[name] = m[1].trim();                                   // in memory, for this process and the children it starts
  return true;
}
/** process env first, then User scope; then every secret is registered for redact() */
export const SECRET_VARS = ['NEON_API_KEY', 'CF_ID', 'CF_SECRET', 'CLOUDFLARE_API_TOKEN', 'PGPASSWORD'];
for (const k of [...SECRET_VARS, 'NEON_PROJECT', 'CLOUDFLARE_ACCOUNT_ID']) if (!process.env[k]) fromUserScope(k);
for (const k of SECRET_VARS) addSecret(process.env[k]);

/** printable ASCII without spaces, 16–512 chars: no CR, LF, NUL or other control character can reach a header */
export const wellFormed = (v) => typeof v === 'string' && /^[\x21-\x7e]{16,512}$/.test(v);

export function need() {
  const miss = ['NEON_API_KEY', 'NEON_PROJECT'].filter((k) => !process.env[k]);
  const badKey = process.env.NEON_API_KEY && !wellFormed(process.env.NEON_API_KEY);
  const badPid = process.env.NEON_PROJECT && !/^[a-z0-9-]{3,64}$/.test(process.env.NEON_PROJECT);
  if (miss.length || badKey || badPid) {
    if (miss.length) console.error(`Stopped: ${miss.map((k) => `${k}: not set at process or User scope`).join('; ')}.`);
    if (badKey) console.error('Stopped: NEON_API_KEY is malformed (a space, line break or control character, or the wrong length). Re-set it; its value is never printed.');
    if (badPid) console.error('Stopped: NEON_PROJECT is not a project id (lower-case letters, digits and dashes).');
    console.error('These tools read the Neon key from the NEON_API_KEY env var only (this process, or the Windows user environment); never a file or argv. Nothing was sent to Neon.');
    process.exit(3);
  }
  return process.env.NEON_PROJECT;
}

async function call(method, p, body) {
  let r;
  try {
    r = await fetch(API + p, { method, headers: { authorization: `Bearer ${process.env.NEON_API_KEY}`, accept: 'application/json',
      ...(body ? { 'content-type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined });
  } catch (e) { throw new Error(`Neon API ${method} ${p}: request failed (${redact(e.message).slice(0, 200)})`); }
  const text = await r.text();
  if (!r.ok) { const e = new Error(`Neon API ${method} ${p}: HTTP ${r.status} ${redact(text).slice(0, 300)}`); e.status = r.status; throw e; }
  return text ? JSON.parse(text) : {};
}

/** refuse any project but the throwaway one */
export async function guardProject(pid) {
  if (DENIED_PROJECT_IDS.includes(pid)) throw new Error('refused: NEON_PROJECT is the glowdesk-studio project; CI runs only on glowdesk-studio-ci');
  if (!ALLOWED_PROJECT_IDS.includes(pid)) throw new Error('refused: NEON_PROJECT is not the pinned glowdesk-studio-ci project id');
  const p = (await call('GET', `/projects/${pid}`)).project;
  if (p && DENIED_PROJECT_IDS.includes(p.id)) throw new Error('refused: the glowdesk-studio project; CI runs only on glowdesk-studio-ci');
  if (!p || p.name !== PROJECT_NAME) throw new Error(`NEON_PROJECT is "${p?.name ?? '?'}", not "${PROJECT_NAME}": these tools run only on the throwaway project`);
  return p;
}
export const listBranches = async (pid) => (await call('GET', `/projects/${pid}/branches`)).branches;
export async function branchId(pid, name) { const b = (await listBranches(pid)).find((x) => x.name === name); return b ? b.id : null; }
// the parent is the project's primary branch unless named: Neon now names it "production", older projects "main"
export async function createBranch(pid, name, parentName = null) {
  const parent = parentName ? await branchId(pid, parentName) : (await listBranches(pid)).find((b) => b.primary || b.default)?.id;
  if (!parent) throw new Error(`no parent branch ${parentName || '(primary)'}`);
  const r = await call('POST', `/projects/${pid}/branches`, { branch: { name, parent_id: parent }, endpoints: [{ type: 'read_write' }] });
  return r.branch.id;
}
/** no destructive call ever touches the project's primary branch ("production"); checked before the request is sent */
export async function assertNotPrimary(pid, id, what) {
  const b = (await listBranches(pid)).find((x) => x.id === id);
  if (!b || b.primary || b.default || ['production', 'main'].includes(b.name)) throw new Error(`refused: ${what} on the primary branch (${b?.name ?? 'unknown id'})`);
}
export const deleteBranch = async (pid, id) => { await assertNotPrimary(pid, id, 'delete'); return call('DELETE', `/projects/${pid}/branches/${id}`); };
/** a direct (non-pooled) or pooled URI for a role; the password inside it is registered as a secret and never leaves memory */
export async function uri(pid, branch, role, { pooled = false, db = 'neondb' } = {}) {
  const q = new URLSearchParams({ branch_id: branch, role_name: role, database_name: db, pooled: String(pooled) });
  const u = (await call('GET', `/projects/${pid}/connection_uri?${q}`)).uri;
  const url = new URL(u);
  addSecret(decodeURIComponent(url.password));
  if (!pooled && url.hostname.includes('-pooler')) throw new Error(`asked for a direct URL, got a pooled host (${url.hostname})`);
  return u;
}
export const hostOf = (u) => new URL(u).hostname;
/** the pooled host of a direct host: Neon's pooler is the endpoint id with "-pooler" (ep-abc-123.region… → ep-abc-123-pooler.region…) */
export const pooledHost = (h) => { if (h.includes('-pooler')) return h; const [ep, ...rest] = h.split('.'); return [`${ep}-pooler`, ...rest].join('.'); };
/** the read-write compute endpoint of a branch (a suspend targets it; keying needs its host) */
export async function endpointOf(pid, branch) {
  const e = (await call('GET', `/projects/${pid}/endpoints`)).endpoints.find((x) => x.branch_id === branch && x.type === 'read_write');
  if (!e) throw new Error(`no read_write endpoint on branch ${branch}`); return e;
}
export const endpointState = async (pid, eid) => (await call('GET', `/projects/${pid}/endpoints/${eid}`)).endpoint.current_state;
// a suspend is a write, so it gets the same guard: never the primary branch's endpoint
export async function suspendEndpoint(pid, eid) {
  const e = (await call('GET', `/projects/${pid}/endpoints/${eid}`)).endpoint;
  await assertNotPrimary(pid, e.branch_id, 'suspend');
  return call('POST', `/projects/${pid}/endpoints/${eid}/suspend`);
}
/** reset a role's password on one branch; the new password is registered as a secret and returned (memory only) */
export async function resetPassword(pid, branch, role) {
  await assertNotPrimary(pid, branch, 'reset_password');
  const r = await call('POST', `/projects/${pid}/branches/${branch}/roles/${role}/reset_password`);
  const pw = r.role?.password; if (!pw) throw new Error(`reset_password for ${role} returned no password`);
  addSecret(pw); return pw;
}
/** before any `create/alter role … password`, the database must not log statements (pg_stat_statements would keep the
 *  plaintext the Neon fallback sends). `client` is a connected pg client; throws if the extension is installed in that database. */
export async function assertNoStatementLog(client) {
  const r = await client.query("select count(*)::int n from pg_extension where extname = 'pg_stat_statements'");
  if (r.rows[0].n !== 0) throw new Error('refused: pg_stat_statements is installed in this database, so a role password would be logged');
  // the library records statements cluster-wide wherever it is preloaded, whatever pg_extension says in this database
  const t = (await client.query("select current_setting('pg_stat_statements.track_utility', true) v")).rows[0].v;
  if (t !== null && t !== undefined && t !== 'off') throw new Error(`refused: pg_stat_statements.track_utility is "${t}", so a role password would be recorded`);
}
/** never the planted build's branch, refused BY ID (and any branch descended from it), not only by name */
export async function assertNotBroken(pid, id) {
  const all = await listBranches(pid);
  const denied = new Set(['br-sample-broken-0000',                      // `broken`'s id, pinned (not from names alone); a sample id in this copy
    ...all.filter((b) => ['broken', 'broken-drill'].includes(b.name)).map((b) => b.id)]);
  for (let grew = true; grew;) { grew = false; for (const b of all) if (b.parent_id && denied.has(b.parent_id) && !denied.has(b.id)) { denied.add(b.id); grew = true; } }
  if (denied.has(id)) throw new Error('refused by branch id: the planted build\'s branch (broken) or a descendant of it');
}
/** Role passwords on Neon, AMENDED. Neon's reset_password refuses a role that has no password
 *  (HTTP 422 ROLE_PASSWORD_NOT_AVAILABLE, measured on rescue 12 Dec 02:14), so "create without a password, then reset" cannot
 *  work. The procedure, in ONE run:
 *    1. a throwaway: 32 random bytes, in memory, registered with redact(), never printed or logged; set in SQL as neondb_owner
 *       (`create role … login password` or `alter role … password`). pg_stat_statements records only this throwaway;
 *    2. IMMEDIATELY reset_password through the API: the real password is Neon-generated, returned over HTTPS, memory only;
 *    3. negative control: a login with the throwaway MUST fail (28P01), and one with the new password must succeed; reset_password
 *       applies asynchronously, so both are retried for up to 60 s. A throwaway that still logs in → STOP;
 *    4. the role must not be a neon_superuser member.
 *  Refuses the primary branch (production keys its roles only through the go-live procedure) and broken (by id).
 *  Returns { pw, throwawayDead: true }. */
export async function keyRole(pid, branch, client, role, { create = false } = {}) {
  if (!/^[a-z_][a-z0-9_]*$/.test(role)) throw new Error(`bad role name ${role}`);
  await assertNotPrimary(pid, branch, 'keyRole');
  await assertNotBroken(pid, branch);
  const { createRequire } = await import('node:module');
  const pg = createRequire(import.meta.url)('pg');
  const base = new URL(await uri(pid, branch, 'neondb_owner'));
  base.searchParams.delete('sslmode'); base.searchParams.delete('channel_binding');
  const login = async (password) => {
    const u = new URL(base); u.username = role; u.password = password;
    const c = new pg.Client({ connectionString: u.toString(), ssl: { rejectUnauthorized: true }, connectionTimeoutMillis: 15000 }); c.on('error', () => {});
    try { await c.connect(); await c.query('select 1'); return 'ok'; } catch (e) { return e.code || 'error'; } finally { await c.end().catch(() => {}); }
  };
  return keyRoleCore(client, role, { create, reset: () => resetPassword(pid, branch, role), login });
}
/** keyRole's steps after the guards, with the API reset and the login injected (so the fail-closed path has seeds:
 *  its seed file). FAILS CLOSED: once the throwaway is set, ANY failure (reset_password throws, the
 *  throwaway still logs in, the new password never works, a neon_superuser membership) first runs `alter role … password null`
 *  as neondb_owner, then requires the throwaway to get 28P01, and only then throws, saying "throwaway disabled". If even that
 *  fails, it throws "STOP … throwaway MAY BE LIVE" for the operator. */
export async function keyRoleCore(client, role, { create = false, reset, login, waitMs = 5000, tries = 12 } = {}) {
  const { randomBytes } = await import('node:crypto');
  const throwaway = randomBytes(32).toString('hex'); addSecret(throwaway);
  try { await client.query(`${create ? 'create role ' + role + ' login' : 'alter role ' + role} password '${throwaway}'`); }
  catch (e) { throw new Error(redact(`keyRole ${role}: setting the throwaway failed (nothing to disable): ${e.message}`)); }
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  try {
    const pw = await reset();
    let dead = false, works = false;
    for (let i = 0; i < tries && !(dead && works); i++) {
      if (i) await sleep(waitMs);
      if (!dead) dead = (await login(throwaway)) === '28P01';
      if (!works) works = (await login(pw)) === 'ok';
    }
    if (!dead) throw new Error(`${role}'s throwaway still logs in ${tries * waitMs / 1000} s after reset_password (stop and check the role by hand)`);
    if (!works) throw new Error(`${role}'s new password does not log in after ${tries * waitMs / 1000} s`);
    const m = (await client.query(
      `select count(*)::int n from pg_auth_members a join pg_roles g on g.oid = a.roleid join pg_roles u on u.oid = a.member
       where u.rolname = $1 and g.rolname = 'neon_superuser'`, [role])).rows[0].n;
    if (m !== 0) throw new Error(`${role} is a neon_superuser member after keying (stop and check the role by hand)`);
    return { pw, throwawayDead: true };
  } catch (e) {
    const why = redact(e.message);
    let disabled = false;
    try {
      await client.query(`alter role ${role} password null`);
      for (let i = 0; i < 3 && !disabled; i++) { if (i) await sleep(waitMs); disabled = (await login(throwaway)) === '28P01'; }
    } catch { /* reported below */ }
    if (!disabled) throw new Error(`STOP: keyRole ${role} failed (${why}) AND disabling the throwaway could not be confirmed: the throwaway MAY BE LIVE (stop and check the role by hand)`);
    throw new Error(`STOP: keyRole ${role} failed (${why}); throwaway disabled: ${role} is passwordless again (password null, throwaway gets 28P01)`);
  }
}
/** the old name: kept for callers (createLoginRole); now keyRole with create (the amended procedure above) */
export async function createRoleViaApi(pid, branch, client, role) {
  return (await keyRole(pid, branch, client, role, { create: true })).pw;
}
/** a role password, set the safe way: SQL when the statement-log guard passes, else createRoleViaApi. Returns the password. */
export async function createLoginRole(pid, branch, client, role, pwIfSql) {
  try { await assertNoStatementLog(client); }
  catch (e) { return { pw: await createRoleViaApi(pid, branch, client, role), via: `API (${e.message.replace(/^refused: /, '')})` }; }
  await client.query(`create role ${role} login password '${pwIfSql}'`);
  return { pw: pwIfSql, via: 'SQL' };
}
/** strip every registered secret and anything that looks like a credential */
export function redact(s) {
  let t = String(s);
  for (const v of [...secrets].sort((a, b) => b.length - a.length)) t = t.split(v).join('***');   // longest first
  return t.replace(/(postgres(?:ql)?:\/\/[^:\s]+:)[^@\s]+@/g, '$1***@').replace(/SCRAM-SHA-256\$[^\s'"]+/g, 'SCRAM-SHA-256$***')
    .replace(/(password\s+)'[^']*'/gi, "$1'***'").replace(/npg_[A-Za-z0-9]+/g, 'npg_***').replace(/(Bearer\s+)\S+/g, '$1***');
}
