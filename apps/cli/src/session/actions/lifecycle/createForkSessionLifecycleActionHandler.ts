import type { getSessionHostBridge } from '@/agent/runtime/bridges/session/SessionHostBridge';
import { HttpStatusError, isAuthenticationError } from '@/api/client/httpStatusError';
import { projectActionFailureCauseV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import { readStoredCredentials } from '@/persistence';
import { isOwnServedSession } from '@/api/session/refreshOwnSessionDataKey';
import { SPAWN_SESSION_ERROR_CODES } from '@/session/shared/spawnSessionContract';
import { resolveForkCutoffSeqInclusive, type SelectedForkDraft } from '@/session/fork/resolveForkCutoffSeqInclusive';
import { resolveForkInheritedOverridesFromMetadata } from '@/session/fork/resolveForkInheritedOverridesFromMetadata';
import { PersistedProviderResumeBindingError } from '@/providers/lifecycle/readPersistedResumeSelection';
import { buildProviderSpawnErrorResult } from '@/daemon/spawn/buildProviderSpawnErrorResult';
import { createStableSpawnNonce } from '@/session/shared/spawnNonce';
import { resolveSessionMachineWorkspacePath } from '@/session/machineControlLocality';
import { seedForkVisualsBestEffort } from '@/session/fork/seedForkVisuals';
import { openSessionForRead } from '@/session/transport/encryption/sessionEncryptionContext';
import { withCliReadRecoveryHistory } from '@/api/client/accountKvJsonTransport';
import { fetchSessionByIdCompat } from '@/session/transport/http/sessionsHttp';
import { fetchAccountEncryptionCurrentness } from '@/api/client/connectedServiceCredentialApi';
import { isSessionReplayEnabled, SessionForkRpcParamsSchema } from '@happier-dev/protocol/sessions/fork';
import { FIRST_PROMPT_FORK_STRATEGY } from '@happier-dev/protocol/sessions/metadata/sessionForkV1';
import { ACCOUNT_SETTING_ARTIFACTS } from '@happier-dev/protocol/account/settings/accountSettings';
import { getActiveAccountSettingsSnapshot } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { readSessionCreationCorrespondence } from '@happier-dev/protocol/sessions/creation/sessionCreationCorrespondenceV1';
import { readRetainedSessionPlacement } from '@/session/creation/retainedSessionPlacement';
import { evaluateNativeForkEligibility } from '@happier-dev/agents/session/controls/nativeForkEligibility';
import { readAgentCatalogSnapshot } from '@/agent/catalog/snapshot';
import { readAgentSessionCapabilities } from '@/plugins/projection/registry/agentContributionDefinition';

import { attemptNativeForkOpen } from './fork/attemptNativeForkOpen';
import { attemptSurfaceNativeFork } from './fork/attemptSurfaceNativeFork';
import { createReplayForkSession } from './fork/createReplayForkSession';
import { isForkRequestCancellation } from './fork/forkCancellation';
import type { ForkLifecycleResult } from './fork/forkLifecycleTypes';
import { readReplayTextLimitFromEnv } from '@/session/replay/readReplayTextLimitFromEnv';
import type {
    SessionLifecycleActionHandler,
    SessionLifecycleMachineDeps,
    SessionLifecycleMachineHandlers,
} from './sessionLifecycleTypes';
import { createRequesterReplaySummaryExecution, runRequesterSessionLifecycle } from './requesterSessionLifecycle';

export function createForkSessionLifecycleActionHandler(params: Readonly<{
    sessionHostBridge: ReturnType<typeof getSessionHostBridge>;
    resolveExecutionSurfaces?: NonNullable<SessionLifecycleMachineDeps['resolveExecutionSurfaces']>;
    handlers: SessionLifecycleMachineHandlers;
    deps?: SessionLifecycleMachineDeps;
}>): SessionLifecycleActionHandler {
    const inFlightForks = new Map<string, Promise<ForkLifecycleResult>>();

    const cancelled = () => ({
        ok: false as const,
        errorCode: 'cancelled',
        errorMessage: 'cancelled',
    });

    const requesterUnavailable = () => ({
        ok: false as const,
        errorCode: SPAWN_SESSION_ERROR_CODES.DAEMON_RPC_UNAVAILABLE,
        errorMessage: 'Requester Session authority is unavailable',
        effectAttempted: false as const,
    });

    return async (raw: unknown, context) => {
        if (context?.signal?.aborted) return cancelled();
        const parsed = SessionForkRpcParamsSchema.safeParse(raw);
        if (!parsed.success) {
            return {
                ok: false,
                errorCode: SPAWN_SESSION_ERROR_CODES.INVALID_REQUEST,
                errorMessage: 'Invalid params',
            };
        }

        const { parentSessionId, forkPoint } = parsed.data;
        const requestedStrategy = typeof parsed.data.strategy === 'string' ? parsed.data.strategy : 'auto';

        if (forkPoint.type === 'seq') {
            const seq = typeof forkPoint.upToSeqInclusive === 'number' && Number.isFinite(forkPoint.upToSeqInclusive)
                ? Math.trunc(forkPoint.upToSeqInclusive)
                : NaN;
            if (!Number.isFinite(seq) || seq <= 0) {
                return {
                    ok: false,
                    errorCode: SPAWN_SESSION_ERROR_CODES.INVALID_REQUEST,
                    errorMessage: 'Cannot fork from an uncommitted message (missing seq).',
                };
            }
        }

        return await runRequesterSessionLifecycle<unknown>({ sessionId: parentSessionId, context,
            spawnSession: params.handlers.spawnSession,
            stopSession: params.handlers.stopSession,
            ...(params.deps?.awaitAgentSessionOpen ? { awaitAgentSessionOpen: params.deps.awaitAgentSessionOpen } : {}),
            refused: requesterUnavailable,
            run: async ({ requester, startsOnInstalledSignIn, spawnSession, isCurrent }) => {
        const credentials = requester?.credentials ?? await readStoredCredentials().catch(() => null);
        if (!credentials) {
            return {
                ok: false,
                errorCode: SPAWN_SESSION_ERROR_CODES.INVALID_REQUEST,
                errorMessage: 'Not authenticated',
            };
        }

        let parentSession: Awaited<ReturnType<typeof fetchSessionByIdCompat>> | null = null;
        let accountEncryptionCurrentness: Awaited<ReturnType<typeof fetchAccountEncryptionCurrentness>>;
        try {
            [parentSession, accountEncryptionCurrentness] = await Promise.all([
                fetchSessionByIdCompat({ reason: 'session-replay', token: credentials.token, sessionId: parentSessionId }),
                fetchAccountEncryptionCurrentness({ credentials: credentials, token: credentials.token }),
            ]);
        } catch (error) {
            if (isAuthenticationError(error)) throw error;
            return {
                ok: false,
                errorCode: SPAWN_SESSION_ERROR_CODES.UNEXPECTED,
                errorMessage: error instanceof Error ? error.message : 'Failed to load parent session',
                effectAttempted: false,
            };
        }
        if (context?.signal?.aborted) return cancelled();
        if (!await isCurrent()) return requesterUnavailable();
        if (!parentSession) {
            return {
                ok: false,
                errorCode: SPAWN_SESSION_ERROR_CODES.INVALID_REQUEST,
                errorMessage: 'Session not found',
            };
        }

        // One lazy history lease per fork, from the currentness this fork admitted: it opens a parent chain
        // written before a recovery-key replacement and is never used for the child.
        return await withCliReadRecoveryHistory({ credentials, admittedCurrentness: accountEncryptionCurrentness,
            ...(context?.signal ? { signal: context.signal } : {}),
        }, async history => {
            const { ownerMetadata: parentMetadata, crypto: parentCrypto } = await openSessionForRead({
                credentials,
                rawSession: parentSession,
                accountEncryptionMode: accountEncryptionCurrentness.mode,
                history,
            });
            if (!parentMetadata) {
                return {
                    ok: false,
                    errorCode: SPAWN_SESSION_ERROR_CODES.INVALID_REQUEST,
                    errorMessage: 'Unable to decrypt session metadata',
                };
            }

            const directory = resolveSessionMachineWorkspacePath({
                metadata: parentMetadata,
                currentMachineId: context?.machineAdmission?.machineId ?? params.deps?.currentMachineId,
                candidatePath: parentMetadata.path,
            });
            if (!directory) {
                return {
                    ok: false,
                    errorCode: SPAWN_SESSION_ERROR_CODES.INVALID_REQUEST,
                    errorMessage: 'Session metadata missing path',
                };
            }

            const forkBackendResolution = await params.sessionHostBridge.resolveSessionForkBackendTarget({
                parentMetadata,
                credentials,
            });
            if (!forkBackendResolution.ok) {
                return {
                    ok: false,
                    errorCode: SPAWN_SESSION_ERROR_CODES.INVALID_REQUEST,
                    errorMessage: forkBackendResolution.errorMessage,
                };
            }

            let inheritedForkOverrides: ReturnType<typeof resolveForkInheritedOverridesFromMetadata>;
            try {
                inheritedForkOverrides = resolveForkInheritedOverridesFromMetadata(
                    parentMetadata,
                    forkBackendResolution.backendTargetV2,
                    parsed.data.approvalProfileId,
                    {
                        acceptedTeamCredentialBinding: parentSession.acceptedTeamCredentialBinding,
                        primaryTeamId: parentSession.primaryTeamId,
                    },
                );
            } catch (error) {
                if (!(error instanceof PersistedProviderResumeBindingError)) throw error;
                const refusal = buildProviderSpawnErrorResult(error.providerError);
                return { ok: false, errorCode: error.providerError.code, errorMessage: refusal.errorMessage,
                    errorDetail: refusal.errorDetail, effectAttempted: false };
            }
            let effectiveCutoffSeqInclusive: number;
            let firstPrompt: SelectedForkDraft | undefined;
            let draftPrompt: SelectedForkDraft | undefined;
            if (forkPoint.type === 'seq') {
                try {
                    ({ cutoffSeqInclusive: effectiveCutoffSeqInclusive, firstPrompt, draftPrompt } = await resolveForkCutoffSeqInclusive({
                        credentials, parentSessionId, parentCrypto,
                        targetSeqInclusive: forkPoint.upToSeqInclusive,
                    }));
                } catch (error) {
                    if (isAuthenticationError(error)) throw error;
                    const failureCause = projectActionFailureCauseV1(error, 'session.fork_cutoff', {
                        allowUnknownErrorCode: error instanceof HttpStatusError,
                    });
                    const errorCode = failureCause.errorCode ?? 'target_unavailable';
                    return { ok: false, errorCode, errorMessage: errorCode, effectAttempted: false, failureCause };
                }
            } else {
                effectiveCutoffSeqInclusive = Number.isFinite(parentSession.seq) ? Math.max(0, Math.floor(parentSession.seq)) : 0;
            }

            if (requestedStrategy === FIRST_PROMPT_FORK_STRATEGY && !firstPrompt) {
                return { ok: false, errorCode: SPAWN_SESSION_ERROR_CODES.INVALID_REQUEST,
                    errorMessage: 'The selected message is not the first prompt of this session', effectAttempted: false };
            }
            const forkAgentId = forkBackendResolution.catalogAgentId;
            // A Session in a managed target forks there; the host's own fork routes would start it on this Machine.
            const parentRecipe = readSessionCreationCorrespondence(parentMetadata)?.recipe;
            const inPlaceFork = parentRecipe !== undefined && readRetainedSessionPlacement(parentRecipe, directory) !== undefined;
            const nativeFork = firstPrompt ? null : evaluateNativeForkEligibility({
                agentId: forkAgentId,
                metadata: parentMetadata,
                forkPoint,
                sessionCapabilities: forkAgentId === null ? null : readAgentSessionCapabilities(
                    readAgentCatalogSnapshot().agentDefinitionsById.get(forkAgentId)?.richDefinition?.definition,
                ),
                action: { requestedStrategy, inPlaceWorkspace: inPlaceFork },
            });
            const nativeRefusal = nativeFork?.strategy === 'replay' ? nativeFork.reason : null;
            if (requestedStrategy !== 'auto' && requestedStrategy !== 'replay') {
                if (nativeRefusal === 'workspace') {
                    return { ok: false, errorCode: SPAWN_SESSION_ERROR_CODES.INVALID_REQUEST,
                        errorMessage: 'This agent can only fork natively in the source workspace. Use Replay to fork into a new managed workspace.' };
                }
                if (nativeRefusal === 'provider_bound') {
                    return { ok: false, errorCode: SPAWN_SESSION_ERROR_CODES.INVALID_REQUEST,
                        errorMessage: 'Provider-bound sessions require replay fork so authorization completes before any vendor fork side effect' };
                }
            }

            // `requestId` is the caller's identity for ONE fork attempt (section 3.5,
            // ported from the predecessor). When it is present it — not the request
            // content — decides both coalescing and spawn identity: retries of one
            // attempt join the in-flight fork and reuse its spawn nonce, while two
            // deliberate attempts stay distinct even when their payloads are byte
            // identical. Callers that have no attempt identity (non-UI Action/voice)
            // keep the content-derived behaviour unchanged.
            const forkRequestId = typeof parsed.data.requestId === 'string' && parsed.data.requestId.trim().length > 0
                ? parsed.data.requestId.trim()
                : null;
            const forkAttemptIdentity = forkRequestId
                ? { parentSessionId, requestId: forkRequestId }
                : {
                    parentSessionId,
                    forkPointType: forkPoint.type,
                    effectiveCutoffSeqInclusive,
                    requestedStrategy,
                    replayMaxSeedChars: parsed.data.replayMaxSeedChars ?? null,
                    replaySummaryRunner: parsed.data.replaySummaryRunner ?? null,
                };
            const forkSingleFlightKey = JSON.stringify({ ...forkAttemptIdentity,
                ...(requester ? { requester: requester.attribution } : {}) });
            const existingFork = inFlightForks.get(forkSingleFlightKey);
            if (existingFork) {
                return await existingFork;
            }
            if (context?.signal?.aborted) return cancelled();

            const seedNativeVisuals = (childSessionId: string) => seedForkVisualsBestEffort({
                credentials, sourceSessionId: parentSessionId, childSessionId,
                sourceRawSession: parentSession, sourceMetadata: parentMetadata, history,
            });
            const forkPromise = (async (): Promise<ForkLifecycleResult> => {
                if (!await isCurrent()) return requesterUnavailable();
                const childBirth = { credentials, birthContext: {
                    requesterSettings: requester?.savedSecretOperationContext,
                } };
                const spawnNonce = createStableSpawnNonce('session.fork', forkAttemptIdentity);
                if (firstPrompt) {
                    return await createReplayForkSession({
                        ...childBirth, parentSessionId, parentMetadata, directory, effectiveCutoffSeqInclusive,
                        requestId: forkRequestId, spawnNonce: `${spawnNonce}:first-prompt`, forkPointType: 'seq',
                        replaySummaryRunner: null, replayMaxSeedChars: undefined, maxTextChars: undefined,
                        forkBackendResolution, inheritedForkOverrides, forkSurface: null, spawnSession, firstPrompt,
                        ...(context?.signal ? { signal: context.signal } : {}),
                    });
                }
                let surfaceRoute = nativeFork?.strategy === 'native' && nativeFork.route !== 'open' ? nativeFork.route : null;
                if (nativeFork?.strategy === 'native' && nativeFork.route === 'open') {
                    const nativeForkOpen = await attemptNativeForkOpen({
                        ...childBirth,
                        parentSessionId,
                        parentMetadata,
                        directory,
                        forkPoint,
                        effectiveCutoffSeqInclusive,
                        draftPrompt,
                        ...(context?.signal ? { signal: context.signal } : {}),
                        requestId: forkRequestId,
                        spawnNonce: `${spawnNonce}:native-open`,
                        forkBackendResolution,
                        inheritedForkOverrides,
                        spawnSession,
                        stopSession: params.handlers.stopSession,
                        ...(params.deps?.awaitAgentSessionOpen
                            ? { awaitAgentSessionOpen: params.deps.awaitAgentSessionOpen }
                            : {}),
                    });
                    if (nativeForkOpen) {
                        if (nativeForkOpen.ok) {
                            await seedNativeVisuals(nativeForkOpen.childSessionId);
                            return { ok: true, childSessionId: nativeForkOpen.childSessionId };
                        }
                        if (requestedStrategy !== 'auto'
                            || nativeForkOpen.errorCode !== 'agent_session_fork_unavailable'
                            || nativeForkOpen.effectAttempted !== false) return nativeForkOpen;
                        surfaceRoute = nativeFork.fallback;
                    }
                }

                const maxTextChars = readReplayTextLimitFromEnv();
                const resolveExecutionSurfaces = params.resolveExecutionSurfaces
                    ?? params.sessionHostBridge.resolveExecutionSurfaces.bind(params.sessionHostBridge);
                const forkSurface = inPlaceFork ? null : (await resolveExecutionSurfaces(
                    forkBackendResolution.backendTargetV2.backendId,
                )).fork;

                if (surfaceRoute) {
                    const surfaceFork = await attemptSurfaceNativeFork({
                        route: surfaceRoute,
                        ...childBirth,
                        parentSessionId,
                        parentMetadata,
                        directory,
                        forkPoint: surfaceRoute === 'acp_latest' ? { type: 'latest' } : forkPoint,
                        effectiveCutoffSeqInclusive,
                        draftPrompt,
                        ...(context?.signal ? { signal: context.signal } : {}),
                        requestId: forkRequestId,
                        spawnNonce: `${spawnNonce}:${surfaceRoute === 'acp_latest' ? 'acp_fork_latest' : 'native'}`,
                        forkBackendResolution,
                        inheritedForkOverrides,
                        forkSurface,
                        spawnSession,
                        stopSession: params.handlers.stopSession,
                    });
                    if (surfaceFork) {
                        if (surfaceFork.ok) await seedNativeVisuals(surfaceFork.childSessionId);
                        return surfaceFork;
                    }
                    if (context?.signal?.aborted) return cancelled();
                }

                if (requestedStrategy !== 'auto' && requestedStrategy !== 'replay') {
                    return {
                        ok: false,
                        errorCode: SPAWN_SESSION_ERROR_CODES.INVALID_REQUEST,
                        errorMessage: 'Requested fork strategy is not supported',
                    };
                }

                if (context?.signal?.aborted) return cancelled();

                const replayEnabled = requester
                    ? requester.savedSecretOperationContext.readSnapshot()?.settings.sessionReplayEnabled
                    : (getActiveAccountSettingsSnapshot()?.settings.sessionReplayEnabled
                        ?? ACCOUNT_SETTING_ARTIFACTS.defaults.sessionReplayEnabled);
                if (replayEnabled === undefined) return requesterUnavailable();
                if (!isSessionReplayEnabled(replayEnabled)) {
                    return { ok: false, errorCode: 'action_disabled', errorMessage: 'disabled_by_settings', effectAttempted: false };
                }

                return await createReplayForkSession({
                    ...childBirth,
                    history,
                    parentSessionId,
                    parentMetadata,
                    directory,
                    effectiveCutoffSeqInclusive,
                    draftPrompt,
                    requestId: forkRequestId,
                    spawnNonce: `${spawnNonce}:replay`,
                    forkPointType: forkPoint.type,
                    includeCopyHistory: startsOnInstalledSignIn && isOwnServedSession(parentSession),
                    replaySummaryRunner: parsed.data.replaySummaryRunner,
                    summaryExecution: createRequesterReplaySummaryExecution(
                        parentSessionId, requester, startsOnInstalledSignIn, context?.signal,
                    ),
                    replayMaxSeedChars: parsed.data.replayMaxSeedChars,
                    maxTextChars: maxTextChars ?? undefined,
                    forkBackendResolution,
                    inheritedForkOverrides,
                    forkSurface,
                    spawnSession,
                    ...(context?.signal ? { signal: context.signal } : {}),
                    deps: params.deps,
                });
            })().catch((error: unknown): ForkLifecycleResult => {
                if (isForkRequestCancellation(context?.signal, error)) {
                    return cancelled();
                }
                throw error;
            });
            inFlightForks.set(forkSingleFlightKey, forkPromise);
            try {
                return await forkPromise;
            } finally {
                if (inFlightForks.get(forkSingleFlightKey) === forkPromise) {
                    inFlightForks.delete(forkSingleFlightKey);
                }
            }
        });
            },
        });
    };
}
