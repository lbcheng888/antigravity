/**
 * @fileoverview The Electron side of the menu bar status item for computer
 * use (P0-2; the logic is desktopTrayController.ts): the Hub's existing tray
 * gets the count and the computer-use section, a native notification when an
 * agent starts waiting on the user while no Hub window is focused, and an
 * optional global Stop all shortcut.
 *
 * Always enabled when computer use is active. Stop and Stop all go
 * through the same host paths as the Agents pane (DesktopHost.stopAll /
 * stopAgent, the global USER_STOP path), so they don't depend on the
 * renderer.
 */

import {
  app,
  globalShortcut,
  Notification,
  powerMonitor,
  type BrowserWindow,
  type MenuItemConstructorOptions,
} from 'electron';
import { getLsPort } from '../languageServer';
import { setTrayComputerSection, setTrayTitle } from '../tray';
import {
  getFocusedHubWindow,
  getLastFocusedLocalHubWindow,
  getLocalHubWindows,
  showOrCreateWindow,
} from '../utils';
import { DesktopTrayController } from './desktopTrayController';

export interface ComputerTrayMenuItem {
  id?: string;
  label?: string;
  type?: 'normal' | 'separator' | 'submenu' | 'checkbox' | 'radio';
  enabled?: boolean;
  click?: () => void;
  submenu?: ComputerTrayMenuItem[];
}

export interface ComputerTrayHost {
  stopAll(reason: string, source: string): void | Promise<unknown>;
  stopAgent(actorId: string): void | Promise<unknown>;
  focusHub?: (nativeWindowId?: number) => boolean | Promise<boolean> | void;
  shouldFocusOnAttention?: () => boolean | Promise<boolean>;
  isScreenLocked?: () => boolean;
}

export interface ComputerTrayOptions {
  host: () => ComputerTrayHost | undefined;
  log: (message: string) => void;
  mainOwnsConfirmations?: boolean;
  focusOnAttention?: boolean;
  stopAllShortcut?: string;
  raiseWindow?: (
    win: BrowserWindow,
    host: ComputerTrayHost | undefined,
  ) => void | Promise<unknown>;
}

export interface ComputerTrayHandle {
  controller: DesktopTrayController;
  dispose: () => void;
}

function toElectron(
  items: readonly ComputerTrayMenuItem[],
): MenuItemConstructorOptions[] {
  return items.map((i) => ({
    ...(i.id ? { id: i.id } : {}),
    ...(i.label !== undefined ? { label: i.label } : {}),
    ...(i.type ? { type: i.type } : {}),
    ...(i.enabled !== undefined ? { enabled: i.enabled } : {}),
    ...(i.click ? { click: i.click } : {}),
    ...(i.submenu ? { submenu: toElectron(i.submenu) } : {}),
  }));
}

function nativeWindowIdOf(win: BrowserWindow): number | undefined {
  try {
    const buf = win.getNativeWindowHandle?.();
    if (!buf || (buf.length !== 4 && buf.length !== 8)) {
      return undefined;
    }
    const lo = buf.readUInt32LE(0);
    if (buf.length === 8) {
      const hi = buf.readUInt32LE(4);
      // Accept both zero-extended and sign-extended 32-bit Win64 HWNDs;
      // reject invalid sign extensions and values wider than 32 bits.
      if (hi !== 0 && !(hi === 0xffffffff && lo >= 0x80000000)) {
        return undefined;
      }
    }
    return lo > 0 ? lo : undefined;
  } catch {
    return undefined;
  }
}

/** Raises a shown Hub window on Windows via a brief topmost bump and helper lift. */
export function windowsRaiseHubWindow(
  win: BrowserWindow,
  host?: ComputerTrayHost,
): Promise<boolean> | void {
  win.moveTop?.();
  const wasTop = win.isAlwaysOnTop?.() === true;
  if (!wasTop) {
    win.setAlwaysOnTop?.(true);
  }
  try {
    win.focus();
  } finally {
    if (!wasTop) {
      try {
        if (!win.isDestroyed()) {
          win.setAlwaysOnTop?.(false);
        }
      } catch {
        // Best-effort cleanup if the window closed during focus.
      }
    }
  }
  if (getFocusedHubWindow() === win) {
    return;
  }
  try {
    const lift = host?.focusHub?.(nativeWindowIdOf(win));
    if (lift !== undefined) {
      return Promise.resolve(lift).then(
        (res) => res !== false,
        () => false,
      );
    }
  } catch {
    // Best-effort helper lift; never interrupts tray or notification flow.
  }
}

