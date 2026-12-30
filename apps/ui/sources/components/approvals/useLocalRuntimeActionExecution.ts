import * as React from 'react';
import { useMountedActionExecution } from './useMountedActionExecution';
import type { SystemTaskRunner } from '@/components/systemTasks/types';
import { useActiveServerSnapshot } from '@/hooks/server/useActiveServerSnapshot';
import { getServerProfileById } from '@/sync/domains/server/serverProfiles';
import { areServerAccountScopesEqual, type ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { captureServerCredentialAccountScopeLifetime, resolveServerCredentialAccountScope } from '@/sync/domains/scope/serverCredentialAccountScope';
import { getActiveServerSnapshot } from '@/sync/domains/server/serverRuntime';
import { createUiHomeRuntimeActionClient } from '@/sync/ops/actions/homeRuntimeActionClient';
import { t } from '@/text';

/** Local runtime ownership does not require a Personal Home profile receipt.
 * Signed-in device controls use the active Account's ordinary Action policy.
 * Only confirmed sign-out or an actually unpersisted draft bypasses admission.
 */
export function useLocalRuntimeActionExecution(scope?: ServerAccountScope | string | null,
    options?: Parameters<typeof useMountedActionExecution>[1]) {
    const followsActiveHome = scope === undefined;
    const activeHome = useActiveServerSnapshot(followsActiveHome);
    const mounted = useMountedActionExecution(followsActiveHome ? activeHome.serverId : scope, options);
    const signedOutDraft = followsActiveHome && (mounted.resolution.kind === 'signed_out'
        || (mounted.resolution.kind === 'unknown_home' && !getServerProfileById(activeHome.serverId)));
    const runSignedOutDraft = React.useCallback(async <T,>(effect: () => Promise<T>): Promise<T> => {
        if (!signedOutDraft) throw new Error('action_account_scope_changed');
        // A picker/confirmation can hold an old signed-out callback across sign-in.
        // Re-read the active Home and its credential owner at the raw effect point; never
        // silently lend that old draft the new Account's authority. The rendered Home is not
        // compared: an address link in the URL withdraws the active Home without a publication.
        const home = getActiveServerSnapshot();
        const current = await resolveServerCredentialAccountScope(home.serverId);
        const latest = getActiveServerSnapshot();
        if (latest.serverId !== home.serverId || latest.serverUrl !== home.serverUrl
            || !(current.kind === 'signed_out'
                || (current.kind === 'unknown_home' && !getServerProfileById(home.serverId)))) {
            throw new Error('action_account_scope_changed');
        }
        return await effect();
    }, [signedOutDraft]);
    return { ...mounted, requiresAction: !signedOutDraft, ready: mounted.ready || signedOutDraft, runSignedOutDraft };
}

export function useHomeRuntimeTaskCancellation(runner: SystemTaskRunner, execution: ReturnType<typeof useLocalRuntimeActionExecution>) {
    const { binding, execute, executeCaptured, requiresAction, runSignedOutDraft } = execution;
    return React.useCallback(async (taskId: string): Promise<void> => {
        const scope = runner.getTaskAccountScope?.(taskId);
        if (!scope && !requiresAction) return await runSignedOutDraft(() => runner.cancel(taskId));

        let executeCancellation = execute;
        if (scope && !areServerAccountScopesEqual(scope, binding?.scope)) {
            const credential = await resolveServerCredentialAccountScope(scope.serverId);
            if (credential.kind !== 'bound' || !areServerAccountScopesEqual(credential.scope, scope)) {
                throw new Error('action_account_scope_changed');
            }
            const lifetime = captureServerCredentialAccountScopeLifetime(credential);
            executeCancellation = (actionId, input, operation) => executeCaptured(lifetime, actionId, input, operation);
        }
        const runtimeAction = createUiHomeRuntimeActionClient(runner, executeCancellation);
        const outcome = await runtimeAction('relay.runtime.task.cancel', { taskId });
        if (!('status' in outcome) || outcome.status === 'unavailable' || outcome.status === 'outcome_unknown') {
            throw new Error('reason' in outcome ? outcome.reason : t('errors.operationFailed'));
        }
    }, [binding, execute, executeCaptured, requiresAction, runSignedOutDraft, runner]);
}
