// ci/env.mjs: imported FIRST by ci/run.mjs and ci/cleanup.mjs. The four Actions secrets, normalised before anything reads them:
// leading/trailing whitespace (a pasted line break) is trimmed, since it can never be part of a valid value; a quoted value is
// refused, never stripped. Each one's SHAPE is
// reported as booleans only (never a value, a length or a character): set, trimmed, quoted, inner whitespace, well-formed.
// A secret that is still malformed after the trim stops the run (exit 3) before anything is sent.
const NAMES = ['NEON_API_KEY', 'NEON_PROJECT', 'PROBE_KEY', 'SESSION_SECRET'];
const ok = { NEON_PROJECT: (v) => /^[a-z0-9-]{3,64}$/.test(v) };
const wellFormed = (v) => /^[\x21-\x7e]{16,512}$/.test(v);
let bad = 0;
for (const k of NAMES) {
  const raw = process.env[k];
  if (raw === undefined || raw === '') { console.log(`secret ${k}: set=false`); bad++; continue; }
  const v = raw.trim();
  const shape = { set: true, trimmed: v !== raw, quoted: /^(['"]).*\1$/s.test(v), innerWhitespace: /\s/.test(v), wellFormed: (ok[k] || wellFormed)(v) };
  process.env[k] = v;
  if (shape.trimmed || shape.quoted || !shape.wellFormed) console.log(`secret ${k}: ${Object.entries(shape).map(([a, b]) => `${a}=${b}`).join(' ')}`);
  if (!shape.wellFormed || shape.quoted) bad++;                      // quotes are refused, never stripped
}
if (bad) { console.log('ci: a secret is missing or malformed (shapes above; values never printed). Re-set it in the repo settings. Nothing was sent.'); process.exit(3); }
