#!/usr/bin/env node
// Pure Node.js Mach-O + Swift 5 reflection metadata & symbol catalog extractor
// for /Applications/Antigravity.app/Contents/Resources/bin/agy-desktop-helper
// Zero Python dependencies. Read-only access to the target binary.

import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

const BIN_PATH = "/Applications/Antigravity.app/Contents/Resources/bin/agy-desktop-helper";
const OUT_DIR = path.resolve(new URL("..", import.meta.url).pathname);
const METADATA_DIR = path.join(OUT_DIR, "metadata");
const SHADER_PATH = path.join(OUT_DIR, "Shaders", "EnergyGlow.metal");

fs.mkdirSync(METADATA_DIR, { recursive: true });
fs.mkdirSync(path.dirname(SHADER_PATH), { recursive: true });

const buf = fs.readFileSync(BIN_PATH);
const sha256 = crypto.createHash("sha256").update(buf).digest("hex");

// ---------------------------------------------------------------------------
// 1. Parse Mach-O 64-bit header & segments/sections
// ---------------------------------------------------------------------------
function readCStr(offset) {
  let end = offset;
  while (end < buf.length && buf[end] !== 0) end++;
  return buf.subarray(offset, end).toString("utf8");
}

function readFixedStr(offset, len) {
  const slice = buf.subarray(offset, offset + len);
  const z = slice.indexOf(0);
  return slice.subarray(0, z === -1 ? len : z).toString("utf8");
}

const magic = buf.readUInt32LE(0);
if (magic !== 0xfeedfacf) {
  throw new Error(`Expected MH_MAGIC_64 (0xfeedfacf), got 0x${magic.toString(16)}`);
}
const cputype = buf.readInt32LE(4);
const cpusubtype = buf.readInt32LE(8);
const filetype = buf.readUInt32LE(12);
const ncmds = buf.readUInt32LE(16);
const sizeofcmds = buf.readUInt32LE(20);
const flags = buf.readUInt32LE(24);

const segments = [];
const sections = new Map();
let chainedFixupsOff = -1;
let chainedFixupsSize = 0;
let cmdOff = 32;
for (let i = 0; i < ncmds; i++) {
  const cmd = buf.readUInt32LE(cmdOff);
  const cmdsize = buf.readUInt32LE(cmdOff + 4);
  if (cmd === 0x80000034) { // LC_DYLD_CHAINED_FIXUPS
    chainedFixupsOff = buf.readUInt32LE(cmdOff + 8);
    chainedFixupsSize = buf.readUInt32LE(cmdOff + 12);
  } else if (cmd === 0x19) { // LC_SEGMENT_64
    const segname = readFixedStr(cmdOff + 8, 16);
    const vmaddr = buf.readBigUInt64LE(cmdOff + 24);
    const vmsize = buf.readBigUInt64LE(cmdOff + 32);
    const fileoff = buf.readBigUInt64LE(cmdOff + 40);
    const filesize = buf.readBigUInt64LE(cmdOff + 48);
    const nsects = buf.readUInt32LE(cmdOff + 64);
    const seg = {
      name: segname,
      vmaddr: "0x" + vmaddr.toString(16),
      vmsize: Number(vmsize),
      fileoff: Number(fileoff),
      filesize: Number(filesize),
      sections: [],
    };
    let sOff = cmdOff + 72;
    for (let j = 0; j < nsects; j++) {
      const sectname = readFixedStr(sOff, 16);
      const sSegname = readFixedStr(sOff + 16, 16);
      const addr = buf.readBigUInt64LE(sOff + 32);
      const size = buf.readBigUInt64LE(sOff + 40);
      const offset = buf.readUInt32LE(sOff + 48);
      const sec = {
        segname: sSegname,
        sectname,
        addr: Number(addr),
        vmaddr: "0x" + addr.toString(16),
        size: Number(size),
        offset,
      };
      seg.sections.push(sec);
      sections.set(`${sSegname},${sectname}`, sec);
      sOff += 80;
    }
    segments.push(seg);
  }
  cmdOff += cmdsize;
}

