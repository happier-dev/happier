import * as React from 'react';
import { useShallow } from 'zustand/react/shallow';

import { resolveMakeCoordinatorProject } from '@/components/sessions/coordinator/makeCoordinatorModel';
import { useManagedSessionDefaults } from '@/hooks/teams/useManagedSessionDefaults';
import { readSessionOwnerMetadataView } from '@/sync/domains/session/readSessionOwnerMetadataView';
import type { Session } from '@/sync/domains/state/storageTypes';
import { readProjectAccountWorkspaceRefs, useProjectAccountRows, type ProjectAccountRowsSnapshot } from '@/sync/domains/workspaces/projectAccountRows';

/** What counts for a Session that exists: its own Project, its Team and the person's defaults. */
export function useSessionManagedDefaults(input: Readonly<{ session: Session | null; serverId: string; enabled?: boolean }>) {
    const { session, serverId, enabled = true } = input;
    const ownerMetadata = session ? readSessionOwnerMetadataView(session) : null;
    const census = useProjectAccountRows(useShallow((rows: ProjectAccountRowsSnapshot | null) => ({
        scope: rows?.scope, refs: readProjectAccountWorkspaceRefs({ projectAccountRows: rows }),
    })), enabled);
    const projectSelection = React.useMemo(() => resolveMakeCoordinatorProject({
        serverId, ownerMetadata, projectKey: session?.projectKey,
        workspaceRefsScope: census.scope, workspaceRefs: census.refs,
        sessionAuthority: { ownerAccountId: session?.ownerAccountId, access: session?.access, accessLevel: session?.accessLevel },
    }), [serverId, ownerMetadata, session?.projectKey, session?.ownerAccountId, session?.access, session?.accessLevel, census]);
    const { read, projectRead, binding } = useManagedSessionDefaults({
        enabled, serverId, teamId: session?.access?.primaryTeamId ?? null, agentTargetKey: '', projectContext: projectSelection.projectContext,
    });
    return { ownerMetadata, read, projectRead, scope: binding.kind === 'bound' ? binding.scope : null, projectSelection };
}
