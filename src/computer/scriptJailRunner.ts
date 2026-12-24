/**
 * Thin Electron main-process factory binding {@link ScriptJailRunner} to
 * `src/scriptJail.ts`'s internal main-process entrypoints.
 *
 * Intentionally does NOT import `src/main.ts` and does NOT warm the script-jail
 * pool at startup, so idle hosts pay zero process cost and standalone Electron
 * test harnesses can import `dist/computer/scriptJailRunner.js` directly.
 */

import {
  abortScriptInJailMain,
  isScriptJailAvailable,
  runScriptInJailMain,
  warmScriptJailMain,
} from '../scriptJail';
import { INTENT_CONTRACT_VERSION } from '../computerActuator/intentFacade';
import {
  ScriptJailRunner,
  type ScriptJailHost,
  type ScriptJailRunnerOptions,
} from '../computerActuator/scriptJailRunner';

export interface CreateScriptJailRunnerOptions {
  host?: ScriptJailHost;
  facades?: ScriptJailRunnerOptions['facades'];
  sandboxProbe?: () => boolean;
  onSandboxFailed?: () => void;
  log?: (message: string) => void;
}

export interface ScriptRunnerLike {
  readonly contractVersion: number;
  supportsMode(mode: string): boolean;
  available(): boolean;
  probe(timeoutMs?: number): ReturnType<ScriptJailRunner['probe']>;
  run(
    source: string,
    opts: Parameters<ScriptJailRunner['run']>[1],
  ): ReturnType<ScriptJailRunner['run']>;
}

/** Default {@link ScriptJailHost} backed by `src/scriptJail.ts` main-process APIs. */
export function createElectronScriptJailHost(): ScriptJailHost {
  return {
    isAvailable: () => isScriptJailAvailable(),
    run: (req) => runScriptInJailMain(req),
    abort: (jailId) => abortScriptInJailMain(jailId),
    warm: () => warmScriptJailMain(),
  };
}

/**
 * Creates a reusable, concurrency-safe {@link ScriptRunnerLike} backed by
 * `scriptJail`. Each `run()` instantiates a fresh {@link ScriptJailRunner} so
 * concurrent runs share `scriptJail`'s global FIFO queue while sharing one
 * fail-closed `sandboxFailed` latch.
 */
export function createScriptJailRunner(
  options: CreateScriptJailRunnerOptions = {},
): ScriptRunnerLike {
  const host = options.host ?? createElectronScriptJailHost();
  let sandboxFailed = false;
  const structuredLog = options.log
    ? (event: string, fields: Record<string, unknown>): void => {
        options.log!(
          `[ComputerUse] ${event} ${Object.entries(fields)
            .map(([k, v]) => `${k}=${String(v)}`)
            .join(' ')}`,
        );
      }
    : undefined;
  const makeRunner = (): ScriptJailRunner =>
    new ScriptJailRunner({
      host,
      facades: options.facades,
      sandboxProbe: () =>
        !sandboxFailed &&
        (options.sandboxProbe ? options.sandboxProbe() : true),
      onSandboxFailed: () => {
        if (sandboxFailed) {
          return;
        }
        sandboxFailed = true;
        try {
          options.onSandboxFailed?.();
        } catch {
          // Never let a listener break run settlement.
        }
      },
      log: structuredLog,
    });
  return {
    contractVersion: INTENT_CONTRACT_VERSION,
    supportsMode: (mode: string) =>
      mode === 'bg' || (mode === 'fg' && options.facades?.fg !== undefined),
    available: () => {
      if (sandboxFailed) {
        return false;
      }
      try {
        return (
          host.isAvailable() &&
          (options.sandboxProbe ? options.sandboxProbe() : true)
        );
      } catch {
        return false;
      }
    },
    probe: (timeoutMs) => makeRunner().probe(timeoutMs),
    run: (source, o) => makeRunner().run(source, o),
  };
}
