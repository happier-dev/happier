import type { CollectionSpaceIconV1 } from '@happier-dev/protocol/collections/spaces/collectionSpacesV1';
import type { PluginUiIconTokenV1 } from '@happier-dev/protocol/plugins/ui';

import { findPluginUiIconTokenForIconName } from '@/components/plugins/surfaces/iconToken/resolvePluginUiIconToken';
import { SESSION_SECTION_ICON_CHOICES } from '@/components/sessions/organization/sessionSectionIcons';

const SPACE_OWN_GLYPHS: readonly PluginUiIconTokenV1[] = [
  'list',
  'attention',
  'review',
  'pin',
  'new',
  'change-open',
  'bug',
  'terminal',
  'desktop',
];

/** The glyph tiles of Save as space / Edit space: the space's own, then whatever else a Section's icon can draw. */
export const COLLECTION_SPACE_GLYPHS: readonly PluginUiIconTokenV1[] = [
  ...new Set([
    ...SPACE_OWN_GLYPHS,
    ...SESSION_SECTION_ICON_CHOICES.flatMap(
      (choice) => findPluginUiIconTokenForIconName(choice, SPACE_OWN_GLYPHS) ?? [],
    ),
  ]),
];

/** Which mark a space wears: two spaces with the same key draw the same glyph or the same Project favicon. */
export function collectionSpaceIconKey(icon: CollectionSpaceIconV1): string {
  return icon.kind === 'icon'
    ? `icon:${icon.name}`
    : `project:${icon.project.serverId}:${icon.project.projectKey}`;
}

/**
 * A new space's glyph: the suggested one, unless a space of the same list already wears it (the default space
 * usually does), then the first space glyph nobody wears, so two tabs never look alike (U8 NS2). Needs you's hand
 * stays with its condition.
 */
export function unwornCollectionSpaceIcon(
  preferred: CollectionSpaceIconV1,
  spaces: readonly Readonly<{ icon: CollectionSpaceIconV1 }>[],
): CollectionSpaceIconV1 {
  const worn = new Set(spaces.flatMap((space) => (space.icon.kind === 'icon' ? [space.icon.name] : [])));
  if (preferred.kind !== 'icon' || preferred.name === 'attention' || !worn.has(preferred.name)) return preferred;
  const free = COLLECTION_SPACE_GLYPHS.find((name) => name !== 'attention' && !worn.has(name));
  return free ? { kind: 'icon', name: free } : preferred;
}
