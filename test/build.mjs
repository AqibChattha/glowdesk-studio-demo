// Transpile functions/** (TypeScript) to plain ES modules in .test-build/ for node:test. One file per source file (no
// bundling, no wrapper, no source maps), so the runner's coverage counts exactly each file's executable code: esbuild strips the
// types and comments and reprints the code, and nothing else is added. The relative imports get their ".js" (Node's ESM needs the
// extension; the Pages bundler resolves them without). Coverage is therefore "lines of the emitted JavaScript per functions/ file".
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT = path.join(ROOT, '.test-build');
const files = [];
const walk = (d) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) walk(p); else if (e.name.endsWith('.ts') && !e.name.endsWith('.d.ts')) files.push(p); } };
walk(path.join(ROOT, 'functions'));
fs.rmSync(OUT, { recursive: true, force: true });
await build({ entryPoints: files, outdir: path.join(OUT, 'functions'), outbase: path.join(ROOT, 'functions'), bundle: false, format: 'esm', platform: 'node', target: 'node20', sourcemap: false, logLevel: 'warning' });
let fixed = 0;
const fix = (d) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) { fix(p); continue; }
  const s = fs.readFileSync(p, 'utf8'), t = s.replace(/(from\s+["'])(\.{1,2}\/[^"']+?)(["'])/g, (m, a, spec, c) => (spec.endsWith('.js') ? m : (fixed++, `${a}${spec}.js${c}`)));
  fs.writeFileSync(p, t); } };
fix(path.join(OUT, 'functions'));
fs.writeFileSync(path.join(OUT, 'package.json'), '{ "type": "module" }\n');
console.log(`test build: ${files.length} files → .test-build/functions (ESM, ${fixed} relative imports given .js)`);
