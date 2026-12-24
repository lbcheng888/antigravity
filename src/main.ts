import {
  app,
  autoUpdater,
  BrowserWindow,
  dialog,
  ipcMain,
  Menu,
  session,
  type WebContents,
} from 'electron';
import log from 'electron-log/main';
import * as crypto from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import * as readline from 'readline';
import { mainActuatorClientPortChanged, startMainActuatorClient, stopMainActuatorClient } from './actuator/mainClient';
import { isInsidersBuild } from './appChannel';
import { buildLsRestartWindowUrl, redactUrlTokens } from './authBootstrap';
import { preconfigureWebviewPartitionProxies, configureWebviewSessionProxy } from './beyondcorpPac';
import {
  resetBrowserViewerSessions,
  registerBrowserViewer,
  syncBrowserViewerHostPresence,
  unregisterBrowserViewer,
} from './browserStream/browserViewerHandler';
import {
  disposeCaptureWindow,
  isBrowserStreamSession,
} from './browserStream/captureWindow';
import { registerCableWebAuthnIpcHandlers } from './cablev2';
import {
  computerPermissionsIpcDeps,
  computerUseSupportedHere,
  configurePreviewWebRtc,
  evaluateComputerUseEnabled,
  exitComputerFgStage,
  isComputerTrayActive,
  onComputerTrayActiveChanged,
  registerComputerUse,
  resetComputerBrowserDeniedState,
  unregisterComputerUse,
} from './computer';
import { cuaFlagFor } from './computer/gate';
import {
  registerComputerPermissionsIpc,
  unregisterComputerPermissionsIpc,
} from './computer/permissionsIpc';
import {
  registerComputerPreviewIpc,
  registerComputerStopIpc,
  unregisterComputerPreviewIpc,
} from './computer/previewIpc';
import {
  CUSTOM_FLAG_OVERRIDES_STORAGE_KEY,
  DYNAMIC_PORT,
  RC_BROWSER_STREAM_FLAG,
  WINDOW_ORIGIN,
} from './constants';
import { registerCustomSchemeHandlers, registerCustomSchemes } from './customScheme';
import { configureSessionDeviceChooser } from './deviceChooser';
import { configureSessionPromptPreload } from './guestPromptController';
import { startHostBridgeServer, type HostBridgeServer } from './hostBridgeServer';
import { maybeShowIdeInstallWizard } from './ideInstall';
import { registerIpcHandlers } from './ipcHandlers';
import {
  getLsCL,
  getLsPort,
  getLsProcess,
  killLanguageServer,
  LS_BINARY,
  prefetchShellEnv,
  startAndMonitorLanguageServer,
  type LanguageServerHandle,
} from './languageServer';
import {
  configureMcpAppViewGuest,
  installMcpAppViewAttachPolicy,
  isMcpAppViewSession,
  registerMcpAppViewIpc,
} from './mcpAppViews';
import {
  evaluateRemoteControlBrowserStreamEnabled,
  startMendelFlagSync,
  type MendelFlagSyncHandle,
} from './mendelFlagSync';
import {
  setupApplicationMenu,
  wslConnectMenuTemplate,
  wslReopenLocallyTemplate,
} from './menu';
import {
  getActivePortFilePath,
  getAppStoragePath,
  getLsLogPath,
  removeStaleActivePortFile,
  tightenActivePortPermissions,
} from './paths';
import { createProvisionSplash, type ProvisionSplash } from './provisionSplash';
import { HostStores, mainStoreScope } from './remote/hostStores';
import { RemoteManager } from './remote/remoteManager';
import { isRemoteContents, isRemoteSession } from './remote/remoteWindowSecurity';
import { isOAuthSuccessLink, protocolSchemeFor } from './remote/signInReturn';
import { registerSshBridgeIpc } from './remote/sshBridge';
import { SSH_WINDOWS_FILE, SshWindowRestore } from './remote/sshWindowRestore';
import { isScriptJailSession, shutdownScriptJail } from './scriptJail';
import { DEFAULTS, SettingKey, SettingsService } from './services/settingsService';
import { StorageManager } from './storage';
import { createTray, destroyTray, insertTrayMenuItem, shouldShowTray } from './tray';
import { applyHostUpdate, getHostUpdateStatus, initAutoUpdater } from './updater';
import {
  createWindow,
  getFocusedHubWindow,
  getHubWebContents,
  getHubWindows,
  getLocalHubWindows,
  isHubWindowBootstrapping,
  loadHubWindowUrl,
  onHubWindowFocusChange,
  setShowQuitConfirmation,
  showOrCreateWindow,
  showQuitConfirmation,
} from './utils';
import { wcvBrowserRegistry } from './wcvBrowserRegistry';
import { configurePlatformWebAuthn, configureSessionWebAuthn } from './webauthn';
import { setWebviewDeepLinkHandler } from './webviewBrowser';
import { flushTrackedWindowState } from './windowState';
import {
  listWslDistros,
  persistWslDistro,
  readPersistedWslDistro,
  resolveWslServerVersion,
  setActiveWslDistro,
  WSL_STATE_FILE,
  ensureServerInstalled,
} from './wsl';

const gotTheLock = app.requestSingleInstanceLock();
if (!gotTheLock) {
  app.quit();
  process.exit(0);
}

