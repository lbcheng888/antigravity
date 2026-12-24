/**
 * @fileoverview Zone B process supervisor for the untrusted CUA Script Mode
 * child `bin/agy-desktop-script` (Zone C: Swift + JavaScriptCore under
 * Seatbelt).
 *
 * The runner spawns the child with no arguments, an empty environment and
 * three pipes, sends one `{"type":"run","source":...}` line on stdin, then
 * speaks the newline-delimited JSON protocol on stdout/stdin:
 *
 *   child -> host  {"type":"rpc","id":N,"method":"...","params":{...}}
 *   host -> child  {"type":"reply","id":N,"result":{...}}
 *                  {"type":"reply","id":N,"error":{"code":"...","message":"..."}}
 *   child -> host  {"type":"done","ok":true,"value":...}
 *                  {"type":"done","ok":false,"error":{"code","message","stack"?}}
 *
 * Everything the child sends is untrusted. Any framing or protocol breach,
 * the wall-clock timeout, the RSS watchdog, an abort (USER_STOP,
 * USER_TAKEOVER, AGENT_PAUSED) or a `{kill}` from the RPC handler SIGKILLs the
 * child at once and resolves the run. `run()` never throws on child behavior
 * and its promise resolves exactly once.
 *
 * A child that exits without `done` ends the run with SCRIPT_CRASHED (exit
 * code or signal in the message), not PROTOCOL_VIOLATION, so a Zone C
 * lockdown failure (`exit(1)`) is distinguishable from a misbehaving script.
 *
 * Logging (SM-7): the runner never logs script source, RPC params, typed text,
 * return values, error messages or stderr contents. It logs lengths, counts,
 * codes and a sha256 prefix of the source only. Host-generated failure
 * messages never echo child-controlled text either.
 *
 * Node-only: no Electron imports.
 */
import {
    type ChildProcess,
    type SpawnOptions,
    execFile,
    spawn,
} from 'node:child_process';
import * as crypto from 'node:crypto';
import type { EventEmitter } from 'node:events';

/** Maximum stdout line length in bytes, excluding the newline (P1-1). */
export const MAX_STDOUT_LINE_BYTES = 4 * 1024 * 1024;
/** Maximum total stderr bytes before the child is killed (P1-1). */
export const MAX_STDERR_BYTES = 64 * 1024;
/** Number of leading stderr bytes kept for diagnostics. */
export const STDERR_HEAD_BYTES = 2 * 1024;
/** Cap for `message` and `stack` of a script error, in UTF-8 bytes. */
export const MAX_SCRIPT_ERROR_TEXT_BYTES = 2 * 1024;
/** Default wall-clock limit for one script. */
export const DEFAULT_SCRIPT_TIMEOUT_MS = 60000;
/** Upper bound for the wall-clock limit (SM-4). */
export const MAX_SCRIPT_TIMEOUT_MS = 120000;
/** RSS watchdog poll interval (P1-1). */
export const RSS_POLL_INTERVAL_MS = 150;
/** RSS limit for the child (P1-1). */
export const MAX_SCRIPT_RSS_BYTES = 256 * 1024 * 1024;
/**
 * How long to wait for `close` (all stdio drained) after `exit` before
 * treating the child as crashed anyway.
 */
export const EXIT_CLOSE_GRACE_MS = 500;
/** Maximum length of an RPC method name. */
export const MAX_RPC_METHOD_LENGTH = 64;

/** Failure codes produced by the runner itself. */
export const ScriptRunnerCode = {
    PROTOCOL_VIOLATION: 'PROTOCOL_VIOLATION',
    SCRIPT_TIMEOUT: 'SCRIPT_TIMEOUT',
    MEMORY_LIMIT_EXCEEDED: 'MEMORY_LIMIT_EXCEEDED',
    /** The child exited (or was killed by someone else) without `done`. */
    SCRIPT_CRASHED: 'SCRIPT_CRASHED',
    SCRIPT_SPAWN_FAILED: 'SCRIPT_SPAWN_FAILED',
    SCRIPT_ERROR: 'SCRIPT_ERROR',
    /** The injected `onRpc` handler threw, rejected or returned garbage. */
    INTERNAL_ERROR: 'INTERNAL_ERROR',
    /** `run()` was called while another run is active on this runner. */
    RUNNER_BUSY: 'RUNNER_BUSY',
    /** AbortSignal fired without a `{code}` reason. */
    ABORTED: 'ABORTED',
} as const;

