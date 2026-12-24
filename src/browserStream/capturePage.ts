export interface CaptureDimensions {
  maxWidth: number;
  maxHeight: number;
}

export interface TabCaptureMandatoryConstraints {
  chromeMediaSource: 'tab';
  chromeMediaSourceId: string;
  minFrameRate?: number;
  maxFrameRate?: number;
  maxWidth?: number;
  maxHeight?: number;
}

export interface TabCaptureConstraints {
  audio: false;
  video: {
    mandatory: TabCaptureMandatoryConstraints;
  };
}

export interface TrackCapConstraints {
  width: { max: number };
  height: { max: number };
  frameRate: { max: number };
}

export interface CaptureIceServer {
  urls: string | string[];
  username?: string;
  credential?: string;
}

export interface CaptureTabMeta {
  tabId: string;
  widthDip: number;
  heightDip: number;
  url?: string;
  title?: string;
  canGoBack?: boolean;
  canGoForward?: boolean;
  isLoading?: boolean;
  isAgentStepActive?: boolean;
  remoteControlGranted?: boolean;
}

export type CaptureMouseButton =
  | 'left'
  | 'middle'
  | 'right'
  | 'back'
  | 'forward'
  | 'none';

export interface CapturePointerEvent {
  kind: 'pointerdown' | 'pointerup' | 'pointermove';
  x: number;
  y: number;
  button?: CaptureMouseButton;
  buttons?: number;
  clickCount?: number;
  modifiers?: number;
}

export interface CaptureWheelEvent {
  kind: 'wheel';
  x: number;
  y: number;
  deltaX: number;
  deltaY: number;
  modifiers?: number;
}

export interface CaptureKeyEvent {
  kind: 'keydown' | 'keyup';
  key: string;
  code?: string;
  keyCode?: number;
  modifiers?: number;
  repeat?: boolean;
  text?: string;
}

export interface CapturePasteEvent {
  kind: 'paste';
  text: string;
}

export type CaptureInputEvent =
  | CapturePointerEvent
  | CaptureWheelEvent
  | CaptureKeyEvent
  | CapturePasteEvent;

export type CaptureViewerMessage =
  | { type: 'stop' }
  | { type: 'back' | 'forward' | 'reload'; controlToken?: string }
  | { type: 'navigate'; url: string; controlToken?: string }
  | { type: 'input_event'; event: CaptureInputEvent; controlToken?: string };

export interface CaptureSessionState {
  tabMeta: CaptureTabMeta;
  cssCursor: string;
  agentCursor: unknown;
  devicePixelRatio: number;
}

export interface CaptureSessionStatePatch {
  tabMeta?: Partial<CaptureTabMeta>;
  cssCursor?: string;
  agentCursor?: unknown;
  devicePixelRatio?: number;
}

export type CaptureCommand =
  | ({
      type: 'open_session';
      requestId: string;
      sessionId: string;
      tabId: string;
      chromeMediaSourceId: string;
      offerSdp: string;
      iceServers?: CaptureIceServer[];
      widthDip: number;
      heightDip: number;
      devicePixelRatio?: number;
      gatherTimeoutMs?: number;
      initialState?: CaptureSessionStatePatch;
    })
  | ({
      type: 'update_state';
      requestId: string;
      sessionId: string;
    } & CaptureSessionStatePatch)
  | {
      type: 'close_session';
      requestId: string;
      sessionId: string;
    }
  | {
      type: 'close_all';
      requestId: string;
    };

export interface CaptureCommandAck {
  requestId: string;
  sessionId?: string;
  ok: boolean;
  answerSdp?: string;
  error?: string;
}

export type CapturePageEvent =
  | { type: 'ready' }
  | {
      type: 'viewer_message';
      sessionId: string;
      tabId: string;
      message: CaptureViewerMessage;
    }
  | {
      type: 'session_state';
      sessionId: string;
      tabId: string;
      state: 'connected' | 'failed' | 'closed';
      reason?: string;
    };

export interface CapturePreloadBridge {
  onCommand: (handler: (command: unknown) => void) => () => void;
  ackCommand: (ack: CaptureCommandAck) => void;
  sendEvent: (event: CapturePageEvent) => void;
}

interface CaptureTrackLike {
  onended: (() => void) | null;
  stop: () => void;
  applyConstraints?: (constraints: TrackCapConstraints) => Promise<void> | void;
  addEventListener?: (type: 'ended', listener: () => void) => void;
  removeEventListener?: (type: 'ended', listener: () => void) => void;
}