function vmToFileOffset(vmaddr) {
  for (const seg of segments) {
    const base = BigInt(seg.vmaddr);
    const end = base + BigInt(seg.filesize);
    const v = BigInt(vmaddr);
    if (v >= base && v < end) {
      return seg.fileoff + Number(v - base);
    }
  }
  return -1;
}

function relPtrTarget(fieldFileOff) {
  const rel = buf.readInt32LE(fieldFileOff);
  if (rel === 0) return -1;
  return fieldFileOff + rel;
}

// Parse LC_DYLD_CHAINED_FIXUPS imports table for resolving indirect symbolic type refs
const bindImports = [];
if (chainedFixupsOff >= 0 && chainedFixupsOff + 28 <= buf.length) {
  const importsOffset = buf.readUInt32LE(chainedFixupsOff + 8);
  const symbolsOffset = buf.readUInt32LE(chainedFixupsOff + 12);
  const importsCount = buf.readUInt32LE(chainedFixupsOff + 16);
  const importsFormat = buf.readUInt32LE(chainedFixupsOff + 20);
  const symPoolBase = chainedFixupsOff + symbolsOffset;
  const impBase = chainedFixupsOff + importsOffset;
  const rawNames = [];
  for (let i = 0; i < importsCount; i++) {
    let nameOff = 0;
    if (importsFormat === 1) { // DYLD_CHAINED_IMPORT
      const val = buf.readUInt32LE(impBase + i * 4);
      nameOff = val >>> 9;
    } else if (importsFormat === 2) { // DYLD_CHAINED_IMPORT_ADDEND
      const val = buf.readUInt32LE(impBase + i * 8);
      nameOff = val >>> 9;
    } else if (importsFormat === 3) { // DYLD_CHAINED_IMPORT_ADDEND64
      const val = buf.readBigUInt64LE(impBase + i * 16);
      nameOff = Number(val >> 32n);
    }
    rawNames.push(readCStr(symPoolBase + nameOff));
  }
  const demangledImports = execFileSync("xcrun", ["swift-demangle", "-compact"], {
    input: rawNames.join("\n"),
    maxBuffer: 16 * 1024 * 1024,
    encoding: "utf8",
  }).split("\n");
  for (let i = 0; i < rawNames.length; i++) {
    let clean = (demangledImports[i] || rawNames[i]).trim();
    clean = clean.replace(/^nominal type descriptor for /, "")
                 .replace(/^protocol descriptor for /, "")
                 .replace(/^Swift\./, "")
                 .replace(/^__C\./, "");
    bindImports.push(clean);
  }
}

// ---------------------------------------------------------------------------
// 2. Extract Metal shader verbatim receipt
// ---------------------------------------------------------------------------
const mslNeedle = Buffer.from("#include <metal_stdlib>");
const mslOff = buf.indexOf(mslNeedle);
let shaderReceipt = null;
if (mslOff !== -1) {
  const mslEnd = buf.indexOf(0, mslOff);
  const mslSlice = buf.subarray(mslOff, mslEnd);
  fs.writeFileSync(SHADER_PATH, mslSlice);
  shaderReceipt = {
    path: "Shaders/EnergyGlow.metal",
    offset: mslOff,
    offsetHex: "0x" + mslOff.toString(16),
    length: mslSlice.length,
    sha256: crypto.createHash("sha256").update(mslSlice).digest("hex"),
  };
}

// ---------------------------------------------------------------------------
// 3. Linked frameworks & dylibs from otool -L
// ---------------------------------------------------------------------------
const otoolL = execFileSync("otool", ["-L", BIN_PATH], { encoding: "utf8" });
const linkedLibraries = otoolL
  .split("\n")
  .slice(1)
  .map((l) => l.trim())
  .filter(Boolean)
  .map((l) => {
    const m = l.match(/^(.+?)\s+\(compatibility version ([^,]+), current version ([^,)]+)(?:,\s*(\w+))?\)$/);
    if (!m) return { raw: l };
    return {
      path: m[1],
      name: path.basename(m[1]),
      compatibilityVersion: m[2],
      currentVersion: m[3],
      weak: m[4] === "weak",
    };
  });

const frameworks = linkedLibraries
  .filter((l) => l.path && l.path.includes(".framework/"))
  .map((l) => path.basename(l.path));

