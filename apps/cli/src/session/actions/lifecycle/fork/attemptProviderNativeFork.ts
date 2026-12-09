import { isAuthenticationError } from '@/api/client/httpStatusError';
import {
    SPAWN_SESSION_ERROR_CODES,
    type SpawnSessionOptions,
} from '@/session/shared/spawnSessionContract';
import { dispatchProviderNativeFork } from '@/session/fork/providerNativeForkDispatch';
import { createConnectedServiceForkLaunchContext } from '@/session/fork/connectedServiceForkLaunchContext';
import { isAmbiguousSpawnSessionFailure } from '@/session/shared/spawnNonce';
import { readNonBlankOpaqueIdentifier } from '@happier-dev/protocol/strings/opaqueIdentifier';
import { readRuntimeDescriptorV1FromMetadata } from '@happier-dev/protocol/sessions/metadata/runtime-descriptor-compat';
import { applyAgentAuthoredSessionStateUpdatesToMetadata } from '@/agent/runtime/state/agentAuthoredSessionStateUpdates';
import { prepareForkSessionBirth } from './prepareForkSessionBirth';

import { persistNativeForkChildLineage, recoverFailedNativeForkChild } from './finalizeNativeForkChild';
import type {
    ForkBackendResolution,
    ForkBridgeSurface,
    ForkInheritedOverrides,
    ForkLifecycleCredentials,
    ForkLifecycleMetadata,
    ForkLifecycleRawSession,
    ForkPoint,
    ForkSpawnSession,
    ForkStopSession,
    ForkStrategyAttemptResult,
} from './forkLifecycleTypes';

export async function attemptProviderNativeFork(params: Readonly<{
    requestedStrategy: string;
    credentials: ForkLifecycleCredentials;
    parentSessionId: string;
    parentSession: ForkLifecycleRawSession;
    parentMetadata: ForkLifecycleMetadata;
    directory: string;
    forkPoint: ForkPoint;
    targetSeqInclusive: number;
    effectiveCutoffSeqInclusive: number;
    signal?: AbortSignal;
    requestId?: string | null;
    spawnNonce: string;
    forkBackendResolution: ForkBackendResolution;
    inheritedForkOverrides: ForkInheritedOverrides;
    forkSurface: ForkBridgeSurface;
    spawnSession: ForkSpawnSession;
    stopSession: ForkStopSession;
}>): Promise<ForkStrategyAttemptResult> {
    // `native` is the generic user intent the fork strategy modal sends: try
    // every native path this Session supports, in the existing order. It differs
    // from `auto` only at the tail, where it must not fall through to Replay.
    const shouldAttemptProviderNative =
        params.requestedStrategy === 'auto'
        || params.requestedStrategy === 'native'
        || params.requestedStrategy === 'provider_native';
    if (!shouldAttemptProviderNative) {
        return null;
    }
    // A provider-native fork needs a catalog Agent that owns a fork surface.
    // Account-configured ACP has no catalog Agent id: it declares load-session
    // support only, which is resume, not fork. Automatic strategy therefore
    // falls through to the canonical Replay owner rather than inferring a
    // provider fork from resumability.
    if (!params.forkBackendResolution.catalogAgentId) {
        return null;
    }

    try {
        const nativeFork = await dispatchProviderNativeFork({
            forkSurface: params.forkSurface,
            parentSessionId: params.parentSessionId,
            parentMetadata: params.parentMetadata,
            directory: params.directory,
            forkPoint: params.forkPoint.type === 'seq'
                ? { type: 'seq', upToSeqInclusive: params.targetSeqInclusive }
                : { type: 'latest' },
            ...(params.signal ? { signal: params.signal } : {}),
        });

        if (!nativeFork) return null;
        const nativeForkProviderSessionId = readNonBlankOpaqueIdentifier(nativeFork.providerSessionId);
        if (!nativeForkProviderSessionId) {
            return {
                ok: false,
                errorCode: SPAWN_SESSION_ERROR_CODES.UNEXPECTED,
                errorMessage: 'Provider-native fork returned an empty providerSessionId',
            };
        }
        const launchMetadata = applyAgentAuthoredSessionStateUpdatesToMetadata(
            {},
            nativeFork.launch.sessionStateUpdates ?? [],
            'fork.launch.sessionStateUpdates',
        );
        const runtimeDescriptorV1 = readRuntimeDescriptorV1FromMetadata(launchMetadata) ?? undefined;
        const backendMode = typeof runtimeDescriptorV1?.agent.backendMode === 'string'
            ? runtimeDescriptorV1.agent.backendMode.trim()
            : '';
        const agentHint = {
            agentId: params.forkBackendResolution.agentHintAgentId,
            ...(backendMode ? { backendMode } : {}),
            agentSessionId: nativeForkProviderSessionId,
        };
        const inheritedForkOverrides = createConnectedServiceForkLaunchContext({
            inherited: params.inheritedForkOverrides,
        }).inherited;
        const launchProfile = params.inheritedForkOverrides.nativeLaunchProfile;
        const directory = nativeFork.launch.directory ?? params.directory;

        const result = await params.spawnSession({
            directory,
            backendTarget: params.forkBackendResolution.backendTargetV2,
            approvedNewDirectoryCreation: true,
            spawnNonce: params.spawnNonce,
            resume: nativeForkProviderSessionId,
            ...(runtimeDescriptorV1 ? { runtimeDescriptorV1 } : {}),
            ...(nativeFork.launch.environmentVariables ? { environmentVariables: { ...nativeFork.launch.environmentVariables } } : {}),
            ...inheritedForkOverrides.spawn,
            ...launchProfile,
            ...prepareForkSessionBirth(params, { directory, profile: launchProfile,
                agentTarget: params.forkBackendResolution.agentTarget }),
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
                errorMessage: (result as { errorMessage?: string })?.errorMessage ?? 'Failed to spawn provider-native fork session',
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
                strategy: 'provider_native',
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
            return {
                ok: false,
                errorCode: SPAWN_SESSION_ERROR_CODES.UNEXPECTED,
                errorMessage: error instanceof Error ? error.message : 'Failed to load forked child session metadata',
            };
        }
        return { ok: true, childSessionId };
    } catch (error) {
        if (
            params.signal?.aborted === true
            && error instanceof Error
            && error.name === 'AbortError'
        ) {
            throw error;
        }
        if (isAuthenticationError(error)) throw error;
        return {
            ok: false,
            errorCode: SPAWN_SESSION_ERROR_CODES.UNEXPECTED,
            errorMessage: 'Provider-native fork outcome is unknown. Check the existing child session before retrying.',
        };
    }
}
