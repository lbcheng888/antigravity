/**
 * AppShell with exact 12-route Antigravity 2.43.1 router, anti-flash
 * `hostTheme` dark/light toggle, Project CRUD sidebar, multiplexed
 * `/connect-websocket` live stream subscriptions, and top bar.
 */

import { getAppConfig } from '../config.js';
import type {
  CascadeTrajectorySummary,
  ConnectClient,
  ProjectInfo,
  TransportMode,
} from '../connectClient.js';
import { clear, el, formatTimestamp } from '../dom.js';
import { getLocale, setLocale, t, type Locale } from '../i18n.js';
import { ConversationView } from './ConversationView.js';
import {
  createArtifactPane,
  createBrowserViewerPane,
  createComputerViewerPane,
  createCustomizationsView,
  createSettingsView,
  createSwarmBoardView,
  type SwarmBoardHandle,
} from './Views.js';

export const APP_ROUTES = [
  '/',
  '/artifact',
  '/chatski-connect',
  '/customizations',
  '/customizations/bundles',
  '/feeds',
  '/onboarding',
  '/s',
  '/settings',
  '/settings-standalone',
  '/sidecars',
  '/terminal-standalone',
] as const;

export type AppRoute = (typeof APP_ROUTES)[number];

function normalizeRoute(pathname: string): AppRoute {
  const clean = pathname.replace(/\/+$/, '') || '/';
  if ((APP_ROUTES as readonly string[]).includes(clean)) {
    return clean as AppRoute;
  }
  return '/';
}

