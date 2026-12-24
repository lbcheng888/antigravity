import type { BrowserWindow } from 'electron';

/**
 * Windows that are not Hub UI windows (e.g. the browser capture window).
 * utils.ts's getHubWindows() / getFocusedHubWindow() leave them out, so they
 * are never reloaded with the Hub URL, never picked as "the" window for window
 * commands, notifications or deep links, and don't count as an open Hub
 * window.
 */
const auxWindows = new WeakSet<BrowserWindow>();

/** Marks `win` as an aux (non-Hub UI) window. */
export function registerAuxWindow(win: BrowserWindow): void {
  auxWindows.add(win);
}

/** Whether `win` is an aux (non-Hub UI) window. */
export function isAuxWindow(win: BrowserWindow | null | undefined): boolean {
  return !!win && auxWindows.has(win);
}
