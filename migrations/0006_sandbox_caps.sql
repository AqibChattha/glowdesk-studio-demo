-- 0006 (F8, ADR-007): the per-sandbox caps. A sandbox may add at most 200 rows and 64 KB of text above its clone.
-- Enforced twice: by this trigger (any INSERT or UPDATE, so also a direct INSERT as gd_app), and by the API, which turns the
-- trigger's SQLSTATE 54000 into a 422.
-- No counter that gd_app could reset: the trigger RECOUNTS the sandbox's own rows (which gd_app sees under RLS, tenant = the
-- sandbox) and compares them with the baseline create_sandbox_studio records in the studios row at clone time (gd_app has no
-- UPDATE on studios). The definer's own clone is skipped (current_user = gd_fn). Seeds and the template are not capped.
-- Rows counted: users, staff, shifts, services, clients, bookings, invoices, invoice_lines, reminders (not sessions or audit_log,
-- which the app writes itself). Text: the free-text columns (names, emails, phones, notes, titles, descriptions), in bytes.
set local role gd_owner;

alter table app.studios add column base_rows int not null default 0, add column base_text bigint not null default 0;

-- a sandbox's size (or the template's): rows and text bytes across the capped tables. SECURITY INVOKER: what it counts is what
-- the caller may see (gd_app: its own tenant; gd_fn: any studio).
create function app.sandbox_usage(p_studio uuid) returns table (n_rows bigint, n_text bigint)
language sql stable set search_path = app, pg_temp as $$
  select sum(r)::bigint, sum(t)::bigint from (
    select count(*)::bigint r, coalesce(sum(octet_length(x.email) + octet_length(x.name)), 0)::bigint t from app.users x where x.studio_id = p_studio
    union all
    select count(*)::bigint r, coalesce(sum(octet_length(x.name) + octet_length(x.title)), 0)::bigint t from app.staff x where x.studio_id = p_studio
    union all
    select count(*)::bigint r, coalesce(sum(0), 0)::bigint t from app.shifts x where x.studio_id = p_studio
    union all
    select count(*)::bigint r, coalesce(sum(octet_length(x.name)), 0)::bigint t from app.services x where x.studio_id = p_studio
    union all
    select count(*)::bigint r, coalesce(sum(octet_length(x.name) + octet_length(x.email) + octet_length(x.phone) + octet_length(x.notes)), 0)::bigint t from app.clients x where x.studio_id = p_studio
    union all
    select count(*)::bigint r, coalesce(sum(0), 0)::bigint t from app.bookings x where x.studio_id = p_studio
    union all
    select count(*)::bigint r, coalesce(sum(0), 0)::bigint t from app.invoices x where x.studio_id = p_studio
    union all
    select count(*)::bigint r, coalesce(sum(octet_length(x.description)), 0)::bigint t from app.invoice_lines x where x.studio_id = p_studio
    union all
    select count(*)::bigint r, coalesce(sum(0), 0)::bigint t from app.reminders x where x.studio_id = p_studio
  ) u
$$;

