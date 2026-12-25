/**
 * Primary Conversation View:
 * - Left-gutter ConversationNavigator (`GetTrajectoryTurns` + `GetChapterTitles`)
 * - Mode Selector (`default` / `plan` / `accept-edits`), Model Selector bound to
 *   `clientModelConfigs` + `RetrieveUserQuotaSummary` `groups`, and ACP session badge
 * - Turn cards with collapsible Thinking/Reasoning disclosure, live Tool Call activity
 *   pills, and SwarmBoardPill (`sidecar://swarm/swarm_board`)
 * - Interactive Permission Approval cards (`Allow` / `Deny`) wired to
 *   `GetPendingInteractions` + `HandleCascadeUserInteraction`
 * - Prompt composer wired to `StartCascade` + `SendUserCascadeMessage` and active-turn
 *   Stop / Cancel button wired to `CancelCascadeInvocation`
 * - Live step, thinking, tool call, and permission refresh via `/connect-websocket`
 *   `StreamAgentStateUpdates`
 */

import {
  resolveModelId,
  type CascadeMode,
  type ClientModelConfig,
  type ConnectClient,
  type ConversationChapter,
  type PendingInteraction,
  type QuotaGroup,
  type ToolCallRecord,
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
  if (step.plannerResponse?.thinking || (step.toolCalls && step.toolCalls.length > 0)) {
    return '';
  }
  return JSON.stringify(step, null, 2);
}

function isUserStep(step: TrajectoryStep): boolean {
  const role = (step.role ?? '').toLowerCase();
  const type = (step.type ?? '').toLowerCase();
  return role === 'user' || type.includes('user_input') || Boolean(step.userInput);
}

function computeStepsSignature(steps: TrajectoryStep[]): string {
  return steps
    .map((s) => {
      const resp = s.plannerResponse?.modifiedResponse ?? s.plannerResponse?.response ?? s.text ?? s.content ?? '';
      const think = s.plannerResponse?.thinking ?? '';
      const tools = (s.toolCalls ?? [])
        .map((tc) => `${tc.toolCallId}:${tc.name}:${tc.title ?? ''}:${tc.status}:${tc.isError ? 1 : 0}`)
        .join(',');
      return `${s.stepIndex ?? ''}|${s.status ?? ''}|${resp.length}|${think.length}|${tools}`;
    })
    .join(';');
}

