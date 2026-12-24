/**
 * Runtime configuration (`window.__APP_CONFIG__`) and Electron preload bridge
 * typings extracted from Antigravity Desktop 2.43.1 (`web-bundle-2.43.1/main.js`).
 */

export interface AppConfig {
  allowedDomains?: string[];
  appVersion?: string;
  csrfToken?: string;
  devMode?: boolean;
  isRemoteAgents?: boolean;
  isRemoteAgentsEnterprise?: boolean;
  isRemoteControl?: boolean;
  locale?: string;
  productName?: string;
  releaseChannel?: string;
}

export interface ContextMenuItem {
  id: string;
  label: string;
  enabled?: boolean;
  checked?: boolean;
  type?: 'normal' | 'separator' | 'checkbox';
}

export interface TitleBarOverlayOptions {
  color?: string;
  symbolColor?: string;
  height?: number;
}

export interface ElectronNativeBridge {
  customWindowControls?: boolean;
  setTitleBarOverlay?: (options: TitleBarOverlayOptions) => void;
  closeContextMenu?: () => void;
  getPathForFile?: (file: File) => string;
  onWebviewFaviconUpdated?: (
    listener: (payload: { webviewId: string; faviconUrl: string }) => void
  ) => () => void;
  openExternal?: (url: string) => Promise<void> | void;
  showContextMenu?: (items: ContextMenuItem[]) => Promise<string | null>;
}

export interface NativeStorageBridge {
  getItem?: (key: string) => Promise<string | null>;
  update?: (changes: Record<string, string | null>) => Promise<void>;
}

export interface NativeNotificationPayload {
  title: string;
  body: string;
  cascadeId?: string;
}

export interface NativeNotificationsBridge {
  onClicked: (listener: (payload: { cascadeId?: string }) => void) => () => void;
  send?: (payload: NativeNotificationPayload) => Promise<void>;
}

export interface UpdaterState {
  status?: string;
  version?: string;
  progress?: number;
  error?: string;
}

export interface ElectronUpdaterBridge {
  getState: () => Promise<UpdaterState>;
  onStateChanged: (listener: (state: UpdaterState) => void) => () => void;
  checkForUpdates?: () => Promise<void>;
}

export type MicAccessStatus =
  | 'granted'
  | 'denied'
  | 'not-determined'
  | 'restricted'
  | 'unknown';

export interface DesktopMicBridge {
  getAccessStatus: () => Promise<MicAccessStatus>;
  requestAccess: () => Promise<boolean>;
  openSystemPreferences: () => Promise<void>;
}

export interface SshRemoteBridge {
  kind?: 'ssh' | 'local' | string;
  hiddenConfigHosts?: string[];
  hostNoticeShown?: boolean;
  connectToHost?: (host: string) => Promise<void>;
  stopServer?: () => Promise<void>;
  switchToThisComputer?: () => Promise<void>;
}

export interface AgyComputerPreviewBridge {
  available?: boolean;
  subscribe?: (listener: (frame: { width: number; height: number; dataUrl?: string }) => void) => () => void;
  stop?: () => void;
}

export interface BrowserCommentAnchor {
  id: string;
  selector?: string;
  label?: string;
}

export interface AgentBrowserNavBridge {
  onNavigationBlocked: (listener: (info: { url: string; reason: string }) => void) => () => void;
}

export interface SidecarConfig {
  sidecarId?: string;
  baseUrl?: string;
  token?: string;
  openExternal?: boolean;
}

declare global {
  interface Window {
    __APP_CONFIG__?: AppConfig;
    __ANTIGRAVITY_SIDECAR_CONFIG__?: SidecarConfig;
    __ANTIGRAVITY_SIDECAR_SEARCH__?: string;
    electronNative?: ElectronNativeBridge;
    nativeStorage?: NativeStorageBridge;
    nativeNotifications?: NativeNotificationsBridge;
    electronUpdater?: ElectronUpdaterBridge;
    desktopMic?: DesktopMicBridge;
    sshRemote?: SshRemoteBridge;
    agyComputerPreview?: AgyComputerPreviewBridge;
    agyBrowserSetInspectMode?: (enabled: boolean) => void;
    agyBrowserSetCommentAnchors?: (anchors: BrowserCommentAnchor[]) => void;
    agyBrowserClearSelection?: () => void;
    agyBrowserScrollToCommentAnchor?: (anchorId: string) => void;
    agyBrowserSelectionWatcherInstalled?: boolean;
    agentBrowserNav?: AgentBrowserNavBridge;
    process?: {
      env?: Record<string, string | undefined>;
      platform?: string;
    };
  }
}

export interface HostCapabilities {
  isElectron: boolean;
  isRemoteControl: boolean;
  isRemoteAgents: boolean;
  isRemoteAgentsEnterprise: boolean;
  isSshRemote: boolean;
  hasNativeStorage: boolean;
  hasNativeNotifications: boolean;
  hasDesktopMic: boolean;
  hasComputerPreview: boolean;
  hasBrowserInspect: boolean;
}

export function getAppConfig(): Required<
  Pick<AppConfig, 'appVersion' | 'productName' | 'locale' | 'devMode' | 'csrfToken'>
> &
  AppConfig {
  const raw = window.__APP_CONFIG__ ?? {};
  return {
    ...raw,
    appVersion: raw.appVersion ?? '2.43.1',
    productName: raw.productName ?? 'Antigravity',
    locale: raw.locale ?? 'en',
    devMode: Boolean(raw.devMode),
    csrfToken: raw.csrfToken ?? '',
  };
}

export function getHostCapabilities(): HostCapabilities {
  const cfg = window.__APP_CONFIG__;
  return {
    isElectron: Boolean(window.electronNative),
    isRemoteControl: Boolean(cfg?.isRemoteControl),
    isRemoteAgents: Boolean(cfg?.isRemoteAgents),
    isRemoteAgentsEnterprise: Boolean(cfg?.isRemoteAgentsEnterprise),
    isSshRemote: window.sshRemote?.kind === 'ssh',
    hasNativeStorage: Boolean(window.nativeStorage),
    hasNativeNotifications: Boolean(window.nativeNotifications),
    hasDesktopMic: Boolean(window.desktopMic),
    hasComputerPreview: Boolean(window.agyComputerPreview),
    hasBrowserInspect: typeof window.agyBrowserSetInspectMode === 'function',
  };
}
