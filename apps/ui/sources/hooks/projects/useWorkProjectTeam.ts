import * as React from 'react';
import { useShallow } from 'zustand/react/shallow';
import type { ProjectSessionDefaultsContextSelectionV1 } from '@happier-dev/protocol/projects/projectSessionDefaultsSelectionV1';
import { resolveSessionProjectContextSourceV1 } from '@happier-dev/protocol/projects/projectListProjectionV1';
import { resolveSessionProjectKeyV1 } from '@happier-dev/protocol/workspaces/workspaceRefResolutionV1';
import { areServerAccountScopesEqual, type ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { workspaceRefResolutionContextV1 } from '@/sync/domains/workspaces/workspaceRefs';
import { useProjectAccountRows } from '@/sync/domains/workspaces/projectAccountRows';
import { projectSessionDefaultsSelectionForHome, useProjectSessionDefaults } from './useProjectSessionDefaults';

/** What a Session or Run in a folder is known by, before its Project is. */
export type WorkFolder = Parameters<typeof resolveSessionProjectKeyV1>[0];

/** Which Project some work belongs to: the one it was started from, or the one its folder is part of. */
export type WorkProject =
    | Readonly<{ selection: ProjectSessionDefaultsContextSelectionV1 | null | undefined }>
    | Readonly<{ folder: WorkFolder }>;

/** The Project and Source work in this folder belongs to, by the rule a Run uses. Null until this Home's checkouts are known. */
export function useFolderProjectSelection(folder: WorkFolder | null, scope: ServerAccountScope | null): ProjectSessionDefaultsContextSelectionV1 | null {
    const found = useProjectAccountRows(useShallow(rows => {
        if (!folder || !scope || !rows || !areServerAccountScopesEqual(rows.scope, scope)) return NOT_KNOWN;
        const resolution = resolveSessionProjectKeyV1(folder, scope.serverId, rows.workspaceRefs, workspaceRefResolutionContextV1());
        // Until the whole census is here, a folder without a checkout may still get its Project.
        if (rows.coverage !== 'complete' && !(resolution.kind === 'resolved' && resolution.ref)) return NOT_KNOWN;
        const source = resolveSessionProjectContextSourceV1({ workspaceRefs: rows.workspaceRefs, resolution });
        return { known: true, serverId: scope.serverId,
            projectServerId: resolution.kind === 'resolved' ? resolution.projectKey.serverId : null,
            projectKey: resolution.kind === 'resolved' ? resolution.projectKey.projectKey : null,
            sourceId: source.kind === 'source' ? source.sourceId : null };
    }), folder !== null && scope !== null);
    return React.useMemo(() => !found.known ? null : {
        ...(found.projectServerId && found.projectKey ? { projectRef: { serverId: found.projectServerId, projectKey: found.projectKey } } : {}),
        ...(found.sourceId ? { sourceRef: { serverId: found.serverId, sourceId: found.sourceId } } : {}),
    }, [found]);
}

const NOT_KNOWN = Object.freeze({ known: false, serverId: '', projectServerId: null, projectKey: null, sourceId: null });

/** The Team that owns that Project's Source, read only while `enabled`; `loading` until it is known. */
export function useWorkProjectTeam(work: WorkProject | null | undefined, scope: ServerAccountScope, enabled: boolean): Readonly<{ teamId: string | null; loading: boolean }> {
    const folder = work && 'folder' in work ? work.folder : null;
    const inFolder = useFolderProjectSelection(enabled ? folder : null, scope);
    const sourceRef = inFolder?.sourceRef
        ?? (work && 'selection' in work ? projectSessionDefaultsSelectionForHome(work.selection, scope.serverId)?.sourceRef : undefined);
    const demanded = enabled && sourceRef !== undefined;
    const read = useProjectSessionDefaults({ ...(sourceRef ? { sourceRef } : {}), demanded });
    return { teamId: read.projectTeamId,
        loading: demanded && read.data === null && (read.status === 'idle' || read.status === 'loading') };
}
