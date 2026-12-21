import { audit, body, json, q, tenant, tx, type Ctx } from "../../_lib/db";
import { cursor, expired, PAGE, paged } from "../../_lib/page";

export const onRequestGet = async (ctx: Ctx) => {
  const after = cursor(new URL(ctx.request.url).searchParams);
  if (after === "bad") return json({ error: "Bad cursor" }, 400);
  // keyset on (issued_at, id) descending, 50 a page (index invoices_studio_keyset (studio_id, issued_at, id), migration 0012).
  // The cursor subquery carries the tenant filter too; a cursor row that is gone answers 400.
  const page: [string, unknown[]] = [
    `select i.id, i.number, i.total_cents, i.status, i.issued_at, c.name as client from invoices i join clients c on c.id = i.client_id
     where i.studio_id = $1 ${after ? "and (i.issued_at, i.id) < (select x.issued_at, x.id from invoices x where x.id = $2 and x.studio_id = $1)" : ""}
     order by i.issued_at desc, i.id desc limit ${PAGE + 1}`,
    after ? [tenant(ctx), after] : [tenant(ctx)],
  ];
  if (!after) return paged(await q(ctx, ...page));
  const [cur, rows] = await tx(ctx, [["select 1 from invoices where id = $2 and studio_id = $1", [tenant(ctx), after]], page]);
  return cur.length ? paged(rows) : expired();
};

// Invoice a booking: one line for its service
export const onRequestPost = async (ctx: Ctx) => {
  const b = await body(ctx.request);
  const studioId = tenant(ctx);
  const [bk] = await q(
    ctx,
    "select b.id, b.client_id, s.name, s.price_cents from bookings b join services s on s.id = b.service_id where b.id = $1",
    [b.bookingId],
  );
  if (!bk) return json({ error: "Booking not found" }, 404);
  // the invoice and its line in one statement (both or neither); the number is the studio's next
  const [inv] = await q(
    ctx,
    `with i as (insert into invoices (studio_id, client_id, booking_id, number, total_cents)
                select $1, $2, $3, coalesce(max(number), 1000) + 1, $4 from invoices where studio_id = $1 returning *),
          l as (insert into invoice_lines (studio_id, invoice_id, description, unit_cents) select studio_id, id, $5, total_cents from i)
     select * from i`,
    [studioId, bk.client_id, bk.id, bk.price_cents, bk.name],
  );
  await audit(ctx, "invoice.create", String(inv.number));
  return json(inv, 201);
};
