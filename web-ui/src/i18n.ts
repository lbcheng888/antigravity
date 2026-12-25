/**
 * Exact i18n subset from Antigravity 2.43.1 (`web-bundle-2.43.1/i18n/en.json`
 * and `zh-CN.json`), preserving original message IDs and placeholder syntax.
 */

export type Locale = 'en' | 'zh-CN';

interface MessageEntry {
  id: string;
  en: string;
  'zh-CN': string;
}

const MESSAGES = {
  turnNumber: {
    id: '1566130768706463701',
    en: 'Turn $TURN_NUMBER$',
    'zh-CN': '第 $TURN_NUMBER$ 轮',
  },
  chapterCommaTurns: {
    id: '6091080407144246870',
    en: '$CHAPTER_HEADING$, $TURN_COUNT$',
    'zh-CN': '$CHAPTER_HEADING$，$TURN_COUNT$',
  },
  chapterDotTurns: {
    id: '8098657862661050713',
    en: '$CHAPTER_HEADING$ · $TURN_COUNT$',
    'zh-CN': '$CHAPTER_HEADING$ · $TURN_COUNT$',
  },
  openSwarmUi: {
    id: '1669312866762993269',
    en: 'Open the Swarm UI',
    'zh-CN': '打开 Swarm UI',
  },
  browserSubagentViewer: {
    id: '1252340821582821325',
    en: 'Browser Subagent Viewer',
    'zh-CN': '浏览器子智能体查看器',
  },
  browserSplitViewDesc: {
    id: '4015780547729769198',
    en: 'Open and control tabs from your own Chrome with your sign-ins, security key, and Split View.',
    'zh-CN': '打开并控制您自己的 Chrome 中的标签页，使用您的登录状态、安全密钥和分屏视图。',
  },
  browserUrlPrompt: {
    id: '6737332830796389600',
    en: 'Enter a URL above to open a tab here, attach an open tab from this window, or place it side-by-side with Split View.',
    'zh-CN': '在上方输入 URL 即可在此打开标签页、关联此窗口中已打开的标签页，或使用分屏视图并排显示。',
  },
  computerWaitingApproval: {
    id: '1029043806992501477',
    en: 'Waiting for computer app access approval',
    'zh-CN': '等待计算机应用访问审批',
  },
  computerAllowlistDesc: {
    id: '8428472580090980684',
    en: 'Control which apps the agent can use without asking. Password managers, web browsers, system authentication prompts, and Terminal are always blocked.',
    'zh-CN': '控制智能体在无需询问的情况下可使用的应用。密码管理器、网页浏览器、系统身份验证提示和“终端”始终处于阻止状态。',
  },
  projectSettings: {
    id: '1307094245404506400',
    en: 'Project Settings',
    'zh-CN': '项目设置',
  },
  noSettingsMatch: {
    id: '1171212217345265632',
    en: 'No settings match $QUERY$',
    'zh-CN': '未找到与 $QUERY$ 匹配的设置',
  },
  customizations: {
    id: '2892827040344319988',
    en: 'Customizations',
    'zh-CN': '自定义项',
  },
  settings: {
    id: '1696448948418976812',
    en: 'Settings',
    'zh-CN': '设置',
  },
  bundles: {
    id: '1277375380996010962',
    en: 'Bundles',
    'zh-CN': '组合包',
  },
  feeds: {
    id: '7839036542473312368',
    en: 'Feeds',
    'zh-CN': '动态',
  },
  terminal: {
    id: '1588250025022252360',
    en: 'Terminal',
    'zh-CN': '终端',
  },
  artifacts: {
    id: '4004168909319351107',
    en: 'Artifacts',
    'zh-CN': '产物',
  },
  plan: {
    id: '5216873847392161495',
    en: 'Plan',
    'zh-CN': '方案',
  },
  proceedWithPlan: {
    id: '3172388228203559141',
    en: 'Proceed with Plan',
    'zh-CN': '继续执行计划',
  },
  browser: {
    id: '1189634005266912311',
    en: 'Browser',
    'zh-CN': '浏览器',
  },
  computerUse: {
    id: '2911084723948437521',
    en: 'Computer Use',
    'zh-CN': '计算机使用',
  },
  newConversation: {
    id: '163189672814572436',
    en: 'New Conversation',
    'zh-CN': '发起新对话',
  },
  conversations: {
    id: '2361847229436199428',
    en: 'Conversations',
    'zh-CN': '对话',
  },
  refresh: {
    id: '192619876551605844',
    en: 'Refresh',
    'zh-CN': '刷新',
  },
  cancel: {
    id: '1337287345092553463',
    en: 'Cancel',
    'zh-CN': '取消',
  },
  theme: {
    id: '1345573038734947887',
    en: 'Theme',
    'zh-CN': '主题',
  },
  darkTheme: {
    id: '2546479648728364936',
    en: 'Dark Theme',
    'zh-CN': '深色主题',
  },
  light: {
    id: '3052589015283040603',
    en: 'Light',
    'zh-CN': '浅色',
  },
  language: {
    id: '1116840515626027528',
    en: 'Language',
    'zh-CN': '语言',
  },
  mcpServers: {
    id: '4169860853111981026',
    en: 'MCP Servers',
    'zh-CN': 'MCP 服务器',
  },
  plugins: {
    id: '1196853915853234930',
    en: 'Plugins',
    'zh-CN': '插件',
  },
  retry: {
    id: '1222031105569584800',
    en: 'Retry',
    'zh-CN': '重试',
  },
  thisComputer: {
    id: '1954632049140586181',
    en: 'This Computer',
    'zh-CN': '此计算机',
  },
  sendReply: {
    id: '1211509943544619201',
    en: 'Send reply',
    'zh-CN': '发送回复',
  },
  projects: {
    id: 'projects_label',
    en: 'Projects',
    'zh-CN': '项目',
  },
  newProject: {
    id: 'new_project_label',
    en: 'New Project',
    'zh-CN': '新建项目',
  },
  rename: {
    id: 'rename_label',
    en: 'Rename',
    'zh-CN': '重命名',
  },
  deleteLabel: {
    id: 'delete_label',
    en: 'Delete',
    'zh-CN': '删除',
  },
  save: {
    id: 'save_label',
    en: 'Save',
    'zh-CN': '保存',
  },
  saved: {
    id: 'saved_label',
    en: 'Saved',
    'zh-CN': '已保存',
  },
  model: {
    id: 'model_label',
    en: 'Model',
    'zh-CN': '模型',
  },
  quota: {
    id: 'quota_label',
    en: 'Quota',
    'zh-CN': '配额',
  },
  skills: {
    id: 'skills_label',
    en: 'Skills',
    'zh-CN': '技能',
  },
  rules: {
    id: 'rules_label',
    en: 'Rules',
    'zh-CN': '规则',
  },
  workflows: {
    id: 'workflows_label',
    en: 'Workflows',
    'zh-CN': '工作流',
  },
  noActiveSwarm: {
    id: 'no_active_swarm',
    en: 'No active swarm',
    'zh-CN': '当前无活跃 Swarm',
  },
  mode: {
    id: 'mode_label',
    en: 'Mode',
    'zh-CN': '模式',
  },
  modeDefault: {
    id: 'mode_default_label',
    en: 'Default',
    'zh-CN': '默认',
  },
  modePlan: {
    id: 'mode_plan_label',
    en: 'Plan',
    'zh-CN': '方案',
  },
  modeAcceptEdits: {
    id: 'mode_accept_edits_label',
    en: 'Accept Edits',
    'zh-CN': '接受编辑',
  },
  stop: {
    id: 'stop_label',
    en: 'Stop',
    'zh-CN': '停止',
  },
  stopping: {
    id: 'stopping_label',
    en: 'Stopping…',
    'zh-CN': '正在停止…',
  },
  thinking: {
    id: 'thinking_label',
    en: 'Thinking',
    'zh-CN': '思考过程',
  },
  toolCalls: {
    id: 'tool_calls_label',
    en: 'Tool Calls',
    'zh-CN': '工具调用',
  },
  toolError: {
    id: 'tool_error_label',
    en: 'Error',
    'zh-CN': '错误',
  },
  permissionRequired: {
    id: 'permission_required_label',
    en: 'Permission Required',
    'zh-CN': '需要权限审批',
  },
  allow: {
    id: 'allow_label',
    en: 'Allow',
    'zh-CN': '允许',
  },
  deny: {
    id: 'deny_label',
    en: 'Deny',
    'zh-CN': '拒绝',
  },
  streaming: {
    id: 'streaming_label',
    en: 'Streaming…',
    'zh-CN': '生成中…',
  },
} satisfies Record<string, MessageEntry>;

export type MessageKey = keyof typeof MESSAGES;

let currentLocale: Locale = 'en';

export function normalizeLocale(input: string | undefined): Locale {
  if (!input) return 'en';
  const low = input.toLowerCase();
  if (low === 'zh' || low.startsWith('zh-cn') || low.startsWith('zh_cn')) {
    return 'zh-CN';
  }
  return 'en';
}

export function setLocale(locale: Locale): void {
  currentLocale = locale;
  document.documentElement.lang = locale;
}

export function getLocale(): Locale {
  return currentLocale;
}

export function t(key: MessageKey, vars?: Record<string, string | number>): string {
  let msg = MESSAGES[key][currentLocale];
  if (vars) {
    for (const [k, v] of Object.entries(vars)) {
      msg = msg.replaceAll(`$${k}$`, String(v));
    }
  }
  return msg;
}
