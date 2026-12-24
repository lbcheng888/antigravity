/** One SshConnection and one window per SSH host. */
import {
  app,
  type BaseWindow,
  BrowserWindow,
  dialog,
  type MessageBoxOptions,
  net,
  powerMonitor,
  session,
  type WebContents,
} from 'electron';
import log from 'electron-log/main';
import type { LogMessage } from 'electron-log';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { openExternalSafely } from '../externalUrl';
import { electronNodeBinary } from '../nodeWrapper';
import { getAppDataDirName } from '../paths';
import {
  createWindow,
  getLastFocusedLocalHubWindow,
  isLightTheme,
  resolveHubWindowFromWebContents,
  type WindowStorageManager,
} from '../utils';
import type { WindowState } from '../windowState';
import type { BootstrapDisplace } from './bootstrapScript';
import {
  ConnectionInputs,
  type ConnectionInputsApp,
} from './connectionInputs';
import {
  type DisconnectedPage,
  showDisconnectedPage,
} from './disconnectedPage';
import { HostQuestions } from './hostQuestions';
import {
  installRemoteSidecarProtocol,
  type RemoteSidecarRoutes,
} from './remoteSidecars';
import {
  hardenRemoteSession,
  hardenRemoteWindow,
  isRemoteContents,
  type RemoteContentsLike,
  remoteNavigationPolicy,
} from './remoteWindowSecurity';
import {
  SSH_LS_REMOTE_PATH_ENV,
  SSH_LS_VERSION_ENV,
} from './serverArtifacts';
import { isNewerRelease } from './serverVersion';
import {
  authSuccessUrl,
  isOAuthSuccessLink,
  protocolSchemeFor,
  SIGN_IN_RETURN_MS,
} from './signInReturn';
import { redirectsToLocalNetwork } from './signInUrls';
import {
  type AskpassAnswer,
  canPrompt,
} from './sshAskpass';
import {
  SSH_INTENT_CHANNEL,
  type SshBridgeBackend,
  type SshChooseConfigFileResult,
  type SshConnectBackendOptions,
  type SshConnectResult,
  type SshIntent,
  type SshListHostsOptions,
  type SshListHostsResult,
  type SshState,
} from './sshBridge';
import {
  listSshConfigHosts,
  resolveSshConfigFile,
  sshConfigFileProblem,
} from './sshConfigHosts';
import {
  describeStatus,
  SIGN_IN_CALLBACK_TTL_MS,
  SshConnection,
  type SshSession,
  toRemoteError,
} from './sshConnection';
import { hostIdFor, parseSshDestination } from './sshDestination';
import {
  codeAndLogs,
  detailOf,
  explanationOf,
  userMessage,
} from './sshErrorText';
import {
  type AskOnWindowPrompt,
  askOnWindow,
  destroyPromptWindows,
  sshMarksHostPrompts,
} from './sshPrompts';
import {
  RecentSshHosts,
  type RecentSshHostsStorage,
} from './sshRecentHosts';
import { openTransport, routeSessionThroughSsh } from './transport';
import { RemoteError, sanitizeRemoteText } from './types';
import {
  registerRemoteWindow,
  remoteBackendOf,
  remoteBackendOfWindow,
  windowsForHost,
} from './windowBackends';

const DEV_OVERRIDE_ENVS = [
  'ANTIGRAVITY_SSH_BIN',
  SSH_LS_VERSION_ENV,
  SSH_LS_REMOTE_PATH_ENV,
];

/** 781 s of back-off; ~20 min if every attempt hits ssh's 15 s timeout. */
const MAX_RECONNECT_ATTEMPTS = 30;
/** Doubles after each automatic reconnect, up to the max. */
const FIRST_RECONNECT_DELAY_MS = 1000;
const MAX_RECONNECT_DELAY_MS = 30000;
/** A session up this long gives the next drop a new reconnect budget. */
const STABLE_SESSION_MS = 60000;
/**
 * Automatic reconnects that land on another machine of a pool sharing the
 * home (the server's lease is live there) stop after this many: the next
 * pick may be the machine that runs it, but it needn't ever be.
 */
const POOL_RECONNECT_ATTEMPTS = 5;
/**
 * After the computer wakes, how long each session gets to answer through its
 * tunnel. Wi-Fi is usually back within it; ssh's ServerAlive takes ~45 s.
 */
const RESUME_CHECK_TIMEOUT_MS = 8000;
/** SSH sign-ins kept awaiting their link back (takeSignInReturn). */
export const MAX_PENDING_SIGN_IN_RETURNS = 8;
const MAX_PAGE_DETAIL_CHARS = 300;
/** The pinned shape of an organization sign-in's provider_name. */
const WORKFORCE_PROVIDER_RE =
  /^locations\/global\/workforcePools\/([^/]+)\/providers\/([^/]+)$/;

export interface RemoteManagerDeps extends ConnectionInputsApp {
  mainStorage: RecentSshHostsStorage & WindowStorageManager;
  openLocalWindow: () => void;
  onWindowOpened?: (
    win: BrowserWindow,
    host: { host: string; configFile?: string },
  ) => void;
}

export interface RestoreWindowOptions {
  configFile?: string;
  bounds?: Partial<WindowState>;
  inactive?: boolean;
}

interface ServerIdentity {
  version: string;
  pid: number;
}

interface HostQuestionState {
  key: string;
  answer: Promise<boolean | undefined>;
  close: AbortController;
}

interface ConnectAttempt {
  session: Promise<SshSession>;
  attachOnly: boolean;
  promptParents?: BaseWindow[];
  displace?: BootstrapDisplace;
}

interface HostEntry {
  hostId: string;
  destination: string;
  configFile: string | undefined;
  label: string;
  statusListeners: Set<(text: string) => void>;
  attempt?: ConnectAttempt;
  connection?: SshConnection;
  session?: SshSession;
  reconnectTimer?: ReturnType<typeof setTimeout>;
  reconnectAttempts: number;
  poolMisses: number;
  lastServerPid?: number;
  question?: HostQuestionState;
  connectedAt: number;
  disposed: boolean;
  stopPhase?: 'asking' | 'stopping';
  blockedRequests: number;
}

interface ConnectAndOpenWindowOptions {
  onStatus?: (text: string) => void;
  configFile?: string;
  promptParent?: BaseWindow;
}

interface ConnectEntryOptions {
  onStatus?: (text: string) => void;
  attachOnly?: boolean;
  promptParent?: BaseWindow;
  displace?: BootstrapDisplace;
}

export class RemoteManager implements SshBridgeBackend {
  private readonly hosts = new Map<string, HostEntry>();
  /** Teardowns in flight, for disposeAll(). */
  private readonly disposals = new Set<Promise<void>>();
  /** Windows showing a sheet from showSheet(). */
  private readonly openSheets = new WeakSet<BaseWindow>();
  /**
   * Each window's prompts, one at a time, keyed by the window. The windows
   * reopened at startup also take turns with each other (keyed by
   * `reopening`): one shown while the user types into another would take the
   * focus, and the rest of a password with it. No chain holds an answer.
   */
  private readonly promptChains = new WeakMap<object, Promise<void>>();
  /** Windows reopened at startup, until their first connect settles. */
  private readonly reopening = new WeakSet<BaseWindow>();
  /** Prompt parents that started to close: no prompt goes there any more. */
  private readonly closingWindows = new WeakSet<BaseWindow>();
  /** Prompt parents whose 'close' adds them to closingWindows. */
  private readonly watchedParents = new WeakSet<BaseWindow>();
  /** Each window's latest intent from connect(), until its page takes it. */
  private readonly pendingIntents = new WeakMap<WebContents, SshIntent>();
  /**
   * SSH windows' sign-ins awaiting their link back (takeSignInReturn), oldest
   * first, timed by performance.now(): a clock that goes back can't age them.
   */
  private signInReturns: Array<{ hostId: string; at: number }> = [];
  /**
   * Every sheet on an SSH window goes through it, one at a time; the host's
   * questions (e.g. a sign-in) also take no answer as they show.
   */
  readonly hostQuestions = new HostQuestions({
    isClosing: (win) => this.closingWindows.has(win),
  });
  /**
   * Each host's answer to its microphone question (true: Allow), until the
   * app quits. No answer (e.g. a click within the arming time) isn't kept.
   */
  private readonly microphoneAnswers = new Map<string, boolean>();
  /** Each host's open microphone question: requests meanwhile share it. */
  private readonly microphoneQuestions = new Map<string, Promise<boolean>>();
  /**
   * After the computer wakes: a waiting automatic reconnect runs now, with
   * its back-off started over, and each session must answer through its
   * tunnel within RESUME_CHECK_TIMEOUT_MS, else it's dropped and reconnected
   * like any drop.
   */
  private readonly onResume = (): void => {
    for (const entry of this.hosts.values()) {
      if (entry.disposed || entry.attempt) {
        continue;
      }
      if (entry.reconnectTimer !== undefined) {
        // A wake is a new network: if Wi-Fi isn't back yet, retry soon.
        entry.reconnectAttempts = 0;
        this.reconnectNow(entry);
        continue;
      }
      const conn = entry.connection;
      if (!conn || !entry.session) {
        continue;
      }
      void conn
        .isResponsive(RESUME_CHECK_TIMEOUT_MS)
        .then((responsive) => {
          // A drop meanwhile was handled: onDisconnected ignores this one.
          if (!responsive) {
            this.onDisconnected(
              entry,
              conn,
              new RemoteError(
                'CONNECTION_CLOSED',
                `${entry.label} didn't answer after this computer woke up.`,
                { retryable: true },
              ),
            );
          }
        })
        .catch((err: unknown) => {
          log.warn(
            `[SSH] Could not check ${entry.label} after waking:`,
            err,
          );
        });
    }
  };
  private readonly recentHosts: RecentSshHosts;
  private readonly inputs: ConnectionInputs;

