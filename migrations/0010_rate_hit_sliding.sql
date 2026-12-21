-- 0010: rate_hit counted fixed calendar minutes, so a burst across a minute boundary got up to 2 x the limit in 60 s
-- (e.g. 10 logins at :59 and 10 more at :00), and the accepted-of-60 series (one a second for 60 s) spans two windows. It now
-- estimates a SLIDING 60 s window: this minute's count + the previous minute's count x the share of that minute still inside
-- the last 60 s. Same signature, same rate_hits rows, same tenant-reset body shape (tenant cleared first, restored once, one RETURN).
-- rate_hit stays gd_fn's, so it is replaced AS gd_fn (the ownership block in 0004), like 0006/0007's create_sandbox_studio.
grant gd_fn to current_user;
grant create on schema app to gd_fn;
set local role gd_fn;
create or replace function app.rate_hit(p_key_hash text, p_limit int) returns boolean
language plpgsql volatile security definer set search_path = app, pg_temp as $$
declare _prev text := current_setting('app.studio_id', true); _ret boolean; n int; p int; f numeric;
begin
  perform set_config('app.studio_id', '', true);
  if p_key_hash is null or p_key_hash !~ '^[0-9a-f]{64}$' or p_limit is null or p_limit not between 1 and 1000 then raise exception 'bad input' using errcode = '22023'; end if;
  insert into app.rate_hits as r (key_hash, window_start, count) values (p_key_hash, date_trunc('minute', now()), 1)
    on conflict (key_hash, window_start) do update set count = r.count + 1 returning r.count into n;
  -- 0010: a sliding 60 s window, estimated from this minute and the last: the previous minute's count weighted by the part of it
  -- that is still inside the last 60 s. Every attempt counts (also refused ones), as before.
  select coalesce(max(x.count), 0) into p from app.rate_hits x
    where x.key_hash = p_key_hash and x.window_start = date_trunc('minute', now()) - interval '1 minute';
  f := extract(epoch from now() - date_trunc('minute', now())) / 60;
  _ret := n + p * (1 - f) <= p_limit;
  perform set_config('app.studio_id', coalesce(_prev, ''), true);
  return _ret;
end $$;
reset role;
revoke create on schema app from gd_fn;
revoke gd_fn from current_user;
