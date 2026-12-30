import * as React from 'react';

import type { AppPaneScopeApi } from '@/components/appShell/panes/hooks/useAppPaneScope';
import { arePaneStateJsonValuesEqual } from '@/components/appShell/panes/model/paneStateStructuralEquality';
import type { DetailsTabState } from '@/components/appShell/panes/details/workspace/detailsWorkspaceTypes';

type ReplaceDetailsTab = AppPaneScopeApi['replaceDetailsTab'];

/**
 * For a page that shows one tab by itself. A file's viewer takes the file's place inside that tab. The page's
 * address keeps naming the file, so the viewer's tab is held here for as long as the address names that same file.
 */
export function useFileViewerInPlace(sourceTab: DetailsTabState | null | undefined) {
    const [viewerInPlace, setViewerInPlace] = React.useState<Readonly<{ source: DetailsTabState; tab: DetailsTabState }> | null>(null);
    const viewerTab = viewerInPlace && arePaneStateJsonValuesEqual(viewerInPlace.source, sourceTab) ? viewerInPlace.tab : null;
    /** Whether this page took the new tab in; any other one opens elsewhere. */
    const replaceInPlace = React.useCallback((...[tabKey, tab, options]: Parameters<ReplaceDetailsTab>): boolean => {
        if (sourceTab && options?.restoreSourceOnRehydrate) {
            setViewerInPlace({ source: sourceTab, tab: { ...tab, isPinned: sourceTab.isPinned, isPreview: sourceTab.isPreview } });
        } else if (viewerTab?.key === tabKey && sourceTab?.key === tab.key) {
            setViewerInPlace(null);
        } else return false;
        return true;
    }, [sourceTab, viewerTab?.key]);
    return { destinationTab: viewerTab ?? sourceTab, replaceInPlace };
}