  constructor(private readonly deps: RemoteManagerDeps) {
    this.recentHosts = new RecentSshHosts(deps.mainStorage);
    this.inputs = new ConnectionInputs(deps);
    for (const name of DEV_OVERRIDE_ENVS) {
      if (process.env[name]) {
        log.warn(`[SSH] ${name} is set; using it for SSH connections.`);
      }
    }
  }

  /** The plugin:// routes of `sender`'s session, while it's up. */
  sidecarRoutesFor(sender: WebContents): RemoteSidecarRoutes | undefined {
    const own = remoteBackendOf(sender);
    const connection = own && this.hosts.get(own.hostId)?.connection;
    return connection?.sidecarFetch ? connection.sidecars : undefined;
  }

  /**
   * Opens a web URL off the local network (openRemoteUrl checked it) that an
   * SSH window asked to open: through its host's connection, which relays
   * sign-in callbacks to the host.
   */
  openUrlFrom(sender: WebContents, url: string): void {
    const own = remoteBackendOf(sender);
    if (own) {
      this.openUrlForHost(own.hostId, url);
    } else {
      this.openUnrelayed(url);
    }
  }

  private openUrlForHost(hostId: string, url: string): void {
    const entry = this.hosts.get(hostId);
    const connection = entry?.session && !entry.disposed && entry.connection;
    if (connection) {
      connection
        .openFromWindow(url)
        .catch((err: unknown) =>
          log.warn('[SSH] Could not open a link from an SSH window:', err),
        );
    } else {
      this.openUnrelayed(url);
    }
  }

  /** With no connection to relay a sign-in's callback to its host. */
  private openUnrelayed(url: string): void {
    if (redirectsToLocalNetwork(new URL(url))) {
      // Its code would reach whatever listens on that port here.
      log.warn(
        `[SSH] Not opening a sign-in from an SSH window with no connection: ${sanitizeRemoteText(new URL(url).origin, 200)}.`,
      );
    } else {
      void openExternalSafely(url, 'unconfirmed');
    }
  }

  getState(sender: WebContents): SshState {
    // Remote-served content learns only whether its own host is connected,
    // and no laptop paths.
    const own = remoteBackendOf(sender);
    const remote = isRemoteContents(sender);
    const connected = [...this.hosts.values()]
      .filter((e) => !e.disposed && e.session)
      .filter((e) => !remote || e.hostId === own?.hostId);
    return {
      currentHost: own?.label ?? null,
      connectedHosts: connected.map((e) => e.label),
      connected: connected.map((e) =>
        remote || e.configFile === undefined
          ? { host: e.label }
          : { host: e.label, configFile: e.configFile },
      ),
    };
  }

  async listHosts({
    configFile,
  }: SshListHostsOptions = {}): Promise<SshListHostsResult> {
    // A chosen file replaces the default ones, as with ssh -F.
    const found =
      configFile === undefined
        ? listSshConfigHosts()
        : resolveSshConfigFile(configFile).then((configPath) =>
            configPath === undefined
              ? listSshConfigHosts()
              : listSshConfigHosts({ configPath, systemConfigPath: null }),
          );
    const [configHosts, { recent, recentHosts, recentConfigFiles }] =
      await Promise.all([found, this.recentHosts.list()]);
    return { configHosts, recent, recentHosts, recentConfigFiles };
  }

  async forgetRecentHost({
    host,
    configFile,
  }: {
    host: string;
    configFile?: string;
  }): Promise<void> {
    await this.recentHosts.forget(host, configFile);
    // So its next mic request asks again.
    this.forgetMicrophoneAnswer(host, configFile);
  }

  async connect(
    sender: WebContents,
    host: string,
    onProgress: (message: string) => void,
    { intent, configFile }: SshConnectBackendOptions = {},
  ): Promise<SshConnectResult> {
    const label = host.trim();
    try {
      // Only a window that's already open takes the intent: a window this
      // connect opens just opens on the host, with no folder picker.
      const openBefore = new Set(BrowserWindow.getAllWindows());
      const win = await this.connectAndOpenWindow(host, {
        onStatus: onProgress,
        configFile:
          configFile === undefined
            ? undefined
            : await resolveSshConfigFile(configFile),
        promptParent: resolveHubWindowFromWebContents(sender),
      });
      if (intent && openBefore.has(win)) {
        // Kept across reloads: the toolkit may subscribe only after sign-in.
        this.pendingIntents.set(win.webContents, intent);
        if (!win.webContents.isLoadingMainFrame()) {
          win.webContents.send(SSH_INTENT_CHANNEL);
        }
      }
      return { ok: true };
    } catch (err: unknown) {
      const remoteErr = toRemoteError(err);
      this.logError(remoteErr, label, 'SSH connection failed');
      return {
        ok: false,
        code: remoteErr.code,
        message: userMessage(remoteErr, label),
      };
    }
  }

  /** A file picker on `sender`'s window, in ~/.ssh: see SshBridgeBackend. */
  async chooseConfigFile(
    sender: WebContents,
  ): Promise<SshChooseConfigFileResult | null> {
    const parent = resolveHubWindowFromWebContents(sender);
    if (!parent) {
      return null;
    }
    const sshDir = path.join(os.homedir(), '.ssh');
    let defaultPath = (await fs.promises.stat(sshDir).catch(() => undefined))
      ? sshDir
      : os.homedir();
    for (;;) {
      const { canceled, filePaths } = await dialog.showOpenDialog(parent, {
        title: 'Choose an SSH config file',
        defaultPath,
        properties: ['openFile', 'showHiddenFiles'],
      });
      const [picked] = filePaths;
      if (canceled || picked === undefined) {
        return null;
      }
      // Said now, not when ssh refuses it (e.g. known_hosts, a sibling), with
      // listHosts() and connect()'s other checks.
      const name = path.basename(picked);
      const problem = await sshConfigFileProblem(picked);
      let refusal: { message: string; detail: string };
      if (problem) {
        refusal = {
          message: `${name} ${problem.what}`,
          detail: `${problem.why[0].toUpperCase()}${problem.why.slice(1)}. ${problem.fix}`,
        };
      } else {
        try {
          const configFile = await resolveSshConfigFile(picked);
          return configFile === undefined ? {} : { configFile };
        } catch (err: unknown) {
          if (!(err instanceof RemoteError)) {
            throw err;
          }
          refusal = {
            message: `${name} can't be the SSH config file`,
            detail: err.message,
          };
        }
      }
      // It may have closed while the file was read.
      if (parent.isDestroyed()) {
        return null;
      }
      const { response } = await dialog.showMessageBox(parent, {
        type: 'warning',
        title: 'Choose another SSH config file',
        ...refusal,
        buttons: ['Choose Another File…', 'Cancel'],
        defaultId: 0,
        cancelId: 1,
        noLink: true,
      });
      if (response !== 0 || parent.isDestroyed()) {
        return null;
      }
      defaultPath = path.dirname(picked);
    }
  }