// ---------------------------------------------------------------------------
// 4. Parse Swift 5 reflection metadata (__swift5_types, __swift5_fieldmd, __swift5_proto)
// ---------------------------------------------------------------------------
function readContextName(ctxOff, depth = 0) {
  if (ctxOff < 0 || ctxOff + 8 > buf.length || depth > 8) return [];
  const flagsVal = buf.readUInt32LE(ctxOff);
  const kind = flagsVal & 0x1f;
  const parentOff = relPtrTarget(ctxOff + 4);
  const parent = parentOff >= 0 ? readContextName(parentOff, depth + 1) : [];
  // Module(0), Extension(1), Anonymous(2), Protocol(3), OpaqueType(4), Class(16), Struct(17), Enum(18)
  if (kind === 0 || kind === 3 || kind === 16 || kind === 17 || kind === 18) {
    const nameOff = relPtrTarget(ctxOff + 8);
    const name = nameOff >= 0 && nameOff < buf.length ? readCStr(nameOff) : "";
    return [...parent, name];
  }
  if (kind === 2) {
    return [...parent, `<anon@0x${ctxOff.toString(16)}>`];
  }
  return parent;
}

function readContextKind(ctxOff) {
  if (ctxOff < 0 || ctxOff + 4 > buf.length) return "unknown";
  const kind = buf.readUInt32LE(ctxOff) & 0x1f;
  if (kind === 16) return "class";
  if (kind === 17) return "struct";
  if (kind === 18) return "enum";
  if (kind === 3) return "protocol";
  if (kind === 0) return "module";
  if (kind === 1) return "extension";
  if (kind === 2) return "anonymous";
  return `kind_${kind}`;
}

function readFieldDescriptor(fdOff) {
  if (fdOff < 0 || fdOff + 16 > buf.length) return null;
  const mangledTypeOff = relPtrTarget(fdOff);
  const superOff = relPtrTarget(fdOff + 4);
  const fdKind = buf.readUInt16LE(fdOff + 8);
  const recordSize = buf.readUInt16LE(fdOff + 10);
  const numFields = buf.readUInt32LE(fdOff + 12);
  const kindNames = {
    0: "struct",
    1: "class",
    2: "enum",
    3: "multiPayloadEnum",
    4: "protocol",
    5: "classProtocol",
    6: "objcProtocol",
    7: "objcClass",
  };
  const fields = [];
  let rOff = fdOff + 16;
  for (let i = 0; i < numFields; i++) {
    if (rOff + recordSize > buf.length) break;
    const fFlags = buf.readUInt32LE(rOff);
    const isIndirect = (fFlags & 0x1) !== 0;
    const isVar = (fFlags & 0x2) !== 0;
    const typeNameOff = relPtrTarget(rOff + 4);
    const nameOff = relPtrTarget(rOff + 8);
    const name = nameOff >= 0 && nameOff < buf.length ? readCStr(nameOff) : "";
    let symbolicType = "";
    if (typeNameOff >= 0 && typeNameOff < buf.length) {
      symbolicType = readSymbolicTypeRef(typeNameOff);
    }
    fields.push({ name, isVar, isIndirect, typeRef: symbolicType });
    rOff += recordSize;
  }
  return {
    kind: kindNames[fdKind] || `fd_${fdKind}`,
    numFields,
    fields,
  };
}

// Lightweight symbolic mangled type name reader (handles direct strings + 0x01/0x02 relative context refs + chained fixups)
function readSymbolicTypeRef(off) {
  const parts = [];
  let p = off;
  let guard = 0;
  while (p < buf.length && guard++ < 64) {
    const b = buf[p];
    if (b === 0) break;
    if (b === 0x01 || b === 0x02) {
      const rel = buf.readInt32LE(p + 1);
      const target = p + 1 + rel;
      if (b === 0x02) {
        const raw = buf.readBigUInt64LE(target);
        const isBind = (raw >> 63n) === 1n;
        if (isBind) {
          const ordinal = Number(raw & 0xffffffn);
          const resolved = bindImports[ordinal] || `bind#${ordinal}`;
          parts.push(`<${resolved}>`);
        } else {
          const vmOff = Number(raw & 0xfffffffffn);
          const fOff = vmToFileOffset(0x100000000n + BigInt(vmOff));
          if (fOff >= 0) {
            const names = readContextName(fOff);
            parts.push(`<${names.join(".").replace(/^main\./, "")}>`);
          } else {
            parts.push(`<rebase:0x${vmOff.toString(16)}>`);
          }
        }
      } else {
        const names = readContextName(target);
        parts.push(`<${names.join(".").replace(/^main\./, "")}>`);
      }
      p += 5;
    } else if (b >= 0x18 && b <= 0x1f) {
      p += 5;
    } else if (b >= 0x20 && b < 0x7f) {
      parts.push(String.fromCharCode(b));
      p += 1;
    } else {
      parts.push(`\\x${b.toString(16).padStart(2, "0")}`);
      p += 1;
    }
  }
  return parts.join("");
}

