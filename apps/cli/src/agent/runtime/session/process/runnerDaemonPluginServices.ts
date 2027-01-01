import { isDeepStrictEqual } from 'node:util';
import { lazyActionSpecRecord } from '@happier-dev/protocol/actions/lazyActionSpecValue';
import { randomUUID } from 'node:crypto';
import type { MemberTranscriptFilesystemWithNativeHome } from '@/plugins/runtime/context/transcripts/fileFollowGrants';
import { sessionProcessEnvironment } from '@/agent/runtime/lifecycle/hostedSessionScope';
import { readSessionTargetPlacement } from '@/subprocess/supervision/sessionTargetRelay';
import { LINUX_USER_SESSION_ENV_KEYS } from '@/utils/processEnv/environmentKeys';
import { buildScopedProcessEnv } from '@/utils/processEnv/buildScopedProcessEnv';
import { logger as hostLogger } from '@/ui/logger';
import { providerBindingLaunchFailure } from '@/plugins/runtime/providerBindings/handoff';
import type { RunnerAgentSessionRuntimeSource } from '@/agent/runtime/registry/engineRegistry/types';
import { registerTranscriptSecret } from '@/api/session/client/transport/transcriptSecretRedaction';
import { readConnectedServiceMaterializedEnvKeysFromEnv } from '@/daemon/connectedServices/connectedServiceChildEnvironment';
import { createManagedProviderAuthorityError } from '@/daemon/agentRuntime/managedProviderAuthorityError';
import type { ScmCommandRunner } from '@/scm/runtime';
import { createRunnerDaemonScmCheckpointPhaseRunner, createRunnerDaemonScmCommandRunner } from './runnerDaemonScmCommand';
import type { RepositoryCheckpointPhaseRunner } from '@/scm/checkpoints/repositoryCheckpointPhaseWire';
import { reportRunnerExternalFollowAcquisitionFailure } from './runnerExternalFollowFailure';
import type { SessionMcpLocalContext } from '@/mcp/runtime/sessionMcpLocalTransport';
import { PLUGIN_SERVICE_DESCRIPTORS } from '@/plugins/runtime/invocation/services/unavailable';
import type { ZodMiniType as ZodType } from 'zod/mini';
import type { $ZodIssue } from 'zod/v4/core';
import { isPluginError, PluginError } from '@happier-dev/plugin-sdk';
import type {
    JsonValue,
} from '@happier-dev/plugin-sdk';
import type {
    PluginActionInputById,
    PluginActionResultById,
    PluginInvocableActionId } from '@happier-dev/plugin-sdk/actions';
import type {
    McpClient as PluginMcpClient } from '@happier-dev/plugin-sdk/mcp';
import type { PreparedHttpRead } from '@happier-dev/plugin-sdk/http';
import { wrapPluginHttpStream } from '@happier-dev/cli-common/plugins/http';
import type {
    PluginCancellationOptions,
    PluginContributionRef,
    PluginServiceId,
    PluginServices } from '@happier-dev/plugin-sdk';
import type {
    ScopedSettingsService,
    SettingsScopeRef,
} from '@happier-dev/plugin-sdk/settings';
import type {
    HostEventEnvelope,
    HostEventId,
    HostEventTarget } from '@happier-dev/plugin-sdk/events';
import type {
    DaemonDatabaseStorageScope,
    StorageScopeService,
} from '@happier-dev/plugin-sdk/storage';
import { parseHostEventPayloadV1 } from '@happier-dev/protocol/plugins/events/hostV1';
import type { HostPluginServices } from '@/agent/runtime/state/currentSessionUiTypes';
import { AgentIsolationMemberNativeIdentitySchema } from './agentRuntimeRunnerProtocol';
import { bindMemberReviewLaunch, type PreparedMemberReviewLaunch } from '@/agent/runtime/bridges/executionRun/memberReviewLaunch';
import {
    bindPluginSessionsSubagentObservation,
    readPluginSessionsSubagentObservation,
} from '@/session/services/pluginSessionsInventory';
import type {
    ProviderBindingStatusRequest,
    ProviderConnectionMutationRequest,
    ProviderConnectionsDescribeRequest,
    ProviderModelLoadRequest,
    ProviderModelProjectionRequest,
    ProviderModelsRequest,
    ProviderModelSettingsMutationRequest,
    ProviderProbeRequest,
    ProviderProfileMigrationConfirmRequest,
    ProviderProfileMigrationConflictConfirmRequest,
    ProviderProfileMigrationPreviewRequest,
    ProviderUsageRefreshRequest,
} from '@happier-dev/plugin-sdk/providers';
import { PLUGIN_ACTION_OUTPUT_SCHEMAS } from '@happier-dev/protocol/actions/actionSpecs';

import type {
    AgentInvocationTurnAdmissionWitness,
} from '@/plugins/runtime/invocation/services/types';
import {
    settleFollowListener,
} from '@/session/external/followListenerSettlement';
import {
    projectAgentRuntimeDaemonServiceTurnWitnessV1,
} from './agentRuntimeDaemonServiceTurnWitness';
import {
    createStableRunnerPluginExecService,
    authorizeResolvedAgentNativeExecLaunchForHost,
    type HostAuthorizedPluginExecLaunch,
    type ResolvedPluginExecutable,
    type AgentProjectPreparation,
} from '@/plugins/runtime/invocation/services/exec';
import {
    RunnerDaemonAgentCliReadinessResultV1Schema,
    RunnerDaemonExternalSessionsAttachResultV1Schema,
    RunnerDaemonExternalSessionsCapabilitiesResultV1Schema,
    RunnerDaemonExternalSessionsFollowEventV1Schema,
    RunnerDaemonExternalSessionsListResultV1Schema,
    RunnerDaemonExternalSessionsTakeoverResultV1Schema,
    RunnerDaemonExternalSessionsTranscriptResultV1Schema,
    RunnerDaemonProviderBootstrapV1Schema,
    retainRunnerDaemonProvider,
    RunnerDaemonProviderTransitionPreparationV1Schema,
    RunnerDaemonPluginHttpStreamMetadataV1Schema,
    RunnerDaemonSharedGatewayHttpBindingV1Schema,
    type RunnerDaemonSharedGatewayHttpBindingV1,
    RunnerDaemonPluginServiceSubscriptionEventV1Schema,
    decodeRunnerDaemonPluginServiceWireValueV1,
    encodeRunnerDaemonPluginServiceWireValueV1,
    type RunnerDaemonManagedProviderBootstrapV1,
    type RunnerDaemonProviderBootstrapV1,
    type RunnerDaemonProviderRetentionV1,
    type RunnerDaemonManagedProviderRetentionV1,
    type RunnerDaemonPluginSettingsScopeV1,
    type RunnerDaemonProviderOperationIdV1,
    type RunnerDaemonPluginServiceOperationV1,
    type RunnerDaemonPluginServiceSubscriptionEventV1,
} from './agentRuntimeDaemonPluginServicesProtocol';

export type RunnerDaemonPluginServicesDispatchOptionsV1 =
    Readonly<{
        signal?: AbortSignal;
        timeoutMs?: number | null;
    }>;

export type RunnerDaemonPluginServicesDispatchV1 = (
    operation: RunnerDaemonPluginServiceOperationV1,
    options?: RunnerDaemonPluginServicesDispatchOptionsV1,
) => Promise<unknown>;

type DaemonServiceId = Exclude<
    PluginServiceId,
    | 'logger'
    | 'sessions'
    | 'managedServices'
    | 'machineProvisioners'
    | 'targetedContributions'
    | 'interactions'
    | 'composerContent'
>;
// Runner protocol V1 keeps its existing `fetch` field/kind; this boundary maps
// that wire spelling to the contracted author/runtime `http` service.
type DaemonServiceWireId = Exclude<DaemonServiceId, 'http'> | 'fetch';
type RunnerPluginEventRef = Parameters<
    PluginServices['events']['plugin']['subscribe']
>[0];

function hostEventDeliveryMatchesTarget(
    target: HostEventTarget,
    deliveryScope: Extract<
        RunnerDaemonPluginServiceSubscriptionEventV1,
        { kind: 'plugin_events.host.subscribe.event_v1' }
    >['event']['scope'],
): boolean {
    if (target.scope.kind === 'account' || target.scope.kind === 'machine') {
        return deliveryScope.kind === target.scope.kind;
    }
    if (deliveryScope.kind !== 'session') {
        return false;
    }
    return target.scope.kind === 'current-session'
        || target.scope.sessionId === deliveryScope.sessionId;
}

const pluginActionOutputSchemas: Readonly<
    Partial<Record<string, ZodType>>
> = lazyActionSpecRecord(() => PLUGIN_ACTION_OUTPUT_SCHEMAS);

type PreparedRunnerDaemonPluginServicesSnapshotV1 = Readonly<{
    availability: Readonly<Record<
        DaemonServiceWireId,
        ReturnType<PluginServices['availability']>
    >>;
    storageConsistency: Readonly<Record<
        'ephemeral' | 'daemonSession' | 'daemon',
        ReturnType<StorageScopeService['consistency']>
            | null
    >>;
    settingsDescriptors: Readonly<Record<
        RunnerDaemonPluginSettingsScopeV1,
        ReturnType<ScopedSettingsService['describe']>
    >>;
    resourceDescriptors: Readonly<
        Record<
            string,
            ReturnType<PluginServices['resources']['describe']>
        >
    >;
    subscriptionCapabilities: Readonly<{
        settingsWatch: boolean;
        eventSubscriptions: readonly Readonly<{
            pluginId: string;
            localId: string;
        }>[];
        resourceWatches: readonly string[];
        notificationPreferencesWatch: boolean;
    }>;
    managedProvider: RunnerDaemonProviderBootstrapV1 | null;
}>;

function isRecord(value: unknown): value is Record<string, unknown> {
    return Boolean(value)
        && typeof value === 'object'
        && !Array.isArray(value);
}

const RUNNER_STORAGE_SCOPE_IDS = [
    'ephemeral',
    'daemonSession',
    'daemon',
] as const;

function isPreparedStorageConsistency(value: unknown): boolean {
    if (!isRecord(value)) return false;
    const keys = Object.keys(value);
    if (
        keys.length !== RUNNER_STORAGE_SCOPE_IDS.length
        || !RUNNER_STORAGE_SCOPE_IDS.every((scope) =>
            Object.prototype.hasOwnProperty.call(value, scope))
    ) {
        return false;
    }
    return RUNNER_STORAGE_SCOPE_IDS.every((scope) => {
        const consistency = value[scope];
        return consistency === null
            || (
                isRecord(consistency)
                && consistency.kind === 'authoritativeSerializable'
                && Object.keys(consistency).length === 1
            );
    });
}

type RunnerAuthorizedLaunchWire = Readonly<{
    command: string;
    args: readonly string[];
    env: Readonly<Record<string, string>>;
    allowedArguments?: readonly string[];
    cwd?: string;
    launcherCwd?: string;
    stdin?: string;
    stdinPreamble?: string;
    timeoutMs?: number;
    maxStdoutBytes?: number;
    maxStderrBytes?: number;
    windowsVerbatimArguments?: true;
    processOwnerTag?: string;
    waitForGracefulRootExitBeforeTreeStop?: true;
}>;

function isRunnerAuthorizedLaunchWire(
    value: unknown,
): value is RunnerAuthorizedLaunchWire {
    return isRecord(value)
        && typeof value.command === 'string'
        && Array.isArray(value.args)
        && value.args.every(
            (entry) => typeof entry === 'string',
        )
        && (value.allowedArguments === undefined || (Array.isArray(value.allowedArguments)
            && value.allowedArguments.every(entry => typeof entry === 'string')))
        && isRecord(value.env)
        && Object.values(value.env).every(
            (entry) => typeof entry === 'string',
        )
        && (
            value.cwd === undefined
            || typeof value.cwd === 'string'
        )
        && (
            value.launcherCwd === undefined
            || typeof value.launcherCwd === 'string'
        )
        && (
            value.stdin === undefined
            || typeof value.stdin === 'string'
        )
        && (
            value.stdinPreamble === undefined
            || typeof value.stdinPreamble === 'string'
        )
        && (
            value.timeoutMs === undefined
            || typeof value.timeoutMs === 'number'
        )
        && (
            value.maxStdoutBytes === undefined
            || typeof value.maxStdoutBytes === 'number'
        )
        && (
            value.maxStderrBytes === undefined
            || typeof value.maxStderrBytes === 'number'
        )
        && (
            value.windowsVerbatimArguments === undefined
            || value.windowsVerbatimArguments === true
        )
        && (
            value.processOwnerTag === undefined
            || typeof value.processOwnerTag === 'string'
        )
        && (
            value.waitForGracefulRootExitBeforeTreeStop === undefined
            || value.waitForGracefulRootExitBeforeTreeStop === true
        );
}

function parsePreparedSnapshot(
    value: unknown,
): PreparedRunnerDaemonPluginServicesSnapshotV1 {
    if (
        !isRecord(value)
        || !isRecord(value.availability)
        || !isPreparedStorageConsistency(value.storageConsistency)
        || !isRecord(value.settingsDescriptors)
        || !Array.isArray(value.settingsDescriptors.account)
        || !Array.isArray(value.settingsDescriptors.daemon)
        || !isRecord(value.resourceDescriptors)
        || !isRecord(value.subscriptionCapabilities)
        || typeof value.subscriptionCapabilities.settingsWatch
            !== 'boolean'
        || !Array.isArray(
            value.subscriptionCapabilities.eventSubscriptions,
        )
        || !value.subscriptionCapabilities.eventSubscriptions
            .every((entry) =>
                isRecord(entry)
                && typeof entry.pluginId === 'string'
                && typeof entry.localId === 'string')
        || !Array.isArray(
            value.subscriptionCapabilities.resourceWatches,
        )
        || !value.subscriptionCapabilities.resourceWatches
            .every((entry) => typeof entry === 'string')
        || typeof value.subscriptionCapabilities
            .notificationPreferencesWatch !== 'boolean'
    ) {
        throw new PluginError({
            code: 'plugin_services_prepare_invalid',
            message:
                'Daemon returned an invalid PluginServices preparation snapshot',
        });
    }
    const managedProvider = value.managedProvider === undefined
        ? null
        : RunnerDaemonProviderBootstrapV1Schema.safeParse(
            value.managedProvider,
        );
    if (
        managedProvider !== null
        && !managedProvider.success
    ) {
        // Keep schema locations, including the leaves of a failed union,
        // without recording credential values or capability paths.
        const projectIssue = (
            issue: $ZodIssue,
            parentPath: readonly (string | number)[] = [],
        ): Array<{ path: (string | number)[]; code: string }> => {
            const path = [...parentPath, ...issue.path.map(
                (part) => typeof part === 'symbol' ? String(part) : part,
            )];
            return issue.code === 'invalid_union'
                ? issue.errors.flatMap((branch) => branch.flatMap(
                    (child) => projectIssue(child, path),
                ))
                : [{ path, code: issue.code }];
        };
        const issues = managedProvider.error.issues.flatMap(
            (issue) => projectIssue(issue),
        );
        throw new PluginError({
            code: 'plugin_services_prepare_invalid',
            message: 'Daemon returned an invalid managed Provider preparation bootstrap: '
                + issues.map(({ path, code }) => JSON.stringify(
                    `${path.join('.') || '<root>'}:${code}`,
                )).join(', '),
            details: { issues },
        });
    }
    return Object.freeze({
        ...(value as Omit<
            PreparedRunnerDaemonPluginServicesSnapshotV1,
            'managedProvider'
        >),
        managedProvider:
            managedProvider === null
                ? null
                : managedProvider.data,
    });
}

type PrepareProviderReplacement = NonNullable<RunnerAgentSessionRuntimeSource['prepareProviderBindingReplacement']>;