function toolPillClass(tc: ToolCallRecord): string {
  if (tc.isError) return 'agy-tool-pill is-error';
  const status = (tc.status ?? '').toLowerCase();
  if (status === 'completed' || status === 'done' || status === 'succeeded') {
    return 'agy-tool-pill is-done';
  }
  if (status === 'in_progress' || status === 'running' || status === 'pending' || status === 'active') {
    return 'agy-tool-pill is-running';
  }
  return 'agy-tool-pill';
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

function normalizeMode(value: string): CascadeMode {
  if (value === 'plan') return 'plan';
  if (value === 'accept-edits') return 'accept-edits';
  return 'default';
}

export class ConversationView {
  readonly element: HTMLElement;
  private readonly client: ConnectClient;
  private readonly callbacks: ConversationViewCallbacks;
  private readonly navigator: ConversationNavigator;
  private readonly turnsScroll: HTMLElement;
  private readonly statusArea: HTMLElement;
  private readonly errorArea: HTMLElement;
  private readonly interactionsArea: HTMLElement;
  private readonly composerInput: HTMLTextAreaElement;
  private readonly sendBtn: HTMLButtonElement;
  private readonly stopBtn: HTMLButtonElement;
  private readonly modeSelect: HTMLSelectElement;
  private readonly proceedBtn: HTMLButtonElement;
  private readonly bannerText: HTMLElement;
  private readonly acpBadge: HTMLElement;
  private readonly modelSelect: HTMLSelectElement;
  private readonly quotaBadge: HTMLElement;

  private cascadeId = '';
  private steps: TrajectoryStep[] = [];
  private stepsSignature = '';
  private chapters: ConversationChapter[] = [];
  private pendingInteractions: PendingInteraction[] = [];
  private resolvingInteractionIds = new Set<string>();
  private expandedThinkingSteps = new Set<number>();
  private modelConfigs: ClientModelConfig[] = [];
  private quotaGroups: QuotaGroup[] = [];
  private selectedModelId = '';
  private mode: CascadeMode = 'default';
  private acpPid = 0;
  private acpSessionId = '';
  private sending = false;
  private turnActive = false;
  private canceling = false;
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
    this.interactionsArea = el('div', { className: 'agy-interactions-area' });

    this.bannerText = el('span', {}, [t('modeDefault')]);
    this.acpBadge = el('span', { className: 'agy-acp-badge', style: 'display:none' });

    this.modeSelect = el(
      'select',
      {
        className: 'agy-input agy-mode-select',
        'aria-label': t('mode'),
        onChange: () => {
          this.mode = normalizeMode(this.modeSelect.value);
          this.updateModeBanner();
        },
      },
      [
        el('option', { value: 'default', selected: true }, [t('modeDefault')]),
        el('option', { value: 'plan' }, [t('modePlan')]),
        el('option', { value: 'accept-edits' }, [t('modeAcceptEdits')]),
      ]
    );

    this.proceedBtn = el(
      'button',
      {
        className: 'agy-btn',
        type: 'button',
        style: 'display:none',
        onClick: () => {
          this.mode = 'default';
          this.modeSelect.value = 'default';
          this.updateModeBanner();
        },
      },
      [t('proceedWithPlan')]
    );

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
        this.bannerText,
        this.acpBadge,
      ]),
      el('div', { className: 'agy-banner-controls' }, [
        el('div', { className: 'agy-model-picker' }, [
          this.modeSelect,
          this.modelSelect,
          this.quotaBadge,
        ]),
        this.proceedBtn,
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

    this.stopBtn = el(
      'button',
      {
        className: 'agy-btn agy-btn-stop',
        type: 'button',
        style: 'display:none',
        onClick: () => {
          void this.handleCancel();
        },
      },
      [t('stop')]
    );

    const composer = el('div', { className: 'agy-composer' }, [
      this.composerInput,
      el('div', { className: 'agy-composer-actions' }, [
        this.stopBtn,
        this.sendBtn,
      ]),
    ]);

    const pane = el('section', { className: 'agy-conv-pane' }, [
      banner,
      this.errorArea,
      this.turnsScroll,
      this.interactionsArea,
      composer,
    ]);

    this.element = el('div', { className: 'agy-conv-shell' }, [
      this.navigator.element,
      pane,
    ]);

    this.updateModeBanner();
    this.updateAcpBadge();
    this.updateActionButtons();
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

  private updateModeBanner(): void {
    if (this.mode === 'plan') {
      this.bannerText.textContent = `${t('plan')} · ${t('modePlan')}`;
      this.proceedBtn.style.display = 'inline-flex';
    } else if (this.mode === 'accept-edits') {
      this.bannerText.textContent = t('modeAcceptEdits');
      this.proceedBtn.style.display = 'none';
    } else {
      this.bannerText.textContent = t('modeDefault');
      this.proceedBtn.style.display = 'none';
    }
  }

  private updateAcpBadge(): void {
    if (this.acpPid > 0 || this.acpSessionId) {
      const label = this.acpPid > 0 ? `ACP pid=${this.acpPid}` : 'ACP';
      this.acpBadge.textContent = label;
      this.acpBadge.title = this.acpSessionId
        ? `ACP sessionId: ${this.acpSessionId}`
        : label;
      this.acpBadge.style.display = 'inline-flex';
    } else {
      this.acpBadge.textContent = '';
      this.acpBadge.style.display = 'none';
    }
  }

  private updateActionButtons(): void {
    const active = this.sending || this.turnActive;
    this.sendBtn.disabled = this.sending;
    this.sendBtn.textContent = this.sending ? t('streaming') : t('sendReply');
    if (active && this.cascadeId) {
      this.stopBtn.style.display = 'inline-flex';
      this.stopBtn.disabled = this.canceling;
      this.stopBtn.textContent = this.canceling ? t('stopping') : t('stop');
    } else {
      this.stopBtn.style.display = 'none';
      this.stopBtn.disabled = false;
      this.stopBtn.textContent = t('stop');
    }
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

  private async refreshPendingInteractions(cascadeId: string): Promise<void> {
    if (!cascadeId) {
      this.pendingInteractions = [];
      this.renderPendingInteractions();
      return;
    }
    try {
      const res = await this.client.getPendingInteractions(cascadeId);
      if (this.destroyed || this.cascadeId !== cascadeId) return;
      this.pendingInteractions = Array.isArray(res.interactions) ? res.interactions : [];
      this.renderPendingInteractions();
    } catch {
      // Leave current state intact if endpoint unavailable on older server.
    }
  }

  async loadConversation(cascadeId: string): Promise<void> {
    if (cascadeId !== this.cascadeId) {
      this.expandedThinkingSteps.clear();
      this.resolvingInteractionIds.clear();
    }
    this.cascadeId = cascadeId;
    this.chapters = [];
    this.steps = [];
    this.stepsSignature = '';
    this.acpPid = 0;
    this.acpSessionId = '';
    this.pendingInteractions = [];
    this.turnActive = false;
    this.canceling = false;
    this.showError('');
    this.updateAcpBadge();
    this.updateActionButtons();
    this.renderPendingInteractions();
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
      this.stepsSignature = computeStepsSignature(this.steps);
      if (typeof res.acpPid === 'number' && res.acpPid > 0) {
        this.acpPid = res.acpPid;
      }
      if (typeof res.acpSessionId === 'string' && res.acpSessionId) {
        this.acpSessionId = res.acpSessionId;
      } else if (typeof res.agyConversationId === 'string' && res.agyConversationId) {
        this.acpSessionId = res.agyConversationId;
      }
      this.turnActive = res.status === 'CASCADE_RUN_STATUS_RUNNING';
      this.updateAcpBadge();
      this.updateActionButtons();
      this.renderTurns();
      await Promise.all([
        this.navigator.load(cascadeId),
        this.refreshPendingInteractions(cascadeId),
      ]);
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
          status?: string;
          acpPid?: number;
          acpSessionId?: string;
          pendingInteractions?: PendingInteraction[];
          mainTrajectoryUpdate?: {
            stepsUpdate?: { steps?: TrajectoryStep[] };
          };
        }
      | undefined;
    if (!update) return;
    if (update.conversationId && update.conversationId !== this.cascadeId) return;

    if (typeof update.acpPid === 'number') {
      this.acpPid = update.acpPid > 0 ? update.acpPid : 0;
    }
    if (typeof update.acpSessionId === 'string' && update.acpSessionId) {
      this.acpSessionId = update.acpSessionId;
    }
    this.updateAcpBadge();

    if (typeof update.status === 'string') {
      this.turnActive = update.status === 'CASCADE_RUN_STATUS_RUNNING';
      if (!this.turnActive) {
        this.canceling = false;
      }
      this.updateActionButtons();
    }

    if (Array.isArray(update.pendingInteractions)) {
      this.pendingInteractions = update.pendingInteractions;
      this.renderPendingInteractions();
    }

    const nextSteps = update.mainTrajectoryUpdate?.stepsUpdate?.steps;
    if (!Array.isArray(nextSteps)) return;

    const nextSig = computeStepsSignature(nextSteps);
    if (nextSig === this.stepsSignature) return;
    const countChanged = nextSteps.length !== this.steps.length;
    this.steps = nextSteps;
    this.stepsSignature = nextSig;
    this.renderTurns();
    if (countChanged) {
      void this.navigator.load(this.cascadeId);
    }
  }

  private renderPendingInteractions(): void {
    clear(this.interactionsArea);
    if (this.pendingInteractions.length === 0) return;

    for (const item of this.pendingInteractions) {
      const resolving = this.resolvingInteractionIds.has(item.id);
      const allowBtn = el(
        'button',
        {
          className: 'agy-btn agy-btn-primary',
          type: 'button',
          disabled: resolving,
          onClick: () => {
            void this.resolveInteraction(item, 'allow');
          },
        },
        [t('allow')]
      );
      const denyBtn = el(
        'button',
        {
          className: 'agy-btn agy-btn-danger',
          type: 'button',
          disabled: resolving,
          onClick: () => {
            void this.resolveInteraction(item, 'deny');
          },
        },
        [t('deny')]
      );

      this.interactionsArea.appendChild(
        el('div', { className: 'agy-permission-card', 'data-interaction-id': item.id }, [
          el('div', { className: 'agy-permission-header' }, [
            el('span', {}, [t('permissionRequired')]),
            el('span', { className: 'agy-permission-meta' }, [item.method || 'permission']),
          ]),
          el('div', { className: 'agy-permission-title' }, [item.title || item.id]),
          el('div', { className: 'agy-permission-actions' }, [allowBtn, denyBtn]),
        ])
      );
    }
  }

  private async resolveInteraction(
    item: PendingInteraction,
    decision: 'allow' | 'deny'
  ): Promise<void> {
    if (this.resolvingInteractionIds.has(item.id)) return;
    this.resolvingInteractionIds.add(item.id);
    this.renderPendingInteractions();
    this.showError('');

    try {
      await this.client.handleCascadeUserInteraction({
        interactionId: item.id,
        cascadeId: item.cascadeId || this.cascadeId,
        decision,
      });
      this.pendingInteractions = this.pendingInteractions.filter((p) => p.id !== item.id);
    } catch (err) {
      this.showError(err instanceof Error ? err.message : String(err));
    } finally {
      this.resolvingInteractionIds.delete(item.id);
      if (!this.destroyed) {
        this.renderPendingInteractions();
      }
    }
  }

  private renderTurns(): void {
    const prevScrollTop = this.turnsScroll.scrollTop;
    const nearBottom =
      this.turnsScroll.scrollHeight - this.turnsScroll.scrollTop - this.turnsScroll.clientHeight <
      80;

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
      const thinking = step.plannerResponse?.thinking ?? '';
      const toolCalls = Array.isArray(step.toolCalls) ? step.toolCalls : [];

      const cardChildren: HTMLElement[] = [
        el('div', { className: 'agy-turn-header' }, [
          el('span', {}, [user ? 'User' : 'Assistant']),
          el('span', {}, [t('turnNumber', { TURN_NUMBER: idx + 1 })]),
        ]),
      ];

      if (!user && thinking.length > 0) {
        const details = el(
          'details',
          {
            className: 'agy-thinking-box',
            open: this.expandedThinkingSteps.has(stepIndex),
          },
          [
            el('summary', { className: 'agy-thinking-summary' }, [
              `${t('thinking')} (${thinking.length})`,
            ]),
            el('div', { className: 'agy-thinking-body' }, [thinking]),
          ]
        );
        details.addEventListener('toggle', () => {
          if (details.open) this.expandedThinkingSteps.add(stepIndex);
          else this.expandedThinkingSteps.delete(stepIndex);
        });
        cardChildren.push(details);
      }

      if (!user && toolCalls.length > 0) {
        const pills = toolCalls.map((tc) => {
          const label = tc.title || tc.name || tc.toolCallId;
          const children: Array<HTMLElement | string> = [
            el('span', { className: 'agy-tool-name', title: label }, [label]),
          ];
          if (tc.status) {
            children.push(el('span', { className: 'agy-tool-status' }, [tc.status]));
          }
          if (tc.isError) {
            children.push(el('span', { className: 'agy-tool-error-badge' }, [t('toolError')]));
          }
          return el('span', { className: toolPillClass(tc), 'data-tool-id': tc.toolCallId }, children);
        });
        cardChildren.push(
          el('div', { className: 'agy-tool-calls', 'aria-label': t('toolCalls') }, pills)
        );
      }

      if (bodyText.length > 0) {
        cardChildren.push(el('div', { className: 'agy-turn-body' }, [bodyText]));
      }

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

    if (nearBottom) {
      this.turnsScroll.scrollTop = this.turnsScroll.scrollHeight;
    } else {
      this.turnsScroll.scrollTop = prevScrollTop;
    }
  }

  private async handleCancel(): Promise<void> {
    if (!this.cascadeId || this.canceling) return;
    this.canceling = true;
    this.updateActionButtons();
    this.showError('');

    try {
      await this.client.cancelCascadeInvocation(this.cascadeId);
    } catch (err) {
      this.showError(err instanceof Error ? err.message : String(err));
    } finally {
      this.canceling = false;
      if (!this.destroyed) {
        this.updateActionButtons();
      }
    }
  }

  private async handleSend(): Promise<void> {
    const text = this.composerInput.value.trim();
    if (!text || this.sending) return;

    this.sending = true;
    this.canceling = false;
    this.updateActionButtons();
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
        this.updateActionButtons();
      }

      const sendRes = await this.client.sendUserCascadeMessage(targetId, text, {
        mode: this.mode,
        planMode: this.mode === 'plan',
        model: this.selectedModelId || undefined,
      });
      if (typeof sendRes.acpPid === 'number' && sendRes.acpPid > 0) {
        this.acpPid = sendRes.acpPid;
      }
      if (typeof sendRes.acpSessionId === 'string' && sendRes.acpSessionId) {
        this.acpSessionId = sendRes.acpSessionId;
      } else if (typeof sendRes.agyConversationId === 'string' && sendRes.agyConversationId) {
        this.acpSessionId = sendRes.agyConversationId;
      }
      this.composerInput.value = '';
      await this.loadConversation(targetId);
      await this.callbacks.onRefreshList();
    } catch (err) {
      this.showError(err instanceof Error ? err.message : String(err));
    } finally {
      this.sending = false;
      this.canceling = false;
      if (!this.destroyed) {
        this.updateActionButtons();
      }
    }
  }

  destroy(): void {
    this.destroyed = true;
    this.navigator.destroy();
  }
}