const swift5TypesSec = sections.get("__TEXT,__swift5_types");
const reflectedTypes = [];
const typeByOffset = new Map();
if (swift5TypesSec) {
  for (let p = swift5TypesSec.offset; p < swift5TypesSec.offset + swift5TypesSec.size; p += 4) {
    const descOff = relPtrTarget(p);
    if (descOff < 0 || descOff + 20 > buf.length) continue;
    const kind = readContextKind(descOff);
    const fullPath = readContextName(descOff);
    const flagsVal = buf.readUInt32LE(descOff);
    const isGeneric = (flagsVal & 0x80) !== 0;
    const nameOff = relPtrTarget(descOff + 8);
    const accessFnOff = relPtrTarget(descOff + 12);
    const fieldsOff = relPtrTarget(descOff + 16);
    const fieldDesc = fieldsOff >= 0 ? readFieldDescriptor(fieldsOff) : null;
    const entry = {
      descriptorOffset: "0x" + descOff.toString(16),
      kind,
      isGeneric,
      fullName: fullPath.join("."),
      name: fullPath[fullPath.length - 1] || "",
      accessFnOffset: accessFnOff >= 0 ? "0x" + accessFnOff.toString(16) : null,
      fields: fieldDesc ? fieldDesc.fields : [],
      fieldKind: fieldDesc ? fieldDesc.kind : null,
      conformances: [],
    };
    reflectedTypes.push(entry);
    typeByOffset.set(descOff, entry);
  }
}

// Parse __swift5_proto (protocol conformances)
const swift5ProtoSec = sections.get("__TEXT,__swift5_proto");
const conformances = [];
if (swift5ProtoSec) {
  for (let p = swift5ProtoSec.offset; p < swift5ProtoSec.offset + swift5ProtoSec.size; p += 4) {
    const confOff = relPtrTarget(p);
    if (confOff < 0 || confOff + 16 > buf.length) continue;
    const protoRef = relPtrTarget(confOff); // ProtocolDescriptor* (signed rel, LSB tag = indirect)
    const typeRefOff = relPtrTarget(confOff + 4);
    const cFlags = buf.readUInt32LE(confOff + 12);
    const refKind = (cFlags >> 3) & 0x7;
    // Try to resolve protocol name if direct
    let protoName = `proto@0x${confOff.toString(16)}`;
    const protoRelRaw = buf.readInt32LE(confOff);
    if ((protoRelRaw & 1) === 0 && protoRef >= 0 && protoRef + 12 <= buf.length) {
      const pn = readContextName(protoRef);
      if (pn.length) protoName = pn.join(".");
    } else if ((protoRelRaw & 1) === 1) {
      // Indirect GOT slot — resolve via nm later using offset!
      const slotOff = (confOff + (protoRelRaw & ~1));
      protoName = `indirect@0x${slotOff.toString(16)}`;
    }
    let typeName = "";
    if (refKind === 0 && typeRefOff >= 0) {
      const entry = typeByOffset.get(typeRefOff);
      typeName = entry ? entry.fullName : readContextName(typeRefOff).join(".");
      if (entry) entry.conformances.push(protoName);
    } else if (refKind === 1 && typeRefOff >= 0) {
      // Indirect type descriptor
      typeName = `indirectType@0x${typeRefOff.toString(16)}`;
    } else {
      typeName = `refKind${refKind}@0x${typeRefOff.toString(16)}`;
    }
    conformances.push({ typeName, protoName, offset: "0x" + confOff.toString(16) });
  }
}