export type ScriptRunnerCodeValue =
    (typeof ScriptRunnerCode)[keyof typeof ScriptRunnerCode];

/**
 * Error codes a script may report in `done ok:false`. These are the catchable
 * UI misses (P0-4) plus SCRIPT_ERROR. Any other code reported by the child is
 * replaced by SCRIPT_ERROR so that an untrusted script cannot impersonate a
 * host fence such as USER_STOP or APP_NEEDS_PERMISSION.
 */
export const DEFAULT_SCRIPT_ERROR_CODES: ReadonlySet<string> = new Set([
    'SCRIPT_ERROR',
    'ACTION_FAILED',
    'STALE_REF',
    'ELEMENT_NOT_FOUND',
    'ELEMENT_DISABLED',
    'AX_ACTION_FAILED',
    'ACTION_NOT_SUPPORTED',
    'NOT_IMPLEMENTED',
    'VALUE_NOT_APPLIED',
    'NO_AX_ACTION',
    'SELECTION_UNCHANGED',
    'NO_WINDOW',
    'WINDOW_MINIMIZED_OR_CLOSED',
    'WINDOW_OFF_DISPLAY',
    'WINDOW_PROTECTED',
    'HOVER_OCCLUDED',
]);

export type ScriptRpcReply =
    | { result: Record<string, unknown> }
    | { error: { code: string; message: string } }
    | { kill: { code: string; message: string } };

export type ScriptRpcHandler = (
    method: string,
    params: Record<string, unknown>,
    id: number,
) => ScriptRpcReply | Promise<ScriptRpcReply>;

export type ScriptOutcome =
    | { ok: true; valueJson: string }
    | {
          ok: false;
          code: string;
          message: string;
          killed: boolean;
          desktopCode?: string;
          stack?: string;
      };

export interface ScriptRunDiagnostics {
    sourceBytes: number;
    sourceSha256Prefix: string;
    durationMs: number;
    rpcCount: number;
    stderrBytes: number;
    stderrHead: string;
    exitCode: number | null;
    exitSignal: NodeJS.Signals | null;
}

export type ScriptLogFields = Record<string, string | number | boolean | null>;

export interface ScriptRunnerOptions {
    binaryPath: string;
    spawnFn?: (
        command: string,
        args: readonly string[],
        options: SpawnOptions,
    ) => ChildProcess;
    rssBytes?: (pid: number) => Promise<number | undefined>;
    allowedScriptErrorCodes?: ReadonlySet<string>;
    log?: (event: string, fields: ScriptLogFields) => void;
}

export interface ScriptRunOptions {
    timeoutMs?: number;
    signal?: AbortSignal;
    contractVersion?: number;
    mode?: 'bg' | 'fg';
    onRpc: ScriptRpcHandler;
}

/** Default RSS probe: `ps -o rss= -p <pid>` (KiB), undefined on any error. */
export function defaultRssBytes(pid: number): Promise<number | undefined> {
    return new Promise((resolve) => {
        try {
            execFile(
                'ps',
                ['-o', 'rss=', '-p', String(pid)],
                { timeout: 1000 },
                (err, stdout) => {
                    if (err) {
                        resolve(undefined);
                        return;
                    }
                    const kib = Number.parseInt(String(stdout).trim(), 10);
                    resolve(
                        Number.isFinite(kib) && kib >= 0 ? kib * 1024 : undefined,
                    );
                },
            );
        } catch {
            resolve(undefined);
        }
    });
}

const defaultSpawn = (
    command: string,
    args: readonly string[],
    options: SpawnOptions,
): ChildProcess => spawn(command, args, options);

/**
 * Supervises one `agy-desktop-script` child at a time. Reusable: once a run
 * settles, `run()` may be called again.
 */
export class ScriptRunner {
    private readonly options: ScriptRunnerOptions;
    private active: ScriptRun | null = null;
    private diagnostics: ScriptRunDiagnostics | null = null;

    constructor(options: ScriptRunnerOptions) {
        this.options = options;
    }

