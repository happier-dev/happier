import { resolveSessionProjectKeyV1 } from '@happier-dev/protocol/workspaces/workspaceRefResolutionV1';

import type { NewSessionDraft } from '@/sync/domains/state/persistence';
import { areServerAccountScopesEqual, type ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { readProjectAccountWorkspaceRefs, useProjectAccountRows } from '@/sync/domains/workspaces/projectAccountRows';
import { workspaceRefResolutionContextV1 } from '@/sync/domains/workspaces/workspaceRefs';
import type { NewSessionData } from '@/utils/sessions/tempDataStore';
import { useProjectSessionDefaultsSelection, useProjectSessionDefaultsSelectionForOrigin } from '@/hooks/projects/useProjectSessionDefaults';
import type { PickedNewSessionFolder } from './screenModel/useNewSessionMachinePathState';

/** A Project the caller opened takes precedence over the Project of the chosen Machine and folder. */
export function useNewSessionProjectContext(supplied: NewSessionData['projectContext'],
    draft: Pick<NewSessionDraft, 'authoringOrigin' | 'projectContext'> | null, scope: ServerAccountScope | null,
    pickedFolder?: PickedNewSessionFolder | null) {
    const authoringOrigin = supplied === undefined ? draft?.authoringOrigin : undefined;
    const origin = useProjectSessionDefaultsSelectionForOrigin(authoringOrigin, scope);
    const authoredSelection = supplied !== undefined ? supplied : origin ?? draft?.projectContext;
    const picked = authoredSelection === undefined && !authoringOrigin ? pickedFolder : null;
    const checkout = useProjectAccountRows(rows => {
        if (!picked || !rows || !areServerAccountScopesEqual(rows.scope, picked.scope)) return null;
        const refs = readProjectAccountWorkspaceRefs({ projectAccountRows: rows });
        if (!refs) return null;
        const metadata = { machineId: picked.machineId, path: picked.path };
        const { serverId } = rows.scope;
        const project = rows.sessionProjectKeyResolver?.(metadata, serverId)
            ?? resolveSessionProjectKeyV1(metadata, serverId, refs, workspaceRefResolutionContextV1());
        return project.kind === 'resolved' ? project.ref ?? null : null;
    }, Boolean(picked));
    const pickedSelection = useProjectSessionDefaultsSelection(checkout);
    return { selection: authoredSelection === undefined ? pickedSelection : authoredSelection, authoredSelection };
}
