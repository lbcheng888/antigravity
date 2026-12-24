/**
 * Primary Conversation View:
 * - Left-gutter ConversationNavigator (`GetTrajectoryTurns` + `GetChapterTitles`)
 * - Plan / Execute banner
 * - Turn cards + SwarmBoardPill (`sidecar://swarm/swarm_board`)
 * - Prompt composer wired to `SendUserCascadeMessage`
 */

import type {
  ConnectClient,
  ConversationChapter,
  TrajectoryStep,
} from '../connectClient.js';
import { clear, el } from '../dom.js';
import { t } from '../i18n.js';
import { ConversationNavigator } from './ConversationNavigator.js';

export interface ConversationViewCallbacks {
  onConversationCreated: (cascadeId: string) => void;
  onNavigateRoute: (route: string) => void;
  onRefreshList: () => Promise<void>;
}

function extractStepText(step: TrajectoryStep): string {
  if (typeof step.text === 'string' && step.text.length > 0) return step.text;
  if (typeof step.content === 'string' && step.content.length > 0) return step.content;
  if (step.userInput?.text) return step.userInput.text;
  if (step.userInput?.items?.length) {
    return step.userInput.items.map((i) => i.text ?? '').join('\n');
  }
  if (step.plannerResponse?.modifiedResponse) return step.plannerResponse.modifiedResponse;
  if (step.plannerResponse?.response) return step.plannerResponse.response;
  return JSON.stringify(step, null, 2);
}

function isUserStep(step: TrajectoryStep): boolean {
  const role = (step.role ?? '').toLowerCase();
  const type = (step.type ?? '').toLowerCase();
  return role === 'user' || type.includes('user_input') || Boolean(step.userInput);
}

export class ConversationView {
  readonly element: HTMLElement;
  private readonly client: ConnectClient;
  private readonly callbacks: ConversationViewCallbacks;
  private readonly navigator: ConversationNavigator;
  private readonly turnsScroll: HTMLElement;
  private readonly statusArea: HTMLElement;
  private readonly composerInput: HTMLTextAreaElement;
  private readonly sendBtn: HTMLButtonElement;
  private readonly planToggle: HTMLInputElement;
  private readonly planBannerText: HTMLElement;

  private cascadeId = '';
  private steps: TrajectoryStep[] = [];
  private chapters: ConversationChapter[] = [];
  private planMode = false;
  private sending = false;

  constructor(client: ConnectClient, callbacks: ConversationViewCallbacks) {
    this.client = client;
    this.callbacks = callbacks;

    this.navigator = new ConversationNavigator(client, {
      onSelectStep: (stepIndex) => this.scrollToStep(stepIndex),
      onChaptersLoaded: (chapters) => {
        this.chapters = chapters;
        this.renderTurns();
      },
    });

    this.turnsScroll = el('div', { className: 'agy-turns-scroll' });
    this.statusArea = el('div', { className: 'agy-muted' });

    this.planToggle = el('input', {
      type: 'checkbox',
      onChange: () => {
        this.planMode = this.planToggle.checked;
        this.updatePlanBanner();
      },
    });
    this.planBannerText = el('span', {}, [t('plan')]);

    const banner = el('div', { className: 'agy-plan-banner' }, [
      el('div', { className: 'agy-topbar-title' }, [
        this.planBannerText,
        el('label', { className: 'agy-muted', style: 'display:flex;align-items:center;gap:6px;cursor:pointer' }, [
          this.planToggle,
          'Plan / Execute',
        ]),
      ]),
      el(
        'button',
        {
          className: 'agy-btn',
          type: 'button',
          onClick: () => {
            this.planMode = false;
            this.planToggle.checked = false;
            this.updatePlanBanner();
          },
        },
        [t('proceedWithPlan')]
      ),
    ]);

    this.composerInput = el('textarea', {
      className: 'agy-textarea',
      placeholder: t('sendReply'),
      rows: 2,
      onKeyDown: (ev) => {
        if ((ev.metaKey || ev.ctrlKey) && ev.key === 'Enter') {
          ev.preventDefault();
          void this.handleSend();
        }
      },
    });

    this.sendBtn = el(
      'button',
      {
        className: 'agy-btn agy-btn-primary',
        type: 'button',
        onClick: () => {
          void this.handleSend();
        },
      },
      [t('sendReply')]
    );

    const composer = el('div', { className: 'agy-composer' }, [
      this.composerInput,
      this.sendBtn,
    ]);

    const pane = el('section', { className: 'agy-conv-pane' }, [
      banner,
      this.turnsScroll,
      composer,
    ]);

    this.element = el('div', { className: 'agy-conv-shell' }, [
      this.navigator.element,
      pane,
    ]);
    this.updatePlanBanner();
  }

  private updatePlanBanner(): void {
    this.planBannerText.textContent = this.planMode
      ? `${t('plan')} · Plan mode active`
      : 'Execute';
  }

