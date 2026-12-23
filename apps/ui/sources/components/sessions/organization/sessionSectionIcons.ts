import { SECTION_AND_CREW_ICON_TOKENS_V1 } from '@happier-dev/protocol/plugins/ui';

import { resolvePluginUiIconName } from '@/components/plugins/surfaces/iconToken/resolvePluginUiIconToken';
import { t } from '@/text';
import type { IconName } from '@/components/ui/icons/Icon';

/** A section without a chosen icon leads with the section lines (lab `lsSection`). */
export const SESSION_SECTION_DEFAULT_ICON: IconName = 'list';

/**
 * The icons a person can give a section (lab `clsections:custom`, Change icon). The stored value is a
 * free string an Action may also write; only names from this set are drawn, anything else keeps the
 * default lines.
 */
export type SectionAndCrewIconToken = (typeof SECTION_AND_CREW_ICON_TOKENS_V1)[number];

export const SESSION_SECTION_ICONS = SECTION_AND_CREW_ICON_TOKENS_V1.map(token => ({
  token, name: resolvePluginUiIconName(token, 'ltr'),
}));
export const SESSION_SECTION_ICON_CHOICES: readonly IconName[] = SESSION_SECTION_ICONS.map(({ name }) => name);

export function sectionAndCrewIconLabel(token: SectionAndCrewIconToken): string {
  return t(`sessionsList.sectionIcons.${token}`);
}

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
