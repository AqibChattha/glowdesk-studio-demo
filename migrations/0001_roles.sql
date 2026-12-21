-- 0001 roles and the app schema (ADR-002).
-- migrate.mjs runs every file as neondb_owner inside one transaction and records it in app.schema_migrations.
-- No role password appears in SQL (pg_stat_statements.track_utility is on, so it would be recorded).
-- gd_owner and gd_app are LOGIN with no password: nobody can log in as them until migrate.mjs --keys sets one through
-- Neon's reset_password API, which the tools allow only on a non-primary branch (rescue, ci).
create role gd_owner login;                 -- owns every table; migrations only, never the app; never BYPASSRLS
create role gd_app   login;                 -- the rescued app: DML under RLS, EXECUTE on the definers, nothing else
create role gd_fn    nologin bypassrls;     -- owns only the SECURITY DEFINER functions (0004); Neon must accept this line
grant gd_owner to current_user;             -- lets neondb_owner SET ROLE gd_owner for DDL
create schema app authorization gd_owner;
grant usage on schema app to gd_app, gd_fn;
alter role gd_app set search_path = app;    -- the app's queries name tables without a schema
-- no function gd_owner ever creates gets PUBLIC EXECUTE (global; a per-schema revoke can't remove a global default)
alter default privileges for role gd_owner revoke execute on functions from public;

set local role gd_owner;
-- the migration history. F10's proof of it is CI's reset and the restore drill; here it only stops a file running twice
-- or an applied file being edited (migrate.mjs compares the sha256).
create table app.schema_migrations (
  version    text primary key check (version ~ '^[0-9]{4}_[a-z0-9_]+$'),
  sha256     text not null check (sha256 ~ '^[0-9a-f]{64}$'),
  applied_at timestamptz not null default now()
);
