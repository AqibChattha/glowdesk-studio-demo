// Writes migrations/0015_template_valid.sql: the template studio every "Try the demo" sandbox is cloned from.
// 0005 created the first template and stays as applied; 0015 replaces the template's rows with this generator's output.
// Deterministic (a fixed LCG and hashed ids), so the file is reproducible: `npm run gen:template` then `git diff --exit-code`
// (test/template.test.mjs regenerates it and compares).
// Made-up data only: names from seed/names.ts, emails .test, phones 555-01xx; one client's note holds the six inert F7 strings,
// which the rescued app shows as text.
// The template is valid by construction, and the test checks it: no stylist has two bookings at once, every booking fits
// inside its stylist's shift on that weekday (so it ends by the close time the Staff page shows), and a Saturday booking only
// goes to a stylist with a Saturday shift.
import { createHash } from "node:crypto";
import { writeFileSync } from "node:fs";
import { FIRST, LAST, NOTES, SERVICES, TITLES, XSS_PAYLOADS } from "../seed/names";

let s = 2026;
const rnd = () => ((s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32);
const pick = <T,>(a: readonly T[]) => a[Math.floor(rnd() * a.length)];
let n = 0;
const id = () => { const h = createHash("sha256").update(`glowdesk-template:${n++}`).digest("hex");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-8${h.slice(17, 20)}-${h.slice(20, 32)}`; };
const q = (v: string | number | null) => (v === null ? "null" : typeof v === "number" ? String(v) : `'${v.replace(/'/g, "''")}'`);
const values = (table: string, cols: string[], rows: (string | number | null)[][]) =>
  rows.length ? `insert into app.${table} (${cols.join(", ")}) values\n  ${rows.map((r) => `(${r.map(q).join(", ")})`).join(",\n  ")};\n` : "";

const ANCHOR = Date.UTC(2026, 11, 14);          // Monday 14 Dec 2026: the template's "this week"; clones move by whole weeks
const DAY = 86400000;
// The random sequence for the studio, staff, weekday shifts, services and clients is the one 0005 used, so those rows keep
// their ids and values. Everything after the clients (Saturday shifts, bookings, invoices, reminders) is new.
const studio = id();
const used = new Set<string>();
const person = () => { for (;;) { const p = `${pick(FIRST)} ${pick(LAST)}`; if (!used.has(p)) { used.add(p); return p; } } };

const staff = Array.from({ length: 6 }, () => [id(), studio, person(), pick(TITLES.hair), pick(["#E2601F", "#2F7D6D", "#6B4FA0", "#C2410C", "#1D4ED8"])]);
const shifts: (string | number)[][] = staff.flatMap(([sid]) => [1, 2, 3, 4, 5].map((d) => [id(), studio, sid, d, rnd() < 0.5 ? "09:00" : "10:00", rnd() < 0.5 ? "17:00" : "18:00"]));
const services = SERVICES.hair.map(([name, minutes, price]) => [id(), studio, name, minutes, price]);
let phone = 0;
const clients = Array.from({ length: 40 }, (_, i) => {
  const name = person(); const [f, l] = name.toLowerCase().split(" ");
  return [id(), studio, name, `${f}.${l}${i}@mail.test`, `+1 555-01${String(phone++ % 100).padStart(2, "0")}`,
    i === 7 ? `Regular. ${XSS_PAYLOADS.join(" ")}` : pick(NOTES)];
});
// Saturday: half the stylists work 09:00-15:00, so the week view has a full Saturday column.
for (const k of [0, 2, 4]) shifts.push([id(), studio, staff[k][0] as string, 6, "09:00", "15:00"]);

