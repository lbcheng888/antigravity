import { execFile, spawn, type ChildProcess } from 'child_process';
import { randomBytes, timingSafeEqual } from 'crypto';
import { EventEmitter } from 'events';
import * as net from 'net';
import * as readline from 'readline';
import { FrameParser, type FrameRecord } from '../desktopHost/frames';

export interface RunFileOptions {
  env?: NodeJS.ProcessEnv;
  timeoutMs: number;
}

export type RunFileFn = (
  file: string,
  args: string[],
  opts: RunFileOptions,
) => Promise<string>;

export interface ProbeHelperOptions {
  noTcc?: boolean;
  bgInput?: boolean;
}

export interface HelperGrants {
  accessibility: boolean;
  screen_recording: boolean;
  checked?: boolean;
}

export interface HelperReply {
  ok: boolean;
  id?: number;
  error_code?: string;
  error?: string;
  reason?: string;
  event?: string;
  [key: string]: unknown;
}

export interface HelperProbeResult extends HelperReply {
  ok: true;
  grants: HelperGrants;
}

export interface JsonLinesProcessOptions {
  name?: string;
  env?: NodeJS.ProcessEnv;
  platform?: NodeJS.Platform;
  framePipe?: boolean;
  mediaOut?: boolean;
}

export interface DesktopHelperOptions {
  name?: string;
  env?: NodeJS.ProcessEnv;
  platform?: NodeJS.Platform;
  framePipe?: boolean;
}

export interface HelperCallOptions {
  onlyIfRunning?: boolean;
  softTimeout?: boolean;
}

interface PendingCall {
  resolve: (reply: HelperReply) => void;
  timer: ReturnType<typeof setTimeout>;
  gen: number;
}

const runFile: RunFileFn = (file, args, o) =>
  new Promise((resolve, reject) => {
    execFile(
      file,
      args,
      {
        timeout: o.timeoutMs,
        windowsHide: true,
        ...(o.env ? { env: o.env } : {}),
      },
      (err, stdout) => (err ? reject(err) : resolve(String(stdout))),
    );
  });

const ONE_SHOT_PROBE_TIMEOUT_MS = 5000;

/**
 * Runs `agy-desktop-helper probe` once and parses its JSON line: the TCC
 * grants as the actuating binary reads them (the code path `serve` uses),
 * fresh rather than a long-lived process's cached
 * CGPreflightScreenCaptureAccess(). Read-only (it never prompts, activates
 * or takes input).
 *
 * `noTcc` adds `--no-tcc`: no TCC check at all, and both grants are false
 * (`checked: false`). Even the non-prompting checks, from a fresh process,
 * make macOS 15 add the app to the Accessibility / Screen Recording list (or
 * re-add a deleted row) and show its alert, so frequent probes must use it
 * (index.ts's idle probe; it never runs a plain one).
 */
export async function probeHelperOnce(
  binaryPath: string,
  env?: NodeJS.ProcessEnv,
  run: RunFileFn = runFile,
  opts: ProbeHelperOptions = {},
): Promise<HelperProbeResult> {
  const args = ['probe'];
  if (opts.noTcc) {
    args.push('--no-tcc');
  }
  if (opts.bgInput) {
    args.push('--bg-input');
  }
  const out = await run(binaryPath, args, {
    env,
    timeoutMs: ONE_SHOT_PROBE_TIMEOUT_MS,
  });
  const line = out.trim().split('\n').pop() ?? '';
  const p = JSON.parse(line) as Partial<HelperProbeResult>;
  if (
    typeof p.grants?.accessibility !== 'boolean' ||
    typeof p.grants?.screen_recording !== 'boolean'
  ) {
    throw new Error('helper probe: no grants in its output');
  }
  return { ...p, ok: true, grants: p.grants };
}

/**
 * Media fd backlog above which writeMedia drops instead of buffering (8 MiB,
 * matched to MAX_FRAME_PAYLOAD_BYTES so multi-viewer / multi-stream 2560 px
 * IDR keyframe bursts pass without spurious drops while keeping memory bounded).
 */
export const MAX_MEDIA_BACKLOG_BYTES = 8 * 1024 * 1024;
const DEFAULT_TIMEOUT_MS = 20000;
const MAX_RESTART_DELAY_MS = 10000;