interface CaptureStreamLike {
  getTracks?: () => CaptureTrackLike[];
  getVideoTracks: () => CaptureTrackLike[];
}

interface CaptureDataChannelLike {
  label: string;
  readyState: string;
  onopen: (() => void) | null;
  onmessage: ((ev: { data: unknown }) => void) | null;
  onclose: (() => void) | null;
  onerror: ((ev: unknown) => void) | null;
  send: (data: string) => void;
  close: () => void;
}

interface CaptureSessionDescriptionLike {
  type?: string;
  sdp?: string;
}

interface CapturePeerConnectionLike {
  iceGatheringState: string;
  connectionState: string;
  localDescription?: CaptureSessionDescriptionLike | null;
  ondatachannel: ((ev: { channel?: CaptureDataChannelLike }) => void) | null;
  onconnectionstatechange: (() => void) | null;
  onicegatheringstatechange: (() => void) | null;
  addTrack: (track: CaptureTrackLike, stream: CaptureStreamLike) => void;
  setRemoteDescription: (desc: { type: 'offer'; sdp: string }) => Promise<void>;
  createAnswer: () => Promise<CaptureSessionDescriptionLike>;
  setLocalDescription: (desc: CaptureSessionDescriptionLike) => Promise<void>;
  addEventListener?: (type: 'icegatheringstatechange', listener: () => void) => void;
  removeEventListener?: (
    type: 'icegatheringstatechange',
    listener: () => void,
  ) => void;
  close: () => void;
}

interface CaptureSessionRecord {
  sessionId: string;
  tabId: string;
  dpr: number;
  tabMeta: Record<string, unknown> & {
    tabId: string;
    widthDip: number;
    heightDip: number;
  };
  cssCursor?: string;
  agentCursor?: unknown;
  capKey?: string;
  appliedCap?: string;
  stream?: CaptureStreamLike;
  track?: CaptureTrackLike;
  onEnded?: () => void;
  pc?: CapturePeerConnectionLike;
  dc?: CaptureDataChannelLike;
  acceptedDataChannel?: boolean;
  flushed?: boolean;
  connected?: boolean;
  disposed?: boolean;
  cancelGather?: () => void;
}

interface CaptureWindowLike {
  agyBrowserCapture?: CapturePreloadBridge;
  devicePixelRatio?: number;
  navigator?: {
    mediaDevices?: {
      getUserMedia?: (constraints: TabCaptureConstraints) => Promise<CaptureStreamLike>;
    };
  };
  RTCPeerConnection?: new (config: {
    iceServers: CaptureIceServer[];
    bundlePolicy: 'max-bundle';
  }) => CapturePeerConnectionLike;
  setTimeout?: (cb: () => void, ms: number) => unknown;
  clearTimeout?: (handle: unknown) => void;
}

interface CapturePageKernel {
  L: string;
  V: number;
  S: number;
  P: number;
  D: number;
  dims: (w: number, h: number, dpr?: number) => CaptureDimensions;
  tabC: (id: string, w: number, h: number, d?: number) => TabCaptureConstraints;
  fbC: (id: string) => TabCaptureConstraints;
  trkC: (w: number, h: number, d?: number) => TrackCapConstraints;
  vSdp: (s: unknown) => string;
  sSdp: (ans: string, offer?: string) => string;
  ice: (raw: unknown) => CaptureIceServer[];
  enc: (m: unknown) => string | null;
  dec: (raw: unknown) => CaptureViewerMessage | null;
  run: (win: CaptureWindowLike | undefined) => (() => void) | undefined;
}

