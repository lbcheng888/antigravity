/**
 * @fileoverview Computer use in the macOS menu bar (P0-2): while any agent is
 * using the computer, the Hub's status item shows how many (or `⚠ N` for
 * agents waiting on the user) and its menu gets a computer-use section:
 * `Stop all desktop agents` first, then the agents (attention first; flat rows for
 * up to three, a submenu each for four or more) with Review in Hub and Stop.
 *
 * Attention (an agent waiting on a permission or confirmation card) comes
 * from the Hub UI as a whole snapshot per renderer (preload
 * `syncAgentAttention`) and from main; it is merged, an agent not in the
 * actuator state yet (the card comes before its first request) gets a
 * pending "Agent" row. A renderer's attention stays until its next snapshot
 * (or null on reload or close), whatever the lease does; main's goes with
 * the lease or the agent's row; a stopped agent's goes from every source.
 *
 * Invariants (security review P0-2, items 11 to 15):
 * - Nothing here approves anything: `Review in Hub` only brings the Hub
 *   forward. An agent waiting on a confirmation gets `Deny & Stop` (a Stop).
 * - `Stop all desktop agents` is a fixed top-level item with a fixed label; agent
 *   and app names are sanitized, capped and only ever shown inside a fixed
 *   row format, so a label can't pose as it.
 * - Every action is keyed by actor id and idempotent: a repeated click while
 *   the same action is in flight does nothing.
 * - The menu is rebuilt only when (actor id, app, status) of some agent or
 *   the count changes, never on activity ticks.
 * - When the last agent ends, the count and section stay for
 *   {@link TRAY_HIDE_HYSTERESIS_MS} before they go, so a gap between
 *   batches doesn't flicker.
 *
 * Pure apart from the injected deps (no Electron here).
 */

export type TrayAttentionKind = 'needs_confirmation' | 'needs_permission';
export type TrayAgentStatus = TrayAttentionKind | 'in_control' | 'working';

export interface TrayActor {
  id: string;
  label?: string;
}

export interface TrayAgentState {
  actor: TrayActor;
  rootConversationId: string;
  appName?: string;
  stopped?: boolean;
  paused?: boolean;
}

export interface TrayHostState {
  agentActive: boolean;
  paused?: boolean;
  agents: TrayAgentState[];
}

export interface TrayRow {
  actorId: string;
  rootConversationId: string;
  label: string;
  appName: string;
  status: TrayAgentStatus;
}

export interface TrayActions {
  review: (row: TrayRow) => void;
  stop: (actorId: string) => void;
  stopAll: () => void;
}

export interface TrayMenuItem {
  id?: string;
  type?: 'separator';
  label?: string;
  enabled?: boolean;
  click?: () => void;
  submenu?: TrayMenuItem[];
}

export interface DesktopTrayControllerDeps {
  setTitle: (title: string) => void;
  setSection: (items: TrayMenuItem[] | null) => void;
  review: (rootConversationId: string) => void;
  stopAgent: (actorId: string) => unknown;
  stopAll: () => unknown;
  notifyAttention?: (row: TrayRow) => void;
  mainOwnsConfirmations?: boolean;
  now?: () => number;
  setTimeout?: typeof setTimeout;
  clearTimeout?: typeof clearTimeout;
  log?: (message: string) => void;
}

/** How long the count and section stay after the last agent ended. */
export const TRAY_HIDE_HYSTERESIS_MS = 15000;
/** Agents shown as flat rows; more get a submenu each. */
export const TRAY_FLAT_ROWS_MAX = 3;
/** Longest agent or app name shown, in characters. */
export const TRAY_LABEL_MAX = 40;

const STATUS_ORDER: Record<TrayAgentStatus, number> = {
  needs_confirmation: 0,
  needs_permission: 1,
  in_control: 2,
  working: 3,
};

const STATUS_TEXT: Record<TrayAgentStatus, string> = {
  needs_confirmation: 'Needs confirmation',
  needs_permission: 'Needs permission',
  in_control: "You're in control",
  working: 'Working',
};

/** The attention source of the main process itself. */
const MAIN_SOURCE = 'main';
/** At most this many menu-stopped actors are remembered. */
const TRAY_DISMISSED_MAX = 64;

/** The id of the fixed top-level Stop all item. */
export const TRAY_STOP_ALL_ID = 'computer-stop-all';

/**
 * Pure: a name as one menu line: control and format characters (line
 * breaks, bidi overrides, zero-width) dropped, spaces collapsed, at most
 * {@link TRAY_LABEL_MAX} characters. Empty stays empty.
 */
