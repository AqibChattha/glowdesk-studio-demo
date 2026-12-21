// Seeds the database with synthetic data: 3 studios, 40 staff, 600 clients, ~2,000 bookings over 6 months.
// Emails end in .test, phones are 555-01xx, names come only from seed/names.ts.
// Usage (DATABASE_URL in the environment): npm run seed [-- --reset]
//
// RESCUE: the schema comes from migrations/ (migrate.mjs), not from this file. The seed writes into schema app as
// gd_owner, which FORCE RLS binds like everyone else, so each studio is written in ONE transaction that first sets
// app.studio_id to that studio (the same path the API takes). DATABASE_URL is a neondb_owner connection (a member of gd_owner),
// passed in memory by the launcher. The data is generated exactly as before (same fixed sequence, same counts), so the "before"
// and "after" numbers compare; only the studio ids are now fixed (derived from the slug), so --reset can find them under RLS.
import { neon } from "@neondatabase/serverless";
import { FIRST, LAST, NOTES, SERVICES, STUDIOS, TITLES, XSS_PAYLOADS } from "./names";

declare const process: { env: Record<string, string | undefined>; argv: string[]; exit(code: number): never };

const url = process.env.DATABASE_URL;
if (!url) {
  console.error("DATABASE_URL is not set");
  process.exit(2);
}
const sql = neon(url);

