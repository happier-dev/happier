import * as React from 'react';

import { useDestinationInstanceTitleSnapshots, useDestinationInstanceTitleSources } from '@/components/appShell/destinations/compactAppDestinationCatalog';
import type { DetailsTabState } from './detailsWorkspaceTypes';
import { detailsTabDestinationRef } from './DetailsTabStrip';

const NO_CATALOG = Object.freeze([]);

/**
 * The name of each tab in one Details group, keyed by tab key: what its mounted content presents, else its live
 * instance title (a Session, Discussion or Board item renames its tab), else the title it was opened with. The
 * group resolves it once for its strip, its folded `⋯` rows, its commands and its opening label.
 */
export function useDetailsTabPresentation(
    tabs: readonly DetailsTabState[],
    sessionId: string | undefined,
    serverId: string | null | undefined,
    presented: ReadonlyMap<string, string>,
) {
    const entries = React.useMemo(() => sessionId ? tabs.map(tab => ({
        key: tab.key, fallbackTitle: tab.title, ref: detailsTabDestinationRef(tab, sessionId, serverId),
    })) : [], [serverId, sessionId, tabs]);
    const sources = useDestinationInstanceTitleSources(NO_CATALOG, entries);
    const live = useDestinationInstanceTitleSnapshots(sources, entries);
    const titles = React.useMemo(() => new Map(tabs.map(tab => [tab.key, presented.get(tab.key) ?? (live.get(tab.key) || tab.title)])),
        [live, presented, tabs]);
    return { titles, sources };
}
