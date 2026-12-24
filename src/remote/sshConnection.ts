/**
 * One SSH remote: the user's `ssh -D` with the bootstrap on stdin, the remote
 * language server (LS) checked through its SOCKS tunnel, and the LS's
 * sign-ins. The LS (--persistent_mode) outlives the connection, and the next
 * one re-attaches. Everything the remote sends is untrusted.
 * TODO(nathanjuan): Share the ssh spawning with the IDE's SSH extension
 * (Exafunction antigravity/extensions/antigravity-remote-openssh).
 */

import { spawn, type ChildProcess } from 'child_process';
import * as crypto from 'crypto';
import { EventEmitter } from 'events';
import * as fs from 'fs';
import * as net from 'net';
import * as path from 'path';
import { Readable, type Writable } from 'stream';
import { pipeline } from 'stream/promises';
import type { ReadableStream as NodeWebReadableStream } from 'stream/web';
import * as zlib from 'zlib';
import { isManualRedirect } from '../redirects';
import {
  type BootstrapDiscovery,
  discoveryFileNameFor,
  newMarker,
  parseBootstrapLine,
} from './bootstrapProtocol';
import {
  type BootstrapDisplace,
  buildBootstrapScript,
} from './bootstrapScript';
import { isRemoteOpenableUrl } from './localNetwork';
import { PausableTimeout } from './pausableTimeout';
import { makePrivateDir } from './privateDir';
import { buildRemoteLsArgs } from './remoteLsArgs';
import { RemoteSidecarRoutes } from './remoteSidecars';
import type { ResolvedRemoteServerArtifacts } from './serverArtifacts';
import {
  SIGN_IN_CALLBACK_PATH,
  type SignInCallback,
  startSignInCallback,
} from './signInCallback';
import {
  classifyLoopbackSignInUrl,
  classifyOpenUrl,
  isSignInOrigin,
  redirectsToLocalNetwork,
  withConsentPrompt,
  withState,
} from './signInUrls';
import {
  buildControlSshArgs,
  classifySshFailure,
  otherForwardFailed,
  resolveSshBinary,
  socksListenFailed,
  sshConfigProblem,
  usesProxy,
  windowsShellLine,
} from './sshArgs';
import { type AskpassOptions, AskpassRelay } from './sshAskpass';
import { readSshConfigFile } from './sshConfigHosts';
import { parseSshDestination } from './sshDestination';
import type { Transport } from './transport';
import {
  REMOTE_CONNECT_TIMEOUT_SEC,
  REMOTE_LS_WORKSPACE_ID,
  REMOTE_UPLOAD_TIMEOUT_SEC,
  RemoteError,
  sanitizeRemoteText,
} from './types';

/** Long enough for a slow first download. */
const DEFAULT_CONNECT_TIMEOUT_MS = REMOTE_CONNECT_TIMEOUT_SEC * 1000;
/** ssh's login (ProxyJump, ProxyCommand) and rc files, to the first line. */
const FIRST_LINE_TIMEOUT_MS = 60000;
const HEALTH_TIMEOUT_MS = 20000;
/** For the Exit RPC, then again for the bootstrap to end. */
const STOP_TIMEOUT_MS = 10000;
/** POST /auth/mint: the LS answers at once. */
const MINT_TIMEOUT_MS = 10000;
/** How long a failed mint gives a drop to show before blaming the server. */
const MINT_DROP_GRACE_MS = 500;
/** callRemoteLs()'s defaults. */
const RPC_TIMEOUT_MS = 20000;
const MAX_RPC_ANSWER_BYTES = 16 * 1024 * 1024;
/** The LS's one-time UI bootstrap tokens are 32 hex digits. */
const UI_BOOTSTRAP_TOKEN = /^[A-Za-z0-9_-]{16,256}$/;
/** The LS's own login times out at 5 min. */
export const SIGN_IN_CALLBACK_TTL_MS = 5 * 60000;
const SIGN_IN_RELAY_TIMEOUT_MS = 15000;
/** The same sign-in URL opens at most this often. */
const SIGN_IN_REOPEN_MS = 30000;
const MAX_SIGN_INS_PER_MINUTE = 5;
/** Window of MAX_SIGN_INS_PER_MINUTE. */
const SIGN_IN_RATE_WINDOW_MS = 60000;
const STDERR_TAIL_BYTES = 64 * 1024;
const MAX_LOGGED_STDERR_LINES = 100;
const MAX_LINE_CHARS = 64 * 1024;
/** After ssh exits: a ProxyCommand helper may hold its stdio open. */
const CLOSE_GRACE_MS = 2000;
/** The LS binds "localhost". */
const REMOTE_LOOPBACK = '127.0.0.1';
/** A CANCELLED error's message when the user cancelled one of ssh's prompts. */
export const PROMPT_CANCELLED = 'Sign-in cancelled.';
/** ssh pastes -F unquoted into a ProxyJump's sh -c command, %-expanding it. */
const PLAIN_PATH = /^[A-Za-z0-9._/+@=:,-]+$/;
/** For `ssh -G`, which may run the config's Match exec commands. */
const PROXY_CHECK_TIMEOUT_MS = 5000;
/** `ssh -G` prints a few KiB; a longer dump counts as no answer. */
const MAX_CONFIG_DUMP_CHARS = 1024 * 1024;
/** What's kept of `ssh -G`'s stderr, and how many of its lines are logged. */
const MAX_CONFIG_ERROR_CHARS = 16 * 1024;
const MAX_CONFIG_ERROR_LINES_LOGGED = 20;
/**
 * After `ssh -G` exits: its output is read by then, but a Match exec
 * command's child (e.g. setsid) may hold its pipes open.
 */
const CONFIG_CHECK_GRACE_MS = 250;

export type SshConnectionState =
  | 'idle'
  | 'connecting'
  | 'ready'
  | 'closed'
  | 'failed';

export interface SshSession {
  url: string;
  socksPort: number;
  discovery: BootstrapDiscovery;
  expectedVersion: string;
}

export interface SshConnectionTestOverrides {
  allowInsecureArtifactUrls?: boolean;
  skipServerBinaryCheck?: boolean;
  tickSec?: number;
  firstLineTimeoutMs?: number;
  healthTimeoutMs?: number;
  stopTimeoutMs?: number;
  proxyCheckTimeoutMs?: number;
  callbackListenHosts?: readonly string[];
  signInCallbackTtlMs?: number;
}

export interface RemoteLsCallOptions {
  headers?: Record<string, string>;
  timeoutMs?: number;
  maxBytes?: number;
}

export interface RemoteLsCallResult {
  status: number;
  body: unknown;
}

interface SignInCallbackTarget {
  port: number;
  path: string;
  hostState: string;
  listenHosts: readonly string[];
  issuer?: string;
}

export interface SshConnectionOptions {
  destination: string;
  configFile?: string;
  label?: string;
  server: ResolvedRemoteServerArtifacts;
  attachOnly?: boolean;
  displace?: BootstrapDisplace;
  askpass?: AskpassOptions;
  userDataDir: string;
  appDataDirName: string;
  createTransport: (socksPort: number) => Promise<Transport> | Transport;
  openExternal: (url: string) => Promise<void> | void;
  confirmOrganizationSignIn: (
    provider: string,
    signal: AbortSignal,
  ) => Promise<boolean> | boolean;
  confirmLoopbackSignIn?: (
    origin: string,
    signal: AbortSignal,
  ) => Promise<boolean> | boolean;
  signInSuccessUrl?: string;
  onSignedIn?: () => void;
  env?: NodeJS.ProcessEnv;
  fetch: (url: string, init?: RequestInit) => Promise<Response>;
  log?: (line: string) => void;
  connectTimeoutMs?: number;
  sshBin?: string;
  testOverrides?: SshConnectionTestOverrides;
}

export interface SshConnectionEvents {
  status: [text: string];
  disconnected: [err: RemoteError];
  signInError: [err: RemoteError];
}

const liveChildren = new Set<ChildProcess>();
/** Children spawned detached, so each leads its own process group. */
const groupLeaders = new WeakSet<ChildProcess>();
let exitHookInstalled = false;

/** Signals the child, and its process group if it leads one and runs. */
function signalChild(child: ChildProcess, signal: NodeJS.Signals): void {
  // Once it's reaped, its group id could name another group.
  const running = child.exitCode === null && child.signalCode === null;
  try {
    if (running && groupLeaders.has(child) && child.pid !== undefined) {
      process.kill(-child.pid, signal);
    } else {
      child.kill(signal);
    }
  } catch {
    // Already gone.
  }
}

