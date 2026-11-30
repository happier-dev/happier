import type { KeyboardCommandId } from './types';

/**
 * The part of the app a keyboard command acts on. Settings → Keyboard shortcuts, the shortcuts sheet and the
 * website's shortcut list all group commands by this one owner. It stays free of React Native imports so
 * build-time consumers (apps/website/scripts/generate-actions-catalog.mjs) can load it.
 */
export type KeyboardShortcutCommandGroupId =
  | 'general'
  | 'panes'
  | 'sessions'
  | 'composer'
  | 'transcript'
  | 'splitView'
  | 'browser'
  | 'review'
  | 'terminal'
  | 'search'
  | 'files'
  | 'code'
  | 'annotate';

export const KEYBOARD_SHORTCUT_COMMAND_GROUP_ORDER: readonly KeyboardShortcutCommandGroupId[] =
  [
    'general',
    'panes',
    'sessions',
    'composer',
    'transcript',
    'review',
    'splitView',
    'browser',
    'terminal',
    'search',
    'files',
    'code',
    'annotate',
  ];

/** Translation key of each group's heading. */
export const KEYBOARD_COMMAND_GROUP_TITLE_KEYS = {
  annotate: 'settingsKeyboard.commands.annotationGroup',
  panes: 'settingsKeyboard.paneGroups.panes',
  terminal: 'settingsKeyboard.paneGroups.terminal',
  search: 'settingsKeyboard.paneGroups.search',
  files: 'settingsKeyboard.paneGroups.files',
  code: 'settingsKeyboard.paneGroups.code',
  review: 'settingsKeyboard.groupReview',
  general: 'settingsKeyboard.groupApp',
  sessions: 'settingsKeyboard.groupSessions',
  composer: 'settingsKeyboard.groupComposer',
  transcript: 'settingsKeyboard.groupTranscript',
  splitView: 'settingsKeyboard.groupSplitView',
  browser: 'settingsKeyboard.groupBrowser',
} as const satisfies Readonly<Record<KeyboardShortcutCommandGroupId, string>>;

/** Commands are grouped by their id's area; anything new and unrecognised lands under General. */
export function resolveKeyboardShortcutCommandGroupId(
  commandId: KeyboardCommandId,
): KeyboardShortcutCommandGroupId {
  if (commandId === 'session.model.choose') return 'composer';
  if (commandId.startsWith('session.action:')) return 'sessions';
  if (commandId.startsWith('annotation.') || commandId === 'media.annotate')
    return 'annotate';
  if (
    commandId.startsWith('review.') ||
    commandId === 'editor.selection.ask' ||
    commandId === 'files.track.toggle' ||
    commandId === 'file.blame.toggle'
  )
    return 'review';
  const area = commandId.split('.')[0];
  switch (area) {
    case 'shell':
    case 'panes':
      return 'panes';
    case 'terminal':
      return 'terminal';
    case 'find':
    case 'search':
      return 'search';
    case 'files':
    case 'media':
      return 'files';
    case 'code':
      return 'code';
    case 'session':
    case 'sessions':
    case 'sessionList':
      return 'sessions';
    case 'composer':
    case 'mode':
    case 'permission':
      return 'composer';
    case 'transcript':
      return 'transcript';
    case 'workspace':
      return 'splitView';
    case 'browser':
      return 'browser';
    default:
      return 'general';
  }
}
