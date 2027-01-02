import { configuration } from '@/configuration';
import {
    SPAWN_SESSION_ERROR_CODES,
    type SpawnSessionOptions,
} from '@/session/shared/spawnSessionContract';
import { buildReplaySeededSpawnRecipe } from '@/session/replay/buildReplaySeededSpawnRecipe';
import type { resolveReplaySeedDraft } from '@/session/replay/resolveReplaySeedDraft';
import { createSpawnedSession } from '@/session/services/createSpawnedSession';
import { createConnectedServiceForkLaunchContext } from '@/session/fork/connectedServiceForkLaunchContext';
import { logger } from '@/ui/logger';
import { isAuthenticationError } from '@/api/client/httpStatusError';
import { readSessionCreationTerminalSpawnErrorDetail } from '@/api/session/sessionCreationTerminalSpawnErrorDetail';
import { readRuntimeDescriptorV1FromMetadata } from '@happier-dev/protocol/sessions/metadata/runtime-descriptor-compat';
import { buildForkSessionMetadata } from '@/session/fork/providerNativeForkDispatch';
import { applyAgentAuthoredSessionStateUpdatesToMetadata } from '@/agent/runtime/state/agentAuthoredSessionStateUpdates';
import { writeSessionStateFieldToMetadata } from '@happier-dev/agents/session/state/metadataWriters';
import { readSessionCreationCorrespondence } from '@happier-dev/protocol/sessions/creation/sessionCreationCorrespondenceV1';
import { readRetainedSessionPlacement } from '@/session/creation/retainedSessionPlacement';
import { FIRST_PROMPT_FORK_STRATEGY } from '@happier-dev/protocol/sessions/metadata/sessionForkV1';
import type { SelectedForkDraft } from '@/session/fork/resolveForkCutoffSeqInclusive';

import type {
    ForkBackendResolution,
    ForkBridgeSurface,
    ForkInheritedOverrides,
    ForkLifecycleCredentials,
    ForkLifecycleMetadata,
    ForkLifecycleResult,
    ForkSpawnSession,
} from './forkLifecycleTypes';
import type { SessionLifecycleMachineDeps } from '../sessionLifecycleTypes';
import { isForkRequestCancellation } from './forkCancellation';
import type { ForkBirthReadContext } from '@/session/creation/readForkSessionBirthSettings';
import { prepareForkSessionBirth } from './prepareForkSessionBirth';

type ReplaySummaryRunner = NonNullable<Parameters<typeof resolveReplaySeedDraft>[0]['summaryRunner']>;

