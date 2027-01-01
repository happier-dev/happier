import { randomUUID } from "node:crypto";
import { PENDING_NATIVE_ANSWER_REQUESTED_ACTION } from '@happier-dev/protocol/sessions/pending/pendingRequestedActionV1';
import { revokeMachineInTx } from '@/app/machines/machineMutations';
import { readPendingNativeAnswerForPublisherInTx, retainPendingNativeAnswer, settlePendingNativeAnswerForPublisherInTx } from '@/app/session/pending/retainedPendingNativeAnswer';
import { applyEnvValues, restoreEnv, snapshotEnv } from '@/testkit/env';
import { settleExplicitMachineStop } from './settleExplicitMachineStop';
import { applyReleasedUiV021SessionEnd } from '@/app/session/compatibility/applyReleasedUiV021SessionEnd';
import { countSessionPersonalAttentionRowsInTx } from '@/app/session/personal/queries';
import { loadSessionViewerProjection } from '@/app/session/personal/projection';
import { setAccountSessionFollow } from '@/app/session/follow/accountFollowService';
import { parsePersistedPersonalFollowOnceV1 } from '@happier-dev/protocol/sessions/follow/accountFollow';
import { readSessionFollowReceiverAvailabilityChangedV1, readSessionFollowSourceChangedV1, readSessionUsageAccountingChangedV1 } from '@happier-dev/protocol/changes';
import type { Server, Socket } from "socket.io";
import {
    UpdateBodySchema,
    MACHINE_SESSION_TERMINAL_CAPTURE_EVENT_V1,
    MACHINE_SESSION_TERMINAL_FINALIZE_EVENT_V1,
    MachineSessionTerminalCaptureResponseV1Schema,
} from "@happier-dev/protocol";
import { createFakeSocket, getSocketHandler } from "@/app/api/testkit/socketHarness";
import { machineUpdateHandler } from "@/app/api/socket/machineUpdateHandler";
import { registerSessionListingRoutes } from '@/app/api/routes/session/registerSessionListingRoutes';
import { currentAccountStoredContentCompatibilityHeaders, qualifyCurrentAccountStoredContentSocket } from '@/app/api/testkit/accountStoredContentCompatibility';
import { withAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';

import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { eventRouter } from "@/app/events/eventRouter";
import type { ClientConnection } from '@/app/events/eventPayloadTypes';
import { publishSessionPublisherClose } from "./publishSessionPublisherClose";
import { db } from "@/storage/db";
import { inTx } from "@/storage/inTx";
import { removeMachineAccessGrantInTx } from '@/app/machines/machineAccess';
import { readSessionPlacementLifecycleReason } from '@/app/session/messages/sessionInputAdmission';
import { setEligibleMachineAccessGrantInTx } from '@/testkit/machineAccessGrant.testkit';
import { encodePlainMachineStoredContent, MACHINE_PLAIN_DATA_KEY_MARKER } from '@happier-dev/protocol';
import { decodeBase64 } from 'privacy-kit';
import { transitionSessionArchiveStateInTx } from "@/app/session/archive/transitionSessionArchiveStateInTx";
import { createSignedAccountContentBinding } from "@/testkit/accountEncryption";
import { createPresentUserSessionAccessAuthentication } from "@/app/session/access/sessionAccessAuthentication.testkit";
import {
    applySessionTurnMutation,
    updateSessionAgentState,
    updateSessionMetadataEnvelopeTuple,
    updateSessionRuntimeActivityProjection,
} from "@/app/session/sessionWriteService";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";
import { holdSqliteWriteLock } from "@/testkit/sqliteWriteLock";

import { createSessionPublisherPresence, expireSessionPublisherCandidates, readSessionPublisherAuthorityProjection } from "./sessionPublisherPresence";
import { resolveCurrentSessionPublisherFromServer } from "@/app/api/socket/externalActionDispatcher";
import { blockPendingDelivery, enqueuePendingMessage, materializeNextPendingMessage, resolveAcceptedPendingDelivery } from "@/app/session/pending/pendingMessageService";
import { logger } from '@/utils/logging/log';
import { withWebLatencyTrace } from '@/utils/webLatencyTrace';
import { captureSqlTelemetry } from '@/utils/sqlTelemetry';
import { fenceExactCurrentPublisherAuthorityInTx, hasExactCurrentPublisherAuthorityInTx } from '@/app/session/pending/hasExactCurrentPublisherAuthorityInTx';
import { getOrCreateServerIdentityId } from '@/app/serverIdentity/serverIdentity';
import { admitManagedControl, reportManagedIntent, submitManagedIntent } from '@/app/machines/managed/managedMutations';
import { MANAGED_POWER_SET_ACTION_ID_V1 } from '@happier-dev/protocol/machines/managed/actionIdsV1';
import { PluginManifestV2Schema } from '@happier-dev/protocol/plugins/manifest/v2';
import { createReleaseLessDeclarationV1 } from '@/app/plugins/availability/currentDeclaration';
import { LIMA_PLUGIN } from '../../../../../packages/plugins/machine-lima/src/manifest';
import { preparePresenceTimeouts, recordMachineDisconnect, resolvePresenceTimeoutConfig, runPresenceTimeoutTick } from './timeout';

const authentication = createPresentUserSessionAccessAuthentication();

describe("session publisher presence on SQLite", () => {
    let harness: LightSqliteHarness;
    let attentionStatements: string[] | undefined;

    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: "happier-dev-session-publisher-presence-",
            initAuth: false,
            initEncrypt: false,
            initFiles: false,
            onSqliteStatementAttempt: statement => attentionStatements?.push(statement),
            env: { HAPPIER_SQL_TELEMETRY: '1', HAPPIER_SQL_TELEMETRY_FINGERPRINTS: '1' },
        });
    });
    beforeEach(() => harness.resetEnv());
    afterAll(async () => await harness.close());

    async function seed(mode: 'plain' | 'e2ee' = 'e2ee') {
        const owner = await db.account.create({
            data: mode === "plain" ? { encryptionMode: mode } : createSignedAccountContentBinding(),
            select: { id: true },
        });
        const participant = await db.account.create({ data: { publicKey: `pk-${randomUUID()}` }, select: { id: true } });
        const machineId = `machine-${randomUUID()}`;
        await db.machine.create({ data: {
            id: machineId, accountId: owner.id, metadata: mode === 'plain'
                ? encodePlainMachineStoredContent({ host: 'host', platform: 'linux', happyCliVersion: 'test',
                    homeDir: '/home/test', happyHomeDir: '/home/test/.happier' })
                : '{}',
            ...(mode === 'plain' ? { dataEncryptionKey: decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER) } : {}),
        } });
        const fence = new Date("2026-07-15T10:00:00.000Z");
        const session = await db.session.create({
            data: {
                accountId: owner.id,
                tag: `session-${randomUUID()}`,
                metadata: "{}",
                active: false,
                lastActiveAt: fence,
                runtimeActivityState: "unknown",
                runtimeActivityActiveCount: 0,
                runtimeActivityRevision: 0n,
            },
            select: { id: true },
        });
        await db.accessKey.create({
            data: { accountId: owner.id, machineId, sessionId: session.id, data: "encrypted" },
        });
        await db.sessionGrant.create({
            data: { principalKind: 'account',
                sessionId: session.id,
                createdByAccountId: owner.id,
                accountId: participant.id,
                accessLevel: "view",
            },
        });
        return {
            binding: { accountId: owner.id, machineId, sessionId: session.id },
            participantIds: [owner.id, participant.id].sort(),
            fence,
        };
    }

    it.each(['helper answer', 'publisher close', 'publisher close after a cancelled Turn'] as const)('settles a helper follow once on %s', async settlement => {
        vi.stubEnv('HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY', 'optional');
        try {
            const { binding, fence } = await seed('plain');
            const { accountId, sessionId } = binding;
            const presence = createSessionPublisherPresence({ now: () => new Date(fence.getTime() + 1_000) });
            const socket = {};
            expect(await presence.registerPublisher({ socket, binding,
                completeActivitySnapshot: { state: 'idle', activeCount: 0 },
            })).toMatchObject({ status: 'registered' });
            const publish = vi.spyOn(eventRouter, 'emitSessionBroadcast');
            const mcp = vi.spyOn(eventRouter, 'announceMcpEventNotice');
            const ready = () => publish.mock.calls.flatMap(([publication]) => {
                const body = publication.payload.body;
                return body.t === 'session-finished' && body.sessionId === sessionId ? [body.turnId] : [];
            });
            const ordinaryMcp = () => mcp.mock.calls.filter(([event]) => event.name === 'session.finished' && event.sessionId === sessionId);
            let observedAt = fence.getTime() + 2_000;
            async function write(turnId: string, mutation: { action: 'begin' } |
                { action: 'complete' | 'cancel'; helpersOut?: 'this_request' | 'other_requests' }) {
                expect(await applySessionTurnMutation({ actorUserId: accountId, authentication, mutation: {
                    ...mutation, sessionId, turnId, v: 1, mutationId: randomUUID(), observedAt: observedAt++,
                } })).toMatchObject({ ok: true, didApply: true });
            }
            const once = async () => parsePersistedPersonalFollowOnceV1((await db.accountSessionFollow.findUniqueOrThrow({
                where: { accountId_sessionId: { accountId, sessionId } },
            })).notifyOnce);

            await write('earlier', { action: 'begin' });
            await write('T1', { action: 'begin' });
            await write('T1', { action: 'complete', helpersOut: 'this_request' });
            expect(ready()).toEqual([]);
            expect(await setAccountSessionFollow({ accountId, sessionId, authentication,
                preferences: { once: { kind: 'turn_finished', sourceTurnId: 'T1' } },
            })).toMatchObject({ ok: true });
            await write('earlier', { action: 'cancel' });
            expect(await once()).toMatchObject({ state: 'armed' });

            const cancelled = settlement === 'publisher close after a cancelled Turn';
            await write('T3', { action: 'begin' });
            await write('T3', { action: cancelled ? 'cancel' : 'complete', helpersOut: 'other_requests' });
            expect(ready()).toEqual(cancelled ? [] : ['T3']);
            expect(await once()).toMatchObject({ state: 'armed' });

            if (settlement === 'helper answer') {
                await write('T2', { action: 'begin' });
                await write('T2', { action: 'complete' });
                expect(ready()).toEqual(['T3', 'T2']);
                expect(await once()).toMatchObject({ state: 'fulfilled', occurrence: { event: 'ready', turnId: 'T2' } });
            }
            const ordinaryBeforeClose = ordinaryMcp().length;
            expect(await presence.closePublisher({ socket })).toMatchObject({ status: 'closed' });
            const fulfilled = await once();
            expect(fulfilled).toMatchObject({ state: 'fulfilled',
                occurrence: { event: cancelled ? 'cancelled' : 'ready', turnId: settlement === 'helper answer' ? 'T2' : 'T3' },
            });
            expect(await presence.closePublisher({ socket })).toMatchObject({ status: 'closed_replay' });
            expect(await once()).toEqual(fulfilled);
            expect(ready()).toEqual(cancelled ? [] : settlement === 'publisher close' ? ['T3'] : ['T3', 'T2']);
            expect(ordinaryMcp()).toHaveLength(ordinaryBeforeClose);
        } finally {
            vi.restoreAllMocks();
            vi.unstubAllEnvs();
        }
    });

    it.each([
        { mode: 'plain', open: 1, method: RPC_METHODS.SESSION_PERMISSION_RESPOND, online: false },
        { mode: 'e2ee', open: 1, method: RPC_METHODS.SESSION_USER_ACTION_ANSWER, online: false },
        { mode: 'plain', open: 2, method: RPC_METHODS.SESSION_USER_ACTION_ANSWER, online: false },
        { mode: 'e2ee', open: 2, method: RPC_METHODS.SESSION_PERMISSION_RESPOND, online: false },
        { mode: 'plain', open: 1, method: RPC_METHODS.SESSION_USER_ACTION_ANSWER, online: true },
        { mode: 'e2ee', open: 1, method: RPC_METHODS.SESSION_PERMISSION_RESPOND, online: true },
        { mode: 'plain', open: 2, method: RPC_METHODS.SESSION_USER_ACTION_ANSWER, online: true, extra: 'duplicate' },
        { mode: 'plain', open: 1, method: RPC_METHODS.SESSION_USER_ACTION_ANSWER, online: true, extra: 'ended' },
        { mode: 'e2ee', open: 1, method: RPC_METHODS.SESSION_USER_ACTION_ANSWER, online: true, extra: 'advanced' },
        { mode: 'e2ee', open: 1, method: RPC_METHODS.SESSION_USER_ACTION_ANSWER, online: false, extra: 'stale answer' },
        { mode: 'e2ee', open: 1, method: RPC_METHODS.SESSION_USER_ACTION_ANSWER, online: false, extra: 'stale answer from older App' },
    ] as const)('projects $open open $mode native requests when a retained answer is queued and refused (online: $online, extra: $extra)', async ({ mode, open, method, online, ...scenario }) => {
        const { binding } = await seed(mode);
        const { accountId, sessionId, machineId } = binding;
        await getOrCreateServerIdentityId();
        const permission = method === RPC_METHODS.SESSION_PERMISSION_RESPOND;
        const counts = (remaining: number) => ({ permission: permission ? remaining : 0, userAction: permission ? 0 : remaining });
        const agentState = (turnId: string, createdAt: number) => JSON.stringify({
            requests: Object.fromEntries(Array.from({ length: open }, (_, index) => [`request-${index}`, {
                tool: permission ? 'Bash' : 'AskUserQuestion', kind: permission ? 'permission' : 'user_action', turnId, createdAt,
            }])),
        });
        await db.session.update({ where: { id: sessionId }, data: { encryptionMode: mode,
            ...(mode === 'plain' ? { agentState: agentState('native-turn', 10) } : {}),
            pendingPermissionRequestCount: counts(open).permission, pendingUserActionRequestCount: counts(open).userAction } });
        await db.machine.update({ where: { id: machineId }, data: { active: true, installationId: randomUUID(),
            operationProtocolCapabilities: { sessionInputAdmission: { protocolVersions: [1, 2, 3, 4] } } } });
        const envBefore = snapshotEnv();
        applyEnvValues({ HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional' });
        try {
            const presence = createSessionPublisherPresence();
            const publisherSocket = {};
            const registered = await presence.registerPublisher({ socket: publisherSocket, binding,
                completeActivitySnapshot: { state: 'idle', activeCount: 0 } });
            if (registered.status !== 'registered') throw new Error(`Expected registration, observed ${registered.status}: ${JSON.stringify(registered)}`);
            if (!online) {
                // A presence timeout keeps the admitted publisher fence but clears the online flags.
                await db.machine.update({ where: { id: machineId }, data: { active: false } });
                await db.session.update({ where: { id: sessionId }, data: { active: false } });
            }
            const viewerSocket = createFakeSocket({ data: { userId: accountId, clientType: 'user-scoped', authAuthority: 'present_user' } });
            qualifyCurrentAccountStoredContentSocket(viewerSocket);
            const connection: ClientConnection = { userId: accountId, connectionType: 'user-scoped', socket: viewerSocket as unknown as Socket };
            eventRouter.addConnection(accountId, connection);
            try {
                await withAuthenticatedTestApp(registerSessionListingRoutes, async app => {
                    const headers = { 'x-test-user-id': accountId, ...currentAccountStoredContentCompatibilityHeaders };
                    const read = async (remaining: number, pendingVersion: number, agentStateVersion = 0) => {
                        const detail = await app.inject({ method: 'GET', url: `/v2/sessions/${sessionId}`, headers });
                        const list = await app.inject({ method: 'GET', url: '/v2/sessions', headers });
                        expect(detail.statusCode).toBe(200);
                        expect(list.statusCode).toBe(200);
                        for (const session of [detail.json().session, list.json().sessions.find((row: { id: string }) => row.id === sessionId)]) {
                            expect.soft(session?.viewer?.remainingNativeRequestCountsV1).toEqual({
                                ...counts(remaining), sharedActionConfirmation: 0, agentStateVersion, pendingVersion,
                            });
                            expect.soft(session?.viewer?.attention.reasons.includes(permission ? 'permission_required' : 'user_action_required'))
                                .toBe(remaining > 0);
                        }
                    };
                    const retainedIds: string[] = [];
                    const waitForPush = async (pendingVersion: number, remaining: number, agentStateVersion = 0) => {
                        await vi.waitFor(() => {
                            expect(viewerSocket.emit.mock.calls.some(([event, packet]) => event === 'update'
                                && packet?.body?.t === 'pending-changed' && packet.body.sessionId === sessionId
                                && packet.body.pendingVersion === pendingVersion)).toBe(true);
                        });
                        const packet = viewerSocket.emit.mock.calls.find(([event, packet]) => event === 'update'
                            && packet?.body?.t === 'pending-changed' && packet.body.sessionId === sessionId
                            && packet.body.pendingVersion === pendingVersion)?.[1];
                        expect.soft(UpdateBodySchema.parse(packet?.body)).toMatchObject({
                            remainingNativeRequestCountsV1: { ...counts(remaining), sharedActionConfirmation: 0,
                                agentStateVersion, pendingVersion },
                        });
                    };
                    const keep = async (index: number, observedAgentStateVersion?: number) => {
                        const localId = randomUUID().replaceAll('-', '');
                        const answer = await retainPendingNativeAnswer({ localId, method,
                            authorization: { kind: 'session.permission.respond', sessionId,
                                actor: { kind: 'accountUser', accountId, relationship: 'owner' } },
                            callParams: mode === 'e2ee' ? 'ciphertext' : { id: `request-${index}`, turnId: 'native-turn', requestCreatedAt: 10, approved: true },
                            ...(observedAgentStateVersion === undefined ? {} : { observedAgentStateVersion }),
                            readAdmittedWakeInTx: async () => undefined });
                        expect(answer).toEqual({ ok: true, pendingAnswerLocalId: localId });
                        retainedIds.push(localId);
                    };
                    await read(open, 0);
                    if ('extra' in scenario) {
                        if (scenario.extra === 'stale answer' || scenario.extra === 'stale answer from older App') {
                            // Another device settled the first question, and the same turn opened a new one.
                            expect(await updateSessionAgentState({ actorUserId: accountId, sessionId,
                                agentStateCiphertext: 'new-question', expectedVersion: 0,
                                pendingUserActionRequestCount: 1, pendingPermissionRequestCount: 0,
                                publishCurrentView: true })).toMatchObject({ ok: true, version: 1 });
                            await read(1, 0, 1);
                            // This device still submits its encrypted answer to the first question.
                            await keep(0, scenario.extra === 'stale answer' ? 0 : undefined);
                            await waitForPush(1, 1, 1);
                            await read(1, 1, 1);
                            return;
                        }
                        await keep(0, mode === 'e2ee' ? 0 : undefined);
                        await waitForPush(1, open - 1);
                        await read(open - 1, 1);
                        if (scenario.extra === 'duplicate') {
                            await keep(0);
                            await waitForPush(2, 1);
                            await read(1, 2);
                        } else {
                            // A new occurrence can keep the earlier turn and the same open count.
                            expect(await updateSessionAgentState({ actorUserId: accountId, sessionId,
                                agentStateCiphertext: mode === 'e2ee' ? 'next-agent-state' : agentState('native-turn', 20), expectedVersion: 0,
                                pendingUserActionRequestCount: 1, pendingPermissionRequestCount: 0,
                                publishCurrentView: true })).toMatchObject({
                                    ok: true, remainingNativeRequestCountsV1: { userAction: 1, agentStateVersion: 1, pendingVersion: 1 },
                                });
                            await read(1, 1, 1);
                        }
                        return;
                    }
                    for (let index = 0; index < open; index += 1) {
                        await keep(index, mode === 'e2ee' ? 0 : undefined);
                        const remaining = mode === 'e2ee' && open > 1 ? open : open - index - 1;
                        await waitForPush(index + 1, remaining);
                        await read(remaining, index + 1);
                    }
                    // Refusal retires the first answer. A currently open request again needs the person.
                    if (!online) {
                        await db.machine.update({ where: { id: machineId }, data: { active: true } });
                        await db.session.update({ where: { id: sessionId }, data: { active: true } });
                    }
                    const authority = { ...binding, committedFence: registered.committedFence };
                    expect(await inTx(tx => readPendingNativeAnswerForPublisherInTx(tx, { authority })))
                        .toMatchObject({ ok: true, answer: { localId: retainedIds[0] } });
                    expect(await inTx(tx => settlePendingNativeAnswerForPublisherInTx(tx, { authority, localId: retainedIds[0],
                        outcome: 'permission_request_not_found' }))).toEqual({ ok: true });
                    const remaining = mode === 'e2ee' ? open : 1;
                    await waitForPush(open + 1, remaining);
                    await read(remaining, open + 1);
                });
            } finally {
                eventRouter.removeConnection(accountId, connection);
            }
        } finally {
            restoreEnv(envBefore);
        }
    });

    it.each(['active successor question', 'shared confirmation', 'held questions'] as const)(
      'preserves Inbox attention after kept native answers for %s', async (scenario) => {
        const { binding: { accountId, sessionId, machineId }, fence } = await seed();
        const installationId = randomUUID();
        const held = scenario === 'held questions';
        const homeId = await getOrCreateServerIdentityId();
        const target = { homeId, machineId, accountId, sessionId, installationId };
        await db.machine.update({ where: { id: machineId }, data: { active: !held, installationId } });
        await db.session.update({ where: { id: sessionId }, data: {
            active: !held, publisherGeneration: 1n, publisherGenerationLastActiveAt: fence,
            runtimeMachineTarget: target,
            pendingUserActionRequestCount: scenario === 'shared confirmation' ? 0 : 1,
            pendingSharedActionConfirmationCount: 0,
        } });
        await db.sessionPendingMessage.create({ data: {
            sessionId, localId: randomUUID(), position: 1, authorAccountId: accountId,
            requestedAction: PENDING_NATIVE_ANSWER_REQUESTED_ACTION,
            content: { t: 'encrypted', c: 'answer-to-first-question' },
            inputAdmissionReceipt: { v: 1, kind: 'native_answer', method: RPC_METHODS.SESSION_USER_ACTION_ANSWER,
                authorization: { kind: 'session.permission.respond', sessionId,
                    actor: { kind: 'accountUser', accountId, relationship: 'owner' } }, target },
            ...(scenario === 'active successor question' ? {
                status: 'discarded', discardedReason: 'permission_request_not_found', discardedAt: new Date(),
            } : {}),
        } });
        if (held) {
            await db.session.update({ where: { id: sessionId }, data: { pendingUserActionRequestCount: 2 } });
        } else if (scenario === 'shared confirmation') {
            await db.session.update({ where: { id: sessionId }, data: { pendingSharedActionConfirmationCount: 1 } });
        } else {
            // The refused answer is terminal. A subsequent question needs the person.
            await db.session.update({ where: { id: sessionId }, data: { agentState: 'second-question' } });
        }
        expect.soft(await inTx(tx => countSessionPersonalAttentionRowsInTx(tx, {
            accountId, authentication, where: {},
        }))).toBe(1);
        expect((await loadSessionViewerProjection({ accountId, sessionId, authentication }))?.attention.needsAttention).toBe(true);
    });

    it.each(['answered', 'stop', 'released stop', 'runner exit', 'normal end', 'archive', 'removed', 'returned', 'successor'] as const)(
      'keeps one unanswered native question after Machine loss, then clears its Inbox signal on %s', async (outcome) => {
        const { binding, participantIds } = await seed();
        const { accountId, sessionId, machineId } = binding;
        const now = new Date();
        let clock = now;
        const homeId = await getOrCreateServerIdentityId();
        const installationId = randomUUID();
        await db.machine.update({ where: { id: machineId },
            data: { active: true, lastActiveAt: now, installationId } });
        const presence = createSessionPublisherPresence({ now: () => clock });
        const socket = {};
        const registered = await presence.registerPublisher({ socket, binding,
            completeActivitySnapshot: { state: 'idle', activeCount: 0 } });
        expect(registered.status).toBe('registered');
        const turnId = randomUUID();
        if (outcome === 'returned') {
            expect(await applySessionTurnMutation({ actorUserId: accountId, authentication,
                mutation: { v: 1, sessionId, turnId, action: 'begin', mutationId: randomUUID(), observedAt: now.getTime() },
            })).toMatchObject({ ok: true, didApply: true });
        }
        const notices = vi.spyOn(eventRouter, 'announceMcpEventNotice');
        const ourNotices = () => notices.mock.calls.filter(([notice]) =>
            notice.name === 'session.needs_you' && notice.sessionId === sessionId);
        try {
            expect(await updateSessionAgentState({
                actorUserId: accountId, sessionId, expectedVersion: 0,
                agentStateCiphertext: JSON.stringify({ requests: { question: {
                    kind: 'user_action', tool: 'AskUserQuestion', arguments: {}, createdAt: now.getTime(),
                } } }),
                pendingPermissionRequestCount: 0, pendingUserActionRequestCount: 1,
                pendingRequestNewestCreatedAt: now.getTime(),
                ...(outcome === 'returned' ? { userActionRequiredOccurrences: [{
                    sourceTurnId: turnId, requestId: 'question', requestKind: 'user_action' as const, occurredAt: now.getTime(),
                }] } : {}),
            })).toMatchObject({ ok: true });
            if (outcome === 'returned') expect(ourNotices()).toHaveLength(1);

            const count = (viewerId: string) => inTx(tx => countSessionPersonalAttentionRowsInTx(tx, {
                accountId: viewerId, authentication, where: { id: sessionId },
            }));
            const readAccountAttention = async () => {
                const statements: string[] = [];
                attentionStatements = statements;
                try {
                    const total = await inTx(tx => countSessionPersonalAttentionRowsInTx(tx, { accountId, authentication, where: {} }));
                    return { total, statements };
                } finally {
                    attentionStatements = undefined;
                }
            };
            if (outcome === 'returned') {
                const active = await readAccountAttention();
                console.info('Inbox account SQL for one active question', active.statements.length);
                expect(active.total).toBe(1);
            }
            const point = () => loadSessionViewerProjection({ accountId, sessionId, authentication });
            const persisted = () => db.session.findUniqueOrThrow({ where: { id: sessionId }, select: {
                active: true, archivedAt: true, publisherGenerationLastActiveAt: true, pendingUserActionRequestCount: true, agentStateVersion: true,
            } });
            const outsider = await db.account.create({ data: { publicKey: `pk-${randomUUID()}` }, select: { id: true } });
            expect(await count(accountId)).toBe(1);
            expect((await point())?.attention.needsAttention).toBe(true);
            expect(await count(outsider.id)).toBe(0);
            const before = await persisted();
            expect(before).toMatchObject({ active: true, archivedAt: null, pendingUserActionRequestCount: 1 });
            expect(before.publisherGenerationLastActiveAt).toEqual(now);

            await recordMachineDisconnect({ accountId, machineId }, async () => true, async () => {});
            const config = resolvePresenceTimeoutConfig();
            vi.useFakeTimers({ toFake: ['Date'] });
            try {
                clock = new Date(now.getTime() + config.sessionTimeoutMs + 1);
                vi.setSystemTime(clock);
                await runPresenceTimeoutTick(config);
                expect(await db.machine.findUniqueOrThrow({ where: { id: machineId }, select: {
                    active: true, revokedAt: true, replacedByMachineId: true,
                } })).toEqual({ active: false, revokedAt: null, replacedByMachineId: null });
                expect(await persisted()).toEqual({ ...before, active: false });
                expect(await count(outsider.id)).toBe(0);
                expect.soft(await count(accountId)).toBe(1);
                expect.soft((await point())?.attention.needsAttention).toBe(true);
                if (outcome === 'returned') {
                    const held = await readAccountAttention();
                    expect(held.total).toBe(1);
                    const beforeNoise = held.statements;
                    await db.session.createMany({ data: Array.from({ length: 256 }, () => ({
                        accountId, tag: randomUUID(), active: false, metadata: '{}',
                    })) });
                    const noisy = await readAccountAttention();
                    expect(noisy.total).toBe(1);
                    const withNoise = noisy.statements;
                    expect(withNoise.length).toBe(beforeNoise.length);
                    const addedQueries = withNoise.filter(statement =>
                        statement.includes('WITH signal_ids') || statement.includes(' AS placement')
                        || statement.includes('"Machine"') || (statement.includes('SessionPendingMessage') && statement.includes('inputAdmissionReceipt')));
                    const plan = await Promise.all(addedQueries.map(async statement => ({
                        relation: statement.includes('WITH signal_ids') ? 'candidates'
                            : statement.includes(' AS placement') ? 'retained publishers'
                            : statement.includes('inputAdmissionReceipt') ? 'answers' : 'machines',
                        indexes: (await db.$queryRawUnsafe<Array<{ detail: string }>>(
                            'EXPLAIN QUERY PLAN ' + statement.replace(/\?\d*/g, '1'),
                        )).map(row => row.detail).filter(detail => detail.includes('INDEX')),
                    })));
                    console.info('Inbox account SQL with 0 and 256 quiet Sessions', beforeNoise.length, withNoise.length, plan);
                }
                switch (outcome) {
                    case 'answered':
                        // The encrypted payload is opaque to attention. This is the committed shape of a kept answer.
                        await db.sessionPendingMessage.create({ data: {
                            sessionId, localId: randomUUID(), position: 1, authorAccountId: accountId,
                            requestedAction: PENDING_NATIVE_ANSWER_REQUESTED_ACTION, content: { t: 'encrypted', c: 'ciphertext' },
                            inputAdmissionReceipt: { v: 1, kind: 'native_answer', method: RPC_METHODS.SESSION_USER_ACTION_ANSWER,
                                observedAgentStateVersion: before.agentStateVersion,
                                authorization: { kind: 'session.permission.respond', sessionId,
                                    actor: { kind: 'accountUser', accountId, relationship: 'owner' } },
                                target: { homeId, machineId, accountId, sessionId, installationId } },
                        } });
                        break;
                    case 'stop': {
                        const captured = await presence.captureExplicitMachineStop({ binding });
                        expect(captured.status).toBe('captured');
                        if (captured.status === 'captured') await presence.finalizeExplicitMachineStop({ target: captured.target });
                        break;
                    }
                    case 'released stop':
                        expect(await applyReleasedUiV021SessionEnd({ accountId, sessionId, observedAt: clock.getTime() }))
                            .toEqual({ status: 'applied' });
                        break;
                    case 'runner exit': {
                        await db.machine.update({ where: { id: machineId }, data: { active: true } });
                        const changes = () => db.accountChange.findMany({
                            where: { kind: 'session', entityId: sessionId }, orderBy: { accountId: 'asc' },
                            select: { accountId: true, cursor: true },
                        });
                        const beforeClose = await changes();
                        const machineSocket = createFakeSocket({ data: { clientType: 'machine-scoped', machineId } });
                        machineUpdateHandler(accountId, machineSocket as unknown as Socket, {
                            operationSocketBatchLimits: { ok: true, limits: { maxItems: 200, maxSerializedBytes: 524_288 } },
                            sessionPublisherPresence: presence,
                        });
                        const capture = vi.fn();
                        await getSocketHandler(machineSocket, MACHINE_SESSION_TERMINAL_CAPTURE_EVENT_V1)({ v: 1, sessionId }, capture);
                        const captured = MachineSessionTerminalCaptureResponseV1Schema.parse(capture.mock.calls[0]?.[0]);
                        if (captured.status !== 'captured') throw new Error('Expected to capture the expired fence');
                        const updates = vi.spyOn(eventRouter, 'emitUpdate');
                        try {
                            const finalize = vi.fn();
                            await getSocketHandler(machineSocket, MACHINE_SESSION_TERMINAL_FINALIZE_EVENT_V1)(
                                { v: 1, sessionId, authority: captured.authority }, finalize,
                            );
                            const afterClose = await changes();
                            expect(afterClose.map(row => row.accountId)).toEqual(participantIds);
                            expect.soft(afterClose.every((row, i) => row.cursor > beforeClose[i]!.cursor)).toBe(true);
                            expect(updates.mock.calls.flatMap(([event]) => event.payload.body.t === 'update-session'
                                ? [{ accountId: event.userId, cursor: event.payload.seq }] : []))
                                .toEqual(afterClose);
                        } finally { updates.mockRestore(); }
                        break;
                    }
                    case 'normal end':
                        await presence.closePublisher({ socket });
                        break;
                    case 'archive':
                        await inTx(tx => transitionSessionArchiveStateInTx({ tx, sessionId, wasArchived: false, archivedAt: clock }));
                        break;
                    case 'removed':
                        expect(await inTx(tx => revokeMachineInTx(tx, { accountId, machineId }))).toMatchObject({ ok: true });
                        break;
                    case 'returned':
                        expect(ourNotices()).toHaveLength(1);
                        await db.machine.update({ where: { id: machineId }, data: { active: true } });
                        break;
                    case 'successor': {
                        const successor = await db.machine.create({ data: { id: randomUUID(), accountId, metadata: '{}', active: false } });
                        await db.machine.update({ where: { id: machineId }, data: { replacedByMachineId: successor.id } });
                        expect(await count(accountId)).toBe(1);
                        await db.machine.update({ where: { id: successor.id }, data: { active: true } });
                        break;
                    }
                }
                expect(await count(accountId)).toBe(0);
                expect((await point())?.attention.needsAttention).toBe(false);
                if (outcome === 'returned') expect(ourNotices()).toHaveLength(1);
            } finally {
                vi.useRealTimers();
            }
        } finally {
            notices.mockRestore();
        }
    });

    it.each([
        { ended: 'its runner closed by itself', kept: true },
        { ended: 'its process was reported gone', kept: true },
        { ended: 'Stop', kept: false },
        { ended: 'Stop, reported after its connection closed', kept: false },
        { ended: 'Stop after its process was lost', kept: false },
        { ended: 'Stop, whose computer finds no process any more', kept: false },
        { ended: 'Stop that did not reach the computer', kept: true },
        { ended: 'Stop of a released App', kept: false },
        { ended: 'Archive', kept: false },
    ] as const)('keeps an answer for a runner that is gone only when nobody ended its Session: $ended', async ({ ended, kept }) => {
        const { binding, fence } = await seed();
        const { accountId, sessionId, machineId } = binding;
        await getOrCreateServerIdentityId();
        await db.session.update({ where: { id: sessionId }, data: { encryptionMode: 'plain' } });
        await db.machine.update({ where: { id: machineId }, data: { active: true, installationId: randomUUID(),
            operationProtocolCapabilities: { sessionInputAdmission: { protocolVersions: [1, 2, 3, 4] } } } });
        let clock = new Date(fence.getTime() + 10);
        const presence = createSessionPublisherPresence({ now: () => clock });
        const register = async (socket: object) => {
            const registered = await presence.registerPublisher({ socket, binding,
                completeActivitySnapshot: { state: 'active', activeCount: 1 } });
            if (registered.status !== 'registered') throw new Error('Expected registration');
            return registered;
        };
        const answer = async (id: string) => {
            const localId = randomUUID().replaceAll('-', '');
            return await retainPendingNativeAnswer({ localId, method: 'session.permission.respond',
                authorization: { kind: 'session.permission.respond', sessionId,
                    actor: { kind: 'accountUser', accountId, relationship: 'owner' } },
                callParams: { id, turnId: 'asked', approved: true, decision: 'approved' },
                readAdmittedWakeInTx: async () => undefined });
        };
        const stored = (localId: string) => db.sessionPendingMessage.findUniqueOrThrow({
            where: { sessionId_localId: { sessionId, localId } }, select: { status: true, discardedReason: true } });
        const envBefore = snapshotEnv();
        applyEnvValues({ HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional' });
        try {
            const socket = {};
            await register(socket);
            const first = await answer('first');
            if (!first.ok) throw new Error(`Expected the answer to be kept: ${first.error}`);
            // A Stop is captured before it reaches the runner, whose connection may close first.
            const stop = ended === 'Stop, reported after its connection closed' || ended === 'Stop' ? await presence.captureExplicitMachineStop({ binding }) : null;
            if (ended !== 'Stop' && ended !== 'Stop of a released App') {
                expect(await presence.closePublisher({ socket })).toMatchObject({ status: 'closed' });
            }
            if (stop) {
                if (stop.status !== 'captured') throw new Error('Expected to capture the Stop');
                await presence.finalizeExplicitMachineStop({ target: stop.target });
            } else if (ended === 'Stop after its process was lost') {
                await settleExplicitMachineStop({ presence, sessionId, captured: await presence.captureExplicitMachineStop({ binding }),
                    acknowledgement: { v: 1, kind: 'session.stop', status: 'stopped' } as never });
            } else if (ended === 'Stop, whose computer finds no process any more' || ended === 'Stop that did not reach the computer') {
                await settleExplicitMachineStop({ presence, sessionId, captured: await presence.captureExplicitMachineStop({ binding }),
                    acknowledgement: undefined, computerAnswered: ended === 'Stop, whose computer finds no process any more' });
            } else if (ended === 'its process was reported gone') {
                const gone = await presence.captureMachineSessionTerminal({ binding });
                if (gone.status === 'captured') await presence.finalizeMachineSessionTerminal({ target: gone.target });
            } else if (ended === 'Stop of a released App') {
                expect(await applyReleasedUiV021SessionEnd({ accountId, sessionId, observedAt: clock.getTime() }))
                    .toEqual({ status: 'applied' });
            } else if (ended === 'Archive') {
                await inTx(tx => transitionSessionArchiveStateInTx({ tx, sessionId, wasArchived: false, archivedAt: clock }));
            }

            expect.soft(await stored(first.pendingAnswerLocalId)).toEqual(kept ? { status: 'queued', discardedReason: null }
                : { status: 'discarded', discardedReason: 'permission_request_not_found' });
            if (!kept) return;
            // The question is still listed, so the person can still answer.
            const second = await answer('second');
            expect.soft(second).toMatchObject({ ok: true });
            if (!second.ok) return;
            clock = new Date(clock.getTime() + 10);
            const { committedFence } = await register({});
            const next = await inTx(tx => readPendingNativeAnswerForPublisherInTx(tx, { authority: { ...binding, committedFence } }));
            expect(next).toMatchObject({ ok: true, answer: { localId: first.pendingAnswerLocalId } });
            expect(await stored(second.pendingAnswerLocalId)).toEqual({ status: 'queued', discardedReason: null });
        } finally { restoreEnv(envBefore); }
    });

    it('gives a Session the whole presence window to reconnect after a Home restart while renewals preserve content clocks', async () => {
        const seeded = await seed();
        const base = Date.now();
        let clock = new Date(base);
        const presence = createSessionPublisherPresence({ now: () => clock });
        const socket = {};
        await presence.registerPublisher({ socket, binding: seeded.binding,
            completeActivitySnapshot: { state: 'idle', activeCount: 0 } });
        const read = () => db.session.findUniqueOrThrow({ where: { id: seeded.binding.sessionId }, select: {
            active: true, lastActiveAt: true, updatedAt: true, metadataVersion: true,
            agentStateVersion: true, runtimeActivityRevision: true, seq: true,
        } });
        const registered = await read();
        const reader = createFakeSocket({ data: { clientType: 'user-scoped' } });
        const connection: ClientConnection = { userId: seeded.binding.accountId, connectionType: 'user-scoped',
            socket: reader as unknown as Socket };
        eventRouter.addConnection(connection.userId, connection);
        const offline = () => reader.emit.mock.calls.filter(([event, value]) => event === 'ephemeral'
            && value?.type === 'activity' && value.id === seeded.binding.sessionId);
        vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
        vi.setSystemTime(base);
        let deadlines = preparePresenceTimeouts();
        try {
            await deadlines.start();
            await vi.advanceTimersByTimeAsync(60_000);
            clock = new Date(Date.now());
            expect(await presence.touchPublisher({ socket, observedAt: clock })).toMatchObject({ status: 'touched' });
            expect.soft(await read()).toEqual({ ...registered, lastActiveAt: clock });
            await vi.advanceTimersByTimeAsync(60_000);
            expect((await read()).active).toBe(true);
            await deadlines.stop();
            deadlines = preparePresenceTimeouts();
            await deadlines.start();
            // The last beat is 60 seconds old. The Session may return until a whole window after the restart.
            await vi.advanceTimersByTimeAsync(119_999);
            expect((await read()).active).toBe(true);
            await vi.advanceTimersByTimeAsync(1);
            await vi.waitFor(async () => expect(await read()).toEqual({ ...registered, active: false, lastActiveAt: clock }));
            await vi.waitFor(() => expect(offline().map(([, value]) => value)).toEqual([
                expect.objectContaining({ id: seeded.binding.sessionId, active: false, activeAt: clock.getTime() }),
            ]));
            await vi.advanceTimersByTimeAsync(120_000);
            expect(offline()).toHaveLength(1);
        } finally {
            eventRouter.removeConnection(connection.userId, connection);
            await deadlines.stop();
            vi.useRealTimers();
        }
    });

    it('keeps a Session that reconnects after a Home restart, ends a closed one at once and a lost one after the window', async () => {
        const [returning, ended, lost] = [await seed(), await seed(), await seed()];
        const base = Date.now();
        let clock = new Date(base);
        const presence = createSessionPublisherPresence({ now: () => clock });
        const register = async (seeded: typeof lost) => {
            const socket = {};
            expect(await presence.registerPublisher({ socket, binding: seeded.binding,
                completeActivitySnapshot: { state: 'idle', activeCount: 0 } })).toMatchObject({ status: 'registered' });
            return socket;
        };
        for (const seeded of [returning, ended, lost]) await register(seeded);
        const active = async (seeded: typeof lost) => (await db.session.findUniqueOrThrow({
            where: { id: seeded.binding.sessionId }, select: { active: true } })).active;
        // The Home was away for longer than the presence window and heard nobody.
        const restartedAt = base + 150_000;
        vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
        vi.setSystemTime(restartedAt);
        const deadlines = preparePresenceTimeouts();
        try {
            await deadlines.start();
            await vi.advanceTimersByTimeAsync(10_000);
            clock = new Date(Date.now());
            expect(await presence.closePublisher({ socket: await register(ended) })).toMatchObject({ status: 'closed' });
            expect(await active(ended)).toBe(false);
            await vi.advanceTimersByTimeAsync(80_000);
            expect([await active(returning), await active(lost)]).toEqual([true, true]);
            clock = new Date(Date.now());
            await register(returning);
            await vi.advanceTimersByTimeAsync(29_999);
            expect([await active(returning), await active(lost)]).toEqual([true, true]);
            await vi.advanceTimersByTimeAsync(1);
            await vi.waitFor(async () => expect(await active(lost)).toBe(false));
            expect(await active(returning)).toBe(true);
        } finally {
            await deadlines.stop();
            vi.useRealTimers();
        }
    });

    it("says that access was removed when a guest's Session ends on a computer no longer shared", async () => {
        const custodian = await db.account.create({ data: { encryptionMode: 'plain' }, select: { id: true } });
        const guest = await db.account.create({ data: createSignedAccountContentBinding(), select: { id: true } });
        const machine = await db.machine.create({ data: { id: randomUUID(), accountId: custodian.id, installationId: randomUUID(),
            metadata: encodePlainMachineStoredContent({ host: 'host', platform: 'linux', happyCliVersion: 'test',
                homeDir: '/home/test', happyHomeDir: '/home/test/.happier' }),
            dataEncryptionKey: decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER) }, select: { id: true } });
        const grant = { actorAccountId: custodian.id, machineId: machine.id,
            principal: { kind: 'account' as const, accountId: guest.id } };
        const share = async () => expect(await inTx(tx => setEligibleMachineAccessGrantInTx(tx, { ...grant, level: 'view' })))
            .toMatchObject({ kind: 'saved' });
        await getOrCreateServerIdentityId();
        await share();
        const session = await db.session.create({ data: { accountId: guest.id, tag: randomUUID(), metadata: '{}' },
            select: { id: true } });
        const binding = { accountId: guest.id, machineId: machine.id, sessionId: session.id };
        await db.accessKey.create({ data: { ...binding, data: 'encrypted' } });
        const presence = createSessionPublisherPresence();
        const start = async () => {
            const socket = {};
            expect(await presence.registerPublisher({ socket, binding,
                completeActivitySnapshot: { state: 'idle', activeCount: 0 } })).toMatchObject({ status: 'registered' });
            return socket;
        };
        const storedReason = async () => readSessionPlacementLifecycleReason(await db.session.findUniqueOrThrow({
            where: { id: session.id }, select: { id: true, accountId: true, runtimeMachineTarget: true } }));

        const endedWhileShared = await presence.closePublisher({ socket: await start() });
        expect(endedWhileShared).toMatchObject({ status: 'closed' });
        expect(endedWhileShared).not.toHaveProperty('lifecycleStateReason');
        expect(await storedReason()).toBeUndefined();

        const socket = await start();
        expect(await inTx(tx => removeMachineAccessGrantInTx(tx, grant))).toMatchObject({ kind: 'removed' });
        expect(await presence.closePublisher({ socket })).toMatchObject({ status: 'closed',
            lifecycleStateReason: 'machine_access_withdrawn' });
        expect(await storedReason()).toBe('machine_access_withdrawn');

        await share();
        const again = await start();
        expect(await storedReason()).toBeUndefined();

        // Stopped by its person first: nothing closes any more when the access goes, and the Session still has to say so.
        expect(await presence.closePublisher({ socket: again })).toMatchObject({ status: 'closed' });
        expect(await storedReason()).toBeUndefined();
        const reader = createFakeSocket({ data: { userId: guest.id, clientType: 'user-scoped', authAuthority: 'present_user', authTokenAuthenticationEvidence: [] } });
        const connection: ClientConnection = { userId: guest.id, connectionType: 'user-scoped', socket: reader as unknown as Socket };
        eventRouter.addConnection(guest.id, connection);
        try {
            expect(await inTx(tx => removeMachineAccessGrantInTx(tx, grant))).toMatchObject({ kind: 'removed' });
            await vi.waitFor(async () => expect(await storedReason()).toBe('machine_access_withdrawn'));
            await vi.waitFor(() => expect(JSON.stringify(reader.emit.mock.calls)).toContain('machine_access_withdrawn'));
        } finally { eventRouter.removeConnection(guest.id, connection); }

        await share();
        await start();
        expect(await storedReason()).toBeUndefined();
    });

    it.each(['Workflow step', 'ordinary'] as const)("keeps the computer of a guest's %s Session when its process connects again after the access was removed", async origin => {
        const custodian = await db.account.create({ data: { encryptionMode: 'plain' }, select: { id: true } });
        const guest = await db.account.create({ data: createSignedAccountContentBinding(), select: { id: true } });
        const machine = await db.machine.create({ data: { id: randomUUID(), accountId: custodian.id, installationId: randomUUID(),
            metadata: encodePlainMachineStoredContent({ host: 'host', platform: 'linux', happyCliVersion: 'test',
                homeDir: '/home/test', happyHomeDir: '/home/test/.happier' }),
            dataEncryptionKey: decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER),
            operationProtocolCapabilities: { sessionInputAdmission: { protocolVersions: [1] } },
            operationProtocolCapabilitiesRevision: 1 }, select: { id: true, installationId: true } });
        const grant = { actorAccountId: custodian.id, machineId: machine.id,
            principal: { kind: 'account' as const, accountId: guest.id } };
        const share = async () => expect(await inTx(tx => setEligibleMachineAccessGrantInTx(tx, { ...grant, level: 'view' })))
            .toMatchObject({ kind: 'saved' });
        const homeId = await getOrCreateServerIdentityId();
        await share();
        const at = new Date();
        const run = origin === 'ordinary' ? null : await db.automationRun.create({ data: { accountId: guest.id, originKind: 'direct',
            causeKind: null, state: 'running', scheduledAt: at, dueAt: at, workflowCustodyState: 'pending',
            workflowAcceptedSnapshotEnvelope: 'accepted-by-workflow-owner', assignments: { create: { machineId: machine.id,
                admittedMachineInstallationId: machine.installationId, admittedMachineRole: 'use' } } }, select: { id: true } });
        const session = await db.session.create({ data: { accountId: guest.id, tag: randomUUID(), metadata: '{}',
            ...(run ? { originKind: 'run_step', originRunId: run.id } : {}) }, select: { id: true } });
        const binding = { accountId: guest.id, machineId: machine.id, sessionId: session.id };
        await db.accessKey.create({ data: { ...binding, data: 'encrypted' } });
        const presence = createSessionPublisherPresence();
        const connect = () => presence.registerPublisher({ socket: {}, binding, completeActivitySnapshot: { state: 'idle', activeCount: 0 } });
        const placement = async () => (await db.session.findUniqueOrThrow({ where: { id: session.id },
            select: { runtimeMachineTarget: true } })).runtimeMachineTarget;
        const send = (localId: string, targetMachineId?: string) => enqueuePendingMessage({ actorUserId: guest.id, authentication,
            sessionId: session.id, localId, ciphertext: localId, requestedAction: { v: 1, kind: 'enqueue' },
            ...(targetMachineId ? { targetMachineId } : {}) });
        const deliver = async (committedFence: Date) => await materializeNextPendingMessage({ actorUserId: guest.id, sessionId: session.id,
            publisherAuthority: { ...binding, committedFence }, deliveryState: 'provider', deliveryTiming: 'after_foreground_ready', foregroundState: 'ready' });

        const first = await connect();
        if (first.status !== 'registered') throw new Error('expected registration');
        expect(await inTx(tx => removeMachineAccessGrantInTx(tx, grant))).toMatchObject({ kind: 'removed' });
        const again = await connect();
        expect(again).toMatchObject(run ? { status: 'registered' } : { status: 'rejected', reason: 'unauthorized' });
        const removed = { placement: await placement(), sent: await send('while-removed'), sentToComputer: await send('while-removed-named', machine.id),
            delivered: await deliver(again.status === 'registered' ? again.committedFence : first.committedFence) };
        await share();
        const back = { sent: await send('shared-again'), delivered: await deliver(again.status === 'registered' ? again.committedFence : first.committedFence) };
        // The person goes on with it on a computer of their own.
        expect(await inTx(tx => removeMachineAccessGrantInTx(tx, grant))).toMatchObject({ kind: 'removed' });
        const own = await db.machine.create({ data: { id: randomUUID(), accountId: guest.id, installationId: randomUUID(), metadata: '{}',
            operationProtocolCapabilities: { sessionInputAdmission: { protocolVersions: [1] } },
            operationProtocolCapabilitiesRevision: 1 }, select: { id: true } });
        const ownBinding = { ...binding, machineId: own.id };
        await db.accessKey.create({ data: { ...ownBinding, data: 'encrypted' } });
        const moved = await presence.registerPublisher({ socket: {}, binding: ownBinding, completeActivitySnapshot: { state: 'idle', activeCount: 0 } });
        if (moved.status !== 'registered') throw new Error('expected registration on the own computer');
        expect(await send('on-own-computer')).toMatchObject({ ok: true });
        expect(await placement()).toMatchObject({ machineId: own.id });
        expect({ removed, back }).toMatchObject({
            removed: { placement: { homeId, ...binding, installationId: machine.installationId },
                sent: { ok: false, admissionRejectionCode: 'session_input_machine_binding_unavailable' },
                sentToComputer: { ok: false, admissionRejectionCode: 'session_input_machine_binding_unavailable' },
                delivered: { ok: true, didMaterialize: false } },
            back: { sent: { ok: true }, delivered: { ok: true, didMaterialize: true, message: { localId: 'shared-again' } } },
        });
    });

    it("settles an idle publisher's reported wake independently of its activity count", async () => {
        const seeded = await seed();
        const presence = createSessionPublisherPresence({ now: () => seeded.fence });
        const socket = {};
        const idle = { state: "idle", activeCount: 0 } as const;
        const publish = (completeSnapshot: unknown) => presence.publishSnapshot({
            socket, binding: seeded.binding, completeSnapshot,
        });
        expect(await publish(idle)).toMatchObject({ status: "applied" });
        const scheduledWake = { pendingUntil: null };
        expect(await publish({ ...idle, scheduledWake })).toMatchObject({ status: "applied",
            projection: { runtimeActivityState: "idle", runtimeActivityActiveCount: 0,
                runtimeActivityScheduledWake: scheduledWake } });
        expect(await publish({ ...idle, scheduledWake })).toMatchObject({ status: "unchanged" });
        const cleared = await publish(idle);
        expect(cleared).toMatchObject({ status: "applied" });
        if (cleared.status !== "applied") throw new Error("expected withdrawal to apply");
        expect(cleared.projection).not.toHaveProperty("runtimeActivityScheduledWake");
    });

    it("rejects Activity from a replaced publisher without overwriting its successor", async () => {
        const seeded = await seed();
        const presence = createSessionPublisherPresence({ now: () => seeded.fence });
        const registered = await presence.registerPublisher({ socket: {}, binding: seeded.binding,
            completeActivitySnapshot: { state: "idle", activeCount: 0 } });
        if (registered.status !== "registered") throw new Error("Expected a registered publisher");
        const request = { ...seeded.binding, boundCommittedFence: registered.committedFence,
            state: "active", activeCount: 1 };
        expect(await updateSessionRuntimeActivityProjection(request)).toMatchObject({ status: "applied",
            projection: { runtimeActivityState: "active", runtimeActivityActiveCount: 1 } });
        expect(await presence.registerPublisher({ socket: {}, binding: seeded.binding,
            completeActivitySnapshot: { state: "active", activeCount: 1 } })).toMatchObject({ status: "registered" });
        expect(await updateSessionRuntimeActivityProjection({ ...request, state: "idle", activeCount: 0 }))
            .toMatchObject({ status: "rejected", reason: "superseded" });
        expect(await db.session.findUniqueOrThrow({ where: { id: seeded.binding.sessionId },
            select: { runtimeActivityState: true, runtimeActivityActiveCount: true } }))
            .toEqual({ runtimeActivityState: "active", runtimeActivityActiveCount: 1 });
    });

    it("observes publisher queue admission separately from the active operation for each request", async () => {
        const seeded = await seed();
        const presence = createSessionPublisherPresence({ now: () => seeded.fence });
        const socket = {};
        const registered = await presence.registerPublisher({ socket, binding: seeded.binding,
            completeActivitySnapshot: { state: 'idle', activeCount: 0 } });
        if (registered.status !== 'registered') throw new Error('expected registration');
        vi.stubEnv('HAPPIER_WEB_LATENCY_TRACE', '1');
        const previousLogLevel = logger.level;
        logger.level = 'debug';
        const sink = vi.spyOn(logger, 'debug').mockImplementation(() => undefined);
        const firstId = '23b2ed82-2ef7-4e4e-af0f-f64d599a08c6';
        const secondId = '33b2ed82-2ef7-4e4e-af0f-f64d599a08c6';
        let enter!: () => void;
        const entered = new Promise<void>(resolve => { enter = resolve; });
        let release!: () => void;
        const held = new Promise<void>(resolve => { release = resolve; });
        const first = withWebLatencyTrace(firstId, () => presence.runAsCurrentPublisher({ socket,
            operation: async () => { enter(); await held; return 'first'; } }));
        await entered;
        const second = withWebLatencyTrace(secondId, () => presence.runAsCurrentPublisher({ socket,
            operation: async () => 'second' }));
        try {
            expect(sink).toHaveBeenCalledWith(expect.objectContaining({ phase: 'session.publisher.queue', requestId: firstId }), '[web-latency]');
            expect(sink.mock.calls.some(([value]) => typeof value === 'object' && value !== null && 'requestId' in value && value.requestId === secondId)).toBe(false);
            release();
            expect(await Promise.all([first, second])).toEqual(['first', 'second']);
            for (const requestId of [firstId, secondId]) {
                for (const phase of ['session.publisher.queue', 'session.publisher.operation']) {
                    expect(sink).toHaveBeenCalledWith(expect.objectContaining({ phase, requestId, elapsedMs: expect.any(Number) }), '[web-latency]');
                }
            }
        } finally { release(); await Promise.all([first, second]); sink.mockRestore(); logger.level = previousLogLevel; vi.unstubAllEnvs(); }
    });

    it("does not replace a newer snapshot registration fence with a delayed heartbeat observation", async () => {
        const seeded = await seed();
        let clock = new Date(seeded.fence.getTime() + 20);
        const presence = createSessionPublisherPresence({ now: () => clock });
        const socket = {};
        await presence.publishSnapshot({ socket, binding: seeded.binding, completeSnapshot: { state: "active", activeCount: 1 } });
        const registered = await db.session.findUniqueOrThrow({
            where: { id: seeded.binding.sessionId },
            select: { active: true, lastActiveAt: true, publisherGenerationLastActiveAt: true, runtimeActivityRevision: true },
        });
        clock = new Date(seeded.fence.getTime() + 60_000);
        await expect(presence.touchPublisher({ socket, observedAt: new Date(seeded.fence.getTime() + 10) }))
            .resolves.toEqual({ status: "stale_observation" });
        await expect(presence.registerPublisher({
            socket, binding: seeded.binding, completeActivitySnapshot: { state: "unknown", activeCount: 0 },
            observedAt: new Date(seeded.fence.getTime() + 10),
        })).resolves.toEqual({ status: "rejected", reason: "contention" });
        await expect(db.session.findUniqueOrThrow({
            where: { id: seeded.binding.sessionId },
            select: { active: true, lastActiveAt: true, publisherGenerationLastActiveAt: true, runtimeActivityRevision: true },
        })).resolves.toEqual(registered);
    });

    it("reads current publisher authority while an unrelated database writer holds its lock", async () => {
        const seeded = await seed();
        const presence = createSessionPublisherPresence({ now: () => seeded.fence });
        const socket = {};
        const registered = await presence.registerPublisher({
            socket, binding: seeded.binding,
            completeActivitySnapshot: { state: "unknown", activeCount: 0 },
        });
        if (registered.status !== "registered") throw new Error("expected registration");
        const writer = await holdSqliteWriteLock();
        let observed: Awaited<ReturnType<typeof presence.readCurrentPublisherPrecondition>> | undefined;
        const read = presence.readCurrentPublisherPrecondition({ socket }).then(value => { observed = value; });
        try {
            // Observation window only: authority is a read and must finish before writer release.
            await vi.waitFor(() => expect(observed).toEqual({
                machineId: seeded.binding.machineId,
                committedFenceMs: registered.committedFence.getTime(),
                publisherGeneration: registered.publisherGeneration.toString(),
            }), { timeout: 1_000 });
        } finally {
            await writer.release();
            await read;
        }
        await presence.closePublisher({ socket });
        await expect(presence.readCurrentPublisherPrecondition({ socket })).resolves.toBeNull();
    });

    async function seedEphemeralRunner() {
        const seeded = await seed();
        await db.machine.update({
            where: { id: seeded.binding.machineId },
            data: {
                kind: "ephemeral_session_runner",
                installationId: `runner-installation-${randomUUID()}`,
                installationPublicKey: new Uint8Array(32).fill(7),
            },
        });
        await db.ephemeralRunnerActivation.create({
            data: {
                id: randomUUID(),
                creatorAccountId: seeded.binding.accountId,
                creatorTokenEpoch: 0,
                draftId: `runner-draft-${randomUUID()}`,
                sessionId: seeded.binding.sessionId,
                machineId: seeded.binding.machineId,
                state: "materialized",
                workspacePolicy: "choose_on_endpoint",
                activationExpiresAt: null,
                homeServerIdentityId: `runner-home-${randomUUID()}`,
                activationSigningPublicKey: "a".repeat(43),
                authoringCommitment: "b".repeat(43),
                artifact: {
                    product: "happier-runner",
                    version: "0.3.0",
                    target: "linux-x64",
                    sha256: "c".repeat(64),
                },
                endpointFactsRecipient: {
                    mode: "plain",
                    creatorAccountId: seeded.binding.accountId,
                },
            },
        });
        return seeded;
    }

    it("registers only an exact current machine-bound publisher for an unarchived session", async () => {
        const seeded = await seed();
        const presence = createSessionPublisherPresence({ now: () => seeded.fence });

        await expect(presence.registerPublisher({
            socket: {},
            binding: { ...seeded.binding, machineId: "wrong-machine" },
            completeActivitySnapshot: { state: "active", activeCount: 1 },
        })).resolves.toEqual({ status: "rejected", reason: "unauthorized" });

        await db.machine.update({ where: { id: seeded.binding.machineId }, data: { revokedAt: new Date() } });
        await expect(presence.registerPublisher({
            socket: {},
            binding: seeded.binding,
            completeActivitySnapshot: { state: "active", activeCount: 1 },
        })).resolves.toEqual({ status: "rejected", reason: "unauthorized" });
        await db.machine.update({ where: { id: seeded.binding.machineId }, data: { revokedAt: null } });
        await db.session.update({ where: { id: seeded.binding.sessionId }, data: { archivedAt: new Date() } });
        await expect(presence.registerPublisher({
            socket: {},
            binding: seeded.binding,
            completeActivitySnapshot: { state: "active", activeCount: 1 },
        })).resolves.toEqual({ status: "rejected", reason: "archived" });
    });

    it("rejects publisher generation overflow without changing reachability", async () => {
        const seeded = await seed();
        await db.session.update({
            where: { id: seeded.binding.sessionId },
            data: { publisherGeneration: 9_223_372_036_854_775_807n },
        });
        const presence = createSessionPublisherPresence();

        await expect(presence.registerPublisher({
            socket: {},
            binding: seeded.binding,
            completeActivitySnapshot: { state: "active", activeCount: 1 },
        })).resolves.toEqual({ status: "rejected", reason: "revision_overflow" });
        await expect(db.session.findUniqueOrThrow({
            where: { id: seeded.binding.sessionId },
            select: { active: true, lastActiveAt: true, publisherGeneration: true },
        })).resolves.toEqual({
            active: false,
            lastActiveAt: seeded.fence,
            publisherGeneration: 9_223_372_036_854_775_807n,
        });
    });

    it.each(["heartbeat", "replacement"] as const)("keeps publisher tuple authority across %s only when the publisher is unchanged", async (change) => {
        const seeded = await seed();
        const previousOwnerMetadataCiphertext =
            "oRoBAgMEBQYHCAkKCwwNDg8QERITFBUWFxh8aC0+8+YDECLScN6uQTItPyWVR7XbQA==";
        const nextOwnerMetadataCiphertext =
            "oRohIiMkJSYnKCkqKywtLi8wMTIzNDU2Nzh6m869PVe0miAb8CnDsASVAnt9+tG1Zg==";
        const previousOwnerMetadata = {
            t: "encrypted",
            c: previousOwnerMetadataCiphertext,
        } as const;
        const nextOwnerMetadata = {
            t: "encrypted",
            c: nextOwnerMetadataCiphertext,
        } as const;
        await db.session.update({
            where: { id: seeded.binding.sessionId },
            data: {
                metadataLayoutVersion: 1,
                metadata: "shared-before",
                metadataVersion: 4,
                ownerMetadata: JSON.stringify(previousOwnerMetadata),
                agentState: "agent-before",
                agentStateVersion: 8,
            },
        });
        let now = new Date(seeded.fence.getTime() + 10);
        const presence = createSessionPublisherPresence({ now: () => now });
        const predecessorSocket = {};
        const predecessor = await presence.registerPublisher({
            socket: predecessorSocket,
            binding: seeded.binding,
            completeActivitySnapshot: { state: "active", activeCount: 1 },
        });
        expect(predecessor.status).toBe("registered");
        if (predecessor.status !== "registered") {
            throw new Error("expected predecessor registration");
        }
        now = new Date(predecessor.committedFence.getTime() + 10);
        const publisherPrecondition = await presence.readCurrentPublisherPrecondition({ socket: predecessorSocket });
        if (!publisherPrecondition) throw new Error("expected current publisher authority");
        const successor = change === "heartbeat"
            ? await presence.touchPublisher({ socket: predecessorSocket })
            : await presence.registerPublisher({
                socket: {},
                binding: seeded.binding,
                completeActivitySnapshot: { state: "idle", activeCount: 0 },
            });
        expect(successor.status).toBe(change === "heartbeat" ? "touched" : "registered");
        if (successor.status !== "registered" && successor.status !== "touched") {
            throw new Error("expected publisher activity commit");
        }

        const capturedPublisherPatch = {
            mode: "owner" as const,
            actorUserId: seeded.binding.accountId,
            sessionId: seeded.binding.sessionId,
            metadataLayoutVersion: 1 as const,
            publisherPrecondition,
            expectedOwnerMetadata: previousOwnerMetadata,
            sharedMetadata: {
                ciphertext: "shared-after",
                expectedVersion: 4,
            },
            ownerMetadata: nextOwnerMetadata,
            agentState: {
                ciphertext: "agent-after",
                expectedVersion: 8,
            },
        };
        await expect(updateSessionMetadataEnvelopeTuple(
            capturedPublisherPatch,
        )).resolves.toMatchObject(change === "heartbeat"
            ? { ok: true }
            : { ok: false, error: "publisher-superseded" });
        await expect(db.session.findUniqueOrThrow({
            where: { id: seeded.binding.sessionId },
            select: {
                metadata: true,
                metadataVersion: true,
                ownerMetadata: true,
                agentState: true,
                agentStateVersion: true,
                lastActiveAt: true,
            },
        })).resolves.toEqual({
            metadata: change === "heartbeat" ? "shared-after" : "shared-before",
            metadataVersion: change === "heartbeat" ? 5 : 4,
            ownerMetadata: JSON.stringify(change === "heartbeat" ? nextOwnerMetadata : previousOwnerMetadata),
            agentState: change === "heartbeat" ? "agent-after" : "agent-before",
            agentStateVersion: change === "heartbeat" ? 9 : 8,
            lastActiveAt: successor.committedFence,
        });
    });

    it.each(['heartbeat', 'replacement'] as const)("rechecks snapshot publisher authority after database admission (%s)", async change => {
        const seeded = await seed();
        let clock = seeded.fence;
        const presence = createSessionPublisherPresence({ now: () => clock });
        const socket = {};
        const successorSocket = {};
        expect(await presence.registerPublisher({ socket, binding: seeded.binding,
            completeActivitySnapshot: { state: 'idle', activeCount: 0 } })).toMatchObject({ status: 'registered' });
        let prepared = false;
        try {
            const result = await presence.runAsCurrentPublisherInTx({ socket,
                authorityMode: 'snapshot', isolationLevel: 'Serializable',
                // Database admission can await while the same socket heartbeat
                // commits. Exercise that interval without sleeps or mocked logic.
                prepare: async () => {
                    if (!prepared) {
                        prepared = true;
                        clock = new Date(seeded.fence.getTime() + 1_000);
                        if (change === 'heartbeat') {
                            expect(await presence.touchPublisher({ socket })).toMatchObject({ status: 'touched' });
                        } else {
                            expect(await presence.registerPublisher({ socket: successorSocket, binding: seeded.binding,
                                completeActivitySnapshot: { state: 'idle', activeCount: 0 } }))
                                .toMatchObject({ status: 'registered' });
                        }
                    }
                    return async () => {};
                },
                operation: async (authority, tx) => await hasExactCurrentPublisherAuthorityInTx(
                    tx, authority, seeded.binding.accountId, seeded.binding.sessionId),
            });
            expect(result === true).toBe(change === 'heartbeat');
        } finally {
            await presence.forgetDisconnectedPublisher({ socket: successorSocket });
            await presence.forgetDisconnectedPublisher({ socket });
        }
    });

    it('keeps retained Home placement when an authorized Machine tries to register a publisher', async () => {
        const { binding, fence } = await seed();
        const { accountId, sessionId } = binding;
        const homeId = await getOrCreateServerIdentityId();
        const placement = { kind: 'home', homeId, accountId, sessionId } as const;
        await db.session.update({ where: { id: sessionId }, data: {
            runtimeMachineTarget: placement, encryptionMode: 'plain', publisherGeneration: 7n,
        } });
        const presence = createSessionPublisherPresence({ now: () => new Date(fence.getTime() + 1) });

        await expect(presence.registerPublisher({
            socket: {}, binding, completeActivitySnapshot: { state: 'idle', activeCount: 0 },
        })).resolves.toEqual({ status: 'rejected', reason: 'unauthorized' });
        await expect(db.session.findUniqueOrThrow({ where: { id: sessionId }, select: {
            active: true, publisherGeneration: true, runtimeMachineTarget: true,
        } })).resolves.toEqual({ active: false, publisherGeneration: 7n, runtimeMachineTarget: placement });
    });

    it('keeps the active Home publisher when another Open presents its current generation', async () => {
        const { binding, fence } = await seed();
        const { accountId, sessionId } = binding;
        const homeId = await getOrCreateServerIdentityId();
        const placement = { kind: 'home', homeId, accountId, sessionId } as const;
        await db.account.update({ where: { id: accountId }, data: { encryptionMode: 'plain' } });
        await db.session.update({ where: { id: sessionId }, data: {
            runtimeMachineTarget: placement, encryptionMode: 'plain', publisherGeneration: 7n,
        } });
        const presence = createSessionPublisherPresence({ now: () => new Date(fence.getTime() + 1) });
        const snapshot = { state: 'idle', activeCount: 0 } as const;
        await expect(presence.registerHomePublisher({ ...placement, expectedPublisherGeneration: 7n }, snapshot))
            .resolves.toMatchObject({ status: 'registered', publisherGeneration: 8n });

        const activePublisher = { ...placement, publisherGeneration: 8n };
        await expect(presence.registerHomePublisher({ ...placement, expectedPublisherGeneration: 8n }, snapshot))
            .resolves.toEqual({ status: 'rejected', reason: 'contention' });
        await expect(inTx(tx => hasExactCurrentPublisherAuthorityInTx(tx, activePublisher, accountId, sessionId,
            undefined, { admittedWork: true })))
            .resolves.toBe(true);
        await expect(presence.closeHomePublisher(activePublisher, randomUUID())).resolves.toMatchObject({ status: 'closed' });
        await expect(presence.registerHomePublisher({ ...placement, expectedPublisherGeneration: 8n }, snapshot))
            .resolves.toMatchObject({ status: 'registered', publisherGeneration: 9n });
        await expect(inTx(tx => hasExactCurrentPublisherAuthorityInTx(tx, activePublisher, accountId, sessionId,
            undefined, { admittedWork: true })))
            .resolves.toBe(false);
    });

    it('fences Home publication by the retained placement and the generation across Stop and reopen', async () => {
        const { binding, fence } = await seed();
        const { accountId, sessionId } = binding;
        const homeId = await getOrCreateServerIdentityId();
        const target = { kind: 'home', homeId, accountId, sessionId } as const;
        const first = { ...target, publisherGeneration: 7n };
        const activate = async (publisherGeneration: bigint, lastActiveAt: Date) => {
            await db.session.update({ where: { id: sessionId }, data: {
                runtimeMachineTarget: target, encryptionMode: 'plain', active: true,
                lastActiveAt, publisherGeneration, publisherGenerationLastActiveAt: lastActiveAt,
            } });
        };
        const fenceHomePublisher = (authority: typeof first) => inTx(tx =>
            fenceExactCurrentPublisherAuthorityInTx(tx, authority, accountId, sessionId, { admittedWork: true }));
        const carrier = () => inTx(tx => fenceExactCurrentPublisherAuthorityInTx(tx, {
            ...binding, publisherGeneration: first.publisherGeneration,
        }, accountId, sessionId, { admittedWork: true }));

        await activate(first.publisherGeneration, fence);
        await expect(fenceHomePublisher(first)).resolves.toBe(true);
        await expect(carrier()).resolves.toBe(false);
        await expect(inTx(tx => hasExactCurrentPublisherAuthorityInTx(tx, {
            ...binding, committedFence: fence,
        }, accountId, sessionId, undefined, { admittedWork: true }))).resolves.toBe(false);
        await expect(fenceHomePublisher({ ...first, homeId: randomUUID() })).resolves.toBe(false);

        await db.session.update({ where: { id: sessionId }, data: { active: false } });
        await expect(fenceHomePublisher(first)).resolves.toBe(false);
        const reopened = { ...first, publisherGeneration: 8n };
        await activate(reopened.publisherGeneration, new Date(fence.getTime() + 1_000));
        await expect(fenceHomePublisher(first)).resolves.toBe(false);
        await expect(fenceHomePublisher(reopened)).resolves.toBe(true);
    });

    it("expires a queued current-publisher operation without running it after the held neighbor settles", async () => {
        const seeded = await seed();
        const presence = createSessionPublisherPresence({ now: () => new Date(seeded.fence.getTime() + 1) });
        const socket = {};
        const registered = await presence.registerPublisher({
            socket,
            binding: seeded.binding,
            completeActivitySnapshot: { state: "idle", activeCount: 0 },
        });
        expect(registered.status).toBe("registered");

        let releaseFirst!: () => void;
        const first = presence.runAsCurrentPublisher({
            socket,
            operation: async () => await new Promise<void>((resolve) => { releaseFirst = resolve; }),
        });
        await new Promise((resolve) => setTimeout(resolve, 0));

        const secondOperation = vi.fn(async () => "started");
        const second = presence.runAsCurrentPublisherInTx({
            socket,
            deadlineAtMs: Date.now() + 25,
            operation: secondOperation,
        });
        await expect(second).rejects.toMatchObject({ name: "LockAdmissionDeadlineExceededError" });

        releaseFirst();
        await first;
        await new Promise((resolve) => setTimeout(resolve, 25));
        expect(secondOperation).not.toHaveBeenCalled();
    });

    it("makes registration the positive transition and fences a replaced publisher's writes and close", async () => {
        const seeded = await seed();
        const turnId = `turn-${randomUUID()}`;
        await expect(applySessionTurnMutation({
            actorUserId: seeded.binding.accountId,
            authentication,
            mutation: {
                v: 1,
                sessionId: seeded.binding.sessionId,
                mutationId: `begin-${randomUUID()}`,
                action: "begin",
                turnId,
                observedAt: seeded.fence.getTime() - 1_000,
            },
        })).resolves.toMatchObject({ ok: true, didApply: true });
        let now = new Date(seeded.fence.getTime() + 10);
        const presence = createSessionPublisherPresence({ now: () => now });
        const predecessor = {};
        const successor = {};

        const first = await presence.registerPublisher({
            socket: predecessor,
            binding: seeded.binding,
            completeActivitySnapshot: { state: "active", activeCount: 1 },
        });
        expect(first.status).toBe("registered");
        if (first.status !== "registered") throw new Error("expected registration");
        const registeredRow = await db.session.findUniqueOrThrow({
            where: { id: seeded.binding.sessionId },
            select: { active: true, lastActiveAt: true, updatedAt: true },
        });
        expect(registeredRow).toMatchObject({
            active: true,
            lastActiveAt: first.committedFence,
        });
        await expect(presence.checkCurrentPublisher({
            socket: predecessor,
        })).resolves.toBe(true);
        await expect(db.session.findUniqueOrThrow({
            where: { id: seeded.binding.sessionId },
            select: { updatedAt: true },
        })).resolves.toEqual({ updatedAt: registeredRow.updatedAt });

        now = new Date(first.committedFence.getTime() + 10);
        const replacement = await presence.registerPublisher({
            socket: successor,
            binding: seeded.binding,
            completeActivitySnapshot: { state: "idle", activeCount: 0 },
        });
        expect(replacement.status).toBe("registered");
        if (replacement.status !== "registered") throw new Error("expected replacement");
        await expect(presence.checkCurrentPublisher({
            socket: predecessor,
        })).resolves.toBe(false);
        await expect(presence.checkCurrentPublisher({
            socket: successor,
        })).resolves.toBe(true);

        await expect(presence.publishSnapshot({
            socket: predecessor,
            binding: seeded.binding,
            completeSnapshot: { state: "active", activeCount: 2 },
        })).resolves.toEqual({ status: "rejected", reason: "superseded" });
        await expect(presence.publishSnapshot({
            socket: predecessor, binding: seeded.binding,
            completeSnapshot: { state: "idle", activeCount: 0 },
        })).resolves.toEqual({ status: "rejected", reason: "superseded" });
        await expect(presence.touchPublisher({ socket: predecessor })).resolves.toEqual({ status: "superseded" });
        await expect(presence.closePublisher({ socket: predecessor })).resolves.toEqual({ status: "superseded" });
        await expect(db.session.findUniqueOrThrow({
            where: { id: seeded.binding.sessionId },
            select: { latestTurnStatus: true, thinking: true },
        })).resolves.toEqual({ latestTurnStatus: "in_progress", thinking: true });

        await expect(db.session.findUniqueOrThrow({
            where: { id: seeded.binding.sessionId },
            select: {
                active: true,
                lastActiveAt: true,
                runtimeActivityState: true,
                runtimeActivityActiveCount: true,
            },
        })).resolves.toEqual({
            active: true,
            lastActiveAt: replacement.committedFence,
            runtimeActivityState: "idle",
            runtimeActivityActiveCount: 0,
        });

        await db.session.update({
            where: { id: seeded.binding.sessionId },
            data: {
                pendingPermissionRequestCount: 2,
                pendingUserActionRequestCount: 1,
                pendingRequestObservedAt: now,
            },
        });
        const closed = await presence.closePublisher({ socket: successor });
        expect(closed.status).toBe("closed");
        if (closed.status !== "closed") throw new Error("expected close");
        expect(closed.turnProjection).toMatchObject({
            latestTurnId: turnId,
            latestTurnStatus: "cancelled",
        });
        // Its waiting permission and question end with the publisher, so they leave the badge.
        // Only fanout is replaced; the real publisher close transaction feeds the real publisher.
        const updates = vi.spyOn(eventRouter, "emitUpdate").mockImplementation(() => {});
        try {
            await publishSessionPublisherClose({
                sessionId: seeded.binding.sessionId,
                publisherAccountId: seeded.binding.accountId,
                closed,
            });
            const terminalUpdates = updates.mock.calls.filter(([update]) =>
                update.payload.body.t === "update-session" && update.payload.body.latestTurnStatus === "cancelled",
            );
            expect(terminalUpdates).toHaveLength(seeded.participantIds.length);
            for (const [update] of terminalUpdates) {
                const body = UpdateBodySchema.parse(update.payload.body);
                expect(body).not.toHaveProperty("pendingPermissionRequestCount");
                expect(body).not.toHaveProperty("pendingUserActionRequestCount");
                expect(body).not.toHaveProperty("pendingRequestObservedAt");
            }
        } finally {
            updates.mockRestore();
        }
        await expect(db.sessionTurn.findUniqueOrThrow({
            where: {
                sessionId_turnId: {
                    sessionId: seeded.binding.sessionId,
                    turnId,
                },
            },
            select: { status: true },
        })).resolves.toEqual({ status: "cancelled" });
        await expect(presence.closePublisher({ socket: successor })).resolves.toEqual({
            status: "closed_replay",
            activeAt: closed.activeAt,
        });
    });

    it("reclaims a proven undispatched initial prompt once after a planned publisher replacement", async () => {
        const seeded = await seed();
        const presence = createSessionPublisherPresence({ now: () => new Date(seeded.fence.getTime() + 10) });
        const socket = {};
        const first = await presence.registerPublisher({ socket, binding: seeded.binding,
            completeActivitySnapshot: { state: "idle", activeCount: 0 } });
        if (first.status !== "registered") throw new Error("expected registration");
        const request = { actorUserId: seeded.binding.accountId, sessionId: seeded.binding.sessionId,
            localId: `initial-prompt-${randomUUID()}` };
        expect(await enqueuePendingMessage({ ...request, authentication, ciphertext: "initial-assistant-marker",
            requestedAction: { v: 1, kind: "enqueue" } })).toMatchObject({ ok: true });
        const authority = { ...seeded.binding, committedFence: first.committedFence };
        expect(await materializeNextPendingMessage({ actorUserId: request.actorUserId, sessionId: request.sessionId,
            publisherAuthority: authority, deliveryState: "provider", deliveryTiming: "after_foreground_ready",
            foregroundState: "ready" })).toMatchObject({ ok: true, didMaterialize: true });
        expect(await blockPendingDelivery({ ...request, reason: "host_retired_before_dispatch" }))
            .toMatchObject({ ok: true, didUpdate: true });
        await presence.closePublisher({ socket });

        const replacementSocket = {};
        const replacement = await presence.registerPublisher({ socket: replacementSocket, binding: seeded.binding,
            completeActivitySnapshot: { state: "idle", activeCount: 0 } });
        if (replacement.status !== "registered") throw new Error("expected successor registration");
        expect(await db.sessionPendingMessage.findUnique({ where: { sessionId_localId: {
            sessionId: request.sessionId, localId: request.localId } },
            select: { deliveryState: true, deliveryBlockedReason: true, providerAction: true } }))
            .toEqual({ deliveryState: null, deliveryBlockedReason: null, providerAction: null });
        const successor = { ...seeded.binding, committedFence: replacement.committedFence };
        const delivery = await materializeNextPendingMessage({ actorUserId: request.actorUserId, sessionId: request.sessionId,
            publisherAuthority: successor, deliveryState: "provider", deliveryTiming: "after_foreground_ready", foregroundState: "ready" });
        expect(delivery).toMatchObject({ ok: true, didMaterialize: true, message: { localId: request.localId,
            content: { t: "encrypted", c: "initial-assistant-marker" }, providerAction: "send" } });
        expect(await resolveAcceptedPendingDelivery({ ...request, publisherAuthority: successor }))
            .toMatchObject({ ok: true, pendingCount: 0, pendingBlockedCount: 0 });
        expect(await materializeNextPendingMessage({ actorUserId: request.actorUserId, sessionId: request.sessionId,
            publisherAuthority: successor, deliveryState: "provider", deliveryTiming: "after_foreground_ready",
            foregroundState: "ready" })).toMatchObject({ ok: true, didMaterialize: false });
        expect(await db.sessionMessage.count({ where: { sessionId: request.sessionId, localId: request.localId } })).toBe(1);
    });

    it("keeps handing a proven undispatched prompt back through repeated planned replacements and delivers it once", async () => {
        const seeded = await seed();
        let tick = 10;
        const presence = createSessionPublisherPresence({ now: () => new Date(seeded.fence.getTime() + tick++) });
        const localId = `initial-prompt-${randomUUID()}`;
        const identity = { actorUserId: seeded.binding.accountId, sessionId: seeded.binding.sessionId, localId };
        expect(await enqueuePendingMessage({ ...identity, authentication, ciphertext: "repeated-marker",
            requestedAction: { v: 1, kind: "enqueue" } })).toMatchObject({ ok: true });
        const claim = async (committedFence: Date) => await materializeNextPendingMessage({
            actorUserId: identity.actorUserId, sessionId: identity.sessionId,
            publisherAuthority: { ...seeded.binding, committedFence }, deliveryState: "provider",
            deliveryTiming: "after_foreground_ready", foregroundState: "ready" });
        // Each retiring runner claims the prompt, is replaced before native dispatch and hands it back.
        for (let replacement = 0; replacement < 2; replacement++) {
            const socket = {};
            const registered = await presence.registerPublisher({ socket, binding: seeded.binding,
                completeActivitySnapshot: { state: "idle", activeCount: 0 } });
            if (registered.status !== "registered") throw new Error("expected registration");
            expect(await claim(registered.committedFence)).toMatchObject({ ok: true, didMaterialize: true,
                message: { localId } });
            expect(await blockPendingDelivery({ ...identity, reason: "host_retired_before_dispatch" }))
                .toMatchObject({ ok: true, didUpdate: true });
            await presence.closePublisher({ socket });
        }
        const finalSocket = {};
        const final = await presence.registerPublisher({ socket: finalSocket, binding: seeded.binding,
            completeActivitySnapshot: { state: "idle", activeCount: 0 } });
        if (final.status !== "registered") throw new Error("expected final registration");
        expect(await claim(final.committedFence)).toMatchObject({ ok: true, didMaterialize: true, message: { localId } });
        expect(await resolveAcceptedPendingDelivery({ ...identity,
            publisherAuthority: { ...seeded.binding, committedFence: final.committedFence } }))
            .toMatchObject({ ok: true, pendingCount: 0, pendingBlockedCount: 0 });
        expect(await db.sessionMessage.count({ where: { sessionId: identity.sessionId, localId } })).toBe(1);
    });

    it("contracts inherited provider delivery before successor publisher authority becomes usable", async () => {
        const seeded = await seed();
        await db.sessionPendingMessage.createMany({
            data: [{
                sessionId: seeded.binding.sessionId,
                authorAccountId: seeded.binding.accountId,
                localId: `inherited-action-${randomUUID()}`,
                content: { t: "encrypted", c: "ciphertext" },
                requestedAction: { v: 1, kind: "enqueue" },
                providerAction: "send",
                status: "queued",
                deliveryState: "delivering",
                position: 1,
            }, {
                sessionId: seeded.binding.sessionId,
                authorAccountId: seeded.binding.accountId,
                localId: `inherited-actionless-${randomUUID()}`,
                content: { t: "encrypted", c: "ciphertext-actionless" },
                requestedAction: { v: 1, kind: "enqueue" },
                providerAction: null,
                status: "queued",
                deliveryState: "delivering",
                position: 2,
            }, {
                sessionId: seeded.binding.sessionId,
                authorAccountId: seeded.binding.accountId,
                localId: `historical-disposal-${randomUUID()}`,
                content: { t: "encrypted", c: "historical-ciphertext" },
                requestedAction: { v: 1, kind: "enqueue" },
                providerAction: "send",
                status: "queued",
                deliveryState: "blocked",
                deliveryBlockedReason: "runtime_disposed_before_delivery",
                position: 3,
            }],
        });
        await db.session.update({
            where: { id: seeded.binding.sessionId },
            data: { pendingCount: 3 },
        });
        const presence = createSessionPublisherPresence({
            now: () => new Date(seeded.fence.getTime() + 10),
        });

        const registered = await presence.registerPublisher({
            socket: {},
            binding: seeded.binding,
            completeActivitySnapshot: { state: "idle", activeCount: 0 },
        });

        expect(registered.status).toBe("registered");
        await expect(db.sessionPendingMessage.findMany({
            where: { sessionId: seeded.binding.sessionId },
            orderBy: { position: "asc" },
            select: { deliveryState: true, deliveryBlockedReason: true, providerAction: true },
        })).resolves.toEqual([
            { deliveryState: "blocked", deliveryBlockedReason: "delivery_outcome_uncertain", providerAction: "send" },
            { deliveryState: "blocked", deliveryBlockedReason: "delivery_outcome_uncertain", providerAction: null },
            { deliveryState: "blocked", deliveryBlockedReason: "runtime_disposed_before_delivery", providerAction: "send" },
        ]);
        await expect(db.session.findUniqueOrThrow({
            where: { id: seeded.binding.sessionId },
            select: { pendingBlockedCount: true, pendingVersion: true, active: true },
        })).resolves.toEqual({ pendingBlockedCount: 3, pendingVersion: 1, active: true });
        const uncertain = await db.sessionPendingMessage.findFirstOrThrow({ where: { sessionId: seeded.binding.sessionId },
            orderBy: { position: "asc" }, select: { localId: true } });
        expect(await blockPendingDelivery({ actorUserId: seeded.binding.accountId, sessionId: seeded.binding.sessionId,
            localId: uncertain.localId, reason: "host_retired_before_dispatch" }))
            .toEqual({ ok: false, error: "delivery-settlement-conflict" });
    });

    it("does not let a queued touch reactivate a cleanly closed publisher fence", async () => {
        const seeded = await seed();
        const presence = createSessionPublisherPresence({ now: () => new Date(seeded.fence.getTime() + 10) });
        const socket = {};
        const registered = await presence.registerPublisher({
            socket,
            binding: seeded.binding,
            completeActivitySnapshot: { state: "idle", activeCount: 0 },
        });
        if (registered.status !== "registered") throw new Error("expected registration");

        const closed = await presence.closePublisher({ socket });
        expect(closed.status).toBe("closed");
        await expect(presence.publishSnapshot({
            socket,
            binding: seeded.binding,
            completeSnapshot: { state: "active", activeCount: 1 },
        })).resolves.toEqual({ status: "rejected", reason: "superseded" });
        await expect(presence.publishSnapshot({ socket, binding: seeded.binding,
            completeSnapshot: { state: "idle", activeCount: 0 },
        })).resolves.toEqual({ status: "rejected", reason: "superseded" });
        await expect(presence.touchPublisher({ socket })).resolves.toEqual({ status: "superseded" });
        await expect(db.session.findUniqueOrThrow({
            where: { id: seeded.binding.sessionId },
            select: { active: true, lastActiveAt: true },
        })).resolves.toEqual({ active: false, lastActiveAt: registered.committedFence });

        await db.session.update({
            where: { id: seeded.binding.sessionId },
            data: { active: true, archivedAt: new Date() },
        });
        await expect(presence.publishSnapshot({
            socket,
            binding: seeded.binding,
            completeSnapshot: { state: "active", activeCount: 1 },
        })).resolves.toEqual({ status: "rejected", reason: "archived" });
        await expect(presence.publishSnapshot({ socket, binding: seeded.binding,
            completeSnapshot: { state: "idle", activeCount: 0 },
        })).resolves.toEqual({ status: "rejected", reason: "archived" });

        await db.session.update({ where: { id: seeded.binding.sessionId }, data: { archivedAt: null } });
        const replacementMachineId = `replacement-${randomUUID()}`;
        await db.machine.create({
            data: { id: replacementMachineId, accountId: seeded.binding.accountId, metadata: "{}" },
        });
        await db.machine.update({
            where: { id: seeded.binding.machineId },
            data: { replacedByMachineId: replacementMachineId },
        });
        await expect(presence.publishSnapshot({
            socket,
            binding: seeded.binding,
            completeSnapshot: { state: "active", activeCount: 1 },
        })).resolves.toEqual({ status: "rejected", reason: "superseded" });
        await expect(presence.publishSnapshot({ socket, binding: seeded.binding,
            completeSnapshot: { state: "idle", activeCount: 0 },
        })).resolves.toEqual({ status: "rejected", reason: "superseded" });
    });

    it("projects unknown on an exact current disconnect without clearing reachability or a successor baseline", async () => {
        const seeded = await seed();
        let now = new Date(seeded.fence.getTime() + 10);
        const presence = createSessionPublisherPresence({ now: () => now });
        const predecessor = {};
        const first = await presence.registerPublisher({
            socket: predecessor,
            binding: seeded.binding,
            completeActivitySnapshot: { state: "active", activeCount: 1 },
        });
        if (first.status !== "registered") throw new Error("expected registration");

        const disconnected = await presence.forgetDisconnectedPublisher({ socket: predecessor });
        expect(disconnected.status).toBe("applied");
        const disconnectChanges = await db.accountChange.findMany({
            where: { kind: "session", entityId: seeded.binding.sessionId },
            select: { kind: true, cursor: true, hint: true },
        });
        expect(disconnectChanges.map(change => readSessionUsageAccountingChangedV1(change, change.cursor - 1)))
            .toEqual([false, false]);
        await expect(db.session.findUniqueOrThrow({
            where: { id: seeded.binding.sessionId },
            select: { active: true, lastActiveAt: true, runtimeActivityState: true, runtimeActivityRevision: true },
        })).resolves.toEqual({
            active: true,
            lastActiveAt: first.committedFence,
            runtimeActivityState: "unknown",
            runtimeActivityRevision: 2n,
        });

        now = new Date(first.committedFence.getTime() + 10);
        const successorSocket = {};
        const successor = await presence.registerPublisher({
            socket: successorSocket,
            binding: seeded.binding,
            completeActivitySnapshot: { state: "idle", activeCount: 0 },
        });
        if (successor.status !== "registered") throw new Error("expected successor registration");
        await expect(presence.forgetDisconnectedPublisher({ socket: predecessor })).resolves.toEqual({ status: "unregistered" });
        await expect(db.session.findUniqueOrThrow({
            where: { id: seeded.binding.sessionId },
            select: { active: true, lastActiveAt: true, runtimeActivityState: true },
        })).resolves.toEqual({
            active: true,
            lastActiveAt: successor.committedFence,
            runtimeActivityState: "idle",
        });
    });

    it.each([
        ['stopped', 'cancelled', 'everything', 'after'],
        ['failed', 'failed', 'everything', 'before'],
        ['stopped', 'cancelled', 'important', 'after'],
        ['failed', 'failed', 'important', 'after'],
    ] as const)("publishes %s (%s) once at %s when the provider exits with a wake %s turn completion", async (outcome, event, preset, ordering) => {
        vi.stubEnv('HAPPIER_FEATURE_SESSIONS_FOLLOWING__ENABLED', 'true');
        const { binding } = await seed();
        const { accountId, sessionId } = binding;
        const now = Date.now();
        const presence = createSessionPublisherPresence({ now: () => new Date(now + 10) });
        const socket = {};
        const pendingUntil = now + 120_000;
        expect(await presence.registerPublisher({ socket, binding,
            completeActivitySnapshot: { state: 'idle', activeCount: 0, scheduledWake: { pendingUntil } },
        })).toMatchObject({ status: 'registered' });
        const turn = { v: 1 as const, sessionId, turnId: 'wake-turn' };
        await db.session.update({ where: { id: sessionId }, data: { seq: 5 } });
        await db.accountSessionReadState.create({ data: { accountId, sessionId, lastViewedSessionSeq: 1 } });
        expect(await applySessionTurnMutation({ actorUserId: accountId, authentication,
            mutation: { ...turn, action: 'begin', observedAt: now, mutationId: randomUUID() },
        })).toMatchObject({ ok: true, didApply: true });
        await setAccountSessionFollow({ accountId, sessionId, authentication,
            preferences: { policy: { preset }, ...(preset === 'everything'
                ? { once: { kind: 'turn_finished', sourceTurnId: turn.turnId } } : {}) },
        });
        const readOnce = async () => parsePersistedPersonalFollowOnceV1(
            (await db.accountSessionFollow.findUniqueOrThrow({ where: { accountId_sessionId: { accountId, sessionId } } })).notifyOnce);
        const terminalBroadcast = vi.spyOn(eventRouter, 'emitSessionBroadcast');
        const personalEvent = vi.spyOn(eventRouter, 'emitEphemeral');
        try {
            const finish = async () => expect(await applySessionTurnMutation({ actorUserId: accountId, authentication,
                mutation: { ...turn, action: 'complete', observedAt: now + 1, mutationId: randomUUID() },
            })).toMatchObject({ ok: true, didApply: true });
            if (ordering === 'after') await finish();
            if (preset === 'everything') expect(await readOnce()).toMatchObject({ state: 'armed' });

            const idle = { state: 'idle' as const, activeCount: 0 };
            const snapshot = { ...idle, scheduledWake: { pendingUntil, outcome } };
            expect(await presence.publishSnapshot({ socket, binding, completeSnapshot: snapshot }))
                .toMatchObject({ status: 'applied' });
            if (ordering === 'before') {
                expect(await readOnce()).toMatchObject({ state: 'armed' });
                await finish();
            }
            if (preset === 'everything') {
                expect(await readOnce()).toMatchObject({ state: 'fulfilled', occurrence: { event, turnId: turn.turnId, wakeExit: true } });
            }
            const viewer = await loadSessionViewerProjection({ sessionId, accountId, authentication });
            expect(viewer?.attention.reasons).toContain('failed');
            await expect(presence.publishSnapshot({ socket, binding, completeSnapshot: snapshot }))
                .resolves.toMatchObject({ status: 'unchanged' });
            await expect(presence.publishSnapshot({ socket, binding, completeSnapshot: idle }))
                .resolves.toMatchObject({ status: 'unchanged', projection: { runtimeActivityScheduledWake: snapshot.scheduledWake } });
            await expect(presence.closePublisher({ socket })).resolves.toMatchObject({ status: 'closed' });
            expect(personalEvent.mock.calls.filter(([publication]) => publication.userId === accountId
                && publication.payload.type === 'session-personal-event' && publication.payload.sessionId === sessionId
                && publication.payload.event === event)).toHaveLength(1);
            const finished = () => terminalBroadcast.mock.calls.filter(([publication]) =>
                publication.sessionId === sessionId && publication.payload.body.t === 'session-finished');
            expect(finished()).toHaveLength(0);

            const successor = {};
            expect(await presence.registerPublisher({ socket: successor, binding, completeActivitySnapshot: idle }))
                .toMatchObject({ status: 'registered' });
            const nextTurn = { ...turn, turnId: 'next-turn' };
            expect(await applySessionTurnMutation({ actorUserId: accountId, authentication,
                mutation: { ...nextTurn, action: 'begin', observedAt: now + 2, mutationId: randomUUID() },
            })).toMatchObject({ ok: true, didApply: true });
            expect(await applySessionTurnMutation({ actorUserId: accountId, authentication,
                mutation: { ...nextTurn, action: 'complete', observedAt: now + 3, mutationId: randomUUID() },
            })).toMatchObject({ ok: true, didApply: true });
            expect(finished()).toHaveLength(1);
            expect(finished()[0]?.[0].payload.body).toMatchObject({ turnId: nextTurn.turnId });
        } finally {
            personalEvent.mockRestore();
            terminalBroadcast.mockRestore();
        }
    });

    it.each(['pending', 'elapsed', 'presence-expired'] as const)("publishes Stopped once on explicit publisher exit with an unconsumed %s wake", async (wake) => {
        vi.stubEnv('HAPPIER_FEATURE_SESSIONS_FOLLOWING__ENABLED', 'true');
        const { binding } = await seed();
        const { accountId, sessionId } = binding;
        const now = Date.now();
        let clock = new Date(now);
        const presence = createSessionPublisherPresence({ now: () => clock });
        const socket = {};
        const pendingUntil = now + 120_000;
        expect(await presence.registerPublisher({ socket, binding,
            completeActivitySnapshot: { state: 'idle', activeCount: 0, scheduledWake: { pendingUntil } },
        })).toMatchObject({ status: 'registered' });
        const turn = { v: 1 as const, sessionId, turnId: 'wake-turn' };
        expect(await applySessionTurnMutation({ actorUserId: accountId, authentication,
            mutation: { ...turn, action: 'begin', observedAt: now, mutationId: randomUUID() },
        })).toMatchObject({ ok: true, didApply: true });
        await setAccountSessionFollow({ accountId, sessionId, authentication,
            preferences: { policy: { preset: 'everything' }, once: { kind: 'turn_finished', sourceTurnId: turn.turnId } },
        });
        const readOnce = async () => parsePersistedPersonalFollowOnceV1(
            (await db.accountSessionFollow.findUniqueOrThrow({ where: { accountId_sessionId: { accountId, sessionId } } })).notifyOnce);
        const terminalBroadcast = vi.spyOn(eventRouter, 'emitSessionBroadcast');
        const personalEvent = vi.spyOn(eventRouter, 'emitEphemeral');
        try {
            expect(await applySessionTurnMutation({ actorUserId: accountId, authentication,
                mutation: { ...turn, action: 'complete', observedAt: now + 1, mutationId: randomUUID() },
            })).toMatchObject({ ok: true, didApply: true });
            expect(await readOnce()).toMatchObject({ state: 'armed' });
            if (wake === 'elapsed') clock = new Date(pendingUntil + 1);
            if (wake === 'presence-expired') {
                const { lastActiveAt: observedFence } = await db.session.findUniqueOrThrow({
                    where: { id: sessionId }, select: { lastActiveAt: true },
                });
                expect(await expireSessionPublisherCandidates({ candidates: [{ sessionId, observedFence }] }))
                    .toMatchObject([{ status: 'expired' }]);
                expect(await readOnce()).toMatchObject({ state: 'armed' });
            }
            await expect(presence.closePublisher({ socket })).resolves.toMatchObject({ status: 'closed' });
            expect(await readOnce()).toMatchObject({ state: 'fulfilled', occurrence: { event: 'cancelled', turnId: turn.turnId } });
            await expect(presence.closePublisher({ socket })).resolves.toMatchObject({ status: 'closed_replay' });
            expect(personalEvent.mock.calls.filter(([publication]) => publication.userId === accountId
                && publication.payload.type === 'session-personal-event' && publication.payload.sessionId === sessionId
                && publication.payload.event === 'cancelled')).toHaveLength(1);
            expect(terminalBroadcast.mock.calls.filter(([publication]) =>
                publication.sessionId === sessionId && publication.payload.body.t === 'session-finished')).toHaveLength(0);
        } finally {
            personalEvent.mockRestore();
            terminalBroadcast.mockRestore();
        }
    });

    it('settles an expired publisher wake exactly once on confirmed managed Stop', async () => {
        vi.stubEnv('HAPPIER_FEATURE_SESSIONS_FOLLOWING__ENABLED', 'true');
        const { binding } = await seed();
        const { accountId, machineId, sessionId } = binding;
        const { binding: unrelated } = await seed();
        const homeId = await getOrCreateServerIdentityId();
        const controller = { machineId: randomUUID(), installationId: randomUUID() };
        const destinationId = randomUUID();
        await db.machine.createMany({ data: [
            { id: controller.machineId, accountId, installationId: controller.installationId, metadata: '{}', active: true,
                pluginMaterializationRevision: 1n },
            { id: destinationId, accountId, installationId: randomUUID(), metadata: '{}' },
        ] });
        await db.machine.update({ where: { id: machineId }, data: { installationId: randomUUID(), active: true } });
        await db.machine.update({ where: { id: unrelated.machineId }, data: { installationId: randomUUID() } });
        const movedSession = await db.session.create({ data: { accountId, tag: randomUUID(), metadata: '{}' } });
        const moved = { ...binding, sessionId: movedSession.id };
        await db.accessKey.createMany({ data: [
            { ...moved, data: 'encrypted' },
            { ...moved, machineId: destinationId, data: 'encrypted' },
        ] });

        const now = Date.now();
        const scheduledWake = { pendingUntil: now + 120_000 };
        const presence = createSessionPublisherPresence({ now: () => new Date(now) });
        const register = async (target: typeof binding) => {
            const result = await presence.registerPublisher({ socket: {}, binding: target,
                completeActivitySnapshot: { state: 'idle', activeCount: 0, scheduledWake },
            });
            if (result.status !== 'registered') throw new Error(`Publisher registration failed: ${result.status}`);
            return { sessionId: target.sessionId, observedFence: result.committedFence };
        };
        const expired = await register(binding);
        const turn = { v: 1 as const, sessionId, turnId: 'managed-wake-turn' };
        await expect(applySessionTurnMutation({ actorUserId: accountId, authentication,
            mutation: { ...turn, action: 'begin', observedAt: now, mutationId: randomUUID() },
        })).resolves.toMatchObject({ ok: true, didApply: true });
        await setAccountSessionFollow({ accountId, sessionId, authentication,
            preferences: { policy: { preset: 'everything' }, once: { kind: 'turn_finished', sourceTurnId: turn.turnId } },
        });
        await expect(applySessionTurnMutation({ actorUserId: accountId, authentication,
            mutation: { ...turn, action: 'complete', observedAt: now + 1, mutationId: randomUUID() },
        })).resolves.toMatchObject({ ok: true, didApply: true });

        await expect(expireSessionPublisherCandidates({ candidates: [await register(moved)] }))
            .resolves.toMatchObject([{ status: 'expired' }]);
        const movedPublisher = await register({ ...moved, machineId: destinationId });
        const unrelatedPublisher = await register(unrelated);
        await expect(expireSessionPublisherCandidates({ candidates: [expired, movedPublisher, unrelatedPublisher] }))
            .resolves.toMatchObject([{ status: 'expired' }, { status: 'expired' }, { status: 'expired' }]);
        const read = (id: string) => db.session.findUniqueOrThrow({ where: { id }, select: {
            active: true, runtimeMachineTarget: true, publisherGeneration: true, publisherGenerationLastActiveAt: true,
            runtimeActivityScheduledWake: true, runtimeActivityRevision: true,
        } });
        const readOnce = async () => parsePersistedPersonalFollowOnceV1(
            (await db.accountSessionFollow.findUniqueOrThrow({ where: { accountId_sessionId: { accountId, sessionId } } })).notifyOnce);
        const waiting = await read(sessionId);
        expect(waiting.active).toBe(false);
        expect(waiting.runtimeActivityScheduledWake).toEqual(scheduledWake);
        expect(await readOnce()).toMatchObject({ state: 'armed' });
        const movedBefore = await read(moved.sessionId);
        expect(movedBefore).toMatchObject({ runtimeMachineTarget: { machineId: destinationId } });
        const unrelatedBefore = await read(unrelated.sessionId);

        const manifest = PluginManifestV2Schema.parse(LIMA_PLUGIN.manifest);
        const declaration = createReleaseLessDeclarationV1(manifest);
        await db.accountPluginIntent.create({ data: { accountId, pluginId: manifest.id,
            enabled: true, writableCollections: [], releaseLessDeclaration: declaration } });
        await db.pluginMachineMaterialization.create({ data: { accountId, serverIdentityId: homeId,
            machineId: controller.machineId, materializationId: controller.installationId, pluginId: manifest.id, version: manifest.version,
            sourceClass: 'bundledFirstParty', portableRelease: false, archiveDigestSha256: declaration.manifestDigestSha256,
            uiArtifacts: [], enabled: true, trustState: 'trusted', observedAt: new Date() } });
        const provider = { pluginId: manifest.id, localId: 'lima' };
        const { id: managedId } = await db.managedMachine.create({ data: {
            homeId, custodianAccountId: accountId, controllerMachineId: controller.machineId,
            controllerInstallationId: controller.installationId, enrolledMachineId: machineId,
            admittedActionRequestId: randomUUID(), admittedInput: {}, allocation: 'bound', creationState: 'active',
            launch: { provider, schemaVersion: 1, name: 'Sandbox', choices: {} },
            resource: { contributionRef: provider, schemaVersion: 1, value: { id: randomUUID() } },
            retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: false,
            desired: 'start', desiredWhen: 'now', intentRevision: 0,
            observation: { availability: 'present', power: 'running', observedAt: now },
        } });
        const requestId = randomUUID();
        const admitted = await admitManagedControl({ actorAccountId: accountId, custodianAccountId: accountId,
            input: { action: MANAGED_POWER_SET_ACTION_ID_V1, requestId,
                input: { homeId, managedId, expectedRevision: 0, when: 'now', intent: 'stop' } },
        });
        const currentness = { homeId, managedId, controller, requestId, expectedIntentRevision: admitted.machine.intentRevision };
        await expect(submitManagedIntent(currentness)).resolves.toMatchObject({ submitted: true });
        const report = { ...currentness, result: { kind: 'confirmed' },
            observation: { availability: 'present', power: 'stopped', storage: 'retained', observedAt: now + 2 } } as const;
        const personalEvent = vi.spyOn(eventRouter, 'emitEphemeral');
        try {
            await expect(reportManagedIntent(report)).resolves.toMatchObject({ machine: { observation: report.observation } });
            const settled = await read(sessionId);
            expect(settled).toMatchObject({ active: false, runtimeActivityScheduledWake: { ...scheduledWake, outcome: 'stopped' },
                runtimeActivityRevision: waiting.runtimeActivityRevision + 1n });
            expect(await readOnce()).toMatchObject({ state: 'fulfilled', occurrence: { event: 'cancelled', turnId: turn.turnId, wakeExit: true } });
            await expect(reportManagedIntent(report)).resolves.toMatchObject({ machine: { observation: report.observation } });
            expect(await read(sessionId)).toEqual(settled);
            expect(personalEvent.mock.calls.filter(([publication]) => publication.userId === accountId
                && publication.payload.type === 'session-personal-event' && publication.payload.sessionId === sessionId
                && publication.payload.event === 'cancelled')).toHaveLength(1);
            expect(await read(moved.sessionId)).toEqual(movedBefore);
            expect(await read(unrelated.sessionId)).toEqual(unrelatedBefore);
        } finally {
            personalEvent.mockRestore();
        }
    });

    it("publishes participant changes for reachability-only register and close transactions", async () => {
        const seeded = await seed();
        await db.session.update({
            where: { id: seeded.binding.sessionId },
            data: { seq: 2 },
        });
        const presence = createSessionPublisherPresence({ now: () => new Date(seeded.fence.getTime() + 10) });
        const socket = {};

        const registered = await presence.registerPublisher({
            socket,
            binding: seeded.binding,
            completeActivitySnapshot: { state: "idle", activeCount: 0 },
        });
        if (registered.status !== "registered") throw new Error("expected registration");
        expect(registered.recipientCursors.map(({ accountId }) => accountId).sort()).toEqual(seeded.participantIds);

        const closed = await presence.closePublisher({ socket });
        if (closed.status !== "closed") throw new Error("expected close");
        expect(closed.recipientCursors.map(({ accountId }) => accountId).sort()).toEqual(seeded.participantIds);

        const successorSocket = {};
        const successor = await presence.registerPublisher({
            socket: successorSocket,
            binding: seeded.binding,
            completeActivitySnapshot: { state: "active", activeCount: 1 },
        });
        if (successor.status !== "registered") throw new Error("expected successor registration");

        await expect(presence.closePublisher({ socket })).resolves.toEqual({
            status: "closed_replay",
            activeAt: closed.activeAt,
        });
        await expect(db.session.findUniqueOrThrow({
            where: { id: seeded.binding.sessionId },
            select: {
                active: true,
                lastActiveAt: true,
                runtimeActivityState: true,
                runtimeActivityActiveCount: true,
            },
        })).resolves.toEqual({
            active: true,
            lastActiveAt: successor.committedFence,
            runtimeActivityState: "active",
            runtimeActivityActiveCount: 1,
        });
    });

    it("batches timeout eligibility, liveness writes and audiences while retaining per-Session publications", async () => {
        const measure = async (count: number) => {
            const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
            const observedFence = new Date('2026-07-15T10:00:00.000Z');
            const updatedAt = new Date('2026-07-14T10:00:00.000Z');
            const sessions = await db.session.createManyAndReturn({ data: Array.from({ length: count }, () => ({
                accountId: owner.id, tag: randomUUID(), active: true, lastActiveAt: observedFence, updatedAt,
                encryptionMode: 'plain', metadata: '{}',
            })), select: { id: true } });
            const candidates = sessions.map(session => ({ sessionId: session.id, observedFence }));
            const staleCandidate = { sessionId: sessions[0].id, observedFence: new Date(0) };
            const { result, summary } = await captureSqlTelemetry(() =>
                expireSessionPublisherCandidates({ candidates: [staleCandidate, ...candidates, candidates[0]] }));
            expect(result).toEqual([
                { status: 'stale', sessionId: sessions[0].id },
                ...sessions.map(session => expect.objectContaining({ status: 'expired', sessionId: session.id,
                    recipientCursors: [{ accountId: owner.id, cursor: expect.any(Number) }] })),
                { status: 'stale', sessionId: sessions[0].id },
            ]);
            expect(await db.session.count({ where: { accountId: owner.id, active: false, updatedAt, lastActiveAt: observedFence } })).toBe(count);
            return summary!;
        };
        const single = await measure(1);
        const batch = await measure(10);
        console.info('publisher expiry SQL', [single, batch]);
        expect(single.sqlCount).toBeGreaterThan(0);
        // The real projection publisher still emits each Session's change in
        // order. Candidate reads, writes and audience reads add no per-row SQL.
        expect(batch.ormCount - single.ormCount).toBeLessThanOrEqual(5 * (10 - 1));
        expect(batch.sqlCount).toBeLessThanOrEqual(60);
    });

    it('checks lifecycle demand exactly once per real stalled transition and never for ordinary expiry', async () => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const observedFence = new Date('2026-07-15T10:00:00.000Z');
        const expire = async (stalled: boolean) => {
            const session = await db.session.create({ data: {
                accountId: owner.id, tag: randomUUID(), active: true, lastActiveAt: observedFence,
                encryptionMode: 'plain', metadata: '{}',
                ...(stalled ? { latestTurnId: randomUUID(), latestTurnStatus: 'in_progress' } : {}),
            } });
            const { result, summary } = await captureSqlTelemetry(() =>
                expireSessionPublisherCandidates({ candidates: [{ sessionId: session.id, observedFence }] }));
            expect(result).toMatchObject([{ status: 'expired', sessionId: session.id }]);
            return summary?.sqlFingerprints?.filter(statement => statement.verb === 'SELECT' && statement.table === 'AutomationTrigger')
                .reduce((count, operation) => count + operation.count, 0);
        };
        expect(await expire(false)).toBe(0);
        expect(await expire(true)).toBe(1);
        expect(await db.automationRun.count({ where: { automation: { accountId: owner.id } } })).toBe(0);
    });

    it("expires an exact fence with full cursors while leaving Activity byte-identical", async () => {
        const seeded = await seed();
        await db.session.update({
            where: { id: seeded.binding.sessionId },
            data: { seq: 2 },
        });
        const presence = createSessionPublisherPresence({ now: () => new Date(seeded.fence.getTime() + 10) });
        const registered = await presence.registerPublisher({
            socket: {},
            binding: seeded.binding,
            completeActivitySnapshot: { state: "active", activeCount: 1 },
        });
        if (registered.status !== "registered") throw new Error("expected registration");
        const activityBefore = await db.session.findUniqueOrThrow({
            where: { id: seeded.binding.sessionId },
            select: {
                runtimeActivityState: true,
                runtimeActivityActiveCount: true,
                runtimeActivityObservedAt: true,
                runtimeActivityRevision: true,
            },
        });

        const [expired] = await expireSessionPublisherCandidates({
            candidates: [{ sessionId: seeded.binding.sessionId, observedFence: registered.committedFence }],
        });
        expect(expired?.status).toBe("expired");
        if (expired?.status !== "expired") throw new Error("expected expiry");
        expect(expired.recipientCursors.map(({ accountId }) => accountId).sort()).toEqual(seeded.participantIds);
        expect(expired.recipientCursors).toEqual(await db.accountChange.findMany({
            where: { kind: "session", entityId: seeded.binding.sessionId },
            orderBy: { accountId: "asc" },
            select: { accountId: true, cursor: true },
        }));
        await expect(db.session.findUniqueOrThrow({
            where: { id: seeded.binding.sessionId },
            select: {
                active: true,
                runtimeActivityState: true,
                runtimeActivityActiveCount: true,
                runtimeActivityObservedAt: true,
                runtimeActivityRevision: true,
            },
        })).resolves.toEqual({ active: false, ...activityBefore });

        await expect(expireSessionPublisherCandidates({
            candidates: [{ sessionId: seeded.binding.sessionId, observedFence: registered.committedFence }],
        })).resolves.toEqual([{ status: "stale", sessionId: seeded.binding.sessionId }]);
    });

    it("persists heartbeat liveness without durable publication and publishes availability recovery", async () => {
        const seeded = await seed();
        let clock = seeded.fence;
        const presence = createSessionPublisherPresence({ now: () => clock });
        const socket = {};
        const registered = await presence.registerPublisher({ socket, binding: seeded.binding,
            completeActivitySnapshot: { state: "active", activeCount: 1 } });
        if (registered.status !== "registered") throw new Error("expected registration");
        const readAccounts = () => db.account.findMany({ where: { id: { in: seeded.participantIds } },
            orderBy: { id: "asc" }, select: { id: true, seq: true } });
        const readChanges = () => db.accountChange.findMany({
            where: { kind: "session", entityId: seeded.binding.sessionId },
            orderBy: { accountId: "asc" }, select: { accountId: true, cursor: true, kind: true, hint: true } });
        const accountsBefore = await readAccounts();
        const expectAccountingUnchanged = async () => {
            expect((await readChanges()).map((change, index) =>
                readSessionUsageAccountingChangedV1(change, accountsBefore[index]!.seq - 1)))
                .toEqual([false, false]);
        };
        await expectAccountingUnchanged();
        expect((await readChanges()).map((change, index) =>
            readSessionFollowReceiverAvailabilityChangedV1(change, accountsBefore[index]!.seq - 1))).toEqual([true, true]);
        const changesBefore = await readChanges();
        let fence = registered.committedFence;
        const touches: Extract<Awaited<ReturnType<typeof presence.touchPublisher>>, { status: "touched" }>[] = [];
        // An active publisher's heartbeat extends only its liveness fence: no
        // audience, Account cursor, AccountChange row or catch-up read follows.
        for (let heartbeat = 0; heartbeat < 5; heartbeat += 1) {
            clock = new Date(fence.getTime() + 60_000);
            const touched = await presence.touchPublisher({ socket });
            if (touched.status !== "touched") throw new Error("expected heartbeat touch");
            touches.push(touched);
            expect(touched.committedFence.getTime()).toBeGreaterThan(fence.getTime());
            fence = touched.committedFence;
        }
        expect(await readAccounts()).toEqual(accountsBefore);
        expect(touches.map(touched => touched.recipientCursors.length)).toEqual([0, 0, 0, 0, 0]);
        expect(await readChanges()).toEqual(changesBefore);
        await expect(db.session.findUniqueOrThrow({ where: { id: seeded.binding.sessionId }, select: {
            active: true, lastActiveAt: true, publisherGeneration: true, publisherGenerationLastActiveAt: true,
        } })).resolves.toEqual({ active: true, lastActiveAt: fence,
            publisherGeneration: registered.publisherGeneration, publisherGenerationLastActiveAt: fence });
        const [expired] = await expireSessionPublisherCandidates({
            candidates: [{ sessionId: seeded.binding.sessionId, observedFence: fence }],
        });
        expect(expired?.status).toBe("expired");
        const accountsExpired = await readAccounts();
        await expectAccountingUnchanged();
        expect((await readChanges()).map((change, index) =>
            readSessionFollowReceiverAvailabilityChangedV1(change, accountsExpired[index]!.seq - 1))).toEqual([true, true]);
        clock = new Date(fence.getTime() + 60_000);
        const recovered = await presence.touchPublisher({ socket });
        if (recovered.status !== "touched") throw new Error("expected recovery");
        // Inactive → active is a transition: it keeps its durable publication.
        expect(recovered.recipientCursors.map(({ accountId }) => accountId).sort()).toEqual(seeded.participantIds);
        expect(await readAccounts()).toEqual(accountsExpired.map(account => ({ ...account, seq: account.seq + 1 })));
        const recoveryChanges = await readChanges();
        await expectAccountingUnchanged();
        expect(recoveryChanges.map(({ accountId, cursor }) => ({ accountId, cursor }))).toEqual(recovered.recipientCursors);
        expect(recoveryChanges.map((change, index) =>
            readSessionFollowSourceChangedV1(change, accountsExpired[index]!.seq))).toEqual([true, true]);
        expect(recoveryChanges.map((change, index) =>
            readSessionFollowReceiverAvailabilityChangedV1(change, accountsExpired[index]!.seq))).toEqual([true, true]);
        const recoveredAccounts = await readAccounts();
        clock = new Date(recovered.committedFence.getTime() + 60_000);
        const touchedAfterRecovery = await presence.touchPublisher({ socket });
        if (touchedAfterRecovery.status !== "touched") throw new Error("expected heartbeat after recovery");
        expect(touchedAfterRecovery.recipientCursors).toHaveLength(0);
        expect(await readAccounts()).toEqual(recoveredAccounts);
        expect(await readChanges()).toEqual(recoveryChanges);
        const accountsBeforeClose = await readAccounts();
        const closed = await presence.closePublisher({ socket });
        expect(closed.status).toBe("closed");
        await expectAccountingUnchanged();
        expect((await readChanges()).map((change, index) =>
            readSessionFollowReceiverAvailabilityChangedV1(change, accountsBeforeClose[index]!.seq))).toEqual([true, true]);
    });

    it("recovers the same still-open publisher after timeout without changing Activity or reviving a replaced socket", async () => {
        const seeded = await seed();
        let now = new Date(seeded.fence.getTime() + 10);
        const presence = createSessionPublisherPresence({ now: () => now });
        const socket = {};
        const registered = await presence.registerPublisher({
            socket,
            binding: seeded.binding,
            completeActivitySnapshot: { state: "active", activeCount: 1 },
        });
        if (registered.status !== "registered") throw new Error("expected registration");
        const activityBeforeTimeout = await db.session.findUniqueOrThrow({
            where: { id: seeded.binding.sessionId },
            select: {
                runtimeActivityState: true,
                runtimeActivityActiveCount: true,
                runtimeActivityObservedAt: true,
                runtimeActivityRevision: true,
            },
        });

        const [expired] = await expireSessionPublisherCandidates({
            candidates: [{ sessionId: seeded.binding.sessionId, observedFence: registered.committedFence }],
        });
        expect(expired?.status).toBe("expired");
        await expect(db.machine.findUniqueOrThrow({
            where: { id: seeded.binding.machineId },
            select: { revokedAt: true },
        })).resolves.toEqual({ revokedAt: null });
        expect(await db.accessKey.count({
            where: {
                accountId: seeded.binding.accountId,
                machineId: seeded.binding.machineId,
                sessionId: seeded.binding.sessionId,
            },
        })).toBe(1);

        now = new Date(registered.committedFence.getTime() + 20);
        const recovered = await presence.touchPublisher({ socket });
        expect(recovered.status).toBe("touched");
        if (recovered.status !== "touched") throw new Error("expected same-socket timeout recovery");
        expect(recovered.committedFence.getTime()).toBeGreaterThan(registered.committedFence.getTime());
        await expect(db.session.findUniqueOrThrow({
            where: { id: seeded.binding.sessionId },
            select: {
                active: true,
                lastActiveAt: true,
                runtimeActivityState: true,
                runtimeActivityActiveCount: true,
                runtimeActivityObservedAt: true,
                runtimeActivityRevision: true,
            },
        })).resolves.toEqual({
            active: true,
            lastActiveAt: recovered.committedFence,
            ...activityBeforeTimeout,
        });

        now = new Date(recovered.committedFence.getTime() + 20);
        const successor = await presence.registerPublisher({
            socket: {},
            binding: seeded.binding,
            completeActivitySnapshot: { state: "idle", activeCount: 0 },
        });
        if (successor.status !== "registered") throw new Error("expected replacement registration");
        await expect(presence.touchPublisher({ socket })).resolves.toEqual({ status: "superseded" });
    });

    it("writes unknown when the exact still-current socket disconnects after timeout", async () => {
        const seeded = await seed();
        const presence = createSessionPublisherPresence({ now: () => new Date(seeded.fence.getTime() + 10) });
        const socket = {};
        const registered = await presence.registerPublisher({
            socket,
            binding: seeded.binding,
            completeActivitySnapshot: { state: "active", activeCount: 1 },
        });
        if (registered.status !== "registered") throw new Error("expected registration");
        await expireSessionPublisherCandidates({
            candidates: [{ sessionId: seeded.binding.sessionId, observedFence: registered.committedFence }],
        });

        const disconnected = await presence.forgetDisconnectedPublisher({ socket });
        expect(disconnected.status).toBe("applied");
        await expect(db.session.findUniqueOrThrow({
            where: { id: seeded.binding.sessionId },
            select: {
                active: true,
                lastActiveAt: true,
                runtimeActivityState: true,
                runtimeActivityActiveCount: true,
                runtimeActivityRevision: true,
            },
        })).resolves.toEqual({
            active: false,
            lastActiveAt: registered.committedFence,
            runtimeActivityState: "unknown",
            runtimeActivityActiveCount: 0,
            runtimeActivityRevision: 2n,
        });
    });

    it.each([
        { initial: { state: "idle", activeCount: 0 } as const, expectedState: "idle", expectedRevision: 1n },
        { initial: { state: "active", activeCount: 1 } as const, expectedState: "unknown", expectedRevision: 2n },
    ])("clean close preserves only a durably published idle projection ($expectedState)", async ({ initial, expectedState, expectedRevision }) => {
        const seeded = await seed();
        const presence = createSessionPublisherPresence({ now: () => new Date(seeded.fence.getTime() + 10) });
        const socket = {};
        const registered = await presence.registerPublisher({
            socket,
            binding: seeded.binding,
            completeActivitySnapshot: initial,
        });
        if (registered.status !== "registered") throw new Error("expected registration");

        const closed = await presence.closePublisher({ socket });
        expect(closed.status).toBe("closed");
        await expect(presence.touchPublisher({ socket })).resolves.toEqual({ status: "superseded" });
        await presence.forgetDisconnectedPublisher({ socket });
        await expect(db.session.findUniqueOrThrow({
            where: { id: seeded.binding.sessionId },
            select: {
                active: true,
                runtimeActivityState: true,
                runtimeActivityActiveCount: true,
                runtimeActivityRevision: true,
            },
        })).resolves.toEqual({
            active: false,
            runtimeActivityState: expectedState,
            runtimeActivityActiveCount: 0,
            runtimeActivityRevision: expectedRevision,
        });
    });

    it("closes the exact active publisher after an explicit machine stop proves physical termination", async () => {
        const seeded = await seed();
        const presence = createSessionPublisherPresence({ now: () => new Date(seeded.fence.getTime() + 10) });
        const registered = await presence.registerPublisher({
            socket: {},
            binding: seeded.binding,
            completeActivitySnapshot: { state: "active", activeCount: 1 },
        });
        if (registered.status !== "registered") throw new Error("expected registration");

        const captured = await presence.captureExplicitMachineStop({ binding: seeded.binding });
        expect(captured.status).toBe("captured");
        if (captured.status !== "captured") throw new Error("expected explicit-stop capture");

        const closed = await presence.finalizeExplicitMachineStop({ target: captured.target });
        expect(closed.status).toBe("closed");
        await expect(db.session.findUniqueOrThrow({
            where: { id: seeded.binding.sessionId },
            select: {
                active: true,
                lastActiveAt: true,
                runtimeActivityState: true,
                runtimeActivityActiveCount: true,
            },
        })).resolves.toEqual({
            active: false,
            lastActiveAt: registered.committedFence,
            runtimeActivityState: "unknown",
            runtimeActivityActiveCount: 0,
        });
    });

    it.each(["explicit Stop", "publisher close"] as const)("settles %s across archive", async (kind) => {
        const seeded = await seed();
        const archivedAt = new Date(seeded.fence.getTime() + 20);
        const socket = {};
        const presence = createSessionPublisherPresence({ now: () => new Date(seeded.fence.getTime() + 10) });
        const registered = await presence.registerPublisher({
            socket,
            binding: seeded.binding,
            completeActivitySnapshot: { state: "active", activeCount: 1 },
        });
        expect(registered.status).toBe("registered");

        const { session: archived } = await inTx(tx => transitionSessionArchiveStateInTx({
            tx, sessionId: seeded.binding.sessionId, wasArchived: false, archivedAt,
        }));
        expect(archived).toMatchObject({ active: true, archivedAt });

        if (kind === "explicit Stop") {
            const captured = await presence.captureExplicitMachineStop({ binding: seeded.binding });
            expect.soft(captured.status).toBe("captured");
            if (captured.status === "captured") {
                await expect.soft(presence.finalizeExplicitMachineStop({ target: captured.target }))
                    .resolves.toMatchObject({ status: "closed" });
            }
        } else {
            await expect.soft(presence.closePublisher({ socket })).resolves.toMatchObject({ status: "closed" });
        }

        await expect.soft(db.session.findUniqueOrThrow({
            where: { id: seeded.binding.sessionId }, select: { active: true, archivedAt: true },
        })).resolves.toEqual({ active: false, archivedAt });
        const { session: unarchived } = await inTx(tx => transitionSessionArchiveStateInTx({
            tx, sessionId: seeded.binding.sessionId, wasArchived: true, archivedAt: null,
        }));
        expect(unarchived).toMatchObject({ active: false, archivedAt: null });
    });

    it("settles archived terminal capture through the machine wire without reactivating the Session", async () => {
        const seeded = await seed();
        const archivedAt = new Date(seeded.fence.getTime() + 10);
        await db.session.update({ where: { id: seeded.binding.sessionId }, data: { archivedAt } });
        const presence = createSessionPublisherPresence();
        const socket = createFakeSocket({ data: {
            clientType: "machine-scoped", machineId: seeded.binding.machineId,
        } });
        machineUpdateHandler(seeded.binding.accountId, socket as unknown as Socket, {
            operationSocketBatchLimits: { ok: true, limits: { maxItems: 200, maxSerializedBytes: 524_288 } },
            sessionPublisherPresence: presence,
        });
        const callback = vi.fn();
        await getSocketHandler(socket, MACHINE_SESSION_TERMINAL_CAPTURE_EVENT_V1)(
            { v: 1, sessionId: seeded.binding.sessionId }, callback,
        );
        expect(MachineSessionTerminalCaptureResponseV1Schema.parse(callback.mock.calls[0]?.[0])).toEqual({
            v: 1, status: "already_inactive", sessionId: seeded.binding.sessionId,
        });
        await expect(db.session.findUniqueOrThrow({
            where: { id: seeded.binding.sessionId }, select: { active: true, archivedAt: true },
        })).resolves.toEqual({ active: false, archivedAt });
        await db.accessKey.deleteMany({ where: {
            accountId: seeded.binding.accountId, machineId: seeded.binding.machineId, sessionId: seeded.binding.sessionId,
        } });
        callback.mockClear();
        await getSocketHandler(socket, MACHINE_SESSION_TERMINAL_CAPTURE_EVENT_V1)(
            { v: 1, sessionId: seeded.binding.sessionId }, callback,
        );
        expect(MachineSessionTerminalCaptureResponseV1Schema.parse(callback.mock.calls[0]?.[0])).toEqual({
            v: 1, status: "rejected", sessionId: seeded.binding.sessionId, reason: "unauthorized",
        });
    });

    it("reports unavailable machine control when the session is not bound to that machine", async () => {
        const seeded = await seed();
        await db.accessKey.deleteMany({
            where: {
                accountId: seeded.binding.accountId,
                machineId: seeded.binding.machineId,
                sessionId: seeded.binding.sessionId,
            },
        });

        const presence = createSessionPublisherPresence();
        await expect(presence.captureExplicitMachineStop({ binding: seeded.binding })).resolves.toEqual({
            status: "rejected",
            reason: "machine_control_unavailable",
        });

        const socket = createFakeSocket({ data: {
            clientType: "machine-scoped",
            machineId: seeded.binding.machineId,
        } });
        // FakeSocket models only the Socket.IO transport; admission and storage stay real.
        machineUpdateHandler(seeded.binding.accountId, socket as unknown as Socket, {
            operationSocketBatchLimits: {
                ok: true,
                limits: { maxItems: 200, maxSerializedBytes: 524_288 },
            },
            sessionPublisherPresence: presence,
        });
        const callback = vi.fn();
        await getSocketHandler(socket, MACHINE_SESSION_TERMINAL_CAPTURE_EVENT_V1)(
            { v: 1, sessionId: seeded.binding.sessionId },
            callback,
        );
        expect(MachineSessionTerminalCaptureResponseV1Schema.parse(callback.mock.calls[0]?.[0])).toEqual({
            v: 1,
            status: "rejected",
            sessionId: seeded.binding.sessionId,
            reason: "unauthorized",
        });
    });

    it("lets a proven explicit stop close the captured publisher after its heartbeat advances", async () => {
        const seeded = await seed();
        let now = new Date(seeded.fence.getTime() + 10);
        const presence = createSessionPublisherPresence({ now: () => now });
        const socket = {};
        const registered = await presence.registerPublisher({
            socket,
            binding: seeded.binding,
            completeActivitySnapshot: { state: "active", activeCount: 1 },
        });
        if (registered.status !== "registered") throw new Error("expected registration");

        const captured = await presence.captureExplicitMachineStop({ binding: seeded.binding });
        if (captured.status !== "captured") throw new Error("expected explicit-stop capture");
        now = new Date(registered.committedFence.getTime() + 10);
        const touched = await presence.touchPublisher({ socket });
        expect(touched.status).toBe("touched");
        if (touched.status !== "touched") throw new Error("expected touch");
        await expect(db.session.findUniqueOrThrow({
            where: { id: seeded.binding.sessionId },
            select: {
                publisherGeneration: true,
                publisherGenerationLastActiveAt: true,
            },
        })).resolves.toEqual({
            publisherGeneration: registered.publisherGeneration,
            publisherGenerationLastActiveAt: touched.committedFence,
        });

        await expect(presence.finalizeExplicitMachineStop({ target: captured.target }))
            .resolves.toMatchObject({ status: "closed" });
        await expect(db.session.findUniqueOrThrow({
            where: { id: seeded.binding.sessionId },
            select: { active: true },
        })).resolves.toEqual({ active: false });
    });

    it("does not let a terminalized publisher heartbeat reactivate the session", async () => {
        const seeded = await seed();
        let now = new Date(seeded.fence.getTime() + 10);
        const presence = createSessionPublisherPresence({ now: () => now });
        const socket = {};
        const registered = await presence.registerPublisher({
            socket,
            binding: seeded.binding,
            completeActivitySnapshot: { state: "active", activeCount: 1 },
        });
        if (registered.status !== "registered") throw new Error("expected registration");
        const captured = await presence.captureExplicitMachineStop({ binding: seeded.binding });
        if (captured.status !== "captured") throw new Error("expected explicit-stop capture");

        await expect(presence.finalizeExplicitMachineStop({ target: captured.target }))
            .resolves.toMatchObject({ status: "closed" });
        now = new Date(registered.committedFence.getTime() + 10);
        await expect(presence.touchPublisher({ socket })).resolves.toEqual({ status: "superseded" });
        await expect(db.session.findUniqueOrThrow({
            where: { id: seeded.binding.sessionId },
            select: { active: true },
        })).resolves.toEqual({ active: false });
    });

    it("keeps a timeout-recoverable publisher terminal after the captured daemon proof arrives", async () => {
        const seeded = await seed();
        let now = new Date(seeded.fence.getTime() + 10);
        const presence = createSessionPublisherPresence({ now: () => now });
        const socket = {};
        const registered = await presence.registerPublisher({
            socket,
            binding: seeded.binding,
            completeActivitySnapshot: { state: "active", activeCount: 1 },
        });
        if (registered.status !== "registered") throw new Error("expected registration");
        const captured = await presence.captureMachineSessionTerminal({ binding: seeded.binding });
        if (captured.status !== "captured") throw new Error("expected machine-terminal capture");

        await expect(expireSessionPublisherCandidates({
            candidates: [{ sessionId: seeded.binding.sessionId, observedFence: registered.committedFence }],
        })).resolves.toMatchObject([{ status: "expired" }]);
        await expect(presence.finalizeMachineSessionTerminal({ target: captured.target }))
            .resolves.toMatchObject({ status: "closed", recipientCursors: expect.arrayContaining([
                { accountId: seeded.binding.accountId, cursor: expect.any(Number) },
            ]) });
        now = new Date(registered.committedFence.getTime() + 10);
        await expect(presence.touchPublisher({ socket })).resolves.toEqual({ status: "superseded" });
        await expect(db.session.findUniqueOrThrow({
            where: { id: seeded.binding.sessionId },
            select: { active: true, publisherGenerationLastActiveAt: true },
        })).resolves.toEqual({ active: false, publisherGenerationLastActiveAt: null });
    });

    it.each([
        ['its connection still open', 'captured'],
        ['its connection already closed', 'already_inactive'],
    ] as const)('lets the person decide about a message whose runner died and is not started again (%s)', async (_order, expected) => {
        const { binding } = await seed();
        const presence = createSessionPublisherPresence();
        const socket = {};
        expect(await presence.registerPublisher({ socket, binding, completeActivitySnapshot: { state: 'idle', activeCount: 0 } }))
            .toMatchObject({ status: 'registered' });
        const row = (localId: string, position: number, deliveryState: 'delivering' | null) => ({ sessionId: binding.sessionId,
            authorAccountId: binding.accountId, localId, content: { t: 'encrypted' as const, c: localId }, requestedAction: { v: 1 as const, kind: 'enqueue' as const },
            status: 'queued' as const, deliveryState, providerAction: deliveryState ? 'send' as const : null, position });
        await db.sessionPendingMessage.createMany({ data: [row('taken', 1, 'delivering'), row('waiting', 2, null)] });
        await db.session.update({ where: { id: binding.sessionId }, data: { pendingCount: 2 } });
        const read = async () => ({
            rows: await db.sessionPendingMessage.findMany({ where: { sessionId: binding.sessionId }, orderBy: { position: 'asc' },
                select: { localId: true, status: true, deliveryState: true, deliveryBlockedReason: true } }),
            ...await db.session.findUniqueOrThrow({ where: { id: binding.sessionId }, select: { active: true, pendingCount: true, pendingBlockedCount: true } }),
        });
        if (expected === 'already_inactive') {
            await presence.closePublisher({ socket });
            // A lost connection alone proves nothing: the same runner may come back with the message.
            expect(await read()).toMatchObject({ active: false, pendingBlockedCount: 0, rows: [{ deliveryState: 'delivering' }, { deliveryState: null }] });
        }
        const updates = vi.spyOn(eventRouter, 'emitUpdate');
        try {
            const captured = await presence.captureMachineSessionTerminal({ binding });
            expect(captured.status).toBe(expected);
            if (captured.status === 'captured') await presence.finalizeMachineSessionTerminal({ target: captured.target });
            expect(await read()).toEqual({ active: false, pendingCount: 2, pendingBlockedCount: 1, rows: [
                { localId: 'taken', status: 'queued', deliveryState: 'blocked', deliveryBlockedReason: 'delivery_outcome_uncertain' },
                { localId: 'waiting', status: 'queued', deliveryState: null, deliveryBlockedReason: null },
            ] });
            await vi.waitFor(() => expect(updates.mock.calls.map(([event]) => event.payload.body)).toContainEqual(
                expect.objectContaining({ t: 'pending-changed', sessionId: binding.sessionId, pendingCount: 2, pendingBlockedCount: 1 })));
            // Each reader's page needs the change's place in that person's own feed.
            const told = updates.mock.calls.flatMap(([event]) => event.payload.body.t === 'pending-changed' ? [{ id: event.userId, seq: event.payload.seq }] : []);
            expect(told).toEqual(await Promise.all(told.map(({ id }) => db.account.findUniqueOrThrow({ where: { id }, select: { id: true, seq: true } }))));
        } finally { updates.mockRestore(); }
    });

    it('leaves the message of a new runner alone when the end of the old one is reported after the hand-over', async () => {
        const { binding, fence } = await seed();
        let now = new Date(fence.getTime() + 10);
        const presence = createSessionPublisherPresence({ now: () => now });
        const register = async () => expect(await presence.registerPublisher({ socket: {}, binding,
            completeActivitySnapshot: { state: 'idle', activeCount: 0 } })).toMatchObject({ status: 'registered' });
        await register();
        const old = await presence.captureMachineSessionTerminal({ binding });
        if (old.status !== 'captured') throw new Error(`capture ${old.status}`);
        now = new Date(now.getTime() + 10);
        await register();
        await db.sessionPendingMessage.create({ data: { sessionId: binding.sessionId, authorAccountId: binding.accountId, localId: 'taken-by-new',
            content: { t: 'encrypted', c: 'taken-by-new' }, requestedAction: { v: 1, kind: 'enqueue' }, status: 'queued', deliveryState: 'delivering',
            providerAction: 'send', position: 1 } });
        await db.session.update({ where: { id: binding.sessionId }, data: { pendingCount: 1 } });

        expect(await presence.finalizeMachineSessionTerminal({ target: old.target })).toEqual({ status: 'superseded' });

        expect(await db.sessionPendingMessage.findFirstOrThrow({ where: { sessionId: binding.sessionId } }))
            .toMatchObject({ localId: 'taken-by-new', deliveryState: 'delivering', deliveryBlockedReason: null });
        expect(await db.session.findUniqueOrThrow({ where: { id: binding.sessionId } })).toMatchObject({ active: true, pendingBlockedCount: 0 });
    });

    it("keeps an exact-heartbeat fallback for a publisher registered by an older server", async () => {
        const seeded = await seed();
        const presence = createSessionPublisherPresence();
        await db.session.update({
            where: { id: seeded.binding.sessionId },
            data: { active: true },
        });

        const captured = await presence.captureExplicitMachineStop({ binding: seeded.binding });
        expect(captured).toMatchObject({
            status: "captured",
            target: {
                authority: { kind: "legacy-heartbeat", committedFence: seeded.fence },
            },
        });
        if (captured.status !== "captured") throw new Error("expected legacy capture");

        await db.session.update({
            where: { id: seeded.binding.sessionId },
            data: { lastActiveAt: new Date(seeded.fence.getTime() + 1) },
        });
        await expect(presence.finalizeExplicitMachineStop({ target: captured.target }))
            .resolves.toEqual({ status: "superseded" });
    });

    it("does not let a completed generation stop close a later old-server publisher", async () => {
        const seeded = await seed();
        const presence = createSessionPublisherPresence({ now: () => new Date(seeded.fence.getTime() + 10) });
        const registered = await presence.registerPublisher({
            socket: {},
            binding: seeded.binding,
            completeActivitySnapshot: { state: "active", activeCount: 1 },
        });
        if (registered.status !== "registered") throw new Error("expected registration");
        const captured = await presence.captureExplicitMachineStop({ binding: seeded.binding });
        if (captured.status !== "captured") throw new Error("expected explicit-stop capture");
        await expect(presence.finalizeExplicitMachineStop({ target: captured.target }))
            .resolves.toMatchObject({ status: "closed" });

        const oldServerFence = new Date(registered.committedFence.getTime() + 10);
        await db.session.update({
            where: { id: seeded.binding.sessionId },
            data: { active: true, lastActiveAt: oldServerFence },
        });
        await expect(presence.finalizeExplicitMachineStop({ target: captured.target }))
            .resolves.toEqual({ status: "superseded" });
        await expect(db.session.findUniqueOrThrow({
            where: { id: seeded.binding.sessionId },
            select: { active: true, lastActiveAt: true },
        })).resolves.toEqual({ active: true, lastActiveAt: oldServerFence });
    });

    it("makes a duplicate exact-fence machine terminal finalize a no-op", async () => {
        const seeded = await seed();
        const presence = createSessionPublisherPresence({ now: () => new Date(seeded.fence.getTime() + 10) });
        const registered = await presence.registerPublisher({
            socket: {},
            binding: seeded.binding,
            completeActivitySnapshot: { state: "active", activeCount: 1 },
        });
        if (registered.status !== "registered") throw new Error("expected registration");

        const captured = await presence.captureMachineSessionTerminal({ binding: seeded.binding });
        if (captured.status !== "captured") throw new Error("expected machine-terminal capture");

        await expect(presence.finalizeMachineSessionTerminal({ target: captured.target }))
            .resolves.toMatchObject({ status: "closed" });
        const afterFirst = await db.session.findUniqueOrThrow({
            where: { id: seeded.binding.sessionId },
            select: {
                seq: true,
                runtimeActivityRevision: true,
                active: true,
            },
        });

        await expect(presence.finalizeMachineSessionTerminal({ target: captured.target }))
            .resolves.toEqual({ status: "already_inactive" });
        await expect(db.session.findUniqueOrThrow({
            where: { id: seeded.binding.sessionId },
            select: {
                seq: true,
                runtimeActivityRevision: true,
                active: true,
            },
        })).resolves.toEqual(afterFirst);
    });

    it.each(["explicit_stop", "process_terminal"] as const)(
        "atomically revokes an ephemeral Runner binding through canonical %s finalization",
        async (kind) => {
            const seeded = await seedEphemeralRunner();
            const presence = createSessionPublisherPresence({
                now: () => new Date(seeded.fence.getTime() + 10),
            });
            const registered = await presence.registerPublisher({
                socket: {},
                binding: seeded.binding,
                completeActivitySnapshot: { state: "active", activeCount: 1 },
            });
            if (registered.status !== "registered") throw new Error("expected registration");

            const captured = kind === "explicit_stop"
                ? await presence.captureExplicitMachineStop({ binding: seeded.binding })
                : await presence.captureMachineSessionTerminal({ binding: seeded.binding });
            if (captured.status !== "captured") throw new Error("expected terminal capture");

            const closed = kind === "explicit_stop"
                ? await presence.finalizeExplicitMachineStop({ target: captured.target })
                : await presence.finalizeMachineSessionTerminal({ target: captured.target });
            expect(closed).toMatchObject({ status: "closed" });

            const machine = await db.machine.findUniqueOrThrow({
                where: { id: seeded.binding.machineId },
                select: { active: true, revokedAt: true },
            });
            expect(machine).toMatchObject({ active: false, revokedAt: expect.any(Date) });
            expect(await db.accessKey.count({
                where: {
                    accountId: seeded.binding.accountId,
                    machineId: seeded.binding.machineId,
                    sessionId: seeded.binding.sessionId,
                },
            })).toBe(0);
            expect(await db.session.findUniqueOrThrow({
                where: { id: seeded.binding.sessionId },
                select: { active: true },
            })).toEqual({ active: false });

            const repeated = kind === "explicit_stop"
                ? await presence.finalizeExplicitMachineStop({ target: captured.target })
                : await presence.finalizeMachineSessionTerminal({ target: captured.target });
            expect(repeated).toEqual({ status: "already_inactive" });
            expect((await db.machine.findUniqueOrThrow({
                where: { id: seeded.binding.machineId },
                select: { revokedAt: true },
            })).revokedAt).toEqual(machine.revokedAt);
        },
    );

    it("keeps the exact ephemeral Runner binding recoverable when temporary presence expiry wins", async () => {
        const seeded = await seedEphemeralRunner();
        let now = new Date(seeded.fence.getTime() + 10);
        const presence = createSessionPublisherPresence({ now: () => now });
        const socket = {};
        const registered = await presence.registerPublisher({
            socket,
            binding: seeded.binding,
            completeActivitySnapshot: { state: "active", activeCount: 1 },
        });
        if (registered.status !== "registered") throw new Error("expected registration");

        const [expired] = await expireSessionPublisherCandidates({
            candidates: [{ sessionId: seeded.binding.sessionId, observedFence: registered.committedFence }],
        });
        expect(expired?.status).toBe("expired");

        await expect(db.machine.findUniqueOrThrow({
            where: { id: seeded.binding.machineId },
            select: { revokedAt: true },
        })).resolves.toEqual({ revokedAt: null });
        expect(await db.accessKey.count({
            where: {
                accountId: seeded.binding.accountId,
                machineId: seeded.binding.machineId,
                sessionId: seeded.binding.sessionId,
            },
        })).toBe(1);

        // Presence loss is reachability only: the same still-current publisher can
        // reconnect without acquiring a replacement Machine or AccessKey.
        now = new Date(registered.committedFence.getTime() + 20);
        const recovered = await presence.touchPublisher({ socket });
        expect(recovered.status).toBe("touched");
        if (recovered.status !== "touched") throw new Error("expected same Runner publisher recovery");
        await expect(db.session.findUniqueOrThrow({
            where: { id: seeded.binding.sessionId },
            select: { active: true, lastActiveAt: true, archivedAt: true },
        })).resolves.toEqual({
            active: true,
            lastActiveAt: recovered.committedFence,
            archivedAt: null,
        });

        // A normal reconnect registration is likewise admitted by the retained
        // exact binding and supersedes the old socket through the existing fence.
        const reconnected = await presence.registerPublisher({
            socket: {},
            binding: seeded.binding,
            completeActivitySnapshot: { state: "active", activeCount: 1 },
        });
        expect(reconnected.status).toBe("registered");

        await expect(db.machine.findUniqueOrThrow({
            where: { id: seeded.binding.machineId },
            select: { revokedAt: true },
        })).resolves.toEqual({ revokedAt: null });
        expect(await db.accessKey.count({
            where: {
                accountId: seeded.binding.accountId,
                machineId: seeded.binding.machineId,
                sessionId: seeded.binding.sessionId,
            },
        })).toBe(1);
    });

    it.each(["explicit_stop", "process_terminal"] as const)(
        "still durably revokes an ephemeral Runner when canonical %s evidence arrives after presence expiry",
        async (kind) => {
            const seeded = await seedEphemeralRunner();
            const presence = createSessionPublisherPresence({
                now: () => new Date(seeded.fence.getTime() + 10),
            });
            const registered = await presence.registerPublisher({
                socket: {},
                binding: seeded.binding,
                completeActivitySnapshot: { state: "active", activeCount: 1 },
            });
            if (registered.status !== "registered") throw new Error("expected registration");

            await expect(expireSessionPublisherCandidates({
                candidates: [{
                    sessionId: seeded.binding.sessionId,
                    observedFence: registered.committedFence,
                }],
            })).resolves.toMatchObject([{ status: "expired" }]);

            const captured = kind === "explicit_stop"
                ? await presence.captureExplicitMachineStop({ binding: seeded.binding })
                : await presence.captureMachineSessionTerminal({ binding: seeded.binding });
            expect(captured.status).toBe("captured");
            if (captured.status !== "captured") throw new Error("expected terminal capture after timeout");

            const closed = kind === "explicit_stop"
                ? await presence.finalizeExplicitMachineStop({ target: captured.target })
                : await presence.finalizeMachineSessionTerminal({ target: captured.target });
            expect(closed).toMatchObject({ status: "closed", recipientCursors: expect.arrayContaining([
                { accountId: seeded.binding.accountId, cursor: expect.any(Number) },
            ]) });
            await expect(db.machine.findUniqueOrThrow({
                where: { id: seeded.binding.machineId },
                select: { active: true, revokedAt: true },
            })).resolves.toEqual({ active: false, revokedAt: expect.any(Date) });
            expect(await db.accessKey.count({
                where: {
                    accountId: seeded.binding.accountId,
                    machineId: seeded.binding.machineId,
                    sessionId: seeded.binding.sessionId,
                },
            })).toBe(0);
            await expect(db.session.findUniqueOrThrow({
                where: { id: seeded.binding.sessionId },
                select: { active: true, archivedAt: true },
            })).resolves.toEqual({ active: false, archivedAt: null });
        },
    );

    it("does not let machine terminal finalize select a newer latest turn", async () => {
        const seeded = await seed();
        const oldTurnId = `turn-old-${randomUUID()}`;
        const newerTurnId = `turn-new-${randomUUID()}`;
        let now = new Date(seeded.fence.getTime() + 10);
        const presence = createSessionPublisherPresence({ now: () => now });
        const registered = await presence.registerPublisher({
            socket: {},
            binding: seeded.binding,
            completeActivitySnapshot: { state: "active", activeCount: 1 },
        });
        if (registered.status !== "registered") throw new Error("expected registration");

        await expect(applySessionTurnMutation({
            actorUserId: seeded.binding.accountId,
            authentication,
            mutation: {
                v: 1,
                sessionId: seeded.binding.sessionId,
                mutationId: `begin-old-${randomUUID()}`,
                action: "begin",
                turnId: oldTurnId,
                observedAt: registered.committedFence.getTime() + 1,
            },
        })).resolves.toMatchObject({ ok: true, didApply: true });
        const captured = await presence.captureMachineSessionTerminal({
            binding: seeded.binding,
        });
        if (captured.status !== "captured") throw new Error("expected machine-terminal capture");
        await expect(applySessionTurnMutation({
            actorUserId: seeded.binding.accountId,
            authentication,
            mutation: {
                v: 1,
                sessionId: seeded.binding.sessionId,
                mutationId: `end-old-${randomUUID()}`,
                action: "end_session",
                turnId: oldTurnId,
                observedAt: registered.committedFence.getTime() + 2,
            },
        })).resolves.toMatchObject({ ok: true, didApply: true });
        await expect(applySessionTurnMutation({
            actorUserId: seeded.binding.accountId,
            authentication,
            mutation: {
                v: 1,
                sessionId: seeded.binding.sessionId,
                mutationId: `begin-new-${randomUUID()}`,
                action: "begin",
                turnId: newerTurnId,
                observedAt: registered.committedFence.getTime() + 3,
            },
        })).resolves.toMatchObject({ ok: true, didApply: true });
        await expect(db.session.findUniqueOrThrow({
            where: { id: seeded.binding.sessionId },
            select: {
                latestTurnId: true,
                latestTurnStatus: true,
                thinking: true,
            },
        })).resolves.toEqual({
            latestTurnId: newerTurnId,
            latestTurnStatus: "in_progress",
            thinking: true,
        });
        now = new Date(registered.committedFence.getTime() + 20);

        await expect(presence.finalizeMachineSessionTerminal({
            target: captured.target,
        })).resolves.toMatchObject({ status: "closed" });
        await expect(db.session.findUniqueOrThrow({
            where: { id: seeded.binding.sessionId },
            select: {
                active: true,
                latestTurnId: true,
                latestTurnStatus: true,
                thinking: true,
            },
        })).resolves.toEqual({
            active: false,
            latestTurnId: newerTurnId,
            latestTurnStatus: "in_progress",
            thinking: true,
        });
    });

    it("does not let a completed explicit stop close a successor publisher that registered meanwhile", async () => {
        const seeded = await seed();
        let now = new Date(seeded.fence.getTime() + 10);
        const presence = createSessionPublisherPresence({ now: () => now });
        const first = await presence.registerPublisher({
            socket: {},
            binding: seeded.binding,
            completeActivitySnapshot: { state: "active", activeCount: 1 },
        });
        if (first.status !== "registered") throw new Error("expected first registration");

        const captured = await presence.captureExplicitMachineStop({ binding: seeded.binding });
        if (captured.status !== "captured") throw new Error("expected explicit-stop capture");

        now = new Date(first.committedFence.getTime() + 10);
        const successor = await presence.registerPublisher({
            socket: {},
            binding: seeded.binding,
            completeActivitySnapshot: { state: "idle", activeCount: 0 },
        });
        if (successor.status !== "registered") throw new Error("expected successor registration");

        await expect(presence.finalizeExplicitMachineStop({ target: captured.target })).resolves.toEqual({
            status: "superseded",
        });
        await expect(db.session.findUniqueOrThrow({
            where: { id: seeded.binding.sessionId },
            select: {
                active: true,
                lastActiveAt: true,
                runtimeActivityState: true,
                runtimeActivityActiveCount: true,
            },
        })).resolves.toEqual({
            active: true,
            lastActiveAt: successor.committedFence,
            runtimeActivityState: "idle",
            runtimeActivityActiveCount: 0,
        });
    });

    it("makes a touch winner and concurrent timeout loser produce no timeout cursors", async () => {
        const seeded = await seed();
        let now = new Date(seeded.fence.getTime() + 10);
        const presence = createSessionPublisherPresence({ now: () => now });
        const socket = {};
        const registered = await presence.registerPublisher({
            socket,
            binding: seeded.binding,
            completeActivitySnapshot: { state: "idle", activeCount: 0 },
        });
        if (registered.status !== "registered") throw new Error("expected registration");
        now = new Date(registered.committedFence.getTime() + 10);
        const touched = await presence.touchPublisher({ socket });
        if (touched.status !== "touched") throw new Error("expected touch");

        await expect(expireSessionPublisherCandidates({
            candidates: [{ sessionId: seeded.binding.sessionId, observedFence: registered.committedFence }],
        })).resolves.toEqual([{ status: "stale", sessionId: seeded.binding.sessionId }]);
    });

    it("lets only one of two timeout owners expire the same exact fence", async () => {
        const seeded = await seed();
        const presence = createSessionPublisherPresence({ now: () => new Date(seeded.fence.getTime() + 10) });
        const registered = await presence.registerPublisher({
            socket: {},
            binding: seeded.binding,
            completeActivitySnapshot: { state: "idle", activeCount: 0 },
        });
        if (registered.status !== "registered") throw new Error("expected registration");

        const results = await Promise.all([
            expireSessionPublisherCandidates({ candidates: [{ sessionId: seeded.binding.sessionId, observedFence: registered.committedFence }] }),
            expireSessionPublisherCandidates({ candidates: [{ sessionId: seeded.binding.sessionId, observedFence: registered.committedFence }] }),
        ]);
        expect(results.flat().map(({ status }) => status).sort()).toEqual(["expired", "stale"]);
        const expired = results.flat().find((result) => result.status === "expired");
        if (!expired || expired.status !== "expired") throw new Error("expected exactly one expiry");
        expect(expired.recipientCursors.map(({ accountId }) => accountId).sort()).toEqual(seeded.participantIds);
    });

    it("projects the exact committed publisher authority onto socket data after register and touch", async () => {
        const seeded = await seed();
        let now = new Date(seeded.fence.getTime() + 10);
        const presence = createSessionPublisherPresence({ now: () => now });
        const socket = { data: {} as Record<string, unknown> };

        const registered = await presence.registerPublisher({
            socket,
            binding: seeded.binding,
            completeActivitySnapshot: { state: "idle", activeCount: 0 },
        });
        if (registered.status !== "registered") throw new Error("expected registration");
        expect(socket.data.sessionPublisherAuthority).toEqual({
            v: 1,
            ...seeded.binding,
            committedFenceMs: registered.committedFence.getTime(),
            publisherGeneration: registered.publisherGeneration.toString(),
        });

        now = new Date(registered.committedFence.getTime() + 10);
        const touched = await presence.touchPublisher({ socket });
        if (touched.status !== "touched") throw new Error("expected touch");
        expect(socket.data.sessionPublisherAuthority).toEqual({
            v: 1,
            ...seeded.binding,
            committedFenceMs: touched.committedFence.getTime(),
            publisherGeneration: registered.publisherGeneration.toString(),
        });
    });

    it("keeps the Session Action target current when its publisher heartbeat advances during socket discovery", async () => {
        const seeded = await seed();
        let now = new Date(seeded.fence.getTime() + 10);
        const presence = createSessionPublisherPresence({ now: () => now });
        const socket = { data: {} as Record<string, unknown> };
        const registered = await presence.registerPublisher({
            socket,
            binding: seeded.binding,
            completeActivitySnapshot: { state: "idle", activeCount: 0 },
        });
        if (registered.status !== "registered") throw new Error("expected registration");
        let currentFence = registered.committedFence;
        // Socket.IO discovery crosses an asynchronous transport boundary. Its
        // captured data can arrive after this same publisher's next heartbeat.
        const io = {
            in: () => ({
                fetchSockets: async () => {
                    const capturedData = structuredClone(socket.data);
                    now = new Date(registered.committedFence.getTime() + 10);
                    const touched = await presence.touchPublisher({ socket });
                    if (touched.status !== "touched") throw new Error("expected heartbeat");
                    currentFence = touched.committedFence;
                    return [{ data: capturedData }];
                },
            }),
        } as unknown as Server;

        const resolved = await resolveCurrentSessionPublisherFromServer({
            io, presence, accountId: seeded.binding.accountId, sessionId: seeded.binding.sessionId,
        });
        expect(resolved).toEqual({ ...seeded.binding, committedFence: currentFence });
    });

    it.each(["closed", "archived", "access_withdrawn", "legacy_heartbeat", "machine_retired", "machine_replaced", "forged_generation", "malformed_generation"] as const)(
        "refuses the discovered Session Action publisher after %s",
        async (change) => {
            const seeded = await seed();
            const now = new Date(seeded.fence.getTime() + 10);
            const presence = createSessionPublisherPresence({ now: () => now });
            const socket = { data: {} as Record<string, unknown> };
            const registered = await presence.registerPublisher({
                socket, binding: seeded.binding, completeActivitySnapshot: { state: "idle", activeCount: 0 },
            });
            if (registered.status !== "registered") throw new Error("expected registration");
            const capturedData = structuredClone(socket.data);
            if (change === "closed") {
                expect(await presence.closePublisher({ socket })).toMatchObject({ status: "closed" });
            } else if (change === "access_withdrawn") {
                await db.accessKey.deleteMany({ where: seeded.binding });
            } else if (change === "machine_retired") {
                await db.machine.update({ where: { id: seeded.binding.machineId }, data: { revokedAt: now } });
            } else if (change === "machine_replaced") {
                const replacementId = `${seeded.binding.machineId}-replacement`;
                await db.machine.create({ data: { id: replacementId, accountId: seeded.binding.accountId, metadata: "{}" } });
                await db.machine.update({ where: { id: seeded.binding.machineId }, data: { replacedByMachineId: replacementId } });
            } else if (change === "forged_generation" || change === "malformed_generation") {
                const projection = readSessionPublisherAuthorityProjection(capturedData);
                if (!projection) throw new Error("expected server-written projection");
                capturedData.sessionPublisherAuthority = {
                    ...projection,
                    publisherGeneration: change === "forged_generation"
                        ? (registered.publisherGeneration + 1n).toString()
                        : "01",
                };
            } else {
                await db.session.update({
                    where: { id: seeded.binding.sessionId },
                    data: change === "archived"
                        ? { archivedAt: now }
                        : { lastActiveAt: new Date(now.getTime() + 10) },
                });
            }
            const io = { in: () => ({ fetchSockets: async () => [{ data: capturedData }] }) } as unknown as Server;
            await expect(resolveCurrentSessionPublisherFromServer({
                io, presence, accountId: seeded.binding.accountId, sessionId: seeded.binding.sessionId,
            })).resolves.toBeNull();
        },
    );

    it("rejects a projected publisher that is stale before the guarded effect", async () => {
        const seeded = await seed();
        let now = new Date(seeded.fence.getTime() + 10);
        const presence = createSessionPublisherPresence({ now: () => now });
        const predecessor = { data: {} as Record<string, unknown> };
        const successor = { data: {} as Record<string, unknown> };
        const first = await presence.registerPublisher({
            socket: predecessor,
            binding: seeded.binding,
            completeActivitySnapshot: { state: "active", activeCount: 1 },
        });
        if (first.status !== "registered") throw new Error("expected predecessor registration");
        const initialProjection = predecessor.data.sessionPublisherAuthority;

        now = new Date(first.committedFence.getTime() + 10);
        const replacement = await presence.registerPublisher({
            socket: successor,
            binding: seeded.binding,
            completeActivitySnapshot: { state: "idle", activeCount: 0 },
        });
        if (replacement.status !== "registered") throw new Error("expected successor registration");
        const operation = vi.fn(async () => "must-not-run");

        await expect(presence.runAsProjectedCurrentPublisher({
            expectedAccountId: seeded.binding.accountId,
            expectedSessionId: seeded.binding.sessionId,
            initialProjection,
            operation,
        })).resolves.toEqual({ status: "unavailable" });
        expect(operation).not.toHaveBeenCalled();
    });

    it("returns the applied result without rediscovery when a successor publisher wins during the effect", async () => {
        const seeded = await seed();
        let now = new Date(seeded.fence.getTime() + 10);
        const presence = createSessionPublisherPresence({ now: () => now });
        const predecessor = { data: {} as Record<string, unknown> };
        const successor = { data: {} as Record<string, unknown> };
        const first = await presence.registerPublisher({
            socket: predecessor,
            binding: seeded.binding,
            completeActivitySnapshot: { state: "active", activeCount: 1 },
        });
        if (first.status !== "registered") throw new Error("expected predecessor registration");
        const initialProjection = predecessor.data.sessionPublisherAuthority;
        const effect = vi.fn(async () => {
            now = new Date(first.committedFence.getTime() + 10);
            const replacement = await presence.registerPublisher({
                socket: successor,
                binding: seeded.binding,
                completeActivitySnapshot: { state: "idle", activeCount: 0 },
            });
            if (replacement.status !== "registered") throw new Error("expected successor registration");
            return { ok: true, status: "applied" } as const;
        });

        await expect(presence.runAsProjectedCurrentPublisher({
            expectedAccountId: seeded.binding.accountId,
            expectedSessionId: seeded.binding.sessionId,
            initialProjection,
            operation: effect,
        })).resolves.toEqual({ status: "current", value: { ok: true, status: "applied" } });
        expect(effect).toHaveBeenCalledTimes(1);
    });

    it("accepts a guarded result when the same socket heartbeat advances its trusted fence", async () => {
        const seeded = await seed();
        let now = new Date(seeded.fence.getTime() + 10);
        const presence = createSessionPublisherPresence({ now: () => now });
        const socket = { data: {} as Record<string, unknown> };
        const registered = await presence.registerPublisher({
            socket,
            binding: seeded.binding,
            completeActivitySnapshot: { state: "active", activeCount: 1 },
        });
        if (registered.status !== "registered") throw new Error("expected registration");
        const initialProjection = socket.data.sessionPublisherAuthority;
        const exactResult = {
            ok: false,
            status: "restart_required",
            reason: "exact-result",
        } as const;

        await expect(presence.runAsProjectedCurrentPublisher({
            expectedAccountId: seeded.binding.accountId,
            expectedSessionId: seeded.binding.sessionId,
            initialProjection,
            operation: async () => {
                now = new Date(registered.committedFence.getTime() + 10);
                const touched = await presence.touchPublisher({ socket });
                if (touched.status !== "touched") throw new Error("expected touch");
                return exactResult;
            },
        })).resolves.toEqual({ status: "current", value: exactResult });
    });
});
