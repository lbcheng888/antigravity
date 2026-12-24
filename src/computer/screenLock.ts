export interface ScreenLockPowerMonitor {
  on(event: string, listener: () => void): unknown;
  removeListener(event: string, listener: () => void): unknown;
  getSystemIdleState(idleThreshold: number): string;
}

/**
 * Reports whether the desktop's screen is locked: now, then on every change.
 * On macOS, a session switched away from (fast user switching) also counts as
 * locked; those events are macOS-only in Electron's powerMonitor. Returns the
 * unsubscribe.
 */
export function watchScreenLock(
  pm: ScreenLockPowerMonitor,
  onChange: (locked: boolean) => void,
  platform: NodeJS.Platform | string = process.platform,
): () => void {
  const listeners: Array<[string, () => void]> = [
    ['lock-screen', () => onChange(true)],
    ['unlock-screen', () => onChange(false)],
  ];
  if (platform === 'darwin') {
    listeners.push(
      ['user-did-resign-active', () => onChange(true)],
      // Switching back may land on the lock screen: unlocked only if it isn't.
      [
        'user-did-become-active',
        () => onChange(pm.getSystemIdleState(1) === 'locked'),
      ],
    );
  }
  for (const [e, l] of listeners) {
    pm.on(e, l);
  }
  onChange(pm.getSystemIdleState(1) === 'locked');
  return () => {
    for (const [e, l] of listeners) {
      pm.removeListener(e, l);
    }
  };
}
