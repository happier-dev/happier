import { WORKFLOW_TRIGGER_ADD_ACTION_ID, WORKFLOW_TRIGGER_UPDATE_ACTION_ID } from '@happier-dev/protocol/actions/workflowTriggerActionIds';
import { projectNativeJsonValueForTransport } from '@happier-dev/protocol/json/strictJsonValue';

import {
    serverAccountScopeKeySuffix,
    type ServerAccountScope,
} from '@/sync/domains/scope/serverAccountScope';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import { subscribeHomeCredentialChange } from '@/sync/runtime/orchestration/homeAccountChange';

import type { createDefaultActionExecutor } from './defaultActionExecutor';
import type { createFrontDoorActionExecute } from './frontDoorRuntimeActionExecutor';

/**
 * One Action front door for one exact Home and Account.
 *
 * Home-governance, Team, identity-provider, and managed GitHub clients all use
 * this owner. Their HTTP leaves know only how to carry a declared Action row;
 * admission, settings, approval, provenance, and output validation therefore
 * cannot be bypassed by one administration surface growing its own adapter.
 */
type CachedScopedHomeActionExecutor = Readonly<{
    serverId: string;
    execute: ReturnType<typeof createFrontDoorActionExecute>;
}>;

const executorsByScope = new Map<string, CachedScopedHomeActionExecutor>();
let unsubscribeCredentials: (() => void) | null = null;

function teardownCredentialSubscriptionIfEmpty(): void {
    if (executorsByScope.size === 0 && unsubscribeCredentials) {
        unsubscribeCredentials();
        unsubscribeCredentials = null;
    }
}

function ensureCredentialSubscription(): void {
    if (unsubscribeCredentials) return;
    unsubscribeCredentials = subscribeHomeCredentialChange((event, { accountLeft }) => {
        if (!accountLeft) return;
        for (const [entryKey, entry] of [...executorsByScope.entries()]) {
            if (areServerProfileIdentifiersEquivalent(event.serverId, entry.serverId)) {
                executorsByScope.delete(entryKey);
            }
        }
        teardownCredentialSubscriptionIfEmpty();
    });
}

export function scopedHomeActionExecutor(
    scope: ServerAccountScope,
    options?: Pick<NonNullable<Parameters<typeof createDefaultActionExecutor>[0]>,
        'savedSecretRevealAction' | 'teamMembershipHistoryAction' | 'onBlockingApprovalPending' | 'hostActionApprovalLifetime'
        | 'presentUserActionConfirmation' | 'scopeActionOwner' | 'homeDomainAction' | 'homeDomainReadCurrentness' | 'onHomeDomainReadResponse' | 'hostedArtifactBinary' | 'admittedPresetAuthorCensus'>,
): ReturnType<typeof createFrontDoorActionExecute> {
    const key = serverAccountScopeKeySuffix(scope);
    const existing = executorsByScope.get(key);
    if (existing && !options) return existing.execute;

    type ScopedExecute = ReturnType<typeof createFrontDoorActionExecute>;
    let ordinaryPromise: Promise<ScopedExecute> | null = null;
    const getOrdinary = (): Promise<ScopedExecute> => {
        ordinaryPromise ??= import('./frontDoorRuntimeActionExecutor').then(
            ({ createFrontDoorActionExecute }) => createFrontDoorActionExecute(undefined, options),
        );
        return ordinaryPromise;
    };
    const forInvocation = async (actionId: Parameters<ScopedExecute>[0], context: Parameters<ScopedExecute>[2]): Promise<ScopedExecute> => {
        // Only host-owned page controls lend their ephemeral page-follow values
        // and mount signal. Settings Ask must retain that exact invocation,
        // including when a native surface supplies this shared scoped executor.
        if (context?.surface === 'ui' && context.authority === 'present_user'
            && context.actionCaller?.kind === 'host' && context.widgetAreaContext && context.signal) {
            const { createFrontDoorActionExecute } = await import('./frontDoorRuntimeActionExecutor');
            return createFrontDoorActionExecute(undefined, { ...options,
                hostActionApprovalLifetime: { actionId, signal: context.signal, surface: 'ui' },
            });
        }
        if (context?.surface === 'plugin' && context.actionCaller?.kind === 'plugin'
            && context.mountedWriteApprovalIsCurrent && context.signal) {
            const { createFrontDoorActionExecute } = await import('./frontDoorRuntimeActionExecutor');
            const usesMountedWorkflowSchedule = context.mountedHostedUiEffect
                && (actionId === WORKFLOW_TRIGGER_ADD_ACTION_ID || actionId === WORKFLOW_TRIGGER_UPDATE_ACTION_ID);
            return createFrontDoorActionExecute(undefined, { ...options,
                hostActionApprovalLifetime: {
                    actionId, signal: context.signal, surface: 'plugin', isCurrent: context.mountedWriteApprovalIsCurrent,
                },
                ...(usesMountedWorkflowSchedule ? { mountedWorkflowSchedule: {
                    actionId,
                    signal: context.signal,
                    prepareSchedule: context.cloudSocialPost?.prepareSchedule,
                } } : {}),
            });
        }
        return getOrdinary();
    };
    const forAccount = (context: Parameters<ScopedExecute>[2]) => ({
        ...context,
        serverId: scope.serverId,
        expectedAccountId: scope.accountId,
    });
    const execute: ScopedExecute = Object.assign(async (...args: Parameters<ScopedExecute>) => {
        const target = await forInvocation(args[0], args[2]);
        return target(args[0], args[1], forAccount(args[2]));
    }, {
        confirmed: async (...args: Parameters<ScopedExecute>) => {
            // The person confirmed these values: take them before loading the front door can suspend.
            let input = args[1];
            try { input = projectNativeJsonValueForTransport(input); }
            catch { /* The front door refuses values that cannot be sent. */ }
            const target = await forInvocation(args[0], args[2]);
            return target.confirmed(args[0], input, forAccount(args[2]));
        },
        prepare: async (...args: Parameters<ScopedExecute['prepare']>) => {
            const target = await getOrdinary();
            return target.prepare(args[0], args[1], forAccount(args[2]), args[3]);
        },
    });
    if (!options) {
        executorsByScope.set(key, { serverId: scope.serverId, execute });
        ensureCredentialSubscription();
    }
    return execute;
}

export function resetScopedHomeActionExecutorsForTests(): void {
    executorsByScope.clear();
    teardownCredentialSubscriptionIfEmpty();
}