    /** Runs `source` in a fresh child. Never rejects. */
    run(source: string, options: ScriptRunOptions): Promise<ScriptOutcome> {
        if (this.active) {
            return Promise.resolve({
                ok: false,
                code: ScriptRunnerCode.RUNNER_BUSY,
                message: 'another script is already running',
                killed: false,
            });
        }
        return new Promise((resolve) => {
            const run = new ScriptRun(
                this.options,
                String(source),
                options,
                (outcome, diagnostics) => {
                    if (this.active === run) {
                        this.active = null;
                    }
                    this.diagnostics = diagnostics;
                    resolve(outcome);
                },
            );
            this.active = run;
            run.start();
        });
    }

    /**
     * SIGKILLs the active child synchronously and resolves its run with `code`.
     * Returns false if no run is active.
     */
    abort(code: string, message?: string): boolean {
        return this.active?.abort(code, message) ?? false;
    }

    /** True while a run is in progress. */
    get running(): boolean {
        return this.active !== null;
    }

    /** Diagnostics of the most recently settled run. */
    get lastDiagnostics(): ScriptRunDiagnostics | null {
        return this.diagnostics;
    }
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
    return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function clampTimeout(timeoutMs: number | undefined): number {
    if (
        typeof timeoutMs !== 'number' ||
        !Number.isFinite(timeoutMs) ||
        timeoutMs <= 0
    ) {
        return DEFAULT_SCRIPT_TIMEOUT_MS;
    }
    return Math.max(1, Math.min(Math.floor(timeoutMs), MAX_SCRIPT_TIMEOUT_MS));
}

/** Truncates `s` to at most `maxBytes` UTF-8 bytes on a code point boundary. */
export function truncateUtf8(s: string, maxBytes: number): string {
    if (Buffer.byteLength(s, 'utf8') <= maxBytes) {
        return s;
    }
    let out = '';
    let bytes = 0;
    for (const ch of s) {
        const n = Buffer.byteLength(ch, 'utf8');
        if (bytes + n > maxBytes) {
            break;
        }
        out += ch;
        bytes += n;
    }
    return out;
}

function errorCode(e: unknown): string {
    if (typeof e === 'object' && e !== null) {
        const code = (e as { code?: unknown }).code;
        if (typeof code === 'string' && /^[A-Z0-9_]{1,32}$/.test(code)) {
            return code;
        }
    }
    return 'unknown';
}

function abortReason(reason: unknown): { code: string; message: string } {
    if (typeof reason === 'object' && reason !== null) {
        const { code, message } = reason as { code?: unknown; message?: unknown };
        if (typeof code === 'string' && code.length > 0) {
            return {
                code,
                message:
                    typeof message === 'string' ? message : 'script run aborted',
            };
        }
    }
    return { code: ScriptRunnerCode.ABORTED, message: 'script run aborted' };
}

const noop = (): void => {};

/** State of one run. Every callback checks `settled` first. */
class ScriptRun {
    private readonly runnerOptions: ScriptRunnerOptions;
    private readonly source: string;
    private readonly runOptions: ScriptRunOptions;
    private readonly onSettle: (
        outcome: ScriptOutcome,
        diagnostics: ScriptRunDiagnostics,
    ) => void;
    private settled = false;
    private child: ChildProcess | null = null;
    private exited = false;
    private killSent = false;
    private exitCode: number | null = null;
    private exitSignal: NodeJS.Signals | null = null;
    private stdoutChunks: Buffer[] = [];
    private stdoutBytes = 0;
    private stderrBytes = 0;
    private stderrHead: Buffer[] = [];
    private stderrHeadBytes = 0;
    private pendingRpcId: number | null = null;
    private lastFailedRpcCode: string | null = null;
    private lastRpcId = 0;
    private rpcCount = 0;
    private timeoutTimer: ReturnType<typeof setTimeout> | null = null;
    private rssTimer: ReturnType<typeof setInterval> | null = null;
    private exitGraceTimer: ReturnType<typeof setTimeout> | null = null;
    private rssPollInFlight = false;
    private readonly cleanups: Array<() => void> = [];
    private readonly startedAt = Date.now();
    private readonly timeoutMs: number;
    private readonly sourceBytes: number;
    private readonly sourceSha256Prefix: string;
    private readonly allowedErrorCodes: ReadonlySet<string>;

