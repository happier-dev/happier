import { resolveSessionProjectKeyV1 } from '@happier-dev/protocol/workspaces/workspaceRefResolutionV1';

import type { NewSessionDraft } from '@/sync/domains/state/persistence';
import { areServerAccountScopesEqual, type ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { readProjectAccountWorkspaceRefs } from '@/sync/domains/workspaces/projectAccountRows';
import { useProjectCheckoutCensus } from '@/sync/domains/workspaces/useAddressedProjectCheckoutCensus';
import { workspaceRefResolutionContextV1 } from '@/sync/domains/workspaces/workspaceRefs';
import { resolveAbsolutePath } from '@/utils/path/pathUtils';
import type { NewSessionData } from '@/utils/sessions/tempDataStore';
import { useProjectSessionDefaultsSelection, useProjectSessionDefaultsSelectionForOrigin } from '@/hooks/projects/useProjectSessionDefaults';
import type { NewSessionProjectLookupFolder } from './screenModel/useNewSessionMachinePathState';

export function useNewSessionAuthoredProjectContext(supplied: NewSessionData['projectContext'],
    draft: Pick<NewSessionDraft, 'authoringOrigin' | 'projectContext'> | null, scope: ServerAccountScope | null) {
    const authoringOrigin = supplied === undefined ? draft?.authoringOrigin : undefined;
    const origin = useProjectSessionDefaultsSelectionForOrigin(authoringOrigin, scope);
    return supplied !== undefined ? supplied : origin ?? draft?.projectContext;
}

/** Infer a Project from the settled folder in the launch Home, including an untouched prefill. */
export function useNewSessionProjectContext(folder: NewSessionProjectLookupFolder | null) {
    const scope = folder?.lifetime.scope ?? null;
    const checkout = useProjectCheckoutCensus(scope, folder?.lifetime ?? null, ({ snapshot, pending }) => {
        if (!folder) return null;
        const rows = snapshot && areServerAccountScopesEqual(snapshot.scope, scope) ? snapshot : null;
        const refs = readProjectAccountWorkspaceRefs({ projectAccountRows: rows });
        if (!rows || !refs) return pending ? 'reading' : null;
        const metadata = { machineId: folder.machineId, path: resolveAbsolutePath(folder.path, folder.homeDir) };
        const { serverId } = rows.scope;
        const project = rows.sessionProjectKeyResolver?.(metadata, serverId)
            ?? resolveSessionProjectKeyV1(metadata, serverId, refs, workspaceRefResolutionContextV1());
        return project.kind === 'resolved' ? project.ref ?? null : null;
    });
    const selection = useProjectSessionDefaultsSelection(checkout === 'reading' ? null : checkout);
    return { selection, reading: checkout === 'reading' };
}