  private scrollToStep(stepIndex: number): void {
    const target = this.turnsScroll.querySelector<HTMLElement>(
      `[data-step-index="${stepIndex}"]`
    );
    target?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  async loadConversation(cascadeId: string): Promise<void> {
    this.cascadeId = cascadeId;
    this.chapters = [];
    this.steps = [];
    clear(this.turnsScroll);

    if (!cascadeId) {
      this.turnsScroll.appendChild(
        el('div', { className: 'agy-card' }, [
          el('h2', {}, [t('newConversation')]),
          el('p', { className: 'agy-muted' }, [
            'Select a conversation on the left or send a message below to start a cascade.',
          ]),
        ])
      );
      await this.navigator.load('');
      return;
    }

    try {
      const res = await this.client.getCascadeTrajectory(cascadeId);
      if (this.cascadeId !== cascadeId) return;
      this.steps = res.trajectory?.steps ?? [];
      this.renderTurns();
      await this.navigator.load(cascadeId);
    } catch (err) {
      clear(this.turnsScroll);
      this.turnsScroll.appendChild(
        el('div', { className: 'agy-error-banner' }, [
          err instanceof Error ? err.message : String(err),
        ])
      );
    }
  }

  private renderTurns(): void {
    clear(this.turnsScroll);
    if (this.steps.length === 0) {
      this.turnsScroll.appendChild(this.statusArea);
      this.statusArea.textContent = 'No steps yet.';
      return;
    }

    const chapterStarts = new Map<number, ConversationChapter>();
    for (const ch of this.chapters) {
      chapterStarts.set(ch.startStepIndex ?? 0, ch);
    }

    this.steps.forEach((step, idx) => {
      const stepIndex = step.stepIndex ?? idx;
      const chapter = chapterStarts.get(stepIndex);
      if (chapter?.title) {
        const start = chapter.startStepIndex ?? 0;
        const end = chapter.endStepIndexExclusive ?? Number.MAX_SAFE_INTEGER;
        const count = this.steps.filter((s, sIdx) => {
          const si = s.stepIndex ?? sIdx;
          return si >= start && si < end;
        }).length;
        this.turnsScroll.appendChild(
          el('div', { className: 'agy-chapter-divider' }, [
            t('chapterDotTurns', {
              CHAPTER_HEADING: chapter.title,
              TURN_COUNT: `${Math.max(1, count)}`,
            }),
          ])
        );
      }

      const user = isUserStep(step);
      const bodyText = extractStepText(step);
      const cardChildren: HTMLElement[] = [
        el('div', { className: 'agy-turn-header' }, [
          el('span', {}, [user ? 'User' : 'Assistant']),
          el('span', {}, [t('turnNumber', { TURN_NUMBER: idx + 1 })]),
        ]),
        el('div', { className: 'agy-turn-body' }, [bodyText]),
      ];

      // Mirror main.js SwarmBoardPill gate: show when response doesn't already link swarm_board.
      if (
        !user &&
        idx === this.steps.length - 1 &&
        !bodyText.includes('sidecar://swarm/swarm_board') &&
        !bodyText.includes('sidecar://swarm_board')
      ) {
        cardChildren.push(
          el(
            'a',
            {
              className: 'agy-swarm-pill',
              href: 'sidecar://swarm/swarm_board',
              onClick: (ev) => {
                ev.preventDefault();
                this.callbacks.onNavigateRoute('/sidecars');
              },
            },
            [t('openSwarmUi')]
          )
        );
      }

      this.turnsScroll.appendChild(
        el(
          'article',
          {
            className: `agy-turn-card ${user ? 'is-user' : 'is-assistant'}`,
            'data-step-index': stepIndex,
          },
          cardChildren
        )
      );
    });
  }

  private async handleSend(): Promise<void> {
    const text = this.composerInput.value.trim();
    if (!text || this.sending) return;

    this.sending = true;
    this.sendBtn.disabled = true;

    try {
      let targetId = this.cascadeId;
      if (!targetId) {
        const started = await this.client.startCascade();
        targetId = started.cascadeId ?? '';
        if (!targetId) {
          throw new Error('StartCascade returned no cascadeId');
        }
        this.cascadeId = targetId;
        this.callbacks.onConversationCreated(targetId);
      }

      await this.client.sendUserCascadeMessage(targetId, text, {
        planMode: this.planMode,
      });
      this.composerInput.value = '';
      await this.loadConversation(targetId);
      await this.callbacks.onRefreshList();
    } catch (err) {
      this.turnsScroll.appendChild(
        el('div', { className: 'agy-error-banner' }, [
          err instanceof Error ? err.message : String(err),
        ])
      );
    } finally {
      this.sending = false;
      this.sendBtn.disabled = false;
    }
  }

  destroy(): void {
    this.navigator.destroy();
  }
}
