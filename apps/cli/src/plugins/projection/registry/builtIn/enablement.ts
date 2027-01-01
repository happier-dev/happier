import type { ResolvedPluginEnablement, UnavailableAgentPlugin } from '../types';
import { createActionExecuteFailureError, isActionExecuteFailure, type ActionFailureCauseV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { SessionSpawnLaunchErrorV1 } from '@happier-dev/protocol/sessions/creation/sessionSpawnLaunchErrorV1';
import { isUnreadableAccountPluginIntentCauseV1, UNREADABLE_ACCOUNT_PLUGIN_INTENT_CAUSE_V1, type PluginProjectScopeV1 } from '@happier-dev/protocol/plugins/availability/v1';
import { getOrganizationPolicyPluginRule, type OrganizationPolicyLoadResult } from '@happier-dev/protocol/organizationPolicy/organizationPolicyV1';
import { isDeepStrictEqual } from 'node:util';

import { configuration } from '@/configuration';
import { isNetworkConnectionErrorCode } from '@/api/client/classifyServerEndpointError';
import { describeHomeCertificateActionFailure } from '@/server/homeClientCertificateFiles';

const ACCOUNT_PLUGIN_CENSUS_UNAVAILABLE_MESSAGE = "Couldn't check your plugins with your Home. Make sure it is running and reachable, then try again.";
const UNREADABLE_ACCOUNT_PLUGIN_INTENT_MESSAGE = "Your Home answered, but this computer couldn't read what it says about this plugin. Update Happier on this computer, then try again.";
export const ORGANIZATION_BLOCKED_PLUGIN_MESSAGE = 'Your organization blocks this plugin on this computer.';

/** Whether this admission failed at the Home transport, where native recovery can help. */
export function isPluginCensusHomeUnreachable(
    plugin: Pick<UnavailableAgentPlugin, 'code' | 'unavailableCause'>,
): boolean {
    const cause = plugin.unavailableCause;
    if (plugin.code !== 'plugin_account_census_failed' || !cause) return false;
    return cause.httpStatus === null
        ? isNetworkConnectionErrorCode(cause.errorCode)
        : cause.httpStatus === 408 || cause.httpStatus >= 500;
}

/** What a person reads when an Agent's plugin is not in use; each entry point words only the switched-off case. */
export function describeUnavailableAgentPlugin(
    plugin: Pick<UnavailableAgentPlugin, 'code' | 'unavailableCause'>, switchedOffMessage: string,
): string {
    switch (plugin.code) {
        case 'plugin_disabled': return switchedOffMessage;
        case 'organization_policy_plugin_blocked': return ORGANIZATION_BLOCKED_PLUGIN_MESSAGE;
        case 'plugin_limited_to_other_projects': return 'This plugin is limited to other projects.';
        case 'plugin_account_census_failed': return describeAccountPluginCensusFailure(plugin.unavailableCause);
        default: return 'Account plugin execution is unavailable.';
    }
}

/** A refused or unusable Home certificate stops this read before any plugin is involved; only its owner's words help. */
export function describeAccountPluginCensusFailure(cause: ActionFailureCauseV1 | undefined): string {
    if (isUnreadableAccountPluginIntentCauseV1(cause)) return UNREADABLE_ACCOUNT_PLUGIN_INTENT_MESSAGE;
    return describeHomeCertificateActionFailure(cause, configuration.activeServerId) ?? ACCOUNT_PLUGIN_CENSUS_UNAVAILABLE_MESSAGE;
}

/** Admission and catalog projections change when any owning scope fact changes. */
export function arePluginEnablementsEqual(
    before: ResolvedPluginEnablement | undefined,
    after: ResolvedPluginEnablement | undefined,
): boolean {
    return isDeepStrictEqual(before, after);
}

/** Desired scope facts and the computer's organization policy meet once, when declarations are admitted. */
export function resolveBundledPluginEnablement(params: Readonly<{
    pluginIds: readonly string[];
    accountEnabledById?: Pick<ReadonlyMap<string, boolean>, 'get'>;
    accountFailure?: Readonly<{ failureCause: ActionFailureCauseV1; requestId?: string }>;
    failedAccountPluginIds?: ReadonlySet<string>;
    machineEnabledById?: Readonly<Record<string, boolean>>;
    organizationPolicy?: OrganizationPolicyLoadResult;
}>): Readonly<Record<string, ResolvedPluginEnablement>> {
    const organizationPolicy = params.organizationPolicy ?? configuration.organizationPolicy;
    return Object.freeze(Object.fromEntries(params.pluginIds.map(pluginId => {
        const rule = getOrganizationPolicyPluginRule(organizationPolicy, pluginId)?.rule;
        const accountUnavailable = params.accountFailure !== undefined || params.failedAccountPluginIds?.has(pluginId) === true;
        const accountEnabled = accountUnavailable ? undefined : params.accountEnabledById?.get(pluginId) ?? true;
        const machineEnabled = rule === 'required' || (params.machineEnabledById?.[pluginId] ?? true);
        // The Account's switch keeps its own value: it also speaks for the person's other computers.
        if (rule === 'required') return [pluginId, Object.freeze({ accountEnabled, machineEnabled, enabled: true })];
        if (rule === 'blocked') {
            return [pluginId, Object.freeze({ accountEnabled, machineEnabled, enabled: false, unavailableCode: 'organization_policy_plugin_blocked' as const })];
        }
        return [pluginId, Object.freeze({ accountEnabled, machineEnabled, enabled: accountEnabled === true && machineEnabled,
            ...(accountUnavailable && machineEnabled ? {
                unavailableCode: 'plugin_account_census_failed' as const,
                unavailableCause: params.accountFailure?.failureCause ?? UNREADABLE_ACCOUNT_PLUGIN_INTENT_CAUSE_V1,
                ...(params.accountFailure?.requestId ? { unavailableRequestId: params.accountFailure.requestId } : {}),
            } : {}),
        })];
    })));
}

/**
 * Attach the saved Account scope to the same admission facts in each runtime. It doesn't limit a plugin this
 * computer's organization requires here; the saved choice stays for the person's other computers.
 */
export function withAccountPluginProjectScopes(
    enablement: Readonly<Record<string, ResolvedPluginEnablement>>,
    intents: Iterable<readonly [string, Readonly<{ projectScope?: PluginProjectScopeV1 }> | null | undefined]>,
    organizationPolicy: OrganizationPolicyLoadResult = configuration.organizationPolicy,
): Readonly<Record<string, ResolvedPluginEnablement>> {
    const scoped = new Map<string, ResolvedPluginEnablement>();
    for (const [pluginId, intent] of intents) {
        if (!intent?.projectScope || getOrganizationPolicyPluginRule(organizationPolicy, pluginId)?.rule === 'required') continue;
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
export function projectAccountPluginCensusLaunchError(error: unknown, pluginId?: string): SessionSpawnLaunchErrorV1 | null {
    if (!isActionExecuteFailure(error) || error.errorCode !== 'plugin_account_census_failed') return null;
    const message = describeAccountPluginCensusFailure(error.failureCause);
    return {
        kind: 'launch_error',
        code: error.errorCode,
        message: pluginId && !isUnreadableAccountPluginIntentCauseV1(error.failureCause) ? `${pluginId} — ${message}` : message,
        failureCause: {
            phase: 'client_start',
            failureReason: 'unknown',
            retryable: true,
            ...(error.failureCause ? { actionCause: error.failureCause } : {}),
            ...(error.requestId ? { requestId: error.requestId } : {}),
        },
    };
}

/** Projects the admitted Agent refusal for a Session resume. */
export function projectUnavailableAgentResumeLaunchError(
    plugin: Pick<UnavailableAgentPlugin, 'pluginId' | 'code' | 'unavailableCause' | 'unavailableRequestId'>,
): SessionSpawnLaunchErrorV1 {
    return projectAccountPluginCensusLaunchError(createPluginEnablementUnavailableError(plugin), plugin.pluginId) ?? {
        kind: 'launch_error',
        code: plugin.code,
        message: describeUnavailableAgentPlugin(plugin, 'This Agent plugin is disabled. Re-enable it in Plugins to resume this Session.'),
    };
}
