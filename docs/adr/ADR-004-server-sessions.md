# ADR-004: Server-side sessions with an HMAC-signed id; expiry and rotation

**Status:** accepted, 11 Dec 2026.

## Context
The `before` build keeps `{studioId, role}` in `localStorage`, and the API trusts it (case study F2). A stateless signed cookie would fix the trust, but it can't be revoked before it expires.

## Decision
- **The session:** a random 32-byte id in a `sessions` row (`studio_id`, `user_id`, `role`, `expires_at`, `rotated_at`, `revoked_at`).
- **The cookie:** `gd_s=<id>.<HMAC-SHA256(id, SESSION_SECRET)>`, `HttpOnly; Secure; SameSite=Lax; Path=/`. The HMAC rejects forged ids before any database call.
- **Expiry:** 8 h idle, 24 h absolute.
- **Rotation:** at login, on a role change and after every hour of use. Logout revokes the row.
- **CSRF:** mutating routes require JSON and a same-origin `Origin`.
- **Passwords:** PBKDF2-SHA-256 with 100,000 iterations, the most the Workers runtime allows.

## Options not taken
- **A stateless JWT or signed cookie:** no revocation, and rotation would need a deny-list anyway.
- **A third-party auth provider:** a new external account and vendor, and it would hide the very fix the case study shows.

## Cost
One extra database read per request (the session load), done in the same round trip as the tenant setup.

## Proof
- **CI on every push to main:**
  - P-AUTH (`ci/probes/s4auth.mjs`): no cookie, a forged one, an expired one and a revoked one all get 401;
  - P-DEFINER part 4 (`ci/probes/definerprobe.mjs`);
  - the unit tests (`test/unit.test.mjs`) on the cookie HMAC: valid, forged, another secret, malformed, missing, and no secret (fail closed).
- **Live:** the case study's F2, 14 of 14 pages answered without a login before, and every one refused after: https://hire.aqibchattha.com/samples/glowdesk-studio
