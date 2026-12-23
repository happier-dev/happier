import type { ResolvedPluginEnablement, UnavailableAgentPlugin } from '../types';
import { createActionExecuteFailureError, isActionExecuteFailure, type ActionFailureCauseV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { SessionSpawnLaunchErrorV1 } from '@happier-dev/protocol/sessions/creation/sessionSpawnLaunchErrorV1';
import type { PluginProjectScopeV1 } from '@happier-dev/protocol/plugins/availability/v1';
import { isDeepStrictEqual } from 'node:util';

export const ACCOUNT_PLUGIN_CENSUS_UNAVAILABLE_MESSAGE = 'Account plugin availability could not be checked. Try again in a moment.';

/** Admission and catalog projections change when any owning scope fact changes. */
export function arePluginEnablementsEqual(
    before: ResolvedPluginEnablement | undefined,
    after: ResolvedPluginEnablement | undefined,
): boolean {
    return isDeepStrictEqual(before, after);
}

/** Desired scope facts meet once, when bundled declarations are admitted. */
export function resolveBundledPluginEnablement(params: Readonly<{
    pluginIds: readonly string[];
    accountEnabledById?: Pick<ReadonlyMap<string, boolean>, 'get'>;
    accountFailure?: Readonly<{ failureCause: ActionFailureCauseV1; requestId?: string }>;
    failedAccountPluginIds?: ReadonlySet<string>;
    machineEnabledById?: Readonly<Record<string, boolean>>;
}>): Readonly<Record<string, ResolvedPluginEnablement>> {
    return Object.freeze(Object.fromEntries(params.pluginIds.map(pluginId => {
        const accountUnavailable = params.accountFailure !== undefined || params.failedAccountPluginIds?.has(pluginId) === true;
        const accountEnabled = accountUnavailable ? undefined : params.accountEnabledById?.get(pluginId) ?? true;
        const machineEnabled = params.machineEnabledById?.[pluginId] ?? true;
        return [pluginId, Object.freeze({ accountEnabled, machineEnabled, enabled: accountEnabled === true && machineEnabled,
            ...(accountUnavailable && machineEnabled ? {
                unavailableCode: 'plugin_account_census_failed' as const,
                ...(params.accountFailure ? { unavailableCause: params.accountFailure.failureCause } : {}),
                ...(params.accountFailure?.requestId ? { unavailableRequestId: params.accountFailure.requestId } : {}),
            } : {}),
        })];
    })));
}

/** Attach the saved Account scope to the same admission facts in each runtime. */
export function withAccountPluginProjectScopes(
    enablement: Readonly<Record<string, ResolvedPluginEnablement>>,
    intents: Iterable<readonly [string, Readonly<{ projectScope?: PluginProjectScopeV1 }> | null | undefined]>,
): Readonly<Record<string, ResolvedPluginEnablement>> {
    const scoped = new Map<string, ResolvedPluginEnablement>();
    for (const [pluginId, intent] of intents) {
        if (!intent?.projectScope) continue;
        scoped.set(pluginId, Object.freeze({ ...(enablement[pluginId] ?? { machineEnabled: true, enabled: true }),
            projectScope: intent.projectScope,
        }));
    }
    return scoped.size === 0 ? enablement : Object.freeze({ ...enablement, ...Object.fromEntries(scoped) });
}

/** Session entry points carry the admission owner's cause to Action settlement. */
export function createPluginEnablementUnavailableError(
    fact: Pick<ResolvedPluginEnablement, 'unavailableCode' | 'unavailableCause' | 'unavailableRequestId'> & Readonly<{ code?: UnavailableAgentPlugin['code'] }>,
    message?: string,
): ReturnType<typeof createActionExecuteFailureError> {
    const code = fact.unavailableCode ?? fact.code ?? 'plugin_disabled';
    return createActionExecuteFailureError({
        ok: false,
        errorCode: code,
        error: message ?? code,
        details: { reason: code },
        ...(fact.unavailableCause ? { failureCause: fact.unavailableCause } : {}),
        ...(fact.unavailableRequestId ? { requestId: fact.unavailableRequestId } : {}),
    });
}

/** Carries the census refusal through the existing Session launch error contract. */
export function projectAccountPluginCensusLaunchError(error: unknown): SessionSpawnLaunchErrorV1 | null {
    if (!isActionExecuteFailure(error) || error.errorCode !== 'plugin_account_census_failed') return null;
    return {
        kind: 'launch_error',
        code: error.errorCode,
        message: ACCOUNT_PLUGIN_CENSUS_UNAVAILABLE_MESSAGE,
        failureCause: {
            phase: 'client_start',
            failureReason: 'unknown',
            retryable: true,
            ...(error.failureCause ? { actionCause: error.failureCause } : {}),
            ...(error.requestId ? { requestId: error.requestId } : {}),
        },
    };
}
