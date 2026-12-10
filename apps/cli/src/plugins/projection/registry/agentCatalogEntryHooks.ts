import { isDeepStrictEqual } from 'node:util';
import { realpath } from 'node:fs/promises';
import { dirname, isAbsolute, relative, resolve, sep, win32 } from 'node:path';
import { isPluginError } from '@happier-dev/plugin-sdk/errors';
import { writeSecureTempTextFileSync } from '@happier-dev/plugin-sdk/fs';
import { removeHappierTempDirAsync } from '@happier-dev/cli-common/tempDirs';
import { logger } from '@/ui/logger';
import { sessionProcessEnvironment, sessionWorkingDirectory } from '@/agent/runtime/lifecycle/hostedSessionScope';
import { createPreflightCatalogCleanupScope, type PreflightCatalogCleanupScope } from '@/capabilities/probes/preflightCatalogCleanupScope';
import { AgentPreflightDeadlineError, isAgentPreflightDeadlineAbort } from '@/capabilities/probes/preflightDeadline';

import type { ManagedServiceSpec, ManagedServices } from '@happier-dev/plugin-sdk/managed-services';
import type { ExecService } from '@happier-dev/plugin-sdk/exec';
import type { JsonValue, PluginPath } from '@happier-dev/plugin-sdk';
import type { AgentCliRuntimeDescriptor } from '@happier-dev/cli-common/agents';
import type { AgentCliLaunchSpec } from '@/packagedRuntime/managedTools/agentCliLaunchSpec';
import type {
    AgentCliAuthContributionV1,
    AgentAccountSettingsContributionV1,
    AgentCliSessionCommandBuildOptionsResultV1,
    AgentCliSessionCommandDeclarationV1,
    AgentCliSessionCommandOptionsV1,
    AgentCliSessionCommandPluginSettingsV1,
    AgentConnectedAccountLaunchContributionV1,
    AgentConnectedAccountSharedStateFileMergeV1,
    AgentExperimentalVendorResumeSupportContributionV1,
    AgentPreflightSessionControlsCommandResultV1,
    AgentPreflightSessionControlsCommandV1,
    AgentPreflightSessionControlsContributionV1,
    AgentPreflightSessionControlsProbeContextV1,
    AgentPreflightSessionControlsProbeInputV1,
    AgentProviderCliAttachDeclarationV1,
    AgentSessionStartupContributionV1,
    AgentTerminalPromptSubmitVerificationPolicyV1,
} from '@happier-dev/plugin-sdk/agents/runtime';
import { buildQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contribution-identity';
import { isPluginAgentCliAuthBackgroundCheckSafe } from '@happier-dev/protocol/plugins/contributions/agentCliMetadata';
import { StrictJsonValueSchema } from '@happier-dev/protocol/json/strictJsonValue';
import type { ManagedExecutableRef, PluginAgentCliMetadata, PluginAgentContributionV2, RuntimeDescriptorV1 } from '@happier-dev/protocol';
import { type PluginSystemToolContributionV1 } from '@happier-dev/protocol/plugins/contributions/system-tools';

import { probeAcpCatalogs, probeAcpSessionControls } from '@/capabilities/probes/probeAcpCatalogs';
import type { PreflightSessionControlsProbeAdapter, PreflightSessionControlsProbeParams } from '@/capabilities/probes/preflightSessionControlsProbeAdapterTypes';
import type { CliAuthSpec, CliAuthStatusDraft } from '@/capabilities/cliAuth/types';
import type {
    CatalogAgentId,
    ConnectedServiceStateSharingDescriptor,
} from '@/agent/catalog/types';
import type { DaemonSpawnHooks } from '@/daemon/spawnHooks';
import { createStablePluginExecService, disposePluginProtocolClientGracefullyForHost, type ResolvedPluginExecutable } from '@/plugins/runtime/invocation/services/exec';
import { projectPluginSystemToolContributions } from '@/plugins/runtime/exec/system/tools/definitions';
import {
    createAgentCliSystemToolService,
    type AgentCliSystemToolBinding,
} from '@/plugins/runtime/exec/system/tools/agentCliBinding';
import { createPluginExecSystemToolResolver } from '@/plugins/runtime/exec/system/tools/resolveGrant';
import type {
    ManagedServiceSessionBaseUrlResolver,
    ManagedServiceSessionClientAccessResolver,
} from '@/plugins/runtime/invocation/services/managedServiceEndpointProjection';
import type {
    ConnectedServiceProviderRuntimeAuthAdapter,
    ConnectedServiceRuntimeAuthAdapterResult,
} from '@/daemon/connectedServices/runtimeAuth/types';
import { createNativeAgentCliAuthStaticProbe } from './agentCliMetadata';
import { readAgentPrimaryRuntime } from './agentContributionDefinition';
import { resolveAgentContributionQualifiedId } from './agentRoutingIdentity';

import type {
    ResolvedCatalogEntry,
    ResolvedAgentContribution,
} from './types';

type CatalogCliCommandHandler = Awaited<ReturnType<NonNullable<ResolvedCatalogEntry['getCliCommandHandler']>>>;
type RuntimeAuthTargetInput = Parameters<ConnectedServiceProviderRuntimeAuthAdapter['materializeActiveProfile']>[0];
type RuntimeAuthFailureInput = Parameters<ConnectedServiceProviderRuntimeAuthAdapter['classifyRuntimeAuthFailure']>[0];
type RuntimeAuthProviderOutcomeInput = Parameters<
    NonNullable<ConnectedServiceProviderRuntimeAuthAdapter['verifyProviderOutcome']>
>[0];
type VerifyResumeReachableInput = Parameters<NonNullable<ResolvedCatalogEntry['verifyResumeReachable']>>[0];
type SessionControlsProbeVariantInput = Parameters<
    NonNullable<ResolvedCatalogEntry['resolveSessionControlsProbeVariant']>
>[0];
type ModelsProbeVariantInput = Parameters<NonNullable<ResolvedCatalogEntry['resolveModelsProbeVariant']>>[0];
type SessionRuntimePreferencesInput = Parameters<
    NonNullable<ResolvedCatalogEntry['resolveSessionRuntimePreferences']>
>[0];
type RunBackendSessionCliCommand = typeof import('@/cli/runBackendSessionCliCommand')['runBackendSessionCliCommand'];
type ResolveSessionCommandResumeDelegation =
    typeof import('@/cli/sessionCommandResumeDelegation')['resolveSessionCommandResumeDelegation'];
type HandleResumeCommand = typeof import('@/cli/commands/resume')['handleResumeCommand'];
type CliSessionCommandHandlerDeps = Readonly<{
    runBackendSessionCliCommand?: RunBackendSessionCliCommand;
    resolveSessionCommandResumeDelegation?: ResolveSessionCommandResumeDelegation;
    handleResumeCommand?: HandleResumeCommand;
}>;

/**
 * Projects the one bounded daemon-spawn hook contract onto a catalog entry.
 * Both declarative bundled contributions and activation-registered Agent
 * runtimes use this exact catalog seam.
 */
export function projectAgentDaemonSpawnHooksCatalogEntry(
    daemonSpawnHooks: DaemonSpawnHooks,
): Pick<ResolvedCatalogEntry, 'getDaemonSpawnHooks'> {
    return Object.freeze({
        getDaemonSpawnHooks: async () => daemonSpawnHooks,
    });
}

/**
 * Projects a generation-bound deferred-startup eligibility callback through
 * the sole host-owned Session bootstrap decision seam. A retired generation
 * fails closed before its Agent callback can influence a later Session.
 */
export function projectAgentSessionStartupCatalogEntry(params: Readonly<{
    sessionStartup: AgentSessionStartupContributionV1;
    isCurrent(): boolean;
}>): Pick<ResolvedCatalogEntry, 'shouldUseDeferredSessionStartup' | 'resolveControllerWorkspaceToolPolicy'> {
    const resolveControllerWorkspaceToolPolicy = params.sessionStartup.resolveControllerWorkspaceToolPolicy;
    return Object.freeze({
        shouldUseDeferredSessionStartup: (input) => (
            params.isCurrent() && params.sessionStartup.shouldUseDeferredBootstrap(input)
        ),
        ...(resolveControllerWorkspaceToolPolicy ? {
            resolveControllerWorkspaceToolPolicy: (toolNames: readonly string[]) => (
                params.isCurrent() ? resolveControllerWorkspaceToolPolicy(toolNames) : undefined
            ),
        } : {}),
    });
}

/**
 * Projects an Agent-native experimental vendor-resume predicate. The static
 * manifest support level remains the canonical decision owner; catalogHooks
 * invokes this only for normalized `experimental` entries.
 */
export function projectAgentExperimentalVendorResumeSupportCatalogEntry(params: Readonly<{
    vendorResumeSupport: AgentExperimentalVendorResumeSupportContributionV1;
    isCurrent(): boolean;
}>): Pick<ResolvedCatalogEntry, 'getVendorResumeSupport'> {
    return Object.freeze({
        getVendorResumeSupport: async () => (input) => (
            params.isCurrent() && params.vendorResumeSupport.supportsVendorResume(input)
        ),
    });
}

/**
 * Projects the static, registration-owned Connected Account launch facts onto
 * the existing catalog seam. Account selection, grants, materialization,
 * filesystem custody, refresh, quota recovery, and Session lifecycle remain
 * with their established host owners.
 */
export function projectAgentConnectedAccountLaunchCatalogEntry(params: Readonly<{
    pluginId: string;
    agentId: CatalogAgentId;
    connectedAccountLaunch: AgentConnectedAccountLaunchContributionV1;
    hostAccess?: ResolvedAgentContribution['hostAccess'];
    isCurrent(): boolean;
}>): Pick<
    ResolvedCatalogEntry,
    | 'connectedAccountGenerationApplicationScope'
    | 'connectedAccountRequestAuthUses'
    | 'connectedAccountFileEnvironmentUses'
    | 'connectedAccountEnvironmentUses'
    | 'prepareConnectedAccountLaunchEnvironment'
    | 'connectedAccountEnvironmentUnsetUses'
    | 'connectedAccountSwitchContinuity'
    | 'connectedAccountNativeHome'
    | 'getConnectedServiceStateSharingDescriptor'
    | 'getConnectedServiceSharedStateFileMerge'
    | 'getConnectedServiceRuntimeAuthAdapter'
    | 'sanitizeRetainedConnectedServiceMaterializedHome'
    | 'verifyResumeReachable'
> {
    const requestAuthUses = params.connectedAccountLaunch.requestAuthUses;
    const fileEnvironmentUses = params.connectedAccountLaunch.fileEnvironmentUses;
    const environmentUses = params.connectedAccountLaunch.environmentUses;
    const environmentUnsetUses = params.connectedAccountLaunch.environmentUnsetUses;
    const declaredSwitchContinuity = params.connectedAccountLaunch.switchContinuity;
    const stateSharing = declaredSwitchContinuity?.providerStateSharingRequired;
    const switchContinuity = declaredSwitchContinuity && stateSharing?.serviceIds
        ? Object.freeze({
            ...declaredSwitchContinuity,
            providerStateSharingRequired: Object.freeze({
                ...stateSharing,
                serviceIds: Object.freeze(stateSharing.serviceIds.map((localId) =>
                    buildQualifiedPluginContributionKey({ pluginId: params.pluginId, localId }),
                )),
            }),
        })
        : declaredSwitchContinuity;
    const stateSharingDescriptor = params.connectedAccountLaunch.stateSharingDescriptor;
    const continuity = params.connectedAccountLaunch.continuity;
    const sanitizeRetainedMaterializedHome = continuity?.sanitizeRetainedMaterializedHome;
    const nativeAuthCodec = continuity?.nativeAuthCodec;
    const nativeHomeEnvironmentKey = stateSharingDescriptor?.nativeHome?.environmentKey;
    if (
        fileEnvironmentUses !== undefined
        || environmentUses !== undefined
        || nativeHomeEnvironmentKey !== undefined
    ) {
        const admittedProcessEnvironmentKeys = new Set(
            [
                ...(params.hostAccess?.required ?? []),
                ...(params.hostAccess?.optional ?? []),
            ].flatMap((request) => request.capability === 'environment'
                ? request.scope.keys.map((key) => key.toLowerCase())
                : request.capability === 'process'
                    ? (request.scope.envKeys ?? []).map((key) => key.toLowerCase())
                    : []),
        );
        const environmentKeyIdentities = new Set<string>();
        for (const use of [
            ...(fileEnvironmentUses ?? []),
            ...(environmentUses ?? []),
            ...(nativeHomeEnvironmentKey === undefined ? [] : [{ environmentKey: nativeHomeEnvironmentKey }]),
        ]) {
            const identity = use.environmentKey.toLowerCase();
            if (!admittedProcessEnvironmentKeys.has(identity)) {
                throw new Error(`Agent '${params.agentId}' connected-account launch environment '${use.environmentKey}' is not declared in its process environment`);
            }
            if (environmentKeyIdentities.has(identity)) {
                throw new Error(`Agent '${params.agentId}' connected-account launch environment '${use.environmentKey}' is declared more than once`);
            }
            environmentKeyIdentities.add(identity);
        }
    }
    const descriptor: ConnectedServiceStateSharingDescriptor | undefined = stateSharingDescriptor === undefined
        ? undefined
        : Object.freeze({
            ...stateSharingDescriptor,
            providerId: params.agentId,
        });
    const retiredAdapterResult = Object.freeze({
        supported: false,
        reason: 'plugin_generation_retired',
    }) satisfies ConnectedServiceRuntimeAuthAdapterResult;
    const contributedAdapter = continuity?.runtimeAuthAdapter;
    const commonRuntimeAuthInput = (input: RuntimeAuthTargetInput) => Object.freeze({
        target: input.target,
        selection: input.selection,
    });
    const unavailableNativeAuthVerification = (reason: string) => Object.freeze({
        status: 'unavailable' as const,
        retryable: true,
        reason,
    });
    const inspectNativeAuth = nativeAuthCodec
        ? async (input: RuntimeAuthTargetInput) => {
            if (!params.isCurrent()) {
                return unavailableNativeAuthVerification('plugin_generation_retired');
            }
            if (!input.credential || !input.nativeHome || !stateSharingDescriptor) {
                return unavailableNativeAuthVerification('native_auth_materialization_unavailable');
            }
            try {
                const files = await input.nativeHome.readFiles(
                    stateSharingDescriptor.authIsolation.secretEntries,
                );
                if (!params.isCurrent()) {
                    return unavailableNativeAuthVerification('plugin_generation_retired');
                }
                return nativeAuthCodec.inspect({
                    selection: input.selection,
                    credential: input.credential,
                    files,
                });
            }
            catch {
                return unavailableNativeAuthVerification('native_auth_codec_failed');
            }
        }
        : undefined;
    const materializeNativeAuth = nativeAuthCodec
        ? async (input: RuntimeAuthTargetInput) => {
            if (!params.isCurrent()) {
                return unavailableNativeAuthVerification('plugin_generation_retired');
            }
            if (!input.credential || !input.nativeHome || !stateSharingDescriptor) {
                return unavailableNativeAuthVerification('native_auth_materialization_unavailable');
            }
            const currentness = await input.validateCurrentBeforeMutation?.();
            if (currentness?.current === false) {
                return unavailableNativeAuthVerification(currentness.reason);
            }
            // Shared group projection belongs to guarded launch preparation. A late
            // process login may prove it is still ready, but cannot replace it.
            if (input.selection.kind === 'group') {
                return await inspectNativeAuth!(input);
            }
            let materialization: ReturnType<typeof nativeAuthCodec.materialize>;
            try {
                const files = await input.nativeHome.readFiles(stateSharingDescriptor.authIsolation.secretEntries);
                if (!params.isCurrent()) return unavailableNativeAuthVerification('plugin_generation_retired');
                materialization = nativeAuthCodec.materialize({
                    selection: input.selection,
                    credential: input.credential,
                    files,
                });
            }
            catch {
                return unavailableNativeAuthVerification('native_auth_codec_failed');
            }
            if (!params.isCurrent()) {
                return unavailableNativeAuthVerification('plugin_generation_retired');
            }
            await input.nativeHome.replaceFiles(materialization.files);
            return await inspectNativeAuth!(input);
        }
        : undefined;
    const runtimeAuthAdapter: ConnectedServiceProviderRuntimeAuthAdapter | null = contributedAdapter
        ? Object.freeze({
            classifyRuntimeAuthFailure: (input: RuntimeAuthFailureInput) => params.isCurrent()
                ? contributedAdapter.classifyRuntimeAuthFailure(input)
                : null,
            materializeActiveProfile: async (input: RuntimeAuthTargetInput) => {
                if (!params.isCurrent()) return retiredAdapterResult;
                const result = await contributedAdapter.materializeActiveProfile(commonRuntimeAuthInput(input));
                return params.isCurrent() ? result : retiredAdapterResult;
            },
            canHotApply: (input: RuntimeAuthTargetInput) => params.isCurrent()
                ? contributedAdapter.canHotApply({
                    ...commonRuntimeAuthInput(input),
                    ...(input.applySelectedAuthGeneration
                        ? { applySelectedAuthGeneration: input.applySelectedAuthGeneration }
                        : {}),
                    ...(materializeNativeAuth
                        ? { materializeNativeAuth: async () => await materializeNativeAuth(input) }
                        : {}),
                })
                : retiredAdapterResult,
            hotApply: async (input: RuntimeAuthTargetInput) => {
                if (!params.isCurrent()) return retiredAdapterResult;
                const result = await contributedAdapter.hotApply({
                    ...commonRuntimeAuthInput(input),
                    ...(input.applySelectedAuthGeneration
                        ? { applySelectedAuthGeneration: input.applySelectedAuthGeneration }
                        : {}),
                    ...(materializeNativeAuth
                        ? { materializeNativeAuth: async () => await materializeNativeAuth(input) }
                        : {}),
                });
                return params.isCurrent() ? result : retiredAdapterResult;
            },
            ...(contributedAdapter.verifyActiveAccount
                ? {
                    verifyActiveAccount: async (input: RuntimeAuthTargetInput) => {
                        if (!params.isCurrent()) {
                            return { status: 'unavailable' as const, retryable: false, reason: 'plugin_generation_retired' };
                        }
                        const result = await contributedAdapter.verifyActiveAccount!({
                            ...commonRuntimeAuthInput(input),
                            ...(input.readProviderAccount
                                ? { readProviderAccount: input.readProviderAccount }
                                : {}),
                            ...(inspectNativeAuth
                                ? { inspectNativeAuth: async () => await inspectNativeAuth(input) }
                                : {}),
                        });
                        return params.isCurrent()
                            ? result
                            : { status: 'unavailable' as const, retryable: false, reason: 'plugin_generation_retired' };
                    },
                }
                : {}),
            ...(contributedAdapter.verifyProviderOutcome
                ? {
                    verifyProviderOutcome: async (input: RuntimeAuthProviderOutcomeInput) => {
                        if (!params.isCurrent()) {
                            return { status: 'unavailable' as const, reason: 'plugin_generation_retired' };
                        }
                        const result = await contributedAdapter.verifyProviderOutcome!(input);
                        return params.isCurrent()
                            ? result
                            : { status: 'unavailable' as const, reason: 'plugin_generation_retired' };
                    },
                }
                : {}),
            ...(contributedAdapter.probeQuota
                ? {
                    probeQuota: async (input: RuntimeAuthTargetInput) => {
                        if (!params.isCurrent()) return retiredAdapterResult;
                        const result = await contributedAdapter.probeQuota!({
                            ...commonRuntimeAuthInput(input),
                            ...(input.readProviderUsage
                                ? { readProviderUsage: input.readProviderUsage as (params?: JsonValue) => Promise<unknown> }
                                : {}),
                        });
                        return params.isCurrent() ? result : retiredAdapterResult;
                    },
                }
                : {}),
            refreshActiveProfile: async (input: RuntimeAuthTargetInput) => {
                if (!params.isCurrent()) return retiredAdapterResult;
                const result = await contributedAdapter.refreshActiveProfile(commonRuntimeAuthInput(input));
                return params.isCurrent() ? result : retiredAdapterResult;
            },
        })
        : null;
    return Object.freeze({
        ...(continuity?.generationApplicationScope === undefined
            ? {}
            : { connectedAccountGenerationApplicationScope: continuity.generationApplicationScope }),
        ...(requestAuthUses === undefined
            ? {}
            : { connectedAccountRequestAuthUses: requestAuthUses }),
        ...(fileEnvironmentUses === undefined
            ? {}
            : { connectedAccountFileEnvironmentUses: fileEnvironmentUses }),
        ...(params.connectedAccountLaunch.prepareEnvironment === undefined ? {} : {
            prepareConnectedAccountLaunchEnvironment: (input: Parameters<NonNullable<AgentConnectedAccountLaunchContributionV1['prepareEnvironment']>>[0]) => {
                if (!params.isCurrent()) throw new Error('plugin_generation_retired');
                const result = params.connectedAccountLaunch.prepareEnvironment!(input);
                if (!params.isCurrent()) throw new Error('plugin_generation_retired');
                return result;
            },
        }),
        ...(environmentUses === undefined
            ? {}
            : { connectedAccountEnvironmentUses: environmentUses }),
        ...(environmentUnsetUses === undefined
            ? {}
            : { connectedAccountEnvironmentUnsetUses: environmentUnsetUses }),
        ...(switchContinuity === undefined
            ? {}
            : { connectedAccountSwitchContinuity: switchContinuity }),
        ...(descriptor === undefined
            ? {}
            : { getConnectedServiceStateSharingDescriptor: async () => descriptor }),
        get connectedAccountNativeHome() {
            return params.isCurrent() && descriptor?.providerSupportStatus === 'supported'
                ? descriptor.nativeHome : undefined;
        },
        ...(continuity?.mergeSharedStateFile === undefined
            ? {}
            : { getConnectedServiceSharedStateFileMerge: async () => (input: Parameters<AgentConnectedAccountSharedStateFileMergeV1>[0]) => {
                if (!params.isCurrent()) throw new Error('plugin_generation_retired');
                const result = continuity.mergeSharedStateFile!(input);
                if (!params.isCurrent()) throw new Error('plugin_generation_retired');
                return result;
            } }),
        ...(runtimeAuthAdapter === null
            ? {}
            : { getConnectedServiceRuntimeAuthAdapter: async () => runtimeAuthAdapter }),
        ...(sanitizeRetainedMaterializedHome === undefined
            ? {}
            : {
                sanitizeRetainedConnectedServiceMaterializedHome: async (identityRoot: string) => {
                    if (params.isCurrent()) await sanitizeRetainedMaterializedHome(identityRoot);
                },
            }),
        ...(continuity?.verifyResumeReachable === undefined
            ? {}
            : {
                verifyResumeReachable: async (input: VerifyResumeReachableInput) => {
                    if (!params.isCurrent()) {
                        return { ok: false as const, reason: 'plugin_generation_retired' };
                    }
                    const result = await continuity.verifyResumeReachable!(input);
                    return params.isCurrent()
                        ? result
                        : { ok: false as const, reason: 'plugin_generation_retired' };
                },
            }),
    });
}

/**
 * Creates the provider CLI attach surface at the host boundary. The Agent
 * declaration supplies only static target/argv/health facts; this owner keeps
 * launch, reachability probing, credentials, and connection custody.
 */
export function projectAgentProviderCliAttachCatalogEntry(params: Readonly<{
    agentId: CatalogAgentId;
    pluginId: string;
    localAgentId: string;
    providerCliAttach: AgentProviderCliAttachDeclarationV1;
    resolveManagedServiceSessionBaseUrl?: ManagedServiceSessionBaseUrlResolver;
    resolveManagedServiceSessionClientAccess?: ManagedServiceSessionClientAccessResolver;
    resolvePluginSettings?: () => Promise<AgentCliSessionCommandPluginSettingsV1 | null>;
    systemTools?: readonly PluginSystemToolContributionV1[];
    runtimeSpec?: AgentCliRuntimeDescriptor | null;
    agentCliSystemTool?: AgentCliSystemToolBinding | null;
}>): Pick<ResolvedCatalogEntry, 'resolveHostAgentRuntimeSurfaces'> {
    const providerCliAttach = params.providerCliAttach as
        AgentProviderCliAttachDeclarationV1 & Readonly<{
            cliVersionArgs?: readonly string[];
            managedServiceAccess?: Readonly<{
                credentialEnvironmentKey: string;
                credentialEnvironmentAliases?: readonly string[];
                resolveTargetBaseUrl(
                    target: Parameters<AgentProviderCliAttachDeclarationV1['createArgs']>[0],
                ): string | null;
            }>;
        }>;
    const commandToolIds = providerCliAttach.commandToolIds;
    const resolveCommandToolId = providerCliAttach.resolveCommandToolId;
    if ((commandToolIds === undefined) !== (resolveCommandToolId === undefined)) {
        throw new TypeError(
            'Agent provider CLI attach declaration must set commandToolIds and resolveCommandToolId together',
        );
    }
    const declaredSystemToolIds = new Set((params.systemTools ?? []).map((tool) => tool.id));
    for (const toolId of commandToolIds ?? []) {
        if (!declaredSystemToolIds.has(toolId)) {
            throw new TypeError(`Agent '${params.agentId}' provider attach command tool '${toolId}' is not declared`);
        }
    }
    const resolveSelectedLaunch = commandToolIds && resolveCommandToolId
        ? async (environment: NodeJS.ProcessEnv = process.env): Promise<AgentCliLaunchSpec> => {
            const settings = await params.resolvePluginSettings?.() ?? null;
            const toolId = resolveSettingsSelectedSystemToolId({
                commandToolIds,
                resolveCommandToolId,
                accountSettings: settings?.account ?? null,
            });
            if (!toolId) {
                throw new Error(`Agent '${params.agentId}' provider attach command tool selection is unavailable`);
            }
            const resolved = await createProviderScopedSystemToolResolver({
                environment: Object.freeze(Object.fromEntries(
                    Object.entries(environment).filter(
                        (entry): entry is [string, string] => typeof entry[1] === 'string',
                    ),
                )),
                systemTools: params.systemTools ?? [],
                agentId: params.agentId,
                runtimeSpec: params.runtimeSpec,
                agentCliSystemTool: params.agentCliSystemTool,
            }).resolve({
                toolId,
                purpose: `Attach ${params.agentId} CLI session`,
            });
            return Object.freeze({
                source: resolved.source === 'user_config' ? 'override' as const : resolved.source,
                resolvedPath: resolved.executablePath,
                command: resolved.launch.executablePath,
                args: Object.freeze([...(resolved.launch.args ?? [])]),
            });
        }
        : undefined;
    const resolveManagedServiceSessionBaseUrl = params.resolveManagedServiceSessionBaseUrl;
    const resolveManagedServiceSessionClientAccess =
        params.resolveManagedServiceSessionClientAccess;
    return Object.freeze({
        resolveHostAgentRuntimeSurfaces: async () => {
            const { createProviderCliAttachSurface } = await import(
                '@/session/attach/providerCliAttach'
            );
            return Object.freeze({
                attach: createProviderCliAttachSurface({
                    agentId: params.agentId,
                    resolveTarget: providerCliAttach.resolveTarget,
                    createArgs: providerCliAttach.createArgs,
                    resolveReachability: providerCliAttach.resolveReachability,
                    ...(resolveSelectedLaunch ? { resolveLaunchSpec: resolveSelectedLaunch } : {}),
                    ...(providerCliAttach.cliVersionArgs
                        ? { cliVersionArgs: providerCliAttach.cliVersionArgs }
                        : {}),
                    ...(providerCliAttach.managedServiceAccess
                        ? {
                            managedServiceTargetBaseUrl:
                                providerCliAttach.managedServiceAccess
                                    .resolveTargetBaseUrl,
                            managedServiceCredentialEnvironmentKey:
                                providerCliAttach.managedServiceAccess
                                    .credentialEnvironmentKey,
                            ...(providerCliAttach.managedServiceAccess
                                .credentialEnvironmentAliases
                                ? {
                                    managedServiceCredentialEnvironmentAliases:
                                        providerCliAttach.managedServiceAccess
                                            .credentialEnvironmentAliases,
                                }
                                : {}),
                            ...(resolveManagedServiceSessionClientAccess ? { resolveManagedServiceAccess: async (
                                input: Readonly<{
                                    sessionId: string;
                                    targetBaseUrl: string;
                                }>,
                            ) => (
                                await resolveManagedServiceSessionClientAccess({
                                    pluginId: params.pluginId,
                                    sessionId: input.sessionId,
                                    contributionId:
                                        resolveAgentContributionQualifiedId({
                                            pluginId: params.pluginId,
                                            localId: params.localAgentId,
                                        }),
                                    targetBaseUrl: input.targetBaseUrl,
                                    environmentKey:
                                        providerCliAttach.managedServiceAccess!
                                            .credentialEnvironmentKey,
                                })
                            ) } : {}),
                        }
                        : {}),
                    ...(resolveManagedServiceSessionBaseUrl
                        ? {
                            readFallbackServerBaseUrl: async (input) => (
                                await resolveManagedServiceSessionBaseUrl({
                                    pluginId: params.pluginId,
                                    sessionId: input.sessionId,
                                    contributionId:
                                        resolveAgentContributionQualifiedId({
                                            pluginId: params.pluginId,
                                            localId: params.localAgentId,
                                        }),
                                })
                            ),
                        }
                        : {}),
                }),
            });
        },
    });
}

/**
 * Projects Agent-native prompt recognition through the incumbent terminal-host
 * adapter seam. The policy cannot create or control a terminal; submission,
 * retry, lifecycle, cancellation, and cleanup stay with that host.
 */
export function projectAgentTerminalPromptSubmitVerificationCatalogEntry(params: Readonly<{
    terminalPromptSubmitVerification: AgentTerminalPromptSubmitVerificationPolicyV1;
    isCurrent(): boolean;
}>): Pick<ResolvedCatalogEntry, 'getTerminalPromptSubmitVerificationPolicy'> {
    const imageStaging = params.terminalPromptSubmitVerification.imageStaging;
    const policy = Object.freeze({
        ...(imageStaging ? {
            imageStaging: Object.freeze({
                formatPaths(paths: readonly string[]) {
                    if (!params.isCurrent()) throw new Error('Terminal image policy is no longer current');
                    return imageStaging.formatPaths(paths);
                },
                readComposer: (input: Parameters<typeof imageStaging.readComposer>[0]) => params.isCurrent()
                    ? imageStaging.readComposer(input)
                    : 'foreign' as const,
            }),
        } : {}),
        shouldVerifyAfterSubmit: (promptText: string) => params.isCurrent()
            && params.terminalPromptSubmitVerification.shouldVerifyAfterSubmit(promptText),
        ...(params.terminalPromptSubmitVerification.verifyBeforeSubmitStaging
            ? {
                verifyBeforeSubmitStaging: (input: Parameters<NonNullable<
                    AgentTerminalPromptSubmitVerificationPolicyV1['verifyBeforeSubmitStaging']
                >>[0]) => params.isCurrent()
                    && params.terminalPromptSubmitVerification.verifyBeforeSubmitStaging!(input),
            }
            : {}),
        verifyAfterSubmit: (input: Parameters<
            AgentTerminalPromptSubmitVerificationPolicyV1['verifyAfterSubmit']
        >[0]) => params.isCurrent()
            && params.terminalPromptSubmitVerification.verifyAfterSubmit(input),
    });
    return Object.freeze({
        getTerminalPromptSubmitVerificationPolicy: async () => params.isCurrent()
            ? policy
            : null,
    });
}

/**
 * Projects a generation-bound Agent auth callback through the one catalog auth
 * seam. The host supplies environment and executes only declared system tools;
 * the Agent interprets bounded command output into the shared auth result.
 */
export function projectAgentCliAuthCatalogEntry(params: Readonly<{
    agentIsolation?: import('@/daemon/agentIsolation/agentIsolationLaunchPolicy').HostAgentIsolationLaunchContext;
    agentId: CatalogAgentId;
    pluginId: string;
    cliAuth: AgentCliAuthContributionV1;
    cli: PluginAgentCliMetadata;
    nativeHome?: ResolvedCatalogEntry['connectedAccountNativeHome'];
    runtimeSpec?: AgentCliRuntimeDescriptor | null;
    systemTools: readonly PluginSystemToolContributionV1[];
    agentCliSystemTool?: AgentCliSystemToolBinding | null;
    hostAccess?: ResolvedAgentContribution['hostAccess'];
    retirementSignal?: AbortSignal;
    isCurrent(): boolean;
}>): Pick<ResolvedCatalogEntry, 'getCliAuthSpec'> {
    const staticProbe = createNativeAgentCliAuthStaticProbe(params.cli, params.nativeHome);
    const admittedSystemToolIds = new Set<string>();
    for (const request of params.hostAccess?.required ?? []) {
        if (request.capability !== 'process') continue;
        for (const executable of request.scope.executables) {
            if (executable.kind === 'systemTool') {
                if (typeof executable.id !== 'string' && executable.id.pluginId !== params.pluginId) {
                    continue;
                }
                admittedSystemToolIds.add(
                    typeof executable.id === 'string' ? executable.id : executable.id.localId,
                );
            }
        }
    }
    const admittedSystemTools = params.systemTools.filter((tool) => admittedSystemToolIds.has(tool.id));
    return Object.freeze({
        getCliAuthSpec: async (): Promise<CliAuthSpec> => ({
            binaryNames: [
                params.cli.executable.binaryName,
                ...(params.cli.executable.alternativeBinaryNames ?? []),
            ],
            isSafeForBackgroundChecks: isPluginAgentCliAuthBackgroundCheckSafe(params.cli),
            ...(params.cliAuth.observesLocalCredentials ? { observesLocalCredentials: true as const } : {}),
            ...(params.cliAuth.signInState ? { signInState: params.cliAuth.signInState } : {}),
            detectAuthStatus: async ({ processEnv = sessionProcessEnvironment(), cwd, timeoutMs: probeTimeoutMs, nativeExecution, sessionSource }): Promise<CliAuthStatusDraft> => {
                if (!params.isCurrent()) {
                    return { state: 'unknown', reason: 'probe_failed' };
                }
                // Member files are private to that OS user. Only the native
                // command may inspect them; do not read them as the daemon.
                const staticCredential = nativeExecution || sessionSource === 'cloud' ? null : staticProbe?.readPresentCredential(processEnv);
                // A native status command owns file/keychain readiness, including
                // Agent-specific home overrides. Default-home file presence cannot
                // override its result for the final launch environment.
                if (staticCredential?.source === 'env') return staticCredential;
                const executableEnvironment = Object.freeze(Object.fromEntries(
                    Object.entries(processEnv).filter(
                        (entry): entry is [string, string] => typeof entry[1] === 'string',
                    ),
                ));
                const systemToolExec = createProviderScopedStableExecService({
                    ...((nativeExecution?.agentIsolation ?? params.agentIsolation)
                        ? { agentIsolation: nativeExecution?.agentIsolation ?? params.agentIsolation } : {}),
                    cwd: nativeExecution?.cwd ?? cwd ?? sessionWorkingDirectory(),
                    environment: executableEnvironment,
                    systemTools: admittedSystemTools,
                    agentId: params.agentId,
                    runtimeSpec: params.runtimeSpec,
                    agentCliSystemTool: params.agentCliSystemTool,
                    signal: nativeExecution ? AbortSignal.any([nativeExecution.signal,
                        ...(params.retirementSignal ? [params.retirementSignal] : [])]) : params.retirementSignal,
                    isOccurrenceCurrent: params.isCurrent,
                });
                const unavailable = () => ({
                    ok: false,
                    stdout: '',
                    stderr: '',
                    exitCode: null,
                });
                try {
                    const status = await params.cliAuth.detectAuthStatus({
                        ...(sessionSource ? { sessionSource } : {}),
                        runDeclaredSystemToolCommand: async ({ toolId, args, timeoutMs }) => {
                            try {
                                const execution = await systemToolExec.run({
                                    executable: { kind: 'systemTool', id: toolId },
                                    args: [...args],
                                    env: executableEnvironment,
                                    timeoutMs: timeoutMs ?? probeTimeoutMs,
                                });
                                const result = readPreflightCommandResult(execution);
                                return params.isCurrent() ? {
                                    ...result,
                                    ok: result.ok && execution.termination.requestedBy.kind === 'none',
                                } : unavailable();
                            } catch {
                                return unavailable();
                            }
                        },
                    });
                    return params.isCurrent()
                        ? status
                        : { state: 'unknown', reason: 'probe_failed' };
                } catch {
                    return { state: 'unknown', reason: 'probe_failed' };
                }
            },
        }),
    });
}

const PREFLIGHT_COMMAND_OUTPUT_MAX_BYTES = 256 * 1024;
const PREFLIGHT_JSON_RPC_MAX_FRAME_BYTES = 32 * 1024 * 1024;

function readPreflightProbeEnvironment(
    environment: NodeJS.ProcessEnv | undefined,
): Readonly<Record<string, string>> {
    return Object.freeze(Object.fromEntries(
        Object.entries(environment ?? process.env).filter(
            (entry): entry is [string, string] => typeof entry[1] === 'string',
        ),
    ));
}

function readPreflightProbeInput(params: Readonly<{
    runtimeDescriptorV1?: RuntimeDescriptorV1;
    runtimeKindOverride?: string;
    accountSettings?: Readonly<Record<string, unknown>> | null;
    environment: Readonly<Record<string, string>>;
    pluginSettings?: AgentCliSessionCommandPluginSettingsV1;
}>): AgentPreflightSessionControlsProbeInputV1 {
    const nonblankEnvironment = Object.freeze(Object.fromEntries(
        Object.entries(params.environment).map(([key, value]) => [key, value.trim().length > 0]),
    ));
    const matchesEnvironment = (key: string, expected: string) =>
        Object.hasOwn(params.environment, key) && params.environment[key] === expected;
    const source = params.accountSettings;
    const settings: Record<string, JsonValue> = {};
    if (source) {
        for (const [key, value] of Object.entries(source)) {
            const parsed = StrictJsonValueSchema.safeParse(value);
            if (!parsed.success) {
                return Object.freeze({
                    ...(params.runtimeDescriptorV1 ? { runtimeDescriptorV1: params.runtimeDescriptorV1 } : {}),
                    ...(typeof params.runtimeKindOverride === 'string' ? { runtimeKindOverride: params.runtimeKindOverride } : {}),
                    accountSettings: null,
                    nonblankEnvironment,
                    matchesEnvironment,
                    ...(params.pluginSettings === undefined ? {} : { pluginSettings: params.pluginSettings }),
                    environment: Object.freeze(Object.fromEntries(
                        Object.keys(params.environment).map((key) => [key, true]),
                    )),
                });
            }
            settings[key] = parsed.data as JsonValue;
        }
    }
    return Object.freeze({
        ...(params.runtimeDescriptorV1 ? { runtimeDescriptorV1: params.runtimeDescriptorV1 } : {}),
        ...(typeof params.runtimeKindOverride === 'string' ? { runtimeKindOverride: params.runtimeKindOverride } : {}),
        accountSettings: source ? Object.freeze(settings) : null,
        nonblankEnvironment,
        matchesEnvironment,
        ...(params.pluginSettings === undefined ? {} : { pluginSettings: params.pluginSettings }),
        environment: Object.freeze(Object.fromEntries(
            Object.keys(params.environment).map((key) => [key, true]),
        )),
    });
}

function resolveSettingsSelectedSystemToolId(params: Readonly<{
    commandToolIds: readonly string[];
    resolveCommandToolId(input: Readonly<{
        accountSettings: Readonly<Record<string, JsonValue>> | null;
        pluginSettings?: AgentCliSessionCommandPluginSettingsV1;
    }>): string | null | undefined;
    accountSettings: Readonly<Record<string, JsonValue>> | null;
    pluginSettings?: AgentCliSessionCommandPluginSettingsV1;
}>): string | null {
    const selected = params.resolveCommandToolId({ accountSettings: params.accountSettings, pluginSettings: params.pluginSettings });
    return typeof selected === 'string' && params.commandToolIds.includes(selected)
        ? selected
        : null;
}

function applyPreflightCommandEnvironment(
    environment: Readonly<Record<string, string>>,
    command: AgentPreflightSessionControlsCommandV1,
): Readonly<Record<string, string>> {
    const allow = command.environmentKeys ? new Set(command.environmentKeys) : null;
    const exclude = command.environmentExcludeKeys
        ? new Set(command.environmentExcludeKeys)
        : null;
    const selected = Object.fromEntries(Object.entries({ ...environment, ...command.environment }).filter(([key]) => (
        (allow === null || allow.has(key))
        && (exclude === null || !exclude.has(key))
    )));
    if (command.ci === 'omit') {
        delete selected.CI;
    } else {
        selected.CI = '1';
    }
    return Object.freeze(selected);
}

// Preserve the native owner's typed file refusal through the optional probe
// projection. Other unavailable discovery retains its existing null result.
function unavailablePreflightResult(error: unknown): null {
    if (isPluginError(error) && error.code === 'agent_launch_required_file_unavailable') throw error;
    return null;
}

async function withPreparedPreflightCommand<T>(
    command: AgentPreflightSessionControlsCommandV1,
    input: AgentPreflightSessionControlsProbeInputV1 & Readonly<{ bypassCache?: boolean; signal?: AbortSignal }>,
    environment: Readonly<Record<string, string>>,
    run: (args: readonly string[], env: Readonly<Record<string, string>>, preferredPath?: string, requiredFiles?: readonly string[]) => Promise<T>,
    cleanupScope?: PreflightCatalogCleanupScope,
    commandArgsSuffix: readonly string[] = [],
): Promise<T> {
    const selectedToolchain = applyPreflightCommandEnvironment(environment, command);
    const artifacts: string[] = [];
    const cleanup = async () => { await Promise.all(artifacts.map((path) => removeHappierTempDirAsync(path))); };
    const releaseCleanup = await cleanupScope?.retain(cleanup);
    try {
        input.signal?.throwIfAborted();
        const prepared = command.prepareCommand?.(input);
        if (prepared === undefined) return await run([...command.args, ...commandArgsSuffix], selectedToolchain);
        if (!prepared || !Array.isArray(prepared.args) || Object.keys(prepared).some((key) => key !== 'args' && key !== 'preferredPath')) {
            throw new TypeError('Invalid prepared preflight command');
        }
        if (prepared.preferredPath !== undefined && (typeof prepared.preferredPath !== 'string' || !prepared.preferredPath.trim() || prepared.preferredPath.includes('\0'))) {
            throw new TypeError('Invalid prepared preflight executable path');
        }
        const args: string[] = [];
        const requiredFiles: string[] = [];
        for (const argument of prepared.args) {
            input.signal?.throwIfAborted();
            if (typeof argument === 'string') { args.push(argument); continue; }
            if (!argument || typeof argument !== 'object') throw new TypeError('Invalid prepared preflight argument');
            if (argument.kind === 'temporaryTextFile') {
                if (Object.keys(argument).some((key) => !['kind', 'suffix', 'contents'].includes(key))
                    || typeof argument.suffix !== 'string' || typeof argument.contents !== 'string') {
                    throw new TypeError('Invalid preflight text artifact');
                }
                const path = writeSecureTempTextFileSync({ prefix: 'happier-agent-preflight', suffix: argument.suffix, contents: argument.contents });
                artifacts.push(dirname(path));
                args.push(path);
                requiredFiles.push(path);
            } else if (argument.kind === 'environmentPath') {
                if (Object.keys(argument).some((key) => !['kind', 'key', 'relativePath'].includes(key))
                    || typeof argument.key !== 'string' || !command.environmentKeys?.includes(argument.key)
                    || typeof argument.relativePath !== 'string' || argument.relativePath.includes('\0')
                    || isAbsolute(argument.relativePath) || win32.isAbsolute(argument.relativePath)) {
                    throw new TypeError('Invalid preflight environment path');
                }
                const relativePath: string = argument.relativePath;
                const parts = relativePath.split(/[\\/]/);
                if (parts.some((part) => !part || part === '..' || part === '.')) throw new TypeError('Invalid preflight relative path');
                const root = selectedToolchain[argument.key];
                if (!root || !isAbsolute(root)) throw new TypeError('Preflight environment root is unavailable');
                const canonicalRoot = await realpath(root);
                const path = await realpath(resolve(canonicalRoot, ...parts));
                const relation = relative(canonicalRoot, path);
                if (relation === '..' || relation.startsWith(`..${sep}`) || isAbsolute(relation)) {
                    throw new TypeError('Preflight environment path escapes its root');
                }
                args.push(path);
                requiredFiles.push(path);
            } else { throw new TypeError('Unknown prepared preflight argument'); }
        }
        input.signal?.throwIfAborted();
        return await run([...args, ...commandArgsSuffix], selectedToolchain, prepared.preferredPath, requiredFiles);
    } finally {
        try { await cleanup(); } finally { releaseCleanup?.(); }
    }
}

type PreflightCommandRequest = Parameters<AgentPreflightSessionControlsProbeContextV1['withDeclaredJsonRpcClient']>[0];

function isSpawnManagedServiceSpec(spec: ManagedServiceSpec): spec is Extract<ManagedServiceSpec, { mode: { kind: 'spawn' } }> {
    return spec.mode.kind === 'spawn';
}

function isExactPreflightCommand(
    command: AgentPreflightSessionControlsCommandV1,
    requested: PreflightCommandRequest,
): boolean {
    return (command.toolId !== undefined ? command.toolId === requested.toolId : requested.executable !== undefined && isDeepStrictEqual(command.executable, requested.executable))
        && command.args.length === requested.args.length
        && command.args.every((arg, index) => arg === requested.args[index]);
}

function resolveDeclaredPreflightCommand(
    contribution: AgentPreflightSessionControlsContributionV1,
    requested: PreflightCommandRequest,
): AgentPreflightSessionControlsCommandV1 | null {
    const candidates = [
        contribution.catalogs?.command,
        contribution.models?.command,
        contribution.models?.fallback?.command,
        ...(contribution.jsonRpcCommands ?? []),
        ...(contribution.managedServiceCommands ?? []),
    ];
    const exact = candidates.find((candidate): candidate is AgentPreflightSessionControlsCommandV1 => (
        candidate !== undefined && isExactPreflightCommand(candidate, requested)
    ));
    if (exact) return exact;

    for (const declaration of [contribution.models, contribution.catalogs]) {
        if (requested.toolId === undefined || !declaration?.commandToolIds?.includes(requested.toolId)) continue;
        const selected = [declaration.command, 'fallback' in declaration ? declaration.fallback?.command : undefined]
            .find((candidate): candidate is AgentPreflightSessionControlsCommandV1 => (
                candidate !== undefined
                && candidate.args.length === requested.args.length
                && candidate.args.every((arg, index) => arg === requested.args[index])
            ));
        if (selected) {
            const { executable: _executable, ...command } = selected;
            return Object.freeze({ ...command, toolId: requested.toolId });
        }
    }
    return null;
}

function readPreflightCommandResult(
    result: Awaited<ReturnType<ExecService['run']>>,
): AgentPreflightSessionControlsCommandResultV1 {
    const observed = result.termination.observed;
    return Object.freeze({
        ok: observed.kind === 'exit' && observed.exitCode === 0,
        stdout: new TextDecoder().decode(result.stdout),
        stderr: new TextDecoder().decode(result.stderr),
        exitCode: observed.kind === 'exit' ? observed.exitCode : null,
    });
}

function createPreflightProbeSignal(
    signal: AbortSignal | undefined,
    retirementSignal: AbortSignal,
): AbortSignal {
    return signal ? AbortSignal.any([signal, retirementSignal]) : retirementSignal;
}

/** Projects the same runtime fact for active daemon and retained runner catalogs. */
export function projectAgentRuntimeInputCapacityCatalogEntry(params: Readonly<{
    preflightSessionControls: Pick<AgentPreflightSessionControlsContributionV1, 'resolveMaxInputUnicodeCharacters'>;
    isCurrent(): boolean;
}>): Pick<ResolvedCatalogEntry, 'resolveRuntimeMaxInputUnicodeCharacters'> {
    const resolveLimit = params.preflightSessionControls.resolveMaxInputUnicodeCharacters;
    if (!resolveLimit) return Object.freeze({});
    return Object.freeze({ resolveRuntimeMaxInputUnicodeCharacters: (input: Parameters<NonNullable<ResolvedCatalogEntry['resolveRuntimeMaxInputUnicodeCharacters']>>[0]) => {
        if (!params.isCurrent()) return null;
        const limit = resolveLimit(readPreflightProbeInput({ ...input, environment: {} }));
        return typeof limit === 'number' && Number.isSafeInteger(limit) && limit > 0 ? limit : null;
    } });
}

/**
 * Projects a public Agent preflight declaration through the incumbent catalog
 * probe seam. The Agent receives only strict settings JSON, environment
 * presence facts, bounded command output, and a protocol-only JSON-RPC client. This
 * host remains the sole executor, cancellation/currentness owner, and result
 * projection owner.
 */
export function projectAgentPreflightSessionControlsCatalogEntry(params: Readonly<{
    agentIsolation?: import('@/daemon/agentIsolation/agentIsolationLaunchPolicy').HostAgentIsolationLaunchContext;
    agentId: CatalogAgentId;
    preflightSessionControls: AgentPreflightSessionControlsContributionV1;
    agentDefinition?: PluginAgentContributionV2 | null;
    modelConfigOptionId?: string;
    systemTools: readonly PluginSystemToolContributionV1[];
    runtimeSpec?: AgentCliRuntimeDescriptor | null;
    agentCliSystemTool?: AgentCliSystemToolBinding | null;
    retirementSignal: AbortSignal;
    resolvePluginSettings?(options?: Readonly<{ signal?: AbortSignal }>): Promise<AgentCliSessionCommandPluginSettingsV1 | null>;
    nativeEnvironment?: Readonly<Record<string, string>>;
    managedExecutableRefs?: readonly Extract<ManagedExecutableRef, { kind: 'managedDependency' }>[];
    resolveReadyManagedExecutable?(ref: Extract<ManagedExecutableRef, { kind: 'managedDependency' }>): Promise<ResolvedPluginExecutable>;
    bindManagedServices?(input: Readonly<{ exec: ExecService; signal: AbortSignal }>): ManagedServices;
    isCurrent(): boolean;
}>): Pick<ResolvedCatalogEntry,
    | 'needsAccountSettingsForProbes'
    | 'preparePreflightLaunchEnvironment'
    | 'resolveNativeCatalogSettingSources'
    | 'resolveNativeSkillDirectories'
    | 'resolveNativePluginSkillRoots'
    | 'resolveProbePluginSettings'
    | 'resolveModelsProbeVariant'
    | 'resolveSessionControlsProbeVariant'
    | 'getPreflightSessionControlsProbeAdapter'
    | 'resolveRuntimeMaxInputUnicodeCharacters'
> {
    const contribution = params.preflightSessionControls;
    const readOnlyPermissionModeConfigOptionId = readAgentPrimaryRuntime(params.agentDefinition)?.readOnlyPermissionModeConfigOptionId;
    type AcpPreflightDeclaration = Extract<NonNullable<AgentPreflightSessionControlsContributionV1['catalogs']>, { kind: 'acp' }>;
    const declaredAcpAuthentication = (catalogs: AcpPreflightDeclaration, probe: AgentPreflightSessionControlsProbeInputV1) => ({
        ...(catalogs.authenticationMethodId ? { authenticationMethodId: catalogs.authenticationMethodId } : {}),
        ...(catalogs.selectAuthentication ? { selectAuthentication: (initializeResult: JsonValue) => catalogs.selectAuthentication!({ initializeResult, probe }) } : {}),
    });
    const resolveModelConfigOptionId = async (): Promise<string | undefined> => {
        if (params.modelConfigOptionId !== undefined) return params.modelConfigOptionId;
        const declaredCatalogs = contribution.catalogs;
        if (declaredCatalogs && 'kind' in declaredCatalogs && declaredCatalogs.kind === 'acp' && declaredCatalogs.modelConfigOptionId !== undefined) {
            return declaredCatalogs.modelConfigOptionId;
        }
        const { getAgentModelConfig } = await import('@happier-dev/agents');
        return getAgentModelConfig(params.agentId)?.acpModelConfigOptionId ?? undefined;
    };
    const declaredSystemToolIds = new Set(params.systemTools.map((tool) => tool.id));
    for (const toolId of [...(contribution.models?.commandToolIds ?? []), ...(contribution.catalogs?.commandToolIds ?? []), ...(contribution.managedServiceCommands ?? []).map((command) => command.toolId)]) {
        if (!declaredSystemToolIds.has(toolId)) {
            throw new TypeError(`Agent '${params.agentId}' preflight command tool '${toolId}' is not declared`);
        }
    }
    const requiresAccountSettings = contribution.resolveProbeVariant !== undefined
        || contribution.models?.resolveCommandToolId !== undefined
        || contribution.catalogs?.resolveCommandToolId !== undefined
        || (contribution.jsonRpcCommands?.length ?? 0) > 0;
    const resolveBaseVariant = (input: Readonly<{
        runtimeDescriptorV1?: RuntimeDescriptorV1;
        runtimeKindOverride?: string;
        accountSettings?: Readonly<Record<string, unknown>> | null;
        pluginSettings?: AgentCliSessionCommandPluginSettingsV1;
        env?: NodeJS.ProcessEnv;
    }>): string | null => {
        if (!params.isCurrent() || !contribution.resolveProbeVariant) return null;
        const output = contribution.resolveProbeVariant(readPreflightProbeInput({
            runtimeDescriptorV1: input.runtimeDescriptorV1,
            runtimeKindOverride: input.runtimeKindOverride,
            accountSettings: input.accountSettings,
            pluginSettings: input.pluginSettings,
            environment: readPreflightProbeEnvironment(input.env),
        }));
        return typeof output === 'string' && output.length > 0 ? output : null;
    };
    const resolveModelsCommandToolId = (input: Readonly<{
        runtimeDescriptorV1?: RuntimeDescriptorV1;
        runtimeKindOverride?: string;
        accountSettings?: Readonly<Record<string, unknown>> | null;
        pluginSettings?: AgentCliSessionCommandPluginSettingsV1;
        env?: NodeJS.ProcessEnv;
    }>): string | null => {
        const models = contribution.models;
        if (!models) return null;
        if (!models.resolveCommandToolId) return models.command.toolId;
        const probeInput = readPreflightProbeInput({
            runtimeDescriptorV1: input.runtimeDescriptorV1,
            runtimeKindOverride: input.runtimeKindOverride,
            accountSettings: input.accountSettings,
            pluginSettings: input.pluginSettings,
            environment: readPreflightProbeEnvironment(input.env),
        });
        return resolveSettingsSelectedSystemToolId({
            commandToolIds: models.commandToolIds ?? [],
            resolveCommandToolId: models.resolveCommandToolId,
            accountSettings: probeInput.accountSettings,
            pluginSettings: probeInput.pluginSettings,
        });
    };
    const resolveModelsVariant = (input: Readonly<{
        runtimeDescriptorV1?: RuntimeDescriptorV1;
        runtimeKindOverride?: string;
        accountSettings?: Readonly<Record<string, unknown>> | null;
        pluginSettings?: AgentCliSessionCommandPluginSettingsV1;
        env?: NodeJS.ProcessEnv;
    }>): string | null => {
        const base = resolveBaseVariant(input);
        if (!contribution.models?.resolveCommandToolId) return base;
        const toolId = resolveModelsCommandToolId(input) ?? 'unavailable';
        return [base, `tool:${toolId}`].filter((part): part is string => Boolean(part)).join('|');
    };
    const createContext = async (
        probeParams: Omit<PreflightSessionControlsProbeParams, 'timeoutMs' | 'probeKind'> & {
            timeoutMs?: number;
            probeKind?: PreflightSessionControlsProbeParams['probeKind'] | 'resume_reachability';
        },
    ): Promise<AgentPreflightSessionControlsProbeContextV1 & Readonly<{ acquireNativeInput(): Promise<AgentPreflightSessionControlsProbeInputV1> }>> => {
        const signal = createPreflightProbeSignal(probeParams.signal, params.retirementSignal);
        const assertCurrent = (): void => {
            if (!params.isCurrent() || signal.aborted) {
                throw new Error('Agent preflight belongs to a retired or cancelled generation');
            }
        };
        assertCurrent();
        const environment = Object.freeze({ ...readPreflightProbeEnvironment(probeParams.env), ...params.nativeEnvironment });
        const pluginSettings = probeParams.pluginSettings ?? await params.resolvePluginSettings?.({ signal: probeParams.signal }) ?? undefined;
        assertCurrent();
        const input = readPreflightProbeInput({
            pluginSettings,
            runtimeDescriptorV1: probeParams.runtimeDescriptorV1,
            runtimeKindOverride: probeParams.runtimeKindOverride,
            accountSettings: probeParams.accountSettings,
            environment,
        });
        const createExec = (environment: Readonly<Record<string, string>>) => createProviderScopedStableExecService({
            ...(params.agentIsolation ? { agentIsolation: params.agentIsolation } : {}),
            cwd: probeParams.cwd,
            environment,
            systemTools: params.systemTools,
            agentId: params.agentId,
            runtimeSpec: params.runtimeSpec,
            agentCliSystemTool: params.agentCliSystemTool,
            managedExecutableRefs: params.managedExecutableRefs,
            resolveReadyManagedExecutable: params.resolveReadyManagedExecutable,
            signal,
            isOccurrenceCurrent: params.isCurrent,
            additionalAllowedEnvironmentKeys: contribution.managedServiceCommands?.flatMap((command) => command.environmentKeys ?? []),
        });
        const exec = createExec(environment);
        let nativeContext: Promise<Readonly<{
            environment: Readonly<Record<string, string>>;
            exec: ReturnType<typeof createProviderScopedStableExecService>;
            input: AgentPreflightSessionControlsProbeInputV1;
        }>> | undefined;
        const acquireNativeContext = () => nativeContext ??= (async () => {
            assertCurrent();
            const environment = Object.freeze({
                ...readPreflightProbeEnvironment(probeParams.acquireEnvironment
                    ? await probeParams.acquireEnvironment(signal) : probeParams.env),
                ...params.nativeEnvironment,
            });
            assertCurrent();
            const input = readPreflightProbeInput({
                pluginSettings, runtimeDescriptorV1: probeParams.runtimeDescriptorV1,
                runtimeKindOverride: probeParams.runtimeKindOverride,
                accountSettings: probeParams.accountSettings, environment,
            });
            const exec = createExec(environment);
            return { environment, exec, input };
        })();
        const unavailable = (): AgentPreflightSessionControlsCommandResultV1 => Object.freeze({
            ok: false,
            stdout: '',
            stderr: '',
            exitCode: null,
        });
        const runDeclaredSystemToolCommand: AgentPreflightSessionControlsProbeContextV1['runDeclaredSystemToolCommand'] =
            async (request) => {
                const command = resolveDeclaredPreflightCommand(contribution, request);
                if (!command) return unavailable();
                try {
                    assertCurrent();
                    if (command.toolId === undefined) return unavailable();
                    const { environment, exec, input } = await acquireNativeContext();
                    return await withPreparedPreflightCommand(command, { ...input, bypassCache: probeParams.bypassCache, signal }, environment, async (args, env, preferredPath, requiredFiles) => {
                        assertCurrent();
                        const resolved = await exec.systemTools.resolve({ toolId: command.toolId!, purpose: `Probe ${params.agentId} Session controls`, cwd: probeParams.cwd, signal, ...(preferredPath ? { preferredPath } : {}) });
                        assertCurrent();
                        const execution = exec.run({
                            executable: resolved.executable,
                            args,
                            requiredFiles,
                            ...(command.stdin === undefined ? {} : { stdin: new TextEncoder().encode(command.stdin) }),
                            cwd: { root: 'workspace', relativePath: '' },
                            env,
                            maxStdoutBytes: PREFLIGHT_COMMAND_OUTPUT_MAX_BYTES,
                            maxStderrBytes: PREFLIGHT_COMMAND_OUTPUT_MAX_BYTES,
                            timeoutMs: probeParams.timeoutMs,
                        }, { signal });
                        // Exec.run already awaits its supervised process disposal.
                        const completion = execution.then(() => undefined, () => undefined);
                        const releaseCleanup = await probeParams.cleanupScope?.retain(() => completion);
                        try {
                            const result = await execution;
                            assertCurrent();
                            const observed = readPreflightCommandResult(result);
                            if (!observed.ok) logger.info('[agent-preflight] Command failed', { agentId: params.agentId, toolId: command.toolId });
                            return observed;
                        } finally { releaseCleanup?.(); }
                    }, probeParams.cleanupScope, probeParams.commandArgsSuffix);
                } catch (error) {
                    unavailablePreflightResult(error);
                    logger.info('[agent-preflight] Command unavailable', { agentId: params.agentId, toolId: command.toolId });
                    return unavailable();
                }
            };
        const withDeclaredJsonRpcClient: AgentPreflightSessionControlsProbeContextV1['withDeclaredJsonRpcClient'] =
            async (request, inspect) => {
                const command = resolveDeclaredPreflightCommand(contribution, request);
                if (!command) {
                    throw new Error('Agent preflight JSON-RPC command is not declared');
                }
                assertCurrent();
                const { environment, exec, input } = await acquireNativeContext();
                return await withPreparedPreflightCommand(command, { ...input, bypassCache: probeParams.bypassCache, signal }, environment, async (args, env, preferredPath, requiredFiles) => {
                    assertCurrent();
                    const executable = command.toolId !== undefined
                        ? (await exec.systemTools.resolve({ toolId: command.toolId, purpose: `Probe ${params.agentId} Session controls`, cwd: probeParams.cwd, signal, ...(preferredPath ? { preferredPath } : {}) })).executable
                        : command.executable;
                    assertCurrent();
                    if (command.toolId === undefined && (preferredPath !== undefined || !params.managedExecutableRefs?.some((ref) => isDeepStrictEqual(ref, executable)))) {
                        throw new Error('Agent preflight managed executable is not declared');
                    }
                    const handle = await exec.clients.spawn({
                        kind: 'jsonRpc',
                        launch: {
                            executable,
                            args,
                            requiredFiles,
                            cwd: { root: 'workspace', relativePath: '' },
                            env,
                            maxStderrBytes: PREFLIGHT_COMMAND_OUTPUT_MAX_BYTES,
                        },
                        framing: 'jsonLines',
                        maxFrameBytes: PREFLIGHT_JSON_RPC_MAX_FRAME_BYTES,
                        requestTimeoutMs: probeParams.timeoutMs,
                    }, { signal });
                    let disposal: Promise<void> | undefined;
                    const dispose = () => disposal ??= disposePluginProtocolClientGracefullyForHost(handle, async () => {
                        await handle.process.closeStdin();
                        await handle.wait();
                    }).catch((error: unknown) => {
                        const failure = isPluginError(error) ? error.data : undefined;
                        if (probeParams.probeKind !== 'models'
                            && !(probeParams.probeKind === 'resume_reachability' && failure?.code === 'plugin_exec_termination_incomplete')) {
                            throw error;
                        }
                        // Exec owns process settlement. Preserve the inspection's own result or rejection.
                        logger.warnLocalFile('[agent-preflight] JSON-RPC cleanup failed', {
                            agentId: params.agentId,
                            phase: 'process_cleanup',
                            code: failure?.code ?? 'action_failed',
                            retryable: failure?.retryable ?? false,
                        });
                    });
                    const releaseCleanup = await probeParams.cleanupScope?.retain(dispose);
                    try {
                        const client = Object.freeze({
                            onNotification: handle.client.onNotification.bind(handle.client),
                            onRequest: handle.client.onRequest.bind(handle.client),
                            request: async (method: string, requestParams?: JsonValue): Promise<JsonValue> => (
                                await handle.client.request(method, requestParams, { signal })
                            ),
                            notify: async (method: string, notificationParams?: JsonValue): Promise<void> => {
                                if (notificationParams === undefined) {
                                    await handle.client.notify(method);
                                    return;
                                }
                                await handle.client.notify(method, notificationParams);
                            },
                        });
                        const result = await inspect(client, signal);
                        assertCurrent();
                        return result;
                    } finally {
                        try { await dispose(); } finally { releaseCleanup?.(); }
                    }
                }, probeParams.cleanupScope, probeParams.commandArgsSuffix);
            };
        const resolveDeclaredSystemTool: AgentPreflightSessionControlsProbeContextV1['resolveDeclaredSystemTool'] = async (request) => {
            if (!declaredSystemToolIds.has(request.toolId)) throw new Error('Agent preflight system tool is not declared');
            assertCurrent();
            const resolved = await exec.systemTools.resolve({ toolId: request.toolId, purpose: `Probe ${params.agentId} Session controls`, cwd: probeParams.cwd, signal });
            assertCurrent();
            return Object.freeze({ executablePath: resolved.executablePath });
        };
        const withDeclaredManagedService: AgentPreflightSessionControlsProbeContextV1['withDeclaredManagedService'] = async (spec, inspect) => {
            if (!isSpawnManagedServiceSpec(spec) || spec.mode.launch.executable.kind !== 'systemTool') {
                throw new Error('Agent preflight managed service must use a declared system tool');
            }
            const mode = spec.mode;
            const toolId = spec.mode.launch.executable.id;
            if (typeof toolId !== 'string') throw new Error('Agent preflight managed service command is not declared');
            const requested = { toolId, args: mode.launch.args ?? [] };
            const command = contribution.managedServiceCommands?.find((candidate) => isExactPreflightCommand(candidate, requested));
            if (!command || !declaredSystemToolIds.has(requested.toolId)) throw new Error('Agent preflight managed service command is not declared');
            if (typeof mode.launch.cwd === 'string' || mode.launch.cwd?.root !== 'workspace' || mode.launch.cwd.relativePath !== '') throw new Error('Agent preflight managed service must use its scoped working directory');
            if (!params.bindManagedServices) throw new Error('Agent preflight managed service owner is unavailable');
            const { environment, exec, input } = await acquireNativeContext();
            return await withPreparedPreflightCommand(command, { ...input, bypassCache: probeParams.bypassCache, signal }, environment, async (args, env, _preferredPath, requiredFiles) => {
                assertCurrent();
                const services = params.bindManagedServices!({ exec, signal });
                const service = await services.supervise({
                    ...spec,
                    startupTimeoutMs: probeParams.timeoutMs,
                    mode: { ...mode, launch: { ...mode.launch, executable: { kind: 'systemTool', id: toolId }, args, requiredFiles, env: { ...env, ...mode.launch.env } } },
                }, { signal });
                const releaseCleanup = await probeParams.cleanupScope?.retain(() => service.dispose());
                try {
                    await service.waitUntilHealthy({ signal, timeoutMs: probeParams.timeoutMs });
                    assertCurrent();
                    const client = Object.freeze({ request: async (request: Parameters<typeof service.request>[0]) => {
                        assertCurrent();
                        if ((request.method !== undefined && request.method !== 'GET' && request.method !== 'HEAD') || request.body !== undefined) {
                            throw new Error('Agent preflight managed service supports read-only requests');
                        }
                        const result = await service.request({ ...request, signal: request.signal ? AbortSignal.any([signal, request.signal]) : signal });
                        assertCurrent();
                        return result;
                    } });
                    const result = await inspect(client, signal);
                    assertCurrent();
                    return result;
                } finally {
                    try { await service.dispose(); } finally { releaseCleanup?.(); }
                }
            }, probeParams.cleanupScope, probeParams.commandArgsSuffix);
        };
        const resolveRequestedAcpControls = async (request: PreflightCommandRequest & Readonly<{ authenticationMethodId?: string }>) => {
            const catalogs = contribution.catalogs;
            const declaration = catalogs && 'kind' in catalogs && catalogs.kind === 'acp' && isExactPreflightCommand(catalogs.command, request)
                ? catalogs : null;
            const authentication = request.authenticationMethodId ? { authenticationMethodId: request.authenticationMethodId }
                : declaration ? declaredAcpAuthentication(declaration, (await acquireNativeContext()).input) : {};
            return { ...authentication, resolveSessionModeIds: declaration?.resolveSessionModeIds,
                sessionModesWhenOmitted: declaration?.sessionModesWhenOmitted,
                readOnlyPermissionModeConfigOptionId };
        };
        const probeDeclaredAcpCatalogs: AgentPreflightSessionControlsProbeContextV1['probeDeclaredAcpCatalogs'] =
            async (request) => await withDeclaredJsonRpcClient(request, async (client, scopedSignal) => (
                await probeAcpCatalogs({ client, signal: scopedSignal, cwd: probeParams.cwd,
                    ...await resolveRequestedAcpControls(request),
                })
            ));
        const probeDeclaredAcpSessionControls: NonNullable<AgentPreflightSessionControlsProbeContextV1['probeDeclaredAcpSessionControls']> =
            async (request) => await withDeclaredJsonRpcClient(request, async (client, scopedSignal) => {
                const modelConfigOptionId = request.modelConfigOptionId ?? await resolveModelConfigOptionId();
                const controls = await probeAcpSessionControls({ client, signal: scopedSignal, cwd: probeParams.cwd,
                    modelConfigOptionId: request.modelConfigOptionId ?? modelConfigOptionId,
                    configOptionOverrides: request.configOptionOverrides ?? probeParams.configOptionOverrides,
                    ...await resolveRequestedAcpControls(request) });
                const { normalizeAcpModelsSnapshot } = await import('@/capabilities/probes/agentModelsProbe');
                const { normalizeAcpModesSnapshot } = await import('@/capabilities/probes/agentModesProbe');
                return {
                    models: normalizeAcpModelsSnapshot(controls.models, controls.configOptions, request.modelConfigOptionId ?? modelConfigOptionId)
                        ?? (Array.isArray(controls.models) && controls.models.length === 0 ? [] : null),
                    modes: normalizeAcpModesSnapshot(controls.modes, controls.configOptions)
                        ?? (Array.isArray(controls.modes) && controls.modes.length === 0 ? [] : null),
                    configOptions: controls.configOptions,
                    ...(controls.currentModelId === undefined ? {} : { currentModelId: controls.currentModelId }),
                    ...(controls.modelConfigOptionId === undefined ? {} : { modelConfigOptionId: controls.modelConfigOptionId }),
                    ...(controls.refreshError ? { refreshError: true } : {}),
                    ...(controls.refreshErrorMessage === undefined ? {} : { refreshErrorMessage: controls.refreshErrorMessage }),
                    ...(controls.failureCause ? { failureCause: controls.failureCause } : {}),
                    ...(controls.observedAt === undefined ? {} : { observedAt: controls.observedAt }),
                };
            });
        return Object.freeze({
            acquireNativeInput: async () => (await acquireNativeContext()).input,
            ...input,
            ...(probeParams.configOptionOverrides ? { configOptionOverrides: probeParams.configOptionOverrides } : {}),
            cwd: probeParams.cwd,
            bypassCache: probeParams.bypassCache,
            includeConfiguredDefaultModel: probeParams.includeConfiguredDefaultModel,
            signal,
            runDeclaredSystemToolCommand,
            probeDeclaredAcpCatalogs,
            probeDeclaredAcpSessionControls,
            withDeclaredJsonRpcClient,
            resolveDeclaredSystemTool,
            withDeclaredManagedService,
        });
    };
    const withNativeInspection: NonNullable<PreflightSessionControlsProbeAdapter['withNativeInspection']> = async (probeParams, inspect) => {
        const cleanupScope = createPreflightCatalogCleanupScope();
        try {
            const context = await createContext({ ...probeParams, probeKind: 'resume_reachability', cleanupScope });
            return await inspect(Object.freeze({
                cwd: probeParams.cwd,
                withDeclaredJsonRpcClient: context.withDeclaredJsonRpcClient,
            }));
        } finally {
            await cleanupScope.dispose();
        }
    };
    const withDeclaredAcpPreflight = async <T>(
        context: Awaited<ReturnType<typeof createContext>>,
        catalogs: AcpPreflightDeclaration,
        inspect: (params: Parameters<typeof probeAcpCatalogs>[0]) => Promise<T>,
    ): Promise<T> => {
        const modelConfigOptionId = await resolveModelConfigOptionId();
        const toolId = catalogs.resolveCommandToolId
            ? resolveSettingsSelectedSystemToolId({
                commandToolIds: catalogs.commandToolIds ?? [],
                resolveCommandToolId: catalogs.resolveCommandToolId,
                accountSettings: context.accountSettings,
                pluginSettings: context.pluginSettings,
            })
            : catalogs.command.toolId;
        if (catalogs.resolveCommandToolId && !toolId) throw new Error('Agent catalog preflight tool is unavailable');
        return await context.withDeclaredJsonRpcClient(
            toolId ? { toolId, args: catalogs.command.args } : { executable: catalogs.command.executable!, args: catalogs.command.args },
            async (client, signal) => await inspect({
                client, signal, cwd: context.cwd,
                configOptionOverrides: context.configOptionOverrides,
                resolveSessionModeIds: catalogs.resolveSessionModeIds,
                sessionModesWhenOmitted: catalogs.sessionModesWhenOmitted,
                readOnlyPermissionModeConfigOptionId,
                ...(modelConfigOptionId === undefined ? {} : { modelConfigOptionId }),
                ...declaredAcpAuthentication(catalogs, await context.acquireNativeInput()),
            }),
        );
    };
    const acpDeclaration = contribution.catalogs && 'kind' in contribution.catalogs && contribution.catalogs.kind === 'acp'
        ? contribution.catalogs : null;
    /**
     * One probe's lifetime: its deadline, the caller's cancellation and plugin retirement all end it.
     * `keepAtDeadline` records what the probe has observed so far; only the deadline returns it, since
     * a cancelled or retired probe has no caller left to use it.
     */
    const withProbeLifetime = async <T>(
        probeParams: PreflightSessionControlsProbeParams,
        run: (scopedParams: PreflightSessionControlsProbeParams, keepAtDeadline: (observed: T) => void) => Promise<T>,
    ): Promise<T> => {
        const cleanupScope = probeParams.cleanupScope ?? createPreflightCatalogCleanupScope();
        const deadline = new AbortController();
        const timer = probeParams.deadlineSignal ? undefined
            : setTimeout(() => deadline.abort(new AgentPreflightDeadlineError()), probeParams.timeoutMs);
        const deadlineSignal = probeParams.deadlineSignal ?? deadline.signal;
        const signal = createPreflightProbeSignal(
            probeParams.signal ? AbortSignal.any([probeParams.signal, deadlineSignal]) : deadlineSignal,
            params.retirementSignal,
        );
        let rejectAbort: (() => void) | undefined;
        const aborted = new Promise<never>((_resolve, reject) => {
            rejectAbort = () => reject(signal.reason ?? new Error('Agent preflight aborted'));
            signal.addEventListener('abort', rejectAbort, { once: true });
        });
        let kept: { observed: T } | undefined;
        try {
            signal.throwIfAborted();
            const result = await Promise.race([run({ ...probeParams, signal, cleanupScope }, (observed) => { kept = { observed }; }), aborted]);
            if (!params.isCurrent() || signal.aborted) throw new Error('Agent preflight belongs to a retired or cancelled generation');
            return result;
        } catch (error) {
            if (kept && params.isCurrent() && isAgentPreflightDeadlineAbort(signal)) return kept.observed;
            throw error;
        } finally {
            if (rejectAbort) signal.removeEventListener('abort', rejectAbort);
            clearTimeout(timer);
            // A containing operation may make another admitted probe attempt.
            // Its owner closes a borrowed scope after the whole operation.
            if (!probeParams.cleanupScope) await cleanupScope.dispose();
        }
    };
    const invoke = <T>(
        callback: ((context: Awaited<ReturnType<typeof createContext>>) => Promise<T> | T) | undefined,
        probeParams: PreflightSessionControlsProbeParams,
    ): Promise<T | null> => callback
        ? withProbeLifetime(probeParams, async (scopedParams) => callback(await createContext(scopedParams)))
        : Promise.resolve(null);
    return Object.freeze({
        ...(params.resolvePluginSettings ? { resolveProbePluginSettings: params.resolvePluginSettings } : {}),
        ...projectAgentRuntimeInputCapacityCatalogEntry({ preflightSessionControls: contribution, isCurrent: params.isCurrent }),
        ...(contribution.resolveNativePluginSkillRoots ? { resolveNativePluginSkillRoots: async (
            input: Parameters<NonNullable<AgentPreflightSessionControlsContributionV1['resolveNativePluginSkillRoots']>>[0],
        ) => {
            if (!params.isCurrent()) throw new Error('Agent native skill discovery belongs to a retired generation');
            input.signal?.throwIfAborted();
            const roots = await contribution.resolveNativePluginSkillRoots!(input);
            input.signal?.throwIfAborted();
            if (!params.isCurrent()) throw new Error('Agent native skill discovery belongs to a retired generation');
            return roots;
        } } : {}),
        ...(contribution.resolveNativeCatalogSettingSources ? { resolveNativeCatalogSettingSources: async (
            input: Parameters<NonNullable<AgentPreflightSessionControlsContributionV1['resolveNativeCatalogSettingSources']>>[0],
        ) => {
            if (!params.isCurrent()) throw new Error('Agent native catalog discovery belongs to a retired generation');
            const sources = await contribution.resolveNativeCatalogSettingSources!(input);
            if (!params.isCurrent()) throw new Error('Agent native catalog discovery belongs to a retired generation');
            return sources;
        } } : {}),
        ...(contribution.resolveNativeSkillDirectories ? { resolveNativeSkillDirectories: async (
            input: Parameters<NonNullable<AgentPreflightSessionControlsContributionV1['resolveNativeSkillDirectories']>>[0],
        ) => {
            if (!params.isCurrent()) throw new Error('Agent native skill discovery belongs to a retired generation');
            const directories = await contribution.resolveNativeSkillDirectories!(input);
            if (!params.isCurrent()) throw new Error('Agent native skill discovery belongs to a retired generation');
            return directories;
        } } : {}),
        ...(contribution.prepareLaunchEnvironment ? { preparePreflightLaunchEnvironment: async (
            input: Parameters<NonNullable<AgentPreflightSessionControlsContributionV1['prepareLaunchEnvironment']>>[0],
        ) => {
            if (!params.isCurrent() || input.signal.aborted) throw new Error('Agent preflight belongs to a retired or cancelled generation');
            const prepared = await contribution.prepareLaunchEnvironment!(input);
            if (!params.isCurrent() || input.signal.aborted) {
                await prepared.dispose();
                throw new Error('Agent preflight belongs to a retired or cancelled generation');
            }
            return prepared;
        } } : {}),
        ...(requiresAccountSettings ? { needsAccountSettingsForProbes: true } : {}),
        ...(contribution.resolveProbeVariant
            ? {
                resolveSessionControlsProbeVariant: (variantParams: SessionControlsProbeVariantInput) => (
                    resolveBaseVariant(variantParams)
                ),
            }
            : {}),
        ...(contribution.resolveProbeVariant || contribution.models?.resolveCommandToolId
            ? {
                resolveModelsProbeVariant: (variantParams: ModelsProbeVariantInput) => (
                    resolveModelsVariant(variantParams)
                ),
            }
            : {}),
        getPreflightSessionControlsProbeAdapter: async () => Object.freeze({
            ...(contribution.observesConfiguredDefaultModel ? { observesConfiguredDefaultModel: true as const } : {}),
            ...(acpDeclaration || (contribution.jsonRpcCommands?.length ?? 0) > 0 ? { withNativeInspection } : {}),
            // JSON-RPC preflight is the existing retryable probe form; static
            // command parsing uses the incumbent one-shot/cooldown behavior.
            ...((contribution.jsonRpcCommands?.length ?? 0) > 0
                ? { failureCacheStrategy: 'retry' as const }
                : {}),
            ...(contribution.catalogs || contribution.probeCatalogs ? {
                probeCatalogsRaw: async (probeParams: PreflightSessionControlsProbeParams) => await withProbeLifetime(probeParams, async (scopedParams) => {
                    const context = await createContext(scopedParams);
                    if (contribution.probeCatalogs) return await contribution.probeCatalogs(context);
                    const catalogs = contribution.catalogs!;
                    if ('kind' in catalogs && catalogs.kind === 'acp') {
                        return await withDeclaredAcpPreflight(context, catalogs, probeAcpCatalogs);
                    }
                    const toolId = catalogs.resolveCommandToolId
                        ? resolveSettingsSelectedSystemToolId({
                            commandToolIds: catalogs.commandToolIds ?? [],
                            resolveCommandToolId: catalogs.resolveCommandToolId,
                            accountSettings: context.accountSettings,
                            pluginSettings: context.pluginSettings,
                        })
                        : catalogs.command.toolId;
                    if (catalogs.resolveCommandToolId && !toolId) throw new Error('Agent catalog preflight tool is unavailable');
                    if (!toolId) throw new Error('Agent catalog preflight tool is unavailable');
                    const result = await context.runDeclaredSystemToolCommand({ toolId, args: catalogs.command.args });
                    if (!result.ok) throw new Error('Agent catalog preflight command failed');
                    if (!('parseOutput' in catalogs)) throw new Error('Agent catalog preflight parser is unavailable');
                    return await catalogs.parseOutput(result);
                }),
            } : {}),
            ...(acpDeclaration ? {
                probeModelsRaw: async (probeParams: PreflightSessionControlsProbeParams) => await withProbeLifetime(probeParams, async (scopedParams, keepAtDeadline) => {
                    const context = await createContext(scopedParams);
                    const modelConfigOptionId = await resolveModelConfigOptionId();
                    const { normalizeAcpModelsSnapshot } = await import('@/capabilities/probes/agentModelsProbe');
                    const modelsResult = (controls: Awaited<ReturnType<typeof probeAcpSessionControls>>) => {
                        const availableModels = normalizeAcpModelsSnapshot(controls.models, controls.configOptions, modelConfigOptionId)
                            ?? (Array.isArray(controls.models) && controls.models.length === 0 ? [] : null);
                        return controls.refreshError ? { availableModels: availableModels ?? [], refreshError: true, source: availableModels === null ? 'unavailable' : 'dynamic',
                            ...(controls.observedAt === undefined ? {} : { observedAt: controls.observedAt }),
                            ...(controls.refreshErrorMessage === undefined ? {} : { refreshErrorMessage: controls.refreshErrorMessage }),
                            ...(controls.failureCause ? { failureCause: controls.failureCause } : {}) } : availableModels;
                    };
                    // Only the models read selects each model; modes and configuration need the initial snapshot.
                    // The listed models, with every option learned before the deadline, outlive that phase.
                    return modelsResult(await withDeclaredAcpPreflight(context, acpDeclaration, async (inspectParams) => await probeAcpSessionControls({
                        ...inspectParams,
                        ...(acpDeclaration.modelScopedOptionsDiscovery ? { modelScopedOptionsDiscovery: acpDeclaration.modelScopedOptionsDiscovery,
                            observePartialSessionControls: (controls) => keepAtDeadline(modelsResult(controls)) } : {}),
                    })));
                }),
                probeModesRaw: async (probeParams: PreflightSessionControlsProbeParams) => await invoke(async (context) => {
                    const { normalizeAcpModesSnapshot } = await import('@/capabilities/probes/agentModesProbe');
                    const controls = await withDeclaredAcpPreflight(context, acpDeclaration, probeAcpSessionControls);
                    return normalizeAcpModesSnapshot(controls.modes, controls.configOptions)
                        ?? (Array.isArray(controls.modes) && controls.modes.length === 0 ? [] : null);
                }, probeParams),
                probeConfigOptionsRaw: async (probeParams: PreflightSessionControlsProbeParams) => await invoke(async (context) => {
                    const controls = await withDeclaredAcpPreflight(context, acpDeclaration, probeAcpSessionControls);
                    return controls.configOptions === null ? null : { configOptions: controls.configOptions,
                        ...(controls.refreshError ? { refreshError: true } : {}),
                        ...(controls.refreshErrorMessage === undefined ? {} : { refreshErrorMessage: controls.refreshErrorMessage }),
                        ...(controls.failureCause ? { failureCause: controls.failureCause } : {}),
                        ...(controls.modelConfigOptionId === undefined ? {} : { modelConfigOptionId: controls.modelConfigOptionId }) };
                }, probeParams),
            } : {}),
            ...(contribution.models
                ? {
                    probeModelsRaw: async (probeParams: PreflightSessionControlsProbeParams) => await withProbeLifetime(probeParams, async (probeParams) => {
                        const deadlineMs = Date.now() + Math.max(1, probeParams.timeoutMs);
                        const withRemainingTimeout = (): PreflightSessionControlsProbeParams | null => {
                            const timeoutMs = deadlineMs - Date.now();
                            return timeoutMs > 0 ? { ...probeParams, timeoutMs } : null;
                        };
                        const toolId = resolveModelsCommandToolId({
                            runtimeDescriptorV1: probeParams.runtimeDescriptorV1,
                            runtimeKindOverride: probeParams.runtimeKindOverride,
                            accountSettings: probeParams.accountSettings,
                            pluginSettings: probeParams.pluginSettings,
                            env: probeParams.env,
                        });
                        if (!toolId) return null;
                        const primaryParams = withRemainingTimeout();
                        if (!primaryParams) return null;
                        const primary = await (await createContext(primaryParams)).runDeclaredSystemToolCommand({
                            toolId,
                            args: contribution.models!.command.args,
                        });
                        if (primary.ok) {
                            const parsed = contribution.models!.parseOutput
                                ? await contribution.models!.parseOutput(primary)
                                : primary.stdout;
                            if (parsed !== null) return parsed;
                        }
                        const fallback = contribution.models!.fallback;
                        if (!fallback) return null;
                        const fallbackParams = withRemainingTimeout();
                        if (!fallbackParams) return null;
                        const fallbackResult = await (await createContext(fallbackParams)).runDeclaredSystemToolCommand({
                            toolId,
                            args: fallback.command.args,
                        });
                        if (!fallbackResult.ok) return null;
                        return fallback.parseOutput
                            ? await fallback.parseOutput(fallbackResult)
                            : fallbackResult.stdout;
                    }).catch(unavailablePreflightResult),
                }
                : {}),
            ...(contribution.probeModels
                ? { probeModelsRaw: async (probeParams: PreflightSessionControlsProbeParams) =>
                    await invoke(contribution.probeModels, probeParams) }
                : {}),
            ...(contribution.probeModes
                ? { probeModesRaw: async (probeParams: PreflightSessionControlsProbeParams) =>
                    await invoke(contribution.probeModes, probeParams) }
                : {}),
            ...(contribution.probeConfigOptions
                ? { probeConfigOptionsRaw: async (probeParams: PreflightSessionControlsProbeParams) =>
                    await invoke(contribution.probeConfigOptions, probeParams) }
                : {}),
            ...(contribution.probePassiveRealtimeSetup
                ? { probePassiveRealtimeSetupRaw: async (probeParams: PreflightSessionControlsProbeParams) =>
                    await invoke(contribution.probePassiveRealtimeSetup, probeParams) }
                : {}),
        }),
    });
}

function isRecord(value: unknown): value is Record<string, unknown> {
    return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function readString(value: unknown): string | null {
    return typeof value === 'string' && value.trim().length > 0 ? value.trim() : null;
}

type ResolvedAgentCliSessionCommandDeclaration = Readonly<{
    sessionRuntimeId: string;
    deprecatedAliasAgentId?: string;
    accountSettingsAgentId: string;
    implicitResumeDelegation?: Readonly<{ resumeFlags: readonly string[] }>;
    directoryFlags?: readonly string[];
    forwardModelFlag?: boolean;
    forwardResumeFlag?: boolean;
    yoloAgentArgs?: readonly string[];
    versionFlags?: readonly string[];
    infoCommandPrefixes?: readonly (readonly string[])[];
    buildSessionOptions?: AgentCliSessionCommandDeclarationV1['buildSessionOptions'];
}>;

function resolveAgentCliSessionCommandDeclaration(
    declaration: AgentCliSessionCommandDeclarationV1 | undefined,
    agentId: CatalogAgentId,
): ResolvedAgentCliSessionCommandDeclaration {
    return Object.freeze({
        sessionRuntimeId: declaration?.sessionRuntimeId ?? agentId,
        ...(declaration?.deprecatedAliasAgentId
            ? { deprecatedAliasAgentId: declaration.deprecatedAliasAgentId }
            : {}),
        accountSettingsAgentId: declaration?.accountSettingsAgentId ?? agentId,
        ...(declaration?.implicitResumeDelegation
            ? { implicitResumeDelegation: declaration.implicitResumeDelegation }
            : {}),
        ...(declaration?.directoryFlags ? { directoryFlags: declaration.directoryFlags } : {}),
        ...(declaration?.forwardModelFlag !== undefined
            ? { forwardModelFlag: declaration.forwardModelFlag }
            : {}),
        ...(declaration?.forwardResumeFlag !== undefined
            ? { forwardResumeFlag: declaration.forwardResumeFlag }
            : {}),
        ...(declaration?.yoloAgentArgs ? { yoloAgentArgs: declaration.yoloAgentArgs } : {}),
        ...(declaration?.versionFlags ? { versionFlags: declaration.versionFlags } : {}),
        ...(declaration?.infoCommandPrefixes
            ? { infoCommandPrefixes: declaration.infoCommandPrefixes }
            : {}),
        ...(declaration?.buildSessionOptions
            ? { buildSessionOptions: declaration.buildSessionOptions }
            : {}),
    });
}

export function normalizeAgentCliSessionCommandOptions(
    value: AgentCliSessionCommandBuildOptionsResultV1,
): AgentCliSessionCommandOptionsV1 {
    if (!isRecord(value)) {
        throw new Error('Agent CLI session command returned an invalid result.');
    }
    if (value.ok === false) {
        const errorMessage = readString(value.errorMessage) ?? 'Agent CLI session command rejected the request.';
        throw new Error(errorMessage);
    }
    if (value.ok !== true || !isRecord(value.options)) {
        throw new Error('Agent CLI session command returned an invalid result.');
    }
    const options: Record<string, JsonValue> = {};
    for (const [key, option] of Object.entries(value.options)) {
        if (option === undefined) continue;
        if (!StrictJsonValueSchema.safeParse(option).success) {
            throw new Error(`Agent CLI session command returned a non-JSON Session option '${key}'.`);
        }
        options[key] = option;
    }
    return options;
}

/**
 * Projects a focused Agent command declaration through the one host-owned
 * parser and dispatcher. Omission intentionally creates the generic command
 * handler, not a second fallback path.
 */
export function projectAgentCliSessionCommandCatalogEntry(params: Readonly<{
    agentId: CatalogAgentId;
    cliSessionCommand?: AgentCliSessionCommandDeclarationV1;
    isCurrent?: () => boolean;
    /** Exact Agent Settings projection supplied by the runtime owner. */
    resolvePluginSettings?: () => Promise<AgentCliSessionCommandPluginSettingsV1 | null>;
}>): Pick<ResolvedCatalogEntry, 'getCliCommandHandler' | 'resolveSessionRuntimePreferences'> {
    const cliSessionCommand = resolveAgentCliSessionCommandDeclaration(
        params.cliSessionCommand,
        params.agentId,
    );
    const isCurrent = params.isCurrent ?? (() => true);
    const resolveSessionRuntimePreferences: NonNullable<ResolvedCatalogEntry['resolveSessionRuntimePreferences']> | null = cliSessionCommand.buildSessionOptions
        ? async (input: SessionRuntimePreferencesInput) => {
            if (!isCurrent()) return {};
            if (!params.resolvePluginSettings) {
                const result = normalizeAgentCliSessionCommandOptions(
                    await cliSessionCommand.buildSessionOptions!({
                        ...input,
                        pluginSettings: Object.freeze({}),
                    }),
                );
                return isCurrent() ? result : {};
            }
            const result = normalizeAgentCliSessionCommandOptions(
                await cliSessionCommand.buildSessionOptions!({
                    ...input,
                    pluginSettings: await params.resolvePluginSettings() ?? Object.freeze({}),
                }),
            );
            return isCurrent() ? result : {};
        }
        : null;
    return Object.freeze({
        getCliCommandHandler: createCliSessionCommandHandler(
            cliSessionCommand,
            {
                cliSubcommand: params.agentId,
                runtimeAuthorityAgentId: params.agentId,
            },
            resolveSessionRuntimePreferences,
            {},
            isCurrent,
        ),
        ...(resolveSessionRuntimePreferences ? { resolveSessionRuntimePreferences } : {}),
    });
}

export function createCliSessionCommandHandler(
    cliSessionCommand: ResolvedAgentCliSessionCommandDeclaration,
    identity: Readonly<{
        cliSubcommand: string;
        runtimeAuthorityAgentId: string;
    }>,
    resolveSessionRuntimePreferences: NonNullable<ResolvedCatalogEntry['resolveSessionRuntimePreferences']> | null,
    deps: CliSessionCommandHandlerDeps = {},
    isCurrent: () => boolean = () => true,
) {
    return async () => {
        if (!isCurrent()) return async () => undefined;
        const runBackendSessionCliCommand = deps.runBackendSessionCliCommand
            ?? (await import('@/cli/runBackendSessionCliCommand')).runBackendSessionCliCommand;
        if (!isCurrent()) return async () => undefined;
        return async (context: Parameters<CatalogCliCommandHandler>[0]) => {
            if (!isCurrent()) return;
            if (cliSessionCommand.implicitResumeDelegation) {
                const resolveSessionCommandResumeDelegation = deps.resolveSessionCommandResumeDelegation
                    ?? (await import('@/cli/sessionCommandResumeDelegation')).resolveSessionCommandResumeDelegation;
                const decision = await resolveSessionCommandResumeDelegation({
                    args: context.args,
                    explicitProviderSubcommand:
                        context.args[0] === identity.cliSubcommand,
                    resumeFlags: cliSessionCommand.implicitResumeDelegation.resumeFlags,
                });
                if (!isCurrent()) return;
                if (decision.kind === 'delegate') {
                    const handleResumeCommand = deps.handleResumeCommand
                        ?? (await import('@/cli/commands/resume')).handleResumeCommand;
                    await handleResumeCommand([decision.sessionId], {
                        terminalRuntime: context.terminalRuntime,
                        rawArgv: context.rawArgv,
                    });
                    if (!isCurrent()) return;
                    return;
                }
            }

            if (!isCurrent()) return;
            await runBackendSessionCliCommand({
                context,
                resolveSessionRuntimePreferences,
                backendIdForSessionRuntime: cliSessionCommand.sessionRuntimeId,
                runtimeAuthorityAgentId: identity.runtimeAuthorityAgentId,
                isExplicitCliSubcommand: context.args[0] === identity.cliSubcommand,
                ...(cliSessionCommand.deprecatedAliasAgentId
                    ? {
                        agentIdForDeprecatedAliases: cliSessionCommand.deprecatedAliasAgentId as Parameters<typeof runBackendSessionCliCommand>[0]['agentIdForDeprecatedAliases'],
                    }
                    : {}),
                ...(cliSessionCommand.accountSettingsAgentId
                    ? {
                        agentIdForAccountSettings: cliSessionCommand.accountSettingsAgentId as Parameters<typeof runBackendSessionCliCommand>[0]['agentIdForAccountSettings'],
                    }
                    : {}),
                ...(cliSessionCommand.directoryFlags ? { directoryFlags: cliSessionCommand.directoryFlags } : {}),
                ...(cliSessionCommand.forwardModelFlag !== undefined
                    ? { forwardModelFlag: cliSessionCommand.forwardModelFlag }
                    : {}),
                ...(cliSessionCommand.forwardResumeFlag !== undefined
                    ? { forwardResumeFlag: cliSessionCommand.forwardResumeFlag }
                    : {}),
                ...(cliSessionCommand.yoloAgentArgs ? { yoloProviderArgs: cliSessionCommand.yoloAgentArgs } : {}),
                ...(cliSessionCommand.versionFlags ? { versionFlags: cliSessionCommand.versionFlags } : {}),
                ...(cliSessionCommand.infoCommandPrefixes
                    ? { providerInfoCommandPrefixes: cliSessionCommand.infoCommandPrefixes }
                    : {}),
            });
            if (!isCurrent()) return;
        };
    };
}

function createProviderScopedStableExecService(params: Readonly<{
    agentIsolation?: import('@/daemon/agentIsolation/agentIsolationLaunchPolicy').HostAgentIsolationLaunchContext;
    cwd: string;
    environment: Readonly<Record<string, string>>;
    additionalAllowedEnvironmentKeys?: readonly string[];
    systemTools: readonly PluginSystemToolContributionV1[];
    agentId?: CatalogAgentId;
    runtimeSpec?: AgentCliRuntimeDescriptor | null;
    agentCliSystemTool?: AgentCliSystemToolBinding | null;
    signal?: AbortSignal;
    isOccurrenceCurrent?: () => boolean;
    managedExecutableRefs?: readonly Extract<ManagedExecutableRef, { kind: 'managedDependency' }>[];
    resolveReadyManagedExecutable?(ref: Extract<ManagedExecutableRef, { kind: 'managedDependency' }>): Promise<ResolvedPluginExecutable>;
}>): ExecService {
    const workspaceRoot = resolve(params.cwd);
    const systemTools = createProviderScopedSystemToolResolver(params);
    return createStablePluginExecService({
        ...(params.agentIsolation ? { agentIsolation: params.agentIsolation } : {}),
        defaultCwd: params.cwd,
        environment: Object.freeze({}),
        signal: params.signal ?? new AbortController().signal,
        isOccurrenceCurrent: params.isOccurrenceCurrent ?? (() => true),
        async resolveExecutable(executable) {
            if (executable.kind === 'managedDependency') {
                if (!params.resolveReadyManagedExecutable || !params.managedExecutableRefs?.some((ref) => isDeepStrictEqual(ref, executable))) {
                    throw new Error('Agent preflight managed dependency is not declared');
                }
                return await params.resolveReadyManagedExecutable(executable);
            }
            if (executable.kind !== 'systemTool' || typeof executable.id !== 'string' || !params.systemTools.some((tool) => tool.id === executable.id)) {
                throw new Error('Provider preflight executables must resolve through a declared system tool');
            }
            const resolved = await systemTools.resolve({
                toolId: executable.id, purpose: 'Run declared Agent preflight service',
                cwd: params.cwd, signal: params.signal,
            });
            return {
                command: resolved.launch.executablePath,
                args: resolved.launch.args,
                env: resolved.launch.env,
                ...(resolved.allowedArguments ? { allowedArguments: resolved.allowedArguments } : {}),
            };
        },
        async resolvePath(path: PluginPath) {
            if (path.root !== 'workspace') {
                throw new Error('Provider preflight working directories must use the scoped workspace root');
            }
            const resolvedPath = resolve(workspaceRoot, path.relativePath);
            const relativePath = resolvedPath.slice(workspaceRoot.length);
            if (
                resolvedPath !== workspaceRoot
                && !relativePath.startsWith('/')
                && !relativePath.startsWith('\\')
            ) {
                throw new Error('Provider preflight working directory escaped the scoped workspace root');
            }
            return resolvedPath;
        },
        systemTools,
    });
}

function createProviderScopedSystemToolResolver(params: Readonly<{
    environment: Readonly<Record<string, string>>;
    systemTools: readonly PluginSystemToolContributionV1[];
    agentId?: CatalogAgentId;
    runtimeSpec?: AgentCliRuntimeDescriptor | null;
    agentCliSystemTool?: AgentCliSystemToolBinding | null;
}>) {
    const definitions = projectPluginSystemToolContributions(params.systemTools);
    const unboundSystemTools = createPluginExecSystemToolResolver({
        definitions,
        baseEnv: params.environment,
        // Stable invocation services consume the launch immediately, so no
        // legacy grant identity crosses this projection boundary.
        registerGrant() {},
    });
    const boundDefinition = params.agentCliSystemTool
        ? definitions.find((definition) => definition.toolId === params.agentCliSystemTool?.toolId)
        : undefined;
    return params.agentId
        && params.runtimeSpec
        && params.agentCliSystemTool
        && boundDefinition
        ? createAgentCliSystemToolService({
            agentId: params.agentId,
            runtimeSpec: params.runtimeSpec,
            binding: params.agentCliSystemTool,
            definition: boundDefinition,
            processEnv: { ...params.environment },
            delegate: unboundSystemTools,
        })
        : unboundSystemTools;
}

export { projectAgentAccountSettingsCatalogEntry } from './agentAccountSettingsCatalogEntry';