// ---------------------------------------------------------------------------
// State
// ---------------------------------------------------------------------------
let storageManager: StorageManager;
let settingsService: SettingsService;
let hasStartedMainApplication = false;
let isQuitting = false;
// Loopback HTTP server the language server uses to read update status and
// request an update. Kept at module scope so it is not garbage collected.
let hostBridgeServer: HostBridgeServer | undefined;
let mendelFlagSync: MendelFlagSyncHandle | undefined;
let mendelFocusSub: (() => void) | undefined;
let browserViewerStorageSub: { dispose(): void } | undefined;
let browserViewerRegistered = false;
let computerUseRegistered = false;
let computerUseUnregistering: Promise<void> | undefined;
let computerUseResyncQueued = false;
let traySettingSub: { dispose?(): void } | undefined;
let computerTrayActiveSub: (() => void) | undefined;
let trayCreated = false;
let traySyncSeq = 0;
let remoteManager: RemoteManager | undefined;
/** The SSH windows to reopen at the next start; unset when headless. */
let sshWindows: SshWindowRestore | undefined;

// ---------------------------------------------------------------------------
// Config
// ---------------------------------------------------------------------------
// Driven by ELECTRON_OZONE_PLATFORM_HINT=headless env var.
// This single env var both prevents GTK from crashing (Electron 33+)
// and tells our code to skip createWindow().
const HEADLESS = process.env.ELECTRON_OZONE_PLATFORM_HINT === 'headless';
// When set, skip LS startup and load this URL directly (for dev iteration).
const DEV_URL = process.env.DEV_URL;
const IS_INSIDERS = isInsidersBuild();

// WSL distro to provision and launch the LS in (Windows only, '' = local).
// Precedence: --wsl-distro switch (empty value forces local) >
// ANTIGRAVITY_WSL_DISTRO env var > distro persisted from the last session.
function resolveStartupWslDistro(): string {
  if (process.platform !== 'win32') {
    return '';
  }
  if (app.commandLine.hasSwitch('wsl-distro')) {
    return app.commandLine.getSwitchValue('wsl-distro');
  }
  return (
    process.env.ANTIGRAVITY_WSL_DISTRO ||
    readPersistedWslDistro(path.join(app.getPath('userData'), WSL_STATE_FILE))
  );
}

let WSL_DISTRO = resolveStartupWslDistro();

if (!DEV_URL) {
  prefetchShellEnv();
}

/** True if `distro` is currently registered in WSL (false on wsl.exe errors). */
async function wslDistroExists(distro: string): Promise<boolean> {
  try {
    return (await listWslDistros()).some((d) => d.name === distro);
  } catch (err) {
    console.error('[WSL] Failed to list distros:', err);
    return false;
  }
}

if (HEADLESS) {
  app.commandLine.appendSwitch('ozone-platform', 'headless');
  app.commandLine.appendSwitch('headless');
  app.commandLine.appendSwitch('disable-gpu');
  app.commandLine.appendSwitch('no-sandbox');
}
app.commandLine.appendSwitch('disable-blink-features', 'AutomationControlled');
app.commandLine.appendSwitch('disable-features', 'FedCm');

// Hidden built-in browser tabs stay attached under an opaque curtain view
// (see WcvBrowserRegistry). Without these switches Chromium treats them as
// occluded, stops producing frames, and capturePage() returns nothing. They are
// unconditional because the renderer may switch to the WebContentsView browser
// at any time, after these startup-only switches can no longer be changed.
// `disable-features` keeps only its last value, so merge with any earlier one.
const disabledFeatures = app.commandLine.getSwitchValue('disable-features');
app.commandLine.appendSwitch(
  'disable-features',
  [disabledFeatures, 'CalculateNativeWinOcclusion'].filter(Boolean).join(','),
);
app.commandLine.appendSwitch('disable-backgrounding-occluded-windows');

// Computer use (macOS 14+; Windows 10+ once a helper .exe ships): the running
// OS's flag (`enable-agy-hub-cua-macos` / `enable-agy-hub-cua-windows`) as an
// override, else that Mendel flag as synced by mendelFlagSync, or
// AGY_ENABLE_CUA=1 in an unpackaged build (src/computer/gate.ts). On Insiders
// (or when already enabled at startup), configure the loopback-only WebRTC
// viewer allowlist before ready so Insiders can activate live after the first
// Mendel poll with no relaunch while Stable avoids the process-wide loopback
// WebRTC switch and IP policy until computer use is enabled; while the flag is
// off, no actuator or preview/permission IPC is registered and no helper
// starts.
const computerUseLiveReady =
  computerUseSupportedHere() && (IS_INSIDERS || evaluateComputerUseEnabled());
if (computerUseLiveReady) {
  configurePreviewWebRtc(getLsPort);
}

// ---------------------------------------------------------------------------
// Application Lifecycle
// ---------------------------------------------------------------------------
let pendingDeepLink: string | null = null;

function resolveLocalHubEntryUrl(): string | undefined {
  if (DEV_URL) {
    return DEV_URL;
  }
  const port = getLsPort();
  return port > 0 ? `${WINDOW_ORIGIN}:${port}/` : undefined;
}

/**
 * Gives `url` to the first local window as handleDeepLink does, but without
 * bringing it up or opening one. For a link that carries nothing (an SSH
 * window's sign-in success link back) but that a local window may be waiting
 * for too: its plugin list refetches on it.
 */
function sendDeepLinkQuietly(url: string): void {
  const [win] = getLocalHubWindows();
  if (!win) {
    return; // A window opened later loads its plugin list anyway.
  }
  const hubContents = getHubWebContents(win);
  const isUncommittedNavigation =
    typeof hubContents?.getURL === 'function' && !hubContents.getURL();
  if (
    !hubContents ||
    hubContents.isDestroyed?.() ||
    isHubWindowBootstrapping?.(win) ||
    isUncommittedNavigation ||
    hubContents.isLoadingMainFrame?.()
  ) {
    // As in handleDeepLink, but never in place of an unread local link.
    pendingDeepLink ??= url;
  } else {
    hubContents.send('deep-link', url);
  }
}

