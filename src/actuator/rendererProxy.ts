/**
 * Main-process IPC proxy for local renderer `ActuatorService` RPCs.
 *
 * Multiplexes all local Hub windows onto the single HTTP/2 session owned by
 * `mainClient.ts`, forwarding raw Connect binary protobuf bytes without
 * decoding so large `Fulfill` payloads avoid extra serialization.
 */
import * as http2 from 'node:http2';
import {
  ipcMain,
  type IpcMainEvent,
  type IpcMainInvokeEvent,
  type WebContents,
} from 'electron';
import { isLocalHubTopFrame } from '../utils';
import {
  getMainActuatorSession,
  type MainActuatorSession,
} from './mainClient';
import { CSRF_HEADER } from './nodeTransport';

export const ACTUATOR_UNARY_CHANNEL = 'actuator:unary';
export const ACTUATOR_STREAM_START_CHANNEL = 'actuator:stream-start';
export const ACTUATOR_STREAM_CANCEL_CHANNEL = 'actuator:stream-cancel';
export const ACTUATOR_STREAM_EVENT_CHANNEL = 'actuator:stream-event';

const UNARY_PATHS = new Set([
  '/exa.actuator_pb.ActuatorService/Update',
  '/exa.actuator_pb.ActuatorService/Fulfill',
  '/exa.actuator_pb.ActuatorService/ReportStatus',
]);
const STREAM_PATHS = new Set(['/exa.actuator_pb.ActuatorService/Subscribe']);
const SAFE_HEADERS = new Set([
  'content-type',
  'connect-protocol-version',
  'connect-timeout-ms',
  'connect-accept-encoding',
  'accept',
]);
const MAX_STREAM_ID_LEN = 128;
const MAX_STREAMS_PER_WINDOW = 16;

export type ActuatorUnaryResult =
  | {
      ok: true;
      status: number;
      headers: Record<string, string>;
      body: Uint8Array;
    }
  | {
      ok: false;
      code: string;
      message: string;
    };

export type ActuatorStreamEvent =
  | {
      type: 'headers';
      streamId: string;
      status: number;
      headers: Record<string, string>;
    }
  | {
      type: 'data';
      streamId: string;
      chunk: Uint8Array;
    }
  | {
      type: 'end';
      streamId: string;
      trailers?: Record<string, string>;
    }
  | {
      type: 'error';
      streamId: string;
      code: string;
      message: string;
    };

export interface ActuatorRendererProxyOptions {
  getSession?: () => MainActuatorSession | undefined;
}

export interface ActuatorRendererProxy {
  handleUnary(
    path: unknown,
    body: unknown,
    rawHeaders: unknown,
  ): Promise<ActuatorUnaryResult>;
  startStream(
    sender: WebContents,
    streamId: unknown,
    path: unknown,
    body: unknown,
    rawHeaders: unknown,
  ): void;
  cancelStream(senderId: number, streamId: unknown): void;
  abortSender(senderId: number): void;
  abortAll(): void;
}

interface ActiveStream {
  canceled: boolean;
  stream?: http2.ClientHttp2Stream;
}

interface SenderEntry {
  streams: Map<string, ActiveStream>;
  cleanup(): void;
}

type PreparedRequest =
  | {
      ok: true;
      path: string;
      body: Buffer;
      headers: Record<string, string>;
      session: MainActuatorSession;
    }
  | {
      ok: false;
      code: string;
      message: string;
    };

const errMsg = (err: unknown): string =>
  err instanceof Error && err.message ? err.message : String(err);

// Copy pooled or sliced Buffers into a tight ArrayBuffer so Electron IPC
// structured clone does not serialize adjacent bytes from the backing slab.
const toBytes = (chunk: string | Uint8Array): Uint8Array => {
  const buf = typeof chunk === 'string' ? Buffer.from(chunk) : chunk;
  if (buf.byteLength === 0) {
    return new Uint8Array(0);
  }
  if (buf.byteOffset !== 0 || buf.byteLength !== buf.buffer.byteLength) {
    return new Uint8Array(buf);
  }
  return Buffer.isBuffer(buf) ? new Uint8Array(buf.buffer) : buf;
};

