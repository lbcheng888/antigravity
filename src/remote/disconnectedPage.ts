/**
 * The local page an SSH window shows while disconnected (so it makes no
 * requests without a tunnel). A script-less data: URL whose buttons link to
 * `https://agy-ssh.invalid/<action>?page=<token>`: the navigation policy
 * catches them in will-navigate and honors only the shown page's token and
 * buttons, so a remote page can't press them. (Chromium blocks a data: page's
 * #fragment links.)
 */

import * as crypto from 'crypto';
import { windowControlsHtml } from '../customWindowControls';

export type DisconnectedPageState = 'connecting' | 'restarting' | 'disconnected';
export type DisconnectedPageAction =
  | 'reconnect'
  | 'stop'
  | 'close'
  | 'minimize'
  | 'maximize';

type BodyButtonAction = 'reconnect' | 'stop' | 'close';

export interface DisconnectedPage {
  state: DisconnectedPageState;
  label: string;
  detail?: string;
  dark?: boolean;
  canStop?: boolean;
  serverStopped?: boolean;
}

export interface DisconnectedPageContents {
  getURL(): string;
  isDestroyed?(): boolean;
}

export interface DisconnectedPageWindow {
  webContents: DisconnectedPageContents;
  loadURL(url: string): Promise<unknown>;
  isDestroyed?(): boolean;
}

/** Origin of the buttons' links; `.invalid` names never resolve. */
const ACTION_ORIGIN = 'https://agy-ssh.invalid';

const BODY_BUTTON_LABELS: Record<BodyButtonAction, string> = {
  reconnect: 'Reconnect',
  stop: 'Stop Server',
  close: 'Close',
};

function hasWindowControls(): boolean {
  return process.platform !== 'darwin';
}

/** The page's body buttons, in order. */
function bodyActionsOf(page: DisconnectedPage): BodyButtonAction[] {
  if (page.state !== 'disconnected') {
    return ['close'];
  }
  return page.canStop ? ['reconnect', 'stop', 'close'] : ['reconnect', 'close'];
}

/** All actions allowed on the page (body buttons plus window controls). */
function actionsOf(page: DisconnectedPage): DisconnectedPageAction[] {
  const body = bodyActionsOf(page);
  return hasWindowControls() ? [...body, 'minimize', 'maximize'] : body;
}

const HTML_ESCAPES: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
};

function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (c) => HTML_ESCAPES[c] ?? c);
}

