import type { SessionModelSelection } from '@happier-dev/protocol/providers/selection/v2';
import { logger } from '@/ui/logger';
import { configuration } from '@/configuration';
import { isPermissionMode } from '@/api/types';
import { readStoredCredentials, type StoredCredentials } from '@/persistence';
import { buildReplaySeededSpawnRecipe } from '@/session/replay/buildReplaySeededSpawnRecipe';
import { readReplayTextLimitFromEnv } from '@/session/replay/readReplayTextLimitFromEnv';
import { getSessionHostBridge } from '@/agent/runtime/bridges/session/SessionHostBridge';
import { createSpawnedSession } from '@/session/services/createSpawnedSession';
import { SPAWN_SESSION_ERROR_CODES, type SpawnSessionOptions, type SpawnSessionResult } from '@/session/shared/spawnSessionContract';
import { SpawnSessionErrorCodeSchema } from '@happier-dev/protocol/sessions/creation/spawnSessionErrorCode';
import type { BackendTargetRefV2Input, SessionSpawnSourceContextV1 } from '@happier-dev/protocol';
import type { LlmTaskRunnerChoiceV1 } from '@happier-dev/protocol/llm/tasks/llmTaskRunnerConfigV1';
import { isAuthenticationError } from '@/api/client/httpStatusError';
import { readAccountEncryptionCurrentnessForRead } from '@/api/client/accountEncryptionCurrentnessObservation';
import { fetchSessionByIdCompat } from '@/session/transport/http/sessionsHttp';
import { tryDecryptSessionOwnerMetadataView } from '@/session/transport/encryption/sessionEncryptionContext';
import { readSessionStateFieldFromMetadata, resolveAgentExecutionTargetFromSessionMetadata } from '@happier-dev/agents';
import { buildConfiguredAcpAgentSelectionV1 } from '@happier-dev/protocol/agents/executionTargetV1';
import { readSessionCreationCorrespondence } from '@happier-dev/protocol/sessions/creation/sessionCreationCorrespondenceV1';
import { readRetainedSessionPlacement } from '@/session/creation/retainedSessionPlacement';
import { prepareForkSessionBirth } from '@/session/actions/lifecycle/fork/prepareForkSessionBirth';
import {
    createStableSpawnNonce,
    normalizeSpawnNonce,
} from '@/session/shared/spawnNonce';

export type RunReplaySummaryForDialogFn = typeof import('@/session/replay/summary/runReplaySummaryForDialog').runReplaySummaryForDialog;

type ContinueWithReplayReplayParams = Readonly<{
    previousSessionId: string;
    strategy?: 'recent_messages' | 'summary_plus_recent' | string;
    recentMessagesCount?: number;
    maxSeedChars?: number;
    seedMode?: 'draft' | 'daemon_initial_prompt' | string;
    summaryRunner?: LlmTaskRunnerChoiceV1;
}>;

export type ContinueSessionWithReplayParams = Readonly<{
    directory: string;
    backendTarget: BackendTargetRefV2Input;
    approvedNewDirectoryCreation?: boolean;
    permissionMode?: string;
    permissionModeUpdatedAt?: number;
    modelSelection?: SessionModelSelection;
    approvalProfileId?: string | null;
    spawnNonce?: string;
    replay: ContinueWithReplayReplayParams;
}>;

type ForkBirthReadContext = import('@/session/creation/readForkSessionBirthSettings').ForkBirthReadContext;

export type ContinueSessionWithReplayDeps = Readonly<{
    credentials?: StoredCredentials;
    birthContext?: ForkBirthReadContext;
    isCurrent?: () => Promise<boolean>;
    summaryExecution?: Parameters<typeof buildReplaySeededSpawnRecipe>[0]['summaryExecution'];
    spawnSession: (options: SpawnSessionOptions) => Promise<SpawnSessionResult>;
    runReplaySummaryForDialog?: RunReplaySummaryForDialogFn;
}>;

