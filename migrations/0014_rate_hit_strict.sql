-- 0014: 0010's estimate n + p x (1 - f) assumed the previous minute's hits were spread evenly.
-- A burst at that minute's END is undercounted: s4rate (one a second from about :52) got 21 drafts accepted in 60 s against a limit
-- of 20. The rule is now STRICT: this minute's count + the WHOLE previous minute's count <= the limit. Every hit that
-- can fall in any 60 s window ending now lies in those two minutes, so no 60 s window ever holds more than p_limit accepted hits.
-- It over-refuses just after a burst (the safe side for a demo). Every attempt still counts (also refused ones). Same signature,
-- same rate_hits rows, same tenant-reset body shape (tenant cleared first, restored once, one RETURN); replaced AS gd_fn, like 0010.
grant gd_fn to current_user;
grant create on schema app to gd_fn;
set local role gd_fn;
create or replace function app.rate_hit(p_key_hash text, p_limit int) returns boolean
language plpgsql volatile security definer set search_path = app, pg_temp as $$
declare _prev text := current_setting('app.studio_id', true); _ret boolean; n int; p int;
begin
  perform set_config('app.studio_id', '', true);
  if p_key_hash is null or p_key_hash !~ '^[0-9a-f]{64}$' or p_limit is null or p_limit not between 1 and 1000 then raise exception 'bad input' using errcode = '22023'; end if;
  insert into app.rate_hits as r (key_hash, window_start, count) values (p_key_hash, date_trunc('minute', now()), 1)
    on conflict (key_hash, window_start) do update set count = r.count + 1 returning r.count into n;
  -- 0014: strict: this minute + the whole previous minute (0010 weighted the previous minute by (1 - f), which undercounts a
  -- burst at its end). Every attempt counts (also refused ones), as before.
  select coalesce(max(x.count), 0) into p from app.rate_hits x
    where x.key_hash = p_key_hash and x.window_start = date_trunc('minute', now()) - interval '1 minute';
  _ret := n + p <= p_limit;
  perform set_config('app.studio_id', coalesce(_prev, ''), true);
  return _ret;
end $$;
reset role;
revoke create on schema app from gd_fn;
revoke gd_fn from current_user;
