-- 0012: indexes for keyset pagination (ADR-012), each leading with studio_id (every tenant query filters on it first).
--   clients:  the list orders by (name, id) and pages on (name, id) > the cursor's: (studio_id, name, id) replaces clients_studio
--             (studio_id, name), its prefix, so there is one index to keep, not two.
--   invoices: the list orders by (issued_at desc, id desc) and pages on (issued_at, id) < the cursor's: (studio_id, issued_at, id)
--             (scanned backwards) replaces invoices_studio (studio_id, issued_at), its prefix.
-- The week view and the reports already have theirs: bookings_studio (studio_id, starts_at) serves the range (the report joins
-- bookings on studio_id = staff's studio_id too; the composite FK makes that always true, so it changes no row).
-- Plain CREATE/DROP INDEX inside migrate.mjs's transaction: the tables hold hundreds of rows (seed + sandboxes), a brief lock is fine.
-- Applied on rescue first, then on production with --reviewed (ADR-015).
set local role gd_owner;

create index clients_studio_keyset on app.clients (studio_id, name, id);
drop index app.clients_studio;
create index invoices_studio_keyset on app.invoices (studio_id, issued_at, id);
drop index app.invoices_studio;

reset role;
