/**
 * @fileoverview P0-3B: AX snapshots as diffs (advertised via
 * ComputerHello.ax_diff when enabled).
 *
 * In action mode and on script-mode trailing snapshots (`ax_snapshot_after`)
 * the LS sends back the ax_snapshot_id of the snapshot the model last received
 * (`ax_base_snapshot_id`). If the Hub still holds that baseline for the same
 * agent, app, window and menu-bar choice (and policy generation), it asks the
 * helper which of the baseline's refs name the same elements in the new
 * snapshot (ax_snapshot alias_refs; resolved after the new snapshot entered
 * the helper's ring or pinned baseline slot, so every surviving ref resolves)
 * and answers with the changes:
 *
 * - REMOVE: a baseline ref with no shown element now (its ref is no longer valid);
 * - CHANGE: a surviving element whose line changed (kept under its old ref);
 * - ADD: a new or newly in-budget element, under its new ref, with its parent's ref.
 *
 * Truncated snapshots (e.g. >500-node windows or 32 KiB cuts) diff across their
 * delivered ref lines while ignoring exact helper/actuator truncation-marker
 * lines; nodes pushed past the cap emit REMOVE, nodes pulled within the cap
 * emit ADD, and ComputerAxDiff.truncated marks truncated diffs so the LS keeps
 * surfacing truncation semantics. A non-truncated-to-truncated transition falls
 * back to a full snapshot once (also skew-safe against older LS builds) so the
 * model sees the full truncation notice, and records it as a truncated baseline
 * for subsequent incremental diffs. Anything else that can't be expressed
 * exactly falls back to a full snapshot (a fresh id, no diff): no or another
 * baseline,
 * non-marker lines without a ref (such as activation notices), 0-ref truncated
 * output, duplicate refs, surviving elements reordered or moved to another
 * parent, more than 40% of the lines changed, a diff over 60% of the full
 * text's bytes, more than 4096 ops, or a chain of 3 diffs already.
 * Baselines are the post-redaction text the model received, at most 32
 * (least recently used dropped); a takeover, resume, hand back, helper
 * restart, policy change or stream loss drops them all (forcing a full one).
 */
import { create } from '@bufbuild/protobuf';
import { randomBytes } from 'crypto';
import {
    type ComputerAxDiff,
    ComputerAxDiffOp_Kind,
    ComputerAxDiffOpSchema,
    ComputerAxDiffSchema,
} from '../proto/computer_payload_pb';
import { AX_SNAPSHOT_TRUNCATED_NOTICE, truncateUtf8 } from './computerOps';

/** Closing line added when a truncated snapshot carried no trusted cut marker. */
export const AX_SNAPSHOT_GENERIC_TRUNCATED_NOTICE =
    '[AX snapshot truncated: some elements were omitted]';
export const MAX_AX_BASELINES = 32;
export const MAX_AX_DIFF_CHAIN = 3;
export const MAX_AX_DIFF_OPS = 4096;
export const MAX_AX_CHURN = 0.4;
export const MAX_AX_DIFF_BYTE_RATIO = 0.6;
/** Maximum per-component 0–1000 normalized bounds delta suppressed as jitter. */
export const MAX_AX_BOUNDS_JITTER = 2;

const REF_RE = /^[A-Za-z0-9._:-]{1,64}$/;
const LINE_RE = /^( *)(\S+) (.*)$/;
const TRAILING_BOUNDS_RE = /^(.*) @\((\d{1,4}),(\d{1,4}),(\d{1,4}),(\d{1,4})\)$/;

export interface AxSnapshotLine {
    indent: number;
    ref: string;
    desc: string;
}

export interface ParseAxSnapshotOptions {
    truncated?: boolean;
}

export interface AxDiffOp {
    kind: 'add' | 'change' | 'remove';
    ref: string;
    line: string;
    parentRef: string;
}

