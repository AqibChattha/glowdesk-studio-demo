// The Pages Functions runtime, in process, for node:test. Routes come from the file tree exactly as Pages builds them:
// functions/api/x/index.ts → /api/x, functions/api/x/[id].ts → /api/x/:id, with onRequest<Method> exports; functions/_middleware.ts
// runs first and calls next(). A path no function answers falls to the "static assets": the SPA's index.html with 200, as on Pages
// (the middleware's JSON backstop turns that into a JSON 404 for /api/). The handlers are the real ones from .test-build (test/build.mjs).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BUILD = path.join(ROOT, '.test-build/functions');
if (!fs.existsSync(BUILD)) throw new Error('run `node test/build.mjs` first');
export const load = (p) => import(pathToFileURL(path.join(BUILD, p)).href);   // load('./_lib/session.js') etc., relative to .test-build/functions

const routes = [];
const walk = async (d, segs) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) {
  if (e.isDirectory()) { await walk(path.join(d, e.name), [...segs, e.name]); continue; }
  if (!e.name.endsWith('.js') || e.name === '_middleware.js') continue;
  const base = e.name.slice(0, -3), parts = base === 'index' ? segs : [...segs, base];
  routes.push({ parts, mod: await load('./' + [...segs, e.name].join('/')) }); } };
await walk(BUILD, []);
const middleware = (await load('./_middleware.js')).onRequest;
const match = (pathname) => {
  const segs = pathname.split('/').filter(Boolean);
  for (const r of routes.sort((a, b) => a.parts.filter((p) => p.startsWith('[')).length - b.parts.filter((p) => p.startsWith('[')).length)) {
    if (r.parts.length !== segs.length) continue;
    const params = {};
    if (r.parts.every((p, i) => (p.startsWith('[') ? ((params[p.slice(1, -1)] = decodeURIComponent(segs[i])), true) : p === segs[i]))) return { r, params };
  }
  return null;
};

export const ORIGIN = 'https://glowdesk.test';
/** one request through the middleware and the route, as Pages would run it */
export async function request(env, method, p, { cookie, body, headers = {}, origin = ORIGIN, type = 'application/json', raw } = {}) {
  const url = raw ?? ORIGIN + p;
  const h = new Headers(headers);
  if (cookie) h.set('cookie', cookie);
  if (method !== 'GET' && method !== 'HEAD') { if (type) h.set('content-type', type); if (origin) h.set('origin', origin); }
  const req = new Request(url, { method, headers: h, body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body) });
  const ctx = { request: req, env, data: {}, params: {}, waitUntil() {}, passThroughOnException() {},
    next: async () => {
      const m = match(new URL(req.url).pathname);
      const fn = m && (m.r.mod[`onRequest${method[0]}${method.slice(1).toLowerCase()}`] || m.r.mod.onRequest);
      if (!fn) return new Response('<!doctype html><title>Glowdesk</title>', { status: 200, headers: { 'content-type': 'text/html; charset=utf-8' } });
      ctx.params = m.params;
      return fn(ctx);
    } };
  const res = await middleware(ctx);
  const text = await res.text();
  let json = null; try { json = JSON.parse(text); } catch {}
  return { status: res.status, json, text, headers: res.headers, cookie: (res.headers.get('set-cookie') || '').match(/gd_s=[0-9a-f]{64}\.[0-9a-f]{64}/)?.[0] || null };
}
