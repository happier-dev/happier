import type { IconName } from '@/components/ui/icons/Icon';
import type {
  MarkdownEditorCommand,
  MarkdownSelectionState,
} from '@/components/ui/markdown/editor/markdownEditorTypes';
import { t } from '@/text';

/**
 * The rich editor's formatting commands: one list that every formatting surface reads (the toolbar
 * chips, the selection bubble's marks and its block-type menu). A surface picks by `group`; it never
 * keeps its own list.
 *
 * - `block`: what the current line is (heading, list, quote, code block). Running the active one again
 *   returns the line to text.
 * - `mark`: inline formatting of the selection.
 * - `insert`: inserts something new (the divider).
 */
export type MarkdownFormattingCommandGroup = 'block' | 'mark' | 'insert';

export type MarkdownFormattingCommand = Readonly<{
  id: string;
  group: MarkdownFormattingCommandGroup;
  icon: IconName;
  label: string;
  command: MarkdownEditorCommand;
  isActive: (state: MarkdownSelectionState) => boolean;
  /** Disambiguates H1/H2/H3, which share a glyph. */
  badge?: string;
}>;

/** What a formatting surface shows before the editor reports its selection. */
export const MARKDOWN_IDLE_SELECTION_STATE: MarkdownSelectionState = Object.freeze({
    marks: Object.freeze({ bold: false, italic: false, strike: false, code: false }),
    blockType: 'paragraph',
    isLinkActive: false,
    canUndo: false,
    canRedo: false,
});

/** In the toolbar's order. Labels resolve at call time so a language change reaches the next build. */
export function buildMarkdownFormattingCommands(): readonly MarkdownFormattingCommand[] {
  return [
    {
      id: 'heading1',
      group: 'block',
      icon: 'text-h',
      label: t('markdownEditorToolbar.heading1'),
      command: { kind: 'setHeading', level: 1 },
      isActive: (s) => s.blockType === 'heading1',
      badge: '1',
    },
    {
      id: 'heading2',
      group: 'block',
      icon: 'text-h',
      label: t('markdownEditorToolbar.heading2'),
      command: { kind: 'setHeading', level: 2 },
      isActive: (s) => s.blockType === 'heading2',
      badge: '2',
    },
    {
      id: 'heading3',
      group: 'block',
      icon: 'text-h',
      label: t('markdownEditorToolbar.heading3'),
      command: { kind: 'setHeading', level: 3 },
      isActive: (s) => s.blockType === 'heading3',
      badge: '3',
    },
    {
      id: 'bold',
      group: 'mark',
      icon: 'text-b',
      label: t('markdownEditorToolbar.bold'),
      command: { kind: 'toggleBold' },
      isActive: (s) => s.marks.bold,
    },
    {
      id: 'italic',
      group: 'mark',
      icon: 'text-italic',
      label: t('markdownEditorToolbar.italic'),
      command: { kind: 'toggleItalic' },
      isActive: (s) => s.marks.italic,
    },
    {
      id: 'strike',
      group: 'mark',
      icon: 'text-strikethrough',
      label: t('markdownEditorToolbar.strikethrough'),
      command: { kind: 'toggleStrike' },
      isActive: (s) => s.marks.strike,
    },
    {
      id: 'code',
      group: 'mark',
      icon: 'code',
      label: t('markdownEditorToolbar.code'),
      command: { kind: 'toggleCode' },
      isActive: (s) => s.marks.code,
    },
    {
      id: 'bulletList',
      group: 'block',
      icon: 'list-bullets',
      label: t('markdownEditorToolbar.bulletList'),
      command: { kind: 'toggleBulletList' },
      isActive: (s) => s.blockType === 'bulletList',
    },
    {
      id: 'orderedList',
      group: 'block',
      icon: 'list-numbers',
      label: t('markdownEditorToolbar.orderedList'),
      command: { kind: 'toggleOrderedList' },
      isActive: (s) => s.blockType === 'orderedList',
    },
    {
      id: 'taskList',
      group: 'block',
      icon: 'list-checks',
      label: t('markdownEditorToolbar.taskList'),
      command: { kind: 'toggleTaskList' },
      isActive: (s) => s.blockType === 'taskList',
    },
    {
      id: 'blockquote',
      group: 'block',
      icon: 'quotes',
      label: t('markdownEditorToolbar.blockquote'),
      command: { kind: 'toggleBlockquote' },
      isActive: (s) => s.blockType === 'blockquote',
    },
    {
      id: 'codeBlock',
      group: 'block',
      icon: 'file-code',
      label: t('markdownEditorToolbar.codeBlock'),
      command: { kind: 'toggleCodeBlock' },
      isActive: (s) => s.blockType === 'codeBlock',
    },
    {
      id: 'horizontalRule',
      group: 'insert',
      icon: 'minus',
      label: t('markdownEditorToolbar.horizontalRule'),
      command: { kind: 'setHorizontalRule' },
      isActive: () => false,
    },
  ];
}

/**
 * The command that returns the current line to text: the active block's own toggle (the editor turns a
 * heading, list, quote or code block back into a paragraph when it runs again). `null` on a text line.
 */
export function resolveMarkdownTextBlockCommand(
  commands: readonly MarkdownFormattingCommand[],
  state: MarkdownSelectionState,
): MarkdownEditorCommand | null {
  const active = commands.find(
    (entry) => entry.group === 'block' && entry.isActive(state),
  );
  return active ? active.command : null;
}
