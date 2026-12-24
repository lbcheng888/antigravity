/**
 * Sandboxed preload bridge for `agy-browser-stream://capture/`.
 * Uses `import type` only from `./capturePage` so CommonJS emits zero relative
 * `require` calls under `sandbox: true`.
 */
import { contextBridge, ipcRenderer } from 'electron';
import type {
  CaptureCommandAck,
  CapturePageEvent,
  CapturePreloadBridge,
} from './capturePage';

export const BROWSER_STREAM_COMMAND_CHANNEL = 'agy-browser-stream:command';
export const BROWSER_STREAM_ACK_CHANNEL = 'agy-browser-stream:ack';
export const BROWSER_STREAM_EVENT_CHANNEL = 'agy-browser-stream:event';

export interface CapturePreloadIpcLike {
  on: (
    channel: string,
    listener: (event: unknown, payload: unknown) => void,
  ) => void;
  removeListener: (
    channel: string,
    listener: (event: unknown, payload: unknown) => void,
  ) => void;
  send: (channel: string, payload: unknown) => void;
}

const isObj = (v: unknown): v is Record<string, unknown> =>
  v !== null && typeof v === 'object' && !Array.isArray(v);

/** Builds the `window.agyBrowserCapture` bridge over narrow IPC channels. */
export function createCapturePreloadBridge(
  ipc: CapturePreloadIpcLike,
): CapturePreloadBridge {
  return {
    onCommand: (handler) => {
      if (typeof handler !== 'function') {
        return () => {};
      }
      let active = true;
      const fn = (_e: unknown, p: unknown): void => {
        if (active && isObj(p)) {
          handler(p);
        }
      };
      ipc.on(BROWSER_STREAM_COMMAND_CHANNEL, fn);
      return () => {
        if (active) {
          active = false;
          ipc.removeListener(BROWSER_STREAM_COMMAND_CHANNEL, fn);
        }
      };
    },
    ackCommand: (ack: CaptureCommandAck) => {
      if (isObj(ack)) {
        ipc.send(BROWSER_STREAM_ACK_CHANNEL, ack);
      }
    },
    sendEvent: (event: CapturePageEvent) => {
      if (isObj(event)) {
        ipc.send(BROWSER_STREAM_EVENT_CHANNEL, event);
      }
    },
  };
}

const win: unknown = (globalThis as { window?: unknown }).window;
if (
  (process.type === 'renderer' || (typeof win === 'object' && win !== null)) &&
  typeof contextBridge?.exposeInMainWorld === 'function' &&
  typeof ipcRenderer?.on === 'function' &&
  typeof ipcRenderer?.removeListener === 'function' &&
  typeof ipcRenderer?.send === 'function'
) {
  contextBridge.exposeInMainWorld(
    'agyBrowserCapture',
    createCapturePreloadBridge({
      on: ipcRenderer.on.bind(ipcRenderer),
      removeListener: ipcRenderer.removeListener.bind(ipcRenderer),
      send: ipcRenderer.send.bind(ipcRenderer),
    }),
  );
}
