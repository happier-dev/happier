import * as React from 'react';
import { useShallow } from 'zustand/react/shallow';

import { resolveMakeCoordinatorProject } from '@/components/sessions/coordinator/makeCoordinatorModel';
import { projectSessionDefaultsSharedTeamIdsV1 } from '@happier-dev/protocol/teams/managedDefaults';
import { parseActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import { markManagedSessionDefaultsUnavailable, readManagedSessionDefaultsContext } from '@/sync/ops/teams/managedSessionDefaults';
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
    const sharedTeamIds = React.useMemo(() => projectSessionDefaultsSharedTeamIdsV1(session?.access), [session?.access]);
    const { read, projectRead, binding } = useManagedSessionDefaults({
        enabled, serverId, teamId: session?.access?.primaryTeamId ?? null, sharedTeamIds, agentTargetKey: '', projectContext: projectSelection.projectContext,
    });
    const scope = binding.kind === 'bound' ? binding.scope : null;
    const projectFailed = projectRead.status === 'error' || projectRead.status === 'unavailable';
    const currentRead = React.useMemo(() => {
        if (!projectFailed) return read;
        const source = projectSelection.projectContext?.projectRef ? 'personal-project' : 'project';
        const policy = readManagedSessionDefaultsContext({ context: read.context, serverId,
            memberAccountId: scope?.accountId ?? null, memberDefaults: read.context.memberDefaults, teamId: session?.access?.primaryTeamId ?? null });
        const failure = parseActionExecuteFailure(projectRead.error);
        const context = failure ? { ...policy.context, readFailures: { ...policy.context.readFailures, [source]: failure } }
            : markManagedSessionDefaultsUnavailable(policy.context, source);
        return { ...read, context };
    }, [projectFailed, projectRead.error, projectSelection.projectContext, read, scope?.accountId, serverId,
        session?.access?.primaryTeamId]);
    return { ownerMetadata, read: currentRead, projectRead, scope, projectSelection };
}
