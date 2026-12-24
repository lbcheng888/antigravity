#!/usr/bin/env node
'use strict';

const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const crypto = require('crypto');

const DEFAULT_BINARY = '/Applications/Antigravity.app/Contents/Resources/bin/language_server';
const DEFAULT_OUT = path.resolve(__dirname, '..', 'web-bundle-2.43.1');

const SIG_LFH = 0x04034b50;
const SIG_CDH = 0x02014b50;
const SIG_EOCD = Buffer.from([0x50, 0x4b, 0x05, 0x06]);

// IEEE 802.3 CRC-32 lookup table
const CRC_TABLE = new Uint32Array(256);
for (let i = 0; i < 256; i++) {
  let c = i;
  for (let k = 0; k < 8; k++) {
    c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
  }
  CRC_TABLE[i] = c >>> 0;
}

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function sha256(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function parseArgs(argv) {
  let binary = DEFAULT_BINARY;
  let outDir = DEFAULT_OUT;
  let listOnly = false;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--binary' && i + 1 < argv.length) {
      binary = argv[++i];
    } else if (a === '--out' && i + 1 < argv.length) {
      outDir = path.resolve(argv[++i]);
    } else if (a === '--list-only') {
      listOnly = true;
    } else if (a === '--help' || a === '-h') {
      console.log('Usage: node scripts/extract-web-bundle.js [--binary <path>] [--out <dir>] [--list-only]');
      process.exit(0);
    } else {
      throw new Error(`Unknown argument: ${a}`);
    }
  }
  return { binary, outDir, listOnly };
}

function readCentralDirectory(buf, base, cdOffset, cdSize, entriesTotal) {
  const entries = [];
  let pos = base + cdOffset;
  const cdEnd = pos + cdSize;
  for (let i = 0; i < entriesTotal; i++) {
    if (pos + 46 > cdEnd || pos + 46 > buf.length) {
      throw new Error(`Truncated central directory entry ${i} at 0x${pos.toString(16)}`);
    }
    if (buf.readUInt32LE(pos) !== SIG_CDH) {
      throw new Error(`Invalid CDH signature at 0x${pos.toString(16)} (entry ${i})`);
    }
    const versionMadeBy = buf.readUInt16LE(pos + 4);
    const flags = buf.readUInt16LE(pos + 8);
    const method = buf.readUInt16LE(pos + 10);
    const modTime = buf.readUInt16LE(pos + 12);
    const modDate = buf.readUInt16LE(pos + 14);
    const crc = buf.readUInt32LE(pos + 16);
    const compSize = buf.readUInt32LE(pos + 20);
    const uncompSize = buf.readUInt32LE(pos + 24);
    const nameLen = buf.readUInt16LE(pos + 28);
    const extraLen = buf.readUInt16LE(pos + 30);
    const commentLen = buf.readUInt16LE(pos + 32);
    const extAttrs = buf.readUInt32LE(pos + 38);
    const localHeaderRelOffset = buf.readUInt32LE(pos + 42);

    const nameStart = pos + 46;
    const nameEnd = nameStart + nameLen;
    if (nameEnd + extraLen + commentLen > cdEnd) {
      throw new Error(`CDH entry ${i} exceeds central directory bounds`);
    }
    const name = buf.subarray(nameStart, nameEnd).toString('utf8');
    entries.push({
      index: i,
      name,
      versionMadeBy,
      flags,
      method,
      modTime,
      modDate,
      crc,
      compSize,
      uncompSize,
      extAttrs,
      localHeaderOffset: base + localHeaderRelOffset,
    });
    pos = nameEnd + extraLen + commentLen;
  }
  if (pos !== cdEnd) {
    throw new Error(`Central directory size mismatch: parsed ${pos - (base + cdOffset)}, expected ${cdSize}`);
  }
  return entries;
}

