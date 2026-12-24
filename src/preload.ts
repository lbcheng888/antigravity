/**
 * Preload script — runs in every BrowserWindow before the page loads.
 * Exposes a minimal, secure API via contextBridge so the renderer can
 * communicate with the main-process auto-updater without nodeIntegration.
 */
import {
  contextBridge,
  ipcRenderer,
  webFrame,
  webUtils,
  type IpcRendererEvent,
} from 'electron';

export interface UpdaterState {
  type: string;
  update?: {
    version: string;
  };
}

export interface UpdaterAPI {
  onStateChanged: (callback: (state: UpdaterState) => void) => () => void;
  applyUpdate: () => Promise<void>;
  quitAndInstall: () => Promise<void>;
  checkForUpdates: () => Promise<void>;
  getState: () => Promise<UpdaterState>;
}

export interface DialogAPI {
  showOpenDialog: () => Promise<string | undefined>;
  showOpenMultipleFolderDialog: () => Promise<string[]>;
}

export interface NativeNotificationOptions {
  title: string;
  body: string;
  silent?: boolean;
  payload?: unknown;
}

export interface NotificationAPI {
  send: (options: NativeNotificationOptions) => Promise<void>;
  openSystemPreferences: () => Promise<void>;
  onClicked: (callback: (payload: unknown) => void) => () => void;
}

export type StorageItems = Record<string, string>;
export type StorageChanges = Record<string, string | null>;

export interface StorageAPI {
  getItems: () => Promise<StorageItems>;
  updateItems: (changes: StorageChanges) => Promise<void>;
  onChanged: (callback: (changes: StorageChanges) => void) => () => void;
}

export interface LogsAPI {
  getElectronLogs: () => Promise<string>;
}

export interface ExtensionsAPI {
  sendAuthorities: (authoritiesMap: Record<string, string>) => Promise<void>;
}

export interface DeepLinkAPI {
  onDeepLink: (callback: (url: string) => void) => () => void;
  getStoredDeepLink: () => Promise<string | null>;
}

export interface AgentAPI {
  updateActiveAgentCount: (count: number) => Promise<void>;
}

export interface WcvBounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface WcvViewportSize {
  width: number;
  height: number;
}

export interface WcvAcquireRequest {
  tabKey: string;
  partition: string;
  initialUrl?: string;
  title?: string;
  webmcpEnabled?: boolean;
  [key: string]: unknown;
}

export type WcvControlAction =
  | 'goBack'
  | 'back'
  | 'goForward'
  | 'forward'
  | 'reload'
  | 'stop'
  | 'openDevTools'
  | 'mute'
  | 'unmute'
  | 'cut'
  | 'copy'
  | 'paste'
  | 'selectAll';

export interface WcvBrowserAPI {
  isThreeLayerStack: boolean;
  acquire: (req: WcvAcquireRequest) => Promise<unknown>;
  show: (
    tabKey: string,
    boundsCss: WcvBounds,
    options?: Record<string, unknown>,
  ) => Promise<unknown>;
  hide: (tabKey: string) => Promise<void>;
  setBounds: (
    tabKey: string,
    boundsCss: WcvBounds,
    options?: Record<string, unknown>,
  ) => Promise<void>;
  setThemeColor: (color: string) => Promise<boolean>;
  setPinned: (tabKey: string, pinned: boolean) => Promise<void>;
  setAgentControlling: (tabKey: string, active: boolean) => Promise<unknown>;
  setOverlayActive: (tabKey: string, active: boolean) => Promise<unknown>;
  setPortalOverlayOpen: (open: boolean) => Promise<void>;
  elevate: (
    tabKey: string,
    reason?: string,
    focusBrowser?: boolean,
  ) => Promise<unknown>;
  setDragOver: (tabKey: string, active: boolean) => Promise<unknown>;
  demote: (tabKey: string, reason?: string) => Promise<unknown>;
  find: (
    tabKey: string,
    text: string,
    options?: Record<string, unknown>,
    token?: unknown,
  ) => Promise<unknown>;
  stopFind: (tabKey: string, action?: string) => Promise<unknown>;
  focusHub: (tabKey: string) => Promise<unknown>;
  navigate: (tabKey: string, url: string) => Promise<unknown>;
  control: (
    tabKey: string,
    action: WcvControlAction | (string & {}),
  ) => Promise<void>;
  sendMouse: (
    tabKey: string,
    params: Record<string, unknown>,
    coordSpace?: string,
  ) => Promise<unknown>;
  sendKey: (
    tabKey: string,
    params: Record<string, unknown>,
  ) => Promise<unknown>;
  insertText: (tabKey: string, text: string) => Promise<unknown>;
  setViewportSize: (
    tabKey: string,
    size: WcvViewportSize | null,
  ) => Promise<boolean>;
  capturePage: (tabKey: string) => Promise<unknown>;
  dispose: (tabKey: string) => Promise<void>;
  onGuestEvent: (cb: (payload: unknown) => void) => () => void;
  onZOrderChanged: (cb: (payload: unknown) => void) => () => void;
  onShortcutForwarded: (cb: (payload: unknown) => void) => () => void;
  onCursorChanged: (cb: (payload: unknown) => void) => () => void;
  pushCursorState: (k: string, s: unknown) => Promise<unknown>;
  onRemoteControlCommand: (cb: (payload: unknown) => void) => () => void;
  ackRemoteControlCommand: (a: unknown) => Promise<unknown>;
  reclaimRemoteControl: (
    k: string,
    opts?: Record<string, unknown>,
  ) => Promise<unknown>;
}

export interface TitleBarOverlayOptions {
  color?: string;
  symbolColor?: string;
}

export type DeviceChooserResolution =
  | { action: 'claim' | 'unclaimed' | 'cancel' }
  | { action: 'select'; deviceId: string };

export interface ContextMenuItem {
  id?: string;
  label?: string;
  type?: 'normal' | 'separator' | 'submenu' | 'checkbox' | 'radio';
  checked?: boolean;
  disabled?: boolean;
  accelerator?: string;
  submenu?: ContextMenuItem[];
}

export interface WebviewSecurityState {
  webContentsId: number;
  seq: number;
  url: string;
  level: string;
  [key: string]: unknown;
}

export interface McpAppViewsAPI {
  create: (request: unknown) => Promise<unknown>;
}

export interface ActuatorProxyAPI {
  unary: (
    path: string,
    body?: unknown,
    headers?: Record<string, string>,
  ) => Promise<unknown>;
  startStream: (
    streamId: string,
    path: string,
    body?: unknown,
    headers?: Record<string, string>,
  ) => void;
  cancelStream: (streamId: string) => void;
  onStreamEvent: (callback: (payload: unknown) => void) => () => void;
}

export interface ElectronNativeAPI {
  getZoomLevel: () => number;
  getPathForFile: (file: File) => string;
  setTitleBarOverlay: (options: TitleBarOverlayOptions) => Promise<void>;
  minimize: () => Promise<void>;
  maximize: () => Promise<void>;
  unmaximize: () => Promise<void>;
  isMaximized: () => Promise<boolean>;
  customWindowControls?: true;
  mcpAppViews?: McpAppViewsAPI;
  onMaximizedChange: (callback: (isMaximized: boolean) => void) => () => void;
  close: () => Promise<void>;
  toggleDevTools: () => Promise<void>;
  zoomIn: () => void;
  zoomOut: () => void;
  resetZoom: () => void;
  openExternal: (url: string) => Promise<void>;
  relaunchApp: () => Promise<void>;
  revealInFilePicker: (path: string) => Promise<void>;
  onWebviewDeviceChooserEvent: (
    callback: (payload: unknown) => void,
  ) => () => void;
  respondWebviewDeviceChooser: (
    requestId: string,
    resolution: DeviceChooserResolution,
  ) => Promise<boolean>;
  getWebviewMemoryUsage: (
    webContentsIds: number[],
  ) => Promise<Record<number, number>>;
  getDefaultDownloadDirectory: () => Promise<string | null>;
  showContextMenu: (items: ContextMenuItem[]) => Promise<string | null>;
  closeContextMenu: () => Promise<void>;
  executeJavaScriptInIsolatedWorld: (
    wcId: number,
    worldId: number,
    code: string,
  ) => Promise<unknown>;
  scriptJailProtocol: number;
  listWebviewFrames: (wcId: number, options?: unknown) => Promise<unknown>;
  executeJavaScriptInFrameIsolatedWorld: (
    wcId: number,
    frameId: string,
    code: string,
    expectedOrigin?: string,
    options?: unknown,
  ) => Promise<unknown>;
  runScriptInJail: (req: Record<string, unknown>) => Promise<unknown>;
  abortScriptJail: (jailId: string) => Promise<unknown>;
  warmScriptJail: () => Promise<boolean>;
  subscribeWebviewSecurityState: (
    webContentsId: number,
    callback: (state: WebviewSecurityState) => void,
  ) => () => void;
  allowWebviewCertificate: (
    webContentsId: number,
    url: string,
  ) => Promise<unknown>;
  clearWebviewSiteData: (
    webContentsId: number,
    origin?: string,
  ) => Promise<unknown>;
  listChromeProfiles: () => Promise<unknown>;
  listChromeCookieSites: (profileId: string) => Promise<unknown>;
  importChromeCookiesForSite: (
    partition: string,
    profileId: string,
    site: string,
  ) => Promise<unknown>;
  listWebviewCookieSites: (partition: string) => Promise<unknown>;
  clearWebviewCookiesForSite: (
    partition: string,
    site: string,
  ) => Promise<unknown>;
  clearAllWebviewData: (partition: string) => Promise<unknown>;
  onWebviewOpenNewTab: (
    callback: (url: string, webContentsId: number) => void,
  ) => () => void;
  setWebviewDownloadDirectory: (
    webContentsId: number,
    downloadDir: string | null,
  ) => Promise<unknown>;
  setWebviewAgentControlled: (
    webContentsId: number,
    active: boolean,
  ) => Promise<boolean>;
  openWebviewDownload: (downloadId: string) => Promise<unknown>;
  showWebviewDownloadInFolder: (downloadId: string) => Promise<unknown>;
  cancelWebviewDownload: (downloadId: string) => Promise<unknown>;
  resolveWebviewDownload: (
    downloadId: string,
    approve: boolean,
  ) => Promise<boolean>;
  downloadWebviewImage: (
    webContentsId: number,
    url: string,
  ) => Promise<unknown>;
  selectDownloadDirectory: (defaultPath?: string) => Promise<string | null>;
  onWebviewFaviconUpdated: (callback: (payload: unknown) => void) => () => void;
  onWebviewDownloadProgress: (
    callback: (payload: unknown) => void,
  ) => () => void;
  setWebviewDialogPolicy: (
    webContentsId: number,
    policy: Record<string, unknown>,
  ) => Promise<unknown>;
  handleWebviewDialog: (
    webContentsId: number,
    decision: Record<string, unknown>,
  ) => Promise<boolean>;
  onWebviewDialogOpening: (callback: (payload: unknown) => void) => () => void;
  getWebviewNetworkRequests: (webContentsId: number) => Promise<unknown>;
  clearWebviewNetworkRequests: (webContentsId: number) => Promise<unknown>;
  onWebviewNetworkRequest: (
    callback: (payload: unknown) => void,
  ) => () => void;
  onWebviewPromptRequest: (callback: (payload: unknown) => void) => () => void;
  respondWebviewPrompt: (
    promptId: string,
    value: string | null,
  ) => Promise<boolean>;
  setWebviewFileChooserPolicy: (
    webContentsId: number,
    policy: Record<string, unknown>,
  ) => Promise<unknown>;
  handleWebviewFileChooser: (
    webContentsId: number,
    decision: Record<string, unknown>,
  ) => Promise<unknown>;
  setWebviewInputFiles: (
    webContentsId: number,
    request: Record<string, unknown>,
  ) => Promise<unknown>;
  resolveWebviewUploadFiles: (
    request: Record<string, unknown>,
  ) => Promise<unknown>;
  onWebviewFileChooserOpened: (
    callback: (payload: unknown) => void,
  ) => () => void;
  setWebviewWebMcpEnabled: (enabled: boolean) => Promise<boolean>;
  listWebviewWebMcpTools: (
    webContentsId: number,
    origin: string,
  ) => Promise<unknown>;
  callWebviewWebMcpTool: (
    webContentsId: number,
    origin: string,
    params: Record<string, unknown>,
  ) => Promise<unknown>;
  cancelWebviewWebMcpToolCall: (
    webContentsId: number,
    callId: string,
  ) => Promise<boolean>;
  wcvBrowser: WcvBrowserAPI;
  actuatorProxy: ActuatorProxyAPI;
}

export type RemoteNativeAPI = Pick<
  ElectronNativeAPI,
  | 'getZoomLevel'
  | 'setTitleBarOverlay'
  | 'minimize'
  | 'maximize'
  | 'unmaximize'
  | 'isMaximized'
  | 'customWindowControls'
  | 'onMaximizedChange'
  | 'close'
  | 'toggleDevTools'
  | 'zoomIn'
  | 'zoomOut'
  | 'resetZoom'
  | 'openExternal'
  | 'relaunchApp'
  | 'showContextMenu'
  | 'closeContextMenu'
  | 'revealInFilePicker'
>;

export interface IdeAPI {
  isInstalled: () => Promise<boolean>;
}

export interface WslDistroInfo {
  name: string;
  isDefault: boolean;
}

export interface WslState {
  available: boolean;
  activeDistro: string | null;
  distros: WslDistroInfo[];
}

export interface WslAPI {
  getState: () => Promise<WslState>;
  connect: (distro?: string) => Promise<void>;
}

export type MicAccessStatus =
  | 'not-determined'
  | 'granted'
  | 'denied'
  | 'restricted'
  | 'unknown';

export interface DesktopMicAPI {
  getAccessStatus: () => Promise<MicAccessStatus>;
  requestAccess: () => Promise<MicAccessStatus>;
  openSystemPreferences: () => Promise<void>;
}

export interface SshConnectedEntry {
  host: string;
  configFile?: string;
}

export interface SshState {
  currentHost: string | null;
  connectedHosts: string[];
  connected: SshConnectedEntry[];
}

export interface SshListHostsOptions {
  configFile?: string | null;
}

export type SshIntent = 'newProject';

export interface SshConnectOptions {
  onProgress?: (message: string) => void;
  intent?: SshIntent | string;
  configFile?: string | null;
}

export type SshConnectResult =
  | { ok: true }
  | { ok: false; code: string; message: string };

export interface LocalSshRemoteAPI {
  kind: 'local';
  getState: () => Promise<SshState>;
  listHosts: (options?: SshListHostsOptions) => Promise<unknown>;
  chooseConfigFile: () => Promise<{ configFile?: string } | null>;
  forgetRecentHost: (entry?: {
    host?: string;
    configFile?: string;
  }) => Promise<unknown>;
  connect: (
    host: string,
    options?: SshConnectOptions,
  ) => Promise<SshConnectResult>;
}

export interface RemoteSshRemoteAPI {
  kind: 'ssh';
  getState: () => Promise<SshState>;
  stopServer: () => Promise<void>;
  onIntent: (callback: (intent: SshIntent) => void) => () => void;
  openLocalWindow: () => Promise<void>;
}

export type SshRemoteAPI = LocalSshRemoteAPI | RemoteSshRemoteAPI;

type OpenFinishedAppRefusal =
  | 'unavailable'
  | 'invalid_request'
  | 'not_controlled'
  | 'denied'
  | 'screen_locked'
  | 'not_running'
  | 'no_user_activation';

type FinalScreenshotOutcome = 'completed' | 'stopped' | 'takeover';

interface FinalScreenshot {
  rootConversationId: string;
  actorId: string;
  bundleId: string;
  appName: string;
  outcome: FinalScreenshotOutcome;
  imageDataUrl: string;
  widthPx: number;
  heightPx: number;
  finishedAtMs: number;
  windowTitle?: string;
  windowId?: number;
}

interface FinalScreenshotsUpdate {
  rootConversationId: string;
  screenshots: FinalScreenshot[];
  suppressedBundleIds?: string[];
  policyRevision?: number;
  allowedBundleIds?: string[];
  purgeAll?: true;
}

type OpenFinishedAppResult =
  | { ok: true }
  | { ok: false; reason: OpenFinishedAppRefusal };

type StopAllSource = 'tray' | 'shortcut' | 'viewer' | 'pane';

interface StopAllEvent {
  stoppedAgents: number;
  source: StopAllSource;
}