  async stopServer(sender: WebContents): Promise<void> {
    const win = BrowserWindow.fromWebContents(sender);
    if (win) {
      await this.confirmAndStopServer(win);
    }
  }

  /** Restarts the host's server for `sender`'s SSH window, if connected. */
  async restartServerForWindow(sender: WebContents): Promise<void> {
    const own = remoteBackendOf(sender);
    const entry = own && this.hosts.get(own.hostId);
    const win = BrowserWindow.fromWebContents(sender);
    if (
      !entry ||
      !win ||
      win.isDestroyed() ||
      entry.disposed ||
      !entry.session ||
      entry.attempt ||
      entry.stopPhase
    ) {
      return;
    }
    await this.restartServer(entry, serverOf(entry.session), win);
  }

  openLocalWindow(): void {
    const win = getLastFocusedLocalHubWindow();
    if (!win) {
      this.deps.openLocalWindow();
      return;
    }
    if (win.isMinimized()) {
      win.restore();
    }
    win.show();
    win.focus();
  }

  /** For --ssh-host: connects, or explains the failure in a sheet on `parent`. */
  async openFromCommandLine(host: string, parent: BaseWindow): Promise<void> {
    const label = host.trim();
    try {
      await this.connectAndOpenWindow(host, {
        onStatus: (text) => log.info(`[SSH] ${text}`),
        promptParent: parent,
      });
    } catch (err: unknown) {
      const remoteErr = toRemoteError(err);
      if (remoteErr.code === 'CANCELLED') {
        return; // E.g. quitting.
      }
      this.logError(remoteErr, label, 'SSH connection failed');
      const detail = detailOf(remoteErr, label);
      await this.showSheet(parent, {
        type: 'error',
        title: 'SSH connection failed',
        message: explanationOf(remoteErr, label),
        detail: [detail, codeAndLogs(remoteErr)].filter(Boolean).join('\n'),
      });
    }
  }

  /**
   * For deep link `url` (main.ts): whether it is the sign-in success page's
   * link back after an SSH window's sign-in, so no local window comes up or
   * opens for it. That window comes up if the link came within
   * SIGN_IN_RETURN_MS; a later one (its browser prompt was left up), or one
   * whose window is gone, raises nothing. Once per sign-in, and within
   * SIGN_IN_CALLBACK_TTL_MS: a local window takes any other link.
   */
  takeSignInReturn(url: string): boolean {
    if (!isOAuthSuccessLink(url, protocolSchemeFor(app.getName()))) {
      return false;
    }
    const now = performance.now();
    this.signInReturns = this.signInReturns.filter(
      ({ at }) => now - at <= SIGN_IN_CALLBACK_TTL_MS,
    );
    // Each sign-in's link back takes one, the latest first.
    const pending = this.signInReturns.pop();
    if (!pending) {
      return false;
    }
    const age = now - pending.at;
    const [win] = windowsForHost(pending.hostId);
    if (age > SIGN_IN_RETURN_MS || !win || win.isDestroyed()) {
      return true;
    }
    // The app first: on Linux, app.focus() focuses its first visible window.
    app.focus({ steal: true });
    if (win.isMinimized()) {
      win.restore();
    }
    win.show();
    win.focus();
    return true;
  }

  /**
   * Reopens a window that was open on `host` when the app quit: at once, on
   * the Reconnecting page, then connects as the Disconnected page's Reconnect
   * does (not attach-only, so it may start or replace the server). A failure
   * shows on the Disconnected page, never in a sheet. Returns the window.
   */
  restoreWindow(
    host: string,
    { configFile, bounds, inactive }: RestoreWindowOptions = {},
  ): BrowserWindow {
    const entry = this.entryFor(host, configFile);
    const [existing] = windowsForHost(entry.hostId);
    if (existing) {
      return existing;
    }
    const win = this.openWindow(entry, 'about:blank', bounds, inactive);
    if (entry.session) {
      // Connected meanwhile: its session, as onConnected loads it.
      void this.loadSession(entry, entry.session, win);
    } else {
      this.reopening.add(win);
      this.reconnect(entry.hostId, entry.label, entry.configFile, win)
        .finally(() => this.reopening.delete(win))
        .catch((err: unknown) =>
          log.error(`[SSH] Could not reconnect to ${entry.label}:`, err),
        );
    }
    return win;
  }

  takeIntent(sender: WebContents): SshIntent | undefined {
    const intent = this.pendingIntents.get(sender);
    this.pendingIntents.delete(sender);
    return intent;
  }

  /** Connects to `input`, then focuses the host's window or opens one. */
  private async connectAndOpenWindow(
    input: string,
    { onStatus, configFile, promptParent }: ConnectAndOpenWindowOptions = {},
  ): Promise<BrowserWindow> {
    const entry = this.entryFor(input, configFile);
    let sshSession: SshSession;
    try {
      sshSession = await this.connectOrTakeOver(entry, {
        onStatus,
        promptParent,
      });
      // Only here, where the user connects (the picker, --ssh-host):
      // Reconnect, a window restored at startup and automatic reconnects
      // leave a host the user removed from Recent out of it.
      this.recentHosts.remember(entry.label, entry.configFile);
    } catch (err: unknown) {
      // Forget a host that never connected, so its next spelling starts over.
      if (
        !entry.attempt &&
        !entry.session &&
        !entry.question &&
        windowsForHost(entry.hostId).length === 0
      ) {
        void this.disposeHost(entry);
      }
      throw err;
    }
    if (entry.disposed) {
      throw new RemoteError('CANCELLED', 'Connection cancelled.');
    }
    const win = await this.hostWindow(entry, sshSession);
    return win;
  }

  /** The host's window, focused, or a new one on the session. */
  private async hostWindow(
    entry: HostEntry,
    sshSession: SshSession,
  ): Promise<BrowserWindow> {
    const [existing] = windowsForHost(entry.hostId);
    if (existing) {
      return focused(existing);
    }
    let url: string | undefined;
    let failed: RemoteError | undefined;
    try {
      url = await this.uiUrl(entry, sshSession);
    } catch (err: unknown) {
      failed = toRemoteError(err);
      if (failed.code === 'CANCELLED') {
        throw failed;
      }
    }
    if (entry.disposed) {
      throw new RemoteError('CANCELLED', 'Connection cancelled.');
    }
    // Another connect that joined may have opened it meanwhile.
    const [opened] = windowsForHost(entry.hostId);
    if (opened) {
      return focused(opened);
    }
    // Opened without a token too: it says why, and the session stays, so
    // its page can mint again (Reconnect) or stop the server.
    const win = this.openWindow(entry, url ?? 'about:blank');
    if (failed) {
      this.failLoad(entry, sshSession, win, failed);
    }
    return win;
  }

  /**
   * connectEntry, offering on its prompt parent to take the server over when
   * another host that shares the home directory runs it.
   */
  private async connectOrTakeOver(
    entry: HostEntry,
    options: ConnectEntryOptions,
  ): Promise<SshSession> {
    try {
      return await this.connectEntry(entry, options);
    } catch (err: unknown) {
      const { code, otherHost } = toRemoteError(err);
      const parent = options.promptParent;
      if (
        code !== 'SHARED_HOME_UNSUPPORTED' ||
        !otherHost ||
        !parent ||
        entry.disposed
      ) {
        throw err;
      }
      const { host, pid } = otherHost;
      const displace: BootstrapDisplace = {
        kind: 'takeOver',
        server: { host, pid },
      };
      const onHostWindow = windowsForHost(entry.hostId).includes(
        parent as BrowserWindow,
      );
      const yes = await this.askOnce(
        entry,
        displace,
        parent,
        takeOverSheet(entry, otherHost, onHostWindow),
      );
      if (entry.disposed) {
        throw new RemoteError('CANCELLED', 'Connection cancelled.');
      }
      // Another connect reached the server meanwhile (that closed the sheet).
      if (entry.session) {
        return entry.session;
      }
      if (!yes) {
        throw err;
      }
      return await this.connectEntry(entry, { ...options, displace });
    }
  }

