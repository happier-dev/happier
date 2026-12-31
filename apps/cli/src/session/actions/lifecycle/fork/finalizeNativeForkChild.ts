import { isAuthenticationError } from '@/api/client/httpStatusError';
import type { ForkResultV1 } from '@happier-dev/agents';
import {
    SPAWN_SESSION_ERROR_CODES,
    type SpawnSessionOptions,
} from '@/session/shared/spawnSessionContract';
import { createConnectedServiceForkLaunchContext } from '@/session/fork/connectedServiceForkLaunchContext';
import { isAmbiguousSpawnSessionFailure } from '@/session/shared/spawnNonce';
import { readNonBlankOpaqueIdentifier } from '@happier-dev/protocol/strings/opaqueIdentifier';
import { readRuntimeDescriptorV1FromMetadata } from '@happier-dev/protocol/sessions/metadata/runtime-descriptor-compat';
import { applyAgentAuthoredSessionStateUpdatesToMetadata } from '@/agent/runtime/state/agentAuthoredSessionStateUpdates';
import type { SelectedForkDraft } from '@/session/fork/resolveForkCutoffSeqInclusive';
import { readForkSessionBirthSettings, type ForkBirthReadContext } from '@/session/creation/readForkSessionBirthSettings';
import { prepareForkSessionBirth } from './prepareForkSessionBirth';

import type { ExactTrackedRunnerStopWitness } from '@/daemon/sessions/stopSession';
import { isTerminalHostPhysicallyRetiredStopResult } from '@/daemon/sessions/stopSessionContract';
import { updateSessionMetadataWithRetry } from '@/session/metadata/updateSessionMetadataWithRetry';

import {
    archiveSessionBestEffort,
    cleanupForkChildBestEffort,
    fetchForkChildSessionOrThrow,
} from './forkChildSessionRecovery';
import type {
    ForkBackendResolution,
    ForkInheritedOverrides,
    ForkLifecycleCredentials,
    ForkLifecycleMetadata,
    ForkSpawnSession,
    ForkStopSession,
    ForkStrategyAttemptResult,
} from './forkLifecycleTypes';
import { resolveEstablishedForkLineageCutoff } from './resolveEstablishedForkLineageCutoff';
import { isForkRequestCancellation } from './forkCancellation';

export async function persistNativeForkChildLineage(params: Readonly<{
    credentials: ForkLifecycleCredentials;
    sessionId: string;
    parentSessionId: string;
    cutoffSeqInclusive: number;
    strategy: 'provider_native' | 'acp_fork_latest';
    requestId?: string | null;
    metadataOverlay: ForkLifecycleMetadata;
    draftPrompt?: SelectedForkDraft;
    agentHint: { agentId: string; backendMode?: string; agentSessionId?: string };
    signal?: AbortSignal;
}>): Promise<void> {
    const requestId = params.requestId?.trim() || null;
    const rawSession = await fetchForkChildSessionOrThrow({
        token: params.credentials.token,
        sessionId: params.sessionId,
    });
    await updateSessionMetadataWithRetry({
        token: params.credentials.token,
        credentials: params.credentials,
        ...(params.signal ? { currentness: { signal: params.signal } } : {}),
        sessionId: params.sessionId,
        rawSession,
        updater: (metadata) => {
            const previousFork = typeof metadata.forkV1 === 'object' && metadata.forkV1 !== null
                && 'parentSessionId' in metadata.forkV1 && metadata.forkV1.parentSessionId === params.parentSessionId
                ? metadata.forkV1 : null;
            const createdAtMs = Date.now();
            return {
                ...metadata,
                ...params.metadataOverlay,
                // A rejoined child may already have consumed its draft.
                ...(!previousFork && params.draftPrompt
                    ? { forkInitialPromptV1: { v: 1, createdAtMs, ...params.draftPrompt } } : {}),
                forkV1: {
                    ...previousFork,
                    v: 1,
                    parentSessionId: params.parentSessionId,
                    parentCutoffSeqInclusive: resolveEstablishedForkLineageCutoff({
                        metadata,
                        parentSessionId: params.parentSessionId,
                        requestId,
                        fallbackCutoffSeqInclusive: params.cutoffSeqInclusive,
                    }),
                    // A rejoined child keeps the time it was forked: what was said since is its own.
                    createdAtMs: previousFork && 'createdAtMs' in previousFork && typeof previousFork.createdAtMs === 'number'
                        ? previousFork.createdAtMs : createdAtMs,
                    strategy: params.strategy,
                    ...(requestId ? { requestId } : {}),
                    agentHint: params.agentHint,
                },
            };
        },
    });
}

export async function recoverFailedNativeForkChild(params: Readonly<{
    credentials: ForkLifecycleCredentials;
    sessionId: string;
    fallbackStopSession: ForkStopSession;
    expectedTrackedRunner?: ExactTrackedRunnerStopWitness;
    error: unknown;
}>): Promise<void> {
    const stop = await cleanupForkChildBestEffort({
        credentials: params.credentials,
        fallbackStopSession: params.fallbackStopSession,
        sessionId: params.sessionId,
        ...(params.expectedTrackedRunner ? { expectedTrackedRunner: params.expectedTrackedRunner } : {}),
    });
    if (isAuthenticationError(params.error)) throw params.error;
    if (!stop || (stop.status !== 'not_found' && !isTerminalHostPhysicallyRetiredStopResult(stop))) return;
    try {
        await archiveSessionBestEffort(params.credentials.token, params.sessionId);
    } catch {
        // Recovery must preserve the initiating failure.
    }
}