interface BrowserDeniedEvent {
  rootConversationId: string;
  cascadeId: string;
  browserName: string;
  bundleId: string;
}

interface ActiveAgentScope {
  actorId: string;
  rootConversationId: string;
}

interface ComputerPermissions {
  accessibility: boolean;
  screenRecording: boolean;
  screenRecordingNeedsRelaunch: boolean;
  accessibilityPaneName: 'Device Control and Data Access' | 'Accessibility';
}

type PaneRegistration = 'prompted' | 'already-granted' | 'skipped' | 'failed';

interface OpenSettingsResult {
  registered: PaneRegistration;
  promptedThisSession: boolean;
  guide: 'shown' | 'unavailable';
  appName: string;
}

interface ParkedConfirmation {
  category: string;
  source: 'layer1' | 'layer2';
  ruleId: string;
  appName: string;
  bundleId: string;
  windowTitle: string;
  element: {
    role: string;
    subrole: string;
    label: string;
  };
  method: string;
  textToSend: string | null;
  recipient: string | null;
  host: string | null;
  secureField: boolean;
  agentSays: null;
  expiresAtMs: number;
  canApprove: boolean;
}

type ConfirmRefusal =
  | 'unavailable'
  | 'not_shown'
  | 'too_soon'
  | 'not_focused'
  | 'no_user_activation'
  | 'cannot_approve'
  | 'already_decided';

type ConfirmResult = { ok: true } | { ok: false; reason: ConfirmRefusal };

type OkReason =
  | 'invalid'
  | 'denied'
  | 'never_always'
  | 'unavailable'
  | 'full'
  | 'not_focused'
  | 'no_user_activation'
  | 'cannot_always';

type OkResult = { ok: true } | { ok: false; reason: OkReason };

type ConsentRefusal =
  | 'unavailable'
  | 'not_shown'
  | 'too_soon'
  | 'not_focused'
  | 'no_user_activation'
  | 'cannot_always'
  | 'denied';

type ConsentResult = { ok: true } | { ok: false; reason: ConsentRefusal };

type AppTier = 'denied' | 'never_always' | 'normal';

interface AppIconPayload {
  bundleId: string;
  name: string;
  iconDataUrl: string;
}

interface AppConsentView {
  token: string;
  bundleId: string;
  name: string;
  iconDataUrl: string | null;
  tier: AppTier;
  canAlways: boolean;
  identityVerified: boolean;
}

interface AppPolicyEntry {
  bundleId: string;
  name: string;
  iconDataUrl: string | null;
  policy: 'always' | 'never';
  tier: AppTier;
  identityVerified: boolean;
  lastUsedAt: number | null;
}

interface AppPoliciesView {
  status: 'none' | 'ok' | 'tampered' | 'unavailable';
  apps: AppPolicyEntry[];
}

type PreviewBaselinePrefix = '42e0' | '42c0' | '4200';

interface ParsedAnswerSection {
  idx: number;
  sec: {
    start: number;
    mLinePts: Set<string>;
    mid: string;
    rtpmap: Map<string, string | null>;
    fmtpLines: Map<string, number | null>;
  };
}

type FgStageState = 'IDLE' | 'FG_TILED' | 'BG_HELD' | 'FG_UNTILED';

type FgStageExitReason =
  | 'user_exit'
  | 'bg_app_switch'
  | 'user_resize'
  | 'teardown';

type FgStageSplitReason =
  | 'enter'
  | 'active'
  | 'hold'
  | 'untiled'
  | 'user_exit'
  | 'bg_app_switch'
  | 'user_resize'
  | 'teardown';

interface FgStageMeta {
  ownerRootConversationId?: string;
  stageState?: FgStageState;
  stagedSessionId?: number;
  splitHeld?: boolean;
  exitReason?: FgStageExitReason;
}

interface FgStageWindowState extends FgStageMeta {
  active: boolean;
  splitHeld: boolean;
  stageState: FgStageState;
}

type FgStageActiveCallback = (active: boolean, meta?: FgStageMeta) => void;
type FgStageSplitHeldCallback = (
  splitHeld: boolean,
  reason?: FgStageSplitReason,
  meta?: FgStageMeta,
) => void;

interface ScriptJailPortPayload {
  jailId?: unknown;
}

interface SshProgressPayload {
  requestId?: unknown;
  message?: unknown;
}

interface PreviewPortPayload {
  token?: unknown;
  sessionId?: unknown;
}

interface PreloadStyleDeclaration {
  getPropertyValue?: (property: string) => string;
}

interface PreloadMutationObserver {
  observe: (target: Element, options?: MutationObserverInit) => void;
  disconnect: () => void;
}

interface PreloadStorageLike {
  getItem: (key: string) => string | null;
  setItem: (key: string, value: string) => void;
  removeItem?: (key: string) => void;
}

interface PreloadGlobal {
  document?: {
    documentElement?: Element | null;
    addEventListener?: (type: string, listener: () => void) => void;
  };
  getComputedStyle?: (elt: Element) => PreloadStyleDeclaration;
  MutationObserver?: new (callback: () => void) => PreloadMutationObserver;
  addEventListener?: (type: string, listener: () => void) => void;
  location?: {
    hostname?: string;
    protocol?: string;
  };
  localStorage?: Partial<PreloadStorageLike>;
  top?: unknown;
  self?: unknown;
}

export interface HoleProbeDocumentLike {
  elementFromPoint?: (x: number, y: number) => {
    hasAttribute?: (name: string) => boolean;
    getAttribute?: (name: string) => string | null;
  } | null;
  querySelector?: (selector: string) => unknown;
  documentElement?: Element | null;
  addEventListener?: (type: string, listener: () => void) => void;
  removeEventListener?: (type: string, listener: () => void) => void;
}

export interface HoleReporterIpcLike {
  send: (channel: string, ...args: unknown[]) => void;
  on?: (
    channel: string,
    listener: (event: unknown, payload: unknown) => void,
  ) => unknown;
  removeListener?: (
    channel: string,
    listener: (event: unknown, payload: unknown) => void,
  ) => unknown;
  off?: (
    channel: string,
    listener: (event: unknown, payload: unknown) => void,
  ) => unknown;
}

export interface HoleReporterWindowLike {
  window?: HoleReporterWindowLike;
  top?: unknown;
  self?: unknown;
  document?: HoleProbeDocumentLike | null;
  MutationObserver?: new (callback: () => void) => PreloadMutationObserver;
  addEventListener?: (
    type: string,
    listener: (ev?: unknown) => void,
    options?: AddEventListenerOptions,
  ) => void;
  removeEventListener?: (
    type: string,
    listener: (ev?: unknown) => void,
    options?: EventListenerOptions,
  ) => void;
  requestAnimationFrame?: (cb: () => void) => number;
  cancelAnimationFrame?: (id: number) => void;
}

export interface WcvThreeLayerHoleReporterDeps {
  isMainFrame?: boolean;
  argv?: readonly string[];
  win?: HoleReporterWindowLike | null;
  doc?: HoleProbeDocumentLike | null;
  ipc?: HoleReporterIpcLike;
  getZoomFactor?: () => number;
}

const updaterAPI: UpdaterAPI = {
  onStateChanged: (callback) => {
    const handler = (_event: IpcRendererEvent, state: UpdaterState): void => {
      callback(state);
    };
    ipcRenderer.on('updater:state-changed', handler);
    // Return unsubscribe function
    return () => {
      ipcRenderer.removeListener('updater:state-changed', handler);
    };
  },
  applyUpdate: () => ipcRenderer.invoke('updater:apply'),
  quitAndInstall: () => ipcRenderer.invoke('updater:quit-and-install'),
  checkForUpdates: () => ipcRenderer.invoke('updater:check-for-updates'),
  getState: () => ipcRenderer.invoke('updater:get-state'),
};

let deviceChooserSubscriberCount = 0;

const dialogAPI: DialogAPI = {
  showOpenDialog: () => ipcRenderer.invoke('dialog:open-workspace'),
  showOpenMultipleFolderDialog: () => ipcRenderer.invoke('dialog:open-workspaces'),
};

const notificationAPI: NotificationAPI = {
  send: (options) => ipcRenderer.invoke('notification:send', options),
  openSystemPreferences: () =>
    ipcRenderer.invoke('notification:open-system-preferences'),
  onClicked: (callback) => {
    const handler = (_event: IpcRendererEvent, payload: unknown): void => {
      callback(payload);
    };
    ipcRenderer.on('notification:clicked', handler);
    return () => {
      ipcRenderer.removeListener('notification:clicked', handler);
    };
  },
};

const storageAPI: StorageAPI = {
  getItems: () => ipcRenderer.invoke('storage:get-items'),
  updateItems: (changes) => ipcRenderer.invoke('storage:update-items', changes),
  onChanged: (callback) => {
    const handler = (_event: IpcRendererEvent, changes: StorageChanges): void => {
      callback(changes);
    };
    ipcRenderer.on('storage:changed', handler);
    return () => {
      ipcRenderer.removeListener('storage:changed', handler);
    };
  },
};

const logsAPI: LogsAPI = {
  getElectronLogs: () => ipcRenderer.invoke('logs:electron'),
};

const extensionsAPI: ExtensionsAPI = {
  sendAuthorities: (authoritiesMap) =>
    ipcRenderer.invoke('extensions:send-authorities', authoritiesMap),
};

const deepLinkAPI: DeepLinkAPI = {
  onDeepLink: (callback) => {
    const handler = (_event: IpcRendererEvent, url: string): void => {
      callback(url);
    };
    ipcRenderer.on('deep-link', handler);
    return () => {
      ipcRenderer.removeListener('deep-link', handler);
    };
  },
  getStoredDeepLink: () => ipcRenderer.invoke('deep-link:get-stored'),
};

const agentAPI: AgentAPI = {
  updateActiveAgentCount: (count) =>
    ipcRenderer.invoke('agent:update-active-count', count),
};

// Native API
// Mirrors utils.ts's WCV_THREE_LAYER_STACK_ARG: a sandboxed preload can't
// import it. Declared before `wcvBrowserAPI`, which reads it at load time.
export const WCV_THREE_LAYER_STACK_ARG = '--agy-wcv-three-layer-stack=1';
// Repeats customWindowControls.ts (a sandboxed preload can't import it).
const CUSTOM_WINDOW_CONTROLS_ARG = '--agy-custom-window-controls=1';
const MAXIMIZED_CHANGED_CHANNEL = 'window:maximized-changed';
const hasCustomWindowControls =
  Array.isArray(process.argv) &&
  process.argv.includes(CUSTOM_WINDOW_CONTROLS_ARG);
// Repeats mcpAppViews.ts (a sandboxed preload can't import it).
const MCP_APP_VIEWS_ARG = '--agy-mcp-app-views=1';
const MCP_APP_VIEW_CREATE_CHANNEL = 'mcp-app-view:create';
const hasMcpAppViews =
  Array.isArray(process.argv) && process.argv.includes(MCP_APP_VIEWS_ARG);

function subscribeIpcChannel<T>(
  channel: string,
  callback: (payload: T) => void,
): () => void {
  const handler = (_event: IpcRendererEvent, payload: T): void => {
    callback(payload);
  };
  ipcRenderer.on(channel, handler);
  return () => {
    ipcRenderer.removeListener(channel, handler);
  };
}

const wcvBrowserAPI: WcvBrowserAPI = {
  isThreeLayerStack:
    Array.isArray(process.argv) &&
    process.argv.includes(WCV_THREE_LAYER_STACK_ARG),
  acquire: (req) => ipcRenderer.invoke('wcv:acquire', req),
  show: (tabKey, boundsCss, options) =>
    options !== undefined
      ? ipcRenderer.invoke('wcv:show', tabKey, boundsCss, options)
      : ipcRenderer.invoke('wcv:show', tabKey, boundsCss),
  hide: (tabKey) => ipcRenderer.invoke('wcv:hide', tabKey),
  setBounds: (tabKey, boundsCss, options) => {
    if (options !== undefined) {
      ipcRenderer.send('wcv:set-bounds-sync', tabKey, boundsCss, options);
    } else {
      ipcRenderer.send('wcv:set-bounds-sync', tabKey, boundsCss);
    }
    return Promise.resolve();
  },
  setThemeColor: (color) => ipcRenderer.invoke('wcv:set-theme-color', color),
  setPinned: (tabKey, pinned) =>
    ipcRenderer.invoke('wcv:set-pinned', tabKey, pinned),
  setAgentControlling: (tabKey, active) =>
    ipcRenderer.invoke('wcv:set-agent-controlling', tabKey, active),
  setOverlayActive: (tabKey, active) =>
    ipcRenderer.invoke('wcv:set-overlay-active', tabKey, active),
  setPortalOverlayOpen: (open) =>
    ipcRenderer.invoke('wcv:set-portal-overlay-open', open),
  elevate: (tabKey, reason, focusBrowser) =>
    ipcRenderer.invoke('wcv:elevate', tabKey, reason, focusBrowser),
  setDragOver: (tabKey, active) =>
    ipcRenderer.invoke('wcv:set-drag-over', tabKey, active),
  demote: (tabKey, reason) => ipcRenderer.invoke('wcv:demote', tabKey, reason),
  find: (tabKey, text, options, token) =>
    ipcRenderer.invoke('wcv:find', tabKey, text, options, token),
  stopFind: (tabKey, action) =>
    ipcRenderer.invoke('wcv:stop-find', tabKey, action),
  focusHub: (tabKey) => ipcRenderer.invoke('wcv:focus-hub', tabKey),
  navigate: (tabKey, url) => ipcRenderer.invoke('wcv:navigate', tabKey, url),
  control: (tabKey, action) =>
    ipcRenderer.invoke('wcv:control', tabKey, action),
  sendMouse: (tabKey, params, coordSpace) =>
    coordSpace !== undefined
      ? ipcRenderer.invoke('wcv:send-mouse', tabKey, params, coordSpace)
      : ipcRenderer.invoke('wcv:send-mouse', tabKey, params),
  sendKey: (tabKey, params) =>
    ipcRenderer.invoke('wcv:send-key', tabKey, params),
  insertText: (tabKey, text) =>
    ipcRenderer.invoke('wcv:insert-text', tabKey, text),
  setViewportSize: (tabKey, size) =>
    ipcRenderer.invoke('wcv:set-viewport-size', tabKey, size),
  capturePage: (tabKey) => ipcRenderer.invoke('wcv:capture-page', tabKey),
  dispose: (tabKey) => ipcRenderer.invoke('wcv:dispose', tabKey),
  onGuestEvent: (cb) => subscribeIpcChannel('wcv:guest-event', cb),
  onZOrderChanged: (cb) => subscribeIpcChannel('wcv:z-order-changed', cb),
  onShortcutForwarded: (cb) =>
    subscribeIpcChannel('wcv:shortcut-forwarded', cb),
  onCursorChanged: (cb) => subscribeIpcChannel('wcv:cursor-changed', cb),
  pushCursorState: (k, s) =>
    ipcRenderer.invoke('wcv:push-cursor-state', k, s),
  onRemoteControlCommand: (cb) =>
    subscribeIpcChannel('wcv:remote-control-command', cb),
  ackRemoteControlCommand: (a) =>
    ipcRenderer.invoke('wcv:remote-control-command-ack', a),
  reclaimRemoteControl: (k, opts) =>
    opts !== undefined
      ? ipcRenderer.invoke('wcv:reclaim-remote-control', k, opts)
      : ipcRenderer.invoke('wcv:reclaim-remote-control', k),
};

let promptRequestSubscriberCount = 0;