  /**
   * Whether to stop that server for ours, asked on `win` as a host question
   * (armed, after the window's other sheets) once for every caller that hits
   * it. Undefined: no answer (see HostQuestions.ask), e.g. a session or the
   * host's disposal closed it.
   */
  private askOnce(
    entry: HostEntry,
    displace: BootstrapDisplace,
    win: BaseWindow,
    options: MessageBoxOptions,
  ): Promise<boolean | undefined> {
    const key = displaceKey(displace);
    if (entry.question?.key === key) {
      return entry.question.answer;
    }
    // One about another server is moot now.
    entry.question?.close.abort();
    const close = new AbortController();
    const signal = close.signal;
    const answer = this.hostQuestions
      .ask(win as BrowserWindow, { ...options, signal })
      .then(
        (box) => (box ? box.response === 0 : undefined),
        (err: unknown) => {
          log.warn(`[SSH] Could not ask "${options.title}":`, err);
          return undefined;
        },
      );
    const question: HostQuestionState = { key, answer, close };
    entry.question = question;
    void answer.finally(() => {
      if (entry.question === question) {
        entry.question = undefined;
      }
    });
    return answer;
  }

  /** The host's session: connects, or joins the connect in flight. */
  private async connectEntry(
    entry: HostEntry,
    {
      onStatus,
      attachOnly = false,
      promptParent,
      displace,
    }: ConnectEntryOptions = {},
  ): Promise<SshSession> {
    if (entry.session) {
      return entry.session;
    }
    if (onStatus) {
      entry.statusListeners.add(onStatus);
    }
    try {
      const attempt = this.joinAttempt(
        entry,
        attachOnly,
        canPrompt() ? promptParent : undefined,
        displace,
      );
      try {
        return await attempt.session;
      } catch (err: unknown) {
        // It failed, but an attempt that may start or ask took over.
        if (entry.attempt && entry.attempt !== attempt) {
          return await this.connectEntry(entry, { attachOnly, promptParent });
        }
        throw err;
      }
    } finally {
      if (onStatus) {
        entry.statusListeners.delete(onStatus);
      }
    }
  }

  /**
   * The connect in flight, or a new one: a full connect extends an attach,
   * and one that can prompt extends one that can't.
   */
  private joinAttempt(
    entry: HostEntry,
    attachOnly: boolean,
    promptParent: BaseWindow | undefined,
    displace: BootstrapDisplace | undefined,
  ): ConnectAttempt {
    if (promptParent && !this.watchedParents.has(promptParent)) {
      // Also before askOn picks it, e.g. while ssh -V runs.
      this.watchedParents.add(promptParent);
      promptParent.once('close', () => this.closingWindows.add(promptParent));
    }
    // Stopping a server is its own run, which only one for the same joins.
    const current =
      !displace ||
      (entry.attempt?.displace &&
        displaceKey(entry.attempt.displace) === displaceKey(displace))
        ? entry.attempt
        : undefined;
    if (
      current &&
      (attachOnly || !current.attachOnly) &&
      (!promptParent || current.promptParents)
    ) {
      if (promptParent) {
        // The run's askOn reads this array: prompts move to the newest caller.
        current.promptParents?.push(promptParent);
      }
      return current;
    }
    const promptParents = promptParent && [promptParent];
    const session = current
      ? this.afterAttempt(entry, current, attachOnly, promptParents)
      : this.connectOnce(entry, attachOnly, promptParents, displace);
    const attempt: ConnectAttempt = {
      session: session.finally(() => {
        if (entry.attempt === attempt) {
          entry.attempt = undefined;
        }
      }),
      attachOnly,
      promptParents,
      displace,
    };
    entry.attempt = attempt;
    return attempt;
  }

  /**
   * Waits for `current`; connects again if it found no server and this may
   * start one, or if ssh needed to ask and only this can.
   */
  private async afterAttempt(
    entry: HostEntry,
    current: ConnectAttempt,
    attachOnly: boolean,
    promptParents: BaseWindow[] | undefined,
  ): Promise<SshSession> {
    try {
      return await current.session;
    } catch (err: unknown) {
      const { code, olderServer } = toRemoteError(err);
      const start =
        current.attachOnly &&
        !attachOnly &&
        (code === 'LS_STOPPED' || code === 'SERVER_TOO_OLD');
      const ask =
        promptParents &&
        !current.promptParents &&
        (code === 'AUTH_FAILED' || code === 'HOSTKEY_REJECTED');
      if (!start && !ask) {
        throw err;
      }
      const displace: BootstrapDisplace | undefined =
        code === 'SERVER_TOO_OLD' && olderServer
          ? { kind: 'replace', server: olderServer }
          : undefined;
      return await this.connectOnce(
        entry,
        attachOnly,
        promptParents,
        displace,
      );
    }
  }

  private async connectOnce(
    entry: HostEntry,
    attachOnly: boolean,
    promptParents: BaseWindow[] | undefined,
    displace: BootstrapDisplace | undefined,
  ): Promise<SshSession> {
    // In parallel: on the first connect each can take seconds.
    const [loginEnv, artifacts] = await Promise.all([
      this.inputs.loginShellEnv(),
      this.inputs.serverFor(attachOnly),
    ]);
    if (entry.disposed) {
      throw new RemoteError('CANCELLED', 'Connection cancelled.');
    }
    // ssh runs with it.
    const env: NodeJS.ProcessEnv = { ...process.env, ...loginEnv };
    // Off the prompt path: ssh -V runs while ssh starts.
    const hostPromptsMarked = promptParents
      ? sshMarksHostPrompts(env)
      : Promise.resolve(false);
    const conn = new SshConnection({
      destination: entry.destination,
      configFile: entry.configFile,
      label: entry.label,
      server: artifacts,
      attachOnly,
      displace,
      askpass: promptParents && {
        nodeBinary: electronNodeBinary(),
        // Awaited before askOn picks a window: askOnWindow runs on to its
        // close guard with nothing awaited.
        ask: async (prompt) =>
          this.askOn(promptParents, entry.label, {
            ...prompt,
            hostPromptsMarked: await hostPromptsMarked,
          }),
      },
      userDataDir: app.getPath('userData'),
      appDataDirName: getAppDataDirName(),
      createTransport: (socksPort) => openTransport(entry.hostId, socksPort),
      openExternal: (url) => openExternalSafely(url, 'unconfirmed'),
      confirmOrganizationSignIn: (provider, signal) =>
        this.confirmOrganizationSignIn(entry, provider, signal),
      confirmLoopbackSignIn: (origin, signal) =>
        this.confirmLoopbackSignIn(entry, origin, signal),
      // As after a local sign-in; its link back brings up this host's window.
      signInSuccessUrl: authSuccessUrl(protocolSchemeFor(app.getName())),
      onSignedIn: () => {
        const at = performance.now();
        this.signInReturns = [
          // A few at most: each needs its own sign-in, which asks first.
          ...this.signInReturns.slice(-(MAX_PENDING_SIGN_IN_RETURNS - 1)),
          { hostId: entry.hostId, at },
        ];
      },
      env,
      fetch: (url, init) => net.fetch(url, init),
      log: (line) => log.info(line),
    });
    // dispose() removes these listeners.
    conn.on('status', (text) => {
      for (const listener of entry.statusListeners) {
        listener(text);
      }
    });
    // No window, no dialog: an app-modal one would block every window.
    conn.on('signInError', (err) => {
      const [win] = windowsForHost(entry.hostId);
      if (win) {
        this.reportError(err, entry.label, 'Sign-in failed', win);
      } else {
        this.logError(err, entry.label, 'Sign-in failed');
      }
    });
    conn.on('disconnected', (err) => this.onDisconnected(entry, conn, err));
    entry.connection = conn;
    // A drop before the session is up fails this connect with its error.
    let dropped: RemoteError | undefined;
    conn.once('disconnected', (err) => (dropped = err));
    try {
      const sshSession = await conn.connect();
      if (entry.disposed || entry.connection !== conn) {
        throw new RemoteError('CANCELLED', 'Connection cancelled.');
      }
      const running = serverOf(sshSession);
      if (isNewerRelease(sshSession.expectedVersion, running.version)) {
        if (attachOnly) {
          log.info(
            `[SSH] ${entry.label} runs an older Antigravity server (${sanitizeRemoteText(running.version, 64)} < ${sshSession.expectedVersion}); skipping automatic attach.`,
          );
          throw new RemoteError('SERVER_TOO_OLD', '', { olderServer: running });
        }
        // This attempt already tried to replace the server; fail instead of looping.
        if (displace?.kind === 'replace') {
          throw new RemoteError(
            'SERVER_TOO_OLD',
            `${entry.label} is still running an older Antigravity server (${sanitizeRemoteText(running.version, 64)}) instead of ${sshSession.expectedVersion}.`,
            { explainsItself: true },
          );
        }
        log.info(
          `[SSH] ${entry.label} runs an older Antigravity server (${sanitizeRemoteText(running.version, 64)}); restarting it with ${sshSession.expectedVersion}.`,
        );
        entry.connection = undefined;
        this.trackDisposal(conn.dispose());
        return await this.connectOnce(entry, false, promptParents, {
          kind: 'replace',
          server: running,
        });
      }
      // Before any window loads: each connection has a new SOCKS port.
      await routeSessionThroughSsh(
        session.fromPartition(partitionFor(entry.hostId)),
        sshSession.socksPort,
      );
      if (entry.disposed || entry.connection !== conn) {
        throw new RemoteError('CANCELLED', 'Connection cancelled.');
      }
      if (dropped) {
        throw dropped;
      }
      this.onConnected(entry, sshSession);
      return sshSession;
    } catch (err: unknown) {
      if (entry.connection === conn) {
        entry.connection = undefined;
      }
      this.trackDisposal(conn.dispose());
      throw err;
    }
  }