export async function prepareRunnerProviderBindingReplacement(
    input: Parameters<PrepareProviderReplacement>[0] & { dispatch: RunnerDaemonPluginServicesDispatchV1 },
): ReturnType<PrepareProviderReplacement> {
    const invocationId = randomUUID();
    const cleanup = async () => {
        try {
            await input.dispatch({ kind: 'plugin_services.close_v1', requestId: randomUUID(), invocationId });
        } catch {
            hostLogger.infoFile('[RunnerDaemonPluginServices] Provider replacement cleanup unavailable');
        }
    };
    try {
        const value = await input.dispatch({
            kind: 'plugin_services.prepare_v1', requestId: randomUUID(), invocationId,
            providerTransition: input.selection,
            ...(input.requesterProviderConnection ? { requesterProviderConnection: input.requesterProviderConnection } : {}),
        }, { signal: input.signal });
        const preparation = RunnerDaemonProviderTransitionPreparationV1Schema.safeParse(
            isRecord(value) ? value.providerTransition : undefined,
        );
        if (!preparation.success) {
            throw providerBindingLaunchFailure('provider_materialization_failed', 'Daemon Provider replacement materialization is unavailable');
        }
        return { ...preparation.data, cleanup };
    } catch (error) {
        await cleanup();
        throw error;
    }
}

function decodeRunnerDaemonPluginServiceJsonValueV1<
    T extends JsonValue,
>(
    value: Parameters<
        typeof decodeRunnerDaemonPluginServiceWireValueV1
    >[0],
): T;
function decodeRunnerDaemonPluginServiceJsonValueV1(
    value: Parameters<
        typeof decodeRunnerDaemonPluginServiceWireValueV1
    >[0],
): JsonValue {
    const decoded =
        decodeRunnerDaemonPluginServiceWireValueV1(value);
    const convert = (
        candidate: ReturnType<
            typeof decodeRunnerDaemonPluginServiceWireValueV1
        >,
    ): JsonValue => {
        if (candidate instanceof Uint8Array) {
            throw new PluginError({
                code: 'plugin_service_json_value_invalid',
                message:
                    'Binary data is not valid in this JSON service event',
            });
        }
        if (Array.isArray(candidate)) {
            return candidate.map((entry) => convert(entry));
        }
        if (
            candidate !== null
            && typeof candidate === 'object'
        ) {
            return Object.fromEntries(
                Object.entries(candidate).map(
                    ([key, entry]) => [key, convert(entry)],
                ),
            );
        }
        return candidate;
    };
    return convert(decoded);
}

function throwUnavailable(
    serviceId: PluginServiceId,
    availability: ReturnType<PluginServices['availability']>,
): never {
    throw new PluginError({
        code:
            availability.status === 'available'
                ? 'plugin_service_unavailable'
                : availability.code,
        message: `Plugin service '${serviceId}' is unavailable in the current runner invocation`,
        details: { serviceId },
    });
}

function failPreparedStorageConsistency(
    scope: string,
): never {
    throw new PluginError({
        code: 'plugin_storage_consistency_unavailable',
        message:
            `Daemon did not provide storage consistency for '${scope}'`,
    });
}

function readDaemonWitness(
    read:
        | (() => AgentInvocationTurnAdmissionWitness | null)
        | undefined,
) {
    const witness = read?.();
    return witness
        ? projectAgentRuntimeDaemonServiceTurnWitnessV1(witness)
        : undefined;
}

type MemberTranscriptFilesystemReader = () => Promise<MemberTranscriptFilesystemWithNativeHome | undefined>;
const memberTranscriptFilesystems = new WeakMap<PluginServices, MemberTranscriptFilesystemReader>();

/** Host-only accessor bound to the original admitted Run service bag. Metadata
 * is read when the provider journal opens, after native launch preparation. */
export function readRunnerDaemonMemberTranscriptFilesystem(services: PluginServices): MemberTranscriptFilesystemReader | undefined {
    return memberTranscriptFilesystems.get(services);
}

/** Carry the invocation's private filesystem reader when its host narrows the Action service. */
export function carryRunnerDaemonMemberTranscriptFilesystem(source: PluginServices, bound: PluginServices): void {
    const reader = memberTranscriptFilesystems.get(source);
    if (reader) memberTranscriptFilesystems.set(bound, reader);
}