const electronNativeAPI: ElectronNativeAPI = {
  getZoomLevel: () => webFrame.getZoomFactor(),
  getPathForFile: (file) => webUtils.getPathForFile(file),
  setTitleBarOverlay: (options) =>
    ipcRenderer.invoke('window:set-title-bar-overlay', options),
  minimize: () => ipcRenderer.invoke('window:minimize'),
  maximize: () => ipcRenderer.invoke('window:maximize'),
  unmaximize: () => ipcRenderer.invoke('window:unmaximize'),
  isMaximized: () => ipcRenderer.invoke('window:is-maximized'),
  ...(hasCustomWindowControls ? { customWindowControls: true as const } : {}),
  ...(hasMcpAppViews
    ? {
        mcpAppViews: {
          create: (request: unknown) =>
            ipcRenderer.invoke(MCP_APP_VIEW_CREATE_CHANNEL, request),
        },
      }
    : {}),
  onMaximizedChange: (callback) =>
    subscribeIpcChannel(MAXIMIZED_CHANGED_CHANNEL, (isMaximized) =>
      callback(isMaximized === true),
    ),
  close: () => ipcRenderer.invoke('window:close'),
  toggleDevTools: () => ipcRenderer.invoke('window:toggle-devtools'),
  zoomIn: () => {
    void ipcRenderer.invoke('window:zoom-in');
  },
  zoomOut: () => {
    void ipcRenderer.invoke('window:zoom-out');
  },
  resetZoom: () => {
    void ipcRenderer.invoke('window:reset-zoom');
  },
  openExternal: (url) => ipcRenderer.invoke('shell:open-external', url),
  relaunchApp: () => ipcRenderer.invoke('app:relaunch'),
  revealInFilePicker: (path) =>
    ipcRenderer.invoke('shell:reveal-in-file-picker', path),
  onWebviewDeviceChooserEvent: (callback) => {
    if (++deviceChooserSubscriberCount === 1) {
      ipcRenderer.send('webview:device-chooser-subscriber-state', true);
    }
    const unsubscribe = subscribeIpcChannel(
      'webview:device-chooser-event',
      callback,
    );
    let active = true;
    return () => {
      if (!active) {
        return;
      }
      active = false;
      unsubscribe();
      if (--deviceChooserSubscriberCount === 0) {
        ipcRenderer.send('webview:device-chooser-subscriber-state', false);
      }
    };
  },
  respondWebviewDeviceChooser: (requestId, resolution) =>
    ipcRenderer.invoke('webview:device-chooser-response', requestId, resolution),
  getWebviewMemoryUsage: (webContentsIds) =>
    ipcRenderer.invoke('webview:get-memory-usage', webContentsIds),
  getDefaultDownloadDirectory: () =>
    ipcRenderer.invoke('dialog:get-default-download-dir'),
  showContextMenu: (items) =>
    ipcRenderer.invoke('window:show-context-menu', items),
  closeContextMenu: () => ipcRenderer.invoke('window:close-context-menu'),
  executeJavaScriptInIsolatedWorld: (wcId, worldId, code) =>
    ipcRenderer.invoke(
      'webview:execute-js-isolated-world',
      wcId,
      worldId,
      code,
    ),
  scriptJailProtocol: 2,
  listWebviewFrames: (wcId, options) =>
    ipcRenderer.invoke('webview:list-frames', wcId, options),
  executeJavaScriptInFrameIsolatedWorld: (
    wcId,
    frameId,
    code,
    expectedOrigin,
    options,
  ) =>
    ipcRenderer.invoke(
      'webview:execute-js-frame-isolated-world',
      wcId,
      frameId,
      code,
      expectedOrigin,
      options,
    ),
  runScriptInJail: (req) => ipcRenderer.invoke('script-jail:run', req),
  abortScriptJail: (jailId) => ipcRenderer.invoke('script-jail:abort', jailId),
  warmScriptJail: () => ipcRenderer.invoke('script-jail:warm'),
  subscribeWebviewSecurityState: (webContentsId, callback) => {
    // The push channel and the initial fetch can race; `seq` orders them.
    let latestSeq = 0;
    let subscribed = true;
    const deliver = (state: WebviewSecurityState | null | undefined): void => {
      if (
        !subscribed ||
        !state ||
        state.webContentsId !== webContentsId ||
        state.seq <= latestSeq
      ) {
        return;
      }
      latestSeq = state.seq;
      callback(state);
    };
    const handler = (
      _event: IpcRendererEvent,
      state: WebviewSecurityState | null | undefined,
    ): void => {
      deliver(state);
    };
    ipcRenderer.on('webview:security-state-changed', handler);
    void ipcRenderer
      .invoke('webview:get-security-state', webContentsId)
      .then(deliver, () => undefined);
    return () => {
      subscribed = false;
      ipcRenderer.removeListener('webview:security-state-changed', handler);
    };
  },
  allowWebviewCertificate: (webContentsId, url) =>
    ipcRenderer.invoke('webview:allow-certificate', webContentsId, url),
  clearWebviewSiteData: (webContentsId, origin) =>
    ipcRenderer.invoke('webview:clear-site-data', webContentsId, origin),
  listChromeProfiles: () => ipcRenderer.invoke('list-chrome-profiles'),
  listChromeCookieSites: (profileId) =>
    ipcRenderer.invoke('list-chrome-cookie-sites', profileId),
  importChromeCookiesForSite: (partition, profileId, site) =>
    ipcRenderer.invoke(
      'import-chrome-cookies-for-site',
      partition,
      profileId,
      site,
    ),
  listWebviewCookieSites: (partition) =>
    ipcRenderer.invoke('webview:list-cookie-sites', partition),
  clearWebviewCookiesForSite: (partition, site) =>
    ipcRenderer.invoke('webview:clear-cookies-for-site', partition, site),
  clearAllWebviewData: (partition) =>
    ipcRenderer.invoke('webview:clear-all-data', partition),
  onWebviewOpenNewTab: (callback) => {
    const handler = (
      _event: IpcRendererEvent,
      url: string,
      webContentsId: number,
    ): void => {
      callback(url, webContentsId);
    };
    ipcRenderer.on('webview:open-new-tab', handler);
    return () => {
      ipcRenderer.removeListener('webview:open-new-tab', handler);
    };
  },
  setWebviewDownloadDirectory: (webContentsId, downloadDir) =>
    ipcRenderer.invoke('webview:set-download-dir', webContentsId, downloadDir),
  setWebviewAgentControlled: (webContentsId, active) =>
    ipcRenderer.invoke('webview:set-agent-controlled', webContentsId, active),
  openWebviewDownload: (downloadId) =>
    ipcRenderer.invoke('webview:open-download', downloadId),
  showWebviewDownloadInFolder: (downloadId) =>
    ipcRenderer.invoke('webview:show-download-in-folder', downloadId),
  cancelWebviewDownload: (downloadId) =>
    ipcRenderer.invoke('webview:cancel-download', downloadId),
  resolveWebviewDownload: (downloadId, approve) =>
    ipcRenderer.invoke('webview:resolve-download', downloadId, approve),
  downloadWebviewImage: (webContentsId, url) =>
    ipcRenderer.invoke('webview:download-image', webContentsId, url),
  selectDownloadDirectory: (defaultPath) =>
    ipcRenderer.invoke('dialog:select-download-dir', defaultPath),
  onWebviewFaviconUpdated: (callback) => {
    const handler = (_event: IpcRendererEvent, payload: unknown): void => {
      callback(payload);
    };
    ipcRenderer.on('webview:favicon-updated', handler);
    return () => {
      ipcRenderer.removeListener('webview:favicon-updated', handler);
    };
  },
  onWebviewDownloadProgress: (callback) => {
    const handler = (_event: IpcRendererEvent, payload: unknown): void => {
      callback(payload);
    };
    ipcRenderer.on('webview:download-progress', handler);
    return () => {
      ipcRenderer.removeListener('webview:download-progress', handler);
    };
  },
  setWebviewDialogPolicy: (webContentsId, policy) =>
    ipcRenderer.invoke('webview:set-dialog-policy', webContentsId, policy),
  handleWebviewDialog: (webContentsId, decision) =>
    ipcRenderer.invoke('webview:handle-javascript-dialog', webContentsId, decision),
  onWebviewDialogOpening: (callback) =>
    subscribeIpcChannel('webview:javascript-dialog-opening', callback),
  getWebviewNetworkRequests: (webContentsId) =>
    ipcRenderer.invoke('webview:get-network-requests', webContentsId),
  clearWebviewNetworkRequests: (webContentsId) =>
    ipcRenderer.invoke('webview:clear-network-requests', webContentsId),
  onWebviewNetworkRequest: (callback) =>
    subscribeIpcChannel('webview:network-request-updated', callback),
  onWebviewPromptRequest: (callback) => {
    promptRequestSubscriberCount += 1;
    if (promptRequestSubscriberCount === 1) {
      ipcRenderer.send('webview:prompt-subscriber-state', true);
    }
    const unsubscribe = subscribeIpcChannel('webview:prompt-request', callback);
    let active = true;
    return () => {
      if (!active) {
        return;
      }
      active = false;
      unsubscribe();
      promptRequestSubscriberCount = Math.max(
        0,
        promptRequestSubscriberCount - 1,
      );
      if (promptRequestSubscriberCount === 0) {
        ipcRenderer.send('webview:prompt-subscriber-state', false);
      }
    };
  },
  respondWebviewPrompt: (promptId, value) =>
    ipcRenderer.invoke('webview:prompt-response', promptId, value),
  setWebviewFileChooserPolicy: (webContentsId, policy) =>
    ipcRenderer.invoke('webview:set-file-chooser-policy', webContentsId, policy),
  handleWebviewFileChooser: (webContentsId, decision) =>
    ipcRenderer.invoke('webview:handle-file-chooser', webContentsId, decision),
  setWebviewInputFiles: (webContentsId, request) =>
    ipcRenderer.invoke('webview:set-input-files', webContentsId, request),
  resolveWebviewUploadFiles: (request) =>
    ipcRenderer.invoke('webview:resolve-upload-files', request),
  onWebviewFileChooserOpened: (callback) =>
    subscribeIpcChannel('webview:file-chooser-opened', callback),
  setWebviewWebMcpEnabled: (enabled) =>
    ipcRenderer.invoke('webview:webmcp-set-enabled', enabled),
  listWebviewWebMcpTools: (webContentsId, origin) =>
    ipcRenderer.invoke('webview:webmcp-list-tools', webContentsId, origin),
  callWebviewWebMcpTool: (webContentsId, origin, params) =>
    ipcRenderer.invoke('webview:webmcp-call-tool', webContentsId, origin, params),
  cancelWebviewWebMcpToolCall: (webContentsId, callId) =>
    ipcRenderer.invoke('webview:webmcp-cancel-tool-call', webContentsId, callId),
  wcvBrowser: wcvBrowserAPI,
  actuatorProxy: {
    unary: (path, body, headers) =>
      ipcRenderer.invoke('actuator:unary', path, body, headers),
    startStream: (streamId, path, body, headers) => {
      ipcRenderer.send('actuator:stream-start', streamId, path, body, headers);
    },
    cancelStream: (streamId) => {
      ipcRenderer.send('actuator:stream-cancel', streamId);
    },
    onStreamEvent: (callback) =>
      subscribeIpcChannel('actuator:stream-event', callback),
  },
};

// SSH windows (a switch in additionalArguments): the LS and its paths are
// remote, so laptop file APIs are hidden and the toolkit uses remote ones.
const BACKEND_SWITCH = '--agy-backend=';
const isRemoteWindow =
  process.argv
    .find((a) => a.startsWith(BACKEND_SWITCH))
    ?.slice(BACKEND_SWITCH.length) === 'ssh';

// SSH windows have no script jail.
if (!isRemoteWindow) {
  ipcRenderer.on(
    'agy-script-jail:port',
    (event: IpcRendererEvent, payload?: ScriptJailPortPayload): void => {
      window.postMessage(
        {
          type: 'agy-script-jail-port',
          jailId: payload?.jailId,
        },
        '*',
        event.ports,
      );
    },
  );
}

const ideAPI: IdeAPI = {
  isInstalled: () => ipcRenderer.invoke('ide:is-installed'),
};

const wslAPI: WslAPI = {
  getState: () => ipcRenderer.invoke('wsl:get-state'),
  connect: (distro) => ipcRenderer.invoke('wsl:connect', distro),
};

const desktopMicAPI: DesktopMicAPI = {
  getAccessStatus: () => ipcRenderer.invoke('mic:get-access-status'),
  requestAccess: () => ipcRenderer.invoke('mic:request-access'),
  openSystemPreferences: () =>
    ipcRenderer.invoke('mic:open-system-preferences'),
};

function createLocalSshRemoteAPI(): LocalSshRemoteAPI {
  const progressCallbacks = new Map<number, (message: string) => void>();
  // A random start: a connect from before a reload can't match a new call.
  let lastRequestId = Math.floor(Math.random() * 2 ** 30);

  ipcRenderer.on(
    'ssh:progress',
    (_event: IpcRendererEvent, progress?: SshProgressPayload): void => {
      const callback =
        typeof progress?.requestId === 'number'
          ? progressCallbacks.get(progress.requestId)
          : undefined;
      if (callback && typeof progress?.message === 'string') {
        try {
          callback(progress.message);
        } catch {
          // The page's callback failed; the connect goes on.
        }
      }
    },
  );

  return {
    kind: 'local',
    getState: () => ipcRenderer.invoke('ssh:get-state'),
    listHosts: (options) =>
      ipcRenderer.invoke('ssh:list-hosts', { configFile: options?.configFile }),
    chooseConfigFile: () => ipcRenderer.invoke('ssh:choose-config-file'),
    // Only these fields cross, as plain values.
    forgetRecentHost: (entry) =>
      ipcRenderer.invoke('ssh:forget-recent-host', {
        host: entry?.host,
        configFile: entry?.configFile,
      }),
    connect: async (host, options) => {
      const requestId = ++lastRequestId;
      const onProgress = options?.onProgress;
      if (typeof onProgress === 'function') {
        progressCallbacks.set(requestId, onProgress);
      }
      try {
        return await ipcRenderer.invoke('ssh:connect', host, {
          requestId,
          intent: options?.intent,
          configFile: options?.configFile,
        });
      } catch {
        // The main process refused the call: still a result, not a rejection.
        return {
          ok: false,
          code: 'UNKNOWN',
          message: "Couldn't connect to the SSH host. See the app log.",
        };
      } finally {
        progressCallbacks.delete(requestId);
      }
    },
  };
}

function createRemoteSshRemoteAPI(): RemoteSshRemoteAPI {
  const intentCallbacks = new Set<(intent: SshIntent) => void>();
  const takeIntent = async (): Promise<void> => {
    let intent: unknown;
    try {
      intent = await ipcRenderer.invoke('ssh:take-intent');
    } catch {
      // The page is going away, or its window is no longer an SSH window.
      return;
    }
    if (intent !== 'newProject') {
      return;
    }
    for (const callback of [...intentCallbacks]) {
      try {
        callback(intent);
      } catch {
        // The page's callback failed.
      }
    }
  };

  ipcRenderer.on('ssh:intent', () => {
    if (intentCallbacks.size > 0) {
      void takeIntent();
    }
  });

  return {
    kind: 'ssh',
    getState: () => ipcRenderer.invoke('ssh:get-state'),
    stopServer: () => ipcRenderer.invoke('ssh:stop-server'),
    onIntent: (callback) => {
      if (typeof callback !== 'function') {
        return () => {};
      }
      intentCallbacks.add(callback);
      void takeIntent();
      return () => {
        intentCallbacks.delete(callback);
      };
    },
    openLocalWindow: async () => {
      try {
        await ipcRenderer.invoke('ssh:open-local-window');
      } catch {
        // Refused, e.g. while this window isn't focused.
      }
    },
  };
}

const OPEN_FINISHED_APP_REFUSALS: readonly OpenFinishedAppRefusal[] = [
  'unavailable',
  'invalid_request',
  'not_controlled',
  'denied',
  'screen_locked',
  'not_running',
  'no_user_activation',
];

