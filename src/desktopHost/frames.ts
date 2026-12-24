/**
 * The helper's preview frame records on fd 3 (P3 contract §2):
 *
 *   "AGYF" | u32 BE hdrLen | hdr (UTF-8 JSON) | u32 BE payLen | payload
 *
 * One record per encoded access unit (H.264 Annex B); payLen 0 is a state-only
 * record (e.g. minimized). The parser is incremental (pipe chunks split
 * records anywhere) and bounded: an oversized or malformed record makes it
 * skip ahead to the next magic, so a corrupt pipe can't grow memory.
 *
 * Node-only, no Electron.
 */

export interface FrameWindow {
  windowId: number;
  x: number;
  y: number;
  widthPoints: number;
  heightPoints: number;
  scaleFactor: number;
}

export interface FrameHeader {
  streamId: string;
  tsMs: number;
  widthPx: number;
  heightPx: number;
  redacted: boolean;
  redactReason?: string;
  minimized: boolean;
  codec: string;
  key: boolean;
  window?: FrameWindow;
}

export interface FrameRecord extends FrameHeader {
  payload: Buffer;
}

export const FRAME_MAGIC = Buffer.from('AGYF', 'ascii');
/** Headers are small JSON objects. */
export const MAX_FRAME_HEADER_BYTES = 16 * 1024;
/**
 * Maximum H.264 Annex B access-unit size (8 MiB, mirrored in
 * desktop-helper/Preview.swift and agy-desktop-rtc); comfortably covers
 * 2560 px Retina/QHD and 4K IDR keyframes.
 */
export const MAX_FRAME_PAYLOAD_BYTES = 8 * 1024 * 1024;

const REDACT_REASON = /^[a-z][a-z_]{0,31}$/;

/** A redaction reason as viewers accept it ([a-z_], <= 32), else undefined. */
export function redactReasonOf(v: unknown): string | undefined {
  return typeof v === 'string' && REDACT_REASON.test(v) ? v : undefined;
}

function num(v: unknown): number | undefined {
  return typeof v === 'number' && Number.isFinite(v) ? v : undefined;
}

/** The helper's snake_case window JSON, if well formed. */
export function frameWindowOf(raw: unknown): FrameWindow | undefined {
  if (!raw || typeof raw !== 'object') {
    return undefined;
  }
  const w = raw as Record<string, unknown>;
  const x = num(w['x']);
  const y = num(w['y']);
  const width = num(w['width_points']);
  const height = num(w['height_points']);
  if (
    x === undefined ||
    y === undefined ||
    width === undefined ||
    height === undefined ||
    width < 0 ||
    height < 0
  ) {
    return undefined;
  }
  return {
    windowId: num(w['window_id']) ?? 0,
    x,
    y,
    widthPoints: width,
    heightPoints: height,
    scaleFactor: num(w['scale_factor']) ?? 1,
  };
}

/** The header JSON as a record (without payload), or undefined if invalid. */
export function frameHeaderOf(raw: unknown): FrameHeader | undefined {
  if (!raw || typeof raw !== 'object') {
    return undefined;
  }
  const h = raw as Record<string, unknown>;
  const streamId = h['stream_id'];
  if (typeof streamId !== 'string' || !streamId || streamId.length > 64) {
    return undefined;
  }
  const rec: FrameHeader = {
    streamId,
    tsMs: num(h['ts_ms']) ?? 0,
    widthPx: Math.max(0, Math.floor(num(h['width_px']) ?? 0)),
    heightPx: Math.max(0, Math.floor(num(h['height_px']) ?? 0)),
    // Fail closed: anything but an explicit false is redacted.
    redacted: h['redacted'] !== false,
    minimized: h['minimized'] === true,
    codec: typeof h['codec'] === 'string' ? h['codec'] : '',
    key: h['key'] === true,
  };
  const reason = rec.redacted ? redactReasonOf(h['redact_reason']) : undefined;
  if (reason) {
    rec.redactReason = reason;
  }
  const w = frameWindowOf(h['window']);
  if (w) {
    rec.window = w;
  }
  return rec;
}