function handleDeepLink(
  url: string,
  preferredHostContents?: WebContents,
): void {
  // The sign-in success page's link back after an SSH window's sign-in:
  // that window comes up, not a local one.
  if (remoteManager?.takeSignInReturn(url)) {
    sendDeepLinkQuietly(url);
    return;
  }
  if (isOAuthSuccessLink(url, PROTOCOL)) {
    void mendelFlagSync?.refresh();
  }
  // Deep links can carry auth codes: never to an SSH window.
  const wins = getLocalHubWindows();
  // This block handles deep links when windows are already open.
  if (wins.length > 0) {
    const targetWin =
      (preferredHostContents
        ? wins.find((win) => {
            const wc = getHubWebContents(win);
            return (
              wc === preferredHostContents ||
              (typeof preferredHostContents.id === 'number' &&
                wc?.id === preferredHostContents.id)
            );
          })
        : undefined) ?? wins[0];
    if (targetWin.isMinimized()) {
      targetWin.restore();
    }
    targetWin.show();
    targetWin.focus();
    app.focus({ steal: true });
    const hubContents = getHubWebContents(targetWin);
    const isUncommittedNavigation =
      typeof hubContents?.getURL === 'function' && !hubContents.getURL();
    if (
      !hubContents ||
      hubContents.isDestroyed?.() ||
      isHubWindowBootstrapping?.(targetWin) ||
      isUncommittedNavigation ||
      hubContents.isLoadingMainFrame?.()
    ) {
      // The window is still loading (e.g. it was just created by
      // `second-instance`), so the renderer has not subscribed to 'deep-link'
      // yet and the IPC message would be dropped. Store the link instead; the
      // renderer reads it via 'deep-link:get-stored' once it mounts.
      pendingDeepLink = url;
    } else {
      if (preferredHostContents) {
        for (const entry of wcvBrowserRegistry.getEntriesForWindow?.(
          targetWin,
        ) ?? []) {
          if (entry.visible && entry.htmlFullscreen) {
            wcvBrowserRegistry.exitHtmlFullscreen?.(entry.tabKey);
          }
        }
        // Shift keyboard focus from the built-in browser guest to the Hub
        // renderer so the guest observes blur (cancelling any "not installed"
        // fallback timer) and the target composer can focus immediately.
        hubContents.focus?.();
      }
      hubContents.send('deep-link', url);
    }
  } else {
    pendingDeepLink = url;
    // No local window (maybe only SSH windows): open one to take the link.
    if (!HEADLESS && hasStartedMainApplication) {
      const entryUrl = resolveLocalHubEntryUrl();
      if (entryUrl) {
        createWindow(entryUrl, storageManager);
        app.focus({ steal: true });
      }
    }
  }
}

const PROTOCOL = protocolSchemeFor(app.getName());
setWebviewDeepLinkHandler((url: string, hostWebContents?: WebContents) => {
  handleDeepLink(url, hostWebContents);
}, PROTOCOL);

// When running unpackaged (`npm start` / `electron .`), process.execPath is
// the stock Electron binary, so the app path must be registered too or the OS
// would launch bare Electron for deep links. Only Windows uses these args.
if (process.defaultApp && process.argv.length >= 2) {
  const appPathArgs = [path.resolve(process.argv[1])];
  if (!app.isDefaultProtocolClient(PROTOCOL, process.execPath, appPathArgs)) {
    app.setAsDefaultProtocolClient(PROTOCOL, process.execPath, appPathArgs);
  }
} else if (!app.isDefaultProtocolClient(PROTOCOL)) {
  app.setAsDefaultProtocolClient(PROTOCOL);
}

app.on('second-instance', (_event, commandLine) => {
  const url = commandLine.find((arg) => arg.startsWith(`${PROTOCOL}://`));
  // Before any local window comes up: see handleDeepLink.
  if (url && remoteManager?.takeSignInReturn(url)) {
    sendDeepLinkQuietly(url);
    return;
  }
  if (!HEADLESS && hasStartedMainApplication) {
    showOrCreateWindow(getLsPort());
    app.focus({ steal: true });
  }
  if (url) {
    handleDeepLink(url);
  } else if (hasStartedMainApplication) {
    // Not before: the IDE install wizard may be open.
    openSshHostFromArgs(commandLine);
  }
});

const SSH_HOST_SWITCH = '--ssh-host=';

function sshHostFromArgs(argv: readonly string[]): string | undefined {
  const arg = argv.find((a) => a.startsWith(SSH_HOST_SWITCH));
  // '||': an empty value means unset.
  return arg?.slice(SSH_HOST_SWITCH.length).trim() || undefined;
}

/** At startup: reopens the last session's SSH windows, then --ssh-host's. */
function openStartupSshWindows(): void {
  const manager = remoteManager;
  if (sshWindows && manager && !isQuitting) {
    // A deep link's local window keeps the front. Pending until that window
    // reads it: from argv, or on macOS from open-url.
    const focus = pendingDeepLink === null;
    void sshWindows
      .restore(
        (saved) => manager.restoreWindow(saved.host, { ...saved, inactive: !focus }),
        { focus },
      )
      .then(() => {
        // Inactive, they still stack above it (as created): raise it again.
        if (!focus) {
          getLocalHubWindows()[0]?.show();
        }
      });
  }
  // For a host just reopened, this joins its window's connect.
  openSshHostFromArgs(process.argv);
}

