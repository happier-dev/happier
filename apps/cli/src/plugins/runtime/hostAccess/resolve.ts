import {
    CHANNEL_BOUND_SESSION_HOST_ACCESS_ID_V1,
    CHANNEL_INGRESS_SUPERVISOR_ID_V1,
    CONVERSATION_CORE_PROVIDER_ACTION_IDS_V1,
} from '@happier-dev/channels-protocol/v1/action-ids';
import { CONVERSATION_CORE_PLUGIN_ID_V1 } from '@happier-dev/protocol/actions/channelManagementActionIdsV1';
import type { PluginHostAccessRequestV2 } from '@happier-dev/protocol';
import { projectConnectedAccountHostAccessScopes } from '@happier-dev/cli-common/connectedAccounts';
export { qualifyHostAccessContributionReference } from '@happier-dev/cli-common/connectedAccounts';
export { projectConnectedAccountPurposeDeclarationsToHostAccess } from './projectConnectedAccountPurpose';
import { PluginError } from '@happier-dev/plugin-sdk';
import type { PluginAccountStorageScope } from '@happier-dev/plugin-sdk/storage';

import {
    PLUGIN_ACCOUNT_STORAGE_UNAVAILABLE_CODE,
    type PluginAccountStorageRequester,
    type StablePluginAccountStorageHost,
} from '@/plugins/runtime/context/storage';
import type { PluginAccessSelection } from '@/plugins/store/install/accessScopeRegistry';
import type { ResolvedTargetAction } from '../invocation/actionExecutor';
import {
    createUnavailablePluginInvocationServiceBinding,
} from '../invocation/services/factory';
import type {
    CreatePluginInvocationServiceBinding,
    PluginInvocationServiceBinding,
} from '../invocation/services/types';
import type { TargetActionHostAccessDecision } from '../policy/evaluate';
import { isPluginHostAccessRequestAuthorizedBySelection } from './resourceSelection';

export type TargetActionHostAccessRequest = Readonly<{
    request: PluginHostAccessRequestV2;
    required: boolean;
}>;

export type TargetActionHostBinding = Readonly<{
    action: ResolvedTargetAction;
    serviceBinding: PluginInvocationServiceBinding;
}>;

export type TargetActionHostBindingContext = Readonly<{
    hostAccessRequests: readonly TargetActionHostAccessRequest[];
    surface: string;
    /**
     * The isolated Agent/session process, not an in-daemon background
     * service. Its finite daemon-service protocol cannot own a duplex
     * WebSocket connection.
     */
    executionRealm?: 'runner' | 'background-service-process';
    sessionId?: string;
    signal?: AbortSignal;
}>;

export type ResolveTargetActionHostPolicy = (
    action: ResolvedTargetAction,
    context: TargetActionHostBindingContext,
) => TargetActionHostBinding;

export type ResolveTargetActionHostBinding = (
    action: ResolvedTargetAction,
    context: TargetActionHostBindingContext,
) => Promise<TargetActionHostBinding | null>;

export type PluginInvocationHostAccessTarget = Readonly<{
    pluginId: string;
    occurrenceId: string;
    qualifiedId: string;
}>;

export type PluginInvocationHostPolicy = Readonly<{
    hostAccess: readonly TargetActionHostAccessDecision[];
    serviceBinding: PluginInvocationServiceBinding;
}>;

export type ResolvePluginInvocationHostPolicy = (
    target: PluginInvocationHostAccessTarget,
    context: TargetActionHostBindingContext,
) => PluginInvocationHostPolicy;

export type PluginResourceHostAccessRequest = TargetActionHostAccessRequest & Readonly<{
    optionalSelected?: true;
}>;

/** Capture installation consent with the Resource declaration before its callbacks run. */
export function projectPluginResourceHostAccessSelections(
    pluginId: string,
    hostAccessRequests: readonly TargetActionHostAccessRequest[],
    optionalAccess: readonly PluginAccessSelection[],
): readonly PluginResourceHostAccessRequest[] {
    if (optionalAccess.length === 0 || hostAccessRequests.length === 0) return hostAccessRequests;
    return Object.freeze(hostAccessRequests.map(request =>
        !request.required && isPluginHostAccessRequestAuthorizedBySelection({ pluginId, ...request, optionalAccess })
            ? Object.freeze({ ...request, optionalSelected: true as const })
            : request));
}

export type ResolvePluginResourceAccountStorage = (input: Readonly<{
    pluginId: string;
    resourceId: string;
    occurrenceId: string;
    hostAccessRequests: readonly PluginResourceHostAccessRequest[];
    requester?: PluginAccountStorageRequester;
    signal: AbortSignal;
    isOccurrenceCurrent(): boolean | Promise<boolean>;
}>) => PluginAccountStorageScope | undefined;

