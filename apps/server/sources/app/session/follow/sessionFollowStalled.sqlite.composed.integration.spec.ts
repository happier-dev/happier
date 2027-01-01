import { randomUUID } from 'node:crypto';
import nacl from 'tweetnacl';
import { admitAccountWritePolicy, deriveAccountMachineKeyFromRecoverySecret } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { readSessionExplicitStopV1FromMetadata } from '@happier-dev/protocol/sessions/metadata/sessionExplicitStopV1';
import { registerSessionPatchRoute } from '@/app/api/routes/session/registerSessionPatchRoute';
import { captureSqlTelemetry } from '@/utils/sqlTelemetry';
import { createSignedAccountContentBinding } from '@/testkit/accountEncryption';
import { prepareSessionFollowGuestSourceKeyV1 } from '@happier-dev/protocol/sessions/follow/sessionFollowSourceKeyPreparationV1';
import { createGuestFollowPair, createSessionDataKeyCipher, openGuestFollowFixtureGrant } from './sessionFollowGuestSourceKey.testkit';
import axios, { AxiosError } from 'axios';
import { decodeBase64 } from 'privacy-kit';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { AccountSettings, AccountEncryptionCurrentnessResponse, SessionFollowPendingObservationV1,
    SessionFollowUpdateEnvelopeV1, V2SessionRecord, WorkerUpdateV1 } from '@happier-dev/protocol';
import { buildDiscussionMutationRequestBodyV1 } from '@happier-dev/protocol/discussions/api';
import { deriveSessionFollowWakeEventLocalIdV1 } from '@happier-dev/protocol/sessions/follow/sessionFollowTransportV1';
import { createDiscussion } from '@/app/discussions/mutations';
import type { SessionFollowObservePendingRequestV1 } from '@happier-dev/protocol/sessions/follow/sessionFollowTransportV1';
import { SESSION_FOLLOW_WAKE_EVENT_MESSAGE, SessionFollowAcknowledgeRequestV1Schema, SessionFollowAcknowledgeResponseV1Schema, TranscriptRawAgentEventV1Schema } from '@happier-dev/protocol';
import { ACCOUNT_STORED_CONTENT_SESSION_TURN_WAITING_PROTOCOL_VERSION } from '@happier-dev/protocol/clientCompatibility/accountStoredContentCompatibilityV1';
import { renderSessionInputContextPromptV1 } from '@happier-dev/protocol/sessions/messages/sessionInputPromptContextV1';
import { serializeFollowPolicyV1, type FollowEventV1, type FollowPolicyV1 } from '@happier-dev/protocol/sessions/follow/sessionFollowPolicyV1';
import { VOICE_TRANSCRIPT_HISTORY_SYSTEM_SESSION_TAG } from '@happier-dev/protocol/sessions/control/contract';
import { AccountVoiceFollowAcknowledgeRequestV1Schema, AccountVoiceFollowObservePendingResponseV1Schema, type AccountVoiceFollowAcknowledgeRequestV1 } from '@happier-dev/protocol/sessions/follow/accountVoiceFollowTransportV1';
import { db } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { createPresentUserSessionAccessAuthentication } from '@/app/session/access/sessionAccessAuthentication.testkit';
import { createSessionPublisherPresence, expireSessionPublisherCandidates } from '@/app/presence/sessionPublisherPresence';
import { createAuthenticatedFakeSocket, createSocketRoomDiscoveryHarness, getSocketHandler } from '@/app/api/testkit/socketHarness';
import { sessionUpdateHandler } from '@/app/api/socket/sessionUpdateHandler';
import { SESSION_FOLLOW_ACKNOWLEDGE_EVENT_V1, SESSION_FOLLOW_OBSERVE_PENDING_EVENT_V1,
    SessionFollowObservePendingResponseV1Schema, SessionFollowObserveSourceRoutesRequestV1Schema } from '@happier-dev/protocol/sessions/follow/sessionFollowTransportV1';
import { readSessionManagerInTx, setSessionManager } from '@/app/session/follow/sessionManagerService';
import { parseStoredSessionLatestTurnStatus } from '@/app/session/listing/rows';
import { readCurrentSourceSessionFollowFrontier, writeSessionFollowFrontierColumns } from '@/app/session/relations/sessionEdgeFrontier';
import { acknowledgeSessionFollowFrontierInTx, authorizeSessionFollowSourceKeyPreparer, observePendingSessionFollowForDestinationInTx,
    installSessionFollowGuestSourceKey, projectSessionFollowSourceForRunnerInTx, readSessionFollowGuestSourceKeyRecipient,
    removeSessionFollowSource, setSessionFollowSource } from './sessionFollowEdgeService';