/** Opens `--ssh-host`'s window; a failure shows on the local window. */
function openSshHostFromArgs(argv: readonly string[]): void {
  // Deep links take precedence over --ssh-host (both on cold start and
  // second-instance) so protocol launches cannot carry an SSH destination.
  if (argv.some((a) => a.startsWith(`${PROTOCOL}://`))) {
    return;
  }
  const host = sshHostFromArgs(argv);
  if (!host || isQuitting || !remoteManager) {
    return;
  }
  if (HEADLESS) {
    console.log('[SSH] Ignoring --ssh-host: this Hub is headless.');
    return;
  }
  // Opened at startup or by the second launch.
  const [parent] = getLocalHubWindows();
  if (parent) {
    void remoteManager.openFromCommandLine(host, parent);
  }
}

registerCustomSchemes();

app.on('open-url', (event, url) => {
  event.preventDefault();
  handleDeepLink(url);
});

app.on('child-process-gone', (_event, details) => {
  console.warn(
    `[ChildProcess] ${details.type} process gone (service=${details.serviceName || 'unknown'}, reason=${details.reason}, exitCode=${details.exitCode})`,
  );
});

app.on('session-created', (targetSession) => {
  if (
    isScriptJailSession(targetSession) ||
    isBrowserStreamSession(targetSession) ||
    isMcpAppViewSession(targetSession)
  ) {
    return;
  }
  configureSessionWebAuthn(targetSession);
  configureSessionPromptPreload(targetSession);
});

app.on('web-contents-created', (_event, contents) => {
  // MCP App views (mcpAppViews.ts) are not browser tabs: none of the browser
  // guest setup below (prompt preload, WebAuthn, device chooser, tab
  // tracking) applies, only their own lockdown and the proxy.
  if (isMcpAppViewSession(contents.session)) {
    if (contents.getType() === 'webview') {
      configureMcpAppViewGuest(contents);
      void configureWebviewSessionProxy(contents.session);
    }
    return;
  }
  // Not SSH or capture sessions: the setup below would undo their hardening
  // (e.g. re-add the session preloads it removed).
  if (
    isScriptJailSession(contents.session) ||
    isRemoteSession(contents.session) ||
    isBrowserStreamSession(contents.session)
  ) {
    return;
  }
  if (contents.getType() === 'webview') {
    return;
  }
  configureSessionDeviceChooser(contents.session);
  configureSessionWebAuthn(contents.session);
  configureSessionPromptPreload(contents.session);
  // Any page that can attach a <webview> may only attach MCP App views it
  // created, and only with their lockdown. (The sessions skipped above
  // block <webview> attaches altogether.)
  installMcpAppViewAttachPolicy(contents);
});

/**
 * App entry point. Runs once Electron has finished initializing.
 * Validates the LS binary, frees the port if needed, spawns the LS,
 * and opens the initial browser window.
 */