export async function prepareRunnerDaemonPluginServices(
    input: Readonly<{
        invocationId: string;
        /** Private host port; not exposed in the plugin service bag. */
        bindHostScmCommandRunner?(runner: ScmCommandRunner, checkpointPhaseRunner: RepositoryCheckpointPhaseRunner): void;
        /** Current host-resolved Session/Run scope, including late profile materialization. */
        readLaunchEnvironment?(): Readonly<Record<string, string>>;
        /** Host-authored child cwd; only snapshot-backed Run invocations use it. */
        executionRunCwd?: string;
        presetAgentCliEnvironment?: Readonly<Record<string, string>>;
        processOwner?: import('@/processes/ownerTag').ProcessOwnerRef;
        /** Told while this Run's launch waits for a person's answer about the Project's setup steps. */
        onProjectSetupQuestion?(open: boolean): void;
        dispatch: RunnerDaemonPluginServicesDispatchV1;
        signal: AbortSignal;
        isAuthorityTransitionError?(error: unknown): boolean;
        readActiveTurnAdmissionWitness?():
            AgentInvocationTurnAdmissionWitness | null;
        readManagedProviderRetention?():
            | RunnerDaemonManagedProviderRetentionV1
            | null
            | Promise<
                RunnerDaemonManagedProviderRetentionV1 | null
            >;
        bindManagedServices?(input: Readonly<{
            /** Daemon-admitted invocation that owns this binding's Agent supervision claims. */
            invocationId: string;
            authorizePreparedLaunch: import('@/plugins/runtime/invocation/services/exec').HostPreparedPluginExecLaunchAuthorizer;
            connectedAccounts:
                PluginServices['connectedAccounts'];
            exec: PluginServices['exec'];
            managedProvider: Readonly<{
                bootstrap:
                    RunnerDaemonManagedProviderBootstrapV1;
                connectedAccounts:
                    PluginServices['connectedAccounts'];
                exec: PluginServices['exec'];
                isCurrent(): boolean;
            }> | null;
        }>): PluginServices['managedServices'];
        onManagedProviderStarted?(input: Readonly<{
            bootstrap: RunnerDaemonProviderBootstrapV1;
            reportSharedGatewayOutage(report: import('@/plugins/runtime/invocation/services/managedProviderRequestOutage').ManagedProviderRequestOutageReport): Promise<boolean>;
            readSharedGatewayAccess(options?: Readonly<{ signal?: AbortSignal }>): Promise<RunnerDaemonSharedGatewayHttpBindingV1>;
            materialize(input: Readonly<{
                endpointUrl: string;
                credentialPlaceholder: string | null;
            }>): Promise<unknown>;
            registerLaunchEnvironmentTransformer(
                transform: (
                    environment: Readonly<Record<string, string>>,
                ) => Readonly<Record<string, string>>,
            ): void;
        }>): Promise<void>;
        local: Pick<
            HostPluginServices,
            | 'availability'
            | 'backgroundServices'
            | 'logger'
            | 'sessions'
            | 'managedServices'
            | 'machineProvisioners'
            | 'deploymentSource'
            | 'targetedContributions'
            | 'interactions'
            | 'composerContent'
            | 'exec'
        >;
    }>,
): Promise<PluginServices> {
    const dispatchInInvocation: RunnerDaemonPluginServicesDispatchV1 = (operation, options) =>
        input.dispatch(operation, {
            ...options,
            signal: options?.signal
                ? AbortSignal.any([input.signal, options.signal])
                : input.signal,
        });
    let prepared:
        PreparedRunnerDaemonPluginServicesSnapshotV1;
    let prepareInFlight:
        Promise<PreparedRunnerDaemonPluginServicesSnapshotV1>
        | null = null;
    let prepareRevision = 0;
    let managedProviderRetention:
        RunnerDaemonProviderRetentionV1 | null = null;
    let refreshManagedServicesBinding:
        (() => void) | null = null;
    let launchEnvironmentTransformer:
        ((environment: Readonly<Record<string, string>>) =>
            Readonly<Record<string, string>>) | null = null;
    const startPreparedManagedProvider = async (
        snapshot: PreparedRunnerDaemonPluginServicesSnapshotV1,
        send: RunnerDaemonPluginServicesDispatchV1 = dispatchInInvocation,
    ): Promise<void> => {
        if (!snapshot.managedProvider) return;
        await send({
            kind: 'plugin_services.managed_provider.start_v1',
            requestId: randomUUID(),
            invocationId: input.invocationId,
            retained: retainRunnerDaemonProvider(
                snapshot.managedProvider,
            ),
        });
    };
    const prepareCurrentAuthority = async (
        send: RunnerDaemonPluginServicesDispatchV1 = dispatchInInvocation,
    ) => {
        prepareInFlight ??= (async () => {
            const requestedRetention =
                managedProviderRetention ?? await input.readManagedProviderRetention?.() ?? null;
            managedProviderRetention = requestedRetention;
            const snapshot = parsePreparedSnapshot(
                await send({
                kind: 'plugin_services.prepare_v1',
                requestId: randomUUID(),
                invocationId: input.invocationId,
                ...(input.processOwner?.kind === 'run' ? { executionRunId: input.processOwner.runId } : {}),
                ...(input.executionRunCwd ? { executionRunCwd: input.executionRunCwd } : {}),
                ...(input.presetAgentCliEnvironment ? { presetAgentCliEnvironment: input.presetAgentCliEnvironment } : {}),
                ...(managedProviderRetention
                    ? { managedProviderRetention }
                    : {}),
                ...(() => {
                    const witness = readDaemonWitness(
                        input.readActiveTurnAdmissionWitness,
                    );
                    return witness ? { witness } : {};
                })(),
                }),
            );
            prepareRevision += 1;
            if (
                requestedRetention
                && (!snapshot.managedProvider
                    ? 'connectedAccount' in requestedRetention
                    : !isDeepStrictEqual(requestedRetention, retainRunnerDaemonProvider(snapshot.managedProvider)))
            ) {
                throw new PluginError({
                    code:
                        'plugin_services_managed_provider_retention_mismatch',
                    message:
                        'Replacement daemon returned a different managed Provider than the retained Session authority',
                });
            }
            prepared = snapshot;
            refreshManagedServicesBinding?.();
            if (refreshManagedServicesBinding) {
                await startPreparedManagedProvider(snapshot, send);
                managedProviderRetention = snapshot.managedProvider
                    ? retainRunnerDaemonProvider(
                        snapshot.managedProvider,
                    )
                    : requestedRetention;
            }
            return snapshot;
        })();
        const pending = prepareInFlight;
        try {
            return await pending;
        } finally {
            if (prepareInFlight === pending) {
                prepareInFlight = null;
            }
        }
    };
    prepared = await prepareCurrentAuthority();
    const availability = (serviceId: PluginServiceId) => {
        // The local pre-bridge Exec deliberately has no managed-service
        // authority. Successful binding below supplies the qualified facade
        // before this service bag can be exported.
        if (serviceId === 'managedServices' && input.bindManagedServices) {
            return Object.freeze({ status: 'available' as const });
        }
        if (
            serviceId === 'logger'
            || serviceId === 'backgroundServices'
            || serviceId === 'sessions'
            || serviceId === 'managedServices'
            || serviceId === 'machineProvisioners'
            || serviceId === 'targetedContributions'
            || serviceId === 'interactions'
            || serviceId === 'composerContent'
        ) {
            return input.local.availability(serviceId);
        }
        return serviceId === 'http'
            ? prepared.availability.fetch
            : prepared.availability[serviceId];
    };
    const readErrorCode = (error: unknown): string | null =>
        isPluginError(error) ? error.code : null;
    const dispatch = async <T>(
        operation: RunnerDaemonPluginServiceOperationV1,
        options?: RunnerDaemonPluginServicesDispatchOptionsV1,
    ): Promise<T> => {
        const observedPrepareRevision = prepareRevision;
        const lifecycleCleanup =
            operation.kind === 'plugin_services.close_v1'
            || operation.kind
                === 'plugin_services.subscription.close_v1'
            || operation.kind === 'plugin_mcp.client.close_v1'
            || operation.kind === 'plugin_fetch.prepared_read.dispose_v1'
            || operation.kind === 'plugin_fetch.stream.close_v1'
            || operation.kind === 'host_member_transcript.close_v1'
            || operation.kind
                === 'plugin_exec.launch.release_v1'
            || operation.kind === 'plugin_sessions.external.close_list_v1'
            || operation.kind
                === 'plugin_storage.transaction.rollback_v1';
        // Cleanup keeps its own existing lifetime after the invocation retires.
        const send = lifecycleCleanup ? input.dispatch : dispatchInInvocation;
        const ensurePreparedAfterObservedAuthority = async () => {
            if (prepareRevision !== observedPrepareRevision) {
                return prepared;
            }
            return await prepareCurrentAuthority(send);
        };
        try {
            return await send(operation, options) as T;
        } catch (error) {
            if (
                readErrorCode(error)
                === 'plugin_services_invocation_unavailable'
            ) {
                if (
                    lifecycleCleanup
                    && operation.kind
                        !== 'plugin_services.close_v1'
                ) {
                    throw error;
                }
                // The daemon proved this exact request was rejected before
                // reaching any canonical service method. Reprepare the same
                // invocation on the current authority and retry once.
                await ensurePreparedAfterObservedAuthority();
                return await send(
                    operation,
                    options,
                ) as T;
            }
            if (input.isAuthorityTransitionError?.(error)) {
                // The failed request may have reached its old daemon. Never
                // replay it. Preparing B is lifecycle-only and makes the
                // next caller operation usable while preserving ambiguity.
                if (!lifecycleCleanup) {
                    await ensurePreparedAfterObservedAuthority()
                        .catch(() => undefined);
                }
            }
            throw error;
        }
    };
    const requestBase = () => {
        const witness = readDaemonWitness(
            input.readActiveTurnAdmissionWitness,
        );
        return {
            requestId: randomUUID(),
            invocationId: input.invocationId,
            ...(witness ? { witness } : {}),
        };
    };
    input.bindHostScmCommandRunner?.(createRunnerDaemonScmCommandRunner({ dispatch, requestBase }),
        createRunnerDaemonScmCheckpointPhaseRunner({ dispatch, requestBase }));
    type LoggerEntry = Extract<
        RunnerDaemonPluginServiceOperationV1,
        { kind: 'plugin_logger.write_v1' }
    >['entry'];
    const enqueueLoggerEntry = (entry: LoggerEntry): void => {
        try {
            void dispatch({
                kind: 'plugin_logger.write_v1',
                ...requestBase(),
                entry,
            }).catch(() => undefined);
        } catch {
            // Logging remains strictly failure-isolated from plugin work.
        }
    };
    type LogMethod = PluginServices['logger']['debug'];
    const enqueueLog = (
        level: 'debug' | 'info' | 'warn' | 'error',
        message: Parameters<LogMethod>[0],
        fields?: Parameters<LogMethod>[1],
    ): void => {
        try {
            enqueueLoggerEntry({
                kind: 'log',
                level,
                message,
                ...(fields
                    ? {
                        fields:
                            encodeRunnerDaemonPluginServiceWireValueV1(
                                fields,
                            ),
                    }
                    : {}),
            });
        } catch {
            // Invalid plugin-controlled fields cannot affect plugin work.
        }
    };
    const logger = Object.freeze({
        debug(
            message: Parameters<LogMethod>[0],
            fields?: Parameters<LogMethod>[1],
        ) {
            enqueueLog('debug', message, fields);
        },
        info(
            message: Parameters<LogMethod>[0],
            fields?: Parameters<LogMethod>[1],
        ) {
            enqueueLog('info', message, fields);
        },
        warn(
            message: Parameters<LogMethod>[0],
            fields?: Parameters<LogMethod>[1],
        ) {
            enqueueLog('warn', message, fields);
        },
        error(
            message: Parameters<LogMethod>[0],
            fields?: Parameters<LogMethod>[1],
        ) {
            enqueueLog('error', message, fields);
        },
        diagnostic(
            data: Parameters<
                PluginServices['logger']['diagnostic']
            >[0],
        ) {
            try {
                enqueueLoggerEntry({
                    kind: 'diagnostic',
                    data: {
                        code: data.code,
                        severity: data.severity,
                        ...(data.message !== undefined
                            ? { message: data.message }
                            : {}),
                        ...(data.details !== undefined
                            ? {
                                details:
                                    encodeRunnerDaemonPluginServiceWireValueV1(
                                        data.details,
                                    ),
                            }
                            : {}),
                        ...(data.remediation !== undefined
                            ? { remediation: data.remediation }
                            : {}),
                    },
                });
            } catch {
                // Diagnostics stay failure-isolated from plugin work.
            }
        },
    } satisfies PluginServices['logger']);
    const assertAvailable = (serviceId: DaemonServiceId): void => {
        const state = availability(serviceId);
        if (state.status !== 'available') {
            throwUnavailable(serviceId, state);
        }
    };
    const assertSubscriptionAvailable = (
        serviceId: DaemonServiceId,
        available: boolean,
    ): void => {
        assertAvailable(serviceId);
        if (!available) {
            throw new PluginError({
                code: 'plugin_service_subscription_unavailable',
                message:
                    `Plugin service '${serviceId}' subscription is unavailable for this invocation`,
            });
        }
    };
    const invokeProvider = async <TResult>(
        operation: RunnerDaemonProviderOperationIdV1,
        request: unknown,
        signal?: AbortSignal,
    ): Promise<TResult> => {
        assertAvailable('providers');
        return await dispatch<TResult>({
            kind: 'plugin_providers.invoke_v1',
            ...requestBase(),
            operation,
            request: encodeRunnerDaemonPluginServiceWireValueV1(
                request,
            ),
        }, signal ? { signal } : undefined);
    };
    const providers: PluginServices['providers'] = Object.freeze({
        // The daemon bridge carries no Batch operation.
        batch: PLUGIN_SERVICE_DESCRIPTORS.providers.createUnavailable().batch,
        usage: Object.freeze({
            async refresh(request: ProviderUsageRefreshRequest, options?: PluginCancellationOptions) {
                return await invokeProvider<Awaited<ReturnType<
                    PluginServices['providers']['usage']['refresh']
                >>>('usage.refresh', request, options?.signal);
            },
        }),
        connections: Object.freeze({
            async describe(request: ProviderConnectionsDescribeRequest, options?: PluginCancellationOptions) {
                return await invokeProvider<Awaited<ReturnType<
                    PluginServices['providers']['connections']['describe']
                >>>('connections.describe', request, options?.signal);
            },
            async mutate(request: ProviderConnectionMutationRequest, options?: PluginCancellationOptions) {
                return await invokeProvider<Awaited<ReturnType<
                    PluginServices['providers']['connections']['mutate']
                >>>('connections.mutate', request, options?.signal);
            },
            async bindingStatus(request: ProviderBindingStatusRequest, options?: PluginCancellationOptions) {
                return await invokeProvider<Awaited<ReturnType<
                    PluginServices['providers']['connections']['bindingStatus']
                >>>('connections.bindingStatus', request, options?.signal);
            },
        }),
        catalog: Object.freeze({
            async probe(request: ProviderProbeRequest, options?: PluginCancellationOptions) {
                return await invokeProvider<Awaited<ReturnType<
                    PluginServices['providers']['catalog']['probe']
                >>>('catalog.probe', request, options?.signal);
            },
            async listModels(request: ProviderModelsRequest, options?: PluginCancellationOptions) {
                return await invokeProvider<Awaited<ReturnType<
                    PluginServices['providers']['catalog']['listModels']
                >>>('catalog.listModels', request, options?.signal);
            },
            async setModelLoad(request: ProviderModelLoadRequest, options?: PluginCancellationOptions) {
                return await invokeProvider<Awaited<ReturnType<
                    PluginServices['providers']['catalog']['setModelLoad']
                >>>('catalog.setModelLoad', request, options?.signal);
            },
            async projectModels(request: ProviderModelProjectionRequest, options?: PluginCancellationOptions) {
                return await invokeProvider<Awaited<ReturnType<
                    PluginServices['providers']['catalog']['projectModels']
                >>>('catalog.projectModels', request, options?.signal);
            },
            async mutateModelSettings(request: ProviderModelSettingsMutationRequest, options?: PluginCancellationOptions) {
                return await invokeProvider<Awaited<ReturnType<
                    PluginServices['providers']['catalog']['mutateModelSettings']
                >>>('catalog.mutateModelSettings', request, options?.signal);
            },
        }),
        migrations: Object.freeze({
            async preview(request: ProviderProfileMigrationPreviewRequest, options?: PluginCancellationOptions) {
                return await invokeProvider<Awaited<ReturnType<
                    PluginServices['providers']['migrations']['preview']
                >>>('migrations.preview', request, options?.signal);
            },
            async confirm(request: ProviderProfileMigrationConfirmRequest, options?: PluginCancellationOptions) {
                return await invokeProvider<Awaited<ReturnType<
                    PluginServices['providers']['migrations']['confirm']
                >>>('migrations.confirm', request, options?.signal);
            },
            async confirmConflict(request: ProviderProfileMigrationConflictConfirmRequest, options?: PluginCancellationOptions) {
                return await invokeProvider<Awaited<ReturnType<
                    PluginServices['providers']['migrations']['confirmConflict']
                >>>('migrations.confirmConflict', request, options?.signal);
            },
        }),
    });
    function executeAction<K extends PluginInvocableActionId>(
        actionId: K,
        actionInput: PluginActionInputById[K],
        options?: PluginCancellationOptions,
    ): Promise<PluginActionResultById[K]>;
    function executeAction(
        action: PluginContributionRef,
        actionInput: JsonValue,
        options?: PluginCancellationOptions,
    ): Promise<JsonValue | void>;
    async function executeAction(
        actionOrRef: PluginInvocableActionId | PluginContributionRef,
        actionInput: PluginActionInputById[PluginInvocableActionId] | JsonValue,
        options?: PluginCancellationOptions,
    ): Promise<unknown> {
        if (typeof actionOrRef !== 'string') {
            throw new PluginError({
                code:
                    'plugin_action_generation_private_unavailable',
                message:
                    'A retained Runner cannot substitute the current plugin generation for an exact generation-private action handler',
            });
        }
        assertAvailable('actions');
        const wireResult = await dispatch({
            kind: 'plugin_actions.execute_v1',
            ...requestBase(),
            actionId: actionOrRef,
            input:
                encodeRunnerDaemonPluginServiceWireValueV1(
                    actionInput,
                ),
        }, options?.signal
            ? { signal: options.signal }
            : undefined);
        const outputSchema = pluginActionOutputSchemas[actionOrRef];
        const parsedOutput = outputSchema?.safeParse(wireResult);
        if (!parsedOutput?.success) {
            throw new PluginError({
                code: 'plugin_action_result_schema_invalid',
                message:
                    'Plugin action result does not match its canonical output schema',
            });
        }
        return parsedOutput.data;
    }

    async function executeContributedActionWithOrigin(): Promise<never> {
        throw new PluginError({
            code: 'plugin_action_generation_private_unavailable',
            message: 'A retained Runner cannot substitute the current plugin generation for an exact generation-private action handler',
        });
    }

    async function executeAdmittedTargetedOperation(): Promise<never> {
        throw new PluginError({
            code: 'plugin_action_generation_private_unavailable',
            message: 'A retained Runner cannot substitute the current plugin generation for an exact admitted targeted operation',
        });
    }

    async function observeContributedAction(): Promise<never> {
        throw new PluginError({
            code: 'plugin_action_read_observation_unavailable',
            message: 'A retained Runner has no contributed Action read-observation callback transport',
        });
    }

    const actions: PluginServices['actions'] = Object.freeze({
        execute: executeAction,
        observe: observeContributedAction,
        executeAdmittedTargetedOperation,
        observeAdmittedTargetedOperation: executeAdmittedTargetedOperation,
        executeWithExecutionOrigin: executeContributedActionWithOrigin,
        executeAdmittedTargetedOperationWithExecutionOrigin: executeAdmittedTargetedOperation,
    } satisfies PluginServices['actions']);
    const createStorageScope = (
        scope: keyof PreparedRunnerDaemonPluginServicesSnapshotV1[
            'storageConsistency'
        ],
    ): StorageScopeService => Object.freeze({
        consistency() {
            assertAvailable('storage');
            return prepared.storageConsistency[scope]
                ?? failPreparedStorageConsistency(scope);
        },
        async get<T extends JsonValue = JsonValue>(key: string, options?: { signal?: AbortSignal }) {
            assertAvailable('storage');
            return await dispatch<T | null>({
                kind: 'plugin_storage.get_v1',
                ...requestBase(),
                scope,
                key,
            }, options?.signal ? { signal: options.signal } : undefined);
        },
        async set(key, value, options) {
            assertAvailable('storage');
            await dispatch<null>({
                kind: 'plugin_storage.set_v1',
                ...requestBase(),
                scope,
                key,
                value:
                    encodeRunnerDaemonPluginServiceWireValueV1(
                        value,
                    ),
            }, options?.signal ? { signal: options.signal } : undefined);
        },
        async delete(key, options) {
            assertAvailable('storage');
            await dispatch<null>({
                kind: 'plugin_storage.delete_v1',
                ...requestBase(),
                scope,
                key,
            }, options?.signal ? { signal: options.signal } : undefined);
        },
        async list(options) {
            assertAvailable('storage');
            return await dispatch({
                kind: 'plugin_storage.list_v1',
                ...requestBase(),
                scope,
                ...(options?.cursor
                    ? { cursor: options.cursor }
                    : {}),
                ...(options?.limit !== undefined
                    ? { limit: options.limit }
                    : {}),
                ...(options?.prefix !== undefined
                    ? { prefix: options.prefix }
                    : {}),
            }, options?.signal ? { signal: options.signal } : undefined);
        },
        async transaction(operation, options) {
            assertAvailable('storage');
            const transactionId = randomUUID();
            await dispatch<null>({
                kind: 'plugin_storage.transaction.open_v1',
                ...requestBase(),
                transactionId,
                scope,
            }, options?.signal
                ? { signal: options.signal }
                : undefined);
            const transaction = Object.freeze({
                async get<T extends JsonValue = JsonValue>(
                    key: string,
                    commandOptions?: Readonly<{
                        signal?: AbortSignal;
                    }>,
                ) {
                    return await dispatch<T | null>({
                        kind:
                            'plugin_storage.transaction.get_v1',
                        ...requestBase(),
                        transactionId,
                        key,
                    }, commandOptions?.signal
                        ? { signal: commandOptions.signal }
                        : undefined);
                },
                async set(
                    key: string,
                    value: JsonValue,
                    commandOptions?: Readonly<{
                        signal?: AbortSignal;
                    }>,
                ) {
                    await dispatch<null>({
                        kind:
                            'plugin_storage.transaction.set_v1',
                        ...requestBase(),
                        transactionId,
                        key,
                        value:
                            encodeRunnerDaemonPluginServiceWireValueV1(
                                value,
                            ),
                    }, commandOptions?.signal
                        ? { signal: commandOptions.signal }
                        : undefined);
                },
                async delete(
                    key: string,
                    commandOptions?: Readonly<{
                        signal?: AbortSignal;
                    }>,
                ) {
                    await dispatch<null>({
                        kind:
                            'plugin_storage.transaction.delete_v1',
                        ...requestBase(),
                        transactionId,
                        key,
                    }, commandOptions?.signal
                        ? { signal: commandOptions.signal }
                        : undefined);
                },
            });
            try {
                const value = await operation(transaction);
                await dispatch<null>({
                    kind:
                        'plugin_storage.transaction.commit_v1',
                    ...requestBase(),
                    transactionId,
                }, options?.signal
                    ? { signal: options.signal }
                    : undefined);
                return value;
            } catch (error) {
                await dispatch<null>({
                    kind:
                        'plugin_storage.transaction.rollback_v1',
                    requestId: randomUUID(),
                    invocationId: input.invocationId,
                    transactionId,
                }, {
                    timeoutMs: 1_000,
                }).catch(() => undefined);
                throw error;
            }
        },
    } satisfies StorageScopeService);
    // The runner protocol carries only the existing daemon KV surface. It has
    // no database operation or file-handle authority, so do not manufacture a
    // second SQLite owner across this process boundary.
    const daemonStorage: DaemonDatabaseStorageScope = Object.freeze({
        ...createStorageScope('daemon'),
        async getMany<T extends JsonValue = JsonValue>(keys: readonly string[], options?: { signal?: AbortSignal }) {
            assertAvailable('storage');
            return await dispatch<readonly (T | null)[]>({
                kind: 'plugin_storage.get_many_v1',
                ...requestBase(),
                keys: [...keys],
            }, options?.signal ? { signal: options.signal } : undefined);
        },
        async database(): Promise<never> {
            assertAvailable('storage');
            throw new PluginError({
                code: 'daemon_database_unavailable',
                message: 'Daemon database access is unavailable in the runner process',
            });
        },
    });
    const storage: PluginServices['storage'] = Object.freeze({
        ephemeral: createStorageScope('ephemeral'),
        daemonSession: createStorageScope('daemonSession'),
        daemon: daemonStorage,
    });
    const createDaemonSubscription = <T>(
        serviceId: DaemonServiceId,
        label: string,
        createOpen: (
            subscriptionId: string,
        ) => RunnerDaemonPluginServiceOperationV1,
        decode: (
            event: RunnerDaemonPluginServiceSubscriptionEventV1,
        ) => T | null,
        listener: (event: T) => void | Promise<void>,
        recoverLostHandle: boolean,
        cancellationSignal?: AbortSignal,
        /**
         * Acknowledge each delivery on the next request so the daemon-side publisher stays in
         * custody of the event until this listener has actually run. Only subscriptions whose
         * daemon owner does its own accounting (Plugin and Host Events) opt in; every other
         * subscription keeps its fire-and-forget transport semantics.
         */
        acknowledgeDelivery = false,
        admission?: Readonly<{ opened(): void; failed(error: unknown): void }>,
        /** The daemon end is gone. What it last said no longer holds until a new one says it again. */
        onInterrupted?: () => void,
    ): Readonly<{ dispose(): void }> => {
        assertAvailable(serviceId);
        const controller = new AbortController();
        let disposed = false;
        let activeSubscriptionId: string | null = null;
        const abortFromInvocation = () => {
            controller.abort(input.signal.reason);
        };
        const abortFromCancellation = () => {
            controller.abort(cancellationSignal?.reason);
            if (activeSubscriptionId) {
                close(activeSubscriptionId);
            }
        };
        if (input.signal.aborted) {
            abortFromInvocation();
        } else {
            input.signal.addEventListener(
                'abort',
                abortFromInvocation,
                { once: true },
            );
        }
        const close = (subscriptionId: string): void => {
            void dispatch<null>({
                kind:
                    'plugin_services.subscription.close_v1',
                requestId: randomUUID(),
                invocationId: input.invocationId,
                subscriptionId,
            }, {
                timeoutMs: 1_000,
            }).catch(() => undefined);
        };
        if (cancellationSignal?.aborted) {
            abortFromCancellation();
        } else {
            cancellationSignal?.addEventListener(
                'abort',
                abortFromCancellation,
                { once: true },
            );
        }
        const abortAdmission = () => {
            admission?.failed(controller.signal.reason);
            if (activeSubscriptionId) {
                close(activeSubscriptionId);
                activeSubscriptionId = null;
            }
        };
        if (admission) {
            if (controller.signal.aborted) abortAdmission();
            else controller.signal.addEventListener('abort', abortAdmission, { once: true });
        }
        const deliver = async (
            event: T,
        ): Promise<'settled' | 'rejected'> => {
            if (controller.signal.aborted) return 'settled';
            try {
                await listener(event);
                return 'settled';
            } catch {
                // Only the status crosses the wire; listener detail stays in this process. The
                // diagnostic itself must not end the subscription — a failed listener is an
                // isolated delivery failure the daemon owner decides about, and later events
                // still have to arrive.
                try {
                    input.local.logger.warn(`${label} listener failed`);
                } catch {
                    // A logger that cannot record this is not a reason to stop delivering.
                }
                return 'rejected';
            }
        };
        const pump = async (): Promise<void> => {
            while (!controller.signal.aborted) {
                const subscriptionId = randomUUID();
                activeSubscriptionId = subscriptionId;
                try {
                    await dispatch<null>(
                        createOpen(subscriptionId),
                        { signal: controller.signal },
                    );
                } catch (error) {
                    if (
                        !controller.signal.aborted
                        && input.isAuthorityTransitionError?.(
                            error,
                        )
                    ) {
                        continue;
                    }
                    admission?.failed(error);
                    return;
                }
                if (controller.signal.aborted) return;
                admission?.opened();
                try {
                    let acknowledgement:
                        | 'settled'
                        | 'rejected'
                        | undefined;
                    while (!controller.signal.aborted) {
                        const sentRejection =
                            acknowledgement === 'rejected';
                        const rawEvent =
                            await dispatch<unknown>({
                                kind:
                                    'plugin_services.subscription.next_v1',
                                ...requestBase(),
                                subscriptionId,
                                ...(acknowledgement
                                    ? { acknowledgement }
                                    : {}),
                            }, {
                                signal: controller.signal,
                                timeoutMs: null,
                            });
                        acknowledgement = undefined;
                        // A rejection acknowledgement is answered without an event: the daemon
                        // owner decides what a failed listener means, and this loop keeps going.
                        if (sentRejection && rawEvent === null) continue;
                        const parsed =
                            RunnerDaemonPluginServiceSubscriptionEventV1Schema
                                .safeParse(rawEvent);
                        const event = parsed.success
                            && parsed.data.invocationId
                                === input.invocationId
                            && parsed.data.subscriptionId
                                === subscriptionId
                            ? decode(parsed.data)
                            : null;
                        if (event === null) {
                            throw new PluginError({
                                code:
                                    'plugin_service_subscription_event_invalid',
                                message:
                                    `Daemon returned an invalid ${label} event`,
                            });
                        }
                        const outcome = await deliver(event);
                        if (acknowledgeDelivery) {
                            acknowledgement = outcome;
                        }
                    }
                } catch (error) {
                    if (controller.signal.aborted) return;
                    onInterrupted?.();
                    close(subscriptionId);
                    if (
                        recoverLostHandle
                        && readErrorCode(error)
                            === 'plugin_service_subscription_unavailable'
                    ) {
                        continue;
                    }
                    if (
                        !input.isAuthorityTransitionError?.(
                            error,
                        )
                    ) {
                        return;
                    }
                }
            }
        };
        void pump();
        return Object.freeze({
            dispose() {
                if (disposed) return;
                disposed = true;
                input.signal.removeEventListener(
                    'abort',
                    abortFromInvocation,
                );
                cancellationSignal?.removeEventListener(
                    'abort',
                    abortFromCancellation,
                );
                controller.signal.removeEventListener('abort', abortAdmission);
                controller.abort();
                if (activeSubscriptionId) {
                    close(activeSubscriptionId);
                }
            },
        });
    };
    const openSetupQuestions = new Set<symbol>();
    /** Listens only while the launch is being authorized, so no answer, Stop or lost daemon leaves the question standing. */
    const whileWatchingSetupQuestion = async <T>(authorize: () => Promise<T>): Promise<T> => {
        const report = input.onProjectSetupQuestion;
        if (!report) return await authorize();
        const launch = Symbol();
        const set = (open: boolean) => {
            const before = openSetupQuestions.size > 0;
            if (open) openSetupQuestions.add(launch); else openSetupQuestions.delete(launch);
            const after = openSetupQuestions.size > 0;
            if (after !== before) report(after);
        };
        const watching = createDaemonSubscription('exec', 'Project setup question',
            subscriptionId => ({ kind: 'plugin_exec.launch.setup_question.open_v1', ...requestBase(), subscriptionId }),
            event => event.kind === 'plugin_exec.launch.setup_question.event_v1' ? { open: event.open } : null,
            event => { set(event.open); }, true, undefined, false, undefined, () => { set(false); });
        try { return await authorize(); }
        finally { watching.dispose(); set(false); }
    };
    const readSettingsScope = (
        scope: SettingsScopeRef,
    ): RunnerDaemonPluginSettingsScopeV1 => {
        if (scope?.kind === 'account' || scope?.kind === 'daemon') {
            return scope.kind;
        }
        throw new PluginError({
            code: 'plugin_settings_scope_unavailable',
            message: 'Plugin Settings scope is unavailable',
        });
    };
    const createScopedSettings = (
        scope: RunnerDaemonPluginSettingsScopeV1,
    ): ScopedSettingsService => Object.freeze({
        async snapshot() {
            assertAvailable('settings');
            return await dispatch<Awaited<ReturnType<
                ScopedSettingsService['snapshot']
            >>>({
                kind: 'plugin_settings.snapshot_v1',
                ...requestBase(),
                scope,
            });
        },
        async get<T extends JsonValue = JsonValue>(id: string) {
            assertAvailable('settings');
            return await dispatch<T | null>({
                kind: 'plugin_settings.get_v1',
                ...requestBase(),
                scope,
                id,
            });
        },
        async set(
            id: string,
            value: JsonValue,
            options: Parameters<ScopedSettingsService['set']>[2],
        ) {
            assertAvailable('settings');
            return await dispatch<Awaited<ReturnType<
                ScopedSettingsService['set']
            >>>({
                kind: 'plugin_settings.set_v1',
                ...requestBase(),
                scope,
                id,
                value:
                    encodeRunnerDaemonPluginServiceWireValueV1(
                        value,
                    ),
                ...(options?.expectedRevision
                    ? {
                        expectedRevision:
                            options.expectedRevision,
                    }
                    : {}),
            });
        },
        async reset(
            id: string,
            options: Parameters<ScopedSettingsService['reset']>[1],
        ) {
            assertAvailable('settings');
            return await dispatch<Awaited<ReturnType<
                ScopedSettingsService['reset']
            >>>({
                kind: 'plugin_settings.reset_v1',
                ...requestBase(),
                scope,
                id,
                ...(options?.expectedRevision
                    ? {
                        expectedRevision:
                            options.expectedRevision,
                    }
                    : {}),
            });
        },
        describe() {
            assertAvailable('settings');
            return prepared.settingsDescriptors[scope];
        },
        watch(...[listener, options]: Parameters<ScopedSettingsService['watch']>) {
            const keys = options && [...options.keys];
            assertSubscriptionAvailable(
                'settings',
                prepared.subscriptionCapabilities.settingsWatch,
            );
            return createDaemonSubscription(
                'settings',
                'settings watch',
                (subscriptionId) => ({
                    kind: 'plugin_settings.watch.open_v1',
                    ...requestBase(),
                    scope,
                    subscriptionId,
                    ...(keys ? { keys } : {}),
                }),
                (event) => event.kind
                    === 'plugin_settings.watch.event_v1'
                    && event.scope === scope
                    ? {
                        scope: { kind: scope },
                        revision: event.change.revision,
                        changedIds: [
                            ...event.change.changedIds,
                        ],
                        values: Object.fromEntries<JsonValue>(
                            Object.entries(
                                event.change.values,
                            ).map(([id, value]) => [
                                id,
                                decodeRunnerDaemonPluginServiceJsonValueV1(
                                    value,
                                ),
                            ]),
                        ),
                    }
                    : null,
                listener,
                false,
            );
        },
    });
    const settings: PluginServices['settings'] = Object.freeze({
        forScope(scope) {
            return createScopedSettings(readSettingsScope(scope));
        },
    } satisfies PluginServices['settings']);
    const secrets: PluginServices['secrets'] = Object.freeze({
        async readSavedSecret(ref, options) {
            assertAvailable('secrets');
            return await dispatch<Awaited<ReturnType<PluginServices['secrets']['readSavedSecret']>>>({
                kind: 'plugin_secrets.read_saved_secret_v1',
                ...requestBase(),
                ref,
                ...(options?.resourceRevision === undefined ? {} : { resourceRevision: options.resourceRevision }),
            }, options?.signal ? { signal: options.signal } : undefined);
        },
        async saveShared(id, input, options) {
            assertAvailable('secrets');
            return await dispatch<Awaited<ReturnType<PluginServices['secrets']['saveShared']>>>({
                kind: 'plugin_secrets.save_shared_v1',
                ...requestBase(),
                id,
                input: { label: input.label, bytes: Buffer.from(input.bytes).toString('base64'), audience: input.audience },
            }, options?.signal ? { signal: options.signal } : undefined);
        },
        async status(id) {
            assertAvailable('secrets');
            return await dispatch<Awaited<ReturnType<
                PluginServices['secrets']['status']
            >>>({
                kind: 'plugin_secrets.status_v1',
                ...requestBase(),
                id,
            });
        },
        async get(id, options) {
            assertAvailable('secrets');
            return await dispatch<string>({
                kind: 'plugin_secrets.get_v1',
                ...requestBase(),
                id,
                ...(options?.sourceKind ? { sourceKind: options.sourceKind } : {}),
                ...(options?.reason
                    ? { reason: options.reason }
                    : {}),
            }, options?.signal ? { signal: options.signal } : undefined);
        },
        async set(id, value, options) {
            assertAvailable('secrets');
            return await dispatch<Awaited<ReturnType<
                PluginServices['secrets']['set']
            >>>({
                kind: 'plugin_secrets.set_v1',
                ...requestBase(),
                id,
                value,
                ...(options?.expectedRevision
                    ? {
                        expectedRevision:
                            options.expectedRevision,
                    }
                    : {}),
            }, options?.signal ? { signal: options.signal } : undefined);
        },
        async delete(id, options) {
            assertAvailable('secrets');
            return await dispatch<Awaited<ReturnType<
                PluginServices['secrets']['delete']
            >>>({
                kind: 'plugin_secrets.delete_v1',
                ...requestBase(),
                id,
                ...(options?.expectedRevision
                    ? {
                        expectedRevision:
                            options.expectedRevision,
                    }
                    : {}),
            }, options?.signal ? { signal: options.signal } : undefined);
        },
    } satisfies PluginServices['secrets']);
    const hostEvents: PluginServices['events']['host'] =
        Object.freeze({
            subscribe<Id extends HostEventId>(
                target: HostEventTarget<Id>,
                listener: (
                    event: HostEventEnvelope<Id>,
                ) => void | Promise<void>,
            ) {
                return createDaemonSubscription<
                    HostEventEnvelope<Id>
                >(
                    'events',
                    'Host Event subscription',
                    (subscriptionId) => ({
                        kind:
                            'plugin_events.host.subscribe.open_v1',
                        ...requestBase(),
                        subscriptionId,
                        target,
                    }),
                    (candidate) => {
                        if (
                            candidate.kind
                                !== 'plugin_events.host.subscribe.event_v1'
                            || candidate.event.eventId
                                !== target.eventId
                        ) {
                            return null;
                        }
                        if (!hostEventDeliveryMatchesTarget(
                            target,
                            candidate.event.scope,
                        )) {
                            throw new PluginError({
                                code:
                                    'plugin_host_event_scope_mismatch',
                                message:
                                    'Daemon Host Event delivery does not match the subscription target',
                            });
                        }
                        const payload = parseHostEventPayloadV1(
                            target.eventId,
                            decodeRunnerDaemonPluginServiceWireValueV1(
                                candidate.event.payload,
                            ),
                        );
                        if (
                            candidate.event.scope.kind === 'session'
                            && (
                                !('sessionId' in payload)
                                || payload.sessionId !== candidate.event.scope.sessionId
                            )
                        ) {
                            throw new PluginError({
                                code:
                                    'plugin_host_event_scope_mismatch',
                                message:
                                    'Daemon Host Event payload does not match its session scope',
                            });
                        }
                        return Object.freeze({
                            eventId: target.eventId,
                            scope: Object.freeze({
                                ...candidate.event.scope,
                            }),
                            payload,
                        }) as HostEventEnvelope<Id>;
                    },
                    listener,
                    false,
                    undefined,
                    true,
                );
            },
        });
    const events: PluginServices['events'] = Object.freeze({
        plugin: Object.freeze({
        async emit(
            eventId: Parameters<
                PluginServices['events']['plugin']['emit']
            >[0],
            payload: Parameters<
                PluginServices['events']['plugin']['emit']
            >[1],
            options: Parameters<
                PluginServices['events']['plugin']['emit']
            >[2],
        ) {
            assertAvailable('events');
            return await dispatch<Awaited<ReturnType<
                PluginServices['events']['plugin']['emit']
            >>>({
                kind: 'plugin_events.emit_v1',
                ...requestBase(),
                eventId,
                payload:
                    encodeRunnerDaemonPluginServiceWireValueV1(
                        payload,
                    ),
            }, options?.signal ? { signal: options.signal } : undefined);
        },
        subscribe<T extends JsonValue>(
            event: RunnerPluginEventRef,
            listener: (
                event: Readonly<{
                    ref: RunnerPluginEventRef;
                    payload: T;
                    sequence: number;
                }>,
            ) => void | Promise<void>,
        ) {
            assertSubscriptionAvailable(
                'events',
                prepared.subscriptionCapabilities.eventSubscriptions
                    .some((candidate) =>
                        candidate.pluginId === event.pluginId
                        && candidate.localId === event.localId),
            );
            return createDaemonSubscription<
                Readonly<{
                    ref: RunnerPluginEventRef;
                    payload: T;
                    sequence: number;
                }>
            >(
                'events',
                'event subscription',
                (subscriptionId) => ({
                    kind: 'plugin_events.subscribe.open_v1',
                    ...requestBase(),
                    subscriptionId,
                    event,
                }),
                (candidate) => candidate.kind
                    === 'plugin_events.subscribe.event_v1'
                    ? {
                        ref: candidate.event.ref,
                        payload:
                            decodeRunnerDaemonPluginServiceJsonValueV1<T>(
                                candidate.event.payload,
                            ),
                        sequence:
                            candidate.event.sequence,
                    }
                    : null,
                listener,
                false,
                undefined,
                true,
            );
        },
        }),
        host: hostEvents,
    } satisfies PluginServices['events']);
    const httpService: PluginServices['http'] = Object.freeze({
        async requestStream(request, options) {
            assertAvailable('http');
            const signal = options?.signal ? AbortSignal.any([input.signal, options.signal]) : input.signal;
            signal.throwIfAborted();
            const streamId = randomUUID();
            let daemonClosed = false;
            const dispose = async () => {
                if (daemonClosed) return;
                await dispatch<null>({
                    kind: 'plugin_fetch.stream.close_v1',
                    requestId: randomUUID(),
                    invocationId: input.invocationId,
                    streamId,
                });
            };
            let metadata: ReturnType<typeof RunnerDaemonPluginHttpStreamMetadataV1Schema.parse>;
            try {
                const response = await dispatch<unknown>({
                    kind: 'plugin_fetch.stream.open_v1', ...requestBase(), streamId,
                    request: {
                        url: request.url, redirect: request.redirect,
                        ...(request.method === undefined ? {} : { method: request.method }),
                        ...(request.headers === undefined ? {} : { headers: request.headers }),
                        ...(request.timeoutMs === undefined ? {} : { timeoutMs: request.timeoutMs }),
                        ...(request.credentialBinding === undefined ? {} : {
                            credentialBinding: { ...request.credentialBinding, headerNames: [...request.credentialBinding.headerNames] },
                        }),
                    },
                }, { signal, timeoutMs: null });
                signal.throwIfAborted();
                metadata = RunnerDaemonPluginHttpStreamMetadataV1Schema.parse(response);
            } catch (error) {
                await dispose().catch(() => undefined);
                throw error;
            }
            const chunks = (async function* () {
                while (true) {
                    const chunk = await dispatchInInvocation({
                        kind: 'plugin_fetch.stream.next_v1', requestId: randomUUID(),
                        invocationId: input.invocationId, streamId,
                    }, { signal, timeoutMs: null });
                    if (chunk === null) {
                        daemonClosed = true;
                        return;
                    }
                    if (!(chunk instanceof Uint8Array)) {
                        throw new PluginError({ code: 'plugin_fetch_stream_response_invalid' });
                    }
                    yield chunk;
                }
            })();
            return wrapPluginHttpStream({ ...metadata, chunks, dispose }, { signal });
        },
        async prepareRead(readInput, options) {
            assertAvailable('http');
            const { body, ...request } = readInput;
            const { readId } = await dispatch<Readonly<{ readId: string }>>({
                kind: 'plugin_fetch.prepare_read_v1',
                ...requestBase(),
                request: { ...request, ...(body === undefined ? {} : { body: Buffer.from(body).toString('base64') }) },
            }, options?.signal ? { signal: options.signal } : undefined);
            let consumed = false;
            let disposed = false;
            return Object.freeze({
                async request({ signal }) {
                    if (consumed) throw new PluginError({ code: 'plugin_fetch_prepared_read_consumed', message: 'A prepared read can be requested only once' });
                    consumed = true;
                    return await dispatch<Awaited<ReturnType<PluginServices['http']['request']>>>({
                        kind: 'plugin_fetch.prepared_read.request_v1', ...requestBase(), readId,
                    }, { signal });
                },
                async dispose() {
                    if (disposed) return;
                    await dispatch<null>({ kind: 'plugin_fetch.prepared_read.dispose_v1',
                        requestId: randomUUID(), invocationId: input.invocationId, readId });
                    disposed = true;
                },
            } satisfies PreparedHttpRead);
        },
        async request(request, options) {
            assertAvailable('http');
            return await dispatch<Awaited<ReturnType<
                PluginServices['http']['request']
            >>>({
                kind: 'plugin_fetch.request_v1',
                ...requestBase(),
                request: {
                    url: request.url,
                    redirect: request.redirect,
                    ...(request.method
                        ? { method: request.method }
                        : {}),
                    ...(request.headers
                        ? { headers: request.headers }
                        : {}),
                    ...(request.body
                        ? {
                            body:
                                Buffer.from(request.body)
                                    .toString('base64'),
                        }
                        : {}),
                    ...(request.timeoutMs !== undefined
                        ? { timeoutMs: request.timeoutMs }
                        : {}),
                    ...(request.credentialBinding
                        ? {
                            credentialBinding:
                                encodeRunnerDaemonPluginServiceWireValueV1(
                                    request.credentialBinding,
                                ),
                        }
                        : {}),
                },
            }, options?.signal ? { signal: options.signal } : undefined);
        },
        async openWebSocket() {
            // The runner HTTP transport has no WebSocket producer or duplex lifecycle.
            throwUnavailable('http', {
                status: 'unavailable',
                code: 'plugin_service_unavailable',
            });
        },
    } satisfies PluginServices['http']);
    const fs: PluginServices['fs'] = Object.freeze({
        async getPluginDataDirectory(input) {
            assertAvailable('fs');
            return await dispatch<string>({
                kind: 'plugin_fs.get_plugin_data_directory_v1',
                ...requestBase(),
                ...(input?.relativePath !== undefined
                    ? { relativePath: input.relativePath }
                    : {}),
            }, input?.signal ? { signal: input.signal } : undefined);
        },
        observeMachinePath: PLUGIN_SERVICE_DESCRIPTORS.fs.createUnavailable().observeMachinePath,
        async prepareDownload(input, options) {
            assertAvailable('fs');
            if (!(input.bytes instanceof Uint8Array)) throwUnavailable('fs', {
                status: 'unavailable', code: 'plugin_service_unavailable',
            });
            return await dispatch<Awaited<ReturnType<PluginServices['fs']['prepareDownload']>>>({
                kind: 'plugin_fs.prepare_download_v1',
                ...requestBase(),
                name: input.name,
                bytes: Buffer.from(input.bytes).toString('base64'),
                destination: input.destination,
            }, options?.signal ? { signal: options.signal } : undefined);
        },
        async readFile(path, options) {
            assertAvailable('fs');
            return await dispatch<Uint8Array>({
                kind: 'plugin_fs.read_file_v1',
                ...requestBase(),
                path,
                ...(options?.maxBytes !== undefined
                    ? { maxBytes: options.maxBytes }
                    : {}),
            }, options?.signal ? { signal: options.signal } : undefined);
        },
        async writeFile(path, data, options) {
            assertAvailable('fs');
            await dispatch<null>({
                kind: 'plugin_fs.write_file_v1',
                ...requestBase(),
                path,
                data: Buffer.from(data).toString('base64'),
            }, options?.signal ? { signal: options.signal } : undefined);
        },
        async stat(path, options) {
            assertAvailable('fs');
            return await dispatch<Awaited<ReturnType<
                PluginServices['fs']['stat']
            >>>({
                kind: 'plugin_fs.stat_v1',
                ...requestBase(),
                path,
            }, options?.signal ? { signal: options.signal } : undefined);
        },
        async list(path, options) {
            assertAvailable('fs');
            return await dispatch<Awaited<ReturnType<
                PluginServices['fs']['list']
            >>>({
                kind: 'plugin_fs.list_v1',
                ...requestBase(),
                path,
                ...(options?.cursor
                    ? { cursor: options.cursor }
                    : {}),
                ...(options?.limit !== undefined
                    ? { limit: options.limit }
                    : {}),
            }, options?.signal ? { signal: options.signal } : undefined);
        },
        async remove(path, options) {
            assertAvailable('fs');
            await dispatch<null>({
                kind: 'plugin_fs.remove_v1',
                ...requestBase(),
                path,
                ...(options?.recursive !== undefined
                    ? { recursive: options.recursive }
                    : {}),
            }, options?.signal ? { signal: options.signal } : undefined);
        },
    } satisfies PluginServices['fs']);
    // A Resource demand is bound to an Action admitted in the daemon's own invocation.
    const { invokeDemand, notifyDemands } = PLUGIN_SERVICE_DESCRIPTORS.resources.createUnavailable();
    const resources: PluginServices['resources'] = Object.freeze({
        invokeDemand,
        notifyDemands,
        describe(id) {
            assertAvailable('resources');
            const descriptor =
                prepared.resourceDescriptors[id];
            if (!descriptor) {
                throw new PluginError({
                    code: 'plugin_resource_undeclared',
                    message: `Plugin resource '${id}' is undeclared`,
                });
            }
            return descriptor;
        },
        async read(id, options) {
            assertAvailable('resources');
            return await dispatch<Awaited<ReturnType<
                PluginServices['resources']['read']
            >>>({
                kind: 'plugin_resources.read_v1',
                ...requestBase(),
                id,
                ...(options?.maxBytes !== undefined
                    ? { maxBytes: options.maxBytes }
                    : {}),
            }, options?.signal ? { signal: options.signal } : undefined);
        },
        async watch(id, listener) {
            assertSubscriptionAvailable(
                'resources',
                prepared.subscriptionCapabilities.resourceWatches
                    .includes(id),
            );
            let opened!: () => void;
            let failed!: (error: unknown) => void;
            const admission = new Promise<void>((resolve, reject) => { opened = resolve; failed = reject; });
            const subscription = createDaemonSubscription(
                'resources',
                'resource watch',
                (subscriptionId) => ({
                    kind: 'plugin_resources.watch.open_v1',
                    ...requestBase(),
                    subscriptionId,
                    id,
                }),
                (event) => event.kind
                    === 'plugin_resources.watch.event_v1'
                    ? event.change
                    : null,
                listener,
                true,
                undefined,
                false,
                { opened, failed },
            );
            try { await admission; return subscription; }
            catch (error) { subscription.dispose(); throw error; }
        },
    } satisfies PluginServices['resources']);
    const mcp: PluginServices['mcp'] = Object.freeze({
        async list(query) {
            assertAvailable('mcp');
            return await dispatch<Awaited<ReturnType<
                PluginServices['mcp']['list']
            >>>({
                kind: 'plugin_mcp.list_v1',
                ...requestBase(),
                ...(query?.sessionId
                    ? { sessionId: query.sessionId }
                    : {}),
                ...(query?.cursor
                    ? { cursor: query.cursor }
                    : {}),
                ...(query?.limit !== undefined
                    ? { limit: query.limit }
                    : {}),
            });
        },
        async discover(provider, query) {
            assertAvailable('mcp');
            return await dispatch<Awaited<ReturnType<
                PluginServices['mcp']['discover']
            >>>({
                kind: 'plugin_mcp.discover_v1',
                ...requestBase(),
                provider,
                ...(query?.input !== undefined
                    ? {
                        input:
                            encodeRunnerDaemonPluginServiceWireValueV1(
                                query.input,
                            ),
                    }
                    : {}),
                ...(query?.cursor
                    ? { cursor: query.cursor }
                    : {}),
                ...(query?.limit !== undefined
                    ? { limit: query.limit }
                    : {}),
            });
        },
        async connect(ref, options) {
            assertAvailable('mcp');
            const clientId = randomUUID();
            await dispatch<null>({
                kind: 'plugin_mcp.connect_v1',
                ...requestBase(),
                clientId,
                ref,
                ...(options.sessionId
                    ? { sessionId: options.sessionId }
                    : {}),
                elicitation: options.elicitation,
            });
            let closed = false;
            let disposal: Promise<void> | null = null;
            const client: PluginMcpClient = Object.freeze({
                async listTools(query) {
                    if (closed) {
                        throw new PluginError({
                            code: 'plugin_mcp_client_closed',
                            message: 'MCP client is closed',
                        });
                    }
                    return await dispatch<Awaited<ReturnType<
                        PluginMcpClient['listTools']
                    >>>({
                        kind:
                            'plugin_mcp.client.list_tools_v1',
                        ...requestBase(),
                        clientId,
                        ...(query?.cursor
                            ? { cursor: query.cursor }
                            : {}),
                        ...(query?.limit !== undefined
                            ? { limit: query.limit }
                            : {}),
                    }, query?.signal
                        ? { signal: query.signal }
                        : undefined);
                },
                async callTool(name, toolInput, options) {
                    if (closed) {
                        throw new PluginError({
                            code: 'plugin_mcp_client_closed',
                            message: 'MCP client is closed',
                        });
                    }
                    return await dispatch<JsonValue>({
                        kind:
                            'plugin_mcp.client.call_tool_v1',
                        ...requestBase(),
                        clientId,
                        name,
                        input:
                            encodeRunnerDaemonPluginServiceWireValueV1(
                                toolInput,
                            ),
                    }, options?.signal
                        ? { signal: options.signal }
                        : undefined);
                },
                async listResources(query) {
                    if (closed) {
                        throw new PluginError({
                            code: 'plugin_mcp_client_closed',
                            message: 'MCP client is closed',
                        });
                    }
                    return await dispatch<Awaited<ReturnType<
                        PluginMcpClient['listResources']
                    >>>({
                            kind:
                                'plugin_mcp.client.list_resources_v1',
                            ...requestBase(),
                            clientId,
                            ...(query?.cursor
                                ? { cursor: query.cursor }
                                : {}),
                        }, query?.signal
                            ? { signal: query.signal }
                            : undefined);
                },
                async listResourceTemplates(query) {
                    if (closed) {
                        throw new PluginError({
                            code: 'plugin_mcp_client_closed',
                            message: 'MCP client is closed',
                        });
                    }
                    return await dispatch<Awaited<ReturnType<
                        PluginMcpClient['listResourceTemplates']
                    >>>({
                            kind:
                                'plugin_mcp.client.list_resource_templates_v1',
                            ...requestBase(),
                            clientId,
                            ...(query?.cursor
                                ? { cursor: query.cursor }
                                : {}),
                        }, query?.signal
                            ? { signal: query.signal }
                            : undefined);
                },
                async readResource(uri, options) {
                    if (closed) {
                        throw new PluginError({
                            code: 'plugin_mcp_client_closed',
                            message: 'MCP client is closed',
                        });
                    }
                    return await dispatch<Awaited<ReturnType<
                        PluginMcpClient['readResource']
                    >>>({
                            kind:
                                'plugin_mcp.client.read_resource_v1',
                            ...requestBase(),
                            clientId,
                            uri,
                        }, options?.signal
                            ? { signal: options.signal }
                            : undefined);
                },
                async subscribeResource(
                    uri,
                    listener,
                    options,
                ) {
                    if (closed) {
                        throw new PluginError({
                            code: 'plugin_mcp_client_closed',
                            message: 'MCP client is closed',
                        });
                    }
                    return createDaemonSubscription(
                        'mcp',
                        'MCP resource subscription',
                        (subscriptionId) => ({
                            kind: 'plugin_mcp.client.subscribe_resource.open_v1',
                            ...requestBase(),
                            clientId,
                            subscriptionId,
                            uri,
                        }),
                        (event) => event.kind === 'plugin_mcp.client.subscribe_resource.event_v1'
                            ? event.event
                            : null,
                        listener,
                        true,
                        options?.signal,
                    );
                },
                async listPrompts(query) {
                    if (closed) {
                        throw new PluginError({
                            code: 'plugin_mcp_client_closed',
                            message: 'MCP client is closed',
                        });
                    }
                    return await dispatch<Awaited<ReturnType<
                        PluginMcpClient['listPrompts']
                    >>>({
                            kind:
                                'plugin_mcp.client.list_prompts_v1',
                            ...requestBase(),
                            clientId,
                            ...(query?.cursor
                                ? { cursor: query.cursor }
                                : {}),
                        }, query?.signal
                            ? { signal: query.signal }
                            : undefined);
                },
                async getPrompt(name, args, options) {
                    if (closed) {
                        throw new PluginError({
                            code: 'plugin_mcp_client_closed',
                            message: 'MCP client is closed',
                        });
                    }
                    return await dispatch<Awaited<ReturnType<
                        PluginMcpClient['getPrompt']
                    >>>({
                            kind:
                                'plugin_mcp.client.get_prompt_v1',
                            ...requestBase(),
                            clientId,
                            name,
                            ...(args ? { args } : {}),
                        }, options?.signal
                            ? { signal: options.signal }
                            : undefined);
                },
                dispose() {
                    disposal ??= (async () => {
                        closed = true;
                        await dispatch<null>({
                            kind:
                                'plugin_mcp.client.close_v1',
                            requestId: randomUUID(),
                            invocationId:
                                input.invocationId,
                            clientId,
                        });
                    })();
                    return disposal;
                },
            } satisfies PluginMcpClient);
            return client;
        },
    } satisfies PluginServices['mcp']);
    const notifications: PluginServices['notifications'] =
        Object.freeze({
            async send(request, options) {
                assertAvailable('notifications');
                const { channelIds, data, attachments, ...wireRequest } = request;
                return await dispatch<Awaited<ReturnType<
                    PluginServices['notifications']['send']
                >>>({
                    kind: 'plugin_notifications.send_v1',
                    ...requestBase(),
                    request: {
                        // Preserve unknown JS input until the closed transport
                        // schema rejects it; never silently ignore routing intent.
                        ...wireRequest,
                        clientRequestId:
                            request.clientRequestId,
                        categoryId: request.categoryId,
                        title: request.title,
                        ...(request.itemId === undefined ? {} : { itemId: request.itemId }),
                        ...(request.type === undefined ? {} : { type: request.type }),
                        ...(request.page === undefined ? {} : { page: request.page }),
                        ...(request.resolved === undefined ? {} : { resolved: request.resolved }),
                        ...(request.body
                            ? { body: request.body }
                            : {}),
                        ...(channelIds
                            ? {
                                channelIds: [
                                    ...channelIds,
                                ],
                            }
                            : Object.hasOwn(request, 'channelIds') ? { channelIds } : {}),
                        ...(data !== undefined
                            ? {
                                data:
                                    encodeRunnerDaemonPluginServiceWireValueV1(
                                        data,
                                    ),
                        }
                        : {}),
                        ...(attachments === undefined ? {} : { attachments: attachments.map(attachment => ({
                            ...(attachment.cid === undefined ? {} : { cid: attachment.cid }),
                            filename: attachment.filename,
                            mime: attachment.mime,
                            bytesBase64: Buffer.from(attachment.bytes).toString('base64'),
                        })) }),
                    },
                }, options?.signal ? { signal: options.signal } : undefined);
            },
            async listChannels(options) {
                assertAvailable('notifications');
                return await dispatch<Awaited<ReturnType<
                    PluginServices['notifications'][
                        'listChannels'
                    ]
                >>>({
                    kind:
                        'plugin_notifications.list_channels_v1',
                    ...requestBase(),
                    ...(options?.cursor
                        ? { cursor: options.cursor }
                        : {}),
                    ...(options?.limit !== undefined
                        ? { limit: options.limit }
                        : {}),
                }, options?.signal ? { signal: options.signal } : undefined);
            },
            async listCategories(options) {
                assertAvailable('notifications');
                return await dispatch<Awaited<ReturnType<
                    PluginServices['notifications'][
                        'listCategories'
                    ]
                >>>({
                    kind:
                        'plugin_notifications.list_categories_v1',
                    ...requestBase(),
                    ...(options?.cursor
                        ? { cursor: options.cursor }
                        : {}),
                    ...(options?.limit !== undefined
                        ? { limit: options.limit }
                        : {}),
                }, options?.signal ? { signal: options.signal } : undefined);
            },
            async preferences(categoryId, options) {
                assertAvailable('notifications');
                return await dispatch<Awaited<ReturnType<
                    PluginServices['notifications'][
                        'preferences'
                    ]
                >>>({
                    kind:
                        'plugin_notifications.preferences_v1',
                    ...requestBase(),
                    categoryId,
                }, options?.signal ? { signal: options.signal } : undefined);
            },
            watchPreferences(categoryId, listener) {
                assertSubscriptionAvailable(
                    'notifications',
                    prepared.subscriptionCapabilities
                        .notificationPreferencesWatch,
                );
                return createDaemonSubscription(
                    'notifications',
                    'notification-preferences watch',
                    (subscriptionId) => ({
                        kind:
                            'plugin_notifications.watch_preferences.open_v1',
                        ...requestBase(),
                        subscriptionId,
                        categoryId,
                    }),
                    (event) => event.kind
                        === 'plugin_notifications.watch_preferences.event_v1'
                        ? {
                            ...event.preferences,
                            channelIds: [
                                ...event.preferences.channelIds,
                            ],
                        }
                        : null,
                    listener,
                    true,
                );
            },
        } satisfies PluginServices['notifications']);
    const createConnectedAccounts = (
        serviceScope: 'managedProvider' | undefined,
    ): PluginServices['connectedAccounts'] => Object.freeze({
            async getBinding(purpose) {
                if (!serviceScope) {
                    assertAvailable('connectedAccounts');
                }
                return await dispatch<Awaited<ReturnType<
                    PluginServices['connectedAccounts'][
                        'getBinding'
                    ]
                >>>({
                    kind:
                        'plugin_connected_accounts.get_binding_v1',
                    ...requestBase(),
                    ...(serviceScope ? { serviceScope } : {}),
                    purpose,
                });
            },
            async resolveSelection(purpose, options) {
                if (!serviceScope) {
                    assertAvailable('connectedAccounts');
                }
                return await dispatch<Awaited<ReturnType<NonNullable<
                    PluginServices['connectedAccounts']['resolveSelection']
                >>>>({
                    kind: 'plugin_connected_accounts.resolve_selection_v1',
                    ...requestBase(),
                    ...(serviceScope ? { serviceScope } : {}),
                    purpose,
                }, options?.signal ? { signal: options.signal } : undefined);
            },
            async requestSelection(request) {
                if (!serviceScope) {
                    assertAvailable('connectedAccounts');
                }
                return await dispatch<Awaited<ReturnType<
                    PluginServices['connectedAccounts'][
                        'requestSelection'
                    ]
                >>>({
                    kind:
                        'plugin_connected_accounts.request_selection_v1',
                    ...requestBase(),
                    ...(serviceScope ? { serviceScope } : {}),
                    purpose: request.purpose,
                    reason: request.reason,
                });
            },
            async materialize(purpose, request, options) {
                if (
                    options
                    && Object.prototype.hasOwnProperty.call(
                        options,
                        'account',
                    )
                ) {
                    throw new PluginError({
                        code:
                            'plugin_connected_account_binding_out_of_scope',
                        message:
                            'Connected Accounts materialization cannot select an account',
                    });
                }
                if (!serviceScope) {
                    assertAvailable('connectedAccounts');
                }
                return await dispatch<Awaited<ReturnType<
                    PluginServices['connectedAccounts'][
                        'materialize'
                    ]
                >>>({
                    kind:
                        'plugin_connected_accounts.materialize_v1',
                    ...requestBase(),
                    ...(serviceScope ? { serviceScope } : {}),
                    purpose,
                    expectedAccount: options?.expectedAccount
                        ? {
                            service: {
                                ...options.expectedAccount.service,
                            },
                            accountId:
                                options.expectedAccount.accountId,
                        }
                        : undefined,
                    request: request.kind === 'httpHeaders'
                        ? {
                            ...request,
                            headerNames:
                                [...request.headerNames],
                        }
                        : request.kind === 'environment'
                            ? {
                                ...request,
                                keys: [...request.keys],
                            }
                            : {
                                ...request,
                                fileIds: [...request.fileIds],
                            },
                }, options?.signal
                    ? { signal: options.signal }
                    : undefined);
            },
            async listAccounts(request, options) {
                if (!serviceScope) {
                    assertAvailable('connectedAccounts');
                }
                return await dispatch<Awaited<ReturnType<
                    PluginServices['connectedAccounts'][
                        'listAccounts'
                    ]
                >>>({
                    kind:
                        'plugin_connected_accounts.list_accounts_v1',
                    ...requestBase(),
                    ...(serviceScope ? { serviceScope } : {}),
                    purpose: request.purpose,
                    ...(request.limit === undefined
                        ? {}
                        : { limit: request.limit }),
                }, options?.signal
                    ? { signal: options.signal }
                    : undefined);
            },
            async materializeListedAccount(request, options) {
                if (!serviceScope) {
                    assertAvailable('connectedAccounts');
                }
                const materialization = request.materialization;
                return await dispatch<Awaited<ReturnType<
                    PluginServices['connectedAccounts'][
                        'materializeListedAccount'
                    ]
                >>>({
                    kind:
                        'plugin_connected_accounts.materialize_listed_account_v1',
                    ...requestBase(),
                    ...(serviceScope ? { serviceScope } : {}),
                    purpose: request.purpose,
                    account: {
                        service: { ...request.account.service },
                        accountId: request.account.accountId,
                    },
                    request: materialization.kind === 'httpHeaders'
                        ? {
                            ...materialization,
                            headerNames:
                                [...materialization.headerNames],
                        }
                        : materialization.kind === 'environment'
                            ? {
                                ...materialization,
                                keys: [...materialization.keys],
                            }
                            : {
                                ...materialization,
                                fileIds: [...materialization.fileIds],
                            },
                }, options?.signal
                    ? { signal: options.signal }
                    : undefined);
            },
            watch(purpose, listener) {
                if (!serviceScope) {
                    assertAvailable('connectedAccounts');
                }
                const controller = new AbortController();
                let disposed = false;
                let activeSubscriptionId: string | null = null;
                const abortFromInvocation = () => {
                    controller.abort(input.signal?.reason);
                };
                if (input.signal?.aborted) {
                    abortFromInvocation();
                } else {
                    input.signal?.addEventListener(
                        'abort',
                        abortFromInvocation,
                        { once: true },
                    );
                }
                const close = (
                    subscriptionId: string,
                ): void => {
                    void dispatch<null>({
                        kind:
                            'plugin_services.subscription.close_v1',
                        requestId: randomUUID(),
                        invocationId: input.invocationId,
                        subscriptionId,
                    }, {
                        timeoutMs: 1_000,
                    }).catch(() => undefined);
                };
                const deliverResync = (
                    event: Parameters<typeof listener>[0],
                ): void => {
                    if (controller.signal.aborted) return;
                    try {
                        listener(Object.freeze(event));
                    } catch {
                        input.local.logger.warn(
                            'Connected-account watch listener failed',
                        );
                    }
                };
                const pump = async (): Promise<void> => {
                    while (!controller.signal.aborted) {
                        const subscriptionId = randomUUID();
                        activeSubscriptionId = subscriptionId;
                        try {
                            await dispatch<null>({
                                kind:
                                    'plugin_connected_accounts.watch.open_v1',
                                ...requestBase(),
                                ...(serviceScope
                                    ? { serviceScope }
                                    : {}),
                                subscriptionId,
                                purpose,
                            }, {
                                signal: controller.signal,
                            });
                        } catch (error) {
                            if (
                                !controller.signal.aborted
                                && input.isAuthorityTransitionError?.(
                                    error,
                                )
                            ) {
                                continue;
                            }
                            return;
                        }
                        try {
                            while (!controller.signal.aborted) {
                                const rawEvent =
                                    await dispatch<unknown>({
                                        kind:
                                            'plugin_connected_accounts.watch.next_v1',
                                        ...requestBase(),
                                        ...(serviceScope
                                            ? { serviceScope }
                                            : {}),
                                        subscriptionId,
                                    }, {
                                        signal: controller.signal,
                                        timeoutMs: null,
                                    });
                                const parsed =
                                    RunnerDaemonPluginServiceSubscriptionEventV1Schema
                                        .safeParse(rawEvent);
                                if (
                                    !parsed.success
                                    || parsed.data.kind
                                        !== 'plugin_connected_accounts.watch.event_v1'
                                    || parsed.data.invocationId
                                        !== input.invocationId
                                    || parsed.data.subscriptionId
                                        !== subscriptionId
                                ) {
                                    throw new PluginError({
                                        code:
                                            'plugin_service_subscription_event_invalid',
                                        message:
                                            'Daemon returned an invalid connected-account subscription event',
                                    });
                                }
                                deliverResync(parsed.data.event);
                            }
                        } catch (error) {
                            if (controller.signal.aborted) return;
                            close(subscriptionId);
                            if (
                                readErrorCode(error)
                                === 'plugin_service_subscription_unavailable'
                            ) {
                                continue;
                            }
                            if (
                                !input.isAuthorityTransitionError?.(
                                    error,
                                )
                            ) {
                                return;
                            }
                            continue;
                        }
                    }
                };
                void pump();
                return Object.freeze({
                    dispose() {
                        if (disposed) return;
                        disposed = true;
                        input.signal?.removeEventListener(
                            'abort',
                            abortFromInvocation,
                        );
                        controller.abort();
                        if (activeSubscriptionId) {
                            close(activeSubscriptionId);
                        }
                    },
                });
            },
        } satisfies PluginServices['connectedAccounts']);
    const connectedAccounts = createConnectedAccounts(undefined);
    const managedProviderConnectedAccounts =
        createConnectedAccounts('managedProvider');
    const parseObjectResult = (
        value: unknown,
        code: string,
        message: string,
    ): Record<string, unknown> => {
        if (!isRecord(value)) {
            throw new PluginError({ code, message });
        }
        return value;
    };
    // Launch secrets stay registered for this invocation's life, not the Agent process's: the
    // Run host writes an exited Agent's final output before it disposes the runtime, and that
    // disposal closes this invocation.
    const launchSecretRegistrations: Array<() => void> = [];
    const readAuthorizedExecLaunch = (raw: Record<string, unknown>): HostAuthorizedPluginExecLaunch
        & Pick<ResolvedPluginExecutable, 'allowedArguments'> => {
        if (typeof raw.authorizationId !== 'string' || !isRunnerAuthorizedLaunchWire(raw.launch)) {
            throw new PluginError({ code: 'plugin_exec_launch_authorization_invalid',
                message: 'Daemon returned an invalid process launch authorization' });
        }
        const secretValues = raw.secretValues ?? [];
        if (!Array.isArray(secretValues)
            || !secretValues.every((value): value is string => typeof value === 'string' && value.length > 0)) {
            throw new PluginError({ code: 'plugin_exec_launch_authorization_invalid',
                message: 'Daemon returned an invalid process launch authorization' });
        }
        const authorizationId = raw.authorizationId;
        const { stdin, stdinPreamble, ...launch } = raw.launch;
        // This process spawns the Agent and writes its transcript and Run output: keep the
        // daemon-materialized secret values out of them.
        if (!input.signal.aborted) {
            for (const value of secretValues) launchSecretRegistrations.push(registerTranscriptSecret(value));
        }
        let released = false;
        return Object.freeze({ ...launch,
            args: Object.freeze([...launch.args]), env: Object.freeze({ ...launch.env }),
            ...(launch.allowedArguments ? { allowedArguments: Object.freeze([...launch.allowedArguments]) } : {}),
            ...(stdin === undefined ? {} : { stdin: new Uint8Array(Buffer.from(stdin, 'base64')) }),
            ...(stdinPreamble === undefined ? {} : { stdinPreamble: new Uint8Array(Buffer.from(stdinPreamble, 'base64')) }),
            release() {
                if (released) return;
                released = true;
                void dispatch<null>({ kind: 'plugin_exec.launch.release_v1', requestId: randomUUID(),
                    invocationId: input.invocationId, authorizationId }, { timeoutMs: 1_000 }).catch(() => undefined);
            },
        });
    };
    // Capture this Session's process scope for callbacks that run outside it.
    // The spawned runner already reflects the Session's profile values and unsets.
    const scopedProcessEnv = sessionProcessEnvironment();
    const readLinuxUserSessionEnvironment = () => {
        if (process.platform !== 'linux' || input.processOwner?.kind !== 'session'
            || readSessionTargetPlacement(scopedProcessEnv)) return {};
        const linuxUserSessionEnvironment = Object.fromEntries(LINUX_USER_SESSION_ENV_KEYS.flatMap(key => {
            const value = scopedProcessEnv[key];
            return value === undefined ? [] : [[key, value]];
        }));
        return Object.keys(linuxUserSessionEnvironment).length ? { linuxUserSessionEnvironment } : {};
    };
    // Only a Run is asked whose values these are: the ones it has from its Session, set there or
    // exported on the computer. What a connected account or Provider prepared for the Session is
    // not the person's own value.
    const readSessionEnvironmentKeys = (environment: Readonly<Record<string, string>> | undefined) => {
        if (!input.executionRunCwd || !environment) return {};
        const prepared = readConnectedServiceMaterializedEnvKeysFromEnv(scopedProcessEnv);
        const sessionEnvironmentKeys = Object.keys(environment)
            .filter(key => environment[key] === scopedProcessEnv[key] && !prepared.includes(key));
        return sessionEnvironmentKeys.length ? { sessionEnvironmentKeys } : {};
    };
    const exec = createStableRunnerPluginExecService({
        ...(input.processOwner ? { processOwner: input.processOwner } : {}),
        signal: input.signal,
        isOccurrenceCurrent: () =>
            !input.signal.aborted,
        transformAgentChildLaunchEnvironment: (environment) =>
            launchEnvironmentTransformer
                ? launchEnvironmentTransformer(environment)
                : environment,
        agentCli: Object.freeze({
            async checkReadiness(
                request: Parameters<
                    PluginServices['exec']['agentCli'][
                        'checkReadiness'
                    ]
                >[0],
            ) {
                assertAvailable('exec');
                return RunnerDaemonAgentCliReadinessResultV1Schema.parse(await dispatch<Awaited<ReturnType<
                    PluginServices['exec']['agentCli'][
                        'checkReadiness'
                    ]
                >>>({
                    kind:
                        'plugin_exec.agent_cli.check_readiness_v1',
                    ...requestBase(),
                    request: {
                        candidates: [...request.candidates],
                        requirement: request.requirement,
                        ...(request.includeVersion !== undefined
                            ? { includeVersion: request.includeVersion }
                            : {}),
                        ...(request.cwd
                            ? { cwd: request.cwd }
                            : {}),
                        ...(request.projectId
                            ? {
                                projectId:
                                    request.projectId,
                            }
                            : {}),
                        ...(request.workspaceId
                            ? {
                                workspaceId:
                                    request.workspaceId,
                            }
                            : {}),
                    },
                }, {
                    ...(request.signal
                        ? { signal: request.signal }
                        : {}),
                }));
            },
        } satisfies PluginServices['exec']['agentCli']),
        async resolveSystemTool(request) {
            assertAvailable('exec');
            const raw = parseObjectResult(
                await dispatch<unknown>({
                    kind:
                        'plugin_exec.system_tools.resolve_v1',
                    ...requestBase(),
                    request: {
                        toolId: request.toolId,
                        purpose: request.purpose,
                        ...(request.cwd
                            ? { cwd: request.cwd }
                            : {}),
                        ...(request.preferredPath !== undefined
                            ? {
                                preferredPath:
                                    request.preferredPath,
                            }
                            : {}),
                    },
                }, {
                    ...(request.signal
                        ? { signal: request.signal }
                        : {}),
                }),
                'plugin_exec_system_tool_resolution_invalid',
                'Daemon returned an invalid system-tool resolution',
            );
            if (
                typeof raw.resolutionId !== 'string'
                || !isRecord(raw.result)
                || !isRunnerAuthorizedLaunchWire(raw.launch)
            ) {
                throw new PluginError({
                    code:
                        'plugin_exec_system_tool_resolution_invalid',
                    message:
                        'Daemon returned an invalid system-tool resolution',
                });
            }
            return {
                resolutionId: raw.resolutionId,
                ...(raw.requiresNativeSystemToolGrant === true ? { requiresNativeSystemToolGrant: true as const } : {}),
                launch: { command: raw.launch.command, args: raw.launch.args, env: raw.launch.env },
                result: raw.result as Awaited<ReturnType<
                    PluginServices['exec']['systemTools'][
                        'resolve'
                    ]
                >>,
            };
        },
        async resolveExecutable(executable, options) {
            assertAvailable('exec');
            const raw = parseObjectResult(await dispatch<unknown>({
                kind: 'plugin_exec.executable.resolve_v1', ...requestBase(), executable,
            }, options), 'plugin_exec_launch_authorization_invalid', 'Daemon returned an invalid executable resolution');
            return readAuthorizedExecLaunch(raw);
        },
        async authorizeLaunch(
            request: Parameters<
                PluginServices['exec']['spawn']
            >[0] & Readonly<{ timeoutMs?: number }>,
            options?: Parameters<
                PluginServices['exec']['spawn']
            >[1] & Readonly<{ agentNativeLaunch?: true; sessionMcpContext?: SessionMcpLocalContext;
                mcpLaunchMaterial?: Extract<RunnerDaemonPluginServiceOperationV1,
                    { kind: 'plugin_exec.launch.authorize_v1' }>['mcpLaunchMaterial'] }>,
            systemToolResolutionId?: string,
        ) {
            assertAvailable('exec');
            const environment = input.readLaunchEnvironment
                ? buildScopedProcessEnv({ baseEnv: input.readLaunchEnvironment(), explicitEnv: request.env })
                : request.env;
            const authorize = () => dispatch<unknown>({
                    kind:
                        'plugin_exec.launch.authorize_v1',
                    ...requestBase(),
                    ...(options?.agentNativeLaunch ? { agentNativeLaunch: true as const, ...readLinuxUserSessionEnvironment() } : {}),
                    ...(options?.sessionMcpContext ? { sessionMcpContext: options.sessionMcpContext } : {}),
                    ...(options?.mcpLaunchMaterial ? { mcpLaunchMaterial: { ...options.mcpLaunchMaterial,
                    selectedMaterials: [...options.mcpLaunchMaterial.selectedMaterials] } } : {}),
                    ...(systemToolResolutionId
                        ? { systemToolResolutionId }
                        : {}),
                    ...readSessionEnvironmentKeys(environment),
                    request: {
                        executable: request.executable,
                        ...(request.args
                            ? { args: [...request.args] }
                            : {}),
                        ...(request.requiredFiles ? { requiredFiles: [...request.requiredFiles] } : {}),
                        ...(request.hostPolicyEnvKeys ? { hostPolicyEnvKeys: [...request.hostPolicyEnvKeys] } : {}),
                        ...(request.unsetEnvKeys?.length ? {
                            launchEnvironmentKeys: Object.keys(request.env ?? {}),
                            unsetEnvKeys: [...request.unsetEnvKeys],
                        } : {}),
                        ...(request.cwd
                            ? { cwd: request.cwd }
                            : {}),
                        ...(environment
                            ? { env: environment }
                            : {}),
                        ...(request.stdin
                            ? {
                                stdin:
                                    Buffer.from(request.stdin)
                                        .toString('base64'),
                            }
                            : {}),
                        ...(request.maxStdoutBytes !== undefined
                            ? {
                                maxStdoutBytes:
                                    request.maxStdoutBytes,
                            }
                            : {}),
                        ...(request.maxStderrBytes !== undefined
                            ? {
                                maxStderrBytes:
                                    request.maxStderrBytes,
                            }
                            : {}),
                        ...(request.timeoutMs !== undefined
                            ? {
                                timeoutMs:
                                    request.timeoutMs,
                            }
                            : {}),
                    },
                }, options);
            const raw = parseObjectResult(
                options?.agentNativeLaunch ? await whileWatchingSetupQuestion(authorize) : await authorize(),
                'plugin_exec_launch_authorization_invalid',
                'Daemon returned an invalid process launch authorization',
            );
            return readAuthorizedExecLaunch(raw);
        },
        async admitAgentNativeLaunch(kind, signal) {
            assertAvailable('exec');
            await dispatch<null>({ kind: 'plugin_exec.resolved_agent_launch.authorize_v1',
                ...requestBase(), phase: 'admit', agentLaunchKind: kind }, { signal });
        },
        async prepareAgentProject(project, options) {
            assertAvailable('exec');
            return await dispatch<AgentProjectPreparation>({ kind: 'plugin_exec.resolved_agent_launch.authorize_v1', ...requestBase(), phase: 'project', agentLaunchKind: 'exec',
                ...(options?.sessionMcpContext ? { sessionMcpContext: options.sessionMcpContext } : {}),
                ...(options?.mcpLaunchMaterial ? { mcpLaunchMaterial: { ...options.mcpLaunchMaterial,
                    selectedMaterials: [...options.mcpLaunchMaterial.selectedMaterials] } } : {}),
                project: { cwd: project.cwd, env: input.readLaunchEnvironment
                    ? buildScopedProcessEnv({ baseEnv: input.readLaunchEnvironment(), explicitEnv: project.env }) : project.env },
            }, options);
        },
        async authorizeResolvedAgentNativeLaunch(launch, options, systemToolResolutionId) {
            assertAvailable('exec');
            const { stdin, release: _release, requiredFiles, launchEnvironmentKeys, hostPolicyEnvKeys, unsetEnvKeys, ...tuple } = launch;
            const agentLaunchKind = options?.agentLaunchKind ?? 'exec';
            const raw = parseObjectResult(await whileWatchingSetupQuestion(() => dispatch<unknown>({
                kind: 'plugin_exec.resolved_agent_launch.authorize_v1', ...requestBase(),
                agentLaunchKind,
                ...(systemToolResolutionId ? { systemToolResolutionId } : {}),
                ...(agentLaunchKind === 'managedService' ? {} : readLinuxUserSessionEnvironment()),
                ...(options?.sessionMcpContext ? { sessionMcpContext: options.sessionMcpContext } : {}),
                ...(options?.mcpLaunchMaterial ? { mcpLaunchMaterial: { ...options.mcpLaunchMaterial,
                    selectedMaterials: [...options.mcpLaunchMaterial.selectedMaterials] } } : {}),
                ...readSessionEnvironmentKeys(tuple.env),
                launch: { ...tuple, args: [...tuple.args],
                    ...(requiredFiles === undefined ? {} : { requiredFiles: [...requiredFiles] }),
                    ...(launchEnvironmentKeys === undefined ? {} : { launchEnvironmentKeys: [...launchEnvironmentKeys] }),
                    ...(hostPolicyEnvKeys === undefined ? {} : { hostPolicyEnvKeys: [...hostPolicyEnvKeys] }),
                    ...(unsetEnvKeys === undefined ? {} : { unsetEnvKeys: [...unsetEnvKeys] }),
                    ...(stdin === undefined ? {} : { stdin: Buffer.from(stdin).toString('base64') }) },
            }, options)), 'plugin_exec_launch_authorization_invalid', 'Daemon returned an invalid process launch authorization');
            return readAuthorizedExecLaunch(raw);
        },
    });
    bindMemberReviewLaunch(exec, async (request, signal) => {
        const env = request.launch?.env;
        const raw = await dispatch<{ operation: Uint8Array; memberIdentity: unknown } | null>({
            kind: 'plugin_exec.member_review.prepare_v1', ...requestBase(),
            cwd: request.cwd, runnerAgentTarget: request.runnerAgentTarget,
            ...(env ? { env } : {}), ...readSessionEnvironmentKeys(env),
        }, { signal });
        if (!raw) return undefined;
        const launch = readAuthorizedExecLaunch(raw);
        try {
            const operation: PreparedMemberReviewLaunch['operation'] = JSON.parse(Buffer.from(raw.operation).toString('utf8'));
            return { launch, operation, memberIdentity: AgentIsolationMemberNativeIdentitySchema.parse(raw.memberIdentity) };
        } catch (error) {
            await Promise.resolve().then(() => launch.release()).catch(() => undefined);
            throw error;
        }
    });
    let closeStarted = false;
    const closeInvocation = (): void => {
        if (closeStarted) return;
        closeStarted = true;
        for (const unregister of launchSecretRegistrations.splice(0)) unregister();
        void dispatch<null>({
            kind: 'plugin_services.close_v1',
            requestId: randomUUID(),
            invocationId: input.invocationId,
        }, {
            timeoutMs: 1_000,
        }).catch(() => undefined);
    };
    input.signal.addEventListener(
        'abort',
        closeInvocation,
        { once: true },
    );
    if (input.signal.aborted) closeInvocation();
    let managedServices = input.local.managedServices;
    if (input.bindManagedServices) {
        const localExec = input.local.exec;
        let initialBinding = true;
        refreshManagedServicesBinding = () => {
            const bindingRevision = prepareRevision;
            const bootstrap = prepared.managedProvider;
            const rebound = input.bindManagedServices!({
                invocationId: input.invocationId,
                authorizePreparedLaunch: (launch, signal, nativeLaunch) => authorizeResolvedAgentNativeExecLaunchForHost(
                    exec, launch, signal, nativeLaunch, 'managedService'),
                connectedAccounts,
                exec: localExec,
                managedProvider: bootstrap && 'scope' in bootstrap
                    ? Object.freeze({
                        bootstrap,
                        connectedAccounts:
                            managedProviderConnectedAccounts,
                        exec: localExec,
                        isCurrent: () => (
                            !input.signal.aborted
                            && prepareRevision
                                === bindingRevision
                            && prepared.managedProvider
                                === bootstrap
                        ),
                    })
                    : null,
            });
            if (initialBinding) {
                managedServices = rebound;
                initialBinding = false;
            }
        };
        refreshManagedServicesBinding();
        await startPreparedManagedProvider(prepared, dispatch);
        managedProviderRetention = prepared.managedProvider
            ? retainRunnerDaemonProvider(prepared.managedProvider)
            : null;
        if (
            prepared.managedProvider
            && input.onManagedProviderStarted
        ) {
            const bootstrap = prepared.managedProvider;
            await input.onManagedProviderStarted({
                bootstrap,
                readSharedGatewayAccess: async (options) => {
                    const currentBootstrap = prepared.managedProvider;
                    if (currentBootstrap?.custody !== 'daemonShared') {
                        throw createManagedProviderAuthorityError(
                            'runner_shared_gateway_access',
                            'daemon_shared_custody',
                        );
                    }
                    return RunnerDaemonSharedGatewayHttpBindingV1Schema.parse(await dispatch({
                        kind: 'plugin_services.managed_provider.read_shared_gateway_access_v1',
                        requestId: randomUUID(), invocationId: input.invocationId,
                        retained: retainRunnerDaemonProvider(currentBootstrap),
                    }, options));
                },
                async reportSharedGatewayOutage(outage) {
                    const currentBootstrap = prepared.managedProvider;
                    if (currentBootstrap?.custody !== 'daemonShared') return false;
                    return await dispatch({
                        kind: 'plugin_services.managed_provider.read_shared_gateway_access_v1',
                        requestId: randomUUID(), invocationId: input.invocationId,
                        retained: retainRunnerDaemonProvider(currentBootstrap), outage,
                    }) === true;
                },
                registerLaunchEnvironmentTransformer(transform) {
                    if (launchEnvironmentTransformer) {
                        throw new PluginError({
                            code:
                                'plugin_services_managed_provider_materialization_already_attempted',
                            message:
                                'Managed Provider launch credential transformer is already registered',
                        });
                    }
                    launchEnvironmentTransformer = transform;
                },
                materialize: async ({
                    endpointUrl,
                    credentialPlaceholder,
                }) => {
                    return await dispatch({
                        kind:
                            'plugin_services.managed_provider.materialize_agent_binding_v1',
                        requestId: randomUUID(),
                        invocationId: input.invocationId,
                        retained:
                            retainRunnerDaemonProvider(bootstrap),
                        endpointUrl,
                        credentialPlaceholder,
                    });
                },
            });
        }
    } else if (prepared.managedProvider) {
        throw new PluginError({
            code: 'plugin_services_managed_provider_custody_unavailable',
            message:
                'Runner managed Provider custody binding is unavailable',
        });
    }
    const externalSessions = Object.freeze({
            async capabilities(options) {
                return RunnerDaemonExternalSessionsCapabilitiesResultV1Schema.parse(await dispatch<Awaited<ReturnType<
                    PluginServices['sessions']['external']['capabilities']
                >>>({
                    kind: 'plugin_sessions.external.capabilities_v1',
                    ...requestBase(),
                }, options?.signal
                    ? { signal: options.signal }
                    : undefined));
            },
            async list(query, options) {
                return RunnerDaemonExternalSessionsListResultV1Schema.parse(await dispatch<Awaited<ReturnType<
                    PluginServices['sessions']['external']['list']
                >>>({
                    kind: 'plugin_sessions.external.list_v1',
                    ...requestBase(),
                    ...(query
                        ? {
                            query:
                                encodeRunnerDaemonPluginServiceWireValueV1(
                                    query,
                                ),
                        }
                        : {}),
                }, options?.signal
                    ? { signal: options.signal }
                    : undefined));
            },
            async closeList(cursor, options) {
                await dispatch({
                    kind: 'plugin_sessions.external.close_list_v1',
                    requestId: randomUUID(),
                    invocationId: input.invocationId,
                    cursor,
                }, options?.signal ? { signal: options.signal } : undefined);
            },
            async attach(ref, options) {
                return RunnerDaemonExternalSessionsAttachResultV1Schema.parse(await dispatch<Awaited<ReturnType<
                    PluginServices['sessions']['external']['attach']
                >>>({
                    kind: 'plugin_sessions.external.attach_v1',
                    ...requestBase(),
                    ref: encodeRunnerDaemonPluginServiceWireValueV1(
                        ref,
                    ),
                }, options?.signal
                    ? { signal: options.signal }
                    : undefined));
            },
            async readTranscript(ref, query, options) {
                return RunnerDaemonExternalSessionsTranscriptResultV1Schema.parse(await dispatch<Awaited<ReturnType<
                    PluginServices['sessions']['external'][
                        'readTranscript'
                    ]
                >>>({
                    kind:
                        'plugin_sessions.external.read_transcript_v1',
                    ...requestBase(),
                    ref: encodeRunnerDaemonPluginServiceWireValueV1(
                        ref,
                    ),
                    query:
                        encodeRunnerDaemonPluginServiceWireValueV1(
                            query,
                        ),
                }, options?.signal
                    ? { signal: options.signal }
                    : undefined));
            },
            async followTranscript(ref, options, listener) {
                const subscriptionId = randomUUID();
                const openingRequest = requestBase();
                let acquisitionRequestId = openingRequest.requestId;
                const acquisitionFailure = (
                    error: unknown,
                    phase: 'ended_before_opened' | 'dispatch_failed',
                ) => reportRunnerExternalFollowAcquisitionFailure({
                    error, phase, requestId: acquisitionRequestId,
                });
                const opened = await dispatch<
                    Readonly<{ status: 'opening' }>
                >({
                    kind:
                        'plugin_sessions.external.follow_transcript.open_v1',
                    ...openingRequest,
                    subscriptionId,
                    ref: encodeRunnerDaemonPluginServiceWireValueV1(
                        ref,
                    ),
                    options:
                        encodeRunnerDaemonPluginServiceWireValueV1({
                            ...(options.cursor
                                ? { cursor: options.cursor }
                                : {}),
                        }),
                }, options.signal
                    ? { signal: options.signal }
                    : undefined).catch((error: unknown) => {
                        throw acquisitionFailure(error, 'dispatch_failed');
                    });
                if (opened.status !== 'opening') {
                    throw new PluginError({
                        code:
                            'plugin_external_follow_acquisition_invalid',
                        message:
                            'Daemon returned an invalid External Sessions follow opening result',
                    });
                }

                const controller = new AbortController();
                /**
                 * Caller and invocation cancellation, as one signal. The pump
                 * races listener settlement against it so a callback that never
                 * settles cannot outlive the cancellation of the operation that
                 * is waiting on it.
                 */
                const cancellationSignal = AbortSignal.any([
                    controller.signal,
                    input.signal,
                    ...(options.signal ? [options.signal] : []),
                ]);
                type FollowAcquisition =
                    | Readonly<{
                        status: 'following';
                        startingCursor: string | null;
                    }>
                    | Readonly<{
                        status: 'unavailable';
                        code: string;
                    }>;
                let resolveAcquisition!:
                    (result: FollowAcquisition) => void;
                let rejectAcquisition!: (error: unknown) => void;
                let acquisitionSettled = false;
                let pendingAcquisition:
                    | Readonly<{
                        result: FollowAcquisition;
                        error?: never;
                    }>
                    | Readonly<{
                        result?: never;
                        error: PluginError;
                    }>
                    | null = null;
                const acquisition = new Promise<FollowAcquisition>(
                    (resolve, reject) => {
                        resolveAcquisition = (result) => {
                            acquisitionSettled = true;
                            resolve(result);
                        };
                        rejectAcquisition = (error) => {
                            acquisitionSettled = true;
                            reject(error);
                        };
                    },
                );
                let disposal: Promise<void> | null = null;
                let cancellationRequested = false;
                let listenerDeliveryRejected = false;
                const close = async (): Promise<void> => {
                    if (disposal) return await disposal;
                    controller.abort();
                    const attempt = (async () => {
                        await dispatch<null>({
                            kind:
                                'plugin_services.subscription.close_v1',
                            requestId: randomUUID(),
                            invocationId: input.invocationId,
                            subscriptionId,
                        }, {
                            timeoutMs: null,
                        });
                    })();
                    disposal = attempt;
                    try {
                        await attempt;
                    } catch (error) {
                        // A close is allowed to fail once and succeed on retry.
                        // Caching the rejected attempt would make the exact same
                        // cleanup permanently unreachable.
                        if (disposal === attempt) disposal = null;
                        throw error;
                    }
                };
                const detachCallerAbort = (): void => {
                    input.signal.removeEventListener('abort', abort);
                    options.signal?.removeEventListener('abort', abort);
                };
                /**
                 * The single terminalization of this follow attempt. Every
                 * terminal branch runs it, so a follow that never became a
                 * subscription still closes its daemon-side subscription, aborts
                 * the pump, and detaches the caller/invocation abort listeners.
                 * Detaching only on successful disposal accumulated one listener
                 * per unavailable attempt on the invocation-scoped signal.
                 */
                const terminate = async (): Promise<void> => {
                    detachCallerAbort();
                    await close();
                };
                function abort(): void {
                    cancellationRequested = true;
                    if (acquisitionSettled) {
                        void close().catch(() => undefined);
                    }
                }
                if (input.signal.aborted || options.signal?.aborted) {
                    abort();
                } else {
                    input.signal.addEventListener(
                        'abort',
                        abort,
                        { once: true },
                    );
                    options.signal?.addEventListener(
                        'abort',
                        abort,
                        { once: true },
                    );
                }
                void (async () => {
                    let acknowledgement:
                        | 'settled'
                        | 'rejected'
                        | undefined;
                    try {
                        while (!controller.signal.aborted) {
                            const sentAcknowledgement =
                                acknowledgement;
                            const nextRequest = requestBase();
                            acquisitionRequestId = nextRequest.requestId;
                            const rawEvent = await dispatch<unknown>({
                                kind:
                                    'plugin_services.subscription.next_v1',
                                ...nextRequest,
                                subscriptionId,
                                ...(acknowledgement
                                    ? { acknowledgement }
                                    : {}),
                            }, {
                                signal: controller.signal,
                                timeoutMs: null,
                            });
                            acknowledgement = undefined;
                            if (
                                sentAcknowledgement === 'settled'
                                && pendingAcquisition
                            ) {
                                if (rawEvent !== null) {
                                    throw new PluginError({
                                        code:
                                            'plugin_external_follow_acquisition_invalid',
                                        message:
                                            'Daemon returned an event while acknowledging External Sessions follow acquisition',
                                    });
                                }
                                const pending = pendingAcquisition;
                                pendingAcquisition = null;
                                if (pending.error) {
                                    rejectAcquisition(pending.error);
                                } else {
                                    resolveAcquisition(
                                        pending.result,
                                    );
                                }
                                continue;
                            }
                            if (rawEvent === null) continue;
                            const parsed =
                                RunnerDaemonPluginServiceSubscriptionEventV1Schema
                                    .safeParse(rawEvent);
                            if (
                                !parsed.success
                                || parsed.data.invocationId
                                    !== input.invocationId
                                || parsed.data.subscriptionId
                                    !== subscriptionId
                            ) {
                                throw new PluginError({
                                    code:
                                        'plugin_service_subscription_event_invalid',
                                    message:
                                        'Daemon returned an invalid External Sessions follow event',
                                });
                            }
                            if (
                                parsed.data.kind
                                === 'plugin_sessions.external.follow_transcript.opened_v1'
                            ) {
                                acknowledgement = 'settled';
                                if (
                                    acquisitionSettled
                                    || pendingAcquisition
                                ) {
                                    throw new PluginError({
                                        code:
                                            'plugin_external_follow_acquisition_invalid',
                                        message:
                                            'Daemon returned duplicate External Sessions follow acquisition settlement',
                                    });
                                }
                                if (parsed.data.result.status === 'failed') {
                                    pendingAcquisition = {
                                        error: new PluginError({
                                            code:
                                                parsed.data.result.code,
                                            message:
                                                parsed.data.result.message,
                                        }),
                                    };
                                } else {
                                    pendingAcquisition = {
                                        result: parsed.data.result,
                                    };
                                }
                                continue;
                            }
                            if (
                                parsed.data.kind
                                !== 'plugin_sessions.external.follow_transcript.event_v1'
                            ) {
                                throw new PluginError({
                                    code:
                                        'plugin_service_subscription_event_invalid',
                                    message:
                                        'Daemon returned an invalid External Sessions follow event kind',
                                });
                            }
                            if (listenerDeliveryRejected) {
                                acknowledgement = 'rejected';
                            } else {
                                try {
                                    const event =
                                        RunnerDaemonExternalSessionsFollowEventV1Schema.parse(
                                            decodeRunnerDaemonPluginServiceWireValueV1(
                                                parsed.data.event,
                                            ),
                                        );
                                    // Acknowledge actual listener settlement;
                                    // cancellation belongs to the containing follow.
                                    await settleFollowListener(
                                        Promise.resolve().then(async () =>
                                            await listener(event)),
                                        cancellationSignal,
                                    );
                                    acknowledgement = 'settled';
                                } catch {
                                    listenerDeliveryRejected = true;
                                    acknowledgement = 'rejected';
                                }
                            }
                            if (acknowledgement === 'rejected') {
                                const rejectedRequest = requestBase();
                                acquisitionRequestId = rejectedRequest.requestId;
                                await dispatch<null>({
                                    kind:
                                        'plugin_services.subscription.next_v1',
                                    ...rejectedRequest,
                                    subscriptionId,
                                    acknowledgement,
                                }, {
                                    signal: controller.signal,
                                    timeoutMs: null,
                                });
                                acknowledgement = undefined;
                                if (acquisitionSettled) {
                                    await close();
                                }
                            }
                        }
                        if (!acquisitionSettled) {
                            rejectAcquisition(acquisitionFailure(
                                controller.signal.reason, 'ended_before_opened',
                            ));
                        }
                    } catch (error) {
                        if (!acquisitionSettled) {
                            rejectAcquisition(
                                acquisitionFailure(error, cancellationSignal.aborted
                                    ? 'ended_before_opened' : 'dispatch_failed'),
                            );
                        }
                        if (!controller.signal.aborted) {
                            await close().catch(() => undefined);
                        }
                    }
                })();
                let acquired: FollowAcquisition;
                try {
                    acquired = await acquisition;
                } catch (error) {
                    await terminate().catch(() => undefined);
                    throw error;
                }
                if (acquired.status === 'unavailable') {
                    await terminate().catch(() => undefined);
                    return acquired;
                }
                if (cancellationRequested) {
                    await terminate().catch(() => undefined);
                    return Object.freeze({
                        status: 'unavailable' as const,
                        code: 'plugin_operation_aborted',
                    });
                }
                if (listenerDeliveryRejected) {
                    await terminate().catch(() => undefined);
                    throw new PluginError({
                        code:
                            'plugin_external_follow_listener_failed',
                        message:
                            'External Sessions follow listener rejected delivery',
                    });
                }
                return Object.freeze({
                    status: 'following' as const,
                    startingCursor: acquired.startingCursor,
                    subscription: Object.freeze({
                        async dispose() {
                            await terminate();
                        },
                    }),
                });
            },
            async takeover(ref, request, options) {
                return RunnerDaemonExternalSessionsTakeoverResultV1Schema.parse(await dispatch<Awaited<ReturnType<
                    PluginServices['sessions']['external']['takeover']
                >>>({
                    kind: 'plugin_sessions.external.takeover_v1',
                    ...requestBase(),
                    ref: encodeRunnerDaemonPluginServiceWireValueV1(
                        ref,
                    ),
                    request:
                        encodeRunnerDaemonPluginServiceWireValueV1(
                            request,
                        ),
                }, options?.signal
                    ? { signal: options.signal }
                    : undefined));
            },
        } satisfies PluginServices['sessions']['external']);
    const sessions = Object.freeze({
        ...input.local.sessions,
        external: externalSessions,
    });
    const subagentObservation = readPluginSessionsSubagentObservation(
        input.local.sessions,
    );
    if (subagentObservation) {
        bindPluginSessionsSubagentObservation(sessions, subagentObservation);
    }
    const services: PluginServices = Object.freeze({
        availability,
        // Background service demand belongs to the runner's own invocation owner.
        backgroundServices: input.local.backgroundServices,
        logger,
        storage,
        settings,
        secrets,
        events,
        http: httpService,
        healthChecks: PLUGIN_SERVICE_DESCRIPTORS.healthChecks.createUnavailable(),
        fs,
        exec,
        providers,
        managedServices,
        machineProvisioners: input.local.machineProvisioners,
        deploymentSource: input.local.deploymentSource,
        // Deployment exec environments are daemon-admitted; runner invocations refuse them.
        deploymentExecEnv: PLUGIN_SERVICE_DESCRIPTORS.deploymentExecEnv.createUnavailable(),
        deploymentTelemetry: PLUGIN_SERVICE_DESCRIPTORS.deploymentTelemetry.createUnavailable(),
        sessions,
        resources,
        mcp,
        notifications,
        connectedAccounts,
        actions,
        targetedContributions: input.local.targetedContributions,
        interactions: input.local.interactions,
        composerContent: input.local.composerContent,
    });
    memberTranscriptFilesystems.set(services, async () => {
        const member = await dispatch<{ home: string; nativeHome: string } | null>({
            kind: 'host_member_transcript.describe_v1', ...requestBase(),
        }, { signal: input.signal });
        if (!member) return undefined;
        return { ...member, async open(configuration, signal) {
            signal.throwIfAborted();
            const path = configuration.memberTranscript?.path;
            if (!path) throw new PluginError({ code: 'filesystem_effect_operation_invalid', message: 'Run journal path is unavailable' });
            const opened = await dispatch<{ channelId: string }>({ kind: 'host_member_transcript.open_v1',
                ...requestBase(), path }, { signal });
            let closed: Promise<void> | undefined;
            const dispose = () => closed ??= (async () => {
                signal.removeEventListener('abort', abort);
                await dispatch<null>({ kind: 'host_member_transcript.close_v1', ...requestBase(), channelId: opened.channelId });
            })();
            const abort = () => { void dispose().catch(() => undefined); };
            signal.addEventListener('abort', abort, { once: true });
            if (signal.aborted) { await dispose(); signal.throwIfAborted(); }
            return { async request(request) {
                signal.throwIfAborted();
                if (closed) throw new PluginError({ code: 'plugin_services_invocation_unavailable', message: 'Run journal channel is closed' });
                return await dispatch({ kind: 'host_member_transcript.request_v1', ...requestBase(), channelId: opened.channelId,
                    request: encodeRunnerDaemonPluginServiceWireValueV1(request) }, { signal });
            }, dispose };
        } };
    });
    return services;
}
