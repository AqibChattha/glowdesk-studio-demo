-- 0009 fixes three issues found in 0006/0007, as one new migration (0006/0007 stay as applied):
--   1.   the cap was not concurrency-safe: N parallel writes to a sandbox at 199 rows could each pass the recount (READ COMMITTED)
--        and end at 199 + N. sandbox_cap now takes a per-sandbox transaction advisory lock before it counts, so writes to ONE
--        sandbox serialise at the trigger and each recount sees the previous writer's committed rows. Other studios never lock.
--   2.   the trigger raises its own SQLSTATE GD001 (not the generic 54000 program_limit_exceeded, which Postgres raises for other
--        things); the middleware maps only GD001 to the 422.
--   3.   the EXECUTE grants on the trigger function are revoked (a trigger function's EXECUTE is not checked for the writer).
-- The trigger count (exactly 9 enabled cap triggers) is a definerprobe catalog check, not DDL. sandbox_usage is unchanged.
set local role gd_owner;

create or replace function app.sandbox_cap() returns trigger
language plpgsql volatile set search_path = app, pg_temp as $$
declare s record; u record; r jsonb := to_jsonb(new); o jsonb; d_rows int; d_text bigint;
begin
  if current_user = 'gd_fn' then return new; end if;                        -- the definer's clone
  select st.kind, st.base_rows, st.base_text into s from app.studios st where st.id = new.studio_id;
  if s.kind is distinct from 'sandbox' then return new; end if;              -- seeds, the template (or a row the caller can't see)
  -- one writer per sandbox at a time. Held to the end of the transaction, so a parallel request waits here and then
  -- recounts WITH the rows the first one committed (READ COMMITTED takes a new snapshot per statement). Only sandboxes lock.
  perform pg_advisory_xact_lock(hashtext('gd_sandbox_cap'), hashtext(new.studio_id::text));
  select * into u from app.sandbox_usage(new.studio_id);
  d_rows := case when tg_op = 'INSERT' then 1 else 0 end;
  d_text := case tg_table_name
    when 'users' then coalesce(octet_length(r ->> 'email'), 0) + coalesce(octet_length(r ->> 'name'), 0)
    when 'staff' then coalesce(octet_length(r ->> 'name'), 0) + coalesce(octet_length(r ->> 'title'), 0)
    when 'shifts' then 0
    when 'services' then coalesce(octet_length(r ->> 'name'), 0)
    when 'clients' then coalesce(octet_length(r ->> 'name'), 0) + coalesce(octet_length(r ->> 'email'), 0) + coalesce(octet_length(r ->> 'phone'), 0) + coalesce(octet_length(r ->> 'notes'), 0)
    when 'bookings' then 0
    when 'invoices' then 0
    when 'invoice_lines' then coalesce(octet_length(r ->> 'description'), 0)
    when 'reminders' then 0
    else 0 end;
  if tg_op = 'UPDATE' then
    o := to_jsonb(old); r := o;
    d_text := d_text - case tg_table_name
    when 'users' then coalesce(octet_length(r ->> 'email'), 0) + coalesce(octet_length(r ->> 'name'), 0)
    when 'staff' then coalesce(octet_length(r ->> 'name'), 0) + coalesce(octet_length(r ->> 'title'), 0)
    when 'shifts' then 0
    when 'services' then coalesce(octet_length(r ->> 'name'), 0)
    when 'clients' then coalesce(octet_length(r ->> 'name'), 0) + coalesce(octet_length(r ->> 'email'), 0) + coalesce(octet_length(r ->> 'phone'), 0) + coalesce(octet_length(r ->> 'notes'), 0)
    when 'bookings' then 0
    when 'invoices' then 0
    when 'invoice_lines' then coalesce(octet_length(r ->> 'description'), 0)
    when 'reminders' then 0
      else 0 end;
  end if;
  if u.n_rows + d_rows - s.base_rows > 200 then
    raise exception 'sandbox cap: at most 200 new rows' using errcode = 'GD001';
  end if;
  if u.n_text + d_text - s.base_text > 65536 then
    raise exception 'sandbox cap: at most 64 KB of text' using errcode = 'GD001';
  end if;
  return new;
end $$;

revoke execute on function app.sandbox_cap() from gd_app, gd_fn;
