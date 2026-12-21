-- 0003 F1 isolation (ADR-003): FORCE RLS with the fail-closed policy on every table with a tenant, and the grants.
-- Fail closed: with app.studio_id unset or '' the policy reads NULL, so every row is filtered and every write is refused.
-- The tenant is set only by the API, from the server-side session, as the first statement of the request's one transaction.
set local role gd_owner;

do $$ declare t text; begin
  foreach t in array array['users', 'sessions', 'staff', 'shifts', 'services', 'clients', 'bookings', 'invoices',
                           'invoice_lines', 'reminders', 'audit_log'] loop
    execute format('alter table app.%I enable row level security', t);
    execute format('alter table app.%I force row level security', t);          -- the owner is bound too
    execute format($p$create policy %1$s_tenant on app.%1$I
      using      (studio_id = nullif(current_setting('app.studio_id', true), '')::uuid)
      with check (studio_id = nullif(current_setting('app.studio_id', true), '')::uuid)$p$, t);
  end loop; end $$;

-- studios has no studio_id column: its tenant is its own id. With RLS, gd_app sees only its own studio's row (its name),
-- never the list of tenants. Cross-tenant reads of studios happen only inside the definers (gd_fn, BYPASSRLS).
alter table app.studios enable row level security;
alter table app.studios force row level security;
create policy studios_tenant on app.studios
  using      (id = nullif(current_setting('app.studio_id', true), '')::uuid)
  with check (id = nullif(current_setting('app.studio_id', true), '')::uuid);

-- events is a platform table (the F9 feed) but carries a studio_id, so it is under RLS as well: gd_app may only write
-- events for its own tenant or for none (null, e.g. a failed login). No SELECT policy: gd_app cannot read the feed.
alter table app.events enable row level security;
alter table app.events force row level security;
create policy events_write on app.events for insert to gd_app
  with check (studio_id is null or studio_id = nullif(current_setting('app.studio_id', true), '')::uuid);

-- gd_app: DML on the tenant tables, INSERT on events, EXECUTE on the definers (0004). Nothing else: no DDL, no
-- TRUNCATE, no grant at all on rate_hits, probe_keys or schema_migrations.
grant select, insert, update, delete on app.users, app.sessions, app.staff, app.shifts, app.services, app.clients,
  app.bookings, app.invoices, app.invoice_lines, app.reminders to gd_app;
grant select, insert on app.audit_log to gd_app;          -- the audit trail is append-only for the app
grant select on app.studios to gd_app;                    -- its own row only (the policy above)
grant insert on app.events to gd_app;

-- gd_fn: only what the definers touch. SELECT to read across tenants (login, sessions, the template), INSERT to
-- clone the template into a sandbox, DELETE on studios only (the purge; children go by ON DELETE CASCADE), and rate_hits.
-- No UPDATE or DELETE on a tenant table.
grant select on app.studios, app.users, app.sessions, app.staff, app.shifts, app.services, app.clients, app.bookings,
  app.invoices, app.invoice_lines, app.reminders, app.probe_keys to gd_fn;
grant insert on app.studios, app.users, app.staff, app.shifts, app.services, app.clients, app.bookings, app.invoices,
  app.invoice_lines, app.reminders to gd_fn;
grant delete on app.studios to gd_fn;
grant select, insert, update on app.rate_hits to gd_fn;
