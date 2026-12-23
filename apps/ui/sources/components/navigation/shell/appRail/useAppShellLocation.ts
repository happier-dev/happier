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

const NO_WORKSPACE_LOCATION: unique symbol = Symbol('no workspace location');

/** The catalog and where the route stands in it, for the shell chrome that shows both. */
export function useAppShellLocation(): Readonly<{
    catalog: readonly CompactAppDestination[];
    location: AppShellLocation;
}> {
    const catalog = useCompactAppDestinations();
    const sectionPathname = useWorkspaceSectionPathname();
    // A Session switch within this section keeps the same projection and skips a shell render.
    const selectLocation = React.useCallback((focusedPathname: string | null): AppShellLocation | typeof NO_WORKSPACE_LOCATION => {
        if (focusedPathname === null) return NO_WORKSPACE_LOCATION;
        return resolveAppShellLocation(catalog, sectionPathname ?? focusedPathname, focusedPathname);
    }, [catalog, sectionPathname]);
    const workspaceLocation = useWorkspaceFocusedPathnameSelector(selectLocation);
    // eslint-disable-next-line react-hooks/rules-of-hooks -- workspace route ownership is stable for mounted shell chrome.
    const expoPathname = workspaceLocation === NO_WORKSPACE_LOCATION ? usePathname() : null;
    const projectedLocation = React.useMemo(
        () => (workspaceLocation === NO_WORKSPACE_LOCATION
            ? resolveAppShellLocation(catalog, sectionPathname ?? expoPathname!, expoPathname!)
            : workspaceLocation),
        [catalog, expoPathname, sectionPathname, workspaceLocation],
    );
    const previousLocationRef = React.useRef<AppShellLocation | null>(null);
    const location = React.useMemo(() => {
        const previous = previousLocationRef.current;
        if (previous && isSameAppShellLocation(previous, projectedLocation)) return previous;
        previousLocationRef.current = projectedLocation;
        return projectedLocation;
    }, [projectedLocation]);
    return React.useMemo(() => ({ catalog, location }), [catalog, location]);
}