// ---------------------------------------------------------------------------
// 5. Parse nm -U and demangle with xcrun swift-demangle
// ---------------------------------------------------------------------------
const nmRaw = execFileSync("nm", ["-U", BIN_PATH], {
  maxBuffer: 64 * 1024 * 1024,
  encoding: "utf8",
});
const symRows = [];
for (const line of nmRaw.split("\n")) {
  const m = line.match(/^([0-9a-f]+)\s+([A-Za-z])\s+(.+)$/);
  if (m) symRows.push({ addr: "0x" + m[1], kind: m[2], mangled: m[3] });
}

const demRaw = execFileSync("xcrun", ["swift-demangle"], {
  input: symRows.map((s) => s.mangled).join("\n"),
  maxBuffer: 128 * 1024 * 1024,
  encoding: "utf8",
});
const demLines = demRaw.split("\n");

// Build GOT/symbol address map for indirect protocol resolution
const addrToSym = new Map();
for (let i = 0; i < symRows.length; i++) {
  const d = demLines[i] || symRows[i].mangled;
  addrToSym.set(symRows[i].addr, d);
}

// Categorize symbols
const fileGroupsMap = new Map(); // _HEX32 -> { symbols: Set, functions: [], types: [] }
const nominalTypesSet = new Map(); // fullName -> { kind, mangled, addr }
const topLevelFunctions = [];
const handleFunctions = [];
const objcClasses = [];
const allMainMethods = [];
const protoConformancesDemangled = [];

for (let i = 0; i < symRows.length; i++) {
  const s = symRows[i];
  const d = (demLines[i] || s.mangled).trim();

  // Track file-private discriminators (_32HEX)
  const fileMatches = d.match(/_[0-9A-F]{32}/g);
  if (fileMatches) {
    for (const fg of new Set(fileMatches)) {
      if (!fileGroupsMap.has(fg)) {
        fileGroupsMap.set(fg, { discriminator: fg, symbolCount: 0, types: new Set(), functions: [] });
      }
      fileGroupsMap.get(fg).symbolCount++;
    }
  }

  // Track protocol conformance descriptors from symbols
  if (d.startsWith("protocol conformance descriptor for ")) {
    protoConformancesDemangled.push(d.slice("protocol conformance descriptor for ".length));
  }

  // Track nominal type descriptors
  if (d.startsWith("nominal type descriptor for ")) {
    const tName = d.slice("nominal type descriptor for ".length);
    if (!nominalTypesSet.has(tName)) {
      nominalTypesSet.set(tName, { name: tName, addr: s.addr, mangled: s.mangled });
    }
    if (fileMatches) {
      for (const fg of new Set(fileMatches)) fileGroupsMap.get(fg).types.add(tName);
    }
  }

  // Track ObjC classes
  if (d.startsWith("_OBJC_CLASS_$_") || s.mangled.startsWith("_OBJC_CLASS_$_")) {
    objcClasses.push(s.mangled.slice("_OBJC_CLASS_$_".length));
  }

  // Track real functions/methods (text section)
  if ((s.kind === "T" || s.kind === "t") && d.startsWith("main.")) {
    const isCompilerNoise =
      d.includes("partial apply forwarder") ||
      d.includes("outlined ") ||
      d.includes("closure #") ||
      d.includes("variable initialization expression") ||
      d.includes("one-time initialization") ||
      d.includes("implicit closure") ||
      d.includes("reabstraction thunk") ||
      d.includes("default argument ") ||
      d.includes("dispatch thunk") ||
      d.includes("merged ") ||
      d.includes("function signature specialization") ||
      d.includes("generic specialization") ||
      d.includes("key path ") ||
      d.includes("@objc ") ||
      d.includes(".__deallocating_deinit") ||
      d.includes(".deinit") ||
      d.includes(".unsafeMutableAddressor") ||
      d.includes(".__allocating_init") ||
      d.includes(".getter :") ||
      d.includes(".setter :") ||
      d.includes(".modify :") ||
      d.includes(".read :") ||
      d.includes("protocol witness for ") ||
      d.includes("type metadata accessor");

    if (!isCompilerNoise) {
      allMainMethods.push({ addr: s.addr, sig: d });
      if (d.startsWith("main.handle")) {
        handleFunctions.push({ addr: s.addr, sig: d });
      }
      // Check if top-level function vs type method
      // e.g. main.foo(...) vs main.TypeName.method(...)
      const afterMain = d.slice(5);
      const parenIdx = afterMain.indexOf("(");
      const head = parenIdx === -1 ? afterMain : afterMain.slice(0, parenIdx);
      const isTopLevel = !head.includes(".");
      if (isTopLevel) {
        topLevelFunctions.push({ addr: s.addr, sig: d });
      }
      if (fileMatches) {
        for (const fg of new Set(fileMatches)) fileGroupsMap.get(fg).functions.push(d);
      }
    }
  }
}

