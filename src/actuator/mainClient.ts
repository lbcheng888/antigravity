/**
 * The Hub main process's ActuatorClient (actuator contract §4.1, D2).
 *
 * Main-process actuator types (e.g. computer use) only call
 * `getMainActuatorClient().register(handler)`. main.ts drives the lifecycle:
 * `startMainActuatorClient` once the LS port and CSRF token are known,
 * `mainActuatorClientPortChanged` on every LS port change, and
 * `stopMainActuatorClient` on LS shutdown / app quit (GOING_AWAY per type).
 */
import type { Http2SessionManager } from '@connectrpc/connect-node';
import { app } from 'electron';
import { createNodeActuatorClient } from '../desktopHost/actuatorClient';
import type { ActuatorClient } from '../vendor/actuator';
import type { NodeTransportFactory } from './nodeTransport';

export interface MainActuatorConnection {
  port: number;
  csrf: string;
}

export interface MainActuatorSession {
  sessionManager: Http2SessionManager;
  csrf: string;
}

let client: ActuatorClient | undefined;
let transports: NodeTransportFactory | undefined;
let connection: MainActuatorConnection | undefined;
let started = false;

/**
 * The lazy, process-wide main-process client (`clientName: 'hub-main'`).
 * Kinds may register before the LS is up; nothing dials until
 * {@link startMainActuatorClient}.
 */
export function getMainActuatorClient(): ActuatorClient {
  if (!client) {
    const c = createNodeActuatorClient({
      clientName: 'hub-main',
      clientVersion: app.getVersion(),
      connection: () => connection,
    });
    client = c.client;
    transports = c.transports;
  }
  return client;
}

/**
 * Returns the shared HTTP/2 session manager and admin CSRF token for dialing
 * the local LS's `ActuatorService`, or `undefined` while the LS is stopped.
 */
export function getMainActuatorSession(): MainActuatorSession | undefined {
  if (!connection || !started || !transports) {
    return undefined;
  }
  return {
    sessionManager: transports.getSessionManager(),
    csrf: connection.csrf,
  };
}

/** Starts dialing the LS. Safe to call again (e.g. after an LS restart). */
export function startMainActuatorClient(port: number, csrf: string): void {
  connection = { port, csrf };
  const c = getMainActuatorClient();
  if (!started) {
    started = true;
    c.start();
  } else {
    transports?.close('language server restarted');
    c.onPortChanged();
  }
}

/** Tears down every stream and resubscribes against the new port. */
export function mainActuatorClientPortChanged(port: number): void {
  if (!connection) {
    return;
  }
  connection = { ...connection, port };
  if (started) {
    transports?.close('language server port changed');
    getMainActuatorClient().onPortChanged();
  }
}

/** Sends GOING_AWAY for every actuator type and stops. Never throws. */
export async function stopMainActuatorClient(): Promise<void> {
  if (!client || !started) {
    return;
  }
  started = false;
  try {
    await client.stop();
  } catch (err) {
    console.error('[ActuatorClient:hub-main] stop failed:', err);
  } finally {
    // GOING_AWAY has been sent; release the HTTP/2 session and its pings.
    transports?.close();
  }
}

/** Test hook. */
export function resetMainActuatorClientForTest(): void {
  client = undefined;
  transports = undefined;
  connection = undefined;
  started = false;
}
