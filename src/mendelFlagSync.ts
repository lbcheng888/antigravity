import * as http from 'node:http';
import {
  CHROME_COOKIE_IMPORT_FLAG,
  CUA_MACOS_FLAG,
  CUA_WINDOWS_FLAG,
  CUSTOM_FLAG_OVERRIDES_STORAGE_KEY,
  RC_BROWSER_STREAM_FLAG,
  WCV_THREE_LAYER_STACK_FLAG,
} from './constants';

/** Wall-clock deadline in milliseconds for a single GetMendelFlags loopback RPC. */
export const MENDEL_POLL_TIMEOUT_MS = 15000;
/** Interval in milliseconds between background GetMendelFlags loopback polls. */
export const MENDEL_POLL_INTERVAL_MS = 60000;
/**
 * Delay in milliseconds before one follow-up poll when an explicit `refresh()`
 * observes an empty snapshot. Set deliberately just above the Language
 * Server's on-demand Mendel retry cooldown (`onDemandRetryCooldown`, 3s, in
 * google3 `third_party/jetski/experiments/mendel_state_cache.go`); the two
 * values must change together.
 */
export const MENDEL_EMPTY_RETRY_DELAY_MS = 3500;

const GET_MENDEL_FLAGS_PATH =
  '/exa.language_server_pb.LanguageServerService/GetMendelFlags';
const REQUEST_BODY = '{}';
const MAX_RESPONSE_BYTES = 1024 * 1024;

export interface MendelStorageManager {
  getItems(): Promise<Record<string, unknown>>;
  updateItems(updates: Record<string, string>): Promise<void>;
}

export interface MendelFlagSyncOptions {
  port: number;
  csrfToken: string;
  storageManager: MendelStorageManager;
  requestImpl?: typeof http.request;
}

