-- 0004 the only cross-tenant paths: six SECURITY DEFINER functions, owned by gd_fn (NOLOGIN, BYPASSRLS).
-- Count: the 4 pre-tenant paths + auth_lookup_seed + purge_expired
-- = 6.
-- Every definer follows the runbook's checklist (ADR-010):
--   plpgsql, VOLATILE, SECURITY DEFINER, `set search_path = app, pg_temp` in the header;
--   the tenant reset in the body: the declare section saves the caller's app.studio_id, the first statement clears it, the last two
--   restore it (NULL becomes '') and RETURN, the only RETURN (RETURN QUERY appends rows and does not exit; an error rolls back
--   to the caller's savepoint or transaction, which reverts set_config too). No app.studio_id in proconfig: PG15+ refuses a
--   header SET of a placeholder without superuser, and Neon has none;
--   inputs validated; the fewest columns returned; PUBLIC EXECUTE revoked (and the global default, 0001); owned by gd_fn.
set local role gd_owner;

-- Login for visitors' sandboxes only: a live sandbox's user. Seeds log in only through auth_lookup_seed; the template has no login.
create function app.auth_lookup(p_email text)
returns table (user_id uuid, studio_id uuid, role text, pw_salt text, pw_hash text)
language plpgsql volatile security definer set search_path = app, pg_temp as $$
#variable_conflict use_column
declare _prev text := current_setting('app.studio_id', true);
begin
  perform set_config('app.studio_id', '', true);
  if p_email is null or length(p_email) > 254 or position('@' in p_email) = 0 then raise exception 'bad input' using errcode = '22023'; end if;
  return query select u.id, u.studio_id, u.role, u.pw_salt, u.pw_hash from app.users u
    join app.studios s on s.id = u.studio_id
    where lower(u.email) = lower(p_email) and s.kind = 'sandbox' and s.expires_at > now() and u.pw_hash <> '!';
  perform set_config('app.studio_id', coalesce(_prev, ''), true);
  return;
end $$;

-- Seed (probe) login: only kind = 'seed' users, and only when sha256(p_key) equals app.probe_keys' hash,
-- compared over all 32 bytes whatever the input (constant time). No stored key, or the wrong key: nothing.
create function app.auth_lookup_seed(p_email text, p_key text)
returns table (user_id uuid, studio_id uuid, role text, pw_salt text, pw_hash text)
language plpgsql volatile security definer set search_path = app, pg_temp as $$
#variable_conflict use_column
declare _prev text := current_setting('app.studio_id', true); _want bytea; _got bytea; _diff int := 0; i int;
begin
  perform set_config('app.studio_id', '', true);
  if p_email is null or length(p_email) > 254 or position('@' in p_email) = 0
     or p_key is null or length(p_key) not between 16 and 256 then raise exception 'bad input' using errcode = '22023'; end if;
  _got := sha256(convert_to(p_key, 'UTF8'));
  select k.key_sha256 into _want from app.probe_keys k where k.id = 1;
  if _want is null then _want := _got; _diff := 1; end if;          -- no key stored: fail, after the same work
  for i in 0..31 loop _diff := _diff | (get_byte(_got, i) # get_byte(_want, i)); end loop;
  if _diff = 0 then
    return query select u.id, u.studio_id, u.role, u.pw_salt, u.pw_hash from app.users u
      join app.studios s on s.id = u.studio_id
      where lower(u.email) = lower(p_email) and s.kind = 'seed' and u.pw_hash <> '!';
  end if;
  perform set_config('app.studio_id', coalesce(_prev, ''), true);
  return;
end $$;

-- A cookie's session id to its tenant: live only if not revoked, within 24 h absolute and 8 h idle, and its studio not expired.
-- last_seen_at and rotation are written by the API as gd_app, under RLS, once the tenant is set (gd_fn has no UPDATE).
create function app.session_load(p_id bytea)
returns table (studio_id uuid, user_id uuid, role text, expires_at timestamptz, rotated_at timestamptz, last_seen_at timestamptz)
language plpgsql volatile security definer set search_path = app, pg_temp as $$
#variable_conflict use_column
declare _prev text := current_setting('app.studio_id', true);
begin
  perform set_config('app.studio_id', '', true);
  if p_id is null or length(p_id) <> 32 then raise exception 'bad input' using errcode = '22023'; end if;
  return query select x.studio_id, x.user_id, x.role, x.expires_at, x.rotated_at, x.last_seen_at from app.sessions x
    join app.studios s on s.id = x.studio_id
    where x.id = p_id and x.revoked_at is null and x.expires_at > now() and x.last_seen_at > now() - interval '8 hours'
      and (s.expires_at is null or s.expires_at > now());
  perform set_config('app.studio_id', coalesce(_prev, ''), true);
  return;
end $$;

-- "Try the demo": clones the template into a new sandbox that expires in 24 h, with one owner login whose
-- PBKDF2 salt and hash the API computed (the password is generated and shown once; it never reaches SQL).
-- Refuses ('busy') when 50 sandboxes are live or this IP hash made 3 in the hour, counted under one advisory lock.
-- Ids are remapped with md5(new studio id || old id), so every composite foreign key lands inside the new tenant;
-- the template's dates move by whole weeks so its "this week" is the visitor's this week.
create function app.create_sandbox_studio(p_key_hash text, p_pw_salt text, p_pw_hash text)
returns table (studio_id uuid, user_id uuid, login text)
language plpgsql volatile security definer set search_path = app, pg_temp as $$
#variable_conflict use_column
declare _prev text := current_setting('app.studio_id', true); v_id uuid; v_user uuid; v_tpl app.studios; v_n int; v_shift interval;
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
      insert into app.studios (name, kind, expires_at) values (v_tpl.name, 'sandbox', now() + interval '24 hours') returning id into v_id;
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

-- F8 counting before auth (ADR-007): the key is already a salted hash; one row per key per minute
create function app.rate_hit(p_key_hash text, p_limit int) returns boolean
language plpgsql volatile security definer set search_path = app, pg_temp as $$
declare _prev text := current_setting('app.studio_id', true); _ret boolean; n int;
begin
  perform set_config('app.studio_id', '', true);
  if p_key_hash is null or p_key_hash !~ '^[0-9a-f]{64}$' or p_limit is null or p_limit not between 1 and 1000 then raise exception 'bad input' using errcode = '22023'; end if;
  insert into app.rate_hits as r (key_hash, window_start, count) values (p_key_hash, date_trunc('minute', now()), 1)
    on conflict (key_hash, window_start) do update set count = r.count + 1 returning r.count into n;
  _ret := n <= p_limit;
  perform set_config('app.studio_id', coalesce(_prev, ''), true);
  return _ret;
end $$;

-- The purge: deletes expired sandboxes; their rows go by ON DELETE CASCADE. Returns how many studios went.
create function app.purge_expired() returns int
language plpgsql volatile security definer set search_path = app, pg_temp as $$
declare _prev text := current_setting('app.studio_id', true); _ret int; n int;
begin
  perform set_config('app.studio_id', '', true);
  delete from app.studios where kind = 'sandbox' and expires_at < now();
  get diagnostics n = row_count;
  _ret := n;
  perform set_config('app.studio_id', coalesce(_prev, ''), true);
  return _ret;
end $$;

do $$ declare f text; begin
  foreach f in array array['app.auth_lookup(text)', 'app.auth_lookup_seed(text,text)', 'app.session_load(bytea)',
                           'app.create_sandbox_studio(text,text,text)', 'app.rate_hit(text,int)', 'app.purge_expired()'] loop
    execute 'revoke all on function ' || f || ' from public';
    execute 'grant execute on function ' || f || ' to gd_app';
  end loop; end $$;

-- Ownership: the move to gd_fn runs as neondb_owner, which must be a member of the new owner, and the new
-- owner needs CREATE on the schema for the moment of the move. Both are taken back at once.
reset role;
grant gd_fn to current_user;
grant create on schema app to gd_fn;
alter function app.auth_lookup(text)                   owner to gd_fn;
alter function app.auth_lookup_seed(text,text)         owner to gd_fn;
alter function app.session_load(bytea)                 owner to gd_fn;
alter function app.create_sandbox_studio(text,text,text) owner to gd_fn;
alter function app.rate_hit(text,int)                  owner to gd_fn;
alter function app.purge_expired()                     owner to gd_fn;
revoke create on schema app from gd_fn;
revoke gd_fn from current_user;