const FINAL_IMAGE_DATA_URL_RE =
  /^data:image\/(png|jpeg|webp);base64,(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;
const MAX_FINAL_IMAGE_DATA_URL_LEN = Math.ceil((2 * 1024 * 1024) / 3) * 4 + 32;
const MAX_PRELOAD_FINAL_APPS = 8;

function finalScreenshotOf(v: unknown): FinalScreenshot | undefined {
  if (!v || typeof v !== 'object') {
    return undefined;
  }
  const o = v as Record<string, unknown>;
  const rootConversationId = o['rootConversationId'];
  const actorId = o['actorId'];
  const bundleId = o['bundleId'];
  const appName = o['appName'];
  const outcome = o['outcome'];
  const imageDataUrl = o['imageDataUrl'];
  const widthPx = o['widthPx'];
  const heightPx = o['heightPx'];
  const finishedAtMs = o['finishedAtMs'];
  if (
    typeof rootConversationId !== 'string' ||
    rootConversationId === '*' ||
    rootConversationId.length === 0 ||
    rootConversationId.length > 256 ||
    typeof actorId !== 'string' ||
    actorId.length === 0 ||
    actorId.length > 128 ||
    typeof bundleId !== 'string' ||
    !/^[A-Za-z0-9][A-Za-z0-9._-]{0,254}$/.test(bundleId) ||
    typeof appName !== 'string' ||
    appName.length === 0 ||
    appName.length > 256 ||
    (outcome !== 'completed' &&
      outcome !== 'stopped' &&
      outcome !== 'takeover') ||
    typeof imageDataUrl !== 'string' ||
    imageDataUrl.length === 0 ||
    imageDataUrl.length > MAX_FINAL_IMAGE_DATA_URL_LEN ||
    !FINAL_IMAGE_DATA_URL_RE.test(imageDataUrl) ||
    typeof widthPx !== 'number' ||
    !Number.isInteger(widthPx) ||
    widthPx <= 0 ||
    typeof heightPx !== 'number' ||
    !Number.isInteger(heightPx) ||
    heightPx <= 0 ||
    typeof finishedAtMs !== 'number' ||
    !Number.isFinite(finishedAtMs) ||
    finishedAtMs < 0
  ) {
    return undefined;
  }
  const shot: FinalScreenshot = {
    rootConversationId,
    actorId,
    bundleId,
    appName,
    outcome,
    imageDataUrl,
    widthPx,
    heightPx,
    finishedAtMs,
  };
  if (
    typeof o['windowTitle'] === 'string' &&
    o['windowTitle'].length > 0 &&
    o['windowTitle'].length <= 256
  ) {
    shot.windowTitle = o['windowTitle'];
  }
  if (
    typeof o['windowId'] === 'number' &&
    Number.isInteger(o['windowId']) &&
    o['windowId'] > 0
  ) {
    shot.windowId = o['windowId'];
  }
  return shot;
}

function finalScreenshotsOf(v: unknown): FinalScreenshot[] {
  if (!Array.isArray(v)) {
    return [];
  }
  const out: FinalScreenshot[] = [];
  for (const item of v) {
    if (out.length >= MAX_PRELOAD_FINAL_APPS) {
      break;
    }
    const shot = finalScreenshotOf(item);
    if (shot) {
      out.push(shot);
    }
  }
  return out;
}

function finalScreenshotsUpdateOf(
  v: unknown,
): FinalScreenshotsUpdate | undefined {
  if (!v || typeof v !== 'object') {
    return undefined;
  }
  const o = v as Record<string, unknown>;
  const rootConversationId = o['rootConversationId'];
  if (
    typeof rootConversationId !== 'string' ||
    rootConversationId.length === 0 ||
    rootConversationId.length > 256
  ) {
    return undefined;
  }
  const isGlobal = rootConversationId === '*';
  const update: FinalScreenshotsUpdate = {
    rootConversationId,
    screenshots: isGlobal
      ? []
      : finalScreenshotsOf(o['screenshots']).filter(
          (s) => s.rootConversationId === rootConversationId,
        ),
  };
  const suppressedLower = new Set<string>();
  if (Array.isArray(o['suppressedBundleIds'])) {
    const rawSuppressed = o['suppressedBundleIds'] as unknown[];
    for (let i = 0; i < Math.min(rawSuppressed.length, 256); i++) {
      const entry = rawSuppressed[i];
      if (typeof entry === 'string') {
        suppressedLower.add(entry.toLowerCase());
      }
    }
    const ids = rawSuppressed
      .slice(0, 256)
      .filter(
        (x): x is string =>
          typeof x === 'string' &&
          /^[A-Za-z0-9][A-Za-z0-9._-]{0,254}$/.test(x),
      )
      .slice(0, 32);
    if (ids.length > 0) {
      update.suppressedBundleIds = ids;
    }
  }
  const rawRevision = o['policyRevision'];
  const validRevision =
    typeof rawRevision === 'number' &&
    Number.isSafeInteger(rawRevision) &&
    rawRevision > 0
      ? rawRevision
      : undefined;
  const hasInvalidRevision =
    rawRevision !== undefined && validRevision === undefined;
  if (isGlobal && validRevision !== undefined) {
    update.policyRevision = validRevision;
  }
  if (
    isGlobal &&
    o['purgeAll'] !== true &&
    !hasInvalidRevision &&
    Array.isArray(o['allowedBundleIds'])
  ) {
    const ids = (o['allowedBundleIds'] as unknown[])
      .slice(0, 32)
      .filter(
        (x): x is string =>
          typeof x === 'string' &&
          /^[A-Za-z0-9][A-Za-z0-9._-]{0,254}$/.test(x) &&
          !suppressedLower.has(x.toLowerCase()),
      );
    if (ids.length > 0) {
      update.allowedBundleIds = ids;
    }
  }
  if (o['purgeAll'] === true) {
    update.purgeAll = true;
  }
  return update;
}

function openFinishedAppResultOf(v: unknown): OpenFinishedAppResult {
  const o = (v && typeof v === 'object' ? v : {}) as Record<string, unknown>;
  if (o['ok'] === true) {
    return { ok: true };
  }
  return {
    ok: false,
    reason:
      OPEN_FINISHED_APP_REFUSALS.find((x) => x === o['reason']) ??
      'unavailable',
  };
}

const STOP_ALL_SOURCES: readonly StopAllSource[] = [
  'tray',
  'shortcut',
  'viewer',
  'pane',
];

function stopAllEventOf(v: unknown): StopAllEvent | undefined {
  if (!v || typeof v !== 'object') {
    return undefined;
  }
  const o = v as Record<string, unknown>;
  const n = o['stoppedAgents'];
  const src = STOP_ALL_SOURCES.find((s) => s === o['source']);
  if (typeof n !== 'number' || !Number.isInteger(n) || n < 0 || !src) {
    return undefined;
  }
  return { stoppedAgents: n, source: src };
}

const PRELOAD_BROWSER_DENIED_CHANNEL = 'computer-preview:browser-denied';
const PRELOAD_BROWSER_DENIED_KEYS = new Set<string>([
  'rootConversationId',
  'cascadeId',
  'browserName',
  'bundleId',
]);
const PRELOAD_BROWSER_DENIED_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const PRELOAD_BROWSER_DENIED_BUNDLE_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,253}\*?$/;
const PRELOAD_BROWSER_DENIED_MAX_NAME = 64;
const PRELOAD_BROWSER_DENIED_MAX_BUNDLE = 256;
const PRELOAD_BROWSER_DENIED_CONTROL_RE =
  // eslint-disable-next-line no-control-regex
  /[\u0000-\u001F\u007F-\u009F\u2028\u2029\p{Cf}]/gu;

function stripPreloadLoneSurrogates(input: string): string {
  let out = '';
  for (let i = 0; i < input.length; i++) {
    const code = input.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = i + 1 < input.length ? input.charCodeAt(i + 1) : 0;
      if (next >= 0xdc00 && next <= 0xdfff) {
        out += input[i] + input[i + 1];
        i += 1;
      }
      continue;
    }
    if (code >= 0xdc00 && code <= 0xdfff) {
      continue;
    }
    out += input[i];
  }
  return out;
}

function browserDeniedEventOf(raw: unknown): BrowserDeniedEvent | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return undefined;
  }
  const proto = Object.getPrototypeOf(raw) as unknown;
  if (proto !== Object.prototype && proto !== null) {
    return undefined;
  }
  const record = raw as Record<string, unknown>;
  const keys = Object.keys(record);
  if (keys.length !== PRELOAD_BROWSER_DENIED_KEYS.size) {
    return undefined;
  }
  for (const key of keys) {
    if (!PRELOAD_BROWSER_DENIED_KEYS.has(key)) {
      return undefined;
    }
  }
  const rootConversationId = record['rootConversationId'];
  const cascadeId = record['cascadeId'];
  const rawBrowserName = record['browserName'];
  const bundleId = record['bundleId'];
  if (
    typeof rootConversationId !== 'string' ||
    typeof cascadeId !== 'string' ||
    typeof rawBrowserName !== 'string' ||
    typeof bundleId !== 'string'
  ) {
    return undefined;
  }
  if (
    !PRELOAD_BROWSER_DENIED_ID_RE.test(rootConversationId) ||
    !PRELOAD_BROWSER_DENIED_ID_RE.test(cascadeId)
  ) {
    return undefined;
  }
  if (
    rawBrowserName.length === 0 ||
    rawBrowserName.length > PRELOAD_BROWSER_DENIED_MAX_NAME
  ) {
    return undefined;
  }
  const browserName = stripPreloadLoneSurrogates(rawBrowserName)
    .replace(PRELOAD_BROWSER_DENIED_CONTROL_RE, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (
    browserName.length === 0 ||
    browserName.length > PRELOAD_BROWSER_DENIED_MAX_NAME
  ) {
    return undefined;
  }
  if (
    bundleId.length === 0 ||
    bundleId.length > PRELOAD_BROWSER_DENIED_MAX_BUNDLE ||
    !PRELOAD_BROWSER_DENIED_BUNDLE_RE.test(bundleId)
  ) {
    return undefined;
  }
  return { rootConversationId, cascadeId, browserName, bundleId };
}

function actorIdsOf(v: unknown): string[] {
  return Array.isArray(v)
    ? v.filter((x): x is string => typeof x === 'string').slice(0, 32)
    : [];
}

function activeAgentScopesOf(v: unknown): ActiveAgentScope[] {
  if (!Array.isArray(v)) {
    return [];
  }
  const out: ActiveAgentScope[] = [];
  for (const item of v) {
    if (out.length >= 32) {
      break;
    }
    if (!item || typeof item !== 'object') {
      continue;
    }
    const { actorId, rootConversationId } = item as Record<string, unknown>;
    if (typeof actorId === 'string' && typeof rootConversationId === 'string') {
      out.push({ actorId, rootConversationId });
    }
  }
  return out;
}

function permissionsOf(v: unknown): ComputerPermissions {
  const o = (v && typeof v === 'object' ? v : {}) as Record<string, unknown>;
  return {
    accessibility: o['accessibility'] === true,
    screenRecording: o['screenRecording'] === true,
    screenRecordingNeedsRelaunch: o['screenRecordingNeedsRelaunch'] === true,
    // One of the two known names; anything else reads as the old one.
    accessibilityPaneName:
      o['accessibilityPaneName'] === 'Device Control and Data Access'
        ? 'Device Control and Data Access'
        : 'Accessibility',
  };
}

const PANE_REGISTRATIONS: readonly PaneRegistration[] = [
  'prompted',
  'already-granted',
  'skipped',
  'failed',
];

function openSettingsResultOf(v: unknown): OpenSettingsResult {
  const o = (v && typeof v === 'object' ? v : {}) as Record<string, unknown>;
  const r = PANE_REGISTRATIONS.find((x) => x === o['registered']);
  const name = o['appName'];
  return {
    registered: r ?? 'failed',
    promptedThisSession: o['promptedThisSession'] === true,
    guide: o['guide'] === 'shown' ? 'shown' : 'unavailable',
    appName: typeof name === 'string' ? name.slice(0, 256) : '',
  };
}

/**
 * Truncates `v` to at most `max` Unicode code points, replacing the last kept
 * code point with U+2026 when truncated. Kept inline because sandboxed preload
 * cannot use relative runtime imports; matches `capStr` in
 * `src/computer/desktopHelperDriver.ts` without splitting surrogate pairs or
 * allocating an array over the full string.
 */
function capCodePoints(v: string, max: number): string {
  if (max <= 0) {
    return '';
  }
  if (v.length <= max) {
    return v;
  }
  let count = 0;
  let end = 0;
  for (const ch of v) {
    if (count === max) {
      return `${v.slice(0, end)}\u2026`;
    }
    if (count < max - 1) {
      end += ch.length;
    }
    count++;
  }
  return v;
}

/** P0-1B: a parked confirmation from main, only its known fields. */
function parkedConfirmationOf(v: unknown): ParkedConfirmation | null {
  if (!v || typeof v !== 'object') {
    return null;
  }
  const o = v as Record<string, unknown>;
  const s = (k: unknown, max = 500): string =>
    typeof k === 'string' ? capCodePoints(k, max) : '';
  const sn = (k: unknown, max = 500): string | null =>
    typeof k === 'string' && k ? capCodePoints(k, max) || null : null;
  const el = (
    o['element'] && typeof o['element'] === 'object' ? o['element'] : {}
  ) as Record<string, unknown>;
  return {
    category: s(o['category'], 16),
    source: o['source'] === 'layer2' ? 'layer2' : 'layer1',
    ruleId: s(o['ruleId'], 64),
    appName: s(o['appName'], 120),
    bundleId: s(o['bundleId'], 255),
    windowTitle: s(o['windowTitle'], 120),
    element: {
      role: s(el['role'], 40),
      subrole: s(el['subrole'], 40),
      label: s(el['label'], 120),
    },
    method: s(o['method'], 64),
    textToSend: sn(o['textToSend']),
    recipient: sn(o['recipient'], 120),
    host: sn(o['host'], 120),
    secureField: o['secureField'] === true,
    agentSays: null,
    expiresAtMs: typeof o['expiresAtMs'] === 'number' ? o['expiresAtMs'] : 0,
    canApprove: o['canApprove'] === true && o['secureField'] !== true,
  };
}

const CONFIRM_REFUSALS: readonly ConfirmRefusal[] = [
  'unavailable',
  'not_shown',
  'too_soon',
  'not_focused',
  'no_user_activation',
  'cannot_approve',
  'already_decided',
];

/** P0-1B: main's answer to confirmParkedOp. */
function confirmResultOf(v: unknown): ConfirmResult {
  const o = (v && typeof v === 'object' ? v : {}) as Record<string, unknown>;
  if (o['ok'] === true) {
    return { ok: true };
  }
  const r = CONFIRM_REFUSALS.find((x) => x === o['reason']);
  return { ok: false, reason: r ?? 'unavailable' };
}

/** A real user gesture in this frame (transient user activation). */
function userActivated(): boolean {
  const a = (
    globalThis as unknown as { navigator?: { userActivation?: { isActive?: boolean } } }
  ).navigator?.userActivation;
  return a?.isActive === true;
}

const OK_REASONS: readonly OkReason[] = [
  'invalid',
  'denied',
  'never_always',
  'unavailable',
  'full',
  'not_focused',
  'no_user_activation',
  'cannot_always',
];

const CONSENT_REFUSALS: readonly ConsentRefusal[] = [
  'unavailable',
  'not_shown',
  'too_soon',
  'not_focused',
  'no_user_activation',
  'cannot_always',
  'denied',
];

// Kept inline (no relative runtime imports) because preload runs sandboxed;
// mirrors src/computer/appIconFormat.ts and AUIT's MAX_APP_ICON_DATA_URL_LENGTH.
const MAX_APP_ICON_DATA_URL_LENGTH = 131072;
const PNG_ICON_DATA_URL_PREFIX = 'data:image/png;base64,';
const NON_BASE64_CHAR_RE = /[^A-Za-z0-9+/]/;
const APP_ICON_BUNDLE_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,254}$/;
const APP_ICON_STRICT_BUNDLE_ID_RE =
  /^[A-Za-z0-9][A-Za-z0-9_-]*(?:\.[A-Za-z0-9][A-Za-z0-9_-]*)+$/;
const APP_ICON_WINDOWS_EXE_RE =
  /^[A-Za-z0-9][A-Za-z0-9._+ -]{0,250}\.[Ee][Xx][Ee]$/;
const MAX_APP_ICON_NAME_LENGTH = 120;
const APP_ICON_STRIP_DISPLAY_CHARS_RE = /\p{Cc}|\p{Cf}|\p{Cs}|\p{Zl}|\p{Zp}/gu;
const APP_ICON_DOT_LOOKALIKES_RE =
  /[\u00b7\u0387\u2022\u2027\u2219\u22c5\u30fb\uff65]/g;
const hasOwn = Object.prototype.hasOwnProperty;

function isValidAppIconBundleId(v: unknown): v is string {
  if (typeof v !== 'string' || v.length === 0 || v.length > 255) {
    return false;
  }
  if (APP_ICON_BUNDLE_ID_RE.test(v) && APP_ICON_STRICT_BUNDLE_ID_RE.test(v)) {
    return true;
  }
  return (
    APP_ICON_WINDOWS_EXE_RE.test(v) &&
    v.charCodeAt(v.length - 5) !== 0x20 /* ' ' */ &&
    !v.includes('  ') &&
    !v.includes('..')
  );
}