export async function continueSessionWithReplay(
    params: ContinueSessionWithReplayParams,
    deps: ContinueSessionWithReplayDeps,
): Promise<SpawnSessionResult> {
  const {
        backendTarget,
        approvedNewDirectoryCreation,
        permissionMode,
        permissionModeUpdatedAt,
        modelSelection,
        spawnNonce,
        replay,
  } = params;

    const resolvedBackend = await getSessionHostBridge().resolveContinueWithReplayBackendTarget({ backendTarget });
    if (!resolvedBackend.ok) {
        return {
            type: 'error',
            errorCode: SPAWN_SESSION_ERROR_CODES.INVALID_REQUEST,
            errorMessage: resolvedBackend.errorMessage,
        };
    }

    const maxTextCharsEnv = readReplayTextLimitFromEnv();
    const maxTextChars = maxTextCharsEnv ?? undefined;

    if (deps.isCurrent && !await deps.isCurrent()) return { type: 'error',
        errorCode: SPAWN_SESSION_ERROR_CODES.DAEMON_RPC_UNAVAILABLE, errorMessage: 'Requester Session authority is unavailable' };
    const credentials = deps.credentials ?? await readStoredCredentials().catch(() => null);
    if (!credentials) {
        return {
            type: 'error',
            errorCode: SPAWN_SESSION_ERROR_CODES.INVALID_REQUEST,
            errorMessage: 'Not authenticated',
        };
    }

    let approvalProfileId = params.approvalProfileId;
    let approvalProfileTeamOrGroupDerived = false;
    let sourceMetadata: ReturnType<typeof tryDecryptSessionOwnerMetadataView>;
    try {
        const [sourceSession, currentness] = await Promise.all([
            fetchSessionByIdCompat({ reason: 'session-replay', token: credentials.token, sessionId: replay.previousSessionId }),
            readAccountEncryptionCurrentnessForRead({ credentials, token: credentials.token }),
        ]);
        sourceMetadata = sourceSession && tryDecryptSessionOwnerMetadataView({
            credentials, rawSession: sourceSession, accountEncryptionMode: currentness.mode,
        });
    } catch (error) {
        if (isAuthenticationError(error)) throw error;
        return { type: 'error', errorCode: SPAWN_SESSION_ERROR_CODES.UNEXPECTED,
            errorMessage: error instanceof Error ? error.message : 'Failed to load source session' };
    }
    if (!sourceMetadata) return { type: 'error', errorCode: SPAWN_SESSION_ERROR_CODES.INVALID_REQUEST,
        errorMessage: 'Unable to read source session metadata' };
    if (approvalProfileId === undefined) {
        approvalProfileId = readSessionStateFieldFromMetadata(sourceMetadata, 'intent.approvalProfileId') ?? null;
        // A Team's profile stays a Team's profile: it can't lift what the person's own settings ask.
        approvalProfileTeamOrGroupDerived = sourceMetadata.approvalProfileTeamOrGroupDerived === true;
    }
    // A source in a managed target continues there, as its fork would, whatever folder the request names.
    const sourceRecipe = readSessionCreationCorrespondence(sourceMetadata)?.recipe;
    const isPlaced = sourceRecipe !== undefined && readRetainedSessionPlacement(sourceRecipe, params.directory) !== undefined;
    const directory = isPlaced && typeof sourceMetadata.path === 'string' ? sourceMetadata.path : params.directory;

    const replayStrategy =
        (replay.strategy ?? 'recent_messages') === 'summary_plus_recent' ? 'summary_plus_recent' : 'recent_messages';

    const sourceContext: SessionSpawnSourceContextV1 = {
        v: 1,
        kind: 'session_replay',
        sourceSessionId: replay.previousSessionId,
        forkPoint: { type: 'latest' },
        continuation: true,
    };
    const recipeResult = await buildReplaySeededSpawnRecipe({
        credentials,
        cwd: directory,
        source: sourceContext,
        agentHintAgentId: resolvedBackend.agentHintAgentId,
        strategy: replayStrategy,
        recentMessagesCount: replay.recentMessagesCount ?? 250,
        maxSeedChars: typeof replay.maxSeedChars === 'number' ? replay.maxSeedChars : configuration.replaySeedMaxChars,
        candidateLimit: configuration.replaySeedCandidateLimit,
        ...(typeof maxTextChars === 'number' ? { maxTextChars } : {}),
        summaryRunner: replay.summaryRunner ?? null,
        summaryExecution: { sessionId: null, ...deps.summaryExecution },
        ...(deps.runReplaySummaryForDialog
            ? { deps: { runReplaySummaryForDialog: deps.runReplaySummaryForDialog } }
            : {}),
    });
    if (!recipeResult.ok) {
        return {
            type: 'error',
            errorCode: recipeResult.errorCode,
            errorMessage: recipeResult.errorMessage,
            ...(recipeResult.errorDetail ? { errorDetail: recipeResult.errorDetail } : {}),
        };
    }
    const recipe = recipeResult.recipe;
    if (deps.isCurrent && !await deps.isCurrent()) return { type: 'error',
        errorCode: SPAWN_SESSION_ERROR_CODES.DAEMON_RPC_UNAVAILABLE, errorMessage: 'Requester Session authority is unavailable' };

    const replaySpawnNonce = normalizeSpawnNonce(spawnNonce) ?? createStableSpawnNonce('session.continue_with_replay', {
        directory,
        backendTarget: resolvedBackend.backendTargetV2,
        previousSessionId: replay.previousSessionId,
        sourceCutoffSeqInclusive: recipe.cutoffSeqInclusive,
        strategy: replayStrategy,
        recentMessagesCount: replay.recentMessagesCount ?? 250,
        maxSeedChars: typeof replay.maxSeedChars === 'number' ? replay.maxSeedChars : configuration.replaySeedMaxChars,
        seedMode: replay.seedMode ?? null,
        summaryRunner: replay.summaryRunner ?? null,
        permissionMode: typeof permissionMode === 'string' ? permissionMode : null,
        modelSelection: modelSelection ?? null,
    });

    const birth = isPlaced ? prepareForkSessionBirth({
        parentSessionId: replay.previousSessionId, parentMetadata: sourceMetadata, directory, spawnNonce: replaySpawnNonce,
        forkBackendResolution: { agentTarget: (resolvedBackend.backendTargetV2.sourceKind === 'configured'
            ? buildConfiguredAcpAgentSelectionV1(resolvedBackend.backendTargetV2.backendId).agentTarget
            : resolveAgentExecutionTargetFromSessionMetadata(sourceMetadata, resolvedBackend.agentHintAgentId)) ?? undefined },
    }) : null;

    logger.debug('[SESSION REPLAY] Continuing session with replay', {
        directory,
        backendTargetV2: resolvedBackend.backendTargetV2,
        approvedNewDirectoryCreation,
        previousSessionId: replay.previousSessionId,
        sourceCutoffSeqInclusive: recipe.cutoffSeqInclusive,
        strategy: replay.strategy ?? 'recent_messages',
        recentMessagesCount: replay.recentMessagesCount ?? 250,
    });

    const normalizedPermissionMode =
        typeof permissionMode === 'string' && isPermissionMode(permissionMode) ? permissionMode : undefined;
    const normalizedPermissionModeUpdatedAt =
        normalizedPermissionMode && typeof permissionModeUpdatedAt === 'number' ? permissionModeUpdatedAt : undefined;

    try {
        // Row creation, create-or-rejoin settlement and orphan cleanup all
        // belong to the canonical creator. This ingress contributes only its
        // own durable retry identity and its legacy result shape.
        const created = await createSpawnedSession({
            credentials,
            directory,
            ...birth,
            backendTarget: resolvedBackend.backendTargetV2,
            spawnNonce: replaySpawnNonce,
            approvalProfileId,
            approvalProfileTeamOrGroupDerived,
            ...(typeof approvedNewDirectoryCreation === 'boolean' ? { approvedNewDirectoryCreation } : {}),
            ...(normalizedPermissionMode ? { permissionMode: normalizedPermissionMode } : {}),
            ...(typeof normalizedPermissionModeUpdatedAt === 'number'
                ? { permissionModeUpdatedAt: normalizedPermissionModeUpdatedAt }
                : {}),
            ...(modelSelection ? { modelSelection } : {}),
            sourceContext,
            replayForkBirth: deps.birthContext ?? {},
            replaySeededCreation: {
                tag: birth?.sessionCreationTag ?? replaySpawnNonce,
                flavor: resolvedBackend.replayFlavor,
                metadata: birth?.directoryKind === 'managed' ? { ...recipe.metadata, path: birth.directory,
                    sessionDirectoryV1: { v: 1, kind: 'managed' } } : recipe.metadata,
                sourceRecipe: {
                    sourceSessionId: replay.previousSessionId,
                    cutoffSeqInclusive: recipe.cutoffSeqInclusive,
                },
            },
            directTransport: {
                spawn: async (request) => await deps.spawnSession({
                    ...request,
                    ...birth,
                    backendTarget: resolvedBackend.backendTargetV2,
                } satisfies SpawnSessionOptions),
                resolveSpawnSessionByNonce: async () => ({ status: 'unsupported' as const }),
            },
        });
        return { type: 'success', sessionId: created.sessionId };
    } catch (error) {
        if (isAuthenticationError(error)) throw error;
        const candidateErrorCode = error && typeof error === 'object'
            && typeof (error as { code?: unknown }).code === 'string'
            && (error as { code: string }).code.trim().length > 0
            ? (error as { code: string }).code
            : null;
        const parsedErrorCode = SpawnSessionErrorCodeSchema.safeParse(candidateErrorCode);
        const errorCode = parsedErrorCode.success
            ? parsedErrorCode.data
            : SPAWN_SESSION_ERROR_CODES.UNEXPECTED;
        const errorMessage = error instanceof Error && error.message.trim().length > 0
            ? error.message
            : 'Failed to create a new session for replay';
        logger.debug('[SESSION REPLAY] Replay-seeded session creation failed', { errorCode, errorMessage });
        return { type: 'error', errorCode, errorMessage };
    }
}