/** Raw byte length of the Windows named-pipe handshake token (64 hex chars). */
export const NAMED_PIPE_TOKEN_BYTES = 32;
/** Time allowed for a connecting client to deliver the 32-byte auth token. */
export const NAMED_PIPE_AUTH_TIMEOUT_MS = 5000;
/** Max concurrent unauthenticated connections before evicting the oldest. */
export const MAX_PENDING_PIPE_CONNECTIONS = 16;
/** Time after spawn for the child to authenticate before closing the server. */
export const NAMED_PIPE_SERVER_AUTH_TIMEOUT_MS = 30000;

export class JsonLinesProcess extends EventEmitter {
  private proc: ChildProcess | null = null;
  private nextId = 1;
  private pending = new Map<number, PendingCall>();
  private stopped = false;
  private restartDelay = 500;
  private restartTimer: ReturnType<typeof setTimeout> | null = null;
  private mediaPipe: NodeJS.WritableStream & {
    destroyed?: boolean;
    writable?: boolean;
    writableLength?: number;
  } | undefined;
  /** Stdin JSON lines queued while a Windows named-pipe server is binding. */
  private pendingStdin: string[] | null = null;
  private cleanupPipe: (() => void) | undefined;
  private lastBindError: string | undefined;
  private spawnGeneration = 0;
  private everStarted = false;

  constructor(
    protected readonly binaryPath: string,
    protected readonly log: (m: string) => void = (m) => console.log(m),
    /** Extra `serve` args, e.g. ['--hub-pid', '123', '--hub-path', '/x.app']. */
    protected readonly serveArgs: string[] = [],
    protected readonly opts: JsonLinesProcessOptions = {},
  ) {
    super();
  }

  onReady(cb: (msg: HelperReply) => void): void {
    this.on('ready', cb);
  }

  onExit(cb: (reason: string) => void): () => void {
    this.on('helper_exit', cb);
    let removed = false;
    return () => {
      if (removed) {
        return;
      }
      removed = true;
      this.off('helper_exit', cb);
    };
  }

  onFrame(cb: (record: FrameRecord) => void): () => void {
    this.on('frame', cb);
    let removed = false;
    return () => {
      if (removed) {
        return;
      }
      removed = true;
      this.off('frame', cb);
    };
  }

  onEvent<T extends object = HelperReply>(
    name: string,
    cb: (msg: T) => void,
  ): () => void {
    const listener = cb as (...args: unknown[]) => void;
    this.on(name, listener);
    let removed = false;
    return () => {
      if (removed) {
        return;
      }
      removed = true;
      this.off(name, listener);
    };
  }

  /**
   * Writes bytes to the child's fd 3 (`mediaOut`). False, and nothing
   * written, when the child isn't running or appending `buf` would push the
   * queued backlog past {@link MAX_MEDIA_BACKLOG_BYTES}: media is dropped
   * rather than buffered beyond the cap, while a single valid record up to
   * {@link MAX_MEDIA_BACKLOG_BYTES} on an empty queue is admitted.
   */
  writeMedia(buf: Buffer | Uint8Array): boolean {
    const out = this.mediaPipe;
    if (!out || out.destroyed || !out.writable) {
      return false;
    }
    if ((out.writableLength ?? 0) + buf.byteLength > MAX_MEDIA_BACKLOG_BYTES) {
      return false;
    }
    out.write(buf);
    return true;
  }

  notify(op: string, args: Record<string, unknown> = {}): void {
    if (this.stopped) {
      return;
    }
    const line = JSON.stringify({ ...args, op }) + '\n';
    if (this.pendingStdin !== null) {
      this.pendingStdin.push(line);
      return;
    }
    const proc = this.proc;
    if (!proc || proc.exitCode !== null || proc.killed) {
      return;
    }
    proc.stdin?.write(line);
  }

  /** True once the child was spawned (see DesktopHelperLike.started). */
  get started(): boolean {
    return this.everStarted;
  }

  /** True while the child process runs or binds its Windows named pipe. */
  get running(): boolean {
    if (this.stopped) {
      return false;
    }
    if (this.pendingStdin !== null) {
      return true;
    }
    return !!this.proc && this.proc.exitCode === null && !this.proc.killed;
  }