-- the trigger: BEFORE INSERT OR UPDATE on every capped table
create function app.sandbox_cap() returns trigger
language plpgsql volatile set search_path = app, pg_temp as $$
declare s record; u record; r jsonb := to_jsonb(new); o jsonb; d_rows int; d_text bigint;
begin
  if current_user = 'gd_fn' then return new; end if;                        -- the definer's clone
  select st.kind, st.base_rows, st.base_text into s from app.studios st where st.id = new.studio_id;
  if s.kind is distinct from 'sandbox' then return new; end if;              -- seeds, the template (or a row the caller can't see)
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
    raise exception 'sandbox cap: at most 200 new rows' using errcode = '54000';
  end if;
  if u.n_text + d_text - s.base_text > 65536 then
    raise exception 'sandbox cap: at most 64 KB of text' using errcode = '54000';
  end if;
  return new;
end $$;

do $$ declare t text; begin
  foreach t in array array['users', 'staff', 'shifts', 'services', 'clients', 'bookings', 'invoices', 'invoice_lines', 'reminders'] loop
    execute format('create trigger %1$s_sandbox_cap before insert or update on app.%1$I for each row execute function app.sandbox_cap()', t);
  end loop; end $$;
-- not definers: plain invoker functions, so EXECUTE is granted explicitly (0001 removed the PUBLIC default for gd_owner)
grant execute on function app.sandbox_usage(uuid) to gd_app, gd_fn;
grant execute on function app.sandbox_cap() to gd_app, gd_fn;

-- create_sandbox_studio, now recording the baseline (only the two marked lines differ from 0004). It stays gd_fn's, so it is
-- replaced AS gd_fn (the ownership block in 0004); the tenant-reset body shape and the catalog are unchanged.
reset role;
grant gd_fn to current_user;
grant create on schema app to gd_fn;
set local role gd_fn;
create or replace function app.create_sandbox_studio(p_key_hash text, p_pw_salt text, p_pw_hash text)
returns table (studio_id uuid, user_id uuid, login text)
language plpgsql volatile security definer set search_path = app, pg_temp as $$
#variable_conflict use_column
declare _prev text := current_setting('app.studio_id', true); v_id uuid; v_user uuid; v_tpl app.studios; v_n int; v_shift interval; v_base record;
begin
  perform set_config('app.studio_id', '', true);
  if p_key_hash is null or p_key_hash !~ '^[0-9a-f]{64}$' or p_pw_salt is null or p_pw_salt !~ '^[0-9a-f]{32}$'
     or p_pw_hash is null or p_pw_hash !~ '^[0-9a-f]{64}$' then raise exception 'bad input' using errcode = '22023'; end if;
  perform pg_advisory_xact_lock(hashtext('glowdesk.sandbox_cap'));
  select * into v_tpl from app.studios s where s.kind = 'template' order by s.created_at limit 1;
  if v_tpl.id is null then raise exception 'no template studio' using errcode = '55000'; end if;
  if (select count(*) from app.studios s where s.kind = 'sandbox' and s.expires_at > now()) >= 50 then
    return query select null::uuid, null::uuid, 'busy'::text;                         -- no early exit
  else
    insert into app.rate_hits as r (key_hash, window_start, count) values ('sbx:' || p_key_hash, date_trunc('hour', now()), 1)
      on conflict (key_hash, window_start) do update set count = r.count + 1 returning r.count into v_n;
    if v_n > 3 then
      return query select null::uuid, null::uuid, 'busy'::text;
    else
      v_shift := date_trunc('week', now()) - date_trunc('week', v_tpl.created_at);
      select * into v_base from app.sandbox_usage(v_tpl.id);           -- the clone's size is the baseline; caps count above it
      insert into app.studios (name, kind, expires_at, base_rows, base_text) values (v_tpl.name, 'sandbox', now() + interval '24 hours', v_base.n_rows, v_base.n_text) returning id into v_id;
      insert into app.staff (id, studio_id, name, title, color)
        select md5(v_id::text || t.id::text)::uuid, v_id, t.name, t.title, t.color from app.staff t where t.studio_id = v_tpl.id;
      insert into app.shifts (id, studio_id, staff_id, weekday, starts, ends)
        select md5(v_id::text || t.id::text)::uuid, v_id, md5(v_id::text || t.staff_id::text)::uuid, t.weekday, t.starts, t.ends
        from app.shifts t where t.studio_id = v_tpl.id;
      insert into app.services (id, studio_id, name, minutes, price_cents)
        select md5(v_id::text || t.id::text)::uuid, v_id, t.name, t.minutes, t.price_cents from app.services t where t.studio_id = v_tpl.id;
      insert into app.clients (id, studio_id, name, email, phone, notes)
        select md5(v_id::text || t.id::text)::uuid, v_id, t.name, t.email, t.phone, t.notes from app.clients t where t.studio_id = v_tpl.id;
      insert into app.bookings (id, studio_id, client_id, staff_id, service_id, starts_at, status)
        select md5(v_id::text || t.id::text)::uuid, v_id, md5(v_id::text || t.client_id::text)::uuid,
               md5(v_id::text || t.staff_id::text)::uuid, md5(v_id::text || t.service_id::text)::uuid, t.starts_at + v_shift, t.status
        from app.bookings t where t.studio_id = v_tpl.id;
      insert into app.invoices (id, studio_id, client_id, booking_id, number, total_cents, status, issued_at)
        select md5(v_id::text || t.id::text)::uuid, v_id, md5(v_id::text || t.client_id::text)::uuid,
               case when t.booking_id is null then null else md5(v_id::text || t.booking_id::text)::uuid end,
               t.number, t.total_cents, t.status, t.issued_at + v_shift
        from app.invoices t where t.studio_id = v_tpl.id;
      insert into app.invoice_lines (id, studio_id, invoice_id, description, qty, unit_cents)
        select md5(v_id::text || t.id::text)::uuid, v_id, md5(v_id::text || t.invoice_id::text)::uuid, t.description, t.qty, t.unit_cents
        from app.invoice_lines t where t.studio_id = v_tpl.id;
      insert into app.reminders (id, studio_id, booking_id, channel, status, send_at)
        select md5(v_id::text || t.id::text)::uuid, v_id, md5(v_id::text || t.booking_id::text)::uuid, t.channel, t.status, t.send_at + v_shift
        from app.reminders t where t.studio_id = v_tpl.id;
      insert into app.users (studio_id, email, name, role, pw_salt, pw_hash)
        values (v_id, 'demo-' || v_id || '@glowdesk-studio.test', 'Demo owner', 'owner', p_pw_salt, p_pw_hash) returning id into v_user;
      return query select v_id, v_user, 'demo-' || v_id || '@glowdesk-studio.test';
    end if;
  end if;
  perform set_config('app.studio_id', coalesce(_prev, ''), true);
  return;
end $$;
reset role;
revoke create on schema app from gd_fn;
revoke gd_fn from current_user;