export interface MendelFlagSyncHandle {
  refresh(): Promise<void>;
  onPortChanged(newPort: number): void;
  isChromeCookieImportEnabled(): boolean;
  hasSyncedSnapshot(): boolean;
  dispose(): void;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

/**
 * Evaluates `flagKey` against a decoded `GetMendelFlags` JSON response payload.
 * Returns `undefined` when `experimentConfig.experiments` is absent or empty so
 * callers preserve prior persisted state until a non-empty snapshot arrives.
 */
export function parseMendelBoolFlag(
  body: unknown,
  flagKey: string,
): boolean | undefined {
  const config = isRecord(body) ? body.experimentConfig : undefined;
  const experiments = isRecord(config) ? config.experiments : undefined;
  if (!Array.isArray(experiments) || experiments.length === 0) {
    return undefined;
  }
  return experiments.some(
    (entry) =>
      isRecord(entry) &&
      entry.keyString === flagKey &&
      (entry.disabled === undefined || entry.disabled === false),
  );
}

/**
 * Evaluates whether the Remote Control built-in browser stream actuator is
 * enabled (default off), giving boolean `customFlagOverrides` precedence over
 * unpackaged `AGY_ENABLE_RC_BROWSER_STREAM=1` and synced Mendel storage.
 */
export function evaluateRemoteControlBrowserStreamEnabled(
  items: Record<string, unknown> | undefined,
  env: NodeJS.ProcessEnv = process.env,
  packaged: boolean = true,
): boolean {
  const rawOverrides = items?.[CUSTOM_FLAG_OVERRIDES_STORAGE_KEY];
  if (typeof rawOverrides === 'string') {
    try {
      const parsed: unknown = JSON.parse(rawOverrides);
      if (isRecord(parsed) && !Array.isArray(parsed)) {
        const override = parsed[RC_BROWSER_STREAM_FLAG];
        if (typeof override === 'boolean') {
          return override;
        }
      }
    } catch {
      // Ignore malformed customFlagOverrides JSON and fall through.
    }
  }
  if (!packaged && env.AGY_ENABLE_RC_BROWSER_STREAM === '1') {
    return true;
  }
  const saved = items?.[RC_BROWSER_STREAM_FLAG];
  return saved === true || saved === 'true';
}

function fetchMendelFlags(
  port: number,
  csrfToken: string,
  requestImpl: typeof http.request,
  setAbort: (abort: (() => void) | undefined) => void,
): Promise<unknown> {
  return new Promise<unknown>((resolve) => {
    let settled = false;
    let hasResponse = false;
    let req: http.ClientRequest | undefined;
    let activeRes: http.IncomingMessage | undefined;
    const destroyStreams = (): void => {
      for (const stream of [activeRes, req]) {
        try {
          stream?.destroy();
        } catch {
          // Ignore teardown errors on already-closed streams.
        }
      }
    };
    const timer = setTimeout(() => {
      settle(undefined);
      destroyStreams();
    }, MENDEL_POLL_TIMEOUT_MS);
    timer.unref?.();
    function settle(value: unknown): void {
      if (settled) {
        return;
      }
      settled = true;
      clearTimeout(timer);
      setAbort(undefined);
      resolve(value);
    }
    setAbort(() => {
      settle(undefined);
      destroyStreams();
    });
    try {
      req = requestImpl(
        {
          hostname: '127.0.0.1',
          port,
          path: GET_MENDEL_FLAGS_PATH,
          method: 'POST',
          // Disable global keep-alive pooling across LS restarts and quit.
          agent: false,
          headers: {
            'content-type': 'application/json',
            'connect-protocol-version': '1',
            'x-codeium-csrf-token': csrfToken,
            'content-length': '2',
          },
        },
        (res) => {
          hasResponse = true;
          activeRes = res;
          res.on('error', () => settle(undefined));
          res.on('close', () => settle(undefined));
          if (res.statusCode !== 200) {
            res.resume();
            settle(undefined);
            return;
          }
          const chunks: Buffer[] = [];
          let totalBytes = 0;
          res.on('data', (chunk: Buffer | string) => {
            if (settled) {
              return;
            }
            const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
            totalBytes += buf.length;
            if (totalBytes > MAX_RESPONSE_BYTES) {
              settle(undefined);
              destroyStreams();
              return;
            }
            chunks.push(buf);
          });
          res.on('end', () => {
            if (settled || res.complete === false) {
              settle(undefined);
              return;
            }
            try {
              const raw = Buffer.concat(chunks, totalBytes).toString('utf8');
              settle(raw ? (JSON.parse(raw) as unknown) : undefined);
            } catch {
              settle(undefined);
            }
          });
        },
      );
      req.on('error', () => settle(undefined));
      req.on('close', () => {
        if (!hasResponse) {
          settle(undefined);
        }
      });
      if (settled) {
        destroyStreams();
        return;
      }
      req.end(REQUEST_BODY);
    } catch {
      settle(undefined);
      destroyStreams();
    }
  });
}

/**
 * Polls the local Language Server's `GetMendelFlags` endpoint on startup, port
 * transitions, explicit refreshes, and a background interval, persisting changes
 * to `WCV_THREE_LAYER_STACK_FLAG`, `RC_BROWSER_STREAM_FLAG`, `CUA_MACOS_FLAG`,
 * and `CUA_WINDOWS_FLAG` in `storageManager`. The default-off flags (RC, CUA) are written `'true'`
 * when on, and `'false'` only over an earlier value, so a user who never had
 * them on gets no new key.
 */
export function startMendelFlagSync(
  options: MendelFlagSyncOptions,
): MendelFlagSyncHandle {
  const { csrfToken, storageManager, requestImpl = http.request } = options;
  let activePort = 0;
  let epoch = 0;
  let disposed = false;
  let intervalHandle: ReturnType<typeof setInterval> | undefined;
  let retryTimer: ReturnType<typeof setTimeout> | undefined;
  let inFlight: Promise<void> | undefined;
  let trailingInFlight: Promise<void> | undefined;
  let abortInFlight: (() => void) | undefined;
  let chromeCookieImportEnabled = false;
  let syncedSnapshot = false;

  function clearRetryTimer(): void {
    clearTimeout(retryTimer);
    retryTimer = undefined;
  }

  function resetCycle(nextPort: number): void {
    epoch += 1;
    activePort = nextPort;
    chromeCookieImportEnabled = false;
    syncedSnapshot = false;
    clearInterval(intervalHandle);
    intervalHandle = undefined;
    clearRetryTimer();
    trailingInFlight = undefined;
    const abort = abortInFlight;
    abortInFlight = undefined;
    inFlight = undefined;
    abort?.();
  }

  async function runPoll(
    port: number,
    runEpoch: number,
    retryOnEmpty: boolean,
  ): Promise<void> {
    const body = await fetchMendelFlags(port, csrfToken, requestImpl, (abort) => {
      if (!disposed && runEpoch === epoch) {
        abortInFlight = abort;
      }
    });
    if (disposed || runEpoch !== epoch) {
      return;
    }
    const wcvEnabled = parseMendelBoolFlag(body, WCV_THREE_LAYER_STACK_FLAG);
    const rcEnabled = parseMendelBoolFlag(body, RC_BROWSER_STREAM_FLAG);
    // Same snapshot, so undefined exactly when wcv / rc are.
    const cuaEnabled = parseMendelBoolFlag(body, CUA_MACOS_FLAG);
    const cuaWindowsEnabled = parseMendelBoolFlag(body, CUA_WINDOWS_FLAG);
    const cookieImportEnabled = parseMendelBoolFlag(
      body,
      CHROME_COOKIE_IMPORT_FLAG,
    );
    if (
      wcvEnabled === undefined ||
      rcEnabled === undefined ||
      cuaEnabled === undefined ||
      cuaWindowsEnabled === undefined ||
      cookieImportEnabled === undefined
    ) {
      syncedSnapshot = false;
      if (retryOnEmpty && retryTimer === undefined && activePort > 0) {
        retryTimer = setTimeout(() => {
          retryTimer = undefined;
          void launchPoll(false);
        }, MENDEL_EMPTY_RETRY_DELAY_MS);
        retryTimer.unref?.();
      }
      return;
    }
    clearRetryTimer();
    chromeCookieImportEnabled = cookieImportEnabled;
    const nextWcvVal = wcvEnabled ? 'true' : 'false';
    const nextRcVal = rcEnabled ? 'true' : 'false';
    try {
      const currentItems = await storageManager.getItems();
      if (disposed || runEpoch !== epoch) {
        return;
      }
      const updates: Record<string, string> = {};
      if (currentItems[WCV_THREE_LAYER_STACK_FLAG] !== nextWcvVal) {
        updates[WCV_THREE_LAYER_STACK_FLAG] = nextWcvVal;
      }
      if (
        rcEnabled
          ? currentItems[RC_BROWSER_STREAM_FLAG] !== 'true'
          : currentItems[RC_BROWSER_STREAM_FLAG] !== undefined &&
            currentItems[RC_BROWSER_STREAM_FLAG] !== nextRcVal
      ) {
        updates[RC_BROWSER_STREAM_FLAG] = nextRcVal;
      }
      // Synced for live computer-use activation/teardown (storageManager.onDidChange
      // in src/main.ts) and cached for the next launch (src/computer/gate.ts).
      // Each OS's flag is cached under its own key; the gate reads only the
      // running OS's.
      for (const [flag, enabled] of [
        [CUA_MACOS_FLAG, cuaEnabled],
        [CUA_WINDOWS_FLAG, cuaWindowsEnabled],
      ] as const) {
        const saved = currentItems[flag];
        if (enabled ? saved !== 'true' : saved !== undefined && saved !== 'false') {
          updates[flag] = enabled ? 'true' : 'false';
        }
      }
      if (Object.keys(updates).length === 0) {
        syncedSnapshot = true;
        return;
      }
      await storageManager.updateItems(updates);
      if (!disposed && runEpoch === epoch) {
        syncedSnapshot = true;
      }
    } catch {
      // Contain StorageFullError and transient disk errors so background polls
      // never emit unhandled rejections or wedge inFlight.
    }
  }

  function launchPoll(retryOnEmpty: boolean): Promise<void> {
    if (disposed || activePort <= 0) {
      return Promise.resolve();
    }
    if (inFlight) {
      return inFlight;
    }
    if (retryOnEmpty) {
      clearRetryTimer();
    }
    const runEpoch = epoch;
    const port = activePort;
    const runPromise = runPoll(port, runEpoch, retryOnEmpty).finally(() => {
      if (inFlight === runPromise) {
        inFlight = undefined;
      }
    });
    inFlight = runPromise;
    return runPromise;
  }

  function refresh(): Promise<void> {
    if (disposed || activePort <= 0) {
      return Promise.resolve();
    }
    if (!inFlight) {
      return launchPoll(true);
    }
    if (!trailingInFlight) {
      const queuedEpoch = epoch;
      const trailing = inFlight.then(() => {
        if (trailingInFlight === trailing) {
          trailingInFlight = undefined;
        }
        if (!disposed && queuedEpoch === epoch && activePort > 0) {
          return launchPoll(true);
        }
        return undefined;
      });
      trailingInFlight = trailing;
    }
    return trailingInFlight;
  }

  function onPortChanged(newPort: number): void {
    if (disposed) {
      return;
    }
    resetCycle(newPort);
    if (newPort <= 0) {
      return;
    }
    void launchPoll(false);
    intervalHandle = setInterval(() => {
      void launchPoll(false);
    }, MENDEL_POLL_INTERVAL_MS);
    intervalHandle.unref?.();
  }

  function dispose(): void {
    if (disposed) {
      return;
    }
    disposed = true;
    resetCycle(0);
  }

  onPortChanged(options.port);
  const isChromeCookieImportEnabled = (): boolean =>
    !disposed && chromeCookieImportEnabled;
  const hasSyncedSnapshot = (): boolean => !disposed && syncedSnapshot;

  return {
    refresh,
    onPortChanged,
    isChromeCookieImportEnabled,
    hasSyncedSnapshot,
    dispose,
  };
}
