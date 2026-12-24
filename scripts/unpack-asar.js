#!/usr/bin/env node
'use strict';

/**
 * Pure-Node offline ASAR unpacker & diff generator for Antigravity.app.
 * - Verifies every extracted file's SHA-256 against ASAR header integrity.hash (fail-closed).
 * - Snapshots prior dist/*.js hashes and emits metadata/craft-anything/asar-diff-2.32.1-to-2.43.1.json.
 * - Updates dist/ cleanly (removing stale deleted files) and syncs runtime node_modules/
 *   while explicitly preserving devDependencies (typescript, @types/*, electron).
 * - Updates package.json version & dependencies while preserving scripts and devDependencies.
 */

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');

const APP_RES = process.argv[2] || '/Applications/Antigravity.app/Contents/Resources';
const ASAR_PATH = path.join(APP_RES, 'app.asar');
const UNPACKED_DIR = path.join(APP_RES, 'app.asar.unpacked');
const ROOT = path.resolve(__dirname, '..');
const DIST_DIR = path.join(ROOT, 'dist');
const NODE_MODULES_DIR = path.join(ROOT, 'node_modules');
const DIFF_OUT = path.join(ROOT, 'metadata', 'craft-anything', 'asar-diff-2.32.1-to-2.43.1.json');

function sha256(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function walkFiles(dir, prefix = '') {
  const out = new Map();
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      for (const [k, v] of walkFiles(full, rel)) out.set(k, v);
    } else if (entry.isFile()) {
      const buf = fs.readFileSync(full);
      out.set(rel, { size: buf.length, sha256: sha256(buf) });
    }
  }
  return out;
}

function readAsarHeader(asarPath) {
  const fd = fs.openSync(asarPath, 'r');
  try {
    const pre = Buffer.alloc(16);
    fs.readSync(fd, pre, 0, 16, 0);
    const headerPayloadSize = pre.readUInt32LE(4);
    const jsonSize = pre.readUInt32LE(12);
    const jsonBuf = Buffer.alloc(jsonSize);
    fs.readSync(fd, jsonBuf, 0, jsonSize, 16);
    const dataOffset = 8 + headerPayloadSize;
    return { header: JSON.parse(jsonBuf.toString('utf8')), dataOffset, fd: null };
  } finally {
    fs.closeSync(fd);
  }
}

function listAsarEntries(node, prefix = '', out = []) {
  if (!node || !node.files) return out;
  for (const [name, meta] of Object.entries(node.files)) {
    const rel = prefix ? `${prefix}/${name}` : name;
    if (meta.files) {
      listAsarEntries(meta, rel, out);
    } else if (meta.link) {
      out.push({ rel, link: meta.link, meta });
    } else {
      out.push({ rel, meta });
    }
  }
  return out;
}

function readEntryBuffer(fd, dataOffset, rel, meta) {
  let buf;
  if (meta.unpacked) {
    const src = path.join(UNPACKED_DIR, rel);
    if (!fs.existsSync(src)) {
      throw new Error(`Missing unpacked ASAR file: ${src}`);
    }
    buf = fs.readFileSync(src);
  } else {
    const size = Number(meta.size || 0);
    const offset = Number(meta.offset || 0);
    buf = Buffer.alloc(size);
    if (size > 0) {
      let readTotal = 0;
      while (readTotal < size) {
        const n = fs.readSync(fd, buf, readTotal, size - readTotal, dataOffset + offset + readTotal);
        if (n <= 0) throw new Error(`Short read in ASAR for ${rel}`);
        readTotal += n;
      }
    }
  }
  if (meta.integrity && meta.integrity.algorithm === 'SHA256' && meta.integrity.hash) {
    const actual = sha256(buf);
    if (actual !== meta.integrity.hash) {
      throw new Error(`SHA-256 mismatch for ${rel}: expected ${meta.integrity.hash}, got ${actual}`);
    }
  }
  return buf;
}

function writeFileEnsureDir(dest, buf) {
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.writeFileSync(dest, buf);
}

function removeEmptyDirs(dir) {
  if (!fs.existsSync(dir)) return;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      removeEmptyDirs(full);
      if (fs.readdirSync(full).length === 0) {
        fs.rmdirSync(full);
      }
    }
  }
}

function isPreservedDevPackage(rel) {
  if (!rel.startsWith('node_modules/')) return false;
  const parts = rel.split('/');
  const top = parts[1];
  if (top === 'typescript' || top === 'electron' || top === '@types') return true;
  if (top === '.bin' && parts[2] && (parts[2] === 'tsc' || parts[2] === 'tsserver')) return true;
  return false;
}