// a fixed random sequence, so every seed is the same
let s = 42;
const rnd = () => ((s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32);
const pick = <T,>(a: readonly T[]) => a[Math.floor(rnd() * a.length)];
const uuid = () => crypto.randomUUID();
const studioUuid = async (slug: string) => {
  const d = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`glowdesk-seed:${slug}`));
  const h = [...new Uint8Array(d)].map((x) => x.toString(16).padStart(2, "0")).join("");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-8${h.slice(17, 20)}-${h.slice(20, 32)}`;
};
// one transaction per studio: gd_owner, the tenant, then the statements.
// SAFETY ASSUMPTION: DATABASE_URL is neondb_owner, which has BYPASSRLS (measured). RLS binds this seed ONLY because
// every statement runs inside asTenant, after `set local role gd_owner` (no bypass; FORCE RLS binds the owner) and the tenant.
// No SQL may ever run outside asTenant here: a bare sql`...` would run as neondb_owner and see or write every tenant.
type Stmt = ReturnType<typeof insert>;
const asTenant = (studioId: string, stmts: Stmt[]) =>
  sql.transaction([sql.query("set local role gd_owner"), sql.query("select set_config('app.studio_id', $1, true)", [studioId]), ...stmts]);

const PASSWORD = "sample-only-2026";
const WEEKS = 26;
const START = Date.UTC(2026, 8, 14); // Monday 14 Sep 2026
const DAY = 86400000;

async function hash(password: string) {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(password), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt, iterations: 100000 }, key, 256);
  const hex = (b: ArrayBuffer | Uint8Array) => [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, "0")).join("");
  return { salt: hex(salt), hash: hex(bits) };
}

// one insert per table: columns as arrays, unnested (a statement for the studio's transaction; nothing runs until asTenant)
function insert(table: string, cols: [string, string][], rows: unknown[][]) {
  const arrays = cols.map((_, i) => rows.map((r) => r[i]));
  const sel = cols.map(([, t], i) => `$${i + 1}::${t}[]`).join(", ");
  return sql.query(`insert into app.${table} (${cols.map(([c]) => c).join(", ")}) select * from unnest(${sel})`, arrays);
}

async function main() {
  let existing = 0;
  for (const st of STUDIOS) {
    const id = await studioUuid(st.slug);
    const r = (await asTenant(id, [sql.query("select count(*)::int as n from app.studios where id = $1", [id])])) as any[];
    existing += r[2][0].n;
  }
  if (existing > 0) {
    if (!process.argv.includes("--reset")) {
      console.log("Already seeded (use --reset to start again)");
      return;
    }
    // the studio row only: every tenant row goes with it by ON DELETE CASCADE
    for (const st of STUDIOS) { const id = await studioUuid(st.slug); await asTenant(id, [sql.query("delete from app.studios where id = $1 and kind = 'seed'", [id])]); }
  }
  const now = Date.now();
  const pw = await hash(PASSWORD);
  const staffCount = [13, 14, 13];
  let phone = 0;
  const used = new Set<string>();
  const person = () => {
    for (;;) {
      const n = `${pick(FIRST)} ${pick(LAST)}`;
      if (!used.has(n) || used.size > FIRST.length * LAST.length - 10) {
        used.add(n);
        return n;
      }
    }
  };
  const totals = { staff: 0, clients: 0, bookings: 0, invoices: 0 };

  for (const [si, st] of STUDIOS.entries()) {
    const studioId = await studioUuid(st.slug);
    const stmts = [insert("studios", [["id", "uuid"], ["name", "text"], ["kind", "text"]], [[studioId, st.name, "seed"]])];
    stmts.push(insert(
      "users",
      [["studio_id", "uuid"], ["email", "text"], ["name", "text"], ["role", "text"], ["pw_salt", "text"], ["pw_hash", "text"]],
      [
        [studioId, `owner@${st.slug}.test`, person().split(" ")[0], "owner", pw.salt, pw.hash],
        [studioId, `staff@${st.slug}.test`, person().split(" ")[0], "staff", pw.salt, pw.hash],
        [studioId, `desk@${st.slug}.test`, person().split(" ")[0], "front_desk", pw.salt, pw.hash],
      ],
    ));
    const staff = Array.from({ length: staffCount[si] }, () => [uuid(), studioId, person(), pick(TITLES[st.kind]), pick(["#E2601F", "#2F7D6D", "#6B4FA0", "#C2410C", "#1D4ED8"])]);
    stmts.push(insert("staff", [["id", "uuid"], ["studio_id", "uuid"], ["name", "text"], ["title", "text"], ["color", "text"]], staff));
    const shifts = staff.flatMap(([id]) => [1, 2, 3, 4, 5].map((d) => [studioId, id, d, rnd() < 0.5 ? "09:00" : "10:00", rnd() < 0.5 ? "17:00" : "18:00"]));
    stmts.push(insert("shifts", [["studio_id", "uuid"], ["staff_id", "uuid"], ["weekday", "int"], ["starts", "time"], ["ends", "time"]], shifts));
    const services = SERVICES[st.kind].map(([name, minutes, price]) => [uuid(), studioId, name, minutes, price]);
    stmts.push(insert("services", [["id", "uuid"], ["studio_id", "uuid"], ["name", "text"], ["minutes", "int"], ["price_cents", "int"]], services));
    const clients = Array.from({ length: 200 }, (_, i) => {
      const name = person();
      const [f, l] = name.toLowerCase().split(" ");
      const notes = i === 7 ? `Regular. ${XSS_PAYLOADS.join(" ")}` : pick(NOTES);
      return [uuid(), studioId, name, `${f}.${l}${i}@mail.test`, `+1 555-01${String(phone++ % 100).padStart(2, "0")}`, notes];
    });
    stmts.push(insert("clients", [["id", "uuid"], ["studio_id", "uuid"], ["name", "text"], ["email", "text"], ["phone", "text"], ["notes", "text"]], clients));

    const bookings: unknown[][] = [];
    const invoices: unknown[][] = [];
    const lines: unknown[][] = [];
    const reminders: unknown[][] = [];
    let number = 1000;
    for (let w = 0; w < WEEKS; w++) {
      const n = 24 + Math.floor(rnd() * 4); // ~25 a week
      for (let k = 0; k < n; k++) {
        const day = Math.floor(rnd() * 6); // Mon–Sat
        const slot = Math.floor(rnd() * 16); // 9:00–16:30
        const t = START + (w * 7 + day) * DAY + (9 * 60 + slot * 30) * 60000;
        const sv = pick(services);
        const past = t < now;
        const r = rnd();
        const status = !past ? "booked" : r < 0.07 ? "cancelled" : r < 0.15 ? "no-show" : "completed";
        const id = uuid();
        const client = pick(clients);
        bookings.push([id, studioId, client[0], pick(staff)[0], sv[0], new Date(t).toISOString(), status]);
        if (status === "completed" && rnd() < 0.35) {
          const inv = uuid();
          invoices.push([inv, studioId, client[0], id, ++number, sv[4], "paid", new Date(t).toISOString()]);
          lines.push([studioId, inv, sv[2], sv[4]]);
        }
        if (!past) reminders.push([studioId, id, new Date(t - DAY).toISOString()]);
      }
    }
    stmts.push(insert(
      "bookings",
      [["id", "uuid"], ["studio_id", "uuid"], ["client_id", "uuid"], ["staff_id", "uuid"], ["service_id", "uuid"], ["starts_at", "timestamptz"], ["status", "text"]],
      bookings,
    ));
    stmts.push(insert(
      "invoices",
      [["id", "uuid"], ["studio_id", "uuid"], ["client_id", "uuid"], ["booking_id", "uuid"], ["number", "int"], ["total_cents", "int"], ["status", "text"], ["issued_at", "timestamptz"]],
      invoices,
    ));
    stmts.push(insert("invoice_lines", [["studio_id", "uuid"], ["invoice_id", "uuid"], ["description", "text"], ["unit_cents", "int"]], lines));
    stmts.push(insert("reminders", [["studio_id", "uuid"], ["booking_id", "uuid"], ["send_at", "timestamptz"]], reminders));
    stmts.push(insert("audit_log", [["studio_id", "uuid"], ["action", "text"], ["target", "text"]], [[studioId, "studio.seed", st.name]]));
    await asTenant(studioId, stmts);
    totals.staff += staff.length;
    totals.clients += clients.length;
    totals.bookings += bookings.length;
    totals.invoices += invoices.length;
  }
  console.log(`Seeded 3 studios, ${totals.staff} staff, ${totals.clients} clients, ${totals.bookings} bookings, ${totals.invoices} invoices`);
}

main().catch((e) => {
  console.error("Seed failed:", e instanceof Error ? e.message : e);
  process.exit(1);
});
