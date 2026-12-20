import * as React from 'react';
import { useAccountInventoryDemand, useActiveServerAccountScopeLifetime, useStorage } from '@/sync/domains/state/storage';
import type { StorageSubscriptionScope } from '@/sync/domains/state/storageSubscriptions';
import { readProjectWorkspaceRefs } from '@/sync/store/domains/projectAccountRows';
import { useApplyAuthoringMemoryDelta } from '@/sync/store/settingsWriters';
import { areServerAccountScopesEqual, type ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { captureLazyActionAccountContext } from '@/sync/ops/actions/actionAccountContext';
import { createAuthoringMemorySyncInContext } from '@/sync/api/account/apiAuthoringMemory';
import { authoringMemoryDefaults } from '@/sync/store/domains/authoringMemory';
import type { AuthoringMemoryDelta } from '@/sync/engine/authoringMemory/authoringMemorySync';
import { createUiProjectAccountRowsClient } from '@/sync/api/projects/projectAccountRowsClient';
import type { WorkspaceRefV1 } from '@/sync/domains/workspaces/workspaceRefModel';
import { useWorkflowAccountLifetime } from '../workflowAccountScope';

const EMPTY_WORKSPACES: readonly WorkspaceRefV1[] = Object.freeze([]);
const EMPTY_STORAGE_SCOPE: StorageSubscriptionScope = Object.freeze({});
const RECENT_MACHINE_PATHS_SCOPE: StorageSubscriptionScope = Object.freeze({
    authoringMemory: Object.freeze(['recentMachinePaths']),
});
const WORKFLOW_PROJECT_TARGETS_SCOPE: StorageSubscriptionScope = Object.freeze({
    authoringMemory: Object.freeze(['workflowProjectTargetsByDefinitionId']),
});

/** Local display projection; the existing memory domain owns reads, encryption and CAS writes. */
export function useWorkflowEditorAccountMemory(accountLifetime?: ServerAccountScopeLifetime | null,
    demand?: Readonly<{ workspaceRefs: boolean }>) {
    const readWorkspaces = demand?.workspaceRefs !== false;
    accountLifetime = useWorkflowAccountLifetime(accountLifetime);
    const activeLifetime = useActiveServerAccountScopeLifetime(accountLifetime != null);
    const useActiveMemory = accountLifetime === undefined || (accountLifetime?.isCurrent() === true
        && areServerAccountScopesEqual(activeLifetime?.scope, accountLifetime.scope));
    useAccountInventoryDemand(readWorkspaces && accountLifetime != null
        ? ['authoringMemory', 'projectRows'] : ['authoringMemory'], useActiveMemory);
    const activeRecent = useStorage(
        state => useActiveMemory ? state.authoringMemory.recentMachinePaths : authoringMemoryDefaults.recentMachinePaths,
        useActiveMemory ? RECENT_MACHINE_PATHS_SCOPE : EMPTY_STORAGE_SCOPE,
    );
    const activeProjects = useStorage(
        state => useActiveMemory ? state.authoringMemory.workflowProjectTargetsByDefinitionId : authoringMemoryDefaults.workflowProjectTargetsByDefinitionId,
        useActiveMemory ? WORKFLOW_PROJECT_TARGETS_SCOPE : EMPTY_STORAGE_SCOPE,
    );
    const activeWorkspaceRefs = useStorage(
        state => useActiveMemory && readWorkspaces ? readProjectWorkspaceRefs(state) : EMPTY_WORKSPACES,
        useActiveMemory && readWorkspaces ? undefined : EMPTY_STORAGE_SCOPE,
    );
    const applyActive = useApplyAuthoringMemoryDelta();
    const [state, setState] = React.useState(() => ({ lifetime: accountLifetime, memory: authoringMemoryDefaults }));
    const [owner, setOwner] = React.useState<Readonly<{ lifetime: ServerAccountScopeLifetime;
        memory: Awaited<ReturnType<typeof createAuthoringMemorySyncInContext>> }> | null>(null);
    const [workspaces, setWorkspaces] = React.useState<Readonly<{ lifetime: ServerAccountScopeLifetime;
        refs: readonly WorkspaceRefV1[] }> | null>(null);
    React.useEffect(() => {
        if (useActiveMemory || !accountLifetime?.isCurrent()) return;
        let disposed = false;
        const controller = new AbortController();
        const retirement = accountLifetime.onRetire(() => controller.abort());
        let account: Awaited<ReturnType<typeof captureLazyActionAccountContext>> | undefined;
        void (async () => {
            account = await captureLazyActionAccountContext(accountLifetime.scope.serverId, controller.signal);
            if (disposed) { account.dispose(); return; }
            account.assertCurrent();
            if (!accountLifetime.isCurrent() || !areServerAccountScopesEqual(account.accountLifetime.scope, accountLifetime.scope)) {
                account.dispose(); return;
            }
            const isCurrent = () => !disposed && accountLifetime.isCurrent() && account?.accountLifetime.isCurrent() === true;
            if (readWorkspaces) void createUiProjectAccountRowsClient(account).read(controller.signal).then(snapshot => {
                if (isCurrent()) setWorkspaces({ lifetime: accountLifetime, refs: snapshot.workspaceRefs });
            }).catch(() => { /* An unavailable census cannot contribute another Account's checkouts. */ });
            const memory = await createAuthoringMemorySyncInContext(account, {
                isCurrent,
                apply: delta => setState(current => ({ lifetime: accountLifetime,
                    memory: { ...(current.lifetime === accountLifetime ? current.memory : authoringMemoryDefaults), ...delta } })),
            });
            await memory.bootstrap();
            if (isCurrent()) setOwner({ lifetime: accountLifetime, memory });
        })().catch(() => { /* A failed memory read never borrows the focused Account's placement. */ });
        return () => { disposed = true; controller.abort(); retirement.dispose(); account?.dispose(); };
    }, [accountLifetime, readWorkspaces, useActiveMemory]);
    const remember = React.useCallback(async (delta: AuthoringMemoryDelta): Promise<void> => {
        if (useActiveMemory && (accountLifetime === undefined || accountLifetime?.isCurrent())) return applyActive(delta);
        // An unavailable addressed owner cannot borrow the focused Account's writer.
        if (!accountLifetime?.isCurrent() || owner?.lifetime !== accountLifetime) {
            throw new Error('Workflow authoring memory is unavailable for this Account');
        }
        await owner.memory.applyDelta(delta);
    }, [accountLifetime, applyActive, owner, useActiveMemory]);
    const memory = state.lifetime === accountLifetime ? state.memory : authoringMemoryDefaults;
    return useActiveMemory
        ? { recentMachinePaths: activeRecent, workflowProjectTargetsByDefinitionId: activeProjects, workspaceRefs: readWorkspaces ? activeWorkspaceRefs : EMPTY_WORKSPACES, remember }
        : { recentMachinePaths: memory.recentMachinePaths, workflowProjectTargetsByDefinitionId: memory.workflowProjectTargetsByDefinitionId,
            workspaceRefs: readWorkspaces && workspaces && workspaces.lifetime === accountLifetime ? workspaces.refs : EMPTY_WORKSPACES, remember };
}
