/**
 * ConnectRPC JSON unary + 5-byte envelope streaming client targeting
 * `/exa.language_server_pb.LanguageServerService/*` on `native/language_server/server`.
 */

import { getAppConfig } from './config.js';

export const LANGUAGE_SERVER_SERVICE = 'exa.language_server_pb.LanguageServerService';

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
  csrfToken?: () => string;
  hostClientIdentity?: () => string | undefined;
  hostIdeVersion?: () => string | undefined;
  hostBrowserEnabled?: () => boolean;
}

export interface HeartbeatResponse {
  lastExtensionHeartbeat?: string;
}

export interface StatusResponse {
  version?: string;
  status?: string;
  [key: string]: unknown;
}

export interface UserStatusResponse {
  name?: string;
  email?: string;
  plan?: string;
  [key: string]: unknown;
}

export interface UserSettings {
  theme?: 'dark' | 'light' | string;
  locale?: string;
  planMode?: boolean;
  sandboxEnabled?: boolean;
  [key: string]: unknown;
}

export interface GetUserSettingsResponse {
  userSettings?: UserSettings;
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
  [key: string]: unknown;
}

export interface GetAllCascadeTrajectoriesResponse {
  trajectorySummaries?: Record<string, CascadeTrajectorySummary>;
}

export interface TrajectoryStep {
  stepIndex?: number;
  role?: string;
  type?: string;
  text?: string;
  content?: string;
  userInput?: { text?: string; items?: Array<{ text?: string }> };
  plannerResponse?: { response?: string; modifiedResponse?: string };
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
  name?: string;
  status?: string;
  command?: string;
  toolsCount?: number;
  [key: string]: unknown;
}

export interface ListMcpServersResponse {
  servers?: McpServerSummary[];
  mcpServers?: McpServerSummary[];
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
  directories?: string[];
  workingDirectories?: string[];
}

export interface GetWorkspaceInfosResponse {
  workspaceInfos?: Array<{ workspaceUri?: string; gitRootUri?: string; [key: string]: unknown }>;
}

export interface GetModelConfigsResponse {
  models?: Array<{ id?: string; name?: string; [key: string]: unknown }>;
  clientModelConfigs?: Array<{ label?: string; modelOrAlias?: unknown; [key: string]: unknown }>;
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

export class ConnectClient {
  private readonly baseUrl: string;
  private readonly csrfToken: () => string;
  private readonly hostClientIdentity: () => string | undefined;
  private readonly hostIdeVersion: () => string | undefined;
  private readonly hostBrowserEnabled: () => boolean;

  constructor(options: ConnectClientOptions = {}) {
    this.baseUrl = (options.baseUrl ?? '').replace(/\/+$/, '');
    this.csrfToken = options.csrfToken ?? (() => getAppConfig().csrfToken);
    this.hostClientIdentity = options.hostClientIdentity ?? (() => undefined);
    this.hostIdeVersion = options.hostIdeVersion ?? (() => undefined);
    this.hostBrowserEnabled = options.hostBrowserEnabled ?? (() => false);
  }

  private buildHeaders(contentType: string): Headers {
    const headers = new Headers();
    headers.set('Content-Type', contentType);
    headers.set('Connect-Protocol-Version', '1');
    const token = this.csrfToken();
    if (token) {
      headers.set('x-codeium-csrf-token', token);
    }
    const hostClient = this.hostClientIdentity();
    if (hostClient) {
      headers.set('x-host-client', hostClient);
      const ideVersion = this.hostIdeVersion();
      if (ideVersion) {
        headers.set('x-host-ide-version', ideVersion);
      }
      if (this.hostBrowserEnabled()) {
        headers.set('x-host-browser-enabled', 'true');
      }
    }
    return headers;
  }

  private methodUrl(method: string): string {
    return `${this.baseUrl}/${LANGUAGE_SERVER_SERVICE}/${method}`;
  }

  async unary<TReq, TRes>(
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

  async *serverStream<TReq, TRes>(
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
    options: { planMode?: boolean } = {}
  ): Promise<Record<string, unknown>> {
    return this.unary('SendUserCascadeMessage', {
      cascadeId,
      items: [{ text }],
      ...(options.planMode !== undefined
        ? { cascadeConfig: { plannerConfig: { planMode: options.planMode } } }
        : {}),
    });
  }

  listMcpServers(): Promise<ListMcpServersResponse> {
    return this.unary('ListMcpServers', {});
  }

  getCustomizations(): Promise<GetCustomizationsResponse> {
    return this.unary('GetCustomizations', {});
  }

  getWorkingDirectories(): Promise<GetWorkingDirectoriesResponse> {
    return this.unary('GetWorkingDirectories', {});
  }

  getWorkspaceInfos(): Promise<GetWorkspaceInfosResponse> {
    return this.unary('GetWorkspaceInfos', {});
  }

  getModelConfigs(): Promise<GetModelConfigsResponse> {
    return this.unary('GetModelConfigs', {});
  }

  streamAgentStateUpdates(
    conversationId: string,
    signal?: AbortSignal
  ): AsyncGenerator<EnvelopeFrame<Record<string, unknown>>, void, unknown> {
    return this.serverStream('StreamAgentStateUpdates', { conversationId }, signal);
  }
}