    constructor(
        runnerOptions: ScriptRunnerOptions,
        source: string,
        runOptions: ScriptRunOptions,
        onSettle: (
            outcome: ScriptOutcome,
            diagnostics: ScriptRunDiagnostics,
        ) => void,
    ) {
        this.runnerOptions = runnerOptions;
        this.source = source;
        this.runOptions = runOptions;
        this.onSettle = onSettle;
        this.timeoutMs = clampTimeout(runOptions.timeoutMs);
        this.sourceBytes = Buffer.byteLength(source, 'utf8');
        this.sourceSha256Prefix = crypto
            .createHash('sha256')
            .update(source, 'utf8')
            .digest('hex')
            .slice(0, 12);
        this.allowedErrorCodes =
            runnerOptions.allowedScriptErrorCodes ?? DEFAULT_SCRIPT_ERROR_CODES;
    }

    start(): void {
        this.runnerOptions.log?.('script_run_start', {
            sourceBytes: this.sourceBytes,
            sourceSha256Prefix: this.sourceSha256Prefix,
            timeoutMs: this.timeoutMs,
        });
        const { signal } = this.runOptions;
        if (signal?.aborted) {
            const { code, message } = abortReason(signal.reason);
            this.fail(code, message, false);
            return;
        }
        if (this.runOptions.mode === 'fg') {
            this.fail(
                'ACTION_NOT_SUPPORTED',
                'foreground script mode is not registered on this runner',
                false,
            );
            return;
        }
        let child: ChildProcess;
        try {
            child = (this.runnerOptions.spawnFn ?? defaultSpawn)(
                this.runnerOptions.binaryPath,
                [],
                { stdio: ['pipe', 'pipe', 'pipe'], env: {} },
            );
        } catch (e) {
            this.fail(
                ScriptRunnerCode.SCRIPT_SPAWN_FAILED,
                `spawn failed: ${errorCode(e)}`,
                false,
            );
            return;
        }
        this.child = child;
        const { stdin, stdout, stderr } = child;
        this.listen(child, 'error', (err: unknown) => {
            // After a successful spawn, 'error' only reports a failed kill/send;
            // 'exit'/'close' still decide the outcome.
            if (child.pid === undefined) {
                this.fail(
                    ScriptRunnerCode.SCRIPT_SPAWN_FAILED,
                    `spawn failed: ${errorCode(err)}`,
                    false,
                );
            }
        });
        if (!stdin || !stdout || !stderr) {
            this.killAndFail(
                ScriptRunnerCode.SCRIPT_SPAWN_FAILED,
                'child is missing a stdio pipe',
            );
            return;
        }
        this.listen(stdin, 'error', noop); // EPIPE once the child is gone.
        this.listen(stdout, 'error', noop);
        this.listen(stderr, 'error', noop);
        this.listen(stdout, 'data', (chunk: Buffer | string) =>
            this.onStdout(chunk),
        );
        this.listen(stderr, 'data', (chunk: Buffer | string) =>
            this.onStderr(chunk),
        );
        this.listen(child, 'exit', (code: number | null, sig: NodeJS.Signals | null) =>
            this.onExit(code, sig),
        );
        this.listen(child, 'close', (code: number | null, sig: NodeJS.Signals | null) =>
            this.onClose(code, sig),
        );
        if (signal) {
            const onAbort = () => {
                const { code, message } = abortReason(signal.reason);
                this.abort(code, message);
            };
            signal.addEventListener('abort', onAbort, { once: true });
            this.cleanups.push(() => signal.removeEventListener('abort', onAbort));
        }
        this.timeoutTimer = setTimeout(() => {
            this.killAndFail(
                ScriptRunnerCode.SCRIPT_TIMEOUT,
                `script exceeded its ${this.timeoutMs} ms wall-clock limit`,
            );
        }, this.timeoutMs);
        this.rssTimer = setInterval(() => {
            void this.pollRss();
        }, RSS_POLL_INTERVAL_MS);
        const runMsg: Record<string, unknown> = {
            type: 'run',
            source: this.source,
        };
        if (this.runOptions.contractVersion === 2) {
            runMsg['contractVersion'] = 2;
        }
        if (this.runOptions.mode !== undefined) {
            runMsg['mode'] = this.runOptions.mode;
        }
        this.writeLine(runMsg);
    }

    abort(code: string, message?: string): boolean {
        if (this.settled) {
            return false;
        }
        this.killAndFail(
            String(code) || ScriptRunnerCode.ABORTED,
            String(message ?? ''),
        );
        return true;
    }

