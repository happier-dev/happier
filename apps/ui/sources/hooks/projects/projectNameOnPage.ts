import * as React from 'react';
import type { QualifiedProjectKeyV1 } from '@happier-dev/protocol/workspaces/workspaceRefV1';
import { useShallow } from 'zustand/react/shallow';

import { useProjectAccountRows } from '@/sync/domains/workspaces/projectAccountRows';
import { readProjectTitle } from '@/sync/domains/workspaces/projectGroupDisplay';
import { inferProjectTitleFromPath } from '@/utils/path/browseSegments';

/**
 * A page or sheet calls a Project by one name: the one it already shows. The shared source's own name stands only
 * where the page shows none.
 */
export function projectNameOnPage(shown: string | null | undefined, sourceName: string | null | undefined): string | undefined {
    return shown || sourceName || undefined;
}

/** Beside a Session or a composer that name is the Project's in the lists, else the folder it works in. */
export function useProjectNameOnPage(input: Readonly<{
    project: QualifiedProjectKeyV1 | null | undefined;
    path: string | null | undefined;
    sourceName: string | null | undefined;
}>): string | undefined {
    const { project, path, sourceName } = input;
    const rows = useProjectAccountRows(useShallow(current => current
        ? { workspaceRefs: current.workspaceRefs, organizations: current.organizations } : null), Boolean(project));
    const listed = React.useMemo(() => project ? readProjectTitle(rows, project) : null, [rows, project]);
    return projectNameOnPage(listed ?? (path ? inferProjectTitleFromPath(path) : null), sourceName);
}
