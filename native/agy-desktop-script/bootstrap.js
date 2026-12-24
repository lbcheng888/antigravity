(function (write, finish) {
  'use strict';
  const MAX_VALUE_BYTES = 256 * 1024;
  const MAX_MESSAGE = 2048;
  const MAX_STACK = 2048;
  const MAX_QUERY_RESULTS = 2000;
  const stringify = JSON.stringify;
  const parse = JSON.parse;
  const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;

  // ---- errors

  class DesktopError extends Error {
    constructor(code, message) {
      super(String(message === undefined ? '' : message));
      this.code = String(code);
    }
  }
  // On the prototype: after the freeze, an instance can't assign `name`
  // (Error.prototype.name is read-only then).
  Object.defineProperty(DesktopError.prototype, 'name', {value: 'DesktopError'});

  function cap(s, n) {
    s = String(s);
    return s.length > n ? s.slice(0, n) + '…' : s;
  }

  // A screenshot name: Zone B accepts at most 64 characters (NAME_RE), so it
  // is cut there, with no ellipsis.
  function capName(s) {
    return String(s).slice(0, 64);
  }

  function utf8Length(s) {
    let n = 0;
    for (let i = 0; i < s.length; i++) {
      const c = s.charCodeAt(i);
      if (c < 0x80) n += 1;
      else if (c < 0x800) n += 2;
      else if (c >= 0xd800 && c <= 0xdbff && i + 1 < s.length) { n += 4; i++; }
      else n += 3;
    }
    return n;
  }

  // ---- protocol state

  let started = false;
  let finished = false;
  let nextId = 1;
  let inFlight = null;  // {id, resolve, reject}: the one rpc awaiting its reply
  const queue = [];     // {method, params, resolve, reject}: rpcs not sent yet
  let result = null;    // the "done" line, once the script settled

  function send(obj) { write(stringify(obj)); }

  let intentIsIdle = function () { return true; };

  function idle() { return inFlight === null && queue.length === 0 && intentIsIdle(); }

  function end() {
    finished = true;
    inFlight = null;
    queue.length = 0;
    finish(0);
  }

  // Sends the next queued rpc if none is in flight.
  function pump() {
    if (finished || inFlight !== null || queue.length === 0) return;
    const c = queue.shift();
    const id = nextId++;
    inFlight = {id: id, resolve: c.resolve, reject: c.reject};
    send({type: 'rpc', id: id, method: c.method, params: c.params});
  }

  function rpc(method, params) {
    if (finished) return Promise.reject(new DesktopError('SCRIPT_FINISHED', 'the script already finished'));
    return new Promise(function (resolve, reject) {
      queue.push({method: method, params: params, resolve: resolve, reject: reject});
      pump();
    });
  }

  // The script settled: "done" goes out once nothing is in flight or queued
  // (the first settlement wins).
  function settle(line) {
    if (finished || result !== null) return;
    result = line;
  }

  function flush() {
    if (!finished && result !== null && idle()) {
      write(result);
      end();
    }
  }

  function describeThrown(e) {
    try {
      if (e instanceof DesktopError) return e.code + ': ' + e.message;
      if (e instanceof Error) return e.name + ': ' + e.message;
      return 'uncaught ' + typeof e + ': ' + String(e);
    } catch (_) {
      return 'uncaught exception';
    }
  }

  function finishError(e) {
    if (finished || result !== null) return;
    const err = {code: 'SCRIPT_ERROR', message: cap(describeThrown(e), MAX_MESSAGE)};
    try {
      if (e instanceof Error && typeof e.stack === 'string' && e.stack) err.stack = cap(e.stack, MAX_STACK);
      if (e instanceof DesktopError) err.desktop_code = cap(e.code, 64);
    } catch (_) {}
    settle(stringify({type: 'done', ok: false, error: err}));
  }

  function finishValue(v) {
    if (finished || result !== null) return;
    let json;
    try {
      json = v === undefined ? 'null' : stringify(v);
    } catch (e) {
      return finishError(new TypeError('the return value is not JSON-serializable (' + describeThrown(e) + ')'));
    }
    if (json === undefined) json = 'null';  // a function or symbol
    const bytes = utf8Length(json);
    if (bytes > MAX_VALUE_BYTES) {
      return finishError(new RangeError('the return value is ' + Math.ceil(bytes / 1024) +
        ' KiB of JSON; the limit is 256 KiB (return less, e.g. only the fields you need)'));
    }
    settle('{"type":"done","ok":true,"value":' + json + '}');
  }

  function violation(what) {
    if (finished) return;
    send({type: 'done', ok: false, error: {code: 'PROTOCOL_VIOLATION', message: cap(what, MAX_MESSAGE)}});
    end();
  }

  // ---- arguments

  function needString(v, what) {
    if (typeof v !== 'string' || v === '') throw new DesktopError('INVALID_ARGUMENT', what + ' must be a non-empty string');
    return v;
  }
  function needNumber(v, what) {
    if (typeof v !== 'number' || !isFinite(v)) throw new DesktopError('INVALID_ARGUMENT', what + ' must be a finite number');
    return v;
  }
  function scrollDelta(v, what) {
    return clampInt(Math.round(needNumber(v === undefined || v === null ? 0 : v, what)), -20, 20);
  }
  function optNumber(v, what) { return v === undefined || v === null ? undefined : needNumber(v, what); }
  function isRefArg(x) {
    return typeof x === 'string' || (!!x && typeof x === 'object' && typeof x.ref === 'string');
  }
  function refOf(x) {
    if (x && typeof x === 'object' && typeof x.ref === 'string') return needString(x.ref, 'ref');
    return needString(x, 'ref');
  }
  function normalizeModifierName(raw) {
    const s = String(raw || '').trim().toLowerCase();
    switch (s) {
      case 'cmd': case 'command': case 'meta': case 'super': return 'cmd';
      case 'shift': return 'shift';
      case 'option': case 'opt': case 'alt': return 'option';
      case 'ctrl': case 'control': return 'ctrl';
      case 'fn': return 'fn';
      default: return s;
    }
  }
  function modifiersOf(opts) {
    if (!opts || opts.modifiers === undefined) return undefined;
    const m = opts.modifiers;
    let rawList;
    if (typeof m === 'string') {
      if (m.trim() === '') return [];
      rawList = m.split('+');
    } else if (Array.isArray(m)) {
      rawList = [];
      for (let i = 0; i < m.length; i++) {
        if (!(i in m) || typeof m[i] !== 'string') {
          throw new DesktopError('INVALID_ARGUMENT', 'modifiers must be a string like "cmd+shift" or an array of strings');
        }
        rawList.push(m[i]);
      }
    } else {
      throw new DesktopError('INVALID_ARGUMENT', 'modifiers must be a string like "cmd+shift" or an array of strings');
    }
    const seen = Object.create(null);
    const out = [];
    for (let i = 0; i < rawList.length; i++) {
      const norm = normalizeModifierName(rawList[i]);
      if (!norm) {
        throw new DesktopError('INVALID_ARGUMENT', 'modifiers entries must be non-empty strings');
      }
      if (!seen[norm]) { seen[norm] = true; out.push(norm); }
    }
    return out;
  }
  function viaOf(opts) {
    if (!opts || opts.via === undefined) return undefined;
    if (!Array.isArray(opts.via)) throw new DesktopError('INVALID_ARGUMENT', 'via must be an array of [x, y] pairs');
    if (opts.via.length > 32) throw new DesktopError('INVALID_ARGUMENT', 'via may have at most 32 points');
    const out = opts.via.map(function (pt, i) {
      if (!Array.isArray(pt) || pt.length !== 2) {
        throw new DesktopError('INVALID_ARGUMENT', 'via[' + i + '] must be a [x, y] pair');
      }
      return [needNumber(pt[0], 'via[' + i + '][0]'), needNumber(pt[1], 'via[' + i + '][1]')];
    });
    return out.length ? out : undefined;
  }
  function holdMsOf(opts, method, windowScoped) {
    if (!opts || opts.holdMs === undefined || opts.holdMs === null) return undefined;
    if (method !== 'click' && method !== 'drag' && !(method === 'move' && windowScoped)) {
      throw new DesktopError('INVALID_ARGUMENT', 'holdMs is only allowed on click, drag, and window-scoped app.move');
    }
    const h = opts.holdMs;
    if (typeof h !== 'number' || !isFinite(h) || Math.floor(h) !== h || h < 0 || h > 5000) {
      throw new DesktopError('INVALID_ARGUMENT', 'holdMs must be an integer between 0 and 5000');
    }
    return h > 0 ? h : undefined;
  }
  function foregroundOptOf(opts, method) {
    if (!opts || opts.foreground === undefined || opts.foreground === null) return undefined;
    if (method !== 'move') {
      throw new DesktopError('INVALID_ARGUMENT', 'foreground option is only allowed on move');
    }
    if (typeof opts.foreground !== 'boolean') {
      throw new DesktopError('INVALID_ARGUMENT', 'foreground must be a boolean');
    }
    return opts.foreground;
  }
  function openFilePathOf(v) {
    if (typeof v !== 'string' || v === '') {
      throw new DesktopError('INVALID_ARGUMENT', 'filePath must be a non-empty absolute path string');
    }
    for (let i = 0; i < v.length; i++) {
      const c = v.charCodeAt(i);
      if (c < 0x20 || c === 0x7f || (c >= 0x80 && c <= 0x9f)) {
        throw new DesktopError('INVALID_ARGUMENT', 'filePath must not contain NUL or control characters');
      }
      if (c >= 0xd800 && c <= 0xdbff) {
        if (i + 1 >= v.length) {
          throw new DesktopError('INVALID_ARGUMENT', 'filePath must contain valid Unicode scalars');
        }
        const lo = v.charCodeAt(i + 1);
        if (lo < 0xdc00 || lo > 0xdfff) {
          throw new DesktopError('INVALID_ARGUMENT', 'filePath must contain valid Unicode scalars');
        }
        i++;
      } else if (c >= 0xdc00 && c <= 0xdfff) {
        throw new DesktopError('INVALID_ARGUMENT', 'filePath must contain valid Unicode scalars');
      }
    }
    if (utf8Length(v) > 1024) {
      throw new DesktopError('INVALID_ARGUMENT', 'filePath must be at most 1024 UTF-8 bytes');
    }
    if (v.charCodeAt(0) !== 47) {
      throw new DesktopError('INVALID_ARGUMENT', 'filePath must start with "/"');
    }
    if (v.charCodeAt(v.length - 1) === 47) {
      throw new DesktopError('INVALID_ARGUMENT', 'filePath must not end with "/"');
    }
    const segs = v.split('/');
    let hasName = false;
    for (let i = 0; i < segs.length; i++) {
      if (segs[i] === '.' || segs[i] === '..') {
        throw new DesktopError(
          'INVALID_ARGUMENT',
          'filePath must not contain "." or ".." segments'
        );
      }
      if (segs[i] !== '') hasName = true;
    }
    if (!hasName) {
      throw new DesktopError('INVALID_ARGUMENT', 'filePath must name a file, not "/"');
    }
    return v;
  }
  function menuPathOf(v) {
    let raw;
    if (typeof v === 'string') {
      raw = v.split('>');
    } else if (Array.isArray(v)) {
      raw = v;
    } else {
      throw new DesktopError('INVALID_ARGUMENT', 'menu path must be an array of strings or "A > B" string');
    }
    if (raw.length < 2 || raw.length > 8) {
      throw new DesktopError('INVALID_ARGUMENT', 'menu path must contain 2..8 items');
    }
    const out = [];
    for (let i = 0; i < raw.length; i++) {
      const s = raw[i];
      if (typeof s !== 'string') {
        throw new DesktopError('INVALID_ARGUMENT', 'menu path items must be strings');
      }
      for (let j = 0; j < s.length; j++) {
        const c = s.charCodeAt(j);
        if (c < 0x20 || c === 0x7f) {
          throw new DesktopError('INVALID_ARGUMENT', 'menu path items must not contain NUL or control characters');
        }
        if (c >= 0xd800 && c <= 0xdbff) {
          const lo = j + 1 < s.length ? s.charCodeAt(j + 1) : 0;
          if (lo < 0xdc00 || lo > 0xdfff) {
            throw new DesktopError('INVALID_ARGUMENT', 'menu path items must contain valid Unicode scalars');
          }
          j++;
        } else if (c >= 0xdc00 && c <= 0xdfff) {
          throw new DesktopError('INVALID_ARGUMENT', 'menu path items must contain valid Unicode scalars');
        }
      }
      const item = s.trim();
      if (!item || utf8Length(item) > 128) {
        throw new DesktopError('INVALID_ARGUMENT', 'menu path items must be 1..128 UTF-8 bytes after trim');
      }
      out.push(item);
    }
    return out;
  }
  const PRESS_ROLES = Object.freeze([
    'button', 'menuitem', 'tab', 'radiobutton', 'checkbox', 'popupbutton', 'link',
    'menubutton', 'disclosuretriangle', 'switch', 'colorwell',
  ]);
  function normPressRole(r) {
    const s = String(r || '').toLowerCase().replace(/^ax/, '');
    return s === 'radio' ? 'radiobutton' : s;
  }
  function clampInt(n, lo, hi) {
    const v = Math.trunc(n);
    return v < lo ? lo : (v > hi ? hi : v);
  }
  function clampOpt(v, what, def, lo, hi) { return clampInt(v === undefined || v === null ? def : needNumber(v, what), lo, hi); }
  function needInt(v, what, lo, hi) {
    const n = needNumber(v, what);
    if (!Number.isInteger(n) || n < lo || n > hi) throw new DesktopError('INVALID_ARGUMENT', what + ' must be an integer between ' + lo + ' and ' + hi);
    return n || 0;
  }
  function closestLabels(nodes, want) {
    const lw = want.toLowerCase();
    const seen = Object.create(null);
    const scored = [];
    for (let i = 0; i < nodes.length; i++) {
      const lbl = nodes[i].label;
      if (!lbl || seen[lbl]) continue;
      seen[lbl] = true;
      const ll = lbl.toLowerCase();
      const s = ll.indexOf(lw) >= 0 || lw.indexOf(ll) >= 0 ? 0 : (ll.slice(0, 2) === lw.slice(0, 2) ? 1 : 2);
      scored.push({lbl: lbl, s: s, d: Math.abs(lbl.length - want.length), i: i});
    }
    scored.sort(function (a, b) { return a.s - b.s || a.d - b.d || a.i - b.i; });
    return scored.slice(0, 5).map(function (x) { return JSON.stringify(x.lbl); });
  }
  function clean(params) {
    const out = {};
    for (const k of Object.keys(params)) if (params[k] !== undefined) out[k] = params[k];
    return out;
  }

  // ---- parseAxTree: ax_snapshot text -> nodes

  const REF_RE = /^( *)((?:[a-z0-9]+\.)?s\d+:e\d+) ([A-Za-z0-9]+)(.*)$/;

  // Reads a quoted value at s[i] (s[i] === '"'); returns [value, next index].
  function readQuoted(s, i) {
    let out = '';
    i++;
    while (i < s.length) {
      const c = s[i];
      if (c === '"') return [out, i + 1];
      if (c === '\\' && i + 1 < s.length) {
        const n = s[i + 1];
        if (n === 'n') out += '\n';
        else if (n === 'r') out += '\r';
        else if (n === 't') out += '\t';
        else if (n === 'u' && /^[0-9A-Fa-f]{4}$/.test(s.slice(i + 2, i + 6))) {
          out += String.fromCharCode(parseInt(s.slice(i + 2, i + 6), 16));
          i += 6;
          continue;
        } else out += n;
        i += 2;
        continue;
      }
      out += c;
      i++;
    }
    return [out, i];
  }

  function readToken(s, i) {
    let j = i;
    while (j < s.length && s[j] !== ' ') j++;
    return [s.slice(i, j), j];
  }

  function parseLine(line) {
    const m = REF_RE.exec(line);
    if (!m) return null;
    const node = new AxNode();
    node.ref = m[2];
    node.role = m[3];
    node.label = '';
    node.depth = Math.floor(m[1].length / 2);
    node.children = [];
    const rest = m[4];
    let i = 0;
    let first = true;
    while (i < rest.length) {
      if (rest[i] === ' ') { i++; continue; }
      if (rest[i] === '"') {
        const q = readQuoted(rest, i);
        if (first) node.label = q[0];
        i = q[1];
        first = false;
        continue;
      }
      first = false;
      const t = readToken(rest, i);
      const word = t[0];
      const eq = word.indexOf('=');
      if (eq > 0) {
        const key = word.slice(0, eq);
        let value;
        if (rest[i + eq + 1] === '"') {
          const q = readQuoted(rest, i + eq + 1);
          value = q[0];
          i = q[1];
        } else {
          const raw = word.slice(eq + 1);
          value = raw !== '' && isFinite(Number(raw)) ? Number(raw) : raw;
          i = t[1];
        }
        if (key === 'value') node.value = value;
        else if (key === 'placeholder') node.placeholder = value;
        else if (key === 'other_tabs') node.otherTabs = Number(value) || 0;
        else if (key === 'hidden_rows') node.hiddenRows = Number(value) || 0;
        continue;
      }
      if (word === 'secure' || word === 'disabled' || word === 'focused' || word === 'selected' || word === 'custom') {
        node[word] = true;
      }
      i = t[1];
    }
    if (node.role === 'AXAction') node.action = node.label;
    return node;
  }

  function matchField(want, got) {
    if (want === undefined) return true;
    if (want instanceof RegExp) { want.lastIndex = 0; return typeof got === 'string' || typeof got === 'number' ? want.test(String(got)) : false; }
    if (typeof want === 'boolean') return Boolean(got) === want;
    return got === want || (typeof got === 'number' && String(got) === String(want));
  }

  function matcher(q) {
    if (typeof q === 'function') return q;
    if (typeof q === 'string' || q instanceof RegExp) q = {label: q};
    if (!q || typeof q !== 'object') throw new DesktopError('INVALID_ARGUMENT', 'a query is {role?, label?, value?, ...}, a label, a RegExp or a function');
    const keys = ['ref', 'role', 'label', 'value', 'placeholder', 'action', 'secure', 'disabled', 'focused', 'selected', 'custom'];
    for (const k of Object.keys(q)) {
      if (keys.indexOf(k) < 0 && k !== 'depth') throw new DesktopError('INVALID_ARGUMENT', 'unknown query key "' + k + '"');
    }
    return function (n) {
      for (const k of keys) if (!matchField(q[k], n[k])) return false;
      if (q.depth !== undefined && n.depth !== q.depth) return false;
      return true;
    };
  }

  // The nodes a walk visits at most. Nodes and their children are frozen, so
  // a walk visits each descendant once; this is a backstop.
  const MAX_WALK = 100000;

  function kids(n) { return n !== null && typeof n === 'object' && Array.isArray(n.children) ? n.children : []; }

  // Pre-order over the strict descendants of `n`, as DOM querySelectorAll.
  function descendants(n, f, max) {
    const out = [];
    const stack = kids(n).slice().reverse();
    let visited = 0;
    while (stack.length && out.length < max && visited++ < MAX_WALK) {
      const c = stack.pop();
      if (c === null || typeof c !== 'object') continue;
      if (f(c)) out.push(c);
      const k = kids(c);
      for (let i = k.length - 1; i >= 0; i--) stack.push(k[i]);
    }
    return out;
  }

  // Scope filter wrapper supporting `within` (strict descendant of an ancestor
  // matching `within`, walking root-ward to match `container.find(q)` semantics)
  // and `exclude` (self-or-ancestor exclusion via `closest`).
  function scopedMatcher(q) {
    if (q && typeof q === 'object' && !Array.isArray(q) && !(q instanceof RegExp) &&
        (Object.prototype.hasOwnProperty.call(q, 'within') || Object.prototype.hasOwnProperty.call(q, 'exclude'))) {
      const innerQ = Object.create(null);
      let rawWithin, rawExclude;
      for (const k of Object.keys(q)) {
        const val = q[k];
        if (k === 'within') { rawWithin = val; continue; }
        if (k === 'exclude') { rawExclude = val; continue; }
        innerQ[k] = val;
      }
      const withinF = rawWithin !== undefined && rawWithin !== null ? matcher(rawWithin) : null;
      const excludeF = rawExclude !== undefined && rawExclude !== null ? matcher(rawExclude) : null;
      const baseF = matcher(innerQ);
      return function (n) {
        if (!baseF(n)) return false;
        if (withinF && !(n.parent && n.parent.closest(withinF) !== null)) return false;
        if (excludeF && n.closest(excludeF) !== null) return false;
        return true;
      };
    }
    return matcher(q);
  }

  // One element of a snapshot: {ref, role, label, depth, children} plus the
  // fields shown (value, placeholder, otherTabs, hiddenRows, action, flags). Frozen with
  // its children once the tree is built, so a script can't point a ref at
  // another element or rewire the tree. `parent` is non-enumerable, so a node
  // serializes as before (no cycle).
  class AxNode {
    // This node or its nearest ancestor matching q, as DOM closest(); else null.
    closest(q) {
      const f = matcher(q);
      for (let n = this; n !== null && n !== undefined; n = n.parent) if (f(n)) return n;
      return null;
    }
    // The first strict descendant matching q (pre-order); else null.
    find(q) { const r = descendants(this, scopedMatcher(q), 1); return r.length ? r[0] : null; }
    // Every strict descendant matching q (pre-order, at most 2000).
    findAll(q) { return descendants(this, scopedMatcher(q), MAX_QUERY_RESULTS); }
  }

  class AxTree {
    constructor(text) {
      this.text = String(text === undefined || text === null ? '' : text);
      this.nodes = [];
      this.roots = [];
      const stack = [];
      for (const line of this.text.split('\n')) {
        const n = parseLine(line);
        if (!n) continue;
        while (stack.length && stack[stack.length - 1].depth >= n.depth) stack.pop();
        const parent = stack.length ? stack[stack.length - 1] : null;
        Object.defineProperty(n, 'parent', {value: parent, enumerable: false, writable: false, configurable: false});
        if (parent) parent.children.push(n);
        else this.roots.push(n);
        stack.push(n);
        this.nodes.push(n);
      }
      for (const n of this.nodes) {
        Object.freeze(n.children);
        Object.freeze(n);
      }
    }
    find(q) {
      const f = scopedMatcher(q);
      for (const n of this.nodes) if (f(n)) return n;
      return null;
    }
    findAll(q) {
      const f = scopedMatcher(q);
      const out = [];
      for (const n of this.nodes) {
        if (f(n)) out.push(n);
        if (out.length >= MAX_QUERY_RESULTS) break;
      }
      return out;
    }
    get(ref) { return this.find({ref: refOf(ref)}); }
  }

  function parseAxTree(text) { return new AxTree(text); }

  // A snapshot: the tree plus what ax_snapshot reported.
  class Snapshot extends AxTree {
    constructor(result) {
      const r = result && typeof result === 'object' ? result : {};
      super(r.text);
      this.epoch = r.epoch;
      this.truncated = Boolean(r.truncated);
      this.nodeCount = r.node_count;
      this.bundleId = bundleIdOf(r);
      this.window = r.window;
      this.result = r;
    }
    // Compact JSON representation so returning a Snapshot from a script (e.g.
    // `return await app.waitFor(pred)` or `return await app.snapshot()`) stays
    // well under MAX_VALUE_BYTES without repeating nested `children` subtrees
    // across `nodes`/`roots` or duplicating `result.text`. Direct in-script
    // `snap.nodes`, `snap.roots`, `snap.text`, `snap.find`, and `snap.findAll`
    // stay unchanged.
    toJSON() {
      const count = typeof this.nodeCount === 'number' && isFinite(this.nodeCount)
        ? this.nodeCount
        : (Array.isArray(this.nodes) ? this.nodes.length : 0);
      return Object.freeze(clean({
        bundleId: this.bundleId,
        window: this.window,
        epoch: this.epoch,
        nodeCount: count,
        truncated: Boolean(this.truncated),
        text: typeof this.text === 'string' ? this.text : '',
      }));
    }
  }

  // The app a reply resolved: Zone B (scriptMediator) names it appId.
  function bundleIdOf(r) {
    return [r.appId, r.bundle_id, r.resolved_bundle_id, r.bundleId].find(function (x) { return typeof x === 'string' && x; });
  }
  const SCROLL_CONTENT_ROLES = Object.freeze(['AXWebArea', 'AXTable', 'AXOutline', 'AXList', 'AXBrowser', 'AXGrid', 'AXTextArea']);
  const SCROLL_MODAL_ROLES = Object.freeze(['AXSheet', 'AXPopover', 'AXDialog']);
  const MENU_ROLES = Object.freeze(['AXMenuBar', 'AXMenuBarItem', 'AXMenu', 'AXMenuItem']);
  function isScrollContent(n) { return SCROLL_CONTENT_ROLES.indexOf(n.role) >= 0; }
  function findScrollTarget(snap) {
    let content = null, modal = null, fallback = null;
    for (const n of snap.nodes) {
      if (n.role === 'AXAction' || MENU_ROLES.indexOf(n.role) >= 0) continue;
      if (n.role === 'AXScrollArea') return n;
      if (!content && isScrollContent(n)) content = n;
      else if (!modal && SCROLL_MODAL_ROLES.indexOf(n.role) >= 0) modal = n;
      else if (!fallback) fallback = n;
    }
    return content || modal || fallback;
  }
  function anchorPathOf(node) {
    const path = [];
    for (let cur = node, d = 0; cur && typeof cur === 'object' && d++ < 128; cur = cur.parent) {  // cap guards forged cyclic .parent
      let roleIdx = -1, seen = 0;
      for (const s of cur.parent ? kids(cur.parent) : []) {
        if (s === cur) { roleIdx = seen; break; }
        if (s && s.role === cur.role) seen++;
      }
      path.push({role: cur.role, label: cur.label, roleIdx: roleIdx});
    }
    return path.reverse();
  }
  function walkAnchor(roots, path, exactAnc) {
    if (!path.length) return null;
    let hit = null;
    for (let cur of roots) {
      if (cur.role !== path[0].role || ((exactAnc || (path.length === 1 && path[0].role !== 'AXWindow')) && cur.label !== path[0].label)) continue;
      for (let d = 1; cur && d < path.length; d++) {
        const step = path[d];
        let next = null, seen = 0;
        for (const c of kids(cur)) if (c.role === step.role && seen++ === step.roleIdx) { next = c; break; }
        cur = next && (!(exactAnc || d === path.length - 1) || next.label === step.label) ? next : null;
      }
      if (cur) { if (hit) return null; hit = cur; }
    }
    return hit;
  }
  function resolveAnchor(snap, anchor, path) {
    const hit = walkAnchor(snap.roots, path, true) || walkAnchor(snap.roots, path, false);
    if (hit) return hit;
    let only = null;
    for (const n of snap.nodes) if (n.role === anchor.role && n.label === anchor.label) { if (only) return null; only = n; }
    return only;
  }

  // ---- facade

  class App {
    constructor(name, result) {
      const r = result && typeof result === 'object' ? result : {};
      this.name = name;
      this.bundleId = bundleIdOf(r) || name;
      this.result = r;
    }
    // Background file opening: answers ACTION_NOT_SUPPORTED unless the computer offers it.
    openFile(filePath) {
      const self = this;
      return call(function () {
        return rpc('openFile', {app: self.bundleId, filePath: openFilePathOf(filePath)});
      });
    }
    // Background menu-bar invocation: answers ACTION_NOT_SUPPORTED unless the computer offers it.
    menu(path) {
      const self = this;
      return call(function () {
        return rpc('axMenu', {app: self.bundleId, path: menuPathOf(path)});
      });
    }
    // Compact ergonomic helpers (pure facade over confined AppHandle calls & budgets).
    async fill(target, text, opts) {
      const ref = refOf(target);
      if (typeof text !== 'string') throw new DesktopError('INVALID_ARGUMENT', 'text must be a string');
      try {
        return await this.setValue(ref, text, opts);
      } catch (e) {
        const c = e instanceof DesktopError ? e.code : '';
        if (c !== 'VALUE_NOT_APPLIED' && c !== 'ACTION_NOT_SUPPORTED' && c !== 'NO_AX_ACTION') throw e;
      }
      await this.axKey(ref, 'cmd+a');
      if (text === '') await this.axKey(ref, 'delete');
      else await this.type(text, {ref: ref});
      if (opts && opts.confirm) await this.axKey(ref, 'return');
      return {ok: true, ref: ref};
    }
    async pressText(label, opts) {
      const want = needString(label, 'label');
      const o = opts || {};
      const wantRole = o.role === undefined || o.role === null ? '' : normPressRole(needString(o.role, 'role'));
      if (o.exact !== undefined && typeof o.exact !== 'boolean') throw new DesktopError('INVALID_ARGUMENT', 'exact must be a boolean');
      const idx = o.index === undefined || o.index === null ? undefined : needNumber(o.index, 'index');
      if (idx !== undefined && (!Number.isInteger(idx) || idx < 0)) throw new DesktopError('INVALID_ARGUMENT', 'index must be a non-negative integer');
      if (o.snapshot !== undefined && typeof o.snapshot !== 'string') throw new DesktopError('INVALID_ARGUMENT', 'snapshot must be a string');
      const winId = optNumber(o.windowId, 'windowId');
      const tree = typeof o.snapshot === 'string' ? parseAxTree(o.snapshot) : await this.snapshot(winId ? {windowId: winId} : undefined);
      const pool = tree.nodes.filter(function (n) {
        const r = normPressRole(n.role);
        return n.label !== '' && (wantRole ? r === wantRole : PRESS_ROLES.indexOf(r) >= 0);
      });
      const lw = want.toLowerCase();
      const hits = pool.filter(function (n) { return o.exact === true ? n.label === want : n.label.toLowerCase() === lw; });
      if (idx === undefined && hits.length > 1) {
        const dup = hits.slice(0, 5).map(function (n) { return n.ref + ' ' + n.role + ' ' + JSON.stringify(n.label); });
        throw new DesktopError('ELEMENT_NOT_FOUND', 'ambiguous label ' + JSON.stringify(want) + ' (' + hits.length + ' matches): ' + dup.join(', '));
      }
      const hit = idx !== undefined ? hits[idx] : hits[0];
      if (!hit) {
        const near = closestLabels(pool, want);
        throw new DesktopError('ELEMENT_NOT_FOUND', 'no interactive element labeled ' + JSON.stringify(want) + (near.length ? '; closest: ' + near.join(', ') : ''));
      }
      await this.press(hit.ref);
      return {ref: hit.ref, label: hit.label};
    }
    async waitFor(predicate, opts) {
      const o = opts !== null && opts !== undefined && (typeof opts === 'object' || typeof opts === 'function') ? opts : {};
      const rawSoft = o.soft, rawOptGone = o.gone;
      if (rawSoft !== undefined && typeof rawSoft !== 'boolean') {
        throw new DesktopError('INVALID_ARGUMENT', 'soft must be a boolean');
      }
      if (rawOptGone !== undefined && typeof rawOptGone !== 'boolean') {
        throw new DesktopError('INVALID_ARGUMENT', 'gone must be a boolean');
      }
      const soft = rawSoft === true;
      let checkFn;
      let isGone = false;
      let lastGoneTruncated = false;
      // Under `{gone: true}`, absence requires a complete snapshot (`!snap.truncated`)
      // so an element omitted past `maxNodes` or the snapshot byte cap never false-positives
      // as gone. Callers checking absence should pass `{gone: true}` (supported for both
      // selectors and predicate functions) or explicitly check `!snap.truncated`.
      if (typeof predicate === 'function') {
        isGone = rawOptGone === true;
        checkFn = isGone
          ? async function (snap) {
              if (await predicate(snap)) { lastGoneTruncated = false; return false; }
              if (snap.truncated === true) { lastGoneTruncated = true; return false; }
              lastGoneTruncated = false;
              return true;
            }
          : predicate;
      } else if (predicate && typeof predicate === 'object' && !Array.isArray(predicate) && !(predicate instanceof RegExp)) {
        const desc = Object.create(null);
        let rawPredGone;
        let hasPredGone = false;
        let keyCount = 0;
        for (const k of Object.keys(predicate)) {
          const val = predicate[k];
          if (k === 'gone') {
            rawPredGone = val;
            hasPredGone = true;
            continue;
          }
          desc[k] = val;
          if (val !== undefined && !((k === 'within' || k === 'exclude') && val === null)) keyCount++;
        }
        if (!hasPredGone && 'gone' in predicate) {
          rawPredGone = predicate.gone;
        }
        if (rawPredGone !== undefined && typeof rawPredGone !== 'boolean') {
          throw new DesktopError('INVALID_ARGUMENT', 'gone must be a boolean');
        }
        if (rawPredGone !== undefined && rawOptGone !== undefined && rawPredGone !== rawOptGone) {
          throw new DesktopError('INVALID_ARGUMENT', 'conflicting gone flags in selector and opts');
        }
        isGone = rawPredGone === true || rawOptGone === true;
        const matchNode = scopedMatcher(desc);
        if (keyCount === 0) {
          throw new DesktopError('INVALID_ARGUMENT', 'selector predicate must specify at least one query field');
        }
        // Never skip secure nodes under `{gone: true}` (e.g. waiting for a
        // secure prompt/field to disappear must keep polling while present;
        // `{gone: true}` only resolves `snap` after the secure node is absent).
        const allowSecure = isGone || desc.secure === true;
        checkFn = function (snap) {
          for (const n of snap.nodes) {
            if (!allowSecure && n.secure === true) continue;
            if (matchNode(n)) { lastGoneTruncated = false; return isGone ? false : n; }
          }
          if (!isGone) return null;
          if (snap.truncated === true) { lastGoneTruncated = true; return false; }
          lastGoneTruncated = false;
          return true;
        };
      } else {
        throw new DesktopError('INVALID_ARGUMENT', 'predicate must be a function or selector object');
      }
      // Keep the exact 200 ms default poll cadence for the first 1.0 s (5 polls),
      // then gently back off (350 ms -> 500 ms) when `intervalMs` is omitted so
      // longer waits conserve the per-script AX snapshot budget.
      const rawInterval = o.intervalMs, rawTimeout = o.timeoutMs, rawWin = o.windowId, rawMenubar = o.includeMenubar, rawMaxNodes = o.maxNodes;
      const explicitInterval = rawInterval !== undefined && rawInterval !== null;
      const interval = clampInt(explicitInterval ? needNumber(rawInterval, 'intervalMs') : 200, 50, 2000);
      const timeout = clampInt(rawTimeout === undefined || rawTimeout === null ? 3000 : needNumber(rawTimeout, 'timeoutMs'), 100, 10000);
      const winId = optNumber(rawWin, 'windowId');
      if (rawMenubar !== undefined && rawMenubar !== null && typeof rawMenubar !== 'boolean') {
        throw new DesktopError('INVALID_ARGUMENT', 'includeMenubar must be a boolean');
      }
      const mb = rawMenubar === null ? undefined : rawMenubar;
      const maxNodes = rawMaxNodes === undefined || rawMaxNodes === null ? undefined : needInt(rawMaxNodes, 'maxNodes', 1, 2000);
      const snapOpts = (winId !== undefined || mb !== undefined || maxNodes !== undefined)
        ? clean({windowId: winId, includeMenubar: mb, maxNodes: maxNodes})
        : undefined;
      const start = Date.now();
      let spent = 0;
      let pollIdx = 0;
      for (;;) {
        const snap = await this.snapshot(snapOpts);
        const got = await checkFn(snap);
        if (got) return got === true ? snap : got;
        spent = Math.max(Date.now() - start, spent);
        const rem = timeout - spent;
        if (rem <= 0) {
          if (soft) return null;
          const truncNote = isGone && lastGoneTruncated
            ? ' (snapshot remained truncated; absence could not be confirmed)'
            : '';
          throw new DesktopError('TIMEOUT', 'waitFor timed out after ' + timeout + 'ms' + truncNote);
        }
        const curInterval = explicitInterval ? interval : (pollIdx < 5 ? 200 : (pollIdx < 9 ? 350 : 500));
        pollIdx++;
        const step = rem < curInterval ? rem : curInterval;
        await desktop.wait(step);
        spent += step;
      }
    }
    async scrollUntil(predicate, opts) {
      if (typeof predicate !== 'function') throw new DesktopError('INVALID_ARGUMENT', 'predicate must be a function');
      const o = opts === undefined || opts === null ? {} : opts;
      if (typeof o !== 'object' || Array.isArray(o)) throw new DesktopError('INVALID_ARGUMENT', 'opts must be an object');
      const maxScrolls = clampOpt(o.maxScrolls, 'maxScrolls', 8, 1, 25);
      const interval = clampOpt(o.intervalMs, 'intervalMs', 150, 50, 1000);
      const timeout = clampOpt(o.timeoutMs, 'timeoutMs', 10000, 100, 15000);
      const rawDx = o.dx, rawDy = o.dy, rawWin = o.windowId, rawMenubar = o.includeMenubar, rawRef = o.ref;
      const dx = rawDx === undefined || rawDx === null ? null : needInt(rawDx, 'dx', -20, 20);
      const dy = rawDy === undefined || rawDy === null ? null : needInt(rawDy, 'dy', -20, 20);
      const sx = dx === null ? 0 : dx, sy = dy === null ? (dx === null ? 5 : 0) : dy;
      if (sx === 0 && sy === 0) throw new DesktopError('INVALID_ARGUMENT', 'dx and dy must not both be 0');
      const winId = rawWin === undefined || rawWin === null ? undefined : needInt(rawWin, 'windowId', 0, 0xffffffff);
      if (rawMenubar !== undefined && rawMenubar !== null && typeof rawMenubar !== 'boolean') throw new DesktopError('INVALID_ARGUMENT', 'includeMenubar must be a boolean');
      const snapOpts = clean({windowId: winId, includeMenubar: rawMenubar === null ? undefined : rawMenubar});
      let explicitRef = null, anchor = null, anchorPath = null;
      if (rawRef !== undefined && rawRef !== null) {
        explicitRef = refOf(rawRef);
        if (rawRef instanceof AxNode) {
          if (rawRef.role === 'AXAction') throw new DesktopError('INVALID_ARGUMENT', 'cannot scroll an AXAction pseudo-ref');
          let sc = null;
          for (let cur = rawRef, d = 0; cur && typeof cur === 'object' && d++ < 128; cur = cur.parent) {  // cap guards forged cyclic .parent
            if (cur.role === 'AXScrollArea') { anchor = cur; break; }
            if (!sc && isScrollContent(cur)) sc = cur;
          }
          anchor = anchor || sc || rawRef;
          anchorPath = anchorPathOf(anchor);
        }
      }
      for (let start = Date.now(), scrolls = 0, waited = 0; ; scrolls++) {
        const snap = await this.snapshot(snapOpts);
        const got = await predicate(snap); if (got) return got;
        if (scrolls >= maxScrolls) throw new DesktopError('ELEMENT_NOT_FOUND', 'scrollUntil did not match after ' + maxScrolls + ' scrolls');
        if (timeout - Math.max(Date.now() - start, waited) <= 0) throw new DesktopError('TIMEOUT', 'scrollUntil timed out after ' + timeout + 'ms');
        const target = anchor ? resolveAnchor(snap, anchor, anchorPath) : (explicitRef === null ? findScrollTarget(snap) : null);
        if (anchor && !target) throw new DesktopError('STALE_REF', 'scrollUntil could not re-resolve target ' + anchor.ref + ' (' + anchor.role + ') in fresh snapshot');
        if (!anchor && explicitRef === null && !target) throw new DesktopError('ELEMENT_NOT_FOUND', 'scrollUntil found no scrollable target in snapshot');
        await this.scroll(target ? target.ref : explicitRef, sx, sy);
        const elapsedAfter = Math.max(Date.now() - start, waited), remAfter = timeout - elapsedAfter;
        if (remAfter <= 0) throw new DesktopError('TIMEOUT', 'scrollUntil timed out after ' + timeout + 'ms');
        const step = remAfter < interval ? remAfter : interval;
        await desktop.wait(step);
        waited = elapsedAfter + step;
      }
    }
    axSnapshot(opts) {
      const o = opts || {};
      const self = this;
      return call(function () {
        const rawWin = o.windowId, rawMenubar = o.includeMenubar, rawMaxNodes = o.maxNodes;
        return rpc('axSnapshot', clean({
          app: self.bundleId, windowId: optNumber(rawWin, 'windowId'),
          includeMenubar: rawMenubar === undefined ? undefined : Boolean(rawMenubar),
          maxNodes: rawMaxNodes === undefined || rawMaxNodes === null ? undefined : needInt(rawMaxNodes, 'maxNodes', 1, 2000),
        }));
      }).then(function (r) { return new Snapshot(r); });
    }
    axPress(ref) { return call(function () { return rpc('axPress', {ref: refOf(ref)}); }); }
    axSetValue(ref, text, opts) {
      return call(function () {
        if (typeof text !== 'string') throw new DesktopError('INVALID_ARGUMENT', 'text must be a string');
        return rpc('axSetValue', clean({ref: refOf(ref), text: text, confirm: opts && opts.confirm ? true : undefined}));
      });
    }
    axSelect(ref) { return call(function () { return rpc('axSelect', {ref: refOf(ref)}); }); }
    axScroll(ref, dx, dy) {
      return call(function () { return rpc('axScroll', {ref: refOf(ref), dx: scrollDelta(dx, 'dx'), dy: scrollDelta(dy, 'dy')}); });
    }
    // Background keys: answers ACTION_NOT_SUPPORTED unless the computer offers them.
    axKey(ref, keys) {
      return call(function () { return rpc('axKey', {ref: refOf(ref), keys: needString(keys, 'keys')}); });
    }
    // Background Unicode typing: answers ACTION_NOT_SUPPORTED unless the computer offers it.
    type(text, opts) {
      const self = this;
      return call(function () {
        if (typeof text !== 'string') throw new DesktopError('INVALID_ARGUMENT', 'text must be a string');
        const o = opts || {};
        if (o.ref !== undefined && o.ref !== null) {
          if (o.windowId !== undefined && o.windowId !== null) {
            throw new DesktopError('INVALID_ARGUMENT', 'app.type does not accept windowId together with ref');
          }
          return rpc('axType', {ref: refOf(o.ref), text: text});
        }
        return rpc('axType', clean({
          app: self.bundleId,
          text: text,
          windowId: optNumber(o.windowId, 'windowId'),
        }));
      });
    }
    clickRef(ref) { return call(function () { return rpc('clickRef', {ref: refOf(ref)}); }); }
    windowScreenshot(opts) {
      const o = typeof opts === 'string' ? {name: opts} : opts || {};
      const self = this;
      return call(function () {
        return rpc('windowScreenshot', clean({
          app: self.bundleId, windowId: optNumber(o.windowId, 'windowId'),
          name: o.name === undefined ? undefined : capName(o.name),
        }));
      });
    }
    // Window coordinates (window_coordinates): x/y are 0..1000 over the
    // agent's latest windowScreenshot of the window (opts.windowId; default:
    // the latest one of this app). The AGY Hub converts them against that
    // screenshot's size and checks the window still has it.
    click(x, y, opts) { return this.pointerAt('click', x, y, opts); }
    doubleClick(x, y, opts) { return this.pointerAt('doubleClick', x, y, opts); }
    tripleClick(x, y, opts) { return this.pointerAt('tripleClick', x, y, opts); }
    rightClick(x, y, opts) { return this.pointerAt('rightClick', x, y, opts); }
    middleClick(x, y, opts) { return this.pointerAt('middleClick', x, y, opts); }
    move(x, y, opts) { return this.pointerAt('move', x, y, opts); }
    drag(a, b, c, d, opts) {
      const self = this;
      const argc = arguments.length;
      return call(function () {
        // Object form: app.drag({fromRef?, x?, y?, toRef?, toX?, toY?, via?, modifiers?, windowId?})
        if (argc === 1 && a && typeof a === 'object' && !Array.isArray(a) && !isRefArg(a)) {
          const hasFromRef = a.fromRef !== undefined && a.fromRef !== null;
          const hasFromXY = a.x !== undefined || a.y !== undefined;
          if (hasFromRef && hasFromXY) {
            throw new DesktopError('INVALID_ARGUMENT', 'drag: specify fromRef or x/y, not both');
          }
          if (!hasFromRef && !hasFromXY) {
            throw new DesktopError('INVALID_ARGUMENT', 'drag: specify fromRef or x and y');
          }
          const hasToRef = a.toRef !== undefined && a.toRef !== null;
          const hasToXY = a.toX !== undefined || a.toY !== undefined;
          if (hasToRef && hasToXY) {
            throw new DesktopError('INVALID_ARGUMENT', 'drag: specify toRef or toX/toY, not both');
          }
          if (!hasToRef && !hasToXY) {
            throw new DesktopError('INVALID_ARGUMENT', 'drag: specify toRef or toX and toY');
          }
          return rpc('drag', clean(Object.assign({
            fromRef: hasFromRef ? refOf(a.fromRef) : undefined,
            x: hasFromRef ? undefined : needNumber(a.x, 'x'),
            y: hasFromRef ? undefined : needNumber(a.y, 'y'),
            toRef: hasToRef ? refOf(a.toRef) : undefined,
            toX: hasToRef ? undefined : needNumber(a.toX, 'toX'),
            toY: hasToRef ? undefined : needNumber(a.toY, 'toY'),
            via: viaOf(a),
            holdMs: holdMsOf(a, 'drag'),
            modifiers: modifiersOf(a),
          }, self.windowArgs(a))));
        }
        // Ref-start forms: app.drag(fromRef, toRef, opts?) and app.drag(fromRef, toX, toY, opts?)
        if (isRefArg(a)) {
          const fromRef = refOf(a);
          if (isRefArg(b)) {
            const o = c;
            return rpc('drag', clean(Object.assign({
              fromRef: fromRef, toRef: refOf(b),
              via: viaOf(o), holdMs: holdMsOf(o, 'drag'), modifiers: modifiersOf(o),
            }, self.windowArgs(o))));
          }
          const o = d;
          return rpc('drag', clean(Object.assign({
            fromRef: fromRef, toX: needNumber(b, 'toX'), toY: needNumber(c, 'toY'),
            via: viaOf(o), holdMs: holdMsOf(o, 'drag'), modifiers: modifiersOf(o),
          }, self.windowArgs(o))));
        }
        // Coord-to-ref form: app.drag(x, y, toRef, opts?)
        if (isRefArg(c)) {
          const o = d;
          return rpc('drag', clean(Object.assign({
            x: needNumber(a, 'x'), y: needNumber(b, 'y'), toRef: refOf(c),
            via: viaOf(o), holdMs: holdMsOf(o, 'drag'), modifiers: modifiersOf(o),
          }, self.windowArgs(o))));
        }
        // Standard numeric form: app.drag(x, y, toX, toY, opts?)
        return rpc('drag', clean(Object.assign({
          x: needNumber(a, 'x'), y: needNumber(b, 'y'), toX: needNumber(c, 'toX'), toY: needNumber(d, 'toY'),
          via: viaOf(opts),
          holdMs: holdMsOf(opts, 'drag'),
          modifiers: modifiersOf(opts),
        }, self.windowArgs(opts))));
      });
    }
    scrollAt(x, y, dx, dy, opts) {
      const self = this;
      return call(function () {
        return rpc('scroll', clean(Object.assign({
          x: needNumber(x, 'x'), y: needNumber(y, 'y'),
          dx: scrollDelta(dx, 'dx'), dy: scrollDelta(dy, 'dy'),
          modifiers: modifiersOf(opts),
        }, self.windowArgs(opts))));
      });
    }
    pointerAt(method, x, y, opts) {
      const self = this;
      return call(function () {
        const fg = foregroundOptOf(opts, method);
        return rpc(method, clean(Object.assign({
          x: needNumber(x, 'x'), y: needNumber(y, 'y'),
          holdMs: holdMsOf(opts, method, true),
          foreground: fg === true ? true : (fg === false ? false : undefined),
          modifiers: modifiersOf(opts),
        }, self.windowArgs(opts))));
      });
    }
    windowArgs(opts) {
      const o = opts || {};
      return {windowId: optNumber(o.windowId, 'windowId'), app: this.bundleId, windowPoints: true};
    }
    focus() { return desktop.focusApp(this.bundleId); }
    releaseForeground() { return desktop.releaseForeground(); }
    // Short names.
    snapshot(opts) { return this.axSnapshot(opts); }
    press(ref) { return this.axPress(ref); }
    setValue(ref, text, opts) { return this.axSetValue(ref, text, opts); }
    select(ref) { return this.axSelect(ref); }
    scroll(ref, dx, dy) { return this.axScroll(ref, dx, dy); }
    screenshot(opts) { return this.windowScreenshot(opts); }
  }

  // Runs `f` so an argument error rejects the promise (never throws synchronously).
  function call(f) {
    try { return Promise.resolve(f()); } catch (e) { return Promise.reject(e); }
  }

  function pointer(method) {
    return function (x, y, opts) {
      return call(function () {
        if (opts && opts.foreground !== undefined && opts.foreground !== null) {
          throw new DesktopError('INVALID_ARGUMENT', 'foreground option is only allowed on app.move');
        }
        return rpc(method, clean({
          x: needNumber(x, 'x'), y: needNumber(y, 'y'),
          holdMs: holdMsOf(opts, method, false),
          modifiers: modifiersOf(opts),
        }));
      });
    };
  }

  const desktop = {
    bindApp: function (name) {
      return call(function () {
        const n = needString(name, 'app');
        return rpc('bindApp', {app: n}).then(function (r) { return new App(n, r); });
      });
    },
    focusApp: function (name) {
      return call(function () {
        const n = needString(name, 'app');
        return rpc('focusApp', {app: n}).then(function (r) { return new App(n, r); });
      });
    },
    screenshot: function (opts) {
      const o = typeof opts === 'string' ? {name: opts} : opts || {};
      return call(function () { return rpc('screenshot', clean({name: o.name !== undefined ? capName(o.name) : undefined})); });
    },
    click: pointer('click'),
    doubleClick: pointer('doubleClick'),
    tripleClick: pointer('tripleClick'),
    rightClick: pointer('rightClick'),
    middleClick: pointer('middleClick'),
    move: pointer('move'),
    drag: function (x, y, toX, toY, opts) {
      return call(function () {
        return rpc('drag', clean({
          x: needNumber(x, 'x'), y: needNumber(y, 'y'), toX: needNumber(toX, 'toX'), toY: needNumber(toY, 'toY'),
          via: viaOf(opts),
          holdMs: holdMsOf(opts, 'drag'),
          modifiers: modifiersOf(opts),
        }));
      });
    },
    scroll: function (x, y, dx, dy, opts) {
      return call(function () {
        return rpc('scroll', clean({
          x: needNumber(x, 'x'), y: needNumber(y, 'y'),
          dx: scrollDelta(dx, 'dx'), dy: scrollDelta(dy, 'dy'),
          modifiers: modifiersOf(opts),
        }));
      });
    },
    typeText: function (text) {
      return call(function () {
        if (typeof text !== 'string') throw new DesktopError('INVALID_ARGUMENT', 'text must be a string');
        return rpc('typeText', {text: text});
      });
    },
    keyCombo: function (keys) { return call(function () { return rpc('keyCombo', {keys: needString(keys, 'keys')}); }); },
    sleep: function (ms) { return call(function () { return rpc('sleep', {ms: needNumber(ms, 'ms')}); }); },
    releaseForeground: function () { return call(function () { return rpc('releaseForeground', {}); }); },
    // P0-1B Layer 2: the next press / set value / select / click / typing /
    // key combo asks the user first (the AGY Hub's confirmation card). The
    // summary stays in the script source: the language server shows it as
    // unverified; only the category goes to the mediator.
    requestConfirmation: function (opts) {
      return call(function () {
        const o = opts || {};
        if (o.category !== undefined && typeof o.category !== 'string') {
          throw new DesktopError('INVALID_ARGUMENT', 'category must be a string');
        }
        return rpc('requestConfirmation', clean({category: o.category}));
      });
    },
    parseAxTree: parseAxTree,
    DesktopError: DesktopError,
  };
  desktop.type = desktop.typeText;
  desktop.key = desktop.keyCombo;
  desktop.wait = desktop.sleep;
  desktop.app = desktop.bindApp;

  // ---- shared 13-verb BG intent facade (contractVersion = 2)
  // Transient two-repo cutover: legacy `desktop` (contractVersion 1 / omitted)
  // stays selectable until Hub and L1 ship `script_contract_version = 2` in one
  // atomic Insiders bundle. Removal step: delete the legacy `desktop` / `App` /
  // `Snapshot` / `AxNode` / `parseAxTree` definitions above and the
  // `contractVersion` branch in `run()`/`onLine()`, leaving `intentDesktop` as
  // the sole BG facade (plus Slice 6b's `fg` facade).
  // BEGIN GENERATED INTENT_FACADE_BUNDLE (scripts/sync_intent_facade.js)
  const createIntentFacade = (function createIntentFacade(init) {
  'use strict';
  if (!init || typeof init.callRpc !== 'function') {
    throw new TypeError('createIntentFacade requires {callRpc}');
  }
  const rawCallRpc = init.callRpc;
  const hasOwn = Object.prototype.hasOwnProperty;
  const callBind = Function.prototype.call.bind.bind(Function.prototype.call);
  const arrayPush = callBind(Array.prototype.push);
  const arrayShift = callBind(Array.prototype.shift);
  const arraySplice = callBind(Array.prototype.splice);
  const origSetProto = Object.setPrototypeOf;
  const origPromise = Promise;
  const promiseResolve = Promise.resolve.bind(Promise);
  const promiseReject = Promise.reject.bind(Promise);
  const promiseThen = callBind(Promise.prototype.then);
  const MAX_QUERY_RESULTS = 2000;
  const MAX_WALK = 100000;
  const MAX_SELECTOR_DEPTH = 16;
  const MAX_TEXT_RUNES = 2000;
  const MAX_CONFIRM_CATEGORY_CHARS = 64;
  const MAX_OPEN_FILE_BYTES = 1024;
  const MAX_MENU_ITEM_BYTES = 128;
  const MAX_HOLD_MS = 5000;
  const MAX_WAIT_MS = 5000;
  const MAX_POLL_TIMEOUT_MS = 10000;
  const DEFAULT_POLL_TIMEOUT_MS = 3000;
  const MIN_POLL_INTERVAL_MS = 50;
  const MAX_POLL_INTERVAL_MS = 5000;
  const DEFAULT_POLL_INTERVAL_MS = 200;
  const MAX_VIA_POINTS = 32;
  const MAX_SCROLL = 20;
  const MAX_UINT32 = 0xffffffff;
  const REF_ARG_RE = /^[A-Za-z0-9._:-]{1,64}$/;
  const NAME_RE = /^[A-Za-z0-9 _.:-]{1,64}$/;
  const LINE_RE = /^( *)((?:[A-Za-z0-9_-]+\.)?s\d+:e\d+) ([A-Za-z0-9_]+)([\s\S]*)$/;
  const BOUNDS_RE = /^@\((-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?),(\d+(?:\.\d+)?),(\d+(?:\.\d+)?)\)$/;
  const HEX4_RE = /^[0-9A-Fa-f]{4}$/;
  const ROLE_MAP = Object.freeze(Object.assign(Object.create(null), {"AXButton":"button","Button":"button","AXMenuButton":"menubutton","SplitButton":"splitbutton","AXDisclosureTriangle":"disclosure","AXColorWell":"colorwell","AXTextField":"textfield","AXSecureTextField":"textfield","AXSearchField":"textfield","Edit":"textfield","AXTextArea":"textarea","AXDocument":"document","AXWebArea":"document","Document":"document","AXStaticText":"text","Text":"text","AXHeading":"heading","AXCheckBox":"checkbox","CheckBox":"checkbox","AXSwitch":"switch","AXRadioButton":"radio","RadioButton":"radio","AXRadioGroup":"radiogroup","AXTab":"tab","AXTabButton":"tab","TabItem":"tab","AXTabGroup":"tablist","Tab":"tablist","AXList":"list","List":"list","AXListItem":"listitem","ListItem":"listitem","AXTable":"table","AXGrid":"table","Table":"table","DataGrid":"table","AXRow":"row","DataItem":"row","AXColumn":"column","AXCell":"cell","AXGridCell":"cell","AXOutline":"tree","Tree":"tree","AXOutlineRow":"treeitem","AXTreeItem":"treeitem","TreeItem":"treeitem","Header":"header","HeaderItem":"headeritem","AXMenu":"menu","Menu":"menu","AXMenuBar":"menubar","MenuBar":"menubar","AXMenuItem":"menuitem","AXMenuBarItem":"menuitem","MenuItem":"menuitem","AXComboBox":"combobox","AXPopUpButton":"combobox","ComboBox":"combobox","AXSlider":"slider","Slider":"slider","AXIncrementor":"spinbutton","AXStepper":"spinbutton","Spinner":"spinbutton","AXProgressIndicator":"progressbar","AXBusyIndicator":"progressbar","ProgressBar":"progressbar","AXValueIndicator":"thumb","Thumb":"thumb","AXScrollArea":"scrollarea","AXScrollBar":"scrollbar","ScrollBar":"scrollbar","Calendar":"calendar","AXLink":"link","Hyperlink":"link","AXImage":"image","Image":"image","AXCanvas":"canvas","AXGroup":"group","AXSplitGroup":"group","Group":"group","AXWindow":"window","Window":"window","AXDialog":"dialog","AXSheet":"dialog","AXPopover":"dialog","AXDrawer":"pane","AXLayoutArea":"pane","AXBrowser":"pane","Pane":"pane","AXToolbar":"toolbar","ToolBar":"toolbar","AppBar":"toolbar","AXHelpTag":"tooltip","ToolTip":"tooltip","StatusBar":"statusbar","TitleBar":"titlebar","AXSplitter":"separator","Separator":"separator","AXAction":"action","Custom":"custom"}));
  const BOOL_FLAGS = Object.freeze([
    'secure', 'disabled', 'focused', 'selected',
    'checked', 'mixed', 'expanded', 'collapsed',
    'readonly', 'offscreen', 'custom',
  ]);
  const BOOL_FLAG_SET = Object.create(null);
  for (let i = 0; i < BOOL_FLAGS.length; i++) BOOL_FLAG_SET[BOOL_FLAGS[i]] = true;
  Object.freeze(BOOL_FLAG_SET);
  const QUERY_KEYS = Object.freeze([
    'ref', 'role', 'rawRole', 'label', 'id', 'value', 'valueText',
    'min', 'max', 'placeholder', 'action',
    'secure', 'disabled', 'focused', 'selected',
    'checked', 'mixed', 'expanded', 'collapsed',
    'readonly', 'offscreen', 'custom',
  ]);
  const noop = function () {};

  let DesktopError = init.DesktopError;
  if (typeof DesktopError !== 'function') {
    class IntentDesktopError extends Error {
      constructor(code, message) {
        super(String(message === undefined ? '' : message));
        this.code = String(code);
      }
    }
    // Define on the prototype before freezing so instances never assign 'name'
    // against a frozen Error.prototype.name.
    Object.defineProperty(IntentDesktopError.prototype, 'name', {value: 'DesktopError'});
    Object.freeze(IntentDesktopError.prototype);
    Object.freeze(IntentDesktopError);
    DesktopError = IntentDesktopError;
  }

  function invalid(msg) {
    return new DesktopError('INVALID_ARGUMENT', msg);
  }

  function wrapRpcError(err) {
    if (err instanceof DesktopError) return err;
    let code = 'ACTION_FAILED';
    let msg = '';
    if (err && typeof err === 'object') {
      try {
        if (typeof err.code === 'string' && err.code) code = err.code;
      } catch (_e) {}
      try {
        if (typeof err.message === 'string') msg = err.message;
      } catch (_e) {}
    } else if (err !== undefined && err !== null) {
      msg = String(err);
    }
    return new DesktopError(code, msg || 'RPC call failed');
  }

  // ---- single-in-flight RPC queue + drain hook

  const rpcQueue = origSetProto([], null);
  const idleWaiters = origSetProto([], null);
  let rpcActive = false;

  function isIdle() {
    return !rpcActive && rpcQueue.length === 0;
  }

  function flushIdle() {
    if (!isIdle() || idleWaiters.length === 0) return;
    const waiters = arraySplice(idleWaiters, 0, idleWaiters.length);
    for (let i = 0; i < waiters.length; i++) waiters[i]();
  }

  function pumpRpc() {
    if (rpcActive || rpcQueue.length === 0) return;
    rpcActive = true;
    const item = arrayShift(rpcQueue);
    let pending;
    try {
      pending = promiseResolve(rawCallRpc(item.method, item.params));
    } catch (e) {
      pending = promiseReject(e);
    }
    promiseThen(
      pending,
      function (val) {
        rpcActive = false;
        item.resolve(val === undefined ? null : val);
        pumpRpc();
        flushIdle();
      },
      function (err) {
        rpcActive = false;
        item.reject(wrapRpcError(err));
        pumpRpc();
        flushIdle();
      }
    );
  }

  function enqueueRpc(method, params) {
    const p = new origPromise(function (resolve, reject) {
      arrayPush(rpcQueue, {method: method, params: params, resolve: resolve, reject: reject});
      pumpRpc();
    });
    // Avoid unhandledRejection crashes on unawaited calls while keeping await p rejecting.
    promiseThen(p, undefined, noop);
    return p;
  }

  function drain() {
    if (isIdle()) return promiseResolve();
    return new origPromise(function (resolve) { arrayPush(idleWaiters, resolve); });
  }

  if (typeof init.registerDrain === 'function') {
    init.registerDrain(drain, isIdle);
  }

  function asyncCall(fn) {
    try {
      return promiseResolve(fn());
    } catch (e) {
      return promiseReject(e);
    }
  }

  // ---- validation helpers

  function utf8Length(s) {
    let n = 0;
    for (let i = 0; i < s.length; i++) {
      const c = s.charCodeAt(i);
      if (c < 0x80) n += 1;
      else if (c < 0x800) n += 2;
      else if (c >= 0xd800 && c <= 0xdbff && i + 1 < s.length) {
        const lo = s.charCodeAt(i + 1);
        if (lo >= 0xdc00 && lo <= 0xdfff) { n += 4; i++; }
        else n += 3;
      } else n += 3;
    }
    return n;
  }

  function countRunes(s) {
    let n = 0;
    for (let i = 0; i < s.length; i++) {
      const c = s.charCodeAt(i);
      if (c >= 0xd800 && c <= 0xdbff && i + 1 < s.length) {
        const lo = s.charCodeAt(i + 1);
        if (lo >= 0xdc00 && lo <= 0xdfff) i++;
      }
      n++;
    }
    return n;
  }

  function assertCleanUnicode(s, what) {
    for (let i = 0; i < s.length; i++) {
      const c = s.charCodeAt(i);
      if (c < 0x20 || c === 0x7f || (c >= 0x80 && c <= 0x9f)) {
        throw invalid(what + ' must not contain NUL or control characters');
      }
      if (c >= 0xd800 && c <= 0xdbff) {
        const lo = i + 1 < s.length ? s.charCodeAt(i + 1) : 0;
        if (lo < 0xdc00 || lo > 0xdfff) {
          throw invalid(what + ' must contain valid Unicode scalars');
        }
        i++;
      } else if (c >= 0xdc00 && c <= 0xdfff) {
        throw invalid(what + ' must contain valid Unicode scalars');
      }
    }
  }

  function clean(obj) {
    const out = {};
    const keys = Object.keys(obj);
    for (let i = 0; i < keys.length; i++) {
      const k = keys[i];
      if (obj[k] !== undefined) out[k] = obj[k];
    }
    return out;
  }

  function checkOpts(opts, allowed, verb) {
    if (opts === undefined) return Object.create(null);
    if (!opts || typeof opts !== 'object' || Array.isArray(opts)) {
      throw invalid(verb + ' options must be a plain object');
    }
    const keys = Object.keys(opts);
    const out = Object.create(null);
    for (let i = 0; i < keys.length; i++) {
      const k = keys[i];
      if (allowed.indexOf(k) < 0) {
        throw invalid(verb + ': unknown option "' + k + '"');
      }
      out[k] = opts[k];
    }
    return out;
  }

  function needNonEmptyString(v, what) {
    if (typeof v !== 'string' || v.length === 0) {
      throw invalid(what + ' must be a non-empty string');
    }
    return v;
  }

  function needNumber(v, what) {
    if (typeof v !== 'number' || !Number.isFinite(v)) {
      throw invalid(what + ' must be a finite number');
    }
    return v === 0 ? 0 : v;
  }

  function needInt(v, what, lo, hi) {
    const n = needNumber(v, what);
    if (!Number.isInteger(n) || n < lo || n > hi) {
      throw invalid(what + ' must be an integer in ' + lo + '..' + hi);
    }
    return n === 0 ? 0 : n;
  }

  function optBool(v, what) {
    if (v === undefined) return undefined;
    if (typeof v !== 'boolean') throw invalid(what + ' must be a boolean');
    return v;
  }

  function optWindowId(v, allowZero) {
    if (v === undefined) return undefined;
    return needInt(v, 'windowId', allowZero ? 0 : 1, MAX_UINT32);
  }

  function optHoldMs(v) {
    if (v === undefined) return undefined;
    const h = needInt(v, 'holdMs', 0, MAX_HOLD_MS);
    return h > 0 ? h : undefined;
  }

  function parseRef(v, what) {
    if (typeof v !== 'string' || !REF_ARG_RE.test(v)) {
      throw invalid(what + ' must be a valid ref string');
    }
    return v;
  }

  function parsePoint(v, what) {
    if (!Array.isArray(v) || v.length !== 2 || !hasOwn.call(v, 0) || !hasOwn.call(v, 1)) {
      throw invalid(what + ' must be a [x, y] pair in 0..1000');
    }
    const x = needNumber(v[0], what + '[0]');
    const y = needNumber(v[1], what + '[1]');
    if (x < 0 || x > 1000 || y < 0 || y > 1000) {
      throw invalid(what + ' coordinates must be in 0..1000');
    }
    return [x, y];
  }

  function parseTarget(v, what) {
    if (typeof v === 'string') {
      return {ref: parseRef(v, what)};
    }
    if (Array.isArray(v)) {
      return {point: parsePoint(v, what)};
    }
    if (v && typeof v === 'object') {
      if (typeof v.ref === 'string') {
        const ref = parseRef(v.ref, what + '.ref');
        if (hasOwn.call(v, 'point') && v.point !== undefined) {
          return {ref: ref, point: parsePoint(v.point, what + '.point')};
        }
        return {ref: ref};
      }
    }
    throw invalid(what + ' must be a ref string, SnapshotNode, [x, y] in 0..1000, or {ref, point}');
  }

  function normMod(raw, allowDeniedKeyMods) {
    const s = raw.trim().toLowerCase();
    switch (s) {
      case 'cmd': case 'command': case 'meta': case 'super': return 'cmd';
      case 'ctrl': case 'control': return 'ctrl';
      case 'alt': case 'option': case 'opt': return 'alt';
      case 'shift': return 'shift';
      case 'fn': return 'fn';
      case 'win': case 'windows': case 'lwin': case 'rwin':
        return allowDeniedKeyMods ? 'win' : null;
      case 'globe':
        return allowDeniedKeyMods ? 'globe' : null;
      default:
        return null;
    }
  }

  function optModifiers(v) {
    if (v === undefined) return undefined;
    if (!Array.isArray(v) || v.length > 16) {
      throw invalid('modifiers must be an array of at most 16 modifier names');
    }
    const seen = Object.create(null);
    const out = [];
    for (let i = 0; i < v.length; i++) {
      if (!hasOwn.call(v, i) || typeof v[i] !== 'string') {
        throw invalid('modifiers entries must be strings');
      }
      const m = normMod(v[i], false);
      if (!m) {
        throw invalid('unknown modifier "' + v[i] + '"');
      }
      if (!seen[m]) {
        seen[m] = true;
        arrayPush(out, m);
      }
    }
    return out.length > 0 ? out : undefined;
  }

  function normalizeCombo(raw) {
    const s = needNonEmptyString(raw, 'combo').trim();
    if (!s || s.length > 64) {
      throw invalid('combo must be a non-empty string of at most 64 characters');
    }
    assertCleanUnicode(s, 'combo');
    if (s === '+') return '+';
    let modParts;
    let keyPart;
    if (s.endsWith('++')) {
      const prefix = s.slice(0, -2);
      if (!prefix) throw invalid('combo has an empty modifier before "+"');
      modParts = prefix.split('+');
      keyPart = '+';
    } else {
      const parts = s.split('+');
      keyPart = parts.pop().trim().toLowerCase();
      modParts = parts;
    }
    if (!keyPart) {
      throw invalid('combo must end with a non-empty key name');
    }
    const seen = Object.create(null);
    const mods = [];
    for (let i = 0; i < modParts.length; i++) {
      const rawMod = modParts[i].trim();
      if (!rawMod) throw invalid('combo contains an empty modifier');
      const m = normMod(rawMod, true);
      if (!m) throw invalid('unknown modifier "' + rawMod + '" in combo');
      if (!seen[m]) {
        seen[m] = true;
        arrayPush(mods, m);
      }
    }
    return mods.length > 0 ? mods.join('+') + '+' + keyPart : keyPart;
  }

  function optVia(v) {
    if (v === undefined) return undefined;
    if (!Array.isArray(v)) {
      throw invalid('via must be an array of [x, y] pairs');
    }
    if (v.length > MAX_VIA_POINTS) {
      throw invalid('via may contain at most ' + MAX_VIA_POINTS + ' points');
    }
    const out = [];
    for (let i = 0; i < v.length; i++) {
      if (!hasOwn.call(v, i)) throw invalid('via[' + i + '] must be a [x, y] pair');
      arrayPush(out, parsePoint(v[i], 'via[' + i + ']'));
    }
    return out.length > 0 ? out : undefined;
  }

  function parseOpenFilePath(v) {
    // OS-neutral check only (no leading '/' requirement) so Windows drive-letter
    // paths (e.g. C:\...) reach the mediator and get NOT_IMPLEMENTED instead of
    // failing client-side; the host/L3 enforces OS-specific path policy.
    const s = needNonEmptyString(v, 'path');
    if (s.length > MAX_OPEN_FILE_BYTES) {
      throw invalid('path must be at most ' + MAX_OPEN_FILE_BYTES + ' UTF-8 bytes');
    }
    assertCleanUnicode(s, 'path');
    if (utf8Length(s) > MAX_OPEN_FILE_BYTES) {
      throw invalid('path must be at most ' + MAX_OPEN_FILE_BYTES + ' UTF-8 bytes');
    }
    return s;
  }

  function parseMenuPath(v) {
    if (!Array.isArray(v)) {
      throw invalid('menu path must be an array of 2..8 strings');
    }
    if (v.length < 2 || v.length > 8) {
      throw invalid('menu path must contain 2..8 items');
    }
    const out = [];
    for (let i = 0; i < v.length; i++) {
      if (!hasOwn.call(v, i) || typeof v[i] !== 'string') {
        throw invalid('menu path items must be strings');
      }
      if (v[i].length > MAX_MENU_ITEM_BYTES * 4) {
        throw invalid('menu path items must be 1..' + MAX_MENU_ITEM_BYTES + ' UTF-8 bytes after trim');
      }
      assertCleanUnicode(v[i], 'menu path item');
      const item = v[i].trim();
      if (!item || utf8Length(item) > MAX_MENU_ITEM_BYTES) {
        throw invalid('menu path items must be 1..' + MAX_MENU_ITEM_BYTES + ' UTF-8 bytes after trim');
      }
      arrayPush(out, item);
    }
    return out;
  }

  // ---- parseAxTree

  function normalizeRole(rawRole) {
    const mapped = ROLE_MAP[rawRole];
    return mapped !== undefined ? mapped : rawRole.toLowerCase();
  }

  function readQuoted(s, i) {
    let out = '';
    i++;
    while (i < s.length) {
      const c = s[i];
      if (c === '"') return [out, i + 1];
      if (c === '\\' && i + 1 < s.length) {
        const n = s[i + 1];
        if (n === 'n') out += '\n';
        else if (n === 'r') out += '\r';
        else if (n === 't') out += '\t';
        else if (n === 'u' && HEX4_RE.test(s.slice(i + 2, i + 6))) {
          out += String.fromCharCode(parseInt(s.slice(i + 2, i + 6), 16));
          i += 6;
          continue;
        } else {
          out += n;
        }
        i += 2;
        continue;
      }
      out += c;
      i++;
    }
    return [out, i];
  }

  function readToken(s, i) {
    let j = i;
    while (j < s.length && s[j] !== ' ') j++;
    return [s.slice(i, j), j];
  }

  function parseLine(rawLine) {
    const line = rawLine.endsWith('\r') ? rawLine.slice(0, -1) : rawLine;
    const m = LINE_RE.exec(line);
    if (!m) return null;
    const rawRole = m[3];
    const node = new SnapshotNode();
    node.ref = m[2];
    node.role = normalizeRole(rawRole);
    node.rawRole = rawRole;
    node.label = '';
    node.depth = Math.floor(m[1].length / 2);
    node.children = [];
    const rest = m[4];
    let i = 0;
    let first = true;
    while (i < rest.length) {
      if (rest[i] === ' ') { i++; continue; }
      if (rest[i] === '"') {
        const q = readQuoted(rest, i);
        if (first) node.label = q[0];
        i = q[1];
        first = false;
        continue;
      }
      first = false;
      const t = readToken(rest, i);
      const word = t[0];
      if (word.charCodeAt(0) === 64) {
        const bm = BOUNDS_RE.exec(word);
        if (bm) {
          const bx = Number(bm[1]);
          const by = Number(bm[2]);
          const bw = Number(bm[3]);
          const bh = Number(bm[4]);
          if (Number.isFinite(bx) && Number.isFinite(by) && Number.isFinite(bw) && Number.isFinite(bh)) {
            node.bounds = Object.freeze({x: bx || 0, y: by || 0, w: bw || 0, h: bh || 0});
          }
          i = t[1];
          continue;
        }
      }
      const eq = word.indexOf('=');
      if (eq > 0) {
        const key = word.slice(0, eq);
        let rawVal;
        let quoted = false;
        if (rest[i + eq + 1] === '"') {
          const q = readQuoted(rest, i + eq + 1);
          rawVal = q[0];
          quoted = true;
          i = q[1];
        } else {
          rawVal = word.slice(eq + 1);
          i = t[1];
        }
        if (key === 'id') {
          node.id = rawVal;
        } else if (key === 'value') {
          if (quoted) {
            node.value = rawVal;
          } else {
            const num = Number(rawVal);
            node.value = rawVal !== '' && Number.isFinite(num) ? (num === 0 ? 0 : num) : rawVal;
          }
        } else if (key === 'value_text') {
          node.valueText = rawVal;
        } else if (key === 'min' || key === 'max') {
          const num = Number(rawVal);
          if (rawVal !== '' && Number.isFinite(num)) {
            node[key] = num === 0 ? 0 : num;
          }
        } else if (key === 'placeholder') {
          node.placeholder = rawVal;
        } else if (key === 'other_tabs') {
          node.otherTabs = Number(rawVal) || 0;
        } else if (key === 'hidden_rows') {
          node.hiddenRows = Number(rawVal) || 0;
        }
        continue;
      }
      if (BOOL_FLAG_SET[word] === true) {
        node[word] = true;
      }
      i = t[1];
    }
    if (rawRole === 'AXSecureTextField') node.secure = true;
    if (rawRole === 'AXAction') node.action = node.label;
    return node;
  }

  function matchField(want, got) {
    if (want === undefined) return true;
    if (want instanceof RegExp) {
      want.lastIndex = 0;
      return typeof got === 'string' || typeof got === 'number'
        ? want.test(String(got))
        : false;
    }
    if (typeof want === 'boolean') return Boolean(got) === want;
    if (got === want) return true;
    return typeof got === 'number' && typeof want === 'string' && String(got) === want;
  }

  function matcher(q) {
    if (typeof q === 'function') return q;
    if (typeof q === 'string' || q instanceof RegExp) q = {label: q};
    if (!q || typeof q !== 'object' || Array.isArray(q)) {
      throw invalid('query must be {role?, rawRole?, label?, id?, value?, ...}, a string, a RegExp, or a function');
    }
    const qKeys = Object.keys(q);
    const active = [];
    let wantDepth;
    for (let i = 0; i < qKeys.length; i++) {
      const k = qKeys[i];
      if (k === 'depth') {
        wantDepth = q[k];
      } else if (QUERY_KEYS.indexOf(k) >= 0) {
        active.push([k, q[k]]);
      } else {
        throw invalid('unknown query key "' + k + '"');
      }
    }
    return function (n) {
      for (let i = 0; i < active.length; i++) {
        if (!matchField(active[i][1], n[active[i][0]])) return false;
      }
      if (wantDepth !== undefined && n.depth !== wantDepth) return false;
      return true;
    };
  }

  function scopedMatcher(q, depth) {
    const d = depth === undefined ? 0 : depth;
    if (d > MAX_SELECTOR_DEPTH) {
      throw invalid('selector nesting exceeds maximum depth ' + MAX_SELECTOR_DEPTH);
    }
    if (
      q &&
      typeof q === 'object' &&
      !Array.isArray(q) &&
      !(q instanceof RegExp) &&
      (hasOwn.call(q, 'within') || hasOwn.call(q, 'exclude'))
    ) {
      const inner = Object.create(null);
      let rawWithin;
      let rawExclude;
      const qKeys = Object.keys(q);
      for (let i = 0; i < qKeys.length; i++) {
        const k = qKeys[i];
        const val = q[k];
        if (k === 'within') { rawWithin = val; continue; }
        if (k === 'exclude') { rawExclude = val; continue; }
        inner[k] = val;
      }
      const withinF = rawWithin !== undefined && rawWithin !== null ? scopedMatcher(rawWithin, d + 1) : null;
      const excludeF = rawExclude !== undefined && rawExclude !== null ? scopedMatcher(rawExclude, d + 1) : null;
      const baseF = matcher(inner);
      return function (n) {
        if (!baseF(n)) return false;
        if (withinF && !(n.parent && n.parent.closest(withinF) !== null)) return false;
        if (excludeF && n.closest(excludeF) !== null) return false;
        return true;
      };
    }
    return matcher(q);
  }

  function descendants(n, f, max) {
    const out = [];
    const rootKids = n && Array.isArray(n.children) ? n.children : [];
    const stack = rootKids.slice().reverse();
    let visited = 0;
    while (stack.length > 0 && out.length < max && visited++ < MAX_WALK) {
      const c = stack.pop();
      if (!c || typeof c !== 'object') continue;
      if (f(c)) out.push(c);
      const k = Array.isArray(c.children) ? c.children : [];
      for (let i = k.length - 1; i >= 0; i--) stack.push(k[i]);
    }
    return out;
  }

  class SnapshotNode {
    closest(q) {
      const f = matcher(q);
      for (let n = this; n !== null && n !== undefined; n = n.parent) {
        if (f(n)) return n;
      }
      return null;
    }
    find(q) {
      const r = descendants(this, scopedMatcher(q), 1);
      return r.length > 0 ? r[0] : null;
    }
    findAll(q) {
      return descendants(this, scopedMatcher(q), MAX_QUERY_RESULTS);
    }
  }
  Object.freeze(SnapshotNode.prototype);
  Object.freeze(SnapshotNode);

  class Snapshot {
    constructor(result) {
      const r = result && typeof result === 'object' ? result : {};
      const text = String(r.text === undefined || r.text === null ? '' : r.text);
      const nodes = [];
      const roots = [];
      const stack = [];
      const lines = text.split('\n');
      for (let i = 0; i < lines.length; i++) {
        const n = parseLine(lines[i]);
        if (!n) continue;
        while (stack.length > 0 && stack[stack.length - 1].depth >= n.depth) {
          stack.pop();
        }
        const parent = stack.length > 0 ? stack[stack.length - 1] : null;
        Object.defineProperty(n, 'parent', {
          value: parent,
          enumerable: false,
          writable: false,
          configurable: false,
        });
        if (parent) parent.children.push(n);
        else roots.push(n);
        stack.push(n);
        nodes.push(n);
      }
      for (let i = 0; i < nodes.length; i++) {
        Object.freeze(nodes[i].children);
        Object.freeze(nodes[i]);
      }
      this.text = text;
      this.windowId =
        typeof r.windowId === 'number' && Number.isInteger(r.windowId) && r.windowId >= 0
          ? r.windowId
          : 0;
      this.truncated = Boolean(r.truncated);
      if (r.screenshot && typeof r.screenshot === 'object') {
        const sc = r.screenshot;
        this.screenshot = Object.freeze(clean({
          name: typeof sc.name === 'string' ? sc.name : '',
          index: typeof sc.index === 'number' ? sc.index : 0,
          widthPx: typeof sc.widthPx === 'number' ? sc.widthPx : 0,
          heightPx: typeof sc.heightPx === 'number' ? sc.heightPx : 0,
          windowId: typeof sc.windowId === 'number' ? sc.windowId : undefined,
          widthPoints: typeof sc.widthPoints === 'number' ? sc.widthPoints : undefined,
          heightPoints: typeof sc.heightPoints === 'number' ? sc.heightPoints : undefined,
          scaleFactor: typeof sc.scaleFactor === 'number' ? sc.scaleFactor : undefined,
        }));
      }
      this.nodes = Object.freeze(nodes);
      this.roots = Object.freeze(roots);
      Object.freeze(this);
    }
    find(q) {
      const f = scopedMatcher(q);
      for (let i = 0; i < this.nodes.length; i++) {
        if (f(this.nodes[i])) return this.nodes[i];
      }
      return null;
    }
    findAll(q) {
      const f = scopedMatcher(q);
      const out = [];
      for (let i = 0; i < this.nodes.length; i++) {
        if (f(this.nodes[i])) out.push(this.nodes[i]);
        if (out.length >= MAX_QUERY_RESULTS) break;
      }
      return out;
    }
    get(ref) {
      const r = ref && typeof ref === 'object' && typeof ref.ref === 'string' ? ref.ref : ref;
      const want = parseRef(r, 'ref');
      for (let i = 0; i < this.nodes.length; i++) {
        if (this.nodes[i].ref === want) return this.nodes[i];
      }
      return null;
    }
    toJSON() {
      return Object.freeze(clean({
        windowId: this.windowId,
        truncated: this.truncated,
        nodeCount: this.nodes.length,
        text: this.text,
        screenshot: this.screenshot,
      }));
    }
  }
  Object.freeze(Snapshot.prototype);
  Object.freeze(Snapshot);

  function parseAxTree(text) {
    return new Snapshot({text: text, windowId: 0, truncated: false});
  }

  // ---- App handle (exact 10 verbs, no aliases)

  const OBSERVE_OPTS = ['visual', 'menu', 'windowId', 'name'];
  const CLICK_OPTS = ['button', 'count', 'holdMs', 'modifiers', 'windowId'];
  const FOCUS_OPTS = ['windowId'];
  const TYPE_OPTS = ['replace', 'submit', 'windowId'];
  const KEY_OPTS = ['target', 'windowId'];
  const SCROLL_OPTS = ['modifiers', 'windowId'];
  const DRAG_OPTS = ['via', 'holdMs', 'modifiers', 'windowId'];
  const HOVER_OPTS = ['holdMs', 'modifiers', 'windowId'];
  const WAIT_OPTS = ['timeoutMs', 'intervalMs'];

  class App {
    constructor(id) {
      Object.defineProperty(this, 'id', {
        value: id,
        enumerable: true,
        writable: false,
        configurable: false,
      });
      Object.freeze(this);
    }
    openFile(path) {
      const id = this.id;
      return asyncCall(function () {
        return enqueueRpc('openFile', {app: id, path: parseOpenFilePath(path)});
      });
    }
    observe(opts) {
      const id = this.id;
      return asyncCall(function () {
        const o = checkOpts(opts, OBSERVE_OPTS, 'app.observe');
        const visual = optBool(o.visual, 'visual');
        const menu = optBool(o.menu, 'menu');
        const windowId = optWindowId(o.windowId, true);
        let name;
        if (o.name !== undefined) {
          if (visual !== true) throw invalid('app.observe: name requires visual: true');
          if (typeof o.name !== 'string' || !NAME_RE.test(o.name)) {
            throw invalid('app.observe: name must match [A-Za-z0-9 _.:-]{1,64}');
          }
          name = o.name;
        }
        return enqueueRpc('observe', clean({
          app: id,
          visual: visual === true ? true : undefined,
          menu: menu === true ? true : undefined,
          windowId: windowId,
          name: name,
        })).then(function (res) {
          return new Snapshot(res);
        });
      });
    }
    click(target, opts) {
      const id = this.id;
      return asyncCall(function () {
        const t = parseTarget(target, 'target');
        const o = checkOpts(opts, CLICK_OPTS, 'app.click');
        const button = o.button === undefined ? 'left' : o.button;
        if (button !== 'left' && button !== 'right' && button !== 'middle') {
          throw invalid('app.click: button must be "left", "right", or "middle"');
        }
        const count = o.count === undefined ? 1 : needInt(o.count, 'count', 1, 3);
        if (count > 1 && button !== 'left') {
          throw invalid('app.click: count > 1 is only supported for button "left"');
        }
        const holdMs = optHoldMs(o.holdMs);
        if (holdMs !== undefined && (button !== 'left' || count !== 1)) {
          throw invalid('app.click: holdMs is only supported for single left click');
        }
        return enqueueRpc('click', clean({
          app: id,
          target: t,
          button: button !== 'left' ? button : undefined,
          count: count !== 1 ? count : undefined,
          holdMs: holdMs,
          modifiers: optModifiers(o.modifiers),
          windowId: optWindowId(o.windowId, false),
        }));
      });
    }
    focus(target, opts) {
      const id = this.id;
      return asyncCall(function () {
        const t = target === undefined || target === null ? undefined : parseTarget(target, 'target');
        const o = checkOpts(opts, FOCUS_OPTS, 'app.focus');
        return enqueueRpc('focus', clean({
          app: id,
          target: t,
          windowId: optWindowId(o.windowId, false),
        }));
      });
    }
    type(target, text, opts) {
      const id = this.id;
      return asyncCall(function () {
        const t = target === null ? null : parseTarget(target, 'target');
        if (typeof text !== 'string') throw invalid('text must be a string');
        if (
          text.length > MAX_TEXT_RUNES * 2 ||
          (text.length > MAX_TEXT_RUNES && countRunes(text) > MAX_TEXT_RUNES)
        ) {
          throw invalid('app.type: text has more than ' + MAX_TEXT_RUNES + ' characters');
        }
        const o = checkOpts(opts, TYPE_OPTS, 'app.type');
        const replace = optBool(o.replace, 'replace');
        const submit = optBool(o.submit, 'submit');
        if (text.length === 0 && replace !== true && submit !== true) {
          throw invalid('app.type: text may be empty only when replace or submit is true');
        }
        return enqueueRpc('type', clean({
          app: id,
          target: t,
          text: text,
          replace: replace === true ? true : undefined,
          submit: submit === true ? true : undefined,
          windowId: optWindowId(o.windowId, false),
        }));
      });
    }
    key(combo, opts) {
      const id = this.id;
      return asyncCall(function () {
        const norm = normalizeCombo(combo);
        const o = checkOpts(opts, KEY_OPTS, 'app.key');
        const t = o.target === undefined || o.target === null ? undefined : parseTarget(o.target, 'target');
        return enqueueRpc('key', clean({
          app: id,
          combo: norm,
          target: t,
          windowId: optWindowId(o.windowId, false),
        }));
      });
    }
    scroll(target, dx, dy, opts) {
      const id = this.id;
      return asyncCall(function () {
        const t = parseTarget(target, 'target');
        const sdx = needInt(dx, 'dx', -MAX_SCROLL, MAX_SCROLL);
        const sdy = needInt(dy, 'dy', -MAX_SCROLL, MAX_SCROLL);
        const o = checkOpts(opts, SCROLL_OPTS, 'app.scroll');
        return enqueueRpc('scroll', clean({
          app: id,
          target: t,
          dx: sdx,
          dy: sdy,
          modifiers: optModifiers(o.modifiers),
          windowId: optWindowId(o.windowId, false),
        }));
      });
    }
    drag(from, to, opts) {
      const id = this.id;
      return asyncCall(function () {
        const f = parseTarget(from, 'from');
        const t = parseTarget(to, 'to');
        const o = checkOpts(opts, DRAG_OPTS, 'app.drag');
        return enqueueRpc('drag', clean({
          app: id,
          from: f,
          to: t,
          via: optVia(o.via),
          holdMs: optHoldMs(o.holdMs),
          modifiers: optModifiers(o.modifiers),
          windowId: optWindowId(o.windowId, false),
        }));
      });
    }
    hover(target, opts) {
      const id = this.id;
      return asyncCall(function () {
        const t = parseTarget(target, 'target');
        const o = checkOpts(opts, HOVER_OPTS, 'app.hover');
        return enqueueRpc('hover', clean({
          app: id,
          target: t,
          holdMs: optHoldMs(o.holdMs),
          modifiers: optModifiers(o.modifiers),
          windowId: optWindowId(o.windowId, false),
        }));
      });
    }
    menu(path) {
      const id = this.id;
      return asyncCall(function () {
        return enqueueRpc('menu', {app: id, path: parseMenuPath(path)});
      });
    }
  }
  Object.freeze(App.prototype);
  Object.freeze(App);

  // ---- desktop root (exact 3 verbs + DesktopError, no aliases)

  async function pollWait(fn, timeoutMs, intervalMs) {
    const start = Date.now();
    let slept = 0;
    for (;;) {
      const val = await fn();
      if (val) return val;
      const elapsed = Math.max(Date.now() - start, slept);
      if (elapsed >= timeoutMs) {
        throw new DesktopError('TIMEOUT', 'wait condition timed out after ' + timeoutMs + ' ms');
      }
      const step = Math.min(intervalMs, timeoutMs - elapsed);
      await enqueueRpc('wait', {ms: step});
      slept += step;
    }
  }

  const desktop = Object.freeze({
    open: function (app) {
      return asyncCall(function () {
        const name = needNonEmptyString(app, 'app');
        if (name.length > 255) throw invalid('app must be at most 255 characters');
        assertCleanUnicode(name, 'app');
        return enqueueRpc('open', {app: name}).then(function (res) {
          const resolved =
            res && typeof res === 'object' && typeof res.appId === 'string' && res.appId
              ? res.appId
              : name;
          return new App(resolved);
        });
      });
    },
    wait: function (msOrFn, opts) {
      return asyncCall(function () {
        if (typeof msOrFn === 'number') {
          if (opts !== undefined) {
            throw invalid('desktop.wait(ms) does not accept options');
          }
          return enqueueRpc('wait', {ms: needInt(msOrFn, 'ms', 0, MAX_WAIT_MS)});
        }
        if (typeof msOrFn === 'function') {
          const o = checkOpts(opts, WAIT_OPTS, 'desktop.wait');
          const timeoutMs = o.timeoutMs === undefined
            ? DEFAULT_POLL_TIMEOUT_MS
            : needInt(o.timeoutMs, 'timeoutMs', 0, MAX_POLL_TIMEOUT_MS);
          const intervalMs = o.intervalMs === undefined
            ? DEFAULT_POLL_INTERVAL_MS
            : needInt(o.intervalMs, 'intervalMs', MIN_POLL_INTERVAL_MS, MAX_POLL_INTERVAL_MS);
          return pollWait(msOrFn, timeoutMs, intervalMs);
        }
        throw invalid('desktop.wait expects a duration in ms (0..5000) or a predicate function');
      });
    },
    confirm: function (category, summary) {
      return asyncCall(function () {
        const cat = needNonEmptyString(category, 'category');
        if (cat.length > MAX_CONFIRM_CATEGORY_CHARS) {
          throw invalid('category must be at most ' + MAX_CONFIRM_CATEGORY_CHARS + ' characters');
        }
        assertCleanUnicode(cat, 'category');
        if (summary !== undefined && typeof summary !== 'string') {
          throw invalid('summary must be a string');
        }
        // P0-1B: the untrusted summary stays in the script source for L1; only
        // the category travels to the mediator.
        return enqueueRpc('confirm', {category: cat});
      });
    },
    DesktopError: DesktopError,
  });

  if (typeof init.onHelpers === 'function') {
    init.onHelpers(Object.freeze({
      parseAxTree: parseAxTree,
      App: App,
      Snapshot: Snapshot,
      SnapshotNode: SnapshotNode,
    }));
  }

  return desktop;
});
  // END GENERATED INTENT_FACADE_BUNDLE

  let intentHelpers = null;
  const intentDesktop = createIntentFacade({
    callRpc: rpc,
    DesktopError: DesktopError,
    registerDrain: function (_drain, isIdle) {
      if (typeof isIdle === 'function') intentIsIdle = isIdle;
    },
    onHelpers: function (h) { intentHelpers = h; },
  });

  // ---- run

  function run(source, contractVersion, mode) {
    if (typeof source !== 'string') return violation('run.source must be a string');
    if (mode !== undefined && mode !== 'bg' && mode !== 'fg') {
      return violation('run.mode must be "bg" or "fg"');
    }
    let facade;
    if (contractVersion === undefined || contractVersion === 1) {
      if (mode === 'fg') {
        return finishError(new DesktopError('ACTION_NOT_SUPPORTED', 'foreground script mode is not registered yet'));
      }
      facade = desktop;
    } else if (contractVersion === 2) {
      if (mode === 'fg') {
        return finishError(new DesktopError('ACTION_NOT_SUPPORTED', 'foreground script mode is not registered yet'));
      }
      facade = intentDesktop;
    } else {
      return violation('unsupported run.contractVersion');
    }
    let fn;
    try {
      // Strict, on the script's first line (stack line numbers stay its own).
      fn = new AsyncFunction('desktop', '"use strict";' + source);
    } catch (e) {
      return finishError(e);
    }
    let p;
    try {
      p = fn(facade);
    } catch (e) {
      return finishError(e);
    }
    p.then(finishValue, finishError);
  }

  function onLine(line) {
    if (finished) return;
    let m;
    try { m = parse(line); } catch (_) { return violation('a line from the host is not JSON'); }
    if (!m || typeof m !== 'object') return violation('a line from the host is not an object');
    if (m.type === 'run') {
      if (started) return violation('a second run message');
      started = true;
      return run(m.source, m.contractVersion, m.mode);
    }
    if (m.type === 'reply') {
      if (!started) return violation('a reply before run');
      if (inFlight === null || m.id !== inFlight.id) return violation('a reply for an unknown id');
      const p = inFlight;
      inFlight = null;
      if (m.error !== undefined && m.error !== null) {
        const e = m.error && typeof m.error === 'object' ? m.error : {};
        p.reject(new DesktopError(e.code === undefined ? 'ACTION_FAILED' : e.code, e.message === undefined ? '' : e.message));
      } else {
        p.resolve(m.result === undefined ? null : m.result);
      }
      pump();
      return;
    }
    return violation('an unknown message type');
  }

  // After each host line, once the microtasks have drained: with no call in
  // flight or queued, the script either settled ("done" goes out now) or
  // waits for something that never happens.
  function checkStalled() {
    if (!started || finished || !idle()) return;
    if (result === null) {
      finishError(new Error('the script is waiting for something that never happens (an await with no desktop call pending)'));
    }
    flush();
  }

  // ---- warm up and freeze (before any untrusted byte)

  const g = typeof globalThis === 'object' ? globalThis : this;
  // console.* does nothing: script text and values never reach a log (SM-7).
  const noop = function () {};
  const quiet = {log: noop, info: noop, warn: noop, error: noop, debug: noop, trace: noop};
  try {
    Object.defineProperty(g, 'console', {value: quiet, writable: false, configurable: false});
  } catch (_) {
    try { for (const k of Object.keys(quiet)) g.console[k] = noop; } catch (_) {}
  }
  new Intl.Collator().compare('a', 'b');
  /\p{L}/u.test('a');
  new Date().toISOString();
  new Date().toString();
  'a'.localeCompare('b');
  (1234.5).toLocaleString();
  new Intl.DateTimeFormat().format(0);

  function deepFreeze(root) {
    const seen = new Set();
    const todo = [root];
    while (todo.length) {
      const o = todo.pop();
      if (o === null || (typeof o !== 'object' && typeof o !== 'function') || seen.has(o)) continue;
      seen.add(o);
      try { Object.freeze(o); } catch (_) {}
      let keys = [];
      try { keys = Reflect.ownKeys(o); } catch (_) {}
      for (const k of keys) {
        let d;
        try { d = Object.getOwnPropertyDescriptor(o, k); } catch (_) { continue; }
        if (!d) continue;
        if ('value' in d) todo.push(d.value);
        else { todo.push(d.get); todo.push(d.set); }
      }
      try { todo.push(Object.getPrototypeOf(o)); } catch (_) {}
    }
  }
  // No WebAssembly: a script has no use for compiling modules, and JSC on
  // macOS 15 has no option to turn it off (the JIT tiers are off already).
  try { delete g.WebAssembly; } catch (_) {}
  if (typeof g.WebAssembly !== 'undefined') {
    try { Object.defineProperty(g, 'WebAssembly', {value: undefined, writable: false, configurable: false}); } catch (_) {}
  }
  deepFreeze(desktop);
  deepFreeze(intentDesktop);
  if (intentHelpers) {
    deepFreeze(intentHelpers.App);
    deepFreeze(intentHelpers.Snapshot);
    deepFreeze(intentHelpers.SnapshotNode);
  }
  deepFreeze(App);
  deepFreeze(Snapshot);
  deepFreeze(AxNode);
  deepFreeze(g);

  return Object.freeze({onLine: onLine, checkStalled: checkStalled, violation: violation});
})