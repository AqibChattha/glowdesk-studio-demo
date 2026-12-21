# ADR-016: Secrets live on the server only; the probe key is stored as a hash

**Status:** accepted, 12 Dec 2026; updated 13 Dec 2026.

## Context
- **On the `before` build (case study F3),** the shipped JavaScript held **2 kinds of secret**: the AI key and the admin token.
  - Both were read from `VITE_AI_KEY` and `VITE_ADMIN_TOKEN`, which Vite inlines into the browser bundle, so anyone who opened the app could read them.
  - The admin token opened an operator endpoint across every studio.
- The rescued design adds sensitive values of its own: the session HMAC key, the IP-hash salt, the database credentials, and the probe key that unlocks the seed logins and the query-count header.

## Decision
1. **No `VITE_*` secret, ever.**
   - `src/lib/api.ts` reads no `import.meta.env` value, and `vite build` runs with no `VITE_` variable in its environment.
   - The admin token, `/api/admin/studios` and the Operator page are **removed**. They have no role in the rescued design; the operator view is local only (ADR-008).
2. **Every runtime secret is a server-side Pages binding.** The browser never receives it, and no API answer echoes it.
   - `DATABASE_URL`: `gd_app` on its branch.
   - `SESSION_SECRET`: the cookie HMAC key (ADR-004).
   - `RATE_SALT`: the IP-hash salt (ADR-007).
   - `AI_KEY`: **a fake `sk-demo-…-NOT-A-REAL-KEY` value**, by design. draft-reply answers 503 unless the key starts with `sk-demo-`, so a real key is refused too. The browser sends no key.
   - Every runtime value except `BUILD` is an **encrypted** secret, and `QUERY_COUNT`, `READONLY` and `DRILL_ENABLED` are unset in every deployment.
3. **The probe key is never stored, only its SHA-256.**
   - `app.probe_keys` holds `sha256(PROBE_KEY)`; `auth_lookup_seed` lets the seed users log in only with the key.
   - The `PROBE_KEY_SHA256` binding holds the same hash, for the key-only `X-Query-Count` (ADR-012).
   - The plaintext is generated in memory. For CI it lives only for the run. For production it is kept only in the operator's local environment, never printed or written to a file.
4. **Role passwords never appear in SQL or in a file.**
   - Migrations create roles without a password (0001, 0013).
   - The tools key a role through `keyRole` (ADR-015): a throwaway in SQL, replaced at once by Neon's `reset_password` API, and the throwaway must then fail to log in.
   - The real password is held in memory only, registered for redaction, and never printed or logged.
   - On production, `gd_app` and `gd_owner` were keyed once at go-live. The new password was piped straight into the Pages secret.
5. **Tools and CI handle secrets the same way.**
   - Local tools read the Neon key from the environment into memory, never print it, and refuse to run without it. They refuse to write a result that holds the key, a cookie or a seed password.
   - CI masks every value (`::add-mask::`), runs with `permissions: contents: read`, and pins actions by commit sha.
   - The test child process gets only `gd_app`'s URL, the session secret and the probe key, with no Neon key.

## Options not taken
- **A proxy that adds a real AI key server-side:** a real model key has a running cost. The fake key keeps the path real (server-only, 503 without it) at no cost.
- **A secrets manager** (Vault, Doppler, 1Password CLI): a new account and a new dependency, for 4 values that Pages' encrypted bindings already hold.
- **Keeping an admin token behind a header:** any bearer secret that reaches the browser leaks. The operator view is local and role-based instead (ADR-008).

## Cost
- **Rotating a secret is manual:** write the new value through the Pages API for that environment, then redeploy. Rotating `SESSION_SECRET` signs everyone out, by design.
- **The probe key must be passed to every probe run.** A lost key means writing a new hash to `app.probe_keys` and to the binding.
- **A real AI model would need a real key,** with its cost. The fake key's 503 path is what the demo shows.

## Proof
- **CI on every push to main:**
  - **P-BUNDLE** scans the built `dist/`: 0 hits for `sk-`, `VITE_ADMIN`, `x-admin-token`, `postgres://`, `npg_` and the session-secret prefix. `dist/index.html` has 0 inline scripts.
  - The unit tests (`test/unit.test.mjs`): the key-only `X-Query-Count` (right key → header; no key or a wrong key → none) and draft-reply's 503.
- **The case study's F3:** 2 kinds of secret sent to visitors before, 0 after, on the public host: https://hire.aqibchattha.com/samples/glowdesk-studio
