import { isGuestAgentControlled, isGuestAgentOwned } from './guestAgentControl';

/**
 * Minimal `WebContents` surface inspected by {@link shouldDenyGuestPermission},
 * satisfied by Electron's `WebContents` as well as lightweight structural mocks.
 */
export interface GuestPermissionWebContents {
  readonly id?: unknown;
  getURL?: () => string;
  isDestroyed?: () => boolean;
}

/**
 * Permission request handler passed to `Session.setPermissionRequestHandler`
 * by {@link configureSessionAgentPermissionPolicy}.
 */
export type GuestPermissionRequestHandler = (
  webContents: GuestPermissionWebContents | null | undefined,
  permission: string,
  callback: (permissionGranted: boolean) => void,
  details?: unknown,
) => void;

/**
 * Minimal `Session` surface required by
 * {@link configureSessionAgentPermissionPolicy}, satisfied by Electron's
 * `Session` as well as lightweight structural mocks.
 */
export interface GuestPermissionSession {
  setPermissionRequestHandler?: (
    handler: GuestPermissionRequestHandler,
  ) => void;
}

export interface GuestPermissionPolicyOptions {
  promptClipboardRead?: (
    webContents: GuestPermissionWebContents,
    origin: string,
  ) => boolean | Promise<boolean>;
}

/**
 * Permissions denied to built-in browser guests while they are under active
 * agent control. Fullscreen lets a page cover the Hub chrome (tab strip, URL
 * bar, agent overlay) so the model and the user lose the trusted UI; pointer
 * lock and keyboard lock complete that spoof by hiding the real cursor and
 * swallowing Escape and system shortcuts; see go/browser-use-agent-security.
 * All of them reach the session permission request handler (Electron
 * `WebContentsPermissionHelper::Request{Fullscreen,PointerLock,KeyboardLock}Permission`).
 */
export const AGENT_DENIED_PERMISSIONS: ReadonlySet<string> = new Set([
  'fullscreen',
  'automatic-fullscreen',
  'pointerLock',
  'keyboardLock',
]);

/**
 * Permissions denied for any guest owned by an agent (including between active
 * steps) and gated behind an explicit user prompt on non-agent user tabs.
 */
export const AGENT_OWNED_DENIED_PERMISSIONS: ReadonlySet<string> = new Set([
  'clipboard-read',
]);

const configuredPermissionSessions = new WeakSet<GuestPermissionSession>();
const pendingClipboardPromptIds = new Set<number>();

function extractHttpOrigin(raw: unknown): string {
  if (typeof raw !== 'string') {
    return '';
  }
  const trimmed = raw.trim();
  if (!trimmed) {
    return '';
  }
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:'
      ? parsed.origin
      : '';
  } catch {
    return '';
  }
}

function isSubframeRequest(details: unknown): boolean {
  return (
    typeof details === 'object' &&
    details !== null &&
    (details as Record<string, unknown>)['isMainFrame'] === false
  );
}

function readCurrentMainFrameOrigin(
  webContents: GuestPermissionWebContents,
): string {
  try {
    return extractHttpOrigin(webContents.getURL?.());
  } catch {
    return '';
  }
}

function resolveRequestOrigin(
  webContents: GuestPermissionWebContents,
  details: unknown,
): string {
  if (typeof details === 'object' && details !== null) {
    const rec = details as Record<string, unknown>;
    const securityOrigin = rec['securityOrigin'];
    if (typeof securityOrigin === 'string' && securityOrigin.trim() !== '') {
      return extractHttpOrigin(securityOrigin);
    }
    const requestingUrl = rec['requestingUrl'];
    if (typeof requestingUrl === 'string' && requestingUrl.trim() !== '') {
      return extractHttpOrigin(requestingUrl);
    }
    // Never attribute a subframe with missing or non-HTTP origin to the main frame.
    if (rec['isMainFrame'] === false) {
      return '';
    }
  }
  return readCurrentMainFrameOrigin(webContents);
}

