import { isDeepStrictEqual } from 'node:util';
import { readAgentStartupFailureCode, readSessionStartupFailurePreview } from '@happier-dev/protocol/sessions/control/runtimeIssueV1';
import type { SessionSpawnLaunchErrorV1 } from '@happier-dev/protocol/sessions/creation/sessionSpawnLaunchErrorV1';

import { readProviderSessionIdSessionState } from '@happier-dev/agents/session/state/bindings/providerSessionId';
import { readRuntimeDescriptorV1FromMetadata } from '@happier-dev/protocol/sessions/metadata/runtime-descriptor-compat';
import { SessionTurnProviderCheckpointV1Schema } from '@happier-dev/protocol/sessions/turns/sessionTurnMutationV1';
import type { AgentSessionOpenRequest } from '@happier-dev/plugin-sdk/agents/runtime';

import { isAuthenticationError } from '@/api/client/httpStatusError';
import type { ExactTrackedRunnerStopWitness } from '@/daemon/sessions/stopSession';
import { resolveProviderCheckpointForFork } from '@/session/fork/resolveProviderCheckpointForFork';
import { createConnectedServiceForkLaunchContext } from '@/session/fork/connectedServiceForkLaunchContext';
import {
    SPAWN_SESSION_ERROR_CODES,
    type NativeForkSource,
    type SpawnSessionOptions,
} from '@/session/shared/spawnSessionContract';
import { fetchSessionTurnsProjection } from '@/session/transport/http/sessionsHttp';

import type { SelectedForkDraft } from '@/session/fork/resolveForkCutoffSeqInclusive';
import { persistNativeForkChildLineage, recoverFailedNativeForkChild } from './finalizeNativeForkChild';
import { isForkRequestCancellation } from './forkCancellation';
import type {
    ForkBackendResolution,
    ForkInheritedOverrides,
    ForkLifecycleCredentials,
    ForkLifecycleMetadata,
    ForkPoint,
    ForkSpawnSession,
    ForkStopSession,
    ForkLifecycleResult,
} from './forkLifecycleTypes';
import type { SessionLifecycleMachineDeps } from '../sessionLifecycleTypes';
import { readForkSessionBirthSettings, type ForkBirthReadContext } from '@/session/creation/readForkSessionBirthSettings';
import { prepareForkSessionBirth } from './prepareForkSessionBirth';
import { projectSessionSpawnFailure } from '@/session/creation/projectSessionSpawnFailure';
import { resolveAgentDisplayTitle } from '@/agent/catalog/agentDisplayTitle';
import { readTeamCredentialLaunchFailureCode } from '@/session/services/sessionTeamCredentialLaunchError';

function areNativeForkTargetsEquivalent(
    attested: Extract<
        AgentSessionOpenRequest,
        { kind: 'fork' }
    >['source']['target'],
    expected: NativeForkSource['target'],
): boolean {
    if (!attested || !expected) return attested === expected;
    if (attested.turnId !== expected.turnId) return false;
    const attestedCheckpoint =
        SessionTurnProviderCheckpointV1Schema.safeParse(attested.providerCheckpoint);
    const expectedCheckpoint =
        SessionTurnProviderCheckpointV1Schema.safeParse(expected.providerCheckpoint);
    return (
        attestedCheckpoint.success
        && expectedCheckpoint.success
        && isDeepStrictEqual(attestedCheckpoint.data, expectedCheckpoint.data)
    );
}

function describeNativeForkRequestMismatch(
    request: AgentSessionOpenRequest,
    childSessionId: string,
    source: NativeForkSource,
): string | null {
    if (request.kind !== 'fork') {
        return 'Child runtime did not open a native fork request';
    }
    if (request.sessionId !== childSessionId) {
        return 'Child runtime opened with a different child session identity';
    }
    if (request.source.sessionId !== source.sessionId) {
        return 'Child runtime opened with a different parent session identity';
    }
    if (request.source.providerSessionId !== source.providerSessionId) {
        return 'Child runtime opened with a different parent provider session identity';
    }
    if (request.source.cwd !== source.cwd) {
        return 'Child runtime opened with a different parent working directory';
    }
    if (!areNativeForkTargetsEquivalent(request.source.target, source.target)) {
        return 'Child runtime opened with a different native fork target';
    }
    return null;
}