const fileGroups = [...fileGroupsMap.values()]
  .map((g) => ({
    discriminator: g.discriminator,
    symbolCount: g.symbolCount,
    typeCount: g.types.size,
    types: [...g.types].sort(),
    functionCount: g.functions.length,
    sampleFunctions: g.functions.slice(0, 12),
  }))
  .sort((a, b) => b.symbolCount - a.symbolCount);

// ---------------------------------------------------------------------------
// 6. Extract __TEXT,__cstring strings & classify CLI flags, env vars, bundle IDs, paths
// ---------------------------------------------------------------------------
const cstrSec = sections.get("__TEXT,__cstring");
const cstrings = [];
if (cstrSec) {
  let p = cstrSec.offset;
  const end = cstrSec.offset + cstrSec.size;
  while (p < end) {
    const z = buf.indexOf(0, p);
    if (z === -1 || z > end) break;
    if (z > p) {
      const s = buf.subarray(p, z).toString("utf8");
      if (/^[\x09\x0a\x0d\x20-\x7e]+$/.test(s)) {
        cstrings.push(s);
      }
    }
    p = z + 1;
  }
}
const uniqueStrings = [...new Set(cstrings)];

// Extract CLI flags (--foo) from both exact tokens and embedded usage/error messages
const cliFlagSet = new Set();
for (const s of uniqueStrings) {
  const matches = s.match(/--[a-z][a-z0-9-]{1,40}\b/g);
  if (matches) {
    for (const m of matches) {
      if (!m.startsWith("---")) cliFlagSet.add(m);
    }
  }
}
const cliFlags = [...cliFlagSet].sort();

// Extract env vars (ALL_CAPS with underscore, >= 4 chars, matching helper prefixes)
const envVars = uniqueStrings
  .filter((s) => /^(AGY|ANTIGRAVITY|DESKTOP_HELPER|JETSKI|CG_|AX_|SCK_|VT_|MTL_|HOME|PATH|TMPDIR|XDG_)[A-Z0-9_]*$/.test(s))
  .sort();

// Extract bundle IDs (reverse DNS, e.g. com.apple.*, com.1password.*, etc.)
const bundleIds = uniqueStrings
  .filter((s) => /^(com|org|net|io|app|co|me|ch|de|eu|us|uk|ru|jp|cn|ai|dev|so|sh|gg)\.[a-zA-Z0-9-]+(\.[a-zA-Z0-9-]+){1,5}$/.test(s))
  .filter((s) => !s.includes(".framework") && !s.includes(".dylib") && !s.includes(".plist") && !s.includes(".metal"))
  .sort();

// Extract file/discovery paths
const discoveryPaths = uniqueStrings
  .filter((s) =>
    /^(\/|~\/|\.)/.test(s) &&
    (s.includes("Applications") ||
      s.includes("nix") ||
      s.includes("JetBrains") ||
      s.includes("Steam") ||
      s.includes("home-manager") ||
      s.includes("Toolbox") ||
      s.includes(".app") ||
      s.includes("Library/"))
  )
  .sort();

// Extract potential frame pipe constants/messages + binary AGYF magic offset
const framePipeTokens = uniqueStrings.filter((s) => /AGYF|frame.?pipe|pipe.?fd|fd 3/i.test(s));
const agyfOff = buf.indexOf(Buffer.from("AGYF"));
if (agyfOff !== -1) {
  framePipeTokens.unshift(`AGYF magic bytes at file offset 0x${agyfOff.toString(16)} (${agyfOff})`);
}