/** Bounded (<= 128 KiB), strictly padded RFC-4648 PNG data URL, else null. */
function appIconDataUrlOf(v: unknown): string | null {
  if (
    typeof v !== 'string' ||
    v.length > MAX_APP_ICON_DATA_URL_LENGTH ||
    !v.startsWith(PNG_ICON_DATA_URL_PREFIX)
  ) {
    return null;
  }
  const payload = v.slice(PNG_ICON_DATA_URL_PREFIX.length);
  const len = payload.length;
  if (len === 0 || (len & 3) !== 0) {
    return null;
  }
  let bodyEnd = len;
  if (payload.charCodeAt(len - 1) === 0x3d /* '=' */) {
    bodyEnd =
      payload.charCodeAt(len - 2) === 0x3d /* '=' */ ? len - 2 : len - 1;
  }
  return NON_BASE64_CHAR_RE.test(payload.slice(0, bodyEnd)) ? null : v;
}

function appIconNameOf(v: unknown, fallback: string): string {
  if (typeof v !== 'string') {
    return fallback;
  }
  let cleaned = v
    .normalize('NFKC')
    .replace(APP_ICON_STRIP_DISPLAY_CHARS_RE, '')
    .replace(APP_ICON_DOT_LOOKALIKES_RE, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (cleaned.length > MAX_APP_ICON_NAME_LENGTH) {
    cleaned = cleaned.slice(0, MAX_APP_ICON_NAME_LENGTH);
    const last = cleaned.charCodeAt(cleaned.length - 1);
    if (last >= 0xd800 && last <= 0xdbff) {
      cleaned = cleaned.slice(0, -1);
    }
    cleaned = cleaned.trimEnd();
  }
  return cleaned || fallback;
}

/** Main's cached app icon payload, only its own known fields and matching id. */
function appIconOf(
  v: unknown,
  requestedBundleId: string,
): AppIconPayload | null {
  if (!v || typeof v !== 'object' || Array.isArray(v)) {
    return null;
  }
  const proto = Object.getPrototypeOf(v) as unknown;
  if (proto !== Object.prototype && proto !== null) {
    return null;
  }
  const o = v as Record<string, unknown>;
  const bundleId = hasOwn.call(o, 'bundleId') ? o['bundleId'] : undefined;
  if (
    !isValidAppIconBundleId(bundleId) ||
    bundleId.toLowerCase() !== requestedBundleId.toLowerCase()
  ) {
    return null;
  }
  const iconDataUrl = appIconDataUrlOf(
    hasOwn.call(o, 'iconDataUrl') ? o['iconDataUrl'] : undefined,
  );
  if (!iconDataUrl) {
    return null;
  }
  const rawName = hasOwn.call(o, 'name') ? o['name'] : undefined;
  return {
    bundleId,
    name: appIconNameOf(rawName, bundleId),
    iconDataUrl,
  };
}

/** P0-1A H2: main's consent card view, only its known fields. */
function appConsentOf(v: unknown): AppConsentView | null {
  if (!v || typeof v !== 'object') {
    return null;
  }
  const o = v as Record<string, unknown>;
  const tiers: readonly AppTier[] = ['denied', 'never_always', 'normal'];
  const tier = tiers.find((t) => t === o['tier']);
  if (
    typeof o['token'] !== 'string' ||
    !/^[A-Za-z0-9_-]{22}$/.test(o['token']) ||
    typeof o['bundleId'] !== 'string' ||
    !tier
  ) {
    return null;
  }
  return {
    token: o['token'],
    bundleId: o['bundleId'].slice(0, 255),
    name: typeof o['name'] === 'string' ? o['name'].slice(0, 256) : '',
    iconDataUrl: appIconDataUrlOf(o['iconDataUrl']),
    tier,
    canAlways: o['canAlways'] === true && tier === 'normal',
    identityVerified: o['identityVerified'] === true,
  };
}

/** Main's {ok} answer, only its known fields. */
function okOf(v: unknown): OkResult {
  const o = (v && typeof v === 'object' ? v : {}) as Record<string, unknown>;
  if (o['ok'] === true) {
    return { ok: true };
  }
  const r = OK_REASONS.find((x) => x === o['reason']);
  return { ok: false, reason: r ?? 'unavailable' };
}

/** P0-1A: main's app policies, only their known fields. */
function appPoliciesOf(v: unknown): AppPoliciesView {
  const o = (v && typeof v === 'object' ? v : {}) as Record<string, unknown>;
  const statuses: readonly AppPoliciesView['status'][] = [
    'none',
    'ok',
    'tampered',
    'unavailable',
  ];
  const tiers: readonly AppTier[] = ['denied', 'never_always', 'normal'];
  const status = statuses.find((s) => s === o['status']) ?? 'none';
  const apps = Array.isArray(o['apps'])
    ? (o['apps'] as unknown[]).slice(0, 64)
    : [];
  return {
    status,
    apps: apps.flatMap((a): AppPolicyEntry[] => {
      const x = (a && typeof a === 'object' ? a : {}) as Record<
        string,
        unknown
      >;
      const policy =
        x['policy'] === 'always' || x['policy'] === 'never'
          ? x['policy']
          : undefined;
      if (typeof x['bundleId'] !== 'string' || !policy) {
        return [];
      }
      return [
        {
          bundleId: x['bundleId'].slice(0, 255),
          name: typeof x['name'] === 'string' ? x['name'].slice(0, 256) : '',
          iconDataUrl: appIconDataUrlOf(x['iconDataUrl']),
          policy,
          tier: tiers.find((t) => t === x['tier']) ?? 'normal',
          identityVerified: x['identityVerified'] === true,
          lastUsedAt:
            typeof x['lastUsedAt'] === 'number' ? x['lastUsedAt'] : null,
        },
      ];
    }),
  };
}

const PREVIEW_DECODE_PROBE_TIMEOUT_MS = 500;
const PREVIEW_DECODE_PROBE_TIMEOUT = Symbol('previewDecodeProbeTimeout');
const PREVIEW_DEFAULT_PROFILE_LEVEL_RE: Record<PreviewBaselinePrefix, RegExp> =
  {
    '42e0': /(^|[\s;])(profile-level-id\s*=\s*42e0)1f\b/i,
    '42c0': /(^|[\s;])(profile-level-id\s*=\s*42c0)1f\b/i,
    '4200': /(^|[\s;])(profile-level-id\s*=\s*4200)1f\b/i,
  };
const PREVIEW_MAX_TRACKED_OFFERS = 8;
const cachedPreviewReceiveLevelHex = new Map<
  PreviewBaselinePrefix,
  Promise<string | null>
>();
const previewOfferAsymmetry = new Map<
  string,
  Map<string, Map<string, PreviewBaselinePrefix>>
>();

function isPreviewBaselinePrefix(v: string): v is PreviewBaselinePrefix {
  return v === '42e0' || v === '42c0' || v === '4200';
}

function isPreviewSupportedOfferLevelHex(levelHex: string): boolean {
  const lvl = parseInt(levelHex, 16);
  return (
    lvl === 20 ||
    lvl === 21 ||
    lvl === 22 ||
    lvl === 30 ||
    lvl === 31 ||
    lvl === 32 ||
    lvl === 40 ||
    lvl === 41 ||
    lvl === 42 ||
    lvl === 50 ||
    lvl === 51 ||
    lvl === 52 ||
    lvl === 60 ||
    lvl === 61 ||
    lvl === 62
  );
}

function probeLocalPreviewH264LevelHex(
  prefix: PreviewBaselinePrefix,
): Promise<string | null> {
  const hit = cachedPreviewReceiveLevelHex.get(prefix);
  if (hit) {
    return hit;
  }
  let sawTimeout = false;
  const probe = (async (): Promise<string | null> => {
    const vd = (
      globalThis as unknown as {
        VideoDecoder?: {
          isConfigSupported?: (config: {
            codec: string;
            codedWidth: number;
            codedHeight: number;
          }) => Promise<{ supported?: boolean } | null | undefined>;
        };
      }
    ).VideoDecoder;
    if (
      (typeof vd !== 'function' && typeof vd !== 'object') ||
      typeof vd?.isConfigSupported !== 'function'
    ) {
      return null;
    }
    const checkSupport = vd.isConfigSupported.bind(vd);
    const candidates = [
      { hex: '33', codedWidth: 2560, codedHeight: 2560 },
      { hex: '32', codedWidth: 2560, codedHeight: 1600 },
      { hex: '28', codedWidth: 1920, codedHeight: 1080 },
    ];
    for (const c of candidates) {
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        // Attach a rejection handler before Promise.race so a late rejection
        // after timeout never becomes an unhandled rejection.
        const supportCheck = Promise.resolve()
          .then(() =>
            checkSupport({
              codec: `avc1.${prefix}${c.hex}`,
              codedWidth: c.codedWidth,
              codedHeight: c.codedHeight,
            }),
          )
          .catch(() => null);
        const res = await Promise.race([
          supportCheck,
          new Promise<typeof PREVIEW_DECODE_PROBE_TIMEOUT>((resolve) => {
            timer = setTimeout(
              () => resolve(PREVIEW_DECODE_PROBE_TIMEOUT),
              PREVIEW_DECODE_PROBE_TIMEOUT_MS,
            );
          }),
        ]);
        if (res === PREVIEW_DECODE_PROBE_TIMEOUT) {
          sawTimeout = true;
          continue;
        }
        if (res?.supported === true) {
          return c.hex;
        }
      } finally {
        if (timer !== undefined) {
          clearTimeout(timer);
        }
      }
    }
    return null;
  })().then((hex) => {
    // Do not permanently cache cold-start GPU timeouts.
    if (sawTimeout && cachedPreviewReceiveLevelHex.get(prefix) === probe) {
      cachedPreviewReceiveLevelHex.delete(prefix);
    }
    return hex;
  });
  cachedPreviewReceiveLevelHex.set(prefix, probe);
  return probe;
}

function previewFmtpMap(params: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const part of params.split(';')) {
    const eq = part.indexOf('=');
    if (eq > 0) {
      out.set(
        part.slice(0, eq).trim().toLowerCase(),
        part.slice(eq + 1).trim(),
      );
    }
  }
  return out;
}

/**
 * Maps each active offered `m=video` section (`mid:<mid>` or `idx:<i>`) to its
 * exact per-payload-type Baseline/Constrained Baseline H.264 codecs that
 * advertise `H264/90000`, `packetization-mode=1`, `level-asymmetry-allowed=1`,
 * and a supported Annex A level (`>= 2.0`).
 */
function previewOfferAsymmetryCodecs(
  offerSdp: string,
): Map<string, Map<string, PreviewBaselinePrefix>> {
  const sections = new Map<string, Map<string, PreviewBaselinePrefix>>();
  let idx = -1;
  let inVideo = false;
  let active = false;
  let mid = '';
  let mLinePts = new Set<string>();
  let rtpmap = new Map<string, string | null>();
  let fmtp = new Map<string, Map<string, string> | null>();
  const flush = (): void => {
    if (!inVideo || !active) {
      return;
    }
    const eligible = new Map<string, PreviewBaselinePrefix>();
    for (const pt of mLinePts) {
      const codec = rtpmap.get(pt);
      const params = fmtp.get(pt);
      if (!codec || !/^h264\/90000(?:\s|$)/i.test(codec) || !params) {
        continue;
      }
      if (
        params.get('level-asymmetry-allowed') !== '1' ||
        params.get('packetization-mode') !== '1'
      ) {
        continue;
      }
      const plid = (params.get('profile-level-id') ?? '').toLowerCase();
      if (plid.length !== 6) {
        continue;
      }
      const prefix = plid.slice(0, 4);
      const levelHex = plid.slice(4, 6);
      if (
        isPreviewBaselinePrefix(prefix) &&
        /^[0-9a-f]{2}$/.test(levelHex) &&
        isPreviewSupportedOfferLevelHex(levelHex)
      ) {
        eligible.set(pt, prefix);
      }
    }
    if (eligible.size > 0) {
      sections.set(mid ? `mid:${mid}` : `idx:${idx}`, eligible);
    }
  };
  for (const raw of offerSdp.split(/\r?\n/)) {
    const line = raw.trim();
    if (line.startsWith('m=')) {
      flush();
      inVideo = line.startsWith('m=video ');
      if (inVideo) {
        idx++;
        const parts = line.split(/\s+/);
        const port = Number(parts[1]);
        active = Number.isInteger(port) && port > 0;
        mid = '';
        mLinePts = new Set(parts.slice(3));
        rtpmap = new Map();
        fmtp = new Map();
      }
      continue;
    }
    if (!inVideo || !active) {
      continue;
    }
    if (line.startsWith('a=mid:')) {
      mid = line.slice('a=mid:'.length).trim();
    } else if (line === 'a=inactive' || line === 'a=recvonly') {
      active = false;
    } else if (line.startsWith('a=rtpmap:')) {
      const m = /^a=rtpmap:(\d+)\s+(.+)$/.exec(line);
      if (m) {
        rtpmap.set(m[1], rtpmap.has(m[1]) ? null : m[2].trim());
      }
    } else if (line.startsWith('a=fmtp:')) {
      const m = /^a=fmtp:(\d+)\s+(.+)$/.exec(line);
      if (m) {
        fmtp.set(m[1], fmtp.has(m[1]) ? null : previewFmtpMap(m[2]));
      }
    }
  }
  flush();
  return sections;
}

function parseActivePreviewAnswerSections(
  lines: string[],
): ParsedAnswerSection[] {
  const out: ParsedAnswerSection[] = [];
  let videoIdx = -1;
  let secStart = -1;
  const collect = (start: number, end: number, idx: number): void => {
    const headerParts = lines[start].trim().split(/\s+/);
    const port = Number(headerParts[1]);
    if (!Number.isInteger(port) || port <= 0) {
      return;
    }
    let mid = '';
    const rtpmap = new Map<string, string | null>();
    const fmtpLines = new Map<string, number | null>();
    for (let i = start + 1; i < end; i++) {
      const t = lines[i].trim();
      if (t === 'a=inactive' || t === 'a=sendonly') {
        return;
      }
      if (t.startsWith('a=mid:')) {
        mid = t.slice('a=mid:'.length).trim();
      } else if (t.startsWith('a=rtpmap:')) {
        const m = /^a=rtpmap:(\d+)\s+(.+)$/.exec(t);
        if (m) {
          rtpmap.set(m[1], rtpmap.has(m[1]) ? null : m[2].trim());
        }
      } else if (t.startsWith('a=fmtp:')) {
        const m = /^a=fmtp:(\d+)\s+(.+)$/.exec(t);
        if (m) {
          fmtpLines.set(m[1], fmtpLines.has(m[1]) ? null : i);
        }
      }
    }
    out.push({
      idx,
      sec: {
        start,
        mLinePts: new Set(headerParts.slice(3)),
        mid,
        rtpmap,
        fmtpLines,
      },
    });
  };
  for (let i = 0; i < lines.length; i++) {
    const t = lines[i].trim();
    if (t.startsWith('m=')) {
      if (secStart >= 0) {
        collect(secStart, i, videoIdx);
        secStart = -1;
      }
      if (t.startsWith('m=video ')) {
        videoIdx++;
        secStart = i;
      }
    }
  }
  if (secStart >= 0) {
    collect(secStart, lines.length, videoIdx);
  }
  return out;
}

function matchingPreviewAnswerFormatLines(
  lines: string[],
  offerSections: Map<string, Map<string, PreviewBaselinePrefix>>,
): Array<{ lineIdx: number; prefix: PreviewBaselinePrefix }> {
  const matches: Array<{ lineIdx: number; prefix: PreviewBaselinePrefix }> = [];
  for (const { idx, sec } of parseActivePreviewAnswerSections(lines)) {
    const offerPts = offerSections.get(sec.mid ? `mid:${sec.mid}` : `idx:${idx}`);
    if (!offerPts || offerPts.size === 0) {
      continue;
    }
    for (const [pt, lineIdx] of sec.fmtpLines) {
      if (lineIdx === null || !sec.mLinePts.has(pt)) {
        continue;
      }
      const offerPrefix = offerPts.get(pt);
      const codec = sec.rtpmap.get(pt);
      if (!offerPrefix || !codec || !/^h264\/90000(?:\s|$)/i.test(codec)) {
        continue;
      }
      const m = /^a=fmtp:(\d+)\s+(.+)$/.exec(lines[lineIdx].trim());
      if (!m || m[1] !== pt) {
        continue;
      }
      const p = previewFmtpMap(m[2]);
      const plid = (p.get('profile-level-id') ?? '').toLowerCase();
      if (
        p.get('level-asymmetry-allowed') === '1' &&
        p.get('packetization-mode') === '1' &&
        plid === `${offerPrefix}1f`
      ) {
        matches.push({ lineIdx, prefix: offerPrefix });
      }
    }
  }
  return matches;
}

