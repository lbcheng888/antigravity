/**
 * Boot entry for the Antigravity 2.43.1 editable TypeScript Web UI source mirror.
 */

import { AppShell } from './components/AppShell.js';
import { getAppConfig } from './config.js';
import { ConnectClient } from './connectClient.js';
import { normalizeLocale, setLocale } from './i18n.js';

function boot(): void {
  const cfg = getAppConfig();
  setLocale(normalizeLocale(cfg.locale));

  const root = document.getElementById('root');
  if (!root) {
    throw new Error('Missing #root mount element');
  }

  const client = new ConnectClient({
    csrfToken: () => getAppConfig().csrfToken,
    hostClientIdentity: () => (window.electronNative ? 'electron-desktop' : 'web-standalone'),
    hostIdeVersion: () => getAppConfig().appVersion,
    hostBrowserEnabled: () => typeof window.agyBrowserSetInspectMode === 'function',
  });

  new AppShell(root, client);
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', boot, { once: true });
} else {
  boot();
}