// Also dump Swift literal strings containing interesting prefixes for our reconstruction
const hardDenyHints = uniqueStrings.filter((s) =>
  /password|keychain|bitwarden|1password|keepass|lastpass|dashlane|nordpass|proton|auth|sudo|securityagent|wallet|crypto|ledger|trezor|metamask|incognito|private|secret/i.test(s) &&
  s.length < 140
);

// ---------------------------------------------------------------------------
// 7. Write structured catalog JSON
// ---------------------------------------------------------------------------
const catalog = {
  generatedAt: new Date().toISOString(),
  binary: {
    path: BIN_PATH,
    sizeBytes: buf.length,
    sha256,
    arch: cputype === 0x0100000c ? "arm64" : `0x${cputype.toString(16)}`,
    cpusubtype,
    filetype,
    machoLoadCommands: ncmds,
    segments: segments.map((s) => ({
      name: s.name,
      vmaddr: s.vmaddr,
      vmsize: s.vmsize,
      fileoff: s.fileoff,
      filesize: s.filesize,
      sectionCount: s.sections.length,
    })),
    swiftSections: [...sections.values()]
      .filter((s) => s.sectname.startsWith("__swift") || s.sectname === "__constg_swiftt" || s.sectname === "__cstring")
      .map((s) => ({
        segment: s.segname,
        section: s.sectname,
        vmaddr: s.vmaddr,
        offset: s.offset,
        size: s.size,
      })),
  },
  shader: shaderReceipt,
  frameworks,
  linkedLibraries,
  counts: {
    nmDefinedSymbols: symRows.length,
    nominalTypesFromSymbols: nominalTypesSet.size,
    topLevelMainNominalTypes: [...nominalTypesSet.values()].filter((t) => t.name.startsWith("main.") && !t.name.includes(" in ")).length,
    reflectedTypesFromSwift5Metadata: reflectedTypes.length,
    protocolConformancesFromSymbols: protoConformancesDemangled.length,
    filePrivateSourceGroups: fileGroups.length,
    allMainFunctionsAndMethods: allMainMethods.length,
    topLevelFunctions: topLevelFunctions.length,
    handleFunctions: handleFunctions.length,
    objcClasses: objcClasses.length,
    uniqueCStrings: uniqueStrings.length,
    cliFlags: cliFlags.length,
    envVars: envVars.length,
    bundleIds: bundleIds.length,
    discoveryPaths: discoveryPaths.length,
    chainedBindImports: bindImports.length,
  },
  filePrivateSourceGroups: fileGroups,
  nominalTypes: [...nominalTypesSet.values()].sort((a, b) => a.name.localeCompare(b.name)),
  reflectedTypes: reflectedTypes.sort((a, b) => a.fullName.localeCompare(b.fullName)),
  protocolConformances: protoConformancesDemangled.sort(),
  handleFunctions: handleFunctions.sort((a, b) => a.sig.localeCompare(b.sig)),
  topLevelFunctions: topLevelFunctions.sort((a, b) => a.sig.localeCompare(b.sig)),
  objcClasses: [...new Set(objcClasses)].sort(),
  cliFlags,
  envVars,
  bundleIds,
  discoveryPaths,
  framePipeTokens,
  hardDenyHints: hardDenyHints.slice(0, 200),
};

const catalogPath = path.join(METADATA_DIR, "swift-symbols-catalog.json");
fs.writeFileSync(catalogPath, JSON.stringify(catalog, null, 2));

// Also write full main methods + cstrings index for fast inspection during reconstruction (inside tools/ or metadata/)
fs.writeFileSync(
  path.join(METADATA_DIR, "main-methods.txt"),
  allMainMethods.sort((a, b) => a.sig.localeCompare(b.sig)).map((m) => `${m.addr}\t${m.sig}`).join("\n") + "\n"
);
fs.writeFileSync(
  path.join(METADATA_DIR, "cstrings.txt"),
  uniqueStrings.join("\n") + "\n"
);

console.log(JSON.stringify({
  catalogPath,
  shaderReceipt,
  counts: catalog.counts,
  frameworksCount: frameworks.length,
}, null, 2));