/**
 * Collects the distinct Baseline profile/constraint prefixes eligible for
 * exact per-PT level promotion in `answerSdp` against `offerSections`.
 */
function candidatePreviewAnswerPrefixes(
  answerSdp: string,
  offerSections: Map<string, Map<string, PreviewBaselinePrefix>>,
): Set<PreviewBaselinePrefix> {
  const out = new Set<PreviewBaselinePrefix>();
  for (const m of matchingPreviewAnswerFormatLines(
    answerSdp.split(/\r?\n/),
    offerSections,
  )) {
    out.add(m.prefix);
  }
  return out;
}

/**
 * Promotes Chromium's default `profile-level-id=42(e0|c0|00)1f` in active
 * receiving `m=video` sections of `answerSdp` strictly per payload type:
 * `a=fmtp:<pt>` is updated iff `<pt>` is listed in the section's `m=video`,
 * maps uniquely to `a=rtpmap:<pt> H264/90000`, has a unique `a=fmtp:<pt>` with
 * `level-asymmetry-allowed=1` and `packetization-mode=1`, matches the exact
 * same `<pt>` and `profile_idc`/constraints prefix in the corresponding offer
 * section, and `levelHexByPrefix` carries a verified ceiling for that prefix.
 * RTX, non-H.264, `packetization-mode=0`, non-asymmetric, explicit non-`1f`,
 * and other H.264 payload types stay untouched.
 */
function promoteLocalPreviewAnswerLevel(
  answerSdp: string,
  levelHexByPrefix: Map<PreviewBaselinePrefix, string>,
  offerSections: Map<string, Map<string, PreviewBaselinePrefix>>,
): string {
  if (levelHexByPrefix.size === 0 || offerSections.size === 0) {
    return answerSdp;
  }
  const eol = answerSdp.includes('\r\n') ? '\r\n' : '\n';
  const lines = answerSdp.split(/\r?\n/);
  for (const { lineIdx, prefix } of matchingPreviewAnswerFormatLines(
    lines,
    offerSections,
  )) {
    const levelHex = levelHexByPrefix.get(prefix);
    if (levelHex && /^(?:28|32|33)$/.test(levelHex)) {
      lines[lineIdx] = lines[lineIdx].replace(
        PREVIEW_DEFAULT_PROFILE_LEVEL_RE[prefix],
        `$1$2${levelHex}`,
      );
    }
  }
  return lines.join(eol);
}

const PRELOAD_FG_STAGE_STATES = new Set<string>([
  'IDLE',
  'FG_TILED',
  'BG_HELD',
  'FG_UNTILED',
]);
const PRELOAD_FG_STAGE_EXIT_REASONS = new Set<string>([
  'user_exit',
  'bg_app_switch',
  'user_resize',
  'teardown',
]);
const PRELOAD_FG_STAGE_SPLIT_REASONS = new Set<string>([
  'enter',
  'active',
  'hold',
  'untiled',
  'user_exit',
  'bg_app_switch',
  'user_resize',
  'teardown',
]);
const PRELOAD_FG_STAGE_MAX_OWNER_ROOT = 512;

function fgStageActiveMetaOf(
  raw: unknown,
  allowExitReason: boolean,
): FgStageMeta | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return undefined;
  }
  const rec = raw as Record<string, unknown>;
  const out: FgStageMeta = {};
  if (typeof rec['ownerRootConversationId'] === 'string') {
    const trimmed = rec['ownerRootConversationId'].trim();
    if (
      trimmed.length > 0 &&
      trimmed.length <= PRELOAD_FG_STAGE_MAX_OWNER_ROOT
    ) {
      out.ownerRootConversationId = trimmed;
    }
  }
  const rawState = rec['stageState'];
  if (typeof rawState === 'string' && PRELOAD_FG_STAGE_STATES.has(rawState)) {
    out.stageState = rawState as FgStageState;
  }
  const rawSession = rec['stagedSessionId'];
  if (
    typeof rawSession === 'number' &&
    Number.isSafeInteger(rawSession) &&
    rawSession > 0
  ) {
    out.stagedSessionId = rawSession;
  }
  if (typeof rec['splitHeld'] === 'boolean') {
    out.splitHeld = rec['splitHeld'];
  }
  const rawExit = rec['exitReason'];
  if (
    allowExitReason &&
    out.splitHeld !== true &&
    (out.stageState === 'IDLE' ||
      out.stageState === 'FG_UNTILED' ||
      (rawState === undefined && out.stageState === undefined)) &&
    typeof rawExit === 'string' &&
    PRELOAD_FG_STAGE_EXIT_REASONS.has(rawExit)
  ) {
    out.exitReason = rawExit as FgStageExitReason;
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

function fgStageWindowStateOf(raw: unknown): FgStageWindowState {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { active: false, splitHeld: false, stageState: 'IDLE' };
  }
  const rec = raw as Record<string, unknown>;
  const rawState = rec['stageState'];
  const stageState: FgStageState =
    typeof rawState === 'string' && PRELOAD_FG_STAGE_STATES.has(rawState)
      ? (rawState as FgStageState)
      : rec['active'] === true
        ? 'FG_TILED'
        : 'IDLE';
  const active = stageState === 'FG_TILED';
  const splitHeld =
    stageState === 'IDLE'
      ? false
      : typeof rec['splitHeld'] === 'boolean'
        ? rec['splitHeld']
        : stageState === 'FG_TILED' || stageState === 'BG_HELD';
  const meta = fgStageActiveMetaOf(raw, !active && !splitHeld);
  return {
    ...(meta ?? {}),
    active,
    splitHeld,
    stageState,
  };
}

const fgStageActiveSubscribers = new Set<{ callback: FgStageActiveCallback }>();
let fgStageActiveIpcAttached = false;
const dispatchFgStageActive = (
  _event: IpcRendererEvent,
  raw: unknown,
  rawMeta?: unknown,
): void => {
  if (typeof raw !== 'boolean') {
    return;
  }
  const meta = fgStageActiveMetaOf(rawMeta, !raw);
  for (const sub of [...fgStageActiveSubscribers]) {
    try {
      if (meta !== undefined) {
        sub.callback(raw, meta);
      } else {
        sub.callback(raw);
      }
    } catch {
      // Isolate individual subscriber failures.
    }
  }
};

const fgStageSplitHeldSubscribers = new Set<{
  callback: FgStageSplitHeldCallback;
}>();
let fgStageSplitHeldIpcAttached = false;
const dispatchFgStageSplitHeld = (
  _event: IpcRendererEvent,
  raw: unknown,
  rawReason?: unknown,
  rawMeta?: unknown,
): void => {
  if (typeof raw !== 'boolean') {
    return;
  }
  const reason =
    typeof rawReason === 'string' &&
    PRELOAD_FG_STAGE_SPLIT_REASONS.has(rawReason)
      ? (rawReason as FgStageSplitReason)
      : undefined;
  const meta = fgStageActiveMetaOf(rawMeta, !raw);
  for (const sub of [...fgStageSplitHeldSubscribers]) {
    try {
      if (meta !== undefined) {
        sub.callback(raw, reason, meta);
      } else if (reason !== undefined) {
        sub.callback(raw, reason);
      } else {
        sub.callback(raw);
      }
    } catch {
      // Isolate individual subscriber failures.
    }
  }
};

const PREVIEW_PORT_TOKEN_RE = /^[A-Za-z0-9_-]{16,128}$/;
const PREVIEW_PORT_TOKEN_TTL_MS = 5000;
const PREVIEW_MAX_PENDING_PORT_TOKENS = 16;
const useLocalPreviewPort = !isRemoteWindow && process.platform === 'win32';
const pendingPreviewPortTokens = new Map<
  string,
  ReturnType<typeof setTimeout> | undefined
>();

function closePreloadPorts(ports: unknown): void {
  if (!Array.isArray(ports)) {
    return;
  }
  for (const p of ports) {
    try {
      (p as { close?: () => void } | null | undefined)?.close?.();
    } catch {
      // ignore close failures on rejected/unexpected ports
    }
  }
}

function consumePendingPreviewPortToken(token: string): boolean {
  if (!pendingPreviewPortTokens.has(token)) {
    return false;
  }
  const timer = pendingPreviewPortTokens.get(token);
  pendingPreviewPortTokens.delete(token);
  if (timer !== undefined) {
    clearTimeout(timer);
  }
  return true;
}

if (useLocalPreviewPort) {
  ipcRenderer.on(
    'computer-preview:port',
    (event: IpcRendererEvent, payload?: PreviewPortPayload): void => {
      const token = payload?.token;
      const sessionId = payload?.sessionId;
      const ports = event.ports;
      if (
        !Array.isArray(ports) ||
        ports.length !== 1 ||
        !ports[0] ||
        typeof token !== 'string' ||
        typeof sessionId !== 'string' ||
        sessionId.length === 0 ||
        !consumePendingPreviewPortToken(token)
      ) {
        closePreloadPorts(ports);
        return;
      }
      const origin = window.location?.origin;
      if (typeof origin !== 'string' || origin.length === 0 || origin === 'null') {
        closePreloadPorts(ports);
        return;
      }
      try {
        window.postMessage(
          { type: 'agy-computer-preview-port', token, sessionId },
          origin,
          [ports[0]],
        );
      } catch {
        closePreloadPorts(ports);
      }
    },
  );
}

async function openComputerPreviewPort(request: unknown): Promise<{
  sessionId: string;
  type: 'port';
  mids: string[];
}> {
  if (!request || typeof request !== 'object') {
    throw new Error('OPEN_FAILED: bad port request');
  }
  const reqObj = request as Record<string, unknown>;
  const token = reqObj['token'];
  if (typeof token !== 'string' || !PREVIEW_PORT_TOKEN_RE.test(token)) {
    throw new Error('OPEN_FAILED: bad port token');
  }
  if (pendingPreviewPortTokens.has(token)) {
    throw new Error('OPEN_FAILED: duplicate port token');
  }
  if (pendingPreviewPortTokens.size >= PREVIEW_MAX_PENDING_PORT_TOKENS) {
    throw new Error('OPEN_FAILED: too many pending preview ports');
  }
  const maxH264Level =
    typeof reqObj['maxH264Level'] === 'number' &&
    Number.isInteger(reqObj['maxH264Level'])
      ? reqObj['maxH264Level']
      : undefined;
  pendingPreviewPortTokens.set(token, undefined);
  let r: unknown;
  try {
    r = await ipcRenderer.invoke(
      'computer-preview:open-port',
      maxH264Level !== undefined ? { token, maxH264Level } : { token },
    );
  } catch (err) {
    consumePendingPreviewPortToken(token);
    throw err;
  }
  const rec = (r && typeof r === 'object' ? r : {}) as Record<string, unknown>;
  if (rec['ok'] === false) {
    consumePendingPreviewPortToken(token);
    const errObj = (
      rec['error'] && typeof rec['error'] === 'object' ? rec['error'] : {}
    ) as Record<string, unknown>;
    throw new Error(`${String(errObj['code'])}: ${String(errObj['message'])}`);
  }
  if (
    typeof rec['sessionId'] !== 'string' ||
    rec['sessionId'].length === 0 ||
    rec['type'] !== 'port' ||
    !Array.isArray(rec['mids'])
  ) {
    consumePendingPreviewPortToken(token);
    throw new Error('OPEN_FAILED: invalid preview port response');
  }
  if (pendingPreviewPortTokens.has(token)) {
    const timer = setTimeout(() => {
      pendingPreviewPortTokens.delete(token);
    }, PREVIEW_PORT_TOKEN_TTL_MS);
    pendingPreviewPortTokens.set(token, timer);
  }
  return {
    sessionId: rec['sessionId'],
    type: 'port',
    mids: (rec['mids'] as unknown[]).filter(
      (m): m is string => typeof m === 'string',
    ),
  };
}

