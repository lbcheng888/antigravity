/**
 * Secondary UI surfaces mirrored from Antigravity 2.43.1:
 * ArtifactPane, BrowserViewerPane, ComputerViewerPane, SettingsView, CustomizationsView.
 */

import { getHostCapabilities } from '../config.js';
import type {
  ConnectClient,
  CustomizationItem,
  McpServerSummary,
  UserSettings,
} from '../connectClient.js';
import { clear, el } from '../dom.js';
import { getLocale, t, type Locale } from '../i18n.js';

export interface ThemeControl {
  getTheme: () => 'dark' | 'light';
  setTheme: (theme: 'dark' | 'light') => void;
  setLocale: (locale: Locale) => void;
}

export function createArtifactPane(onBack: () => void): HTMLElement {
  const commentInput = el('textarea', {
    className: 'agy-textarea',
    placeholder: 'Add annotation comment...',
    rows: 2,
  });
  const commentsList = el('div', { className: 'agy-muted' }, ['No pending annotations.']);
  const pending: string[] = [];

  return el('div', { className: 'agy-view-scroll' }, [
    el('div', { className: 'agy-card' }, [
      el('div', { className: 'agy-row' }, [
        el('h2', {}, [t('artifacts')]),
        el('button', { className: 'agy-btn', type: 'button', onClick: onBack }, [
          t('conversations'),
        ]),
      ]),
      el('p', { className: 'agy-muted' }, [
        'Artifact review surface mirroring /artifact (supports annotation state & PDF worker integration).',
      ]),
    ]),
    el('div', { className: 'agy-card' }, [
      el('h3', {}, ['Pending Annotations']),
      commentsList,
      el('div', { className: 'agy-composer', style: 'padding:10px 0 0;border:none;background:transparent' }, [
        commentInput,
        el(
          'button',
          {
            className: 'agy-btn agy-btn-primary',
            type: 'button',
            onClick: () => {
              const text = commentInput.value.trim();
              if (!text) return;
              pending.push(text);
              commentInput.value = '';
              clear(commentsList);
              pending.forEach((p, idx) => {
                commentsList.appendChild(
                  el('div', { className: 'agy-row' }, [
                    el('span', {}, [`#${idx + 1} ${p}`]),
                  ])
                );
              });
            },
          },
          ['Add']
        ),
      ]),
    ]),
  ]);
}

export function createBrowserViewerPane(): HTMLElement {
  const caps = getHostCapabilities();
  let inspectEnabled = false;
  const urlInput = el('input', {
    className: 'agy-input',
    type: 'url',
    placeholder: 'https://...',
    style: 'flex:1',
  });
  const statusLine = el('div', { className: 'agy-muted agy-mono' }, [
    caps.hasBrowserInspect
      ? 'window.agyBrowserSetInspectMode connected'
      : 'Browser inspect bridge not attached (standalone web mode).',
  ]);
  const inspectBtn = el(
    'button',
    {
      className: 'agy-btn',
      type: 'button',
      onClick: () => {
        inspectEnabled = !inspectEnabled;
        window.agyBrowserSetInspectMode?.(inspectEnabled);
        inspectBtn.textContent = inspectEnabled ? 'Inspect: ON' : 'Inspect: OFF';
        statusLine.textContent = `Inspect mode ${inspectEnabled ? 'enabled' : 'disabled'}`;
      },
    },
    ['Inspect: OFF']
  );

  return el('div', { className: 'agy-view-scroll' }, [
    el('div', { className: 'agy-card' }, [
      el('h2', {}, [t('browserSubagentViewer')]),
      el('p', { className: 'agy-muted' }, [t('browserSplitViewDesc')]),
      el('div', { style: 'display:flex;gap:8px;margin-top:10px' }, [
        urlInput,
        inspectBtn,
        el(
          'button',
          {
            className: 'agy-btn',
            type: 'button',
            onClick: () => {
              window.agyBrowserClearSelection?.();
              statusLine.textContent = 'Selection cleared.';
            },
          },
          ['Clear Selection']
        ),
      ]),
    ]),
    el('div', { className: 'agy-card' }, [
      el('p', {}, [t('browserUrlPrompt')]),
      statusLine,
    ]),
  ]);
}