  /** Starts the child now (otherwise the first call starts it). */
  start(): void {
    if (!this.stopped) {
      this.ensureStarted();
    }
  }

  private get tag(): string {
    return `[${this.opts.name ?? 'DesktopHelper'}]`;
  }

  private get useWindowsNamedPipe(): boolean {
    const platform = this.opts.platform ?? process.platform;
    return (
      platform === 'win32' && (!!this.opts.framePipe || !!this.opts.mediaOut)
    );
  }

  private teardownPipe(): void {
    const fn = this.cleanupPipe;
    this.cleanupPipe = undefined;
    fn?.();
  }

  /**
   * Starts the helper if it is not running (or already binding its Windows
   * sideband pipe). Returns the running ChildProcess, or null when stdin lines
   * should be appended to {@link pendingStdin} until the pipe finishes binding.
   */
  private ensureStarted(): ChildProcess | null {
    if (this.proc && this.proc.exitCode === null && !this.proc.killed) {
      return this.proc;
    }
    if (this.pendingStdin !== null) {
      return null;
    }
    // Tear down any superseded generation before starting a new one (e.g. a
    // killed process whose async 'exit' event has not fired yet), failing any
    // orphan pending calls still bound to the dead process immediately.
    const prevProc = this.proc;
    const prevGen = this.spawnGeneration;
    this.teardownPipe();
    this.mediaPipe = undefined;
    this.proc = null;
    this.lastBindError = undefined;
    if (prevProc !== null) {
      const detail =
        prevProc.exitCode !== null
          ? `code=${prevProc.exitCode}`
          : 'killed before exit';
      this.failGeneration(
        prevGen,
        `helper superseded (${detail}); starting replacement`,
      );
    }
    this.everStarted = true;
    const gen = ++this.spawnGeneration;
    if (this.useWindowsNamedPipe) {
      this.startWithWindowsNamedPipe(gen);
      return this.proc;
    }
    return this.spawnProcess(
      [],
      undefined,
      !!this.opts.framePipe || !!this.opts.mediaOut,
      gen,
      undefined,
    );
  }