function flattenHeaders(
  headers: http2.IncomingHttpHeaders | http2.IncomingHttpStatusHeader,
): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(headers)) {
    if (!k.startsWith(':') && v !== undefined) {
      out[k.toLowerCase()] = Array.isArray(v) ? v.join(', ') : String(v);
    }
  }
  return out;
}

function closeH2Stream(stream: http2.ClientHttp2Stream): void {
  if (!stream.closed && !stream.destroyed) {
    try {
      stream.close(http2.constants.NGHTTP2_CANCEL);
    } catch {
      stream.destroy();
    }
  }
}

function prepareRequest(
  allowedPaths: Set<string>,
  defaultContentType: string,
  getSession: () => MainActuatorSession | undefined,
  path: unknown,
  body: unknown,
  rawHeaders: unknown,
): PreparedRequest {
  if (typeof path !== 'string' || !allowedPaths.has(path)) {
    return {
      ok: false,
      code: 'invalid_argument',
      message: 'disallowed ActuatorService path',
    };
  }
  if (!(body instanceof Uint8Array)) {
    return {
      ok: false,
      code: 'invalid_argument',
      message: 'request body must be a Uint8Array',
    };
  }
  if (
    rawHeaders !== undefined &&
    rawHeaders !== null &&
    (typeof rawHeaders !== 'object' || Array.isArray(rawHeaders))
  ) {
    return {
      ok: false,
      code: 'invalid_argument',
      message: 'request headers must be an object',
    };
  }
  const session = getSession();
  if (!session) {
    return {
      ok: false,
      code: 'unavailable',
      message: 'language server is not running',
    };
  }
  const headers: Record<string, string> = {
    'content-type': defaultContentType,
    'connect-protocol-version': '1',
  };
  if (rawHeaders) {
    for (const [k, v] of Object.entries(rawHeaders as Record<string, unknown>)) {
      const key = k.toLowerCase();
      if (SAFE_HEADERS.has(key) && typeof v === 'string') {
        headers[key] = v;
      }
    }
  }
  headers[CSRF_HEADER] = session.csrf;
  return {
    ok: true,
    path,
    body: Buffer.from(body.buffer, body.byteOffset, body.byteLength),
    headers,
    session,
  };
}

