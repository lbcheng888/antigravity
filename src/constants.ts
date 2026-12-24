/** Pass 0 to the LS so the OS assigns an available port automatically. */
export const DYNAMIC_PORT = 0;
export const LS_LOG_FILE_NAME = 'language_server.log';
export const WINDOW_ORIGIN = 'http://127.0.0.1';
export const WCV_THREE_LAYER_STACK_FLAG = 'enable-wcv-three-layer-stack';
export const RC_BROWSER_STREAM_FLAG = 'enable-remote-control-hub-browser-stream';
/**
 * Computer use on macOS (src/computer/gate.ts). Also the app storage key under
 * which mendelFlagSync caches the server value for the next launch.
 */
export const CUA_MACOS_FLAG = 'enable-agy-hub-cua-macos';
/**
 * Computer use on Windows (src/computer/gate.ts), cached like
 * {@link CUA_MACOS_FLAG}. Each OS reads only its own flag.
 */
export const CUA_WINDOWS_FLAG = 'enable-agy-hub-cua-windows';
export const CHROME_COOKIE_IMPORT_FLAG = 'enable-browser-chrome-cookie-import';
export const CUSTOM_FLAG_OVERRIDES_STORAGE_KEY =
  'jetski.developer.customFlagOverrides';
/** Matches valid persistent Antigravity Hub browser session partition names. */
export const VALID_PARTITION_RE = /^persist:hub-browser-[a-zA-Z0-9_-]+$/;