  private onConnected(entry: HostEntry, sshSession: SshSession): void {
    entry.session = sshSession;
    entry.connectedAt = Date.now();
    entry.lastServerPid = sshSession.discovery.pid;
    entry.poolMisses = 0;
    // A question about the server that's up is moot now.
    entry.question?.close.abort();
    clearTimeout(entry.reconnectTimer); // E.g. connected from a local window.
    entry.reconnectTimer = undefined;
    log.info(`[SSH] Connected to ${entry.label} at ${sshSession.url}`);
    const running = sshSession.discovery.lsVersion;
    if (running !== sshSession.expectedVersion) {
      log.info(
        `[SSH] ${entry.label} runs Antigravity server ${sanitizeRemoteText(running, 64)}; this app uses ${sshSession.expectedVersion}.`,
      );
    }
    for (const win of windowsForHost(entry.hostId)) {
      void this.loadSession(entry, sshSession, win);
    }
  }

  /** Loads the session in `win`, unless a drop or another session came first. */
  private async loadSession(
    entry: HostEntry,
    sshSession: SshSession,
    win: BrowserWindow,
  ): Promise<void> {
    let url: string;
    try {
      url = await this.uiUrl(entry, sshSession);
    } catch (err: unknown) {
      this.failLoad(entry, sshSession, win, toRemoteError(err));
      return;
    }
    if (entry.session !== sshSession || win.isDestroyed()) {
      return;
    }
    // E.g. ERR_ABORTED: the window closed or navigated during the load.
    win
      .loadURL(url)
      .catch((err: unknown) =>
        log.warn(
          `[SSH] Could not load ${entry.label} in its window:`,
          withoutUiToken(err),
        ),
      );
  }

  /**
   * The session's URL for one load, with a one-time token (#t=) that the
   * page trades for the LS's CSRF token: then the LS gives the token to no
   * one who just loads its page. Without one (an older LS), the plain URL:
   * such an LS puts the token in the page.
   * @throws RemoteError CANCELLED once the session ended or another came;
   *   else why its server gave no token, twice in a row
   */
  private async uiUrl(
    entry: HostEntry,
    sshSession: SshSession,
  ): Promise<string> {
    const conn = entry.connection;
    const current = (): boolean =>
      !entry.disposed &&
      entry.connection === conn &&
      entry.session === sshSession;
    if (!conn || !current()) {
      throw new RemoteError('CANCELLED', 'Connection cancelled.');
    }
    let token: string | undefined;
    try {
      token = await conn.mintUiBootstrapToken();
    } catch (err: unknown) {
      // Once more, unless the session ended meanwhile.
      if (toRemoteError(err).code === 'CANCELLED' || !current()) {
        throw new RemoteError('CANCELLED', 'Connection cancelled.');
      }
      token = await conn.mintUiBootstrapToken();
    }
    if (token === undefined) {
      return sshSession.url;
    }
    // From the first token on, so a Hub without SSH windows logs as before.
    if (!log.hooks.includes(redactUiTokensInLog)) {
      log.hooks.push(redactUiTokensInLog);
    }
    return `${sshSession.url}#t=${encodeURIComponent(token)}`;
  }

  /**
   * Shows in `win` why it can't load the session (its server gave no UI
   * token). The session stays: the page's Reconnect mints again, and its Stop
   * Server stands in for the toolkit's Stop SSH Server, which can't load.
   */
  private failLoad(
    entry: HostEntry,
    sshSession: SshSession,
    win: BrowserWindow,
    err: RemoteError,
  ): void {
    // A drop or another session came first, and shows its own page.
    if (err.code === 'CANCELLED' || entry.session !== sshSession) {
      return;
    }
    this.logError(err, entry.label, 'Could not load its window');
    showDisconnectedPage(win, {
      state: 'disconnected',
      detail: userMessage(err, entry.label),
      canStop: true,
      label: entry.label,
      dark: !isLightTheme(),
    });
  }

  private openWindow(
    entry: HostEntry,
    initialUrl: string,
    initialState?: Partial<WindowState>,
    inactive = false,
  ): BrowserWindow {
    const partition = partitionFor(entry.hostId);
    // Windows outlive entries (Reconnect reuses them): look the host up by id.
    const { hostId, label, configFile } = entry;
    const current = (): HostEntry | undefined => {
      const e = this.hosts.get(hostId);
      return e && !e.disposed ? e : undefined;
    };
    const allowedOrigin = (): string | undefined => {
      const e = current();
      return e?.session ? new URL(e.session.url).origin : undefined;
    };
    let win: BrowserWindow | undefined;
    try {
      const ses = session.fromPartition(partition);
      hardenRemoteSession(ses, {
        allowedOrigin,
        onBlocked: (url) => this.logBlockedRequest(current() ?? entry, url),
        askMicrophone: (contents) => this.askMicrophone(hostId, label, contents),
        microphoneRefused: () => this.microphoneAnswers.get(hostId) === false,
      });
      // Sidecar UIs: the host's current session routes and fetches them.
      installRemoteSidecarProtocol(ses, () => current()?.connection);
      const created = createWindow(initialUrl, this.deps.mainStorage, {
        cascade: true,
        initialState,
        inactive,
        // Its own bounds are kept by sshWindowRestore: it mustn't set where
        // the local window opens next time.
        persistBounds: false,
        partition,
        titleSuffix: ` (SSH: ${label})`,
        additionalArguments: ['--agy-backend=ssh'],
        builtInBrowser: false,
        navigationPolicy: remoteNavigationPolicy(
          allowedOrigin,
          (action: 'reconnect' | 'stop' | 'minimize' | 'maximize' | 'close') => {
            switch (action) {
              case 'reconnect':
                this.reconnect(hostId, label, configFile, created).catch(
                  (err: unknown) =>
                    log.error(`[SSH] Could not reconnect to ${label}:`, err),
                );
                return;
              case 'stop':
                this.confirmAndStopServer(created).catch((err: unknown) =>
                  log.error(
                    `[SSH] Could not stop the server on ${label}:`,
                    err,
                  ),
                );
                return;
              case 'minimize':
                created.minimize();
                return;
              case 'maximize':
                if (created.isMaximized()) {
                  created.unmaximize();
                } else {
                  created.maximize();
                }
                return;
              case 'close':
                created.close();
                return;
              default: {
                const exhaustive: never = action;
                return exhaustive;
              }
            }
          },
          (url: string) => this.openUrlForHost(hostId, url),
        ),
        // A copy would be an unregistered window on the remote's URL.
        onNewWindow: () => this.deps.openLocalWindow(),
      });
      win = created;
      // Registered first: whatever fails next, it never passes for local.
      registerRemoteWindow(created, { kind: 'ssh', hostId, label });
      hardenRemoteWindow(created);
    } catch (err: unknown) {
      log.error(`[SSH] Could not open a window on ${label}:`, err);
      if (win && !win.isDestroyed()) {
        win.destroy();
      }
      // Nothing else would close a connection without windows.
      if (windowsForHost(hostId).length === 0) {
        void this.disposeHost(entry);
      }
      throw err;
    }
    const targetWin = win;
    const contents = win.webContents;
    contents.on(
      'did-fail-load',
      (_event, errorCode, errorDescription, validatedURL, isMainFrame) => {
        if (
          !isMainFrame ||
          errorCode === -3 ||
          validatedURL.startsWith('data:') ||
          !current()?.session
        ) {
          return;
        }
        showDisconnectedPage(targetWin, {
          state: 'disconnected',
          label,
          detail: `Could not load ${label} (${errorDescription || errorCode}).`,
          canStop: true,
          dark: !isLightTheme(),
        });
      },
    );
    contents.on('render-process-gone', (_event, { reason }) => {
      if (
        reason === 'clean-exit' ||
        reason === 'launch-failed' ||
        contents.isDestroyed?.() ||
        contents.getURL().startsWith('data:')
      ) {
        return;
      }
      showDisconnectedPage(targetWin, {
        state: 'disconnected',
        label,
        detail: `The window stopped unexpectedly (${reason}).`,
        canStop: Boolean(current()?.session),
        dark: !isLightTheme(),
      });
    });
    win.on('closed', () => {
      const e = current();
      if (e && windowsForHost(hostId).length === 0) {
        void this.disposeHost(e);
      }
    });
    log.info(`[SSH] Opened a window on ${label}.`);
    this.deps.onWindowOpened?.(win, { host: label, configFile });
    return win;
  }

