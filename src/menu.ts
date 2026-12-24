import {
  app,
  Menu,
  MenuItem,
  type MenuItemConstructorOptions,
  shell,
  type WebContents,
  webContents,
} from 'electron';
import * as path from 'path';
import { getActiveLsPort } from './authBootstrap';
import { WINDOW_ORIGIN } from './constants';
import {
  createWindow,
  getHubWebContents,
  isMacOS,
  resolveCurrentHubUrl,
} from './utils';
import { MenuUpdateStep, updateActions } from './updater';
import {
  getActiveWslDistro,
  isWslAvailable,
  listWslDistros,
  persistWslDistro,
  WSL_STATE_FILE,
  type WslDistro,
} from './wsl';
import {
  configureDebugConsoleMenu,
  isDebugConsoleEnabled,
} from './debugConsole';
import {
  applyHubWindowZoom,
  type HubZoomAction,
  resolveTargetHubWindow,
} from './hubZoom';

interface HubZoomMenuItemOptions {
  id: string;
  label: string;
  accelerator: string;
  action: HubZoomAction;
  enabled?: boolean;
  visible?: boolean;
  acceleratorWorksWhenHidden?: boolean;
}

interface MenuWithInternals extends Menu {
  clear?: () => void;
  commandsMap?: Record<string, unknown>;
}

function createHubZoomMenuItem(options: HubZoomMenuItemOptions): MenuItem {
  return new MenuItem({
    id: options.id,
    label: options.label,
    accelerator: options.accelerator,
    enabled: options.enabled ?? true,
    visible: options.visible ?? true,
    ...(options.acceleratorWorksWhenHidden !== undefined
      ? { acceleratorWorksWhenHidden: options.acceleratorWorksWhenHidden }
      : {}),
    click: (_menuItem, focusedWindow) => {
      void applyHubWindowZoom(
        resolveTargetHubWindow(focusedWindow),
        options.action,
      ).catch(() => undefined);
    },
  });
}

/**
 * Toggle Developer Tools for the Hub page itself. Electron's built-in role
 * toggles the focused WebContents, which can be a <webview> guest (an MCP App
 * view, a built-in browser tab) even when the user never clicked into it.
 */
function createHubToggleDevToolsMenuItem(item: MenuItem): MenuItem {
  return new MenuItem({
    id: 'hub-toggle-devtools',
    label: item.label || 'Toggle Developer Tools',
    accelerator:
      item.accelerator || (isMacOS() ? 'Alt+Command+I' : 'Ctrl+Shift+I'),
    enabled: item.enabled,
    visible: item.visible,
    click: (_menuItem, focusedWindow) => {
      const contents = getHubWebContents(resolveTargetHubWindow(focusedWindow));
      if (contents && !contents.isDestroyed?.()) {
        contents.toggleDevTools();
      }
    },
  });
}

type PageCommand =
  | 'undo'
  | 'redo'
  | 'cut'
  | 'copy'
  | 'paste'
  | 'pasteAndMatchStyle'
  | 'delete'
  | 'selectAll'
  | 'reload'
  | 'reloadIgnoringCache';

/** Built-in (lower-cased) roles replaced by {@link createPageCommandMenuItem}. */
const PAGE_COMMAND_ROLES: Record<string, PageCommand> = {
  undo: 'undo',
  redo: 'redo',
  cut: 'cut',
  copy: 'copy',
  paste: 'paste',
  pasteandmatchstyle: 'pasteAndMatchStyle',
  delete: 'delete',
  selectall: 'selectAll',
  reload: 'reload',
  forcereload: 'reloadIgnoringCache',
};

/**
 * Resolves the WebContents a page command should run on.
 *
 * Electron's built-in roles use `webContents.getFocusedWebContents()`, and a
 * `<webview>` guest reports focus whenever its embedder is focused, so the
 * roles hit an MCP App guest even while the user types in the Hub page. A
 * guest is therefore mapped to its embedder: Chromium routes editing commands
 * on the embedder to the frame that really has focus, which is still the guest
 * when the user is working inside it. Other WebContents (DevTools, built-in
 * browser tabs) keep receiving the command themselves.
 */
export function resolvePageCommandTarget(
  focusedWindow?: unknown,
): WebContents | undefined {
  let contents: WebContents | undefined | null =
    webContents.getFocusedWebContents?.();
  // Getters on a destroyed WebContents can throw, so check before each read.
  while (
    contents &&
    !contents.isDestroyed?.() &&
    contents.getType?.() === 'webview'
  ) {
    contents = contents.hostWebContents;
  }
  if (contents && !contents.isDestroyed?.()) {
    return contents;
  }
  const hub = getHubWebContents(resolveTargetHubWindow(focusedWindow as never));
  return hub && !hub.isDestroyed?.() ? hub : undefined;
}

function createPageCommandMenuItem(
  item: MenuItem,
  command: PageCommand,
): MenuItem {
  return new MenuItem({
    ...(item.id ? { id: item.id } : {}),
    label: item.label,
    ...(item.accelerator ? { accelerator: item.accelerator } : {}),
    enabled: item.enabled,
    visible: item.visible,
    click: (_menuItem, focusedWindow) => {
      resolvePageCommandTarget(focusedWindow)?.[command]();
    },
  });
}