  /**
   * On Windows, Go's `os.NewFile(3, ...)` cannot inherit MSVCRT extra stdio
   * fds, so frame/media streams run over a single-use local named pipe
   * authenticated by a 32-byte random token sent as the first bytes on the
   * socket before any AGYF frames flow.
   */
  private startWithWindowsNamedPipe(gen: number): void {
    const kind = this.opts.framePipe ? 'frame' : 'media';
    const suffix = randomBytes(16).toString('hex');
    const pipePath = `\\\\.\\pipe\\agy-desktop-${kind}-${process.pid}-${suffix}`;
    const token = randomBytes(NAMED_PIPE_TOKEN_BYTES);
    const tokenHex = token.toString('hex');
    const extraArgs =
      kind === 'frame'
        ? ['--frame-pipe', pipePath]
        : ['--media-pipe', pipePath];
    // Pass the handshake token in the child's environment rather than argv so
    // it does not appear in process command lines (PEB / WMI / ETW audit logs).
    const extraEnv: Record<string, string> =
      kind === 'frame'
        ? { AGY_FRAME_PIPE_TOKEN: tokenHex }
        : {
            AGY_MEDIA_PIPE_TOKEN: tokenHex,
            AGY_MEDIA_PIPE_SERVER_PID: String(process.pid),
          };
    this.pendingStdin = [];
    const server = net.createServer();
    const pendingAborts = new Map<net.Socket, () => void>();
    let authedSocket: net.Socket | undefined;
    let serverAuthTimer: ReturnType<typeof setTimeout> | undefined;
    let authenticated = false;
    let closed = false;
    let spawned = false;

    const clearServerAuthTimer = (): void => {
      if (serverAuthTimer !== undefined) {
        clearTimeout(serverAuthTimer);
        serverAuthTimer = undefined;
      }
    };
    const destroySocket = (socket: net.Socket): void => {
      socket.on('error', () => {});
      socket.destroy();
    };
    const cleanup = (): void => {
      if (closed) {
        return;
      }
      closed = true;
      clearServerAuthTimer();
      for (const abort of [...pendingAborts.values()]) {
        abort();
      }
      pendingAborts.clear();
      if (authedSocket) {
        const s = authedSocket;
        authedSocket = undefined;
        if (this.mediaPipe === s) {
          this.mediaPipe = undefined;
        }
        s.destroy();
      }
      try {
        server.close();
      } catch {
        // Already closed or never started listening.
      }
    };
    this.cleanupPipe = cleanup;

    server.on('connection', (socket) => {
      if (closed || authenticated || this.spawnGeneration !== gen) {
        destroySocket(socket);
        return;
      }
      while (pendingAborts.size >= MAX_PENDING_PIPE_CONNECTIONS) {
        const next = pendingAborts.values().next();
        if (next.done) {
          break;
        }
        next.value();
      }
      let authBuf: Buffer = Buffer.alloc(0);
      let done = false;
      const finishPending = (): void => {
        done = true;
        clearTimeout(authTimer);
        pendingAborts.delete(socket);
        socket.removeListener('data', onAuthData);
        socket.removeListener('close', onAuthClose);
        socket.removeListener('error', onAuthError);
      };
      const abortSilent = (): void => {
        if (done) {
          return;
        }
        finishPending();
        destroySocket(socket);
      };
      pendingAborts.set(socket, abortSilent);
      const failSocket = (reason: string): void => {
        if (done) {
          return;
        }
        finishPending();
        this.log(`${this.tag} ${kind} pipe rejected: ${reason}`);
        destroySocket(socket);
      };
      const authTimer = setTimeout(() => {
        failSocket('auth timeout');
      }, NAMED_PIPE_AUTH_TIMEOUT_MS);
      authTimer.unref?.();

      const onAuthError = (err: Error): void => failSocket(err.message);
      const onAuthClose = (): void => {
        if (!done) {
          finishPending();
        }
      };
      const onAuthData = (chunk: Buffer | string): void => {
        if (done || closed || authenticated || this.spawnGeneration !== gen) {
          failSocket('superseded');
          return;
        }
        const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        authBuf = authBuf.length === 0 ? buf : Buffer.concat([authBuf, buf]);
        if (authBuf.length < NAMED_PIPE_TOKEN_BYTES) {
          return;
        }
        const received = authBuf.subarray(0, NAMED_PIPE_TOKEN_BYTES);
        const rest = authBuf.subarray(NAMED_PIPE_TOKEN_BYTES);
        authBuf = Buffer.alloc(0);
        if (!timingSafeEqual(received, token)) {
          // Drop the unauthenticated client while keeping the server open for
          // the real child process to connect.
          failSocket('invalid token');
          return;
        }
        authenticated = true;
        clearServerAuthTimer();
        finishPending();
        authedSocket = socket;
        for (const abort of [...pendingAborts.values()]) {
          abort();
        }
        pendingAborts.clear();
        try {
          server.close();
        } catch {
          // Ignore close races.
        }
        if (kind === 'media') {
          socket.on('error', (err) => {
            this.log(`${this.tag} media pipe error: ${err.message}`);
          });
          socket.on('close', () => {
            if (this.mediaPipe === socket) {
              this.mediaPipe = undefined;
            }
          });
          this.mediaPipe = socket;
        } else {
          // One parser per process: a restart never continues a partial record.
          const parser = new FrameParser(
            (r) => {
              if (!closed && this.spawnGeneration === gen) {
                this.emit('frame', r);
              }
            },
            (m) => this.log(m),
          );
          socket.on('data', (d: Buffer | string) =>
            parser.push(Buffer.isBuffer(d) ? d : Buffer.from(d)),
          );
          socket.on('close', () => parser.reset());
          socket.on('error', (err) => {
            this.log(`${this.tag} frame pipe error: ${err.message}`);
          });
          if (rest.length > 0) {
            parser.push(rest);
          }
        }
      };

      socket.on('data', onAuthData);
      socket.on('close', onAuthClose);
      socket.on('error', onAuthError);
    });

    server.on('error', (err) => {
      this.log(`${this.tag} ${kind} pipe server error: ${err.message}`);
      if (this.spawnGeneration !== gen || spawned) {
        return;
      }
      this.lastBindError = err.message;
      this.pendingStdin = null;
      if (this.cleanupPipe === cleanup) {
        this.cleanupPipe = undefined;
      }
      cleanup();
      this.failAll(`helper spawn error: ${err.message}`);
    });

    server.once('listening', () => {
      if (closed || this.stopped || this.spawnGeneration !== gen) {
        cleanup();
        return;
      }
      spawned = true;
      const queued = this.pendingStdin ?? [];
      this.pendingStdin = null;
      let proc: ChildProcess;
      try {
        proc = this.spawnProcess(extraArgs, extraEnv, false, gen, cleanup);
      } catch (err) {
        if (this.cleanupPipe === cleanup) {
          this.cleanupPipe = undefined;
        }
        cleanup();
        this.failAll(
          `helper spawn error: ${err instanceof Error ? err.message : String(err)}`,
        );
        return;
      }
      serverAuthTimer = setTimeout(() => {
        serverAuthTimer = undefined;
        if (closed || authenticated || this.spawnGeneration !== gen) {
          return;
        }
        this.log(`${this.tag} ${kind} pipe server auth timeout`);
        if (this.cleanupPipe === cleanup) {
          this.cleanupPipe = undefined;
        }
        cleanup();
      }, NAMED_PIPE_SERVER_AUTH_TIMEOUT_MS);
      serverAuthTimer.unref?.();
      for (const line of queued) {
        proc.stdin?.write(line);
      }
    });

    try {
      server.listen(pipePath);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.log(`${this.tag} ${kind} pipe server error: ${msg}`);
      if (this.spawnGeneration === gen && !spawned) {
        this.lastBindError = msg;
        this.pendingStdin = null;
        if (this.cleanupPipe === cleanup) {
          this.cleanupPipe = undefined;
        }
        cleanup();
        this.failAll(`helper spawn error: ${msg}`);
      }
    }
  }

