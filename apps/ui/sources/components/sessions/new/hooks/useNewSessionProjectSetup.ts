import * as React from 'react';
import { workspaceAddressFromRefV2 } from '@happier-dev/protocol/workspaces/workspaceRefResolutionV1';

import { readProjectManifestInEffect } from '@/components/projects/projectSetup/projectEffectiveDefinition';
import { useProjectDefinitionInspection } from '@/components/projects/projectSetup/useProjectDefinitionInspection';
import type { ServerCredentialAccountScopeBinding } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import type { ProjectAccountRowsSnapshot } from '@/sync/store/domains/projectAccountRows';
import { readProjectAccountWorkspaceRefs } from '@/sync/domains/workspaces/projectAccountRows';
import { useProjectCheckoutCensus } from '@/sync/domains/workspaces/useAddressedProjectCheckoutCensus';
import { resolveWorkspaceRefByScope } from '@/sync/domains/workspaces/workspaceRefs';
import { resolveAbsolutePath } from '@/utils/path/pathUtils';

export function useNewSessionProjectSetup(input: Readonly<{
    binding: ServerCredentialAccountScopeBinding | null;
    machineId: string | null;
    path: string;
    homeDir: string | null;
    machineName: string | null;
}>) {
    const { binding, machineId, path, homeDir, machineName } = input;
    const rootPath = resolveAbsolutePath(path.trim(), homeDir ?? undefined);
    const serverId = binding?.scope.serverId;
    const selectCheckout = React.useCallback(({ snapshot }: { snapshot: ProjectAccountRowsSnapshot | null }) => {
        if (!serverId || !machineId || !rootPath) return null;
        const refs = readProjectAccountWorkspaceRefs({ projectAccountRows: snapshot });
        if (!refs) return null;
        const result = resolveWorkspaceRefByScope(refs, { serverId, machineId, rootPath });
        return result.kind === 'resolved' ? result.ref : null;
    }, [machineId, rootPath, serverId]);
    const checkout = useProjectCheckoutCensus(binding?.scope ?? null, binding, selectCheckout);
    const workspace = React.useMemo(() => checkout ? workspaceAddressFromRefV2(checkout) : null, [checkout]);
    const { read, retry } = useProjectDefinitionInspection(workspace, binding, { kind: 'setup' });
    return React.useMemo(() => {
        if (!workspace || !binding) return null;
        const value = read && 'value' in read ? read.value : null;
        return {
            workspace, binding, machineName, read,
            readiness: value?.setupReadiness ?? null,
            manifest: value ? readProjectManifestInEffect(value) : null,
            checkAgain: retry,
        };
    }, [binding, machineName, read, retry, workspace]);
}
