import { app } from 'electron';

/**
 * Whether this is an Insiders build: its app name says so (e.g.
 * "Antigravity Insiders"). Dev builds from `npm start` are not.
 */
export function isInsidersBuild(): boolean {
  return app.getName().toLowerCase().includes('insiders');
}