export type ComputeAxDiffResult =
    | { ok: true; ops: AxDiffOp[]; view: AxSnapshotLine[] }
    | { ok: false; reason: string };

export interface AxBaselineKey {
    actorId: string;
    appId: string;
    windowId: number;
    includeMenubar: boolean;
}

export interface UsableAxBaseline {
    id: string;
    appId: string;
    includeMenubar: boolean;
    truncated: boolean;
    refs: string[];
}

export interface AxBaselineFinishOptions {
    baseId?: string;
    aliases?: readonly string[];
    truncated: boolean;
}

export interface AxBaselineFinishResult {
    snapshotId: string;
    diff?: ComputerAxDiff;
    fallback?: string;
    truncated?: boolean;
}

interface StoredAxBaseline {
    key: string;
    actorId: string;
    gen: number;
    appId: string;
    includeMenubar: boolean;
    truncated: boolean;
    lines: AxSnapshotLine[];
    chain: number;
}

/**
 * Pure: true when two snapshot line descriptions differ solely in their
 * trailing `0–1000` `@(x,y,w,h)` bounds token and every component shifted by
 * at most {@link MAX_AX_BOUNDS_JITTER} units. Quoted app text ends with `"`,
 * so it can never match the trailing bounds token.
 */
export function isAxBoundsOnlyJitter(a: string, b: string): boolean {
    const ma = TRAILING_BOUNDS_RE.exec(a);
    const mb = TRAILING_BOUNDS_RE.exec(b);
    if (!ma || !mb || ma[1] !== mb[1]) {
        return false;
    }
    for (let k = 2; k <= 5; k++) {
        const va = Number(ma[k]);
        const vb = Number(mb[k]);
        if (va > 1000 || vb > 1000 || Math.abs(va - vb) > MAX_AX_BOUNDS_JITTER) {
            return false;
        }
    }
    return true;
}

/** True when `tok` is a well-formed snapshot element ref (non-empty around `:`). */
function isAxRef(tok: string): boolean {
    if (!REF_RE.test(tok)) {
        return false;
    }
    const colon = tok.indexOf(':');
    return colon > 0 && colon < tok.length - 1;
}

/** Helper cut-subtree marker (`AXSnapshot.swift:omittedLine`, no ref/app text). */
const OMITTED_SUBTREE_RE = /^(?: {2})*… \d+ more not shown$/;
/** Helper closing cut summary (`AXSnapshot.swift:omittedSummary`, no ref/app text). */
const OMITTED_SUMMARY_RE =
    /^… \d+ elements not shown in all \(snapshot size or max_nodes limit; window controls are listed first\)$/;

function isAxTruncationFooterLine(raw: string): boolean {
    return (
        OMITTED_SUMMARY_RE.test(raw) ||
        raw === AX_SNAPSHOT_TRUNCATED_NOTICE ||
        raw === AX_SNAPSHOT_GENERIC_TRUNCATED_NOTICE
    );
}

/**
 * Pure: whether a line is an exact helper or actuator truncation marker (never
 * carries a ref or untrusted app text).
 */
export function isAxTruncationMarkerLine(raw: string): boolean {
    return OMITTED_SUBTREE_RE.test(raw) || isAxTruncationFooterLine(raw);
}

function isAxRefLine(raw: string): boolean {
    const m = LINE_RE.exec(raw);
    return m !== null && isAxRef(m[2]);
}

/**
 * Pure: ensures a truncated snapshot carries a trusted truncation-marker line
 * (without duplicating an existing one or introducing a blank line on trailing
 * newlines) while staying within `maxBytes` UTF-8 bytes on a line boundary.
 */
