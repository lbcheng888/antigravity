import { type ChildProcess, execFile, spawn } from 'child_process';
import { app, session, shell } from 'electron';
import * as fs from 'fs';
import path from 'path';
import * as readline from 'readline';
import { PassThrough } from 'stream';
import { promisify } from 'util';
import {
  appendWslAuthEnvForwarding,
  appendWslEnvForwarding,
  getActiveLsBaseUrl,
  getActiveLsCsrfToken,
  getActiveLsPort,
  mintActiveLsBootstrapToken,
  redactSensitiveArgsForLog,
  setActiveLanguageServerAuth,
} from './authBootstrap';
import { LoginShellEnvReads } from './loginShellEnvReads';
import { baseLsArgs } from './lsDefaults';
import { getActivePortFilePath, getAppDataDirName, getLsLogPath } from './paths';
import { setupNodeWrapper } from './utils';
import {
  loadWslLoginShellEnv,
  resolveWslServerEnvironment,
  WSL_ENV_EXPORTS_VAR,
  WSL_EXE,
  wslShellArgs,
} from './wsl';

export interface WslLanguageServerOptions {
  distro: string;
  binaryPath: string;
}

export interface StartLanguageServerOptions {
  headless?: boolean;
  hostBridgeUrl?: string;
  hostBridgeToken?: string;
  wsl?: WslLanguageServerOptions;
}

export interface MonitorLanguageServerOptions extends StartLanguageServerOptions {
  onPortChanged?: (port: number) => void;
  onExited?: () => void;
}

export interface LanguageServerExitInfo {
  code: number | null;
  signal: NodeJS.Signals | null;
  crashStackTrace?: string;
}

export interface LanguageServerHandle {
  port: number;
  process: ChildProcess;
  exitPromise: Promise<LanguageServerExitInfo>;
}

interface NodeModuleEnvConfig {
  name: string;
  envVar: string;
  relativePath: string[];
}

// ---------------------------------------------------------------------------
// Config
// ---------------------------------------------------------------------------
const LS_STARTUP_TIMEOUT_MS = 60000;

// ---------------------------------------------------------------------------
// Crash Monitoring Constants
// ---------------------------------------------------------------------------
const RESTART_WINDOW_MS = 60000;
const MAX_RESTARTS = 3;
const RESTART_COOLDOWN_MS = 2000;
const MAX_STDERR_BUFFER = 100000;
/** Exit code used by `language_server` when requesting an immediate self-restart. */
const LS_RESTART_EXIT_CODE = 42;
const CRASH_TRIGGER_PHRASES = [
  'panic:',
  'fatal error:',
  'unexpected fault address',
  'runtime:',
  'running GoogleExitFunction',
  'panic serving',
];

const isWindows = process.platform === 'win32';
const binName = isWindows ? 'language_server.exe' : 'language_server';
export const LS_BINARY: string =
  app?.isPackaged && process.resourcesPath
    ? path.join(process.resourcesPath, 'bin', binName)
    : process.env.CODEIUM_LANGUAGE_SERVER_BIN ||
      path.join(__dirname, '..', 'bin', binName);

/**
 * Gets the build CL of the language server by running it with --stamp.
 */
export function getLsCL(): Promise<string> {
  return new Promise((resolve) => {
    execFile(LS_BINARY, ['--stamp'], (error, stdout, _stderr) => {
      if (error) {
        console.error('Failed to get LS stamp:', error);
        resolve('');
        return;
      }
      const match = /Built at CL: (\d+)/.exec(stdout);
      if (match) {
        resolve(match[1]);
      } else {
        resolve('');
      }
    });
  });
}

// Pattern: "listening on <proto> port at <N> for HTTP" (not HTTPS)
const HTTP_PORT_PATTERN = /listening on \w+ port at (\d+) for HTTP\b(?!S)/i;
// Pattern: OAuth authorization URL
const AUTH_URL_PATTERN = /https:\/\/accounts\.google\.com\/o\/oauth2\/auth\S+/;
// Pattern: URL the LS asks the host to open (printed instead of opening a
// browser when ANTIGRAVITY_VSCODE_HOST=1 is set, e.g. sign-in in WSL mode).
const OPEN_URL_PATTERN = /ANTIGRAVITY_OPEN_URL: (\S+)/;