const computerPreviewAPI = {
  ...(useLocalPreviewPort ? { openPort: openComputerPreviewPort } : {}),
  open: async (): Promise<{
    sessionId: string;
    type: unknown;
    sdp: string;
  }> => {
    const r = (await ipcRenderer.invoke('computer-preview:open')) as {
      ok?: boolean;
      error?: { code?: unknown; message?: unknown };
      sessionId?: string;
      type?: unknown;
      sdp?: string;
    } | null;
    // previewIpc.ts's PreviewOpenResult: a failure rejects as before, now
    // with a stable code first ("SIDECAR_MISSING: ...") the pane can show.
    if (r?.ok === false) {
      throw new Error(`${r.error?.code}: ${r.error?.message}`);
    }
    if (typeof r?.sessionId === 'string' && typeof r?.sdp === 'string') {
      if (previewOfferAsymmetry.size >= PREVIEW_MAX_TRACKED_OFFERS) {
        const oldest = previewOfferAsymmetry.keys().next().value;
        if (oldest !== undefined) {
          previewOfferAsymmetry.delete(oldest);
        }
      }
      previewOfferAsymmetry.set(
        r.sessionId,
        previewOfferAsymmetryCodecs(r.sdp),
      );
    }
    return {
      sessionId: r?.sessionId as string,
      type: r?.type,
      sdp: r?.sdp as string,
    };
  },
  answer: async (sessionId: string, sdp: string): Promise<void> => {
    const offerSections = previewOfferAsymmetry.get(sessionId);
    previewOfferAsymmetry.delete(sessionId);
    let negotiatedSdp = sdp;
    if (typeof sdp === 'string' && offerSections && offerSections.size > 0) {
      const prefixes = candidatePreviewAnswerPrefixes(sdp, offerSections);
      if (prefixes.size > 0) {
        const levelHexByPrefix = new Map<PreviewBaselinePrefix, string>();
        for (const prefix of prefixes) {
          const levelHex = await probeLocalPreviewH264LevelHex(prefix);
          if (levelHex) {
            levelHexByPrefix.set(prefix, levelHex);
          }
        }
        if (levelHexByPrefix.size > 0) {
          negotiatedSdp = promoteLocalPreviewAnswerLevel(
            sdp,
            levelHexByPrefix,
            offerSections,
          );
        }
      }
    }
    await ipcRenderer.invoke(
      'computer-preview:answer',
      sessionId,
      negotiatedSdp,
    );
  },
  renew: (sessionId: string): Promise<unknown> =>
    ipcRenderer.invoke('computer-preview:renew', sessionId),
  close: (sessionId: string): Promise<unknown> => {
    previewOfferAsymmetry.delete(sessionId);
    return ipcRenderer.invoke('computer-preview:close', sessionId);
  },
  getActive: (): Promise<unknown> =>
    ipcRenderer.invoke('computer-preview:get-active'),
  onActive: (callback: (active: boolean) => void): (() => void) => {
    const handler = (_event: IpcRendererEvent, active: unknown): void => {
      callback(active === true);
    };
    ipcRenderer.on('computer-preview:active', handler);
    return () => {
      ipcRenderer.removeListener('computer-preview:active', handler);
    };
  },
  getActiveAgents: async (): Promise<string[]> =>
    actorIdsOf(await ipcRenderer.invoke('computer-preview:get-active-agents')),
  onActiveAgents: (callback: (ids: string[]) => void): (() => void) => {
    const handler = (_event: IpcRendererEvent, ids: unknown): void => {
      callback(actorIdsOf(ids));
    };
    ipcRenderer.on('computer-preview:active-agents', handler);
    return () => {
      ipcRenderer.removeListener('computer-preview:active-agents', handler);
    };
  },
  getActiveAgentScopes: async (): Promise<ActiveAgentScope[]> =>
    activeAgentScopesOf(
      await ipcRenderer.invoke('computer-preview:get-active-agent-scopes'),
    ),
  onActiveAgentScopes: (
    callback: (scopes: ActiveAgentScope[]) => void,
  ): (() => void) => {
    const handler = (_event: IpcRendererEvent, scopes: unknown): void => {
      callback(activeAgentScopesOf(scopes));
    };
    ipcRenderer.on('computer-preview:active-agent-scopes', handler);
    return () => {
      ipcRenderer.removeListener(
        'computer-preview:active-agent-scopes',
        handler,
      );
    };
  },
  getPermissions: async (): Promise<ComputerPermissions> =>
    permissionsOf(await ipcRenderer.invoke('computer-permissions:get')),
  openPermissionSettings: async (pane: string): Promise<OpenSettingsResult> => {
    if (pane !== 'accessibility' && pane !== 'screenRecording') {
      throw new Error('openPermissionSettings: unknown pane');
    }
    return openSettingsResultOf(
      await ipcRenderer.invoke('computer-permissions:open-settings', pane),
    );
  },
  closePermissionGuide: async (): Promise<void> => {
    await ipcRenderer.invoke('computer-permissions:close-guide');
  },
  relaunchApp: async (): Promise<void> => {
    await ipcRenderer.invoke('computer-permissions:relaunch');
  },
  syncAgentAttention: async (state: unknown): Promise<void> => {
    try {
      await ipcRenderer.invoke('computer-permissions:sync-attention', state);
    } catch {
      // Computer use is off (no handler) or the snapshot was refused.
    }
  },
  getParkedConfirmation: async (
    displayId: string,
  ): Promise<ParkedConfirmation | null> => {
    if (
      typeof displayId !== 'string' ||
      !/^[A-Za-z0-9_-]{22}$/.test(displayId)
    ) {
      return null;
    }
    try {
      return parkedConfirmationOf(
        await ipcRenderer.invoke(
          'computer-permissions:get-parked-confirmation',
          displayId,
        ),
      );
    } catch {
      return null; // computer use is off
    }
  },
  confirmParkedOp: async (
    displayId: string,
    choice: string,
  ): Promise<ConfirmResult> => {
    // Fail-closed `deny` and `take_over` drop the parked op immediately with
    // zero desktop actuation even when an unfocused tiled-window click consumed
    // transient activation; `approve` (and any unknown choice) requires an
    // active user gesture.
    if (choice !== 'deny' && choice !== 'take_over' && !userActivated()) {
      return { ok: false, reason: 'no_user_activation' };
    }
    try {
      return confirmResultOf(
        await ipcRenderer.invoke(
          'computer-permissions:confirm-parked-op',
          displayId,
          choice,
        ),
      );
    } catch {
      return { ok: false, reason: 'unavailable' };
    }
  },
  getAppPolicies: async (opts?: {
    icons?: boolean;
  }): Promise<AppPoliciesView> => {
    try {
      return appPoliciesOf(
        await ipcRenderer.invoke(
          'computer-permissions:get-app-policies',
          opts?.icons === true ? { icons: true } : {},
        ),
      );
    } catch {
      return { status: 'none', apps: [] };
    }
  },
  setAppPolicy: async (
    bundleId: string,
    choice: string,
    name?: string,
  ): Promise<OkResult> => {
    if (!userActivated()) {
      return { ok: false, reason: 'no_user_activation' };
    }
    try {
      return okOf(
        await ipcRenderer.invoke(
          'computer-permissions:set-app-policy',
          bundleId,
          choice,
          name,
        ),
      );
    } catch {
      return { ok: false, reason: 'unavailable' };
    }
  },
  getAppConsent: async (appKey: string): Promise<AppConsentView | null> => {
    if (
      typeof appKey !== 'string' ||
      appKey.length === 0 ||
      appKey.length > 255
    ) {
      return null;
    }
    try {
      return appConsentOf(
        await ipcRenderer.invoke('computer-permissions:get-app-consent', appKey),
      );
    } catch {
      return null; // computer use is off
    }
  },
  getAppIcon: async (bundleId: string): Promise<AppIconPayload | null> => {
    if (!isValidAppIconBundleId(bundleId)) {
      return null;
    }
    try {
      return appIconOf(
        await ipcRenderer.invoke('computer-preview:get-app-icon', bundleId),
        bundleId,
      );
    } catch {
      return null; // computer use is off or unavailable
    }
  },
  setAppPolicyFromCard: async (
    token: string,
    choice: string,
  ): Promise<ConsentResult> => {
    if (!userActivated()) {
      return { ok: false, reason: 'no_user_activation' };
    }
    const v = await ipcRenderer
      .invoke('computer-permissions:set-app-policy-from-card', token, choice)
      .catch(() => undefined);
    const o = (v && typeof v === 'object' ? v : {}) as Record<string, unknown>;
    if (o['ok'] === true) {
      return { ok: true };
    }
    return {
      ok: false,
      reason:
        CONSENT_REFUSALS.find((x) => x === o['reason']) ?? 'unavailable',
    };
  },
  revokeAllAlways: async (): Promise<OkResult> => {
    if (!userActivated()) {
      return { ok: false, reason: 'no_user_activation' };
    }
    try {
      return okOf(
        await ipcRenderer.invoke('computer-permissions:revoke-all-always'),
      );
    } catch {
      return { ok: false, reason: 'unavailable' };
    }
  },
  stopAll: async (): Promise<void> => {
    await ipcRenderer.invoke('computer-preview:stop-all');
  },
  onStopAll: (callback: (event: StopAllEvent) => void): (() => void) => {
    const handler = (_event: IpcRendererEvent, raw: unknown): void => {
      const e = stopAllEventOf(raw);
      if (e) {
        callback(e);
      }
    };
    ipcRenderer.on('computer-preview:stopped-all', handler);
    return () => {
      ipcRenderer.removeListener('computer-preview:stopped-all', handler);
    };
  },
  ...(process.platform === 'darwin'
    ? {
        onBrowserDenied: (
          callback: (event: BrowserDeniedEvent) => void,
        ): (() => void) => {
          if (typeof callback !== 'function') {
            throw new TypeError('onBrowserDenied: callback must be a function');
          }
          let active = true;
          const handler = (_event: IpcRendererEvent, raw: unknown): void => {
            if (!active) {
              return;
            }
            const parsed = browserDeniedEventOf(raw);
            if (parsed) {
              callback(parsed);
            }
          };
          ipcRenderer.on(PRELOAD_BROWSER_DENIED_CHANNEL, handler);
          return () => {
            if (!active) {
              return;
            }
            active = false;
            ipcRenderer.removeListener(PRELOAD_BROWSER_DENIED_CHANNEL, handler);
          };
        },
      }
    : {}),
  stopAgent: async (actorId: string): Promise<void> => {
    await ipcRenderer.invoke('computer-preview:stop-agent', actorId);
  },
  getFinalScreenshots: async (
    rootConversationId: string,
  ): Promise<FinalScreenshot[]> => {
    if (
      typeof rootConversationId !== 'string' ||
      rootConversationId === '*' ||
      rootConversationId.length === 0 ||
      rootConversationId.length > 256
    ) {
      return [];
    }
    try {
      return finalScreenshotsOf(
        await ipcRenderer.invoke(
          'computer-preview:get-final-screenshots',
          rootConversationId,
        ),
      ).filter((s) => s.rootConversationId === rootConversationId);
    } catch {
      return [];
    }
  },
  onFinalScreenshots: (
    callback: (update: FinalScreenshotsUpdate) => void,
  ): (() => void) => {
    const handler = (_event: IpcRendererEvent, raw: unknown): void => {
      const update = finalScreenshotsUpdateOf(raw);
      if (update) {
        callback(update);
      }
    };
    ipcRenderer.on('computer-preview:final-screenshots', handler);
    return () => {
      ipcRenderer.removeListener('computer-preview:final-screenshots', handler);
    };
  },
  dismissFinalScreenshots: async (
    rootConversationId: string,
    bundleId?: string,
  ): Promise<void> => {
    if (
      typeof rootConversationId !== 'string' ||
      rootConversationId === '*' ||
      rootConversationId.length === 0 ||
      rootConversationId.length > 256
    ) {
      return;
    }
    try {
      await ipcRenderer.invoke(
        'computer-preview:dismiss-final-screenshots',
        rootConversationId,
        bundleId,
      );
    } catch {
      // Computer use is off or preview IPC unregistered.
    }
  },
  clearConversationFinalScreenshots: async (
    rootConversationId: string,
  ): Promise<void> => {
    if (
      typeof rootConversationId !== 'string' ||
      rootConversationId === '*' ||
      rootConversationId.length === 0 ||
      rootConversationId.length > 256
    ) {
      return;
    }
    try {
      await ipcRenderer.invoke(
        'computer-preview:clear-conversation-final-screenshots',
        rootConversationId,
      );
    } catch {
      // Computer use is off or preview IPC unregistered.
    }
  },
  openFinishedApp: async (
    rootConversationId: string,
    bundleId: string,
  ): Promise<OpenFinishedAppResult> => {
    if (!userActivated()) {
      return { ok: false, reason: 'no_user_activation' };
    }
    if (
      typeof rootConversationId !== 'string' ||
      rootConversationId === '*' ||
      rootConversationId.length === 0 ||
      rootConversationId.length > 256 ||
      typeof bundleId !== 'string' ||
      !/^[A-Za-z0-9][A-Za-z0-9._-]{0,254}$/.test(bundleId)
    ) {
      return { ok: false, reason: 'invalid_request' };
    }
    try {
      return openFinishedAppResultOf(
        await ipcRenderer.invoke(
          'computer-preview:open-finished-app',
          rootConversationId,
          bundleId,
        ),
      );
    } catch {
      return { ok: false, reason: 'unavailable' };
    }
  },
  getFgStageActive: async (): Promise<boolean> => {
    const raw: unknown = await ipcRenderer.invoke(
      'computer:get-fg-stage-active',
    );
    return raw === true;
  },
  getFgStageState: async (): Promise<FgStageWindowState> => {
    const raw: unknown = await ipcRenderer.invoke(
      'computer:get-fg-stage-state',
    );
    return fgStageWindowStateOf(raw);
  },
  onFgStageActive: (callback: FgStageActiveCallback): (() => void) => {
    if (typeof callback !== 'function') {
      return () => {};
    }
    const sub = { callback };
    fgStageActiveSubscribers.add(sub);
    if (!fgStageActiveIpcAttached) {
      fgStageActiveIpcAttached = true;
      ipcRenderer.on('computer:fg-stage-active', dispatchFgStageActive);
    }
    return () => {
      if (!fgStageActiveSubscribers.delete(sub)) {
        return;
      }
      if (fgStageActiveSubscribers.size === 0 && fgStageActiveIpcAttached) {
        fgStageActiveIpcAttached = false;
        ipcRenderer.removeListener(
          'computer:fg-stage-active',
          dispatchFgStageActive,
        );
      }
    };
  },
  getFgStageSplitHeld: async (): Promise<boolean> => {
    const raw: unknown = await ipcRenderer.invoke(
      'computer:get-fg-stage-split-held',
    );
    return raw === true;
  },
  onFgStageSplitHeld: (callback: FgStageSplitHeldCallback): (() => void) => {
    if (typeof callback !== 'function') {
      return () => {};
    }
    const sub = { callback };
    fgStageSplitHeldSubscribers.add(sub);
    if (!fgStageSplitHeldIpcAttached) {
      fgStageSplitHeldIpcAttached = true;
      ipcRenderer.on('computer:fg-stage-split-held', dispatchFgStageSplitHeld);
    }
    return () => {
      if (!fgStageSplitHeldSubscribers.delete(sub)) {
        return;
      }
      if (
        fgStageSplitHeldSubscribers.size === 0 &&
        fgStageSplitHeldIpcAttached
      ) {
        fgStageSplitHeldIpcAttached = false;
        ipcRenderer.removeListener(
          'computer:fg-stage-split-held',
          dispatchFgStageSplitHeld,
        );
      }
    };
  },
  exitFgStageSplit: async (): Promise<boolean> => {
    const raw: unknown = await ipcRenderer.invoke(
      'computer:exit-fg-stage-split',
    );
    return raw === true;
  },
};

contextBridge.exposeInMainWorld('nativeNotifications', notificationAPI);
contextBridge.exposeInMainWorld('nativeStorage', storageAPI);
contextBridge.exposeInMainWorld('agent', agentAPI);
// Sidecar UIs: the toolkit maps them to plugin:// only where this exists. A
// local window's send sets the laptop's map; an SSH window's only refreshes
// its host's, which main builds from the host's server (remoteSidecars.ts).
contextBridge.exposeInMainWorld('extensions', extensionsAPI);

if (isRemoteWindow) {
  // No laptop-only APIs (updater, logs, deep links with auth codes; main
  // refuses them too). Of electronNative, no built-in browser,
  // script jail or getPathForFile: dropped files get uploaded
  // instead of passing laptop paths to the remote agent. Remote paths can't
  // be shown in Finder either.
  // The toolkit uses window.sshRemote only where window.electronNative exists.
  const remoteNative: RemoteNativeAPI = {
    getZoomLevel: electronNativeAPI.getZoomLevel,
    setTitleBarOverlay: electronNativeAPI.setTitleBarOverlay,
    minimize: electronNativeAPI.minimize,
    maximize: electronNativeAPI.maximize,
    unmaximize: electronNativeAPI.unmaximize,
    isMaximized: electronNativeAPI.isMaximized,
    ...(hasCustomWindowControls ? { customWindowControls: true as const } : {}),
    onMaximizedChange: electronNativeAPI.onMaximizedChange,
    close: electronNativeAPI.close,
    toggleDevTools: electronNativeAPI.toggleDevTools,
    zoomIn: electronNativeAPI.zoomIn,
    zoomOut: electronNativeAPI.zoomOut,
    resetZoom: electronNativeAPI.resetZoom,
    openExternal: electronNativeAPI.openExternal,
    relaunchApp: electronNativeAPI.relaunchApp,
    showContextMenu: electronNativeAPI.showContextMenu,
    closeContextMenu: electronNativeAPI.closeContextMenu,
    revealInFilePicker: () => Promise.resolve(),
  };
  contextBridge.exposeInMainWorld('electronNative', remoteNative);
  contextBridge.exposeInMainWorld('sshRemote', createRemoteSshRemoteAPI());
  // Read-only, so a mic blocked in the OS settings says so here too: the
  // toolkit takes the bridge only with all three methods. requestAccess reads
  // the status (main refuses mic:request-access): getUserMedia shows the OS
  // prompt once the user allows this host the mic.
  // The toolkit's contract (useVoiceBridge.ts's hostMayAsk): in an SSH window
  // desktopMic means the Hub asks once per host before the mic opens, so
  // voice waits on getUserMedia with no timeout until it first opens. The
  // mic permission reads granted until the user says Don't Allow, and denied
  // after; a refusal that still reads granted is "no answer" (an unfocused
  // window, an answer within the arming time, a closed window or dropped
  // host), which voice offers to try again. The question may also wait for
  // another sheet on the window. Change these and voice in SSH windows breaks.
  // TODO(nathanjuan): An explicit sshRemote.getMicAnswer?() instead.
  const remoteDesktopMic: DesktopMicAPI = {
    getAccessStatus: desktopMicAPI.getAccessStatus,
    requestAccess: desktopMicAPI.getAccessStatus,
    openSystemPreferences: desktopMicAPI.openSystemPreferences,
  };
  contextBridge.exposeInMainWorld('desktopMic', remoteDesktopMic);
} else {
  // Repeats updater.ts: on Linux only AppImages update themselves.
  if (process.platform !== 'linux' || process.env.APPIMAGE) {
    contextBridge.exposeInMainWorld('electronUpdater', updaterAPI);
  }
  contextBridge.exposeInMainWorld('dialog', dialogAPI);
  contextBridge.exposeInMainWorld('logs', logsAPI);
  contextBridge.exposeInMainWorld('deepLink', deepLinkAPI);
  contextBridge.exposeInMainWorld('electronNative', electronNativeAPI);
  contextBridge.exposeInMainWorld('ide', ideAPI);
  contextBridge.exposeInMainWorld('wsl', wslAPI);
  contextBridge.exposeInMainWorld('desktopMic', desktopMicAPI);
  contextBridge.exposeInMainWorld('sshRemote', createLocalSshRemoteAPI());
  // Computer pane live preview: this computer's desktop host, local only.
  contextBridge.exposeInMainWorld('agyComputerPreview', computerPreviewAPI);
}

const HEX6_RE = /^#[0-9a-fA-F]{6}$/;
const HEX3_RE = /^#([0-9a-fA-F])([0-9a-fA-F])([0-9a-fA-F])$/;
const RGB_RE =
  /^rgba?\(\s*(\d{1,3})\s*(?:,|\s)\s*(\d{1,3})\s*(?:,|\s)\s*(\d{1,3})(?:\s*[,/]\s*([\d.]+%?))?\s*\)$/i;
const CSS_VAR_RE = /^var\(\s*(--[^,\s)]+)(?:\s*,\s*(.+))?\)$/;