  /** The Disconnected page's Reconnect button, in `win`. */
  private async reconnect(
    hostId: string,
    label: string,
    configFile: string | undefined,
    win: BrowserWindow,
  ): Promise<void> {
    if (windowsForHost(hostId).length === 0) {
      return;
    }
    const entry = this.hosts.get(hostId) ?? this.entryFor(label, configFile);
    if (entry.session) {
      // Up, but this window's load failed (no UI token), or connected
      // meanwhile (e.g. from a local window): load it again, newly minted.
      showDisconnectedPage(win, {
        state: 'connecting',
        label: entry.label,
        dark: !isLightTheme(),
      });
      await this.loadSession(entry, entry.session, win);
      return;
    }
    this.showPage(entry, { state: 'connecting' });
    // A replace or take-over stops the server, and its agents.
    const stopping = ['replacing', 'taking over'].map((s) =>
      describeStatus(s, entry.label),
    );
    try {
      // onConnected reloads the host's windows.
      await this.connectOrTakeOver(entry, {
        promptParent: win,
        onStatus: (text) => {
          if (stopping.includes(text)) {
            this.showPage(entry, { state: 'restarting' });
          }
        },
      });
    } catch (err: unknown) {
      const remoteErr = toRemoteError(err);
      // Cancelled by a teardown, not at a prompt.
      if (
        entry.disposed ||
        (remoteErr.code === 'CANCELLED' && !remoteErr.userCancelled)
      ) {
        return;
      }
      this.logError(remoteErr, entry.label, 'Reconnect failed');
      this.showPage(entry, {
        state: 'disconnected',
        detail: userMessage(remoteErr, entry.label),
      });
    }
  }

  /** Replaces the host's server with ours, the window showing progress. */
  private async restartServer(
    entry: HostEntry,
    server: ServerIdentity,
    win: BrowserWindow,
  ): Promise<void> {
    const old = entry.connection;
    // Detached first: its end is ours, not a drop to reconnect from.
    entry.connection = undefined;
    entry.session = undefined;
    if (old) {
      this.trackDisposal(old.dispose());
    }
    this.showPage(entry, { state: 'restarting' });
    try {
      // onConnected loads the new session in the host's windows.
      await this.connectEntry(entry, {
        promptParent: win,
        displace: { kind: 'replace', server },
      });
    } catch (err: unknown) {
      const remoteErr = toRemoteError(err);
      if (
        entry.disposed ||
        (remoteErr.code === 'CANCELLED' && !remoteErr.userCancelled)
      ) {
        return;
      }
      this.logError(remoteErr, entry.label, 'Restart failed');
      this.showPage(entry, {
        state: 'disconnected',
        detail: userMessage(remoteErr, entry.label),
      });
    }
  }

  /** Like Reconnect, but it only attaches, and retries network failures. */
  private reconnectLater(entry: HostEntry): void {
    clearTimeout(entry.reconnectTimer);
    // ±25%, so that clients a host blip dropped come back apart, not all at
    // once against sshd's MaxStartups.
    const delay =
      Math.min(
        FIRST_RECONNECT_DELAY_MS * 2 ** entry.reconnectAttempts,
        MAX_RECONNECT_DELAY_MS,
      ) *
      (0.75 + Math.random() / 2);
    entry.reconnectAttempts++;
    entry.reconnectTimer = setTimeout(() => this.reconnectNow(entry), delay);
  }

  /** reconnectLater's attempt, when its wait is over (or cut short). */
  private reconnectNow(entry: HostEntry): void {
    clearTimeout(entry.reconnectTimer);
    entry.reconnectTimer = undefined;
    this.connectEntry(entry, { attachOnly: true }).catch((err: unknown) => {
      const remoteErr = toRemoteError(err);
      // Cancelled by a teardown: the host was disposed (window closed, Stop,
      // or quit). A prompt's Cancel, in a connect it joined, shows.
      if (
        entry.disposed ||
        (remoteErr.code === 'CANCELLED' && !remoteErr.userCancelled)
      ) {
        return;
      }
      this.logError(remoteErr, entry.label, 'Reconnect failed');
      // Another machine sharing the home answered: its own budget, so that
      // the network's failures before it don't use it up.
      const miss = remoteErr.code === 'SHARED_HOME_UNSUPPORTED';
      if (miss) {
        entry.poolMisses++;
      }
      // It names another server than this window's: that one stopped, and
      // its agents with it (taken over from there).
      const moved =
        miss &&
        remoteErr.otherHost !== undefined &&
        remoteErr.otherHost.pid !== entry.lastServerPid;
      if (
        remoteErr.retryable &&
        entry.reconnectAttempts < MAX_RECONNECT_ATTEMPTS &&
        (!miss || entry.poolMisses < POOL_RECONNECT_ATTEMPTS)
      ) {
        if (moved) {
          this.showPage(entry, { state: 'connecting', serverStopped: true });
        }
        this.reconnectLater(entry);
      } else {
        this.showPage(entry, {
          state: 'disconnected',
          detail: userMessage(remoteErr, entry.label),
          serverStopped: remoteErr.code === 'LS_STOPPED' || moved,
        });
      }
    });
  }

  private onDisconnected(
    entry: HostEntry,
    conn: SshConnection,
    err: RemoteError,
  ): void {
    // Before the session is up, the connect in flight reports the drop.
    if (entry.connection !== conn || entry.disposed || !entry.session) {
      return;
    }
    log.warn(
      `[SSH] Lost connection to ${entry.label}: ${sanitizeRemoteText(err.message)}`,
    );
    entry.connection = undefined;
    entry.session = undefined;
    this.trackDisposal(conn.dispose());
    if (entry.stopPhase === 'stopping' && err.code === 'LS_STOPPED') {
      return; // The stop worked: confirmAndStopServer closes the windows.
    }
    if (windowsForHost(entry.hostId).length === 0) {
      void this.disposeHost(entry);
      return;
    }
    // A host that keeps dropping right after connecting gets no new budget.
    if (Date.now() - entry.connectedAt >= STABLE_SESSION_MS) {
      entry.reconnectAttempts = 0;
    }
    // Attach only: a server that went away may have been stopped on purpose.
    if (err.retryable && entry.reconnectAttempts < MAX_RECONNECT_ATTEMPTS) {
      this.showPage(entry, { state: 'connecting' });
      this.reconnectLater(entry);
      return;
    }
    this.showPage(entry, {
      state: 'disconnected',
      detail: sanitizeRemoteText(err.message, MAX_PAGE_DETAIL_CHARS),
      serverStopped: err.code === 'LS_STOPPED',
    });
  }