app
  .whenReady()
  .then(async () => {
    // Initialize electron-log on the default window session only so browser
    // guest partitions do not inherit the electron-log-preload script.
    (
      log as unknown as {
        initialize(opts: Record<string, unknown>): void;
        functions: Record<string, unknown>;
        transports: { file: { getFile(): { path: string } } };
      }
    ).initialize({
      includeFutureSession: false,
      includeFutureSessions: false,
    });
    Object.assign(console, log.functions);
    const activePortFile = getActivePortFilePath();
    if (!app.commandLine.hasSwitch('remote-debugging-port')) {
      removeStaleActivePortFile(activePortFile);
    }
    tightenActivePortPermissions(app.getPath('userData'), activePortFile);
    const storagePath = getAppStoragePath();
    // SSH windows hear only this store's app settings (hosts have their own).
    storageManager = new StorageManager(storagePath, DEFAULTS, mainStoreScope);
    settingsService = new SettingsService(storageManager);
    // Handle deep link URL from command line arguments (All platforms)
    const deepLinkFromArg = process.argv.find((arg) =>
      arg.startsWith(`${PROTOCOL}://`),
    );
    if (deepLinkFromArg) {
      console.log('Launched with deep link:', redactUrlTokens(deepLinkFromArg));
      pendingDeepLink = deepLinkFromArg;
    }
    if (!HEADLESS) {
      sshWindows = new SshWindowRestore(
        path.join(app.getPath('userData'), SSH_WINDOWS_FILE),
      );
      // On macOS an update closes every window before 'before-quit'.
      autoUpdater.on('before-quit-for-update', () =>
        sshWindows?.freezeForUpdate(),
      );
    }
    remoteManager = new RemoteManager({
      mainStorage: storageManager,
      appVersion: app.getVersion(),
      isInsiders: IS_INSIDERS,
      openLocalWindow: () => {
        const entryUrl = resolveLocalHubEntryUrl();
        if (entryUrl) {
          createWindow(entryUrl, storageManager, { cascade: true });
        }
      },
      onWindowOpened: (win, host) => sshWindows?.track(win, host),
    });
    registerSshBridgeIpc(remoteManager);
    // Register IPC handlers. SSH windows get their host's store.
    const hostStores = new HostStores(app.getPath('userData'), storageManager);
    const ipc = registerIpcHandlers(storageManager, {
      hostQuestionBusy: (win) => remoteManager?.hostQuestions.isBusy(win) ?? false,
      resolveStorage: (sender) => hostStores.forSender(sender),
      sidecarRoutesFor: (sender) => remoteManager?.sidecarRoutesFor(sender),
      openFromRemote: (sender, url) => remoteManager?.openUrlFrom(sender, url),
      restartRemoteServer: (sender) =>
        remoteManager?.restartServerForWindow(sender) ?? Promise.resolve(),
      isChromeCookieImportEnabled: () =>
        (mendelFlagSync?.isChromeCookieImportEnabled() ?? false) ||
        (app.isPackaged === false &&
          process.env.AGY_ENABLE_CHROME_COOKIE_IMPORT === '1'),
    });
    // No menu the page popped up stays over a host question as it shows.
    remoteManager.hostQuestions.onBeforeAsk((win) => ipc.closeContextMenu(win));
    // The Agents pane's Stop all / Stop agent; starts as a no-op until
    // syncComputerUseRegistration turns computer use on.
    registerComputerStopIpc(false);
    ipcMain.handle('deep-link:get-stored', (event) => {
      if (isRemoteContents(event?.sender)) {
        return null; // Deep links are for local windows only.
      }
      const link = pendingDeepLink;
      pendingDeepLink = null; // Clear after read
      return link;
    });
    // Handle requests coming from custom schemes
    registerCustomSchemeHandlers();
    registerMcpAppViewIpc();
    // Set About panel options with LS CL. Not awaited: `--stamp` runs the LS
    // binary, which would otherwise delay the real LS spawn.
    app.setAboutPanelOptions({ applicationVersion: app.getVersion() });
    void getLsCL().then((cl) => {
      if (cl) {
        app.setAboutPanelOptions({
          applicationVersion: app.getVersion(),
          version: cl,
        });
      }
    });
    // Pre-onboarding: check if we should offer to re-install the IDE.
    // This runs before the LS starts so we can show a standalone wizard.
    if (!HEADLESS) {
      await maybeShowIdeInstallWizard(storageManager);
    }
    // Pre-configure the BeyondCorp PAC proxy on known browser guest partitions
    // before any Hub window or browser tab is created so the first shortlink
    // navigation never races an in-flight setProxy call.
    await preconfigureWebviewPartitionProxies();
    // Configure macOS caBLEv2 WebAuthn IPC handlers and attach the WebAuthn
    // account chooser to the default session before any Hub window or
    // browser tab is created.
    configurePlatformWebAuthn({
      registerCableIpc: () =>
        registerCableWebAuthnIpcHandlers({
          resolveWcvTab: (id) =>
            wcvBrowserRegistry.resolveDeviceChooserHost(id),
        }),
    });
    configureSessionWebAuthn(session.defaultSession);
    if (DEV_URL) {
      console.log('Starting in dev mode with URL:', redactUrlTokens(DEV_URL));
      createWindow(DEV_URL, storageManager);
      hasStartedMainApplication = true;
      openStartupSshWindows();
      return;
    }
    if (!WSL_DISTRO && !fs.existsSync(LS_BINARY)) {
      const msg = `language_server binary not found at:\n${LS_BINARY}\n\nPlease build set a valid location.`;
      if (HEADLESS) {
        console.error('ERROR:', msg);
      } else {
        await dialog.showErrorBox('Binary not found', msg);
      }
      app.quit();
      return;
    }
    // In WSL mode, make sure the matching server version is installed in the
    // distro before launching.
    let wslOptions: { distro: string; binaryPath: string } | undefined;
    if (WSL_DISTRO && !(await wslDistroExists(WSL_DISTRO))) {
      // The distro was removed since the last session (e.g. `wsl
      // --unregister`). Open locally instead of failing provisioning.
      console.warn(
        `[WSL] Distro "${WSL_DISTRO}" is not installed; opening locally instead.`,
      );
      persistWslDistro(
        path.join(app.getPath('userData'), WSL_STATE_FILE),
        '',
      );
      if (!HEADLESS) {
        void dialog.showMessageBox({
          type: 'warning',
          title: 'WSL distro not found',
          message: `The WSL distro "${WSL_DISTRO}" is no longer installed.`,
          detail: 'Antigravity opened on Windows instead.',
        });
      }
      WSL_DISTRO = '';
    }
    if (WSL_DISTRO) {
      setActiveWslDistro(WSL_DISTRO);
      // Created lazily on the first status update, so it only appears when
      // provisioning actually has work to do (first launch per version).
      let splash: ProvisionSplash | undefined;
      try {
        const binaryPath = await ensureServerInstalled(
          WSL_DISTRO,
          resolveWslServerVersion(app.getVersion()),
          IS_INSIDERS,
          (status) => {
            if (!HEADLESS) {
              splash ??= createProvisionSplash(WSL_DISTRO);
              splash.setStatus(status);
            }
          },
        );
        wslOptions = { distro: WSL_DISTRO, binaryPath };
      } catch (err) {
        if (isQuitting) {
          return;
        }
        const msg = `Failed to install the server into WSL distro "${WSL_DISTRO}":\n${(err as Error).message}`;
        persistWslDistro(
          path.join(app.getPath('userData'), WSL_STATE_FILE),
          '',
        );
        if (HEADLESS) {
          console.error('ERROR:', msg);
        } else {
          await dialog.showErrorBox('WSL setup failed', msg);
        }
        app.quit();
        return;
      } finally {
        splash?.close();
      }
    }
    const csrf = crypto.randomUUID();
    console.log(`Starting app (v${app.getVersion()}) with dynamic port…`);
    // Start the host bridge server before the LS so we can hand it the URL
    // and token. This lives in the main process (not the renderer) so it stays
    // up in headless mode and after every window has been closed. It uses its
    // own token — the renderer's CSRF token must not unlock ApplyUpdate.
    try {
      hostBridgeServer = await startHostBridgeServer({
        getUpdateStatus: getHostUpdateStatus,
        applyUpdate: applyHostUpdate,
      });
      console.log(`Host bridge server listening on ${hostBridgeServer.url}`);
    } catch (err) {
      // Non-fatal: the app is still usable, the LS just can't drive updates.
      console.error('Failed to start host bridge server:', (err as Error).message);
    }
    let handle: LanguageServerHandle;
    let lsExited = false;
    const targetPort = Number(process.env.JETSKI_LS_PORT) || DYNAMIC_PORT;
    if (isQuitting) {
      return;
    }
    try {
      handle = await startAndMonitorLanguageServer(targetPort, csrf, {
        headless: HEADLESS,
        wsl: wslOptions,
        hostBridgeUrl: hostBridgeServer?.url,
        hostBridgeToken: hostBridgeServer?.token,
        onExited: () => {
          lsExited = true;
          void resetBrowserViewerSessions();
          disposeCaptureWindow();
          mendelFlagSync?.onPortChanged(0);
          resetComputerBrowserDeniedState();
        },
        onPortChanged: (newPort) => {
          lsExited = false;
          void resetBrowserViewerSessions();
          disposeCaptureWindow();
          mendelFlagSync?.onPortChanged(newPort);
          resetComputerBrowserDeniedState();
          const newBaseUrl = `${WINDOW_ORIGIN}:${newPort}`;
          console.log(
            `[Auto-Restart] Port changed! Reloading all windows with URL: ${newBaseUrl}/`,
          );
          mainActuatorClientPortChanged(newPort);
          if (!HEADLESS) {
            // Hub windows only: aux windows and SSH windows keep their own pages.
            const windows = getLocalHubWindows();
            if (windows.length === 0 && pendingDeepLink !== null) {
              createWindow(`${newBaseUrl}/`, storageManager);
              app.focus({ steal: true });
            } else {
              for (const win of windows) {
                const currentUrl = getHubWebContents(win)?.getURL?.();
                const targetUrl = buildLsRestartWindowUrl(
                  currentUrl,
                  newBaseUrl,
                );
                if (targetUrl) {
                  void loadHubWindowUrl(win, targetUrl);
                }
              }
            }
          }
        },
      });
    } catch (err) {
      if (isQuitting) {
        return;
      }
      const msg = (err as Error).message;
      if (HEADLESS) {
        console.error('Startup failed:', msg);
      } else {
        await dialog.showErrorBox('Startup failed', msg);
      }
      app.quit();
      return;
    }

    const syncBrowserViewerRegistration = (syncPresence = false): void => {
      if (isQuitting) {
        return;
      }
      const items =
        typeof storageManager?.getItemsSync === 'function'
          ? storageManager.getItemsSync()
          : undefined;
      const enabled = evaluateRemoteControlBrowserStreamEnabled(
        items,
        process.env,
        Boolean(app.isPackaged),
      );
      if (enabled && !browserViewerRegistered) {
        browserViewerRegistered = true;
        registerBrowserViewer();
        if (syncPresence) {
          syncBrowserViewerHostPresence();
        }
      } else if (!enabled && browserViewerRegistered) {
        browserViewerRegistered = false;
        void unregisterBrowserViewer().catch(() => undefined);
        disposeCaptureWindow();
      }
    };

    const syncComputerUseRegistration = (): void => {
      if (isQuitting) {
        return;
      }
      const items =
        typeof storageManager?.getItemsSync === 'function'
          ? storageManager.getItemsSync()
          : undefined;
      const enabled = computerUseLiveReady && evaluateComputerUseEnabled(items);
      if (enabled && !computerUseRegistered) {
        if (computerUseUnregistering) {
          if (!computerUseResyncQueued) {
            computerUseResyncQueued = true;
            void computerUseUnregistering.finally(() => {
              computerUseResyncQueued = false;
              syncComputerUseRegistration();
            });
          }
          return;
        }
        computerUseRegistered = true;
        // The Agents pane's live preview signaling (P3-1) and permissions IPC
        // (platform-scoped via computerPermissionsIpcDeps), local Hub UI only.
        registerComputerPreviewIpc();
        registerComputerPermissionsIpc(computerPermissionsIpcDeps());
        registerComputerStopIpc(true);
        registerComputerUse(); // `computer` actuator
      } else if (!enabled && computerUseRegistered) {
        computerUseRegistered = false;
        unregisterComputerPermissionsIpc();
        unregisterComputerPreviewIpc();
        registerComputerStopIpc(false);
        const unregisterPromise = unregisterComputerUse()
          .catch((err) => {
            console.error('[ComputerUse] failed to unregister:', err);
          })
          .finally(() => {
            if (computerUseUnregistering === unregisterPromise) {
              computerUseUnregistering = undefined;
            }
          });
        computerUseUnregistering = unregisterPromise;
      }
    };

    mendelFlagSync = startMendelFlagSync({
      port: lsExited ? 0 : handle.port,
      csrfToken: csrf,
      storageManager,
    });
    mendelFocusSub?.();
    mendelFocusSub = onHubWindowFocusChange(() => {
      if (isQuitting || !mendelFlagSync || mendelFlagSync.hasSyncedSnapshot()) {
        return;
      }
      const hasFocusedLocalWindow = getLocalHubWindows().some(
        (win) => !win.isDestroyed?.() && Boolean(win.isFocused?.()),
      );
      if (hasFocusedLocalWindow) {
        void mendelFlagSync.refresh();
      }
    });
    browserViewerStorageSub?.dispose();
    browserViewerStorageSub = storageManager.onDidChange?.((changes) => {
      const cuaFlag = cuaFlagFor(process.platform);
      if (
        (cuaFlag !== undefined && cuaFlag in changes) ||
        CUSTOM_FLAG_OVERRIDES_STORAGE_KEY in changes
      ) {
        syncComputerUseRegistration();
      }
      if (
        RC_BROWSER_STREAM_FLAG in changes ||
        CUSTOM_FLAG_OVERRIDES_STORAGE_KEY in changes
      ) {
        syncBrowserViewerRegistration(true);
      }
    });

    const url = `${WINDOW_ORIGIN}:${handle.port}/`;
    // Main-process ActuatorClient (actuator types hosted by the main process
    // register on it); it dials the LS's ActuatorService from here on.
    syncComputerUseRegistration();
    syncBrowserViewerRegistration(false);
    startMainActuatorClient(handle.port, csrf);
    console.log('\n' + '='.repeat(60));
    console.log(`  Local:       ${url}`);
    console.log(`  LS Logs:     ${getLsLogPath()}`);
    console.log(`  Electron Logs: ${log.transports.file.getFile().path}`);
    console.log('='.repeat(60) + '\n');

    if (HEADLESS) {
      // In headless mode, forward stdin to the Language Server to allow interaction via terminal.
      const rl = readline.createInterface({
        input: process.stdin,
        output: process.stdout,
      });
      rl.on('line', (line) => {
        const lsProc = getLsProcess();
        if (lsProc && lsProc.stdin) {
          lsProc.stdin.write(line + '\n');
          console.log('-> Forwarded input to Language Server.');
        } else {
          console.log('Language Server process is not running.');
        }
      });
    }

    // Initial window — opened once after the LS has successfully started.
    if (!HEADLESS) {
      setupApplicationMenu(url);
      createWindow(url, storageManager);
      if (browserViewerRegistered) {
        syncBrowserViewerHostPresence();
      }
      if (app.dock) {
        const dockMenu = Menu.buildFromTemplate([
          {
            label: 'New Window',
            click: () => {
              const entryUrl = resolveLocalHubEntryUrl();
              if (entryUrl) {
                createWindow(entryUrl, storageManager, {
                  cascade: true,
                });
              }
            },
          },
        ]);
        app.dock.setMenu(dockMenu);
      }

      const syncTray = (enabled: boolean): void => {
        if (isQuitting) {
          return;
        }
        if (enabled) {
          if (trayCreated) {
            return;
          }
          trayCreated = true;
          const seq = ++traySyncSeq;
          createTray(
            [
              {
                id: 'running-agents',
                label: 'No agents running',
                enabled: false,
              },
              { type: 'separator' },
              {
                label: `Open ${app.getName()}`,
                click: () => showOrCreateWindow(getLsPort()),
              },
              {
                label: 'Quit',
                click: () => {
                  // Triggers 'before-quit' to run graceful cleanup without confirmation.
                  app.quit();
                },
              },
            ],
            () => {
              showOrCreateWindow(getLsPort());
              app.focus({ steal: true });
            },
          );
          // The app menu bar isn't reachable on Windows (hidden title bar), so
          // the tray menu also gets the "Connect to WSL" entry.
          void wslConnectMenuTemplate().then((wslItem) => {
            if (seq !== traySyncSeq || !trayCreated) {
              return;
            }
            if (wslItem) {
              insertTrayMenuItem(2, wslItem);
              const reopen = wslReopenLocallyTemplate();
              if (reopen) {
                insertTrayMenuItem(3, reopen);
              }
            }
          });
        } else if (trayCreated) {
          trayCreated = false;
          ++traySyncSeq;
          destroyTray();
        }
      };

      traySettingSub?.dispose?.();
      computerTrayActiveSub?.();
      let runInBackgroundEnabled = false;
      let computerTrayActive = isComputerTrayActive();
      const refreshTray = (): void => {
        syncTray(shouldShowTray(runInBackgroundEnabled, computerTrayActive));
      };
      let traySettingChangedDuringInit = false;
      traySettingSub = settingsService.onSettingChanged(
        SettingKey.RUN_IN_BACKGROUND,
        (enabled) => {
          traySettingChangedDuringInit = true;
          runInBackgroundEnabled = enabled;
          refreshTray();
        },
      );
      computerTrayActiveSub = onComputerTrayActiveChanged((active) => {
        computerTrayActive = active;
        refreshTray();
      });
      const initialRunInBackground = await settingsService.getSetting(
        SettingKey.RUN_IN_BACKGROUND,
      );
      if (!traySettingChangedDuringInit) {
        runInBackgroundEnabled = initialRunInBackground;
      }
      computerTrayActive = isComputerTrayActive();
      refreshTray();
    }

    openStartupSshWindows();
    // Start checking for app updates.
    initAutoUpdater(HEADLESS, settingsService);
    hasStartedMainApplication = true;
  })
  .catch(() => {
    hasStartedMainApplication = true;
  });

