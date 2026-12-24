import type { Interceptor, Transport } from '@connectrpc/connect';
import {
  Http2SessionManager,
  createConnectTransport,
} from '@connectrpc/connect-node';

/** Header checked by the LS csrf_interceptor (admin token). */
export const CSRF_HEADER = 'x-codeium-csrf-token';
export const LS_HOST = '127.0.0.1';

/** Interceptor that adds the admin CSRF token. */
export function csrfInterceptor(getToken: () => string): Interceptor {
  return (next) => async (req) => {
    req.header.set(CSRF_HEADER, getToken());
    return next(req);
  };
}

export interface NodeTransportFactoryOptions {
  getPort: () => number;
  getCsrfToken: () => string;
}

export interface NodeTransportFactory {
  (): Transport;
  getSessionManager(): Http2SessionManager;
  close(reason?: string): void;
}

/**
 * Returns a transport factory for `ActuatorClientOptions.transportFactory`.
 * Each call reads the current port; a new port aborts the previous port's
 * HTTP/2 session, and `close()` aborts the current one.
 */
export function nodeTransportFactory(
  opts: NodeTransportFactoryOptions,
): NodeTransportFactory {
  let current:
    | {
        port: number;
        baseUrl: string;
        manager: Http2SessionManager;
      }
    | undefined;
  const ensureSession = () => {
    const port = opts.getPort();
    if (!Number.isInteger(port) || port <= 0 || port > 65535) {
      throw new Error(`invalid language server port: ${port}`);
    }
    // Always dial loopback so the admin CSRF token never leaves the host in cleartext.
    const baseUrl = `http://${LS_HOST}:${port}`;
    if (!current || current.port !== port) {
      current?.manager.abort(new Error('language server port changed'));
      current = {
        port,
        baseUrl,
        manager: new Http2SessionManager(baseUrl, {
          pingIntervalMs: 15000,
          pingTimeoutMs: 10000,
        }),
      };
    }
    return current;
  };
  const factory = () => {
    const { baseUrl, manager } = ensureSession();
    return createConnectTransport({
      baseUrl,
      httpVersion: '2',
      useBinaryFormat: true,
      sessionManager: manager,
      interceptors: [csrfInterceptor(opts.getCsrfToken)],
    });
  };
  return Object.assign(factory, {
    getSessionManager: () => ensureSession().manager,
    close: (reason = 'actuator transport closed') => {
      current?.manager.abort(new Error(reason));
      current = undefined;
    },
  });
}
