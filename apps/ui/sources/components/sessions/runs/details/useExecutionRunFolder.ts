import * as React from 'react';
import type { ExecutionRunPublicState } from '@happier-dev/protocol/execution/runs/responseSchemas';

import { resolveSessionMachineId } from '@/sync/domains/session/external/resolveSessionMachineId';
import { useSessionWorkspaceDisplayPresentation } from '@/sync/domains/session/listing/useSessionWorkspaceDisplayPresentation';
import { readSessionOwnerMetadataView } from '@/sync/domains/session/readSessionOwnerMetadataView';
import { normalizeWorkspaceRootPath, workspaceScopeFromAddress } from '@/sync/domains/workspaces/workspaceScope';
import { formatSessionPath } from '@/utils/sessions/formatPathRelativeToHome';

export type ExecutionRunFolder = Readonly<{ name: string; path: string }>;

/**
 * Where a helper's edits land when that is not its lead's folder: named as a Session's header names its own
 * folder, with the whole path for the Run's details. `null` while it works where its lead does.
 */
export function useExecutionRunFolder(
    workspace: ExecutionRunPublicState['workspace'],
    session: Parameters<typeof readSessionOwnerMetadataView>[0] | null | undefined,
    serverId: string | null | undefined,
): ExecutionRunFolder | null {
    const lead = session ? readSessionOwnerMetadataView(session) : null;
    const leadMachineId = resolveSessionMachineId(lead);
    const own = React.useMemo(() => workspace ? workspaceScopeFromAddress(workspace) : null, [workspace]);
    const sameMachine = !leadMachineId || leadMachineId === own?.machineId;
    // The lead's home folder shortens a path only on the lead's own computer.
    const homeDir = sameMachine ? lead?.homeDir : undefined;
    const metadata = React.useMemo(() => own
        ? { path: own.rootPath, machineId: own.machineId, homeDir } : null, [homeDir, own]);
    const { displayTitle } = useSessionWorkspaceDisplayPresentation({ serverId, metadata });
    const elsewhere = own !== null && !(sameMachine && lead?.path
        && normalizeWorkspaceRootPath(lead.path, homeDir) === normalizeWorkspaceRootPath(own.rootPath, homeDir));
    const path = elsewhere ? formatSessionPath(own.rootPath, homeDir) : null;
    return React.useMemo(() => path === null ? null : { name: displayTitle, path }, [displayTitle, path]);
}
