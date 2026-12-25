/**
 * Left-gutter Conversation Navigator & Chapter timeline dots.
 * Wired to `GetTrajectoryTurns` and `GetChapterTitles`.
 */

import type {
  ConnectClient,
  ConversationChapter,
  StepRange,
  TurnSummary,
} from '../connectClient.js';
import { clear, el } from '../dom.js';
import { t } from '../i18n.js';

export interface NavigatorCallbacks {
  onSelectStep: (stepIndex: number) => void;
  onChaptersLoaded?: (chapters: ConversationChapter[]) => void;
}

export class ConversationNavigator {
  readonly element: HTMLElement;
  private readonly client: ConnectClient;
  private readonly callbacks: NavigatorCallbacks;
  private popover: HTMLElement | null = null;
  private activeStepIndex = -1;
  private turns: TurnSummary[] = [];
  private chapters: ConversationChapter[] = [];
  private loadedCascadeId = '';

  constructor(client: ConnectClient, callbacks: NavigatorCallbacks) {
    this.client = client;
    this.callbacks = callbacks;
    this.element = el('aside', {
      className: 'agy-nav-gutter',
      role: 'navigation',
      'aria-label': t('conversations'),
    });
  }

  setActiveStep(stepIndex: number): void {
    this.activeStepIndex = stepIndex;
    for (const dot of this.element.querySelectorAll<HTMLButtonElement>('.agy-turn-dot')) {
      const idx = Number(dot.dataset.stepIndex);
      dot.classList.toggle('is-active', idx === stepIndex);
    }
  }

  async load(cascadeId: string): Promise<void> {
    if (!cascadeId) {
      this.turns = [];
      this.chapters = [];
      this.loadedCascadeId = '';
      this.render();
      return;
    }

    this.loadedCascadeId = cascadeId;
    let turnsRes;
    try {
      turnsRes = await this.client.getTrajectoryTurns(cascadeId);
    } catch {
      if (this.loadedCascadeId === cascadeId) {
        this.turns = [];
        this.chapters = [];
        this.render();
      }
      return;
    }
    if (this.loadedCascadeId !== cascadeId) return;

    this.turns = turnsRes.turns ?? [];
    this.chapters = [];

    if (this.turns.length > 0) {
      const ranges: StepRange[] = [];
      const groupSize = Math.max(1, Math.min(3, this.turns.length));
      for (let i = 0; i < this.turns.length; i += groupSize) {
        const start = this.turns[i].startStepIndex ?? i;
        const last = this.turns[Math.min(i + groupSize - 1, this.turns.length - 1)];
        const end = (last.startStepIndex ?? i) + 2;
        ranges.push({ startStepIndex: start, endStepIndexExclusive: end });
      }
      try {
        const chRes = await this.client.getChapterTitles(cascadeId, ranges);
        if (this.loadedCascadeId === cascadeId) {
          this.chapters = (chRes.chapters ?? []).filter((c) => Boolean(c.title?.trim()));
        }
      } catch {
        // Chapters are optional enhancement; turn dots still render.
        this.chapters = [];
      }
    }

    this.callbacks.onChaptersLoaded?.(this.chapters);
    this.render();
  }

  private findChapterForStep(stepIndex: number): {
    chapter: ConversationChapter;
    turnCount: number;
    isStart: boolean;
  } | null {
    for (const ch of this.chapters) {
      const start = ch.startStepIndex ?? 0;
      const end = ch.endStepIndexExclusive ?? Number.MAX_SAFE_INTEGER;
      if (stepIndex >= start && stepIndex < end) {
        const count = this.turns.filter((turn) => {
          const idx = turn.startStepIndex ?? 0;
          return idx >= start && idx < end;
        }).length;
        return {
          chapter: ch,
          turnCount: Math.max(1, count),
          isStart: this.turns.find((tr) => (tr.startStepIndex ?? 0) >= start)?.startStepIndex === stepIndex,
        };
      }
    }
    return null;
  }

  private hidePopover(): void {
    if (this.popover) {
      this.popover.remove();
      this.popover = null;
    }
  }

  private showPopover(
    target: HTMLElement,
    turnNum: number,
    preview: string,
    chapterInfo: { chapter: ConversationChapter; turnCount: number } | null
  ): void {
    this.hidePopover();
    const rect = target.getBoundingClientRect();
    const children: HTMLElement[] = [];
    if (chapterInfo?.chapter.title) {
      children.push(
        el(
          'div',
          { className: 'agy-turn-popover-chapter' },
          [
            t('chapterDotTurns', {
              CHAPTER_HEADING: chapterInfo.chapter.title,
              TURN_COUNT: `${chapterInfo.turnCount}`,
            }),
          ]
        )
      );
    }
    children.push(
      el('div', { className: 'agy-turn-popover-turn' }, [
        t('turnNumber', { TURN_NUMBER: turnNum }),
      ])
    );
    if (preview) {
      children.push(el('div', { className: 'agy-turn-popover-preview' }, [preview]));
    }
    const pop = el('div', { className: 'agy-turn-popover' }, children);
    pop.style.left = `${Math.round(rect.right + 10)}px`;
    pop.style.top = `${Math.max(12, Math.round(rect.top - 6))}px`;
    document.body.appendChild(pop);
    this.popover = pop;
  }

  private render(): void {
    this.hidePopover();
    clear(this.element);

    this.turns.forEach((turn, idx) => {
      const stepIndex = turn.startStepIndex ?? idx;
      const turnNum = idx + 1;
      const chapterInfo = this.findChapterForStep(stepIndex);
      const preview =
        turn.responsePreview ??
        turn.firstStep?.userInput?.text ??
        turn.firstStep?.text ??
        '';
      const label = chapterInfo?.chapter.title
        ? t('chapterCommaTurns', {
            CHAPTER_HEADING: chapterInfo.chapter.title,
            TURN_COUNT: t('turnNumber', { TURN_NUMBER: turnNum }),
          })
        : t('turnNumber', { TURN_NUMBER: turnNum });

      const dot = el('button', {
        className: `agy-turn-dot${chapterInfo?.isStart ? ' is-chapter' : ''}${
          stepIndex === this.activeStepIndex ? ' is-active' : ''
        }`,
        type: 'button',
        'data-step-index': stepIndex,
        'aria-label': label,
        onClick: () => {
          this.setActiveStep(stepIndex);
          this.callbacks.onSelectStep(stepIndex);
        },
        onMouseEnter: (ev) => {
          this.showPopover(ev.currentTarget as HTMLElement, turnNum, preview, chapterInfo);
        },
        onMouseLeave: () => this.hidePopover(),
      });
      this.element.appendChild(dot);
    });
  }

  destroy(): void {
    this.hidePopover();
  }
}