export function createPluginResourceAccountStorageResolver(params: Readonly<{
    accountStorage?: StablePluginAccountStorageHost;
}>): ResolvePluginResourceAccountStorage {
    return (input) => {
        if (!input.hostAccessRequests.some(request => request.required || request.optionalSelected)) return undefined;
        const currentness = input.isOccurrenceCurrent();
        if (input.signal.aborted || currentness === false) {
            throw new PluginError({ code: 'plugin_generation_stale', message: 'Plugin occurrenceId is stale' });
        }
        // The Account owner awaits this captured authority at every operation.
        if (typeof currentness !== 'boolean') void currentness.catch(() => undefined);
        const accountStorage = params.accountStorage?.bind({
            pluginId: input.pluginId,
            occurrenceId: input.occurrenceId,
            signal: input.signal,
            requester: input.requester,
            isOccurrenceCurrent: input.isOccurrenceCurrent,
        }) ?? undefined;
        if (!accountStorage && input.hostAccessRequests.some(request => request.required)) {
            throw new PluginError({
                code: PLUGIN_ACCOUNT_STORAGE_UNAVAILABLE_CODE,
                message: 'Plugin Account storage is unavailable',
            });
        }
        return accountStorage;
    };
}

/** HostAccess declarations describe consent; actual service construction owns availability. */
export function createPluginInvocationHostPolicyResolver(params?: Readonly<{
    createServiceBinding?: CreatePluginInvocationServiceBinding;
}>): ResolvePluginInvocationHostPolicy {
    const createServiceBinding = params?.createServiceBinding
        ?? createUnavailablePluginInvocationServiceBinding;
    return (action, context) => {
        const binding = createServiceBinding(
            action.occurrenceId,
            `${action.qualifiedId}:binding`,
        );
        // Purpose references select the owning Connected Account; declarations
        // do not authorize an Account, Team member or credential operation.
        const connectedAccountScopes = projectConnectedAccountHostAccessScopes(action.pluginId, context.hostAccessRequests);
        const isObservationIngest = action.qualifiedId ===
            `${CONVERSATION_CORE_PLUGIN_ID_V1}/actions/${CONVERSATION_CORE_PROVIDER_ACTION_IDS_V1.observationIngest}`;
        const isChannelIngress = action.pluginId === CONVERSATION_CORE_PLUGIN_ID_V1 && (
            isObservationIngest || action.qualifiedId ===
                `${CONVERSATION_CORE_PLUGIN_ID_V1}/backgroundServices/${CHANNEL_INGRESS_SUPERVISOR_ID_V1}`
        );
        let channelIngressSessions = false;
        // The provider Action's declaration selects the row-owned port. The
        // supervisor also retains the Session watch used to drain Bot holds.
        const sessionScopes = context.hostAccessRequests.flatMap(({ request, required }) => {
            if (!required || request.capability !== 'sessions') return [];
            if (isChannelIngress && request.id === CHANNEL_BOUND_SESSION_HOST_ACCESS_ID_V1) {
                channelIngressSessions = request.scope.access.includes('read') && request.scope.access.includes('write')
                    && request.scope.machineIds === undefined && request.scope.projectIds === undefined;
                if (isObservationIngest) return [];
            }
            return [Object.freeze({
                access: Object.freeze([...request.scope.access]),
                ...(request.scope.machineIds === undefined ? {} : { machineIds: Object.freeze([...request.scope.machineIds]) }),
                ...(request.scope.projectIds === undefined ? {} : { projectIds: Object.freeze([...request.scope.projectIds]) }),
            })];
        });
        const worktreeAccess = context.hostAccessRequests.flatMap(({ request, required }) =>
            required && request.capability === 'filesystem'
                && request.scope.locations.some(location => location.root === 'workspace' && location.pathPrefix === undefined)
                ? request.scope.access : []);
        return Object.freeze({
            hostAccess: Object.freeze([]),
            serviceBinding: Object.freeze({
                ...binding,
                ...(connectedAccountScopes.length === 0 ? {} : { connectedAccountScopes }),
                sessionScopes: Object.freeze(sessionScopes),
                ...(channelIngressSessions ? { channelIngressSessions: true as const } : {}),
                ...(worktreeAccess.length > 0 ? { worktreeCheckoutAccess: Object.freeze({
                    read: worktreeAccess.includes('read'), write: worktreeAccess.includes('write'),
                }) } : {}),
            }),
        });
    };
}

export function createTargetActionHostPolicyResolver(params?: Readonly<{
    createServiceBinding?: CreatePluginInvocationServiceBinding;
}>): ResolveTargetActionHostPolicy {
    const resolvePolicy = createPluginInvocationHostPolicyResolver(params);
    return (action, context) => {
        const resolved = resolvePolicy(action, context);
        return Object.freeze({
            action: Object.freeze({ ...action, hostAccess: resolved.hostAccess }),
            serviceBinding: resolved.serviceBinding,
        });
    };
}

export function createTargetActionHostBindingResolver(params?: Readonly<{
    createServiceBinding?: CreatePluginInvocationServiceBinding;
    isOccurrenceCurrent?: (action: ResolvedTargetAction) => boolean | Promise<boolean>;
}>): ResolveTargetActionHostBinding {
    const resolvePolicy = createTargetActionHostPolicyResolver({
        ...(params?.createServiceBinding ? { createServiceBinding: params.createServiceBinding } : {}),
    });
    return async (action, context) => {
        if (params?.isOccurrenceCurrent && !await params.isOccurrenceCurrent(action)) {
            throw new PluginError({
                code: 'plugin_generation_stale',
                message: 'Plugin occurrenceId is stale',
            });
        }
        return resolvePolicy(action, context);
    };
}
