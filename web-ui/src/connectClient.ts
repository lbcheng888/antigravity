/**
 * ConnectRPC client supporting:
 * 1. Multiplexed RFC 6455 `/connect-websocket` transport (default) with
 *    `headers: Record<string, string[]>` matching `native/language_server/server/ws.go`
 *    and Antigravity Hub 2.43.1 `main.js`.
 * 2. Clean reconnect with exponential backoff and explicit `{ type: "cancel" }` frames.
 * 3. Explicit unary JSON HTTP (`application/json`) and 5-byte envelope HTTP
 *    (`application/connect+json`) fallback when WebSocket is unavailable or disabled
 *    via `?useWebSocket=false`.
 */

import { getAppConfig } from './config.js';

export const LANGUAGE_SERVER_SERVICE = 'exa.language_server_pb.LanguageServerService';
export const CONNECT_WEBSOCKET_PATH = '/connect-websocket';

export type TransportMode = 'connecting' | 'ws' | 'http-fallback' | 'disconnected';

export class ConnectError extends Error {
  readonly status: number;
  readonly code: string;
  readonly method: string;

  constructor(method: string, status: number, code: string, message: string) {
    super(`[${method}] ${code} (${status}): ${message}`);
    this.name = 'ConnectError';
    this.method = method;
    this.status = status;
    this.code = code;
  }
}

export interface ConnectClientOptions {
  baseUrl?: string;
  wsUrl?: string;
  useWebSocket?: boolean;
  dialTimeoutMs?: number;
  csrfToken?: () => string;
  hostClientIdentity?: () => string | undefined;
  hostIdeVersion?: () => string | undefined;
  hostBrowserEnabled?: () => boolean;
  onTransportChange?: (mode: TransportMode, detail?: string) => void;
}

export interface WsClientFrame {
  streamId: string;
  type: 'start' | 'cancel';
  procedure?: string;
  stream?: boolean;
  headers?: Record<string, string[]>;
  payload?: unknown;
}

export interface WsServerFrame {
  streamId: string;
  type: 'data' | 'end';
  payload?: unknown;
  statusCode?: number;
  error?: { code?: string; message?: string };
}

export interface HeartbeatResponse {
  lastExtensionHeartbeat?: string;
}

export interface StatusResponse {
  version?: string;
  status?: string | { level?: string; message?: string };
  [key: string]: unknown;
}

export interface ClientModelConfig {
  label?: string;
  modelId?: string;
  modelOrAlias?: { model?: string; alias?: string } | string;
  description?: string;
  supportsImages?: boolean;
  isRecommended?: boolean;
  tagTitle?: string;
  allowedTiers?: string[];
  quotaInfo?: {
    remainingFraction?: number;
    resetTime?: string;
    [key: string]: unknown;
  };
  [key: string]: unknown;
}

export interface QuotaBucket {
  displayName?: string;
  label?: string;
  bucketId?: string;
  remainingFraction?: number;
  limit?: number;
  remaining?: number;
  resetTime?: string;
  [key: string]: unknown;
}

export interface QuotaGroup {
  groupId?: string;
  displayName?: string;
  label?: string;
  description?: string;
  remainingFraction?: number;
  resetTime?: string;
  buckets?: QuotaBucket[];
  modelIds?: string[];
  [key: string]: unknown;
}

export interface RetrieveUserQuotaSummaryResponse {
  response?: {
    groups?: QuotaGroup[];
    [key: string]: unknown;
  };
  groups?: QuotaGroup[];
  fromBusinessAiCode?: boolean;
  [key: string]: unknown;
}

export interface UserStatusResponse {
  userStatus?: {
    name?: string;
    email?: string;
    pro?: boolean;
    cascadeModelConfigData?: {
      clientModelConfigs?: ClientModelConfig[];
      errorMessage?: string;
    };
    [key: string]: unknown;
  };
  name?: string;
  email?: string;
  plan?: string;
  [key: string]: unknown;
}

export interface UserSettings {
  theme?: 'dark' | 'light' | string;
  themePreference?: string;
  locale?: string;
  lastSelectedModelName?: string;
  openMostRecentChatConversation?: boolean;
  disableTelemetry?: boolean;
  cascadeAllowedCommands?: string[];
  cascadeDeniedCommands?: string[];
  planMode?: boolean;
  sandboxEnabled?: boolean;
  [key: string]: unknown;
}

export interface GetUserSettingsResponse {
  userSettings?: UserSettings;
}

export interface ProjectResource {
  workspaceUri?: string;
  uri?: string;
  name?: string;
  [key: string]: unknown;
}

export interface ProjectInfo {
  id: string;
  name?: string;
  description?: string;
  projectResources?: { resources?: ProjectResource[] };
  isWorkspaceOnly?: boolean;
  settings?: Record<string, unknown>;
  archived?: boolean;
  createdTime?: string;
  lastModifiedTime?: string;
  [key: string]: unknown;
}

export interface ListProjectsResponse {
  projectIds?: string[];
  projects?: ProjectInfo[];
  [key: string]: unknown;
}

export interface ReadProjectResponse {
  project?: ProjectInfo;
  notFoundOnDisk?: boolean;
  errorMessage?: string;
}

export interface ReadProjectsResponse {
  projects?: ProjectInfo[];
  notFoundIds?: string[];
}

export type CascadeMode = 'default' | 'plan' | 'accept-edits';

export interface ToolCallRecord {
  toolCallId: string;
  name: string;
  title?: string;
  status: string;
  isError: boolean;
}

export interface PendingInteractionOption {
  optionId: string;
  name?: string;
  kind: string;
}