    private listen(
        emitter: EventEmitter,
        event: string,
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        fn: (...args: any[]) => void,
    ): void {
        emitter.on(event, fn);
        this.cleanups.push(() => emitter.off(event, fn));
    }

    // ---- stdout framing -----------------------------------------------------
    private onStdout(data: Buffer | string): void {
        if (this.settled) {
            return;
        }
        const chunk = typeof data === 'string' ? Buffer.from(data, 'utf8') : data;
        let start = 0;
        while (!this.settled) {
            const nl = chunk.indexOf(0x0a, start);
            if (nl === -1) {
                const rest = chunk.length - start;
                if (rest > 0) {
                    this.stdoutBytes += rest;
                    if (this.stdoutBytes > MAX_STDOUT_LINE_BYTES) {
                        this.protocolViolation('stdout line exceeds 4 MiB');
                        return;
                    }
                    this.stdoutChunks.push(Buffer.from(chunk.subarray(start)));
                }
                return;
            }
            const lineBytes = this.stdoutBytes + (nl - start);
            if (lineBytes > MAX_STDOUT_LINE_BYTES) {
                this.protocolViolation('stdout line exceeds 4 MiB');
                return;
            }
            const tail = chunk.subarray(start, nl);
            const line =
                this.stdoutChunks.length > 0
                    ? Buffer.concat([...this.stdoutChunks, tail], lineBytes)
                    : tail;
            this.stdoutChunks = [];
            this.stdoutBytes = 0;
            start = nl + 1;
            this.onLine(line);
        }
    }

    private onLine(line: Buffer): void {
        let msg: unknown;
        try {
            msg = JSON.parse(line.toString('utf8'));
        } catch {
            this.protocolViolation('stdout line is not valid JSON');
            return;
        }
        if (!isPlainObject(msg) || typeof msg['type'] !== 'string') {
            this.protocolViolation('stdout message is not an object with a type');
            return;
        }
        switch (msg['type']) {
            case 'rpc':
                this.onRpcMessage(msg);
                return;
            case 'done':
                this.onDone(msg);
                return;
            default:
                this.protocolViolation('unexpected stdout message type');
        }
    }

    // ---- RPC ----------------------------------------------------------------
    private onRpcMessage(msg: Record<string, unknown>): void {
        const { id, method, params } = msg;
        if (typeof id !== 'number' || !Number.isSafeInteger(id) || id <= 0) {
            this.protocolViolation('rpc id must be a positive integer');
            return;
        }
        if (this.pendingRpcId !== null) {
            this.protocolViolation('rpc sent while another rpc is in flight');
            return;
        }
        if (id <= this.lastRpcId) {
            this.protocolViolation('rpc id is not strictly increasing');
            return;
        }
        if (
            typeof method !== 'string' ||
            method.length === 0 ||
            method.length > MAX_RPC_METHOD_LENGTH
        ) {
            this.protocolViolation('rpc method must be a non-empty string');
            return;
        }
        if (!isPlainObject(params)) {
            this.protocolViolation('rpc params must be an object');
            return;
        }
        this.lastRpcId = id;
        this.pendingRpcId = id;
        this.lastFailedRpcCode = null;
        this.rpcCount++;
        let pending: Promise<ScriptRpcReply>;
        try {
            pending = Promise.resolve(this.runOptions.onRpc(method, params, id));
        } catch {
            this.onRpcHandlerFailed(id);
            return;
        }
        pending.then(
            (result) => this.onRpcResult(id, result),
            () => this.onRpcHandlerFailed(id),
        );
    }

    private onRpcResult(id: number, r: unknown): void {
        if (this.settled || this.pendingRpcId !== id) {
            return; // Late result after settle: dropped.
        }
        this.pendingRpcId = null;
        if (isPlainObject(r) && isPlainObject(r['kill'])) {
            const { code, message } = r['kill'];
            this.killAndFail(
                typeof code === 'string' && code
                    ? code
                    : ScriptRunnerCode.INTERNAL_ERROR,
                typeof message === 'string' ? message : '',
            );
            return;
        }
        if (isPlainObject(r) && isPlainObject(r['error'])) {
            const { code, message } = r['error'];
            const errCode =
                typeof code === 'string' ? code : ScriptRunnerCode.SCRIPT_ERROR;
            this.lastFailedRpcCode = errCode || null;
            this.writeLine({
                type: 'reply',
                id,
                error: {
                    code: errCode,
                    message: typeof message === 'string' ? message : '',
                },
            });
            return;
        }
        if (isPlainObject(r) && isPlainObject(r['result'])) {
            this.lastFailedRpcCode = null;
            this.writeLine({ type: 'reply', id, result: r['result'] });
            return;
        }
        this.killAndFail(
            ScriptRunnerCode.INTERNAL_ERROR,
            'rpc handler returned a malformed result',
        );
    }