export function createComputerViewerPane(): HTMLElement {
  const caps = getHostCapabilities();
  const stateLine = el('div', { className: 'agy-muted agy-mono' }, [
    caps.hasComputerPreview
      ? 'window.agyComputerPreview detected'
      : 'window.agyComputerPreview absent (standalone web mode).',
  ]);

  return el('div', { className: 'agy-view-scroll' }, [
    el('div', { className: 'agy-card' }, [
      el('h2', {}, [t('computerUse')]),
      el('p', {}, [t('computerWaitingApproval')]),
      el('p', { className: 'agy-muted' }, [t('computerAllowlistDesc')]),
      stateLine,
    ]),
  ]);
}

export function createSettingsView(
  client: ConnectClient,
  themeControl: ThemeControl
): HTMLElement {
  const root = el('div', { className: 'agy-view-scroll' });
  const searchInput = el('input', {
    className: 'agy-input',
    type: 'search',
    placeholder: `${t('settings')}...`,
    style: 'width:100%',
  });
  const listContainer = el('div', { className: 'agy-card' });
  const errorBox = el('div');

  let settings: UserSettings = {};

  interface SettingRowDef {
    label: string;
    keywords: string;
    renderControl: () => HTMLElement;
  }

  const rows: SettingRowDef[] = [
    {
      label: t('theme'),
      keywords: 'theme dark light appearance',
      renderControl: () =>
        el(
          'button',
          {
            className: 'agy-btn',
            type: 'button',
            onClick: () => {
              const next = themeControl.getTheme() === 'dark' ? 'light' : 'dark';
              themeControl.setTheme(next);
              settings = { ...settings, theme: next };
              renderRows();
            },
          },
          [themeControl.getTheme() === 'dark' ? t('darkTheme') : t('light')]
        ),
    },
    {
      label: t('language'),
      keywords: 'language locale en zh-cn i18n',
      renderControl: () => {
        const select = el(
          'select',
          {
            className: 'agy-input',
            onChange: () => {
              const loc = select.value as Locale;
              themeControl.setLocale(loc);
              settings = { ...settings, locale: loc };
            },
          },
          [
            el('option', { value: 'en', selected: getLocale() === 'en' }, ['English']),
            el('option', { value: 'zh-CN', selected: getLocale() === 'zh-CN' }, ['简体中文']),
          ]
        );
        return select;
      },
    },
    {
      label: 'Plan Mode Default',
      keywords: 'plan execute mode default',
      renderControl: () => {
        const cb = el('input', {
          type: 'checkbox',
          checked: Boolean(settings.planMode),
          onChange: () => {
            settings = { ...settings, planMode: cb.checked };
          },
        });
        return cb;
      },
    },
    {
      label: 'Sandbox Enabled',
      keywords: 'sandbox security policy permissions',
      renderControl: () => {
        const cb = el('input', {
          type: 'checkbox',
          checked: Boolean(settings.sandboxEnabled),
          onChange: () => {
            settings = { ...settings, sandboxEnabled: cb.checked };
          },
        });
        return cb;
      },
    },
  ];

  const renderRows = (): void => {
    clear(listContainer);
    const query = searchInput.value.trim();
    const qLower = query.toLowerCase();
    const matched = qLower
      ? rows.filter(
          (r) =>
            r.label.toLowerCase().includes(qLower) ||
            r.keywords.toLowerCase().includes(qLower)
        )
      : rows;

    if (matched.length === 0) {
      listContainer.appendChild(
        el('div', { className: 'agy-muted' }, [
          t('noSettingsMatch', { QUERY: query }),
        ])
      );
      return;
    }

    for (const row of matched) {
      listContainer.appendChild(
        el('div', { className: 'agy-row' }, [
          el('span', {}, [row.label]),
          row.renderControl(),
        ])
      );
    }
  };

  searchInput.addEventListener('input', renderRows);

  const saveBtn = el(
    'button',
    {
      className: 'agy-btn agy-btn-primary',
      type: 'button',
      onClick: () => {
        void (async () => {
          clear(errorBox);
          try {
            const res = await client.setUserSettings(settings);
            if (res.userSettings) settings = res.userSettings;
            renderRows();
          } catch (err) {
            errorBox.appendChild(
              el('div', { className: 'agy-error-banner' }, [
                err instanceof Error ? err.message : String(err),
              ])
            );
          }
        })();
      },
    },
    ['Save']
  );

  root.appendChild(
    el('div', { className: 'agy-card' }, [
      el('div', { className: 'agy-row' }, [
        el('h2', {}, [t('projectSettings')]),
        saveBtn,
      ]),
      searchInput,
    ])
  );
  root.appendChild(errorBox);
  root.appendChild(listContainer);
  renderRows();

  void client
    .getUserSettings()
    .then((res) => {
      settings = res.userSettings ?? {};
      renderRows();
    })
    .catch((err) => {
      clear(errorBox);
      errorBox.appendChild(
        el('div', { className: 'agy-error-banner' }, [
          err instanceof Error ? err.message : String(err),
        ])
      );
    });

  return root;
}

