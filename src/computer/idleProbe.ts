export interface IdleProbeGrants {
  accessibility: boolean;
  screen_recording: boolean;
}

export interface IdleProbeResult {
  grants: IdleProbeGrants;
  [key: string]: unknown;
}

export interface IdleHelperProbeDeps<T extends IdleProbeResult = IdleProbeResult> {
  probeOnce: () => T | Promise<T>;
  hubGrants: () => Partial<IdleProbeGrants>;
  fallback: () => T;
  warn?: (message: string, err: unknown) => void;
}

export class IdleHelperProbe<T extends IdleProbeResult = IdleProbeResult> {
  private readonly deps: IdleHelperProbeDeps<T>;
  private inFlight: Promise<T> | undefined;
  private failing = false;

  constructor(deps: IdleHelperProbeDeps<T>) {
    this.deps = deps;
  }

  /** The surface info; see the fileoverview. */
  probe(): Promise<T> {
    if (this.inFlight) {
      return this.inFlight;
    }
    // A synchronous throw (e.g. no helper path) is a failed probe too.
    const p = Promise.resolve()
      .then(() => this.deps.probeOnce())
      .then((r) => {
        this.failing = false;
        return { ...r, grants: this.hubGrants() };
      })
      .catch((err: unknown) => {
        if (!this.failing) {
          this.failing = true;
          (this.deps.warn ?? console.warn)(
            '[ComputerUse] helper probe failed; reporting the Hub grants:',
            err,
          );
        }
        return this.deps.fallback();
      })
      .finally(() => {
        this.inFlight = undefined;
      });
    this.inFlight = p;
    return p;
  }

  /** The Hub's grants; an unreadable one reads as not granted. */
  private hubGrants(): IdleProbeGrants {
    try {
      const g = this.deps.hubGrants();
      return {
        accessibility: g.accessibility === true,
        screen_recording: g.screen_recording === true,
      };
    } catch (_e) {
      return { accessibility: false, screen_recording: false };
    }
  }
}