/**
 * Fired when all windows have been closed.
 * On macOS the app (and LS) stay alive so the user can re-open via the tray.
 * On all other platforms, shut down the LS and quit.
 */
app.on('window-all-closed', async () => {
  if (isQuitting) {
    return;
  }
  if (!hasStartedMainApplication) {
    return;
  }
  const runInBackground = await settingsService.getSetting(
    SettingKey.RUN_IN_BACKGROUND,
  );
  if (!runInBackground) {
    // Triggers 'before-quit' to run graceful cleanup without confirmation.
    app.quit();
  }
});

/** Shuts down the host bridge server, if it was started. */
async function closeHostBridgeServer(): Promise<void> {
  if (!hostBridgeServer) {
    return;
  }
  try {
    await hostBridgeServer.close();
  } catch (err) {
    console.error('Failed to close host bridge server:', err);
  }
  hostBridgeServer = undefined;
}

/**
 * Fired just before the app quits (e.g. Cmd+Q on macOS, or after
 * window-all-closed on non-macOS). Ensures the LS is terminated even if
 * window-all-closed didn't handle it (e.g. on macOS quit via menu).
 */
app.on('before-quit', async (event) => {
  if (isQuitting) {
    return;
  }
  if (!showQuitConfirmation) {
    event.preventDefault();
    isQuitting = true;
    traySettingSub?.dispose?.();
    traySettingSub = undefined;
    computerTrayActiveSub?.();
    computerTrayActiveSub = undefined;
    if (trayCreated) {
      trayCreated = false;
      ++traySyncSeq;
      destroyTray();
    }
    mendelFocusSub?.();
    mendelFocusSub = undefined;
    browserViewerStorageSub?.dispose();
    browserViewerStorageSub = undefined;
    browserViewerRegistered = false;
    computerUseRegistered = false;
    computerUseResyncQueued = false;
    mendelFlagSync?.dispose();
    void resetBrowserViewerSessions();
    disposeCaptureWindow();
    shutdownScriptJail();
    // Exit any active Stage Mode tiling before flushing tracked window bounds
    // so quit never persists the transient 38% width stage geometry.
    exitComputerFgStage();
    // Persist the focused/open Hub window bounds and full-screen/maximized state
    // before `win.destroy()`, which bypasses the normal `'close'` event.
    flushTrackedWindowState(getFocusedHubWindow());
    // Before the windows close: the SSH windows open now reopen next time.
    sshWindows?.freeze();
    // Before destroying the windows (see disposeAll).
    const sshClosed =
      remoteManager?.disposeAll().catch((err) => {
        console.error('Failed to close SSH connections:', err);
      }) ?? Promise.resolve();
    // Destroy all windows to terminate renderers and release keep-alive sockets
    const windows = [
      ...new Set([...getHubWindows(), ...BrowserWindow.getAllWindows()]),
    ];
    for (const win of windows) {
      win.destroy();
    }
    // Tell the LS this process's actuators are going away (GOING_AWAY per
    // actuator type) while it is still up; bounded so quitting never hangs.
    // Computer use first aborts any batch in flight and stops its helper
    // (rt P3-21); only on a confirmed quit, never before the Cmd+Q dialog.
    await Promise.race([
      (async () => {
        const pendingComputerUnregister = computerUseUnregistering;
        computerUseUnregistering = undefined;
        await Promise.all([
          pendingComputerUnregister ??
            unregisterComputerUse().catch((err) => {
              console.error('[ComputerUse] failed to unregister:', err);
            }),
          unregisterBrowserViewer().catch((err) => {
            console.error('[BrowserViewer] failed to unregister:', err);
          }),
        ]);
        await stopMainActuatorClient();
      })(),
      new Promise((resolve) => setTimeout(resolve, 2000)),
    ]);
    // Close all active connections and kill the language server in parallel
    await Promise.all([
      session.defaultSession.closeAllConnections().catch((err) => {
        console.error('Failed to close session connections:', err);
      }),
      killLanguageServer(),
      sshClosed,
    ]);
    // The host bridge server comes down last, in reverse order of startup: the
    // language server is its only client, so closing it first would just drop
    // in-flight requests and log errors on the way out.
    await closeHostBridgeServer();
    app.quit();
    return;
  }
  // Show a confirmation dialog before quitting
  event.preventDefault();
  const hubWindows = getHubWindows();
  const focusedWindow =
    getFocusedHubWindow() ?? BrowserWindow.getFocusedWindow();
  const win =
    (focusedWindow && hubWindows.includes(focusedWindow)
      ? focusedWindow
      : undefined) || hubWindows[0];
  const options: Electron.MessageBoxOptions = {
    type: 'question',
    buttons: ['Cancel', 'Quit'],
    defaultId: 1,
    cancelId: 0,
    title: 'Confirm Quit',
    message: 'Are you sure you want to quit?',
    detail: 'There may be agents or background tasks running.',
  };
  setShowQuitConfirmation(false);
  if (win) {
    void dialog.showMessageBox(win, options).then((result) => {
      if (result.response === 1) {
        // Quit - this will retrigger 'before-quit'
        app.quit();
      }
    });
  }
});

app.on('will-quit', () => {
  traySettingSub?.dispose?.();
  traySettingSub = undefined;
  computerTrayActiveSub?.();
  computerTrayActiveSub = undefined;
  mendelFocusSub?.();
  mendelFocusSub = undefined;
  browserViewerStorageSub?.dispose();
  browserViewerStorageSub = undefined;
  mendelFlagSync?.dispose();
  shutdownScriptJail();
});

/**
 * Fired when the app is re-activated (e.g. clicking the dock icon on macOS).
 * Re-opens a window if none are currently open.
 */
app.on('activate', () => {
  // On Mac, re-open a window when the user clicks the dock
  // icon and no windows are open.
  if (!HEADLESS && getHubWindows().length === 0) {
    const entryUrl = resolveLocalHubEntryUrl();
    if (entryUrl) {
      createWindow(entryUrl, storageManager);
    }
  }
});
