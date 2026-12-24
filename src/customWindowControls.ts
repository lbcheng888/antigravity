// On Windows and Linux, Hub windows draw their own minimize / maximize / close
// buttons in the page instead of using Electron's native caption-button
// overlay. macOS keeps its traffic lights.
import type { BrowserWindow, WebContents } from 'electron';

/**
 * Passed to the Hub renderer in `additionalArguments` so the preload can tell
 * the page it must draw the buttons. The preload repeats this constant: a
 * sandboxed preload can't import this module.
 */
export const CUSTOM_WINDOW_CONTROLS_ARG = '--agy-custom-window-controls=1';

/** Sent to a Hub window's page with `isMaximized` whenever that changes. */
export const MAXIMIZED_CHANGED_CHANNEL = 'window:maximized-changed';

export type WindowControlAction = 'minimize' | 'maximize' | 'close';

export const WINDOW_CONTROL_ACTIONS: readonly WindowControlAction[] = [
  'minimize',
  'maximize',
  'close',
];

/** The toolkit's WindowControls glyphs (13px, Windows 11 style). */
const WINDOW_CONTROL_GLYPHS: Record<WindowControlAction, string> = {
  minimize: '<path d="M1.5 6.5h10"/>',
  maximize: '<rect x="1.5" y="1.5" width="10" height="10" rx="1.6"/>',
  close: '<path d="M2 2l9 9M11 2l-9 9"/>',
};

const WINDOW_CONTROL_LABELS: Record<WindowControlAction, string> = {
  minimize: 'Minimize',
  maximize: 'Maximize',
  close: 'Close',
};

const HTML_ATTR_ESCAPES: Record<string, string> = {
  '&': '&amp;',
  '"': '&quot;',
  '<': '&lt;',
  '>': '&gt;',
};

function escapeHtmlAttr(value: string): string {
  return value.replace(/[&"<>]/g, (c) => HTML_ATTR_ESCAPES[c] ?? c);
}

export interface WindowControlsHtmlResult {
  style: string;
  markup: string;
}

/**
 * Returns shared top-right minimize / maximize / close button CSS and markup
 * for script-less `data:text/html` screens rendered inside frameless
 * Windows/Linux Hub windows (`loadingOverlay.ts`, `remote/disconnectedPage.ts`).
 */
export function windowControlsHtml(
  foregroundColor: string,
  hrefFor: (action: WindowControlAction) => string,
): WindowControlsHtmlResult {
  const style = `
  .window-controls {
    position: fixed;
    top: 11px;
    right: 8px;
    z-index: 1;
    display: flex;
    gap: 2px;
  }
  .window-controls a {
    width: 28px;
    height: 28px;
    display: flex;
    align-items: center;
    justify-content: center;
    border-radius: 8px;
    color: ${foregroundColor};
    opacity: 0.8;
    cursor: default;
    -webkit-app-region: no-drag;
    /* A little pointer movement mustn't start a link drag instead of a click. */
    -webkit-user-drag: none;
  }
  .window-controls a:hover {
    opacity: 1;
    background: color-mix(in srgb, ${foregroundColor} 10%, transparent);
  }
  .window-controls a.close:hover {
    opacity: 1;
    background: #e81123;
    color: #ffffff;
  }`;

  const buttons = WINDOW_CONTROL_ACTIONS.map(
    (action) =>
      `<a class="${action}" href="${escapeHtmlAttr(hrefFor(action))}"` +
      ` title="${WINDOW_CONTROL_LABELS[action]}" aria-label="${WINDOW_CONTROL_LABELS[action]}">` +
      '<svg aria-hidden="true" width="13" height="13" viewBox="0 0 13 13"' +
      ' fill="none" stroke="currentColor" stroke-width="1.2"' +
      ` stroke-linecap="round" stroke-linejoin="round">${WINDOW_CONTROL_GLYPHS[action]}</svg>` +
      '</a>',
  ).join('');

  return { style, markup: `<div class="window-controls">${buttons}</div>` };
}

/**
 * Tells `getContents()` (the window's Hub page) whether `win` is maximized
 * each time it maximizes, restores, or enters or leaves full screen, so a
 * page-drawn maximize button shows the right icon. Harmless when the page
 * draws no buttons: nothing listens.
 */
export function forwardMaximizedState(
  win: BrowserWindow,
  getContents: () => WebContents | null | undefined,
): void {
  const send = (): void => {
    if (win.isDestroyed?.()) {
      return;
    }
    const contents = getContents();
    if (!contents || contents.isDestroyed?.()) {
      return;
    }
    contents.send(MAXIMIZED_CHANGED_CHANNEL, win.isMaximized() === true);
  };
  win.on('maximize', send);
  win.on('unmaximize', send);
  win.on('enter-full-screen', send);
  win.on('leave-full-screen', send);
}
