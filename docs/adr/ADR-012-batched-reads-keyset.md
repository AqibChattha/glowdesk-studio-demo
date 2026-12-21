# ADR-012: Batched reads and keyset pagination; the query count only for the probe key

**Status:** accepted, 12 Dec 2026. Ships with migration `0012_keyset_indexes.sql`.

## Context
- **On the `before` build (case study F5):** the calendar's week view ran 1 list query plus 1 joined select per booking, so 26 to 28 queries for 25 to 27 bookings. Each report ran 1 staff query plus 1 aggregate per staff member (15 to 16 queries).
- **The lists were unbounded, or cut silently:** clients stopped at `limit 200` (one seed studio has 209, so 9 clients could not be shown), and invoices stopped at `limit 100`.
- **The `X-Query-Count` header** was switched on by a `QUERY_COUNT=1` environment value. On a public host it would be shown to every visitor, so there could be no public "after" number.

## Decision
1. **Week view:** one query for the range, joined to clients, services and staff: `where b.studio_id = $1 and starts_at in [from, to + 1 day)`, ordered by `(starts_at, id)`.
   - The range must be two `YYYY-MM-DD` dates 0 to 62 days apart, or the answer is 400. So one request can't pull a year.
2. **Reports:** one grouped aggregate per report.
   - `staff left join bookings left join services`, with `group by st.id, st.name order by st.name, st.id`.
   - The LEFT JOINs keep a staff member with no bookings (all zeros), as before.
   - The join also matches `b.studio_id = st.studio_id`. The composite FK `(studio_id, staff_id)` makes that always true, and it lets `bookings_studio (studio_id, starts_at)` serve the 30-day range.
3. **Keyset pagination, 50 a page,** for clients `(name, id)` and invoices `(issued_at desc, id desc)`.
   - The cursor is the last row's id. Anything that isn't a uuid gets 400.
   - The next page compares the sort key with that row's own key, in a subquery of the same statement. That is exact: there is no timestamp rounding in a token.
   - A cursor row that is gone, or that belongs to another studio, gets 400 "The list changed. Start again from the first page." The subquery carries the tenant filter too, so a foreign id never matches.
   - The body stays a plain array. The next cursor is in the `X-Next-Cursor` header, present only when there is more. The UI gets "Load more" on both lists.
4. **Indexes (0012), each leading with `studio_id`:** `(studio_id, name, id)` and `(studio_id, issued_at, id)` replace their prefixes, so each table keeps one index, not two. The week view and the reports use the existing `bookings_studio`.
5. **`X-Query-Count` only for the probe key.**
   - The middleware hashes the request's `x-probe-key` (SHA-256, reading at most 256 characters) and compares it in constant time with the `PROBE_KEY_SHA256` binding. That binding is a Pages secret holding only the hash.
   - The check runs no database query and adds nothing to the count.
   - With no key, a wrong key or no binding, the header is absent.
   - `QUERY_COUNT` is no longer read. It stays only in the frozen `before` build.

## Options not taken
- **Offset pagination:** pages drift when rows are added, and the cost grows with the offset. Keyset has neither problem.
- **An opaque cursor holding (sort key, id):** it would need encoding and signing. The id with a same-statement lookup is simpler and exact.
- **A JSON envelope (`{ rows, next }`):** it would change every caller and the probes, for no gain. The header carries the cursor instead.
- **Keeping `QUERY_COUNT=1` on previews only:** the public "after" number needs the header on production, and the key is what keeps it private.

## Cost
- One more index build in 0012 (two created, two dropped), on tables of hundreds of rows.
- The week view's 62-day limit is new behaviour. The calendar asks for 7 days.
- A client list over 50 now takes "Load more" clicks, where it used to show up to 200 at once (and silently dropped the rest).
- A page after the first runs a cursor check and the page query in one transaction.

## Proof
- **CI on every push to main:**
  - the API tests (`test/api.test.mjs`): 50 a page with a cursor, bad and foreign cursors → 400, prefix search;
  - the unit tests (`test/unit.test.mjs`): the key-only `X-Query-Count` (right key → header; no key or a wrong key → none).
- **Live:** the case study's F5, up to 28 database trips for a week view before and up to 2 after, measured on the public host with the probe key: https://hire.aqibchattha.com/samples/glowdesk-studio