/** Brings the last-focused local Hub window forward, creating one if closed (navigation only). */
function focusHub(
  host: ComputerTrayHost | undefined,
  raiseWindow: (
    win: BrowserWindow,
    host: ComputerTrayHost | undefined,
  ) => void | Promise<unknown>,
): void {
  const win = getLastFocusedLocalHubWindow() ?? getLocalHubWindows()[0];
  if (!win || win.isDestroyed()) {
    const port = getLsPort();
    if (port > 0) {
      showOrCreateWindow(port);
    }
    app?.focus?.({ steal: true });
    return;
  }
  if (win.isMinimized()) {
    win.restore();
  }
  win.show();
  void raiseWindow(win, host);
  app?.focus?.({ steal: true });
}

/**
 * Starts the status item. `host()` is read at click time (the host is
 * created after the state hook that feeds the controller).
 */
export function startComputerTray(o: ComputerTrayOptions): ComputerTrayHandle {
  let disposed = false;
  const raiseWindow = o.raiseWindow ?? ((win: BrowserWindow) => win.focus());
  const tryFocusHub = (h: ComputerTrayHost | undefined): void => {
    try {
      focusHub(h, raiseWindow);
    } catch (err) {
      o.log(`[ComputerTray] focusHub failed: ${String(err)}`);
    }
  };
  const logGateErr = (err: unknown): void =>
    o.log(`[ComputerTray] shouldFocusOnAttention failed: ${String(err)}`);
  const controller = new DesktopTrayController({
    setTitle: (t: string) => setTrayTitle(t),
    setSection: (items: ComputerTrayMenuItem[] | null | undefined) =>
      setTrayComputerSection(items ? toElectron(items) : []),
    stopAll: () => o.host()?.stopAll('menu bar Stop all', 'tray'),
    stopAgent: (id: string) => o.host()?.stopAgent(id),
    mainOwnsConfirmations: o.mainOwnsConfirmations,
    // Navigation only: never approves (security review P0-2 item 14).
    review: () => focusHub(o.host(), raiseWindow),
    notifyAttention: (row: {
      actorId: string;
      status: string;
      label: string;
      appName?: string;
    }) => {
      if (getFocusedHubWindow()) {
        return;
      }
      const h = o.host();
      // Navigation only: never approves (security review P0-2 item 14).
      if (
        o.focusOnAttention &&
        h?.shouldFocusOnAttention &&
        !h.isScreenLocked?.()
      ) {
        try {
          const decision = h.shouldFocusOnAttention();
          if (decision === true) {
            tryFocusHub(h);
          } else if (decision) {
            void Promise.resolve(decision)
              .then((should) => {
                if (
                  should &&
                  !disposed &&
                  o.host() === h &&
                  !getFocusedHubWindow() &&
                  !h.isScreenLocked?.() &&
                  (row.status === 'needs_confirmation' ||
                    row.status === 'needs_permission') &&
                  controller.hasAttention(row.actorId, row.status)
                ) {
                  tryFocusHub(h);
                }
              })
              .catch(logGateErr);
          }
        } catch (err) {
          logGateErr(err);
        }
      }
      if (!Notification.isSupported()) {
        return;
      }
      const n = new Notification({
        title:
          row.status === 'needs_confirmation'
            ? 'An agent needs your confirmation'
            : 'An agent needs your permission',
        body: row.appName ? `${row.label} — ${row.appName}` : row.label,
      });
      n.on('click', () => focusHub(o.host(), raiseWindow));
      n.show();
    },
    log: o.log,
  });
  // A hidden app's timers can run late while the screen is locked or the
  // Mac sleeps: re-check the hide hysteresis when the user is back.
  const tick = (): void => controller.tick();
  const power = powerMonitor;
  power?.on?.('unlock-screen', tick);
  power?.on?.('resume', tick);
  let shortcut: string | undefined;
  if (o.stopAllShortcut) {
    try {
      if (
        globalShortcut.register(o.stopAllShortcut, () => {
          void o.host()?.stopAll('global shortcut Stop all', 'shortcut');
        })
      ) {
        shortcut = o.stopAllShortcut;
      } else {
        o.log(
          '[ComputerTray] the Stop all shortcut is taken by another app; not registered',
        );
      }
    } catch (err) {
      o.log(`[ComputerTray] invalid Stop all shortcut: ${String(err)}`);
    }
  }
  return {
    controller,
    dispose: () => {
      disposed = true;
      controller.dispose();
      power?.removeListener?.('unlock-screen', tick);
      power?.removeListener?.('resume', tick);
      if (shortcut) {
        globalShortcut.unregister(shortcut);
        shortcut = undefined;
      }
    },
  };
}