function getInitialTheme(): 'dark' | 'light' {
  const fromUrl = new URLSearchParams(window.location.search).get('hostTheme');
  if (fromUrl === 'dark' || fromUrl === 'light') return fromUrl;
  const fromDataset = document.documentElement.dataset.theme;
  if (fromDataset === 'dark' || fromDataset === 'light') return fromDataset;
  return window.matchMedia?.('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
}

function getProjectWorkspaceUris(proj: ProjectInfo): string[] {
  const resources = proj.projectResources?.resources;
  if (!Array.isArray(resources)) return [];
  const out: string[] = [];
  for (const r of resources) {
    const uri = r.workspaceUri ?? r.uri;
    if (typeof uri === 'string' && uri.trim()) out.push(uri.trim());
  }
  return out;
}

export class AppShell {
  private readonly root: HTMLElement;
  private readonly client: ConnectClient;
  private readonly projectListEl: HTMLElement;
  private readonly convListEl: HTMLElement;
  private readonly navListEl: HTMLElement;
  private readonly contentEl: HTMLElement;
  private readonly titleEl: HTMLElement;
  private readonly routePillEl: HTMLElement;
  private readonly statusDotEl: HTMLElement;
  private readonly statusTextEl: HTMLElement;
  private readonly transportBadgeEl: HTMLElement;

  private route: AppRoute;
  private theme: 'dark' | 'light';
  private activeProjectId = '';
  private editingProjectId = '';
  private showCreateProject = false;
  private projects: ProjectInfo[] = [];
  private activeCascadeId = '';
  private summaries: Record<string, CascadeTrajectorySummary> = {};
  private activeConvView: ConversationView | null = null;
  private activeSwarmHandle: SwarmBoardHandle | null = null;
  private stateStreamAbort: AbortController | null = null;
  private summariesStreamAbort: AbortController | null = null;
  private projectStreamAbort: AbortController | null = null;
  private connected = false;
  private unsubscribeTransport: () => void;

  constructor(root: HTMLElement, client: ConnectClient) {
    this.root = root;
    this.client = client;
    this.route = normalizeRoute(window.location.pathname);
    this.theme = getInitialTheme();
    this.applyTheme(this.theme);

    const cfg = getAppConfig();
    this.projectListEl = el('div', { className: 'agy-project-list' });
    this.convListEl = el('div', { className: 'agy-conv-list' });
    this.navListEl = el('div', { className: 'agy-nav-list' });
    this.contentEl = el('main', { className: 'agy-content' });
    this.titleEl = el('span', {}, [cfg.productName]);
    this.routePillEl = el('span', { className: 'agy-route-pill' }, [this.route]);
    this.statusDotEl = el('span', { className: 'agy-status-dot' });
    this.statusTextEl = el('span', { className: 'agy-muted' }, ['connecting']);
    this.transportBadgeEl = el('span', { className: 'agy-brand-badge' }, ['WS']);

    this.unsubscribeTransport = this.client.onTransportChange((mode, detail) => {
      this.updateTransportBadge(mode, detail);
    });

    const sidebar = el('aside', { className: 'agy-sidebar' }, [
      el('div', { className: 'agy-brand' }, [
        el('span', {}, [cfg.productName]),
        el('span', { className: 'agy-brand-badge' }, [cfg.appVersion]),
      ]),
      el(
        'button',
        {
          className: 'agy-btn agy-btn-primary',
          type: 'button',
          onClick: () => {
            this.activeCascadeId = '';
            this.stateStreamAbort?.abort();
            this.navigate('/');
          },
        },
        [t('newConversation')]
      ),
      el('div', {}, [
        el('div', { className: 'agy-section-header' }, [
          el('span', { className: 'agy-section-label', style: 'margin:0' }, [t('projects')]),
          el(
            'button',
            {
              className: 'agy-icon-btn',
              type: 'button',
              title: t('newProject'),
              onClick: () => {
                this.showCreateProject = !this.showCreateProject;
                this.renderProjectList();
              },
            },
            ['+']
          ),
        ]),
        this.projectListEl,
      ]),
      el('div', {}, [
        el('div', { className: 'agy-section-label' }, [t('conversations')]),
        this.convListEl,
      ]),
      el('div', {}, [
        el('div', { className: 'agy-section-label' }, ['Views']),
        this.navListEl,
      ]),
      el(
        'div',
        {
          style:
            'margin-top:auto;display:flex;align-items:center;justify-content:space-between;gap:6px;padding:4px 6px',
        },
        [
          el('div', { style: 'display:flex;align-items:center;gap:6px' }, [
            this.statusDotEl,
            this.statusTextEl,
          ]),
          this.transportBadgeEl,
        ]
      ),
    ]);

    const topbar = el('header', { className: 'agy-topbar' }, [
      el('div', { className: 'agy-topbar-title' }, [
        this.titleEl,
        this.routePillEl,
      ]),
      el('div', { className: 'agy-topbar-actions' }, [
        el(
          'button',
          {
            className: 'agy-btn',
            type: 'button',
            onClick: () => {
              this.applyTheme(this.theme === 'dark' ? 'light' : 'dark');
            },
          },
          [this.theme === 'dark' ? t('light') : t('darkTheme')]
        ),
        el(
          'button',
          {
            className: 'agy-btn',
            type: 'button',
            onClick: () => {
              const next: Locale = getLocale() === 'en' ? 'zh-CN' : 'en';
              setLocale(next);
              this.renderProjectList();
              this.renderNav();
              this.renderRoute();
            },
          },
          ['EN / 中文']
        ),
        el(
          'button',
          {
            className: 'agy-btn',
            type: 'button',
            onClick: () => {
              void this.refreshState();
            },
          },
          [t('refresh')]
        ),
      ]),
    ]);

    const app = el('div', { className: 'agy-app' }, [
      sidebar,
      el('div', { className: 'agy-main' }, [topbar, this.contentEl]),
    ]);

    clear(this.root);
    this.root.appendChild(app);

    window.addEventListener('popstate', () => {
      this.route = normalizeRoute(window.location.pathname);
      this.renderNav();
      this.renderRoute();
    });
    window.addEventListener('beforeunload', () => this.dispose());

    this.renderProjectList();
    this.renderNav();
    this.renderRoute();
    void this.boot();
  }

  private updateTransportBadge(mode: TransportMode, detail?: string): void {
    const label =
      mode === 'ws'
        ? 'WS'
        : mode === 'http-fallback'
          ? 'HTTP'
          : mode === 'connecting'
            ? '…'
            : 'OFF';
    this.transportBadgeEl.textContent = label;
    this.transportBadgeEl.title = detail ?? `Transport: ${mode}`;
    if (this.connected) {
      this.statusDotEl.className = mode === 'disconnected' ? 'agy-status-dot err' : 'agy-status-dot ok';
      this.statusTextEl.textContent =
        mode === 'ws'
          ? 'connected'
          : mode === 'http-fallback'
            ? 'connected (fallback)'
            : mode === 'connecting'
              ? 'reconnecting'
              : 'offline';
    }
  }

  private applyTheme(theme: 'dark' | 'light'): void {
    this.theme = theme;
    document.documentElement.style.colorScheme = theme;
    document.documentElement.dataset.theme = theme;
    document.documentElement.classList.toggle('dark', theme === 'dark');
    document.documentElement.classList.toggle('theme-dark', theme === 'dark');
    document.documentElement.classList.toggle('theme-light', theme === 'light');
    try {
      window.localStorage.setItem('agy.theme', theme);
    } catch {
      // Ignore storage failures in restricted contexts.
    }
    window.electronNative?.setTitleBarOverlay?.({
      color: theme === 'dark' ? '#101010' : '#ededeb',
      symbolColor: theme === 'dark' ? '#cccccc' : '#1d1d1f',
    });
  }

  navigate(route: string): void {
    const normalized = normalizeRoute(route);
    if (window.location.pathname !== normalized) {
      window.history.pushState({}, '', normalized);
    }
    this.route = normalized;
    this.renderNav();
    this.renderRoute();
  }

  private activeProjectWorkspaceUris(): string[] {
    if (!this.activeProjectId) return [];
    const proj = this.projects.find((p) => p.id === this.activeProjectId);
    return proj ? getProjectWorkspaceUris(proj) : [];
  }

  private async boot(): Promise<void> {
    try {
      await this.client.heartbeat();
      this.connected = true;
      this.statusDotEl.className = 'agy-status-dot ok';
      this.statusTextEl.textContent = 'connected';
      this.updateTransportBadge(this.client.getTransportMode());
    } catch (err) {
      this.connected = false;
      this.statusDotEl.className = 'agy-status-dot err';
      this.statusTextEl.textContent = 'offline';
      this.contentEl.prepend(
        el('div', { className: 'agy-error-banner', style: 'margin:12px' }, [
          err instanceof Error ? err.message : String(err),
        ])
      );
    }
    await this.refreshState();
    this.startSummariesStream();
    this.startProjectStream();
  }

  async refreshState(): Promise<void> {
    const [projRes, trajRes] = await Promise.allSettled([
      this.client.listProjects(),
      this.client.getAllCascadeTrajectories(false),
    ]);

    if (projRes.status === 'fulfilled') {
      const ids = projRes.value.projectIds ?? [];
      if (ids.length === 0) {
        this.projects = projRes.value.projects ?? [];
      } else {
        try {
          const readRes = await this.client.readProjects(ids);
          this.projects =
            readRes.projects && readRes.projects.length > 0
              ? readRes.projects
              : ids.map((id) => ({ id, name: id }));
        } catch {
          this.projects = ids.map((id) => ({ id, name: id }));
        }
      }
      if (
        this.activeProjectId &&
        !this.projects.some((p) => p.id === this.activeProjectId)
      ) {
        this.activeProjectId = '';
      }
      this.renderProjectList();
    }

    if (trajRes.status === 'fulfilled') {
      this.summaries = trajRes.value.trajectorySummaries ?? {};
      if (!this.activeCascadeId) {
        const firstId = Object.keys(this.summaries)[0];
        if (firstId) {
          this.activeCascadeId = firstId;
          this.startStateStream(firstId);
          if (this.route === '/' && this.activeConvView) {
            await this.activeConvView.loadConversation(firstId);
          }
        }
      }
      this.renderConversationList();
    }
  }

  private showSidebarError(msg: string): void {
    this.contentEl.prepend(
      el('div', { className: 'agy-error-banner', style: 'margin:12px' }, [msg])
    );
  }

  private renderProjectList(): void {
    clear(this.projectListEl);

    if (this.showCreateProject) {
      const nameInput = el('input', {
        className: 'agy-input agy-compact-input',
        type: 'text',
        placeholder: 'Project name',
      });
      const uriInput = el('input', {
        className: 'agy-input agy-compact-input',
        type: 'text',
        placeholder: 'file:///path (optional)',
      });
      const form = el(
        'form',
        {
          className: 'agy-project-form',
          onSubmit: (ev) => {
            ev.preventDefault();
            const name = nameInput.value.trim();
            if (!name) return;
            const rawUri = uriInput.value.trim();
            const workspaceUri = rawUri
              ? rawUri.startsWith('file://')
                ? rawUri
                : `file://${rawUri}`
              : undefined;
            void (async () => {
              try {
                const res = await this.client.createProject({
                  name,
                  workspaceUri,
                });
                const createdId = res.project?.id ?? '';
                this.showCreateProject = false;
                if (createdId) this.activeProjectId = createdId;
                await this.refreshState();
              } catch (err) {
                this.showSidebarError(
                  err instanceof Error ? err.message : String(err)
                );
              }
            })();
          },
        },
        [
          nameInput,
          uriInput,
          el('div', { style: 'display:flex;gap:4px' }, [
            el('button', { className: 'agy-btn agy-btn-primary', type: 'submit' }, [
              t('save'),
            ]),
            el(
              'button',
              {
                className: 'agy-btn',
                type: 'button',
                onClick: () => {
                  this.showCreateProject = false;
                  this.renderProjectList();
                },
              },
              [t('cancel')]
            ),
          ]),
        ]
      );
      this.projectListEl.appendChild(form);
    }

    if (this.projects.length === 0) {
      this.projectListEl.appendChild(
        el('div', { className: 'agy-muted', style: 'padding:2px 8px;font-size:12px' }, [
          'No projects yet',
        ])
      );
      return;
    }

    for (const proj of this.projects) {
      if (this.editingProjectId === proj.id) {
        const renameInput = el('input', {
          className: 'agy-input agy-compact-input',
          type: 'text',
          value: proj.name ?? proj.id,
        });
        this.projectListEl.appendChild(
          el(
            'form',
            {
              className: 'agy-project-form',
              onSubmit: (ev) => {
                ev.preventDefault();
                const nextName = renameInput.value.trim();
                if (!nextName) return;
                void (async () => {
                  try {
                    await this.client.updateProject({ id: proj.id, name: nextName });
                    this.editingProjectId = '';
                    await this.refreshState();
                  } catch (err) {
                    this.showSidebarError(
                      err instanceof Error ? err.message : String(err)
                    );
                  }
                })();
              },
            },
            [
              renameInput,
              el('div', { style: 'display:flex;gap:4px' }, [
                el('button', { className: 'agy-btn agy-btn-primary', type: 'submit' }, [
                  t('save'),
                ]),
                el(
                  'button',
                  {
                    className: 'agy-btn',
                    type: 'button',
                    onClick: () => {
                      this.editingProjectId = '';
                      this.renderProjectList();
                    },
                  },
                  [t('cancel')]
                ),
              ]),
            ]
          )
        );
        continue;
      }

      const row = el(
        'div',
        {
          className: `agy-project-row${proj.id === this.activeProjectId ? ' is-active' : ''}`,
        },
        [
          el(
            'button',
            {
              className: 'agy-project-select',
              type: 'button',
              title: getProjectWorkspaceUris(proj)[0] ?? proj.description ?? proj.id,
              onClick: () => {
                this.activeProjectId =
                  this.activeProjectId === proj.id ? '' : proj.id;
                this.renderProjectList();
                this.renderConversationList();
              },
            },
            [proj.archived ? `${proj.name || proj.id} (archived)` : proj.name || proj.id]
          ),
          el('div', { className: 'agy-project-actions' }, [
            el(
              'button',
              {
                className: 'agy-icon-btn',
                type: 'button',
                title: t('rename'),
                onClick: () => {
                  this.editingProjectId = proj.id;
                  this.renderProjectList();
                },
              },
              ['✎']
            ),
            el(
              'button',
              {
                className: 'agy-icon-btn',
                type: 'button',
                title: t('deleteLabel'),
                onClick: () => {
                  void (async () => {
                    try {
                      await this.client.deleteProject(proj.id);
                      if (this.activeProjectId === proj.id) {
                        this.activeProjectId = '';
                      }
                      await this.refreshState();
                    } catch (err) {
                      this.showSidebarError(
                        err instanceof Error ? err.message : String(err)
                      );
                    }
                  })();
                },
              },
              ['×']
            ),
          ]),
        ]
      );
      this.projectListEl.appendChild(row);
    }
  }

  private renderConversationList(): void {
    clear(this.convListEl);
    const entries = Object.entries(this.summaries);
    if (entries.length === 0) {
      this.convListEl.appendChild(
        el('div', { className: 'agy-muted', style: 'padding:4px 8px;font-size:12px' }, [
          'No conversations yet',
        ])
      );
      return;
    }

    for (const [id, summary] of entries) {
      const row = el(
        'div',
        {
          className: `agy-project-row${id === this.activeCascadeId ? ' is-active' : ''}`,
        },
        [
          el(
            'button',
            {
              className: 'agy-project-select',
              type: 'button',
              title: summary.summary || id,
              onClick: () => {
                this.activeCascadeId = id;
                this.startStateStream(id);
                this.renderConversationList();
                this.navigate('/');
              },
            },
            [summary.summary || id]
          ),
          el('span', { className: 'agy-conv-meta' }, [
            summary.lastModifiedTime
              ? formatTimestamp(summary.lastModifiedTime)
              : `${summary.stepCount ?? 0}`,
          ]),
          el(
            'button',
            {
              className: 'agy-icon-btn',
              type: 'button',
              title: t('deleteLabel'),
              onClick: () => {
                void (async () => {
                  try {
                    await this.client.deleteCascadeTrajectory(id);
                    delete this.summaries[id];
                    if (this.activeCascadeId === id) {
                      this.activeCascadeId = '';
                      this.stateStreamAbort?.abort();
                      if (this.route === '/' && this.activeConvView) {
                        await this.activeConvView.loadConversation('');
                      }
                    }
                    this.renderConversationList();
                  } catch (err) {
                    this.showSidebarError(
                      err instanceof Error ? err.message : String(err)
                    );
                  }
                })();
              },
            },
            ['×']
          ),
        ]
      );
      this.convListEl.appendChild(row);
    }
  }

  private startProjectStream(): void {
    this.projectStreamAbort?.abort();
    const controller = new AbortController();
    this.projectStreamAbort = controller;
    void (async () => {
      try {
        for await (const frame of this.client.projectUpdatesStream(controller.signal)) {
          if (frame.endStream) break;
          if (frame.payload.projectList || frame.payload.projectUpdatedId) {
            await this.refreshState();
          }
        }
      } catch {
        // Disconnects cleanly on abort or offline backend.
      }
    })();
  }

  private startSummariesStream(): void {
    this.summariesStreamAbort?.abort();
    const controller = new AbortController();
    this.summariesStreamAbort = controller;
    void (async () => {
      try {
        for await (const frame of this.client.jetboxSubscribeToSummaries(
          controller.signal
        )) {
          if (frame.endStream) break;
          const updates = frame.payload.updates;
          if (updates && typeof updates === 'object') {
            this.summaries = { ...this.summaries, ...updates };
          }
          const deletes = frame.payload.deletes;
          if (Array.isArray(deletes)) {
            for (const delId of deletes) {
              delete this.summaries[delId];
            }
          }
          this.renderConversationList();
        }
      } catch {
        // Disconnects cleanly on abort or offline backend.
      }
    })();
  }

  private startStateStream(cascadeId: string): void {
    this.stateStreamAbort?.abort();
    if (!cascadeId) return;
    const controller = new AbortController();
    this.stateStreamAbort = controller;
    void (async () => {
      try {
        for await (const frame of this.client.streamAgentStateUpdates(
          cascadeId,
          controller.signal
        )) {
          if (frame.endStream) break;
          if (this.activeConvView && this.activeCascadeId === cascadeId) {
            this.activeConvView.applyLiveUpdate(frame.payload);
          }
        }
      } catch {
        // Stream disconnects cleanly on abort or unimplemented endpoint.
      }
    })();
  }

  private renderNav(): void {
    clear(this.navListEl);
    const navItems: Array<{ route: AppRoute; label: string }> = [
      { route: '/', label: t('conversations') },
      { route: '/artifact', label: t('artifacts') },
      { route: '/customizations', label: t('customizations') },
      { route: '/customizations/bundles', label: t('bundles') },
      { route: '/sidecars', label: 'Swarm / Sidecars' },
      { route: '/feeds', label: t('feeds') },
      { route: '/chatski-connect', label: t('browser') },
      { route: '/s', label: t('computerUse') },
      { route: '/terminal-standalone', label: t('terminal') },
      { route: '/settings', label: t('settings') },
      { route: '/settings-standalone', label: t('projectSettings') },
      { route: '/onboarding', label: 'Onboarding' },
    ];
    for (const item of navItems) {
      this.navListEl.appendChild(
        el(
          'button',
          {
            className: `agy-nav-btn${this.route === item.route ? ' is-active' : ''}`,
            type: 'button',
            onClick: () => this.navigate(item.route),
          },
          [el('span', {}, [item.label])]
        )
      );
    }
  }

  private renderRoute(): void {
    this.activeConvView?.destroy();
    this.activeConvView = null;
    this.activeSwarmHandle?.destroy();
    this.activeSwarmHandle = null;
    clear(this.contentEl);
    this.routePillEl.textContent = this.route;

    const themeControl = {
      getTheme: () => this.theme,
      setTheme: (th: 'dark' | 'light') => this.applyTheme(th),
      setLocale: (loc: Locale) => {
        setLocale(loc);
        this.renderProjectList();
        this.renderNav();
        this.renderRoute();
      },
    };

    switch (this.route) {
      case '/': {
        this.titleEl.textContent = t('conversations');
        const view = new ConversationView(this.client, {
          getWorkspaceUris: () => this.activeProjectWorkspaceUris(),
          onConversationCreated: (id) => {
            this.activeCascadeId = id;
            this.startStateStream(id);
            this.renderConversationList();
          },
          onNavigateRoute: (r) => this.navigate(r),
          onRefreshList: () => this.refreshState(),
        });
        this.activeConvView = view;
        this.contentEl.appendChild(view.element);
        void view.loadConversation(this.activeCascadeId);
        break;
      }
      case '/artifact':
        this.titleEl.textContent = t('artifacts');
        this.contentEl.appendChild(createArtifactPane(() => this.navigate('/')));
        break;
      case '/chatski-connect':
        this.titleEl.textContent = t('browserSubagentViewer');
        this.contentEl.appendChild(createBrowserViewerPane());
        break;
      case '/s':
        this.titleEl.textContent = t('computerUse');
        this.contentEl.appendChild(createComputerViewerPane());
        break;
      case '/settings':
      case '/settings-standalone':
        this.titleEl.textContent = t('projectSettings');
        this.contentEl.appendChild(createSettingsView(this.client, themeControl));
        break;
      case '/customizations':
        this.titleEl.textContent = t('customizations');
        this.contentEl.appendChild(createCustomizationsView(this.client, 'mcp'));
        break;
      case '/customizations/bundles':
        this.titleEl.textContent = t('bundles');
        this.contentEl.appendChild(createCustomizationsView(this.client, 'bundles'));
        break;
      case '/sidecars': {
        this.titleEl.textContent = t('openSwarmUi');
        const handle = createSwarmBoardView(this.client);
        this.activeSwarmHandle = handle;
        this.contentEl.appendChild(handle.element);
        break;
      }
      case '/feeds':
        this.titleEl.textContent = t('feeds');
        this.contentEl.appendChild(
          el('div', { className: 'agy-view-scroll' }, [
            el('div', { className: 'agy-card' }, [
              el('h2', {}, [t('feeds')]),
              el('p', { className: 'agy-muted' }, ['Feed posts surface mirroring /feeds.']),
            ]),
          ])
        );
        break;
      case '/terminal-standalone':
        this.titleEl.textContent = t('terminal');
        this.contentEl.appendChild(
          el('div', { className: 'agy-view-scroll' }, [
            el('div', { className: 'agy-card' }, [
              el('h2', {}, [t('terminal')]),
              el('p', { className: 'agy-muted' }, [
                'Standalone terminal route mirroring /terminal-standalone.',
              ]),
            ]),
          ])
        );
        break;
      case '/onboarding':
        this.titleEl.textContent = 'Onboarding';
        this.contentEl.appendChild(
          el('div', { className: 'agy-view-scroll' }, [
            el('div', { className: 'agy-card' }, [
              el('h2', {}, ['Onboarding']),
              el('p', { className: 'agy-muted' }, [
                `${t('thisComputer')} · Antigravity ${getAppConfig().appVersion}`,
              ]),
              el(
                'button',
                {
                  className: 'agy-btn agy-btn-primary',
                  type: 'button',
                  onClick: () => this.navigate('/'),
                },
                [t('newConversation')]
              ),
            ]),
          ])
        );
        break;
    }
  }

  dispose(): void {
    this.stateStreamAbort?.abort();
    this.summariesStreamAbort?.abort();
    this.projectStreamAbort?.abort();
    this.activeConvView?.destroy();
    this.activeSwarmHandle?.destroy();
    this.unsubscribeTransport();
    this.client.close();
  }
}
