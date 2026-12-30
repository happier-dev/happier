import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, it } from 'vitest';
import tweetnacl from 'tweetnacl';
import { AgentSessionRuntimeEventV1Schema } from '@happier-dev/protocol/runtime/agentSessionV1';
import { ProviderBrokerOpenResponseV1Schema, PROVIDER_BROKER_OPEN_HTTP_PATH_V1 } from '@happier-dev/protocol/providers/brokerRouteGrantV1';
import { SessionRuntimeIssueV1Schema } from '@happier-dev/protocol/sessions/control/runtimeIssueV1';
import { MACHINE_PLAIN_DATA_KEY_MARKER, encodePlainMachineStoredContent } from '@happier-dev/protocol';
import { encodeSessionTeamCredentialSlotKeyV1 } from '@happier-dev/protocol/teams';
import { buildProtectedSessionInputTextRecordV1, buildTrustedHostSessionInputAdmissionV1 } from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';

import { sessionPendingRoutes } from '@/app/api/routes/session/pendingRoutes';
import { registerAccountEncryptionRoutes } from '@/app/api/routes/account/registerAccountEncryptionRoutes';
import { registerAccountProfileRoute } from '@/app/api/routes/account/registerAccountProfileRoute';
import { registerAuthPingRoute } from '@/app/api/routes/auth/registerAuthPingRoute';
import { changesRoutes } from '@/app/api/routes/changes/changesRoutes';
import { registerSessionMessageRoutes } from '@/app/api/routes/session/registerSessionMessageRoutes';
import { registerSessionPatchRoute } from '@/app/api/routes/session/registerSessionPatchRoute';
import { registerSessionTurnMutationRoute } from '@/app/api/routes/session/registerSessionTurnMutationRoute';
import { registerSessionListingRoutes } from '@/app/api/routes/session/registerSessionListingRoutes';
import { featuresRoutes } from '@/app/api/routes/features/featuresRoutes';
import { withAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { startSocket } from '@/app/api/socket';
import { auth } from '@/app/auth/auth';
import { initializeServerIdentityCache, getOrCreateServerIdentityId } from '@/app/serverIdentity/serverIdentity';
import { createPresentUserSessionAccessAuthentication } from '@/app/session/access/sessionAccessAuthentication.testkit';
import { registerTeamCredentialProviderBrokerRoutes } from '@/app/teams/credentials/providerBrokerRoutes';
import { setTeamCredentialAudienceInTx } from '@/app/teams/credentials/resourceAudience';
import { deleteTeamCredentialResourceInTx } from '@/app/teams/credentials/resourceDelete';
import { updateTeamCredentialResourceInTx } from '@/app/teams/credentials/resourceUpdate';
import { inTx } from '@/storage/inTx';
import { createPlannedSessionTeamCredentialFixture, TEST_TEAM_AUTHENTICATION } from '@/app/teams/credentials/sessionBinding.testkit';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { db } from '@/storage/db';
import { enqueuePendingMessage } from './pendingMessageService';

import { createSessionTurnLifecycle } from '../../../../../cli/src/agent/runtime/session/turn/lifecycle';
import { providerBrokerApplicationFailureHeaders } from '../../../../../cli/src/providers/broker/providerBrokerApplicationFailure';
import { createSessionBrokerHttpObserver } from '../../../../../cli/src/providers/broker/sessionBrokerHttpObservation';
import { createSessionBrokerApplicationEvidence } from '../../../../../cli/src/providers/broker/sessionBrokerApplicationEvidence';
import { presentSessionRuntimeIssue, presentSessionTeamCredentialBindingRejection } from '../../../../../ui/sources/components/sessions/presentation/sessionRuntimeIssuePresentation';
import { presentSessionTeamCredentialDenial } from '../../../../../ui/sources/components/sessions/presentation/sessionTeamCredentialDenialPresentation';
import { ApiSessionClient } from '../../../../../cli/src/api/session/sessionClient';
import { runWithServerHttpBaseUrl } from '../../../../../cli/src/api/client/serverHttpBaseUrl';
import { createSessionSocketTransport } from '../../../../../cli/src/api/session/connection/createSessionSocketTransport';
import { createInitialHostRuntimeActivityMutation } from '../../../../../cli/src/agent/runtime/session/activity/createHostRuntimeActivityProjection';
import { createPlainSessionFixture } from '../../../../../cli/src/testkit/backends/sessionFixtures';
import { getPendingDeliveryBlockedReasonPresentation } from '../../../../../ui/sources/components/sessions/pending/pendingMessageVisualState';
import { createSessionFixture } from '../../../../../ui/sources/dev/testkit/fixtures/sessionFixtures';
import { activateStorageAccountScope } from '../../../../../ui/sources/dev/testkit/runtime/storageRuntime';
import { fetchAndApplyPendingMessagesV2 } from '../../../../../ui/sources/sync/engine/pending/pendingQueueV2';
import { storage } from '../../../../../ui/sources/sync/domains/state/storage';

const authentication = createPresentUserSessionAccessAuthentication();
let harness: LightSqliteHarness;
beforeAll(async () => {
    const seed = new Uint8Array(32).fill(44);
    const keyPair = tweetnacl.sign.keyPair.fromSeed(seed);
    harness = await createLightSqliteHarness({ tempDirPrefix: 'happier-team-withdrawal-', initAuth: true, initEncrypt: true,
        env: {
            HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional',
            HAPPIER_FEATURE_TEAMS_CREDENTIAL_RESOURCES__ENABLED: '1',
            HAPPIER_PEER_MEDIATION_ROUTE_GRANT_SIGNING_KEY_ID: 'withdrawal-test',
            HAPPIER_PEER_MEDIATION_ROUTE_GRANT_SIGNING_PRIVATE_KEY: Buffer.from(seed).toString('base64url'),
            HAPPIER_PEER_MEDIATION_ROUTE_GRANT_SIGNING_PUBLIC_KEY: Buffer.from(keyPair.publicKey).toString('base64url'),
        } });
    await initializeServerIdentityCache();
}, 120_000);
afterAll(async () => { await harness?.close(); });

it.each([
    'before dispatch',
    'after native acceptance with a Direct share',
    'with a paused Brokered share',
    'with the Brokered grant removed before send',
    'with the Brokered grant removed after dispatch',
    'with the Brokered share deleted before send',
] as const)('shows withdrawal %s through CLI, Home, and App', async phase => {
    const serverId = await getOrCreateServerIdentityId();
    const owner = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
    const machine = await db.machine.create({ data: { id: randomUUID(), accountId: owner.id, installationId: randomUUID(),
        metadata: encodePlainMachineStoredContent({ host: 'host', platform: 'linux', happyCliVersion: 'test',
            homeDir: '/home/test', happyHomeDir: '/home/test/.happier' }),
        dataEncryptionKey: Buffer.from(MACHINE_PLAIN_DATA_KEY_MARKER, 'base64'),
        operationProtocolCapabilities: { sessionInputAdmission: { protocolVersions: [1, 2] } },
        operationProtocolCapabilitiesRevision: 1 } });
    const { id: sessionId } = await db.session.create({ data: { accountId: owner.id, tag: randomUUID(),
        metadata: JSON.stringify({ machineId: machine.id, path: '/repo' }), encryptionMode: 'plain', active: true } });
    const binding = { accountId: owner.id, machineId: machine.id, sessionId };
    await db.accessKey.create({ data: { ...binding, data: 'fixture' } });
    await db.session.update({ where: { id: sessionId }, data: { runtimeMachineTarget: {
        ...binding, homeId: serverId, installationId: machine.installationId,
    } } });
    const { team, resource, custodian, creatorMembership } = await createPlannedSessionTeamCredentialFixture('personal_allowed');
    const mode = phase === 'after native acceptance with a Direct share' ? 'direct' : 'brokered';
    if (mode === 'direct') {
        await db.teamCredentialResource.update({ where: { id: resource.id }, data: { disclosureCeiling: 'direct_allowed' } });
    }
    const member = await db.teamMembership.create({ data: { teamId: team.id, accountId: owner.id, role: 'member' } });
    await db.teamCredentialMemberGrant.create({ data: { resourceId: resource.id, teamMembershipId: member.id, deliveryMode: mode } });
    await db.sessionTeamCredentialBinding.create({ data: { sessionId, slotKind: `provider_model:${mode}`,
        slotKey: Buffer.from(encodeSessionTeamCredentialSlotKeyV1({ kind: 'provider_model' })),
        resourceId: resource.id, resourceRevision: resource.revision } });
    const paused = phase === 'with a paused Brokered share';
    const grantRemovedBeforeSend = phase === 'with the Brokered grant removed before send';
    const grantRemovedAfterDispatch = phase === 'with the Brokered grant removed after dispatch';
    const shareDeleted = phase === 'with the Brokered share deleted before send';
    const blockedBeforeDispatch = phase === 'before dispatch' || grantRemovedBeforeSend;
    const brokerRefusal = paused ? 'access_removed' : grantRemovedAfterDispatch || shareDeleted ? 'resource_forbidden' : null;
    const removeGrant = async () => {
        expect(await inTx(tx => setTeamCredentialAudienceInTx(tx, {
            actorAccountId: custodian.id,
            authentication: TEST_TEAM_AUTHENTICATION,
            input: {
                resourceId: resource.id, expectedRevision: resource.revision,
                allMembersAllowedRoutes: null, groupGrants: [],
                memberGrants: [{ teamMembershipId: creatorMembership.id, allowedRoutes: ['brokered'] }],
            },
        }))).toMatchObject({ ok: true });
    };
    if (grantRemovedBeforeSend) await removeGrant();
    if (shareDeleted) {
        expect(await inTx(tx => deleteTeamCredentialResourceInTx(tx, {
            actorAccountId: custodian.id, authentication: TEST_TEAM_AUTHENTICATION,
            resourceId: resource.id, expectedRevision: resource.revision,
        }))).toEqual({ ok: true });
    }
    const localId = 'original-request';
    expect(await enqueuePendingMessage({ actorUserId: owner.id, sessionId, authentication, localId,
        messageRole: 'user', requestedAction: { v: 1, kind: 'send_now' },
        content: { t: 'plain', v: buildProtectedSessionInputTextRecordV1({ text: 'Original request',
            admission: buildTrustedHostSessionInputAdmissionV1('ui') }) } }))
        .toMatchObject({ ok: true, didWrite: true });
    const withdraw = () => db.teamMembership.update({ where: { id: member.id }, data: { status: 'suspended' } });
    const token = await auth.createToken(owner.id, undefined, { kind: 'account', authority: 'present_user', signIn: { none: 'readiness' } });
    const headers = { Authorization: 'Bearer ' + token };
    let stopSocket: (() => Promise<void>) | undefined;
    await withAuthenticatedTestApp(app => {
        registerAuthPingRoute(app);
        registerAccountEncryptionRoutes(app);
        registerAccountProfileRoute(app);
        changesRoutes(app);
        registerSessionMessageRoutes(app);
        registerSessionPatchRoute(app);
        registerSessionListingRoutes(app);
        registerSessionTurnMutationRoute(app);
        sessionPendingRoutes(app);
        featuresRoutes(app);
        registerTeamCredentialProviderBrokerRoutes(app);
        stopSocket = startSocket(app);
    }, async app => {
        const origin = await app.listen({ host: '127.0.0.1', port: 0 });
        const fixture = createPlainSessionFixture({ id: sessionId });
        const client = new ApiSessionClient(token, { ...fixture, metadata: { ...fixture.metadata, machineId: machine.id } }, {
            metadataAuthority: { kind: 'owner', credentials: { token, encryption: null } }, localMachineId: machine.id,
            initialRegisteredSessionStateFieldMutations: [createInitialHostRuntimeActivityMutation({
                sessionId, agentRuntimeApplicability: 'supported',
            })],
            transport: { serverId, serverUrl: origin, resolveToken: async () => token,
                createSessionSocketTransport: publisher => createSessionSocketTransport({ ...publisher, token,
                    serverUrl: origin, accessKeyBinding: 'preestablished' }) },
        });
        const outboxScope = { serverId, accountId: owner.id };
        const appScope = await activateStorageAccountScope(outboxScope);
        const turnId = randomUUID();
        try {
            await runWithServerHttpBaseUrl(origin, async () => {
                const delivered: string[] = [];
                client.onUserMessage(message => { if (message.localId) delivered.push(message.localId); });
                expect(await client.claimCurrentSessionPublisherAuthorityForStartup(AbortSignal.timeout(10_000)))
                    .toMatchObject({ status: 'claimed' });
                await client.updateRuntimeActivityProjection({ runtimeActivityState: 'idle', runtimeActivityActiveCount: 0 });
                if (paused) {
                    expect(await inTx(tx => updateTeamCredentialResourceInTx(tx, {
                        actorAccountId: custodian.id,
                        authentication: TEST_TEAM_AUTHENTICATION,
                        patch: { resourceId: resource.id, expectedRevision: resource.revision, enabled: false },
                    }))).toMatchObject({ ok: true });
                }
                if (phase === 'before dispatch') await withdraw();
                const claim = await client.materializeNextPendingMessageSafely({
                    deliveryTiming: 'after_foreground_ready', reconcileWhenEmpty: 'skip',
                });
                if (blockedBeforeDispatch) {
                    expect(claim).toMatchObject({ type: 'no_pending' });
                    expect(delivered).toEqual([]);
                } else {
                    expect(claim).toMatchObject({ type: 'materialized', localId });
                    expect(delivered).toEqual([localId]);
                    client.markPendingProviderInputDispatched([localId]);
                    if (grantRemovedAfterDispatch) await removeGrant();
                    if (mode === 'direct') await withdraw();
                    const settled = client.observeProviderInputSettlement({ kind: 'accepted', localId, userMessageSeq: null,
                        providerTurnId: turnId, providerDeliveryKind: 'newTurn', acceptedAtMs: Date.now() });
                    if (brokerRefusal) {
                        const open = async (resourceId: string) => {
                            const response = await fetch(origin + PROVIDER_BROKER_OPEN_HTTP_PATH_V1, {
                                method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' },
                                body: JSON.stringify({
                                    v: 1, resourceId, expectedResourceRevision: resource.revision,
                                    modelId: 'claude-sonnet', sourceRevision: 'fixture', initiatorMachineId: machine.id,
                                    consumer: { kind: 'session', sessionId },
                                    application: {
                                        agentTargetKey: 'agent:happier.agent.claude/claude',
                                        implementationIdentity: { pluginId: 'provider.plugin', localId: 'provider' },
                                        endpointTemplateId: 'provider-messages', protocol: 'anthropic',
                                    },
                                }),
                            });
                            expect(response.ok).toBe(true);
                            return ProviderBrokerOpenResponseV1Schema.parse(await response.json());
                        };
                        const evidence = createSessionBrokerApplicationEvidence({ sessionId, pid: process.pid,
                            readActiveTurnId: () => turnId, isCurrent: () => true });
                        const lifecycle = createSessionTurnLifecycle({ session: client, agentId: 'claude',
                            readStartingInput: id => id === turnId ? { inputId: localId, turnId } : null,
                            onAcceptedTurnLifecycle: () => undefined,
                            readTeamCredentialFailureEvidence: id => evidence.readFailureEvidence(id) });
                        lifecycle.observeRuntimeEvent(AgentSessionRuntimeEventV1Schema.parse({
                            sequence: 1, kind: 'turn-start', startedBy: 'provider', sessionId, turnId,
                            emittedAtMs: Date.now(), startingInputId: localId,
                        }));
                        const unknown = await open(randomUUID());
                        expect(unknown).toEqual({ ok: false, reasonCode: 'resource_forbidden' });
                        const refusal = await open(resource.id);
                        expect(refusal).toEqual({ ok: false, reasonCode: brokerRefusal });
                        if (refusal.ok) throw new Error('An unavailable share was admitted');
                        const observe = createSessionBrokerHttpObserver({ sessionId, resourceId: resource.id,
                            beginRequest: () => evidence.beginRequest() });
                        const carrierRequest = { connectionId: 'native', requestId: 'request' };
                        await observe({ ...carrierRequest, kind: 'request' });
                        await observe({ ...carrierRequest, kind: 'response', status: 403,
                            headers: providerBrokerApplicationFailureHeaders(refusal) });
                        lifecycle.observeRuntimeEvent(AgentSessionRuntimeEventV1Schema.parse({
                            sequence: 2, kind: 'turn-failed', sessionId, turnId, emittedAtMs: Date.now(),
                            diagnostic: { code: 'turn_failed', severity: 'error', message: 'Provider request refused' },
                        }));
                        await lifecycle.drainAcceptedLifecycle();
                        await client.flush();
                    } else {
                        await client.enqueueSessionTurnMutation({ v: 1, sessionId, mutationId: randomUUID(), action: 'begin',
                            turnId, agentId: 'claude', observedAt: Date.now(), startingInputId: localId, initiator: 'user', workDepth: 0 });
                        await expect(client.awaitTurnPublication(turnId, AbortSignal.timeout(5_000)))
                            .rejects.toMatchObject({ failureCause: { providerErrorCode: 'access_removed' } });
                    }
                    await settled;
                }
            });
            storage.getState().applySessions([createSessionFixture({ id: sessionId, encryptionMode: 'plain', serverId })]);
            await fetchAndApplyPendingMessagesV2({ sessionId, encryption: null, outboxScope,
                request: async (path, init) => {
                    const response = await fetch(origin + path, { ...init, headers });
                    expect(response.ok, `App Pending response ${response.status}`).toBe(true);
                    return response;
                } });
            const pending = storage.getState().sessionPending[sessionId]?.messages.find(row => row.localId === localId);
            if (brokerRefusal) {
                expect.soft(pending).toBeUndefined();
                const accepted = await db.sessionMessage.findFirst({ where: { sessionId, localId } });
                expect.soft(accepted).toMatchObject({ acceptedTurnId: turnId });
                const turn = await db.sessionTurn.findUnique({ where: { sessionId_turnId: { sessionId, turnId } } });
                expect(turn).toMatchObject({ status: 'failed' });
                const issue = SessionRuntimeIssueV1Schema.parse(JSON.parse(turn?.lastRuntimeIssueJson ?? 'null'));
                expect(issue).toMatchObject({ source: 'team_credential', teamCredential: { reasonCode: brokerRefusal } });
                if (paused) {
                    expect(presentSessionRuntimeIssue(issue)).toMatchObject({
                        recoveryAction: 'choose_model', summary: presentSessionTeamCredentialBindingRejection('access_removed'),
                    });
                } else {
                    expect(presentSessionTeamCredentialDenial({ issue, resolveResourceDisplayName: () => null }))
                        .toMatchObject({ kind: 'team-credential-denied', action: 'choose-model' });
                }
                return;
            }
            expect(pending).toMatchObject({ pendingDeliveryStatus: 'blocked', pendingDeliveryBlockedReason: 'team_access_removed' });
            if (!pending) throw new Error('Pending receipt did not reach the App');
            expect(getPendingDeliveryBlockedReasonPresentation(pending)).toMatchObject({
                statusLabelKey: blockedBeforeDispatch ? 'session.askRecord.notSent'
                    : 'session.pendingMessages.deliveryBlockedReasons.deliveryOutcomeUncertain',
                labelKey: 'session.pendingMessages.deliveryBlockedReasons.teamAccessRemoved',
            });
        } finally {
            appScope.dispose();
            await client.close();
            await stopSocket?.();
        }
    }, { authentication: 'real' });
}, 30_000);