export function createActuatorRendererProxy(
  opts?: ActuatorRendererProxyOptions,
): ActuatorRendererProxy {
  const getSession = opts?.getSession ?? getMainActuatorSession;
  const senders = new Map<number, SenderEntry>();

  const sendEvent = (sender: WebContents, event: ActuatorStreamEvent): void => {
    if (!sender.isDestroyed()) {
      sender.send(ACTUATOR_STREAM_EVENT_CHANNEL, event);
    }
  };

  const pruneSender = (senderId: number): void => {
    const entry = senders.get(senderId);
    if (entry && entry.streams.size === 0) {
      entry.cleanup();
      senders.delete(senderId);
    }
  };

  const abortSender = (senderId: number): void => {
    const entry = senders.get(senderId);
    if (!entry) {
      return;
    }
    entry.cleanup();
    senders.delete(senderId);
    for (const active of entry.streams.values()) {
      active.canceled = true;
      if (active.stream) {
        closeH2Stream(active.stream);
      }
    }
  };

  const getOrCreateSender = (sender: WebContents): SenderEntry => {
    const existing = senders.get(sender.id);
    if (existing) {
      return existing;
    }
    const onTeardown = () => abortSender(sender.id);
    const onNavigate = (details?: { isMainFrame?: boolean; isSameDocument?: boolean }) => {
      if (details?.isMainFrame && !details.isSameDocument) {
        abortSender(sender.id);
      }
    };
    sender.once('destroyed', onTeardown);
    sender.on('render-process-gone', onTeardown);
    sender.on('did-start-navigation', onNavigate as (...args: unknown[]) => void);
    const entry: SenderEntry = {
      streams: new Map(),
      cleanup: () => {
        sender.removeListener('destroyed', onTeardown);
        sender.removeListener('render-process-gone', onTeardown);
        sender.removeListener(
          'did-start-navigation',
          onNavigate as (...args: unknown[]) => void,
        );
      },
    };
    senders.set(sender.id, entry);
    return entry;
  };

  const cancelStream = (senderId: number, streamId: unknown): void => {
    if (typeof streamId !== 'string') {
      return;
    }
    const entry = senders.get(senderId);
    const active = entry?.streams.get(streamId);
    if (!entry || !active) {
      return;
    }
    active.canceled = true;
    entry.streams.delete(streamId);
    if (active.stream) {
      closeH2Stream(active.stream);
    }
    pruneSender(senderId);
  };

  const handleUnary = async (
    path: unknown,
    body: unknown,
    rawHeaders: unknown,
  ): Promise<ActuatorUnaryResult> => {
    const prep = prepareRequest(
      UNARY_PATHS,
      'application/proto',
      getSession,
      path,
      body,
      rawHeaders,
    );
    if (!prep.ok) {
      return prep;
    }
    const { sessionManager } = prep.session;
    let h2: http2.ClientHttp2Stream;
    try {
      h2 = await sessionManager.request('POST', prep.path, prep.headers, {});
    } catch (err) {
      return { ok: false, code: 'unavailable', message: errMsg(err) };
    }
    return new Promise<ActuatorUnaryResult>((resolve) => {
      let settled = false;
      let status = 0;
      let respHeaders: Record<string, string> = {};
      const chunks: Buffer[] = [];
      const finish = (res: ActuatorUnaryResult) => {
        if (!settled) {
          settled = true;
          resolve(res);
        }
      };
      h2.on('response', (hdrs) => {
        status = Number(hdrs[':status'] ?? 0);
        respHeaders = flattenHeaders(hdrs);
      });
      h2.on('data', (chunk: Buffer | string) => {
        sessionManager.notifyResponseByteRead(h2);
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
      });
      h2.on('end', () =>
        finish({
          ok: true,
          status,
          headers: respHeaders,
          body: toBytes(Buffer.concat(chunks)),
        }),
      );
      h2.on('error', (err) =>
        finish({ ok: false, code: 'unavailable', message: errMsg(err) }),
      );
      h2.on('close', () =>
        finish({
          ok: false,
          code: 'unavailable',
          message: 'HTTP/2 stream closed before response completed',
        }),
      );
      h2.end(prep.body);
    });
  };

  const startStream = (
    sender: WebContents,
    streamId: unknown,
    path: unknown,
    body: unknown,
    rawHeaders: unknown,
  ): void => {
    if (
      typeof streamId !== 'string' ||
      !streamId ||
      streamId.length > MAX_STREAM_ID_LEN ||
      sender.isDestroyed()
    ) {
      return;
    }
    const prep = prepareRequest(
      STREAM_PATHS,
      'application/connect+proto',
      getSession,
      path,
      body,
      rawHeaders,
    );
    if (!prep.ok) {
      sendEvent(sender, {
        type: 'error',
        streamId,
        code: prep.code,
        message: prep.message,
      });
      return;
    }
    cancelStream(sender.id, streamId);
    const entry = getOrCreateSender(sender);
    if (entry.streams.size >= MAX_STREAMS_PER_WINDOW) {
      pruneSender(sender.id);
      sendEvent(sender, {
        type: 'error',
        streamId,
        code: 'resource_exhausted',
        message: 'too many concurrent ActuatorService streams for window',
      });
      return;
    }
    const active: ActiveStream = { canceled: false };
    entry.streams.set(streamId, active);
    const remove = () => {
      const cur = senders.get(sender.id);
      if (cur?.streams.get(streamId) === active) {
        cur.streams.delete(streamId);
        pruneSender(sender.id);
      }
    };
    const { sessionManager } = prep.session;
    void sessionManager
      .request('POST', prep.path, prep.headers, {})
      .then((h2) => {
        if (active.canceled || sender.isDestroyed()) {
          h2.on('error', () => {});
          closeH2Stream(h2);
          remove();
          return;
        }
        active.stream = h2;
        let finished = false;
        let trailers: Record<string, string> | undefined;
        const done = (ev: ActuatorStreamEvent) => {
          if (!finished && !active.canceled) {
            finished = true;
            remove();
            sendEvent(sender, ev);
          }
        };
        h2.on('response', (hdrs) => {
          if (!finished && !active.canceled) {
            sendEvent(sender, {
              type: 'headers',
              streamId,
              status: Number(hdrs[':status'] ?? 0),
              headers: flattenHeaders(hdrs),
            });
          }
        });
        h2.on('data', (chunk: Buffer | string) => {
          sessionManager.notifyResponseByteRead(h2);
          if (!finished && !active.canceled) {
            sendEvent(sender, {
              type: 'data',
              streamId,
              chunk: toBytes(chunk),
            });
          }
        });
        h2.on('trailers', (hdrs) => {
          trailers = flattenHeaders(hdrs);
        });
        h2.on('end', () =>
          done({ type: 'end', streamId, ...(trailers ? { trailers } : {}) }),
        );
        h2.on('error', (err) =>
          done({
            type: 'error',
            streamId,
            code: 'unavailable',
            message: errMsg(err),
          }),
        );
        h2.on('close', () =>
          done({
            type: 'error',
            streamId,
            code: 'unavailable',
            message: 'HTTP/2 stream closed unexpectedly',
          }),
        );
        h2.end(prep.body);
      })
      .catch((err) => {
        if (!active.canceled) {
          remove();
          sendEvent(sender, {
            type: 'error',
            streamId,
            code: 'unavailable',
            message: errMsg(err),
          });
        }
      });
  };

  const abortAll = (): void => {
    for (const id of [...senders.keys()]) {
      abortSender(id);
    }
  };

  return { handleUnary, startStream, cancelStream, abortSender, abortAll };
}

