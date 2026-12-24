/**
 * The on-screen agent cursor (helper: desktop-helper/AgentCursor.swift) is
 * drawn by the helper during foreground pointer ops. Its colour is the
 * agent's per-lease slot (AgentColors), the same as the Agents pane tile and
 * the app lock pill: the host sends the map to the helper whenever it changes
 * and to a restarted helper. Without it the helper falls back to the hash
 * slot (overlay.ts overlayColorIndex).
 *
 * Node-only, no Electron.
 */
import { overlayColorHex, overlayColorIndex } from '../computer/overlay';

export interface ColoredAgentRef {
  actor: {
    id: string;
    colorIndex?: number;
  };
}

export interface AgentColorNotifier {
  notify(method: string, params: Record<string, unknown>): void;
}

/** At most this many agents' colours are sent (the helper caps it too). */
export const MAX_AGENT_COLORS = 64;

/** Actor id -> "#rrggbb", sorted by id (a stable key for change detection). */
export function agentColorMap(agents: readonly ColoredAgentRef[]): Record<string, string> {
  const out: Record<string, string> = {};
  const ids = [...new Set(agents.map((a) => a.actor.id).filter(Boolean))]
    .sort()
    .slice(0, MAX_AGENT_COLORS);
  for (const id of ids) {
    const a = agents.find((x) => x.actor.id === id)!;
    out[id] = overlayColorHex(overlayColorIndex(id, a.actor.colorIndex));
  }
  return out;
}

/** Sends `agent_colors` when the map changes (DesktopHelper.notify). */
export class AgentColorSync {
  private readonly helper: AgentColorNotifier;
  private lastKey = '';
  private last: Record<string, string> = {};

  constructor(helper: AgentColorNotifier) {
    this.helper = helper;
  }

  /** The lease's agents now (recolored). */
  update(agents: readonly ColoredAgentRef[]): void {
    const colors = agentColorMap(agents);
    const key = JSON.stringify(colors);
    if (key === this.lastKey) {
      return;
    }
    this.lastKey = key;
    this.last = colors;
    this.helper.notify('agent_colors', { colors });
  }

  /** A (re)started helper knows no colours: send the map again. */
  resend(): void {
    if (this.lastKey) {
      this.helper.notify('agent_colors', { colors: this.last });
    }
  }
}