export interface PendingInteraction {
  id: string;
  cascadeId: string;
  method: string;
  title: string;
  options: PendingInteractionOption[];
  createdAt: string;
}

export interface CancelCascadeInvocationResponse {
  cascadeId: string;
  canceled: boolean;
}

export interface GetPendingInteractionsResponse {
  interactions: PendingInteraction[];
}

export interface HandleCascadeUserInteractionRequest {
  interactionId: string;
  cascadeId?: string;
  decision?: 'allow' | 'deny' | 'cancel';
  optionId?: string;
}

export interface HandleCascadeUserInteractionResponse {
  interactionId: string;
  cascadeId: string;
  resolved: boolean;
  outcome: 'selected' | 'cancelled';
  optionId?: string;
}

export interface SendUserCascadeMessageResponse {
  cascadeId?: string;
  stepCount?: number;
  model?: string;
  provider?: 'agy-acp' | 'agy-cli' | 'openai-compatible' | 'local-offline' | string;
  mode?: CascadeMode | string;
  agyConversationId?: string;
  acpSessionId?: string;
  acpPid?: number;
  [key: string]: unknown;
}

export interface CascadeTrajectorySummary {
  summary?: string;
  stepCount?: number;
  lastModifiedTime?: string;
  trajectoryId?: string;
  status?: string;
  createdTime?: string;
  lastUserInputTime?: string;
  lastUserInputStepIndex?: number;
  workspaceUris?: string[];
  agyConversationId?: string;
  acpSessionId?: string;
  acpPid?: number;
  [key: string]: unknown;
}

export interface GetAllCascadeTrajectoriesResponse {
  trajectorySummaries?: Record<string, CascadeTrajectorySummary>;
}

export interface TrajectoryStep {
  stepIndex?: number;
  role?: string;
  type?: string;
  status?: string;
  text?: string;
  content?: string;
  metadata?: { createdAt?: string; viewableAt?: string; finishedGeneratingAt?: string };
  userInput?: { text?: string; userResponse?: string; items?: Array<{ text?: string }> };
  plannerResponse?: { response?: string; modifiedResponse?: string; thinking?: string };
  toolCalls?: ToolCallRecord[];
  [key: string]: unknown;
}

export interface GetCascadeTrajectoryResponse {
  trajectory?: {
    trajectoryId?: string;
    cascadeId?: string;
    steps?: TrajectoryStep[];
    [key: string]: unknown;
  };
  status?: string;
  numTotalSteps?: number;
  agyConversationId?: string;
  acpSessionId?: string;
  acpPid?: number;
}

export interface TurnSummary {
  startStepIndex?: number;
  responsePreview?: string;
  firstStep?: TrajectoryStep;
}

export interface GetTrajectoryTurnsResponse {
  turns?: TurnSummary[];
}

export interface StepRange {
  startStepIndex: number;
  endStepIndexExclusive: number;
}

export interface ConversationChapter {
  startStepIndex?: number;
  endStepIndexExclusive?: number;
  title?: string;
  generatedAt?: string;
}

export interface GetChapterTitlesResponse {
  chapters?: ConversationChapter[];
}

export interface StartCascadeResponse {
  cascadeId?: string;
  workspaceUris?: string[];
}

export interface McpServerSummary {
  id?: string;
  name?: string;
  serverName?: string;
  status?: string;
  state?: string;
  command?: string;
  args?: string[];
  env?: Record<string, string>;
  url?: string;
  tools?: Array<{ name?: string; description?: string; [key: string]: unknown }>;
  toolsCount?: number;
  enabled?: boolean;
  error?: string;
  [key: string]: unknown;
}

export interface ListMcpServersResponse {
  servers?: McpServerSummary[];
  mcpServers?: McpServerSummary[];
  states?: McpServerSummary[];
  isLoading?: boolean;
}

export interface SkillItem {
  id?: string;
  skillId?: string;
  name?: string;
  description?: string;
  content?: string;
  path?: string;
  scope?: string;
  enabled?: boolean;
  [key: string]: unknown;
}

export interface RuleItem {
  id?: string;
  name?: string;
  title?: string;
  description?: string;
  content?: string;
  body?: string;
  scope?: string;
  enabled?: boolean;
  [key: string]: unknown;
}

export interface WorkflowItem {
  id?: string;
  name?: string;
  title?: string;
  description?: string;
  content?: string;
  scope?: string;
  enabled?: boolean;
  [key: string]: unknown;
}

export interface CustomizationItem {
  id?: string;
  name?: string;
  kind?: string;
  description?: string;
  enabled?: boolean;
  [key: string]: unknown;
}

export interface GetCustomizationsResponse {
  items?: CustomizationItem[];
  plugins?: CustomizationItem[];
  bundles?: CustomizationItem[];
  customizations?: CustomizationItem[];
}

export interface GetWorkingDirectoriesResponse {
  directories?: Array<string | { absoluteUri?: string; relativePath?: string; status?: string }>;
  workingDirectories?: string[];
}

export interface GetWorkspaceInfosResponse {
  homeDirPath?: string;
  homeDirUri?: string;
  geminiDirUri?: string;
  workspaceInfos?: Array<{ workspaceUri?: string; gitRootUri?: string; [key: string]: unknown }>;
}

export interface GetModelConfigsResponse {
  models?: Array<{ id?: string; name?: string; [key: string]: unknown }>;
  clientModelConfigs?: ClientModelConfig[];
  defaultAgentModelId?: string;
  defaultThreadModelId?: string;
}