export async function spawnForkResultChild(params: Readonly<{
    forked: ForkResultV1;
    strategy: 'provider_native' | 'acp_fork_latest';
    credentials: ForkLifecycleCredentials;
    birthContext?: ForkBirthReadContext;
    parentSessionId: string;
    parentMetadata: ForkLifecycleMetadata;
    directory: string;
    effectiveCutoffSeqInclusive: number;
    draftPrompt?: SelectedForkDraft;
    signal?: AbortSignal;
    requestId?: string | null;
    spawnNonce: string;
    forkBackendResolution: ForkBackendResolution;
    inheritedForkOverrides: ForkInheritedOverrides;
    spawnSession: ForkSpawnSession;
    stopSession: ForkStopSession;
}>): Promise<ForkStrategyAttemptResult> {
    const label = params.strategy === 'acp_fork_latest' ? 'ACP' : 'Provider-native';
    const providerSessionId = readNonBlankOpaqueIdentifier(params.forked.providerSessionId);
    if (!providerSessionId) {
        return {
            ok: false,
            errorCode: SPAWN_SESSION_ERROR_CODES.UNEXPECTED,
            errorMessage: `${label} fork returned an empty providerSessionId`,
        };
    }
    const launchMetadata = applyAgentAuthoredSessionStateUpdatesToMetadata(
        {},
        params.forked.launch.sessionStateUpdates ?? [],
        'fork.launch.sessionStateUpdates',
    );
    const runtimeDescriptorV1 = readRuntimeDescriptorV1FromMetadata(launchMetadata) ?? undefined;
    const backendMode = typeof runtimeDescriptorV1?.agent.backendMode === 'string'
        ? runtimeDescriptorV1.agent.backendMode.trim()
        : '';
    const agentHint = {
        agentId: params.forkBackendResolution.agentHintAgentId,
        ...(backendMode ? { backendMode } : {}),
        agentSessionId: providerSessionId,
    };
    const inheritedForkOverrides = createConnectedServiceForkLaunchContext({
        inherited: params.inheritedForkOverrides,
    }).inherited;
    const launchProfile = params.inheritedForkOverrides.nativeLaunchProfile;
    const directory = params.forked.launch.directory ?? params.directory;

    params.signal?.throwIfAborted();
    const birthSettings = await readForkSessionBirthSettings(params);
    const result = await params.spawnSession({
        directory,
        backendTarget: params.forkBackendResolution.backendTargetV2,
        approvedNewDirectoryCreation: true,
        spawnNonce: params.spawnNonce,
        resume: providerSessionId,
        ...(runtimeDescriptorV1 ? { runtimeDescriptorV1 } : {}),
        ...(params.forked.launch.environmentVariables ? { environmentVariables: { ...params.forked.launch.environmentVariables } } : {}),
        ...inheritedForkOverrides.spawn,
        ...launchProfile,
        ...(launchProfile ? { spawnActionContext: { surface: 'rpc' as const } } : {}),
        ...prepareForkSessionBirth(params, { directory, profile: launchProfile, permissionMode: params.inheritedForkOverrides.spawn.permissionMode }),
        ...birthSettings,
    } satisfies SpawnSessionOptions);

    if (isAmbiguousSpawnSessionFailure(result)) {
        return {
            ok: false,
            errorCode: result.errorCode,
            errorMessage: result.errorMessage,
        };
    }

    if (result.type !== 'success' || !result.sessionId) {
        return {
            ok: false,
            errorCode: (result as { errorCode?: string })?.errorCode ?? SPAWN_SESSION_ERROR_CODES.UNEXPECTED,
            errorMessage: (result as { errorMessage?: string })?.errorMessage ?? `Failed to spawn ${label} fork session`,
            ...(result.type === 'error' && result.errorDetail ? { errorDetail: result.errorDetail } : {}),
        };
    }

    const childSessionId = result.sessionId;
    if (childSessionId === params.parentSessionId) {
        return { ok: false, errorCode: SPAWN_SESSION_ERROR_CODES.UNEXPECTED, errorMessage: 'Fork spawn returned parent session id' };
    }
    try {
        await persistNativeForkChildLineage({
            credentials: params.credentials,
            sessionId: childSessionId,
            parentSessionId: params.parentSessionId,
            cutoffSeqInclusive: params.effectiveCutoffSeqInclusive,
            draftPrompt: params.draftPrompt,
            strategy: params.strategy,
            requestId: params.requestId,
            signal: params.signal,
            metadataOverlay: {
                ...inheritedForkOverrides.metadata,
                ...params.forkBackendResolution.metadataOverlay,
                ...launchMetadata,
            },
            agentHint,
        });
    } catch (error) {
        await recoverFailedNativeForkChild({
            credentials: params.credentials,
            fallbackStopSession: params.stopSession,
            sessionId: childSessionId,
            error,
        });
        if (isForkRequestCancellation(params.signal, error)) throw error;
        return {
            ok: false,
            errorCode: SPAWN_SESSION_ERROR_CODES.UNEXPECTED,
            errorMessage: error instanceof Error ? error.message : 'Failed to load forked child session metadata',
        };
    }
    return { ok: true, childSessionId };
}