function findWebBundleZip(buf) {
  const candidates = [];
  let idx = 0;
  while ((idx = buf.indexOf(SIG_EOCD, idx)) !== -1) {
    if (idx + 22 <= buf.length) {
      const disk = buf.readUInt16LE(idx + 4);
      const cdDisk = buf.readUInt16LE(idx + 6);
      const entriesDisk = buf.readUInt16LE(idx + 8);
      const entriesTotal = buf.readUInt16LE(idx + 10);
      const cdSize = buf.readUInt32LE(idx + 12);
      const cdOffset = buf.readUInt32LE(idx + 16);
      const commentLen = buf.readUInt16LE(idx + 20);
      if (
        disk === 0 &&
        cdDisk === 0 &&
        entriesDisk === entriesTotal &&
        entriesTotal > 0 &&
        cdSize > 0 &&
        idx + 22 + commentLen <= buf.length
      ) {
        const base = idx - cdOffset - cdSize;
        if (base >= 0 && base + cdOffset + cdSize === idx && buf.readUInt32LE(base + cdOffset) === SIG_CDH) {
          let entries;
          try {
            entries = readCentralDirectory(buf, base, cdOffset, cdSize, entriesTotal);
          } catch {
            idx += 1;
            continue;
          }
          const names = new Set(entries.map((e) => e.name));
          const end = idx + 22 + commentLen;
          candidates.push({
            base,
            end,
            size: end - base,
            cdOffset,
            cdSize,
            entriesTotal,
            entries,
            isWebBundle: names.has('main.js') && names.has('compiled_tailwind.css'),
          });
        }
      }
    }
    idx += 1;
  }
  const matches = candidates.filter((c) => c.isWebBundle);
  if (matches.length !== 1) {
    throw new Error(`Expected exactly 1 embedded web bundle ZIP (containing main.js & compiled_tailwind.css), found ${matches.length} (total valid ZIPs: ${candidates.length})`);
  }
  return { match: matches[0], allZips: candidates };
}

function validateSafeRelativePath(entryName, outRoot) {
  if (!entryName || entryName.includes('\0')) {
    throw new Error(`Rejected invalid entry name: ${JSON.stringify(entryName)}`);
  }
  if (entryName.startsWith('/') || entryName.startsWith('\\') || /^[a-zA-Z]:/.test(entryName)) {
    throw new Error(`Rejected absolute entry path: ${entryName}`);
  }
  if (entryName.includes('\\')) {
    throw new Error(`Rejected backslash in entry path: ${entryName}`);
  }
  const parts = entryName.split('/');
  for (const part of parts) {
    if (part === '..') {
      throw new Error(`Rejected path traversal entry: ${entryName}`);
    }
  }
  const normalizedOut = path.resolve(outRoot);
  const target = path.resolve(normalizedOut, entryName);
  if (target !== normalizedOut && !target.startsWith(normalizedOut + path.sep)) {
    throw new Error(`Rejected escaping entry path: ${entryName} -> ${target}`);
  }
  return target;
}