/** Returns the data: URL of the page; `token` goes into its buttons. */
export function disconnectedPageUrl(
  page: DisconnectedPage,
  token: string,
): string {
  const bg = page.dark ? '#131313' : '#FAFAFA';
  const fg = page.dark ? '#F5F5F5' : '#202124';
  const sub = page.dark ? '#A0A0A0' : '#5F6368';
  const line = page.dark ? '#3C4043' : '#DADCE0';
  const host = escapeHtml(page.label);
  const connecting = page.state !== 'disconnected';
  const restarting = page.state === 'restarting';
  const title = restarting
    ? 'Restarting…'
    : connecting
      ? 'Reconnecting…'
      : 'Disconnected';
  const heading = restarting
    ? `Restarting the Antigravity server on ${host}…`
    : connecting
      ? `Reconnecting to ${host}…`
      : `Disconnected from ${host}`;
  const details = connecting
    ? []
    : (page.detail ?? '').split('\n').filter((l) => l.trim());
  const body = restarting
    ? 'This window opens it again once it has started.'
    : connecting
      ? page.serverStopped
        ? `Its server on ${host} stopped, and its agents with it.`
        : `Agents keep running on ${host}.`
      : page.serverStopped
        ? `Its agents on ${host} stopped with it.`
        : `Agents keep running on ${host} unless its server stopped.`;
  const action = (name: DisconnectedPageAction): string =>
    `${ACTION_ORIGIN}/${name}?page=${encodeURIComponent(token)}`;
  const spinner = connecting ? '<div class="spinner"></div>' : '';
  const buttons = bodyActionsOf(page)
    .map(
      (name) =>
        `<a class="button${name === 'reconnect' ? ' primary' : ''}" href="${action(name)}">${BODY_BUTTON_LABELS[name]}</a>`,
    )
    .join('');
  const { style: windowControlsStyle, markup: windowControlsMarkup } =
    hasWindowControls()
      ? windowControlsHtml(fg, action)
      : { style: '', markup: '' };
  const html = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">
<title>${title}</title>
<style>
  html, body { height: 100%; margin: 0; }
  body {
    display: flex; flex-direction: column; align-items: center; justify-content: center;
    gap: 14px; background: ${bg}; color: ${fg}; text-align: center; padding: 0 32px;
    font: 14px system-ui, -apple-system, 'Segoe UI', sans-serif; -webkit-app-region: drag;
  }
  h1 { font-size: 18px; font-weight: 600; margin: 0; }
  p { margin: 0; max-width: 520px; color: ${sub}; line-height: 1.5; overflow-wrap: anywhere; }
  .buttons { display: flex; gap: 8px; margin-top: 6px; }
  .button {
    -webkit-app-region: no-drag; padding: 6px 16px; border-radius: 6px;
    border: 1px solid ${line}; color: ${fg}; text-decoration: none;
  }
  .button.primary { background: ${fg}; border-color: ${fg}; color: ${bg}; }
  .spinner {
    width: 22px; height: 22px; border: 2px solid ${sub}; border-top-color: ${fg};
    border-radius: 50%; animation: spin 1s linear infinite;
  }
  @keyframes spin { to { transform: rotate(360deg); } }
  @media (prefers-reduced-motion: reduce) { .spinner { animation: none; } }${windowControlsStyle}
</style>
</head>
<body>
  ${windowControlsMarkup}
  ${spinner}
  <h1>${heading}</h1>
  ${details.map((d) => `<p>${escapeHtml(d)}</p>`).join('\n  ')}
  <p>${body}</p>
  <div class="buttons">${buttons}</div>
</body>
</html>`;
  // eslint-disable-next-line no-restricted-syntax -- draws custom window controls via windowControlsHtml on Windows/Linux
  return `data:text/html;charset=utf-8,${encodeURIComponent(html)}`;
}

interface ShownPage {
  token: string;
  actions: readonly DisconnectedPageAction[];
}

/** The page last loaded into each window's contents: its token and buttons. */
const shownPages = new WeakMap<DisconnectedPageContents, ShownPage>();

/** Loads the page with a fresh token, unless the window is gone. */
export function showDisconnectedPage(
  win: DisconnectedPageWindow,
  page: DisconnectedPage,
): void {
  if (win.isDestroyed?.() || win.webContents?.isDestroyed?.()) {
    return;
  }
  const token = crypto.randomBytes(16).toString('hex');
  shownPages.set(win.webContents, { token, actions: actionsOf(page) });
  // ERR_ABORTED when the window closes or navigates during the load.
  win.loadURL(disconnectedPageUrl(page, token)).catch(() => {});
}

/** Whether `url` is a button link of the page (never to be opened). */
export function isDisconnectedPageLink(url: string): boolean {
  try {
    return new URL(url).origin === ACTION_ORIGIN;
  } catch {
    return false;
  }
}

/**
 * The button `url` presses, if its token is that of the page `contents` shows
 * (on a data: URL, which only the Hub's page can be) and that page has it.
 */
export function disconnectedPageAction(
  contents: DisconnectedPageContents,
  url: string,
): DisconnectedPageAction | undefined {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return undefined;
  }
  const shown = shownPages.get(contents);
  if (
    parsed.origin !== ACTION_ORIGIN ||
    !shown ||
    parsed.searchParams.get('page') !== shown.token ||
    contents.isDestroyed?.() ||
    !contents.getURL().startsWith('data:')
  ) {
    return undefined;
  }
  return shown.actions.find((name) => parsed.pathname === `/${name}`);
}
