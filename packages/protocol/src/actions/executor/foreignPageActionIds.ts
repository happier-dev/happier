import type { ActionId } from '../actionIds.js';

/** Marks the refusal of `foreignPageRefusal.ts` in a failure's details. Kept here so that schemas can name it without loading the rule. */
export const FOREIGN_PAGE_REFUSAL_CAUSE = 'page_from_other_computer';

/** What a page may ask of the App around it: show something, or hand the person a link or text. None of it answers with Account content. */
export const FOREIGN_PAGE_APP_ACTION_IDS = [
  'workspace.tabs.open', 'workspace.tabs.activate', 'workspace.tabs.close', 'workspace.groups.focus', 'workspace.resize',
  'links.openExternal', 'clipboard.write',
] as const satisfies readonly ActionId[];