function main() {
  const pkgPath = path.join(ROOT, 'package.json');
  const oldPkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
  const oldVersion = oldPkg.version;
  const oldDist = walkFiles(DIST_DIR);

  const { header, dataOffset } = readAsarHeader(ASAR_PATH);
  const entries = listAsarEntries(header);
  const asarBuf = fs.readFileSync(ASAR_PATH);
  const asarSha = sha256(asarBuf);

  const fd = fs.openSync(ASAR_PATH, 'r');
  let newAsarPkg = null;
  let unpackedCount = 0;
  let packedCount = 0;
  let linkCount = 0;
  let integrityVerified = 0;
  const newDistSet = new Set();
  const newDistMap = new Map();
  const rootAssetsUpdated = [];

  try {
    for (const item of entries) {
      const { rel, link, meta } = item;
      if (link) {
        linkCount += 1;
        continue;
      }
      const isDist = rel.startsWith('dist/');
      const isNodeMod = rel.startsWith('node_modules/');
      const isRootPkg = rel === 'package.json';
      const isRootAsset = rel === 'icon.png' || rel === 'trayTemplate.png' || rel === 'trayTemplate@2x.png';

      const buf = readEntryBuffer(fd, dataOffset, rel, meta);
      if (meta.integrity && meta.integrity.algorithm === 'SHA256') integrityVerified += 1;
      if (meta.unpacked) unpackedCount += 1;
      else packedCount += 1;

      if (isRootPkg) {
        newAsarPkg = JSON.parse(buf.toString('utf8'));
        continue;
      }
      if (isDist) {
        newDistSet.add(rel.slice('dist/'.length));
        const digest = sha256(buf);
        newDistMap.set(rel.slice('dist/'.length), { size: buf.length, sha256: digest });
        writeFileEnsureDir(path.join(ROOT, rel), buf);
      } else if (isNodeMod) {
        if (!isPreservedDevPackage(rel)) {
          writeFileEnsureDir(path.join(ROOT, rel), buf);
        }
      } else if (isRootAsset) {
        const dest = path.join(ROOT, rel);
        const oldSha = fs.existsSync(dest) ? sha256(fs.readFileSync(dest)) : null;
        const newSha = sha256(buf);
        writeFileEnsureDir(dest, buf);
        if (oldSha !== newSha) rootAssetsUpdated.push({ file: rel, oldSha, newSha, size: buf.length });
      }
    }
  } finally {
    fs.closeSync(fd);
  }

  // Remove stale dist/ files not present in 2.43.1 ASAR
  const removed = [];
  for (const [rel, oldInfo] of oldDist.entries()) {
    if (!newDistSet.has(rel)) {
      const full = path.join(DIST_DIR, rel);
      if (fs.existsSync(full)) fs.unlinkSync(full);
      removed.push({ file: `dist/${rel}`, oldSize: oldInfo.size, oldSha256: oldInfo.sha256 });
    }
  }
  removeEmptyDirs(DIST_DIR);

  // Compute dist/ diff
  const added = [];
  const modified = [];
  const unchanged = [];
  for (const rel of [...newDistMap.keys()].sort()) {
    const cur = newDistMap.get(rel);
    const prev = oldDist.get(rel);
    if (!prev) {
      added.push({ file: `dist/${rel}`, size: cur.size, sha256: cur.sha256 });
    } else if (prev.sha256 !== cur.sha256) {
      modified.push({
        file: `dist/${rel}`,
        oldSize: prev.size,
        newSize: cur.size,
        oldSha256: prev.sha256,
        newSha256: cur.sha256,
      });
    } else {
      unchanged.push({ file: `dist/${rel}`, size: cur.size, sha256: cur.sha256 });
    }
  }

  // Update package.json preserving scripts & devDependencies
  if (!newAsarPkg) throw new Error('ASAR missing package.json');
  const mergedPkg = {
    ...oldPkg,
    name: newAsarPkg.name || oldPkg.name,
    productName: newAsarPkg.productName || oldPkg.productName,
    version: newAsarPkg.version,
    description: newAsarPkg.description || oldPkg.description,
    homepage: newAsarPkg.homepage || oldPkg.homepage,
    author: newAsarPkg.author || oldPkg.author,
    main: newAsarPkg.main || oldPkg.main,
    scripts: oldPkg.scripts,
    dependencies: newAsarPkg.dependencies || oldPkg.dependencies,
    devDependencies: oldPkg.devDependencies,
  };
  fs.writeFileSync(pkgPath, JSON.stringify(mergedPkg, null, 2) + '\n');

  // Verify node --check on all dist/*.js files
  const distJsFiles = [...newDistMap.keys()].filter((k) => k.endsWith('.js')).sort();
  for (const rel of distJsFiles) {
    execFileSync(process.execPath, ['--check', path.join(DIST_DIR, rel)], { stdio: 'pipe' });
  }

  const diffReport = {
    schema: 'antigravity.asar_diff.v1',
    fromVersion: oldVersion,
    toVersion: newAsarPkg.version,
    asarPath: ASAR_PATH,
    asarSizeBytes: asarBuf.length,
    asarSha256: asarSha,
    totalEntries: entries.length,
    packedCount,
    unpackedCount,
    linkCount,
    integrityVerified,
    oldDistFileCount: oldDist.size,
    newDistFileCount: newDistMap.size,
    distJsCount: distJsFiles.length,
    rootAssetsUpdated,
    dependenciesOld: oldPkg.dependencies,
    dependenciesNew: newAsarPkg.dependencies || {},
    counts: {
      added: added.length,
      modified: modified.length,
      unchanged: unchanged.length,
      removed: removed.length,
    },
    added,
    modified,
    unchanged,
    removed,
  };
  fs.mkdirSync(path.dirname(DIFF_OUT), { recursive: true });
  fs.writeFileSync(DIFF_OUT, JSON.stringify(diffReport, null, 2) + '\n');

  console.log(
    `UNPACK_ASAR_OK ${oldVersion} -> ${newAsarPkg.version} entries=${entries.length} (packed=${packedCount}, unpacked=${unpackedCount}, links=${linkCount}, sha256_verified=${integrityVerified}) ` +
      `dist_js=${distJsFiles.length} added=${added.length} modified=${modified.length} unchanged=${unchanged.length} removed=${removed.length} out=${DIFF_OUT}`
  );
}

main();
