#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const ROOT = path.dirname(__filename);
const REPO_ROOT = path.resolve(ROOT, '..');
const DIST = path.join(ROOT, 'dist');
const BUNDLE_DIR = path.join(REPO_ROOT, 'web-bundle-2.43.1');
const WEB_ASSETS_DIR = path.join(REPO_ROOT, 'native', 'language_server', 'web-assets');

const typecheckOnly = process.argv.includes('--typecheck-only');

function resolveTsc() {
  const candidates = [
    path.join(ROOT, 'node_modules', '.bin', 'tsc'),
    path.join(REPO_ROOT, 'node_modules', '.bin', 'tsc'),
  ];
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      return { cmd: candidate, prefixArgs: [] };
    }
  }
  const pathCheck = spawnSync('tsc', ['--version'], { encoding: 'utf8' });
  if (pathCheck.status === 0) {
    return { cmd: 'tsc', prefixArgs: [] };
  }
  throw new Error(
    'TypeScript compiler (tsc) not found. Checked web-ui/node_modules/.bin/tsc, ../node_modules/.bin/tsc, and PATH.'
  );
}

function runTsc(args) {
  const tsc = resolveTsc();
  const res = spawnSync(tsc.cmd, [...tsc.prefixArgs, ...args], {
    cwd: ROOT,
    stdio: 'inherit',
  });
  if (res.error) throw res.error;
  if (res.status !== 0) {
    process.exit(res.status ?? 1);
  }
}

function copyStylesheet(fileName, fallbackDir) {
  const primary = path.join(BUNDLE_DIR, fileName);
  const fallback = fallbackDir ? path.join(fallbackDir, fileName) : null;
  const source = fs.existsSync(primary)
    ? primary
    : fallback && fs.existsSync(fallback)
      ? fallback
      : null;
  if (!source) {
    throw new Error(
      `Missing required stylesheet ${fileName}. Run: node scripts/extract-web-bundle.js`
    );
  }
  const dest = path.join(DIST, fileName);
  fs.copyFileSync(source, dest);
  const bytes = fs.statSync(dest).size;
  return { fileName, source: path.relative(REPO_ROOT, source), bytes };
}

runTsc(['-p', 'tsconfig.json', '--noEmit']);
if (typecheckOnly) {
  console.log('[web-ui] typecheck OK');
  process.exit(0);
}

fs.rmSync(DIST, { recursive: true, force: true });
fs.mkdirSync(DIST, { recursive: true });

runTsc(['-p', 'tsconfig.json']);

fs.copyFileSync(path.join(ROOT, 'index.html'), path.join(DIST, 'index.html'));
fs.copyFileSync(path.join(ROOT, 'src', 'styles', 'app.css'), path.join(DIST, 'app.css'));

const copied = [
  copyStylesheet('jetbox.css', WEB_ASSETS_DIR),
  copyStylesheet('compiled_tailwind.css', null),
];

console.log(
  `[web-ui] build OK -> ${path.relative(REPO_ROOT, DIST)} (${copied
    .map((c) => `${c.fileName}:${c.bytes}B`)
    .join(', ')})`
);