/** Returns the validated http(s) URL from an ANTIGRAVITY_OPEN_URL line, if any. */
export function extractOpenUrl(line: string): string | null {
  const m = OPEN_URL_PATTERN.exec(line);
  if (!m || !URL.canParse(m[1])) {
    return null;
  }
  return /^https?:$/.test(new URL(m[1]).protocol) ? m[1] : null;
}

// ---------------------------------------------------------------------------
// State
// ---------------------------------------------------------------------------
let _lsProcess: ChildProcess | null = null;
let _intentionalTermination = false;
let _restartCount = 0;
let _lastRestartTime = 0;
let _lsStdinIsLiveness = false;
let _killLsPromise: Promise<void> | null = null;

/** Returns the active language server process, or null if not running. */
export function getLsProcess(): ChildProcess | null {
  return _lsProcess;
}

/** Returns the active language server port, or 0 if not running. */
export function getLsPort(): number {
  return getActiveLsPort();
}

/** Returns the active language server admin CSRF token held in main-process memory. */
export function getLsCsrfToken(): string {
  return getActiveLsCsrfToken();
}

/** Returns the base URL (e.g. `http://127.0.0.1:54321`) of the active language server, if running. */
export function getLsBaseUrl(): string | undefined {
  return getActiveLsBaseUrl();
}

/** Mints a single-use UI bootstrap token from `POST /auth/mint` on the active language server. */
export async function mintLanguageServerBootstrapToken(): Promise<
  string | undefined
> {
  return mintActiveLsBootstrapToken();
}

/** Clears the language server process reference (call after killing it). */
export function clearLsProcess(): void {
  _lsProcess = null;
}

// ---------------------------------------------------------------------------
// Crash log extraction
// ---------------------------------------------------------------------------
/**
 * Extract lines after a crash trigger phrase from a list of stderr lines.
 * Returns all lines from the first trigger phrase onwards.
 */
function getLinesAfterCrash(lines: string[]): string[] {
  const crashLines: string[] = [];
  let foundTrigger = false;
  for (const line of lines) {
    if (CRASH_TRIGGER_PHRASES.some((phrase) => line.includes(phrase))) {
      foundTrigger = true;
    }
    if (foundTrigger) {
      crashLines.push(line);
    }
  }
  return crashLines;
}

/**
 * Best-effort extraction of the crash stack trace from buffered stderr.
 * Returns the stack trace string, or undefined if no trigger phrase was found.
 */
export function extractCrashStackTrace(stderr: string): string | undefined {
  const lines = stderr.split('\n');
  const crashLines = getLinesAfterCrash(lines);
  return crashLines.length > 0 ? crashLines.join('\n') : undefined;
}

/**
 * Sets environment variables for bundled node modules so the language
 * server can find them.
 *
 * NOTE: If you add a new module that needs to be executed this way:
 * 1. Add it to `asarUnpack` in `package.json` so it is available on the filesystem.
 * 2. Add it to `modules` in the callsite of setupNodeModules.
 */
function setupNodeModules(
  env: NodeJS.ProcessEnv | Record<string, string | undefined>,
  modules: NodeModuleEnvConfig[],
): void {
  for (const mod of modules) {
    let entryPoint = '';
    if (!app.isPackaged) {
      entryPoint = path.join(
        __dirname,
        '..',
        'node_modules',
        mod.name,
        ...mod.relativePath,
      );
    } else {
      entryPoint = path.join(
        process.resourcesPath,
        'app.asar.unpacked',
        'node_modules',
        mod.name,
        ...mod.relativePath,
      );
    }
    env[mod.envVar] = entryPoint;
  }
}