function trackChild(child: ChildProcess, detached: boolean): void {
  const pid = child.pid;
  if (detached && pid !== undefined) {
    groupLeaders.add(child);
    // Once, as it exits: a ProxyJump child it left behind may still ask.
    child.once('exit', () => {
      try {
        process.kill(-pid, 'SIGTERM');
      } catch {
        // None left.
      }
    });
  }
  liveChildren.add(child);
  const forget = (): void => {
    liveChildren.delete(child);
  };
  child.once('exit', forget);
  // A child that could not be spawned emits 'error', and never 'exit'.
  child.once('error', forget);
  if (!exitHookInstalled) {
    exitHookInstalled = true;
    // Last resort (quit without dispose): an orphaned ssh would keep its
    // unauthenticated SOCKS port open.
    process.on('exit', () => {
      for (const c of liveChildren) {
        signalChild(c, 'SIGTERM');
      }
    });
  }
}

// Which connection handles each OAuth callback port: two connections to one
// LS ("devbox" and "me@devbox") both see its sign-ins.
const callbackPortOwners = new Map<number, SshConnection>();
// Callback ports of organization sign-ins being asked about: one question
// per sign-in, also across connections.
const callbackPortsAsking = new Set<number>();

/**
 * Events: `status` (text) while connecting; `disconnected` (RemoteError) when
 * a ready connection ends (LS_STOPPED if the LS went away; else it keeps
 * running: connect again to re-attach); `signInError` (RemoteError) for a
 * sign-in URL it can't handle.
 */
export class SshConnection extends EventEmitter<SshConnectionEvents> {
  readonly destination: string;
  readonly label: string;
  private _state: SshConnectionState = 'idle';
  /** Serializes listener changes: sign-in URLs can overlap. */
  private signInQueue: Promise<void> = Promise.resolve();
  private socksPort = 0;
  /** Whole lines, not redacted: read them as stderrTail. */
  private rawStderrTail = '';
  private stderrPartial = '';
  private stderrLinesLogged = 0;
  private stderrLinesNotLogged = 0;
  // Set at the first protocol line: later stderr comes from the remote
  // shell's rc files, so it never classifies a failure.
  private sessionStarted = false;
  /** Off only for the retry after a config forward failed. */
  private exitOnForwardFailure = true;
  private disposed = false;
  /** connect() failed or timed out: late async steps must not leak. */
  private aborted = false;
  /** connect()'s deadline: an upload moves it. */
  private deadline = 0;
  private readonly secrets = new Set<string>();
  /** Aborted on a drop or teardown: ends an upload or a sign-in question. */
  private readonly closing = new AbortController();
  private askingSignIn = false;
  private recentSignIns: Array<{ href: string; at: number }> = [];
  private mismatchReported = false;
  /** What the server can do, as the bootstrap reported before READY. */
  private serverFeatures: string[] = [];
  private localRedirectReported = false;
  private lastStatus = '';
  /** Writing the copy: teardown waits for it. */
  private copying: Promise<unknown> = Promise.resolve();
  private session?: SshSession;
  private transport?: Transport;
  private fatal?: RemoteError;
  private configDir?: string;
  private configCopy?: string;
  private disposing?: Promise<void>;
  private relay?: Promise<AskpassRelay>;
  private child?: ChildProcess;
  private stopReading?: () => void;
  private signIn?: SignInCallback;
  /** The window's plugin:// routes, from this session's LS only. */
  readonly sidecars = new RemoteSidecarRoutes(() => {
    const d = this.session?.discovery;
    const transport = this.transport;
    return d && transport && this._state === 'ready'
      ? { transport, httpPort: d.httpPort, csrfToken: d.csrfToken }
      : undefined;
  });

  /** Recent stderr, redacted; restarts once the remote shell runs. */
  private get stderrTail(): string {
    const raw = this.rawStderrTail;
    // Once full, its first line may be cut, maybe inside a secret.
    return this.withUserPaths(
      this.redact(
        raw.length < STDERR_TAIL_BYTES ? raw : raw.slice(raw.indexOf('\n') + 1),
      ),
    );
  }

  private set stderrTail(text: string) {
    this.rawStderrTail = text;
  }

  constructor(private readonly opts: SshConnectionOptions) {
    super();
    const parsed = parseSshDestination(opts.destination);
    this.destination = parsed.destination;
    this.label = opts.label ?? parsed.label;
  }

  get state(): SshConnectionState {
    return this._state;
  }

  /** Aborts when the connection drops or is disposed. */
  get closedSignal(): AbortSignal {
    return this.closing.signal;
  }

  /**
   * The server takes one-time UI tokens, and its page then needs one to sign
   * in (mintUiBootstrapToken); as the bootstrap reported.
   */
  get uiBootstrap(): boolean {
    return this.serverFeatures.includes('ui-bootstrap');
  }

  /** Fetches for the window's sidecar pages while the session is up. */
  get sidecarFetch(): Transport['sidecars'] | undefined {
    return this._state === 'ready' ? this.transport?.sidecars : undefined;
  }

