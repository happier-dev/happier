import {
    serverAccountScopeKeySuffix,
    type ServerAccountScope,
} from '@/sync/domains/scope/serverAccountScope';

import type { createDefaultActionExecutor } from './defaultActionExecutor';
import { createFrontDoorActionExecute } from './frontDoorRuntimeActionExecutor';

/**
 * One Action front door for one exact Home and Account.
 *
 * Home-governance, Team, identity-provider, and managed GitHub clients all use
 * this owner. Their HTTP leaves know only how to carry a declared Action row;
 * admission, settings, approval, provenance, and output validation therefore
 * cannot be bypassed by one administration surface growing its own adapter.
 */
const executorsByScope = new Map<
    string,
    ReturnType<typeof createFrontDoorActionExecute>
>();

export function scopedHomeActionExecutor(
    scope: ServerAccountScope,
    options?: Pick<NonNullable<Parameters<typeof createDefaultActionExecutor>[0]>,
        'savedSecretRevealAction' | 'teamMembershipHistoryAction' | 'onBlockingApprovalPending' | 'hostActionApprovalLifetime'
        | 'presentUserActionConfirmation' | 'scopeActionOwner' | 'homeDomainReadCurrentness' | 'onHomeDomainReadResponse' | 'hostedArtifactBinary' | 'admittedPresetAuthorCensus'>,
): ReturnType<typeof createFrontDoorActionExecute> {
    const key = serverAccountScopeKeySuffix(scope);
    const existing = executorsByScope.get(key);
    if (existing && !options) return existing;

    const ordinary = createFrontDoorActionExecute(undefined, options);
    const forInvocation = (actionId: Parameters<typeof ordinary>[0], context: Parameters<typeof ordinary>[2]) => {
        // Only host-owned page controls lend their ephemeral page-follow values
        // and mount signal. Settings Ask must retain that exact invocation,
        // including when a native surface supplies this shared scoped executor.
        if (context?.surface === 'ui' && context.authority === 'present_user'
            && context.actionCaller?.kind === 'host' && context.widgetAreaContext && context.signal) {
            return createFrontDoorActionExecute(undefined, { ...options,
                hostActionApprovalLifetime: { actionId, signal: context.signal, surface: 'ui' },
            });
        }
        return ordinary;
    };
    const forAccount = (context: Parameters<typeof ordinary>[2]) => ({
        ...context,
        serverId: scope.serverId,
        expectedAccountId: scope.accountId,
    });
    const execute: typeof ordinary = Object.assign((...args: Parameters<typeof ordinary>) =>
        forInvocation(args[0], args[2])(args[0], args[1], forAccount(args[2])), {
        confirmed: (...args: Parameters<typeof ordinary>) =>
            forInvocation(args[0], args[2]).confirmed(args[0], args[1], forAccount(args[2])),
        prepare: (...args: Parameters<typeof ordinary.prepare>) => ordinary.prepare(args[0], args[1], forAccount(args[2]), args[3]),
    });
    if (!options) executorsByScope.set(key, execute);
    return execute;
}

export function resetScopedHomeActionExecutorsForTests(): void {
    executorsByScope.clear();
}