// Not with the shell-env package: the process-wide exit and signal hooks of
// its execa dependency reset Electron's SIGTERM handling, after which a
// SIGTERM killed the app without running before-quit (so the language server
// was not shut down).
const shellEnvReads = new LoginShellEnvReads(false);

/**
 * Starts loading the login-shell env (spawns an interactive shell, which can
 * take seconds with heavy rc files) so it overlaps app startup instead of
 * blocking the LS spawn. Consumed by the next startLanguageServer call, which
 * waits 10 s at most; later calls (LS restarts) reload it so rc edits are
 * still picked up, unless a read is still running.
 */
export function prefetchShellEnv(): void {
  shellEnvReads.prefetch();
}

/**
 * Spawn the language server and resolve with a LanguageServerHandle once
 * the LS reports its HTTP port. Rejects on timeout or unexpected exit
 * during startup.
 *
 * After resolving, callers should monitor `handle.exitPromise` to detect
 * crashes that occur after startup.
 */
export async function startLanguageServer(
  port: number,
  csrf: string,
  options: StartLanguageServerOptions = {},
): Promise<LanguageServerHandle> {
  const { headless, hostBridgeUrl, hostBridgeToken, wsl } = options;
  const [loginShellEnv, wslEnvExports] = await Promise.all([
    shellEnvReads.take(),
    wsl
      ? resolveWslServerEnvironment({
          distro: wsl.distro,
          hostEnv: process.env,
          loadDistroLoginEnv: loadWslLoginShellEnv,
          resolveSystemProxy:
            typeof session?.defaultSession?.resolveProxy === 'function'
              ? (url: string) => session.defaultSession.resolveProxy(url)
              : undefined,
        })
      : Promise.resolve(''),
  ]);
  if (_intentionalTermination) {
    throw new Error('Language server startup aborted during shutdown');
  }
  return new Promise<LanguageServerHandle>((resolve, reject) => {
    const logStream = fs.createWriteStream(getLsLogPath(), { flags: 'w' });
    setActiveLanguageServerAuth({ csrfToken: csrf });
    // We need to pass the override flags because the LS is running in standalone mode.
    // Secrets (CSRF token and host bridge token) are passed via child env / stdin
    // rather than CLI argv so they are never exposed in `ps` or `/proc/<pid>/cmdline`.
    const args: string[] = [
      ...baseLsArgs({
        ideVersion: app.getVersion(),
        httpsServerPort: 0,
        httpServerPort: port,
        appDataDir: getAppDataDirName(),
      }),
      '--enable_sidecars',
    ];
    // Point the LS at the main process' host bridge server. The LS tolerates
    // these being absent, but we always pass them when the server is up.
    const hasHostBridgeToken = Boolean(hostBridgeUrl && hostBridgeToken);
    if (hasHostBridgeToken) {
      args.push(
        `--host_bridge_url=${hostBridgeUrl}`,
        '--read_host_bridge_token_from_stdin',
      );
    }
    if (headless) {
      args.push('--headless');
    }
    let spawnCmd = LS_BINARY;
    let spawnArgs = args;
    if (wsl) {
      // ANTIGRAVITY_VSCODE_HOST=1 makes the LS print sign-in URLs
      // --exit_on_stdin_close ties the LS lifetime to our stdin pipe
      args.push('--exit_on_stdin_close');
      spawnCmd = WSL_EXE;
      const wslBootstrap = wslEnvExports
        ? `eval "$${WSL_ENV_EXPORTS_VAR}"; unset ${WSL_ENV_EXPORTS_VAR}; ANTIGRAVITY_VSCODE_HOST=1 exec "${wsl.binaryPath}" "$@"`
        : `ANTIGRAVITY_VSCODE_HOST=1 exec "${wsl.binaryPath}" "$@"`;
      spawnArgs = wslShellArgs(wsl.distro, wslBootstrap, args);
    }
    // Electron apps don't inherit shell environment variables when they are not launched through the terminal.
    // We need to load the shell env explicitly so the language server can discover tools in the user's environment.
    const env: NodeJS.ProcessEnv = { ...process.env, ...loginShellEnv };
    delete env[WSL_ENV_EXPORTS_VAR];
    env['ANTIGRAVITY_SERVER_CSRF_TOKEN'] = csrf;
    env['AGY_REQUIRE_AUTHENTICATED_UI_BOOTSTRAP'] = '1';
    if (wsl) {
      appendWslAuthEnvForwarding(env);
      if (wslEnvExports) {
        env[WSL_ENV_EXPORTS_VAR] = wslEnvExports;
        appendWslEnvForwarding(env, `${WSL_ENV_EXPORTS_VAR}/u`);
      }
    }
    if (app.commandLine?.hasSwitch?.('remote-debugging-port')) {
      // Pass the path without reading it so LS discovers the opt-in debug port lazily.
      env['AGY_BROWSER_ACTIVE_PORT_FILE'] = getActivePortFilePath();
    } else {
      delete env['AGY_BROWSER_ACTIVE_PORT_FILE'];
      delete env['AGY_BROWSER_WS_URL'];
    }
    setupNodeWrapper(env);
    setupNodeModules(env, [
      {
        name: 'chrome-devtools-mcp',
        envVar: 'CHROME_DEVTOOLS_MCP_JS',
        relativePath: ['build', 'src', 'bin', 'chrome-devtools-mcp.js'],
      },
    ]);
    // Disable implicit cd4a.config.json discovery/watch, usage telemetry, and
    // detached npm update checks in Hub-spawned chrome-devtools-mcp processes.
    env['CHROME_DEVTOOLS_MCP_NO_CONFIG_DISCOVERY'] = '1';
    env['CHROME_DEVTOOLS_MCP_NO_USAGE_STATISTICS'] = '1';
    env['CHROME_DEVTOOLS_MCP_NO_UPDATE_CHECKS'] = '1';
    console.log(
      `Spawning: ${spawnCmd} ${redactSensitiveArgsForLog(spawnArgs).join(' ')}`,
    );
    _lsProcess = spawn(spawnCmd, spawnArgs, {
      stdio: ['pipe', 'pipe', 'pipe'],
      env,
    });
    _lsStdinIsLiveness = !!wsl;
    _lsProcess.stdin?.on?.('error', () => {
      // Ignore EPIPE if the child exits before consuming stdin.
    });
    if (hasHostBridgeToken && hostBridgeToken) {
      if (wsl) {
        // `--exit_on_stdin_close` is true: `readHostTokensFromStdin` returns
        // immediately after line 1, and stdin must stay open for liveness.
        _lsProcess.stdin?.write?.(`${hostBridgeToken}\n`);
      } else if (headless) {
        // `--exit_on_stdin_close` is false, and stdin stays open for headless
        // OAuth input: send line 1 + empty line 2 so LS startup does not block.
        _lsProcess.stdin?.write?.(`${hostBridgeToken}\n\n`);
      } else {
        // Desktop local mode: write hostBridgeToken + empty line 2 and close stdin.
        _lsProcess.stdin?.end?.(`${hostBridgeToken}\n\n`);
      }
    } else if (!headless && !wsl) {
      // Close stdin immediately — the LS may block waiting for metadata on stdin.
      // In WSL mode stdin must stay open: it is the LS's liveness signal.
      _lsProcess.stdin?.end?.();
    }
    const combined = new PassThrough();
    _lsProcess.stdout!.pipe(combined, { end: false });
    _lsProcess.stderr!.pipe(combined, { end: false });
    // Buffer stderr for crash log extraction (ring buffer)
    const stderrChunks: string[] = [];
    let stderrLength = 0;
    _lsProcess.stderr!.on('data', (data: Buffer | string) => {
      const str = data.toString();
      stderrChunks.push(str);
      stderrLength += str.length;
      while (stderrChunks.length > 0 && stderrLength > MAX_STDERR_BUFFER) {
        stderrLength -= stderrChunks.shift()!.length;
      }
    });
    let resolved = false;
    let logStreamEnded = false;
    const timer = setTimeout(() => {
      if (!resolved) {
        resolved = true;
        reject(
          new Error(
            `Timeout: language server did not report its port within ${LS_STARTUP_TIMEOUT_MS / 1000}s`,
          ),
        );
      }
    }, LS_STARTUP_TIMEOUT_MS);
    const rl = readline.createInterface({ input: combined, crlfDelay: Infinity });
    rl.on('close', () => {
      if (!logStreamEnded) {
        logStreamEnded = true;
        logStream.end();
      }
    });
    rl.on('line', (line: string) => {
      if (!logStreamEnded) {
        logStream.write(line + '\n');
      }
      if (!resolved) {
        const httpMatch = HTTP_PORT_PATTERN.exec(line);
        if (httpMatch) {
          resolved = true;
          clearTimeout(timer);
          const actualPort = parseInt(httpMatch[1], 10);
          setActiveLanguageServerAuth({ port: actualPort, csrfToken: csrf });
          resolve({
            port: actualPort,
            process: _lsProcess!,
            exitPromise,
          });
        }
      }
      const authMatch = AUTH_URL_PATTERN.exec(line);
      if (authMatch) {
        console.log('\n' + '='.repeat(60));
        console.log('  Please visit the following URL to authorize.');
        console.log('  After authorizing, paste the authorization code below.');
        console.log(`  ${authMatch[0]}`);
        console.log('='.repeat(60) + '\n');
      }
      const openUrl = extractOpenUrl(line);
      if (openUrl) {
        console.log(`Opening URL requested by the language server: ${openUrl}`);
        void shell.openExternal(openUrl);
      }
    });
    // Exit promise — resolves whenever the process exits (whether during
    // startup or after). Includes crash stack trace extraction.
    const proc = _lsProcess;
    const exitPromise: Promise<LanguageServerExitInfo> = new Promise(
      (exitResolve) => {
        proc.on('exit', (code, signal) => {
          if (_lsProcess === proc) {
            clearLsProcess();
          }
          if (!logStreamEnded) {
            logStreamEnded = true;
            logStream.end();
          }
          const fullStderr = stderrChunks.join('');
          const crashStackTrace = extractCrashStackTrace(fullStderr);
          // If we haven't resolved the startup promise yet, reject it.
          if (!resolved) {
            resolved = true;
            clearTimeout(timer);
            reject(
              new Error(
                `Language server exited unexpectedly (code=${code}, signal=${signal})`,
              ),
            );
          }
          exitResolve({ code, signal, crashStackTrace });
        });
      },
    );
  });
}

