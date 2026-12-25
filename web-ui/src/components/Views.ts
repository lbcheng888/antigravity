/**
 * Secondary UI surfaces mirrored from Antigravity 2.43.1:
 * ArtifactPane, BrowserViewerPane, ComputerViewerPane, SettingsView,
 * CustomizationsView (full CRUD for MCP / Skills / Rules / Workflows),
 * and SwarmBoardView (honest empty state when no swarm/sidecar is active).
 */

import { getHostCapabilities } from '../config.js';
import {
  resolveModelId,
  type ClientModelConfig,
  type ConnectClient,
  type CustomizationItem,
  type McpServerSummary,
  type QuotaGroup,
  type RuleItem,
  type SidecarSummary,
  type SkillItem,
  type UserSettings,
  type WorkflowItem,
} from '../connectClient.js';
import { clear, el, formatTimestamp } from '../dom.js';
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
      el(
        'div',
        { className: 'agy-composer', style: 'padding:10px 0 0;border:none;background:transparent' },
        [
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
        ]
      ),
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

function formatPct(frac: number | undefined): string {
  if (typeof frac !== 'number' || Number.isNaN(frac)) return '—';
  return `${Math.round(Math.max(0, Math.min(1, frac)) * 100)}%`;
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
  const quotaCard = el('div', { className: 'agy-card' });
  const noticeBox = el('div');

  let settings: UserSettings = {};
  let models: ClientModelConfig[] = [];
  let quotaGroups: QuotaGroup[] = [];

  const showNotice = (kind: 'ok' | 'err', msg: string): void => {
    clear(noticeBox);
    if (!msg) return;
    noticeBox.appendChild(
      el('div', { className: kind === 'ok' ? 'agy-ok-banner' : 'agy-error-banner' }, [msg])
    );
  };

  interface SettingRowDef {
    label: string;
    keywords: string;
    renderControl: () => HTMLElement;
  }

  const rows: SettingRowDef[] = [
    {
      label: t('theme'),
      keywords: 'theme dark light appearance themePreference',
      renderControl: () =>
        el(
          'button',
          {
            className: 'agy-btn',
            type: 'button',
            onClick: () => {
              const next = themeControl.getTheme() === 'dark' ? 'light' : 'dark';
              themeControl.setTheme(next);
              settings = {
                ...settings,
                theme: next,
                themePreference:
                  next === 'dark' ? 'THEME_PREFERENCE_DARK' : 'THEME_PREFERENCE_LIGHT',
              };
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
      label: 'Default Model',
      keywords: 'model gemini claude gpt default lastSelectedModelName',
      renderControl: () => {
        const select = el(
          'select',
          {
            className: 'agy-input',
            onChange: () => {
              settings = { ...settings, lastSelectedModelName: select.value };
            },
          },
          models.length > 0
            ? models.map((m) => {
                const id = resolveModelId(m);
                return el(
                  'option',
                  {
                    value: id,
                    selected: settings.lastSelectedModelName === id,
                  },
                  [m.label || id]
                );
              })
            : [
                el('option', { value: settings.lastSelectedModelName ?? '' }, [
                  settings.lastSelectedModelName || '(none reported)',
                ]),
              ]
        );
        return select;
      },
    },
    {
      label: 'Open Most Recent Chat',
      keywords: 'startup recent conversation chat',
      renderControl: () => {
        const cb = el('input', {
          type: 'checkbox',
          checked: Boolean(settings.openMostRecentChatConversation),
          onChange: () => {
            settings = { ...settings, openMostRecentChatConversation: cb.checked };
          },
        });
        return cb;
      },
    },
    {
      label: 'Disable Telemetry',
      keywords: 'telemetry privacy analytics',
      renderControl: () => {
        const cb = el('input', {
          type: 'checkbox',
          checked: Boolean(settings.disableTelemetry),
          onChange: () => {
            settings = { ...settings, disableTelemetry: cb.checked };
          },
        });
        return cb;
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

  const renderQuota = (): void => {
    clear(quotaCard);
    quotaCard.appendChild(el('h3', {}, [`${t('model')} & ${t('quota')}`]));
    if (quotaGroups.length === 0) {
      quotaCard.appendChild(
        el('div', { className: 'agy-muted' }, [
          models.length > 0
            ? `${models.length} model(s) loaded. No quota groups reported by backend.`
            : 'No model quota data reported by backend.',
        ])
      );
      return;
    }
    for (const g of quotaGroups) {
      quotaCard.appendChild(
        el('div', { className: 'agy-section-label', style: 'margin-top:8px;padding:0' }, [
          g.displayName ?? g.label ?? g.groupId ?? 'Quota Group',
        ])
      );
      const buckets = g.buckets ?? [];
      if (buckets.length === 0) {
        quotaCard.appendChild(
          el('div', { className: 'agy-row' }, [
            el('span', {}, [g.displayName ?? g.label ?? 'Remaining']),
            el('span', { className: 'agy-brand-badge' }, [formatPct(g.remainingFraction)]),
          ])
        );
        continue;
      }
      for (const b of buckets) {
        const meta = [
          typeof b.window === 'string' ? b.window : '',
          b.resetTime ? `resets ${formatTimestamp(b.resetTime)}` : '',
        ]
          .filter(Boolean)
          .join(' · ');
        quotaCard.appendChild(
          el('div', { className: 'agy-row' }, [
            el('div', {}, [
              el('strong', {}, [b.displayName ?? b.label ?? b.bucketId ?? 'Bucket']),
              meta ? el('div', { className: 'agy-muted agy-mono' }, [meta]) : null,
            ]),
            el('span', { className: 'agy-brand-badge' }, [formatPct(b.remainingFraction)]),
          ])
        );
      }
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
          showNotice('ok', '');
          try {
            const res = await client.setUserSettings(settings);
            if (res.userSettings) settings = res.userSettings;
            renderRows();
            showNotice('ok', `${t('saved')} (${new Date().toLocaleTimeString()})`);
          } catch (err) {
            showNotice('err', err instanceof Error ? err.message : String(err));
          }
        })();
      },
    },
    [t('save')]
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
  root.appendChild(noticeBox);
  root.appendChild(listContainer);
  root.appendChild(quotaCard);
  renderRows();
  renderQuota();

  void Promise.allSettled([
    client.getUserSettings(),
    client.getCascadeModelConfigData(),
    client.retrieveUserQuotaSummary(),
  ]).then(([settingsRes, modelsRes, quotaRes]) => {
    if (settingsRes.status === 'fulfilled') {
      settings = settingsRes.value.userSettings ?? {};
    } else {
      showNotice('err', String(settingsRes.reason));
    }
    if (modelsRes.status === 'fulfilled') {
      models = modelsRes.value.clientModelConfigs ?? [];
    }
    if (quotaRes.status === 'fulfilled') {
      quotaGroups = quotaRes.value.response?.groups ?? quotaRes.value.groups ?? [];
    }
    renderRows();
    renderQuota();
  });

  return root;
}

export type CustomizationTab = 'mcp' | 'skills' | 'rules' | 'workflows' | 'plugins' | 'bundles';

export function createCustomizationsView(
  client: ConnectClient,
  initialTab: CustomizationTab = 'mcp'
): HTMLElement {
  const root = el('div', { className: 'agy-view-scroll' });
  const formCard = el('div', { className: 'agy-card' });
  const body = el('div', { className: 'agy-card' });
  const tabRow = el('div', { className: 'agy-tabs' });
  const errorBox = el('div');

  let activeTab: CustomizationTab = initialTab;
  let mcpServers: McpServerSummary[] = [];
  let skills: SkillItem[] = [];
  let rules: RuleItem[] = [];
  let workflows: WorkflowItem[] = [];
  let plugins: CustomizationItem[] = [];
  let bundles: CustomizationItem[] = [];

  const showError = (msg: string): void => {
    if (!msg) return;
    errorBox.appendChild(el('div', { className: 'agy-error-banner' }, [msg]));
  };

  const renderTabs = (): void => {
    clear(tabRow);
    const defs: Array<[CustomizationTab, string]> = [
      ['mcp', t('mcpServers')],
      ['skills', t('skills')],
      ['rules', t('rules')],
      ['workflows', t('workflows')],
      ['plugins', t('plugins')],
      ['bundles', t('bundles')],
    ];
    for (const [id, label] of defs) {
      tabRow.appendChild(
        el(
          'button',
          {
            className: `agy-btn${activeTab === id ? ' agy-btn-primary' : ''}`,
            type: 'button',
            onClick: () => {
              activeTab = id;
              renderTabs();
              renderForm();
              renderTab();
            },
          },
          [label]
        )
      );
    }
  };

  const reloadAll = async (): Promise<void> => {
    clear(errorBox);
    const [mcpStatesRes, skillsRes, rulesRes, workflowsRes, pluginsRes, custRes] =
      await Promise.allSettled([
        client.getMcpServerStates(),
        client.getAllSkills(),
        client.getAllRules(),
        client.getAllWorkflows(),
        client.getAllPlugins(),
        client.getCustomizations(),
      ]);

    if (mcpStatesRes.status === 'fulfilled') {
      mcpServers = mcpStatesRes.value.states ?? mcpStatesRes.value.servers ?? [];
    } else {
      showError(String(mcpStatesRes.reason));
    }

    if (skillsRes.status === 'fulfilled') {
      skills = skillsRes.value.skills ?? [];
    } else {
      showError(String(skillsRes.reason));
    }

    if (rulesRes.status === 'fulfilled') {
      rules = rulesRes.value.memories ?? rulesRes.value.rules ?? [];
    } else {
      showError(String(rulesRes.reason));
    }

    if (workflowsRes.status === 'fulfilled') {
      workflows = workflowsRes.value.workflows ?? [];
    } else {
      showError(String(workflowsRes.reason));
    }

    if (pluginsRes.status === 'fulfilled') {
      plugins = pluginsRes.value.plugins ?? [];
    }
    if (custRes.status === 'fulfilled') {
      const v = custRes.value;
      if (plugins.length === 0) {
        plugins = v.plugins ?? v.items ?? v.customizations ?? [];
      }
      bundles = v.bundles ?? [];
    }

    renderTab();
  };

  const renderForm = (): void => {
    clear(formCard);
    if (activeTab === 'plugins' || activeTab === 'bundles') {
      formCard.style.display = 'none';
      return;
    }
    formCard.style.display = '';

    if (activeTab === 'mcp') {
      const nameIn = el('input', { className: 'agy-input', placeholder: 'serverName (e.g. fs)' });
      const cmdIn = el('input', { className: 'agy-input', placeholder: 'command or URL' });
      formCard.appendChild(
        el(
          'form',
          {
            style: 'display:flex;gap:8px;flex-wrap:wrap;align-items:center',
            onSubmit: (ev) => {
              ev.preventDefault();
              const serverName = nameIn.value.trim();
              const target = cmdIn.value.trim();
              if (!serverName) return;
              const isUrl = /^https?:\/\//.test(target);
              void (async () => {
                try {
                  await client.saveMcpServer({
                    serverName,
                    ...(isUrl ? { url: target } : target ? { command: target } : {}),
                    enabled: true,
                  });
                  nameIn.value = '';
                  cmdIn.value = '';
                  await reloadAll();
                } catch (err) {
                  showError(err instanceof Error ? err.message : String(err));
                }
              })();
            },
          },
          [
            nameIn,
            cmdIn,
            el('button', { className: 'agy-btn agy-btn-primary', type: 'submit' }, [
              'Add MCP',
            ]),
            el(
              'button',
              {
                className: 'agy-btn',
                type: 'button',
                onClick: () => {
                  void (async () => {
                    try {
                      await client.refreshMcpServers();
                      await reloadAll();
                    } catch (err) {
                      showError(err instanceof Error ? err.message : String(err));
                    }
                  })();
                },
              },
              [t('refresh')]
            ),
          ]
        )
      );
      return;
    }

    const nameIn = el('input', {
      className: 'agy-input',
      placeholder:
        activeTab === 'skills'
          ? 'Skill name'
          : activeTab === 'rules'
            ? 'Rule name'
            : 'Workflow name',
    });
    const descIn = el('input', {
      className: 'agy-input',
      placeholder: 'Description (optional)',
      style: 'flex:1',
    });
    const contentIn = el('textarea', {
      className: 'agy-textarea',
      rows: 2,
      placeholder: 'Content...',
      style: 'width:100%',
    });

    formCard.appendChild(
      el(
        'form',
        {
          style: 'display:flex;flex-direction:column;gap:8px',
          onSubmit: (ev) => {
            ev.preventDefault();
            const name = nameIn.value.trim();
            const content = contentIn.value.trim();
            if (!name || !content) return;
            const description = descIn.value.trim() || undefined;
            void (async () => {
              try {
                if (activeTab === 'skills') {
                  await client.uploadSkill({ name, description, content, enabled: true });
                } else if (activeTab === 'rules') {
                  await client.saveRule({ name, description, content, enabled: true });
                } else if (activeTab === 'workflows') {
                  await client.saveWorkflow({ name, description, content, enabled: true });
                }
                nameIn.value = '';
                descIn.value = '';
                contentIn.value = '';
                await reloadAll();
              } catch (err) {
                showError(err instanceof Error ? err.message : String(err));
              }
            })();
          },
        },
        [
          el('div', { style: 'display:flex;gap:8px;flex-wrap:wrap' }, [nameIn, descIn]),
          contentIn,
          el('div', {}, [
            el('button', { className: 'agy-btn agy-btn-primary', type: 'submit' }, [
              activeTab === 'skills'
                ? 'Save Skill'
                : activeTab === 'rules'
                  ? 'Save Rule'
                  : 'Save Workflow',
            ]),
          ]),
        ]
      )
    );
  };

  const renderTab = (): void => {
    clear(body);
    if (activeTab === 'mcp') {
      if (mcpServers.length === 0) {
        body.appendChild(el('div', { className: 'agy-muted' }, ['No MCP servers registered.']));
        return;
      }
      for (const srv of mcpServers) {
        const srvName = srv.serverName ?? srv.name ?? srv.id ?? '';
        const enabled = srv.enabled !== false;
        body.appendChild(
          el('div', { className: 'agy-row' }, [
            el('div', {}, [
              el('strong', {}, [srvName || '(unnamed)']),
              srv.command
                ? el('div', { className: 'agy-muted agy-mono' }, [srv.command])
                : srv.url
                  ? el('div', { className: 'agy-muted agy-mono' }, [srv.url])
                  : null,
              srv.error ? el('div', { className: 'agy-error-banner' }, [srv.error]) : null,
            ]),
            el('div', { style: 'display:flex;align-items:center;gap:6px' }, [
              el('span', { className: 'agy-brand-badge' }, [
                srv.status ?? srv.state ?? (enabled ? 'configured' : 'disabled'),
              ]),
              srvName
                ? el(
                    'button',
                    {
                      className: 'agy-btn',
                      type: 'button',
                      onClick: () => {
                        void (async () => {
                          try {
                            await client.toggleMcpServer(srvName, !enabled);
                            await reloadAll();
                          } catch (err) {
                            showError(err instanceof Error ? err.message : String(err));
                          }
                        })();
                      },
                    },
                    [enabled ? 'Disable' : 'Enable']
                  )
                : null,
              srvName
                ? el(
                    'button',
                    {
                      className: 'agy-btn agy-btn-danger',
                      type: 'button',
                      onClick: () => {
                        void (async () => {
                          try {
                            await client.deleteMcpServer(srvName);
                            await reloadAll();
                          } catch (err) {
                            showError(err instanceof Error ? err.message : String(err));
                          }
                        })();
                      },
                    },
                    [t('deleteLabel')]
                  )
                : null,
            ]),
          ])
        );
      }
      return;
    }

    if (activeTab === 'skills') {
      if (skills.length === 0) {
        body.appendChild(el('div', { className: 'agy-muted' }, ['No skills registered.']));
        return;
      }
      for (const sk of skills) {
        const skillId = sk.skillId ?? sk.id ?? sk.name ?? '';
        body.appendChild(
          el('div', { className: 'agy-row' }, [
            el('div', {}, [
              el('strong', {}, [sk.name ?? skillId ?? '(skill)']),
              sk.description ? el('div', { className: 'agy-muted' }, [sk.description]) : null,
              sk.path ? el('div', { className: 'agy-muted agy-mono' }, [sk.path]) : null,
            ]),
            el('div', { style: 'display:flex;align-items:center;gap:6px' }, [
              el('span', { className: 'agy-brand-badge' }, [
                sk.enabled === false ? 'disabled' : 'enabled',
              ]),
              skillId
                ? el(
                    'button',
                    {
                      className: 'agy-btn agy-btn-danger',
                      type: 'button',
                      onClick: () => {
                        void (async () => {
                          try {
                            await client.deleteSkill(skillId);
                            await reloadAll();
                          } catch (err) {
                            showError(err instanceof Error ? err.message : String(err));
                          }
                        })();
                      },
                    },
                    [t('deleteLabel')]
                  )
                : null,
            ]),
          ])
        );
      }
      return;
    }

    if (activeTab === 'rules') {
      if (rules.length === 0) {
        body.appendChild(el('div', { className: 'agy-muted' }, ['No rules registered.']));
        return;
      }
      for (const r of rules) {
        const ruleId = r.id ?? '';
        body.appendChild(
          el('div', { className: 'agy-row' }, [
            el('div', {}, [
              el('strong', {}, [r.name ?? r.title ?? ruleId ?? '(rule)']),
              r.content || r.body
                ? el('div', { className: 'agy-muted' }, [r.content ?? r.body ?? ''])
                : null,
            ]),
            el('div', { style: 'display:flex;align-items:center;gap:6px' }, [
              el('span', { className: 'agy-brand-badge' }, [
                r.scope ?? (r.enabled === false ? 'disabled' : 'active'),
              ]),
              ruleId
                ? el(
                    'button',
                    {
                      className: 'agy-btn agy-btn-danger',
                      type: 'button',
                      onClick: () => {
                        void (async () => {
                          try {
                            await client.deleteRule(ruleId);
                            await reloadAll();
                          } catch (err) {
                            showError(err instanceof Error ? err.message : String(err));
                          }
                        })();
                      },
                    },
                    [t('deleteLabel')]
                  )
                : null,
            ]),
          ])
        );
      }
      return;
    }

    if (activeTab === 'workflows') {
      if (workflows.length === 0) {
        body.appendChild(el('div', { className: 'agy-muted' }, ['No workflows registered.']));
        return;
      }
      for (const wf of workflows) {
        const wfId = wf.id ?? '';
        body.appendChild(
          el('div', { className: 'agy-row' }, [
            el('div', {}, [
              el('strong', {}, [wf.name ?? wf.title ?? wfId ?? '(workflow)']),
              wf.description ? el('div', { className: 'agy-muted' }, [wf.description]) : null,
            ]),
            el('div', { style: 'display:flex;align-items:center;gap:6px' }, [
              el('span', { className: 'agy-brand-badge' }, [
                wf.enabled === false ? 'disabled' : 'enabled',
              ]),
              wfId
                ? el(
                    'button',
                    {
                      className: 'agy-btn agy-btn-danger',
                      type: 'button',
                      onClick: () => {
                        void (async () => {
                          try {
                            await client.deleteWorkflow(wfId);
                            await reloadAll();
                          } catch (err) {
                            showError(err instanceof Error ? err.message : String(err));
                          }
                        })();
                      },
                    },
                    [t('deleteLabel')]
                  )
                : null,
            ]),
          ])
        );
      }
      return;
    }

    const list = activeTab === 'bundles' ? bundles : plugins;
    if (list.length === 0) {
      body.appendChild(el('div', { className: 'agy-muted' }, ['No items returned.']));
      return;
    }
    for (const item of list) {
      body.appendChild(
        el('div', { className: 'agy-row' }, [
          el('div', {}, [
            el('strong', {}, [item.name ?? item.id ?? '(item)']),
            item.description ? el('div', { className: 'agy-muted' }, [item.description]) : null,
          ]),
          el('span', { className: 'agy-brand-badge' }, [
            item.enabled === false ? 'disabled' : 'enabled',
          ]),
        ])
      );
    }
  };

  renderTabs();
  renderForm();
  root.appendChild(
    el('div', { className: 'agy-card' }, [
      el('div', { className: 'agy-row' }, [
        el('h2', {}, [t('customizations')]),
        el(
          'button',
          {
            className: 'agy-btn',
            type: 'button',
            onClick: () => {
              void reloadAll();
            },
          },
          [t('refresh')]
        ),
      ]),
      tabRow,
    ])
  );
  root.appendChild(errorBox);
  root.appendChild(formCard);
  root.appendChild(body);
  renderTab();
  void reloadAll();

  return root;
}

export interface SwarmBoardHandle {
  element: HTMLElement;
  destroy: () => void;
}

export function createSwarmBoardView(client: ConnectClient): SwarmBoardHandle {
  const root = el('div', { className: 'agy-view-scroll' });
  const sidecarsCard = el('div', { className: 'agy-card' });
  const errorBox = el('div');
  const abort = new AbortController();
  let disposed = false;
  let sidecars: SidecarSummary[] = [];

  const renderSidecars = (): void => {
    clear(sidecarsCard);
    if (sidecars.length === 0) {
      sidecarsCard.appendChild(
        el('div', { className: 'agy-empty-state' }, [
          el('strong', {}, [t('noActiveSwarm')]),
          el('p', { className: 'agy-muted' }, [
            'No active swarm or sidecar sessions are registered on this server.',
          ]),
        ])
      );
      return;
    }
    sidecarsCard.appendChild(el('h3', {}, ['Active Sidecars']));
    for (const sc of sidecars) {
      sidecarsCard.appendChild(
        el('div', { className: 'agy-row' }, [
          el('div', {}, [
            el('strong', {}, [sc.name ?? sc.id ?? '(sidecar)']),
            sc.url ? el('div', { className: 'agy-muted agy-mono' }, [sc.url]) : null,
          ]),
          el('span', { className: 'agy-brand-badge' }, [sc.status ?? 'registered']),
        ])
      );
    }
  };

  const loadSidecars = async (): Promise<void> => {
    clear(errorBox);
    try {
      const res = await client.getSidecars();
      if (disposed) return;
      sidecars = res.sidecars ?? [];
      renderSidecars();
    } catch (err) {
      if (disposed) return;
      errorBox.appendChild(
        el('div', { className: 'agy-error-banner' }, [
          err instanceof Error ? err.message : String(err),
        ])
      );
    }
  };

  root.appendChild(
    el('div', { className: 'agy-card' }, [
      el('div', { className: 'agy-row' }, [
        el('div', {}, [
          el('h2', {}, [t('openSwarmUi')]),
          el('div', { className: 'agy-muted agy-mono' }, ['sidecar://swarm/swarm_board']),
        ]),
        el(
          'button',
          {
            className: 'agy-btn',
            type: 'button',
            onClick: () => {
              void loadSidecars();
            },
          },
          [t('refresh')]
        ),
      ]),
    ])
  );
  root.appendChild(errorBox);
  root.appendChild(sidecarsCard);

  renderSidecars();
  void loadSidecars();

  void (async () => {
    try {
      for await (const frame of client.subscribeToSidecars(abort.signal)) {
        if (frame.endStream || disposed) break;
        sidecars = frame.payload.sidecars ?? [];
        renderSidecars();
      }
    } catch {
      // Stream closes cleanly on abort or disconnect.
    }
  })();

  return {
    element: root,
    destroy: () => {
      disposed = true;
      abort.abort();
    },
  };
}