  private spawnProcess(
    extraArgs: string[],
    extraEnv: Record<string, string> | undefined,
    useStdio3: boolean,
    gen: number,
    pipeCleanup: (() => void) | undefined,
  ): ChildProcess {
    this.log(`${this.tag} spawning ${this.binaryPath} serve`);
    const spawnEnv = extraEnv
      ? { ...(this.opts.env ?? process.env), ...extraEnv }
      : this.opts.env;
    const proc = spawn(
      this.binaryPath,
      ['serve', ...this.serveArgs, ...extraArgs],
      {
        ...(spawnEnv ? { env: spawnEnv } : {}),
        windowsHide: true,
        stdio: useStdio3
          ? ['pipe', 'pipe', 'pipe', 'pipe']
          : ['pipe', 'pipe', 'pipe'],
      },
    );
    this.proc = proc;

    if (useStdio3 && this.opts.mediaOut) {
      const out = proc.stdio[3] as NodeJS.WritableStream & {
        destroyed?: boolean;
        writable?: boolean;
        writableLength?: number;
      } | null;
      this.mediaPipe = out ?? undefined;
      out?.on('error', (err: Error) => {
        this.log(`${this.tag} media pipe error: ${err.message}`);
      });
    }
    if (useStdio3 && this.opts.framePipe) {
      // One parser per process: a restart never continues a partial record.
      const parser = new FrameParser(
        (r) => {
          if (this.spawnGeneration === gen) {
            this.emit('frame', r);
          }
        },
        (m) => this.log(m),
      );
      const frames = proc.stdio[3] as NodeJS.ReadableStream | null;
      frames?.on('data', (d: Buffer) => parser.push(d));
      frames?.on('error', (err: Error) => {
        this.log(`${this.tag} frame pipe error: ${err.message}`);
      });
    }

    if (proc.stdout) {
      const rl = readline.createInterface({ input: proc.stdout });
      rl.on('line', (line) => this.onLine(line));
    }
    proc.stderr?.on('data', (d: Buffer | string) => {
      const s = d.toString().trim();
      if (s) {
        this.log(`${this.tag} ${s}`);
      }
    });
    // A write after the child died fails with EPIPE here, not as an uncaught
    // exception; the exit (or the call's timeout) reports it.
    proc.stdin?.on('error', (err) => {
      this.log(`${this.tag} stdin error: ${err.message}`);
    });
    proc.on('error', (err) => {
      this.log(`${this.tag} spawn error: ${err.message}`);
      // A failed spawn (ENOENT, EACCES) emits no 'exit': forget the process
      // so the next call spawns again, and fail what waits on it.
      if (
        this.proc === proc &&
        this.spawnGeneration === gen &&
        (proc.pid === undefined || proc.exitCode !== null)
      ) {
        if (this.cleanupPipe === pipeCleanup) {
          this.cleanupPipe = undefined;
        }
        pipeCleanup?.();
        this.proc = null;
        this.mediaPipe = undefined;
        this.failAll(`helper spawn error: ${err.message}`);
      }
    });
    proc.on('exit', (code, signal) => {
      pipeCleanup?.();
      // A superseded process (killed on a timeout, or stopped) must fail only
      // pending calls still bound to `gen`, never the calls of the process that
      // replaced it, and must not schedule a duplicate restart.
      if (this.proc !== proc || this.spawnGeneration !== gen) {
        const failed = this.failGeneration(
          gen,
          `helper exited (code=${code}, signal=${signal})`,
        );
        if (!this.stopped) {
          this.log(
            `${this.tag} superseded generation ${gen} exited (code=${code}, signal=${signal}, failed_pending=${failed})`,
          );
        }
        return;
      }
      if (this.cleanupPipe === pipeCleanup) {
        this.cleanupPipe = undefined;
      }
      this.proc = null;
      this.mediaPipe = undefined;
      this.failAll(`helper exited (code=${code}, signal=${signal})`);
      if (!this.stopped) {
        this.emit('helper_exit', `code=${code}, signal=${signal}`);
        this.log(
          `${this.tag} exited (code=${code}, signal=${signal}); restarting in ${this.restartDelay}ms`,
        );
        if (this.restartTimer) {
          clearTimeout(this.restartTimer);
        }
        this.restartTimer = setTimeout(() => {
          this.restartTimer = null;
          if (!this.stopped) {
            this.ensureStarted();
          }
        }, this.restartDelay);
        this.restartDelay = Math.min(
          this.restartDelay * 2,
          MAX_RESTART_DELAY_MS,
        );
      }
    });
    return proc;
  }

