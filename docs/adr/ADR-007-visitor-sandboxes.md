# ADR-007: Visitor sandboxes from a template; capped; generated logins; no visitor signup

**Status:** accepted, 11 Dec 2026; updated 12 Dec 2026.

## Context
Visitors must be able to try a real, writable app:
- without seeing each other's data;
- without real personal data entering the product;
- without a bot being able to fill the free database.

## Decision
- **"Try the demo"** calls `create_sandbox_studio()`. It clones the template studio (about 40 clients and 300 bookings) into a new tenant with a **generated** login (`demo-<id>@glowdesk-studio.test`).
- **No visitor signup.** No real names, phones or emails are stored, and the UI says "Sample app · don't enter real data".
- **Sandbox caps:**
  - **50 live sandboxes.** The count includes only `expires_at > now()`.
  - **A 24 h lifetime.** Expired sandboxes are purged lazily by the next visitor (ADR-011).
  - **At most 3 new sandboxes per IP hash per hour.**
  - **At most 200 new rows and 64 KB of text per sandbox.** A trigger on all 9 tenant tables enforces this. It takes a per-sandbox advisory lock, so parallel requests can't overshoot. It raises the custom SQLSTATE `GD001`, which the API maps to 422 "studio full".
- **Request limits:**
  - **Logins:** at most 10 a minute per IP hash. The 11th in a burst gets 429.
  - **AI drafts:** at most 20 a minute per user.
  - **`rate_hit` is strict** (migration 0014): this minute's hits plus all of the previous minute's must stay within the limit. So no 60-second window ever holds more than the limit.
- **Seed studios** (3 studios, about 2,000 bookings) exist for probes and load tests. They can log in only with the probe key (ADR-016).
- **No raw IPs are stored.** The rate key is `sha256(RATE_SALT || ip)`, and the salt is rotated daily.

## Options not taken
- **One shared demo tenant:** visitors would see each other's edits and could deface it.
- **A read-only demo:** visitors could not try writes, or see them scoped to their own studio.
- **Real signup:** it would let real personal data in.
- **Calendar-minute counting:** it accepted up to 20 logins in 5 s across a minute boundary.
- **A sliding estimate** (migration 0010): it undercounted when the previous minute's hits clustered at its end.

## Cost
- On a busy day, the 51st visitor gets "busy, try later".
- A clone costs about 350 inserts.
- After a full burst of requests, the next one can wait up to about 61 s.

## Proof
- **CI on every push to main:**
  - P-DEFINER part 5 (`ci/probes/definerprobe.mjs`): a clone's row counts equal the template's, nothing outside the new id changes, and the answer is `busy` at 50 live or at the 4th sandbox per IP hash in an hour;
  - P-DEFINER part 6: a database scan for IP-shaped values;
  - the API tests (`test/api.test.mjs`): 10 logins a minute and then 429, and `demo/start` creating an isolated sandbox whose generated login works.
- **The case study's F8:** 60 of 60 rapid wrong-password tries got through before; all but 10 of 60 are stopped in the automatic checks: https://hire.aqibchattha.com/samples/glowdesk-studio
