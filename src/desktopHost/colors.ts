/**
 * Agent colors, assigned by the host (#1275): each agent gets the lowest
 * unused (least-used) palette slot on first appearance and keeps it while it
 * is in the lease, so active agents always claim the AGY brand palette in
 * deterministic order (0: Light Blue, 1: Green, 2: Yellow, 3: Red, ...). A
 * slot is released when its agent leaves and reused by the next newcomer.
 *
 * Every surface takes the color from here: the viewer's agents / activity /
 * streams / frame_meta (colorIndex), the app lock border/pill, and the agent
 * cursor. Surfaces fall back to the hash only when no index is sent.
 *
 * Node-only, no Electron.
 */
import { OVERLAY_PALETTE } from '../computer/overlay';

export interface WithColorableActor {
  actor: {
    id: string;
    colorIndex?: number;
  };
}

export class AgentColors {
  private readonly size: number;
  private readonly byActor = new Map<string, number>();

  constructor(size: number = OVERLAY_PALETTE.length) {
    this.size = size;
  }

  /**
   * The agents present now: the others' slots are released, new ones get a
   * slot in the given order.
   */
  sync(actorIds: Iterable<string>): void {
    const ids = [...actorIds];
    const present = new Set(ids);
    for (const id of [...this.byActor.keys()]) {
      if (!present.has(id)) {
        this.byActor.delete(id);
      }
    }
    for (const id of ids) {
      this.of(id);
    }
  }

  /** An agent's slot, assigning the lowest least-used slot if it has none yet. */
  of(actorId: string): number {
    const have = this.byActor.get(actorId);
    if (have !== undefined) {
      return have;
    }
    const used = new Array<number>(this.size).fill(0);
    for (const c of this.byActor.values()) {
      used[c]++;
    }
    const least = Math.min(...used);
    const pick = used.indexOf(least);
    this.byActor.set(actorId, pick);
    return pick;
  }

  /** A copy of `x` whose actor carries its assigned colorIndex. */
  recolor<T extends WithColorableActor>(x: T): T & { actor: T['actor'] & { colorIndex: number } } {
    return { ...x, actor: { ...x.actor, colorIndex: this.of(x.actor.id) } };
  }
}