export interface SidecarSummary {
  id?: string;
  name?: string;
  url?: string;
  status?: string;
  kind?: string;
  [key: string]: unknown;
}

export interface SwarmMember {
  id?: string;
  name?: string;
  role?: string;
  model?: string;
  state?: string;
  [key: string]: unknown;
}

export interface SwarmMessage {
  seq?: number;
  agent?: string;
  sender?: string;
  text?: string;
  time?: string;
  timestamp?: string;
  [key: string]: unknown;
}

export interface SwarmOverviewResponse {
  active?: boolean;
  title?: string;
  members?: SwarmMember[];
  messages?: SwarmMessage[];
  head?: number;
  [key: string]: unknown;
}

export interface EnvelopeFrame<T = unknown> {
  flags: number;
  endStream: boolean;
  payload: T;
}

export function encodeConnectEnvelope(payload: unknown): Uint8Array<ArrayBuffer> {
  const encoder = new TextEncoder();
  const jsonBytes = encoder.encode(JSON.stringify(payload ?? {}));
  const buffer = new ArrayBuffer(5 + jsonBytes.length);
  const out = new Uint8Array(buffer);
  out[0] = 0x00;
  const view = new DataView(buffer);
  view.setUint32(1, jsonBytes.length, false);
  out.set(jsonBytes, 5);
  return out;
}

export function resolveModelId(cfg: ClientModelConfig): string {
  if (typeof cfg.modelId === 'string' && cfg.modelId.trim()) return cfg.modelId.trim();
  if (typeof cfg.modelOrAlias === 'string' && cfg.modelOrAlias.trim()) {
    return cfg.modelOrAlias.trim();
  }
  if (cfg.modelOrAlias && typeof cfg.modelOrAlias === 'object') {
    if (cfg.modelOrAlias.model) return cfg.modelOrAlias.model;
    if (cfg.modelOrAlias.alias) return cfg.modelOrAlias.alias;
  }
  if (typeof cfg.label === 'string' && cfg.label.trim()) return cfg.label.trim();
  return '';
}

interface ActiveWsStream {
  method: string;
  onData: (payload: unknown) => void;
  onEnd: (statusCode: number, error?: { code?: string; message?: string }) => void;
}

interface AsyncQueueItem<T> {
  kind: 'value' | 'error' | 'done';
  value?: T;
  error?: unknown;
}

class AsyncQueue<T> {
  private items: AsyncQueueItem<T>[] = [];
  private waiters: Array<(item: AsyncQueueItem<T>) => void> = [];
  private closed = false;

  push(value: T): void {
    if (this.closed) return;
    const item: AsyncQueueItem<T> = { kind: 'value', value };
    const waiter = this.waiters.shift();
    if (waiter) waiter(item);
    else this.items.push(item);
  }

  fail(error: unknown): void {
    if (this.closed) return;
    this.closed = true;
    const item: AsyncQueueItem<T> = { kind: 'error', error };
    const waiter = this.waiters.shift();
    if (waiter) waiter(item);
    else this.items.push(item);
    while (this.waiters.length > 0) {
      this.waiters.shift()?.({ kind: 'done' });
    }
  }

  done(): void {
    if (this.closed) return;
    this.closed = true;
    const item: AsyncQueueItem<T> = { kind: 'done' };
    while (this.waiters.length > 0) {
      this.waiters.shift()?.(item);
    }
    this.items.push(item);
  }

  next(): Promise<AsyncQueueItem<T>> {
    const existing = this.items.shift();
    if (existing) return Promise.resolve(existing);
    if (this.closed) return Promise.resolve({ kind: 'done' });
    return new Promise((resolve) => {
      this.waiters.push(resolve);
    });
  }
}

export class ConnectClient {
  private readonly baseUrl: string;
  private readonly wsUrl: string;
  private readonly useWebSocket: boolean;
  private readonly dialTimeoutMs: number;
  private readonly csrfToken: () => string;
  private readonly hostClientIdentity: () => string | undefined;
  private readonly hostIdeVersion: () => string | undefined;
  private readonly hostBrowserEnabled: () => boolean;
  private readonly transportListeners = new Set<(mode: TransportMode, detail?: string) => void>();

  private transportMode: TransportMode = 'disconnected';
  private ws: WebSocket | null = null;
  private wsPromise: Promise<WebSocket> | null = null;
  private activeStreams = new Map<string, ActiveWsStream>();
  private streamSeq = 0;
  private reconnectAttempts = 0;
  private reconnectTimer: number | null = null;
  private disposed = false;

  constructor(options: ConnectClientOptions = {}) {
    this.baseUrl = (options.baseUrl ?? '').replace(/\/+$/, '');
    this.wsUrl = options.wsUrl ?? this.deriveWsUrl();
    const queryDisabled =
      typeof window !== 'undefined' &&
      new URLSearchParams(window.location.search).get('useWebSocket') === 'false';
    this.useWebSocket =
      (options.useWebSocket ?? !queryDisabled) && typeof WebSocket === 'function';
    this.dialTimeoutMs = options.dialTimeoutMs ?? 3000;
    this.csrfToken = options.csrfToken ?? (() => getAppConfig().csrfToken);
    this.hostClientIdentity = options.hostClientIdentity ?? (() => undefined);
    this.hostIdeVersion = options.hostIdeVersion ?? (() => undefined);
    this.hostBrowserEnabled = options.hostBrowserEnabled ?? (() => false);
    if (options.onTransportChange) {
      this.transportListeners.add(options.onTransportChange);
    }
  }