export function ensureAxTruncationMarker(text: string, maxBytes: number): string {
    const body = text.replace(/(?:\r?\n)+$/, '');
    if (body === '') {
        return AX_SNAPSHOT_GENERIC_TRUNCATED_NOTICE;
    }
    const lines = body.split('\n');
    if (
        isAxTruncationFooterLine(lines[lines.length - 1]) ||
        (lines.some((raw) => OMITTED_SUBTREE_RE.test(raw)) &&
            lines.every((raw) => OMITTED_SUBTREE_RE.test(raw) || isAxRefLine(raw)))
    ) {
        return text;
    }
    const suffix = `\n${AX_SNAPSHOT_GENERIC_TRUNCATED_NOTICE}`;
    const suffixBytes = Buffer.byteLength(suffix);
    if (Buffer.byteLength(body) + suffixBytes <= maxBytes) {
        return body + suffix;
    }
    const head = truncateUtf8(body, Math.max(0, maxBytes - suffixBytes));
    const cut = head.lastIndexOf('\n');
    return cut < 0
        ? AX_SNAPSHOT_GENERIC_TRUNCATED_NOTICE
        : head.slice(0, cut) + suffix;
}

/**
 * Pure: a snapshot's ref lines, or undefined if any non-marker line has no ref
 * or a ref repeats. When `opts.truncated` is true, exact helper/actuator
 * truncation-marker lines are skipped (requiring at least one delivered ref
 * line); otherwise any ref-less line rejects the snapshot.
 */
export function parseAxSnapshot(
    text: string,
    opts?: ParseAxSnapshotOptions,
): AxSnapshotLine[] | undefined {
    const truncated = opts?.truncated === true;
    const out: AxSnapshotLine[] = [];
    const seen = new Set<string>();
    const body = text.endsWith('\n') ? text.slice(0, -1) : text;
    if (body === '') {
        return truncated ? undefined : out;
    }
    const rawLines = body.split('\n');
    for (let i = 0; i < rawLines.length; i++) {
        const raw = rawLines[i];
        if (
            truncated &&
            (OMITTED_SUBTREE_RE.test(raw) ||
                (i === rawLines.length - 1 && isAxTruncationFooterLine(raw)))
        ) {
            continue;
        }
        const m = LINE_RE.exec(raw);
        if (!m || !isAxRef(m[2]) || seen.has(m[2])) {
            return undefined;
        }
        seen.add(m[2]);
        out.push({ indent: m[1].length, ref: m[2], desc: m[3] });
    }
    if (truncated && out.length === 0) {
        return undefined;
    }
    return out;
}

function lineOf(l: AxSnapshotLine, ref: string): string {
    return `${' '.repeat(l.indent)}${ref} ${l.desc}`;
}

/** Each line's parent: the nearest earlier line with less indentation. */
function parents(lines: readonly AxSnapshotLine[]): number[] {
    const out: number[] = [];
    const stack: number[] = [];
    lines.forEach((l, i) => {
        while (stack.length && lines[stack[stack.length - 1]].indent >= l.indent) {
            stack.pop();
        }
        out.push(stack.length ? stack[stack.length - 1] : -1);
        stack.push(i);
    });
    return out;
}

/**
 * Pure: the diff from `base` (the model's view) to `next` (a new snapshot),
 * given `aliases[i]`: the ref in `next` of base line i's element, or "".
 */