/** Sets whether the termination was intentional (suppresses crash reports). */
export function setIntentionalTermination(value: boolean): void {
  _intentionalTermination = value;
}

/**
 * Start the language server AND set up the restart monitoring loop.
 * Resolves with the handle on first successful startup.
 */
export async function startAndMonitorLanguageServer(
  port: number,
  csrf: string,
  options: MonitorLanguageServerOptions = {},
): Promise<LanguageServerHandle> {
  setIntentionalTermination(false); // Reset
  const handle = await startLanguageServer(port, csrf, options);
  setActiveLanguageServerAuth({ port: handle.port, csrfToken: csrf });
  if (options.onPortChanged) {
    options.onPortChanged(handle.port);
  }
  monitorLsCrashInternal(handle, port, csrf, options);
  return handle;
}

function monitorLsCrashInternal(
  handle: LanguageServerHandle,
  port: number,
  csrf: string,
  options: MonitorLanguageServerOptions,
): void {
  void handle.exitPromise.then(async (exitInfo) => {
    clearLsProcess();
    setActiveLanguageServerAuth({ port: 0 });
    options.onExited?.();
    if (_intentionalTermination) {
      return;
    }
    const { code, signal, crashStackTrace } = exitInfo;
    const isSelfRestart = code === LS_RESTART_EXIT_CODE && !signal;
    if (isSelfRestart) {
      console.log(
        `Language server exited for restart (code ${LS_RESTART_EXIT_CODE}). Restarting…`,
      );
    } else {
      const summary = signal
        ? `killed by signal ${signal}`
        : `exited with code ${code}`;
      console.error(`\nLanguage server crashed: ${summary}`);
      if (crashStackTrace) {
        console.error('--- Crash Stack Trace ---');
        console.error(crashStackTrace);
        console.error('--- End Crash Stack trace ---');
      }
      const now = Date.now();
      if (now - _lastRestartTime > RESTART_WINDOW_MS) {
        _restartCount = 0;
      }
      _lastRestartTime = now;
      if (_restartCount >= MAX_RESTARTS) {
        const msg = `Language server crashed ${MAX_RESTARTS} times in a row. Giving up.`;
        console.error(msg);
        setActiveLanguageServerAuth({ port: 0, csrfToken: '' });
        return;
      }
      _restartCount++;
      console.log(
        `Attempting restart ${_restartCount}/${MAX_RESTARTS} in ${RESTART_COOLDOWN_MS / 1000}s...`,
      );
      await sleep(RESTART_COOLDOWN_MS);
    }
    if (_intentionalTermination) {
      return;
    }
    try {
      // Pass the same options and main-process CSRF token through so main-process
      // RPC clients (ActuatorService, MendelFlagSync) stay authenticated across
      // restarts while each window re-mints a fresh #t= token on the new port.
      const newHandle = await startLanguageServer(port, csrf, options);
      setActiveLanguageServerAuth({ port: newHandle.port, csrfToken: csrf });
      if (options.onPortChanged) {
        options.onPortChanged(newHandle.port);
      }
      // Recurse
      monitorLsCrashInternal(newHandle, port, csrf, options);
    } catch (err: unknown) {
      if (!_intentionalTermination) {
        const msg = err instanceof Error ? err.message : String(err);
        console.error(`Failed to restart language server: ${msg}`);
      }
      setActiveLanguageServerAuth({ port: 0, csrfToken: '' });
    }
  });
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function killLanguageServer(): Promise<void> {
  setIntentionalTermination(true);
  if (_killLsPromise) {
    return _killLsPromise;
  }
  _killLsPromise = (async () => {
    const proc = getLsProcess();
    if (!proc) {
      return;
    }
    if (
      (proc.exitCode ?? null) !== null ||
      (proc.signalCode ?? null) !== null
    ) {
      clearLsProcess();
      return;
    }
    const pid = proc.pid;
    console.log('Shutting down language server…');
    const exitPromise = new Promise<void>((resolve) => {
      proc.once('exit', () => {
        resolve();
      });
    });
    if (_lsStdinIsLiveness && proc.stdin && !proc.stdin.destroyed) {
      // WSL: a Windows SIGTERM only reaches the wsl.exe relay, not the LS in
      // the distro. Closing stdin triggers the LS's --exit_on_stdin_close
      // graceful shutdown instead.
      proc.stdin.end();
    } else if (process.platform === 'win32' && pid !== undefined) {
      // Kill the full Windows process tree (agy-node.cmd -> Antigravity.exe,
      // MCP servers, sidecars, tsserver) while parent-child links are intact.
      await promisify(execFile)('taskkill', ['/pid', String(pid), '/T', '/F'], {
        timeout: 5000,
        windowsHide: true,
      }).catch(() => {
        proc.kill('SIGTERM');
      });
    } else {
      proc.kill('SIGTERM');
    }
    const result = await Promise.race([
      exitPromise.then(() => 'exited' as const),
      sleep(5000).then(() => 'timeout' as const),
    ]);
    if (result === 'timeout' && pid !== undefined) {
      console.warn(
        `Language server (PID ${pid}) did not exit gracefully within 5s. Sending SIGKILL.`,
      );
      try {
        process.kill(pid, 'SIGKILL');
      } catch {
        // Process already dead or exited
      }
    }
    clearLsProcess();
  })().finally(() => {
    clearLsProcess();
    setActiveLanguageServerAuth({ port: 0, csrfToken: '' });
    _killLsPromise = null;
  });
  return _killLsPromise;
}
