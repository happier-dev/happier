import type { ActivityItemGlyph } from '@/activity/attention/activityAttentionTypes';
import type { IconName } from '@/components/ui/icons/Icon';

/**
 * The glyph each kind of work draws in an item's identity slot: the same glyphs as its own destination. The desktop
 * notch draws them through `Icon`; the island and the widgets draw the same drawings, in the default icon family,
 * from the template assets in `widgets/native/assets/item-glyph-<kind>.svg` (checked against this map by its test).
 */
export const ACTIVITY_ITEM_GLYPH_ICON: Readonly<Record<ActivityItemGlyph, IconName>> = Object.freeze({
    workflow: 'tree-structure',
    review: 'eye',
    triage: 'git-pull-request',
});