  private deriveWsUrl(): string {
    if (this.baseUrl) {
      try {
        const parsed = new URL(this.baseUrl, window.location.href);
        const proto = parsed.protocol === 'https:' ? 'wss:' : 'ws:';
        return `${proto}//${parsed.host}${CONNECT_WEBSOCKET_PATH}`;
      } catch {
        // Fall through to location-based URL.
      }
    }
    if (typeof window !== 'undefined' && window.location?.host) {
      const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      return `${proto}//${window.location.host}${CONNECT_WEBSOCKET_PATH}`;
    }
    return `ws://127.0.0.1:8765${CONNECT_WEBSOCKET_PATH}`;
  }

  getTransportMode(): TransportMode {
    return this.transportMode;
  }

  onTransportChange(listener: (mode: TransportMode, detail?: string) => void): () => void {
    this.transportListeners.add(listener);
    return () => {
      this.transportListeners.delete(listener);
    };
  }

  private setTransportMode(mode: TransportMode, detail?: string): void {
    if (this.transportMode === mode && !detail) return;
    this.transportMode = mode;
    for (const listener of this.transportListeners) {
      listener(mode, detail);
    }
  }

  private buildHeadersMap(contentType: string): Record<string, string[]> {
    // /connect-websocket requires headers values to be string[] (Go map[string][]string).
    const headers: Record<string, string[]> = {
      'Content-Type': [contentType],
      'Connect-Protocol-Version': ['1'],
    };
    const token = this.csrfToken();
    if (token) {
      headers['x-codeium-csrf-token'] = [token];
    }
    const hostClient = this.hostClientIdentity();
    if (hostClient) {
      headers['x-host-client'] = [hostClient];
      const ideVersion = this.hostIdeVersion();
      if (ideVersion) {
        headers['x-host-ide-version'] = [ideVersion];
      }
      if (this.hostBrowserEnabled()) {
        headers['x-host-browser-enabled'] = ['true'];
      }
    }
    return headers;
  }

  private buildHeaders(contentType: string): Headers {
    const headers = new Headers();
    const map = this.buildHeadersMap(contentType);
    for (const [key, values] of Object.entries(map)) {
      for (const value of values) {
        headers.append(key, value);
      }
    }
    return headers;
  }

  private procedurePath(method: string): string {
    return `/${LANGUAGE_SERVER_SERVICE}/${method}`;
  }

  private methodUrl(method: string): string {
    return `${this.baseUrl}${this.procedurePath(method)}`;
  }

  private nextStreamId(): string {
    this.streamSeq += 1;
    return `s${this.streamSeq}`;
  }

  private clearReconnectTimer(): void {
    if (this.reconnectTimer !== null && typeof window !== 'undefined') {
      window.clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
  }

  private scheduleReconnect(): void {
    if (this.disposed || !this.useWebSocket || this.reconnectTimer !== null) return;
    if (typeof window === 'undefined') return;
    const delayMs = Math.min(4000, 500 * 2 ** Math.min(this.reconnectAttempts, 3));
    this.reconnectAttempts += 1;
    this.reconnectTimer = window.setTimeout(() => {
      this.reconnectTimer = null;
      if (!this.disposed) {
        void this.ensureSocket().catch(() => {
          // Next call or timer will retry cleanly.
        });
      }
    }, delayMs);
  }

  private failAllActiveStreams(code: string, message: string): void {
    const pending = Array.from(this.activeStreams.entries());
    this.activeStreams.clear();
    for (const [, stream] of pending) {
      stream.onEnd(0, { code, message });
    }
  }

  private sendWsFrame(ws: WebSocket, frame: WsClientFrame): void {
    if (ws.readyState !== WebSocket.OPEN) {
      throw new Error('WebSocket is not open');
    }
    ws.send(JSON.stringify(frame));
  }

  private sendCancel(ws: WebSocket | null, streamId: string): void {
    if (!ws || ws.readyState !== WebSocket.OPEN) return;
    try {
      const cancelFrame: WsClientFrame = { streamId, type: 'cancel' };
      ws.send(JSON.stringify(cancelFrame));
    } catch {
      // Socket already tearing down.
    }
  }

  private ensureSocket(): Promise<WebSocket> {
    if (this.disposed) {
      return Promise.reject(new Error('ConnectClient disposed'));
    }
    if (!this.useWebSocket) {
      return Promise.reject(new Error('WebSocket transport disabled'));
    }
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      return Promise.resolve(this.ws);
    }
    if (this.wsPromise) {
      return this.wsPromise;
    }

    this.clearReconnectTimer();
    this.setTransportMode('connecting');

    const promise = new Promise<WebSocket>((resolve, reject) => {
      let settled = false;
      const ws = new WebSocket(this.wsUrl);
      const timer =
        typeof window !== 'undefined'
          ? window.setTimeout(() => {
              if (!settled) {
                settled = true;
                this.wsPromise = null;
                try {
                  ws.close();
                } catch {
                  // Ignore close errors.
                }
                reject(new Error(`WebSocket dial timeout after ${this.dialTimeoutMs}ms`));
              }
            }, this.dialTimeoutMs)
          : null;

      const clearDialTimer = (): void => {
        if (timer !== null && typeof window !== 'undefined') {
          window.clearTimeout(timer);
        }
      };

      ws.addEventListener('open', () => {
        clearDialTimer();
        if (settled || this.disposed) {
          ws.close();
          return;
        }
        settled = true;
        this.ws = ws;
        this.wsPromise = null;
        this.reconnectAttempts = 0;
        this.setTransportMode('ws');
        resolve(ws);
      });

      ws.addEventListener('message', (event) => {
        if (typeof event.data !== 'string') return;
        let frame: WsServerFrame;
        try {
          frame = JSON.parse(event.data) as WsServerFrame;
        } catch {
          return;
        }
        if (!frame.streamId) return;
        const entry = this.activeStreams.get(frame.streamId);
        if (!entry) return;
        if (frame.type === 'data') {
          entry.onData(frame.payload ?? {});
        } else if (frame.type === 'end') {
          this.activeStreams.delete(frame.streamId);
          entry.onEnd(frame.statusCode ?? 200, frame.error);
        }
      });

      ws.addEventListener('error', () => {
        clearDialTimer();
        if (!settled) {
          settled = true;
          this.wsPromise = null;
          this.setTransportMode('http-fallback', 'WebSocket unavailable; using HTTP JSON');
          this.scheduleReconnect();
          reject(new Error(`WebSocket connection failed: ${this.wsUrl}`));
        }
      });

      ws.addEventListener('close', () => {
        clearDialTimer();
        const wasCurrent = this.ws === ws;
        if (wasCurrent) {
          this.ws = null;
        }
        if (!settled) {
          settled = true;
          this.wsPromise = null;
          this.setTransportMode('http-fallback', 'WebSocket closed; using HTTP JSON');
          this.scheduleReconnect();
          reject(new Error('WebSocket closed before opening'));
          return;
        }
        if (wasCurrent) {
          this.failAllActiveStreams('unavailable', 'WebSocket connection closed');
          if (!this.disposed) {
            this.setTransportMode('disconnected', 'WebSocket closed; reconnecting');
            this.scheduleReconnect();
          }
        }
      });
    });

    this.wsPromise = promise;
    return promise;
  }

