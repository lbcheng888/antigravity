/**
 * @fileoverview App tiers for persistent app permissions (P0-1A, security
 * review B3 and P1-1).
 *
 * - `denied`: the helper's hard deny list (desktop-helper/Confinement.swift,
 *   the authoritative copy, mirrored here; appTiers.test.ts checks parity
 *   by reading the Swift source), and every listed browser (computer use
 *   leaves web pages to browser use). Never upgradable, never stored.
 * - `never_always`: apps that may be allowed for a task or a conversation,
 *   never "Always" (intentionally empty under the minimal core guard; tier
 *   scaffolding stays in place).
 * - `normal`: everything else.
 */

export type AppTier = 'denied' | 'never_always' | 'normal';

/**
 * Mirrors desktop-helper/Confinement.swift `denyBundleIds` (lowercased):
 * passwords and secrets, Apple Terminal, Antigravity / Jetski installs, and
 * OS auth / lock / consent prompts. The helper also denies the running Hub
 * itself (including an unpackaged dev Electron host) by pid and bundle path.
 */
export const HARD_DENIED_BUNDLE_IDS: Set<string> = new Set(
  [
    // Passwords and secrets.
    'com.apple.keychainaccess',
    'com.apple.Passwords',
    'com.1password.1password',
    'com.agilebits.onepassword7',
    'com.bitwarden.desktop',
    'com.dashlane.Dashlane',
    'com.dashlane.dashlanephonefinal',
    'com.lastpass.LastPass',
    'com.lastpass.lastpassmacdesktop',
    'com.keepersecurity.passwordmanager',
    // Terminal (only Apple Terminal stays denied).
    'com.apple.Terminal',
    // Antigravity / Jetski installs.
    'com.google.antigravity',
    'com.google.antigravity.insiders',
    'com.google.antigravity.dev',
    'com.google.antigravity.companion',
    'com.google.jetski',
    // OS auth, lock, and consent prompts.
    'com.apple.SecurityAgent',
    'com.apple.loginwindow',
    'com.apple.UserNotificationCenter',
    'com.apple.coreservices.uiagent',
  ].map((b) => b.toLowerCase()),
);

/** Mirrors desktop-helper/Confinement.swift `denyBundlePrefixes`. */
export const HARD_DENIED_BUNDLE_PREFIXES: string[] = [
  'com.google.antigravity',
  'com.google.jetski',
].map((b) => b.toLowerCase());

/** Mirrors desktop-helper/BrowserPolicy.swift `browserBundleIds`. */
export const BROWSER_BUNDLE_IDS: Set<string> = new Set(
  [
    'ai.perplexity.comet',
    'app.zen-browser.zen',
    'com.apple.Safari',
    'com.apple.SafariTechnologyPreview',
    'com.brave.Browser',
    'com.duckduckgo.macos.browser',
    'com.google.Chrome',
    'com.google.Chrome.beta',
    'com.google.Chrome.canary',
    'com.google.Chrome.dev',
    'com.google.chrome.for.testing',
    'com.kagi.kagimacOS',
    'com.kagi.orion',
    'com.microsoft.edgemac',
    'com.openai.atlas',
    'com.operasoftware.Opera',
    'com.sigmaos.sigmaos.macos',
    'com.vivaldi.Vivaldi',
    'company.thebrowser.Browser',
    'company.thebrowser.dia',
    'org.chromium.Chromium',
    'org.mozilla.firefox',
    'org.mozilla.firefoxdeveloperedition',
    'org.mozilla.nightly',
    'org.mozilla.zen',
    'org.torproject.torbrowser',
  ].map((b) => b.toLowerCase()),
);

/** Mirrors desktop-helper/BrowserPolicy.swift `browserBundlePrefixes`. */
export const BROWSER_BUNDLE_PREFIXES: string[] = [
  'com.brave.Browser.',
  'com.google.Chrome.',
  'com.microsoft.edgemac.',
  'com.operasoftware.Opera',
  'com.vivaldi.Vivaldi.',
  'org.mozilla.firefox.',
].map((b) => b.toLowerCase());

/**
 * Standalone Web App shim prefixes (macOS 14+ Safari and Safari Technology
 * Preview "Add to Dock" Web Apps, Orion Web Apps, and Chromium app shims);
 * mirrors desktop-helper/BrowserPolicy.swift `browserWebAppPrefixes`.
 */
export const BROWSER_WEB_APP_PREFIXES: string[] = [
  'com.apple.Safari.WebApp.',
  'com.apple.SafariTechnologyPreview.WebApp.',
  'com.kagi.kagimacOS.WebApp.',
  'com.kagi.orion.WebApp.',
  'org.chromium.Chromium.app.',
].map((b) => b.toLowerCase());

/**
 * Extra Hub/helper-only system utility bundle IDs denied across Hub and helper
 * confinement (intentionally empty under the minimal core guard; mirrors
 * desktop-helper/Confinement.swift `denySystemUtilityBundleIds` alongside the
 * vendored golden `denyBundleIds`).
 */
export const HARD_DENIED_SYSTEM_UTILITY_BUNDLE_IDS: Set<string> = new Set();

/** Apps that are never "Always" besides browsers (intentionally empty). */
export const NEVER_ALWAYS_BUNDLE_IDS: Set<string> = new Set();

/** A bundle id as macOS allows it (reverse DNS; no spaces or controls). */
export { BUNDLE_ID_RE } from './appIdCodec';

/** Pure: the tier of a bundle id (case-insensitive, like macOS). */
export function appTierOf(bundleId: string): AppTier {
  const b = bundleId.toLowerCase();
  if (
    HARD_DENIED_BUNDLE_IDS.has(b) ||
    HARD_DENIED_SYSTEM_UTILITY_BUNDLE_IDS.has(b) ||
    HARD_DENIED_BUNDLE_PREFIXES.some((p) => b.startsWith(p)) ||
    BROWSER_BUNDLE_IDS.has(b) ||
    BROWSER_BUNDLE_PREFIXES.some((p) => b.startsWith(p)) ||
    BROWSER_WEB_APP_PREFIXES.some((p) => b.startsWith(p))
  ) {
    return 'denied';
  }
  if (NEVER_ALWAYS_BUNDLE_IDS.has(b)) {
    return 'never_always';
  }
  return 'normal';
}
