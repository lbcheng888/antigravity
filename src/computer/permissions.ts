/**
 * @fileoverview The macOS permissions computer use needs (Accessibility and
 * Screen Recording), for the Hub UI's permission onboarding card: a passive
 * read of the grants (no helper is started), whether Screen Recording only
 * takes effect after a relaunch, and the System Settings pane for each
 * permission. The renderer names a pane; it never passes a URL.
 */

export type PermissionPane = 'accessibility' | 'screenRecording';

export interface PermissionGrants {
  accessibility: boolean;
  screenRecording: boolean;
}

export interface TrackedPermissions extends PermissionGrants {
  screenRecordingNeedsRelaunch: boolean;
}

/**
 * The name System Settings › Privacy & Security gives the Accessibility
 * pane: macOS 27 renamed it "Device Control and Data Access" (the TCC
 * service and the pane URL stay the same). `macOSMajor` 0 (unknown, not
 * macOS) reads as before 27.
 */
export function accessibilityPaneName(macOSMajor: number): string {
  return macOSMajor >= 27 ? 'Device Control and Data Access' : 'Accessibility';
}

/** The running macOS major version (Electron), 0 when unknown. */
export function currentMacOSMajor(): number {
  const v =
    process.platform === 'darwin' &&
    typeof process.getSystemVersion === 'function'
      ? process.getSystemVersion()
      : '';
  return Number.parseInt(v.split('.')[0] ?? '', 10) || 0;
}

/**
 * System Settings > Privacy & Security, by pane (the only URLs opened). The
 * Accessibility URL is unchanged on macOS 27, where the pane is named
 * "Device Control and Data Access" (Janus opens the same URL there).
 */
const PANE_URLS: Readonly<Record<PermissionPane, string>> = Object.freeze({
  accessibility:
    'x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility',
  screenRecording:
    'x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture',
});

/**
 * The settings URL of `pane`. Throws on anything but the two pane names (no
 * URL from the renderer is ever opened).
 */
export function permissionPaneUrl(pane: unknown): string {
  if (pane !== 'accessibility' && pane !== 'screenRecording') {
    throw new Error('computer permissions: unknown settings pane');
  }
  return PANE_URLS[pane];
}

/**
 * Tracks the grants over this process's lifetime. Call {@link sample} at
 * startup so a Screen Recording grant given before the first card counts as
 * needing a relaunch.
 */
export class PermissionTracker {
  private readonly read: () => Partial<PermissionGrants>;
  private sawScreenRecordingMissing = false;

  constructor(read: () => Partial<PermissionGrants>) {
    this.read = read;
  }

  /** Reads the grants and remembers a missing Screen Recording grant. */
  sample(): TrackedPermissions {
    return this.track(readGrantsSafely(this.read));
  }

  /** {@link sample} for grants read elsewhere. */
  track(g: Partial<PermissionGrants>): TrackedPermissions {
    const accessibility = g.accessibility === true;
    const screenRecording = g.screenRecording === true;
    if (!screenRecording) {
      this.sawScreenRecordingMissing = true;
    }
    return {
      accessibility,
      screenRecording,
      screenRecordingNeedsRelaunch:
        screenRecording && this.sawScreenRecordingMissing,
    };
  }
}

/** `read()`, with an unreadable grant as missing. */
export function readGrantsSafely(
  read: () => Partial<PermissionGrants>,
): PermissionGrants {
  try {
    const g = read();
    return {
      accessibility: g.accessibility === true,
      screenRecording: g.screenRecording === true,
    };
  } catch (_e) {
    return { accessibility: false, screenRecording: false };
  }
}