  private onLine(line: string): void {
    let msg: HelperReply;
    try {
      const parsed: unknown = JSON.parse(line);
      if (!parsed || typeof parsed !== 'object') {
        this.log(`${this.tag} non-object line: ${line.slice(0, 200)}`);
        return;
      }
      msg = parsed as HelperReply;
    } catch {
      this.log(`${this.tag} bad line: ${line.slice(0, 200)}`);
      return;
    }
    if (typeof msg.event === 'string') {
      if (msg.event === 'ready') {
        this.restartDelay = 500;
      }
      // An 'error' event without a listener would throw out of emit().
      if (msg.event === 'error' && this.listenerCount('error') === 0) {
        this.log(`${this.tag} helper error event: ${line.slice(0, 200)}`);
        return;
      }
      this.emit(msg.event, msg);
      return;
    }
    const id = typeof msg.id === 'number' ? msg.id : -1;
    const p = this.pending.get(id);
    if (!p) {
      return;
    }
    this.pending.delete(id);
    clearTimeout(p.timer);
    p.resolve(msg);
  }

  private failGeneration(gen: number, reason: string): number {
    let failed = 0;
    for (const [id, p] of this.pending) {
      if (p.gen !== gen) {
        continue;
      }
      clearTimeout(p.timer);
      p.resolve({
        ok: false,
        error_code: 'ACTION_FAILED',
        error: `ACTION_FAILED: ${reason}`,
      });
      this.pending.delete(id);
      failed++;
    }
    return failed;
  }

  private failAll(reason: string): void {
    for (const [id, p] of this.pending) {
      clearTimeout(p.timer);
      p.resolve({
        ok: false,
        error_code: 'ACTION_FAILED',
        error: `ACTION_FAILED: ${reason}`,
      });
      this.pending.delete(id);
    }
  }

