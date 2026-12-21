-- 0008: audit_log.user_id was the only tenant reference not enforced in the database. It becomes a COMPOSITE FK
-- (studio_id, user_id) -> users (studio_id, id), so an audit row can only name a user of its own studio. ON DELETE SET NULL (user_id)
-- (column list, PG 15+): deleting a user keeps the trail and clears only user_id; studio_id (NOT NULL) is untouched. A null user_id
-- (MATCH SIMPLE) is allowed, as before. Validated at once: every existing row is written from a session, so it already matches.
-- Applied on rescue first, then on production with --reviewed (ADR-015).
set local role gd_owner;

create index audit_log_user on app.audit_log (studio_id, user_id) where user_id is not null;
alter table app.audit_log add constraint audit_log_user_fk foreign key (studio_id, user_id)
  references app.users (studio_id, id) on delete set null (user_id);
