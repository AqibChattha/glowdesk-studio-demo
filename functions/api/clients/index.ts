import { audit, body, json, q, tenant, tx, type Ctx } from "../../_lib/db";
import { cursor, expired, PAGE, paged, prefix } from "../../_lib/page";

export const onRequestGet = async (ctx: Ctx) => {
  const u = new URL(ctx.request.url).searchParams;
  const like = prefix((u.get("q") || "").trim());
  const after = cursor(u);
  if (after === "bad") return json({ error: "Bad cursor" }, 400);
  const notes = ctx.data.session!.role === "front_desk" ? "''" : "notes"; // the role table: notes are read by owner and staff only
  // keyset on (name, id), 50 a page (index clients_studio_keyset (studio_id, name, id), migration 0012). ?q= is a
  // case-insensitive prefix of ANY WORD of the name, or of the email (the booking picker; a surname search finds its client). The cursor subquery carries the
  // tenant filter too; a cursor row that is gone answers 400.
  const page: [string, unknown[]] = [
    `select id, name, email, phone, ${notes} as notes from clients where studio_id = $1 and (name ilike $2 or name ilike ('% ' || $2) or email ilike $2)
     ${after ? "and (name, id) > (select c.name, c.id from clients c where c.id = $3 and c.studio_id = $1)" : ""} order by name, id limit ${PAGE + 1}`,
    after ? [tenant(ctx), like, after] : [tenant(ctx), like],
  ];
  if (!after) return paged(await q(ctx, ...page));
  const [cur, rows] = await tx(ctx, [["select 1 from clients where id = $2 and studio_id = $1", [tenant(ctx), after]], page]);
  return cur.length ? paged(rows) : expired();
};

export const onRequestPost = async (ctx: Ctx) => {
  const b = await body(ctx.request);
  const [row] = await q(ctx, "insert into clients (studio_id, name, email, phone, notes) values ($1, $2, $3, $4, $5) returning *", [
    tenant(ctx), b.name, b.email || "", b.phone || "", b.notes || "",
  ]);
  await audit(ctx, "client.create", row.name);
  return json(row, 201);
};