/**
 * Re-populates `submenu` with `nextItems`. `Menu.prototype.clear` clears the
 * native C++ MenuModel without emptying the JS `items` / `commandsMap` mirrors,
 * so both are reset before re-inserting.
 */
function replaceSubmenuItems(submenu: Menu, nextItems: MenuItem[]): void {
  const submenuWithInternals = submenu as MenuWithInternals;
  if (
    typeof submenuWithInternals.clear === 'function' &&
    typeof submenu.insert === 'function'
  ) {
    submenuWithInternals.clear();
    submenu.items.length = 0;
    if (submenuWithInternals.commandsMap) {
      submenuWithInternals.commandsMap = {};
    }
    nextItems.forEach((nextItem, index) => {
      submenu.insert(index, nextItem);
    });
  } else {
    submenu.items.splice(0, submenu.items.length, ...nextItems);
  }
}

/** Replaces the Edit menu's page-targeting roles; see resolvePageCommandTarget. */
function configureEditMenu(appMenu: Menu): void {
  const editSubmenu = appMenu.items?.find(
    (item) => item.label === 'Edit',
  )?.submenu;
  if (!editSubmenu || !Array.isArray(editSubmenu.items)) {
    return;
  }
  const commandFor = (item: MenuItem): PageCommand | undefined => {
    const role = item.role?.toLowerCase();
    return role ? PAGE_COMMAND_ROLES[role] : undefined;
  };
  if (!editSubmenu.items.some(commandFor)) {
    return;
  }
  replaceSubmenuItems(
    editSubmenu,
    editSubmenu.items.map((item) => {
      const command = commandFor(item);
      return command ? createPageCommandMenuItem(item, command) : item;
    }),
  );
}

function configureViewZoomMenu(appMenu: Menu): void {
  const viewMenuItem = appMenu.items?.find((item) => item.label === 'View');
  const viewSubmenu = viewMenuItem?.submenu;
  if (!viewSubmenu || !Array.isArray(viewSubmenu.items)) {
    return;
  }
  // In packaged builds configureDebugConsoleMenu hides the built-in DevTools
  // item, so it is only replaced where DevTools is enabled.
  const replaceDevTools = isDebugConsoleEnabled();
  const hasBuiltInRole = viewSubmenu.items.some((item) => {
    const role = item.role?.toLowerCase();
    return (
      role === 'resetzoom' ||
      role === 'zoomin' ||
      role === 'zoomout' ||
      role === 'reload' ||
      role === 'forcereload' ||
      (replaceDevTools && role === 'toggledevtools')
    );
  });
  if (!hasBuiltInRole) {
    return;
  }
  const nextItems: MenuItem[] = [];
  for (const item of viewSubmenu.items) {
    const role = item.role?.toLowerCase();
    if (role === 'resetzoom') {
      nextItems.push(
        createHubZoomMenuItem({
          id: 'hub-reset-zoom',
          label: item.label || 'Actual Size',
          accelerator: item.accelerator || 'CmdOrCtrl+0',
          action: 'reset',
          enabled: item.enabled,
          visible: item.visible,
        }),
      );
    } else if (role === 'zoomin') {
      nextItems.push(
        createHubZoomMenuItem({
          id: 'hub-zoom-in',
          label: item.label || 'Zoom In',
          accelerator: item.accelerator || 'CmdOrCtrl+Plus',
          action: 'in',
          enabled: item.enabled,
          visible: item.visible,
        }),
        // Electron's default `CommandOrControl+Plus` only matches shifted `+`
        // on Linux/Windows; register a hidden `CmdOrCtrl+=` alias so unshifted
        // `Ctrl+=` / `Cmd+=` zooms the Hub UI without duplicating the menu row.
        createHubZoomMenuItem({
          id: 'hub-zoom-in-equal',
          label: 'Zoom In',
          accelerator: 'CmdOrCtrl+=',
          action: 'in',
          enabled: item.enabled,
          visible: false,
          acceleratorWorksWhenHidden: true,
        }),
      );
    } else if (role === 'zoomout') {
      nextItems.push(
        createHubZoomMenuItem({
          id: 'hub-zoom-out',
          label: item.label || 'Zoom Out',
          accelerator: item.accelerator || 'CmdOrCtrl+-',
          action: 'out',
          enabled: item.enabled,
          visible: item.visible,
        }),
      );
    } else if (role === 'reload' || role === 'forcereload') {
      nextItems.push(createPageCommandMenuItem(item, PAGE_COMMAND_ROLES[role]));
    } else if (replaceDevTools && role === 'toggledevtools') {
      nextItems.push(createHubToggleDevToolsMenuItem(item));
    } else {
      nextItems.push(item);
    }
  }
  replaceSubmenuItems(viewSubmenu, nextItems);
}

/**
 * Applies modifications to the default application menu.
 */
