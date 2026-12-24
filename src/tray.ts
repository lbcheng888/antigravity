import {
  app,
  Menu,
  MenuItem,
  type MenuItemConstructorOptions,
  nativeImage,
  Tray,
} from 'electron';
import * as path from 'path';
import { getAppIconPath, isMacOS } from './utils';

// Keep tray as a global variable to prevent it from being garbage collected.
let tray: Tray | null = null;
let contextMenu: Menu | null = null;
/** Items of the computer-use section at the top of the menu (P0-2). */
let computerSection: Array<MenuItemConstructorOptions | MenuItem> = [];
/** The title set before the tray existed (applied by createTray). */
let pendingTitle = '';
let lastAgentCount: number | null = null;

function formatRunningAgentsLabel(count: number): string {
  return (
    (count > 0 ? `${count}` : 'No') +
    ' agent' +
    (count === 1 ? '' : 's') +
    ' running'
  );
}

function formatTrayToolTip(title: string): string {
  const base = app.getName();
  return title ? `${base} (${title})` : base;
}

/**
 * Whether the Hub system tray icon should be shown. On Windows,
 * `RUN_IN_BACKGROUND` defaults to `false`, so an active computer-use tray
 * keeps the icon mounted without altering `window-all-closed` quit behavior.
 */
export function shouldShowTray(
  runInBackground: boolean,
  computerTrayActive: boolean,
  platform: NodeJS.Platform | string = process.platform,
): boolean {
  return runInBackground || (platform === 'win32' && computerTrayActive);
}

/**
 * Creates a system tray icon with a context menu to focus a window or quit the app.
 *
 * For macOS it uses a template image to automatically handle light/dark mode.
 * Windows uses the multi-DPI `.ico` mark and Linux uses the PNG app icon.
 */
export function createTray(
  actions: Array<MenuItemConstructorOptions | MenuItem>,
  onClick?: () => void,
): void {
  destroyTray();
  // On macOS use a template image (auto-inverts for dark/light menu bar).
  // Otherwise use a full-color icon since template images are unsupported
  // and a solid-black glyph can be invisible on dark panels.
  const iconPath = isMacOS()
    ? path.join(__dirname, '..', 'trayTemplate.png')
    : getAppIconPath();
  const icon = nativeImage.createFromPath(iconPath);
  if (isMacOS()) {
    icon.setTemplateImage(true);
  }
  tray = new Tray(icon);
  tray.setToolTip(
    !isMacOS() && pendingTitle ? formatTrayToolTip(pendingTitle) : app.getName(),
  );
  contextMenu = Menu.buildFromTemplate(actions);
  if (computerSection.length > 0) {
    contextMenu = withSection(contextMenu, computerSection, 0);
  }
  if (lastAgentCount !== null) {
    const countItem = contextMenu.items?.find(
      (item) => item.id === 'running-agents',
    );
    if (countItem) {
      countItem.label = formatRunningAgentsLabel(lastAgentCount);
    }
  }
  tray.setContextMenu(contextMenu);
  if (pendingTitle && isMacOS()) {
    tray.setTitle(pendingTitle);
  }
  if (onClick && !isMacOS()) {
    tray.on('click', onClick);
  }
}

/**
 * Destroys the system tray icon if one is currently active.
 */
export function destroyTray(): void {
  if (tray) {
    tray.destroy();
    tray = null;
  }
  contextMenu = null;
}

/**
 * Inserts an item into the existing tray context menu at `position`.
 * Used for items only known asynchronously (e.g. the WSL distro list).
 */
export function insertTrayMenuItem(
  position: number,
  options: MenuItemConstructorOptions,
): void {
  if (!tray || !contextMenu) {
    return;
  }
  const offset = computerSection.length > 0 ? computerSection.length + 1 : 0;
  contextMenu.insert(
    Math.min(offset + position, contextMenu.items.length),
    new MenuItem(options),
  );
  // Re-set the menu so the tray picks up the change.
  tray.setContextMenu(contextMenu);
}

/**
 * Updates the active agents count in the tray menu.
 */
export function updateTrayAgentCount(count: number): void {
  lastAgentCount = count;
  if (tray && contextMenu) {
    const countItem = contextMenu.items.find(
      (item) => item.id === 'running-agents',
    );
    if (countItem) {
      countItem.label = formatRunningAgentsLabel(count);
      tray.setContextMenu(contextMenu);
    }
  }
}

/**
 * `menu` with its first `oldCount` items (the previous computer-use section
 * and its separator) replaced by `section` and a separator.
 */
function withSection(
  menu: Menu,
  section: Array<MenuItemConstructorOptions | MenuItem>,
  oldCount: number,
): Menu {
  const rest = menu.items.slice(oldCount);
  const head: Array<MenuItemConstructorOptions | MenuItem> =
    section.length > 0 ? [...section, { type: 'separator' }] : [];
  return Menu.buildFromTemplate([...head, ...rest]);
}

/**
 * Sets the computer-use section at the top of the tray menu (P0-2), or
 * removes it with an empty list. Kept for a tray created later.
 */
export function setTrayComputerSection(
  section: Array<MenuItemConstructorOptions | MenuItem>,
): void {
  const oldCount = computerSection.length > 0 ? computerSection.length + 1 : 0;
  if (!tray || !contextMenu) {
    computerSection = section;
    return;
  }
  const nextMenu = withSection(contextMenu, section, oldCount);
  tray.setContextMenu(nextMenu);
  contextMenu = nextMenu;
  computerSection = section;
}

/**
 * The status item's indicator text (P0-2's agent count / attention badge):
 * shown next to the icon on macOS and in the tray tooltip on Windows/Linux.
 * '' removes it. Kept for a tray created later.
 */
export function setTrayTitle(title: string): void {
  pendingTitle = title;
  if (!tray) {
    return;
  }
  if (isMacOS()) {
    tray.setTitle(title);
  } else {
    tray.setToolTip(formatTrayToolTip(title));
  }
}
