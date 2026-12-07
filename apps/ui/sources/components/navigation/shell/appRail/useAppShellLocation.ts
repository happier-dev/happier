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
    // Subscribe to the focused workspace pathname via a narrow store selector so switching sessions
    // inside the same section (or when sectionPathname already owns the section) causes 0 re-renders.
    const selectWorkspaceLocation = React.useCallback((focusedPathname: string | null): AppShellLocation | null => {
        if (sectionPathname !== null || focusedPathname === null) return null;
        return resolveAppShellLocation(catalog, focusedPathname);
    }, [catalog, sectionPathname]);
    const workspaceLocation = useWorkspaceFocusedPathnameSelector(selectWorkspaceLocation);
    const previousLocationRef = React.useRef<AppShellLocation | null>(null);
    const location = React.useMemo(() => {
        const next = sectionPathname !== null
            ? resolveAppShellLocation(catalog, sectionPathname)
            : workspaceLocation ?? resolveAppShellLocation(catalog, expoPathname);
        const previous = previousLocationRef.current;
        if (previous && isSameAppShellLocation(previous, next)) return previous;
        previousLocationRef.current = next;
        return next;
    }, [catalog, expoPathname, sectionPathname, workspaceLocation]);
    return React.useMemo(() => ({ catalog, location }), [catalog, location]);
}