  private async unaryViaWs<TReq, TRes>(
    ws: WebSocket,
    method: string,
    request: TReq,
    signal?: AbortSignal
  ): Promise<TRes> {
    if (signal?.aborted) {
      throw new ConnectError(method, 0, 'canceled', 'Request aborted');
    }

    const streamId = this.nextStreamId();
    return new Promise<TRes>((resolve, reject) => {
      let hasPayload = false;
      let payload: unknown = {};
      let done = false;

      const cleanup = (): void => {
        this.activeStreams.delete(streamId);
        signal?.removeEventListener('abort', onAbort);
      };

      const onAbort = (): void => {
        if (done) return;
        done = true;
        cleanup();
        this.sendCancel(ws, streamId);
        reject(new ConnectError(method, 0, 'canceled', 'Request aborted'));
      };

      signal?.addEventListener('abort', onAbort, { once: true });

      this.activeStreams.set(streamId, {
        method,
        onData: (data) => {
          hasPayload = true;
          payload = data;
        },
        onEnd: (statusCode, error) => {
          if (done) return;
          done = true;
          cleanup();
          if (error) {
            reject(
              new ConnectError(
                method,
                statusCode,
                error.code ?? 'unknown',
                error.message ?? 'WebSocket RPC failed'
              )
            );
            return;
          }
          if (statusCode >= 400) {
            reject(
              new ConnectError(
                method,
                statusCode,
                `http_${statusCode}`,
                `RPC failed with status ${statusCode}`
              )
            );
            return;
          }
          resolve((hasPayload ? payload : {}) as TRes);
        },
      });

      try {
        this.sendWsFrame(ws, {
          streamId,
          type: 'start',
          procedure: this.procedurePath(method),
          stream: false,
          headers: this.buildHeadersMap('application/json'),
          payload: request ?? {},
        });
      } catch (err) {
        if (!done) {
          done = true;
          cleanup();
          reject(err);
        }
      }
    });
  }

  private async unaryViaHttp<TReq, TRes>(
    method: string,
    request: TReq,
    signal?: AbortSignal
  ): Promise<TRes> {
    const res = await fetch(this.methodUrl(method), {
      method: 'POST',
      headers: this.buildHeaders('application/json'),
      body: JSON.stringify(request ?? {}),
      signal,
    });

    const text = await res.text();
    if (!res.ok) {
      let code = `http_${res.status}`;
      let message = text || res.statusText;
      try {
        const errBody = JSON.parse(text) as { code?: string; message?: string };
        if (errBody.code) code = errBody.code;
        if (errBody.message) message = errBody.message;
      } catch {
        // Preserve raw error text.
      }
      throw new ConnectError(method, res.status, code, message);
    }

    if (!text.trim()) {
      return {} as TRes;
    }
    return JSON.parse(text) as TRes;
  }

  async unary<TReq, TRes>(
    method: string,
    request: TReq,
    signal?: AbortSignal
  ): Promise<TRes> {
    if (this.useWebSocket) {
      let ws: WebSocket | null = null;
      try {
        ws = await this.ensureSocket();
      } catch {
        this.setTransportMode('http-fallback', 'WebSocket unavailable; using HTTP JSON');
        this.scheduleReconnect();
      }
      if (ws && ws.readyState === WebSocket.OPEN) {
        return this.unaryViaWs<TReq, TRes>(ws, method, request, signal);
      }
    } else if (this.transportMode !== 'http-fallback') {
      this.setTransportMode('http-fallback');
    }
    return this.unaryViaHttp<TReq, TRes>(method, request, signal);
  }