export function createCustomizationsView(
  client: ConnectClient,
  initialTab: 'mcp' | 'plugins' | 'bundles' = 'mcp'
): HTMLElement {
  const root = el('div', { className: 'agy-view-scroll' });
  const body = el('div', { className: 'agy-card' });
  const errorBox = el('div');

  let activeTab = initialTab;
  let mcpServers: McpServerSummary[] = [];
  let items: CustomizationItem[] = [];
  let bundles: CustomizationItem[] = [];

  const renderTab = (): void => {
    clear(body);
    if (activeTab === 'mcp') {
      if (mcpServers.length === 0) {
        body.appendChild(el('div', { className: 'agy-muted' }, ['No MCP servers registered.']));
        return;
      }
      for (const srv of mcpServers) {
        body.appendChild(
          el('div', { className: 'agy-row' }, [
            el('div', {}, [
              el('strong', {}, [srv.name ?? '(unnamed)']),
              srv.command ? el('div', { className: 'agy-muted agy-mono' }, [srv.command]) : null,
            ]),
            el('span', { className: 'agy-brand-badge' }, [srv.status ?? 'configured']),
          ])
        );
      }
      return;
    }

    const list = activeTab === 'bundles' ? bundles : items;
    if (list.length === 0) {
      body.appendChild(el('div', { className: 'agy-muted' }, ['No items returned.']));
      return;
    }
    for (const item of list) {
      body.appendChild(
        el('div', { className: 'agy-row' }, [
          el('div', {}, [
            el('strong', {}, [item.name ?? item.id ?? '(item)']),
            item.description
              ? el('div', { className: 'agy-muted' }, [item.description])
              : null,
          ]),
          el('span', { className: 'agy-brand-badge' }, [item.enabled === false ? 'disabled' : 'enabled']),
        ])
      );
    }
  };

  const tabButton = (id: 'mcp' | 'plugins' | 'bundles', label: string): HTMLButtonElement =>
    el(
      'button',
      {
        className: `agy-btn${activeTab === id ? ' agy-btn-primary' : ''}`,
        type: 'button',
        onClick: () => {
          activeTab = id;
          clear(tabRow);
          tabRow.appendChild(tabButton('mcp', t('mcpServers')));
          tabRow.appendChild(tabButton('plugins', t('plugins')));
          tabRow.appendChild(tabButton('bundles', t('bundles')));
          renderTab();
        },
      },
      [label]
    );

  const tabRow = el('div', { className: 'agy-tabs' }, [
    tabButton('mcp', t('mcpServers')),
    tabButton('plugins', t('plugins')),
    tabButton('bundles', t('bundles')),
  ]);

  root.appendChild(
    el('div', { className: 'agy-card' }, [
      el('h2', {}, [t('customizations')]),
      tabRow,
    ])
  );
  root.appendChild(errorBox);
  root.appendChild(body);
  renderTab();

  void Promise.allSettled([client.listMcpServers(), client.getCustomizations()]).then(
    ([mcpRes, custRes]) => {
      clear(errorBox);
      if (mcpRes.status === 'fulfilled') {
        mcpServers = mcpRes.value.servers ?? mcpRes.value.mcpServers ?? [];
      } else {
        errorBox.appendChild(
          el('div', { className: 'agy-error-banner' }, [String(mcpRes.reason)])
        );
      }
      if (custRes.status === 'fulfilled') {
        const v = custRes.value;
        items = v.plugins ?? v.items ?? v.customizations ?? [];
        bundles = v.bundles ?? [];
      } else {
        errorBox.appendChild(
          el('div', { className: 'agy-error-banner' }, [String(custRes.reason)])
        );
      }
      renderTab();
    }
  );

  return root;
}