  call(
    op: string,
    args: Record<string, unknown> = {},
    timeoutMs: number = DEFAULT_TIMEOUT_MS,
    opts?: HelperCallOptions,
  ): Promise<HelperReply> {
    if (this.stopped) {
      return Promise.resolve({
        ok: false,
        error_code: 'ACTION_FAILED',
        error: 'ACTION_FAILED: desktop helper stopped',
      });
    }
    if (opts?.onlyIfRunning && !this.running) {
      return Promise.resolve({
        ok: false,
        error_code: 'ACTION_FAILED',
        reason: 'HELPER_NOT_RUNNING',
        error: 'ACTION_FAILED: desktop helper not running',
      });
    }
    const proc = this.ensureStarted();
    if (!proc && this.pendingStdin === null) {
      const msg = this.lastBindError ?? 'named pipe bind failed';
      return Promise.resolve({
        ok: false,
        error_code: 'ACTION_FAILED',
        error: `ACTION_FAILED: helper spawn error: ${msg}`,
      });
    }
    const targetGen = this.spawnGeneration;
    const id = this.nextId++;
    const softTimeout = opts?.softTimeout === true;
    const line = JSON.stringify({ ...args, id, op }) + '\n';
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        resolve({
          ok: false,
          error_code: 'ACTION_FAILED',
          ...(softTimeout ? { reason: 'SOFT_TIMEOUT' } : {}),
          error: `ACTION_FAILED: helper op '${op}' timed out after ${timeoutMs}ms`,
        });
        if (!softTimeout && this.spawnGeneration === targetGen) {
          if (this.pendingStdin !== null) {
            this.spawnGeneration++;
            this.pendingStdin = null;
            this.teardownPipe();
            this.failAll('helper spawn error: named pipe bind timed out');
          } else if (this.proc) {
            // A wedged helper would serialize every later op behind this one.
            this.proc.kill('SIGKILL');
          }
        }
      }, timeoutMs);
      this.pending.set(id, { resolve, timer, gen: targetGen });
      if (proc) {
        proc.stdin?.write(line);
      } else {
        this.pendingStdin?.push(line);
      }
    });
  }

  stop(): void {
    this.stopped = true;
    this.spawnGeneration++;
    this.pendingStdin = null;
    if (this.restartTimer) {
      clearTimeout(this.restartTimer);
      this.restartTimer = null;
    }
    this.teardownPipe();
    this.mediaPipe = undefined;
    this.failAll('desktop helper stopped');
    if (this.proc) {
      this.proc.stdin?.end();
      this.proc.kill('SIGTERM');
      this.proc = null;
    }
  }
}

/**
 * Typed supervisor for `agy-desktop-helper serve`.
 *
 * Keeps thin own-prototype overrides for `running`, `onEvent`, `notify`,
 * `call`, and `stop` so `vi.spyOn(DesktopHelper.prototype, ...)` never mutates
 * `JsonLinesProcess.prototype`. `writeMedia` stays inherited and returns
 * `false` because `DesktopHelperOptions` omits `mediaOut`.
 */
export class DesktopHelper extends JsonLinesProcess {
  constructor(
    binaryPath: string,
    log?: (m: string) => void,
    /** Extra `serve` args, e.g. ['--hub-pid', '123', '--hub-path', '/x.app']. */
    serveArgs?: string[],
    opts: DesktopHelperOptions = {},
  ) {
    super(binaryPath, log, serveArgs, opts);
  }

  onTakeover(cb: (msg: HelperReply) => void): void {
    this.on('takeover', cb);
  }

  override get running(): boolean {
    return super.running;
  }

  override onEvent<T extends object = HelperReply>(
    name: string,
    cb: (msg: T) => void,
  ): () => void {
    return super.onEvent(name, cb);
  }

  override notify(op: string, args: Record<string, unknown> = {}): void {
    super.notify(op, args);
  }

  override call(
    op: string,
    args: Record<string, unknown> = {},
    timeoutMs: number = DEFAULT_TIMEOUT_MS,
    opts?: HelperCallOptions,
  ): Promise<HelperReply> {
    return super.call(op, args, timeoutMs, opts);
  }

  async probe(opts?: { bgInput?: boolean }): Promise<HelperReply> {
    const r = await this.call(
      'probe',
      opts?.bgInput ? { bg_input: true } : {},
      10000,
    );
    if (!r.ok) {
      throw new Error(r.error ?? 'helper probe failed');
    }
    return r;
  }

  override stop(): void {
    super.stop();
  }
}