function parseCssColorToHex6(raw: string): string | undefined {
  const s = raw.trim();
  if (!s) {
    return undefined;
  }
  if (HEX6_RE.test(s)) {
    return s.toUpperCase();
  }
  const h3 = HEX3_RE.exec(s);
  if (h3) {
    return `#${h3[1]}${h3[1]}${h3[2]}${h3[2]}${h3[3]}${h3[3]}`.toUpperCase();
  }
  const rgb = RGB_RE.exec(s);
  if (!rgb) {
    return undefined;
  }
  if (rgb[4] !== undefined) {
    const a = rgb[4].endsWith('%')
      ? Number(rgb[4].slice(0, -1)) / 100
      : Number(rgb[4]);
    if (!Number.isFinite(a) || a < 1) {
      return undefined;
    }
  }
  const h2 = (v: string): string =>
    Math.max(0, Math.min(255, Math.round(Number(v))))
      .toString(16)
      .padStart(2, '0');
  return `#${h2(rgb[1])}${h2(rgb[2])}${h2(rgb[3])}`.toUpperCase();
}

// TODO(yushis): Push `wcvBrowser.setThemeColor` directly from toolkit `themeProvider`
// and remove this interim `:root` `--background` MutationObserver bridge.
function installHubSurfaceThemeAutoSync(): void {
  const g = globalThis as unknown as PreloadGlobal;
  if (
    !g.document ||
    typeof g.getComputedStyle !== 'function' ||
    (g.top && g.self && g.top !== g.self)
  ) {
    return;
  }

  let lastSyncedHex = '';
  let observedRoot: Element | null = null;
  const syncNow = (): void => {
    const rootEl = g.document?.documentElement;
    if (!rootEl) {
      return;
    }
    if (observedRoot !== rootEl && typeof g.MutationObserver === 'function') {
      observedRoot = rootEl;
      new g.MutationObserver(syncNow).observe(rootEl, {
        attributes: true,
        attributeFilter: ['style', 'class', 'data-theme'],
      });
    }
    const style = g.getComputedStyle?.(rootEl);
    let cur = style?.getPropertyValue?.('--background')?.trim() ?? '';
    for (let depth = 0; depth < 3 && cur; depth++) {
      const hex = parseCssColorToHex6(cur);
      if (hex) {
        cur = hex;
        break;
      }
      const m = CSS_VAR_RE.exec(cur);
      if (!m) {
        break;
      }
      cur = style?.getPropertyValue?.(m[1])?.trim() || m[2]?.trim() || '';
    }
    const hex = parseCssColorToHex6(cur);
    if (hex && hex !== lastSyncedHex) {
      lastSyncedHex = hex;
      void Promise.resolve(ipcRenderer.invoke('wcv:set-theme-color', hex)).catch(
        () => undefined,
      );
    }
  };

  syncNow();
  g.document.addEventListener?.('DOMContentLoaded', syncNow);
  g.addEventListener?.('load', syncNow);
}

const FLAG_KEY = 'jetski.developer.customFlagOverrides';
const MIG_KEY = `${FLAG_KEY}.migrated`;
const WRITE_EV = 'agy-flag-overrides-write';

const parseFlags = (v: unknown): string | null => {
  try {
    const p: unknown = typeof v === 'string' ? JSON.parse(v) : null;
    return p && typeof p === 'object' && !Array.isArray(p) ? String(v) : null;
  } catch {
    return null;
  }
};

/** Hydrates and mirrors `jetski.developer.customFlagOverrides` via `app_storage.json` across ephemeral LS ports. */
function installCustomFlagOverridesSync(): void {
  const g = globalThis as unknown as PreloadGlobal;
  const h = g.location?.hostname;
  const okHost =
    !g.location ||
    (/^https?:$/.test(g.location.protocol ?? '') &&
      (h === '127.0.0.1' || h === 'localhost'));
  if (!okHost || (g.top && g.self && g.top !== g.self)) {
    return;
  }

  // Own writes not yet acknowledged; their broadcasts are echoed back before
  // the reply, so any broadcast seen meanwhile is superseded by our write.
  let pending = 0;
  const persist = (v: string | null): void => {
    pending++;
    void Promise.resolve(
      ipcRenderer.invoke('storage:update-items', {
        [FLAG_KEY]: v,
        [MIG_KEY]: 'true',
      }),
    )
      .catch(() => {})
      .finally(() => pending--);
  };

  const runMain = (js: string): void =>
    void Promise.resolve(webFrame.executeJavaScript?.(js)).catch(() => {});

  let s: PreloadStorageLike;
  let last: string | null = null;
  let suppress = false;
  try {
    if (!g.localStorage?.getItem || !g.localStorage.setItem) {
      return;
    }
    s = g.localStorage as PreloadStorageLike;
    const m: unknown = ipcRenderer.sendSync?.('storage:get-items-sync');
    if (!m || typeof m !== 'object') {
      // Untrusted sender or IPC failure: never treat as a fresh install.
      return;
    }
    const kv = m as Record<string, unknown>;
    const migrated = MIG_KEY in kv || FLAG_KEY in kv;
    const disk = parseFlags(kv[FLAG_KEY]);
    const localRaw = s.getItem(FLAG_KEY);
    const local = parseFlags(localRaw);
    last = migrated ? disk : local;
    if (disk !== null && localRaw !== disk) {
      s.setItem(FLAG_KEY, disk);
    } else if (!migrated && local !== null) {
      persist(local);
    } else if (migrated && disk === null && localRaw !== null) {
      s.removeItem?.(FLAG_KEY);
    }
  } catch {
    return;
  }

  const syncOut = (): void => {
    try {
      const raw = suppress ? undefined : s.getItem(FLAG_KEY);
      const next = raw ? parseFlags(raw) : null;
      const valid = raw === null || next !== null;
      if (raw !== undefined && valid && next !== last) {
        last = next;
        persist(next);
      }
    } catch {
      // Ignore storage access errors during unload.
    }
  };

  // Not `storage`: that fires when another window on the same origin wrote
  // the shared localStorage, and that window persists its own change.
  [WRITE_EV, 'pagehide', 'beforeunload'].forEach((ev) =>
    g.addEventListener?.(ev, syncOut),
  );
  g.addEventListener?.('visibilitychange', syncOut);

  const kJson = JSON.stringify(FLAG_KEY);
  runMain(
    `(()=>{const P=window.Storage?.prototype,L=window.localStorage,K=${kJson},E=${JSON.stringify(WRITE_EV)};if(!P||!L||P.__agyFlagHook)return;Object.defineProperty(P,'__agyFlagHook',{value:1});const n=()=>{window.dispatchEvent(new Event(E))},si=P.setItem,ri=P.removeItem,cl=P.clear;P.setItem=function(k,v){si.call(this,k,v);if(this===L&&String(k)===K)n()};P.removeItem=function(k){ri.call(this,k);if(this===L&&String(k)===K)n()};P.clear=function(){cl.call(this);if(this===L)n()}})()`,
  );

  ipcRenderer.on(
    'storage:changed',
    (
      _e: IpcRendererEvent,
      changes: Record<string, unknown> | null | undefined,
    ): void => {
      const raw =
        changes && FLAG_KEY in changes ? changes[FLAG_KEY] : undefined;
      const next = raw === null ? null : parseFlags(raw);
      if (raw === undefined || (raw !== null && next === null)) {
        return;
      }
      try {
        const cur = s.getItem(FLAG_KEY);
        if (cur === next) {
          last = next;
          return;
        }
        // A local value not yet persisted (or a newer write from another window
        // sharing this origin) wins over a possibly stale broadcast.
        if (pending > 0 || cur !== last) {
          return;
        }
        last = next;
        suppress = true;
        if (next === null) {
          s.removeItem?.(FLAG_KEY);
        } else {
          s.setItem(FLAG_KEY, next);
        }
        runMain(
          `window.dispatchEvent(new StorageEvent('storage',{key:${kJson},newValue:${JSON.stringify(next)},storageArea:window.localStorage}))`,
        );
      } catch {
        // Ignore teardown write failures.
      } finally {
        suppress = false;
      }
    },
  );
}

// wcvZOrderController.ts's WCV_HUB_*: a sandboxed preload can't import them.
export const WCV_HUB_CURSOR_HOLE_STATE_CHANNEL = 'wcv:hub-cursor-hole-state';
export const WCV_HUB_PROBE_POINT_CHANNEL = 'wcv:hub-probe-point';
export const WCV_HUB_PROBE_POINT_RESPONSE_CHANNEL =
  'wcv:hub-probe-point-response';

const ACTIVE_HOLE_SEL = '[data-browser-hole]:not([data-browser-hole="false"])';
const CAP_PASSIVE: AddEventListenerOptions = { capture: true, passive: true };
const OBS_OPTS: MutationObserverInit = {
  childList: true,
  subtree: true,
  attributes: true,
};

const isFin = (v: unknown): v is number => typeof v === 'number' && isFinite(v);
const isPosInt = (v: unknown): v is number =>
  isFin(v) && v > 0 && v % 1 === 0;
const normZoom = (z: unknown): number => (isFin(z) && z > 0 ? z : 1);

/** Returns `true` iff window DIP `(dipX, dipY)` hits a leaf `[data-browser-hole]` placeholder. */
export function isBareBrowserHoleAtDip(
  dipX: number,
  dipY: number,
  doc: HoleProbeDocumentLike | null | undefined,
  rawZoom?: number,
): boolean {
  const [efp, qs] = [doc?.elementFromPoint, doc?.querySelector];
  const okArgs = isFin(dipX) && isFin(dipY) && typeof efp === 'function';
  if (
    !okArgs ||
    (typeof qs === 'function' && !qs.call(doc, ACTIVE_HOLE_SEL))
  ) {
    return false;
  }
  const z = normZoom(rawZoom);
  const [cx, cy] = [dipX / z, dipY / z];
  const el = isFin(cx) && isFin(cy) ? efp.call(doc, cx, cy) : null;
  const attr = el?.hasAttribute?.('data-browser-hole')
    ? (el.getAttribute?.('data-browser-hole') ?? 'false')
    : 'false';
  return attr !== 'false' && attr !== '';
}

/** Installs top-frame bare-hole cursor reporting and point-probe responses in flag-on Hub windows. */
export function installWcvThreeLayerHoleReporter(
  deps?: WcvThreeLayerHoleReporterDeps,
): () => void {
  const glob = globalThis as unknown as HoleReporterWindowLike;
  const isMain = deps?.isMainFrame ?? process.isMainFrame;
  const argv = deps?.argv ?? process.argv;
  const g: HoleReporterWindowLike | null | undefined =
    deps && 'win' in deps ? deps.win : (glob.window ?? glob);
  const topOk = g && (g.top === undefined || g.top === (g.self ?? g));
  const hasArg = Array.isArray(argv) && argv.includes(WCV_THREE_LAYER_STACK_ARG);
  const canListen = topOk && typeof g?.addEventListener === 'function';
  if (isMain === false || !hasArg || !canListen) {
    return () => {};
  }

  const ipc: HoleReporterIpcLike = deps?.ipc ?? ipcRenderer;
  const readZoom =
    deps?.getZoomFactor ?? (() => webFrame.getZoomFactor?.());
  const getZoom = (): number => normZoom(readZoom());
  const getDoc = (): HoleProbeDocumentLike | null | undefined =>
    deps && 'doc' in deps ? deps.doc : g.document;
  const Obs = g.MutationObserver ?? glob.MutationObserver;
  const hitAt = (x: number, y: number): boolean =>
    isBareBrowserHoleAtDip(x, y, getDoc(), getZoom());

  let [disposed, lastSent, rafId]: [boolean, boolean, number | null] = [
    false,
    false,
    null,
  ];
  let lastDip: { dipX: number; dipY: number } | null = null;
  let pending: string | null = null;
  let [obs, domTarget]: [
    PreloadMutationObserver | null,
    HoleProbeDocumentLike | HoleReporterWindowLike | null,
  ] = [null, null];

  const flush = (): void => {
    const [reason, cur] = [pending, lastDip];
    rafId = pending = null;
    if (!disposed && reason && cur) {
      const isHole = hitAt(cur.dipX, cur.dipY);
      const changed = isHole !== lastSent;
      lastSent = isHole;
      if (changed || (reason !== 'stationary-overlay' && isHole)) {
        ipc.send(WCV_HUB_CURSOR_HOLE_STATE_CHANNEL, {
          ...cur,
          isHole,
          reason,
        });
      }
    }
  };

  const schedule = (reason: string): void => {
    if (!disposed && lastDip) {
      pending =
        reason !== 'stationary-overlay' ? reason : (pending ?? reason);
      const anim = g.requestAnimationFrame ? g : glob;
      if (rafId === null) {
        rafId = anim.requestAnimationFrame?.(flush) ?? null;
      }
    }
  };

  const updateCursor = (ev: unknown, reason: string): void => {
    const e = ev as { clientX?: unknown; clientY?: unknown } | null | undefined;
    if (!disposed && isFin(e?.clientX) && isFin(e?.clientY)) {
      const z = getZoom();
      const [dipX, dipY] = [e.clientX * z, e.clientY * z];
      if (isFin(dipX) && isFin(dipY)) {
        lastDip = { dipX, dipY };
        schedule(reason);
      }
    }
  };

  const onMove = (ev?: unknown): void => updateCursor(ev, 'pointermove');
  const onDrag = (ev?: unknown): void => {
    const e = ev as { isTrusted?: unknown } | null | undefined;
    if (e?.isTrusted !== false) {
      updateCursor(ev, 'dragover');
    }
  };
  const onStationary = (): void => schedule('stationary-overlay');

  const onProbe = (_ev: unknown, req: unknown): void => {
    const r =
      !Array.isArray(req) && typeof req === 'object'
        ? (req as Record<string, unknown> | null)
        : null;
    const [id, x, y] = [r?.['requestId'], r?.['dipX'], r?.['dipY']];
    if (!disposed && isPosInt(id) && isFin(x) && isFin(y)) {
      const isHole = hitAt(x, y);
      [lastDip, lastSent] = [{ dipX: x, dipY: y }, isHole];
      ipc.send(WCV_HUB_PROBE_POINT_RESPONSE_CHANNEL, {
        requestId: id,
        isHole,
      });
    }
  };

  const attachObs = (): boolean => {
    const root = !disposed && !obs ? getDoc()?.documentElement : null;
    if (root && typeof Obs === 'function') {
      (obs = new Obs(onStationary)).observe(root, OBS_OPTS);
    }
    return Boolean(obs);
  };

  const onReady = (): void => {
    domTarget?.removeEventListener?.('DOMContentLoaded', onReady);
    domTarget = null;
    attachObs();
  };

  const passive: AddEventListenerOptions = { passive: true };
  g.addEventListener?.('pointermove', onMove, CAP_PASSIVE);
  g.addEventListener?.('dragenter', onDrag, CAP_PASSIVE);
  g.addEventListener?.('dragover', onDrag, CAP_PASSIVE);
  g.addEventListener?.('resize', onStationary, passive);
  g.addEventListener?.('scroll', onStationary, CAP_PASSIVE);
  ipc.on?.(WCV_HUB_PROBE_POINT_CHANNEL, onProbe);

  if (!attachObs() && typeof Obs === 'function') {
    const curDoc = getDoc();
    domTarget = typeof curDoc?.addEventListener === 'function' ? curDoc : g;
    domTarget.addEventListener?.('DOMContentLoaded', onReady);
  }

  return () => {
    if (!disposed) {
      disposed = true;
      domTarget?.removeEventListener?.('DOMContentLoaded', onReady);
      obs?.disconnect();
      if (rafId !== null) {
        (g.cancelAnimationFrame ? g : glob).cancelAnimationFrame?.(rafId);
      }
      domTarget = obs = rafId = pending = null;
      g.removeEventListener?.('pointermove', onMove, CAP_PASSIVE);
      g.removeEventListener?.('dragenter', onDrag, CAP_PASSIVE);
      g.removeEventListener?.('dragover', onDrag, CAP_PASSIVE);
      g.removeEventListener?.('resize', onStationary, passive);
      g.removeEventListener?.('scroll', onStationary, CAP_PASSIVE);
      const off = ipc.removeListener ?? ipc.off;
      off?.call(ipc, WCV_HUB_PROBE_POINT_CHANNEL, onProbe);
    }
  };
}

// Not SSH windows: no built-in browser tabs; flag overrides are the laptop's.
if (!isRemoteWindow) {
  installHubSurfaceThemeAutoSync();
  installCustomFlagOverridesSync();
  installWcvThreeLayerHoleReporter();
}
