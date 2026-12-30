import { isDeepStrictEqual } from 'node:util';
import { areSameAgentRoutingIdentity } from '@happier-dev/agents/runtime/identity/routing';
import { ExternalSessionAttachRequestSchema, ExternalSessionDetachRequestSchema } from '@happier-dev/protocol/sessions/external/daemonRpcV1';
import type { ExternalSessionAttachResponse, ExternalSessionDetachResponse } from '@happier-dev/protocol';

import {
    emitExternalSessionTranscriptRefreshInvalidation,
} from '@/api/session/external/secureRefresh/emitExternalSessionTranscriptRefreshInvalidation';
import { buildExternalSessionTranscriptRefreshBinding } from '@/api/session/external/secureRefresh/resolveExternalSessionTranscriptRefreshBinding';
import {
    acquireCanonicalExternalSessionFollowLease,
    canAttemptCanonicalExternalSessionLiveFollow,
} from '@/api/session/external/leases/acquireCanonicalExternalSessionFollowLease';
import {
    resolveExternalSessionObservationLinkInput,
} from '@/api/session/external/leases/resolveExternalSessionObservationLinkInput';
import { validateExternalMachineSource } from '@/api/session/external/security/validateExternalMachineSource';
import {
    admitExternalSessionViewerLink,
    loadLinkedExternalSession,
    readExternalSessionViewerLinkCurrentness,
} from '@/api/session/external/takeover/loadLinkedExternalSession';
import { readStoredCredentials } from '@/persistence';
import { EXTERNAL_SESSIONS_INVOCATION_POLICY } from '@/session/external/agentExternalSessionsInvocation';

import {
    resolveExternalSessionAttachLeaseTtlMs,
} from './actionConfiguration';
import type { ExternalSessionActionContext } from './externalSessionActionContext';
import { resolveOccurrenceBoundExternalSessionFollowSurface } from './providerOpsResolution';
import {
    externalSessionsError,
    internalErrorResponse,
    mapExternalSessionCorridorFailureToExternalSessionsError,
} from './responseErrors';