const minutesOf = (hhmm: string) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5));
const shiftOn = (staffId: string, weekday: number) => shifts.find((x) => x[2] === staffId && x[3] === weekday);
const busy = new Map<string, [number, number][]>();   // staff id → the [start, end) of every booking already placed (ms)
const PER_WEEK = 18;
const bookings: (string | number | null)[][] = [], invoices: (string | number | null)[][] = [], lines: (string | number | null)[][] = [], reminders: (string | number | null)[][] = [];
let number = 1000;
for (let w = -2; w <= 1; w++) {
  let placed = 0;
  for (let tries = 0; placed < PER_WEEK; tries++) {
    if (tries > 5000) throw new Error(`week ${w}: only ${placed} of ${PER_WEEK} bookings fit`);
    const d = Math.floor(rnd() * 6);                    // Monday..Saturday, each as likely, so Saturday's column is as full
    const st = pick(staff.filter(([sid]) => shiftOn(sid as string, d + 1)));   // a stylist who works that day
    const sv = pick(services);
    const shift = shiftOn(st[0] as string, d + 1)!;
    const open = minutesOf(shift[4] as string), close = minutesOf(shift[5] as string), len = sv[3] as number;
    const starts = Math.floor((close - len - open) / 30) + 1;   // 30-minute starts that still end by the shift's end
    if (starts < 1) continue;
    const t = ANCHOR + (w * 7 + d) * DAY + (open + Math.floor(rnd() * starts) * 30) * 60000, end = t + len * 60000;
    const mine = busy.get(st[0] as string) ?? [];
    if (mine.some(([a, b]) => t < b && a < end)) continue;      // the stylist is already booked then
    mine.push([t, end]); busy.set(st[0] as string, mine);
    const client = pick(clients); const bid = id(); const r = rnd();
    const status = w >= 0 ? "booked" : r < 0.07 ? "cancelled" : r < 0.15 ? "no-show" : "completed";
    bookings.push([bid, studio, client[0] as string, st[0] as string, sv[0] as string, new Date(t).toISOString(), status]);
    if (status === "completed" && rnd() < 0.35) {
      const inv = id();
      invoices.push([inv, studio, client[0] as string, bid, ++number, sv[4] as number, "paid", new Date(t).toISOString()]);
      lines.push([id(), studio, inv, sv[2] as string, sv[4] as number]);
    }
    if (w >= 0) reminders.push([id(), studio, bid, new Date(t - DAY).toISOString()]);
    placed++;
  }
}

const T = q(studio);
const sql = `-- 0015 replaces the template studio's rows (the studio row itself stays). GENERATED by scripts/gen-template.ts; don't edit.
-- ${staff.length} staff, ${shifts.length} shifts, ${services.length} services, ${clients.length} clients, ${bookings.length} bookings, ${invoices.length} invoices, ${reminders.length} reminders.
-- No stylist is double-booked, every booking fits its stylist's shift that weekday, and Saturday bookings go only to the
-- stylists with a Saturday shift. Only the template's rows change: visitor sandboxes keep what they were cloned with, and expire.
-- gd_owner is bound by FORCE RLS like everyone else, so the tenant is set to the template first.
set local role gd_owner;
select set_config('app.studio_id', ${T}, true);
do $$ begin
  if not exists (select 1 from app.studios where id = ${T} and kind = 'template') then
    raise exception 'the template studio % is missing', ${T};
  end if;
end $$;
delete from app.reminders where studio_id = ${T};
delete from app.invoice_lines where studio_id = ${T};
delete from app.invoices where studio_id = ${T};
delete from app.bookings where studio_id = ${T};
delete from app.shifts where studio_id = ${T};
delete from app.clients where studio_id = ${T};
delete from app.services where studio_id = ${T};
delete from app.staff where studio_id = ${T};
${values("staff", ["id", "studio_id", "name", "title", "color"], staff)}${values("shifts", ["id", "studio_id", "staff_id", "weekday", "starts", "ends"], shifts)}${values("services", ["id", "studio_id", "name", "minutes", "price_cents"], services)}${values("clients", ["id", "studio_id", "name", "email", "phone", "notes"], clients)}${values("bookings", ["id", "studio_id", "client_id", "staff_id", "service_id", "starts_at", "status"], bookings)}${values("invoices", ["id", "studio_id", "client_id", "booking_id", "number", "total_cents", "status", "issued_at"], invoices)}${values("invoice_lines", ["id", "studio_id", "invoice_id", "description", "unit_cents"], lines)}${values("reminders", ["id", "studio_id", "booking_id", "send_at"], reminders)}select set_config('app.studio_id', '', true);
`;
const outArg = process.argv.indexOf("--out");
writeFileSync(outArg > 0 ? process.argv[outArg + 1] : new URL("../migrations/0015_template_valid.sql", import.meta.url), sql);
console.log(sql.split("\n")[1]);