  /** Once per instance; rejects with a {@link RemoteError}. */
  async connect(): Promise<SshSession> {
    if (this._state !== 'idle') {
      throw new Error('SshConnection.connect() can only be called once');
    }
    this._state = 'connecting';
    this.deadline =
      Date.now() + (this.opts.connectTimeoutMs ?? DEFAULT_CONNECT_TIMEOUT_MS);
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const session = await Promise.race([
        this.attemptWithForwardRetry(),
        new Promise<never>((_resolve, reject) => {
          const check = (): void => {
            const left = this.deadline - Date.now();
            if (left > 0) {
              timer = setTimeout(check, left);
              return;
            }
            reject(
              new RemoteError(
                'CONNECTION_FAILED',
                `Timed out connecting to ${this.label}.`,
              ),
            );
          };
          check();
        }),
      ]);
      if (this.disposed || this.aborted) {
        throw new RemoteError('CANCELLED', 'Connection cancelled.');
      }
      return session;
    } catch (err: unknown) {
      // Disposed: the user cancelled; what the torn-down ssh said is moot.
      const remoteErr = this.disposed
        ? new RemoteError('CANCELLED', 'Connection cancelled.')
        : toRemoteError(err);
      this.fatal ??= remoteErr;
      this.aborted = true;
      await this.teardown();
      this.session = undefined;
      this._state = this.disposed ? 'closed' : 'failed';
      throw remoteErr;
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * What this run's ssh gets as -F: on macOS and Linux, a private copy of the
   * config file, checked as it's read (it may have changed since connect).
   */
  private async configFileArg(): Promise<string | undefined> {
    const file = this.opts.configFile;
    if (file === undefined || process.platform === 'win32') {
      return file;
    }
    // Not held for teardown: a read can hang (e.g. on NFS).
    const bytes = await readSshConfigFile(file);
    this.throwIfCancelled();
    const copying = this.writeConfigCopy(bytes);
    this.copying = copying.catch(() => {});
    return copying;
  }

  private async writeConfigCopy(bytes: Buffer): Promise<string> {
    this.configDir ??= await makePrivateDir(
      this.opts.userDataDir,
      'give ssh the SSH config file',
      (dir) =>
        PLAIN_PATH.test(path.join(dir, 'config'))
          ? undefined
          : "ssh can't take its path",
    );
    const copy = path.join(this.configDir, 'config');
    await fs.promises.writeFile(copy, bytes, { mode: 0o600 });
    this.configCopy = copy;
    return copy;
  }

  /** ssh names the -F file it got: `text` with the user's, not our copy. */
  private withUserPaths(text: string): string {
    const { configFile } = this.opts;
    return this.configCopy && configFile
      ? text.split(this.configCopy).join(configFile)
      : text;
  }

  private async removeConfigCopy(): Promise<void> {
    if (this.configDir) {
      await fs.promises
        .rm(this.configDir, { recursive: true, force: true })
        .catch(() => {});
    }
  }

  /**
   * `ssh -G` with the run's own argv (Match can test its command), before
   * every run. It connects nowhere, so SSH_CONFIG_INVALID comes only from
   * here, with ssh's own words: rejects with it if ssh refuses its config
   * files. Else resolves whether ssh reaches the host through a ProxyJump or
   * ProxyCommand; false if it can't tell, as the run then shows any problem.
   */
  private checkConfig(
    sshBin: string,
    args: string[],
  ): Promise<{ proxied: boolean }> {
    const { signal } = this.closing;
    return new Promise((resolve, reject) => {
      // -G connects nowhere and runs no command, but runs Match exec commands:
      // in ssh's own process group, ended on the timeout or a teardown.
      // Windows has no process groups to signal: there, ssh.exe itself.
      const detached = process.platform !== 'win32';
      const child = spawn(sshBin, ['-G', ...args], {
        stdio: ['ignore', 'pipe', 'pipe'],
        env: this.opts.env ?? process.env,
        detached,
        windowsHide: true,
      });
      trackChild(child, detached);
      const stop = (): void => signalChild(child, 'SIGTERM');
      const timer = setTimeout(
        stop,
        this.opts.testOverrides?.proxyCheckTimeoutMs ?? PROXY_CHECK_TIMEOUT_MS,
      );
      signal.addEventListener('abort', stop);
      let dump = '';
      child.stdout.setEncoding('utf8');
      child.stdout.on('data', (chunk: string) => {
        dump += chunk;
        if (dump.length > MAX_CONFIG_DUMP_CHARS) {
          stop();
        }
      });
      // Its first lines: ssh names the problem before its summary.
      let errors = '';
      child.stderr.setEncoding('utf8');
      child.stderr.on('data', (chunk: string) => {
        errors += chunk.slice(0, MAX_CONFIG_ERROR_CHARS - errors.length);
      });
      let finished = false;
      let graceTimer: ReturnType<typeof setTimeout> | undefined;
      /** Whether this is the first end; then stops the timers. */
      const done = (): boolean => {
        if (finished) {
          return false;
        }
        finished = true;
        clearTimeout(timer);
        clearTimeout(graceTimer);
        signal.removeEventListener('abort', stop);
        return true;
      };
      child.once('error', () => {
        if (done()) {
          resolve({ proxied: false });
        }
      });
      const onEnd = (code: number | null): void => {
        if (!done()) {
          return;
        }
        // Not left to whoever still holds them.
        child.stdout.destroy();
        child.stderr.destroy();
        const problem = code === 255 ? sshConfigProblem(errors) : undefined;
        if (problem === undefined) {
          resolve({
            proxied:
              code === 0 &&
              dump.length <= MAX_CONFIG_DUMP_CHARS &&
              usesProxy(dump),
          });
          return;
        }
        const lines = errors.split(/\r\n|\r|\n/).filter(Boolean);
        for (const line of lines.slice(0, MAX_CONFIG_ERROR_LINES_LOGGED)) {
          this.log(`ssh -G: ${sanitizeRemoteText(this.withUserPaths(line))}`);
        }
        reject(
          new RemoteError(
            'SSH_CONFIG_INVALID',
            describeExit(code, null, this.withUserPaths(problem)),
          ),
        );
      };
      // 'close' comes once its output is read; 'exit' plus a grace, if a
      // Match exec command's child holds the pipes.
      child.once('exit', (code) => {
        graceTimer = setTimeout(() => onEnd(code), CONFIG_CHECK_GRACE_MS);
        graceTimer.unref();
      });
      child.once('close', onEnd);
    });
  }

  /** Before each step: one started after a teardown would outlive it. */
  private throwIfCancelled(): void {
    if (this.disposed || this.aborted) {
      throw new RemoteError('CANCELLED', 'Connection cancelled.');
    }
  }

  /**
   * Stops the remote LS, and its agents, with its Exit RPC. Resolves on HTTP
   * 200, or when the session ends with LS_STOPPED (the LS may exit first);
   * rejects with the drop's own error if it ends otherwise.
   */
  async stopRemoteServer(): Promise<void> {
    const d = this.session?.discovery;
    const transport = this.transport;
    if (!d || !transport || this._state !== 'ready') {
      throw new RemoteError('CONNECTION_CLOSED', 'Not connected.');
    }
    // A real LS always has one.
    if (d.httpPort === 0) {
      throw new RemoteError(
        'UNKNOWN',
        `The Antigravity server on ${this.label} has no HTTP port to stop it through.`,
      );
    }
    const timeoutMs = this.opts.testOverrides?.stopTimeoutMs ?? STOP_TIMEOUT_MS;
    let ended: RemoteError | undefined;
    const onEnd = (err: RemoteError): void => {
      ended = err;
    };
    this.on('disconnected', onEnd);
    try {
      let status: number | undefined;
      let rpcError = '';
      try {
        const res = await transport.fetch(
          `http://${REMOTE_LOOPBACK}:${d.httpPort}/exa.language_server_pb.LanguageServerService/Exit`,
          {
            method: 'POST',
            headers: {
              'content-type': 'application/json',
              'connect-protocol-version': '1',
              'x-codeium-csrf-token': d.csrfToken,
            },
            body: '{}',
            redirect: 'manual',
            signal: AbortSignal.timeout(timeoutMs),
          },
        );
        status = res.status;
        await res.body?.cancel().catch(() => {});
      } catch (err: unknown) {
        rpcError = errorMessage(err);
      }
      if (status === 200) {
        return;
      }
      if (status !== undefined) {
        throw new RemoteError(
          'UNKNOWN',
          `The Antigravity server on ${this.label} refused to stop (HTTP ${status}).`,
        );
      }
      // No answer: once the LS exits, the bootstrap ends within its tick.
      await this.untilClosed(timeoutMs);
      const dropped = ended as RemoteError | undefined;
      if (dropped?.code === 'LS_STOPPED') {
        return;
      }
      if (dropped) {
        throw dropped;
      }
      if (this.disposed) {
        throw new RemoteError('CANCELLED', 'Connection cancelled.');
      }
      throw new RemoteError(
        'UNKNOWN',
        `Could not confirm that the Antigravity server on ${this.label} stopped` +
          (rpcError ? ` (${this.redact(sanitizeRemoteText(rpcError))}).` : '.'),
      );
    } finally {
      this.off('disconnected', onEnd);
    }
  }

  /**
   * Calls the remote LS's LanguageServerService/`method` (Connect JSON)
   * through the tunnel with its CSRF token; `headers` come on top. Resolves
   * with the HTTP status and the JSON body (undefined if none or not JSON);
   * rejects when not connected, on a transport error or timeout, or for an
   * answer over `maxBytes`. The remote is untrusted: check what comes back.
   */
  async callRemoteLs(
    method: string,
    body: unknown = {},
    {
      headers = {},
      timeoutMs = RPC_TIMEOUT_MS,
      maxBytes = MAX_RPC_ANSWER_BYTES,
    }: RemoteLsCallOptions = {},
  ): Promise<RemoteLsCallResult> {
    if (!/^[A-Z][A-Za-z0-9]{0,99}$/.test(method)) {
      throw new Error(`Invalid language server method: ${method}`);
    }
    const d = this.session?.discovery;
    const transport = this.transport;
    if (!d || !transport || this._state !== 'ready' || d.httpPort === 0) {
      throw new RemoteError('CONNECTION_CLOSED', 'Not connected.');
    }
    const res = await transport.fetch(
      `http://${REMOTE_LOOPBACK}:${d.httpPort}/exa.language_server_pb.LanguageServerService/${method}`,
      {
        method: 'POST',
        headers: {
          ...headers,
          'content-type': 'application/json',
          'connect-protocol-version': '1',
          'x-codeium-csrf-token': d.csrfToken,
        },
        body: JSON.stringify(body),
        redirect: 'manual',
        signal: AbortSignal.timeout(timeoutMs),
      },
    );
    const text = await readTextCapped(res, maxBytes);
    let parsed: unknown;
    try {
      parsed = text ? JSON.parse(text) : undefined;
    } catch {
      parsed = undefined;
    }
    return { status: res.status, body: parsed };
  }

  /**
   * A one-time token (60 s) for one load of the LS's UI as `#t=<token>`,
   * which the page trades for the CSRF token (POST /auth). Once the LS has
   * minted one, its start page (GET /) leaves the token out, so others on
   * the host can't take it from there. Undefined for a server without the
   * `ui-bootstrap` feature: its page carries the token.
   * @throws RemoteError CANCELLED once the session is gone (also when the
   *   request failed as it went), else UNKNOWN (explainsItself) naming why
   *   the server gave none: its HTTP status, an invalid answer, or the
   *   request's error
   */
  async mintUiBootstrapToken(): Promise<string | undefined> {
    // Older servers may mint tokens that their page can't use.
    if (!this.uiBootstrap) {
      return undefined;
    }
    const d = this.session?.discovery;
    const transport = this.transport;
    if (!d || !transport || this._state !== 'ready') {
      throw new RemoteError('CANCELLED', 'Connection cancelled.');
    }
    let why: string;
    if (d.httpPort === 0) {
      why = 'it has no HTTP port';
    } else {
      try {
        // From the main process, with no Origin: as a host, not a page.
        const res = await transport.fetch(
          `http://${REMOTE_LOOPBACK}:${d.httpPort}/auth/mint`,
          {
            method: 'POST',
            headers: {
              'content-type': 'application/json',
              'x-codeium-csrf-token': d.csrfToken,
            },
            body: '{}',
            redirect: 'manual',
            signal: AbortSignal.timeout(MINT_TIMEOUT_MS),
          },
        );
        if (res.status === 200) {
          const token = bootstrapTokenOf(await readTextCapped(res, 64 * 1024));
          if (token !== undefined) {
            this.secrets.add(token);
            return token;
          }
          why = 'an invalid answer';
        } else {
          await res.body?.cancel().catch(() => {});
          why = `HTTP ${res.status}`;
        }
      } catch (err: unknown) {
        // Ended meanwhile (a drop, Stop or quit): not the server's failure.
        // A request through a dying ssh fails a few ms before the drop shows;
        // an exited ssh ends the session even while a helper delays that.
        await this.untilClosed(MINT_DROP_GRACE_MS);
        if (this.disposed || this._state !== 'ready' || this.sshExited) {
          throw new RemoteError('CANCELLED', 'Connection cancelled.');
        }
        why = sanitizeRemoteText(errorMessage(err), 200);
      }
    }
    this.log(`The Antigravity server gave no UI token: ${why}.`);
    throw new RemoteError(
      'UNKNOWN',
      `The Antigravity server on ${this.label} didn't give this window a sign-in token (${why}).`,
      { explainsItself: true },
    );
  }

  /**
   * Whether the remote LS answers its /healthz through the tunnel within
   * `timeoutMs`. After the computer sleeps, a connection whose packets are now
   * dropped still looks alive to ssh until ServerAlive gives up (~45 s). True
   * when there's nothing to ask (no HTTP port): only a failed answer counts.
   */
  async isResponsive(timeoutMs: number): Promise<boolean> {
    const d = this.session?.discovery;
    const transport = this.transport;
    if (!d || !transport || this._state !== 'ready') {
      return false;
    }
    if (d.httpPort === 0) {
      return true;
    }
    try {
      const res = await transport.fetch(
        `http://${REMOTE_LOOPBACK}:${d.httpPort}/healthz`,
        { redirect: 'manual', signal: AbortSignal.timeout(timeoutMs) },
      );
      await res.body?.cancel().catch(() => {});
      if (res.status === 200) {
        return true;
      }
      this.log(`The Antigravity server answered HTTP ${res.status}.`);
    } catch (err: unknown) {
      this.log(`The Antigravity server didn't answer: ${errorMessage(err)}`);
    }
    return false;
  }

  /** The remote LS keeps running. */
  dispose(): Promise<void> {
    this.disposing ??= (async () => {
      this.disposed = true;
      await this.teardown();
      // A listener still starting sees disposed, closes and frees its port.
      await this.signInQueue;
      if (this._state !== 'failed') {
        this._state = 'closed';
      }
      this.removeAllListeners();
    })();
    return this.disposing;
  }

  /** Late async steps stop once this is true. */
  private get finished(): boolean {
    return (
      this.disposed ||
      this.aborted ||
      this._state === 'closed' ||
      this._state === 'failed'
    );
  }

  private async attempt(): Promise<SshSession> {
    this.status(`Connecting to ${this.label}…`);
    const { artifacts, resolutionError } = this.opts.server;
    if (resolutionError) {
      this.log(resolutionError);
    }
    const overrides = this.opts.testOverrides;
    // Taken by another process first? ssh exits (ExitOnForwardFailure=yes).
    this.socksPort = await getFreeLoopbackPort();
    const marker = newMarker();
    const csrfToken = crypto.randomUUID();
    this.secrets.add(csrfToken);
    const script = buildBootstrapScript({
      marker,
      version: artifacts.version,
      artifacts: {
        x64: { url: artifacts.x64.url },
        arm64: { url: artifacts.arm64.url },
      },
      serverPath: artifacts.remotePath,
      attachOnly: this.opts.attachOnly,
      displace: this.opts.displace,
      appDataDir: this.opts.appDataDirName,
      discoveryFileName: discoveryFileNameFor(REMOTE_LS_WORKSPACE_ID),
      lsArgs: buildRemoteLsArgs({
        version: artifacts.version,
        csrfToken,
        appDataDir: this.opts.appDataDirName,
      }),
      testOverrides: overrides && {
        allowInsecureArtifactUrls: overrides.allowInsecureArtifactUrls,
        skipServerBinaryCheck: overrides.skipServerBinaryCheck,
        tickSec: overrides.tickSec,
      },
    });
    const sshBin = this.opts.sshBin ?? resolveSshBinary(this.opts.env);
    // Each step starts only before a teardown, which waits for the copy and
    // ends ssh -G.
    this.throwIfCancelled();
    const configFile = await this.configFileArg();
    this.throwIfCancelled();
    const argsFor = (connectTimeout: boolean): string[] =>
      buildControlSshArgs({
        destination: this.destination,
        socksPort: this.socksPort,
        exitOnForwardFailure: this.exitOnForwardFailure,
        batchMode: !this.opts.askpass,
        connectTimeout,
        configFile,
      });
    // Every run, BatchMode too: it's how a config error shows. ConnectTimeout
    // would also bound a proxy's login, which may ask.
    const { proxied } = await this.checkConfig(sshBin, argsFor(true));
    const args = argsFor(!this.opts.askpass || !proxied);
    this.throwIfCancelled();
    const starting =
      this.opts.askpass &&
      AskpassRelay.start(this.opts.askpass, this.opts.userDataDir);
    // Teardown disposes it too, even while it starts, closing a prompt.
    this.relay = starting;
    const relay = await starting;
    this.throwIfCancelled();
    this.log(`$ ${sshBin} ${args.join(' ')}`);
    const env = this.opts.env ?? process.env;
    const child = spawn(sshBin, args, {
      stdio: ['pipe', 'pipe', 'pipe'],
      env: relay ? relay.env(env) : env,
      // A process group that Cancel ends, ProxyJump included; and no tty, so
      // OpenSSH before 8.4 uses askpass too.
      detached: Boolean(relay),
      windowsHide: true,
    });
    this.child = child;
    trackChild(child, Boolean(relay));
    let firstLineTimer: PausableTimeout | undefined;
    return await new Promise<SshSession>((resolve, reject) => {
      let settled = false;
      let readySeen = false;
      let uploading = false;
      let otherHost: { state: 'live' | 'unknown'; pid: number; host: string; here: string } | undefined;
      const settleReject = (err: unknown): void => {
        if (!settled) {
          settled = true;
          reject(err);
        }
      };
      const fail = (err: RemoteError): void => {
        this.fatal ??= err;
        settleReject(this.fatal);
        signalChild(child, 'SIGTERM');
      };
      // ssh's ConnectTimeout covers neither the login nor the rc files.
      const firstLineMs =
        overrides?.firstLineTimeoutMs ?? FIRST_LINE_TIMEOUT_MS;
      firstLineTimer = new PausableTimeout(() => {
        if (this.sessionStarted || settled) {
          return;
        }
        fail(
          new RemoteError(
            'CONNECTION_FAILED',
            `${this.label} did not start the setup within ${Math.round(firstLineMs / 1000)} s. ` +
              'ssh (e.g. a ProxyCommand or ProxyJump login) or a command in ' +
              'your shell startup files (e.g. ~/.bashrc) may be waiting for input.',
            // The host just worked: on a reconnect, a stall is likely the network.
            { retryable: this.opts.attachOnly === true },
          ),
        );
      }, firstLineMs);
      // The user's time to answer doesn't count.
      relay?.on('prompt', (open) => {
        if (open) {
          firstLineTimer?.pause();
        } else {
          firstLineTimer?.resume();
        }
        if (!settled) {
          this.emit(
            'status',
            open ? 'Waiting for your answer…' : this.lastStatus,
          );
        }
      });
      relay?.on('cancel', (byUser) =>
        fail(
          byUser
            ? new RemoteError('CANCELLED', PROMPT_CANCELLED, {
                userCancelled: true,
              })
            : new RemoteError('UNKNOWN', "Couldn't answer ssh's prompt."),
        ),
      );
      child.on('error', (err: Error) => {
        const code = 'code' in err ? err.code : undefined;
        this.fatal ??=
          code === 'ENOENT'
            ? new RemoteError(
                'UNKNOWN',
                `Could not run "${sshBin}". Install OpenSSH or set ANTIGRAVITY_SSH_BIN.`,
              )
            : new RemoteError('UNKNOWN', `Could not run ssh: ${err.message}`);
        settleReject(this.fatal);
      });
      // EPIPE when ssh exits early; the exit handler reports the real cause.
      child.stdin.on('error', () => {});
      child.stderr.on('data', (data: Buffer) => {
        this.appendStderr(data);
        // Without ExitOnForwardFailure ssh carries on, and another process
        // could own our SOCKS port.
        if (
          !this.exitOnForwardFailure &&
          !this.sessionStarted &&
          socksListenFailed(this.stderrTail, this.socksPort)
        ) {
          fail(
            new RemoteError(
              'UNKNOWN',
              `ssh could not listen on its SOCKS port ${this.socksPort}.`,
            ),
          );
        }
      });
      this.stopReading = readLines(
        child.stdout,
        MAX_LINE_CHARS,
        (line) => {
          if (this.disposed || this.aborted) {
            return;
          }
          const ev = parseBootstrapLine(line, marker);
          if (!ev) {
            return; // MOTD, rc files or keep-alives.
          }
          if (!this.sessionStarted) {
            this.sessionStarted = true;
            this.stderrTail = '';
            firstLineTimer?.clear();
          }
          switch (ev.type) {
            case 'status': {
              if (settled) {
                break;
              }
              const text = describeStatus(ev.text, this.label);
              if (text) {
                this.status(text);
              } else {
                this.log(
                  `Not showing an unknown status: ${sanitizeRemoteText(ev.text, 200)}`,
                );
              }
              break;
            }
            case 'needUpload':
              // The script asks only while installing, which attachOnly skips.
              if (this.opts.attachOnly || readySeen) {
                fail(
                  new RemoteError(
                    'UNKNOWN',
                    `${this.label} asked for an upload it can't need.`,
                  ),
                );
              } else if (!settled && !uploading) {
                uploading = true;
                // The bootstrap's upload watchdog governs it.
                this.deadline += REMOTE_UPLOAD_TIMEOUT_SEC * 1000;
                this.upload(
                  child.stdin,
                  artifacts[ev.arch].url,
                  ev.reason,
                ).catch((err: unknown) => fail(toRemoteError(err)));
              }
              break;
            case 'ready':
              if (readySeen) {
                break;
              }
              readySeen = true;
              this.secrets.add(ev.discovery.csrfToken);
              if (ev.discovery.credentialImportToken !== undefined) {
                this.secrets.add(ev.discovery.credentialImportToken);
              }
              this.onReady(ev.discovery, artifacts.version).then(
                (session) => {
                  if (!settled && !this.aborted && !this.disposed) {
                    settled = true;
                    this.session = session;
                    this._state = 'ready';
                    resolve(session);
                  }
                },
                (err: unknown) => fail(toRemoteError(err)),
              );
              break;
            case 'openUrl':
              void this.handleOpenUrl(ev.url);
              break;
            case 'features':
              if (!readySeen) {
                this.serverFeatures = ev.features;
              }
              break;
            case 'serverGone':
              // Now, not when ssh exits: it waits for every forwarded channel
              // to close, and a browser's idle pooled socket can hold one open.
              if (settled && !this.disposed && this._state === 'ready') {
                this.handleDisconnect(this.serverGoneError());
              }
              break;
            case 'otherHost':
              otherHost = ev.otherHost;
              break;
            case 'error':
              this.log(
                `Remote error ${ev.code}: ${sanitizeRemoteText(ev.message)}`,
              );
              // No download URL: our reason explains it better.
              this.fatal ??=
                ev.code === 'INSTALL_FAILED' && resolutionError
                  ? new RemoteError('INSTALL_FAILED', resolutionError)
                  : new RemoteError(ev.code, sanitizeRemoteText(ev.message), {
                      reportedByRemote: true,
                      otherHost:
                        ev.code === 'SHARED_HOME_UNSUPPORTED'
                          ? otherHost
                          : undefined,
                      // A pool's next pick may be the machine that runs it.
                      retryable:
                        this.opts.attachOnly === true &&
                        ev.code === 'SHARED_HOME_UNSUPPORTED' &&
                        otherHost?.state === 'live',
                    });
              settleReject(this.fatal);
              break;
          }
        },
        () =>
          fail(
            new RemoteError(
              'UNKNOWN',
              `${this.label} sent a line longer than ${MAX_LINE_CHARS} characters.`,
            ),
          ),
      );
      // On 'close', stdout is fully read, so a final ERROR line wins; 'exit'
      // plus CLOSE_GRACE_MS covers a helper still holding stdio.
      let finished = false;
      let graceTimer: ReturnType<typeof setTimeout> | undefined;
      const onFinished = (
        code: number | null,
        signal: NodeJS.Signals | null,
      ): void => {
        if (finished) {
          return;
        }
        finished = true;
        clearTimeout(graceTimer);
        firstLineTimer?.clear();
        if (this.child === child) {
          this.child = undefined;
        }
        this.flushStderr();
        const err = this.fatal ?? this.exitError(code, signal);
        if (!settled) {
          settleReject(err);
        } else if (!this.disposed && this._state === 'ready') {
          this.handleDisconnect(err);
        }
      };
      child.on('exit', (code, signal) => {
        graceTimer = setTimeout(
          () => onFinished(code, signal),
          CLOSE_GRACE_MS,
        );
        graceTimer.unref();
      });
      child.on('close', onFinished);
      child.stdin.write(script);
    }).finally(async () => {
      firstLineTimer?.clear();
      if (this.relay === starting) {
        this.relay = undefined;
      }
      // Once set up, ssh asks nothing more.
      await relay?.dispose();
    });
  }

  private async attemptWithForwardRetry(): Promise<SshSession> {
    try {
      return await this.attempt();
    } catch (err: unknown) {
      if (!this.retryForwardFailure()) {
        throw err;
      }
      return this.attempt();
    }
  }

  /**
   * Once more without ExitOnForwardFailure if ssh stopped, before the
   * bootstrap's first line, over a forward other than our SOCKS port (e.g. a
   * LocalForward in the user's config whose port a terminal session holds).
   */
  private retryForwardFailure(): boolean {
    if (
      !this.exitOnForwardFailure ||
      this.sessionStarted ||
      this.fatal ||
      this.finished ||
      !otherForwardFailed(this.stderrTail, this.socksPort)
    ) {
      return false;
    }
    this.log(
      'A port forward failed; trying again without ExitOnForwardFailure.',
    );
    this.exitOnForwardFailure = false;
    this.stderrTail = '';
    return true;
  }

  /** Streams the server from `url`, gzipped, into the bootstrap's stdin. */
  private async upload(
    stdin: Writable,
    url: string | undefined,
    reason: string,
  ): Promise<void> {
    this.log(
      `${this.label} could not download the server: ${sanitizeRemoteText(reason, 200)}`,
    );
    // The script's own write failed already: ssh or the bootstrap ended, and
    // they report why.
    if (stdin.destroyed) {
      this.log('No upload: the connection already ended');
      return;
    }
    this.status(`Uploading the Antigravity server to ${this.label}…`);
    const { signal } = this.closing;
    let failed: 'upload' | 'download' | undefined;
    stdin.once('error', () => (failed ??= 'upload'));
    try {
      if (!url) {
        throw new Error('no download URL');
      }
      // No redirects: the host's own download allows none off https.
      const res = await this.opts.fetch(url, { signal, redirect: 'error' });
      if (!res.ok || !res.body) {
        await res.body?.cancel().catch(() => {});
        throw new Error(`HTTP ${res.status}`);
      }
      const body = Readable.fromWeb(
        res.body as unknown as NodeWebReadableStream,
      );
      body.once('error', () => (failed ??= 'download'));
      await pipeline(
        body,
        zlib.createGzip({ level: zlib.constants.Z_BEST_SPEED }),
        stdin,
        { signal },
      );
    } catch (err: unknown) {
      // A write failed first: ssh or the bootstrap ended, and they report why.
      if (
        (failed as 'upload' | 'download' | undefined) === 'upload' ||
        this.finished
      ) {
        this.log(`Upload stopped: ${errorMessage(err)}`);
        return;
      }
      throw new RemoteError(
        'INSTALL_FAILED',
        `Neither ${this.label} nor this computer could download the Antigravity server: ${errorMessage(err)}`,
      );
    }
  }

  /**
   * The LS this session served is gone. Retryable: an attach-only reconnect
   * finds the server another Hub replaced it with, or else fails at once.
   */
  private serverGoneError(): RemoteError {
    return new RemoteError(
      'LS_STOPPED',
      `The Antigravity server on ${this.label} stopped.`,
      { retryable: true },
    );
  }

  private exitError(
    code: number | null,
    signal: NodeJS.Signals | null,
  ): RemoteError {
    if (this.sessionStarted) {
      // The bootstrap exits 0 by itself only when the LS it serves is gone.
      return code === 0
        ? this.serverGoneError()
        : new RemoteError(
            'CONNECTION_CLOSED',
            `The connection to ${this.label} was lost: ${describeExit(code, signal, this.stderrTail)}`,
            { retryable: true },
          );
    }
    const { code: kind, explained } = classifySshFailure(this.stderrTail, code);
    const network =
      kind === 'CONNECTION_FAILED' || kind === 'CONNECTION_CLOSED';
    // A Windows shell's line saying it has no sh, not its last line.
    const detail =
      (kind === 'UNSUPPORTED_HOST' && windowsShellLine(this.stderrTail)) ||
      this.stderrTail;
    // Unexplained: retried only on a reconnect, where it may be the network.
    return new RemoteError(kind, describeExit(code, signal, detail), {
      retryable: network && (explained || this.opts.attachOnly === true),
      couldPrompt: Boolean(this.opts.askpass),
    });
  }

  private async onReady(
    discovery: BootstrapDiscovery,
    expectedVersion: string,
  ): Promise<SshSession> {
    this.log(
      `Remote server ready (pid ${discovery.pid}, version ${sanitizeRemoteText(discovery.lsVersion, 64)}).`,
    );
    this.status(`Connecting to the Antigravity server on ${this.label}…`);
    const transport = await this.opts.createTransport(this.socksPort);
    if (this.disposed || this.aborted) {
      await transport.close().catch(() => {});
      throw new RemoteError('CANCELLED', 'Connection cancelled.');
    }
    this.transport = transport;
    await this.waitHealthy(transport, discovery.httpPort);
    return {
      url: `http://${REMOTE_LOOPBACK}:${discovery.httpPort}/`,
      socksPort: this.socksPort,
      discovery,
      expectedVersion,
    };
  }

  private async waitHealthy(
    transport: Transport,
    httpPort: number,
  ): Promise<void> {
    const timeoutMs =
      this.opts.testOverrides?.healthTimeoutMs ?? HEALTH_TIMEOUT_MS;
    const deadline = Date.now() + timeoutMs;
    let lastErr = '';
    while (Date.now() < deadline && !this.disposed && !this.aborted) {
      try {
        const res = await transport.fetch(
          `http://${REMOTE_LOOPBACK}:${httpPort}/healthz`,
          { redirect: 'manual', signal: AbortSignal.timeout(3000) },
        );
        await res.body?.cancel().catch(() => {});
        if (res.status === 200) {
          return;
        }
        lastErr = `HTTP ${res.status}`;
      } catch (err: unknown) {
        lastErr = errorMessage(err);
      }
      // OpenSSH reports a refused forward on stderr only.
      if (/administratively prohibited/i.test(this.stderrTail)) {
        throw new RemoteError(
          'FORWARDING_PROHIBITED',
          'The SSH server does not allow port forwarding (AllowTcpForwarding).',
        );
      }
      await sleep(500);
    }
    if (this.disposed || this.aborted) {
      throw new RemoteError('CANCELLED', 'Connection cancelled.');
    }
    throw new RemoteError(
      'LS_START_FAILED',
      `The Antigravity server on ${this.label} did not respond through the SSH tunnel (${sanitizeRemoteText(lastErr, 200)}).`,
    );
  }

  /**
   * Opens a URL this host's window asked to open (a link, window.open or
   * openExternal). The LS's own sign-ins go as from its log. Another sign-in
   * whose callback is a loopback port on the host (e.g. a plugin's) gets that
   * callback relayed there once the user agrees, and one that can't be relayed
   * doesn't open: its code would reach whatever listens on that port here.
   * Anything else just opens.
   */
  async openFromWindow(url: string): Promise<void> {
    let parsed: URL;
    try {
      parsed = new URL(url);
    } catch {
      return;
    }
    const origin = sanitizeRemoteText(parsed.origin, 200);
    if (!isRemoteOpenableUrl(url)) {
      this.log(
        `Not opening ${origin}: only web addresses outside the local network can be opened.`,
      );
      return;
    }
    if (classifyOpenUrl(parsed)) {
      return this.handleOpenUrl(url);
    }
    const signIn = this.opts.confirmLoopbackSignIn
      ? classifyLoopbackSignInUrl(parsed)
      : undefined;
    if (signIn) {
      return this.relayWindowSignIn(parsed, signIn);
    }
    if (redirectsToLocalNetwork(parsed)) {
      this.log(
        `Not opening ${origin}: its sign-in would end on this computer, not on ${this.label}.`,
      );
      if (!this.localRedirectReported) {
        // Once: the remote could repeat it.
        this.localRedirectReported = true;
        this.emit(
          'signInError',
          new RemoteError(
            'UNKNOWN',
            `${this.label} asked to open a sign-in at ${origin} that can't finish on that host, so it was not opened.`,
          ),
        );
      }
      return;
    }
    await this.openExternal(parsed.href);
  }

  /** The LS's own sign-in URLs, from its log or its window, as parsed. */
  private async handleOpenUrl(url: string): Promise<void> {
    if (this.finished) {
      return;
    }
    let parsed: URL;
    try {
      parsed = new URL(url);
    } catch {
      return;
    }
    if (!isRemoteOpenableUrl(url)) {
      this.log(
        `Not opening ${sanitizeRemoteText(parsed.origin, 200)}: only web addresses outside the local network can be opened.`,
      );
      return;
    }
    const signIn = classifyOpenUrl(parsed);
    if (!signIn) {
      this.log(
        `Not opening ${sanitizeRemoteText(parsed.origin, 200)}: it is not a sign-in URL.`,
      );
      if (isSignInOrigin(parsed) && !this.mismatchReported) {
        // E.g. another server version. Once: the remote could repeat it.
        this.mismatchReported = true;
        this.emit(
          'signInError',
          new RemoteError(
            'UNKNOWN',
            `The sign-in request of the Antigravity server on ${this.label} doesn't match what this app expects, so it was not opened. ` +
              'Update Antigravity, or restart the server on that host.',
          ),
        );
      }
      return;
    }
    const { callbackPort: port, provider } = signIn;
    if (this.portHandledElsewhere(port) || !this.allowSignIn(parsed.href)) {
      return;
    }
    // Asked before listening: a declined sign-in gets nothing.
    if (provider !== undefined) {
      const yes = await this.askAboutSignIn(
        port,
        `the organization sign-in for ${provider}`,
        () => this.opts.confirmOrganizationSignIn(provider, this.closing.signal),
      );
      if (!yes || this.finished || this.portHandledElsewhere(port)) {
        return;
      }
    }
    await this.listenThenOpen(parsed.href, {
      port,
      path: SIGN_IN_CALLBACK_PATH,
      hostState: signIn.state,
      // Its redirect may say "localhost", which browsers resolve to either
      // loopback: both must be ours, or whoever holds [::1]:<port> gets it.
      listenHosts: ['127.0.0.1', '::1'],
    });
  }

  /** A window's loopback sign-in: asked about, then relayed like the LS's. */
  private async relayWindowSignIn(
    parsed: URL,
    signIn: {
      callbackPort: number;
      callbackPath: string;
      listenHosts: readonly string[];
      state: string;
      origin: string;
    },
  ): Promise<void> {
    const confirm = this.opts.confirmLoopbackSignIn;
    const port = signIn.callbackPort;
    if (
      !confirm ||
      this.finished ||
      this.portHandledElsewhere(port) ||
      !this.allowSignIn(parsed.href)
    ) {
      return;
    }
    const yes = await this.askAboutSignIn(
      port,
      `the sign-in at ${sanitizeRemoteText(signIn.origin, 200)}`,
      () => confirm(signIn.origin, this.closing.signal),
    );
    if (!yes || this.finished || this.portHandledElsewhere(port)) {
      return;
    }
    // The sheet can't tell which app asks; the provider's consent screen can.
    await this.listenThenOpen(withConsentPrompt(parsed).href, {
      port,
      path: signIn.callbackPath,
      hostState: signIn.state,
      listenHosts: signIn.listenHosts,
      issuer: signIn.origin,
    });
  }

  /** Two connections to one LS ("devbox" and "me@devbox") see its sign-ins. */
  private portHandledElsewhere(port: number): boolean {
    const owner = callbackPortOwners.get(port);
    if (owner && owner !== this) {
      this.log(
        `Sign-in callback port ${port} is handled by another connection.`,
      );
      return true;
    }
    return false;
  }

  /**
   * Only a yes is a yes; one question per connection, and per callback port
   * across connections.
   */
  private async askAboutSignIn(
    port: number,
    what: string,
    ask: () => Promise<boolean> | boolean,
  ): Promise<boolean> {
    if (callbackPortsAsking.has(port)) {
      this.log(
        `Not asking again about the sign-in on callback port ${port}: an answer is pending.`,
      );
      return false;
    }
    if (this.askingSignIn) {
      this.log(`Not opening ${what}: another one is waiting for an answer.`);
      return false;
    }
    callbackPortsAsking.add(port);
    this.askingSignIn = true;
    try {
      const yes = await ask();
      // Aborted: declined, even if the answer came first.
      return yes === true && !this.closing.signal.aborted;
    } catch (err: unknown) {
      this.log(`Could not ask about ${what}: ${errorMessage(err)}`);
      return false;
    } finally {
      callbackPortsAsking.delete(port);
      this.askingSignIn = false;
    }
  }

  /**
   * Opens a sign-in only once this listens for its callback: if that port is
   * taken locally, nothing opens, so the code can't reach an unrelated local
   * service.
   */
  private async listenThenOpen(
    href: string,
    target: SignInCallbackTarget,
  ): Promise<void> {
    const { port } = target;
    // No await since the caller's check: a connection seeing it meanwhile backs off.
    callbackPortOwners.set(port, this);
    let state: string;
    try {
      state = await this.ensureSignInCallback(target);
    } catch (err: unknown) {
      if (callbackPortOwners.get(port) === this) {
        callbackPortOwners.delete(port);
      }
      if (this.finished) {
        return;
      }
      const remoteErr = new RemoteError(
        'UNKNOWN',
        `Local port ${port} is in use, so the sign-in callback can't ` +
          `reach ${this.label}. Close the program using it and sign in again. ` +
          `(${errorMessage(err)})`,
      );
      this.log(remoteErr.message);
      this.emit('signInError', remoteErr);
      return;
    }
    if (this.finished) {
      return;
    }
    // With the Hub's state: only the callback to this request is relayed.
    await this.openExternal(withState(new URL(href), state).href);
  }

  private async openExternal(href: string): Promise<void> {
    try {
      await this.opts.openExternal(href);
    } catch (err: unknown) {
      this.log(`Could not open the browser: ${errorMessage(err)}`);
    }
  }

  /** So that the remote can't flood the browser or hold callback ports. */
  private allowSignIn(href: string): boolean {
    const now = Date.now();
    this.recentSignIns = this.recentSignIns.filter(
      (s) => now - s.at < SIGN_IN_RATE_WINDOW_MS,
    );
    if (
      this.recentSignIns.some(
        (s) => s.href === href && now - s.at < SIGN_IN_REOPEN_MS,
      )
    ) {
      this.log('Not opening the same sign-in URL again so soon.');
      return false;
    }
    if (this.recentSignIns.length >= MAX_SIGN_INS_PER_MINUTE) {
      this.log(
        `Not opening more than ${MAX_SIGN_INS_PER_MINUTE} sign-in URLs a minute.`,
      );
      return false;
    }
    this.recentSignIns.push({ href, at: now });
    return true;
  }

  /**
   * One listener at a time: a new sign-in replaces the last one's. Resolves
   * with the state to open the sign-in with: the Hub's, not the host's.
   */
  private ensureSignInCallback(target: SignInCallbackTarget): Promise<string> {
    const run = this.signInQueue.then(() =>
      this.replaceSignInCallback(target),
    );
    this.signInQueue = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  private async replaceSignInCallback({
    port,
    path: callbackPath,
    hostState,
    listenHosts,
    issuer,
  }: SignInCallbackTarget): Promise<string> {
    const existing = this.signIn;
    const hosts = this.opts.testOverrides?.callbackListenHosts ?? listenHosts;
    if (
      existing &&
      existing.port === port &&
      existing.path === callbackPath &&
      existing.hostState === hostState &&
      existing.issuer === issuer &&
      // Else, e.g. 127.0.0.1 first, then localhost: [::1] would be anyone's.
      existing.listenHosts.join() === hosts.join()
    ) {
      return existing.state; // The same sign-in again.
    }
    // The port stays this connection's while it replaces its listener there.
    await this.closeSignInCallback(port);
    const cancelled = (): RemoteError =>
      new RemoteError('CANCELLED', 'The connection was closed.');
    if (this.finished) {
      throw cancelled();
    }
    this.log(`Listening for the sign-in callback on port ${port}.`);
    const overrides = this.opts.testOverrides;
    const callback = await startSignInCallback({
      port,
      path: callbackPath,
      // Never logged: whoever has it can bring a code here.
      state: crypto.randomBytes(24).toString('base64url'),
      hostState,
      issuer,
      listenHosts: hosts,
      ttlMs: overrides?.signInCallbackTtlMs ?? SIGN_IN_CALLBACK_TTL_MS,
      successUrl: this.opts.signInSuccessUrl,
      onSignedIn: () => this.opts.onSignedIn?.(),
      hostLabel: this.label,
      // Only the path and query, to the host's listener on the same port.
      relay: async (pathAndQuery: string): Promise<number> => {
        const transport = this.transport;
        if (!transport) {
          throw new RemoteError('CONNECTION_CLOSED', 'Not connected.');
        }
        let res: Response;
        try {
          res = await transport.fetch(
            `http://${REMOTE_LOOPBACK}:${port}${pathAndQuery}`,
            {
              redirect: 'manual',
              signal: AbortSignal.timeout(SIGN_IN_RELAY_TIMEOUT_MS),
            },
          );
        } catch (err: unknown) {
          // A good callback gets a redirect to the success page (Transport).
          if (isManualRedirect(err)) {
            return 302;
          }
          throw err;
        }
        await res.body?.cancel().catch(() => {});
        return isManualRedirect(res) ? 302 : res.status;
      },
      log: (line: string) => this.log(line),
    });
    // Closed meanwhile: nothing may keep listening for it.
    if (this.finished) {
      await callback.close();
      throw cancelled();
    }
    this.signIn = callback;
    callbackPortOwners.set(port, this);
    void callback.ended.then(() => {
      if (this.signIn === callback) {
        this.signIn = undefined;
        callbackPortOwners.delete(port);
      }
    });
    this.log(`Waiting for the sign-in callback on port ${port}.`);
    return callback.state;
  }

  private async closeSignInCallback(keepPort?: number): Promise<void> {
    const callback = this.signIn;
    if (!callback) {
      return;
    }
    this.signIn = undefined;
    try {
      await callback.close();
    } finally {
      // Released only once closed: another connection may listen there next.
      if (
        callback.port !== keepPort &&
        callbackPortOwners.get(callback.port) === this
      ) {
        callbackPortOwners.delete(callback.port);
      }
    }
  }

  /** Resolves once the connection drops or is disposed, or after `ms`. */
  private untilClosed(ms: number): Promise<void> {
    const { signal } = this.closing;
    return new Promise((resolve) => {
      const done = (): void => {
        clearTimeout(timer);
        signal.removeEventListener('abort', done);
        resolve();
      };
      const timer = setTimeout(done, ms);
      if (signal.aborted) {
        done();
      } else {
        signal.addEventListener('abort', done, { once: true });
      }
    });
  }

  /**
   * ssh has exited (or is gone): the session is over, even while its
   * `disconnected` waits CLOSE_GRACE_MS for a helper (e.g. a slow
   * ProxyCommand) still holding ssh's stdio.
   */
  private get sshExited(): boolean {
    const child = this.child;
    return !child || child.exitCode !== null || child.signalCode !== null;
  }

  /** The connection ended after READY (synchronous state change). */
  private handleDisconnect(err: RemoteError): void {
    this.log(`Disconnected from ${this.label}: ${err.message}`);
    this.session = undefined;
    this.closing.abort();
    this._state = 'closed';
    void this.closeTransport();
    this.emit('disconnected', err);
  }

  private async closeTransport(): Promise<void> {
    await this.closeSignInCallback();
    const transport = this.transport;
    this.transport = undefined;
    await transport?.close().catch(() => {});
  }

  private stopChild(): Promise<void> {
    const child = this.child;
    this.child = undefined;
    this.stopReading?.();
    this.stopReading = undefined;
    if (
      !child ||
      // Never spawned (ENOENT).
      child.pid === undefined ||
      child.exitCode !== null ||
      child.signalCode !== null
    ) {
      return Promise.resolve();
    }
    return new Promise((resolve) => {
      const killTimer = setTimeout(() => {
        signalChild(child, 'SIGKILL');
        resolve();
      }, 3000);
      child.once('exit', () => {
        clearTimeout(killTimer);
        resolve();
      });
      signalChild(child, 'SIGTERM');
    });
  }

  private async teardown(): Promise<void> {
    // Signal ssh first: if the app is quitting, this is what must happen.
    const stopped = this.stopChild();
    this.closing.abort();
    await Promise.all([
      this.closeTransport(),
      stopped,
      this.relay?.then(
        (relay) => relay.dispose(),
        () => {},
      ),
      // A copy being made goes once it exists.
      this.copying.then(() => this.removeConfigCopy()),
    ]);
  }

  private status(text: string): void {
    this.lastStatus = text;
    this.log(text);
    this.emit('status', text);
  }

  private log(line: string): void {
    this.opts.log?.(`[ssh ${this.label}] ${this.redact(line)}`);
  }

  private redact(text: string): string {
    let out = text;
    for (const secret of this.secrets) {
      if (secret) {
        out = out.split(secret).join('<redacted>');
      }
    }
    return out;
  }

  private appendStderr(data: Buffer): void {
    const text = this.stderrPartial + data.toString('utf8');
    const end = text.lastIndexOf('\n') + 1;
    // A newline-free flood: keep only the end.
    this.stderrPartial = text.slice(end).slice(-STDERR_TAIL_BYTES);
    this.addStderrLines(text.slice(0, end));
  }

  /** At exit: the last line may lack a newline. */
  private flushStderr(): void {
    if (this.stderrPartial) {
      const line = this.stderrPartial;
      this.stderrPartial = '';
      this.addStderrLines(`${line}\n`);
    }
    if (this.stderrLinesNotLogged > 0) {
      this.log(`ssh: ${this.stderrLinesNotLogged} more lines not logged.`);
      this.stderrLinesNotLogged = 0;
    }
  }

  /** Whole lines: one tail copy per chunk, not per line. */
  private addStderrLines(lines: string): void {
    if (!lines) {
      return;
    }
    if (!this.sessionStarted) {
      // Later stderr is the remote shell's: not worth logging.
      this.logStderrLines(lines);
    }
    this.rawStderrTail = (this.rawStderrTail + lines).slice(-STDERR_TAIL_BYTES);
  }

  private logStderrLines(lines: string): void {
    let start = 0;
    while (
      start < lines.length &&
      this.stderrLinesLogged < MAX_LOGGED_STDERR_LINES
    ) {
      const end = lines.indexOf('\n', start);
      const line = this.redact(lines.slice(start, end).replace(/\r$/, ''));
      start = end + 1;
      if (line.trim()) {
        this.stderrLinesLogged++;
        this.log(`ssh: ${sanitizeRemoteText(line)}`);
      }
    }
    for (let i = lines.indexOf('\n', start); i >= 0; ) {
      this.stderrLinesNotLogged++;
      i = lines.indexOf('\n', i + 1);
    }
  }
}

/**
 * Calls `onLine` per line (no line break), or `onOverflow` once, then stops,
 * for a line over `maxChars`. stop() also drops buffered lines and listeners.
 */
export function readLines(
  stream: NodeJS.ReadableStream,
  maxChars: number,
  onLine: (line: string) => void,
  onOverflow: () => void,
): () => void {
  let partial = '';
  let stopped = false;
  stream.setEncoding('utf8');
  const onData = (chunk: string): void => {
    if (stopped) {
      return;
    }
    let start = 0;
    for (;;) {
      const nl = chunk.indexOf('\n', start);
      if (nl < 0) {
        break;
      }
      const line = partial + chunk.slice(start, nl);
      partial = '';
      start = nl + 1;
      if (line.length > maxChars) {
        stopped = true;
        onOverflow();
        return;
      }
      onLine(line.endsWith('\r') ? line.slice(0, -1) : line);
      if (stopped) {
        return;
      }
    }
    partial += chunk.slice(start);
    if (partial.length > maxChars) {
      stopped = true;
      partial = '';
      onOverflow();
    }
  };
  const onEnd = (): void => {
    if (!stopped && partial) {
      onLine(partial.endsWith('\r') ? partial.slice(0, -1) : partial);
    }
    partial = '';
  };
  stream.on('data', onData);
  stream.on('end', onEnd);
  return (): void => {
    stopped = true;
    partial = '';
    stream.off('data', onData);
    stream.off('end', onEnd);
  };
}

/** The `bootstrapToken` of an /auth/mint answer, if it's a valid one. */
function bootstrapTokenOf(text: string): string | undefined {
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    return undefined;
  }
  const token =
    typeof body === 'object' && body !== null && 'bootstrapToken' in body
      ? (body as { bootstrapToken: unknown }).bootstrapToken
      : undefined;
  return typeof token === 'string' && UI_BOOTSTRAP_TOKEN.test(token)
    ? token
    : undefined;
}

/** The bootstrap's STATUS texts; any other is the remote's, never shown. */
export function describeStatus(text: string, label: string): string | undefined {
  switch (text) {
    case 'checking':
      return `Checking ${label}…`;
    case 'waiting':
      return `Waiting for another window to finish installing on ${label}…`;
    case 'invalid binary removed':
      return `Replacing an invalid server binary on ${label}…`;
    case 'downloading':
      return `Downloading the Antigravity server on ${label}…`;
    case 'installed':
      return `Installed the Antigravity server on ${label}.`;
    case 'starting':
      return `Starting the Antigravity server on ${label}…`;
    case 'attached':
      return `Connecting to the running server on ${label}…`;
    case 'replacing':
      return `Restarting the Antigravity server on ${label}…`;
    case 'checking other host':
      return `Checking whether another host still runs your Antigravity server…`;
    case 'taking over':
      return `Moving the Antigravity server to ${label}…`;
    default:
      return undefined;
  }
}

function describeExit(
  code: number | null,
  signal: NodeJS.Signals | null,
  stderr: string,
): string {
  // Forwarded connections that failed say nothing about why ssh exited.
  const lastLine =
    stderr
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => l && !/^channel \d+: open failed/i.test(l))
      .pop() ?? '';
  const how = signal ? `signal ${signal}` : `exit code ${code}`;
  return lastLine
    ? `ssh exited (${how}): ${sanitizeRemoteText(lastLine, 300)}`
    : `ssh exited (${how}).`;
}

export function toRemoteError(err: unknown): RemoteError {
  if (err instanceof RemoteError) {
    return err;
  }
  return new RemoteError('UNKNOWN', errorMessage(err));
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/** The body as text; fails past `max` bytes (the remote is untrusted). */
async function readTextCapped(res: Response, max: number): Promise<string> {
  const reader = res.body?.getReader();
  if (!reader) {
    return '';
  }
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) {
      break;
    }
    size += value.byteLength;
    if (size > max) {
      await reader.cancel().catch(() => {});
      throw new Error(`the answer is over ${max} bytes`);
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString('utf8');
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function getFreeLoopbackPort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.unref();
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      server.close(() => {
        if (typeof address !== 'object' || address === null) {
          reject(new Error('Could not get a free loopback port.'));
        } else {
          resolve(address.port);
        }
      });
    });
  });
}