export async function executeExternalSessionAttachAction(
    raw: unknown,
    context: ExternalSessionActionContext,
): Promise<ExternalSessionAttachResponse> {
    const parsed = ExternalSessionAttachRequestSchema.safeParse(raw);
    if (!parsed.success) return externalSessionsError('invalid_request') satisfies ExternalSessionAttachResponse;
    const credentials = await readStoredCredentials().catch(() => null);
    if (!credentials) {
        return externalSessionsError('agent_unavailable', 'not_authenticated') satisfies ExternalSessionAttachResponse;
    }
    try {
        const { sessionId, machineId, agentId, remoteSessionId, source, leaseId, acceptedTailCursor } = parsed.data;
        const expectedIdentity = { agentId, machineId, remoteSessionId, source };
        const ttlMs = resolveExternalSessionAttachLeaseTtlMs(parsed.data.ttlMs);
        if (leaseId) {
            const renewed = await context.followLeaseManager.renewViewer({
                sessionId, leaseId, ttlMs, acceptedTailCursor: acceptedTailCursor ?? null,
                matchesRequest: (expected) => areSameAgentRoutingIdentity(expected.agentId, agentId)
                    && expected.machineId === machineId
                    && expected.remoteSessionId === remoteSessionId
                    && isDeepStrictEqual(expected.source, source),
                readCurrent: (admission) => readExternalSessionViewerLinkCurrentness({
                    credentials, sessionId, admitted: admission.link, expectedIdentity: admission.expectedIdentity,
                }),
            });
            if (renewed?.kind === 'request_mismatch') {
                return externalSessionsError('invalid_request', 'linked_session_identity_mismatch');
            }
            if (renewed) return {
                ok: true, leaseId: renewed.leaseId, expiresAtMs: renewed.expiresAtMs, renewed: true,
                ...(renewed.acceptedTailCursor ? { acceptedTailCursor: renewed.acceptedTailCursor } : {}),
            };
        }
        const loaded = await loadLinkedExternalSession({
            credentials,
            sessionId,
            machineId,
            expectedIdentity,
            follow: true,
        });
        if (!loaded.ok) {
            return externalSessionsError(loaded.errorCode, loaded.error) satisfies ExternalSessionAttachResponse;
        }
        if (!loaded.session.recordedNativeSource) {
            let validatedSource: Awaited<ReturnType<typeof validateExternalMachineSource>>;
            try {
                validatedSource = await validateExternalMachineSource({
                    agentId: loaded.session.agentId,
                    source: loaded.session.source,
                    env: process.env,
                });
            } catch (error) {
                const typedFailure = mapExternalSessionCorridorFailureToExternalSessionsError(error);
                if (typedFailure) return typedFailure satisfies ExternalSessionAttachResponse;
                return internalErrorResponse('external_session_attach.validate_source', error, 'external_session_attach_failed') satisfies ExternalSessionAttachResponse;
            }
            if (!validatedSource.ok) {
                return externalSessionsError(validatedSource.errorCode ?? 'invalid_request', validatedSource.error) satisfies ExternalSessionAttachResponse;
            }
        }
        const { providerOps, resource } =
            await resolveOccurrenceBoundExternalSessionFollowSurface(
                loaded.session.agentId,
                loaded.session.linkGeneration,
                loaded.session.recordedNativeSource,
            );
        const observation = await resolveExternalSessionObservationLinkInput({
            linked: loaded.session,
            sessionId: parsed.data.sessionId,
        });
        const canObserveTranscript =
            canAttemptCanonicalExternalSessionLiveFollow({
                observation,
                resource,
                providerOps,
            });
        const attached = await context.followLeaseManager.attach({
            sessionId: parsed.data.sessionId,
            leaseId: parsed.data.leaseId,
            ttlMs,
            acceptedTailCursor: typeof parsed.data.acceptedTailCursor === 'string'
                ? parsed.data.acceptedTailCursor
                : null,
            resource,
            admission: { link: admitExternalSessionViewerLink(loaded.session), expectedIdentity },
            admittedSession: { credentials, rawSession: loaded.session.rawSession },
            requestTranscriptRefresh: context.emitExternalSessionTranscriptUpdate
                ? async (cursor, isCurrent) => {
                    if (!isCurrent()) return;
                    await emitExternalSessionTranscriptRefreshInvalidation({
                        sessionId: parsed.data.sessionId,
                        cursor,
                        isCurrent,
                        deviceLocalSecretStorage:
                            context.deviceLocalSecretStorage,
                        emitExternalSessionTranscriptUpdate:
                            context.emitExternalSessionTranscriptUpdate,
                        // The content-free wake carries this lease's admitted link.
                        // V1 readAfter loads and verifies current authority before
                        // it reads any transcript rows.
                        ...(canObserveTranscript && observation
                            ? {
                                resolveTranscriptRefreshBinding: async (input) =>
                                    input.deviceLocalSecretStorage
                                        ? buildExternalSessionTranscriptRefreshBinding({
                                            sessionId: input.sessionId,
                                            cursor: input.cursor,
                                            linked: loaded.session,
                                            observation,
                                            deviceLocalSecretStorage: input.deviceLocalSecretStorage,
                                        })
                                        : null,
                            }
                            : {}),
                    });
                }
                : undefined,
            acquireFollowLease: canObserveTranscript
                ? async (reacquisitionCursor, admittedForAttach) => await acquireCanonicalExternalSessionFollowLease({
                    sessionId: parsed.data.sessionId,
                    machineId: parsed.data.machineId,
                    linked: loaded.session,
                    ...(admittedForAttach ? { admittedForAttach } : {}),
                    resource,
                    observation: observation!,
                    providerOps,
                    initialCursor:
                        reacquisitionCursor ?? parsed.data.acceptedTailCursor ?? null,
                    maxBytes: EXTERNAL_SESSIONS_INVOCATION_POLICY.readAfterTranscript.maxSerializedBytes,
                    maxItems: EXTERNAL_SESSIONS_INVOCATION_POLICY.readAfterTranscript.maxItems,
                    observationProjection: context.observationProjection,
                    credentials,
                })
                : undefined,
        });
        return {
            ok: true,
            leaseId: attached.leaseId,
            expiresAtMs: attached.expiresAtMs,
            renewed: attached.renewed,
            ...(attached.acceptedTailCursor
                ? { acceptedTailCursor: attached.acceptedTailCursor }
                : {}),
        } satisfies ExternalSessionAttachResponse;
    } catch (error) {
        const typedFailure = mapExternalSessionCorridorFailureToExternalSessionsError(error);
        if (typedFailure) return typedFailure satisfies ExternalSessionAttachResponse;
        return internalErrorResponse('external_session_attach', error, 'external_session_attach_failed') satisfies ExternalSessionAttachResponse;
    }
}

export async function executeExternalSessionDetachAction(
    raw: unknown,
    context: ExternalSessionActionContext,
): Promise<ExternalSessionDetachResponse> {
    const parsed = ExternalSessionDetachRequestSchema.safeParse(raw);
    if (!parsed.success) return externalSessionsError('invalid_request') satisfies ExternalSessionDetachResponse;
    const detached = await context.followLeaseManager.detach({
        sessionId: parsed.data.sessionId,
        leaseId: parsed.data.leaseId,
    });
    return {
        ok: true,
        detached: detached.detached,
    } satisfies ExternalSessionDetachResponse;
}

export { executeExternalSessionFollowPolicySetAction } from './backgroundFollowAction';