export function sanitizeTrayLabel(s: unknown): string {
  if (typeof s !== 'string') {
    return '';
  }
  // Cc (controls) and Cf (format: bidi overrides, zero-width joiners, ...).
  const cleaned = s
    .replace(/[\p{Cc}\p{Cf}\u2028\u2029]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const chars = Array.from(cleaned);
  return chars.length > TRAY_LABEL_MAX
    ? chars.slice(0, TRAY_LABEL_MAX - 1).join('') + '…'
    : cleaned;
}

/**
 * Pure: the agents the menu lists (not stopped), with their status, most
 * urgent first (then oldest first, the state's order), plus a pending row
 * ("Agent") for each actor waiting on the user that has no state row yet.
 */
export function trayRows(
  state: TrayHostState | undefined,
  attention: ReadonlyMap<string, TrayAttentionKind>,
): TrayRow[] {
  const agents = state?.agents ?? [];
  const rows: Array<TrayRow & { i: number }> = [];
  agents.forEach((a, i) => {
    if (a.stopped) {
      return;
    }
    const att = attention.get(a.actor.id);
    const status: TrayAgentStatus = att
      ? att
      : a.paused
        ? 'in_control'
        : 'working';
    rows.push({
      i,
      actorId: a.actor.id,
      rootConversationId: a.rootConversationId,
      label: sanitizeTrayLabel(a.actor.label) || 'Agent',
      appName: sanitizeTrayLabel(a.appName),
      status,
    });
  });
  // An agent waiting on the user before its first request (e.g. the
  // permission card) has no state row yet: it is listed as pending.
  const known = new Set(agents.map((a) => a.actor.id));
  let i = agents.length;
  for (const [actorId, att] of attention) {
    if (!known.has(actorId)) {
      rows.push({
        i: i++,
        actorId,
        rootConversationId: '',
        label: 'Agent',
        appName: '',
        status: att,
      });
    }
  }
  rows.sort(
    (x, y) => STATUS_ORDER[x.status] - STATUS_ORDER[y.status] || x.i - y.i,
  );
  return rows.map(({ i: _i, ...r }) => r);
}

/** Pure: the title: `⚠ N` while N agents wait on the user, else the count. */
export function trayTitle(rows: readonly TrayRow[]): string {
  if (rows.length === 0) {
    return '';
  }
  const waiting = rows.filter(
    (r) =>
      r.status === 'needs_confirmation' || r.status === 'needs_permission',
  ).length;
  return waiting > 0 ? `⚠ ${waiting}` : String(rows.length);
}

/** Pure: what the menu depends on; equal keys need no rebuild. */
export function trayMenuKey(rows: readonly TrayRow[]): string {
  return JSON.stringify([
    rows.length,
    rows.map((r) => [r.actorId, r.appName, r.status, r.label]),
  ]);
}

function rowHeader(r: TrayRow): string {
  const app = r.appName ? ` — ${r.appName}` : '';
  return `${r.label}${app} · ${STATUS_TEXT[r.status]}`;
}

function rowItems(r: TrayRow, a: TrayActions): TrayMenuItem[] {
  const items: TrayMenuItem[] = [];
  items.push({ label: 'Review in Hub', click: () => a.review(r) });
  items.push({
    // Escape '&' as '&&' for Electron Menu.buildFromTemplate accelerator mnemonic.
    label: r.status === 'needs_confirmation' ? 'Deny && Stop' : 'Stop',
    click: () => a.stop(r.actorId),
  });
  return items;
}

/**
 * Pure: the computer-use section of the menu. Never an Approve item.
 */
export function trayMenuTemplate(
  rows: readonly TrayRow[],
  a: TrayActions,
): TrayMenuItem[] {
  const out: TrayMenuItem[] = [
    {
      id: TRAY_STOP_ALL_ID,
      label: 'Stop all desktop agents',
      click: () => a.stopAll(),
    },
  ];
  if (rows.length <= TRAY_FLAT_ROWS_MAX) {
    for (const r of rows) {
      out.push({ type: 'separator' });
      out.push({ label: rowHeader(r), enabled: false });
      out.push(...rowItems(r, a));
    }
  } else {
    out.push({ type: 'separator' });
    for (const r of rows) {
      out.push({ label: rowHeader(r), submenu: rowItems(r, a) });
    }
  }
  return out;
}

/** Drives the status item from the actuator state (see the fileoverview). */
export class DesktopTrayController {
  private state: TrayHostState | undefined;
  /** Attention per source (a renderer's snapshot, or main), merged. */
  private sources = new Map<string, Map<string, TrayAttentionKind>>();
  /** Actors stopped from the menu: their attention is ignored this lease. */
  private dismissed = new Set<string>();
  private menuKey = '';
  private title = '';
  private shown = false;
  private hideTimer: ReturnType<typeof setTimeout> | undefined;
  /** When the hysteresis ends (a timer can be late: App Nap, a locked screen). */
  private hideAt = 0;
  private inflight = new Set<string>();
  private disposed = false;
  private readonly actions: TrayActions;

  constructor(private readonly deps: DesktopTrayControllerDeps) {
    this.actions = {
      review: (r) => deps.review(r.rootConversationId),
      stop: (id) =>
        this.once(`stop:${id}`, () => {
          this.dismiss(id);
          return deps.stopAgent(id);
        }),
      stopAll: () =>
        this.once('stopAll', () => {
          for (const r of trayRows(this.state, this.attention())) {
            this.dismiss(r.actorId);
          }
          return deps.stopAll();
        }),
    };
  }

  /** The actuator's latest state (L2 onState). */
  update(state: TrayHostState): void {
    const prev = this.state;
    this.state = state;
    const before = this.attention();
    // A renderer's snapshot is level-triggered and re-sent only when its
    // cards change (null on reload or close), so its entries stay until it
    // says otherwise: a card can wait on the user past any lease (e.g. the
    // consent for the agent's next app, while another run's lease ends).
    // Always prune explicitly stopped actors from every source (even on the
    // transition to !agentActive), drop main's lease-scoped attention when
    // the lease ends, and keep menu dismissals until no source or active row
    // still references that actor.
    const now = new Map(state.agents.map((a) => [a.actor.id, a]));
    if (prev?.agentActive && !state.agentActive) {
      this.sources.delete(MAIN_SOURCE);
    }
    for (const [source, m] of this.sources) {
      for (const id of [...m.keys()]) {
        const stopped = now.get(id)?.stopped === true;
        const rowGone =
          !now.has(id) && !!prev?.agents.some((a) => a.actor.id === id);
        // A stopped agent waits on nothing (its cards are being
        // cancelled); a row that went drops only main's attention.
        if (stopped || (rowGone && source === MAIN_SOURCE)) {
          m.delete(id);
        }
      }
      if (m.size === 0) {
        this.sources.delete(source);
      }
    }
    this.pruneDismissed();
    this.render();
    this.notifyNew(before);
  }

  /**
   * One agent starts or stops (null) waiting on the user, set by the main
   * process itself. Notifies when it starts waiting.
   */
  setAttention(actorId: string, kind: TrayAttentionKind | null): void {
    const main =
      this.sources.get(MAIN_SOURCE) ?? new Map<string, TrayAttentionKind>();
    const before = this.attention();
    if (kind) {
      main.set(actorId, kind);
    } else {
      main.delete(actorId);
    }
    this.sources.set(MAIN_SOURCE, main);
    this.render();
    this.notifyNew(before);
  }

  /**
   * A source's whole attention snapshot (level-triggered: an actor it leaves
   * out waits on nothing for it); null drops the source (its renderer
   * reloaded or went away). Actors without a state row are listed pending.
   */
  syncAttention(
    source: string,
    snapshot: ReadonlyMap<string, TrayAttentionKind> | null,
  ): void {
    const before = this.attention();
    if (snapshot && snapshot.size > 0) {
      const next = new Map<string, TrayAttentionKind>();
      for (const [id, kind] of snapshot) {
        if (
          this.deps.mainOwnsConfirmations &&
          source !== MAIN_SOURCE &&
          kind === 'needs_confirmation'
        ) {
          continue;
        }
        next.set(id, kind);
      }
      if (next.size > 0) {
        this.sources.set(source, next);
      } else {
        this.sources.delete(source);
      }
    } else {
      this.sources.delete(source);
    }
    this.pruneDismissed();
    this.render();
    this.notifyNew(before);
  }

  /** Whether `actorId` currently has merged attention `kind` (false once disposed). */
  hasAttention(actorId: string, kind: TrayAttentionKind): boolean {
    return !this.disposed && this.attention().get(actorId) === kind;
  }

  /** Drops dismissals once neither any attention source nor live state references them. */
  private pruneDismissed(): void {
    for (const id of [...this.dismissed]) {
      const inSource = [...this.sources.values()].some((m) => m.has(id));
      const inState = this.state?.agents.some(
        (a) => a.actor.id === id && !a.stopped,
      );
      if (!inSource && !inState) {
        this.dismissed.delete(id);
      }
    }
  }

  /**
   * Every source's attention merged (a confirmation outranks a permission),
   * without stopped or dismissed actors.
   */
  private attention(): Map<string, TrayAttentionKind> {
    const out = new Map<string, TrayAttentionKind>();
    for (const m of this.sources.values()) {
      for (const [id, kind] of m) {
        if (this.dismissed.has(id)) {
          continue;
        }
        if (out.get(id) !== 'needs_confirmation') {
          out.set(id, kind);
        }
      }
    }
    return out;
  }

  private dismiss(actorId: string): void {
    this.dismissed.add(actorId);
    for (const old of this.dismissed) {
      if (this.dismissed.size <= TRAY_DISMISSED_MAX) {
        break;
      }
      this.dismissed.delete(old);
    }
    this.render(true);
  }

  /** State excluding actors the user already stopped via the tray menu. */
  private visibleState(): TrayHostState | undefined {
    if (!this.state || this.dismissed.size === 0) {
      return this.state;
    }
    return {
      ...this.state,
      agents: this.state.agents.filter((a) => !this.dismissed.has(a.actor.id)),
    };
  }

  /** Notifies for each actor that now waits on something new. */
  private notifyNew(before: ReadonlyMap<string, TrayAttentionKind>): void {
    const notify = this.deps.notifyAttention;
    if (this.disposed || !notify) {
      return;
    }
    const after = this.attention();
    const rows = trayRows(this.visibleState(), after);
    for (const r of rows) {
      const kind = after.get(r.actorId);
      if (kind && kind === r.status && kind !== before.get(r.actorId)) {
        this.safe(() => notify(r));
      }
    }
  }

  /** Removes the count and section at once. */
  dispose(): void {
    this.disposed = true;
    this.cancelHide();
    this.hide();
  }

  private render(hideImmediatelyIfEmpty = false): void {
    if (this.disposed) {
      return;
    }
    const rows = trayRows(this.visibleState(), this.attention());
    if (rows.length === 0) {
      if (hideImmediatelyIfEmpty) {
        this.cancelHide();
        this.hide();
        return;
      }
      // Keep what is shown for the hysteresis, then hide. Any later event
      // past the deadline hides at once, so a late timer (App Nap or a
      // locked screen delay a hidden app's timers) can't keep a stale count.
      if (this.shown && this.hideTimer === undefined) {
        this.hideAt = this.now() + TRAY_HIDE_HYSTERESIS_MS;
        this.hideTimer = (this.deps.setTimeout ?? setTimeout)(() => {
          this.hideTimer = undefined;
          this.hide();
        }, TRAY_HIDE_HYSTERESIS_MS);
      } else if (this.shown && this.now() >= this.hideAt) {
        this.cancelHide();
        this.hide();
      }
      return;
    }
    this.cancelHide();
    const title = trayTitle(rows);
    if (title !== this.title) {
      this.title = this.safe(() => this.deps.setTitle(title)) ? title : '';
    }
    const key = trayMenuKey(rows);
    if (key !== this.menuKey) {
      // A failed update is retried on the next state.
      this.menuKey = this.safe(() =>
        this.deps.setSection(trayMenuTemplate(rows, this.actions)),
      )
        ? key
        : '';
    }
    this.shown = true;
  }

  private now(): number {
    return (this.deps.now ?? Date.now)();
  }

  /**
   * Re-checks the hysteresis (e.g. on screen unlock or resume, when a
   * delayed timer may not have fired yet).
   */
  tick(): void {
    this.render();
  }

  private hide(): void {
    if (!this.shown) {
      return;
    }
    this.shown = false;
    this.menuKey = '';
    this.title = '';
    this.safe(() => this.deps.setTitle(''));
    this.safe(() => this.deps.setSection(null));
  }

  private cancelHide(): void {
    if (this.hideTimer !== undefined) {
      (this.deps.clearTimeout ?? clearTimeout)(this.hideTimer);
      this.hideTimer = undefined;
    }
  }

  /** Runs `f` unless the same keyed action is still in flight. */
  private once(key: string, f: () => unknown): void {
    if (this.inflight.has(key)) {
      return;
    }
    this.inflight.add(key);
    let p: Promise<unknown>;
    try {
      p = Promise.resolve(f());
    } catch (err) {
      p = Promise.reject(err);
    }
    void p
      .catch((err) =>
        this.deps.log?.(`[ComputerTray] ${key} failed: ${String(err)}`),
      )
      .finally(() => this.inflight.delete(key));
  }

  private safe(f: () => void): boolean {
    try {
      f();
      return true;
    } catch (err) {
      this.deps.log?.(`[ComputerTray] update failed: ${String(err)}`);
      return false;
    }
  }
}
