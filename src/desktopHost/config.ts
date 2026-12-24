/**
 * Desktop host configuration helpers (moved from src/computer/index.ts so the
 * headless host can use them without Electron): the persisted actuator id,
 * clearing a saved pause, the kill switch and the confinement cap.
 */
import * as crypto from 'crypto';
import * as fs from 'fs';
import * as os from 'os';

/** While this file exists the actuator is unsubscribed (GOING_AWAY). */
export const KILL_SWITCH_FILE = '/tmp/agy_desktop_endpoint_off';
export const KILL_SWITCH_POLL_MS = 2000;

/** "desktop-" + first 8 hex chars of sha256(hostname). */
export function makeActuatorId(hostname: string = os.hostname()): string {
  return (
    'desktop-' +
    crypto.createHash('sha256').update(hostname).digest('hex').slice(0, 8)
  );
}

/**
 * The actuator id, fixed at first use: the LS keys the pause fence by
 * (actuator_type, actuator_id), so it must not follow hostname changes
 * (rt P3-20). Kept as "desktop-<sha8>" so paired LSs see the same actuator.
 */
export function persistedActuatorId(file: string): string {
  try {
    const id = fs.readFileSync(file, 'utf8').trim();
    if (/^desktop-[0-9a-f]{8}$/.test(id)) {
      return id;
    }
  } catch {
    // first run
  }
  const id = makeActuatorId();
  try {
    fs.writeFileSync(file, id);
  } catch (err) {
    console.warn(`[ComputerUse] could not persist actuator id: ${String(err)}`);
  }
  return id;
}

/**
 * Removes the user's Stop that older versions saved across restarts
 * (desktop_pause.json). A Stop is no longer kept at all: the LS ends the
 * turn and asks for consent again, and nothing starts paused.
 */
export function clearSavedPause(file: string): void {
  try {
    fs.rmSync(file, { force: true });
  } catch (err) {
    console.warn(`[ComputerUse] could not clear the saved pause: ${String(err)}`);
  }
}

/** True if the kill switch (env or file) is engaged. */
export function killSwitchEngaged(
  env: NodeJS.ProcessEnv = process.env,
  file: string = KILL_SWITCH_FILE,
): boolean {
  if (env.AGY_DESKTOP_ENDPOINT === '0') {
    return true;
  }
  try {
    return fs.existsSync(file);
  } catch {
    return false;
  }
}

/**
 * AGY_DESKTOP_CONFINEMENT_MAX: a test hook (CU-16) that can only lower the
 * advertised app-confinement level; undefined when unset or invalid.
 */
export function confinementCap(
  env: NodeJS.ProcessEnv = process.env,
): number | undefined {
  const raw = env.AGY_DESKTOP_CONFINEMENT_MAX;
  if (raw === undefined || raw === '') {
    return undefined;
  }
  const max = Number(raw);
  return Number.isInteger(max) && max >= 0 ? max : undefined;
}