/** Incremental fd 3 parser. */
export class FrameParser {
  private readonly onRecord: (rec: FrameRecord) => void;
  private readonly log: (msg: string) => void;
  private buf: Buffer = Buffer.alloc(0);
  /**
   * Chunks received since `buf` was last examined: they are joined only once
   * `need` bytes are there, so a large record arriving in many pipe chunks is
   * copied O(1) times rather than once per chunk.
   */
  private pending: Buffer[] = [];
  private pendingBytes = 0;
  /** Bytes (buf + pending) needed before parsing can make progress. */
  private need = 8;
  /** Records skipped as malformed (diagnostics). */
  dropped = 0;

  constructor(
    onRecord: (rec: FrameRecord) => void,
    log: (msg: string) => void = () => {},
  ) {
    this.onRecord = onRecord;
    this.log = log;
  }

  /** Feeds a pipe chunk; emits every complete record in it. */
  push(chunk: Buffer): void {
    this.pending.push(chunk);
    this.pendingBytes += chunk.length;
    if (this.buf.length + this.pendingBytes < this.need) {
      return;
    }
    this.buf = Buffer.concat([this.buf, ...this.pending]);
    this.pending = [];
    this.pendingBytes = 0;
    this.need = 8;
    for (;;) {
      if (this.buf.length < 8) {
        this.need = 8;
        return;
      }
      if (!this.buf.subarray(0, 4).equals(FRAME_MAGIC)) {
        this.resync('bad magic');
        continue;
      }
      const hdrLen = this.buf.readUInt32BE(4);
      if (hdrLen === 0 || hdrLen > MAX_FRAME_HEADER_BYTES) {
        this.resync(`header length ${hdrLen}`);
        continue;
      }
      if (this.buf.length < 8 + hdrLen + 4) {
        this.need = 8 + hdrLen + 4;
        return;
      }
      const payLen = this.buf.readUInt32BE(8 + hdrLen);
      if (payLen > MAX_FRAME_PAYLOAD_BYTES) {
        this.resync(`payload length ${payLen}`);
        continue;
      }
      const total = 8 + hdrLen + 4 + payLen;
      if (this.buf.length < total) {
        this.need = total;
        return;
      }
      let header: FrameHeader | undefined;
      try {
        header = frameHeaderOf(
          JSON.parse(this.buf.subarray(8, 8 + hdrLen).toString('utf8')),
        );
      } catch {
        header = undefined;
      }
      // Copy: the record outlives this buffer.
      const payload = Buffer.from(this.buf.subarray(8 + hdrLen + 4, total));
      this.buf = this.buf.subarray(total);
      if (!header) {
        this.dropped++;
        this.log('[DesktopHost] dropped a frame record with a bad header');
        continue;
      }
      this.onRecord({ ...header, payload });
    }
  }

  /** Drops bytes up to the next magic after the current position. */
  private resync(why: string): void {
    this.dropped++;
    this.log(`[DesktopHost] frame pipe out of sync (${why}); resyncing`);
    const next = this.buf.indexOf(FRAME_MAGIC, 1);
    // Without a later magic, keep only a possible partial magic at the end.
    this.buf =
      next >= 0
        ? this.buf.subarray(next)
        : this.buf.subarray(Math.max(1, this.buf.length - 3));
  }

  /** Forgets a partial record (e.g. after a helper restart). */
  reset(): void {
    this.pending = [];
    this.pendingBytes = 0;
    this.need = 8;
    this.buf = Buffer.alloc(0);
  }
}

/** Encodes a record (tests, fakes). */
export function encodeFrameRecord(
  header: Record<string, unknown>,
  payload: Buffer = Buffer.alloc(0),
): Buffer {
  const h = Buffer.from(JSON.stringify(header), 'utf8');
  const hdrLen = Buffer.alloc(4);
  hdrLen.writeUInt32BE(h.length, 0);
  const payLen = Buffer.alloc(4);
  payLen.writeUInt32BE(payload.length, 0);
  return Buffer.concat([FRAME_MAGIC, hdrLen, h, payLen, payload]);
}
