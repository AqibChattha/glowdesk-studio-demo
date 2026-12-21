import { json, q, type Ctx } from "../../_lib/db";

export const onRequestGet = async (ctx: Ctx) => {
  const [inv] = await q(
    ctx,
    "select i.*, c.name as client, c.email as client_email from invoices i join clients c on c.id = i.client_id where i.id = $1",
    [ctx.params.id],
  ).catch(() => []);
  if (!inv) return json({ error: "Not found" }, 404);
  const lines = await q(ctx, "select description, qty, unit_cents from invoice_lines where invoice_id = $1", [ctx.params.id]);
  return json({ ...inv, lines });
};