  private showPage(
    entry: HostEntry,
    page: Omit<DisconnectedPage, 'label' | 'dark'>,
  ): void {
    for (const win of windowsForHost(entry.hostId)) {
      showDisconnectedPage(win, {
        ...page,
        label: entry.label,
        dark: !isLightTheme(),
      });
    }
  }

  /** Confirms, stops the host's server and agents, and closes its windows. */
  private async confirmAndStopServer(win: BrowserWindow): Promise<void> {
    const info = remoteBackendOfWindow(win);
    const entry = info && this.hosts.get(info.hostId);
    if (!entry || entry.disposed || entry.stopPhase) {
      return;
    }
    // Checked after each await: a drop replaces it and takes its own path.
    const conn = entry.connection;
    if (!conn || !entry.session) {
      await this.tellNotConnected(win, entry.label);
      return;
    }
    entry.stopPhase = 'asking';
    let response: number;
    try {
      ({ response } = await this.hostQuestions.queue(win, async () => {
        // Cancel for a window that closed while earlier sheets were up.
        if (win.isDestroyed()) {
          return { response: 1, checkboxChecked: false };
        }
        return dialog.showMessageBox(win, {
          type: 'warning',
          buttons: ['Stop Server', 'Cancel'],
          defaultId: 1,
          cancelId: 1,
          title: 'Stop SSH server',
          message: `Stop the Antigravity server on ${entry.label}?`,
          detail:
            'Agents running on this host will stop and its window will close. ' +
            'The server starts again the next time you connect.',
          // A drop closes it as Cancel.
          signal: conn.closedSignal,
        });
      }));
    } finally {
      entry.stopPhase = undefined;
    }
    if (response !== 0 || entry.disposed) {
      return;
    }
    if (entry.connection !== conn) {
      await this.tellNotConnected(win, entry.label);
      return;
    }
    entry.stopPhase = 'stopping';
    try {
      await conn.stopRemoteServer();
    } catch (err: unknown) {
      // After a drop, its own path already reconnects or shows the page.
      if (!entry.disposed && entry.connection === conn) {
        this.reportError(
          err,
          entry.label,
          'Could not stop the SSH server',
          win,
        );
      }
      return;
    } finally {
      entry.stopPhase = undefined;
    }
    log.info(`[SSH] Stopped the remote server on ${entry.label}.`);
    const windows = windowsForHost(entry.hostId);
    // Dispose first, so nothing shows the Disconnected page for it.
    await this.disposeHost(entry);
    for (const w of windows) {
      if (!w.isDestroyed()) {
        w.close();
      }
    }
  }

  private tellNotConnected(win: BaseWindow, label: string): Promise<void> {
    return this.showSheet(win, {
      type: 'info',
      title: 'Stop SSH server',
      message: `Not connected to ${label}`,
      detail: 'Reconnect first, then stop its server.',
    });
  }

  /** Logs `err`, and shows it in a sheet on `parent` unless it's CANCELLED. */
  private reportError(
    err: unknown,
    label: string,
    title: string,
    parent: BaseWindow,
  ): void {
    const remoteErr = toRemoteError(err);
    if (remoteErr.code === 'CANCELLED') {
      return;
    }
    this.logError(remoteErr, label, title);
    void this.showSheet(parent, {
      type: 'error',
      title,
      message: detailOf(remoteErr, label),
      detail: codeAndLogs(remoteErr),
    });
  }

  /**
   * After the window's other sheets. One of these at a time per window, and
   * none queued behind it: a host can send errors endlessly.
   */
  private async showSheet(
    parent: BaseWindow,
    options: MessageBoxOptions,
  ): Promise<void> {
    if (parent.isDestroyed() || this.openSheets.has(parent)) {
      return;
    }
    this.openSheets.add(parent);
    try {
      await this.hostQuestions.queue(parent as BrowserWindow, async () => {
        if (!parent.isDestroyed()) {
          await dialog.showMessageBox(parent, options);
        }
      });
    } catch (err: unknown) {
      log.warn(`[SSH] Could not show "${options.title}":`, err);
    } finally {
      this.openSheets.delete(parent);
    }
  }

  /**
   * ssh's prompt on the newest open window of `parents` as its turn comes,
   * after that window's earlier ones, and for a window reopened at startup
   * after the other reopened windows' too; Cancel if none is open.
   */
  private askOn(
    parents: BaseWindow[],
    label: string,
    prompt: AskOnWindowPrompt,
  ): Promise<AskpassAnswer> {
    const newest = (): BaseWindow | undefined =>
      [...parents]
        .reverse()
        .find((w) => !w.isDestroyed() && !this.closingWindows.has(w));
    const parent = newest();
    if (!parent) {
      return Promise.resolve({ kind: 'cancel' });
    }
    const closing = (): void => {
      this.closingWindows.add(parent);
    };
    parent.once('close', closing);
    const turns: object[] = parents.some((w) => this.reopening.has(w))
      ? [parent, this.reopening]
      : [parent];
    // Picked again at its turn (the window may be closing or gone, or a
    // caller joined); a prompt that moves frees its slots first.
    const shown = Promise.all(
      turns.map((t) => this.promptChains.get(t)),
    ).then(() =>
      newest() === parent ? askOnWindow(parent, label, prompt) : null,
    );
    const done = (): void => undefined;
    for (const turn of turns) {
      this.promptChains.set(turn, shown.then(done, done));
    }
    return shown
      .then((answer) => answer ?? this.askOn(parents, label, prompt))
      .finally(() => parent.off('close', closing));
  }

  private logError(err: RemoteError, label: string, title: string): void {
    log.error(
      `[SSH] ${label}: ${title}: ${err.code} ${sanitizeRemoteText(err.message)}`,
    );
  }

  /**
   * Forgets the user's microphone answer for a host, so its next request
   * asks again: for the host picker's Forget host.
   */
  private forgetMicrophoneAnswer(host: string, configFile?: string): void {
    try {
      // As entryFor() keys the host.
      this.microphoneAnswers.delete(
        hostIdFor(parseSshDestination(host).destination, configFile),
      );
    } catch {
      // No host this app could have connected to: no answer.
    }
  }

  /**
   * Whether `contents`' host may use the microphone (a getUserMedia for it
   * alone, from that window's own page): asks once per host, on that window
   * while it's focused, as a host question. False for no, or no answer.
   */
  private askMicrophone(
    hostId: string,
    label: string,
    contents: RemoteContentsLike,
  ): Promise<boolean> {
    const known = this.microphoneAnswers.get(hostId);
    if (known !== undefined) {
      return Promise.resolve(known);
    }
    const open = this.microphoneQuestions.get(hostId);
    if (open) {
      return open;
    }
    const win = BrowserWindow.fromWebContents(contents as WebContents);
    // The page decides when it asks: never while you're in another window.
    if (!win || win.isDestroyed() || !win.isFocused()) {
      return Promise.resolve(false);
    }
    const question = this.hostQuestions
      .ask(win, {
        type: 'question',
        buttons: ['Allow', "Don't Allow"],
        // The host decides when this shows: a Return meant for it mustn't allow.
        defaultId: 1,
        cancelId: 1,
        noLink: true,
        title: 'Microphone access',
        message: `Allow ${label} to use your microphone?`,
        detail:
          `The page in this window comes from ${label}. If you allow it, that ` +
          "host can use this computer's microphone for voice whenever one of " +
          'its windows is open. Antigravity asks again after you quit it.',
        signal: this.hosts.get(hostId)?.connection?.closedSignal,
      })
      .then(
        (answer) => {
          if (answer === undefined) {
            return false; // No answer: nothing to remember.
          }
          const allowed = answer.response === 0;
          this.microphoneAnswers.set(hostId, allowed);
          return allowed;
        },
        () => false,
      )
      .finally(() => this.microphoneQuestions.delete(hostId));
    this.microphoneQuestions.set(hostId, question);
    return question;
  }

