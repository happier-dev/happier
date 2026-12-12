import * as React from 'react';
import { isLocalServiceStateRunningV1 } from '@happier-dev/protocol/local/services/launcher/v1';
import type { HostDatabaseWorkbench } from '@happier-dev/plugin-ui/hostApi';

import { useLayoutPresentationActive } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import {
    getLocalServiceLauncherState, subscribeLocalServiceLauncherStore,
    type LocalServiceLauncherStoreKeyInput,
} from '@/sync/domains/local/services/launch/sharedStore';
import { useServerCredentialAccountScopeBinding } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import { useHostActivelyViewedEffect } from '@/utils/runtime/useHostActivelyViewed';

export const useWorktreeDatabaseTargetChanges: NonNullable<HostDatabaseWorkbench['useWorktreeTargetChanges']> = (
    scope, onChanged, { replayHeldMembership = true } = {},
) => {
    const presented = useLayoutPresentationActive();
    const { binding } = useServerCredentialAccountScopeBinding(scope?.workspace.serverId);
    const accountId = scope?.accountId;
    const { machineId, rootPath, workspaceId } = scope?.workspace ?? {};
    // Remember the last observed membership across presentation changes.
    const observation = React.useMemo(() => ({ signature: null as string | null }), [accountId, binding, machineId, rootPath, workspaceId]);
    useHostActivelyViewedEffect((hostViewed) => {
        if (!hostViewed || !presented || typeof machineId !== 'string' || !machineId || !rootPath || !workspaceId || !binding?.credentialKey
            || binding.accountId !== accountId || !binding.isCurrent()) return;
        const key: LocalServiceLauncherStoreKeyInput = {
            serverId: binding.serverId, machineId, accountId, credentialKey: binding.credentialKey,
            scope: 'workspace', workspaceRoot: rootPath, projection: 'managed_bindings',
        };
        const observe = (held: boolean) => {
            const state = getLocalServiceLauncherState(key);
            if (state.updatedAt === null || state.refreshStatus === 'error') return;
            const members: string[] = [];
            for (const target of state.targetsById.values()) {
                if (target.sourceClass?.kind === 'managed_service' && target.workspace?.workspaceId === workspaceId
                    && target.startedByAccountId === accountId && isLocalServiceStateRunningV1(target.serviceState)) {
                    members.push(target.sourceClass.managedServiceId);
                }
            }
            const signature = members.length ? JSON.stringify(members.sort()) : '';
            const previous = observation.signature;
            if (signature === previous) return;
            observation.signature = signature;
            if (signature !== (previous ?? '') && (previous !== null || !held || replayHeldMembership)) onChanged();
        };
        // Discovery itself reads current membership on mount. Recovery can replay a running service immediately.
        observe(true);
        const release = subscribeLocalServiceLauncherStore(key, () => observe(false));
        const retirement = binding.onRetire(release);
        return () => {
            retirement.dispose();
            release();
        };
    }, [accountId, binding, machineId, observation, onChanged, presented, replayHeldMembership, rootPath, workspaceId]);
};
