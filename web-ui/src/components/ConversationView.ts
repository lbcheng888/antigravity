/**
 * Primary Conversation View:
 * - Left-gutter ConversationNavigator (`GetTrajectoryTurns` + `GetChapterTitles`)
 * - Plan / Execute banner + interactive Model Selector bound to `clientModelConfigs`
 *   and `RetrieveUserQuotaSummary` `groups`
 * - Turn cards + SwarmBoardPill (`sidecar://swarm/swarm_board`)
 * - Prompt composer wired to `StartCascade` + `SendUserCascadeMessage`
 * - Live step refresh hook invoked by `/connect-websocket` `StreamAgentStateUpdates`
 */

import {
  resolveModelId,
  type ClientModelConfig,
  type ConnectClient,
  type ConversationChapter,
  type QuotaGroup,
  type TrajectoryStep,
} from '../connectClient.js';
import { clear, el } from '../dom.js';
import { t } from '../i18n.js';
import { ConversationNavigator } from './ConversationNavigator.js';

export interface ConversationViewCallbacks {
  getWorkspaceUris: () => string[];
  onConversationCreated: (cascadeId: string) => void;
  onNavigateRoute: (route: string) => void;
  onRefreshList: () => Promise<void>;
}

function extractStepText(step: TrajectoryStep): string {
  if (typeof step.text === 'string' && step.text.length > 0) return step.text;
  if (typeof step.content === 'string' && step.content.length > 0) return step.content;
  if (step.userInput?.userResponse) return step.userInput.userResponse;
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

function formatFraction(frac: number | undefined): string {
  if (typeof frac !== 'number' || Number.isNaN(frac)) return '';
  return `${Math.round(Math.max(0, Math.min(1, frac)) * 100)}%`;
}

function summarizeQuotaForModel(
  modelId: string,
  modelCfg: ClientModelConfig | undefined,
  groups: QuotaGroup[]
): string {
  if (modelCfg?.quotaInfo?.remainingFraction !== undefined) {
    const pct = formatFraction(modelCfg.quotaInfo.remainingFraction);
    return pct ? `${t('quota')}: ${pct}` : '';
  }
  const lowId = modelId.toLowerCase();
  for (const g of groups) {
    const matchesModel =
      g.modelIds?.some((m) => m.toLowerCase() === lowId) ||
      (g.displayName ?? g.label ?? '').toLowerCase().includes(lowId.split('-')[0] ?? '');
    if (matchesModel) {
      const pct = formatFraction(
        g.remainingFraction ?? g.buckets?.[0]?.remainingFraction
      );
      if (pct) return `${g.displayName ?? g.label ?? t('quota')}: ${pct}`;
      if (g.buckets?.[0]?.remaining !== undefined && g.buckets?.[0]?.limit !== undefined) {
        return `${g.displayName ?? g.label ?? t('quota')}: ${g.buckets[0].remaining}/${g.buckets[0].limit}`;
      }
    }
  }
  const first = groups[0];
  if (first) {
    const pct = formatFraction(
      first.remainingFraction ?? first.buckets?.[0]?.remainingFraction
    );
    if (pct) return `${first.displayName ?? first.label ?? t('quota')}: ${pct}`;
  }
  return '';
}

export class ConversationView {
  readonly element: HTMLElement;
  private readonly client: ConnectClient;
  private readonly callbacks: ConversationViewCallbacks;
  private readonly navigator: ConversationNavigator;
  private readonly turnsScroll: HTMLElement;
  private readonly statusArea: HTMLElement;
  private readonly errorArea: HTMLElement;
  private readonly composerInput: HTMLTextAreaElement;
  private readonly sendBtn: HTMLButtonElement;
  private readonly planToggle: HTMLInputElement;
  private readonly planBannerText: HTMLElement;
  private readonly modelSelect: HTMLSelectElement;
  private readonly quotaBadge: HTMLElement;

  private cascadeId = '';
  private steps: TrajectoryStep[] = [];
  private chapters: ConversationChapter[] = [];
  private modelConfigs: ClientModelConfig[] = [];
  private quotaGroups: QuotaGroup[] = [];
  private selectedModelId = '';
  private planMode = false;
  private sending = false;
  private destroyed = false;

  constructor(client: ConnectClient, callbacks: ConversationViewCallbacks) {
    this.client = client;
    this.callbacks = callbacks;

    this.navigator = new ConversationNavigator(client, {
      onSelectStep: (stepIndex) => this.scrollToStep(stepIndex),
      onChaptersLoaded: (chapters) => {
        if (this.destroyed) return;
        this.chapters = chapters;
        this.renderTurns();
      },
    });

    this.turnsScroll = el('div', { className: 'agy-turns-scroll' });
    this.statusArea = el('div', { className: 'agy-muted' });
    this.errorArea = el('div', { style: 'padding:0 18px' });

    this.planToggle = el('input', {
      type: 'checkbox',
      onChange: () => {
        this.planMode = this.planToggle.checked;
        this.updatePlanBanner();
      },
    });
    this.planBannerText = el('span', {}, [t('plan')]);

    this.modelSelect = el('select', {
      className: 'agy-input agy-model-select',
      'aria-label': t('model'),
      onChange: () => {
        const nextId = this.modelSelect.value;
        this.selectedModelId = nextId;
        this.updateQuotaBadge();
        void this.persistSelectedModel(nextId);
      },
    });
    this.quotaBadge = el('span', { className: 'agy-quota-badge', title: t('quota') });

    const banner = el('div', { className: 'agy-plan-banner' }, [
      el('div', { className: 'agy-topbar-title' }, [
        this.planBannerText,
        el(
          'label',
          {
            className: 'agy-muted',
            style: 'display:flex;align-items:center;gap:6px;cursor:pointer;font-weight:400',
          },
          [this.planToggle, 'Plan / Execute']
        ),
      ]),
      el('div', { className: 'agy-banner-controls' }, [
        el('div', { className: 'agy-model-picker' }, [
          this.modelSelect,
          this.quotaBadge,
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
      ]),
    ]);

    this.composerInput = el('textarea', {
      className: 'agy-textarea',
      placeholder: `${t('sendReply')} (Cmd/Ctrl+Enter)`,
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
      this.errorArea,
      this.turnsScroll,
      composer,
    ]);

    this.element = el('div', { className: 'agy-conv-shell' }, [
      this.navigator.element,
      pane,
    ]);

    this.updatePlanBanner();
    void this.loadModelAndQuota();
  }

  getActiveCascadeId(): string {
    return this.cascadeId;
  }

  private showError(msg: string): void {
    clear(this.errorArea);
    if (!msg) return;
    this.errorArea.appendChild(
      el('div', { className: 'agy-error-banner', style: 'margin-top:8px' }, [msg])
    );
  }

  private updatePlanBanner(): void {
    this.planBannerText.textContent = this.planMode
      ? `${t('plan')} · Plan mode active`
      : 'Execute';
  }

  private async persistSelectedModel(modelId: string): Promise<void> {
    if (!modelId) return;
    try {
      await this.client.setUserSettings({ lastSelectedModelName: modelId });
    } catch (err) {
      this.showError(err instanceof Error ? err.message : String(err));
    }
  }

  private async loadModelAndQuota(): Promise<void> {
    const [modelsRes, settingsRes, quotaRes] = await Promise.allSettled([
      this.client.getCascadeModelConfigData(),
      this.client.getUserSettings(),
      this.client.retrieveUserQuotaSummary(),
    ]);
    if (this.destroyed) return;

    if (modelsRes.status === 'fulfilled') {
      const cfgs = modelsRes.value.clientModelConfigs ?? [];
      this.modelConfigs = cfgs;
    } else {
      try {
        const fallback = await this.client.getModelConfigs();
        if (!this.destroyed) {
          this.modelConfigs = fallback.clientModelConfigs ?? [];
        }
      } catch {
        this.modelConfigs = [];
      }
    }

    if (settingsRes.status === 'fulfilled') {
      const preferred = settingsRes.value.userSettings?.lastSelectedModelName;
      if (typeof preferred === 'string' && preferred.trim()) {
        this.selectedModelId = preferred.trim();
      }
    }

    if (quotaRes.status === 'fulfilled') {
      this.quotaGroups =
        quotaRes.value.response?.groups ?? quotaRes.value.groups ?? [];
    } else {
      this.quotaGroups = [];
    }

    this.renderModelSelector();
  }

  private renderModelSelector(): void {
    clear(this.modelSelect);
    if (this.modelConfigs.length === 0) {
      this.modelSelect.appendChild(
        el('option', { value: '' }, ['No models reported'])
      );
      this.modelSelect.disabled = true;
      this.quotaBadge.textContent = '';
      this.quotaBadge.style.display = 'none';
      return;
    }

    this.modelSelect.disabled = false;
    let matchedSelected = false;
    for (const cfg of this.modelConfigs) {
      const id = resolveModelId(cfg);
      if (!id) continue;
      const label = cfg.label || id;
      const isSelected = id === this.selectedModelId;
      if (isSelected) matchedSelected = true;
      this.modelSelect.appendChild(
        el('option', { value: id, selected: isSelected }, [label])
      );
    }
    if (!matchedSelected) {
      const firstId = resolveModelId(this.modelConfigs[0]);
      if (firstId) {
        this.selectedModelId = firstId;
        this.modelSelect.value = firstId;
      }
    }
    this.updateQuotaBadge();
  }

  private updateQuotaBadge(): void {
    const activeCfg = this.modelConfigs.find(
      (c) => resolveModelId(c) === this.selectedModelId
    );
    const summary = summarizeQuotaForModel(
      this.selectedModelId,
      activeCfg,
      this.quotaGroups
    );
    if (!summary) {
      this.quotaBadge.textContent = '';
      this.quotaBadge.style.display = 'none';
      return;
    }
    this.quotaBadge.textContent = summary;
    this.quotaBadge.style.display = 'inline-flex';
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
    this.showError('');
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
      if (this.destroyed || this.cascadeId !== cascadeId) return;
      this.steps = res.trajectory?.steps ?? [];
      this.renderTurns();
      await this.navigator.load(cascadeId);
    } catch (err) {
      if (this.destroyed) return;
      clear(this.turnsScroll);
      this.showError(err instanceof Error ? err.message : String(err));
    }
  }

  applyLiveUpdate(payload: Record<string, unknown>): void {
    if (this.destroyed) return;
    const update = payload.update as
      | {
          conversationId?: string;
          mainTrajectoryUpdate?: {
            stepsUpdate?: { steps?: TrajectoryStep[] };
          };
        }
      | undefined;
    if (!update) return;
    if (update.conversationId && update.conversationId !== this.cascadeId) return;
    const nextSteps = update.mainTrajectoryUpdate?.stepsUpdate?.steps;
    if (!Array.isArray(nextSteps)) return;
    if (nextSteps.length === this.steps.length) return;
    this.steps = nextSteps;
    this.renderTurns();
    void this.navigator.load(this.cascadeId);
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
    this.showError('');

    try {
      let targetId = this.cascadeId;
      if (!targetId) {
        const started = await this.client.startCascade(
          this.callbacks.getWorkspaceUris()
        );
        targetId = started.cascadeId ?? '';
        if (!targetId) {
          throw new Error('StartCascade returned no cascadeId');
        }
        this.cascadeId = targetId;
        this.callbacks.onConversationCreated(targetId);
      }

      await this.client.sendUserCascadeMessage(targetId, text, {
        planMode: this.planMode,
        model: this.selectedModelId || undefined,
      });
      this.composerInput.value = '';
      await this.loadConversation(targetId);
      await this.callbacks.onRefreshList();
    } catch (err) {
      this.showError(err instanceof Error ? err.message : String(err));
    } finally {
      this.sending = false;
      this.sendBtn.disabled = false;
    }
  }

  destroy(): void {
    this.destroyed = true;
    this.navigator.destroy();
  }
}