  private async *serverStreamViaWs<TReq, TRes>(
    ws: WebSocket,
    method: string,
    request: TReq,
    signal?: AbortSignal
  ): AsyncGenerator<EnvelopeFrame<TRes>, void, unknown> {
    if (signal?.aborted) return;

    const streamId = this.nextStreamId();
    const queue = new AsyncQueue<EnvelopeFrame<TRes>>();
    let ended = false;

    const onAbort = (): void => {
      if (ended) return;
      ended = true;
      this.activeStreams.delete(streamId);
      this.sendCancel(ws, streamId);
      queue.done();
    };

    signal?.addEventListener('abort', onAbort, { once: true });

    this.activeStreams.set(streamId, {
      method,
      onData: (payload) => {
        queue.push({ flags: 0x00, endStream: false, payload: payload as TRes });
      },
      onEnd: (statusCode, error) => {
        ended = true;
        this.activeStreams.delete(streamId);
        if (error) {
          if (error.code === 'canceled') {
            queue.done();
            return;
          }
          queue.fail(
            new ConnectError(
              method,
              statusCode,
              error.code ?? 'stream_error',
              error.message ?? 'Connect WebSocket stream ended with error'
            )
          );
          return;
        }
        queue.push({ flags: 0x02, endStream: true, payload: {} as TRes });
        queue.done();
      },
    });

    try {
      this.sendWsFrame(ws, {
        streamId,
        type: 'start',
        procedure: this.procedurePath(method),
        stream: true,
        headers: this.buildHeadersMap('application/connect+json'),
        payload: request ?? {},
      });

      while (true) {
        const item = await queue.next();
        if (item.kind === 'done') return;
        if (item.kind === 'error') throw item.error;
        if (item.value) {
          yield item.value;
          if (item.value.endStream) return;
        }
      }
    } finally {
      signal?.removeEventListener('abort', onAbort);
      if (!ended) {
        ended = true;
        this.activeStreams.delete(streamId);
        this.sendCancel(ws, streamId);
      }
    }
  }

  private async *serverStreamViaHttp<TReq, TRes>(
    method: string,
    request: TReq,
    signal?: AbortSignal
  ): AsyncGenerator<EnvelopeFrame<TRes>, void, unknown> {
    const res = await fetch(this.methodUrl(method), {
      method: 'POST',
      headers: this.buildHeaders('application/connect+json'),
      body: encodeConnectEnvelope(request),
      signal,
    });

    if (!res.ok) {
      const text = await res.text();
      throw new ConnectError(method, res.status, `http_${res.status}`, text || res.statusText);
    }
    if (!res.body) {
      throw new ConnectError(method, res.status, 'empty_stream', 'Response body is empty');
    }

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = new Uint8Array(0);

    const append = (chunk: Uint8Array): void => {
      const merged = new Uint8Array(buffer.length + chunk.length);
      merged.set(buffer, 0);
      merged.set(chunk, buffer.length);
      buffer = merged;
    };

    try {
      while (true) {
        while (buffer.length >= 5) {
          const flags = buffer[0];
          const view = new DataView(buffer.buffer, buffer.byteOffset, buffer.byteLength);
          const length = view.getUint32(1, false);
          if (buffer.length < 5 + length) break;

          const payloadBytes = buffer.slice(5, 5 + length);
          buffer = buffer.slice(5 + length);

          if ((flags & 0x01) !== 0) {
            throw new ConnectError(
              method,
              res.status,
              'unsupported_compression',
              'Compressed Connect stream frames are not supported'
            );
          }

          const endStream = (flags & 0x02) !== 0;
          const rawJson = decoder.decode(payloadBytes);
          const parsed = rawJson.trim() ? (JSON.parse(rawJson) as Record<string, unknown>) : {};

          if (endStream) {
            const errObj = parsed.error as { code?: string; message?: string } | undefined;
            if (errObj) {
              throw new ConnectError(
                method,
                res.status,
                errObj.code ?? 'stream_error',
                errObj.message ?? 'Connect stream ended with error'
              );
            }
            yield { flags, endStream: true, payload: parsed as TRes };
            return;
          }

          yield { flags, endStream: false, payload: parsed as TRes };
        }

        const { value, done } = await reader.read();
        if (done) break;
        if (value && value.length > 0) append(value);
      }
    } finally {
      reader.releaseLock();
    }
  }

  async *serverStream<TReq, TRes>(
    method: string,
    request: TReq,
    signal?: AbortSignal
  ): AsyncGenerator<EnvelopeFrame<TRes>, void, unknown> {
    if (this.useWebSocket) {
      let ws: WebSocket | null = null;
      try {
        ws = await this.ensureSocket();
      } catch {
        this.setTransportMode('http-fallback', 'WebSocket unavailable; using HTTP stream');
        this.scheduleReconnect();
      }
      if (ws && ws.readyState === WebSocket.OPEN) {
        yield* this.serverStreamViaWs<TReq, TRes>(ws, method, request, signal);
        return;
      }
    }
    yield* this.serverStreamViaHttp<TReq, TRes>(method, request, signal);
  }

  close(): void {
    this.disposed = true;
    this.clearReconnectTimer();
    this.failAllActiveStreams('canceled', 'Client closed');
    if (this.ws) {
      const ws = this.ws;
      this.ws = null;
      try {
        ws.close();
      } catch {
        // Ignore close errors.
      }
    }
    this.setTransportMode('disconnected');
  }

  // --- Core LanguageServerService RPCs ---

  heartbeat(): Promise<HeartbeatResponse> {
    return this.unary('Heartbeat', {});
  }

  getStatus(): Promise<StatusResponse> {
    return this.unary('GetStatus', {});
  }

  getUserStatus(): Promise<UserStatusResponse> {
    return this.unary('GetUserStatus', {});
  }

  getUserSettings(): Promise<GetUserSettingsResponse> {
    return this.unary('GetUserSettings', {});
  }

