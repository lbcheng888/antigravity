import * as os from 'os';
import * as path from 'path';

/**
 * Pure, Electron-free resolver for candidate Chrome `User Data` directories in
 * channel priority order (Stable, Beta, Canary/Unstable).
 *
 * On `darwin` and `linux`, passing `appDataPath = ''` explicitly disables OS
 * fallback and returns `[]`. On `win32`, `localAppDataPath` takes precedence
 * over `appDataPath` (Chrome stores `User Data` under `%LOCALAPPDATA%`); pass
 * `localAppDataPath = ''` and `homePath = ''` (with empty or omitted
 * `appDataPath`) to return `[]`.
 */
export function getChromeUserDataDirs(
  platform: NodeJS.Platform = process.platform,
  appDataPath?: string,
  localAppDataPath: string | undefined = process.env.LOCALAPPDATA,
  homePath: string = os.homedir(),
  xdgConfigHome: string | undefined = process.env.XDG_CONFIG_HOME,
): string[] {
  const dirs = (base: string, names: string[], tail = ''): string[] =>
    base
      ? names.map((c) =>
          path.join(base, ...c.split('/'), ...(tail ? [tail] : [])),
        )
      : [];

  if (platform === 'darwin') {
    const base =
      appDataPath ??
      (homePath ? path.join(homePath, 'Library/Application Support') : '');
    return dirs(base, [
      'Google/Chrome',
      'Google/Chrome Beta',
      'Google/Chrome Canary',
    ]);
  }
  if (platform === 'linux') {
    const base =
      appDataPath ??
      (xdgConfigHome || (homePath ? path.join(homePath, '.config') : ''));
    return dirs(base, [
      'google-chrome',
      'google-chrome-beta',
      'google-chrome-unstable',
    ]);
  }
  if (platform === 'win32') {
    const base =
      localAppDataPath ||
      appDataPath ||
      (homePath ? path.join(homePath, 'AppData/Local') : '');
    return dirs(
      base,
      ['Google/Chrome', 'Google/Chrome Beta', 'Google/Chrome SxS'],
      'User Data',
    );
  }
  return [];
}
