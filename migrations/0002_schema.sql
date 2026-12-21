-- 0002 the full schema: every table, owned by gd_owner, in schema app.
-- Every tenant table: studio_id uuid not null, ON DELETE CASCADE from studios (the sandbox purge deletes only the studio row),
-- an index that leads with studio_id, and unique (studio_id, id) so that every reference to another tenant row is a COMPOSITE
-- foreign key (studio_id, x_id). Between tenant rows, only true children cascade (a session with its user, a shift with its
-- staff member, an invoice line with its invoice, a reminder with its booking); a booking's client, staff member or service, and
-- an invoice's client or booking, are NO ACTION, so deleting a staff member who has bookings is refused, not a silent loss.
-- (NO ACTION is checked at the end of the statement, so the purge's cascade from studios still removes everything at once.) That makes a cross-tenant reference impossible in the database itself: a foreign-key check
-- runs without RLS, so a plain FK would accept studio B's client id in studio A's booking (a write with B's ids).
set local role gd_owner;

create table app.studios (
  id         uuid primary key default gen_random_uuid(),
  name       text not null default '' check (length(name) <= 80),
  kind       text not null check (kind in ('seed', 'template', 'sandbox')),
  created_at timestamptz not null default now(),
  expires_at timestamptz,
  check (kind <> 'sandbox' or expires_at is not null)          -- every sandbox expires (24 h, set by create_sandbox_studio)
);
create index studios_sandbox_live on app.studios (expires_at) where kind = 'sandbox';

create table app.users (
  id         uuid not null default gen_random_uuid() primary key,
  studio_id  uuid not null references app.studios (id) on delete cascade,
  email      text not null check (length(email) between 3 and 254 and position('@' in email) > 1),
  name       text not null default '' check (length(name) <= 80),
  role       text not null check (role in ('owner', 'staff', 'front_desk')),
  pw_salt    text not null check (pw_salt ~ '^[0-9a-f]{32}$' or pw_salt = '!'),     -- '!' = no password login
  pw_hash    text not null check (pw_hash ~ '^[0-9a-f]{64}$' or pw_hash = '!'),
  created_at timestamptz not null default now(),
  unique (studio_id, id)
);
create unique index users_email_uq on app.users (lower(email));   -- D5: one email, one studio, across all tenants
create index users_studio on app.users (studio_id);

-- server-side sessions (F2, ADR-004): the cookie carries id.HMAC; the row decides
create table app.sessions (
  id           bytea primary key check (length(id) = 32),
  studio_id    uuid not null references app.studios (id) on delete cascade,
  user_id      uuid not null,
  role         text not null check (role in ('owner', 'staff', 'front_desk')),
  created_at   timestamptz not null default now(),
  expires_at   timestamptz not null,                             -- absolute: created_at + 24 h
  last_seen_at timestamptz not null default now(),               -- idle: dead after 8 h without a request
  rotated_at   timestamptz not null default now(),               -- rotation: at login, on a role change, hourly
  revoked_at   timestamptz,                                      -- logout
  foreign key (studio_id, user_id) references app.users (studio_id, id) on delete cascade
);
create index sessions_studio on app.sessions (studio_id, user_id);

create table app.staff (
  id        uuid not null default gen_random_uuid() primary key,
  studio_id uuid not null references app.studios (id) on delete cascade,
  name      text not null check (length(name) between 1 and 80),
  title     text not null default 'Stylist' check (length(title) <= 60),
  color     text not null default '#E2601F' check (color ~ '^#[0-9A-Fa-f]{6}$'),
  unique (studio_id, id)
);
create index staff_studio on app.staff (studio_id);

create table app.shifts (
  id        uuid not null default gen_random_uuid() primary key,
  studio_id uuid not null references app.studios (id) on delete cascade,
  staff_id  uuid not null,
  weekday   int  not null check (weekday between 0 and 6),
  starts    time not null,
  ends      time not null check (ends > starts),
  foreign key (studio_id, staff_id) references app.staff (studio_id, id) on delete cascade
);
create index shifts_studio on app.shifts (studio_id, staff_id);

create table app.services (
  id          uuid not null default gen_random_uuid() primary key,
  studio_id   uuid not null references app.studios (id) on delete cascade,
  name        text not null check (length(name) between 1 and 80),
  minutes     int  not null check (minutes between 5 and 600),
  price_cents int  not null check (price_cents between 0 and 10000000),
  unique (studio_id, id)
);
create index services_studio on app.services (studio_id);

create table app.clients (
  id         uuid not null default gen_random_uuid() primary key,
  studio_id  uuid not null references app.studios (id) on delete cascade,
  name       text not null check (length(name) between 1 and 80),
  email      text not null default '' check (length(email) <= 254),
  phone      text not null default '' check (length(phone) <= 40),
  notes      text not null default '' check (length(notes) <= 4000),   -- F7: stored as typed, rendered as text
  created_at timestamptz not null default now(),
  unique (studio_id, id)
);
create index clients_studio on app.clients (studio_id, name);

create table app.bookings (
  id         uuid not null default gen_random_uuid() primary key,
  studio_id  uuid not null references app.studios (id) on delete cascade,
  client_id  uuid not null,
  staff_id   uuid not null,
  service_id uuid not null,
  starts_at  timestamptz not null,
  status     text not null default 'booked' check (status in ('booked', 'completed', 'cancelled', 'no-show')),
  unique (studio_id, id),
  foreign key (studio_id, client_id)  references app.clients  (studio_id, id),
  foreign key (studio_id, staff_id)   references app.staff    (studio_id, id),
  foreign key (studio_id, service_id) references app.services (studio_id, id)
);
create index bookings_studio on app.bookings (studio_id, starts_at);

create table app.invoices (
  id          uuid not null default gen_random_uuid() primary key,
  studio_id   uuid not null references app.studios (id) on delete cascade,
  client_id   uuid not null,
  booking_id  uuid,                                              -- MATCH SIMPLE: a null booking_id is not checked
  number      int  not null check (number > 0),
  total_cents int  not null default 0 check (total_cents >= 0),
  status      text not null default 'open' check (status in ('open', 'paid', 'void')),
  issued_at   timestamptz not null default now(),
  unique (studio_id, id),
  unique (studio_id, number),
  foreign key (studio_id, client_id)  references app.clients  (studio_id, id),
  foreign key (studio_id, booking_id) references app.bookings (studio_id, id)
);
create index invoices_studio on app.invoices (studio_id, issued_at);

create table app.invoice_lines (
  id          uuid not null default gen_random_uuid() primary key,
  studio_id   uuid not null references app.studios (id) on delete cascade,
  invoice_id  uuid not null,
  description text not null check (length(description) between 1 and 200),
  qty         int  not null default 1 check (qty between 1 and 1000),
  unit_cents  int  not null check (unit_cents between 0 and 10000000),
  foreign key (studio_id, invoice_id) references app.invoices (studio_id, id) on delete cascade
);
create index invoice_lines_studio on app.invoice_lines (studio_id, invoice_id);

create table app.reminders (
  id         uuid not null default gen_random_uuid() primary key,
  studio_id  uuid not null references app.studios (id) on delete cascade,
  booking_id uuid not null,
  channel    text not null default 'sms' check (channel in ('sms', 'email')),
  status     text not null default 'stubbed' check (status = 'stubbed'),   -- nothing is ever sent
  send_at    timestamptz not null,
  foreign key (studio_id, booking_id) references app.bookings (studio_id, id) on delete cascade
);
create index reminders_studio on app.reminders (studio_id, send_at);

create table app.audit_log (
  id        bigint generated always as identity primary key,
  studio_id uuid not null references app.studios (id) on delete cascade,
  user_id   uuid,
  action    text not null check (length(action) between 1 and 60),
  target    text not null default '' check (length(target) <= 200),
  at        timestamptz not null default now()
);
create index audit_log_studio on app.audit_log (studio_id, at);

-- platform tables
-- the error feed for F9. No PII in msg; never an IP (D3)
create table app.events (
  id        bigint generated always as identity primary key,
  at        timestamptz not null default now(),
  level     text not null check (level in ('info', 'warn', 'error')),
  route     text not null default '' check (length(route) <= 120),
  studio_id uuid,
  msg       text not null default '' check (length(msg) <= 500)
);
create index events_at on app.events (at);

-- F8 (ADR-007): keys are a salted SHA-256 of the IP (or 'sbx:' + one, for the sandbox cap); never a raw IP (D3)
create table app.rate_hits (
  key_hash     text not null check (key_hash ~ '^(sbx:)?[0-9a-f]{64}$'),
  window_start timestamptz not null,
  count        int not null check (count >= 0),
  primary key (key_hash, window_start)
);

-- seed (probe) users log in only with PROBE_KEY. Only its SHA-256 is stored, and only gd_fn can read it.
create table app.probe_keys (
  id         smallint primary key default 1 check (id = 1),
  key_sha256 bytea not null check (length(key_sha256) = 32),
  set_at     timestamptz not null default now()
);
