import type { ActionId } from '../actionIds.js';

/** What a page may ask of the App around it: show something, or hand the person a link or text. None of it answers with Account content. */
export const FOREIGN_PAGE_APP_ACTION_IDS = [
  'workspace.tabs.open', 'workspace.tabs.activate', 'workspace.tabs.close', 'workspace.groups.focus', 'workspace.resize',
  'links.openExternal', 'clipboard.write',
] as const satisfies readonly ActionId[];