export async function createReplayForkSession(params: Readonly<{
    credentials: ForkLifecycleCredentials;
    birthContext?: ForkBirthReadContext;
    parentSessionId: string;
    parentMetadata: ForkLifecycleMetadata;
    directory: string;
    effectiveCutoffSeqInclusive: number;
    requestId?: string | null;
    spawnNonce: string;
    forkPointType: 'seq' | 'latest';
    includeCopyHistory?: boolean;
    replaySummaryRunner: ReplaySummaryRunner | null | undefined;
    summaryExecution?: Parameters<typeof resolveReplaySeedDraft>[0]['summaryExecution'];
    replayMaxSeedChars: number | undefined;
    maxTextChars: number | undefined;
    forkBackendResolution: ForkBackendResolution;
    inheritedForkOverrides: ForkInheritedOverrides;
    forkSurface: ForkBridgeSurface;
    spawnSession: ForkSpawnSession;
    signal?: AbortSignal;
    deps?: SessionLifecycleMachineDeps;
    firstPrompt?: SelectedForkDraft;
    draftPrompt?: SelectedForkDraft;
    /** The fork's history lease; it reads the parent chain only, never the child. */
    history?: Parameters<typeof resolveReplaySeedDraft>[0]['history'];
}>): Promise<ForkLifecycleResult> {
    const parentRecipe = readSessionCreationCorrespondence(params.parentMetadata)?.recipe;
    const placement = parentRecipe ? readRetainedSessionPlacement(parentRecipe, params.directory) : undefined;
    const replayForkContinuation = !placement && params.forkSurface?.resolveReplayChildLaunch
        ? await params.forkSurface.resolveReplayChildLaunch({
            parentSessionId: params.parentSessionId,
            parentMetadata:
                buildForkSessionMetadata(params.parentMetadata),
            directory: params.directory,
            forkPoint: params.forkPointType === 'seq'
                ? { kind: 'message_seq', upToSeqInclusive: params.effectiveCutoffSeqInclusive }
                : { kind: 'latest' },
        })
        : null;
    const replayLaunchMetadata = applyAgentAuthoredSessionStateUpdatesToMetadata(
        {},
        replayForkContinuation?.sessionStateUpdates ?? [],
        'fork.replayLaunch.sessionStateUpdates',
    );
    const replayChildDirectory = replayForkContinuation?.directory ?? params.directory;
    const launchProfile = params.inheritedForkOverrides.nativeLaunchProfile;
    const forkBirth = prepareForkSessionBirth(params, {
        directory: replayChildDirectory,
        profile: launchProfile,
        permissionMode: params.inheritedForkOverrides.spawn.permissionMode,
    });
    const managedForkDirectory = forkBirth?.directoryKind === 'managed' ? forkBirth : null;
    const inPlaceForkDirectory = forkBirth?.managedTargetPlacement ? forkBirth : null;
    const replayRuntimeDescriptorV1 = readRuntimeDescriptorV1FromMetadata(replayLaunchMetadata) ?? undefined;
    // Replay commits the child row before attaching its runner. The attach carries no birth facts.
    const { initialWorkCapacityLimit, agentAccountSettings, ...inheritedSpawn } = params.inheritedForkOverrides.spawn;
    const connectedServiceForkLaunchContext = createConnectedServiceForkLaunchContext({
        inherited: { ...params.inheritedForkOverrides, spawn: inheritedSpawn },
    });
    const inheritedForkOverrides = connectedServiceForkLaunchContext.inherited;
    const createdAtMs = Date.now();
    const initialPrompt = params.firstPrompt ?? params.draftPrompt;
    const extraMetadata = writeSessionStateFieldToMetadata({
        ...inheritedForkOverrides.metadata,
        ...params.forkBackendResolution.metadataOverlay,
        ...replayLaunchMetadata,
        ...(managedForkDirectory ? { sessionDirectoryV1: { v: 1, kind: 'managed' } } : {}),
        ...(initialPrompt ? { forkInitialPromptV1: { v: 1, createdAtMs, ...initialPrompt } } : {}),
    }, 'intent.workCapacityLimit', initialWorkCapacityLimit ?? null);
    const recipeResult = params.firstPrompt ? { ok: true as const, recipe: { metadata: {
        ...extraMetadata,
        forkV1: {
            v: 1, parentSessionId: params.parentSessionId, parentCutoffSeqInclusive: params.effectiveCutoffSeqInclusive,
            strategy: FIRST_PROMPT_FORK_STRATEGY, createdAtMs,
            ...(params.requestId ? { requestId: params.requestId } : {}),
            agentHint: { agentId: params.forkBackendResolution.agentHintAgentId },
            visualCopies: [],
        },
    } } } : await buildReplaySeededSpawnRecipe({
        credentials: params.credentials,
        ...(params.history ? { history: params.history } : {}),
        cwd: inPlaceForkDirectory?.directory ?? params.directory,
        source: {
            sourceSessionId: params.parentSessionId,
            // "Latest" is resolved ONCE, by the fork lifecycle, and this is that
            // answer. Leaving the retrieval to re-resolve it made the child's
            // CONTENT and its recorded LINEAGE answer to two different reads of
            // the same live parent: a row committed between them entered the
            // seed while the boundary still named the admitted cutoff.
            forkPoint: { type: 'seq', upToSeqInclusive: params.effectiveCutoffSeqInclusive },
        },
        agentHintAgentId: params.forkBackendResolution.agentHintAgentId,
        // The fork lifecycle already admitted this exact cutoff; persisted
        // lineage must keep naming it rather than a retrieval-resolved one.
        lineageCutoffSeqInclusive: params.effectiveCutoffSeqInclusive,
        ...(params.includeCopyHistory ? { copyParentCutoffSeqInclusive: params.effectiveCutoffSeqInclusive } : {}),
        requestId: params.requestId,
        extraMetadata,
        // No count bound: the fork seed is bounded by CHARACTERS. Passing the
        // page-size knob here as a message count is what capped the window at
        // 500 turns in front of a 120k-character budget.
        recentMessagesCount: null,
        maxSeedChars: typeof params.replayMaxSeedChars === 'number'
            ? params.replayMaxSeedChars
            : configuration.replaySeedMaxChars,
        candidateLimit: configuration.replaySeedCandidateLimit,
        ...(typeof params.maxTextChars === 'number' ? { maxTextChars: params.maxTextChars } : {}),
        summaryRunner: params.replaySummaryRunner ?? null,
        // The summary prepares the child, so it can run while the parent stays stopped.
        summaryExecution: { ...params.summaryExecution, sessionId: null },
        ...(params.deps?.runReplaySummaryForDialog
            ? { deps: { runReplaySummaryForDialog: params.deps.runReplaySummaryForDialog } }
            : {}),
    });
    params.signal?.throwIfAborted();
    if (!recipeResult.ok) {
        return {
            ok: false,
            errorCode: recipeResult.errorDetail?.code ?? recipeResult.errorCode,
            errorMessage: recipeResult.errorMessage,
        };
    }
    const recipe = recipeResult.recipe;

    const parentMachineId = typeof params.parentMetadata.machineId === 'string'
        ? params.parentMetadata.machineId.trim()
        : '';

    try {
        // Row creation, create-or-rejoin settlement and orphan cleanup all
        // belong to the canonical creator. This branch contributes only the
        // fork's own retry identity and its inherited launch configuration.
        const created = await createSpawnedSession({
            credentials: params.credentials,
            ...(params.signal ? { signal: params.signal } : {}),
            directory: forkBirth?.directory ?? replayChildDirectory,
            ...(forkBirth ? {
                directoryKind: forkBirth.directoryKind,
                sessionCreationTag: forkBirth.sessionCreationTag,
                sessionCreationCorrespondence: forkBirth.sessionCreationCorrespondence,
                managedTargetPlacement: forkBirth.managedTargetPlacement,
            } : {}),
            backendTarget: params.forkBackendResolution.backendTargetV2,
            ...launchProfile,
            ...(parentMachineId ? { machineId: parentMachineId } : {}),
            approvedNewDirectoryCreation: true,
            spawnNonce: params.spawnNonce,
            ...(agentAccountSettings ? { agentAccountSettings } : {}),
            ...(params.inheritedForkOverrides.spawn.approvalProfileId !== undefined
                ? { approvalProfileId: params.inheritedForkOverrides.spawn.approvalProfileId } : {}),
            ...(params.inheritedForkOverrides.spawn.approvalProfileTeamOrGroupDerived !== undefined
                ? { approvalProfileTeamOrGroupDerived: params.inheritedForkOverrides.spawn.approvalProfileTeamOrGroupDerived } : {}),
            ...(params.inheritedForkOverrides.spawn.teamCredentialBindings
                ? { teamCredentialBindings: params.inheritedForkOverrides.spawn.teamCredentialBindings } : {}),
            ...(params.inheritedForkOverrides.spawn.primaryTeamId
                ? { primaryTeamId: params.inheritedForkOverrides.spawn.primaryTeamId } : {}),
            ...(params.history ? { history: params.history } : {}),
            sourceContext: {
                v: 1,
                kind: 'session_replay',
                sourceSessionId: params.parentSessionId,
                forkPoint: params.forkPointType === 'latest'
                    ? { type: 'latest' }
                    : { type: 'seq', upToSeqInclusive: params.effectiveCutoffSeqInclusive },
            },
            replayForkBirth: params.birthContext ?? {},
            replaySeededCreation: {
                tag: forkBirth?.sessionCreationTag ?? params.spawnNonce,
                flavor: params.forkBackendResolution.replayFlavor,
                metadata: managedForkDirectory ? { ...recipe.metadata, path: managedForkDirectory.directory,
                  sessionDirectoryV1: { v: 1, kind: 'managed' },
                } : recipe.metadata,
                sourceRecipe: {
                    sourceSessionId: params.parentSessionId,
                    cutoffSeqInclusive: params.effectiveCutoffSeqInclusive,
                },
            },
            connectedServiceChildLaunch: connectedServiceForkLaunchContext.childLaunch,
            directTransport: {
                spawn: async (request) => await params.spawnSession({
                    ...request,
                    backendTarget: params.forkBackendResolution.backendTargetV2,
                    ...(replayRuntimeDescriptorV1 ? { runtimeDescriptorV1: replayRuntimeDescriptorV1 } : {}),
                    ...(replayForkContinuation?.environmentVariables
                        ? { environmentVariables: { ...replayForkContinuation.environmentVariables } }
                        : {}),
                    ...inheritedForkOverrides.spawn,
                    ...(launchProfile ? { spawnActionContext: { surface: 'rpc' as const } } : {}),
                    ...forkBirth,
                    // A rejoined child keeps the identity persisted by its
                    // first creation; the canonical creator supplies it on
                    // the request after authenticating that row.
                    ...(request.connectedServiceMaterializationIdentityV1
                        ? { connectedServiceMaterializationIdentityV1: request.connectedServiceMaterializationIdentityV1 }
                        : {}),
                } satisfies SpawnSessionOptions),
                resolveSpawnSessionByNonce: async () => ({ status: 'unsupported' as const }),
            },
        });

        if (created.sessionId === params.parentSessionId) {
            return { ok: false, errorCode: SPAWN_SESSION_ERROR_CODES.UNEXPECTED, errorMessage: 'Fork spawn returned parent session id' };
        }
        return { ok: true, childSessionId: created.sessionId };
    } catch (error) {
        if (isForkRequestCancellation(params.signal, error)) throw error;
        if (isAuthenticationError(error)) throw error;
        const errorCode = error && typeof error === 'object'
            && typeof (error as { code?: unknown }).code === 'string'
            && (error as { code: string }).code.trim().length > 0
            ? (error as { code: string }).code
            : SPAWN_SESSION_ERROR_CODES.UNEXPECTED;
        const errorMessage = error instanceof Error && error.message.trim().length > 0
            ? error.message
            : 'Failed to create fork session';
        logger.debug('[API MACHINE] Failed to create fork session for replay', { errorCode, errorMessage });
        const errorDetail = readSessionCreationTerminalSpawnErrorDetail(error);
        return { ok: false, errorCode, errorMessage, ...(errorDetail ? { errorDetail } : {}) };
    }
}
