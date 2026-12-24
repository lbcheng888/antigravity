/**
 * The WebRTC transport under RtcSender: the `agy-desktop-rtc` sidecar (pion,
 * a Go binary next to the helper; coordinator #1107, d1), driven over stdio
 * JSON with media on its fd 3 (POSIX) or token-authenticated named pipe
 * (Windows; scratch desktop_rtc_protocol.md).
 *
 * The sidecar is a transport only. Every decision stays in RtcSender: slots,
 * the IDR gating, the session cap and TTL, the DataChannel allowlist, SDP
 * filtering. The sidecar enforces the ICE/DTLS profile (local = loopback
 * only; remote = the LS's ICE servers with mDNS host candidates) and writes
 * samples.
 *
 * Node-only, no Electron.
 */
import { JsonLinesProcess } from '../computer/desktopHelper';
import { encodeFrameRecord } from './frames';

export type RtcSessionState =
  | 'connecting'
  | 'connected'
  | 'disconnected'
  | 'failed'
  | 'closed';

export type RtcPairKind = 'loopback' | 'non_loopback' | 'relay' | 'none';

export interface RtcIceServer {
  urls: readonly string[];
  username?: string;
  credential?: string;
}

export interface RtcTransportEvents {
  onState(sessionId: string, state: RtcSessionState): void;
  onDcOpen(sessionId: string): void;
  onDcMessage(sessionId: string, data: string): void;
  onKeyframe(sessionId: string, slot: number): void;
  onReset(): void;
}

export interface RtcSessionStats {
  sessionId: string;
  state: string;
  pair: RtcPairKind;
  bytesSent: number;
}

export interface RtcTransport {
  setEvents(e: RtcTransportEvents): void;
  openLocal(sessionId: string, slots?: number): Promise<{ sdp: string }>;
  answer(sessionId: string, sdp: string): Promise<void>;
  openRemote(
    sessionId: string,
    offerSdp: string,
    iceServers: readonly RtcIceServer[],
    slots?: number,
  ): Promise<{ sdp: string; mids: string[] }>;
  close(sessionId: string): void;
  dcSend(sessionId: string, data: string): void;
  sendSample(
    sessionId: string,
    slot: number,
    tsMs: number,
    key: boolean,
    payload: Buffer,
  ): boolean;
  stats(): Promise<RtcSessionStats[]>;
  stop(): void;
}

const OPEN_TIMEOUT_MS = 15000;
const OP_TIMEOUT_MS = 5000;

function str(v: unknown): string {
  return typeof v === 'string' ? v : '';
}

/** The sidecar transport. The process starts with the first session. */
export class SidecarRtcTransport implements RtcTransport {
  private readonly log: (m: string) => void;
  private readonly proc: JsonLinesProcess;
  private events?: RtcTransportEvents;

  constructor(
    binaryPath: string,
    log: (m: string) => void = () => {},
    /** The sidecar's environment (default: this process's). */
    env?: NodeJS.ProcessEnv,
    /** Host platform override for tests (default: process.platform). */
    platform?: NodeJS.Platform,
  ) {
    this.log = log;
    this.proc = new JsonLinesProcess(binaryPath, log, [], {
      mediaOut: true,
      name: 'DesktopRtc',
      ...(env ? { env } : {}),
      ...(platform ? { platform } : {}),
    });
    this.proc.onEvent('state', (m: Record<string, unknown>) => {
      const state = str(m['state']);
      if (
        state === 'connecting' ||
        state === 'connected' ||
        state === 'disconnected' ||
        state === 'failed' ||
        state === 'closed'
      ) {
        this.events?.onState(str(m['session_id']), state);
      }
    });
    this.proc.onEvent('dc_open', (m: Record<string, unknown>) =>
      this.events?.onDcOpen(str(m['session_id'])),
    );
    this.proc.onEvent('dc_message', (m: Record<string, unknown>) => {
      if (typeof m['data'] === 'string') {
        this.events?.onDcMessage(str(m['session_id']), m['data']);
      }
    });
    this.proc.onEvent('keyframe', (m: Record<string, unknown>) => {
      const slot = m['slot'];
      if (typeof slot === 'number' && Number.isInteger(slot)) {
        this.events?.onKeyframe(str(m['session_id']), slot);
      }
    });
    this.proc.onExit(() => this.events?.onReset());
  }

  setEvents(e: RtcTransportEvents): void {
    this.events = e;
  }

  async openLocal(
    sessionId: string,
    slots?: number,
  ): Promise<{ sdp: string }> {
    const r = await this.proc.call(
      'open',
      {
        session_id: sessionId,
        profile: 'local',
        ...(slots ? { slots } : {}),
      },
      OPEN_TIMEOUT_MS,
    );
    if (!r.ok || r['type'] !== 'offer' || typeof r['sdp'] !== 'string') {
      throw new Error(`desktop rtc open failed: ${r.error ?? 'no offer'}`);
    }
    return { sdp: r['sdp'] };
  }

  async answer(sessionId: string, sdp: string): Promise<void> {
    const r = await this.proc.call(
      'answer',
      { session_id: sessionId, sdp },
      OP_TIMEOUT_MS,
    );
    if (!r.ok) {
      throw new Error(`desktop rtc answer failed: ${r.error ?? ''}`);
    }
  }

  async openRemote(
    sessionId: string,
    offerSdp: string,
    iceServers: readonly RtcIceServer[],
    slots?: number,
  ): Promise<{ sdp: string; mids: string[] }> {
    const r = await this.proc.call(
      'open',
      {
        session_id: sessionId,
        profile: 'remote',
        ...(slots ? { slots } : {}),
        offer_sdp: offerSdp,
        ice_servers: iceServers.map((s) => ({
          urls: [...s.urls],
          username: s.username ?? '',
          credential: s.credential ?? '',
        })),
      },
      OPEN_TIMEOUT_MS,
    );
    const mids = r['mids'];
    if (
      !r.ok ||
      r['type'] !== 'answer' ||
      typeof r['sdp'] !== 'string' ||
      !Array.isArray(mids) ||
      !mids.every((x) => typeof x === 'string')
    ) {
      throw new Error(r.error ?? 'desktop rtc open failed: no answer');
    }
    return { sdp: r['sdp'], mids };
  }

  close(sessionId: string): void {
    if (this.proc.running) {
      void this.proc.call('close', { session_id: sessionId }, OP_TIMEOUT_MS);
    }
  }

  dcSend(sessionId: string, data: string): void {
    this.proc.notify('dc_send', { session_id: sessionId, data });
  }

  sendSample(
    sessionId: string,
    slot: number,
    tsMs: number,
    key: boolean,
    payload: Buffer,
  ): boolean {
    return this.proc.writeMedia(
      encodeFrameRecord(
        { session_id: sessionId, slot, ts_ms: tsMs, key },
        payload,
      ),
    );
  }

  async stats(): Promise<RtcSessionStats[]> {
    if (!this.proc.running) {
      return [];
    }
    const r = await this.proc.call('stats', {}, OP_TIMEOUT_MS);
    const raw = r['sessions'];
    if (!r.ok || !Array.isArray(raw)) {
      return [];
    }
    return raw.map((x) => {
      const o = (x ?? {}) as Record<string, unknown>;
      const pair = o['pair'];
      return {
        sessionId: str(o['session_id']),
        state: str(o['state']),
        pair:
          pair === 'loopback' || pair === 'non_loopback' || pair === 'relay'
            ? pair
            : 'none',
        bytesSent: typeof o['bytes_sent'] === 'number' ? o['bytes_sent'] : 0,
      };
    });
  }

  stop(): void {
    this.proc.stop();
  }
}
