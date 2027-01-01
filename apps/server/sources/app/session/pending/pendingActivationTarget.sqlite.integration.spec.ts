import { randomUUID } from 'node:crypto';
import { Prisma } from '@prisma/client';
import type { Socket } from 'socket.io';
import { afterAll, beforeAll, afterEach, describe, expect, it, vi } from 'vitest';
import { MACHINE_PLAIN_DATA_KEY_MARKER, encodePlainMachineStoredContent } from '@happier-dev/protocol';
import { db } from '@/storage/db';
import { captureSqlTelemetry } from '@/utils/sqlTelemetry';
import { inTx } from '@/storage/inTx';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { createPresentUserSessionAccessAuthentication } from '@/app/session/access/sessionAccessAuthentication.testkit';
import { createSessionMachineAccessKeyInTx } from '@/app/accessKeys/sessionMachineAccessKeyMutations';
import { removeMachineAccessGrantInTx } from '@/app/machines/machineAccess';
import { setEligibleMachineAccessGrantInTx as setMachineAccessGrantInTx } from '@/testkit/machineAccessGrant.testkit';
import { createFakeSocket } from '@/app/api/testkit/socketHarness';
import { withAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { registerSessionListingRoutes } from '@/app/api/routes/session/registerSessionListingRoutes';
import { sessionPendingRoutes } from '@/app/api/routes/session/pendingRoutes';
import { publishSessionUsageLimitWaitInTx } from '@/app/session/metadata/sessionUsageLimitWait';
import { eventRouter, type ClientConnection } from '@/app/events/eventRouter';
import { writeSessionRuntimeActivityProjectionInTx } from '@/app/session/sessionWriteService';
import { createSessionPublisherPresence } from '@/app/presence/sessionPublisherPresence';
import { removeSessionFollowSource, setSessionFollowSource } from '@/app/session/follow/sessionFollowEdgeService';
import { SessionFollowInputV1Schema, deriveSessionFollowInputLocalIdV1 } from '@happier-dev/protocol/sessions/follow/sessionFollowInputV1';
import { clearSessionExplicitStopV1FromMetadata, writeSessionExplicitStopV1ToMetadata } from '@happier-dev/protocol/sessions/metadata/sessionExplicitStopV1';
import { buildTrustedHostSessionInputAdmissionV1, SessionInputRequestV1Schema, withSessionInputRequestV1,
    withSessionInputAuthority, settleSessionInputRequestV1, settleSessionMessageProvenanceV1,
    SESSION_MESSAGE_PROVENANCE_META_KEY, type SessionInputRequestV1, type SessionInputAdmissionReceiptV1,
} from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';
import { readStoredSessionInputAdmissionReceipt } from '@/app/session/messages/sessionInputAdmission';
import { enqueuePendingMessage, materializeNextPendingMessage, resolveAcceptedPendingDelivery, settlePendingInputAdmission } from './pendingMessageService';
import { armPendingActivationAuthorizationInTx } from './pendingActivationAuthorization';
import { emitPendingActivationHint, emitPendingChanged, loadPendingActivationPublication } from './publishPendingMutation';

describe('exact requester pending activation target (real SQLite)', () => {
    let harness: LightSqliteHarness;
    beforeAll(async () => {
        harness = await createLightSqliteHarness({ tempDirPrefix: 'happier-requester-pending-target-', initAuth: false,
            env: { HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional', HAPPIER_SQL_TELEMETRY: '1',
                HAPPIER_SERVER_IDENTITY_ID: 'srv_01234567890123456789012345678901' } });
    }, 120_000);
    afterAll(async () => { if (harness) await harness.close(); });
    afterEach(() => { harness.resetEnv(); });

    async function fixture(options: { ownSelectedMachine?: boolean } = {}) {
        const custodian = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
        const requester = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
        const session = await db.session.create({ data: { accountId: requester.id, tag: randomUUID(), metadata: '{}', encryptionMode: 'plain', active: false } });
        async function machine(owned = false) {
            const row = await db.machine.create({ data: { id: randomUUID(), accountId: owned ? requester.id : custodian.id, installationId: randomUUID(),
                ...(owned ? { active: true, lastActiveAt: new Date() } : {}),
                metadata: encodePlainMachineStoredContent({ host: 'host', platform: 'linux', happyCliVersion: 'test', homeDir: '/home/test', happyHomeDir: '/home/test/.happier' }),
                dataEncryptionKey: new Uint8Array(Buffer.from(MACHINE_PLAIN_DATA_KEY_MARKER, 'base64')),
                operationProtocolCapabilities: { sessionInputAdmission: { protocolVersions: [1, 2, 3] } }, operationProtocolCapabilitiesRevision: 1 } });
            if (!owned) expect(await inTx(tx => setMachineAccessGrantInTx(tx, { actorAccountId: custodian.id, machineId: row.id,
                principal: { kind: 'account', accountId: requester.id }, level: 'view' }))).toMatchObject({ kind: 'saved', readiness: 'ready' });
            expect(await inTx(tx => createSessionMachineAccessKeyInTx(tx, { accountId: requester.id, sessionId: session.id, machineId: row.id, data: 'private-key-ciphertext' }))).toMatchObject({ ok: true });
            return row;
        }
        const otherMachine = await machine();
        const selectedMachine = await machine(options.ownSelectedMachine);
        const input = { actorUserId: requester.id, authentication: createPresentUserSessionAccessAuthentication(), sessionId: session.id,
            localId: randomUUID(), targetMachineId: selectedMachine.id, requestedAction: { v: 1, kind: 'send_now' },
            content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'private-prompt-never-in-hint' } } } } as const;
        const target = { homeId: process.env.HAPPIER_SERVER_IDENTITY_ID, accountId: requester.id, sessionId: session.id,
            machineId: selectedMachine.id, installationId: selectedMachine.installationId };
        return { custodian, requester, session, selectedMachine, otherMachine, input, target };
    }

    function protectedContent(options: Pick<SessionInputRequestV1, 'replyIntent' | 'followDeliveryV1'> = {}) {
        const host = buildTrustedHostSessionInputAdmissionV1(options.followDeliveryV1 ? 'agent' : 'ui');
        const request = SessionInputRequestV1Schema.parse({ ...host.request, ...options });
        const meta = withSessionInputRequestV1({ [SESSION_MESSAGE_PROVENANCE_META_KEY]: host.provenance }, request);
        const content = { t: 'plain' as const, v: { role: 'user', content: { type: 'text', text: 'admitted original' }, meta } };
        const finalContent = (receipt: SessionInputAdmissionReceiptV1) => ({ ...content, v: { ...content.v, meta: {
            ...withSessionInputAuthority(meta, settleSessionInputRequestV1({ request, inputAdmissionReceipt: receipt,
                currentSessionPermissionCeiling: 'default' })),
            [SESSION_MESSAGE_PROVENANCE_META_KEY]: settleSessionMessageProvenanceV1({ request,
                requestedProvenance: host.provenance, inputAdmissionReceipt: receipt }),
        } } });
        return { content, finalContent };
    }

    async function admittedReceipt(sessionId: string, localId: string) {
        const original = await db.sessionPendingMessage.findUniqueOrThrow({ where: { sessionId_localId: { sessionId, localId } } });
        const receipt = readStoredSessionInputAdmissionReceipt(original.inputAdmissionReceipt);
        if (!receipt) throw new Error('Expected the input admission owner to retain its receipt');
        return receipt;
    }

    it('retains the selected second tuple and emits only a content-free exact custodian Machine hint without an Account cursor', async () => {
        const f = await fixture();
        harness.resetEnv({ HAPPIER_SQL_TELEMETRY_FINGERPRINTS: '1' });
        const { result, summary: enqueueSql } = await captureSqlTelemetry(() => enqueuePendingMessage(f.input));
        expect(result).toMatchObject({ ok: true, didWrite: true });
        if (!result.ok || !('activationTarget' in result) || !result.activationTarget) throw new Error('Missing accepted activation');
        const receipt = (await db.sessionPendingMessage.findUniqueOrThrow({ where: { sessionId_localId: { sessionId: f.session.id, localId: f.input.localId } } })).inputAdmissionReceipt;
        expect(receipt).toMatchObject({ issuer: 'authenticatedAccount', actorAccountId: f.requester.id, admittedTarget: f.target });
        expect(await loadPendingActivationPublication(f.session.id)).toMatchObject({ status: 'waiting', admittedTarget: f.target });
        await withAuthenticatedTestApp(registerSessionListingRoutes, async app => {
            const response = await app.inject({ method: 'GET', url: `/v2/sessions/${f.session.id}`, headers: { 'x-test-user-id': f.requester.id } });
            expect(response.statusCode).toBe(200);
            expect(response.json().session.pendingActivationAuthorization).toMatchObject({ admittedTarget: f.target });
            expect((await app.inject({ method: 'GET', url: `/v2/sessions/${f.session.id}`, headers: { 'x-test-user-id': f.custodian.id } })).statusCode).toBe(404);
        });
        const selectedSocket = createFakeSocket();
        const otherSocket = createFakeSocket();
        const browserSocket = createFakeSocket();
        const requesterSocket = createFakeSocket();
        // Socket.IO is the only replaced boundary; receipt/currentness/routing owners remain real.
        const connections: ClientConnection[] = [
            { connectionType: 'machine-scoped', userId: f.custodian.id, machineId: f.selectedMachine.id, socket: selectedSocket as unknown as Socket },
            { connectionType: 'machine-scoped', userId: f.custodian.id, machineId: f.otherMachine.id, socket: otherSocket as unknown as Socket },
            { connectionType: 'user-scoped', userId: f.custodian.id, socket: browserSocket as unknown as Socket },
            { connectionType: 'machine-scoped', userId: f.requester.id, machineId: f.selectedMachine.id, socket: requesterSocket as unknown as Socket },
        ];
        const custodianChanges = await db.accountChange.count({ where: { accountId: f.custodian.id } });
        try {
            for (const connection of connections) eventRouter.addConnection(connection.userId, connection);
            const activationTarget = result.activationTarget;
            const { summary } = await captureSqlTelemetry(() => emitPendingActivationHint({
                sessionId: f.session.id, changedByAccountId: f.requester.id,
                pendingCount: result.pendingCount, pendingVersion: result.pendingVersion,
                recipientCursors: result.recipientCursors, activationTarget,
            }));
            expect(selectedSocket.emit).toHaveBeenCalledWith('ephemeral', {
                type: 'pending-activation-requested', target: f.target, requestId: f.input.localId,
                requestedAt: expect.any(Number), pendingVersion: result.pendingVersion,
            });
            expect(otherSocket.emit).not.toHaveBeenCalled();
            expect(browserSocket.emit).not.toHaveBeenCalled();
            expect(requesterSocket.emit).not.toHaveBeenCalled();
            expect(await db.accountChange.count({ where: { accountId: f.custodian.id } })).toBe(custodianChanges);
            // One of them reads the requester's own access class on a shared Machine.
            expect(summary?.sqlCount).toBe(18);
            const reads = (table: string) => enqueueSql?.sqlFingerprints
                ?.filter(statement => statement.verb === 'SELECT' && statement.table === table)
                .reduce((sum, statement) => sum + statement.count, 0);
            expect([reads('Session'), reads('SessionPendingMessage')]).toEqual([5, 2]);
        } finally { for (const connection of connections) eventRouter.removeConnection(connection.userId, connection); }
    });

    it.each([
        { v: 1, kind: 'send_now' },
        { v: 2, kind: 'recover_execution_run' },
    ] as const)('publishes the retained runner wake for $kind without enqueuing a foreground turn', async requestedAction => {
        const f = await fixture();
        const runId = 'resting-delegate';
        const localIds = [randomUUID(), randomUUID()];
        const mainPath = `/v2/sessions/${f.session.id}/pending`;
        const runPath = `/v2/sessions/${f.session.id}/execution-runs/${runId}/pending`;
        const headers = { 'x-test-user-id': f.requester.id };
        const socket = createFakeSocket();
        const connection: ClientConnection = { connectionType: 'machine-scoped', userId: f.custodian.id,
            machineId: f.selectedMachine.id, socket: socket as unknown as Socket };
        eventRouter.addConnection(connection.userId, connection);
        try {
            await withAuthenticatedTestApp(sessionPendingRoutes, async app => {
                for (const localId of localIds) {
                    const response = await app.inject({ method: 'POST', url: runPath, headers, payload: { v: 1, localId,
                        messageRole: 'user', targetMachineId: f.selectedMachine.id, content: f.input.content,
                        requestedAction } });
                    expect(response.statusCode).toBe(200);
                    expect(response.json()).toMatchObject({ didWrite: true });
                }
                const foreground = await app.inject({ method: 'GET', url: mainPath, headers });
                expect(foreground.json().pending).toEqual([]);
                const runQueue = await app.inject({ method: 'GET', url: runPath, headers });
                expect(runQueue.json().pending.map((row: { localId: string }) => row.localId)).toEqual(localIds);
                expect(await db.sessionMessage.count({ where: { sessionId: f.session.id } })).toBe(0);
                expect(await loadPendingActivationPublication(f.session.id)).toMatchObject({ status: 'waiting', admittedTarget: f.target });
                const seed = await app.inject({ method: 'GET', url: `${mainPath}?activationRequestId=${localIds[0]}`, headers });
                expect(seed.json().pending).toMatchObject([{ localId: localIds[0], recipient: { kind: 'execution_run', runId } }]);
                const later = await app.inject({ method: 'GET', url: `${mainPath}?activationRequestId=${localIds[1]}`, headers });
                expect(later.json().pending).toEqual([]);
                expect(socket.emit).toHaveBeenCalledWith('ephemeral', expect.objectContaining({
                    type: 'pending-activation-requested', requestId: localIds[0], target: f.target,
                }));
                await db.session.update({ where: { id: f.session.id }, data: { archivedAt: new Date() } });
                const refused = await app.inject({ method: 'POST', url: runPath, headers, payload: { v: 1, localId: randomUUID(),
                    messageRole: 'user', targetMachineId: f.selectedMachine.id, content: f.input.content,
                    requestedAction } });
                expect(refused.statusCode).toBe(400);
                expect(refused.json()).toMatchObject({ code: 'session_input_archived' });
            });
        } finally {
            eventRouter.removeConnection(connection.userId, connection);
        }
    });

    it('lets a guest wake the owner’s sleeping Run through its existing Session placement', async () => {
        const f = await fixture({ ownSelectedMachine: true });
        const guest = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
        await db.sessionGrant.create({ data: { principalKind: 'account', sessionId: f.session.id, createdByAccountId: f.requester.id,
            accountId: guest.id, accessLevel: 'edit' } });
        await withAuthenticatedTestApp(sessionPendingRoutes, async app => {
            const base = `/v2/sessions/${f.session.id}`;
            const headers = { 'x-test-user-id': guest.id };
            const response = await app.inject({ method: 'POST', url: `${base}/execution-runs/resting-guest-run/pending`, headers,
                payload: { v: 1, localId: f.input.localId, targetMachineId: f.selectedMachine.id, messageRole: 'user',
                    content: f.input.content, requestedAction: { v: 1, kind: 'send_now' } } });
            expect(response.statusCode).toBe(200);
            expect(await loadPendingActivationPublication(f.session.id)).toMatchObject({ status: 'waiting', admittedTarget: f.target });
            expect(await admittedReceipt(f.session.id, f.input.localId)).toMatchObject({
                issuer: 'authenticatedAccount', actorAccountId: guest.id, admittedTarget: f.target,
            });
            const url = `${base}/pending?activationRequestId=${f.input.localId}`;
            expect((await app.inject({ method: 'GET', url, headers })).statusCode).toBe(403);
            const ownerRead = await app.inject({ method: 'GET', url, headers: { 'x-test-user-id': f.requester.id } });
            expect(ownerRead.json().pending).toMatchObject([{ localId: f.input.localId,
                recipient: { kind: 'execution_run', runId: 'resting-guest-run' }, authorAccountId: guest.id }]);
        });
    });

    it('keeps a message for an updated computer that is still starting, and refuses it for one that is too old', async () => {
        const f = await fixture();
        // Neither has told this Home what it can do. Only an updated computer registers with its second key.
        await db.machine.updateMany({ where: { id: { in: [f.selectedMachine.id, f.otherMachine.id] } },
            data: { operationProtocolCapabilities: Prisma.DbNull, operationProtocolCapabilitiesRevision: null } });
        await db.machine.update({ where: { id: f.selectedMachine.id }, data: { installationXWingPublicKey: new Uint8Array(1216).fill(7) } });
        expect(await enqueuePendingMessage({ ...f.input, localId: randomUUID(), targetMachineId: f.otherMachine.id }))
            .toMatchObject({ ok: false, admissionRejectionCode: 'session_input_target_update_required' });
        expect(await enqueuePendingMessage(f.input)).toMatchObject({ ok: true, didWrite: true, pendingCount: 1 });
        // It waits for exactly this computer, which finds it as soon as it is ready.
        expect(await loadPendingActivationPublication(f.session.id)).toMatchObject({ status: 'waiting', admittedTarget: f.target });
    });

    it.each([
        { ownSelectedMachine: true, reply: false },
        { ownSelectedMachine: true, reply: true },
        { ownSelectedMachine: false, reply: false },
        { ownSelectedMachine: false, reply: true },
    ])('keeps new input before and after the first current report (own=$ownSelectedMachine, reply=$reply)', async ({ ownSelectedMachine, reply }) => {
        const f = await fixture({ ownSelectedMachine });
        await db.machine.update({ where: { id: f.selectedMachine.id }, data: {
            operationProtocolCapabilities: Prisma.DbNull, operationProtocolCapabilitiesRevision: null,
            installationXWingPublicKey: new Uint8Array(1216).fill(7),
        } });
        const replyIntent = { mode: 'wait' } as const;
        const content = protectedContent(reply ? { replyIntent } : {}).content;
        await withAuthenticatedTestApp(sessionPendingRoutes, async app => {
            const post = (localId: string) => app.inject({
                method: 'POST', url: `/v2/sessions/${f.session.id}/pending`, headers: { 'x-test-user-id': f.requester.id },
                payload: { localId, targetMachineId: f.selectedMachine.id, content, requestedAction: f.input.requestedAction,
                    resumeWhenAvailable: true, ...(reply ? { reply: replyIntent } : {}) },
            });
            const expectRetained = async (localId: string) => {
                const response = await post(localId);
                expect(response.statusCode, response.body).toBe(200);
                expect(response.json()).toMatchObject({ pending: { localId } });
                const pending = await db.sessionPendingMessage.findFirstOrThrow({ where: { sessionId: f.session.id, localId } });
                if (reply) expect(pending.replyProgress).toMatchObject({ mode: 'wait' });
                else expect(pending.replyProgress).toBeNull();
            };
            await expectRetained(f.input.localId);
            expect(await loadPendingActivationPublication(f.session.id)).toMatchObject({ status: 'waiting', admittedTarget: f.target });
            await db.machine.update({ where: { id: f.selectedMachine.id }, data: {
                operationProtocolCapabilities: { sessionInputAdmission: { protocolVersions: [1, 2, 3] } },
                operationProtocolCapabilitiesRevision: 1,
            } });
            await expectRetained(randomUUID());
            await db.machine.update({ where: { id: f.selectedMachine.id }, data: {
                operationProtocolCapabilities: { sessionInputAdmission: { protocolVersions: [2, 3] } }, operationProtocolCapabilitiesRevision: 2,
            } });
            const refusedId = randomUUID();
            const refused = await post(refusedId);
            expect(refused.json()).toMatchObject({ code: 'session_input_target_update_required' });
            expect(await db.sessionPendingMessage.findFirst({ where: { sessionId: f.session.id, localId: refusedId } })).toBeNull();
        });
    });

    it.each([
        { computer: 'starting', says: 'nothing', change: {}, starts: true },
        { computer: 'starting', says: 'that it only waits', change: { resumeWhenAvailable: false }, starts: false },
        { computer: 'starting', says: 'nothing, as an automation', change: { authority: 'account_automation' as const }, starts: false },
        { computer: 'starting', says: 'that it is a note for the next turn', change: { nextTurnNote: 'file_review_note.v1' as const }, starts: false },
        { computer: 'known', says: 'nothing', change: {}, starts: false },
    ])('asks a $computer computer to start a stopped Session for a queued message: $starts, when its sender says $says', async ({ computer, change, starts }) => {
        const f = await fixture();
        if (computer === 'starting') await db.machine.update({ where: { id: f.selectedMachine.id }, data: { operationProtocolCapabilities: Prisma.DbNull,
            operationProtocolCapabilitiesRevision: null, installationXWingPublicKey: new Uint8Array(1216).fill(7) } });
        const otherSession = await db.session.create({ data: { accountId: f.requester.id, tag: randomUUID(), metadata: '{}', encryptionMode: 'plain', active: false } });
        expect(await inTx(tx => createSessionMachineAccessKeyInTx(tx, { accountId: f.requester.id, sessionId: otherSession.id,
            machineId: f.selectedMachine.id, data: 'private-key-ciphertext' }))).toMatchObject({ ok: true });
        const { authority, ...input } = { authority: 'present_user' as const, ...change };
        expect(await enqueuePendingMessage({ ...f.input, requestedAction: { v: 1, kind: 'enqueue' }, ...input,
            authentication: { ...f.input.authentication, authority } })).toMatchObject({ ok: true, didWrite: true, pendingCount: 1 });
        expect((await db.session.findUniqueOrThrow({ where: { id: f.session.id } })))
            .toMatchObject(starts ? { pendingActivationRequestId: f.input.localId, pendingActivationStatus: 'waiting' }
                : { pendingActivationRequestId: null, pendingActivationStatus: null });
        expect(await db.session.findUniqueOrThrow({ where: { id: otherSession.id } })).toMatchObject({ pendingActivationRequestId: null });
    });

    it('publishes an accepted activation from one decision of its current target', async () => {
        const f = await fixture();
        const result = await enqueuePendingMessage(f.input);
        if (!result.ok || !('activationTarget' in result) || !result.activationTarget) throw new Error('Missing accepted activation');
        // Prisma's tracing helper is the client's own instrumentation boundary: every client operation passes it.
        const operations: string[] = [];
        const instrumented = globalThis as { PRISMA_INSTRUMENTATION?: unknown };
        const previous = instrumented.PRISMA_INSTRUMENTATION;
        const selectedSocket = createFakeSocket();
        const connection: ClientConnection = { connectionType: 'machine-scoped', userId: f.custodian.id,
            machineId: f.selectedMachine.id, socket: selectedSocket as unknown as Socket };
        eventRouter.addConnection(connection.userId, connection);
        instrumented.PRISMA_INSTRUMENTATION = { helper: {
            isEnabled: () => false, getTraceParent: () => '00-10-10-00', dispatchEngineSpans: () => undefined, getActiveContext: () => undefined,
            runInChildSpan: (options: { name?: string; attributes?: { name?: string } } | string, callback: () => unknown) => {
                if (typeof options === 'object' && options.name === 'operation') operations.push(options.attributes?.name ?? '?');
                return callback();
            },
        } };
        try {
            await emitPendingChanged({ sessionId: f.session.id, changedByAccountId: f.requester.id,
                pendingCount: result.pendingCount, pendingVersion: result.pendingVersion,
                recipientCursors: result.recipientCursors, activationTarget: result.activationTarget });
        } finally {
            instrumented.PRISMA_INSTRUMENTATION = previous;
            eventRouter.removeConnection(connection.userId, connection);
        }
        expect(selectedSocket.emit).toHaveBeenCalledWith('ephemeral', expect.objectContaining({
            type: 'pending-activation-requested', target: f.target, requestId: f.input.localId }));
        // Each decision of the target reads its exact AccessKey binding once (the Machine grant currentness).
        expect(operations.filter(name => name === 'AccessKey.findMany')).toHaveLength(1);
    });

    it('preserves explicit same-owner uninstalled predecessor placement without manufacturing an admitted target', async () => {
        const account = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
        const session = await db.session.create({ data: { accountId: account.id, tag: randomUUID(), metadata: '{}', encryptionMode: 'plain', active: false } });
        const machine = await db.machine.create({ data: { id: randomUUID(), accountId: account.id, metadata: '{}' } });
        await db.accessKey.create({ data: { accountId: account.id, sessionId: session.id, machineId: machine.id, data: 'legacy-own-key' } });
        const input = { actorUserId: account.id, authentication: createPresentUserSessionAccessAuthentication(), sessionId: session.id,
            localId: randomUUID(), targetMachineId: machine.id, requestedAction: { v: 1, kind: 'send_now' },
            content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'predecessor-owned-input' } } } } as const;
        expect(await enqueuePendingMessage(input)).toMatchObject({ ok: true });
        const row = await db.sessionPendingMessage.findUniqueOrThrow({ where: { sessionId_localId: { sessionId: session.id, localId: input.localId } } });
        expect(row.inputAdmissionReceipt).not.toHaveProperty('admittedTarget');
        expect(await loadPendingActivationPublication(session.id)).not.toHaveProperty('admittedTarget');
        await db.machine.update({ where: { id: machine.id }, data: { installationId: randomUUID(),
            metadata: encodePlainMachineStoredContent({ host: 'host', platform: 'linux', happyCliVersion: 'test', homeDir: '/home/test', happyHomeDir: '/home/test/.happier' }),
            dataEncryptionKey: new Uint8Array(Buffer.from(MACHINE_PLAIN_DATA_KEY_MARKER, 'base64')) } });
        expect(await enqueuePendingMessage({ ...input, localId: randomUUID() })).toMatchObject({ ok: false,
            admissionRejectionCode: 'session_input_target_update_required' });
    });

    it.each(['grant', 'installation', 'requester', 'home'] as const)('never retargets retained input after %s currentness loss', async loss => {
        const f = await fixture();
        const accepted = await enqueuePendingMessage(f.input);
        expect(accepted).toMatchObject({ ok: true });
        if (!accepted.ok || !('activationTarget' in accepted) || !accepted.activationTarget) throw new Error('Missing accepted target');
        if (loss === 'grant') await inTx(tx => removeMachineAccessGrantInTx(tx, { actorAccountId: f.custodian.id,
            machineId: f.selectedMachine.id, principal: { kind: 'account', accountId: f.requester.id } }));
        if (loss === 'installation') await db.machine.update({ where: { id: f.selectedMachine.id }, data: { installationId: randomUUID() } });
        if (loss === 'requester') await db.account.update({ where: { id: f.requester.id }, data: { status: 'suspended' } });
        if (loss === 'home') process.env.HAPPIER_SERVER_IDENTITY_ID = 'srv_11234567890123456789012345678901';
        expect(await inTx(tx => armPendingActivationAuthorizationInTx({ tx, sessionId: f.session.id, requestId: f.input.localId,
            currentAccess: { accountId: f.requester.id, sessionId: f.session.id, level: 'owner' } }))).toBeUndefined();
        expect(await loadPendingActivationPublication(f.session.id)).not.toHaveProperty('admittedTarget');
        const row = await db.sessionPendingMessage.findUniqueOrThrow({ where: { sessionId_localId: { sessionId: f.session.id, localId: f.input.localId } } });
        expect(row.inputAdmissionReceipt).toMatchObject({ admittedTarget: f.target });
        expect(row.status).toBe('queued');
        expect(await db.session.findUnique({ where: { id: f.session.id } })).not.toBeNull();
        const socket = createFakeSocket();
        const connection: ClientConnection = { connectionType: 'machine-scoped', userId: f.custodian.id,
            machineId: f.selectedMachine.id, socket: socket as unknown as Socket };
        eventRouter.addConnection(connection.userId, connection);
        try {
            await emitPendingActivationHint({ sessionId: f.session.id, changedByAccountId: f.requester.id,
                pendingCount: accepted.pendingCount, pendingVersion: accepted.pendingVersion,
                recipientCursors: accepted.recipientCursors, activationTarget: accepted.activationTarget });
            expect(socket.emit).not.toHaveBeenCalled();
        } finally { eventRouter.removeConnection(connection.userId, connection); }
    });

    it('does not let another usable requester tuple materialize the selected input', async () => {
        const f = await fixture();
        expect(await enqueuePendingMessage(f.input)).toMatchObject({ ok: true });
        const socket = createFakeSocket() as unknown as Socket;
        const presence = createSessionPublisherPresence();
        const binding = { accountId: f.requester.id, sessionId: f.session.id, machineId: f.otherMachine.id };
        const registration = await presence.registerPublisher({ socket, binding, completeActivitySnapshot: { state: 'idle', activeCount: 0 } });
        if (registration.status !== 'registered') throw new Error('Missing real publisher');
        expect(await materializeNextPendingMessage({ actorUserId: f.requester.id, sessionId: f.session.id,
            deliveryState: 'provider', deliveryTiming: 'after_foreground_ready', foregroundState: 'ready',
            publisherAuthority: { ...binding, committedFence: registration.committedFence } })).toMatchObject({ ok: false, error: 'forbidden' });
        expect((await db.sessionPendingMessage.findUniqueOrThrow({ where: { sessionId_localId: { sessionId: f.session.id, localId: f.input.localId } } })).deliveryState).toBeNull();
        const selectedBinding = { ...binding, machineId: f.selectedMachine.id };
        const selected = await presence.registerPublisher({ socket: createFakeSocket() as unknown as Socket,
            binding: selectedBinding, completeActivitySnapshot: { state: 'idle', activeCount: 0 } });
        if (selected.status !== 'registered') throw new Error('Missing selected publisher');
        expect(await materializeNextPendingMessage({ actorUserId: f.requester.id, sessionId: f.session.id,
            deliveryState: 'provider', deliveryTiming: 'after_foreground_ready', foregroundState: 'ready',
            publisherAuthority: { ...selectedBinding, committedFence: selected.committedFence } })).toMatchObject({ ok: true, didMaterialize: true });
        const otherCurrent = await presence.registerPublisher({ socket: createFakeSocket() as unknown as Socket,
            binding, completeActivitySnapshot: { state: 'idle', activeCount: 0 } });
        if (otherCurrent.status !== 'registered') throw new Error('Missing other current publisher');
        expect(await resolveAcceptedPendingDelivery({ actorUserId: f.requester.id, sessionId: f.session.id,
            localId: f.input.localId, publisherAuthority: { ...binding, committedFence: otherCurrent.committedFence } }))
            .toMatchObject({ ok: false, error: 'forbidden' });
    });

    it.each(['before materialization', 'after materialization'] as const)(
        'starts no turn for a withdrawn guest, settles an already started one and refuses a fresh input (withdrawn %s)', async withdrawal => {
        const f = await fixture();
        const protectedInput = protectedContent();
        const input = { ...f.input, content: protectedInput.content };
        expect(await enqueuePendingMessage(input)).toMatchObject({ ok: true });
        const finalContent = protectedInput.finalContent(await admittedReceipt(f.session.id, input.localId));
        const binding = { accountId: f.requester.id, sessionId: f.session.id, machineId: f.selectedMachine.id };
        const presence = createSessionPublisherPresence();
        const registered = await presence.registerPublisher({ socket: createFakeSocket() as unknown as Socket,
            binding, completeActivitySnapshot: { state: 'idle', activeCount: 0 } });
        if (registered.status !== 'registered') throw new Error('Expected the selected publisher to be admitted');
        const publisherAuthority = { ...binding, committedFence: registered.committedFence };
        const withdraw = async () => {
            expect(await inTx(tx => removeMachineAccessGrantInTx(tx, { actorAccountId: f.custodian.id,
                machineId: f.selectedMachine.id, principal: { kind: 'account', accountId: f.requester.id } })))
                .toMatchObject({ kind: 'removed' });
            await db.machine.update({ where: { id: f.selectedMachine.id }, data: {
                operationProtocolCapabilities: {}, operationProtocolCapabilitiesRevision: null,
            } });
        };
        const materialize = () => materializeNextPendingMessage({ actorUserId: f.requester.id, sessionId: f.session.id,
            deliveryState: 'provider', deliveryTiming: 'after_foreground_ready', foregroundState: 'ready', publisherAuthority });
        if (withdrawal === 'before materialization') {
            await withdraw();
            expect(await materialize()).toMatchObject({ ok: true, didMaterialize: false, pendingCount: 1, pendingBlockedCount: 1 });
            // The person keeps the words; nothing reaches the Agent.
            expect(await db.sessionPendingMessage.findUniqueOrThrow({ where: { sessionId_localId: { sessionId: f.session.id, localId: input.localId } } }))
                .toMatchObject({ status: 'queued', deliveryState: 'blocked', deliveryBlockedReason: 'host_retired_before_dispatch' });
            expect(await db.sessionMessage.count({ where: { sessionId: f.session.id } })).toBe(0);
            expect(await enqueuePendingMessage({ ...f.input, localId: randomUUID() })).toMatchObject({ ok: false });
            return;
        }
        expect(await materialize()).toMatchObject({ ok: true, didMaterialize: true });
        await withdraw();
        expect(await settlePendingInputAdmission({ actorUserId: f.requester.id, sessionId: f.session.id,
            localId: input.localId, publisherAuthority, decision: { kind: 'admit', finalContent } }))
            .toMatchObject({ ok: true, result: { status: 'accepted', localId: input.localId } });
        const settle = () => resolveAcceptedPendingDelivery({ actorUserId: f.requester.id, sessionId: f.session.id,
            localId: f.input.localId, publisherAuthority });
        expect(await settle()).toMatchObject({ ok: true, didResolve: true });
        expect(await settle()).toMatchObject({ ok: true, didResolve: false });
        expect(await db.sessionMessage.count({ where: { sessionId: f.session.id, localId: f.input.localId } })).toBe(1);
        expect(await db.sessionPendingMessage.count({ where: { sessionId: f.session.id, localId: f.input.localId } })).toBe(0);
        expect(await enqueuePendingMessage({ ...f.input, localId: randomUUID() })).toMatchObject({ ok: false });
    });

    it('refuses settlement by a replacement installation of the admitted publisher', async () => {
        const f = await fixture();
        expect(await enqueuePendingMessage(f.input)).toMatchObject({ ok: true });
        const binding = { accountId: f.requester.id, sessionId: f.session.id, machineId: f.selectedMachine.id };
        const registered = await createSessionPublisherPresence().registerPublisher({ socket: createFakeSocket() as unknown as Socket,
            binding, completeActivitySnapshot: { state: 'idle', activeCount: 0 } });
        if (registered.status !== 'registered') throw new Error('Expected the selected publisher to be admitted');
        const publisherAuthority = { ...binding, committedFence: registered.committedFence };
        expect(await materializeNextPendingMessage({ actorUserId: f.requester.id, sessionId: f.session.id,
            deliveryState: 'provider', deliveryTiming: 'after_foreground_ready', foregroundState: 'ready', publisherAuthority }))
            .toMatchObject({ ok: true, didMaterialize: true });
        await db.machine.update({ where: { id: f.selectedMachine.id }, data: { installationId: randomUUID() } });
        expect(await resolveAcceptedPendingDelivery({ actorUserId: f.requester.id, sessionId: f.session.id,
            localId: f.input.localId, publisherAuthority })).toMatchObject({ ok: false, error: 'forbidden' });
        expect(await db.sessionPendingMessage.count({ where: { sessionId: f.session.id, localId: f.input.localId } })).toBe(1);
    });

    it('settles an admitted human ask after its target share is withdrawn and refuses a new ask', async () => {
        const f = await fixture();
        const human = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
        const source = await db.session.create({ data: { accountId: human.id, tag: randomUUID(), metadata: '{}', encryptionMode: 'plain' } });
        await db.sessionGrant.create({ data: { principalKind: 'account', sessionId: f.session.id, createdByAccountId: f.requester.id,
            accountId: human.id, accessLevel: 'edit' } });
        const reply = { mode: 'return', humanOrigin: { sessionId: source.id } } as const;
        await db.machine.update({ where: { id: f.selectedMachine.id }, data: { operationProtocolCapabilities: {
            sessionInputAdmission: { protocolVersions: [1, 2] }, sessionMessageReply: { protocolVersions: [1] },
        } } });
        const protectedInput = protectedContent({ replyIntent: reply });
        const input = { ...f.input, actorUserId: human.id, reply, content: protectedInput.content };
        expect(await enqueuePendingMessage(input)).toMatchObject({ ok: true });
        const finalContent = protectedInput.finalContent(await admittedReceipt(f.session.id, input.localId));
        const binding = { accountId: f.requester.id, sessionId: f.session.id, machineId: f.selectedMachine.id };
        const registered = await createSessionPublisherPresence().registerPublisher({ socket: createFakeSocket() as unknown as Socket,
            binding, completeActivitySnapshot: { state: 'idle', activeCount: 0 } });
        if (registered.status !== 'registered') throw new Error('Expected the selected publisher to be admitted');
        const publisherAuthority = { ...binding, committedFence: registered.committedFence };
        expect(await materializeNextPendingMessage({ actorUserId: f.requester.id, sessionId: f.session.id,
            deliveryState: 'provider', deliveryTiming: 'after_foreground_ready', foregroundState: 'ready', publisherAuthority }))
            .toMatchObject({ ok: true, didMaterialize: true });
        await db.sessionGrant.deleteMany({ where: { principalKind: 'account', sessionId: f.session.id, accountId: human.id } });
        expect(await settlePendingInputAdmission({ actorUserId: f.requester.id, sessionId: f.session.id,
            localId: input.localId, publisherAuthority,
            decision: { kind: 'admit', finalContent, validation: { reply } } }))
            .toMatchObject({ ok: true, result: { status: 'accepted', localId: input.localId } });
        expect(await enqueuePendingMessage({ ...input, localId: randomUUID() })).toMatchObject({ ok: false });
    });

    it.each([['kept', 'wake'], ['removed', 'wake'], ['removed', 'next_turn']] as const)(
        'reconciles a stopped receiver’s claimed Follow after its route is %s (claimed %s)', async (route, claimed) => {
        const f = await fixture();
        const source = await db.session.create({ data: { accountId: f.requester.id, tag: randomUUID(), metadata: '{}', encryptionMode: 'plain' } });
        const authentication = createPresentUserSessionAccessAuthentication();
        const stopped = writeSessionExplicitStopV1ToMetadata({}, {
            v: 1, cause: 'explicit_stop', requestId: 'receiver-stop', requestedAtMs: Date.now(),
        });
        await db.session.update({ where: { id: f.session.id }, data: { metadata: JSON.stringify(stopped) } });
        const follow = { accountId: f.requester.id, sourceSessionId: source.id, destinationSessionId: f.session.id, authentication };
        expect(await setSessionFollowSource({ ...follow, policy: { preset: 'everything' } })).toMatchObject({ ok: true });
        const terminalAt = BigInt(Date.now());
        const sourceTurn = { id: randomUUID(), status: 'completed' } as const;
        await db.sessionTurn.create({ data: { sessionId: source.id, turnId: sourceTurn.id, status: sourceTurn.status,
            startedAt: terminalAt, updatedAt: terminalAt, terminalAt } });
        await db.session.update({ where: { id: source.id }, data: { latestTurnId: sourceTurn.id, latestTurnStatus: sourceTurn.status } });
        const occurrences = [];
        for (const [seq, kind, delivery] of [[1, 'update_posted', 'wake'], [2, 'message', 'next_turn']] as const) {
            const sourceMessage = { seq, localId: randomUUID() };
            await db.sessionMessage.create({ data: { sessionId: source.id, ...sourceMessage, messageRole: 'agent',
                content: { t: 'plain', v: { role: 'agent', content: { type: 'text', text: 'source update' } } } } });
            await db.session.update({ where: { id: source.id }, data: { seq } });
            occurrences.push({ delivery, original: { sourceSessionId: source.id, sourceMessage }, event: { kind } });
        }
        occurrences.push({ delivery: 'wake', original: { sourceSessionId: source.id, sourceTurn }, event: { kind: 'finished' } });
        occurrences.sort((left, right) => Number(right.delivery === claimed) - Number(left.delivery === claimed));
        const originals: { localId: string; delivery: 'wake' | 'next_turn'; finalContent: ReturnType<ReturnType<typeof protectedContent>['finalContent']> }[] = [];
        for (const occurrence of occurrences) {
            const followDeliveryV1 = SessionFollowInputV1Schema.parse({ v: 1, ...occurrence });
            const protectedInput = protectedContent({ followDeliveryV1 });
            const localId = deriveSessionFollowInputLocalIdV1({ destinationSessionId: f.session.id, original: followDeliveryV1.original });
            expect(await enqueuePendingMessage({ ...f.input, localId, followDeliveryV1,
                requestedAction: { v: 1, kind: 'enqueue' }, followRelations: [{ relation: 'follower' }],
                content: protectedInput.content })).toMatchObject({ ok: true });
            originals.push({ localId, delivery: followDeliveryV1.delivery,
                finalContent: protectedInput.finalContent(await admittedReceipt(f.session.id, localId)) });
        }
        const laterInput = { ...f.input, localId: randomUUID(), requestedAction: { v: 1, kind: 'enqueue' } as const };
        expect(await enqueuePendingMessage(laterInput)).toMatchObject({ ok: true });
        await db.session.update({ where: { id: f.session.id }, data: {
            metadata: JSON.stringify(clearSessionExplicitStopV1FromMetadata(stopped, 'receiver-stop')),
        } });
        const binding = { accountId: f.requester.id, sessionId: f.session.id, machineId: f.selectedMachine.id };
        const registered = await createSessionPublisherPresence().registerPublisher({ socket: createFakeSocket() as unknown as Socket,
            binding, completeActivitySnapshot: { state: 'idle', activeCount: 0 } });
        if (registered.status !== 'registered') throw new Error('Expected the selected publisher to be admitted');
        const publisherAuthority = { ...binding, committedFence: registered.committedFence };
        const materialize = () => materializeNextPendingMessage({ actorUserId: f.requester.id, sessionId: f.session.id,
            deliveryState: 'provider', deliveryTiming: 'after_foreground_ready', foregroundState: 'ready', publisherAuthority });
        const reconcile = (input: { localId: string; finalContent: (typeof originals)[number]['finalContent'] }) =>
            settlePendingInputAdmission({ actorUserId: f.requester.id, sessionId: f.session.id,
                localId: input.localId, publisherAuthority, decision: { kind: 'admit', finalContent: input.finalContent } });
        const accepted = (localId: string) => resolveAcceptedPendingDelivery({ actorUserId: f.requester.id,
            sessionId: f.session.id, localId, publisherAuthority });
        const cancellation = { ok: true, result: { status: 'rejected', code: 'session_input_cancelled' } };
        // The first original is claimed; removing the route withdraws the ones still waiting at once.
        expect(await materialize()).toMatchObject({ ok: true, didMaterialize: true, message: { localId: originals[0]?.localId } });
        if (route === 'removed') {
            expect(await removeSessionFollowSource(follow)).toEqual({ ok: true, value: { changed: true } });
            for (const waiting of originals.slice(1)) {
                expect(await db.sessionPendingMessage.findUniqueOrThrow({ where: { sessionId_localId: {
                    sessionId: f.session.id, localId: waiting.localId,
                } } })).toMatchObject({ status: 'discarded', discardedReason: 'session_input_cancelled' });
            }
        }
        for (const original of originals.slice(0, 1)) {
            const admitted = await reconcile(original);
            if (route === 'kept' || original.delivery === 'wake') {
                expect(admitted).toMatchObject({ ok: true, result: { status: 'accepted', localId: original.localId } });
            } else {
                expect(admitted).toMatchObject(cancellation);
            }
            if (route === 'kept') {
                expect(await reconcile(original)).toMatchObject({ ok: true, result: { status: 'alreadyAccepted', localId: original.localId } });
                return;
            }
            expect(await reconcile(original)).toMatchObject({ ...cancellation, pendingCount: 1 });
            const row = await db.sessionPendingMessage.findUniqueOrThrow({ where: { sessionId_localId: {
                sessionId: f.session.id, localId: original.localId,
            } } });
            expect(row).toMatchObject({ status: 'discarded', discardedReason: 'session_input_cancelled' });
            expect(await reconcile(original)).toMatchObject({ ...cancellation, pendingCount: 1 });
            const replayedRow = await db.sessionPendingMessage.findUniqueOrThrow({ where: { sessionId_localId: {
                sessionId: f.session.id, localId: original.localId,
            } } });
            expect(replayedRow.updatedAt).toEqual(row.updatedAt);
        }
        expect(await materialize()).toMatchObject({ ok: true, didMaterialize: true, message: { localId: laterInput.localId } });
        expect(await accepted(laterInput.localId)).toMatchObject({ ok: true, didResolve: true });
        expect(await accepted(laterInput.localId)).toMatchObject({ ok: true, didResolve: false });
        expect(await materialize()).toMatchObject({ ok: true, didMaterialize: false, pendingCount: 0 });
        expect(await db.sessionMessage.count({ where: { sessionId: f.session.id, localId: laterInput.localId } })).toBe(1);
    });

    it.each(['continuation_if_no_queued_user_input', 'queued_user_input_only'] as const)(
        'starts a stopped Session for the message that waited through its limit, and never for a person who could not start it (%s)', async deliveryMode => {
        const f = await fixture();
        const guest = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
        await db.sessionGrant.create({ data: { principalKind: 'account', sessionId: f.session.id, createdByAccountId: f.requester.id,
            accountId: guest.id, accessLevel: 'edit' } });
        const publishWait = (intentRevision: number, wait: Parameters<typeof publishSessionUsageLimitWaitInTx>[1]['wait']) => inTx(tx => publishSessionUsageLimitWaitInTx(tx, {
            sessionId: f.session.id, accountId: f.requester.id, archived: false, intentRevision, wait }));
        // Both messages arrive while the runner is alive, so neither asks for a start. Then the runner is lost.
        await db.session.update({ where: { id: f.session.id }, data: { active: true } });
        await inTx(tx => writeSessionRuntimeActivityProjectionInTx({ tx, sessionId: f.session.id, state: 'idle', activeCount: 0 }));
        await publishWait(1, { status: 'armed', dueAtMs: Date.now() + 60_000 });
        const waiting = { ...f.input, requestedAction: { v: 1, kind: 'enqueue' } } as const;
        const guestLocalId = randomUUID();
        expect(await enqueuePendingMessage({ ...waiting, actorUserId: guest.id, localId: guestLocalId })).toMatchObject({ ok: true });
        await db.session.update({ where: { id: f.session.id }, data: { active: false } });
        const custodianSocket = createFakeSocket();
        const connection: ClientConnection = { connectionType: 'machine-scoped', userId: f.custodian.id, machineId: f.selectedMachine.id,
            socket: custodianSocket as unknown as Socket };
        const hints = () => vi.mocked(custodianSocket.emit).mock.calls.filter(([, payload]) =>
            (payload as { type?: string } | undefined)?.type === 'pending-activation-requested').map(([, payload]) => payload);
        eventRouter.addConnection(connection.userId, connection);
        try {
            await withAuthenticatedTestApp(sessionPendingRoutes, async app => {
                const continueAfterReset = async (callerId = f.requester.id) => {
                    const response = await app.inject({ method: 'POST', url: `/v2/sessions/${f.session.id}/pending`,
                        headers: { 'x-test-user-id': callerId }, payload: { localId: `connected-service-continuation:${randomUUID()}`,
                            content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'continue' } } }, messageRole: 'user',
                            deliveryMode, requestedAction: { v: 1, kind: 'send_now' } } });
                    expect(response.json()).toMatchObject({ suppressed: true });
                };
                if (deliveryMode === 'queued_user_input_only') {
                    // Nothing waits, and the person wants no prompt of their own after a limit.
                    await db.sessionPendingMessage.updateMany({ where: { sessionId: f.session.id }, data: { status: 'discarded' } });
                    await continueAfterReset();
                    expect(await db.sessionPendingMessage.count({ where: { sessionId: f.session.id, status: 'queued' } })).toBe(0);
                    await db.sessionPendingMessage.updateMany({ where: { sessionId: f.session.id }, data: { status: 'queued' } });
                }
                await continueAfterReset();
                expect(hints()).toEqual([]);
                await db.session.update({ where: { id: f.session.id }, data: { active: true } });
                expect(await enqueuePendingMessage(waiting)).toMatchObject({ ok: true });
                await continueAfterReset();
                // A runner that is alive takes the message itself.
                expect(hints()).toEqual([]);
                await db.session.update({ where: { id: f.session.id }, data: { active: false } });
                // Asking on behalf of the owner's message doesn't let a guest start the owner's Session.
                await continueAfterReset(guest.id);
                expect(hints()).toEqual([]);
                await continueAfterReset();
                expect(hints()).toEqual([expect.objectContaining({ target: f.target, requestId: f.input.localId })]);
                await continueAfterReset();
                expect(hints()).toHaveLength(1);
            });
        } finally { eventRouter.removeConnection(connection.userId, connection); }
        await publishWait(2, { status: 'cleared', dueAtMs: null });
        const binding = { accountId: f.requester.id, sessionId: f.session.id, machineId: f.selectedMachine.id };
        const registered = await createSessionPublisherPresence().registerPublisher({ socket: createFakeSocket() as unknown as Socket,
            binding, completeActivitySnapshot: { state: 'idle', activeCount: 0 } });
        if (registered.status !== 'registered') throw new Error('Expected the selected publisher to be admitted');
        const publisherAuthority = { ...binding, committedFence: registered.committedFence };
        const materialize = () => materializeNextPendingMessage({ actorUserId: f.requester.id, sessionId: f.session.id,
            deliveryState: 'provider', deliveryTiming: 'after_foreground_ready', foregroundState: 'ready', publisherAuthority });
        const delivered: string[] = [];
        for (let attempt = 0; attempt < 3; attempt += 1) {
            const next = await materialize();
            if (!next.ok || !next.didMaterialize || !next.message?.localId) break;
            delivered.push(next.message.localId);
            expect(await resolveAcceptedPendingDelivery({ actorUserId: f.requester.id, sessionId: f.session.id,
                localId: next.message.localId, publisherAuthority })).toMatchObject({ ok: true, didResolve: true });
        }
        expect(delivered).toEqual([guestLocalId, f.input.localId]);
    });

    it('keeps target-less predecessor input from becoming foreign publisher authority', async () => {
        const f = await fixture();
        const { targetMachineId: _selectedTarget, ...legacyInput } = f.input;
        expect(await enqueuePendingMessage(legacyInput)).toMatchObject({ ok: true });
        const presence = createSessionPublisherPresence();
        const binding = { accountId: f.requester.id, sessionId: f.session.id, machineId: f.selectedMachine.id };
        const registered = await presence.registerPublisher({ socket: createFakeSocket() as unknown as Socket,
            binding, completeActivitySnapshot: { state: 'idle', activeCount: 0 } });
        if (registered.status !== 'registered') throw new Error('Missing real publisher');
        expect(await materializeNextPendingMessage({ actorUserId: f.requester.id, sessionId: f.session.id,
            deliveryState: 'provider', deliveryTiming: 'after_foreground_ready', foregroundState: 'ready',
            publisherAuthority: { ...binding, committedFence: registered.committedFence } }))
            .toMatchObject({ ok: false, error: 'forbidden' });
        expect((await db.sessionPendingMessage.findUniqueOrThrow({ where: { sessionId_localId: {
            sessionId: f.session.id, localId: f.input.localId } } })).deliveryState).toBeNull();
        const ownedSession = await db.session.create({ data: { accountId: f.custodian.id, tag: randomUUID(),
            metadata: '{}', encryptionMode: 'plain', active: false } });
        const ownBinding = { accountId: f.custodian.id, sessionId: ownedSession.id, machineId: f.selectedMachine.id };
        expect(await inTx(tx => createSessionMachineAccessKeyInTx(tx, { ...ownBinding, data: 'owned-current-key' }))).toMatchObject({ ok: true });
        expect(await enqueuePendingMessage({ ...legacyInput, actorUserId: f.custodian.id, sessionId: ownedSession.id,
            localId: randomUUID() })).toMatchObject({ ok: true });
        const ownerPublisher = await presence.registerPublisher({ socket: createFakeSocket() as unknown as Socket,
            binding: ownBinding, completeActivitySnapshot: { state: 'idle', activeCount: 0 } });
        if (ownerPublisher.status !== 'registered') throw new Error('Missing released owner publisher');
        expect(await materializeNextPendingMessage({ actorUserId: f.custodian.id, sessionId: ownedSession.id,
            deliveryState: 'provider', deliveryTiming: 'after_foreground_ready', foregroundState: 'ready',
            publisherAuthority: { ...ownBinding, committedFence: ownerPublisher.committedFence } }))
            .toMatchObject({ ok: true, didMaterialize: true });
    });
});
