import * as React from 'react';
import { useAppShellPluginUiProjection } from '@/components/appShell/plugins/AppShellPluginUiProjection';
import type { IconName } from '@/components/ui/icons/Icon';
import type { DetailsTabState } from './detailsWorkspaceTypes';
import { resolveDetailsTabGlyph } from './DetailsTabStrip';

const NO_PLACEMENTS: readonly never[] = Object.freeze([]);
const NO_GLYPHS: Readonly<Record<string, IconName>> = Object.freeze({});

/**
 * The declared glyph of each plugin tab in one Details group, keyed by tab key. It reads the App Shell's sorted
 * destination placements by identity, so an unrelated projection update re-sorts nothing and resolves no glyph
 * (round-14 P2 #1); the glyphs follow only a changed placement list or a changed set of tabs.
 */
export function useDetailsTabGlyphs(tabs: readonly DetailsTabState[]): Readonly<Record<string, IconName>> {
    const hasPluginTabs = tabs.some(tab => tab.kind === 'pluginDetailsDestination');
    const placements = useAppShellPluginUiProjection(value => value.destinationSurfacePlacements ?? NO_PLACEMENTS, hasPluginTabs);
    return React.useMemo(() => !hasPluginTabs ? NO_GLYPHS : Object.freeze(Object.fromEntries(
        tabs.filter(tab => tab.kind === 'pluginDetailsDestination').map(tab => [tab.key, resolveDetailsTabGlyph(tab, null, placements)] as const),
    )), [hasPluginTabs, placements, tabs]);
}
