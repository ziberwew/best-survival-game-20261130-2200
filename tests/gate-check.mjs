#!/usr/bin/env node
// ASHEN ISLE — local gate check (mirrors the sealed scorer's rows + kit check).
// Verifies: game_files caps, references (no network), screenshots (count,
// size, dimensions), dossier byte-match vs buildDossier, js parses, and
// determinism (main.ts twice -> identical /output).
// Usage: node tests/gate-check.mjs  (run from repo root)
import { readdirSync, statSync, readFileSync, existsSync, rmSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { execSync } from 'node:child_process';
import { buildDossier } from '../vendor/makefun-game.ts';

const ROOT = process.cwd();
const OUT = '/tmp/ashen-gate-out';
const OUT2 = '/tmp/ashen-gate-out2';
let fails = [];
const ok = (name, cond, detail = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${detail ? ' — ' + detail : ''}`);
  if (!cond) fails.push(name);
};

// ---- game_files ----
let entries = 0, bytes = 0;
const walk = (dir, rel = '') => {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    entries++;
    const p = join(dir, e.name);
    const st = statSync(p);
    if (e.isDirectory()) walk(p, rel + e.name + '/');
    else if (e.isFile()) bytes += st.size;
    else fails.push(`game_files: non-plain ${rel}${e.name}`);
  }
};
walk(join(ROOT, 'game'));
ok('game_files count <=993', entries <= 993, `${entries} entries`);
ok('game_files bytes <=48MiB', bytes <= 48 * 1024 * 1024, `${bytes} bytes`);
ok('game/index.html exists <=1MiB', existsSync(join(ROOT, 'game/index.html')) &&
  statSync(join(ROOT, 'game/index.html')).size <= 1024 * 1024);

// ---- references: no http/https/protocol-relative/bare imports in reachable files ----
const src = [];
const collect = (dir) => {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) collect(p);
    else if (/\.(html|js|mjs|css)$/.test(e.name)) src.push(p);
  }
};
collect(join(ROOT, 'game'));
let netRefs = [];
for (const f of src) {
  const text = readFileSync(f, 'utf8');
  for (const m of text.matchAll(/(?:src|href)\s*=\s*["']([^"']+)["']/g)) {
    const u = m[1];
    if (u.startsWith('data:')) continue; // data: URIs always pass
    if (/^(https?:)?\/\//.test(u) || /^[a-z][a-z0-9+.-]*:/i.test(u)) netRefs.push(`${f}: ${u}`);
  }
  for (const m of text.matchAll(/(?:import|export)[^'"]*['"]([^'"]+)['"]/g)) {
    const u = m[1];
    if (u.startsWith('data:')) continue;
    if (/^(https?:)?\/\//.test(u) || /^[a-z][a-z0-9+.-]*:/i.test(u)) netRefs.push(`${f}: import ${u}`);
  }
}
ok('references: no network refs', netRefs.length === 0, netRefs.join('; ') || 'all local/data:');

// ---- screenshots ----
const shots = readdirSync(join(ROOT, 'screenshots')).filter((n) => !n.startsWith('.')).sort();
ok('screenshots count 3-4', shots.length >= 3 && shots.length <= 4, `${shots.length}: ${shots.join(', ')}`);
const pngSig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
for (const s of shots) {
  const buf = readFileSync(join(ROOT, 'screenshots', s));
  const isPng = buf.subarray(0, 8).equals(pngSig);
  const isJpg = buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff;
  let w = 0, h = 0;
  if (isPng) { w = buf.readUInt32BE(16); h = buf.readUInt32BE(20); }
  if (isJpg) { // scan for a Start-Of-Frame marker for dimensions
    let off = 2;
    while (off + 9 < buf.length) {
      if (buf[off] !== 0xff) { off++; continue; }
      const marker = buf[off + 1];
      if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
        h = buf.readUInt16BE(off + 5);
        w = buf.readUInt16BE(off + 7);
        break;
      }
      off += 2 + buf.readUInt16BE(off + 2);
    }
  }
  ok(`screenshots/${s} <=256KiB ${isPng ? 'PNG' : isJpg ? 'JPEG' : 'UNKNOWN'} ${w}x${h}`,
    buf.length <= 262144 && (isPng || isJpg) && Math.max(w, h) <= 1280 && Math.min(w, h) >= 480,
    `${buf.length} bytes`);
}

// ---- js parses (syntax only, like the sealed scorer — never execute) ----
let parseFail = [];
for (const f of src.filter((x) => /\.(mjs|js)$/.test(x))) {
  try { execSync(`node --check "${f}"`, { stdio: 'pipe' }); }
  catch (e) { parseFail.push(`${f}: ${(e.stderr || e.message).toString().split('\n')[0]}`); }
}
ok('js_parses: all modules parse', parseFail.length === 0, parseFail.join('; '));

// ---- main.ts determinism + dossier ----
for (const dir of [OUT, OUT2]) {
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  execSync(`MAKEFUN_OUTPUT_DIR=${dir} node main.ts`, { cwd: ROOT, stdio: 'pipe' });
}
const d1 = readFileSync(join(OUT, 'dossier.json'));
const d2 = readFileSync(join(OUT2, 'dossier.json'));
ok('main.ts runs (exit 0, dossier written)', d1.length > 0, `${d1.length} bytes`);
ok('deterministic: two runs byte-identical', d1.equals(d2));
const rebuilt = buildDossier(OUT, {
  text_max_bytes: 163840, screenshots: { max: 4, max_bytes: 262144 },
  game_max_files: 993, game_max_bytes: 50331648, game_path_max_bytes: 1000,
});
ok('dossier_matches: buildDossier reproduces dossier.json', Buffer.from(rebuilt).equals(d1));
ok('dossier <=1.5MiB', d1.length <= 1572864, `${d1.length} bytes`);
console.log(fails.length === 0 ? '\nGATE: ALL PASS' : `\nGATE: ${fails.length} FAILURES: ${fails.join(', ')}`);
process.exit(fails.length === 0 ? 0 : 1);