    private onRpcHandlerFailed(id: number): void {
        if (this.settled || this.pendingRpcId !== id) {
            return;
        }
        this.pendingRpcId = null;
        this.killAndFail(ScriptRunnerCode.INTERNAL_ERROR, 'rpc handler failed');
    }

    private writeLine(obj: Record<string, unknown>): void {
        let line: string;
        try {
            line = JSON.stringify(obj) + '\n';
        } catch {
            this.killAndFail(
                ScriptRunnerCode.INTERNAL_ERROR,
                'failed to serialize a message for the script',
            );
            return;
        }
        try {
            this.child?.stdin?.write(line);
        } catch {
            // The child is gone; 'exit'/'close' decide the outcome.
        }
    }

    // ---- done ---------------------------------------------------------------
    private onDone(msg: Record<string, unknown>): void {
        if (this.pendingRpcId !== null) {
            this.protocolViolation('done sent while an rpc is in flight');
            return;
        }
        if (msg['ok'] === true) {
            const valueJson = JSON.stringify(msg['value']) ?? 'null';
            this.settle({ ok: true, valueJson });
            return;
        }
        if (msg['ok'] !== false) {
            this.protocolViolation('done.ok must be a boolean');
            return;
        }
        const err = msg['error'];
        if (!isPlainObject(err)) {
            this.protocolViolation('done.error must be an object');
            return;
        }
        // An uncaught DesktopError comes as SCRIPT_ERROR with its own code in
        // desktop_code: report that UI miss if it is an allowed one.
        const desktopCode = err['desktop_code'];
        const verifiedDesktopCode =
            typeof desktopCode === 'string' &&
            desktopCode &&
            this.lastFailedRpcCode !== null &&
            desktopCode === this.lastFailedRpcCode
                ? desktopCode
                : undefined;
        const reported =
            typeof desktopCode === 'string' && desktopCode
                ? desktopCode
                : err['code'];
        const code =
            typeof reported === 'string' &&
            (this.allowedErrorCodes.has(reported) ||
                (verifiedDesktopCode === 'TARGET_CHANGED' &&
                    reported === 'TARGET_CHANGED'))
                ? reported
                : ScriptRunnerCode.SCRIPT_ERROR;
        const message =
            typeof err['message'] === 'string'
                ? truncateUtf8(err['message'], MAX_SCRIPT_ERROR_TEXT_BYTES)
                : '';
        const outcome: Extract<ScriptOutcome, { ok: false }> = {
            ok: false,
            code,
            message,
            killed: false,
            ...(typeof desktopCode === 'string' &&
            desktopCode &&
            this.lastFailedRpcCode !== null &&
            desktopCode === this.lastFailedRpcCode
                ? { desktopCode }
                : {}),
        };
        if (typeof err['stack'] === 'string') {
            outcome.stack = truncateUtf8(
                err['stack'],
                MAX_SCRIPT_ERROR_TEXT_BYTES,
            );
        }
        this.settle(outcome);
    }

    // ---- stderr, exit, watchdogs --------------------------------------------
    private onStderr(data: Buffer | string): void {
        if (this.settled) {
            return;
        }
        const chunk = typeof data === 'string' ? Buffer.from(data, 'utf8') : data;
        this.stderrBytes += chunk.length;
        if (this.stderrHeadBytes < STDERR_HEAD_BYTES) {
            const keep = chunk.subarray(
                0,
                STDERR_HEAD_BYTES - this.stderrHeadBytes,
            );
            this.stderrHead.push(Buffer.from(keep));
            this.stderrHeadBytes += keep.length;
        }
        if (this.stderrBytes > MAX_STDERR_BYTES) {
            this.protocolViolation('stderr exceeds 64 KiB');
        }
    }

    private onExit(code: number | null, sig: NodeJS.Signals | null): void {
        if (this.settled) {
            return;
        }
        this.exited = true;
        this.exitCode = code;
        this.exitSignal = sig;
        // Normally 'close' follows once stdout is drained; don't wait forever if
        // a stray descriptor keeps a pipe open.
        this.exitGraceTimer ??= setTimeout(
            () => this.onClose(code, sig),
            EXIT_CLOSE_GRACE_MS,
        );
    }