export function computeAxDiff(
    base: readonly AxSnapshotLine[],
    next: readonly AxSnapshotLine[],
    aliases: readonly string[],
    fullTextBytes: number,
): ComputeAxDiffResult {
    if (aliases.length !== base.length) {
        return { ok: false, reason: 'alias count' };
    }
    const nextIdx = new Map<string, number>(next.map((l, i) => [l.ref, i]));
    /** next index -> base index */
    const fromBase = new Map<number, number>();
    aliases.forEach((a, bi) => {
        const ni = a ? nextIdx.get(a) : undefined;
        if (ni !== undefined && !fromBase.has(ni)) {
            fromBase.set(ni, bi);
        }
    });
    const viewRefs = next.map((l, i) => {
        const bi = fromBase.get(i);
        return bi === undefined ? l.ref : base[bi].ref;
    });
    if (new Set(viewRefs).size !== viewRefs.length) {
        return { ok: false, reason: 'ref collision' };
    }
    const baseParents = parents(base);
    const nextParents = parents(next);
    let lastBase = -1;
    const ops: AxDiffOp[] = [];
    const kept = new Set<number>();
    const viewDescs = next.map((l) => l.desc);
    for (let i = 0; i < next.length; i++) {
        const bi = fromBase.get(i);
        const np = nextParents[i];
        const parentRef = np < 0 ? '' : viewRefs[np];
        if (bi === undefined) {
            ops.push({
                kind: 'add',
                ref: next[i].ref,
                line: lineOf(next[i], next[i].ref),
                parentRef,
            });
            continue;
        }
        if (bi < lastBase) {
            return { ok: false, reason: 'reordered' };
        }
        lastBase = bi;
        const bp = baseParents[bi];
        if ((bp < 0 ? '' : base[bp].ref) !== parentRef) {
            return { ok: false, reason: 'moved' };
        }
        kept.add(bi);
        if (next[i].indent !== base[bi].indent || next[i].desc !== base[bi].desc) {
            if (
                next[i].indent === base[bi].indent &&
                isAxBoundsOnlyJitter(base[bi].desc, next[i].desc)
            ) {
                // Keep the last model-delivered bounds in `view` so repeated <= 2-unit
                // shifts cannot silently accumulate across chained diffs.
                viewDescs[i] = base[bi].desc;
            } else {
                ops.push({
                    kind: 'change',
                    ref: base[bi].ref,
                    line: lineOf(next[i], base[bi].ref),
                    parentRef: '',
                });
            }
        }
    }
    const removes: AxDiffOp[] = base
        .map((l, bi) => (kept.has(bi) ? undefined : l.ref))
        .filter((r): r is string => r !== undefined)
        .map((ref) => ({ kind: 'remove', ref, line: '', parentRef: '' }));
    const all = [...removes, ...ops];
    if (all.length > MAX_AX_DIFF_OPS) {
        return { ok: false, reason: 'too many ops' };
    }
    const churn = all.length / Math.max(base.length, next.length, 1);
    if (churn > MAX_AX_CHURN) {
        return { ok: false, reason: 'churn' };
    }
    const bytes = all.reduce(
        (n, o) =>
            n +
            Buffer.byteLength(o.ref) +
            Buffer.byteLength(o.line) +
            Buffer.byteLength(o.parentRef) +
            4,
        0,
    );
    if (bytes > MAX_AX_DIFF_BYTE_RATIO * fullTextBytes) {
        return { ok: false, reason: 'bytes' };
    }
    return {
        ok: true,
        ops: all,
        view: next.map((l, i) => ({ ...l, ref: viewRefs[i], desc: viewDescs[i] })),
    };
}

/** Pure: the proto of a diff. */
export function axDiffProto(
    baseSnapshotId: string,
    ops: readonly AxDiffOp[],
    truncated = false,
): ComputerAxDiff {
    const K = ComputerAxDiffOp_Kind;
    return create(ComputerAxDiffSchema, {
        baseSnapshotId,
        ops: ops.map((o) =>
            create(ComputerAxDiffOpSchema, {
                kind:
                    o.kind === 'add'
                        ? K.ADD
                        : o.kind === 'change'
                          ? K.CHANGE
                          : K.REMOVE,
                ref: o.ref,
                line: o.line,
                parentRef: o.parentRef,
            }),
        ),
        ...(truncated ? { truncated: true } : {}),
    });
}

/** The baselines (see the fileoverview). */
export class AxBaselineStore {
    private readonly map = new Map<string, StoredAxBaseline>();
    private gen = 0;

    private keyOf(k: AxBaselineKey): string {
        return `${k.actorId}|${k.appId.toLowerCase()}|${k.windowId}|${k.includeMenubar ? 1 : 0}|${this.gen}`;
    }