  setUserSettings(userSettings: UserSettings): Promise<GetUserSettingsResponse> {
    return this.unary('SetUserSettings', { userSettings });
  }

  getCascadeModelConfigData(): Promise<{ clientModelConfigs?: ClientModelConfig[]; errorMessage?: string }> {
    return this.unary('GetCascadeModelConfigData', {});
  }

  listAvailableModels(): Promise<GetModelConfigsResponse> {
    return this.unary('ListAvailableModels', {});
  }

  retrieveUserQuotaSummary(): Promise<RetrieveUserQuotaSummaryResponse> {
    return this.unary('RetrieveUserQuotaSummary', {});
  }

  getModelConfigs(): Promise<GetModelConfigsResponse> {
    return this.unary('GetModelConfigs', {});
  }

  // --- Projects CRUD (exact 2.43.1 flat Project wire schema) ---

  listProjects(): Promise<ListProjectsResponse> {
    return this.unary('ListProjects', {});
  }

  readProject(id: string): Promise<ReadProjectResponse> {
    return this.unary('ReadProject', { id });
  }

  readProjects(ids: string[]): Promise<ReadProjectsResponse> {
    return this.unary('ReadProjects', { ids });
  }

  createProject(project: {
    id?: string;
    name: string;
    description?: string;
    workspaceUri?: string;
    isWorkspaceOnly?: boolean;
    settings?: Record<string, unknown>;
    archived?: boolean;
  }): Promise<{ project?: ProjectInfo }> {
    return this.unary('CreateProject', {
      ...(project.id ? { id: project.id } : {}),
      name: project.name,
      ...(project.description !== undefined ? { description: project.description } : {}),
      ...(project.workspaceUri
        ? { projectResources: { resources: [{ workspaceUri: project.workspaceUri }] } }
        : {}),
      ...(project.isWorkspaceOnly !== undefined ? { isWorkspaceOnly: project.isWorkspaceOnly } : {}),
      ...(project.settings !== undefined ? { settings: project.settings } : {}),
      ...(project.archived !== undefined ? { archived: project.archived } : {}),
    });
  }

  updateProject(project: {
    id: string;
    name?: string;
    description?: string;
    workspaceUri?: string;
    archived?: boolean;
  }): Promise<{ project?: ProjectInfo }> {
    return this.unary('UpdateProject', {
      id: project.id,
      ...(project.name !== undefined ? { name: project.name } : {}),
      ...(project.description !== undefined ? { description: project.description } : {}),
      ...(project.workspaceUri !== undefined
        ? {
            projectResources: {
              resources: project.workspaceUri ? [{ workspaceUri: project.workspaceUri }] : [],
            },
          }
        : {}),
      ...(project.archived !== undefined ? { archived: project.archived } : {}),
    });
  }

  setProjectArchived(id: string, archived: boolean): Promise<{ project?: ProjectInfo }> {
    return this.unary('SetProjectArchived', { id, archived });
  }

  deleteProject(id: string): Promise<Record<string, unknown>> {
    return this.unary('DeleteProject', { id });
  }

  projectUpdatesStream(
    signal?: AbortSignal
  ): AsyncGenerator<
    EnvelopeFrame<{ projectList?: { projectIds?: string[] }; projectUpdatedId?: string }>,
    void,
    unknown
  > {
    return this.serverStream('ProjectUpdatesStream', {}, signal);
  }

  // --- Conversations / Trajectories ---

  getAllCascadeTrajectories(
    excludeSubtrajectories = false
  ): Promise<GetAllCascadeTrajectoriesResponse> {
    return this.unary('GetAllCascadeTrajectories', { excludeSubtrajectories });
  }

  getCascadeTrajectory(cascadeId: string): Promise<GetCascadeTrajectoryResponse> {
    return this.unary('GetCascadeTrajectory', {
      cascadeId,
      trajectoryVerbosity: 'CLIENT_TRAJECTORY_VERBOSITY_PROD_UI',
    });
  }

  deleteCascadeTrajectory(cascadeId: string): Promise<Record<string, unknown>> {
    return this.unary('DeleteCascadeTrajectory', { cascadeId });
  }

  getTrajectoryTurns(
    cascadeId: string,
    stepIndices?: number[]
  ): Promise<GetTrajectoryTurnsResponse> {
    return this.unary('GetTrajectoryTurns', {
      cascadeId,
      ...(stepIndices ? { stepIndices } : {}),
      trajectoryVerbosity: 'CLIENT_TRAJECTORY_VERBOSITY_PROD_UI',
    });
  }

  getChapterTitles(
    cascadeId: string,
    ranges: StepRange[]
  ): Promise<GetChapterTitlesResponse> {
    return this.unary('GetChapterTitles', { cascadeId, ranges });
  }

  startCascade(workspaceUris: string[] = []): Promise<StartCascadeResponse> {
    return this.unary('StartCascade', { workspaceUris });
  }

  sendUserCascadeMessage(
    cascadeId: string,
    text: string,
    options: { planMode?: boolean; mode?: CascadeMode; model?: string } = {}
  ): Promise<SendUserCascadeMessageResponse> {
    const mode: CascadeMode = options.mode ?? (options.planMode ? 'plan' : 'default');
    const plannerConfig: Record<string, unknown> = {
      planMode: mode === 'plan',
    };
    if (options.model) {
      plannerConfig.requestedModel = { model: options.model };
      plannerConfig.modelName = options.model;
    }
    return this.unary('SendUserCascadeMessage', {
      cascadeId,
      items: [{ text }],
      mode,
      ...(options.model ? { model: options.model, modelId: options.model } : {}),
      cascadeConfig: { plannerConfig },
    });
  }