function createCapturePageKernel(): CapturePageKernel {
  const [L, V, S, P, D] = ['agy-browser', 1, 65536, 65536, 131072] as const;
  const BTNS = ['left', 'middle', 'right', 'back', 'forward'];
  const NAV_RE = /^https?:\/\/[^/\s][^\s]*$/i;
  const OVER_P = 'overconstrained|constraint.*not.*satisfied|';
  const OVER_RE = new RegExp(
    OVER_P + '(?:min|max)(?:Width|Height|FrameRate)',
    'i',
  );
  const SDP_P = '(?:^|\\s)(?:v=0|m=video|a=candidate:|a=fingerprint:|';
  const SDP_RE = new RegExp(SDP_P + 'a=ice-(?:ufrag|pwd):)', 'i');
  const META_TYPES: Record<string, string> = Object.create(null);
  for (const [t, ks] of [
    ['number', 'widthDip,heightDip'],
    ['string', 'url,title'],
    [
      'boolean',
      'canGoBack,canGoForward,isLoading,isAgentStepActive,remoteControlGranted',
    ],
  ] as const) {
    ks.split(',').forEach((k) => {
      META_TYPES[k] = t;
    });
  }
  const noop = (): void => undefined;
  const isObj = (v: unknown): v is Record<string, unknown> =>
    v !== null && typeof v === 'object' && !Array.isArray(v);
  const isNum = (v: unknown): v is number =>
    typeof v === 'number' && Number.isFinite(v);
  const isPos = (v: unknown): v is number => isNum(v) && v > 0;
  const pickPos = (...vs: unknown[]): number => {
    const found = vs.find(isPos);
    return found ?? 1;
  };
  function fail(msg: string): never {
    throw new Error(msg);
  }
  const must = <T>(v: T | null | undefined | false | 0 | '', m: string): T =>
    v ? v : fail(m);
  const tryDo = <T>(fn?: () => T): T | null => {
    try {
      return fn ? fn() : null;
    } catch {
      return null;
    }
  };
  const utf8 = (s: string): number => {
    let n = 0;
    for (const c of s) {
      const k = c.charCodeAt(0);
      n += c.length > 1 ? 4 : k < 128 ? 1 : k < 2048 ? 2 : 3;
    }
    return n;
  };
  const hasCtrl = (s: string, lf = false): boolean => {
    for (let i = 0; i < s.length; i++) {
      const k = s.charCodeAt(i);
      if ((k < 32 && (!lf || k !== 10)) || k === 127) {
        return true;
      }
    }
    return false;
  };
  const within = (s: unknown, cap: number): s is string =>
    typeof s === 'string' && s.length <= cap && utf8(s) <= cap;
  const dims = (w: number, h: number, dpr = 1): CaptureDimensions => {
    const ok = isPos(w) && isPos(h);
    const s = ok ? Math.min(Math.max(2, pickPos(dpr)), 3840 / w, 2160 / h) : 0;
    const ev = (d: number, c: number): number =>
      ok ? Math.min(c, Math.max(2, Math.round((d * s) / 2) * 2)) : 2;
    return { maxWidth: ev(w, 3840), maxHeight: ev(h, 2160) };
  };
  const mand = (
    id: string,
    ex: Partial<TabCaptureMandatoryConstraints>,
  ): TabCaptureConstraints => {
    const base: TabCaptureMandatoryConstraints = {
      chromeMediaSource: 'tab',
      chromeMediaSourceId: id,
    };
    return { audio: false, video: { mandatory: { ...base, ...ex } } };
  };
  const FPS = { minFrameRate: 1, maxFrameRate: 60 };
  const tabC = (
    id: string,
    w: number,
    h: number,
    d = 1,
  ): TabCaptureConstraints => mand(id, { ...FPS, ...dims(w, h, d) });
  const fbC = (id: string): TabCaptureConstraints => mand(id, {});
  const trkC = (w: number, h: number, d = 1): TrackCapConstraints => {
    const { maxWidth: mw, maxHeight: mh } = dims(w, h, d);
    return { width: { max: mw }, height: { max: mh }, frameRate: { max: 60 } };
  };
  const vSdp = (s: unknown): string =>
    within(s, S) && s.length > 0 && !hasCtrl(s.replace(/\r\n/g, '\n'), true)
      ? s
      : fail('Invalid SDP');
  const isLoop = (a: string): boolean => {
    const s = a.trim().toLowerCase();
    const m = /^127\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(s);
    const v4 = m ? m.slice(1).every((x) => Number(x) <= 255) : false;
    return v4 || s === '::1' || s === '0:0:0:0:0:0:0:1';
  };
  const cParts = (l: string): string[] | null =>
    l.startsWith('a=candidate:') ? l.split(' ') : null;
  const cTyp = (p: string[] | null): string =>
    p && p.length >= 8 && p[6].toLowerCase() === 'typ'
      ? p[7].toLowerCase()
      : '';
  const sSdp = (ans: string, offer?: string): string => {
    vSdp(ans);
    const loopOk = Boolean(
      offer?.split(/\r?\n/).some((l) => {
        const p = cParts(l);
        return Boolean(cTyp(p) && p && isLoop(p[4]));
      }),
    );
    let [kept, drop] = [0, 0];
    const out = ans.split(/\r?\n/).filter((l) => {
      const p = cParts(l);
      if (!p) {
        return true;
      }
      const t = cTyp(p);
      const mdns = Boolean(p[4]?.toLowerCase().endsWith('.local'));
      const ok = t !== '' && (t !== 'host' || mdns || (loopOk && isLoop(p[4])));
      kept += ok ? 1 : 0;
      drop += ok ? 0 : 1;
      return ok;
    });
    const eol = ans.includes('\r\n') ? '\r\n' : '\n';
    return drop > 0 && kept === 0
      ? fail('No usable ICE candidates in answer')
      : out.join(eol);
  };
  const nonEmp = (x: unknown): x is string =>
    typeof x === 'string' && x.trim().length > 0;
  const ice = (raw: unknown): CaptureIceServer[] =>
    !Array.isArray(raw)
      ? []
      : raw.flatMap((e) => {
          const u = isObj(e) ? e.urls : null;
          const arr = Array.isArray(u)
            ? u.filter(nonEmp).map((x) => x.trim())
            : [];
          const urls = typeof u === 'string' ? u.trim() : arr;
          const ls = typeof urls === 'string' ? (urls ? [urls] : []) : urls;
          const cr =
            isObj(e) &&
            ls.length > 0 &&
            !ls.every((x) => /^stuns?:/i.test(x));
          const kv = (k: 'username' | 'credential'): Partial<CaptureIceServer> =>
            cr && isObj(e) && typeof e[k] === 'string' && e[k]
              ? { [k]: e[k] }
              : {};
          const item: CaptureIceServer = {
            urls,
            ...kv('username'),
            ...kv('credential'),
          };
          return ls.length ? [item] : [];
        });
  const enc = (m: unknown): string | null => {
    const s = JSON.stringify(m);
    return within(s, D) ? s : null;
  };
  const crd = (v: unknown): number | null =>
    isNum(v) && Math.abs(v) <= 100000 ? v || 0 : null;
  const rng =
    (lo: number, hi: number) =>
    (v: unknown): number | null =>
      typeof v === 'number' && Number.isInteger(v) && v >= lo && v <= hi
        ? v || 0
        : null;
  const kStr =
    (lo: number) =>
    (v: unknown): string | null =>
      within(v, 64) && !v.includes('\0') && utf8(v) >= lo ? v : null;
  const opts = <T extends object>(
    o: T,
    s: Record<string, unknown>,
    rs: Record<string, ((v: unknown) => unknown) | undefined>,
  ): T | null =>
    Object.entries(rs).every(([k, fn]) => {
      const r = fn && s[k] !== undefined ? fn(s[k]) : undefined;
      return (
        r !== null &&
        (r === undefined || (((o as Record<string, unknown>)[k] = r), true))
      );
    })
      ? o
      : null;
  const P_OPT = { buttons: rng(0, 31), clickCount: rng(0, 10) };
  const K_OPT = { code: kStr(0), keyCode: rng(0, 255), modifiers: rng(0, 15) };
  const boolOpt = (v: unknown): boolean | null =>
    typeof v === 'boolean' ? v : null;
  const parseEv = (ev: unknown): CaptureInputEvent | null => {
    const k = isObj(ev) && typeof ev.kind === 'string' ? ev.kind : '';
    if (!isObj(ev) || !k) {
      return null;
    }
    if (k === 'pointerdown' || k === 'pointerup' || k === 'pointermove') {
      const [x, y] = [crd(ev.x), crd(ev.y)];
      const button = (v: unknown): CaptureMouseButton | null =>
        typeof v === 'string' &&
        (BTNS.includes(v) || (k === 'pointermove' && v === 'none'))
          ? (v as CaptureMouseButton)
          : null;
      const rs = { button, ...P_OPT, modifiers: rng(0, 15) };
      return x === null || y === null
        ? null
        : opts({ kind: k, x, y } as CapturePointerEvent, ev, rs);
    }
    if (k === 'wheel') {
      const cs = [ev.x, ev.y, ev.deltaX, ev.deltaY].map(crd);
      if (cs.some((c) => c === null)) {
        return null;
      }
      const b: CaptureWheelEvent = {
        kind: k,
        x: cs[0] as number,
        y: cs[1] as number,
        deltaX: cs[2] as number,
        deltaY: cs[3] as number,
      };
      return opts(b, ev, { modifiers: rng(0, 15) });
    }
    if (k === 'keydown' || k === 'keyup') {
      const key = kStr(1)(ev.key);
      const bad = k === 'keyup' && ev.text !== undefined && ev.text !== '';
      const text = k === 'keydown' ? kStr(0) : undefined;
      const rs = { ...K_OPT, repeat: boolOpt, text };
      return key === null || bad
        ? null
        : opts({ kind: k, key } as CaptureKeyEvent, ev, rs);
    }
    return k === 'paste' && within(ev.text, P)
      ? { kind: 'paste', text: ev.text }
      : null;
  };
  const dec = (raw: unknown): CaptureViewerMessage | null => {
    const m =
      within(raw, D) && raw.length > 0 ? tryDo(() => JSON.parse(raw)) : null;
    const t = isObj(m) && (m.v === undefined || m.v === V) ? m.type : null;
    if (t === 'stop') {
      return { type: 'stop' };
    }
    const tok: { controlToken?: string } | null =
      isObj(m) && m.controlToken !== undefined
        ? within(m.controlToken, 256) &&
          m.controlToken.length > 0 &&
          !hasCtrl(m.controlToken) &&
          !/\s/.test(m.controlToken)
          ? { controlToken: m.controlToken }
          : null
        : {};
    if (!tok) {
      return null;
    }
    if (t === 'back' || t === 'forward' || t === 'reload') {
      return { type: t, ...tok };
    }
    if (t === 'navigate' && isObj(m) && within(m.url, 8192) && m.url.length) {
      const u = m.url;
      const valid =
        !hasCtrl(u) && !/\s/.test(u) && (u === 'about:blank' || NAV_RE.test(u));
      return valid ? { type: 'navigate', url: u, ...tok } : null;
    }
    const event = t === 'input_event' && isObj(m) ? parseEv(m.event) : null;
    return event ? { type: 'input_event', event, ...tok } : null;
  };
  const isOver = (e: unknown): boolean =>
    isObj(e) &&
    (e.name === 'OverconstrainedError' ||
      e.name === 'ConstraintNotSatisfiedError' ||
      (typeof e.message === 'string' && OVER_RE.test(e.message)));
  const fmtErr = (e: unknown, offer?: string): string => {
    const msg =
      isObj(e) && typeof e.message === 'string'
        ? e.message
        : 'Capture session failed';
    const raw = typeof e === 'string' ? e : msg;
    const leak = Boolean(offer && raw.includes(offer)) || SDP_RE.test(raw);
    return (leak ? 'WebRTC SDP negotiation failed' : raw).slice(0, 256);
  };
  const stopAll = (s?: CaptureStreamLike, t?: CaptureTrackLike): void => {
    const a = [...(s?.getTracks?.() ?? []), ...(s?.getVideoTracks() ?? [])];
    new Set(t ? [...a, t] : a).forEach((x) => tryDo(() => x.stop()));
  };
  const run = (win: CaptureWindowLike | undefined): (() => void) | undefined => {
    const br = win?.agyBrowserCapture;
    if (!win || !br) {
      return undefined;
    }
    const map = new Map<string, CaptureSessionRecord>();
    const live = (r: CaptureSessionRecord): boolean =>
      !r.disposed && map.get(r.sessionId) === r;
    const emit = (e: CapturePageEvent | null | false | undefined): void => {
      if (e) {
        tryDo(() => void Promise.resolve(br.sendEvent(e)).catch(noop));
      }
    };
    const ack = (a: CaptureCommandAck): void => {
      tryDo(() => void Promise.resolve(br.ackCommand(a)).catch(noop));
    };
    const setTmr = (cb: () => void, ms: number): unknown =>
      typeof win.setTimeout === 'function'
        ? win.setTimeout(cb, ms)
        : typeof setTimeout === 'function'
          ? setTimeout(cb, ms)
          : undefined;
    const clrTmr = (tm: unknown): void => {
      if (tm !== undefined) {
        if (typeof win.clearTimeout === 'function') {
          win.clearTimeout(tm);
        } else if (typeof clearTimeout === 'function') {
          clearTimeout(tm as ReturnType<typeof setTimeout>);
        }
      }
    };
    const cap = (r: CaptureSessionRecord): void => {
      tryDo(() => {
        const c = trkC(r.tabMeta.widthDip, r.tabMeta.heightDip, r.dpr);
        if (typeof r.track?.applyConstraints === 'function') {
          void Promise.resolve(r.track.applyConstraints(c)).catch(noop);
        }
      });
    };
    const sendDc = (
      r: CaptureSessionRecord,
      m: boolean,
      c: boolean,
      a: boolean,
      o = false,
    ): void => {
      const dc = r.flushed && (o || r.dc?.readyState === 'open') ? r.dc : null;
      const tx = (on: boolean, msg: unknown): void => {
        const s = dc && on ? enc(msg) : null;
        if (dc && s !== null) {
          tryDo(() => dc.send(s));
        }
      };
      tx(m, { v: 1, type: 'tab_meta', ...r.tabMeta });
      tx(c && r.cssCursor !== undefined, {
        v: 1,
        type: 'css_cursor',
        tabId: r.tabId,
        cursor: r.cssCursor ?? '',
      });
      tx(a && r.agentCursor !== undefined, {
        v: 1,
        type: 'agent_cursor',
        tabId: r.tabId,
        cursor: r.agentCursor ?? null,
      });
    };
    const patch = (
      r: CaptureSessionRecord | undefined,
      p: Record<string, unknown> | undefined,
      tx = false,
    ): boolean => {
      if (!r) {
        return false;
      }
      r.dpr = isPos(p?.devicePixelRatio) ? p.devicePixelRatio : r.dpr;
      const tm = p && isObj(p.tabMeta) ? p.tabMeta : null;
      const dst = r.tabMeta;
      Object.entries(tm ?? {}).forEach(([k, v]) => {
        const exp = META_TYPES[k];
        if (
          exp === 'number' ? isNum(v) : exp !== undefined && typeof v === exp
        ) {
          dst[k] = v;
        }
      });
      const cOn = typeof p?.cssCursor === 'string';
      r.cssCursor = cOn && p ? (p.cssCursor as string) : r.cssCursor;
      const aOn = Boolean(p && p.agentCursor !== undefined);
      r.agentCursor = aOn && p ? p.agentCursor : r.agentCursor;
      const d = dims(r.tabMeta.widthDip, r.tabMeta.heightDip, r.dpr);
      r.capKey = `${d.maxWidth}x${d.maxHeight}`;
      if (r.track && r.appliedCap !== r.capKey) {
        r.appliedCap = r.capKey;
        cap(r);
      }
      if (tx) {
        sendDc(r, Boolean(tm), cOn, aOn);
      }
      return true;
    };
    const CLR_DC = {
      onopen: null,
      onmessage: null,
      onclose: null,
      onerror: null,
    };
    const CLR_PC = {
      ondatachannel: null,
      onconnectionstatechange: null,
      onicegatheringstatechange: null,
    };
    const drop = (
      r: CaptureSessionRecord | undefined,
      st: 'connected' | 'failed' | 'closed' | false = false,
      reason?: string,
    ): void => {
      if (!r || r.disposed) {
        return;
      }
      const cur = map.get(r.sessionId) === r && map.delete(r.sessionId);
      r.disposed = true;
      const { cancelGather, dc, pc, stream, track, onEnded } = r;
      r.cancelGather =
        r.dc =
        r.pc =
        r.stream =
        r.track =
        r.onEnded =
          undefined;
      cancelGather?.();
      tryDo(() => dc && (Object.assign(dc, CLR_DC), dc.close()));
      tryDo(() => pc && (Object.assign(pc, CLR_PC), pc.close()));
      tryDo(() => {
        if (track) {
          track.onended = null;
          if (onEnded) {
            track.removeEventListener?.('ended', onEnded);
          }
        }
      });
      stopAll(stream, track);
      if (cur && st) {
        emit({
          type: 'session_state',
          sessionId: r.sessionId,
          tabId: r.tabId,
          state: st,
          ...(reason ? { reason } : {}),
        });
      }
    };
    const gather = (
      r: CaptureSessionRecord,
      pc: CapturePeerConnectionLike,
      ms: number,
    ): Promise<void> =>
      new Promise<void>((res) => {
        if (pc.iceGatheringState === 'complete' || !live(r)) {
          res();
          return;
        }
        let done = false;
        const onG = (): void => {
          if (pc.iceGatheringState === 'complete') {
            fin();
          }
        };
        const fin = (): void => {
          if (done) {
            return;
          }
          done = true;
          r.cancelGather = r.cancelGather === fin ? undefined : r.cancelGather;
          tryDo(() => clrTmr(tm));
          if (pc.onicegatheringstatechange === onG) {
            pc.onicegatheringstatechange = null;
          }
          pc.removeEventListener?.('icegatheringstatechange', onG);
          res();
        };
        const tm = setTmr(fin, ms);
        r.cancelGather = fin;
        pc.onicegatheringstatechange = onG;
        pc.addEventListener?.('icegatheringstatechange', onG);
      });
    const bindDc = (
      r: CaptureSessionRecord,
      ch: CaptureDataChannelLike | undefined,
    ): void => {
      if (!ch || !live(r) || ch.label !== L || r.acceptedDataChannel) {
        tryDo(() => ch?.close());
        return;
      }
      r.acceptedDataChannel = true;
      r.dc = ch;
      const flush = (): void => {
        const closed = ch.readyState === 'closed' || ch.readyState === 'closing';
        if (live(r) && r.dc === ch && !r.flushed && !closed) {
          r.flushed = true;
          sendDc(r, true, true, true, true);
        }
      };
      ch.onmessage = (ev) => {
        const m = live(r) && r.dc === ch ? dec(ev?.data) : null;
        emit(
          m && {
            type: 'viewer_message',
            sessionId: r.sessionId,
            tabId: r.tabId,
            message: m,
          },
        );
      };
      ch.onclose = () => {
        if (live(r) && r.dc === ch) {
          drop(r, 'closed', 'datachannel_closed');
        }
      };
      if (ch.readyState === 'open') {
        flush();
        ch.onopen = null;
      } else {
        ch.onopen = flush;
      }
    };
    const open = async (c: Record<string, unknown>): Promise<void> => {
      const requestId = c.requestId as string;
      const sessionId = c.sessionId as string;
      const tabId = c.tabId as string;
      drop(map.get(sessionId), false);
      const dpr = pickPos(c.devicePixelRatio, win.devicePixelRatio, 1);
      const tabMeta = {
        tabId,
        widthDip: c.widthDip as number,
        heightDip: c.heightDip as number,
      };
      const r: CaptureSessionRecord = { sessionId, tabId, dpr, tabMeta };
      patch(
        r,
        isObj(c.initialState) ? c.initialState : undefined,
        false,
      );
      map.set(sessionId, r);
      const step = async <T>(p: Promise<T>): Promise<T> => {
        const v = await p;
        return live(r) ? v : fail('Session closed while opening');
      };
      try {
        const hasIds = Boolean(sessionId && tabId && c.chromeMediaSourceId);
        must(hasIds, 'Missing capture session identifiers');
        const offer = vSdp(c.offerSdp);
        const md = win.navigator?.mediaDevices;
        const gum = must(
          md && typeof md.getUserMedia === 'function'
            ? md.getUserMedia.bind(md)
            : null,
          'WebRTC tab capture APIs unavailable',
        );
        const PC = must(
          typeof win.RTCPeerConnection === 'function'
            ? win.RTCPeerConnection
            : null,
          'WebRTC tab capture APIs unavailable',
        );
        const initCap = r.capKey;
        const srcId = c.chromeMediaSourceId as string;
        const pri = tabC(srcId, r.tabMeta.widthDip, r.tabMeta.heightDip, r.dpr);
        let fb = false;
        const stream = await gum(pri).catch((e1: unknown) => {
          if (!live(r) || !isOver(e1)) {
            throw live(r) ? e1 : new Error('Session closed while opening');
          }
          fb = true;
          return gum(fbC(srcId)).catch(() => {
            throw e1;
          });
        });
        if (!live(r)) {
          stopAll(stream);
          fail('Session closed while opening');
        }
        r.stream = stream;
        const track = must(
          stream.getVideoTracks()[0],
          'Captured stream contains no video track',
        );
        r.track = track;
        r.onEnded = () => {
          if (live(r)) {
            drop(r, 'closed', 'track_ended');
          }
        };
        track.onended = r.onEnded;
        track.addEventListener?.('ended', r.onEnded);
        r.appliedCap = fb ? r.appliedCap : initCap;
        if (fb || r.appliedCap !== r.capKey) {
          r.appliedCap = r.capKey;
          cap(r);
        }
        const pc = (r.pc = new PC({
          iceServers: ice(c.iceServers),
          bundlePolicy: 'max-bundle',
        }));
        pc.ondatachannel = (ev) => bindDc(r, ev?.channel);
        pc.onconnectionstatechange = () => {
          const st = live(r) && r.pc === pc ? pc.connectionState : '';
          if (st === 'connected' && !r.connected) {
            r.connected = true;
            emit({ type: 'session_state', sessionId, tabId, state: st });
          } else if (st === 'failed' || st === 'closed') {
            const why =
              st === 'failed' ? 'connection_failed' : 'connection_closed';
            drop(r, st, why);
          }
        };
        pc.addTrack(track, stream);
        await step(pc.setRemoteDescription({ type: 'offer', sdp: offer }));
        const ans = await step(pc.createAnswer());
        await step(pc.setLocalDescription(ans));
        await step(gather(r, pc, pickPos(c.gatherTimeoutMs, 5000)));
        const rawAns = pc.localDescription?.sdp ?? ans?.sdp ?? '';
        ack({ requestId, sessionId, ok: true, answerSdp: sSdp(rawAns, offer) });
      } catch (e) {
        drop(r, false);
        ack({
          requestId,
          sessionId,
          ok: false,
          error: fmtErr(e, typeof c.offerSdp === 'string' ? c.offerSdp : undefined),
        });
      }
    };
    const ackOpt = (
      id: unknown,
      sid?: unknown,
      ok = true,
      error?: string,
    ): void => {
      if (id) {
        ack({
          requestId: id as string,
          ...(sid ? { sessionId: sid as string } : {}),
          ok,
          ...(error ? { error } : {}),
        });
      }
    };
    const dropAll = (why: string): void => {
      Array.from(map.values()).forEach((rec) => drop(rec, 'closed', why));
    };
    const unsub = br.onCommand((rawCmd: unknown) => {
      const c = isObj(rawCmd) ? rawCmd : null;
      if (!c) {
        return;
      }
      if (c.type === 'open_session') {
        void open(c);
      } else if (c.type === 'update_state') {
        const ok = patch(map.get(c.sessionId as string), c, true);
        const err = ok ? undefined : 'Unknown session';
        ackOpt(c.requestId, c.sessionId, ok, err);
      } else if (c.type === 'close_session') {
        drop(map.get(c.sessionId as string), 'closed', 'close_session');
        ackOpt(c.requestId, c.sessionId);
      } else if (c.type === 'close_all') {
        dropAll('close_all');
        ackOpt(c.requestId);
      }
    });
    emit({ type: 'ready' });
    return () => {
      dropAll('disposed');
      tryDo(() => {
        if (typeof unsub === 'function') {
          unsub();
        }
      });
    };
  };
  return { L, V, S, P, D, dims, tabC, fbC, trkC, vSdp, sSdp, ice, enc, dec, run };
}