export function setupApplicationMenu(url: string): void {
  const menu = Menu.getApplicationMenu();
  if (!menu) {
    return;
  }
  // Adds a "New Window" item to the top of the existing File menu.
  addItemToSubmenu(
    menu,
    'File',
    0,
    new MenuItem({
      label: 'New Window',
      accelerator: 'CmdOrCtrl+Shift+N',
      click: () => {
        if (
          !process.env.DEV_URL &&
          url.startsWith(`${WINDOW_ORIGIN}:`) &&
          typeof getActiveLsPort === 'function' &&
          getActiveLsPort() <= 0
        ) {
          return;
        }
        const targetUrl =
          typeof resolveCurrentHubUrl === 'function'
            ? resolveCurrentHubUrl(url)
            : url;
        createWindow(targetUrl, undefined, { cascade: true });
      },
    }),
  );
  // Add "Check for Updates" to the application menu on macOS.
  if (isMacOS()) {
    const appSubmenu = menu.items[0]?.submenu;
    if (appSubmenu) {
      appSubmenu.insert(
        1,
        new MenuItem({
          id: 'check-for-updates',
          label: MenuUpdateStep.CheckForUpdates,
          click: (menuItem) => {
            const action = updateActions[menuItem.label as MenuUpdateStep];
            action?.();
          },
        }),
      );
    }
  }
  // Adds Docs to the Help menu.
  addItemToSubmenu(
    menu,
    'Help',
    0,
    new MenuItem({
      label: 'Docs',
      click: async () => {
        await shell.openExternal('https://antigravity.google/docs');
      },
    }),
  );
  // On macOS, Electron maps built-in Edit roles (`copy`, `paste`, `undo`, etc.)
  // to Cocoa First Responder selectors rather than calling
  // `webContents.getFocusedWebContents()`. Leaving them intact keeps
  // Cmd+C/V/X/A/Z working in native AppKit panels (About dialog, Open/Save
  // pickers) while Chromium's `RenderWidgetHostViewCocoa` still routes edits
  // to the focused frame in Hub windows.
  if (!isMacOS()) {
    configureEditMenu(menu);
  }
  configureViewZoomMenu(menu);
  configureDebugConsoleMenu(menu);
  // Re-apply the menu so the change takes effect.
  Menu.setApplicationMenu(menu);
  // Asynchronously adds "Connect to WSL" (Windows only, when WSL is present).
  void addWslConnectMenu(menu);
}

/**
 * Builds a "Connect to WSL" submenu of installed distros (null when WSL
 * isn't applicable); selecting one relaunches the app connected to it.
 */
export async function wslConnectMenuTemplate(): Promise<MenuItemConstructorOptions | null> {
  if (!isWslAvailable()) {
    return null;
  }
  let distros: WslDistro[];
  try {
    distros = await listWslDistros();
  } catch (err: unknown) {
    console.error('Failed to list WSL distros:', err);
    return null;
  }
  if (distros.length === 0) {
    return null;
  }
  const active = getActiveWslDistro();
  const submenu: MenuItemConstructorOptions[] = distros.map((d) => ({
    label: d.name,
    type: 'checkbox',
    checked: d.name === active,
    click: () => relaunchWithWslDistro(d.name),
  }));
  return { label: 'Connect to WSL', submenu };
}

/** "Reopen Locally" item leaving WSL mode, or null when already local. */
export function wslReopenLocallyTemplate(): MenuItemConstructorOptions | null {
  if (!getActiveWslDistro()) {
    return null;
  }
  return { label: 'Reopen Locally', click: () => relaunchWithWslDistro('') };
}

/** Adds the WSL items to the File menu. */
async function addWslConnectMenu(menu: Menu): Promise<void> {
  const template = await wslConnectMenuTemplate();
  if (!template) {
    return;
  }
  addItemToSubmenu(menu, 'File', 1, new MenuItem(template));
  // Local mode is not a WSL distro, so "Reopen Locally" is a sibling item
  // rather than an entry in the distro submenu.
  const reopen = wslReopenLocallyTemplate();
  if (reopen) {
    addItemToSubmenu(menu, 'File', 2, new MenuItem(reopen));
  }
  Menu.setApplicationMenu(menu);
}

/** Relaunches the app connected to `distro` ('' = local mode). */
export function relaunchWithWslDistro(distro: string): void {
  if (distro === getActiveWslDistro()) {
    return;
  }
  // Persist so the choice survives relaunches that drop command-line switches.
  persistWslDistro(
    path.join(app.getPath('userData'), WSL_STATE_FILE),
    distro,
  );
  const args = process.argv
    .slice(1)
    .filter((a) => !a.startsWith('--wsl-distro'));
  if (distro) {
    args.push(`--wsl-distro=${distro}`);
  }
  app.relaunch({ args });
  app.quit();
}

/**
 * Adds a menu item to a submenu of the main application menu.
 */
function addItemToSubmenu(
  appMenu: Menu,
  submenuLabel: string,
  position: number,
  item: MenuItem,
): void {
  const submenuItem = appMenu.items.find((item) => item.label === submenuLabel);
  if (!submenuItem?.submenu) {
    return;
  }
  submenuItem.submenu.insert(position, item);
}