  cancelCascadeInvocation(cascadeId: string): Promise<CancelCascadeInvocationResponse> {
    return this.unary('CancelCascadeInvocation', { cascadeId });
  }

  getPendingInteractions(cascadeId?: string): Promise<GetPendingInteractionsResponse> {
    return this.unary('GetPendingInteractions', cascadeId ? { cascadeId } : {});
  }

  handleCascadeUserInteraction(
    req: HandleCascadeUserInteractionRequest
  ): Promise<HandleCascadeUserInteractionResponse> {
    return this.unary('HandleCascadeUserInteraction', req);
  }

  // --- Customizations: MCP / Skills / Rules / Workflows / Plugins CRUD ---

  getMcpServerStates(): Promise<ListMcpServersResponse> {
    return this.unary('GetMcpServerStates', {});
  }

  listMcpServers(): Promise<ListMcpServersResponse> {
    return this.unary('ListMcpServers', {});
  }

  saveMcpServer(server: {
    serverName: string;
    command?: string;
    args?: string[];
    env?: Record<string, string>;
    url?: string;
    enabled?: boolean;
  }): Promise<{ state?: McpServerSummary }> {
    return this.unary('SaveMcpServer', server);
  }

  toggleMcpServer(serverName: string, enabled: boolean): Promise<{ state?: McpServerSummary }> {
    return this.unary('ToggleMcpServer', { serverName, enabled });
  }

  refreshMcpServers(): Promise<ListMcpServersResponse> {
    return this.unary('RefreshMcpServers', {});
  }

  deleteMcpServer(serverName: string): Promise<Record<string, unknown>> {
    return this.unary('DeleteMcpServer', { serverName });
  }

  subscribeToMcpServerStates(
    signal?: AbortSignal
  ): AsyncGenerator<EnvelopeFrame<ListMcpServersResponse>, void, unknown> {
    return this.serverStream('SubscribeToMcpServerStates', {}, signal);
  }

  getAllSkills(): Promise<{ skills?: SkillItem[] }> {
    return this.unary('GetAllSkills', {});
  }

  uploadSkill(skill: {
    skillId?: string;
    name: string;
    description?: string;
    content: string;
    path?: string;
    enabled?: boolean;
    scope?: string;
  }): Promise<{ skill?: SkillItem }> {
    return this.unary('UploadSkill', skill);
  }

  deleteSkill(skillId: string): Promise<Record<string, unknown>> {
    return this.unary('DeleteSkill', { skillId });
  }

  getAllRules(): Promise<{ memories?: RuleItem[]; rules?: RuleItem[] }> {
    return this.unary('GetAllRules', {});
  }

  saveRule(rule: {
    id?: string;
    name: string;
    description?: string;
    content: string;
    enabled?: boolean;
    scope?: string;
  }): Promise<{ memory?: RuleItem }> {
    return this.unary('SaveRule', rule);
  }

  deleteRule(id: string): Promise<Record<string, unknown>> {
    return this.unary('DeleteRule', { id });
  }

  getAllWorkflows(): Promise<{ workflows?: WorkflowItem[] }> {
    return this.unary('GetAllWorkflows', {});
  }

  saveWorkflow(wf: {
    id?: string;
    name: string;
    description?: string;
    content: string;
    enabled?: boolean;
    scope?: string;
  }): Promise<{ workflow?: WorkflowItem }> {
    return this.unary('SaveWorkflow', wf);
  }

  deleteWorkflow(id: string): Promise<Record<string, unknown>> {
    return this.unary('DeleteWorkflow', { id });
  }

  getAllPlugins(): Promise<{ plugins?: CustomizationItem[] }> {
    return this.unary('GetAllPlugins', {});
  }

  getCustomizations(): Promise<GetCustomizationsResponse> {
    return this.unary('GetCustomizations', {});
  }

  // --- Workspace & Sidecars ---

  getWorkingDirectories(): Promise<GetWorkingDirectoriesResponse> {
    return this.unary('GetWorkingDirectories', {});
  }

  getWorkspaceInfos(): Promise<GetWorkspaceInfosResponse> {
    return this.unary('GetWorkspaceInfos', {});
  }

  getSidecars(): Promise<{ sidecars?: SidecarSummary[] }> {
    return this.unary('GetSidecars', {});
  }

  streamAgentStateUpdates(
    conversationId: string,
    signal?: AbortSignal
  ): AsyncGenerator<EnvelopeFrame<Record<string, unknown>>, void, unknown> {
    return this.serverStream('StreamAgentStateUpdates', { conversationId }, signal);
  }

  streamCascadeReactiveUpdates(
    id = '',
    signal?: AbortSignal
  ): AsyncGenerator<EnvelopeFrame<{ version?: string }>, void, unknown> {
    return this.serverStream('StreamCascadeReactiveUpdates', { protocolVersion: 1, id }, signal);
  }

  jetboxSubscribeToSummaries(
    signal?: AbortSignal
  ): AsyncGenerator<
    EnvelopeFrame<{
      updates?: Record<string, CascadeTrajectorySummary>;
      deletes?: string[];
      listingPermissionDenied?: boolean;
    }>,
    void,
    unknown
  > {
    return this.serverStream('JetboxSubscribeToSummaries', {}, signal);
  }

  subscribeToSidecars(
    signal?: AbortSignal
  ): AsyncGenerator<EnvelopeFrame<{ sidecars?: SidecarSummary[] }>, void, unknown> {
    return this.serverStream('SubscribeToSidecars', {}, signal);
  }
}