export async function attemptNativeForkOpen(params: Readonly<{
    credentials: ForkLifecycleCredentials;
    birthContext?: ForkBirthReadContext;
    parentSessionId: string;
    parentMetadata: ForkLifecycleMetadata;
    directory: string;
    forkPoint: ForkPoint;
    effectiveCutoffSeqInclusive: number;
    draftPrompt?: SelectedForkDraft;
    signal?: AbortSignal;
    requestId?: string | null;
    spawnNonce: string;
    forkBackendResolution: ForkBackendResolution;
    inheritedForkOverrides: ForkInheritedOverrides;
    spawnSession: ForkSpawnSession;
    stopSession: ForkStopSession;
    awaitAgentSessionOpen?: SessionLifecycleMachineDeps['awaitAgentSessionOpen'];
}>): Promise<Exclude<ForkLifecycleResult, { ok: true }> | Readonly<{
    ok: true;
    childSessionId: string;
    cutoffSeqInclusive?: number;
}>> {
    const providerSessionId = readProviderSessionIdSessionState(params.parentMetadata).value;
    if (!providerSessionId) {
        return {
            ok: false,
            errorCode: SPAWN_SESSION_ERROR_CODES.INVALID_REQUEST,
            errorMessage: 'Native fork requires an exact parent provider session identity',
        };
    }

    let target: NativeForkSource['target'];
    let cutoffSeqInclusive = params.effectiveCutoffSeqInclusive;
    if (params.forkPoint.type === 'seq') {
        let projection;
        try {
            projection = await fetchSessionTurnsProjection({
                token: params.credentials.token,
                sessionId: params.parentSessionId,
            });
        } catch (error) {
            if (isAuthenticationError(error)) throw error;
            return {
                ok: false,
                errorCode: SPAWN_SESSION_ERROR_CODES.UNEXPECTED,
                errorMessage: error instanceof Error
                    ? error.message
                    : 'Unable to load canonical parent turns for native fork',
            };
        }
        const resolved = projection
            ? resolveProviderCheckpointForFork({
                targetSeqInclusive: params.effectiveCutoffSeqInclusive,
                ...(params.draftPrompt ? { selectedUserSeq: params.forkPoint.upToSeqInclusive } : {}),
                turns: projection.turns,
            })
            : null;
        if (!resolved) {
            return {
                ok: false,
                errorCode: 'agent_session_fork_unavailable',
                errorMessage: 'Native point fork requires one exact persisted provider checkpoint',
                effectAttempted: false,
            };
        }
        const { cutoffSeqInclusive: resolvedCutoff, ...resolvedTarget } = resolved;
        cutoffSeqInclusive = resolvedCutoff;
        target = Object.freeze(resolvedTarget);
    }

    const launchProfile = params.inheritedForkOverrides.nativeLaunchProfile;
    const birth = prepareForkSessionBirth(params, { directory: params.directory, profile: launchProfile,
        permissionMode: params.inheritedForkOverrides.spawn.permissionMode });
    const workspace = birth?.sessionCreationCorrespondence?.recipe.inPlaceWorkspace;
    if (birth?.managedTargetPlacement && !workspace) {
        // The parent's own Agent folder in its target ends with it, so its child can only replay.
        return { ok: false, errorCode: 'agent_session_fork_unavailable', effectAttempted: false,
            errorMessage: 'A Session in a sandbox forks with Replay' };
    }
    const nativeForkSource: NativeForkSource = Object.freeze({
        sessionId: params.parentSessionId,
        providerSessionId,
        cwd: workspace && workspace.agent !== 'controller' ? workspace.rootPath : params.directory,
        ...(target ? { target } : {}),
    });
    const inheritedForkOverrides = createConnectedServiceForkLaunchContext({
        inherited: params.inheritedForkOverrides,
    }).inherited;
    const runtimeDescriptorV1 =
        readRuntimeDescriptorV1FromMetadata(params.parentMetadata) ?? undefined;
    const birthSettings = await readForkSessionBirthSettings(params);
    const result = await params.spawnSession({
        directory: params.directory,
        backendTarget: params.forkBackendResolution.backendTargetV2,
        approvedNewDirectoryCreation: true,
        spawnNonce: params.spawnNonce,
        nativeForkSource,
        ...(runtimeDescriptorV1 ? { runtimeDescriptorV1 } : {}),
        ...inheritedForkOverrides.spawn,
        ...launchProfile,
        ...birth,
        ...birthSettings,
    } satisfies SpawnSessionOptions);

    if (result.type === 'error') {
        const failure = projectSessionSpawnFailure({ ...result, agentId: params.forkBackendResolution.agentHintAgentId });
        if (failure.code === 'spawn_failed' && failure.launchError
            && (readTeamCredentialLaunchFailureCode(failure.launchError.code)
                ?? readAgentStartupFailureCode(failure.launchError.code))) {
            return { ok: false, errorCode: failure.launchError.code, errorMessage: failure.launchError.message,
                ...(result.errorDetail ? { errorDetail: result.errorDetail } : {}) };
        }
        return {
            ok: false,
            errorCode: result.errorCode,
            errorMessage: result.errorMessage,
            ...(result.errorDetail ? { errorDetail: result.errorDetail } : {}),
        };
    }
    if (result.type !== 'success' || !result.sessionId) {
        return {
            ok: false,
            errorCode: (result as { errorCode?: string }).errorCode ?? SPAWN_SESSION_ERROR_CODES.UNEXPECTED,
            errorMessage: (result as { errorMessage?: string }).errorMessage
                ?? 'Failed to spawn native fork session',
        };
    }
    if (result.sessionId === params.parentSessionId) {
        return {
            ok: false,
            errorCode: SPAWN_SESSION_ERROR_CODES.UNEXPECTED,
            errorMessage: 'Fork spawn returned parent session id',
        };
    }

    const childSessionId = result.sessionId;
    let expectedTrackedRunner: ExactTrackedRunnerStopWitness | undefined;
    let launchError: SessionSpawnLaunchErrorV1 | undefined;
    let refusedBeforeEffect = false;
    try {
        if (!params.awaitAgentSessionOpen) {
            throw new Error('Native fork runtime-open attestation is unavailable');
        }
        const openAttestation = await params.awaitAgentSessionOpen({
            sessionId: childSessionId,
            // The provider/runtime lifecycle, not this generic observer, owns
            // native-fork completion. A generic deadline would abandon the
            // only path that can later persist authoritative lineage.
            timeoutMs: null,
            ...(params.signal ? { signal: params.signal } : {}),
        });
        if (openAttestation.status === 'timeout') {
            return {
                ok: false,
                errorCode: SPAWN_SESSION_ERROR_CODES.UNEXPECTED,
                errorMessage: 'Native fork outcome is unknown. Check the existing child session before retrying.',
            };
        }
        if (openAttestation.status === 'runner_exited' || openAttestation.status === 'construction_failed') {
            if (openAttestation.status === 'construction_failed') {
                expectedTrackedRunner = openAttestation.expectedTrackedRunner;
                refusedBeforeEffect = openAttestation.failure.effectAttempted === false
                    && describeNativeForkRequestMismatch(openAttestation.request, childSessionId, nativeForkSource) === null;
            }
            const failure = openAttestation.status === 'construction_failed' ? openAttestation.failure : openAttestation;
            if (failure.code) {
                const message = readSessionStartupFailurePreview(failure.code,
                    resolveAgentDisplayTitle(params.forkBackendResolution.agentHintAgentId), failure.failureCause)
                    ?? (openAttestation.status === 'construction_failed'
                        ? 'Child native Session construction failed'
                        : 'Child runner exited before native fork open attestation');
                launchError = { kind: 'launch_error', code: failure.code, message,
                    ...(failure.failureCause ? { failureCause: failure.failureCause } : {}),
                    ...(openAttestation.status === 'runner_exited' && openAttestation.childExit
                        ? { childExit: openAttestation.childExit } : {}) };
                throw new Error(message);
            }
            throw new Error('Child runner exited before native fork open attestation');
        }
        if (openAttestation.status === 'refused') {
            expectedTrackedRunner = openAttestation.expectedTrackedRunner;
            const { code } = openAttestation;
            launchError = { kind: 'launch_error', code, message: code };
            throw new Error(launchError.message);
        }
        const openMismatch = describeNativeForkRequestMismatch(
            openAttestation.request,
            childSessionId,
            nativeForkSource,
        );
        if (openMismatch) {
            throw new Error(openMismatch);
        }
        await persistNativeForkChildLineage({
            credentials: params.credentials,
            sessionId: childSessionId,
            parentSessionId: params.parentSessionId,
            cutoffSeqInclusive,
            draftPrompt: params.draftPrompt,
            strategy: 'provider_native',
            requestId: params.requestId,
            signal: params.signal,
            metadataOverlay: {
                ...inheritedForkOverrides.metadata,
                ...params.forkBackendResolution.metadataOverlay,
            },
            agentHint: { agentId: params.forkBackendResolution.agentHintAgentId },
        });
    } catch (error) {
        if (isForkRequestCancellation(params.signal, error)) {
            throw error;
        }
        await recoverFailedNativeForkChild({
            credentials: params.credentials,
            fallbackStopSession: params.stopSession,
            sessionId: childSessionId,
            expectedTrackedRunner,
            error,
        });
        return {
            ok: false,
            errorCode: launchError?.code ?? SPAWN_SESSION_ERROR_CODES.UNEXPECTED,
            ...(refusedBeforeEffect ? { effectAttempted: false } : {}),
            ...(launchError ? { errorDetail: launchError } : {}),
            errorMessage: error instanceof Error
                ? error.message
                : 'Failed to load native fork child session metadata',
        };
    }
    return { ok: true, childSessionId, ...(target ? { cutoffSeqInclusive } : {}) };
}
