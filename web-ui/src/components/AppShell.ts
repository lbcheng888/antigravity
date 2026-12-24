/**
 * AppShell with exact 12-route Antigravity 2.43.1 router, anti-flash
 * `hostTheme` dark/light toggle, left sidebar, and top bar.
 */

import { getAppConfig } from '../config.js';
import type { CascadeTrajectorySummary, ConnectClient } from '../connectClient.js';
import { clear, el, formatTimestamp } from '../dom.js';
import { getLocale, setLocale, t, type Locale } from '../i18n.js';
import { ConversationView } from './ConversationView.js';
import {
  createArtifactPane,
  createBrowserViewerPane,
  createComputerViewerPane,
  createCustomizationsView,
  createSettingsView,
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

export class AppShell {
  private readonly root: HTMLElement;
  private readonly client: ConnectClient;
  private readonly convListEl: HTMLElement;
  private readonly navListEl: HTMLElement;
  private readonly contentEl: HTMLElement;
  private readonly titleEl: HTMLElement;
  private readonly routePillEl: HTMLElement;
  private readonly statusDotEl: HTMLElement;
  private readonly statusTextEl: HTMLElement;

  private route: AppRoute;
  private theme: 'dark' | 'light';
  private activeCascadeId = '';
  private summaries: Record<string, CascadeTrajectorySummary> = {};
  private activeConvView: ConversationView | null = null;
  private streamAbort: AbortController | null = null;

  constructor(root: HTMLElement, client: ConnectClient) {
    this.root = root;
    this.client = client;
    this.route = normalizeRoute(window.location.pathname);
    this.theme = getInitialTheme();
    this.applyTheme(this.theme);

    const cfg = getAppConfig();
    this.convListEl = el('div', { className: 'agy-conv-list' });
    this.navListEl = el('div', { className: 'agy-nav-list' });
    this.contentEl = el('main', { className: 'agy-content' });
    this.titleEl = el('span', {}, [cfg.productName]);
    this.routePillEl = el('span', { className: 'agy-route-pill' }, [this.route]);
    this.statusDotEl = el('span', { className: 'agy-status-dot' });
    this.statusTextEl = el('span', { className: 'agy-muted' }, ['connecting']);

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
            this.navigate('/');
          },
        },
        [t('newConversation')]
      ),
      el('div', {}, [
        el('div', { className: 'agy-section-label' }, [t('conversations')]),
        this.convListEl,
      ]),
      el('div', {}, [
        el('div', { className: 'agy-section-label' }, ['Views']),
        this.navListEl,
      ]),
      el('div', { style: 'margin-top:auto;display:flex;align-items:center;gap:6px;padding:4px 6px' }, [
        this.statusDotEl,
        this.statusTextEl,
      ]),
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

    this.renderNav();
    this.renderRoute();
    void this.boot();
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

  private async boot(): Promise<void> {
    try {
      await this.client.heartbeat();
      this.statusDotEl.className = 'agy-status-dot ok';
      this.statusTextEl.textContent = 'connected';
    } catch (err) {
      this.statusDotEl.className = 'agy-status-dot err';
      this.statusTextEl.textContent = 'offline';
      this.contentEl.prepend(
        el('div', { className: 'agy-error-banner', style: 'margin:12px' }, [
          err instanceof Error ? err.message : String(err),
        ])
      );
    }
    await this.refreshState();
  }

  async refreshState(): Promise<void> {
    try {
      const res = await this.client.getAllCascadeTrajectories(false);
      this.summaries = res.trajectorySummaries ?? {};
      if (!this.activeCascadeId) {
        const firstId = Object.keys(this.summaries)[0];
        if (firstId) {
          this.activeCascadeId = firstId;
          if (this.route === '/' && this.activeConvView) {
            await this.activeConvView.loadConversation(firstId);
          }
        }
      }
      this.renderConversationList();
    } catch {
      // Status indicator already surfaces connectivity failure.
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
      const item = el(
        'button',
        {
          className: `agy-conv-item${id === this.activeCascadeId ? ' is-active' : ''}`,
          type: 'button',
          onClick: () => {
            this.activeCascadeId = id;
            this.startStateStream(id);
            this.renderConversationList();
            this.navigate('/');
          },
        },
        [
          el('span', { className: 'agy-conv-title' }, [summary.summary || id]),
          el('span', { className: 'agy-conv-meta' }, [
            summary.lastModifiedTime
              ? formatTimestamp(summary.lastModifiedTime)
              : `${summary.stepCount ?? 0}`,
          ]),
        ]
      );
      this.convListEl.appendChild(item);
    }
  }

  private startStateStream(cascadeId: string): void {
    this.streamAbort?.abort();
    const controller = new AbortController();
    this.streamAbort = controller;
    void (async () => {
      try {
        for await (const frame of this.client.streamAgentStateUpdates(
          cascadeId,
          controller.signal
        )) {
          if (frame.endStream) break;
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
    clear(this.contentEl);
    this.routePillEl.textContent = this.route;

    const themeControl = {
      getTheme: () => this.theme,
      setTheme: (th: 'dark' | 'light') => this.applyTheme(th),
      setLocale: (loc: Locale) => {
        setLocale(loc);
        this.renderNav();
        this.renderRoute();
      },
    };

    switch (this.route) {
      case '/': {
        this.titleEl.textContent = t('conversations');
        const view = new ConversationView(this.client, {
          onConversationCreated: (id) => {
            this.activeCascadeId = id;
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
      case '/sidecars':
        this.titleEl.textContent = t('openSwarmUi');
        this.contentEl.appendChild(
          el('div', { className: 'agy-view-scroll' }, [
            el('div', { className: 'agy-card' }, [
              el('h2', {}, [t('openSwarmUi')]),
              el('p', { className: 'agy-muted agy-mono' }, ['sidecar://swarm/swarm_board']),
              el('p', { className: 'agy-muted' }, [
                'Sidecar surface for Swarm board and auxiliary sandboxed extensions.',
              ]),
            ]),
          ])
        );
        break;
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
}