const k = createCapturePageKernel();

export const BROWSER_STREAM_DATA_CHANNEL_LABEL: string = k.L;
export const BROWSER_STREAM_PROTOCOL_VERSION: number = k.V;
export const MAX_SDP_BYTES: number = k.S;
export const MAX_PASTE_TEXT_BYTES: number = k.P;
export const MAX_DC_MESSAGE_BYTES: number = k.D;
export const computeCaptureDimensions = k.dims;
export const buildTabCaptureConstraints = k.tabC;
export const buildFallbackTabCaptureConstraints = k.fbC;
export const buildTrackCapConstraints = k.trkC;
export const validateSdp = k.vSdp;
export const sanitizeAnswerSdp = k.sSdp;
export const normalizeIceServers = k.ice;
export const encodeCaptureHostMessage = k.enc;
export const parseCaptureViewerMessage = k.dec;
export const installCapturePageRuntime = k.run;

export const renderCapturePageHtml = (): string =>
  `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'self'; connect-src 'none'; img-src 'none'; style-src 'none'; frame-src 'none'; object-src 'none'; base-uri 'none'"><title>Browser Stream Capture</title></head><body><script src="/capture.js"></script></body></html>`;

export const renderCapturePageScript = (): string =>
  `'use strict';\n(${createCapturePageKernel.toString()})().run(typeof window !== 'undefined' ? window : (typeof globalThis !== 'undefined' ? globalThis : undefined));\n`;