import { acknowledgeAccountVoiceFollowInTx, observePendingAccountVoiceFollowInTx, setAccountSessionFollow } from './accountFollowService';
import { acknowledgeAdmittedSessionFollowInputInTx } from './sessionFollowEdgeService';
import { readAdmittedSessionFollowInputInTx, sessionFollowInputFrontiers } from './sessionFollowRuleProgress';
import { changeDeliveryMute } from './sessionDeliveryMuteService';
import { getAccountFollowRule, setAccountFollowRule, removeAccountFollowRule } from './accountFollowRuleService';
import { matchSessionListFilterV1, normalizeSessionListFilterV1 } from '@happier-dev/protocol/sessions/listFilter/sessionListFilterV1';
import { auth } from '@/app/auth/auth';
import { createAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { sessionPendingRoutes } from '@/app/api/routes/session/pendingRoutes';
import { registerSessionFollowRoutes } from '@/app/api/routes/session/registerSessionFollowRoutes';
import { registerSessionFollowSourceRoutes } from '@/app/api/routes/session/registerSessionFollowSourceRoutes';
import { registerSessionListingRoutes } from '@/app/api/routes/session/registerSessionListingRoutes';
import { registerSessionMessageRoutes } from '@/app/api/routes/session/registerSessionMessageRoutes';
import { registerAccountEncryptionRoutes } from '@/app/api/routes/account/registerAccountEncryptionRoutes';
import { getOrCreateServerIdentityId } from '@/app/serverIdentity/serverIdentity';
import { materializeNextPendingMessage } from '@/app/session/pending/materializeNextPendingMessage';
import { resolveAcceptedPendingDelivery, settlePendingInputAdmission } from '@/app/session/pending/pendingMessageService';
import { readStoredSessionInputAdmissionReceipt } from '@/app/session/messages/sessionInputAdmission';
import { encodePlainMachineStoredContent, MACHINE_PLAIN_DATA_KEY_MARKER } from '@happier-dev/protocol';
import type { SessionFollowInputV1 } from '@happier-dev/protocol/sessions/follow/sessionFollowInputV1';
import { SessionFollowInputV1Schema } from '@happier-dev/protocol/sessions/follow/sessionFollowInputV1';
import type { SessionFollowRuleSourceOccurrenceV1 } from '@happier-dev/protocol/sessions/follow/sessionFollowRuleOccurrenceV1';
import { buildTrustedHostSessionInputAdmissionV1, readSessionInputRequest, settleSessionInputRequestV1, settleSessionMessageProvenanceV1, withSessionInputAuthority } from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';
import { SESSION_FOLLOW_SOURCE_PROJECTION_MAX_PAGE_ROWS_V1 } from '@happier-dev/protocol/sessions/follow/sessionFollowSourceProjectionV1';
import { clearSessionExplicitStopV1FromMetadata, writeSessionExplicitStopV1ToMetadata } from '@happier-dev/protocol/sessions/metadata/sessionExplicitStopV1';
import { readSessionFollowReceiverAvailabilityChangedV1 } from '@happier-dev/protocol/changes';
import { markAccountChanged } from '@/app/changes/markAccountChanged';
import { applySessionTurnMutation } from '@/app/session/sessionWriteService';

async function publishAcceptedTurnFixture(sessionId: string, turnId: string): Promise<void> {
    await db.sessionTurn.upsert({
        where: { sessionId_turnId: { sessionId, turnId } },
        create: { sessionId, turnId, status: 'in_progress', startedAt: 1n, updatedAt: 1n },
        update: {},
    });
}

describe('session → Follow WorkerUpdate acceptance', () => {
    let harness: LightSqliteHarness;
    const cleanups: (() => void | Promise<void>)[] = [];
    beforeAll(async () => { harness = await createLightSqliteHarness({ tempDirPrefix: 'happier-follow-stalled-', initAuth: true,
        env: { HAPPIER_SQL_TELEMETRY: '1', HAPPIER_SQL_TELEMETRY_FINGERPRINTS: '1', HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional', HAPPIER_FEATURE_SESSIONS_FOLLOWING__ENABLED: 'true', HAPPIER_FEATURE_SESSIONS_CONVERSATIONS__ENABLED: 'true' } }); }, 180_000);
    afterAll(async () => { await harness?.close(); });
    afterEach(async () => {
        for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
        await db.sessionPendingMessage.deleteMany();
        await db.sessionMessage.deleteMany();
        await db.accessKey.deleteMany();
        await db.session.deleteMany();
        await db.machine.deleteMany();
        await db.account.deleteMany();
    });

    it('reopens the prepared encrypted Follow at a cold guest turn without the sender and settles it once', async () => {
        const { accountId, sourceSessionId, destinationSessionId, homeId, machine, keys, publicRecipient } = await createGuestFollowPair();
        const authentication = createPresentUserSessionAccessAuthentication({ env: {} });
        const edge = { accountId, sourceSessionId, destinationSessionId, authentication, relation: 'follower' as const };
        const principal = { kind: 'destination_runtime' as const, destinationRuntimeAccountId: accountId, authentication };
        const guestRuntime = { homeId, machineId: machine.id, accountId, installationId: publicRecipient.installationId,
            start: { id: destinationSessionId } };
        const source = await db.session.update({ where: { id: sourceSessionId }, data: {
            active: true, lastActiveAt: new Date(0), latestTurnId: 'source-turn', latestTurnStatus: 'in_progress',
        } });
        expect(await setSessionFollowSource({ ...edge, policy: { preset: 'quiet' } })).toMatchObject({ ok: true, value: { changed: true } });

        const { createSessionFollowSourceHydrator } = await vi.importActual<
            typeof import('../../../../../cli/src/agent/runtime/session/follow/sessionFollowSourceHydrator')
        >('../../../../../cli/src/agent/runtime/session/follow/sessionFollowSourceHydrator');
        const { createSessionFollowSourceMaterialResolver } = await vi.importActual<
            typeof import('../../../../../cli/src/agent/runtime/session/follow/sessionFollowSourceMaterialResolver')
        >('../../../../../cli/src/agent/runtime/session/follow/sessionFollowSourceMaterialResolver');
        const { encryptSessionPayload } = await vi.importActual<
            typeof import('../../../../../cli/src/session/transport/encryption/sessionStoredContentCodec')
        >('../../../../../cli/src/session/transport/encryption/sessionStoredContentCodec');
        const acknowledgements: Array<ReturnType<typeof acknowledgeSessionFollowFrontierInTx>> = [];
        const observe = () => inTx(tx => observePendingSessionFollowForDestinationInTx(tx, { principal, destinationSessionId }));
        const receiver = await db.session.update({ where: { id: destinationSessionId }, data: { publisherGeneration: 1n } });
        const session = {
            sessionId: destinationSessionId,
            runSessionFollowSourceRequest: async <T>({ request }: { request: () => Promise<T> }) => await request(),
            observePendingSessionFollow: async () => ({ ok: true, publisherGeneration: receiver.publisherGeneration.toString(), ...await observe() }),
            acknowledgeSessionFollow: (request: Omit<Parameters<typeof acknowledgeSessionFollowFrontierInTx>[1],
                'principal' | 'destinationSessionId' | 'expectedPublisherGeneration'> & { expectedPublisherGeneration: string }) => {
                const parsed = SessionFollowAcknowledgeRequestV1Schema.parse({ ...request, v: 1, destinationSessionId });
                if ('localInputId' in parsed) throw new Error('Expected the ordinary follower acknowledgement');
                const result = inTx(tx => acknowledgeSessionFollowFrontierInTx(tx, {
                    ...parsed, principal, expectedPublisherGeneration: BigInt(parsed.expectedPublisherGeneration),
                }));
                acknowledgements.push(result);
                return result;
            },
        };
        type HydrateObservation = ReturnType<typeof createSessionFollowSourceHydrator>;
        const { createSessionFollowContextReconciler } = await vi.importActual<{
            createSessionFollowContextReconciler: (options: {
                session: typeof session; hydrateObservation: HydrateObservation; maxFollowContextUtf8Bytes: number;
            }) => (input: { signal: AbortSignal }) => Promise<{
                updates: readonly SessionFollowUpdateEnvelopeV1[];
                workerUpdates?: readonly WorkerUpdateV1[];
                recheckAdmission: (signal: AbortSignal) => Promise<boolean>;
                acknowledgeAccepted: (input: { kind: 'admitted_input'; localInputId: string; userMessageSeq: number }) => void;
            } | null>;
        }>('../../../../../cli/src/agent/runtime/session/follow/sessionFollowContextReconciler');
        const dataKey = nacl.randomBytes(32);
        const destinationDataKey = nacl.randomBytes(32);
        const ctx = { encryptionKey: dataKey, encryptionVariant: 'dataKey' as const };
        const encrypt = (payload: unknown) => encryptSessionPayload({ ctx, payload });
        const marker = 'One encrypted update on the guest’s next turn';
        await db.sessionMessage.create({ data: { sessionId: sourceSessionId, seq: 1, localId: randomUUID(), messageRole: 'agent',
            content: { t: 'encrypted', c: encrypt({ role: 'agent', content: { type: 'codex', data: { type: 'message', message: marker } } }) },
            transcriptObservationProvenance: { kind: 'non_dependent', source: 'external' } } });
        await db.session.update({ where: { id: sourceSessionId }, data: { seq: 1, metadata: encrypt({ path: '/source' }) } });
        expect(await expireSessionPublisherCandidates({ candidates: [{ sessionId: sourceSessionId, observedFence: source.lastActiveAt }] }))
            .toMatchObject([{ status: 'expired', sessionId: sourceSessionId }]);
        expect((await observe()).observations).toMatchObject([{ relation: 'follower', observed: { turn: { id: 'source-turn', status: 'stalled' } } }]);

        const signal = new AbortController().signal;
        const reopen = () => {
            const material = createSessionFollowSourceMaterialResolver();
            cleanups.push(material.dispose);
            const hydrateObservation = vi.fn(createSessionFollowSourceHydrator({
                session,
                credentials: { token: 'guest-runtime', encryption: null },
                sourceMaterialResolver: material,
                // Simulate the daemon process carrying the admitted scope into Home, then opening with its installation identity.
                readGuestSourceProjection: async ({ projection }) => {
                    const response = await inTx(tx => projectSessionFollowSourceForRunnerInTx(tx, { principal, guestRuntime,
                        destinationSessionId, request: { ...projection, includeGuestSourceKey: true } }));
                    if (!response) return null;
                    const { guestSourceKey, ...page } = response;
                    const key = guestSourceKey && await openGuestFollowFixtureGrant({
                        grant: guestSourceKey, ...guestRuntime, sessionId: destinationSessionId,
                        installationMlDsa65PublicKey: keys.publicKey, destinationDataKey,
                    });
                    return { projection: page, ...(key ? { dataKey: key } : {}) };
                },
            }));
            return { hydrateObservation, prepare: createSessionFollowContextReconciler({ session, hydrateObservation, maxFollowContextUtf8Bytes: 8192 }) };
        };
        expect((await reopen().prepare({ signal }))?.workerUpdates ?? []).toEqual([]);

        expect(await prepareSessionFollowGuestSourceKeyV1({ ...edge, requesterAccountId: accountId, homeId, machineId: machine.id,
            sourceDataKey: dataKey, randomBytes: nacl.randomBytes, createSessionCipher: createSessionDataKeyCipher,
            openDestinationDataKey: async () => destinationDataKey.slice(), request: async request => {
                const answer = request.method === 'GET' ? await readSessionFollowGuestSourceKeyRecipient(edge)
                    : await installSessionFollowGuestSourceKey({ ...edge, write: request.body });
                return answer.ok ? answer.value : answer;
            } })).toEqual({ kind: 'prepared' });
        dataKey.fill(0);

        const cold = reopen();
        const prepared = await cold.prepare({ signal });
        if (!prepared) throw new Error('Expected the cold guest to prepare the persisted Follow');
        expect(await prepared.recheckAdmission(signal)).toBe(true);
        expect(await cold.hydrateObservation.mock.results[0]?.value).toMatchObject({
            recentMessages: [expect.objectContaining({ text: marker })],
        });
        expect(prepared.workerUpdates).toMatchObject([{ ownerState: 'stalled', workerId: sourceSessionId }]);
        expect(renderSessionInputContextPromptV1({ transformedUserText: 'Continue', sessionFollowUpdates: prepared.updates,
            workerUpdates: prepared.workerUpdates })).toContain(sourceSessionId);
        // The provider transport commits the destination's next accepted user turn before Follow acknowledges it.
        const acceptedInputId = randomUUID();
        await publishAcceptedTurnFixture(destinationSessionId, 'guest-turn');
        await db.sessionMessage.create({ data: { sessionId: destinationSessionId, seq: 1, localId: acceptedInputId,
            messageRole: 'user', acceptedTurnId: 'guest-turn', content: { t: 'encrypted', c: 'opaque accepted destination input' } } });
        prepared.acknowledgeAccepted({ kind: 'admitted_input', localInputId: acceptedInputId, userMessageSeq: 1 });
        expect(acknowledgements).toHaveLength(1);
        expect(await acknowledgements[0]).toMatchObject({ ok: true, delivered: { transcriptSeq: 1, turn: { id: 'source-turn', status: 'stalled' } } });
        expect(await reopen().prepare({ signal })).toBeNull();
    });

    async function fixture(status: 'in_progress' | 'completed' = 'in_progress', policy: FollowPolicyV1 = { preset: 'everything' }) {
        // Nearest-project Vitest resolution loads real CLI owners without
        // pulling CLI aliases into the server's TypeScript compilation.
        const { createAccountEncryptionCurrentnessFixture, createSessionRecordFixture } = await vi.importActual<{
            createAccountEncryptionCurrentnessFixture: () => AccountEncryptionCurrentnessResponse;
            createSessionRecordFixture: (input: Partial<V2SessionRecord> & { id: string }) => V2SessionRecord;
        }>('../../../../../cli/src/testkit/backends/sessionFixtures');
        const account = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
        const source = await db.session.create({ data: {
            accountId: account.id, tag: randomUUID(), encryptionMode: 'plain',
            metadata: JSON.stringify({ path: '/worker', host: 'host' }), active: true,
            lastActiveAt: new Date(0), latestTurnId: 'worker-turn', latestTurnStatus: status, seq: 1,
        } });
        const originalLocalId = randomUUID();
        await db.sessionMessage.create({ data: {
            sessionId: source.id, seq: 1, localId: originalLocalId, messageRole: 'user',
            content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'Investigate the source work' } } },
            inputAdmissionReceipt: { v: 1, issuer: 'authenticatedAccount', actorAccountId: account.id, sessionRelationship: 'owner' },
            acceptedTurnId: 'worker-turn', acceptedTurnKind: 'newTurn', turnStartWitnessId: 'worker-turn',
        } });
        const appendTurnInput = async (turnId: string) => {
            const seq = (await db.session.findUniqueOrThrow({ where: { id: source.id } })).seq + 1;
            await db.sessionMessage.create({ data: {
                sessionId: source.id, seq, localId: randomUUID(), messageRole: 'user',
                content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'Continue the investigation' } } },
                acceptedTurnId: turnId, acceptedTurnKind: 'newTurn', turnStartWitnessId: turnId,
                autonomousExchangeRootSessionId: source.id, autonomousExchangeRootLocalId: originalLocalId,
            } });
            await db.session.update({ where: { id: source.id }, data: { seq } });
        };
        const destination = await db.session.create({ data: {
            accountId: account.id, tag: randomUUID(), encryptionMode: 'plain', metadata: '{}', publisherGeneration: 1n,
        } });
        const authentication = createPresentUserSessionAccessAuthentication({ env: {} });
        const principal = { kind: 'destination_runtime' as const, destinationRuntimeAccountId: account.id, authentication };
        expect(await setSessionManager({ accountId: account.id, sessionId: source.id,
            managerSessionId: destination.id, expectedManagerSessionId: null, authentication })).toMatchObject({ ok: true });
        await db.sessionFollowEdge.update({ where: { managerSourceSessionId: source.id },
            data: { ...writeSessionFollowFrontierColumns(readCurrentSourceSessionFollowFrontier(source)), policyJson: serializeFollowPolicyV1(policy) } });
        const observe = (options?: Pick<SessionFollowObservePendingRequestV1, 'wakeAdmission' | 'inputLocalIds'>) => inTx((tx) => observePendingSessionFollowForDestinationInTx(tx, {
            principal, destinationSessionId: destination.id, includeManager: true,
            ...(options?.inputLocalIds ? { inputLocalIds: options.inputLocalIds } : {}),
            ...(options?.wakeAdmission ? { wakeAdmission: { ...options.wakeAdmission, autonomousCheckIn: { afterTurns: 5 } } } : {}),
        }));
        const acknowledgements: Array<Promise<unknown>> = [];
        const ackTransport = { attachedAtOffset: 0, retryable: false, beforeAcknowledge: async () => {} };
        // Socket and HTTP adapters are boundaries; presence, observation, hydration,
        // admission and ACK all execute their real owners against SQLite.
        const session = {
            sessionId: destination.id,
            runSessionFollowSourceRequest: async <T>({ request }: { request: () => Promise<T> }) => await request(),
            observePendingSessionFollow: async (options?: Pick<SessionFollowObservePendingRequestV1, 'wakeAdmission' | 'inputLocalIds'>) => ({ ok: true,
                publisherGeneration: (await db.session.findUniqueOrThrow({ where: { id: destination.id } })).publisherGeneration.toString(),
                ...await observe(options) }),
            acknowledgeSessionFollow: (request: Omit<Parameters<typeof acknowledgeSessionFollowFrontierInTx>[1],
                'principal' | 'destinationSessionId' | 'expectedPublisherGeneration'> & { expectedPublisherGeneration: string }): Promise<
                    Awaited<ReturnType<typeof acknowledgeSessionFollowFrontierInTx>> | ReturnType<typeof SessionFollowAcknowledgeResponseV1Schema.parse>> => {
                const parsed = SessionFollowAcknowledgeRequestV1Schema.parse({ ...request, v: 1, destinationSessionId: destination.id });
                const ack = ackTransport.beforeAcknowledge().then(() => ackTransport.retryable
                    ? SessionFollowAcknowledgeResponseV1Schema.parse({ ok: false, v: 1, error: 'retryable' })
                    : inTx((tx) => 'localInputId' in parsed
                    ? acknowledgeAdmittedSessionFollowInputInTx(tx, { principal, request: parsed })
                    : acknowledgeSessionFollowFrontierInTx(tx, {
                    ...SessionFollowAcknowledgeRequestV1Schema.parse({ ...request,
                        attachedAt: request.attachedAt === undefined ? undefined : request.attachedAt + ackTransport.attachedAtOffset,
                        v: 1, destinationSessionId: destination.id }),
                    principal, expectedPublisherGeneration: BigInt(request.expectedPublisherGeneration),
                })));
                acknowledgements.push(ack);
                return ack;
            },
        };
        const hydrationReads = { source: 0, transcript: 0 };
        const hydrateOptions = { session,
            credentials: { token: 'test', encryption: null }, deps: {
                resolveSourceTransport: async () => {
                    hydrationReads.source++;
                    const row = await db.session.findUniqueOrThrow({ where: { id: source.id } });
                    return { ok: true, sessionId: row.id, mode: 'plain', ctx: null,
                        accountEncryptionCurrentness: createAccountEncryptionCurrentnessFixture(),
                        rawSession: createSessionRecordFixture({ id: row.id, seq: row.seq, metadata: row.metadata,
                            encryptionMode: 'plain', active: row.active,
                            latestTurnStatus: parseStoredSessionLatestTurnStatus(row.latestTurnStatus), latestTurnId: row.latestTurnId,
                            createdAt: row.createdAt.getTime(), updatedAt: row.updatedAt.getTime(),
                            activeAt: row.lastActiveAt.getTime(), archivedAt: null,
                            latestTurnStatusObservedAt: row.latestTurnStatusObservedAt === null ? null : Number(row.latestTurnStatusObservedAt),
                            pendingReviewRuns: 0 }),
                    };
                },
                fetchTranscriptPage: async (query: { afterSeq?: number; beforeSeq?: number; limit: number }) => {
                    hydrationReads.transcript++;
                    return ({
                    messages: (await db.sessionMessage.findMany({ where: { sessionId: source.id,
                        seq: { gt: query.afterSeq, lt: query.beforeSeq } },
                        orderBy: { seq: query.afterSeq === undefined ? 'desc' : 'asc' }, take: query.limit }))
                        .map((row) => ({ seq: row.seq, createdAt: row.createdAt.getTime(), content: row.content })),
                    hasMore: false, nextBeforeSeq: null, nextAfterSeq: null,
                    });
                },
            },
        };
        type SourceMaterialController = import('../../../../../cli/src/agent/runtime/session/follow/sessionFollowSourceMaterialResolver').SessionFollowSourceMaterialController;
        type RunnerHydratorDeps = import('../../../../../cli/src/agent/runtime/session/follow/sessionFollowSourceHydrator').SessionFollowHydratorDeps;
        type HydratedUpdate = SessionFollowUpdateEnvelopeV1 & { workerUpdate?: WorkerUpdateV1 };
        const { createSessionFollowSourceHydrator } = await vi.importActual<{
            createSessionFollowSourceHydrator: (options: Omit<typeof hydrateOptions, 'deps'> & { deps?: RunnerHydratorDeps; sourceMaterialResolver?: SourceMaterialController }) => (input: {
                observation: SessionFollowPendingObservationV1; signal: AbortSignal;
            }) => Promise<HydratedUpdate | null>;
        }>('../../../../../cli/src/agent/runtime/session/follow/sessionFollowSourceHydrator');
        let hydrateObservation = createSessionFollowSourceHydrator(hydrateOptions);
        type PreparedContext = {
            workerUpdates?: readonly WorkerUpdateV1[];
            workerUpdateEvents?: readonly { localId: string; update: WorkerUpdateV1 }[];
            representedFollowLocalInputIds?: readonly string[];
            updates: readonly SessionFollowUpdateEnvelopeV1[];
            wakeEventLocalId?: string;
            recheckAdmission: (signal: AbortSignal) => Promise<boolean>;
            acknowledgeAccepted: (input: { kind: 'context_only_wake'; eventLocalId: string }
                | { kind: 'admitted_input'; localInputId: string; userMessageSeq: number | null }, pendingSettlement?: Promise<void>) => void;
        };
        const { createSessionFollowContextReconciler } = await vi.importActual<{
            createSessionFollowContextReconciler: (options: {
                session: typeof session; hydrateObservation: typeof hydrateObservation; maxFollowContextUtf8Bytes: number;
                sourceMaterialController?: SourceMaterialController;
            }) => (input: { signal: AbortSignal; deliveryIntent: 'wake' | 'natural'; maxFollowContextUtf8Bytes?: number;
                followDeliveries?: readonly { delivery: SessionFollowInputV1; localInputId: string; userMessageSeq: number | null }[] }) => Promise<PreparedContext | null>;
        }>('../../../../../cli/src/agent/runtime/session/follow/sessionFollowContextReconciler');
        const makeReconciler = (sourceMaterialController?: SourceMaterialController) => createSessionFollowContextReconciler({
            session, hydrateObservation, maxFollowContextUtf8Bytes: 8192, sourceMaterialController,
        });
        const reconcile = makeReconciler();
        const wake = (owner = reconcile) => owner({ signal: new AbortController().signal, deliveryIntent: 'wake' });
        const offline = () => expireSessionPublisherCandidates({ candidates: [{ sessionId: source.id, observedFence: source.lastActiveAt }] });
        const advanceTranscript = async () => {
            await db.sessionMessage.create({ data: { sessionId: source.id, seq: 2, localId: randomUUID(), messageRole: 'agent',
                content: { t: 'plain', v: { role: 'agent', content: { type: 'codex', data: { type: 'message', message: 'Still working' } } } },
                transcriptObservationProvenance: { kind: 'non_dependent', source: 'external' } } });
            await db.session.update({ where: { id: source.id }, data: { seq: 2 } });
        };
        const commitWorkerWake = async (prepared: PreparedContext) => {
            const event = prepared.workerUpdateEvents![0]!;
            // Persist the real producer's card at the transcript transport
            // boundary under its actual identity, not a fabricated Follow message.
            const seq = await db.sessionMessage.count({ where: { sessionId: destination.id } }) + 1;
            await db.sessionMessage.create({ data: { sessionId: destination.id, seq,
                localId: event.localId, messageRole: 'event',
                content: { t: 'plain', v: { role: 'agent', content: { type: 'acp', agentId: 'codex', data: {
                    id: event.localId, type: 'event',
                    data: TranscriptRawAgentEventV1Schema.parse({ type: 'worker-update', update: event.update }),
                } } } },
                transcriptObservationProvenance: { kind: 'non_dependent', source: 'external' } } });
            if (prepared.wakeEventLocalId && prepared.wakeEventLocalId !== event.localId) {
                await db.sessionMessage.create({ data: { sessionId: destination.id, seq: seq + 1,
                    localId: prepared.wakeEventLocalId, messageRole: 'event',
                    content: { t: 'plain', v: { role: 'agent', content: { type: 'event',
                        data: { type: 'message', message: SESSION_FOLLOW_WAKE_EVENT_MESSAGE } } } },
                    transcriptObservationProvenance: { kind: 'non_dependent', source: 'external' } } });
            }
        };
        const follow = async (policy: FollowPolicyV1 = { preset: 'quiet' }) => {
            expect(await setSessionFollowSource({ accountId: account.id, sourceSessionId: source.id,
                destinationSessionId: destination.id, policy, authentication })).toMatchObject({ ok: true });
        };
        const detachManager = async () => {
            expect(await setSessionManager({ accountId: account.id, sessionId: source.id,
                managerSessionId: null, expectedManagerSessionId: destination.id, authentication })).toMatchObject({ ok: true });
        };
        const acceptedPrompts: string[] = [];
        const placeDestination = async () => {
            const homeId = await getOrCreateServerIdentityId();
            const machine = await db.machine.create({ data: { id: randomUUID(), accountId: account.id, installationId: randomUUID(),
                active: true, metadata: encodePlainMachineStoredContent({}), dataEncryptionKey: decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER),
                operationProtocolCapabilities: { sessionInputAdmission: { protocolVersions: [1] } }, operationProtocolCapabilitiesRevision: 1 } });
            await db.accessKey.create({ data: { accountId: account.id, sessionId: destination.id, machineId: machine.id, data: 'opaque' } });
            await db.session.update({ where: { id: destination.id }, data: { active: true, lastActiveAt: new Date(1),
                metadata: JSON.stringify({ machineId: machine.id, path: '/receiver', host: 'host' }),
                runtimeMachineTarget: { homeId, accountId: account.id, sessionId: destination.id,
                    machineId: machine.id, installationId: machine.installationId! } } });
            return { homeId, machine };
        };
        const originals = async (usePublisherSocket = false, entry: 'receiver' | 'source' = 'receiver',
            runnerSourceDataKey?: Uint8Array, encryption: { type: 'legacy'; secret: Uint8Array } | null = null) => {
            const { homeId, machine } = await placeDestination();
            if (entry === 'source') {
                await db.accessKey.create({ data: { accountId: account.id, sessionId: source.id, machineId: machine.id, data: 'opaque' } });
                await db.session.update({ where: { id: source.id }, data: {
                    metadata: JSON.stringify({ machineId: machine.id, path: '/worker', host: 'host' }),
                    runtimeMachineTarget: { homeId, accountId: account.id, sessionId: source.id,
                        machineId: machine.id, installationId: machine.installationId! },
                } });
            }
            const presence = createSessionPublisherPresence();
            let sourceSocket: ReturnType<typeof createAuthenticatedFakeSocket> | undefined;
            if (entry === 'source') {
                sourceSocket = createAuthenticatedFakeSocket({ id: randomUUID() });
                expect(await presence.registerPublisher({ socket: sourceSocket,
                    binding: { accountId: account.id, sessionId: source.id, machineId: machine.id },
                    completeActivitySnapshot: { state: 'idle', activeCount: 0 } })).toMatchObject({ status: 'registered' });
                const registeredSourceSocket = sourceSocket;
                cleanups.push(() => presence.forgetDisconnectedPublisher({ socket: registeredSourceSocket }));
            }
            const heartbeatSourcePublisher = async () => {
                if (!sourceSocket) throw new Error('No source publisher was registered');
                expect(await presence.touchPublisher({ socket: sourceSocket })).toMatchObject({ status: 'touched' });
            };
            const binding = { accountId: account.id, sessionId: destination.id, machineId: machine.id };
            const stopPublisher = async () => {
                const captured = await presence.captureExplicitMachineStop({ binding });
                expect(captured.status).toBe('captured');
                if (captured.status !== 'captured') throw new Error('Expected current receiver publisher');
                expect(await presence.finalizeExplicitMachineStop({ target: captured.target })).toMatchObject({ status: 'closed' });
            };
            const nsp = { server: createSocketRoomDiscoveryHarness(async () => []) };
            let publisherSocket = createAuthenticatedFakeSocket({ id: randomUUID(), nsp });
            const replacePublisher = async () => {
                publisherSocket = createAuthenticatedFakeSocket({ id: randomUUID(), nsp });
                expect(await presence.registerPublisher({ socket: publisherSocket, binding,
                    completeActivitySnapshot: { state: 'idle', activeCount: 0 } })).toMatchObject({ status: 'registered' });
                sessionUpdateHandler(account.id, publisherSocket as never, { connectionType: 'session-scoped',
                    socket: publisherSocket, userId: account.id, sessionId: destination.id } as never, { presence, binding });
            };
            if (usePublisherSocket) {
                await db.machine.update({ where: { id: machine.id }, data: { operationProtocolCapabilities: {
                    sessionInputAdmission: { protocolVersions: [1] }, sessionFollow: { contextV1: true },
                } } });
                await replacePublisher();
                cleanups.push(() => presence.forgetDisconnectedPublisher({ socket: publisherSocket }));
                session.observePendingSessionFollow = async options => {
                    let response: unknown;
                    await getSocketHandler(publisherSocket, SESSION_FOLLOW_OBSERVE_PENDING_EVENT_V1)({ v: 1,
                        sessionId: destination.id, includeManager: true, supportsWakeAdmission: true,
                        ...(options?.inputLocalIds ? { inputLocalIds: options.inputLocalIds } : {}),
                        ...(options?.wakeAdmission ? { wakeAdmission: options.wakeAdmission } : {}) },
                    (value: unknown) => { response = value; });
                    const result = SessionFollowObservePendingResponseV1Schema.parse(response);
                    if (!result.ok) throw new Error(`Follow observation refused: ${result.error}`);
                    return result;
                };
                session.acknowledgeSessionFollow = request => {
                    const ack = (async () => {
                        let response: unknown;
                        await getSocketHandler(publisherSocket, SESSION_FOLLOW_ACKNOWLEDGE_EVENT_V1)(
                            { ...request, v: 1, destinationSessionId: destination.id },
                            (value: unknown) => { response = value; });
                        return SessionFollowAcknowledgeResponseV1Schema.parse(response);
                    })();
                    acknowledgements.push(ack);
                    return ack;
                };
            }
            const app = createAuthenticatedTestApp({ authentication: 'real' });
            const requests: { url: string; status: number; followRequestId?: string }[] = [];
            const admissionFault = { originalSeq: null as number | null, boundary: 'admission' as 'admission' | 'routes',
                timeoutAfterCommitSeq: null as number | null };
            const routeReadBarrier: { beforeRead?: () => Promise<void> } = {};
            const admissionBoundary: { beforeWrite?: (delivery: SessionFollowInputV1) => Promise<void> } = {};
            app.addHook('preHandler', async (request, reply) => {
                if (request.method === 'POST' && request.url === `/v2/sessions/${source.id}/follows/occurrence-routes`) {
                    await routeReadBarrier.beforeRead?.();
                }
                const body = request.body;
                const delivery = body && typeof body === 'object' && 'followDeliveryV1' in body
                    ? SessionFollowInputV1Schema.safeParse(body.followDeliveryV1) : null;
                const routes = admissionFault.boundary === 'routes' ? SessionFollowObserveSourceRoutesRequestV1Schema.safeParse(body) : null;
                const seq = admissionFault.boundary === 'admission'
                    ? delivery?.success && 'sourceMessage' in delivery.data.original ? delivery.data.original.sourceMessage.seq : undefined
                    : routes?.success ? routes.data.sourceMessage?.seq : undefined;
                if (delivery?.success) await admissionBoundary.beforeWrite?.(delivery.data);
                if (seq === admissionFault.originalSeq) {
                    return reply.code(503).send({ error: 'test_transport_unavailable' });
                }
            });
            app.addHook('onResponse', async (request, reply) => {
                const body = request.body;
                const delivery = body && typeof body === 'object' && 'followDeliveryV1' in body
                    ? SessionFollowInputV1Schema.safeParse(body.followDeliveryV1) : null;
                const original = delivery?.success && 'sourceRequests' in delivery.data.original
                    ? delivery.data.original.sourceRequests.requests[0] : undefined;
                requests.push({ url: request.url, status: reply.statusCode,
                    ...(original ? { followRequestId: original.requestId } : {}) });
            });
            sessionPendingRoutes(app);
            registerSessionPatchRoute(app);
            registerSessionFollowRoutes(app);
            registerSessionFollowSourceRoutes(app);
            registerSessionListingRoutes(app);
            registerSessionMessageRoutes(app);
            registerAccountEncryptionRoutes(app);
            await app.ready();
            cleanups.push(() => app.close());
            const { installAxiosFastifyAdapter } = await vi.importActual<{
                installAxiosFastifyAdapter(input: { app: typeof app; origin: string }): () => void;
            }>('../../../../../cli/src/testkit/http/axiosAdapter');
            cleanups.push(installAxiosFastifyAdapter({ app, origin: 'http://original-follow.test' }));
            const httpAdapter = axios.getAdapter(axios.defaults.adapter);
            const admissionOutcomes: { seq: number; status: number; code?: string }[] = [];
            axios.defaults.adapter = async config => {
                const response = await httpAdapter(config);
                if (config.method === 'post' && new URL(config.url!).pathname === `/v2/sessions/${destination.id}/pending`) {
                    const body: unknown = typeof config.data === 'string' ? JSON.parse(config.data) : config.data;
                    const delivery = body && typeof body === 'object' && 'followDeliveryV1' in body
                        ? SessionFollowInputV1Schema.safeParse(body.followDeliveryV1) : null;
                    if (delivery?.success && 'sourceMessage' in delivery.data.original) {
                        admissionOutcomes.push({ seq: delivery.data.original.sourceMessage.seq, status: response.status,
                            ...(typeof response.data?.admissionRejectionCode === 'string' ? { code: response.data.admissionRejectionCode } : {}) });
                    }
                    if (delivery?.success && 'sourceMessage' in delivery.data.original
                        && delivery.data.original.sourceMessage.seq === admissionFault.timeoutAfterCommitSeq) {
                        // The HTTP reply is lost after the real Pending transaction commits.
                        throw new AxiosError('Test admission reply deadline', 'ECONNABORTED', config);
                    }
                }
                return response;
            };
            const token = await auth.createToken(account.id, undefined, { signIn: { none: "readiness" }, kind: 'account', authority: 'present_user' });
            const { runWithServerHttpBaseUrl } = await vi.importActual<{
                runWithServerHttpBaseUrl: <T>(origin: string, run: () => Promise<T>) => Promise<T>;
            }>('../../../../../cli/src/api/client/serverHttpBaseUrl');
            const credentials = { token, encryption };
            session.runSessionFollowSourceRequest = ({ request }) => runWithServerHttpBaseUrl('http://original-follow.test', request);
            // Original hydration uses the same real authenticated source reads
            // as the dispatcher. Only the HTTP carrier is adapted to Fastify.
            let sourceMaterialController: SourceMaterialController | undefined;
            if (runnerSourceDataKey) {
                const { createSessionFollowSourceMaterialResolver } = await vi.importActual<
                    typeof import('../../../../../cli/src/agent/runtime/session/follow/sessionFollowSourceMaterialResolver')
                >('../../../../../cli/src/agent/runtime/session/follow/sessionFollowSourceMaterialResolver');
                const { encryptSessionPayload } = await vi.importActual<
                    typeof import('../../../../../cli/src/session/transport/encryption/sessionStoredContentCodec')
                >('../../../../../cli/src/session/transport/encryption/sessionStoredContentCodec');
                const { fetchSessionFollowSourceProjection } = await vi.importActual<
                    typeof import('../../../../../cli/src/session/transport/http/sessionFollowSourceProjectionHttp')
                >('../../../../../cli/src/session/transport/http/sessionFollowSourceProjectionHttp');
                sourceMaterialController = createSessionFollowSourceMaterialResolver();
                sourceMaterialController.installPreparedDataKey({ sourceSessionId: source.id, dataKey: runnerSourceDataKey });
                cleanups.push(sourceMaterialController.dispose);
                const ctx = { encryptionKey: runnerSourceDataKey, encryptionVariant: 'dataKey' as const };
                const encrypt = (payload: unknown) => encryptSessionPayload({ ctx, payload });
                hydrateObservation = createSessionFollowSourceHydrator({ session, credentials: { token, encryption: null },
                    sourceMaterialResolver: sourceMaterialController, deps: {
                        fetchRunnerSourceProjection: async request => {
                            // Keep the real Home's grant, route and transcript selection. The
                            // external Runner read returns those bytes as E2EE source content.
                            const projection = await fetchSessionFollowSourceProjection(request);
                            if (!projection) return null;
                            return { ...projection,
                                source: { ...projection.source, encryptionMode: 'e2ee',
                                    metadata: projection.source.metadata === null ? null : encrypt(JSON.parse(projection.source.metadata)) },
                                messages: projection.messages.map(row => ({ ...row, content: row.content.t === 'plain'
                                    ? { t: 'encrypted', c: encrypt(row.content.v) } : row.content })),
                            };
                        },
                    } });
            } else {
                hydrateObservation = createSessionFollowSourceHydrator({ session, credentials });
            }
            const { createSessionFollowOccurrenceDispatcher } = await vi.importActual<
                typeof import('../../../../../cli/src/agent/runtime/session/follow/sessionFollowOccurrenceDispatcher')
            >('../../../../../cli/src/agent/runtime/session/follow/sessionFollowOccurrenceDispatcher');
            const { createAccountSessionFollowRuleCache } = await vi.importActual<
                typeof import('../../../../../cli/src/agent/runtime/session/follow/accountSessionFollowRuleCache')
            >('../../../../../cli/src/agent/runtime/session/follow/accountSessionFollowRuleCache');
            const { createRequesterCurrentnessSocketHarness } = await vi.importActual<{
                createRequesterCurrentnessSocketHarness(): Promise<{ close(): Promise<void> }>;
            }>('../../../../../cli/src/testkit/backends/requesterCurrentnessSocketHarness');
            // BK1's Account cache requires a real live observation. Redirect
            // only its Socket.IO endpoint; currentness and rule reads stay real.
            const currentnessChannel = await createRequesterCurrentnessSocketHarness();
            cleanups.push(() => currentnessChannel.close());
            const lifetime = new AbortController();
            const rulesCache = createAccountSessionFollowRuleCache({ accountId: account.id, credentials,
                serverHttpBaseUrl: 'http://original-follow.test', signal: lifetime.signal,
                isCurrent: async () => true, subscribeInvalidation: () => () => {} });
            cleanups.push(() => { lifetime.abort(); rulesCache.dispose(); });
            const dispatcher: ReturnType<typeof createSessionFollowOccurrenceDispatcher> = createSessionFollowOccurrenceDispatcher({
                accountId: account.id, credentials,
                serverId: homeId, serverHttpBaseUrl: 'http://original-follow.test', machineId: machine.id,
                installationId: machine.installationId!, signal: new AbortController().signal, isCurrent: async () => true,
                isPersonalCurrent: () => false,
                rulesCache,
                dispatchReceiverRange: async (request, publisher) => { await dispatcher.dispatchReceiverRange(request, publisher); },
                subscribeInvalidation: () => () => {}, resolveSourceKeyContext: async () => null, dispatchPersonal: async () => {} });
            cleanups.push(() => dispatcher.dispose());
            const deliveries: { delivery: SessionFollowInputV1; localInputId: string; userMessageSeq: number | null }[] = [];
            // Match the real host's request-lifetime owner. Tests which replace
            // that host must explicitly restart it instead of dropping custody
            // at every preparation boundary.
            let originalReconcile = makeReconciler(sourceMaterialController);
            const restart = () => { originalReconcile = makeReconciler(sourceMaterialController); };
            const dispatchReceiverPending = async (observations?: SessionFollowPendingObservationV1[]) => dispatcher.dispatchReceiverRange({
                observations: (observations ?? (await observe()).observations).filter(row => 'sourceSessionId' in row),
                destinationSessionId: destination.id,
            });
            const sourceListeners = new Set<(sessionId: string | null, receiver?: true, availabilityChanged?: boolean) => void>();
            let requesterCurrent = true;
            const { createRequesterSessionFollowSourceReconciliation } = await vi.importActual<{
                createRequesterSessionFollowSourceReconciliation(input: { bootstrap: {
                    getBoundSessionId(): string;
                    subscribeSessionFollowSources(listener: (sessionId: string | null, receiver?: true, availabilityChanged?: boolean) => void): () => void;
                }; sessionFollowRuleCache: typeof rulesCache; isCurrent: () => Promise<boolean> }): {
                    bind(reconcile: (sessionId: string | null) => Promise<void>, signal: AbortSignal): void;
                    dispose(): void;
                };
            }>('../../../../../cli/src/daemon/sessionEncryption/requesterSessionFollowSourceReconciliation');
            const recovery = createRequesterSessionFollowSourceReconciliation({ bootstrap: {
                getBoundSessionId: () => destination.id,
                subscribeSessionFollowSources: listener => { sourceListeners.add(listener); return () => { sourceListeners.delete(listener); }; },
            }, sessionFollowRuleCache: rulesCache, isCurrent: async () => requesterCurrent });
            const recoveries: Promise<unknown>[] = [];
            recovery.bind(async sourceSessionId => {
                const work = dispatcher.dispatchReceiverRange({ destinationSessionId: destination.id,
                    observations: (await observe()).observations.filter(observation => !sourceSessionId || observation.sourceSessionId === sourceSessionId) });
                recoveries.push(work);
                await work;
            }, lifetime.signal);
            cleanups.push(async () => { recovery.dispose(); await Promise.allSettled(recoveries); });
            const sourceChanged = (sessionId: string | null, current = true, receiver?: true, availabilityChanged?: boolean) => {
                requesterCurrent = current;
                for (const listener of sourceListeners) listener(sessionId, receiver, receiver ? false : availabilityChanged);
            };
            const dispatchPending = async () => {
                if (entry === 'receiver') return dispatchReceiverPending();
                const { readCommittedSessionFollowSourceOccurrence } = await vi.importActual<{
                    readCommittedSessionFollowSourceOccurrence(input: {
                        sourceSessionId: string; serverId: string; ownerAccountId: string; origin: null;
                        row: unknown; mode: 'plain'; ctx: null;
                    }): { status: 'occurrence'; occurrence: Omit<Extract<SessionFollowRuleSourceOccurrenceV1,
                        { sourceMessage: unknown }>, 'sourcePublisher'> } | { status: 'not_semantic' | 'unavailable' };
                }>('../../../../../cli/src/agent/runtime/session/follow/sessionFollowRuleSourceEvidence');
                const { fetchEncryptedTranscriptMessagesPage } = await vi.importActual<{
                    fetchEncryptedTranscriptMessagesPage(input: { token: string; sessionId: string; afterSeq: number; limit: number }):
                        Promise<{ messages: readonly unknown[]; hasMore: boolean }>;
                }>('../../../../../cli/src/session/replay/fetchEncryptedTranscriptMessages');
                const currentSource = await db.session.findUniqueOrThrow({ where: { id: source.id } });
                const page = await runWithServerHttpBaseUrl('http://original-follow.test', () => fetchEncryptedTranscriptMessagesPage({
                    token, sessionId: source.id, afterSeq: 0, limit: SESSION_FOLLOW_SOURCE_PROJECTION_MAX_PAGE_ROWS_V1,
                }));
                expect(page.hasMore).toBe(false);
                // Each persisted source original notifies the source daemon independently.
                // An earlier failed Pending POST must not let a later notification skip it.
                for (const row of page.messages) {
                    const read = readCommittedSessionFollowSourceOccurrence({ sourceSessionId: source.id, serverId: homeId,
                        ownerAccountId: account.id, origin: null, row, mode: 'plain', ctx: null });
                    if (read.status !== 'occurrence') continue;
                    await dispatcher.dispatch({ ...read.occurrence, sourcePublisher: { machineId: machine.id,
                        publisherGeneration: currentSource.publisherGeneration.toString(), committedFenceMs: currentSource.lastActiveAt.getTime() } });
                }
            };
            const prepare = async (intent: 'natural' | 'wake', maxFollowContextUtf8Bytes?: number, collectRetainedContext = false,
                recovery: 'configured' | 'receiver' | 'admitted' = 'configured', retainWake = false) => {
                if (recovery === 'receiver') await dispatchReceiverPending();
                else if (recovery === 'configured') await dispatchPending();
                for (;;) {
                    const retained = collectRetainedContext ? await db.sessionPendingMessage.findMany({
                        where: { sessionId: destination.id, localId: { in: deliveries
                            .filter(row => retainWake || row.delivery.delivery === 'next_turn').map(row => row.localInputId) } },
                        select: { localId: true },
                    }) : [];
                    const materialized = await materializeNextPendingMessage({ actorUserId: account.id, sessionId: destination.id,
                        publisherAuthority: { accountId: account.id, sessionId: destination.id, machineId: machine.id,
                            committedFence: (await db.session.findUniqueOrThrow({ where: { id: destination.id } })).lastActiveAt },
                        deliveryState: 'provider', deliveryTiming: 'after_foreground_ready', foregroundState: 'ready',
                        ...(retained.length ? { retainedContext: { localIds: retained.map(row => row.localId) } } : {}) });
                    expect(materialized).toMatchObject({ ok: true });
                    if (materialized.ok && materialized.didMaterialize) {
                        const message = materialized.message;
                        const receipt = readStoredSessionInputAdmissionReceipt(message.inputAdmissionReceipt);
                        if (!receipt?.followDeliveryV1 || !message.localId) throw new Error('Expected admitted original custody');
                        if (!deliveries.some(row => row.localInputId === message.localId)) {
                            deliveries.push({ delivery: receipt.followDeliveryV1, localInputId: message.localId, userMessageSeq: message.seq });
                        } else break;
                    }
                    if (!collectRetainedContext || !materialized.ok || !materialized.didMaterialize) break;
                }
                const unsettled = [];
                for (const delivery of deliveries) {
                    const row = await db.sessionMessage.findUnique({ where: { sessionId_localId: {
                        sessionId: destination.id, localId: delivery.localInputId } } });
                    if (!row?.acceptedTurnId) unsettled.push(delivery);
                }
                const prepared = await originalReconcile({ signal: new AbortController().signal, deliveryIntent: intent,
                    followDeliveries: unsettled, ...(maxFollowContextUtf8Bytes === undefined ? {} : { maxFollowContextUtf8Bytes }) });
                return prepared;
            };
            const settleAcceptance = async (localId: string) => {
                await publishAcceptedTurnFixture(destination.id, 'receiver-turn');
                const settlement = await resolveAcceptedPendingDelivery({ actorUserId: account.id, sessionId: destination.id,
                    publisherAuthority: { accountId: account.id, sessionId: destination.id, machineId: machine.id,
                        committedFence: (await db.session.findUniqueOrThrow({ where: { id: destination.id } })).lastActiveAt },
                    localId, acceptedTurn: { kind: 'followUp', turnId: 'receiver-turn' },
                    acceptedDelivery: { t: 'plain', v: { v: 1, acceptedAtMs: 1, delivery: { kind: 'followUp', turnId: 'receiver-turn' } } } });
                expect(settlement, JSON.stringify(settlement)).toMatchObject({ ok: true, didResolve: true });
            };
            const { createSessionProviderInputOutcomeNormalizer } = await vi.importActual<{
                createSessionProviderInputOutcomeNormalizer(input: {
                    getTarget(): { sessionId: string; hasPendingProviderInput(localId: string): boolean;
                        observeProviderInputSettlement(outcome: { localId: string }): Promise<boolean> };
                    observeAcceptedEffect(localId: string, pendingSettlement?: Promise<void>): void;
                }): (outcome: { type: 'input-accepted'; localId: string; userMessageSeq: number | null;
                    delivery: { kind: 'followUp'; turnId: string } }) => void;
            }>('@happier-dev/agent-session-host/providerInputOutcome');
            const acceptNative = (prepared: PreparedContext, beforeSettlement = Promise.resolve()) => {
                acceptedPrompts.push(renderSessionInputContextPromptV1({ transformedUserText: '',
                    sessionFollowUpdates: prepared.updates, workerUpdates: prepared.workerUpdates }));
                const settlements: Promise<boolean>[] = [];
                const observe = createSessionProviderInputOutcomeNormalizer({
                    getTarget: () => ({ sessionId: destination.id, hasPendingProviderInput: localId => deliveries.some(row => row.localInputId === localId),
                        observeProviderInputSettlement: ({ localId }) => {
                            const settlement = beforeSettlement.then(() => settleAcceptance(localId)).then(() => false);
                            settlements.push(settlement);
                            return settlement;
                        } }),
                    observeAcceptedEffect: (localId, pendingSettlement) => prepared.acknowledgeAccepted({ kind: 'admitted_input', localInputId: localId,
                        userMessageSeq: deliveries.find(row => row.localInputId === localId)!.userMessageSeq }, pendingSettlement),
                });
                for (const localId of prepared.representedFollowLocalInputIds ?? []) observe({ type: 'input-accepted', localId,
                    userMessageSeq: deliveries.find(row => row.localInputId === localId)!.userMessageSeq,
                    delivery: { kind: 'followUp', turnId: 'receiver-turn' } });
                return Promise.all(settlements);
            };
            const accept = async (prepared: PreparedContext) => {
                expect(await prepared.recheckAdmission(new AbortController().signal)).toBe(true);
                acceptedPrompts.push(renderSessionInputContextPromptV1({ transformedUserText: '',
                    sessionFollowUpdates: prepared.updates, workerUpdates: prepared.workerUpdates }));
                const before = acknowledgements.length;
                for (const localId of prepared.representedFollowLocalInputIds ?? []) {
                    const delivery = deliveries.find(row => row.localInputId === localId)!;
                    await settleAcceptance(localId);
                    prepared.acknowledgeAccepted({ kind: 'admitted_input', localInputId: localId, userMessageSeq: delivery.userMessageSeq });
                }
                await vi.waitFor(() => expect(acknowledgements.length).toBe(before + (prepared.representedFollowLocalInputIds?.length ?? 0)));
                await Promise.allSettled(acknowledgements);
            };
            return { prepare, accept, acceptNative, settleAcceptance, replacePublisher, stopPublisher, deliveries, restart, dispatchPending, machine,
                dispatchReceiverPending, admissionFault, admissionOutcomes, routeReadBarrier, heartbeatSourcePublisher,
                admissionBoundary,
                sourceMaterialController,
                requests, rulesCache, sourceChanged, recoveries, dispatchOccurrence: dispatcher.dispatch,
                dispatchReceiverRange: dispatcher.dispatchReceiverRange, credentials, presence,
                atHome: <T>(run: () => Promise<T>) => runWithServerHttpBaseUrl('http://original-follow.test', run) };
        };
        const recordTerminalTurn = async (turnId: string, status: 'completed' | 'failed' | 'cancelled',
            anchors?: { startSeqInclusive?: number; endSeqInclusive?: number; finalAssistantMessageSeq?: number }) => {
            const terminalAt = BigInt(Date.now());
            await db.sessionTurn.upsert({ where: { sessionId_turnId: { sessionId: source.id, turnId } },
                create: { sessionId: source.id, turnId, status, startedAt: terminalAt, updatedAt: terminalAt, terminalAt,
                    ...(anchors ? { transcriptAnchorsJson: JSON.stringify(anchors) } : {}) },
                update: { status, updatedAt: terminalAt, terminalAt,
                    ...(anchors ? { transcriptAnchorsJson: JSON.stringify(anchors) } : {}) } });
            await db.session.update({ where: { id: source.id }, data: { latestTurnId: turnId, latestTurnStatus: status } });
        };
        const appendReply = async (text: string, turnId: string, terminal = true) => {
            await appendTurnInput(turnId);
            const seq = (await db.session.findUniqueOrThrow({ where: { id: source.id } })).seq + 1;
            await db.sessionMessage.create({ data: { sessionId: source.id, seq, localId: randomUUID(), messageRole: 'agent',
                content: { t: 'plain', v: { role: 'agent', content: { type: 'codex', data: { type: 'message', message: text } } } },
                transcriptObservationProvenance: { kind: 'non_dependent', source: 'external' } } });
            await db.session.update({ where: { id: source.id }, data: { seq, latestTurnId: turnId,
                latestTurnStatus: terminal ? 'completed' : 'in_progress' } });
            if (terminal) await recordTerminalTurn(turnId, 'completed', { startSeqInclusive: seq - 1, endSeqInclusive: seq, finalAssistantMessageSeq: seq });
            return seq;
        };
        const appendReport = async (summary: string, deliverables?: WorkerUpdateV1['deliverables']) => {
            const seq = (await db.session.findUniqueOrThrow({ where: { id: source.id } })).seq + 1;
            const localId = randomUUID();
            await db.sessionMessage.create({ data: { sessionId: source.id, seq, localId, messageRole: 'event',
                content: { t: 'plain', v: { role: 'agent', content: { type: 'event', id: localId,
                    data: TranscriptRawAgentEventV1Schema.parse({ type: 'worker-report', summary,
                        deliverables: deliverables ?? [{ kind: 'workspace_file', sessionId: source.id, path: `report-${seq}.md` }] }) } } },
                transcriptObservationProvenance: { kind: 'non_dependent', source: 'external' } } });
            await db.session.update({ where: { id: source.id }, data: { seq } });
            return seq;
        };
        return { account, authentication, hydrateOptions, hydrationReads, source, destination, observe, wake, makeReconciler, offline, acknowledgements, advanceTranscript, placeDestination,
            commitWorkerWake, ackTransport, follow, detachManager, originals, appendReply, appendReport, appendTurnInput, recordTerminalTurn, acceptedPrompts };
    }

    async function stoppedFollowNotices(mode: 'plain' | 'e2ee') {
        const f = await fixture();
        const secret = nacl.randomBytes(32);
        const home = await f.originals(true, 'receiver', undefined, mode === 'e2ee' ? { type: 'legacy', secret } : null);
        const { credentials } = home;
        const { buildSessionMetadataEnvelopeCreateFields } = await vi.importActual<
            typeof import('../../../../../cli/src/session/metadata/buildSessionMetadataEnvelopeCreateFields')
        >('../../../../../cli/src/session/metadata/buildSessionMetadataEnvelopeCreateFields');
        const { createTestMetadata } = await vi.importActual<
            typeof import('../../../../../cli/src/testkit/backends/sessionMetadata')
        >('../../../../../cli/src/testkit/backends/sessionMetadata');
        const { resolvePersistedConnectedServiceSwitchSessionState } = await vi.importActual<
            typeof import('../../../../../cli/src/daemon/connectedServices/sessionAuthSwitch/persistedState')
        >('../../../../../cli/src/daemon/connectedServices/sessionAuthSwitch/persistedState');
        const { recordSessionStopIntent, clearSessionExplicitStopIntentAfterResume } = await vi.importActual<
            typeof import('../../../../../cli/src/session/services/sessionExplicitStopIntent')
        >('../../../../../cli/src/session/services/sessionExplicitStopIntent');
        const { stageObservedExit } = await vi.importActual<
            typeof import('../../../../../cli/src/daemon/sessions/stageObservedExit')
        >('../../../../../cli/src/daemon/sessions/stageObservedExit');
        const { encryptSessionPayload, sealSessionMessageContent } = await vi.importActual<
            typeof import('../../../../../cli/src/session/transport/encryption/sessionStoredContentCodec')
        >('../../../../../cli/src/session/transport/encryption/sessionStoredContentCodec');
        const homeId = await getOrCreateServerIdentityId();
        const placement = { homeId, accountId: f.account.id, machineId: home.machine.id, installationId: home.machine.installationId! };
        const binding = (sessionId: string) => ({ accountId: f.account.id, sessionId, machineId: home.machine.id });
        const ctx = { encryptionKey: secret, encryptionVariant: 'legacy' as const };
        const layout = buildSessionMetadataEnvelopeCreateFields({
            writePolicy: admitAccountWritePolicy({ mode, accountScopedWriteV2At: null }),
            credentials, accountEncryptionMode: mode,
            ...(mode === 'plain' ? { storedContentMode: mode } : { storedContentMode: mode, ...ctx }),
            metadata: createTestMetadata({ machineId: home.machine.id }), agentState: null,
        });
        const layoutData = {
            encryptionMode: mode, metadataLayoutVersion: layout.metadataLayoutVersion,
            metadata: layout.sharedMetadata.ciphertext, ownerMetadata: JSON.stringify(layout.ownerMetadata),
            agentState: layout.agentState,
        };
        await db.account.update({ where: { id: f.account.id }, data: {
            encryptionMode: mode,
            ...(mode === 'e2ee' ? createSignedAccountContentBinding(
                nacl.box.keyPair.fromSecretKey(deriveAccountMachineKeyFromRecoverySecret(secret)).publicKey,
                nacl.sign.keyPair.fromSeed(secret),
            ) : {}),
        } });
        await db.session.update({ where: { id: f.destination.id }, data: layoutData });
        await db.session.update({ where: { id: f.source.id }, data: {
            ...layoutData, latestTurnId: null, latestTurnStatus: null,
            runtimeMachineTarget: { ...placement, sessionId: f.source.id },
        } });
        if (mode === 'e2ee') {
            await db.machine.update({ where: { id: home.machine.id }, data: {
                metadata: encryptSessionPayload({ ctx, payload: {} }), dataEncryptionKey: null,
            } });
            await db.sessionMessage.updateMany({ where: { sessionId: f.source.id }, data: {
                content: sealSessionMessageContent({ mode, ctx,
                    payload: { role: 'user', content: { type: 'text', text: 'Investigate the source work' } } }),
            } });
        }

        function apply(mutation: Parameters<typeof applySessionTurnMutation>[0]['mutation']) {
            return applySessionTurnMutation({ actorUserId: f.account.id, authentication: f.authentication, mutation });
        }
        let observedAt = Date.now();
        async function startPublisher(sessionId: string) {
            const socket = createAuthenticatedFakeSocket({ id: randomUUID(),
                nsp: { server: createSocketRoomDiscoveryHarness(async () => []) } });
            const publisherBinding = binding(sessionId);
            const registered = await home.presence.registerPublisher({ socket, binding: publisherBinding,
                completeActivitySnapshot: { state: 'idle', activeCount: 0 } });
            if (registered.status !== 'registered') throw new Error(`Fixture publisher registration failed: ${registered.reason}`);
            cleanups.push(() => home.presence.forgetDisconnectedPublisher({ socket }));
            sessionUpdateHandler(f.account.id, socket as never, { connectionType: 'session-scoped',
                socket, userId: f.account.id, sessionId } as never, { presence: home.presence, binding: publisherBinding });
            return async (action: 'begin' | 'complete', turnId: string) => {
                let response: unknown;
                await getSocketHandler(socket, 'session-turn-mutation')({
                    v: 1, action, sessionId, turnId, mutationId: randomUUID(), observedAt: ++observedAt,
                }, (value: unknown) => { response = value; });
                expect(response).toMatchObject({ result: 'success', applied: true });
            };
        }
        async function addWorker(manager: boolean) {
            const worker = await db.session.create({ data: {
                ...layoutData, accountId: f.account.id, tag: randomUUID(),
            } });
            await db.session.update({ where: { id: worker.id }, data: {
                runtimeMachineTarget: { ...placement, sessionId: worker.id },
            } });
            if (manager) {
                expect(await setSessionManager({
                    accountId: f.account.id, sessionId: worker.id, managerSessionId: f.destination.id,
                    expectedManagerSessionId: null, authentication: f.authentication,
                })).toMatchObject({ ok: true });
                await db.sessionFollowEdge.update({ where: { managerSourceSessionId: worker.id },
                    data: { policyJson: serializeFollowPolicyV1({ preset: 'everything' }) } });
            }
            return worker.id;
        }
        async function publish(sessionId: string) {
            await db.accessKey.create({ data: { ...binding(sessionId), data: 'opaque' } });
            return startPublisher(sessionId);
        }
        async function addFollower() {
            const id = await addWorker(false);
            expect(await setSessionFollowSource({
                accountId: f.account.id, sourceSessionId: f.source.id, destinationSessionId: id,
                policy: { preset: 'everything' }, authentication: f.authentication,
            })).toMatchObject({ ok: true });
            await publish(id);
            return id;
        }
        async function readSession(sessionId: string) {
            const state = await home.atHome(() => resolvePersistedConnectedServiceSwitchSessionState({
                token: credentials.token, credentials, sessionId,
            }));
            if (!state.rawSession || !state.metadata) throw new Error('Expected the Home Session and opened owner metadata');
            return { rawSession: state.rawSession, metadata: state.metadata };
        }
        async function stop(sessionId: string) {
            const { rawSession } = await readSession(sessionId);
            await home.atHome(() => recordSessionStopIntent({ credentials, rawSession, sessionId, stopIntent: 'explicit_stop' }));
            const capture = await home.presence.captureExplicitMachineStop({ binding: binding(sessionId) });
            if (capture.status !== 'captured') throw new Error(`Stop capture failed: ${capture.status}`);
            expect(await home.presence.finalizeExplicitMachineStop({ target: capture.target })).toMatchObject({ status: 'closed' });
        }
        async function goOn(sessionId: string) {
            const { metadata } = await readSession(sessionId);
            expect(readSessionExplicitStopV1FromMetadata(metadata)).toMatchObject({ cause: 'explicit_stop' });
            const mutate = await startPublisher(sessionId);
            await home.atHome(() => clearSessionExplicitStopIntentAfterResume({ credentials, sessionId, metadata }));
            expect(readSessionExplicitStopV1FromMetadata((await readSession(sessionId)).metadata)).toBeNull();
            return mutate;
        }
        async function dispatch(destinationSessionId: string, sourceSessionId: string) {
            const { observations } = await inTx(tx => observePendingSessionFollowForDestinationInTx(tx, {
                principal: { kind: 'destination_runtime', destinationRuntimeAccountId: f.account.id,
                    authentication: f.authentication }, destinationSessionId, includeManager: true,
            }));
            await home.dispatchReceiverRange({ destinationSessionId, sourceSessionId,
                observations: observations.filter(row => 'sourceSessionId' in row && row.sourceSessionId === sourceSessionId) });
        }
        async function fail(sessionId: string, turnId: string) {
            await stageObservedExit({
                trackedSession: { pid: 2835242, happySessionId: sessionId, activeTurnId: turnId },
                hostLost: true, observedAt: ++observedAt,
                enqueueExactTurnEnd: async mutation => {
                    await expect(apply(mutation)).resolves.toMatchObject({ ok: true, didApply: true });
                },
                releaseMarkerEvidence: async () => {},
            });
        }
        const queued = async (sessionId: string) => (await db.sessionPendingMessage.findMany({
            where: { sessionId, status: 'queued' },
        })).filter(row => row.deliveryState !== 'delivering').map(row => ({
            localId: row.localId, original: readStoredSessionInputAdmissionReceipt(row.inputAdmissionReceipt)?.followDeliveryV1?.original,
        }));
        return { f, home, addFollower, addWorker, dispatch, fail, goOn, publish, queued, stop };
    }

    it.each(['plain', 'e2ee'] as const)('retires only the resumed worker’s waiting Stop notice on Go on (%s)', async mode => {
        const { f, home, addFollower, addWorker, dispatch, fail, goOn, publish, queued, stop } = await stoppedFollowNotices(mode);
        const source = f.source.id;
        const lead = f.destination.id;
        const stopped = await addWorker(true);
        const failed = await addWorker(true);
        const finished = await addWorker(true);
        const waitingFollower = await addFollower();
        const takingFollower = await addFollower();
        const [startSource, startStopped, startFailed, startFinished] = await Promise.all(
            [source, stopped, failed, finished].map(publish));
        await stop(lead);
        await startFinished!('begin', 'finished-turn');
        await startFinished!('complete', 'finished-turn');
        await dispatch(lead, finished);
        await startFailed!('begin', 'failed-turn');
        await fail(failed, 'failed-turn');
        await dispatch(lead, failed);
        await startSource!('begin', 'source-failed');
        await fail(source, 'source-failed');
        await dispatch(lead, source);
        await startSource!('begin', 'source-completed');
        await startSource!('complete', 'source-completed');
        await dispatch(lead, source);
        await startStopped!('begin', 'still-stopped');
        await stop(stopped);
        await dispatch(lead, stopped);
        await startSource!('begin', 'stopped-turn');
        await stop(source);
        for (const destination of [lead, waitingFollower, takingFollower]) await dispatch(destination, source);

        const cancelled = { sourceSessionId: source, sourceTurn: { id: 'stopped-turn', status: 'cancelled' } };
        const kept = [
            { sourceSessionId: finished, sourceTurn: { id: 'finished-turn', status: 'completed' } },
            { sourceSessionId: failed, sourceTurn: { id: 'failed-turn', status: 'failed' } },
            { sourceSessionId: source, sourceTurn: { id: 'source-failed', status: 'failed' } },
            { sourceSessionId: source, sourceTurn: { id: 'source-completed', status: 'completed' } },
            { sourceSessionId: stopped, sourceTurn: { id: 'still-stopped', status: 'cancelled' } },
        ];
        expect((await queued(lead)).map(row => row.original), JSON.stringify(home.requests))
            .toEqual(expect.arrayContaining([...kept, cancelled]));
        expect(await queued(waitingFollower)).toEqual([{ localId: expect.any(String), original: cancelled }]);
        const [taking] = await queued(takingFollower);
        expect(taking?.original).toEqual(cancelled);
        const follower = await db.session.findUniqueOrThrow({ where: { id: takingFollower } });
        expect(await materializeNextPendingMessage({ actorUserId: f.account.id, sessionId: takingFollower,
            publisherAuthority: { accountId: f.account.id, sessionId: takingFollower,
                machineId: home.machine.id, committedFence: follower.lastActiveAt },
            deliveryState: 'provider', deliveryTiming: 'after_foreground_ready', foregroundState: 'ready',
        })).toMatchObject({ ok: true, didMaterialize: true, message: { localId: taking!.localId } });
        const claimKey = { sessionId_localId: { sessionId: takingFollower, localId: taking!.localId } };
        const claimed = await db.sessionPendingMessage.findUniqueOrThrow({ where: claimKey });
        const before = await db.session.findUniqueOrThrow({ where: { id: lead }, select: { pendingCount: true } });

        const resumed = await goOn(source);
        expect((await queued(lead)).map(row => row.original)).toContainEqual(cancelled);
        await resumed('begin', 'resumed-turn');

        expect(await db.sessionPendingMessage.findUniqueOrThrow({ where: claimKey })).toEqual(claimed);
        const remaining = (await queued(lead)).map(row => row.original);
        expect(remaining).toEqual(expect.arrayContaining(kept));
        expect(remaining).not.toContainEqual(cancelled);
        expect(await queued(waitingFollower)).toEqual([]);
        expect(await db.session.findUniqueOrThrow({ where: { id: lead }, select: { pendingCount: true } }))
            .toEqual({ pendingCount: before.pendingCount - 1 });
    });

    it.each([0, 1, 8])('counts new-turn SQL with %i Follow receivers', async count => {
        const { f, addFollower, dispatch, goOn, publish, queued, stop } = await stoppedFollowNotices('plain');
        const source = f.source.id;
        await f.detachManager();
        const followers = [];
        for (let i = 0; i < count; i++) followers.push(await addFollower());
        const mutate = await publish(source);
        await mutate('begin', 'stopped-turn');
        await stop(source);
        for (const follower of followers) {
            await dispatch(follower, source);
            expect(await queued(follower)).toHaveLength(1);
        }
        const resumed = await goOn(source);
        const { summary } = await captureSqlTelemetry(() => resumed('begin', 'resumed-turn'));
        if (!summary?.sqlFingerprints?.length) throw new Error('Expected SQL fingerprints from Home');
        const statements = summary.sqlFingerprints.reduce((total, row) => total + row.count, 0);
        const reads = summary.sqlFingerprints.reduce((total, row) =>
            total + (['SELECT', 'WITH'].includes(row.verb.toUpperCase()) ? row.count : 0), 0);
        console.info(`Follow turn start, ${count} receivers: ${statements} SQL statements, ${reads} reads`);
    });

    it.each([
        { disposition: 'answer', priorNotice: false, advanceCarrier: false, muted: false, move: 'live' },
        { disposition: 'answer', priorNotice: false, advanceCarrier: false, muted: false, move: 'reconnect' },
        { disposition: 'answer', priorNotice: false, advanceCarrier: true, muted: false },
        { disposition: 'pass_up', priorNotice: false, advanceCarrier: false, muted: false },
        { disposition: 'answer', priorNotice: true, advanceCarrier: false, muted: false },
        { disposition: 'withdraw', priorNotice: false, advanceCarrier: true, muted: false },
        { disposition: 'withdraw', priorNotice: false, advanceCarrier: true, muted: true },
        { disposition: 'person_only', priorNotice: false, advanceCarrier: false, muted: false },
    ] as const)('delivers a passed-up worker question to the ancestor intake before its $disposition (prior notice: $priorNotice, carrier change: $advanceCarrier, muted: $muted, lead move: $move)', async row => {
        const { disposition, priorNotice, advanceCarrier, muted } = row;
        const move = 'move' in row ? row.move : undefined;
        const f = await fixture();
        await f.detachManager();
        const manager = await db.session.create({ data: { accountId: f.account.id, tag: randomUUID(),
            encryptionMode: 'plain', metadata: '{}', active: true } });
        for (const [sessionId, managerSessionId] of [[f.source.id, manager.id], [manager.id, f.destination.id]]) {
            expect(await setSessionManager({ accountId: f.account.id, sessionId: sessionId!, managerSessionId: managerSessionId!,
                expectedManagerSessionId: null, authentication: f.authentication })).toMatchObject({ ok: true });
        }
        if (priorNotice) await f.follow({ preset: 'everything' });
        const intake = await f.originals(true, 'source');
        const homeId = await getOrCreateServerIdentityId();
        await db.accessKey.create({ data: { accountId: f.account.id, sessionId: manager.id, machineId: intake.machine.id, data: 'opaque' } });
        await db.session.update({ where: { id: manager.id }, data: { metadata: JSON.stringify({ machineId: intake.machine.id, path: '/manager', host: 'host' }),
            runtimeMachineTarget: { homeId, accountId: f.account.id, sessionId: manager.id,
                machineId: intake.machine.id, installationId: intake.machine.installationId! } } });
        const managerPresence = createSessionPublisherPresence();
        const managerSocket = createAuthenticatedFakeSocket({ id: randomUUID() });
        expect((await managerPresence.registerPublisher({ socket: managerSocket,
            binding: { accountId: f.account.id, sessionId: manager.id, machineId: intake.machine.id },
            completeActivitySnapshot: { state: 'idle', activeCount: 0 } })).status).toBe('registered');
        cleanups.push(() => managerPresence.forgetDisconnectedPublisher({ socket: managerSocket }));
        const { ProviderEnforcedPermissionHandler } = await vi.importActual<{
            ProviderEnforcedPermissionHandler: new (session: unknown, options: { logPrefix: string;
                pushSender: { fetchSessionNotificationContext(sessionId: string): Promise<V2SessionRecord>;
                    readAccountSessionDeliveryMutedScopes(): Promise<[]>;
                    sendToAllDevicesAsync(): Promise<boolean> }; getAccountSettings(): AccountSettings }) => {
                abortPendingRequestsAndFlush(reason: string): Promise<void>;
                reset(): Promise<void>;
            };
        }>('../../../../../cli/src/agent/permissions/providerEnforced/handler');
        const { ServerBoundPermissionRpcHandlerManager } = await vi.importActual<{
            ServerBoundPermissionRpcHandlerManager: new (sessionId: string) => { handlers: Map<string,
                (input: unknown, context?: unknown) => Promise<unknown>> };
        }>('../../../../../cli/src/agent/permissions/testkit/serverBoundPermissionRpcHandlerManager');
        const { captureSemanticSessionFollowRuleSourceEvidence } = await vi.importActual<{
            captureSemanticSessionFollowRuleSourceEvidence(input: unknown): unknown;
        }>('../../../../../cli/src/agent/runtime/session/follow/sessionFollowRuleSourceEvidence');
        const { readForegroundAgentRequestFollowEvent } = await vi.importActual<{
            readForegroundAgentRequestFollowEvent(request: { tool: string }): FollowEventV1 | null;
        }>('../../../../../cli/src/agent/permissions/activeForegroundRequests');
        type State = { requests: Record<string, { tool: string; arguments: unknown; kind?: string; createdAt: number;
            turnId?: string; currentHandler?: { kind: 'person' | 'session'; sessionId?: string } }>;
            completedRequests: Record<string, unknown>; controlledByUser?: boolean };
        let state: State = { requests: {}, completedRequests: {} };
        const sourceDispatches: Promise<unknown>[] = [];
        const sourceHints: SessionFollowRuleSourceOccurrenceV1[] = [];
        let resolveFirstSourceDispatch!: () => void;
        const firstSourceDispatch = new Promise<void>(resolve => { resolveFirstSourceDispatch = resolve; });
        const rpcHandlerManager = new ServerBoundPermissionRpcHandlerManager(f.source.id);
        let yieldedTurnId: string | undefined;
        let observeManagerChange: ((previousManagerSessionId?: string | null) => Promise<void>) | undefined;
        const session = { sessionId: f.source.id, rpcHandlerManager,
            getServerFeaturesSnapshot: () => ({ status: 'ready', features: { capabilities: {
                accountStoredContentCompatibility: { currentProtocolVersion: ACCOUNT_STORED_CONTENT_SESSION_TURN_WAITING_PROTOCOL_VERSION },
            } } }),
            prepareQuestionTurnYield: (turnId: string) => async () => {
                expect(state.requests['ancestor-question']?.turnId).toBe(turnId);
                await db.sessionTurn.create({
                    data: { sessionId: f.source.id, turnId, status: 'waiting', startedAt: 1n, updatedAt: 1n },
                });
                await db.session.update({ where: { id: f.source.id }, data: { latestTurnId: turnId, latestTurnStatus: 'waiting' } });
                yieldedTurnId = turnId;
                return true;
            },
            enqueueSessionTurnMutation: async (mutation: Parameters<typeof applySessionTurnMutation>[0]['mutation']) => {
                await expect(applySessionTurnMutation({ actorUserId: f.account.id, authentication: f.authentication, mutation }))
                    .resolves.toMatchObject({ ok: true, didApply: true });
            },
            getAgentStateSnapshot: () => state, getMetadataSnapshot: () => ({}),
            subscribeQuestionManagerChanged(listener: NonNullable<typeof observeManagerChange>) {
                observeManagerChange = listener;
                return () => { observeManagerChange = undefined; };
            },
            updateAgentState: async (update: (current: State) => State) => {
                state = update(state);
                await db.session.update({ where: { id: f.source.id }, data: {
                    agentState: JSON.stringify(state), agentStateVersion: { increment: 1 } } });
            },
            updateAgentStateRequestSettlement: async (update: (current: State) => State) => session.updateAgentState(update),
            // Persistence, authenticated Session facts and source-daemon notification are the boundaries;
            // manager eligibility, request transitions, Follow dispatch, HTTP admission and intake stay real.
            readQuestionSessionSnapshot: async (sessionId: string) => {
                const row = await db.session.findUniqueOrThrow({ where: { id: sessionId } });
                const manager = await db.sessionFollowEdge.findUnique({ where: { managerSourceSessionId: sessionId } });
                return { sessionId, accountId: row.accountId, managerSessionId: manager?.destinationSessionId ?? null,
                    managerPolicy: manager && JSON.parse(manager.policyJson), available: row.active && row.archivedAt === null, answersWorkerQuestions: true };
            },
            captureSessionFollowRuleEvidence: (event: unknown) => captureSemanticSessionFollowRuleSourceEvidence({
                serverId: homeId, ownerAccountId: f.account.id, origin: null, event }),
            notifySessionFollowRuleRequestCommitted: async (request: { requestId: string; createdAt: number; turnId?: string;
                evidence: Extract<SessionFollowRuleSourceOccurrenceV1, { sourceRequests: unknown }>['requestEvidence'][number]['evidence'] }) => {
                const row = await db.session.findUniqueOrThrow({ where: { id: f.source.id } });
                const pending = state.requests[request.requestId];
                if (!pending || pending.createdAt !== request.createdAt) return;
                const event = readForegroundAgentRequestFollowEvent(pending);
                // The IPC boundary can outlive unrelated Agent-state bookkeeping.
                // Keep the real question/handler producer and persist that intervening
                // write through its ordinary owner before the captured hint arrives.
                if (advanceCarrier) await session.updateAgentState(current => ({
                    ...current, controlledByUser: !current.controlledByUser,
                }));
                const occurrence = { sourceSessionId: f.source.id, sourcePublisher: {
                    machineId: intake.machine.id, publisherGeneration: row.publisherGeneration.toString(),
                    committedFenceMs: row.lastActiveAt.getTime() }, sourceRequests: { agentStateVersion: row.agentStateVersion,
                    requests: [{ requestId: request.requestId, createdAt: request.createdAt,
                        ...(request.turnId ? { turnId: request.turnId } : {}) }] },
                    requestEvidence: [{ requestId: request.requestId,
                        ...(request.evidence && event ? { evidence: { ...request.evidence, event } } : {}) }] };
                sourceHints.push(occurrence);
                const dispatch = intake.dispatchOccurrence(occurrence);
                sourceDispatches.push(dispatch);
                resolveFirstSourceDispatch();
                await dispatch;
            },
        };
        const { createSessionNotificationContextFixture } = await vi.importActual<{
            createSessionNotificationContextFixture(sessionId: string): V2SessionRecord;
        }>('../../../../../cli/src/testkit/backends/sessionFixtures');
        const { createNotificationAccountSnapshotFixture } = await vi.importActual<{
            createNotificationAccountSnapshotFixture(): { settings: AccountSettings };
        }>('../../../../../cli/src/testkit/notificationAccountSnapshot');
        const { setActiveAccountSettingsSnapshot, clearActiveAccountSettingsSnapshot } = await vi.importActual<{
            setActiveAccountSettingsSnapshot(snapshot: unknown): void; clearActiveAccountSettingsSnapshot(): void;
        }>('../../../../../cli/src/settings/accountSettings/activeAccountSettingsSnapshot');
        // Process-local test preferences only; no Account setting is read or written on a stack.
        const settingsSnapshot = createNotificationAccountSnapshotFixture();
        setActiveAccountSettingsSnapshot(settingsSnapshot);
        cleanups.push(clearActiveAccountSettingsSnapshot);
        let pushes = 0;
        const handler = new ProviderEnforcedPermissionHandler(session, { logPrefix: '[Ancestor question composition]',
            pushSender: { fetchSessionNotificationContext: async sessionId => createSessionNotificationContextFixture(sessionId),
                readAccountSessionDeliveryMutedScopes: async () => [],
                sendToAllDevicesAsync: async () => { pushes++; return true; } }, getAccountSettings: () => settingsSnapshot.settings });
        cleanups.push(async () => { await handler.abortPendingRequestsAndFlush('Test cleanup'); await handler.reset(); });
        const raiseQuestion = rpcHandlerManager.handlers.get('session.needs_you.raise')!;
        const authorContext = { signal: new AbortController().signal, sessionActionOrigin: {
            v: 1, caller: { kind: 'session', sessionId: f.source.id, starterDepth: 0, turnDepth: 0 },
            sourceTurnId: 'source-turn', callerPermissionMode: 'default', requestId: 'ancestor-question',
        } };
        const changeMute = (operation: 'set' | 'remove') => changeDeliveryMute({ accountId: f.account.id,
            receiver: { kind: 'session', sessionId: manager.id }, scope: { kind: 'sender_session', sessionId: f.source.id },
            operation, authentication: f.authentication });
        if (muted) expect(await changeMute('set')).toMatchObject({ ok: true });
        await expect(raiseQuestion({
            type: 'decision', mode: 'wait',
            ...(disposition === 'person_only' ? {} : { questionKind: 'wording' }),
            questions: [
                { id: 'heading', type: 'singleChoice', prompt: 'Which heading?', choices: [
                    { id: 'deployment', label: 'Deployment', description: 'Use the existing heading' },
                ] },
                { id: 'subtitle', type: 'text', prompt: 'Which subtitle?' },
            ],
        }, authorContext)).resolves.toMatchObject({ ok: true, requestId: 'ancestor-question' });
        expect(yieldedTurnId).toBe('source-turn');
        const originalQuestion = state.requests['ancestor-question'];
        expect(originalQuestion?.currentHandler).toEqual(disposition === 'person_only'
            ? { kind: 'person' }
            : { kind: 'session', sessionId: manager.id });
        // Await the real notification boundary under the test's owning deadline,
        // not vi.waitFor's shorter default while the intervening DB write runs.
        await firstSourceDispatch;
        await Promise.all(sourceDispatches);
        if (muted) {
            const first = await db.sessionPendingMessage.findFirstOrThrow({ where: { sessionId: manager.id, status: 'queued' } });
            expect(await inTx(tx => readAdmittedSessionFollowInputInTx(tx, { accountId: f.account.id,
                destinationSessionId: manager.id, localInputId: first.localId,
                authority: { kind: 'account', authentication: f.authentication } })))
                .toMatchObject({ nativeAccepted: false, effectiveDelivery: 'wake' });
            expect(await db.sessionPendingMessage.count({ where: { sessionId: manager.id, status: 'discarded' } })).toBe(0);
        }
        const pendingWrites = (sessionId: string) => intake.requests.filter(request => request.url === `/v2/sessions/${sessionId}/pending`
            && request.followRequestId === 'ancestor-question');
        if (disposition === 'answer' && advanceCarrier) {
            expect(pendingWrites(manager.id)).toHaveLength(1);
            await intake.dispatchOccurrence(sourceHints[0]!);
            expect(pendingWrites(manager.id), 're-observing one live question for the same handler must reuse its Pending custody').toHaveLength(1);
        }
        const managerFence = { accountId: f.account.id, sessionId: manager.id, machineId: intake.machine.id,
            committedFence: (await db.session.findUniqueOrThrow({ where: { id: manager.id } })).lastActiveAt };
        const managerInput = await materializeNextPendingMessage({ actorUserId: f.account.id, sessionId: manager.id,
            publisherAuthority: managerFence, deliveryState: 'provider', deliveryTiming: 'after_foreground_ready', foregroundState: 'ready' });
        if (!managerInput.ok || !managerInput.didMaterialize || !managerInput.message.localId) throw new Error('Initial manager did not receive its question');
        const managerDelivery = readStoredSessionInputAdmissionReceipt(managerInput.message.inputAdmissionReceipt)?.followDeliveryV1;
        if (!managerDelivery) throw new Error('Initial manager question has no Follow custody');
        if (disposition === 'answer' && advanceCarrier) {
            await intake.dispatchOccurrence(sourceHints[0]!);
            expect(pendingWrites(manager.id), 'materialized input retains its original custody before native acceptance').toHaveLength(1);
        }
        const { createSessionFollowSourceHydrator } = await vi.importActual<{
            createSessionFollowSourceHydrator(input: unknown): (input: { observation: SessionFollowPendingObservationV1;
                signal: AbortSignal }) => Promise<SessionFollowUpdateEnvelopeV1 | null>;
        }>('../../../../../cli/src/agent/runtime/session/follow/sessionFollowSourceHydrator');
        const managerHydrate = createSessionFollowSourceHydrator({ credentials: intake.credentials, session: {
            sessionId: manager.id, runSessionFollowSourceRequest: f.hydrateOptions.session.runSessionFollowSourceRequest,
        } });
        const managerFrontier = sessionFollowInputFrontiers(managerDelivery);
        const managerContext = await managerHydrate({ signal: new AbortController().signal, observation: {
            kind: 'admitted_input', localInputId: managerInput.message.localId, sourceSessionId: f.source.id,
            destinationSessionId: manager.id, delivered: managerFrontier.expected, observed: managerFrontier.observed, delivery: managerDelivery,
            effectiveDelivery: managerDelivery.delivery,
        } });
        if (disposition === 'person_only') {
            expect(managerContext?.awareness.operational.reasons).toContain('action_required');
            expect(managerContext?.questionOffers ?? []).toEqual([]);
            expect(pushes).toBe(1);
            return;
        }
        const managerOffer = managerContext?.questionOffers?.[0];
        expect(managerOffer?.requestId).toBe('ancestor-question');
        expect(managerOffer?.questions).toMatchObject([
            { prompt: 'Which heading?', choices: [{ label: 'Deployment', description: 'Use the existing heading' }] },
            { prompt: 'Which subtitle?' },
        ]);
        await publishAcceptedTurnFixture(manager.id, 'manager-turn');
        expect((await resolveAcceptedPendingDelivery({ actorUserId: f.account.id, sessionId: manager.id,
            publisherAuthority: managerFence, localId: managerInput.message.localId,
            acceptedTurn: { kind: 'followUp', turnId: 'manager-turn' },
            acceptedDelivery: { t: 'plain', v: { v: 1, acceptedAtMs: 1, delivery: { kind: 'followUp', turnId: 'manager-turn' } } } })).ok).toBe(true);
        if (disposition === 'answer' && advanceCarrier) {
            await session.updateAgentState(current => ({ ...current, controlledByUser: !current.controlledByUser }));
            const observed = await inTx(tx => observePendingSessionFollowForDestinationInTx(tx, {
                principal: { kind: 'destination_runtime', destinationRuntimeAccountId: f.account.id, authentication: f.authentication },
                destinationSessionId: manager.id, includeManager: true,
            }));
            await intake.dispatchReceiverRange({ destinationSessionId: manager.id, observations: observed.observations });
            expect(pendingWrites(manager.id), 'late receiver catch-up rejoins accepted input across carrier changes').toHaveLength(1);
        }
        if (priorNotice) {
            const generic = await intake.prepare('natural', undefined, false, 'admitted');
            expect(generic?.representedFollowLocalInputIds).toHaveLength(1);
            expect(generic!.updates.flatMap(update => update.questionOffers ?? [])).toEqual([]);
            await intake.accept(generic!);
        }
        const rpc = rpcHandlerManager.handlers.get('session.user_action.answer')!;
        const context = (sessionId: string) => ({ signal: new AbortController().signal, sessionActionOrigin: {
            v: 1, caller: { kind: 'session', sessionId, starterDepth: 0, turnDepth: 0 }, sourceTurnId: 'manager-turn',
            callerPermissionMode: 'default', requestId: randomUUID() }, authorization: { kind: 'session.permission.respond',
            sessionId: f.source.id, actor: { kind: 'accountUser', accountId: f.account.id, relationship: 'owner' } } });
        const personContext = { signal: new AbortController().signal, callerAuthority: 'present_user',
            authorization: { kind: 'session.permission.respond', sessionId: f.source.id,
                actor: { kind: 'accountUser', accountId: f.account.id, relationship: 'owner' } } };
        const beforePass = sourceDispatches.length;
        const sourceReadsBeforePass = intake.requests.filter(request => request.url === `/v2/sessions/${f.source.id}`).length;
        if (move) {
            expect(await setSessionManager({ accountId: f.account.id, sessionId: f.source.id,
                managerSessionId: f.destination.id, expectedManagerSessionId: manager.id,
                authentication: f.authentication })).toMatchObject({ ok: true });
            if (move === 'reconnect') {
                const restored = await db.session.findUniqueOrThrow({ where: { id: f.source.id }, select: { agentState: true } });
                state = JSON.parse(restored.agentState!);
            }
            const refresh = observeManagerChange?.(move === 'live' ? manager.id : undefined);
            if (move === 'live') {
                const late = rpc({ id: managerOffer!.requestId, approved: true,
                    answers: { heading: ['deployment'], subtitle: ['The old lead'] } }, context(manager.id));
                await expect(late).resolves.toMatchObject({ ok: false });
            }
            await refresh;
            expect(state.requests['ancestor-question']?.currentHandler).toEqual({ kind: 'session', sessionId: f.destination.id });
        } else {
            await expect(rpc({ id: managerOffer!.requestId, disposition: 'pass_up' }, context(manager.id))).resolves.toBeUndefined();
        }
        await vi.waitFor(() => expect(sourceDispatches.length - beforePass).toBe(1));
        await Promise.all(sourceDispatches);
        expect(sourceDispatches.length - beforePass).toBe(1);
        expect(intake.requests.filter(request => request.url === `/v2/sessions/${f.source.id}`).length - sourceReadsBeforePass).toBe(1);
        expect(pushes).toBe(0);
        expect(Object.keys(state.requests)).toEqual(['ancestor-question']);
        expect(state.requests['ancestor-question']?.arguments).toEqual(originalQuestion?.arguments);
        expect(state.completedRequests).toEqual({});
        expect(await db.sessionFollowEdge.count({ where: { sourceSessionId: f.source.id,
            destinationSessionId: f.destination.id } })).toBe(priorNotice || move ? 1 : 0);
        if (disposition === 'answer' && advanceCarrier) {
            expect(pendingWrites(f.destination.id), 'a different assigned handler receives its own original once').toHaveLength(1);
            await intake.dispatchOccurrence(sourceHints.at(-1)!);
            expect(pendingWrites(f.destination.id), 'the escalated handler also reuses queued custody without a permanent edge').toHaveLength(1);
        }
        const prepared = await intake.prepare('natural', undefined, false, 'admitted');
        expect(prepared?.representedFollowLocalInputIds).toHaveLength(1);
        const prompt = renderSessionInputContextPromptV1({ sessionFollowUpdates: prepared!.updates, transformedUserText: '' });
        for (const fact of ['ancestor-question', f.source.id, f.destination.id, 'Which heading?',
            'Use the existing heading', 'Which subtitle?', 'session.user_action.answer', 'pass_up']) expect(prompt).toContain(fact);
        if (disposition === 'withdraw') {
            const hint = sourceHints.at(-1)!;
            await expect(raiseQuestion({ requestId: 'ancestor-question', withdraw: 'Question withdrawn before the ancestor answers' },
                authorContext)).resolves.toMatchObject({ ok: true, withdrawn: true });
            expect(state.requests['ancestor-question']).toBeUndefined();
            expect(await prepared!.recheckAdmission(new AbortController().signal)).toBe(false);
            const readsBefore = intake.requests.filter(request => request.url === `/v2/sessions/${f.source.id}`).length;
            const routesBefore = intake.requests.filter(request => request.url.endsWith('/follows/occurrence-routes')).length;
            const pendingBefore = await db.sessionPendingMessage.findMany({ where: { sessionId: f.destination.id }, select: { localId: true } });
            await intake.dispatchOccurrence(hint);
            expect(intake.requests.filter(request => request.url === `/v2/sessions/${f.source.id}`).length - readsBefore).toBe(1);
            expect(intake.requests.filter(request => request.url.endsWith('/follows/occurrence-routes')).length - routesBefore).toBe(0);
            expect(await db.sessionPendingMessage.findMany({ where: { sessionId: f.destination.id }, select: { localId: true } })).toEqual(pendingBefore);
            return;
        }
        await intake.accept(prepared!);
        if (disposition === 'answer' && advanceCarrier) {
            await session.updateAgentState(current => ({ ...current, controlledByUser: !current.controlledByUser }));
            await intake.dispatchOccurrence(sourceHints.at(-1)!);
            expect(pendingWrites(f.destination.id), 'accepted escalated-handler custody survives later bookkeeping').toHaveLength(1);
        }
        // The recipient acts on its real intake, never on a test-supplied request id.
        const offer = prepared!.updates.flatMap(update => update.questionOffers ?? [])[0]!;
        const answer = { id: offer.requestId, approved: true, answers: { heading: ['deployment'], subtitle: ['Release notes'] } };
        const result = disposition === 'answer' ? answer : { id: offer.requestId, disposition: 'pass_up' };
        await expect(rpc(result, context(f.destination.id))).resolves.toBeUndefined();
        if (disposition === 'answer') {
            expect(state.completedRequests['ancestor-question']).toMatchObject({
                status: 'approved', structuredAnswersV1: answer.answers, answeredBy: { kind: 'session', sessionId: f.destination.id },
            });
        } else {
            expect(state.requests['ancestor-question']?.currentHandler).toEqual({ kind: 'person' });
            await vi.waitFor(() => expect(pushes).toBe(1));
            expect(await prepared!.recheckAdmission(new AbortController().signal)).toBe(false);
            await expect(rpc(answer, personContext)).resolves.toBeUndefined();
            expect(state.completedRequests['ancestor-question']).toMatchObject({
                status: 'approved', structuredAnswersV1: answer.answers, answeredBy: { kind: 'person' },
            });
        }
    });

    it.each(['pending acceptance', 'publisher replacement', 'unverified acceptance'] as const)('settles an accepted original after %s without native replay', async failure => {
        const f = await fixture();
        await f.follow({ preset: 'quiet' });
        const prefix = await f.appendReport('Held original before Resume');
        const intake = await f.originals(true);
        const prepared = await intake.prepare('natural');
        expect(prepared?.representedFollowLocalInputIds).toHaveLength(1);
        expect(await prepared!.recheckAdmission(new AbortController().signal)).toBe(true);
        // A reconnect/Resume can replace publisher registration after preparation
        // while the exact admitted input is accepted by the native provider.
        if (failure === 'publisher replacement') await intake.replacePublisher();
        if (failure === 'unverified acceptance') {
            const localId = prepared!.representedFollowLocalInputIds![0]!;
            prepared!.acknowledgeAccepted({ kind: 'admitted_input', localInputId: localId,
                userMessageSeq: intake.deliveries.find(row => row.localInputId === localId)!.userMessageSeq });
            await vi.waitFor(() => expect(f.acknowledgements).toHaveLength(1));
            expect(await f.acknowledgements[0]).toMatchObject({ ok: false, error: 'provider_acceptance_unverified' });
            await intake.settleAcceptance(localId);
            await intake.replacePublisher();
            expect(await intake.prepare('natural')).toBeNull();
            expect(f.acknowledgements).toHaveLength(2);
            expect(await f.acknowledgements[1]).toMatchObject({ ok: true });
            expect(await db.sessionMessage.count({ where: { sessionId: f.destination.id, messageRole: 'user' } })).toBe(1);
            return;
        }
        const suffix = failure === 'publisher replacement' ? await f.appendReport('Later original remains separate') : null;
        let release!: () => void;
        const gate = new Promise<void>(resolve => { release = resolve; });
        const settlement = intake.acceptNative(prepared!, gate);
        const beforeSettlement = f.acknowledgements.length;
        release();
        await settlement;
        await vi.waitFor(() => expect(f.acknowledgements).toHaveLength(1));
        await Promise.allSettled(f.acknowledgements);
        if (failure === 'pending acceptance') expect(beforeSettlement).toBe(0);
        expect(await f.acknowledgements[0]).toMatchObject({ ok: true });
        for (const edge of await db.sessionFollowEdge.findMany({ where: { destinationSessionId: f.destination.id } })) {
            expect(edge.deliveredTranscriptSeq).toBe(prefix);
        }
        expect(f.acceptedPrompts).toHaveLength(1);
        expect(await db.sessionMessage.count({ where: { sessionId: f.destination.id, messageRole: 'user' } })).toBe(1);
        const next = await intake.prepare('natural');
        if (suffix === null) expect(next).toBeNull();
        else {
            expect(next?.representedFollowLocalInputIds).toHaveLength(1);
            expect(next!.representedFollowLocalInputIds![0]).not.toBe(prepared!.representedFollowLocalInputIds![0]);
            await intake.accept(next!);
            expect(await f.acknowledgements.at(-1)).toMatchObject({ ok: true });
            for (const edge of await db.sessionFollowEdge.findMany({ where: { destinationSessionId: f.destination.id } })) {
                expect(edge.deliveredTranscriptSeq).toBe(suffix);
            }
            expect(f.acceptedPrompts).toHaveLength(2);
            expect(await intake.prepare('natural')).toBeNull();
        }
    });

    it.each(['source mute', 'relation policy', 'manager replacement'] as const)(
        'ACKs native acceptance after %s without replaying or updating a successor route', async change => {
        const f = await fixture();
        await f.follow();
        const intake = await f.originals();
        const seq = await f.appendReport('Accepted before the Follow configuration changed');
        const prepared = await intake.prepare('natural');
        expect(prepared?.representedFollowLocalInputIds).toHaveLength(1);
        const manager = await db.sessionFollowEdge.findUniqueOrThrow({ where: { managerSourceSessionId: f.source.id } });
        f.ackTransport.beforeAcknowledge = async () => {
            if (change === 'source mute') expect(await changeDeliveryMute({ accountId: f.account.id, authentication: f.authentication,
                receiver: { kind: 'session', sessionId: f.destination.id },
                scope: { kind: 'source', source: { kind: 'session', sessionId: f.source.id } }, operation: 'set',
            })).toMatchObject({ ok: true });
            else if (change === 'relation policy') await db.sessionFollowEdge.updateMany({ where: { destinationSessionId: f.destination.id },
                data: { policyJson: serializeFollowPolicyV1({ preset: 'custom', events: {} }) } });
            else await db.sessionFollowEdge.update({ where: { managerSourceSessionId: f.source.id },
                data: { attachedAt: new Date(manager.attachedAt.getTime() + 1), deliveredTranscriptSeq: 0 } });
        };
        await intake.accept(prepared!);
        expect(await Promise.all(f.acknowledgements)).toEqual([expect.objectContaining({ ok: true,
            delivered: expect.objectContaining({ transcriptSeq: seq }) })]);
        expect(await db.sessionFollowEdge.findUniqueOrThrow({ where: { destinationSessionId_sourceSessionId_relation: {
            destinationSessionId: f.destination.id, sourceSessionId: f.source.id, relation: 'follower',
        } } })).toMatchObject({ deliveredTranscriptSeq: seq });
        expect(await inTx(tx => readSessionManagerInTx(tx, f.source.id)))
            .toMatchObject({ deliveredTranscriptSeq: change === 'manager replacement' ? 0 : seq });
        expect(f.acceptedPrompts).toHaveLength(1);
        expect(await db.sessionMessage.count({ where: { sessionId: f.destination.id, acceptedTurnId: 'receiver-turn' } })).toBe(1);
        if (change !== 'manager replacement') {
            await f.appendReport('A fresh original must obey the changed configuration');
            // Ordinary observation retains route headers for suppression;
            // fresh content admission, not header absence, is the boundary.
            await intake.dispatchPending();
            const fresh = await db.sessionPendingMessage.findMany({ where: { sessionId: f.destination.id, status: 'queued' } });
            expect(fresh).toHaveLength(change === 'source mute' ? 1 : 0);
            expect(f.acceptedPrompts).toHaveLength(1);
            if (change === 'source mute') expect(await inTx(tx => readAdmittedSessionFollowInputInTx(tx, {
                accountId: f.account.id, destinationSessionId: f.destination.id, localInputId: fresh[0]!.localId,
                authority: { kind: 'account', authentication: f.authentication },
            }))).toMatchObject({ effectiveDelivery: 'next_turn' });
            if (change === 'source mute') expect(await inTx(tx => projectSessionFollowSourceForRunnerInTx(tx, {
                principal: { kind: 'destination_runtime', destinationRuntimeAccountId: f.account.id, authentication: f.authentication },
                destinationSessionId: f.destination.id,
                request: { v: 1, sourceSessionId: f.source.id, relation: 'follower',
                    afterTranscriptSeq: seq, observedTranscriptSeq: seq + 1, limit: 1 },
            }))).not.toBeNull();
        }
    });

    it.each(['current source Turn', 'historical transcript coverage', 'unknown historical coverage'] as const)(
        'does not let an accepted terminal ACK overwrite a detached and re-added follower frontier (%s)', async chronology => {
        const f = await fixture();
        await f.follow({ preset: 'everything' });
        await f.recordTerminalTurn('worker-turn', 'completed', { startSeqInclusive: 1, endSeqInclusive: 1 });
        const intake = await f.originals();
        const prepared = await intake.prepare('natural');
        expect(prepared?.representedFollowLocalInputIds).toHaveLength(1);
        expect(intake.deliveries[0]?.delivery.original).toMatchObject({ sourceTurn: { id: 'worker-turn', status: 'completed' } });
        const edgeKey = { destinationSessionId: f.destination.id, sourceSessionId: f.source.id, relation: 'follower' };
        let successor: Awaited<ReturnType<typeof db.sessionFollowEdge.findUniqueOrThrow>> | undefined;
        f.ackTransport.beforeAcknowledge = async () => {
            expect(await removeSessionFollowSource({ accountId: f.account.id, authentication: f.authentication,
                sourceSessionId: f.source.id, destinationSessionId: f.destination.id })).toMatchObject({ ok: true });
            if (chronology === 'historical transcript coverage') await f.appendTurnInput('later-source-turn');
            await f.recordTerminalTurn('later-source-turn', 'failed', chronology === 'historical transcript coverage'
                ? { startSeqInclusive: 2, endSeqInclusive: 2 } : undefined);
            await f.follow({ preset: 'everything' });
            successor = await db.sessionFollowEdge.findUniqueOrThrow({ where: { destinationSessionId_sourceSessionId_relation: edgeKey } });
            expect(successor).toMatchObject({ deliveredTurnId: 'later-source-turn', deliveredTurnStatus: 'failed' });
            if (chronology !== 'current source Turn') {
                await f.appendTurnInput('third-source-turn');
                await f.recordTerminalTurn('third-source-turn', 'completed', { startSeqInclusive: 3, endSeqInclusive: 3 });
            }
        };
        await intake.accept(prepared!);
        expect(await Promise.all(f.acknowledgements)).toEqual([expect.objectContaining({ ok: true })]);
        expect(await db.sessionFollowEdge.findUniqueOrThrow({ where: { destinationSessionId_sourceSessionId_relation: edgeKey } })).toEqual(successor);
        expect(f.acceptedPrompts).toHaveLength(1);
        expect(await db.sessionMessage.count({ where: { sessionId: f.destination.id, acceptedTurnId: 'receiver-turn' } })).toBe(1);
    });

    it.each(['manager and rule', 'rule only'] as const)('settles muted worker rule offers with only the surviving votes (%s)', async route => {
        const f = await fixture('in_progress', { preset: 'quiet' });
        if (route === 'rule only') await f.detachManager();
        const ruleId = randomUUID();
        const receiver = { kind: 'session' as const, sessionId: f.destination.id };
        expect(await setAccountFollowRule({ accountId: f.account.id, authentication: f.authentication, ruleId, mutation: {
            receiver, expectedVersion: -1,
            content: { t: 'plain', v: { v: 1, enabled: true,
                filter: normalizeSessionListFilterV1({ homeServerIds: [await getOrCreateServerIdentityId()],
                    startedBy: ['you', 'other_account', 'triggers', 'agents'] }),
                policy: { preset: 'everything' } } },
        } })).toMatchObject({ ok: true });
        const intake = await f.originals(false, 'source');
        intake.admissionBoundary.beforeWrite = async delivery => {
            if (!('event' in delivery) || delivery.event.kind !== 'finished') return;
            intake.admissionBoundary.beforeWrite = undefined;
            if (route === 'rule only') expect(await setSessionManager({
                accountId: f.account.id, sessionId: f.source.id, managerSessionId: f.destination.id,
                expectedManagerSessionId: null, authentication: f.authentication,
            })).toMatchObject({ ok: true });
            for (const scope of [
                { kind: 'sender_session', sessionId: f.source.id },
                ...(route === 'manager and rule' ? [{ kind: 'source', source: { kind: 'rule', ruleId } }] as const : []),
            ] as const) {
                expect(await changeDeliveryMute({ accountId: f.account.id, receiver, scope, operation: 'set',
                    authentication: f.authentication })).toMatchObject({ ok: true });
            }
        };
        await f.appendReply('Finish with a muted worker and a private rule', 'muted-rule-finish');
        await intake.dispatchPending();
        const rows = await db.sessionPendingMessage.findMany({ where: { sessionId: f.destination.id } });
        const terminal = rows.filter(row => {
            const delivery = readStoredSessionInputAdmissionReceipt(row.inputAdmissionReceipt)?.followDeliveryV1;
            return delivery && 'event' in delivery && delivery.event.kind === 'finished';
        });
        if (route === 'manager and rule') {
            expect(terminal).toHaveLength(0);
            expect(intake.requests).toContainEqual(expect.objectContaining({ url: `/v2/sessions/${f.destination.id}/pending`, status: 403 }));
        } else {
            expect(terminal).toMatchObject([{ status: 'discarded', discardedReason: 'session_input_muted' }]);
        }
    });

    it('keeps a late ready original on the already accepted terminal Turn occurrence', async () => {
        const f = await fixture();
        await f.follow({ preset: 'everything' });
        const original = await f.originals();
        await db.sessionTurn.create({ data: { sessionId: f.source.id, turnId: 'worker-turn', status: 'completed',
            startedAt: 1n, updatedAt: 2n, terminalAt: 2n,
            transcriptAnchorsJson: JSON.stringify({ startSeqInclusive: 1, endSeqInclusive: 1 }) } });
        await db.session.update({ where: { id: f.source.id }, data: { latestTurnStatus: 'completed' } });
        const terminal = await original.prepare('natural');
        expect(original.deliveries.map(row => row.delivery)).toEqual([expect.objectContaining({
            original: { sourceSessionId: f.source.id, sourceTurn: { id: 'worker-turn', status: 'completed' } },
            event: { kind: 'finished' },
        })]);
        expect(terminal?.representedFollowLocalInputIds).toHaveLength(1);
        expect(await terminal!.recheckAdmission(new AbortController().signal)).toBe(true);
        await original.accept(terminal!);
        expect(await Promise.all(f.acknowledgements)).toEqual([expect.objectContaining({ ok: true })]);
        expect(await inTx(tx => readSessionManagerInTx(tx, f.source.id)))
            .toMatchObject({ deliveredTurnId: 'worker-turn', deliveredTurnStatus: 'completed' });

        // Native ready is published after the host seals this Turn. It is
        // another representation of the accepted completion, not another input.
        const localId = randomUUID();
        await db.sessionMessage.create({ data: { sessionId: f.source.id, seq: 2, localId, messageRole: 'event',
            content: { t: 'plain', v: { role: 'agent', content: { type: 'event', id: localId,
                data: TranscriptRawAgentEventV1Schema.parse({ type: 'ready', completedTurnId: 'worker-turn' }) } } },
            transcriptObservationProvenance: { kind: 'non_dependent', source: 'external' } } });
        await db.session.update({ where: { id: f.source.id }, data: { seq: 2, latestReadyEventSeq: 2 } });
        original.restart();
        expect(await original.prepare('natural')).toBeNull();
        expect(await db.sessionPendingMessage.count({ where: { sessionId: f.destination.id } })).toBe(0);
        expect(await original.prepare('wake')).toBeNull();
    });

    it('recovers an accepted terminal Turn after a lost ACK and route removal without another native input', async () => {
        const f = await fixture();
        await f.follow({ preset: 'everything' });
        await db.sessionTurn.create({ data: { sessionId: f.source.id, turnId: 'worker-turn', status: 'completed',
            startedAt: 1n, updatedAt: 2n, terminalAt: 2n,
            transcriptAnchorsJson: JSON.stringify({ startSeqInclusive: 1, endSeqInclusive: 1 }) } });
        const readyLocalId = randomUUID();
        await db.sessionMessage.create({ data: { sessionId: f.source.id, seq: 2, localId: readyLocalId, messageRole: 'event',
            content: { t: 'plain', v: { role: 'agent', content: { type: 'event', id: readyLocalId,
                data: TranscriptRawAgentEventV1Schema.parse({ type: 'ready', completedTurnId: 'worker-turn' }) } } },
            transcriptObservationProvenance: { kind: 'non_dependent', source: 'external' } } });
        await db.session.update({ where: { id: f.source.id }, data: { seq: 2, latestTurnStatus: 'completed', latestReadyEventSeq: 2 } });
        const intake = await f.originals();
        const prepared = await intake.prepare('natural');
        expect(prepared?.representedFollowLocalInputIds).toHaveLength(1);
        expect(prepared?.workerUpdates).toMatchObject([{ ownerState: 'settled' }]);
        expect(intake.deliveries[0]?.delivery).toMatchObject({ original: {
            sourceSessionId: f.source.id, sourceTurn: { id: 'worker-turn', status: 'completed' },
        }, event: { kind: 'finished' } });
        f.ackTransport.beforeAcknowledge = async () => { throw new Error('Original ACK unavailable'); };
        await intake.accept(prepared!);
        await expect(f.acknowledgements[0]).rejects.toThrow('Original ACK unavailable');
        expect(await inTx(tx => readSessionManagerInTx(tx, f.source.id)))
            .toMatchObject({ deliveredTurnId: 'worker-turn', deliveredTurnStatus: 'completed', deliveredTranscriptSeq: 1 });
        // Removing one captured intent does not erase actual acceptance. The
        // current manager still grants source/pair access for exact rejoin.
        await db.sessionFollowEdge.delete({ where: { destinationSessionId_sourceSessionId_relation: {
            destinationSessionId: f.destination.id, sourceSessionId: f.source.id, relation: 'follower',
        } } });
        intake.restart();
        expect(await intake.prepare('natural')).toBeNull();
        expect(await db.sessionPendingMessage.count({ where: { sessionId: f.destination.id } })).toBe(0);
        expect(await db.sessionMessage.count({ where: { sessionId: f.destination.id, messageRole: 'user' } })).toBe(1);
        expect(f.acceptedPrompts).toHaveLength(1);
        await db.session.update({ where: { id: f.source.id }, data: { archivedAt: new Date() } });
        expect((await f.observe()).observations).toEqual([]);
        await db.session.update({ where: { id: f.source.id }, data: { archivedAt: null } });
        await f.appendReport('The later original still arrives');
        const later = await intake.prepare('natural');
        expect(later?.workerUpdates).toMatchObject([{ ownerState: 'published', result: 'The later original still arrives' }]);
        expect(later?.representedFollowLocalInputIds).toHaveLength(1);
        f.ackTransport.beforeAcknowledge = async () => {};
        await intake.accept(later!);
        expect(await db.sessionMessage.count({ where: { sessionId: f.destination.id, messageRole: 'user' } })).toBe(2);
    });

    it.each([
        { route: 'overlapping', entry: 'source' }, { route: 'rule-only', entry: 'source' },
        { route: 'ordinary-only', entry: 'receiver' },
    ] as const)('settles muted originals across manager, ordinary and rule routes without replay after removal ($route, $entry)', async ({ route, entry }) => {
        const f = await fixture('in_progress', { preset: 'everything' });
        if (route !== 'rule-only') await f.follow({ preset: 'everything' });
        if (route !== 'overlapping') await f.detachManager();
        const homeId = await getOrCreateServerIdentityId();
        if (route !== 'ordinary-only') expect(await setAccountFollowRule({ accountId: f.account.id, authentication: f.authentication, ruleId: randomUUID(), mutation: {
            receiver: { kind: 'session', sessionId: f.destination.id }, expectedVersion: -1,
            content: { t: 'plain', v: { v: 1, enabled: true,
                filter: normalizeSessionListFilterV1({ homeServerIds: [homeId], startedBy: ['you', 'other_account', 'triggers', 'agents'] }),
                policy: { preset: 'everything' } } },
        } })).toMatchObject({ ok: true });
        const intake = await f.originals(false, entry);
        const otherDestination = await db.session.create({ data: { accountId: f.account.id, tag: randomUUID(),
            encryptionMode: 'plain', active: true, metadata: JSON.stringify({ machineId: intake.machine.id, path: '/control', host: 'host' }) } });
        await db.session.update({ where: { id: otherDestination.id }, data: { runtimeMachineTarget: {
            homeId, accountId: f.account.id, sessionId: otherDestination.id,
            machineId: intake.machine.id, installationId: intake.machine.installationId!,
        } } });
        await db.accessKey.create({ data: { accountId: f.account.id, sessionId: otherDestination.id, machineId: intake.machine.id, data: 'opaque' } });
        expect(await setSessionFollowSource({ accountId: f.account.id, destinationSessionId: otherDestination.id,
            sourceSessionId: f.source.id, policy: { preset: 'everything' }, authentication: f.authentication })).toMatchObject({ ok: true });
        const changeMute = (operation: 'set' | 'remove') => changeDeliveryMute({ accountId: f.account.id,
            receiver: { kind: 'session', sessionId: f.destination.id }, scope: { kind: 'sender_session', sessionId: f.source.id },
            operation, authentication: f.authentication });
        expect(await changeMute('set')).toMatchObject({ ok: true });
        await f.appendReport('Muted report');
        await f.appendReply('Muted completion', 'muted-turn');
        await intake.dispatchPending();
        if (entry === 'receiver') await intake.dispatchReceiverRange({ destinationSessionId: otherDestination.id,
            observations: (await inTx(tx => observePendingSessionFollowForDestinationInTx(tx, {
                destinationSessionId: otherDestination.id,
                principal: { kind: 'destination_runtime', destinationRuntimeAccountId: f.account.id, authentication: f.authentication },
            }))).observations });
        const retained = route === 'overlapping' ? 3 : 0;
        expect(await db.sessionPendingMessage.count({ where: { sessionId: f.destination.id, status: 'queued' } })).toBe(retained);
        expect(await db.sessionPendingMessage.count({ where: { sessionId: otherDestination.id, status: 'queued' } })).toBe(3);
        expect(await changeMute('remove')).toMatchObject({ ok: true });
        intake.restart();
        await intake.dispatchPending();
        await intake.dispatchReceiverPending();
        expect(await db.sessionPendingMessage.count({ where: { sessionId: f.destination.id, status: 'queued' } }),
            'recovery preserves existing admission and suppression without replay').toBe(retained);
        expect(await db.sessionPendingMessage.count({ where: { sessionId: otherDestination.id, status: 'queued' } })).toBe(3);
        await f.appendReport('Fresh report');
        await intake.dispatchPending();
        const fresh = await db.sessionPendingMessage.findMany({ where: { sessionId: f.destination.id, status: 'queued' },
            orderBy: { position: 'desc' } });
        expect(fresh).toHaveLength(retained + 1);
        const receipt = readStoredSessionInputAdmissionReceipt(fresh[0]!.inputAdmissionReceipt)!;
        expect(receipt.followRelations?.map(reason => reason.relation).sort() ?? []).toEqual(route === 'overlapping' ? ['follower', 'manager']
            : route === 'ordinary-only' ? ['follower'] : []);
        expect(receipt.followSources ?? []).toHaveLength(route === 'ordinary-only' ? 0 : 1);
    });

    it('accepts an observed host loss as one failed Turn through manager, ordinary and rule routes, then accepts a distinct later Turn', async () => {
        const f = await fixture('in_progress', { preset: 'important' });
        await f.follow({ preset: 'quiet' });
        const ruleId = randomUUID();
        const ruleScope = { accountId: f.account.id, authentication: f.authentication, ruleId };
        const homeId = await getOrCreateServerIdentityId();
        const unscopedFilter = normalizeSessionListFilterV1({ startedBy: ['you', 'other_account', 'triggers', 'agents'] });
        const filterFacts = { serverId: homeId, kind: 'session' as const, startedBy: 'you' as const, scopeMatches: { my_work: true } };
        expect(matchSessionListFilterV1(unscopedFilter, filterFacts, 'daemonRule')).toBe('miss');
        const filter = normalizeSessionListFilterV1({ ...unscopedFilter, homeServerIds: [homeId] });
        expect(matchSessionListFilterV1(filter, filterFacts, 'daemonRule')).toBe('match');
        expect(await setAccountFollowRule({ ...ruleScope, mutation: {
            receiver: { kind: 'session', sessionId: f.destination.id }, expectedVersion: -1,
            content: { t: 'plain', v: { v: 1, enabled: true,
                filter, policy: { preset: 'important' } } },
        } })).toMatchObject({ ok: true });
        const intake = await f.originals();
        expect(await intake.rulesCache.hasEnabledSessionReceiver(f.destination.id)).toBe(true);
        const terminalAt = BigInt(Date.now());
        const partialText = 'Partial result retained after the source host disappeared';
        await db.sessionMessage.create({ data: { sessionId: f.source.id, seq: 2, localId: randomUUID(), messageRole: 'agent',
            content: { t: 'plain', v: { role: 'agent', content: { type: 'codex', data: { type: 'message', message: partialText } } } },
            transcriptObservationProvenance: { kind: 'non_dependent', source: 'external' } } });
        await db.sessionTurn.create({ data: { sessionId: f.source.id, turnId: 'worker-turn', status: 'in_progress',
            startedAt: terminalAt - 1n, updatedAt: terminalAt - 1n,
            transcriptAnchorsJson: JSON.stringify({ startSeqInclusive: 1, endSeqInclusive: 2, finalAssistantMessageSeq: 2 }) } });
        await db.session.update({ where: { id: f.source.id }, data: { seq: 2, active: false } });
        const { stageObservedExit } = await vi.importActual<{
            stageObservedExit: (input: {
                trackedSession: { pid: number; happySessionId: string; activeTurnId: string };
                hostLost: boolean;
                observedAt: number;
                enqueueExactTurnEnd: (mutation: unknown) => Promise<void>;
                releaseMarkerEvidence: () => Promise<void>;
            }) => Promise<unknown>;
        }>('../../../../../cli/src/daemon/sessions/stageObservedExit');
        await stageObservedExit({
            trackedSession: { pid: 2835242, happySessionId: f.source.id, activeTurnId: 'worker-turn' },
            hostLost: true,
            observedAt: Number(terminalAt),
            enqueueExactTurnEnd: async (mutation) => {
                await expect(applySessionTurnMutation({ actorUserId: f.account.id, authentication: f.authentication, mutation }))
                    .resolves.toMatchObject({ ok: true, didApply: true });
            },
            releaseMarkerEvidence: async () => {},
        });
        const failed = await intake.prepare('wake');
        expect(failed?.workerUpdates).toMatchObject([{ ownerState: 'failed', result: partialText,
            runtimeIssueV1: { code: 'session_host_lost', status: 'failed' },
            transcriptPointer: { kind: 'session', sessionId: f.source.id, seq: 2 } }]);
        expect(failed?.representedFollowLocalInputIds).toHaveLength(1);
        const localId = failed!.representedFollowLocalInputIds![0]!;
        const custodyKey = { sessionId_localId: {
            sessionId: f.destination.id, localId,
        } };
        const admitted = await db.sessionPendingMessage.findUnique({ where: custodyKey })
            ?? await db.sessionMessage.findUniqueOrThrow({ where: custodyKey });
        const receipt = readStoredSessionInputAdmissionReceipt(admitted.inputAdmissionReceipt)!;
        expect(receipt.followDeliveryV1).toMatchObject({ original: { sourceSessionId: f.source.id,
            sourceTurn: { id: 'worker-turn', status: 'failed' } }, event: { kind: 'failed_or_stopped' } });
        expect(receipt.followRelations?.map(row => row.relation).sort()).toEqual(['follower', 'manager']);
        expect(receipt.followSources).toMatchObject([{ rule: { ruleId }, sourceTurn: { id: 'worker-turn', status: 'failed' } }]);
        expect((await db.session.findUniqueOrThrow({ where: { id: f.source.id } })).latestReadyEventSeq).toBeNull();
        const firstOriginal = { sourceSessionId: f.source.id, sourceTurn: { id: 'worker-turn', status: 'failed' as const } };
        expect(intake.rulesCache.originalWork.state(f.destination.id, firstOriginal)).toBe('admitted');
        await intake.accept(failed!);
        expect(await getAccountFollowRule(ruleScope)).toMatchObject({ ok: true, value: { rule: { sources: [{
            sourceSessionId: f.source.id, delivered: { turn: { id: 'worker-turn', status: 'failed' } },
        }] } } });
        expect(await db.sessionMessage.count({ where: { sessionId: f.destination.id, messageRole: 'user' } })).toBe(1);
        intake.sourceChanged(f.destination.id, true, true);
        await vi.waitFor(() => expect(intake.recoveries).toHaveLength(1));
        await intake.recoveries[0];
        expect(intake.rulesCache.originalWork.state(f.destination.id, firstOriginal)).toBeUndefined();
        intake.restart();
        expect(await intake.prepare('wake')).toBeNull();

        await f.appendTurnInput('later-failed-turn');
        await db.sessionTurn.create({ data: { sessionId: f.source.id, turnId: 'later-failed-turn', status: 'failed',
            startedAt: terminalAt + 1n, updatedAt: terminalAt + 2n, terminalAt: terminalAt + 2n,
            transcriptAnchorsJson: JSON.stringify({ startSeqInclusive: 3, endSeqInclusive: 3 }) } });
        await db.session.update({ where: { id: f.source.id }, data: { latestTurnId: 'later-failed-turn' } });
        const later = await intake.prepare('wake');
        expect(later?.workerUpdates).toMatchObject([{ ownerState: 'failed' }]);
        expect(later?.representedFollowLocalInputIds).toHaveLength(1);
        expect(later!.representedFollowLocalInputIds![0]).not.toBe(localId);
        await intake.accept(later!);
        intake.sourceChanged(f.destination.id, true, true);
        await vi.waitFor(() => expect(intake.recoveries).toHaveLength(2));
        await intake.recoveries[1];
        expect(intake.rulesCache.originalWork.state(f.destination.id, {
            sourceSessionId: f.source.id, sourceTurn: { id: 'later-failed-turn', status: 'failed' },
        })).toBeUndefined();
        expect(await db.sessionMessage.count({ where: { sessionId: f.destination.id, messageRole: 'user' } })).toBe(2);
        expect(f.acceptedPrompts).toHaveLength(2);
    });

    it('carries selected Account Voice originals from real observation through accepted prefix ACK, keeping the initial snapshot distinct', async () => {
        const f = await fixture();
        await db.session.update({ where: { id: f.destination.id }, data: { tag: VOICE_TRANSCRIPT_HISTORY_SYSTEM_SESSION_TAG } });
        const runtimeAuthority = { executionRunId: 'voice-run', occurrenceId: 'voice-occurrence',
            parentSessionId: f.destination.id, intent: 'voice_agent' as const, runtimeState: 'active_turn' as const };
        const policy: FollowPolicyV1 = { preset: 'custom', events: {
            update_posted: { delivery: 'quiet', voice: true }, goal_changed: { delivery: 'quiet', voice: false },
            message: { delivery: 'off', voice: false },
        } };
        expect(await setAccountSessionFollow({ accountId: f.account.id, sessionId: f.source.id,
            authentication: f.authentication, preferences: { policy } })).toMatchObject({ ok: true });
        const acknowledgements: Array<Promise<unknown>> = [];
        const session = { ...f.hydrateOptions.session,
            observePendingAccountVoiceFollow: async () => AccountVoiceFollowObservePendingResponseV1Schema.parse({
                ok: true, v: 1, voiceSessionId: f.destination.id, publisherGeneration: '1', executionRunOccurrenceId: runtimeAuthority.occurrenceId,
                observations: await inTx(tx => observePendingAccountVoiceFollowInTx(tx, {
                    accountId: f.account.id, voiceSessionId: f.destination.id, authentication: f.authentication, runtimeAuthority,
                })),
            }),
            acknowledgeAccountVoiceFollow: (request: Omit<AccountVoiceFollowAcknowledgeRequestV1, 'v' | 'voiceSessionId'>) => {
                const parsed = AccountVoiceFollowAcknowledgeRequestV1Schema.parse({ ...request, v: 1, voiceSessionId: f.destination.id });
                const acknowledgement = inTx(tx => acknowledgeAccountVoiceFollowInTx(tx, { ...parsed,
                    accountId: f.account.id, authentication: f.authentication, runtimeAuthority }));
                acknowledgements.push(acknowledgement);
                return acknowledgement;
            },
        };
        const hydrateOptions = { ...f.hydrateOptions, session, disclosure: { level: 'snippets' as const,
            shareRecentMessages: true, shareSessionSummary: true, includeUserMessagesInSnippets: true, snippetsMaxMessages: 1 },
            deps: { ...f.hydrateOptions.deps, fetchTranscriptPage: async (query: { afterSeq?: number; beforeSeq?: number; limit: number }) => {
                const page = await f.hydrateOptions.deps.fetchTranscriptPage({ ...query, limit: query.limit + 1 });
                return { ...page, messages: page.messages.slice(0, query.limit), hasMore: page.messages.length > query.limit };
            } },
        };
        const { createSessionFollowSourceHydrator } = await vi.importActual<{
            createSessionFollowSourceHydrator: (options: typeof hydrateOptions) => (input: {
                observation: SessionFollowPendingObservationV1; signal: AbortSignal;
                readMode?: 'incremental' | 'initial_current_snapshot'; selectionChannel?: 'voice';
            }) => Promise<SessionFollowUpdateEnvelopeV1 | null>;
        }>('../../../../../cli/src/agent/runtime/session/follow/sessionFollowSourceHydrator');
        const hydrateObservation = createSessionFollowSourceHydrator(hydrateOptions);
        const { createSessionFollowContextReconciler } = await vi.importActual<{
            createSessionFollowContextReconciler: (options: { session: typeof session; hydrateObservation: typeof hydrateObservation;
                maxFollowContextUtf8Bytes: number; observer: { kind: 'account_voice'; accountId: string; voiceSessionId: string } }) =>
                (input: { signal: AbortSignal; executionRunId: string }) => Promise<{
                    updates: readonly SessionFollowUpdateEnvelopeV1[];
                    recheckAdmission: (signal: AbortSignal) => Promise<boolean>;
                    acknowledgeAccepted: (input: { kind: 'admitted_input'; localInputId: string; userMessageSeq: number }) => void;
                } | null>;
        }>('../../../../../cli/src/agent/runtime/session/follow/sessionFollowContextReconciler');
        const reconcile = createSessionFollowContextReconciler({ session, hydrateObservation, maxFollowContextUtf8Bytes: 8192,
            observer: { kind: 'account_voice', accountId: f.account.id, voiceSessionId: f.destination.id } });
        const prepare = () => reconcile({ signal: new AbortController().signal, executionRunId: runtimeAuthority.executionRunId });
        const accept = async (prepared: NonNullable<Awaited<ReturnType<typeof prepare>>>) => {
            expect(await prepared.recheckAdmission(new AbortController().signal)).toBe(true);
            const seq = await db.sessionMessage.count({ where: { sessionId: f.destination.id } }) + 1;
            const localInputId = randomUUID();
            await db.sessionMessage.create({ data: { sessionId: f.destination.id, seq, localId: localInputId, messageRole: 'user',
                content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'Continue Voice' } } } } });
            prepared.acknowledgeAccepted({ kind: 'admitted_input', localInputId, userMessageSeq: seq });
            await vi.waitFor(() => expect(acknowledgements.length).toBe(seq));
            expect(await acknowledgements.at(-1)).toMatchObject({ ok: true });
        };
        const initial = await prepare();
        expect(initial?.updates[0]?.recentMessages.map(message => message.seq)).toEqual([1]);
        expect(acknowledgements).toEqual([]);
        await accept(initial!);
        const unselectedRow = (seq: number) => ({
            sessionId: f.source.id, seq, localId: randomUUID(), messageRole: 'agent',
            content: { t: 'plain', v: { role: 'agent', content: { type: 'text', text: 'Unselected ordinary message' } } },
        });
        const pageSize = SESSION_FOLLOW_SOURCE_PROJECTION_MAX_PAGE_ROWS_V1;
        const silentThrough = 1 + pageSize;
        await db.sessionMessage.createMany({ data: Array.from({ length: pageSize }, (_, index) => unselectedRow(index + 2)) });
        await db.session.update({ where: { id: f.source.id }, data: { seq: silentThrough } });
        expect(await prepare()).toBeNull();
        expect(acknowledgements).toHaveLength(1);

        const missingSeq = silentThrough + 1;
        const firstReportSeq = missingSeq + 1;
        const secondReportSeq = firstReportSeq + 1;
        for (const [seq, summary] of [[firstReportSeq, 'First selected original'], [secondReportSeq, 'Second selected original']] as const) {
            await db.sessionMessage.create({ data: { sessionId: f.source.id, seq, localId: randomUUID(), messageRole: 'agent',
                content: { t: 'plain', v: { role: 'agent', content: { type: 'event',
                    data: TranscriptRawAgentEventV1Schema.parse({ type: 'worker-report', summary }) } } } } });
        }
        await db.session.update({ where: { id: f.source.id }, data: { seq: secondReportSeq } });
        expect(await prepare()).toBeNull();
        expect(acknowledgements).toHaveLength(1);

        await db.sessionMessage.create({ data: unselectedRow(missingSeq) });
        const first = await prepare();
        expect(first?.updates[0]?.recentMessages.map(message => message.seq)).toEqual([firstReportSeq]);
        expect(first?.updates[0]?.observed.transcriptSeq).toBe(firstReportSeq);
        expect(first?.updates[0]?.truncated).toBe(true);
        expect(acknowledgements).toHaveLength(1);
        await accept(first!);
        const second = await prepare();
        expect(second?.updates[0]?.recentMessages.map(message => message.seq)).toEqual([secondReportSeq]);
        expect(second?.updates[0]?.observed.transcriptSeq).toBe(secondReportSeq);
        await setAccountSessionFollow({ accountId: f.account.id, sessionId: f.source.id,
            authentication: f.authentication, preferences: { policy: { preset: 'custom', events: {
                goal_changed: { delivery: 'quiet', voice: true },
            } } } });
        expect(await second!.recheckAdmission(new AbortController().signal)).toBe(false);
        expect(acknowledgements).toHaveLength(2);
        await setAccountSessionFollow({ accountId: f.account.id, sessionId: f.source.id,
            authentication: f.authentication, preferences: { policy: { preset: 'custom', events: {
                stalled: { delivery: 'quiet', voice: true },
            } } } });
        expect(await f.offline()).toMatchObject([{ status: 'expired' }]);
        expect((await db.session.findUniqueOrThrow({ where: { id: f.source.id } })).seq).toBe(secondReportSeq);
        const stalled = await prepare();
        expect(stalled?.updates[0]).toMatchObject({ recentMessages: [], observed: { transcriptSeq: secondReportSeq,
            turn: { id: 'worker-turn', status: 'stalled' } } });
        await db.session.update({ where: { id: f.source.id }, data: { active: true } });
        expect(await stalled!.recheckAdmission(new AbortController().signal)).toBe(false);
        expect(acknowledgements).toHaveLength(2);
    });

    it('publishes the reason and reset to a guest reading a followed failure', async () => {
        const f = await fixture('in_progress', { preset: 'important' });
        const guest = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
        await db.sessionGrant.createMany({ data: [f.source.id, f.destination.id].map(sessionId => ({
            principalKind: 'account', sessionId, createdByAccountId: f.account.id, accountId: guest.id, accessLevel: 'view',
        })) });
        const intake = await f.originals();
        const turnId = 'followed-failure';
        await f.appendTurnInput(turnId);
        await f.recordTerminalTurn(turnId, 'failed', { startSeqInclusive: 2, endSeqInclusive: 2 });
        const connectedService = { serviceId: 'happier.agents/openai-codex', profileId: 'owner-profile', groupId: 'owner-pool' };
        const issue = { v: 1, scope: 'primary_session', status: 'failed', source: 'usage_limit',
            occurredAt: 1, code: 'usage_limit',
            usageLimit: { v: 1, resetAtMs: 1000, retryAfterMs: null, quotaScope: 'account', recoverability: 'wait',
                connectedService, quotaSnapshotRef: { ...connectedService, fetchedAtMs: 1 }, planType: 'owner-plan', utilization: 100 } };
        await db.sessionTurn.update({ where: { sessionId_turnId: { sessionId: f.source.id, turnId } },
            data: { lastRuntimeIssueJson: JSON.stringify(issue) } });
        const prepared = await intake.prepare('wake');
        expect(prepared?.workerUpdateEvents).toHaveLength(1);
        await f.commitWorkerWake(prepared!);
        const app = await createAuthenticatedTestApp();
        try {
            registerSessionMessageRoutes(app);
            const response = await app.inject({ method: 'GET', url: `/v1/sessions/${f.destination.id}/messages`,
                headers: { 'x-test-user-id': guest.id } });
            expect(response.statusCode, response.body).toBe(200);
            const card = response.json().messages.find((message: { localId: string }) =>
                message.localId === prepared!.workerUpdateEvents![0]!.localId);
            expect(card?.content.v.content.data.data).toMatchObject({ type: 'worker-update', update: { runtimeIssueV1: {
                code: 'usage_limit', usageLimit: {
                    resetAtMs: 1000, recoverability: 'wait',
                    connectedService: { serviceId: connectedService.serviceId, profileId: null, groupId: null },
                },
            } } });
            expect(JSON.stringify(card)).not.toMatch(/owner-profile|owner-pool|owner-plan|quotaSnapshotRef|utilization/);
        } finally {
            await app.close();
        }
    });

    it('delivers a worker result completed after a lead move to the new lead once', async () => {
        const f = await fixture('in_progress', { preset: 'important' });
        const old = await db.session.create({ data: { accountId: f.account.id, tag: randomUUID(),
            encryptionMode: 'plain', metadata: '{}', active: true } });
        const reassign = (managerSessionId: string, expectedManagerSessionId: string) => setSessionManager({
            accountId: f.account.id, sessionId: f.source.id, managerSessionId, expectedManagerSessionId,
            authentication: f.authentication,
        });
        expect(await reassign(old.id, f.destination.id)).toMatchObject({ ok: true });
        const intake = await f.originals();
        expect(await reassign(f.destination.id, old.id)).toMatchObject({ ok: true });
        await f.appendReply('Result after Hand over', 'handover-result-turn');
        const result = await intake.prepare('wake');
        expect(result?.workerUpdates).toMatchObject([{ ownerState: 'settled', result: 'Result after Hand over' }]);
        await intake.accept(result!);
        expect(f.acceptedPrompts[0]!.split('Result after Hand over')).toHaveLength(2);
        expect(await intake.prepare('wake')).toBeNull();
        const oldLead = await inTx(tx => observePendingSessionFollowForDestinationInTx(tx, {
            principal: { kind: 'destination_runtime', destinationRuntimeAccountId: f.account.id, authentication: f.authentication },
            destinationSessionId: old.id, includeManager: true,
        }));
        expect(oldLead.observations).toEqual([]);
    });

    it('uses stored Important policy for real completion/failure and withdraws a prepared wake after a policy-only edit', async () => {
        const f = await fixture('in_progress', { preset: 'important' });
        const intake = await f.originals();
        // A manager wakes when its own worker finishes, unlike an ordinary follower.
        await f.appendReply('Finished the work', 'policy-turn');
        const finished = await intake.prepare('wake');
        expect(finished?.workerUpdates).toMatchObject([{ ownerState: 'settled', result: 'Finished the work' }]);
        await intake.accept(finished!);
        await f.appendTurnInput('failed-policy-turn');
        const failedSeq = (await db.session.findUniqueOrThrow({ where: { id: f.source.id }, select: { seq: true } })).seq;
        await f.recordTerminalTurn('failed-policy-turn', 'failed', { startSeqInclusive: failedSeq, endSeqInclusive: failedSeq });
        const issue = { v: 1, scope: 'primary_session', status: 'failed', source: 'agent_session_error',
            occurredAt: 1, code: 'provider_endpoint_unavailable',
            failureCause: { code: 'provider_endpoint_unavailable', phase: 'turn', failureReason: 'unknown',
                retryable: true, requestId: 'failed-turn-request' } };
        await db.sessionTurn.update({ where: { sessionId_turnId: { sessionId: f.source.id, turnId: 'failed-policy-turn' } },
            data: { lastRuntimeIssueJson: JSON.stringify(issue) } });
        const failed = await intake.prepare('wake');
        expect(failed?.workerUpdates).toMatchObject([{ ownerState: 'failed', runtimeIssueV1: issue }]);
        await db.sessionFollowEdge.update({ where: { managerSourceSessionId: f.source.id },
            data: { policyJson: serializeFollowPolicyV1({ preset: 'quiet' }) } });
        expect(await failed!.recheckAdmission(new AbortController().signal)).toBe(false);
        expect(await intake.prepare('wake')).toBeNull();
        await f.appendTurnInput('successor-turn');
        await publishAcceptedTurnFixture(f.source.id, 'successor-turn');
        await db.session.update({ where: { id: f.source.id }, data: {
            latestTurnId: 'successor-turn', latestTurnStatus: 'in_progress',
            lastRuntimeIssue: JSON.stringify({ ...issue, failureCause: { ...issue.failureCause, requestId: 'successor-request' } }),
        } });
        const quiet = await intake.prepare('natural', undefined, false, 'admitted');
        expect(quiet?.representedFollowLocalInputIds).toEqual(failed?.representedFollowLocalInputIds);
        expect(quiet?.workerUpdates).toMatchObject([{ ownerState: 'failed', runtimeIssueV1: issue }]);
        await intake.accept(quiet!);
        expect(f.acceptedPrompts.at(-1)).toContain('"requestId":"failed-turn-request"');
        expect(await f.acknowledgements.at(-1)).toMatchObject({ ok: true });
        expect(await inTx(tx => readSessionManagerInTx(tx, f.source.id)))
            .toMatchObject({ deliveredTurnId: 'failed-policy-turn', deliveredTurnStatus: 'failed' });
        expect(await intake.prepare('natural')).toBeNull();
    });

    it.each(['natural', 'wake'] as const)('merges the same original through manager and explicit Follow on %s intake and ACKs both routes', async (intent) => {
        const f = await fixture();
        await f.follow();
        const original = await f.originals();
        await f.appendReport('Occurrence A');
        const prepared = await original.prepare(intent);
        expect(prepared).not.toBeNull();
        expect(prepared?.workerUpdates).toMatchObject([{ result: 'Occurrence A',
            deliverables: [{ kind: 'workspace_file', sessionId: f.source.id, path: 'report-2.md' }] }]);
        await original.accept(prepared!);
        expect(f.acceptedPrompts[0]!.split('Occurrence A')).toHaveLength(2);
        expect(await Promise.all(f.acknowledgements)).toEqual([
            expect.objectContaining({ ok: true }),
        ]);
        expect((await f.observe()).observations).toEqual([]);
        expect(await original.prepare(intent)).toBeNull();
        expect(await db.sessionMessage.count({ where: { sessionId: f.destination.id, acceptedTurnId: 'receiver-turn' } })).toBe(1);
    });

    it.each([
        ['natural', 'person_wrote'], ['wake', 'person_wrote'],
        ['natural', 'goal_changed'], ['wake', 'goal_changed'],
    ] as const)('accepts one %s direction notice for %s and settles both manager and ordinary routes', async (intent, eventKind) => {
        const f = await fixture('in_progress', { preset: 'custom', events: { [eventKind]: { delivery: 'interrupt' } } });
        await f.follow({ preset: 'quiet' });
        const original = await f.originals();
        const localId = randomUUID();
        const human = buildTrustedHostSessionInputAdmissionV1('ui');
        const receipt = { v: 1 as const, issuer: 'authenticatedAccount' as const,
            actorAccountId: f.account.id, sessionRelationship: 'owner' as const };
        await db.sessionMessage.create({ data: { sessionId: f.source.id, seq: 2, localId,
            messageRole: eventKind === 'goal_changed' ? 'agent' : 'user',
            ...(eventKind === 'person_wrote' ? { inputAdmissionReceipt: receipt } : {}),
            content: { t: 'plain', v: eventKind === 'goal_changed'
                ? { role: 'agent', content: { type: 'event', id: localId, data: TranscriptRawAgentEventV1Schema.parse({ type: 'goal-changed' }) } }
                : { role: 'user', content: { type: 'text', text: 'Private source direction' },
                    meta: {
                        happierInputAuthorityV1: settleSessionInputRequestV1({ request: human.request,
                            currentSessionPermissionCeiling: 'default', inputAdmissionReceipt: receipt }),
                        happierProvenanceV1: settleSessionMessageProvenanceV1({ request: human.request,
                            requestedProvenance: human.provenance, inputAdmissionReceipt: receipt }),
                    } } },
        } });
        await db.session.update({ where: { id: f.source.id }, data: { seq: 2 } });
        const prepared = await original.prepare(intent);
        expect(prepared?.updates).toHaveLength(1);
        expect(prepared!.updates[0]!.recentMessages).toHaveLength(1);
        expect(prepared!.updates[0]!.recentMessages[0]).toMatchObject({ seq: 2,
            ...(eventKind === 'goal_changed' ? { event: { kind: 'goal_changed' } } : { provenance: { kind: 'happierApp' } }) });
        expect(prepared!.workerUpdates).toBeUndefined();
        await original.accept(prepared!);
        expect(f.acceptedPrompts[0]).not.toContain('Private source direction');
        expect(await Promise.all(f.acknowledgements)).toEqual([
            expect.objectContaining({ ok: true, delivered: expect.objectContaining({ transcriptSeq: 2 }) }),
        ]);
        expect((await f.observe()).observations).toEqual([]);
    });

    it('retries an accepted original ACK at the next boundary without materializing or accepting it again', async () => {
        const f = await fixture();
        await f.follow();
        const original = await f.originals();
        await f.appendReport('Accepted original awaiting progress');
        const prepared = await original.prepare('natural');
        expect(prepared?.representedFollowLocalInputIds).toHaveLength(1);
        f.ackTransport.retryable = true;
        await original.accept(prepared!);
        expect(await f.acknowledgements[0]).toMatchObject({ ok: false, error: 'retryable' });
        expect(await original.prepare('natural')).toBeNull();
        expect(f.acknowledgements).toHaveLength(2);
        f.ackTransport.retryable = false;
        expect(await original.prepare('natural')).toBeNull();
        expect(f.acknowledgements).toHaveLength(3);
        expect(await f.acknowledgements[2]).toMatchObject({ ok: true });
        expect((await f.observe()).observations).toEqual([]);
        expect(f.acceptedPrompts).toHaveLength(1);
        expect(await db.sessionMessage.count({ where: { sessionId: f.destination.id, acceptedTurnId: 'receiver-turn' } })).toBe(1);
    });

    it.each([false, true])('rejoins accepted original custody after a pre-commit ACK failure and leaves the unrepresented suffix in order (B5 active: %s)', async b5 => {
        const f = await fixture();
        await f.follow();
        const original = await f.originals();
        await f.appendReport('Occurrence A');
        const addressed = b5 ? await (async () => {
            const content = { v: 1 as const, parts: [
                { t: 'mention' as const, participant: { kind: 'session' as const, sessionId: f.destination.id } },
                { t: 'text' as const, text: 'A separate addressed question' },
            ] };
            const request = buildDiscussionMutationRequestBodyV1({
                kind: 'create', creationLocalId: randomUUID(), titleContent: { t: 'plain', v: { v: 1, title: 'B5 addressing' } },
                participants: [{ kind: 'session', sessionId: f.destination.id }],
                firstMessage: { localId: randomUUID(), content: { t: 'plain', v: content }, authoredContent: content,
                    mentionedAccountIds: [], mentionedSessionIds: [f.destination.id] },
            });
            const created = await createDiscussion({ actorAccountId: f.account.id, authentication: f.authentication, request });
            if (!created.ok) throw new Error(created.error);
            const message = created.value.firstMessage;
            if (!message) throw new Error('The addressed Discussion had no committed message');
            const { observations } = await f.observe();
            const discussion = observations.find(row => !('sourceSessionId' in row) && 'addressing' in row);
            expect(discussion).toMatchObject({ addressing: { messageId: message.id, participantSessionId: f.destination.id } });
            const observation = observations.find(row => 'sourceSessionId' in row && row.relation === 'manager');
            if (!observation || !('sourceSessionId' in observation) || observation.relation !== 'manager' || 'kind' in observation)
                throw new Error('Expected the current manager observation');
            const wakeObservations = [{ policy: observation.policy, sourceSessionId: f.source.id,
                relation: 'manager' as const, attachedAt: observation.attachedAt, expected: observation.delivered, consumed: observation.observed }];
            const wakeAdmission = { observations: wakeObservations, eventLocalId: deriveSessionFollowWakeEventLocalIdV1({
                destinationSessionId: f.destination.id, publisherGeneration: '1', observations: wakeObservations,
            }) };
            const input = await db.sessionMessage.findFirstOrThrow({ where: { sessionId: f.source.id, seq: 1 } });
            await db.sessionMessage.update({ where: { id: input.id }, data: {
                autonomousExchangeState: { v: 1, observedStarts: 5, pauseAtStarts: null, stopped: false, afterTurns: 5 },
            } });
            expect((await f.observe({ wakeAdmission })).wakeAdmission).toMatchObject({ status: 'held', code: 'autonomous_check_in' });
            return discussion;
        })() : null;
        const first = await original.prepare('natural');
        f.ackTransport.beforeAcknowledge = async () => { throw new Error('ACK transport failed before progress transaction'); };
        await original.accept(first!);
        await Promise.allSettled(f.acknowledgements);
        expect(await db.sessionMessage.count({ where: { sessionId: f.destination.id, acceptedTurnId: 'receiver-turn' } })).toBe(1);
        const secondSeq = await f.appendReport('Occurrence B');
        const suffix = [await f.appendReport('Occurrence C'), await f.appendReport('Occurrence D')];
        await db.session.update({ where: { id: f.destination.id }, data: { publisherGeneration: 2n } });
        await f.detachManager();
        await f.follow({ preset: 'everything' });
        expect(await first!.recheckAdmission(new AbortController().signal)).toBe(false);
        f.ackTransport.beforeAcknowledge = async () => {};
        original.restart();
        const restarted = await original.prepare('natural');
        await original.accept(restarted!);
        expect(f.acceptedPrompts.map(prompt => prompt.split('Occurrence A').length - 1)).toEqual([1, 0]);
        expect(f.acceptedPrompts.map(prompt => prompt.split('Occurrence B').length - 1)).toEqual([0, 1]);
        expect(await Promise.all(f.acknowledgements.slice(1))).toEqual([
            expect.objectContaining({ ok: true, delivered: expect.objectContaining({ transcriptSeq: secondSeq }) }),
        ]);
        const pending = await db.sessionPendingMessage.findMany({
            where: { sessionId: f.destination.id, status: 'queued' },
            orderBy: [{ position: 'asc' }, { createdAt: 'asc' }, { localId: 'asc' }],
        });
        expect(pending.map(row => {
            const occurrence = readStoredSessionInputAdmissionReceipt(row.inputAdmissionReceipt)?.followDeliveryV1?.original;
            return occurrence && 'sourceMessage' in occurrence ? occurrence.sourceMessage.seq : null;
        })).toEqual(suffix);
        expect(await db.sessionMessage.count({ where: { sessionId: f.destination.id, acceptedTurnId: 'receiver-turn' } })).toBe(2);
        for (const row of pending) {
            const next = await original.prepare('natural');
            expect(next?.representedFollowLocalInputIds).toEqual([row.localId]);
            await original.accept(next!);
        }
        expect((await f.observe()).observations).toEqual(addressed ? [addressed] : []);
        expect(await original.prepare('natural')).toBeNull();
        expect(await db.sessionMessage.count({ where: { sessionId: f.destination.id, acceptedTurnId: 'receiver-turn' } })).toBe(4);
    });

    it.each([
        { entry: 'receiver', boundary: 'admission' }, { entry: 'receiver', boundary: 'routes' },
        { entry: 'source', boundary: 'admission' }, { entry: 'source', boundary: 'routes' },
    ] as const)('retains the earlier held original after a $boundary failure through $entry admission instead of accepting its later suffix on Resume', async ({ entry, boundary }) => {
        const f = await fixture();
        await f.detachManager();
        await f.follow({ preset: 'custom', events: { update_posted: { delivery: 'interrupt' } } });
        const original = await f.originals(false, entry);
        const receiver = await db.session.findUniqueOrThrow({ where: { id: f.destination.id } });
        const metadata = writeSessionExplicitStopV1ToMetadata(JSON.parse(receiver.metadata), {
            v: 1, cause: 'explicit_stop', requestId: 'person-stop', requestedAtMs: 1,
        });
        await db.session.update({ where: { id: f.destination.id }, data: { active: false, metadata: JSON.stringify(metadata) } });
        const firstSeq = await f.appendReport('Held reverseA');
        const secondSeq = await f.appendReport('Held reverseB');
        original.admissionFault.originalSeq = firstSeq;
        original.admissionFault.boundary = boundary;
        await original.dispatchPending();
        expect(f.acceptedPrompts).toEqual([]);
        await db.session.update({ where: { id: f.destination.id }, data: { active: true,
            metadata: JSON.stringify(clearSessionExplicitStopV1FromMetadata(metadata, 'person-stop')) } });
        original.restart();
        await original.replacePublisher();
        const blocked = await original.prepare('wake');
        if (blocked) await original.accept(blocked);
        expect(await db.sessionFollowEdge.findMany({ where: { destinationSessionId: f.destination.id },
            select: { deliveredTranscriptSeq: true } })).toEqual([{ deliveredTranscriptSeq: firstSeq - 1 }]);
        expect(await db.sessionPendingMessage.count({ where: { sessionId: f.destination.id } })).toBe(0);
        expect(f.acceptedPrompts).toEqual([]);
        expect((await f.observe()).observations).toEqual([
            expect.objectContaining({ delivered: expect.objectContaining({ transcriptSeq: firstSeq - 1 }) }),
        ]);
        original.admissionFault.originalSeq = null;
        // A recovered receiver/transport is existing push demand. Unchanged
        // preparation passes alone must not retry the held original.
        original.sourceChanged(f.destination.id, true, undefined, true);
        await vi.waitFor(() => expect(original.recoveries).toHaveLength(1));
        await original.recoveries[0];
        const first = await original.prepare('wake');
        expect(first?.workerUpdates).toMatchObject([{ result: 'Held reverseA', transcriptPointer: { seq: firstSeq } }]);
        await original.accept(first!);
        const second = await original.prepare('wake');
        expect(second?.workerUpdates).toMatchObject([{ result: 'Held reverseB', transcriptPointer: { seq: secondSeq } }]);
        await original.accept(second!);
        expect(f.acceptedPrompts.map(prompt => [prompt.includes('Held reverseA'), prompt.includes('Held reverseB')]))
            .toEqual([[true, false], [false, true]]);
        expect((await f.observe()).observations).toEqual([]);
    });

    it('represents two worker reports queued behind a busy receiver in one Follow intake', async () => {
        const f = await fixture();
        await f.detachManager();
        await f.follow({ preset: 'everything' });
        const original = await f.originals();
        const firstSeq = await f.appendReport('First busy report');
        const secondSeq = await f.appendReport('Second busy report');
        await original.dispatchPending();
        const actor = { actorUserId: f.account.id, sessionId: f.destination.id };
        const receiver = await db.session.findUniqueOrThrow({ where: { id: f.destination.id } });
        expect(await materializeNextPendingMessage({ ...actor,
            publisherAuthority: { accountId: f.account.id, sessionId: f.destination.id,
                machineId: original.machine.id, committedFence: receiver.lastActiveAt },
            deliveryState: 'provider', deliveryTiming: 'after_foreground_ready', foregroundState: 'active_unsteerable',
        })).toMatchObject({ ok: true, didMaterialize: false, deferredReason: 'waiting_for_foreground_turn' });
        expect(await db.sessionPendingMessage.count({ where: { sessionId: f.destination.id, status: 'queued' } })).toBe(2);

        const prepared = await original.prepare('wake', undefined, true, 'admitted', true);
        expect(prepared?.workerUpdates).toMatchObject([
            { transcriptPointer: { seq: firstSeq } }, { transcriptPointer: { seq: secondSeq } },
        ]);
        await original.accept(prepared!);
        expect(f.acceptedPrompts).toHaveLength(1);
        expect(await db.sessionMessage.count({ where: { sessionId: f.destination.id, acceptedTurnId: 'receiver-turn' } })).toBe(2);
    });

    it('releases a stopped receiver original once from Resume publisher registration without a metadata cue', async () => {
        const f = await fixture();
        await f.detachManager();
        await f.follow({ preset: 'custom', events: { update_posted: { delivery: 'interrupt' } } });
        const original = await f.originals(true);
        const receiver = await db.session.findUniqueOrThrow({ where: { id: f.destination.id } });
        const held = writeSessionExplicitStopV1ToMetadata(JSON.parse(receiver.metadata), {
            v: 1, cause: 'explicit_stop', requestId: 'registration-resume', requestedAtMs: 1,
        });
        await db.session.update({ where: { id: f.destination.id }, data: { metadata: JSON.stringify(held) } });
        await original.stopPublisher();
        const change = () => db.accountChange.findUniqueOrThrow({ where: { accountId_kind_entityId: {
            accountId: f.account.id, kind: 'session', entityId: f.destination.id,
        } } });
        let cursor = (await change()).cursor;
        const seq = await f.appendReport('Held until explicit Resume registration');
        original.admissionFault.originalSeq = seq;
        await original.dispatchPending();
        // Hold an unavailable transport admission, rather than accepted Pending
        // custody which Resume can already consume without another admission.
        expect(await db.sessionPendingMessage.count({ where: { sessionId: f.destination.id } })).toBe(0);
        expect(f.acceptedPrompts).toEqual([]);
        const attempts = () => original.requests.filter(request => request.url === `/v2/sessions/${f.destination.id}/pending`);
        const heldAttempts = attempts().length;
        for (let index = 0; index < 20; index++) {
            await inTx(tx => markAccountChanged(tx, { accountId: f.account.id, kind: 'session', entityId: f.destination.id,
                hint: { metadataVersion: index + 1, followSourceChanged: false } }));
            const title = await change();
            const available = readSessionFollowReceiverAvailabilityChangedV1(title, cursor);
            expect(available).toBe(false);
            original.sourceChanged(f.destination.id, true, undefined, available);
            cursor = title.cursor;
        }
        await new Promise<void>(resolve => setImmediate(resolve));
        expect(original.recoveries).toHaveLength(0);
        expect(attempts()).toHaveLength(heldAttempts);
        expect(f.acceptedPrompts).toEqual([]);
        original.admissionFault.originalSeq = null;
        // Resume clears the hold without publishing a metadata-specific cue.
        // Its real registration is the producer of the existing availability fact.
        await db.session.update({ where: { id: f.destination.id }, data: {
            metadata: JSON.stringify(clearSessionExplicitStopV1FromMetadata(held, 'registration-resume')),
        } });
        await original.replacePublisher();
        const resumed = await change();
        const available = readSessionFollowReceiverAvailabilityChangedV1(resumed, cursor);
        expect(available).toBe(true);
        original.sourceChanged(f.destination.id, true, undefined, available);
        await vi.waitFor(() => expect(original.recoveries).toHaveLength(1));
        await original.recoveries[0];
        expect(attempts()).toHaveLength(heldAttempts + 1);
        expect(await db.sessionPendingMessage.count({ where: { sessionId: f.destination.id } })).toBe(1);
        const prepared = await original.prepare('wake');
        expect(prepared?.workerUpdates).toMatchObject([{ result: 'Held until explicit Resume registration', transcriptPointer: { seq } }]);
        await original.accept(prepared!);
        expect(await original.prepare('wake')).toBeNull();
        expect(attempts()).toHaveLength(heldAttempts + 1);
        expect(f.acceptedPrompts).toHaveLength(1);
    });

    it('admits a terminal Turn only after earlier original reports are represented', async () => {
        const f = await fixture();
        const original = await f.originals(true);
        const reportSeq = await f.appendReport('Original report remains unadmitted');
        await f.appendReply('Later source completion', 'completed-after-report');
        original.admissionFault.originalSeq = reportSeq;
        await original.dispatchPending();
        expect(await db.sessionPendingMessage.count({ where: { sessionId: f.destination.id } })).toBe(0);
        const legacyReconcile = f.makeReconciler();
        expect(await f.wake(legacyReconcile)).toBeNull();
        expect(await inTx(tx => readSessionManagerInTx(tx, f.source.id))).toMatchObject({ deliveredTranscriptSeq: reportSeq - 1 });
        original.admissionFault.originalSeq = null;
        original.sourceChanged(f.destination.id, true, undefined, true);
        await vi.waitFor(() => expect(original.recoveries).toHaveLength(1));
        await original.recoveries[0];
        const recovered = await original.prepare('natural', 8192);
        expect(recovered?.representedFollowLocalInputIds).toHaveLength(1);
        expect(recovered?.workerUpdates).toMatchObject([{ ownerState: 'published', result: 'Original report remains unadmitted' }]);
        await original.accept(recovered!);
        const finalOriginal = await original.prepare('natural', 8192);
        expect(finalOriginal?.representedFollowLocalInputIds).toHaveLength(1);
        await original.accept(finalOriginal!);
        expect(f.acceptedPrompts[1]).toContain('Later source completion');
        expect(await inTx(tx => readSessionManagerInTx(tx, f.source.id))).toMatchObject({ deliveredTranscriptSeq: 4 });
        const terminal = await original.prepare('natural');
        expect(terminal?.workerUpdates).toMatchObject([{ ownerState: 'settled', result: 'Later source completion' }]);
        await original.accept(terminal!);
        expect(await f.wake(legacyReconcile)).toBeNull();
    });

    it.each(['receiver', 'source'] as const)('preserves the CONT14 originals 7–11 and private deliverable across held publisher replacement and bounded intake (%s)', async entry => {
        const f = await fixture('in_progress', { preset: 'quiet' });
        for (let index = 0; index < 5; index++) await f.appendTurnInput(`earlier-turn-${index}`);
        await f.follow({ preset: 'quiet' });
        const original = await f.originals(true, entry);
        const receiver = await db.session.findUniqueOrThrow({ where: { id: f.destination.id } });
        const held = writeSessionExplicitStopV1ToMetadata(JSON.parse(receiver.metadata), {
            v: 1, cause: 'explicit_stop', requestId: 'cont14-person-stop', requestedAtMs: 1,
        });
        await db.session.update({ where: { id: f.destination.id }, data: { active: false, metadata: JSON.stringify(held) } });
        const artifactId = randomUUID();
        const summaries = ['Quiet', 'A'.repeat(2479), 'B'.repeat(2479), 'Report A', 'Report B'];
        const seqs: number[] = [];
        for (const [index, summary] of summaries.entries()) seqs.push(await f.appendReport(summary,
            index === 3 ? [{ kind: 'artifact', artifactId }] : []));
        expect(seqs).toEqual([7, 8, 9, 10, 11]);
        await original.dispatchPending();
        expect(f.acceptedPrompts).toEqual([]);
        expect(f.acknowledgements).toEqual([]);
        await db.session.update({ where: { id: f.destination.id }, data: { active: true,
            metadata: JSON.stringify(clearSessionExplicitStopV1FromMetadata(held, 'cont14-person-stop')) } });
        await original.replacePublisher();
        original.restart();
        const prefix = await original.prepare('natural', 4096, true);
        expect(original.deliveries).toHaveLength(5);
        expect(prefix?.workerUpdates?.map(update => update.transcriptPointer?.kind === 'session' ? update.transcriptPointer.seq : null))
            .toEqual([7, 8, 9]);
        expect(prefix?.workerUpdates?.[2]).toMatchObject({
            truncated: true, transcriptPointer: { kind: 'session', sessionId: f.source.id, seq: 9 },
        });
        await original.accept(prefix!);
        expect(f.acceptedPrompts[0]).not.toContain('Report B');
        expect(f.acceptedPrompts[0]).not.toContain(artifactId);
        // Each ACK reobserves publisher custody independently. Its request order
        // need not match representation order; durable progress must not regress.
        const prefixAcknowledgements = await Promise.all(f.acknowledgements);
        expect(prefixAcknowledgements).toHaveLength(3);
        expect(prefixAcknowledgements).toEqual(expect.arrayContaining([
            expect.objectContaining({ ok: true, delivered: expect.objectContaining({ transcriptSeq: 7 }) }),
            expect.objectContaining({ ok: true, delivered: expect.objectContaining({ transcriptSeq: 8 }) }),
            expect.objectContaining({ ok: true, delivered: expect.objectContaining({ transcriptSeq: 9 }) }),
        ]));
        expect(await inTx(tx => readSessionManagerInTx(tx, f.source.id)))
            .toMatchObject({ deliveredTranscriptSeq: 9 });
        const suffixIds = original.deliveries.slice(3).map(row => row.localInputId);
        expect(await db.sessionPendingMessage.count({ where: { sessionId: f.destination.id, localId: { in: suffixIds } } })).toBe(2);
        const suffix = await original.prepare('natural', 8192, true);
        expect(suffix?.representedFollowLocalInputIds).toEqual(suffixIds);
        expect(suffix?.workerUpdates?.map(update => update.transcriptPointer?.kind === 'session' ? update.transcriptPointer.seq : null))
            .toEqual([10, 11]);
        expect(suffix?.workerUpdates?.[0]?.deliverables).toEqual([{ kind: 'artifact', artifactId }]);
        await original.accept(suffix!);
        expect(f.acceptedPrompts[1]!.indexOf('Report A')).toBeLessThan(f.acceptedPrompts[1]!.indexOf('Report B'));
        expect(f.acceptedPrompts[1]).toContain(artifactId);
        expect(await db.sessionPendingMessage.count({ where: { sessionId: f.destination.id } })).toBe(0);
        expect(await inTx(tx => readSessionManagerInTx(tx, f.source.id)))
            .toMatchObject({ deliveredTranscriptSeq: 11 });
        expect((await f.observe()).observations).toEqual([]);
    });

    it('recovers the CONT16 persisted 8–11 suffix after accepting only original 7 under the successor without replaying source notifications', async () => {
        const f = await fixture('in_progress', { preset: 'quiet' });
        for (let index = 0; index < 5; index++) await f.appendTurnInput(`earlier-turn-${index}`);
        await f.follow({ preset: 'quiet' });
        const original = await f.originals(true, 'source');
        const receiver = await db.session.findUniqueOrThrow({ where: { id: f.destination.id } });
        const held = writeSessionExplicitStopV1ToMetadata(JSON.parse(receiver.metadata), {
            v: 1, cause: 'explicit_stop', requestId: 'cont16-person-stop', requestedAtMs: 1,
        });
        await db.session.update({ where: { id: f.destination.id }, data: { active: false, metadata: JSON.stringify(held) } });
        expect(await f.appendReport('ORC_LIVE_CONT16_QUIET_7', [])).toBe(7);
        await original.dispatchPending();
        const olderObservations = (await f.observe()).observations;
        const artifactId = randomUUID();
        for (const [index, summary] of ['A'.repeat(2479), 'B'.repeat(2479), 'Report A', 'Report B'].entries()) {
            expect(await f.appendReport(summary, index === 2 ? [{ kind: 'artifact', artifactId }] : [])).toBe(index + 8);
        }
        // A lost source notification cannot require reposting an already committed
        // original. Only 7 has Pending custody when the successor first prepares.
        original.admissionFault.originalSeq = 8;
        original.admissionFault.boundary = 'routes';
        await db.session.update({ where: { id: f.destination.id }, data: { active: true,
            metadata: JSON.stringify(clearSessionExplicitStopV1FromMetadata(held, 'cont16-person-stop')) } });
        await original.replacePublisher();
        original.restart();
        const prefix = await original.prepare('natural', 4096, true, 'receiver');
        expect(original.deliveries.map(row => 'sourceMessage' in row.delivery.original ? row.delivery.original.sourceMessage.seq : null)).toEqual([7]);
        expect(prefix?.workerUpdates?.map(update => update.transcriptPointer?.kind === 'session' ? update.transcriptPointer.seq : null)).toEqual([7]);
        await original.accept(prefix!);
        expect(await Promise.all(f.acknowledgements)).toEqual([
            expect.objectContaining({ ok: true, delivered: expect.objectContaining({ transcriptSeq: 7 }) }),
        ]);
        original.admissionFault.originalSeq = null;
        // A delayed 7-only notification must not retire a concurrent range
        // that has already observed all persisted originals through 11. Hold
        // its real route read: a manager without private rules needs no refresh.
        let releaseRoutes!: () => void;
        const routesGate = new Promise<void>(resolve => { releaseRoutes = resolve; });
        let readingRoutes = false;
        // The preceding ACK publishes exact receiver progress. This harness
        // drives the two range consumers below rather than a live Account feed.
        original.rulesCache.observeSourceChange(f.destination.id, true);
        original.routeReadBarrier.beforeRead = async () => {
            if (readingRoutes) return;
            readingRoutes = true;
            await routesGate;
        };
        const countRecoveryLists = () => original.requests.filter(request => {
            const url = new URL(request.url, 'http://localhost');
            return url.pathname.endsWith('/follows/sessions') && url.searchParams.get('projection') === 'recovery';
        }).length;
        const listsBefore = countRecoveryLists();
        const newestRecovery = original.dispatchReceiverPending();
        let olderRecovery: Promise<unknown> | undefined;
        try {
            await vi.waitFor(() => expect(readingRoutes).toBe(true));
            olderRecovery = original.dispatchReceiverPending(olderObservations);
            await vi.waitFor(() => expect(countRecoveryLists()).toBe(listsBefore + 2));
        } finally {
            releaseRoutes();
            await Promise.all([newestRecovery, olderRecovery]);
            original.routeReadBarrier.beforeRead = undefined;
        }
        const suffix = await original.prepare('natural', 16384, true, 'admitted');
        expect(suffix?.workerUpdates?.map(update => update.transcriptPointer?.kind === 'session' ? update.transcriptPointer.seq : null))
            .toEqual([8, 9, 10, 11]);
        expect(suffix?.workerUpdates?.[2]?.deliverables).toEqual([{ kind: 'artifact', artifactId }]);
        await original.accept(suffix!);
        expect(f.acceptedPrompts[1]).toContain(artifactId);
        const suffixAcknowledgements = await Promise.all(f.acknowledgements.slice(1));
        expect(suffixAcknowledgements).toHaveLength(4);
        expect(suffixAcknowledgements).toEqual(expect.arrayContaining([8, 9, 10, 11].map(transcriptSeq =>
            expect.objectContaining({ ok: true, delivered: expect.objectContaining({ transcriptSeq }) }))));
        expect(await inTx(tx => readSessionManagerInTx(tx, f.source.id)))
            .toMatchObject({ deliveredTranscriptSeq: 11 });
        expect(await db.sessionPendingMessage.count({ where: { sessionId: f.destination.id } })).toBe(0);
        expect((await f.observe()).observations).toEqual([]);
    });

    it('wakes an idle Everything manager once when its source heartbeats after publishing the occurrence', async () => {
        const f = await fixture('in_progress', { preset: 'important' });
        await f.follow({ preset: 'everything' });
        // No receiver publisher/foreground turn is registered. Only the source
        // publisher and ordinary Account dispatcher can deliver the wake.
        const original = await f.originals(false, 'source');
        await f.recordTerminalTurn('worker-turn', 'completed', { startSeqInclusive: 1, endSeqInclusive: 1 });
        const seq = 2;
        const localId = randomUUID();
        await db.sessionMessage.create({ data: { sessionId: f.source.id, seq, localId, messageRole: 'event',
            content: { t: 'plain', v: { role: 'agent', content: { type: 'event', id: localId,
                data: TranscriptRawAgentEventV1Schema.parse({ type: 'ready', completedTurnId: 'worker-turn' }) } } },
            transcriptObservationProvenance: { kind: 'non_dependent', source: 'external' } } });
        await db.session.update({ where: { id: f.source.id }, data: { seq, latestReadyEventSeq: seq, latestTurnStatus: 'completed' } });
        let heartbeats = 0;
        original.routeReadBarrier.beforeRead = async () => {
            if (heartbeats++ > 0) return;
            // The real transport boundary races with a heartbeat from the same
            // registered publisher; generation and Machine custody stay current.
            await original.heartbeatSourcePublisher();
        };
        await original.dispatchPending();
        const pending = await db.sessionPendingMessage.findMany({ where: { sessionId: f.destination.id } });
        expect(pending.map(row => readStoredSessionInputAdmissionReceipt(row.inputAdmissionReceipt)?.followDeliveryV1),
            JSON.stringify(original.requests)).toEqual([expect.objectContaining({ delivery: 'wake',
                event: { kind: 'finished' }, original: { sourceSessionId: f.source.id,
                    sourceTurn: { id: 'worker-turn', status: 'completed' } } })]);
        expect((await db.session.findUniqueOrThrow({ where: { id: f.destination.id } })).latestTurnId).toBeNull();
        // Replayed source hints rejoin the existing original's Pending custody.
        await original.dispatchPending();
        expect(await db.sessionPendingMessage.count({ where: { sessionId: f.destination.id } })).toBe(1);
        await original.replacePublisher();
        const prepared = await original.prepare('natural', 16384, true, 'admitted');
        expect(prepared?.representedFollowLocalInputIds).toEqual([pending[0]!.localId]);
        await original.accept(prepared!);
        expect(await db.sessionPendingMessage.count({ where: { sessionId: f.destination.id } })).toBe(0);
        expect(await inTx(tx => readSessionManagerInTx(tx, f.source.id)))
            .toMatchObject({ deliveredTranscriptSeq: 1, deliveredTurnId: 'worker-turn', deliveredTurnStatus: 'completed' });
    });

    it('keeps the settled worker result for a Manager whose publisher went away', async () => {
        const f = await fixture('in_progress', { preset: 'important' });
        const original = await f.originals(true, 'source');
        await original.stopPublisher();
        const finalText = 'The worker finished while the Manager was away.';
        const resultSeq = await f.appendReply(finalText, 'away-manager-turn');
        const readySeq = resultSeq + 1;
        const readyLocalId = randomUUID();
        await db.sessionMessage.create({ data: {
            sessionId: f.source.id, seq: readySeq, localId: readyLocalId, messageRole: 'event',
            content: { t: 'plain', v: { role: 'agent', content: { type: 'event', id: readyLocalId,
                data: TranscriptRawAgentEventV1Schema.parse({ type: 'ready', completedTurnId: 'away-manager-turn' }),
            } } }, transcriptObservationProvenance: { kind: 'non_dependent', source: 'external' },
        } });
        await db.session.update({ where: { id: f.source.id }, data: { seq: readySeq, latestReadyEventSeq: readySeq } });
        await original.dispatchPending();
        const held = await db.sessionPendingMessage.findMany({ where: { sessionId: f.destination.id, status: 'queued' } });
        expect(held.map(row => readStoredSessionInputAdmissionReceipt(row.inputAdmissionReceipt)?.followDeliveryV1))
            .toEqual([expect.objectContaining({ event: { kind: 'finished' },
                original: { sourceSessionId: f.source.id, sourceTurn: { id: 'away-manager-turn', status: 'completed' } } })]);

        await original.replacePublisher();
        original.restart();
        const prepared = await original.prepare('natural', undefined, true, 'admitted');
        expect(prepared?.representedFollowLocalInputIds).toEqual([held[0]!.localId]);
        expect(prepared?.workerUpdates).toMatchObject([{ ownerState: 'settled', result: finalText }]);
        await original.accept(prepared!);
        expect(await original.prepare('natural', undefined, true, 'admitted')).toBeNull();
    });

    it('recovers CONT29 completion past a host-admitted quiet original without a foreground input', async () => {
        const f = await fixture('in_progress', { preset: 'important' });
        await f.follow({ preset: 'everything' });
        const original = await f.originals(true);
        const finalText = 'The worker completed the requested investigation with useful findings.';
        const messageSeq = await f.appendReply(finalText, 'completion-turn', false);
        // Use the current native transcript codec, as in cont29's source row9.
        await db.sessionMessage.updateMany({ where: { sessionId: f.source.id, seq: messageSeq }, data: {
            content: { t: 'plain', v: { role: 'agent', content: { type: 'acp', agentId: 'codex',
                data: { type: 'message', message: finalText } } } },
        } });
        await original.dispatchReceiverPending();
        await original.prepare('natural', 16384, false, 'admitted');
        const quietInput = original.deliveries.at(-1)!;
        expect(quietInput.delivery).toMatchObject({ delivery: 'next_turn', event: { kind: 'message' },
            original: { sourceMessage: { seq: messageSeq } } });
        const pending = await db.sessionPendingMessage.findUniqueOrThrow({ where: { sessionId_localId: {
            sessionId: f.destination.id, localId: quietInput.localInputId } } });
        const receipt = readStoredSessionInputAdmissionReceipt(pending.inputAdmissionReceipt)!;
        const body = pending.content;
        if (body.t !== 'plain') throw new Error('Expected plain host input');
        const record = body.v as { role: string; content: unknown; meta: Record<string, unknown> };
        const request = readSessionInputRequest(record.meta, 'stored');
        if (request?.v !== 1) throw new Error('Expected original host request');
        const authority = settleSessionInputRequestV1({ request, inputAdmissionReceipt: receipt,
            currentSessionPermissionCeiling: 'default' });
        const finalContent = { t: 'plain' as const, v: { ...record, meta: {
            ...withSessionInputAuthority(record.meta, authority),
            happierProvenanceV1: settleSessionMessageProvenanceV1({ request, inputAdmissionReceipt: receipt,
                requestedProvenance: record.meta.happierProvenanceV1 }),
        } } };
        expect(await settlePendingInputAdmission({ actorUserId: f.account.id, sessionId: f.destination.id,
            localId: quietInput.localInputId, publisherAuthority: { accountId: f.account.id,
                sessionId: f.destination.id, machineId: original.machine.id,
                committedFence: (await db.session.findUniqueOrThrow({ where: { id: f.destination.id } })).lastActiveAt },
            decision: { kind: 'admit', finalContent } })).toMatchObject({ ok: true, result: { status: 'accepted' } });
        await f.recordTerminalTurn('completion-turn', 'completed', { startSeqInclusive: messageSeq - 1,
            endSeqInclusive: messageSeq, finalAssistantMessageSeq: messageSeq });
        const completionSeq = messageSeq + 1;
        const completionLocalId = randomUUID();
        await db.sessionMessage.create({ data: { sessionId: f.source.id, seq: completionSeq, localId: completionLocalId, messageRole: 'agent',
            content: { t: 'plain', v: { role: 'agent', content: { type: 'event', id: completionLocalId,
                data: TranscriptRawAgentEventV1Schema.parse({ type: 'ready', completedTurnId: 'completion-turn' }),
            } } }, transcriptObservationProvenance: { kind: 'non_dependent', source: 'external' } } });
        await db.session.update({ where: { id: f.source.id }, data: { seq: completionSeq, latestReadyEventSeq: completionSeq } });
        original.sourceChanged(f.destination.id, true, true);
        await vi.waitFor(() => expect(original.recoveries).toHaveLength(1));
        await Promise.all(original.recoveries);
        const rows = await db.sessionPendingMessage.findMany({ where: { sessionId: f.destination.id } });
        expect(rows.map(row => readStoredSessionInputAdmissionReceipt(row.inputAdmissionReceipt)?.followDeliveryV1),
            JSON.stringify(original.admissionOutcomes))
            .toEqual(expect.arrayContaining([expect.objectContaining({ delivery: 'wake', event: { kind: 'finished' },
                original: { sourceSessionId: f.source.id, sourceTurn: { id: 'completion-turn', status: 'completed' } } })]));
        expect(rows.find(row => row.localId === quietInput.localInputId)?.content).toEqual(finalContent);
        // runHostSessionRuntime prepares admitted wake input as an ordinary
        // primary. Its 'wake' probe is only for no-original context-only input.
        const prepared = await original.prepare('natural', 16384, true, 'admitted');
        expect(prepared?.representedFollowLocalInputIds).toEqual(expect.arrayContaining(rows.map(row => row.localId)));
        expect(prepared?.updates).toEqual(expect.arrayContaining([expect.objectContaining({
            edge: { sourceSessionId: f.source.id, destinationSessionId: f.destination.id },
            recentMessages: expect.arrayContaining([expect.objectContaining({ seq: messageSeq, text: finalText })]),
        })]));
        const prompt = renderSessionInputContextPromptV1({ transformedUserText: '',
            sessionFollowUpdates: prepared!.updates, workerUpdates: prepared!.workerUpdates });
        expect(prompt).toContain(finalText);
        expect(prompt).toContain(f.source.id);
        await original.accept(prepared!);
        expect(await db.sessionPendingMessage.count({ where: { sessionId: f.destination.id } })).toBe(0);
        expect(await inTx(tx => readSessionManagerInTx(tx, f.source.id)))
            .toMatchObject({ deliveredTranscriptSeq: 1, deliveredTurnId: 'completion-turn', deliveredTurnStatus: 'completed' });
        expect(await db.sessionFollowEdge.findUniqueOrThrow({ where: { destinationSessionId_sourceSessionId_relation: {
            destinationSessionId: f.destination.id, sourceSessionId: f.source.id, relation: 'follower',
        } } })).toMatchObject({ deliveredTranscriptSeq: messageSeq, deliveredTurnId: 'completion-turn' });
    });

    it.each(['receiver change', 'reconnect'] as const)('recovers CONT18 originals 9–11 on %s after middle admission timeout and prefix ACK', async event => {
        const f = await fixture('in_progress', { preset: 'quiet' });
        for (let index = 0; index < 5; index++) await f.appendTurnInput(`earlier-turn-${index}`);
        await f.follow({ preset: 'quiet' });
        await db.sessionFollowEdge.updateMany({ where: { sourceSessionId: f.source.id, destinationSessionId: f.destination.id },
            data: writeSessionFollowFrontierColumns(readCurrentSourceSessionFollowFrontier(
                await db.session.findUniqueOrThrow({ where: { id: f.source.id } }))) });
        const original = await f.originals(true, 'source');
        const artifactId = randomUUID();
        for (const [index, summary] of ['Quiet 7', 'A'.repeat(2479), 'B'.repeat(2479), 'Report A', 'Report B'].entries()) {
            expect(await f.appendReport(summary, index === 3 ? [{ kind: 'artifact', artifactId }] : [])).toBe(index + 7);
        }
        original.admissionFault.timeoutAfterCommitSeq = 8;
        await original.dispatchReceiverPending();
        expect(await db.sessionPendingMessage.count({ where: { sessionId: f.destination.id } })).toBe(2);
        expect(await inTx(tx => readSessionManagerInTx(tx, f.source.id))).toMatchObject({ deliveredTranscriptSeq: 6 });
        // The unconfirmed HTTP reply does not undo custody. Resume accepts only
        // the 7/8 prefix, with no source notification or manual recovery pass.
        await original.replacePublisher();
        original.restart();
        const prefix = await original.prepare('natural', 4096, true, 'admitted');
        expect(prefix?.workerUpdates?.map(update => update.transcriptPointer?.kind === 'session' ? update.transcriptPointer.seq : null)).toEqual([7, 8]);
        expect(await prefix!.recheckAdmission(new AbortController().signal)).toBe(true);
        f.acceptedPrompts.push(renderSessionInputContextPromptV1({ transformedUserText: '',
            sessionFollowUpdates: prefix!.updates, workerUpdates: prefix!.workerUpdates }));
        for (const localId of prefix!.representedFollowLocalInputIds!) await original.settleAcceptance(localId);
        const beforeAck = await db.accountChange.findFirstOrThrow({ where: { accountId: f.account.id,
            kind: 'session', entityId: f.destination.id } });
        for (const localId of prefix!.representedFollowLocalInputIds!) prefix!.acknowledgeAccepted({ kind: 'admitted_input',
            localInputId: localId, userMessageSeq: original.deliveries.find(row => row.localInputId === localId)!.userMessageSeq });
        await vi.waitFor(() => expect(f.acknowledgements).toHaveLength(2));
        expect(await Promise.all(f.acknowledgements)).toEqual([7, 8].map(transcriptSeq =>
            expect.objectContaining({ ok: true, delivered: expect.objectContaining({ transcriptSeq }) })));
        expect(await inTx(tx => readSessionManagerInTx(tx, f.source.id))).toMatchObject({ deliveredTranscriptSeq: 8 });
        expect((await f.observe()).observations.length).toBeGreaterThan(0);
        const afterAck = await db.accountChange.findFirstOrThrow({ where: { accountId: f.account.id,
            kind: 'session', entityId: f.destination.id } });
        expect(afterAck.cursor).toBeGreaterThan(beforeAck.cursor);
        original.admissionFault.timeoutAfterCommitSeq = null;
        // A retired requester must not use a receiver hint as delivery authority.
        original.sourceChanged(f.destination.id, false, true);
        await new Promise<void>(resolve => setImmediate(resolve));
        expect(await db.sessionPendingMessage.count({ where: { sessionId: f.destination.id } })).toBe(0);
        if (event === 'receiver change') {
            original.admissionFault.originalSeq = 9;
            original.admissionFault.boundary = 'routes';
            original.sourceChanged(afterAck.entityId, true, true);
            await vi.waitFor(() => expect(original.recoveries).toHaveLength(1));
            await Promise.all(original.recoveries);
            expect(original.requests).toContainEqual({ url: `/v2/sessions/${f.source.id}/follows/occurrence-routes`, status: 503 });
            expect(await db.sessionPendingMessage.count({ where: { sessionId: f.destination.id } })).toBe(0);
            expect(await inTx(tx => readSessionManagerInTx(tx, f.source.id))).toMatchObject({ deliveredTranscriptSeq: 8 });
            original.admissionFault.originalSeq = null;
        }
        const priorRecoveries = original.recoveries.length;
        original.sourceChanged(event === 'receiver change' ? afterAck.entityId : null, true,
            event === 'receiver change' ? true : undefined);
        await vi.waitFor(() => expect(original.recoveries).toHaveLength(priorRecoveries + 1));
        await Promise.all(original.recoveries);
        expect(await db.sessionPendingMessage.count({ where: { sessionId: f.destination.id } })).toBe(3);
        const suffix = await original.prepare('natural', 16384, true, 'admitted');
        expect(suffix?.workerUpdates?.map(update => update.transcriptPointer?.kind === 'session' ? update.transcriptPointer.seq : null)).toEqual([9, 10, 11]);
        expect(suffix?.workerUpdates?.[1]?.deliverables).toEqual([{ kind: 'artifact', artifactId }]);
        await original.accept(suffix!);
        expect(f.acceptedPrompts[1]).toContain(artifactId);
        const suffixAcknowledgements = await Promise.all(f.acknowledgements.slice(2));
        expect(suffixAcknowledgements).toHaveLength(3);
        expect(suffixAcknowledgements).toEqual(expect.arrayContaining([9, 10, 11].map(transcriptSeq =>
            expect.objectContaining({ ok: true, delivered: expect.objectContaining({ transcriptSeq }) }))));
        expect(await inTx(tx => readSessionManagerInTx(tx, f.source.id))).toMatchObject({ deliveredTranscriptSeq: 11 });
        expect(await db.sessionPendingMessage.count({ where: { sessionId: f.destination.id } })).toBe(0);
        expect((await f.observe()).observations).toEqual([]);
        // A repeated accepted ACK must not create an invalidation feedback loop.
        const settledChange = await db.accountChange.findFirstOrThrow({ where: { accountId: f.account.id,
            kind: 'session', entityId: f.destination.id } });
        const last = original.deliveries.at(-1)!;
        const frontiers = sessionFollowInputFrontiers(last.delivery);
        const publisherGeneration = (await db.session.findUniqueOrThrow({ where: { id: f.destination.id } })).publisherGeneration.toString();
        expect(await inTx(tx => acknowledgeAdmittedSessionFollowInputInTx(tx, {
            principal: { kind: 'destination_runtime', destinationRuntimeAccountId: f.account.id, authentication: f.authentication },
            request: { v: 1, destinationSessionId: f.destination.id, sourceSessionId: f.source.id, localInputId: last.localInputId,
                expectedPublisherGeneration: publisherGeneration,
                ...frontiers, consumed: frontiers.observed,
                acceptance: { kind: 'admitted_input', localInputId: last.localInputId, userMessageSeq: last.userMessageSeq } },
        }))).toMatchObject({ ok: true });
        expect((await db.accountChange.findFirstOrThrow({ where: { accountId: f.account.id,
            kind: 'session', entityId: f.destination.id } })).cursor).toBe(settledChange.cursor);
    });

    it('holds a budget-omitted original and its queued suffix, then accepts the exact prefix before the later report', async () => {
        const f = await fixture();
        await f.follow();
        const original = await f.originals();
        const firstSeq = await f.appendReport('First original A');
        await f.appendReport(`Later original B ${'detail '.repeat(300)}`);
        const full = await original.prepare('natural');
        expect(full?.representedFollowLocalInputIds).toHaveLength(1);
        // The real provider queue owns FIFO materialization. A missing context
        // budget must leave the current input unresolved and its suffix queued.
        const omitted = await original.prepare('natural', 1);
        expect(omitted?.representedFollowLocalInputIds ?? []).toEqual([]);
        expect(f.acceptedPrompts).toEqual([]);
        expect(f.acknowledgements).toEqual([]);
        expect(await db.sessionMessage.count({ where: { sessionId: f.destination.id } })).toBe(0);
        expect(await db.sessionPendingMessage.count({ where: { sessionId: f.destination.id, status: 'queued' } })).toBe(2);
        const prefix = await original.prepare('natural');
        await original.accept(prefix!);
        expect(f.acceptedPrompts[0]).toContain('First original A');
        expect(f.acceptedPrompts[0]).not.toContain('Later original B');
        expect(await Promise.all(f.acknowledgements)).toEqual([
            expect.objectContaining({ ok: true, delivered: expect.objectContaining({ transcriptSeq: firstSeq }) }),
        ]);
        expect(await inTx(tx => readSessionManagerInTx(tx, f.source.id)))
            .toMatchObject({ deliveredTranscriptSeq: firstSeq });
        const rest = await original.prepare('natural');
        await original.accept(rest!);
        expect(f.acceptedPrompts[1]).not.toContain('First original A');
        expect(f.acceptedPrompts[1]!.split('Later original B')).toHaveLength(2);
        expect(await Promise.all(f.acknowledgements.slice(1))).toEqual([
            expect.objectContaining({ ok: true }),
        ]);
        expect((await f.observe()).observations).toEqual([]);
    });

    it('delivers an original older than a source page before its later report and terminal outcome', async () => {
        const f = await fixture();
        await f.follow();
        const original = await f.originals();
        const firstSeq = await f.appendReport('Aged original finding');
        const count = SESSION_FOLLOW_SOURCE_PROJECTION_MAX_PAGE_ROWS_V1 + 1;
        await db.sessionMessage.createMany({ data: Array.from({ length: count }, (_, index) => ({
            sessionId: f.source.id, seq: firstSeq + index + 1, localId: randomUUID(), messageRole: 'event',
            content: { t: 'plain', v: { role: 'agent', content: { type: 'codex',
                data: { type: 'token_count' } } } },
        })) });
        await db.session.update({ where: { id: f.source.id }, data: { seq: firstSeq + count } });
        const secondSeq = await f.appendReport('Later original finding');
        await f.appendReply('Actual later final result', 'later-turn');
        const prepared = await original.prepare('natural');
        expect(prepared?.workerUpdates).toMatchObject([{ ownerState: 'published', result: 'Aged original finding',
            deliverables: [{ kind: 'workspace_file', sessionId: f.source.id, path: `report-${firstSeq}.md` }],
            transcriptPointer: { kind: 'session', sessionId: f.source.id, seq: firstSeq } }]);
        await original.accept(prepared!);
        expect(f.acceptedPrompts[0]).not.toContain('Later original finding');
        expect(f.acceptedPrompts[0]).not.toContain('Actual later final result');
        expect(await inTx(tx => readSessionManagerInTx(tx, f.source.id)))
            .toMatchObject({ deliveredTranscriptSeq: firstSeq, deliveredTurnId: null });
        const later = await original.prepare('natural');
        expect(later?.workerUpdates).toMatchObject([{ ownerState: 'published', result: 'Later original finding',
            transcriptPointer: { kind: 'session', sessionId: f.source.id, seq: secondSeq } }]);
        await original.accept(later!);
        expect(f.acceptedPrompts[1]).not.toContain('Aged original finding');
        expect(f.acceptedPrompts[1]).not.toContain('Actual later final result');
        expect(await inTx(tx => readSessionManagerInTx(tx, f.source.id)))
            .toMatchObject({ deliveredTranscriptSeq: secondSeq, deliveredTurnId: null });
        const finalOriginal = await original.prepare('natural');
        expect(finalOriginal?.representedFollowLocalInputIds).toHaveLength(1);
        await original.accept(finalOriginal!);
        expect(f.acceptedPrompts[2]).toContain('Actual later final result');
        expect(f.acceptedPrompts[2]).not.toContain('Later original finding');
        expect(await inTx(tx => readSessionManagerInTx(tx, f.source.id)))
            .toMatchObject({ deliveredTranscriptSeq: secondSeq + 2, deliveredTurnId: null });
        const terminal = await original.prepare('wake');
        expect(terminal?.workerUpdates).toMatchObject([{ ownerState: 'settled', result: 'Actual later final result' }]);
        await original.accept(terminal!);
        expect(await Promise.all(f.acknowledgements)).toEqual([
            expect.objectContaining({ ok: true }), expect.objectContaining({ ok: true }),
            expect.objectContaining({ ok: true }), expect.objectContaining({ ok: true }),
        ]);
        expect(await inTx(tx => readSessionManagerInTx(tx, f.source.id)))
            .toMatchObject({ deliveredTurnId: 'later-turn', deliveredTurnStatus: 'completed' });
    });

    it('accepts distinct originals with identical text independently through overlapping routes', async () => {
        const f = await fixture();
        await f.follow();
        const original = await f.originals();
        const firstSeq = await f.appendReport('Identical original text');
        const secondSeq = await f.appendReport('Identical original text');
        for (const seq of [firstSeq, secondSeq]) {
            const prepared = await original.prepare('natural');
            expect(prepared?.workerUpdates).toMatchObject([{ result: 'Identical original text',
                transcriptPointer: { kind: 'session', sessionId: f.source.id, seq } }]);
            await original.accept(prepared!);
            expect(await inTx(tx => readSessionManagerInTx(tx, f.source.id)))
                .toMatchObject({ deliveredTranscriptSeq: seq });
        }
        expect(f.acceptedPrompts.map(prompt => prompt.split('Identical original text').length - 1)).toEqual([1, 1]);
        expect(await db.sessionMessage.count({ where: { sessionId: f.destination.id, acceptedTurnId: 'receiver-turn' } })).toBe(2);
        expect(await original.prepare('natural')).toBeNull();
    });

    it('retains the same encrypted original when its grant and manager attachment change before retry', async () => {
        const f = await fixture();
        await f.follow({ preset: 'important' });
        const dataKey = new Uint8Array(32).fill(107);
        const original = await f.originals(true, 'receiver', dataKey);
        await f.appendReport('Prepared encrypted report');
        const prepared = await original.prepare('natural');
        const localId = original.deliveries[0]!.localInputId;
        expect(prepared?.representedFollowLocalInputIds).toEqual([localId]);
        expect(await prepared!.recheckAdmission(new AbortController().signal)).toBe(true);
        const pendingRow = await db.sessionPendingMessage.findUniqueOrThrow({ where: { sessionId_localId: {
            sessionId: f.destination.id, localId,
        } }, select: { localId: true, status: true } });
        expect(pendingRow.status).toBe('queued');

        const previousManager = await inTx(tx => readSessionManagerInTx(tx, f.source.id));
        await db.sessionFollowEdge.delete({ where: { destinationSessionId_sourceSessionId_relation: {
            destinationSessionId: f.destination.id, sourceSessionId: f.source.id, relation: 'follower',
        } } });
        await f.detachManager();
        expect(await prepared!.recheckAdmission(new AbortController().signal)).toBe(false);
        expect((await f.observe({ inputLocalIds: [localId] })).currentSourceSessionIds).not.toContain(f.source.id);
        expect(await setSessionManager({ accountId: f.account.id, sessionId: f.source.id,
            managerSessionId: f.destination.id, expectedManagerSessionId: null, authentication: f.authentication }))
            .toMatchObject({ ok: true });
        const replacementAttachment = new Date(previousManager!.attachedAt.getTime() + 1);
        const replacement = await db.sessionFollowEdge.update({ where: { managerSourceSessionId: f.source.id },
            data: { attachedAt: replacementAttachment } });
        await f.follow({ preset: 'important' });
        expect((await f.observe({ inputLocalIds: [localId] })).observations)
            .toEqual(expect.arrayContaining([expect.objectContaining({ kind: 'admitted_input', localInputId: localId })]));
        await original.replacePublisher();
        original.restart();

        const waiting = await original.prepare('natural', undefined, false, 'admitted');
        expect(waiting?.updates).toMatchObject([{ reason: 'source_unavailable', recentMessages: [] }]);
        expect(waiting?.representedFollowLocalInputIds ?? []).toEqual([]);
        expect(await db.sessionPendingMessage.findMany({ where: { sessionId: f.destination.id, localId },
            select: { localId: true, status: true } })).toEqual([pendingRow]);
        expect(f.acceptedPrompts).toEqual([]);

        original.sourceMaterialController!.installPreparedDataKey({ sourceSessionId: f.source.id, dataKey });
        const recovered = await original.prepare('natural', undefined, false, 'admitted');
        expect(recovered?.representedFollowLocalInputIds).toEqual([localId]);
        await original.accept(recovered!);
        expect(f.acceptedPrompts).toHaveLength(1);
        expect(await db.sessionMessage.findMany({ where: { sessionId: f.destination.id, localId },
            select: { localId: true, acceptedTurnId: true } }))
            .toEqual([{ localId, acceptedTurnId: 'receiver-turn' }]);
        expect(await inTx(tx => readSessionManagerInTx(tx, f.source.id))).toMatchObject({
            attachedAt: replacementAttachment, deliveredTranscriptSeq: replacement.deliveredTranscriptSeq,
        });
    });

    it('retains an overlapping preparation while a route survives and withdraws it after the last route is removed', async () => {
        const f = await fixture();
        await f.follow();
        const original = await f.originals();
        await f.appendReport('Occurrence A');
        const prepared = await original.prepare('natural');
        expect(await prepared!.recheckAdmission(new AbortController().signal)).toBe(true);
        await db.sessionFollowEdge.delete({ where: { destinationSessionId_sourceSessionId_relation: {
            destinationSessionId: f.destination.id, sourceSessionId: f.source.id, relation: 'follower',
        } } });
        expect(await prepared!.recheckAdmission(new AbortController().signal)).toBe(true);
        expect(await inTx(tx => readSessionManagerInTx(tx, f.source.id)))
            .toMatchObject({ deliveredTranscriptSeq: 1 });
        await db.sessionFollowEdge.delete({ where: { destinationSessionId_sourceSessionId_relation: {
            destinationSessionId: f.destination.id, sourceSessionId: f.source.id, relation: 'manager',
        } } });
        expect(await prepared!.recheckAdmission(new AbortController().signal)).toBe(false);
        expect(f.acceptedPrompts).toEqual([]);
        expect(f.acknowledgements).toEqual([]);
        expect(await inTx(tx => readSessionManagerInTx(tx, f.source.id))).toBeNull();
    });

    it.each([
        ['completed', 'settled', 'agent state'], ['completed', 'settled', 'ready event'], ['completed', 'settled', 'transcript'],
        ['failed', 'failed', 'agent state'], ['cancelled', 'cancelled', 'agent state'],
    ] as const)(
        'does not repeat an ACKed %s/%s turn after unrelated %s progress, but delivers the next turn', async (status, ownerState, progress) => {
            const f = await fixture('in_progress', { preset: 'custom', events: {
                finished: { delivery: 'interrupt' }, failed_or_stopped: { delivery: 'interrupt' },
            } });
            const intake = await f.originals();
            await f.advanceTranscript();
            await f.recordTerminalTurn('worker-turn', status, { startSeqInclusive: 1, endSeqInclusive: 2, finalAssistantMessageSeq: 2 });
            const prepared = await intake.prepare('wake');
            expect(prepared?.workerUpdates).toEqual([expect.objectContaining({
                ownerState, result: 'Still working', transcriptPointer: { kind: 'session', sessionId: f.source.id, seq: 2 },
            })]);
            expect(await prepared?.recheckAdmission(new AbortController().signal)).toBe(true);
            expect((await intake.prepare('wake'))?.representedFollowLocalInputIds).toEqual(prepared?.representedFollowLocalInputIds);
            await intake.accept(prepared!);
            expect(await Promise.all(f.acknowledgements)).toEqual([expect.objectContaining({ ok: true })]);
            expect(await inTx(tx => readSessionManagerInTx(tx, f.source.id))).toMatchObject({
                deliveredTurnId: 'worker-turn', deliveredTurnStatus: status, deliveredTranscriptSeq: 1,
            });
            expect((await f.observe()).observations).toMatchObject([{ delivered: { turn: { id: 'worker-turn', status } },
                observed: { transcriptSeq: 2, turn: { id: 'worker-turn', status } } }]);
            expect(await intake.prepare('wake')).toBeNull();

            if (progress !== 'agent state') {
                const localId = randomUUID();
                await db.sessionMessage.create({ data: { sessionId: f.source.id, seq: 3, localId,
                    messageRole: progress === 'ready event' ? 'event' : 'agent',
                    content: { t: 'plain', v: { role: 'agent', content: progress === 'ready event'
                        ? { type: 'event', id: localId, data: TranscriptRawAgentEventV1Schema.parse({ type: 'ready', completedTurnId: 'worker-turn' }) }
                        : { type: 'codex', data: { type: 'message', message: 'Unrelated diagnostic' } } } },
                    transcriptObservationProvenance: { kind: 'non_dependent', source: 'external' } } });
            }
            await db.session.update({ where: { id: f.source.id }, data: progress === 'agent state'
                ? { agentStateVersion: { increment: 1 } }
                : progress === 'ready event' ? { seq: 3, latestReadyEventSeq: 3 } : { seq: 3 } });
            // The shared Follow frontier still observes numeric progress. That
            // progress is not another worker terminal transition.
            expect((await f.observe()).observations).toHaveLength(1);
            expect(await intake.prepare('wake')).toBeNull();
            expect(f.acceptedPrompts).toHaveLength(1);
            // Any unrelated ordinary original retains its own numeric-prefix
            // custody before the next Turn can be represented.
            const unrelated = await intake.prepare('natural');
            if (unrelated) await intake.accept(unrelated);
            const promptCount = f.acceptedPrompts.length;
            await f.appendTurnInput('next-worker-turn');
            await f.recordTerminalTurn('next-worker-turn', status);
            const next = await intake.prepare('wake');
            expect(next?.workerUpdates).toEqual([expect.objectContaining({ ownerState })]);
            expect(next?.representedFollowLocalInputIds?.[0]).not.toBe(prepared?.representedFollowLocalInputIds?.[0]);
            await intake.accept(next!);
            expect(f.acceptedPrompts).toHaveLength(promptCount + 1);
        },
    );

    it('does not re-emit a stalled second Turn while its accepted frontier ACK is still in flight', async () => {
        const f = await fixture('in_progress', { preset: 'custom', events: {
            finished: { delivery: 'interrupt' }, stalled: { delivery: 'interrupt' },
        } });
        const intake = await f.originals();
        await f.advanceTranscript();
        await f.recordTerminalTurn('worker-turn', 'completed', { startSeqInclusive: 1, endSeqInclusive: 2, finalAssistantMessageSeq: 2 });
        const first = await intake.prepare('wake');
        await intake.accept(first!);
        expect(await f.acknowledgements[0]).toMatchObject({ ok: true });

        await f.appendTurnInput('second-worker-turn');
        await db.sessionMessage.create({ data: { sessionId: f.source.id, seq: 4, messageRole: 'agent',
            content: { t: 'plain', v: { role: 'agent', content: { type: 'codex', data: { type: 'message', message: 'Second result' } } } },
            transcriptObservationProvenance: { kind: 'non_dependent', source: 'external' } } });
        await db.session.update({ where: { id: f.source.id }, data: {
            latestTurnId: 'second-worker-turn', latestTurnStatus: 'in_progress', active: false, seq: 4, agentStateVersion: 38,
        } });
        const second = await f.wake();
        expect(second?.workerUpdates).toEqual([expect.objectContaining({ ownerState: 'stalled', result: 'Second result' })]);
        expect(await second!.recheckAdmission(new AbortController().signal)).toBe(true);
        await f.commitWorkerWake(second!);
        let releaseAck!: () => void;
        f.ackTransport.beforeAcknowledge = () => new Promise<void>((resolve) => { releaseAck = resolve; });
        second!.acknowledgeAccepted({ kind: 'context_only_wake', eventLocalId: second!.wakeEventLocalId! });
        try {
            // Ready/diagnostic events arrive after the deliverable turn fact,
            // while the real server ACK still sees the first delivered turn.
            await db.sessionMessage.create({ data: { sessionId: f.source.id, seq: 5, messageRole: 'event',
                content: { t: 'plain', v: { role: 'agent', content: { type: 'event',
                    data: { type: 'message', message: 'Unrelated diagnostic' } } } },
                transcriptObservationProvenance: { kind: 'non_dependent', source: 'external' } } });
            await db.session.update({ where: { id: f.source.id }, data: {
                seq: 5, agentStateVersion: 39,
            } });
            expect(await inTx(tx => readSessionManagerInTx(tx, f.source.id))).toMatchObject({
                deliveredTurnId: 'worker-turn', deliveredTranscriptSeq: 1,
            });
            expect((await f.observe()).observations).toHaveLength(1);
            expect(await f.wake()).toBeNull();
            expect(await second!.recheckAdmission(new AbortController().signal)).toBe(false);
        } finally {
            releaseAck();
            await f.acknowledgements[1];
        }
        expect(await f.acknowledgements[1]).toMatchObject({ ok: true });
        expect(await inTx(tx => readSessionManagerInTx(tx, f.source.id))).toMatchObject({
            deliveredTurnId: 'second-worker-turn', deliveredTranscriptSeq: 4,
        });
        expect(await f.wake()).toBeNull();
        expect(await db.sessionMessage.count({ where: { sessionId: f.destination.id } })).toBe(2);
    });

    it('retains accepted worker custody through retryable ACK refusals and retries at the next boundary without another native input', async () => {
        const f = await fixture('in_progress', { preset: 'custom', events: { finished: { delivery: 'interrupt' } } });
        const intake = await f.originals();
        await f.advanceTranscript();
        await f.recordTerminalTurn('worker-turn', 'completed', { startSeqInclusive: 1, endSeqInclusive: 2, finalAssistantMessageSeq: 2 });
        const prepared = await intake.prepare('wake');
        expect(prepared?.workerUpdates?.[0]?.ownerState).toBe('settled');
        f.ackTransport.retryable = true;
        await intake.accept(prepared!);
        expect(await f.acknowledgements[0]).toMatchObject({ ok: false, error: 'retryable' });
        expect(await intake.prepare('wake')).toBeNull();
        expect(f.acknowledgements).toHaveLength(2);
        expect(await inTx(tx => readSessionManagerInTx(tx, f.source.id))).toMatchObject({
            deliveredTurnId: 'worker-turn', deliveredTranscriptSeq: 1,
        });
        f.ackTransport.retryable = false;
        expect(await intake.prepare('wake')).toBeNull();
        expect(f.acknowledgements).toHaveLength(3);
        expect(await f.acknowledgements[2]).toMatchObject({ ok: true });
        expect(await inTx(tx => readSessionManagerInTx(tx, f.source.id))).toMatchObject({ deliveredTurnId: 'worker-turn' });
        expect(await db.sessionMessage.count({ where: { sessionId: f.destination.id } })).toBe(1);
        expect(await intake.prepare('wake')).toBeNull();
        expect(f.acknowledgements).toHaveLength(3);
    });

    it('withdraws a prepared terminal Turn before native acceptance when its only manager attachment changes', async () => {
        const f = await fixture('in_progress', { preset: 'custom', events: { finished: { delivery: 'interrupt' } } });
        const intake = await f.originals();
        await f.advanceTranscript();
        await f.recordTerminalTurn('worker-turn', 'completed', { startSeqInclusive: 1, endSeqInclusive: 2, finalAssistantMessageSeq: 2 });
        const prepared = await intake.prepare('wake');
        expect(prepared?.workerUpdates?.[0]?.ownerState).toBe('settled');
        const prior = await inTx(tx => readSessionManagerInTx(tx, f.source.id));
        await db.sessionFollowEdge.update({ where: { managerSourceSessionId: f.source.id },
            data: { attachedAt: new Date(prior!.attachedAt.getTime() + 1) } });
        expect(await prepared!.recheckAdmission(new AbortController().signal)).toBe(false);
        expect(f.acceptedPrompts).toEqual([]);
        expect(await db.sessionMessage.count({ where: { sessionId: f.destination.id, acceptedTurnId: { not: null } } })).toBe(0);
        expect(f.acknowledgements).toEqual([]);
    });

    it('still delivers a new explicit publish after the terminal turn was ACKed', async () => {
        const f = await fixture('completed');
        const original = await f.originals();
        const localId = randomUUID();
        await db.sessionMessage.create({ data: { sessionId: f.source.id, seq: 2, localId, messageRole: 'event',
            content: { t: 'plain', v: { role: 'agent', content: { type: 'event', id: localId,
                data: TranscriptRawAgentEventV1Schema.parse({ type: 'worker-report', summary: 'Published deliverable' }) } } },
            transcriptObservationProvenance: { kind: 'non_dependent', source: 'external' } } });
        await db.session.update({ where: { id: f.source.id }, data: { seq: 2 } });
        const prepared = await original.prepare('wake');
        expect(prepared?.workerUpdates).toEqual([expect.objectContaining({ ownerState: 'published', result: 'Published deliverable' })]);
        await original.accept(prepared!);
        expect(await Promise.all(f.acknowledgements)).toEqual([expect.objectContaining({ ok: true })]);
        expect(await f.wake()).toBeNull();
    });

    it.each([
        { preset: 'important', overlap: 'none', physicalPreset: 'quiet' }, { preset: 'quiet', overlap: 'none', physicalPreset: 'quiet' },
        { preset: 'important', overlap: 'follower', physicalPreset: 'quiet' }, { preset: 'important', overlap: 'both', physicalPreset: 'quiet' },
        { preset: 'quiet', overlap: 'follower', physicalPreset: 'important' },
    ] as const)('delivers a rule-only $preset follower stall without an original input (physical overlap: $overlap/$physicalPreset)', async ({ preset, overlap, physicalPreset }) => {
        const f = await fixture();
        if (overlap !== 'none') await f.follow({ preset: physicalPreset });
        if (overlap !== 'both') await f.detachManager();
        const ruleId = randomUUID();
        const homeId = await getOrCreateServerIdentityId();
        expect(await setAccountFollowRule({ accountId: f.account.id, authentication: f.authentication, ruleId,
            mutation: { receiver: { kind: 'session', sessionId: f.destination.id }, expectedVersion: -1,
                content: { t: 'plain', v: { v: 1, enabled: true, policy: { preset },
                    filter: normalizeSessionListFilterV1({ homeServerIds: [homeId], startedBy: ['you', 'other_account', 'triggers', 'agents'] }) } } },
        })).toMatchObject({ ok: true });
        const intake = await f.originals(true);
        await f.offline();
        const wakes = preset === 'important' || physicalPreset === 'important';
        if (!wakes) expect(await intake.prepare('wake')).toBeNull();
        const prepared = await intake.prepare(wakes ? 'wake' : 'natural');
        expect(prepared?.workerUpdates).toMatchObject([{ ownerState: 'stalled', workerId: f.source.id }]);
        const byRule = (await f.observe()).observations.find(row => row.relation === 'rule')!;
        const readByRule = (guestRuntime?: Parameters<typeof projectSessionFollowSourceForRunnerInTx>[1]['guestRuntime']) =>
            inTx(tx => projectSessionFollowSourceForRunnerInTx(tx, {
                principal: { kind: 'destination_runtime', destinationRuntimeAccountId: f.account.id, authentication: f.authentication },
                destinationSessionId: f.destination.id, ...(guestRuntime ? { guestRuntime } : {}),
                request: { v: 1, sourceSessionId: f.source.id, relation: 'rule', afterTranscriptSeq: byRule.delivered.transcriptSeq,
                    observedTranscriptSeq: byRule.observed.transcriptSeq, limit: 1 } }));
        const guestRuntime = { homeId, accountId: f.account.id, machineId: randomUUID(), installationId: randomUUID(), start: { id: f.destination.id } };
        await db.session.update({ where: { id: f.destination.id }, data: { runtimeMachineTarget: { homeId, accountId: f.account.id,
            sessionId: f.destination.id, machineId: guestRuntime.machineId, installationId: guestRuntime.installationId } } });
        expect(await readByRule()).toMatchObject({ source: { id: f.source.id } });
        expect(await readByRule(guestRuntime)).toBeNull();
        if (wakes) expect(prepared?.workerUpdateEvents).toHaveLength(1);
        expect(JSON.stringify(prepared?.workerUpdateEvents ?? [])).not.toContain(ruleId);
        expect(await db.sessionFollowEdge.count({ where: { sourceSessionId: f.source.id } })).toBe(overlap === 'both' ? 2 : overlap === 'follower' ? 1 : 0);
        expect(await db.sessionPendingMessage.count({ where: { sessionId: f.destination.id } })).toBe(0);
        expect(await db.sessionMessage.count({ where: { sessionId: f.destination.id, messageRole: 'user' } })).toBe(0);
        expect(f.acknowledgements).toEqual([]);
        expect(await getAccountFollowRule({ accountId: f.account.id, authentication: f.authentication, ruleId }))
            .toMatchObject({ ok: true, value: { rule: { sources: [{ delivered: { turn: null }, stalled: { effectiveDelivery: preset === 'important' ? 'wake' : 'next_turn' } }] } } });
        if (wakes) {
            await f.commitWorkerWake(prepared!);
            prepared!.acknowledgeAccepted({ kind: 'context_only_wake', eventLocalId: prepared!.wakeEventLocalId! });
        } else {
            const localId = randomUUID();
            await db.sessionMessage.create({ data: { sessionId: f.destination.id, seq: 1, localId,
                messageRole: 'user', acceptedTurnId: 'natural-turn', acceptedTurnKind: 'newTurn',
                content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'Continue' } } } } });
            prepared!.acknowledgeAccepted({ kind: 'admitted_input', localInputId: localId, userMessageSeq: 1 });
        }
        const routes = overlap === 'both' ? 3 : overlap === 'follower' ? 2 : 1;
        await vi.waitFor(() => expect(f.acknowledgements).toHaveLength(routes));
        expect((await Promise.all(f.acknowledgements)).filter(result => !result.ok)).toEqual([]);
        expect(await getAccountFollowRule({ accountId: f.account.id, authentication: f.authentication, ruleId }))
            .toMatchObject({ ok: true, value: { rule: { sources: [{ delivered: { transcriptSeq: 0, turn: { id: 'worker-turn', status: 'stalled' } } }] } } });
        expect(await intake.prepare('wake')).toBeNull();
    });

    it.each(['recovery', 'edit', 'disable', 'remove', 'source-mute'] as const)(
        'withdraws a selected rule-only stall before dispatch on %s', async change => {
        const f = await fixture();
        await f.detachManager();
        const ruleId = randomUUID();
        const scope = { accountId: f.account.id, authentication: f.authentication, ruleId };
        const receiver = { kind: 'session' as const, sessionId: f.destination.id };
        const filter = normalizeSessionListFilterV1({ homeServerIds: [await getOrCreateServerIdentityId()], startedBy: ['you', 'other_account', 'triggers', 'agents'] });
        expect(await setAccountFollowRule({ ...scope, mutation: { receiver, expectedVersion: -1,
            content: { t: 'plain', v: { v: 1, enabled: true, policy: { preset: 'important' }, filter } } } })).toMatchObject({ ok: true });
        const intake = await f.originals(true);
        await f.offline();
        const prepared = await intake.prepare('wake');
        expect(prepared?.workerUpdates).toMatchObject([{ ownerState: 'stalled' }]);
        if (change === 'recovery') await db.session.update({ where: { id: f.source.id }, data: { active: true } });
        else if (change === 'source-mute') expect(await changeDeliveryMute({ ...scope, receiver,
            scope: { kind: 'source', source: { kind: 'session', sessionId: f.source.id } }, operation: 'set' })).toMatchObject({ ok: true });
        else if (change === 'remove') expect(await removeAccountFollowRule({ ...scope, receiver, expectedVersion: 0 })).toMatchObject({ ok: true });
        else expect(await setAccountFollowRule({ ...scope, mutation: { receiver, expectedVersion: 0,
            content: { t: 'plain', v: { v: 1, enabled: change !== 'disable', filter,
                policy: { preset: 'quiet' } } } } })).toMatchObject({ ok: true });
        expect(await prepared!.recheckAdmission(new AbortController().signal)).toBe(false);
        expect((await f.observe()).observations).toEqual([]);
        expect(f.acknowledgements).toEqual([]);
    });

    it('does not admit an unselected or Session-source-muted rule-only stalled event', async () => {
        const f = await fixture();
        await f.detachManager();
        const ruleId = randomUUID();
        const scope = { accountId: f.account.id, authentication: f.authentication, ruleId };
        const receiver = { kind: 'session' as const, sessionId: f.destination.id };
        const filter = normalizeSessionListFilterV1({ homeServerIds: [await getOrCreateServerIdentityId()], startedBy: ['you', 'other_account', 'triggers', 'agents'] });
        expect(await setAccountFollowRule({ ...scope, mutation: { receiver, expectedVersion: -1,
            content: { t: 'plain', v: { v: 1, enabled: true, filter,
                policy: { preset: 'custom', events: { finished: { delivery: 'interrupt' } } } } } } })).toMatchObject({ ok: true });
        const intake = await f.originals(true);
        await f.offline();
        expect(await intake.prepare('wake')).toBeNull();
        expect(await intake.prepare('natural')).toBeNull();
        expect(await getAccountFollowRule(scope)).toMatchObject({ ok: true, value: { rule: { version: 0 } } });
        expect((await f.observe()).observations).toEqual([]);
        expect(await setAccountFollowRule({ ...scope, mutation: { receiver, expectedVersion: 0,
            content: { t: 'plain', v: { v: 1, enabled: true, filter, policy: { preset: 'important' } } } } })).toMatchObject({ ok: true });
        expect(await changeDeliveryMute({ ...scope, receiver,
            scope: { kind: 'source', source: { kind: 'session', sessionId: f.source.id } }, operation: 'set' })).toMatchObject({ ok: true });
        // The existing private progress boundary rechecks selection/mute even
        // if the daemon's already-open configuration has not received its push.
        const { acceptAccountFollowPersonalProgress } = await import('./accountFollowPersonalProgress');
        const source = await db.session.findUniqueOrThrow({ where: { id: f.source.id } });
        expect(await acceptAccountFollowPersonalProgress({ ...scope, occurrence: { kind: 'session_stalled',
            sourceSessionId: f.source.id, destinationSessionId: f.destination.id,
            presence: { turnId: 'worker-turn', publisherFence: source.lastActiveAt.getTime() },
            rules: [{ ruleId, ruleVersion: 1, selectedDelivery: 'wake' }] } }))
            .toMatchObject({ ok: true, value: { accepted: false } });
        expect((await f.observe()).observations).toEqual([]);
        expect(f.acknowledgements).toEqual([]);
    });

    it.each(['important', 'quiet'] as const)('delivers an ordinary %s follower stall through presence and accepted context only', async preset => {
        const f = await fixture();
        await f.placeDestination();
        await f.follow({ preset });
        await f.detachManager();
        await f.offline();
        expect((await f.observe()).observations).toMatchObject([{ relation: 'follower', observed: { turn: { id: 'worker-turn', status: 'stalled' } } }]);
        // Presence publication and observation do not acquire source bodies.
        // Demand begins only when the receiver prepares its accepted context.
        expect(f.hydrationReads).toEqual({ source: 0, transcript: 0 });
        if (preset === 'quiet') expect(await f.wake()).toBeNull();
        const prepared = await f.makeReconciler()({ signal: new AbortController().signal,
            deliveryIntent: preset === 'important' ? 'wake' : 'natural' });
        expect(prepared?.workerUpdates).toMatchObject([{ ownerState: 'stalled', workerId: f.source.id }]);
        expect(f.hydrationReads.source).toBeGreaterThan(0);
        expect(f.acknowledgements).toEqual([]);
        expect(await db.sessionPendingMessage.count({ where: { sessionId: f.destination.id } })).toBe(0);
        expect(await prepared!.recheckAdmission(new AbortController().signal)).toBe(true);
        if (preset === 'important') {
            await f.commitWorkerWake(prepared!);
            prepared!.acknowledgeAccepted({ kind: 'context_only_wake', eventLocalId: prepared!.wakeEventLocalId! });
            await vi.waitFor(() => expect(f.acknowledgements).toHaveLength(1));
            expect(await Promise.all(f.acknowledgements)).toMatchObject([{ ok: true }]);
            expect(await f.wake(f.makeReconciler())).toBeNull();
        } else {
            const localId = randomUUID();
            await db.sessionMessage.create({ data: { sessionId: f.destination.id, seq: 1, localId,
                messageRole: 'user', acceptedTurnId: 'natural-turn', acceptedTurnKind: 'newTurn',
                content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'Continue' } } } } });
            prepared!.acknowledgeAccepted({ kind: 'admitted_input', localInputId: localId, userMessageSeq: 1 });
            await vi.waitFor(() => expect(f.acknowledgements).toHaveLength(1));
            expect(await Promise.all(f.acknowledgements)).toMatchObject([{ ok: true }]);
            expect((await f.observe()).observations).toEqual([]);
        }
    });

    it('merges ordinary and manager stalled routes into one worker update while ACKing both', async () => {
        const f = await fixture('in_progress', { preset: 'quiet' });
        await f.follow({ preset: 'important' });
        await f.offline();
        const prepared = await f.wake();
        expect(prepared?.workerUpdates).toMatchObject([{ ownerState: 'stalled', workerId: f.source.id }]);
        expect(prepared?.workerUpdateEvents).toHaveLength(1);
        await f.commitWorkerWake(prepared!);
        prepared!.acknowledgeAccepted({ kind: 'context_only_wake', eventLocalId: prepared!.wakeEventLocalId! });
        await vi.waitFor(() => expect(f.acknowledgements).toHaveLength(2));
        expect(await Promise.all(f.acknowledgements)).toMatchObject([{ ok: true }, { ok: true }]);
        expect((await f.observe()).observations).toEqual([]);
    });

    it('withdraws an ordinary follower stall after presence recovers before dispatch', async () => {
        const f = await fixture();
        await f.follow({ preset: 'important' });
        await f.detachManager();
        await f.offline();
        const prepared = await f.wake();
        expect(prepared?.workerUpdates?.[0]?.ownerState).toBe('stalled');
        await db.session.update({ where: { id: f.source.id }, data: { active: true } });
        expect(await prepared!.recheckAdmission(new AbortController().signal)).toBe(false);
        expect(f.acknowledgements).toEqual([]);
    });

    it.each(['before preparation', 'before dispatch'] as const)('suppresses an ordinary follower stall muted %s', async phase => {
        const f = await fixture();
        await f.follow({ preset: 'important' });
        await f.detachManager();
        await f.offline();
        const prepared = phase === 'before dispatch' ? await f.wake() : null;
        if (phase === 'before dispatch') expect(prepared?.workerUpdates?.[0]?.ownerState).toBe('stalled');
        expect(await changeDeliveryMute({ accountId: f.account.id, authentication: f.authentication,
            receiver: { kind: 'session', sessionId: f.destination.id },
            scope: { kind: 'sender_session', sessionId: f.source.id }, operation: 'set' })).toMatchObject({ ok: true });
        expect(await f.wake()).toBeNull();
        if (prepared) expect(await prepared.recheckAdmission(new AbortController().signal)).toBe(false);
        expect(f.acknowledgements).toEqual([]);
        expect(await db.sessionMessage.count({ where: { sessionId: f.destination.id } })).toBe(0);
    });

    it('leaves an unselected ordinary stalled event out of wake and next-turn context', async () => {
        const f = await fixture();
        await f.follow({ preset: 'custom', events: { finished: { delivery: 'interrupt' } } });
        await f.detachManager();
        await f.offline();
        expect(await f.wake()).toBeNull();
        expect(await f.makeReconciler()({ signal: new AbortController().signal, deliveryIntent: 'natural' })).toBeNull();
        expect(f.acknowledgements).toEqual([]);
    });

    it('delivers exactly one stalled update after offline mid-turn, ACKs it, and recovers without duplicate or completion', async () => {
        const f = await fixture();
        await f.placeDestination();
        expect(await f.wake()).toBeNull();
        const leadChangeBefore = await db.accountChange.findFirstOrThrow({
            where: { kind: 'session', entityId: f.destination.id }, select: { cursor: true },
        });
        expect(await f.offline()).toMatchObject([{ status: 'expired' }]);
        const leadChangeAfter = await db.accountChange.findFirstOrThrow({
            where: { kind: 'session', entityId: f.destination.id }, select: { cursor: true },
        });
        expect(leadChangeAfter.cursor).toBeGreaterThan(leadChangeBefore.cursor);
        expect((await f.observe()).observations).toEqual([expect.objectContaining({
            observed: { transcriptSeq: 1, readyEventSeq: 0, agentStateVersion: 0,
                turn: { id: 'worker-turn', status: 'stalled' } },
        })]);
        const prepared = await f.wake();
        expect(prepared?.workerUpdates).toEqual([expect.objectContaining({ ownerState: 'stalled', wake: 'stalled', workerId: f.source.id })]);
        expect(prepared?.updates).toEqual([]);
        expect(await prepared?.recheckAdmission(new AbortController().signal)).toBe(true);
        expect(f.acknowledgements).toEqual([]);
        await db.sessionMessage.create({ data: { sessionId: f.destination.id, seq: 1,
            localId: prepared!.wakeEventLocalId!, messageRole: 'event',
            content: { t: 'plain', v: { role: 'agent', content: { type: 'event',
                data: { type: 'message', message: SESSION_FOLLOW_WAKE_EVENT_MESSAGE } } } },
            transcriptObservationProvenance: { kind: 'non_dependent', source: 'external' } } });
        prepared!.acknowledgeAccepted({ kind: 'context_only_wake', eventLocalId: prepared!.wakeEventLocalId! });
        expect(await Promise.all(f.acknowledgements)).toEqual([expect.objectContaining({ ok: true })]);
        expect((await f.observe()).observations).toEqual([]);
        expect(await f.wake(f.makeReconciler())).toBeNull(); // Lead restart/reconnect still reads the durable frontier.
        await db.session.update({ where: { id: f.source.id }, data: { active: true } });
        expect(await f.wake()).toBeNull();
        expect(await f.offline()).toMatchObject([{ status: 'expired' }]);
        expect(await f.wake()).toBeNull(); // Same turn remains acknowledged after recovery.
        await f.advanceTranscript();
        expect(await f.wake()).toBeNull(); // Unrelated transcript progress cannot re-report the stalled turn.
        await db.session.update({ where: { id: f.source.id }, data: { latestTurnId: 'next-worker-turn' } });
        expect((await f.wake())?.workerUpdates).toEqual([expect.objectContaining({ ownerState: 'stalled' })]);
    });

    it.each(['presence recovers', 'turn completes'] as const)('withdraws a prepared stalled wake if %s before dispatch', async (recovery) => {
        const f = await fixture();
        await f.placeDestination();
        await f.offline();
        const prepared = await f.wake();
        expect(prepared?.workerUpdates?.[0]?.ownerState).toBe('stalled');
        expect(await prepared?.recheckAdmission(new AbortController().signal)).toBe(true);
        await f.advanceTranscript(); // Recovery still has a pending ordinary frontier.
        await db.session.update({ where: { id: f.source.id }, data: recovery === 'presence recovers'
            ? { active: true } : { latestTurnStatus: 'completed' } });
        expect(await prepared?.recheckAdmission(new AbortController().signal)).toBe(false);
        expect(f.acknowledgements).toEqual([]);
    });

    it('does not deliver stalled for an inactive completed turn whose frontier was already accepted', async () => {
        const f = await fixture('completed');
        expect(await f.offline()).toMatchObject([{ status: 'expired' }]);
        expect((await f.observe()).observations).toEqual([]);
        expect(await f.wake()).toBeNull();
    });
});