    /** Drops every baseline (the next snapshot is full). */
    clear(): void {
        this.gen++;
        this.map.clear();
    }

    /** Drops one baseline when owned by `actorId` (never affects other agents). */
    delete(id: string | undefined, actorId: string | undefined): void {
        if (!id || !actorId) {
            return;
        }
        const b = this.map.get(id);
        if (b && b.actorId === actorId) {
            this.map.delete(id);
        }
    }

    /** Drops every baseline owned by `actorId` (leaves other agents intact). */
    deleteActor(actorId: string | undefined): void {
        if (!actorId) {
            return;
        }
        for (const [id, b] of this.map) {
            if (b.actorId === actorId) {
                this.map.delete(id);
            }
        }
    }

    /**
     * The baseline a request may diff against: known, of this generation,
     * of this agent, and with room left in its chain.
     */
    usable(
        id: string | undefined,
        actorId: string,
    ): UsableAxBaseline | undefined {
        const b = id ? this.map.get(id) : undefined;
        if (
            !b ||
            !id ||
            b.actorId !== actorId ||
            b.gen !== this.gen ||
            b.chain >= MAX_AX_DIFF_CHAIN
        ) {
            return undefined;
        }
        return {
            id,
            appId: b.appId,
            includeMenubar: b.includeMenubar,
            truncated: b.truncated,
            refs: b.lines.map((l) => l.ref),
        };
    }

    /**
     * The result for a delivered snapshot: a fresh id, and the diff against
     * `baseId` when it can be one (else undefined: send the full text).
     */
    finish(
        key: AxBaselineKey,
        text: string,
        o: AxBaselineFinishOptions,
    ): AxBaselineFinishResult {
        const snapshotId = randomBytes(16).toString('base64url');
        const k = this.keyOf(key);
        const next = parseAxSnapshot(text, { truncated: o.truncated });
        let fallback: string | undefined;
        let diff: ComputerAxDiff | undefined;
        let lines: AxSnapshotLine[] | undefined = next;
        let chain = 0;
        const rawBase = o.baseId ? this.map.get(o.baseId) : undefined;
        const base =
            rawBase && rawBase.actorId === key.actorId ? rawBase : undefined;
        if (o.baseId) {
            if (!base) {
                fallback = 'unknown base';
            } else if (base.key !== k) {
                fallback = 'another app, window or generation';
            } else if (base.chain >= MAX_AX_DIFF_CHAIN) {
                fallback = 'chain';
            } else if (!next) {
                fallback = 'unparsable';
            } else if (!base.truncated && o.truncated) {
                // Surface the new truncation notice via a full snapshot once and seed
                // the truncated baseline so follow-up truncated turns diff cleanly.
                fallback = 'newly truncated';
            } else if (!o.aliases) {
                fallback = 'no aliases';
            } else {
                const r = computeAxDiff(
                    base.lines,
                    next,
                    o.aliases,
                    Buffer.byteLength(text),
                );
                if (r.ok) {
                    diff = axDiffProto(o.baseId, r.ops, o.truncated);
                    lines = r.view;
                    chain = base.chain + 1;
                } else {
                    fallback = r.reason;
                }
            }
            // A baseline is diffed against once: the model's view moved on.
            if (base) {
                this.map.delete(o.baseId);
            }
        }
        if (lines) {
            this.map.set(snapshotId, {
                key: k,
                actorId: key.actorId,
                gen: this.gen,
                appId: key.appId,
                includeMenubar: key.includeMenubar,
                truncated: o.truncated,
                lines,
                chain,
            });
            while (this.map.size > MAX_AX_BASELINES) {
                const oldest = this.map.keys().next().value;
                if (oldest === undefined) {
                    break;
                }
                this.map.delete(oldest);
            }
        }
        return {
            snapshotId,
            ...(diff ? { diff } : {}),
            ...(fallback ? { fallback } : {}),
            ...(o.truncated ? { truncated: true } : {}),
        };
    }
}