    private onClose(code: number | null, sig: NodeJS.Signals | null): void {
        if (this.settled) {
            return;
        }
        if (!this.exited) {
            this.exited = true;
            this.exitCode = code;
            this.exitSignal = sig;
        }
        const how =
            this.exitSignal !== null
                ? `signal ${this.exitSignal}`
                : `exit code ${this.exitCode}`;
        this.fail(
            ScriptRunnerCode.SCRIPT_CRASHED,
            `script exited without done (${how})`,
            false,
        );
    }

    private async pollRss(): Promise<void> {
        const pid = this.child?.pid;
        if (this.settled || this.rssPollInFlight || pid === undefined) {
            return;
        }
        this.rssPollInFlight = true;
        let bytes: number | undefined;
        try {
            bytes = await (this.runnerOptions.rssBytes ?? defaultRssBytes)(pid);
        } catch {
            bytes = undefined;
        } finally {
            this.rssPollInFlight = false;
        }
        if (this.settled || bytes === undefined) {
            return;
        }
        if (bytes > MAX_SCRIPT_RSS_BYTES) {
            this.killAndFail(
                ScriptRunnerCode.MEMORY_LIMIT_EXCEEDED,
                `script RSS ${Math.round(bytes / (1024 * 1024))} MiB exceeds 256 MiB`,
            );
        }
    }

    // ---- settle -------------------------------------------------------------
    private protocolViolation(message: string): void {
        this.killAndFail(ScriptRunnerCode.PROTOCOL_VIOLATION, message);
    }

    private killAndFail(code: string, message: string): void {
        if (this.settled) {
            return;
        }
        this.kill();
        this.fail(code, message, true);
    }

    private fail(code: string, message: string, killed: boolean): void {
        this.settle({ ok: false, code, message, killed });
    }

    private kill(): void {
        const child = this.child;
        if (!child || this.exited || this.killSent) {
            return;
        }
        this.killSent = true;
        try {
            child.kill('SIGKILL');
        } catch {
            // Already gone.
        }
    }

    private settle(outcome: ScriptOutcome): void {
        if (this.settled) {
            return;
        }
        this.settled = true;
        if (this.timeoutTimer) {
            clearTimeout(this.timeoutTimer);
        }
        if (this.exitGraceTimer) {
            clearTimeout(this.exitGraceTimer);
        }
        if (this.rssTimer) {
            clearInterval(this.rssTimer);
        }
        this.timeoutTimer = null;
        this.exitGraceTimer = null;
        this.rssTimer = null;
        for (const cleanup of this.cleanups.splice(0)) {
            cleanup();
        }
        this.stdoutChunks = [];
        const child = this.child;
        if (child) {
            // Keep late stream/child errors from becoming uncaught exceptions.
            child.on('error', noop);
            for (const stream of [child.stdin, child.stdout, child.stderr]) {
                if (stream) {
                    stream.on('error', noop);
                    stream.destroy();
                }
            }
            this.kill(); // No-op if already killed or exited.
        }
        const diagnostics: ScriptRunDiagnostics = {
            sourceBytes: this.sourceBytes,
            sourceSha256Prefix: this.sourceSha256Prefix,
            durationMs: Date.now() - this.startedAt,
            rpcCount: this.rpcCount,
            stderrBytes: this.stderrBytes,
            stderrHead: Buffer.concat(this.stderrHead).toString('utf8'),
            exitCode: this.exitCode,
            exitSignal: this.exitSignal,
        };
        const fields: ScriptLogFields = {
            ok: outcome.ok,
            code: outcome.ok ? 'OK' : outcome.code,
            killed: outcome.ok ? false : outcome.killed,
            durationMs: diagnostics.durationMs,
            rpcCount: diagnostics.rpcCount,
            stderrBytes: diagnostics.stderrBytes,
            sourceSha256Prefix: this.sourceSha256Prefix,
        };
        if (outcome.ok) {
            fields['valueBytes'] = Buffer.byteLength(outcome.valueJson, 'utf8');
        }
        this.runnerOptions.log?.('script_run_end', fields);
        this.onSettle(outcome, diagnostics);
    }
}