/**
 * Returns `true` when `permission` must be denied unconditionally for
 * `webContents`: `AGENT_DENIED_PERMISSIONS` while actively agent-controlled,
 * and `AGENT_OWNED_DENIED_PERMISSIONS` (`clipboard-read`) for any agent-owned
 * or unidentifiable guest.
 */
export function shouldDenyGuestPermission(
  webContents: GuestPermissionWebContents | null | undefined,
  permission: string,
): boolean {
  const id = webContents?.id;
  if (AGENT_OWNED_DENIED_PERMISSIONS.has(permission)) {
    return (
      typeof id !== 'number' ||
      !Number.isInteger(id) ||
      id <= 0 ||
      isGuestAgentOwned(id)
    );
  }
  if (!AGENT_DENIED_PERMISSIONS.has(permission)) {
    return false;
  }
  return typeof id === 'number' && isGuestAgentControlled(id);
}

/**
 * Installs (once per session) a permission request handler on a built-in
 * browser guest session that denies {@link AGENT_DENIED_PERMISSIONS} for
 * agent-controlled guests, denies {@link AGENT_OWNED_DENIED_PERMISSIONS} for
 * agent-owned guests (prompting the user explicitly on non-agent tabs when
 * `options.promptClipboardRead` is supplied, else failing closed), and grants
 * every other request, matching Electron's default behavior when no handler is
 * installed. The decision is resolved per requesting `WebContents` because user
 * and agent tabs share a partition.
 *
 * No permission check handler is installed on purpose: Electron only consults
 * the request handler for fullscreen, pointer lock and keyboard lock, and
 * installing a check handler changes defaults for unrelated permissions (e.g.
 * File System Access grants).
 */
export function configureSessionAgentPermissionPolicy(
  targetSession: GuestPermissionSession | null | undefined,
  options?: GuestPermissionPolicyOptions,
): void {
  if (
    !targetSession ||
    typeof targetSession.setPermissionRequestHandler !== 'function' ||
    configuredPermissionSessions.has(targetSession)
  ) {
    return;
  }
  configuredPermissionSessions.add(targetSession);
  const promptClipboardRead = options?.promptClipboardRead;
  targetSession.setPermissionRequestHandler(
    (webContents, permission, callback, details) => {
      if (shouldDenyGuestPermission(webContents, permission)) {
        callback(false);
        return;
      }
      if (permission === 'clipboard-read') {
        if (!webContents || webContents.isDestroyed?.() || !promptClipboardRead) {
          callback(false);
          return;
        }
        const wcId = webContents.id;
        if (typeof wcId !== 'number' || pendingClipboardPromptIds.has(wcId)) {
          callback(false);
          return;
        }
        const origin = resolveRequestOrigin(webContents, details);
        if (!origin) {
          callback(false);
          return;
        }
        const initialMainOrigin = readCurrentMainFrameOrigin(webContents);
        const expectedOrigin = isSubframeRequest(details)
          ? initialMainOrigin
          : origin;
        if (!expectedOrigin || initialMainOrigin !== expectedOrigin) {
          callback(false);
          return;
        }
        pendingClipboardPromptIds.add(wcId);
        let settled = false;
        const finish = (granted: boolean): void => {
          if (!settled) {
            settled = true;
            pendingClipboardPromptIds.delete(wcId);
            callback(granted);
          }
        };
        try {
          Promise.resolve(promptClipboardRead(webContents, origin))
            .then((allowed) => {
              const stillAllowed =
                allowed === true &&
                !webContents.isDestroyed?.() &&
                !shouldDenyGuestPermission(webContents, 'clipboard-read') &&
                readCurrentMainFrameOrigin(webContents) === expectedOrigin &&
                resolveRequestOrigin(webContents, details) === origin;
              finish(stillAllowed);
            })
            .catch(() => {
              finish(false);
            });
        } catch {
          finish(false);
        }
        return;
      }
      callback(true);
    },
  );
}
