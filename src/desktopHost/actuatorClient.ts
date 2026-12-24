/**
 * A Node-only Layer 1 ActuatorClient dialing the local language server (the
 * transport of actuator contract §4.1), shared by the Hub's main-process
 * client (src/actuator/mainClient.ts) and the headless desktop host.
 */
import { ActuatorClient } from '../vendor/actuator';
import { nodeTransportFactory } from '../actuator/nodeTransport';

export interface LsConnectionInfo {
  port: number;
  csrf: string;
}

export interface NodeActuatorClientOptions {
  clientName: string;
  clientVersion: string;
  connection: () => LsConnectionInfo | null | undefined;
}

export function createNodeActuatorClient(o: NodeActuatorClientOptions): {
  client: ActuatorClient;
  transports: ReturnType<typeof nodeTransportFactory>;
} {
  const tag = `[ActuatorClient:${o.clientName}]`;
  const logger = {
    debug: (): void => {},
    info: (m: string, ...a: unknown[]): void => console.log(`${tag} ${m}`, ...a),
    warn: (m: string, ...a: unknown[]): void => console.warn(`${tag} ${m}`, ...a),
    error: (m: string, ...a: unknown[]): void => console.error(`${tag} ${m}`, ...a),
  };
  const transports = nodeTransportFactory({
    getPort: () => {
      const c = o.connection();
      if (!c) {
        throw new Error('language server is not running');
      }
      return c.port;
    },
    getCsrfToken: () => o.connection()?.csrf ?? '',
  });
  const client = new ActuatorClient({
    clientName: o.clientName,
    clientVersion: o.clientVersion,
    logger,
    transportFactory: transports,
  });
  return { client, transports };
}