type RegisterIpcHandle = (
  channel: string,
  handler: (
    event: IpcMainInvokeEvent,
    ...args: unknown[]
  ) => Promise<ActuatorUnaryResult>,
) => void;

/** Registers local-only IPC channels for proxying renderer `ActuatorService`. */
export function registerActuatorProxyIpcHandlers(
  registerHandle: RegisterIpcHandle = (ch, fn) => ipcMain.handle(ch, fn),
  proxy: ActuatorRendererProxy = createActuatorRendererProxy(),
): ActuatorRendererProxy {
  registerHandle(
    ACTUATOR_UNARY_CHANNEL,
    (event: IpcMainInvokeEvent, path: unknown, body: unknown, headers: unknown) =>
      isLocalHubTopFrame(event)
        ? proxy.handleUnary(path, body, headers)
        : Promise.resolve({
            ok: false,
            code: 'permission_denied',
            message: 'actuator proxy is only available in local Hub windows',
          }),
  );
  ipcMain.on(
    ACTUATOR_STREAM_START_CHANNEL,
    (
      event: IpcMainEvent,
      streamId: unknown,
      path: unknown,
      body: unknown,
      headers: unknown,
    ) => {
      if (isLocalHubTopFrame(event)) {
        proxy.startStream(event.sender, streamId, path, body, headers);
      }
    },
  );
  ipcMain.on(
    ACTUATOR_STREAM_CANCEL_CHANNEL,
    (event: IpcMainEvent, streamId: unknown) => {
      if (isLocalHubTopFrame(event)) {
        proxy.cancelStream(event.sender.id, streamId);
      }
    },
  );
  return proxy;
}