  /** Unlike Google's, its IdP may sign in without a click, for the host. */
  private async confirmOrganizationSignIn(
    entry: HostEntry,
    provider: string, // Pinned by SshConnection to a workforce provider.
    signal: AbortSignal,
  ): Promise<boolean> {
    const [parent] = windowsForHost(entry.hostId);
    // No window, no question: an app-modal one would block every window.
    if (entry.disposed || !parent) {
      return false;
    }
    const names = WORKFORCE_PROVIDER_RE.exec(provider);
    const answer = await this.hostQuestions.ask(parent, {
      type: 'question',
      buttons: ['Sign In', 'Cancel'],
      // The host decides when this shows: a Return meant for it mustn't accept.
      defaultId: 1,
      cancelId: 1,
      title: 'Sign in',
      message: `Sign in to your organization for ${entry.label}?`,
      detail:
        'Continue only if you just chose to sign in with your organization ' +
        `in this window. ${entry.label} will get access to your ` +
        "organization's Google Cloud account.\n" +
        (names
          ? `Workforce pool: ${names[1]}  Provider: ${names[2]}`
          : `Identity provider: ${provider}`),
      // Closes with its connection: a later yes would open nothing.
      signal,
    });
    return answer?.response === 0;
  }

  /**
   * Before a sign-in the host's window opened (e.g. a plugin's) sends its
   * callback to the host: the host's own loopback gets the code, so a host
   * that opened it unasked would get an account the user once allowed.
   */
  private async confirmLoopbackSignIn(
    entry: HostEntry,
    origin: string, // An https origin, checked by SshConnection.
    signal: AbortSignal,
  ): Promise<boolean> {
    const [parent] = windowsForHost(entry.hostId);
    // No window, no question: an app-modal one would block every window.
    if (entry.disposed || !parent) {
      return false;
    }
    const answer = await this.hostQuestions.ask(parent, {
      type: 'question',
      buttons: ['Continue', 'Cancel'],
      // The host decides when this shows: a Return meant for it mustn't accept.
      defaultId: 1,
      cancelId: 1,
      title: 'Sign in',
      message: `Finish this sign-in on ${entry.label}?`,
      detail:
        `Continue only if you just chose to sign in from the ${entry.label} ` +
        'window. Your browser opens the sign-in page; once you sign in, ' +
        `${entry.label} gets access to that account.\n` +
        `Sign-in page: ${sanitizeRemoteText(new URL(origin).host, 200)}`,
      signal,
    });
    return answer?.response === 0;
  }

  private logBlockedRequest(entry: HostEntry, url: string): void {
    const n = ++entry.blockedRequests;
    if (n <= 20 || n % 100 === 0) {
      let where = url;
      try {
        const u = new URL(url);
        where = `${u.protocol}//${u.host}`;
      } catch {
        // Keep the raw (sanitized) text.
      }
      log.warn(
        `[SSH] Blocked a request from the ${entry.label} window to ${sanitizeRemoteText(where, 200)} (${n} so far).`,
      );
    }
  }

  private entryFor(input: string, configFile?: string): HostEntry {
    const { destination } = parseSshDestination(input);
    const label = input.trim();
    const hostId = hostIdFor(destination, configFile);
    let entry = this.hosts.get(hostId);
    if (!entry || entry.disposed) {
      entry = {
        hostId,
        destination,
        configFile,
        label,
        statusListeners: new Set(),
        reconnectAttempts: 0,
        poolMisses: 0,
        connectedAt: 0,
        disposed: false,
        blockedRequests: 0,
      };
      this.hosts.set(hostId, entry);
      // Wakes matter from the first host on. Electron makes its power monitor
      // on the first listener, with an OS sleep hook (on Linux, a logind
      // inhibitor), so a Hub that never uses SSH gets none.
      if (!powerMonitor.listeners('resume').includes(this.onResume)) {
        powerMonitor.on('resume', this.onResume);
      }
    }
    return entry;
  }

  /**
   * Marks every host closed (window closes and drops then do nothing) and
   * signals ssh, then waits for it. On quit, call it before destroying windows.
   */
  async disposeAll(): Promise<void> {
    powerMonitor.removeListener('resume', this.onResume);
    // First: main.ts destroys every window next, parents first, and a modal
    // child destroyed after its parent crashes Electron.
    destroyPromptWindows();
    this.signInReturns = [];
    for (const entry of [...this.hosts.values()]) {
      void this.disposeHost(entry);
    }
    await Promise.allSettled([...this.disposals]);
  }

  private disposeHost(entry: HostEntry): Promise<void> {
    entry.disposed = true;
    clearTimeout(entry.reconnectTimer);
    entry.question?.close.abort();
    if (this.hosts.get(entry.hostId) === entry) {
      this.hosts.delete(entry.hostId);
    }
    const connection = entry.connection;
    entry.connection = undefined;
    entry.session = undefined;
    const disposing = connection?.dispose() ?? Promise.resolve();
    this.trackDisposal(disposing);
    return disposing;
  }

  private trackDisposal(disposing: Promise<void>): void {
    this.disposals.add(disposing);
    const forget = (): void => {
      this.disposals.delete(disposing);
    };
    // Not finally(): it re-rejects.
    void disposing.then(forget, forget);
  }
}

function partitionFor(hostId: string): string {
  return `persist:ssh-${hostId}`;
}

function focused(win: BrowserWindow): BrowserWindow {
  if (win.isMinimized()) {
    win.restore();
  }
  win.show();
  win.focus();
  return win;
}

/** A one-time UI token in a URL (`#t=…`), wherever text carries it. */
const UI_TOKEN_IN_TEXT = /#t=[^\s'"]*/g;

function redactUiTokens(text: string): string {
  return text.replace(UI_TOKEN_IN_TEXT, '#t=<redacted>');
}

/** `err`, or a copy without the one-time UI token a load's error may show. */
function withoutUiToken(err: unknown): unknown {
  return err instanceof Error && err.message.includes('#t=')
    ? new Error(redactUiTokens(err.message))
    : err;
}

/**
 * An electron-log hook that keeps one-time UI tokens out of every log line,
 * e.g. out of the "Failed to load URL: …#t=…" warning Electron emits for a
 * failed load, which reaches the log through console.error.
 */
export function redactUiTokensInLog(message: LogMessage): LogMessage {
  return {
    ...message,
    data: message.data.map((item) =>
      typeof item === 'string' ? redactUiTokens(item) : withoutUiToken(item),
    ),
  };
}

function serverOf({ discovery }: SshSession): ServerIdentity {
  return { version: discovery.lsVersion, pid: discovery.pid };
}

/** Which server it stops: connects and questions for the same one are one. */
function displaceKey(d: BootstrapDisplace): string {
  return d.kind === 'replace'
    ? `replace ${serverKey(d.server)}`
    : `takeOver ${d.server.host} ${d.server.pid}`;
}

/**
 * Whether to take the server over from `other` (row 18). `onHostWindow`:
 * asked on one of the host's windows, whose server this connect, in a pool,
 * may just have missed.
 */
function takeOverSheet(
  { label, lastServerPid }: HostEntry,
  {
    host,
    here,
    pid,
    state,
  }: { host: string; here: string; pid: number; state: 'live' | 'unknown' },
  onHostWindow: boolean,
): MessageBoxOptions {
  const live = state === 'live';
  const own = live && pid === lastServerPid && onHostWindow;
  return {
    type: 'warning',
    buttons: ['Take Over', 'Cancel'],
    defaultId: 1,
    cancelId: 1,
    title: 'Shared home directory',
    message: own
      ? `This window's Antigravity server runs on ${host}, another machine that shares your home directory.`
      : live
        ? `Your Antigravity server runs on ${host}, another machine that shares your home directory.`
        : `${host}, another machine that shares your home directory, started your Antigravity server.`,
    detail: own
      ? `${label} reached ${here} this time. Cancel and reconnect to try again for ${host}, or take over to stop the server on ${host}, and its agents, and run it on ${here} instead.`
      : live
        ? `${label} reached ${here}. Take over to stop the server on ${host}, and its agents, and run it on ${here} instead. To keep it running, connect to ${host}.`
        : `${label} reached ${here}. Take over only if that server no longer runs, for example if ${host} was shut down or replaced: if it still runs, both servers would write the same files. To check, connect to ${host}.`,
  };
}

/** One server process: its version and pid. */
function serverKey({ version, pid }: ServerIdentity): string {
  return `${version}/${pid}`;
}