function extractZip(buf, zipInfo, outDir, listOnly) {
  if (!listOnly) {
    fs.mkdirSync(outDir, { recursive: true });
  }
  const resolvedOut = path.resolve(outDir);
  let filesExtracted = 0;
  let dirsCreated = 0;
  let totalUncompressedBytes = 0;
  let totalCompressedBytes = 0;
  let crcVerified = 0;
  const methods = {};
  const manifest = [];

  for (const entry of zipInfo.entries) {
    // Reject symlinks (UNIX mode S_IFLNK = 0o120000 in upper 16 bits of external attributes)
    const unixType = (entry.extAttrs >>> 16) & 0o170000;
    if (unixType === 0o120000) {
      throw new Error(`Rejected symlink entry: ${entry.name}`);
    }

    const targetPath = validateSafeRelativePath(entry.name, resolvedOut);
    const isDir = entry.name.endsWith('/');
    if (isDir) {
      if (!listOnly) {
        fs.mkdirSync(targetPath, { recursive: true });
      }
      dirsCreated++;
      continue;
    }

    const lh = entry.localHeaderOffset;
    if (lh + 30 > zipInfo.end || buf.readUInt32LE(lh) !== SIG_LFH) {
      throw new Error(`Invalid local file header for ${entry.name} at 0x${lh.toString(16)}`);
    }
    const lhFlags = buf.readUInt16LE(lh + 6);
    const lhMethod = buf.readUInt16LE(lh + 8);
    if (lhMethod !== entry.method) {
      throw new Error(`Method mismatch for ${entry.name}: LFH=${lhMethod} CDH=${entry.method}`);
    }
    const lhNameLen = buf.readUInt16LE(lh + 26);
    const lhExtraLen = buf.readUInt16LE(lh + 28);
    const dataStart = lh + 30 + lhNameLen + lhExtraLen;
    const dataEnd = dataStart + entry.compSize;
    if (dataEnd > zipInfo.end) {
      throw new Error(`Compressed data out of bounds for ${entry.name}`);
    }
    if ((lhFlags & 0x0001) !== 0) {
      throw new Error(`Encrypted entry unsupported: ${entry.name}`);
    }

    const compData = buf.subarray(dataStart, dataEnd);
    let data;
    if (entry.method === 0) {
      data = Buffer.from(compData);
    } else if (entry.method === 8) {
      data = zlib.inflateRawSync(compData);
    } else {
      throw new Error(`Unsupported compression method ${entry.method} for ${entry.name}`);
    }

    if (data.length !== entry.uncompSize) {
      throw new Error(`Size mismatch for ${entry.name}: got ${data.length}, expected ${entry.uncompSize}`);
    }
    const actualCrc = crc32(data);
    if (actualCrc !== entry.crc) {
      throw new Error(`CRC-32 mismatch for ${entry.name}: got 0x${actualCrc.toString(16).padStart(8, '0')}, expected 0x${entry.crc.toString(16).padStart(8, '0')}`);
    }
    crcVerified++;
    methods[entry.method] = (methods[entry.method] || 0) + 1;
    totalCompressedBytes += entry.compSize;
    totalUncompressedBytes += data.length;

    if (!listOnly) {
      fs.mkdirSync(path.dirname(targetPath), { recursive: true });
      fs.writeFileSync(targetPath, data);
    }
    filesExtracted++;
    manifest.push({
      path: entry.name,
      method: entry.method,
      compressed_size: entry.compSize,
      size: data.length,
      crc32: '0x' + actualCrc.toString(16).padStart(8, '0'),
    });
  }

  return {
    files_extracted: filesExtracted,
    dirs_created: dirsCreated,
    total_compressed_bytes: totalCompressedBytes,
    total_uncompressed_bytes: totalUncompressedBytes,
    crc_verified: crcVerified,
    crc_failures: 0,
    compression_methods: methods,
    entries_count: zipInfo.entriesTotal,
  };
}

function main() {
  const { binary, outDir, listOnly } = parseArgs(process.argv.slice(2));
  const buf = fs.readFileSync(binary);
  const { match, allZips } = findWebBundleZip(buf);
  const archiveSlice = buf.subarray(match.base, match.end);
  const archiveSha = sha256(archiveSlice);
  const stats = extractZip(buf, match, outDir, listOnly);

  const receipt = {
    binary,
    binary_size: buf.length,
    embedded_zips_found: allZips.map((z) => ({
      base_hex: '0x' + z.base.toString(16),
      end_hex: '0x' + z.end.toString(16),
      size_bytes: z.size,
      entries: z.entriesTotal,
      selected_web_bundle: z.isWebBundle,
      first_entry: z.entries[0] ? z.entries[0].name : null,
    })),
    selected: {
      base_offset: match.base,
      base_hex: '0x' + match.base.toString(16),
      end_offset: match.end,
      end_hex: '0x' + match.end.toString(16),
      zip_size_bytes: match.size,
      zip_sha256: archiveSha,
      entries_total: match.entriesTotal,
      out_dir: listOnly ? null : outDir,
      list_only: listOnly,
      ...stats,
    },
  };
  console.log(JSON.stringify(receipt, null, 2));
}

main();
