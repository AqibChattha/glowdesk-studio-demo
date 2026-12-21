-- 0007 fixes 0006's baseline (found by definerprobe D3 on rescue, 12 Dec): the clone also adds the sandbox's own owner user,
-- which 0006's baseline did not count, so the 200th new row was refused. The baseline now includes that user (1 row, and its
-- email + name bytes). Only the marked lines differ from 0006's create_sandbox_studio. Replaced as gd_fn (the ownership block in 0004).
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
      v_id := gen_random_uuid();                                        -- 0007: the id first, so the baseline can count the owner user
      insert into app.studios (id, name, kind, expires_at, base_rows, base_text)
        values (v_id, v_tpl.name, 'sandbox', now() + interval '24 hours', v_base.n_rows + 1,
                v_base.n_text + octet_length('demo-' || v_id || '@glowdesk-studio.test') + octet_length('Demo owner'));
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
