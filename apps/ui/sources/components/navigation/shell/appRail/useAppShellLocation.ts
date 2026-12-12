import * as React from 'react';
import { usePathname } from 'expo-router';
import {
    useWorkspaceFocusedPathnameSelector,
    useWorkspaceSectionPathname,
} from '@/components/appShell/workspace/WorkspaceNavigationContext';

import {
    useCompactAppDestinations,
    type CompactAppDestination,
} from '@/components/appShell/destinations/compactAppDestinationCatalog';

import { resolveAppShellLocation, type AppShellLocation } from './appRailModel';

function isSameAppShellLocation(left: AppShellLocation, right: AppShellLocation): boolean {
    return left.current === right.current
        && left.railEntryId === right.railEntryId
        && left.selectedRailEntryId === right.selectedRailEntryId
        && left.column === right.column;
}

/** The catalog and where the route stands in it, for the shell chrome that shows both. */
export function useAppShellLocation(): Readonly<{
    catalog: readonly CompactAppDestination[];
    location: AppShellLocation;
}> {
    const catalog = useCompactAppDestinations();
    const sectionPathname = useWorkspaceSectionPathname();
    const expoPathname = usePathname();
    // A Session switch within this section keeps the same projection and skips a shell render.
    const selectLocation = React.useCallback((focusedPathname: string | null): AppShellLocation => {
        const pathname = focusedPathname || expoPathname;
        return resolveAppShellLocation(catalog, sectionPathname ?? pathname, pathname);
    }, [catalog, expoPathname, sectionPathname]);
    const projectedLocation = useWorkspaceFocusedPathnameSelector(selectLocation);
    const previousLocationRef = React.useRef<AppShellLocation | null>(null);
    const location = React.useMemo(() => {
        const previous = previousLocationRef.current;
        if (previous && isSameAppShellLocation(previous, projectedLocation)) return previous;
        previousLocationRef.current = projectedLocation;
        return projectedLocation;
    }, [projectedLocation]);
    return React.useMemo(() => ({ catalog, location }), [catalog, location]);
}
