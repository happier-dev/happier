import type { ProjectSessionDefaultsContextSelectionV1 } from '@happier-dev/protocol/projects/projectSessionDefaultsSelectionV1';
import { resolveSessionProjectContextSourceV1 } from '@happier-dev/protocol/projects/projectListProjectionV1';
import { resolveSessionProjectKeyV1 } from '@happier-dev/protocol/workspaces/workspaceRefResolutionV1';
import { areServerAccountScopesEqual, type ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { workspaceRefResolutionContextV1 } from '@/sync/domains/workspaces/workspaceRefs';
import { useProjectAccountRows } from '@/sync/domains/workspaces/projectAccountRows';
import { projectSessionDefaultsSelectionForHome, useProjectSessionDefaults } from './useProjectSessionDefaults';

/** Which Project some work belongs to: the one it was started from, or the one its folder is part of. */
export type WorkProject =
    | Readonly<{ selection: ProjectSessionDefaultsContextSelectionV1 | null | undefined }>
    | Readonly<{ folder: Readonly<{ machineId?: string; path?: string; workspaceId?: string }> }>;

/** The Team that owns that Project's Source, read only while `enabled`; `loading` until it is known. */
export function useWorkProjectTeam(work: WorkProject | null | undefined, scope: ServerAccountScope, enabled: boolean): Readonly<{ teamId: string | null; loading: boolean }> {
    const folder = work && 'folder' in work ? work.folder : null;
    const folderSourceId = useProjectAccountRows(rows => {
        if (!folder || !rows || !areServerAccountScopesEqual(rows.scope, scope)) return null;
        const source = resolveSessionProjectContextSourceV1({ workspaceRefs: rows.workspaceRefs,
            resolution: resolveSessionProjectKeyV1(folder, scope.serverId, rows.workspaceRefs, workspaceRefResolutionContextV1()) });
        return source.kind === 'source' ? source.sourceId : null;
    }, enabled && folder !== null);
    const sourceRef = folderSourceId ? { serverId: scope.serverId, sourceId: folderSourceId }
        : work && 'selection' in work ? projectSessionDefaultsSelectionForHome(work.selection, scope.serverId)?.sourceRef : undefined;
    const demanded = enabled && sourceRef !== undefined;
    const read = useProjectSessionDefaults({ ...(sourceRef ? { sourceRef } : {}), demanded });
    const owner = read.data?.source?.owner;
    return { teamId: owner?.kind === 'team' ? owner.teamId : null,
        loading: demanded && read.data === null && (read.status === 'idle' || read.status === 'loading') };
}
