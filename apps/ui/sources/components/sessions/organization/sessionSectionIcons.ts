import type { IconName } from '@/components/ui/icons/Icon';

/** A section without a chosen icon leads with the section lines (lab `lsSection`). */
export const SESSION_SECTION_DEFAULT_ICON: IconName = 'list';

/**
 * The icons a person can give a section (lab `clsections:custom`, Change icon). The stored value is a
 * free string an Action may also write; only names from this set are drawn, anything else keeps the
 * default lines.
 */
export const SESSION_SECTION_ICON_CHOICES: readonly IconName[] = [
  'list',
  'rocket',
  'eye',
  'star',
  'flag',
  'bug',
  'lightning',
  'target',
  'flask',
  'book',
  'heart',
  'sparkle',
];

/** A folder (one level or more below a Section, or a Project's folder) draws the folder glyph (lab fFolders). */
export const SESSION_FOLDER_ICON: IconName = 'folder';

/** A Section draws its chosen icon; a folder takes no icon of its own and always draws the folder glyph. */
export function resolveSessionSectionIcon(
  icon: string | null | undefined,
  options?: Readonly<{ folder?: boolean }>,
): IconName {
  if (options?.folder === true) return SESSION_FOLDER_ICON;
  return SESSION_SECTION_ICON_CHOICES.find((choice) => choice === icon) ?? SESSION_SECTION_DEFAULT_ICON;
}
