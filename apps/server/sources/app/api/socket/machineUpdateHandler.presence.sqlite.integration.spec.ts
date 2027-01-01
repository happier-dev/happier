import { createHash, randomUUID } from 'node:crypto';
import { Redis } from 'ioredis';
import type { Socket } from 'socket.io';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { decodeBase64 } from 'privacy-kit';
import { encodePlainMachineStoredContent, MACHINE_PLAIN_DATA_KEY_MARKER,
    buildAccountStoredContentCompatibilityHttpHeadersV1, CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION } from '@happier-dev/protocol';

import { auth } from '@/app/auth/auth';
import { getOrCreateServerIdentityId } from '@/app/serverIdentity/serverIdentity';
import { computeExternalActionRequestEnvelopeDigestV1 } from '@happier-dev/protocol/actions/externalActionExecutionAuthorization';
import { setAccountStatusInTx } from '@/app/home/governance/accountLifecycle';
import { eventRouter } from '@/app/events/connectionEventRouter';
import type { ClientConnection } from '@/app/events/eventPayloadTypes';
import { removeMachineAccessGrantInTx } from '@/app/machines/machineAccess';
import { updateMachineInstallationIdentityInTx } from '@/app/machines/installationIdentityUpdate';
import { revokeMachineInTx } from '@/app/machines/machineMutations';
import { setEligibleMachineAccessGrantInTx as setMachineAccessGrantInTx } from '@/testkit/machineAccessGrant.testkit';
import { markMachinePresenceInactive, persistMachinePresence } from '@/app/presence/persistMachinePresence';
import { recordMachineAliveInTx } from '@/app/presence/presenceRecorder';
import { createMachinePresenceDeadlineOwner, createSessionPresenceDeadlineOwner, startLocalMachinePresenceTimeout, stopLocalMachinePresenceTimeout } from '@/app/presence/timeout';
import { createSessionPublisherPresence } from '@/app/presence/sessionPublisherPresence';
import { db } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import { TransactionDeadlineExceededError } from '@/storage/transactionErrors';
import { createDeferred } from '@/testkit/createDeferred';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { observeSqliteRequests } from '@/testkit/observeSqliteRequests';
import { createFakeSocket, getSocketHandler } from '../testkit/socketHarness';
import { VERIFIED_MACHINE_INSTALLATION_ID_SOCKET_DATA_KEY } from './machineSocketInstallationProof';
import { machineUpdateHandler, observeMachineAliveFromSocket } from './machineUpdateHandler';
import { isMachineScopedSocketAdmissionCurrent, reconfirmMachineScopedSocketAdmissions } from './machinePublication';
import { machinesRoutes } from '../routes/machines/machinesRoutes';
import { withAuthenticatedTestApp } from '../testkit/sqliteFastify';
import { ScmDiffSummaryResultRevisionHintSchema } from '@happier-dev/protocol/scm/diffSummaryResult';
import { EXECUTION_RUN_MACHINE_TRANSCRIPT_UPDATED_TYPE_V1 } from '@happier-dev/protocol/execution/runs/activityV1';
import { evaluateAccountStoredContentSocketCompatibility, writeAccountStoredContentCompatibilityForSocket } from '@/app/clientCompatibility/accountStoredContentCompatibility';
import * as logging from '@/utils/logging/log';
import { resolveRedisAdapterValidationRedisUrl } from '../../../../scripts/resolveRedisAdapterValidationRedisUrl';
import { startPresenceRedisWorker } from '@/app/presence/presenceRedisQueue';
import { encodeAutomationRunCause } from '@/app/automations/automationRunCauseCodec';
import { subscribeHostedPresetWake } from '@/app/automations/automationScheduleWake';
import { AutomationRunCauseSchema } from '@happier-dev/protocol';

const redisBoundary = vi.hoisted(() => ({ client: null as Redis | null }));
vi.mock('@/storage/redis/redis', () => ({
    // Separate test cases represent separate server processes, each with its
    // own real isolated Redis transport rather than the module singleton.
    getRedisClient: () => {
        if (!redisBoundary.client) throw new Error('Redis test transport not initialized');
        return redisBoundary.client;
    },
}));

describe('Machine presence through current C41 recipients (real SQLite)', () => {
    let harness: LightSqliteHarness;
    let redisMemory: Awaited<ReturnType<typeof resolveRedisAdapterValidationRedisUrl>>['redisMemory'] = null;
    let redisClient: Redis | null = null;
    beforeEach(() => harness.resetEnv());
    afterEach(async () => {
        await stopLocalMachinePresenceTimeout();
        redisClient?.disconnect();
        redisClient = null;
        redisBoundary.client = null;
        await redisMemory?.stop();
        redisMemory = null;
    });
    beforeAll(async () => {
        harness = await createLightSqliteHarness({ tempDirPrefix: 'happier-machine-presence-audience-', initAuth: true,
            env: { HANDY_MASTER_SECRET: 'machine-presence-audience-secret', AUTH_REQUIRED_LOGIN_PROVIDERS: '', SERVER_ROLE: 'all',
                TZ: 'Europe/Amsterdam', HAPPIER_PRESENCE_MACHINE_TIMEOUT_MS: '60000' } });
    }, 120_000);
    afterAll(async () => { if (harness) await harness.close(); });

    async function createMachine(accountId: string) {
        return await db.machine.create({ data: {
            id: randomUUID(), accountId, installationId: 'presence-installation', active: false,
            metadata: encodePlainMachineStoredContent({ host: 'host', platform: 'linux', happyCliVersion: 'test',
                homeDir: '/home/test', happyHomeDir: '/home/test/.happier' }),
            daemonState: encodePlainMachineStoredContent({ status: 'running' }),
            dataEncryptionKey: decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER),
        } });
    }

    it('replays missed guest Workflow wakes only to the admitted installation on reconnect, without polling or private content', async () => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const guest = await db.account.create({ data: { encryptionMode: 'plain' } });
        const machine = await createMachine(owner.id);
        const other = await createMachine(owner.id);
        const automation = await db.automation.create({ data: { accountId: guest.id, name: 'Guest schedule',
            templateCiphertext: 'private definition', triggers: { create: { kind: 'schedule', scheduleKind: 'interval', everyMs: 60_000 } } },
            select: { id: true, triggers: { select: { id: true } } } });
        const triggerId = automation.triggers[0]!.id;
        const now = new Date();
        const queued = await db.automationRun.create({ data: { accountId: guest.id, linkedAccountId: guest.id, automationId: automation.id,
            ...encodeAutomationRunCause(AutomationRunCauseSchema.parse({ kind: 'trigger', triggerId,
                triggerKind: 'schedule', triggerRevision: 0, occurredAt: now.getTime(),
                occurrenceKey: createHash('sha256').update(randomUUID()).digest('base64url'),
                evidence: { scheduledFor: now.getTime() } })),
            workflowCustodyState: 'pending', state: 'queued', scheduledAt: now, dueAt: now,
            executionInputEnvelope: 'private definition must never be replayed',
            assignments: { create: { machineId: machine.id, admittedMachineInstallationId: machine.installationId } },
        } });
        const running = await db.automationRun.create({ data: { accountId: guest.id, linkedAccountId: guest.id, originKind: 'direct',
            causeKind: null, workflowAcceptedSnapshotEnvelope: 'private accepted snapshot',
            workflowCustodyState: 'pending', state: 'running', scheduledAt: new Date(), dueAt: new Date(),
            assignments: { create: { machineId: machine.id, admittedMachineInstallationId: machine.installationId } },
        } });
        const manual = await db.automationRun.create({ data: { accountId: guest.id, linkedAccountId: guest.id, automationId: automation.id,
            ...encodeAutomationRunCause({ kind: 'manual', invokedAt: now.getTime() }),
            workflowCustodyState: 'pending', state: 'queued', scheduledAt: now, dueAt: now,
            assignments: { create: { machineId: machine.id, admittedMachineInstallationId: machine.installationId } },
        } });
        const terminalPendingId = randomUUID();
        for (const [state, custody, installationId] of [
            ['succeeded', 'pending', machine.installationId],
            ['succeeded', 'settled', machine.installationId],
            ['queued', 'settled', machine.installationId],
            ['queued', 'pending', 'retired-installation'],
        ] as const) await db.automationRun.create({ data: { accountId: guest.id, linkedAccountId: guest.id, originKind: 'direct',
            causeKind: null, workflowAcceptedSnapshotEnvelope: 'private accepted snapshot',
            ...(state === 'succeeded' && custody === 'pending' ? { id: terminalPendingId } : {}),
            workflowCustodyState: custody, state, scheduledAt: new Date(), dueAt: new Date(),
            assignments: { create: { machineId: machine.id, admittedMachineInstallationId: installationId } },
        } });
        const publisher = createFakeSocket({ data: { clientType: 'machine-scoped', machineId: machine.id,
            [VERIFIED_MACHINE_INSTALLATION_ID_SOCKET_DATA_KEY]: machine.installationId } });
        const foreign = createFakeSocket({ data: { clientType: 'machine-scoped', machineId: other.id,
            [VERIFIED_MACHINE_INSTALLATION_ID_SOCKET_DATA_KEY]: other.installationId } });
        const wakes = () => publisher.emit.mock.calls.filter(([event, payload]) =>
            event === 'update' && payload?.body?.t === 'automation-run-updated').map(([, payload]) => payload.body);
        let assignmentReads = 0;
        const stopObserving = observeSqliteRequests({ before: request => {
            if (request.model === 'AutomationRunAssignment' && request.action === 'findMany') assignmentReads += 1;
        } });
        try {
        await observeMachineAliveFromSocket({ userId: owner.id, socket: foreign as unknown as Socket,
            timestamp: Date.now(), continuingBeat: false });
        expect(foreign.emit.mock.calls.filter(([event]) => event === 'update')).toEqual([]);
        assignmentReads = 0;
        await observeMachineAliveFromSocket({ userId: owner.id, socket: publisher as unknown as Socket,
            timestamp: Date.now(), continuingBeat: false });
        expect(wakes().map(body => body.runId).sort()).toEqual([queued.id, running.id, terminalPendingId, manual.id].sort());
        expect(assignmentReads).toBe(1);
        expect(wakes()).toEqual(expect.arrayContaining([
            expect.objectContaining({ runId: queued.id, targetMachineId: machine.id,
                requesterScope: { kind: 'workflow_trigger', id: triggerId } }),
            expect.objectContaining({ runId: running.id, targetMachineId: machine.id,
                requesterScope: { kind: 'workflow_trigger', id: running.id } }),
            expect.objectContaining({ runId: terminalPendingId, state: 'succeeded', targetMachineId: machine.id,
                requesterScope: { kind: 'workflow_trigger', id: terminalPendingId } }),
            expect.objectContaining({ runId: manual.id, automationId: automation.id, targetMachineId: machine.id,
                workflowAutomationRequesterAccountId: guest.id }),
        ]));
        expect(wakes().find(body => body.runId === manual.id)?.requesterScope).toBeUndefined();
        expect(JSON.stringify(wakes())).not.toContain('private definition');
        expect(Object.keys(wakes().find(body => body.runId === queued.id)!).sort()).toEqual(['t', 'runId', 'automationId', 'state', 'scheduledAt',
            'startedAt', 'finishedAt', 'updatedAt', 'machineId', 'attempt', 'targetMachineId', 'requesterScope'].sort());
        await observeMachineAliveFromSocket({ userId: owner.id, socket: publisher as unknown as Socket,
            timestamp: Date.now(), continuingBeat: true });
        expect(wakes()).toHaveLength(4);
        expect(assignmentReads).toBe(1);
        } finally { stopObserving(); }
    });

    it.each([
        { returns: 'on a new connection', continuingBeat: false },
        { returns: 'on the same connection after the Home marked it offline', continuingBeat: true },
    ])('wakes a waiting chat reply when its Machine returns $returns, even when a Workflow wake cannot be sent', async ({ continuingBeat }) => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const machine = await createMachine(owner.id);
        const now = new Date();
        const run = { accountId: owner.id, linkedAccountId: owner.id, scheduledAt: now, dueAt: now };
        await db.automationRun.create({ data: { ...run, originKind: 'direct', causeKind: null, workflowCustodyState: 'pending', state: 'running',
            workflowAcceptedSnapshotEnvelope: 'accepted snapshot',
            assignments: { create: { machineId: machine.id, admittedMachineInstallationId: machine.installationId } } } });
        const automation = await db.automation.create({ data: { accountId: owner.id, name: 'Chat reply', templateCiphertext: 'definition' } });
        const reply = await db.automationRun.create({ data: { ...run, automationId: automation.id, state: 'succeeded', causeKind: 'conversation',
            causeOccurredAt: now, occurrenceKey: createHash('sha256').update(randomUUID()).digest('base64url'),
            triggerEvidenceEnvelope: JSON.stringify({ t: 'plain', v: {} }), replyHandoffId: randomUUID(), replyHandoffState: 'ready',
            replyContextEnvelope: JSON.stringify({ t: 'plain', v: {} }), replyHandoffActionPluginId: 'happier.channels', replyHandoffActionLocalId: 'reply',
            replyHandoffTargetMaterializationId: randomUUID(),
            replyHandoffAttempt: 1, replyHandoffDueAt: null, replyHandoffTargetMachineId: machine.id,
            replyHandoffTargetMachineInstallationId: machine.installationId } });
        const publisher = createFakeSocket({ data: { clientType: 'machine-scoped', machineId: machine.id,
            [VERIFIED_MACHINE_INSTALLATION_ID_SOCKET_DATA_KEY]: machine.installationId } });
        publisher.emit.mockImplementation(() => { throw new Error('transport closed'); });

        await expect(observeMachineAliveFromSocket({ userId: owner.id, socket: publisher as unknown as Socket,
            timestamp: Date.now(), continuingBeat })).rejects.toThrow('transport closed');

        expect((await db.automationRun.findUniqueOrThrow({ where: { id: reply.id } })).replyHandoffDueAt).not.toBeNull();
    });

    it('expires one shared Machine once at its observation fence without editing content clocks', async () => {
        const account = () => db.account.create({ data: { publicKey: `deadline-${randomUUID()}`, encryptionMode: 'plain' } });
        const [owner, viewer] = await Promise.all([account(), account()]);
        const machine = await createMachine(owner.id);
        const runner = await createMachine(owner.id);
        await db.machine.update({ where: { id: runner.id }, data: { kind: 'ephemeral_session_runner' } });
        await inTx(tx => setMachineAccessGrantInTx(tx, { actorAccountId: owner.id, machineId: machine.id,
            principal: { kind: 'account', accountId: viewer.id }, level: 'view' }));
        const observedAt = new Date(Date.now() - 60_000);
        const contentAt = new Date('2025-01-01T00:00:00.000Z');
        await db.machine.update({ where: { id: machine.id }, data: { active: true, lastActiveAt: observedAt, updatedAt: contentAt } });
        await db.machine.update({ where: { id: runner.id }, data: { active: true, lastActiveAt: observedAt, updatedAt: contentAt } });
        // A scanned fence cannot expire a newer admitted observation.
        expect(await markMachinePresenceInactive(db, { accountId: owner.id, machineId: machine.id,
            lastActiveAt: new Date(observedAt.getTime() - 1) })).toBe(0);
        const beforeAccounts = await db.account.findMany({ where: { id: { in: [owner.id, viewer.id] } },
            select: { id: true, seq: true }, orderBy: { id: 'asc' } });
        const readers = [owner, viewer].map(account => {
            const socket = createFakeSocket({ id: `deadline-reader-${account.id}`, data: { clientType: 'user-scoped' } });
            const connection: ClientConnection = { userId: account.id, connectionType: 'user-scoped', socket: socket as unknown as Socket };
            eventRouter.addConnection(account.id, connection);
            return { socket, connection };
        });
        try {
            const deadlines = createMachinePresenceDeadlineOwner();
            try {
                await deadlines.start();
                await vi.waitFor(async () => expect((await db.machine.findUniqueOrThrow({ where: { id: runner.id } })).active).toBe(false));
            } finally { await deadlines.stop(); }
            expect(await db.machine.findUniqueOrThrow({ where: { id: machine.id }, select: { active: true, lastActiveAt: true, updatedAt: true } }))
                .toEqual({ active: false, lastActiveAt: observedAt, updatedAt: contentAt });
            for (const reader of readers) expect(reader.socket.emit.mock.calls.filter(([event, payload]) =>
                event === 'ephemeral' && payload?.type === 'machine-activity').map(([, payload]) => payload))
                .toEqual([{ type: 'machine-activity', id: machine.id, active: false, activeAt: observedAt.getTime() }]);
            expect(await db.machine.findUniqueOrThrow({ where: { id: runner.id }, select: { active: true, updatedAt: true } }))
                .toEqual({ active: false, updatedAt: contentAt });
            expect(await db.machine.findUniqueOrThrow({ where: { id: machine.id },
                select: { metadata: true, metadataVersion: true, daemonState: true, daemonStateVersion: true } }))
                .toEqual({ metadata: machine.metadata, metadataVersion: machine.metadataVersion,
                    daemonState: machine.daemonState, daemonStateVersion: machine.daemonStateVersion });
            for (const account of beforeAccounts) {
                const change = await db.accountChange.findUniqueOrThrow({ where: {
                    accountId_kind_entityId: { accountId: account.id, kind: 'machine', entityId: machine.id },
                } });
                expect(change.cursor).toBeGreaterThan(account.seq);
            }
        } finally {
            for (const reader of readers) eventRouter.removeConnection(reader.connection.userId, reader.connection);
        }
    });

    it('recovers committed inactive presence through the canonical current-state read after a lost publication', async () => {
        const owner = await db.account.create({ data: { publicKey: `presence-reconnect-${randomUUID()}`, encryptionMode: 'plain' } });
        const machine = await createMachine(owner.id);
        const observedAt = new Date(Date.now() - 70_000);
        await db.machine.update({ where: { id: machine.id }, data: { active: true, lastActiveAt: observedAt } });
        const reader = createFakeSocket({ id: `lost-presence-reader-${owner.id}`, data: { clientType: 'user-scoped' } });
        const connection: ClientConnection = { userId: owner.id, connectionType: 'user-scoped', socket: reader as unknown as Socket };
        reader.emit.mockImplementationOnce(() => { throw new Error('simulated loss before transport delivery'); });
        eventRouter.addConnection(owner.id, connection);
        const deadlines = createMachinePresenceDeadlineOwner();
        try {
            await deadlines.start();
            await vi.waitFor(async () => expect((await db.machine.findUniqueOrThrow({ where: { id: machine.id } })).active).toBe(false));
        } finally {
            await deadlines.stop();
            eventRouter.removeConnection(owner.id, connection);
        }
        expect(reader.emit.mock.calls.filter(([event, payload]) => event === 'ephemeral'
            && payload?.type === 'machine-activity')).toHaveLength(1);
        // A fresh owner after the lost delivery bootstraps committed state;
        // reconnect reads do not depend on the former process's timer memory.
        await startLocalMachinePresenceTimeout();
        const token = await auth.createToken(owner.id, undefined, { signIn: { none: "readiness" }, kind: 'account', authority: 'present_user' });
        await withAuthenticatedTestApp(machinesRoutes, async app => {
            const response = await app.inject({ method: 'GET', url: '/v1/machines', headers: {
                authorization: `Bearer ${token}`,
                ...buildAccountStoredContentCompatibilityHttpHeadersV1(CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION),
            } });
            expect(response.statusCode, response.body).toBe(200);
            expect(response.json()).toMatchObject([{ id: machine.id, active: false, activeAt: observedAt.getTime() }]);
        }, { authentication: 'real' });
    });

    it.each([50_000, 60_000, 120_000])('keeps current authenticated socket heartbeats online with %i ms daemon clock lag', async lag => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const machine = await createMachine(owner.id);
        const token = await auth.createToken(owner.id, undefined, { signIn: { none: "readiness" }, kind: 'account', authority: 'present_user' });
        const publisher = Object.assign(createFakeSocket({ data: {
            clientType: 'machine-scoped', machineId: machine.id,
            [VERIFIED_MACHINE_INSTALLATION_ID_SOCKET_DATA_KEY]: machine.installationId,
        } }), { handshake: { auth: { token } }, disconnect: vi.fn() });
        const reader = createFakeSocket({ data: { clientType: 'user-scoped' } });
        writeAccountStoredContentCompatibilityForSocket(reader as unknown as Socket,
            evaluateAccountStoredContentSocketCompatibility({
                accountStoredContentCompatibility: CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION,
            }));
        const connection: ClientConnection = { userId: owner.id, connectionType: 'user-scoped', socket: reader as unknown as Socket };
        eventRouter.addConnection(owner.id, connection);
        machineUpdateHandler(owner.id, publisher as unknown as Socket, { operationSocketBatchLimits: {
            ok: true, limits: { maxItems: 200, maxSerializedBytes: 524_288 },
        } });
        const base = Date.now();
        vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
        vi.setSystemTime(base);
        try {
            // The real connect path observes the server clock before daemon beats.
            await observeMachineAliveFromSocket({ userId: owner.id, socket: publisher as unknown as Socket,
                timestamp: base, continuingBeat: false });
            const verifications = vi.spyOn(auth, 'verifyTokenForRoute');
            const content = await db.machine.findUniqueOrThrow({ where: { id: machine.id },
                select: { updatedAt: true, metadataVersion: true, daemonStateVersion: true } });
            const changes = await db.accountChange.count({ where: { accountId: owner.id } });
            const alive = getSocketHandler(publisher, 'machine-alive');
            for (let elapsed = 20_000; elapsed <= 180_000; elapsed += 20_000) {
                await vi.advanceTimersByTimeAsync(20_000);
                await alive({ machineId: machine.id, time: base + elapsed - lag });
                expect.soft(await db.machine.findUniqueOrThrow({ where: { id: machine.id },
                    select: { active: true, lastActiveAt: true } }))
                    .toEqual({ active: true, lastActiveAt: new Date(base + elapsed) });
            }
            expect.soft(verifications.mock.calls.length).toBe(0);
            const activity = () => reader.emit.mock.calls.filter(([event, value]) => event === 'ephemeral'
                && value?.type === 'machine-activity').map(([, value]) => value);
            // Owner ruling 2026-11-04: steady beats do not publish presence.
            expect.soft(activity()).toEqual([{ type: 'machine-activity', id: machine.id, active: true, activeAt: base, reconnected: true }]);
            expect(await db.machine.findUniqueOrThrow({ where: { id: machine.id },
                select: { updatedAt: true, metadataVersion: true, daemonStateVersion: true } })).toEqual(content);
            expect(await db.accountChange.count({ where: { accountId: owner.id } })).toBe(changes);
            await alive({ machineId: machine.id, time: base + 180_000 - lag, workSummaryChanged: true });
            expect(activity()).toHaveLength(1);
            expect(reader.emit.mock.calls.filter(([event, value]) => event === 'ephemeral'
                && value?.type === 'machine-work-summary-changed').map(([, value]) => value))
                .toEqual([{ type: 'machine-work-summary-changed', machineId: machine.id }]);
            await observeMachineAliveFromSocket({ userId: owner.id, socket: publisher as unknown as Socket,
                timestamp: base + 180_000, continuingBeat: false });
            // A reconnect repairs an unavailable verdict even when the stored
            // active bit survived the previous transport's loss.
            expect(activity()).toEqual([
                { type: 'machine-activity', id: machine.id, active: true, activeAt: base, reconnected: true },
                { type: 'machine-activity', id: machine.id, active: true, activeAt: base + 180_000, reconnected: true },
            ]);
            expect(verifications.mock.calls.length).toBe(0);
            expect(reader.emit.mock.calls.filter(([event, value]) => event === 'ephemeral'
                && value?.type === 'machine-activity' && value.active === false)).toEqual([]);
            await vi.advanceTimersByTimeAsync(59_999);
            expect((await db.machine.findUniqueOrThrow({ where: { id: machine.id } })).active).toBe(true);
            await vi.advanceTimersByTimeAsync(1);
            await vi.waitFor(async () => expect((await db.machine.findUniqueOrThrow({ where: { id: machine.id } })).active).toBe(false));
        } finally {
            await stopLocalMachinePresenceTimeout();
            eventRouter.removeConnection(owner.id, connection);
            vi.restoreAllMocks();
            vi.useRealTimers();
        }
    });

    it('checks peer-renewed Machine deadlines with one read and expires once after beats stop', async () => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const machine = await createMachine(owner.id);
        const base = Date.now();
        await db.machine.update({ where: { id: machine.id }, data: { active: true, lastActiveAt: new Date(base) } });
        const deadlines = createMachinePresenceDeadlineOwner();
        const transaction = db.$transaction;
        let transactions = 0;
        db.$transaction = new Proxy(transaction, { apply(target, receiver, args: unknown[]) {
            transactions++;
            return Reflect.apply(target, receiver, args);
        } });
        const findUnique = db.machine.findUnique;
        let reads = 0;
        let settledReads = 0;
        db.machine.findUnique = new Proxy(findUnique, { apply(target, receiver, args) {
            reads++;
            return Promise.resolve(Reflect.apply(target, receiver, args)).finally(() => { settledReads++; });
        } });
        vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
        vi.setSystemTime(base);
        try {
            // A peer starts with the committed observation but does not receive
            // every subsequent beat; those writes renew only their local owner.
            deadlines.schedule({ accountId: owner.id, machineId: machine.id, lastActiveAt: new Date(base) });
            for (let elapsed = 20_000; elapsed <= 300_000; elapsed += 20_000) {
                await vi.advanceTimersByTimeAsync(20_000);
                // Native database IO can outlive a fake timer callback. Settle
                // each due read before advancing another observation window.
                if (elapsed >= 60_000) await vi.waitFor(() => expect(settledReads)
                    .toBe(Math.floor((elapsed - 60_000) / 40_000) + 1));
                await persistMachinePresence(db, { accountId: owner.id, machineId: machine.id, timestamp: base + elapsed });
            }
            expect(transactions).toBe(0);
            expect(reads).toBe(7);
            await vi.advanceTimersByTimeAsync(60_000);
            await vi.waitFor(async () => expect(await db.machine.findUniqueOrThrow({ where: { id: machine.id },
                select: { active: true, lastActiveAt: true } }))
                .toEqual({ active: false, lastActiveAt: new Date(base + 300_000) }));
            expect(transactions).toBe(1);
        } finally {
            db.$transaction = transaction;
            db.machine.findUnique = findUnique;
            await deadlines.stop();
            vi.useRealTimers();
        }
    });

    it('reuses semantic publication admission for presence without another Machine read', async () => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const machine = await createMachine(owner.id);
        await db.machine.update({ where: { id: machine.id }, data: { active: true } });
        const publisher = createFakeSocket({ data: { clientType: 'machine-scoped', machineId: machine.id,
            [VERIFIED_MACHINE_INSTALLATION_ID_SOCKET_DATA_KEY]: machine.installationId } });
        writeAccountStoredContentCompatibilityForSocket(publisher as unknown as Socket,
            evaluateAccountStoredContentSocketCompatibility({ accountStoredContentCompatibility: { v: 1, protocolVersion: 4 } }));
        machineUpdateHandler(owner.id, publisher as unknown as Socket, { operationSocketBatchLimits: {
            ok: true, limits: { maxItems: 200, maxSerializedBytes: 524_288 },
        } });
        const transaction = db.$transaction;
        let presenceReads = 0;
        db.$transaction = new Proxy(transaction, { apply(target, receiver, args: unknown[]) {
            const callback = args[0];
            if (typeof callback !== 'function') return Reflect.apply(target, receiver, args);
            return Reflect.apply(target, receiver, [async (tx: Parameters<Parameters<typeof inTx>[0]>[0]) => callback(
                new Proxy(tx, { get(inner, property, innerReceiver) {
                    if (property !== 'machine') return Reflect.get(inner, property, innerReceiver);
                    return new Proxy(inner.machine, { get(delegate, method, delegateReceiver) {
                        const operation = Reflect.get(delegate, method, delegateReceiver);
                        if (method !== 'findUnique') return operation;
                        return (...queryArgs: Parameters<typeof tx.machine.findUnique>) => {
                            if (queryArgs[0]?.select?.lastActiveAt) presenceReads++;
                            return Reflect.apply(operation, delegate, queryArgs);
                        };
                    } });
                } }),
            ), ...args.slice(1)]);
        } });
        const callback = vi.fn();
        const daemonState = encodePlainMachineStoredContent({ status: 'offline' });
        try {
            await getSocketHandler(publisher, 'machine-update-state')({ machineId: machine.id, daemonState,
                expectedVersion: machine.daemonStateVersion, expectedDataEncryptionKey: MACHINE_PLAIN_DATA_KEY_MARKER }, callback);
            expect(callback).toHaveBeenCalledWith({ result: 'success', version: machine.daemonStateVersion + 1 });
            // The one admission read already carries the presence facts.
            expect(presenceReads).toBe(1);
            expect(await db.machine.findUniqueOrThrow({ where: { id: machine.id }, select: { active: true, daemonState: true } }))
                .toEqual({ active: true, daemonState });
        } finally { db.$transaction = transaction; }
    });

    it('keeps ordinary beats quiet and announces a reconnect only to people with current Machine access', async () => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const guest = await db.account.create({ data: { encryptionMode: 'plain' } });
        const stranger = await db.account.create({ data: { encryptionMode: 'plain' } });
        const machine = await createMachine(owner.id);
        await inTx(tx => setMachineAccessGrantInTx(tx, { actorAccountId: owner.id, machineId: machine.id,
            principal: { kind: 'account', accountId: guest.id }, level: 'view' }));
        const readers = [
            { account: owner, current: false }, { account: owner, current: true },
            { account: guest, current: false }, { account: stranger, current: false },
        ].map(({ account, current }) => {
            const socket = Object.assign(createFakeSocket(), { data: { clientType: 'user-scoped' } });
            writeAccountStoredContentCompatibilityForSocket(socket,
                evaluateAccountStoredContentSocketCompatibility(current
                    ? { accountStoredContentCompatibility: CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION } : {}));
            const connection: ClientConnection = { userId: account.id, connectionType: 'user-scoped', socket: socket as unknown as Socket };
            eventRouter.addConnection(account.id, connection);
            return { socket, connection };
        });
        const publisher = Object.assign(createFakeSocket({ data: { clientType: 'machine-scoped', machineId: machine.id,
            [VERIFIED_MACHINE_INSTALLATION_ID_SOCKET_DATA_KEY]: machine.installationId } }), { connected: true });
        const activity = (index: number) => readers[index]!.socket.emit.mock.calls.filter(([event, payload]) =>
            event === 'ephemeral' && payload?.type === 'machine-activity').map(([, payload]) => payload);
        try {
            const observedAt = Date.now() - 1_000;
            await db.machine.update({ where: { id: machine.id }, data: { active: true, lastActiveAt: new Date(observedAt) } });
            await observeMachineAliveFromSocket({ userId: owner.id, socket: publisher as unknown as Socket,
                machineId: machine.id, timestamp: observedAt, continuingBeat: true, isCurrent: async () => true });
            const saved = await db.machine.findUniqueOrThrow({ where: { id: machine.id } });
            for (const index of readers.keys()) expect.soft(activity(index)).toEqual([]);
            expect(saved.lastActiveAt.getTime()).toBeGreaterThan(observedAt);
            await observeMachineAliveFromSocket({ userId: owner.id, socket: publisher as unknown as Socket,
                machineId: machine.id, timestamp: Date.now(), continuingBeat: false, isCurrent: async () => true });
            expect(activity(1)).toEqual([{ type: 'machine-activity', id: machine.id, active: true,
                activeAt: (await db.machine.findUniqueOrThrow({ where: { id: machine.id } })).lastActiveAt.getTime(), reconnected: true }]);
            expect(activity(2).at(-1)).toMatchObject({ id: machine.id, reconnected: true });
            expect(activity(3)).toEqual([]);
            await inTx(tx => removeMachineAccessGrantInTx(tx, { actorAccountId: owner.id, machineId: machine.id,
                principal: { kind: 'account', accountId: guest.id } }));
            for (const reader of readers) reader.socket.emit.mockClear();
            await observeMachineAliveFromSocket({ userId: owner.id, socket: publisher as unknown as Socket,
                machineId: machine.id, timestamp: Date.now(), continuingBeat: false, isCurrent: async () => true });
            expect(activity(0)).toHaveLength(1);
            expect(activity(1)).toHaveLength(1);
            expect(activity(2)).toEqual([]);
            expect(activity(3)).toEqual([]);
        } finally {
            for (const { connection } of readers) eventRouter.removeConnection(connection.userId, connection);
        }
    });

    it('does not query expiry while locally committed Machine observations renew the deadline', async () => {
        const owner = await db.account.create({ data: { publicKey: `presence-renewal-${randomUUID()}`, encryptionMode: 'plain' } });
        const machine = await createMachine(owner.id);
        const publisher = Object.assign(createFakeSocket({ data: { clientType: 'machine-scoped', machineId: machine.id,
            [VERIFIED_MACHINE_INSTALLATION_ID_SOCKET_DATA_KEY]: machine.installationId } }), { connected: true });
        const isCurrent = vi.fn(async () => true);
        const reader = Object.assign(createFakeSocket(), { data: { clientType: 'user-scoped' } });
        writeAccountStoredContentCompatibilityForSocket(reader,
            evaluateAccountStoredContentSocketCompatibility({ accountStoredContentCompatibility: CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION }));
        const connection: ClientConnection = { userId: owner.id, connectionType: 'user-scoped', socket: reader as unknown as Socket };
        eventRouter.addConnection(owner.id, connection);
        machineUpdateHandler(owner.id, publisher as unknown as Socket, { operationSocketBatchLimits: {
            ok: true, limits: { maxItems: 200, maxSerializedBytes: 524_288 },
        }, isMachineSocketCurrent: isCurrent });
        const base = Date.now();
        await db.machine.update({ where: { id: machine.id }, data: { active: true, lastActiveAt: new Date(base - 1_000) } });
        const transaction = db.$transaction;
        let transactions = 0;
        let machineAcquisitions = 0;
        let renewals = 0;
        let audiences = 0;
        const stopObserving = observeSqliteRequests({ before(request) {
            if (request.action === 'executeRaw') renewals++;
            if (request.action === 'queryRaw') audiences++;
        } });
        // Count all real transactions, including admitted beat writes, so async
        // database work remains measured after a fake timer callback returns.
        db.$transaction = new Proxy(transaction, { apply(target, receiver, args: unknown[]) {
            transactions++;
            const callback = args[0];
            if (typeof callback !== 'function') return Reflect.apply(target, receiver, args);
            return Reflect.apply(target, receiver, [async (tx: Parameters<Parameters<typeof inTx>[0]>[0]) => callback(
                new Proxy(tx, { get(inner, property, innerReceiver) {
                    if (property !== 'machine') return Reflect.get(inner, property, innerReceiver);
                    return new Proxy(inner.machine, { get(delegate, method, delegateReceiver) {
                        const operation = Reflect.get(delegate, method, delegateReceiver);
                        if (method !== 'findUnique') return operation;
                        return (...queryArgs: Parameters<typeof tx.machine.findUnique>) => {
                            machineAcquisitions++;
                            return Reflect.apply(operation, delegate, queryArgs);
                        };
                    } });
                } }),
            ), ...args.slice(1)]);
        } });
        vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
        vi.setSystemTime(base);
        const advance = (elapsed: number) => vi.advanceTimersByTimeAsync(elapsed);
        try {
            const alive = getSocketHandler(publisher, 'machine-alive');
            await alive({ time: base });
            for (let elapsed = 20_000; elapsed <= 300_000; elapsed += 20_000) {
                await advance(20_000);
                await alive({ time: base + elapsed });
            }
            // Owner ruling 2026-11-04: steady beats only renew the deadline.
            expect(transactions).toBe(0);
            expect(machineAcquisitions).toBe(0);
            expect(renewals).toBe(16);
            expect.soft(audiences).toBe(0);
            expect.soft(reader.emit.mock.calls.filter(([event, payload]) => event === 'ephemeral' && payload?.type === 'machine-activity')).toHaveLength(0);
            isCurrent.mockResolvedValue(false);
            const beforeRefused = renewals;
            await advance(20_000);
            await alive({ time: base + 320_000 });
            expect(renewals).toBe(beforeRefused);
            expect((await db.machine.findUniqueOrThrow({ where: { id: machine.id } })).lastActiveAt)
                .toEqual(new Date(base + 300_000));
            await advance(40_000);
            await vi.waitFor(async () => expect(await db.machine.findUniqueOrThrow({ where: { id: machine.id },
                select: { active: true, lastActiveAt: true } }))
                .toEqual({ active: false, lastActiveAt: new Date(base + 300_000) }));
            expect(transactions).toBe(1);
            expect(reader.emit.mock.calls.filter(([event, payload]) => event === 'ephemeral' && payload?.type === 'machine-activity').map(([, payload]) => payload))
                .toEqual([{ type: 'machine-activity', id: machine.id, active: false, activeAt: base + 300_000 }]);
            isCurrent.mockResolvedValue(true);
            await alive({ time: base + 360_000 });
            expect(reader.emit.mock.calls.filter(([event, payload]) => event === 'ephemeral' && payload?.type === 'machine-activity')).toHaveLength(2);
        } finally {
            eventRouter.removeConnection(owner.id, connection);
            stopObserving();
            db.$transaction = transaction;
            await stopLocalMachinePresenceTimeout();
            vi.useRealTimers();
        }
    });

    it.each([-3_600_000, 3_600_000])('anchors idle activity to Home time when the daemon clock differs by %i ms', async clockSkew => {
        const owner = await db.account.create({ data: { publicKey: `presence-clock-${randomUUID()}`, encryptionMode: 'plain' } });
        const machine = await createMachine(owner.id);
        const socket = createFakeSocket({ data: { clientType: 'machine-scoped', machineId: machine.id,
            [VERIFIED_MACHINE_INSTALLATION_ID_SOCKET_DATA_KEY]: machine.installationId } });
        const base = Date.now();
        const now = vi.spyOn(Date, 'now').mockReturnValue(base);
        try {
            await observeMachineAliveFromSocket({ userId: owner.id, socket: socket as unknown as Socket,
                timestamp: base + clockSkew, continuingBeat: false });
            await observeMachineAliveFromSocket({ userId: owner.id, socket: socket as unknown as Socket,
                timestamp: base + clockSkew, continuingBeat: true,
                managedActivity: { kind: 'idle', since: base + clockSkew - 60_000 } });
            expect((await db.machine.findUniqueOrThrow({ where: { id: machine.id } })).managedActivityIdleSince)
                .toEqual(new Date(base - 60_000));

            // A later beat with different network delay must retain the first Home-time anchor.
            now.mockReturnValue(base + 20_000);
            await observeMachineAliveFromSocket({ userId: owner.id, socket: socket as unknown as Socket,
                timestamp: base + clockSkew + 15_000, continuingBeat: true,
                managedActivity: { kind: 'idle', since: base + clockSkew - 60_000 } });
            expect((await db.machine.findUniqueOrThrow({ where: { id: machine.id } })).managedActivityIdleSince)
                .toEqual(new Date(base - 60_000));

            now.mockReturnValue(base + 30_000);
            await observeMachineAliveFromSocket({ userId: owner.id, socket: socket as unknown as Socket,
                timestamp: base + clockSkew + 30_000, continuingBeat: true,
                managedActivity: { kind: 'busy' } });
            now.mockReturnValue(base + 40_000);
            await observeMachineAliveFromSocket({ userId: owner.id, socket: socket as unknown as Socket,
                timestamp: base + clockSkew + 40_000, continuingBeat: true,
                managedActivity: { kind: 'idle', since: base + clockSkew + 35_000 } });
            expect((await db.machine.findUniqueOrThrow({ where: { id: machine.id } })).managedActivityIdleSince)
                .toEqual(new Date(base + 35_000));

            // A new connection brings the daemon's own word, which counts work done while it was away.
            for (const since of [35_000, 45_000]) {
                now.mockReturnValue(base + 50_000);
                await observeMachineAliveFromSocket({ userId: owner.id, socket: socket as unknown as Socket,
                    timestamp: base + clockSkew + 50_000, continuingBeat: false,
                    managedActivity: { kind: 'idle', since: base + clockSkew + since } });
                expect((await db.machine.findUniqueOrThrow({ where: { id: machine.id } })).managedActivityIdleSince)
                    .toEqual(new Date(base + since));
            }
            // Connecting takes time the Home counts as use. Losses in a row don't add it up: each starts from the daemon's own time.
            for (const [index, connectingMs] of [1_300, 1_300, 1_300, 0].entries()) {
                const connectedAt = base + 60_000 + index * 10_000;
                now.mockReturnValue(connectedAt);
                await observeMachineAliveFromSocket({ userId: owner.id, socket: socket as unknown as Socket,
                    timestamp: connectedAt + clockSkew - connectingMs, continuingBeat: false,
                    managedActivity: { kind: 'idle', since: base + clockSkew + 45_000 } });
                expect((await db.machine.findUniqueOrThrow({ where: { id: machine.id } })).managedActivityIdleSince)
                    .toEqual(new Date(base + 45_000 + connectingMs));
            }
        } finally { now.mockRestore(); }
    });

    it('tells the App that a Machine reconnected when its first state update is stored before the connect', async () => {
        const owner = await db.account.create({ data: { publicKey: `presence-return-${randomUUID()}`, encryptionMode: 'plain' } });
        const machine = await createMachine(owner.id);
        const publisher = createFakeSocket({ data: { clientType: 'machine-scoped', machineId: machine.id,
            [VERIFIED_MACHINE_INSTALLATION_ID_SOCKET_DATA_KEY]: machine.installationId } });
        const reader = createFakeSocket({ data: { clientType: 'user-scoped' } });
        const connection: ClientConnection = { userId: owner.id, connectionType: 'user-scoped', socket: reader as unknown as Socket };
        eventRouter.addConnection(owner.id, connection);
        writeAccountStoredContentCompatibilityForSocket(publisher as unknown as Socket, evaluateAccountStoredContentSocketCompatibility({
            accountStoredContentCompatibility: CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION }));
        machineUpdateHandler(owner.id, publisher as unknown as Socket, { operationSocketBatchLimits: {
            ok: true, limits: { maxItems: 200, maxSerializedBytes: 524_288 } } });
        const stateReply = vi.fn();
        const base = Date.now();
        const now = vi.spyOn(Date, 'now').mockReturnValue(base);
        try {
            await observeMachineAliveFromSocket({ userId: owner.id, socket: publisher as unknown as Socket,
                timestamp: base, continuingBeat: false, isCurrent: async () => {
                    now.mockReturnValue(base + 40);
                    await getSocketHandler(publisher, 'machine-update-state')({ machineId: machine.id,
                        daemonState: encodePlainMachineStoredContent({ status: 'running', pid: 2 }), expectedVersion: machine.daemonStateVersion,
                        expectedDataEncryptionKey: MACHINE_PLAIN_DATA_KEY_MARKER }, stateReply);
                    return true;
                } });
            expect(stateReply).toHaveBeenCalledWith({ result: 'success', version: machine.daemonStateVersion + 1 });
            expect(await db.machine.findUniqueOrThrow({ where: { id: machine.id }, select: { active: true, lastActiveAt: true } }))
                .toEqual({ active: true, lastActiveAt: new Date(base + 40) });
            // Without this word the App keeps "Can't reach from this Home" from before the computer slept.
            expect(reader.emit.mock.calls.filter(([event, value]) => event === 'ephemeral' && value?.type === 'machine-activity')
                .map(([, value]) => value)).toContainEqual(expect.objectContaining({ id: machine.id, active: true, reconnected: true }));
        } finally {
            now.mockRestore();
            eventRouter.removeConnection(owner.id, connection);
        }
    });

    it('keeps what a daemon says about its use when another of its messages is stored first', async () => {
        const owner = await db.account.create({ data: { publicKey: `presence-overtaken-${randomUUID()}`, encryptionMode: 'plain' } });
        const machine = await createMachine(owner.id);
        const socket = createFakeSocket({ data: { clientType: 'machine-scoped', machineId: machine.id,
            [VERIFIED_MACHINE_INSTALLATION_ID_SOCKET_DATA_KEY]: machine.installationId } });
        await observeMachineAliveFromSocket({ userId: owner.id, socket: socket as unknown as Socket,
            timestamp: Date.now(), continuingBeat: false, managedActivity: { kind: 'unknown', reasons: ['coverage_unknown'] } });
        const admissions: Array<() => Promise<void> | void> = [];
        machineUpdateHandler(owner.id, socket as unknown as Socket, { operationSocketBatchLimits: {
            ok: true, limits: { maxItems: 200, maxSerializedBytes: 524_288 } },
            isMachineSocketCurrent: async () => { await admissions.shift()?.(); return true; } });
        const alive = getSocketHandler(socket, 'machine-alive');
        const say = (managedActivity: { kind: 'busy' } | { kind: 'idle'; since: number }) =>
            alive({ machineId: machine.id, time: Date.now(), managedActivityChanged: true, managedActivity });
        const stored = () => db.machine.findUniqueOrThrow({ where: { id: machine.id }, select: { managedActivityKind: true, lastActiveAt: true } });
        const wakes = vi.fn();
        const unsubscribe = subscribeHostedPresetWake(wakes);
        try {
            const renewedAt = Date.now() + 50;
            admissions.push(async () => { await persistMachinePresence(db, { accountId: owner.id, machineId: machine.id, timestamp: renewedAt }); });
            await say({ kind: 'idle', since: Date.now() });
            expect(await stored()).toEqual({ managedActivityKind: 'idle', lastActiveAt: new Date(renewedAt) });
            expect(wakes).toHaveBeenCalledWith({ kind: 'machine', machineId: machine.id });

            // Its newer word is never replaced by an older one that was held up.
            const heldUp = createDeferred<void>();
            admissions.push(() => heldUp.promise);
            const older = say({ kind: 'busy' });
            await vi.waitFor(() => expect(Date.now()).toBeGreaterThan(renewedAt));
            await say({ kind: 'idle', since: Date.now() });
            heldUp.resolve();
            await older;
            expect(await stored()).toMatchObject({ managedActivityKind: 'idle' });
        } finally { unsubscribe(); }
    });

    it.each(['its status', 'its connection'] as const)('wakes waiting work when a computer returns and on a later authenticated reconnect (%s first)', async first => {
        const owner = await db.account.create({ data: { publicKey: `presence-return-${randomUUID()}`, encryptionMode: 'plain' } });
        const machine = await createMachine(owner.id);
        const socket = createFakeSocket({ data: { clientType: 'machine-scoped', machineId: machine.id,
            [VERIFIED_MACHINE_INSTALLATION_ID_SOCKET_DATA_KEY]: machine.installationId } });
        writeAccountStoredContentCompatibilityForSocket(socket as unknown as Socket, evaluateAccountStoredContentSocketCompatibility({
            accountStoredContentCompatibility: CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION }));
        machineUpdateHandler(owner.id, socket as unknown as Socket, { operationSocketBatchLimits: {
            ok: true, limits: { maxItems: 200, maxSerializedBytes: 524_288 } } });
        const status = async () => {
            const answer = vi.fn();
            await getSocketHandler(socket, 'machine-update-state')({ machineId: machine.id, expectedVersion: machine.daemonStateVersion,
                daemonState: encodePlainMachineStoredContent({ status: 'running', httpPort: 4321 }), expectedDataEncryptionKey: MACHINE_PLAIN_DATA_KEY_MARKER }, answer);
            await vi.waitFor(() => expect(answer).toHaveBeenCalledWith(expect.objectContaining({ result: 'success' })));
        };
        const connection = () => observeMachineAliveFromSocket({ userId: owner.id, socket: socket as unknown as Socket,
            timestamp: Date.now(), continuingBeat: false });
        const wakes = vi.fn();
        const unsubscribe = subscribeHostedPresetWake(wakes);
        try {
            const statusFirst = first === 'its status';
            const [returned, followed] = statusFirst ? [status, connection] : [connection, status];
            const wake = [{ kind: 'machine', machineId: machine.id }];
            await returned();
            expect(wakes.mock.calls).toEqual([wake]);
            await followed();
            expect(wakes.mock.calls).toEqual(statusFirst ? [wake, wake] : [wake]);
        } finally { unsubscribe(); }
    });

    it('does not call for waiting work when the computer\'s return was not stored', async () => {
        const owner = await db.account.create({ data: { publicKey: `presence-undone-${randomUUID()}`, encryptionMode: 'plain' } });
        const machine = await createMachine(owner.id);
        const wakes = vi.fn();
        const unsubscribe = subscribeHostedPresetWake(wakes);
        try {
            await expect(inTx(async tx => {
                expect(await recordMachineAliveInTx(tx, { accountId: owner.id, machineId: machine.id, timestamp: Date.now() },
                    async (_tx, row) => ({ recipientAccountIds: [owner.id], wasOffline: !row.active, lastActiveAt: row.lastActiveAt })))
                    .toMatchObject({ wasOffline: true });
                throw new Error('undone');
            })).rejects.toThrow('undone');
            expect((await db.machine.findUniqueOrThrow({ where: { id: machine.id } })).active).toBe(false);
            expect(wakes).not.toHaveBeenCalled();
        } finally { unsubscribe(); }
    });

    it.each(['all', 'api-memory', 'api-redis', 'all-redis'] as const)('commits each admitted observation before returning and expires at its actual 60-second deadline (%s)', async mode => {
        const redis = mode.endsWith('redis') ? await resolveRedisAdapterValidationRedisUrl({ env: {} }) : null;
        redisMemory = redis?.redisMemory ?? null;
        harness.resetEnv({ SERVER_ROLE: mode.startsWith('all') ? 'all' : 'api',
            HAPPIER_SOCKET_ADAPTER: redis ? 'redis-streams' : 'memory', REDIS_URL: redis?.redisUrl ?? '' });
        if (redis) { redisClient = redisBoundary.client = new Redis(redis.redisUrl); await redisClient.ping(); }
        const owner = await db.account.create({ data: { publicKey: `presence-deadline-${randomUUID()}`, encryptionMode: 'plain' } });
        const machine = await createMachine(owner.id);
        const token = await auth.createToken(owner.id, undefined, { signIn: { none: "readiness" }, kind: 'account', authority: 'present_user' });
        const base = Date.now();
        const contentAt = new Date('2025-01-01T00:00:00.000Z');
        await db.machine.update({ where: { id: machine.id }, data: {
            active: false, lastActiveAt: new Date(base - 70_000), updatedAt: contentAt,
        } });
        const reader = createFakeSocket({ id: `deadline-viewer-${owner.id}`, data: { clientType: 'user-scoped' } });
        const connection: ClientConnection = { userId: owner.id, connectionType: 'user-scoped', socket: reader as unknown as Socket };
        eventRouter.addConnection(owner.id, connection);
        const publisher = Object.assign(createFakeSocket({ id: `deadline-publisher-${machine.id}`, data: {
            clientType: 'machine-scoped', machineId: machine.id,
            [VERIFIED_MACHINE_INSTALLATION_ID_SOCKET_DATA_KEY]: machine.installationId,
        } }), { handshake: { auth: { token } }, disconnect: vi.fn() });
        machineUpdateHandler(owner.id, publisher as unknown as Socket, { operationSocketBatchLimits: {
            ok: true, limits: { maxItems: 200, maxSerializedBytes: 524_288 },
        } });
        const activities = () => reader.emit.mock.calls.filter(([event, value]) =>
            event === 'ephemeral' && value?.type === 'machine-activity').map(([, value]) => value);
        const peerDeadlines = createMachinePresenceDeadlineOwner();
        vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
        vi.setSystemTime(base);
        const hostedWakes = vi.fn();
        const unsubscribeHostedWake = subscribeHostedPresetWake(hostedWakes);
        try {
            const alive = getSocketHandler(publisher, 'machine-alive');
            await alive({ machineId: machine.id, time: base, managedActivityChanged: true,
                managedActivity: { kind: 'busy' } });
            expect(hostedWakes).toHaveBeenCalledOnce();
            expect(hostedWakes).toHaveBeenCalledWith({ kind: 'machine', machineId: machine.id });
            expect.soft(await db.machine.findUniqueOrThrow({ where: { id: machine.id },
                select: { active: true, lastActiveAt: true, updatedAt: true,
                    managedActivityKind: true, managedActivityIdleSince: true } }))
                .toEqual({ active: true, lastActiveAt: new Date(base), updatedAt: contentAt,
                    managedActivityKind: 'busy', managedActivityIdleSince: null });
            expect(activities()).toEqual([{ type: 'machine-activity', id: machine.id, active: true, activeAt: base }]);
            await peerDeadlines.start();
            reader.emit.mockClear();
            for (const time of [Number.NaN, Number.POSITIVE_INFINITY]) await alive({ machineId: machine.id, time });
            expect(activities()).toEqual([]);
            await vi.advanceTimersByTimeAsync(20_000);
            await alive({ machineId: machine.id, time: base + 20_000, workSummaryChanged: true });
            expect(await db.machine.findUniqueOrThrow({ where: { id: machine.id }, select: {
                managedActivityKind: true, managedActivityIdleSince: true,
            } })).toEqual({ managedActivityKind: null, managedActivityIdleSince: null });
            expect(activities()).toEqual([]);
            expect(reader.emit.mock.calls.filter(([event, value]) => event === 'ephemeral'
                && value?.type === 'machine-work-summary-changed').map(([, value]) => value))
                .toEqual([{ type: 'machine-work-summary-changed', machineId: machine.id }]);
            expect(await db.machine.findUniqueOrThrow({ where: { id: machine.id },
                select: { metadata: true, metadataVersion: true, daemonState: true, daemonStateVersion: true } }))
                .toEqual({ metadata: machine.metadata, metadataVersion: machine.metadataVersion,
                    daemonState: machine.daemonState, daemonStateVersion: machine.daemonStateVersion });
            reader.emit.mockClear();
            for (let elapsed = 40_000; elapsed <= 300_000; elapsed += 20_000) {
                await vi.advanceTimersByTimeAsync(20_000);
                await alive({ machineId: machine.id, time: base + elapsed });
                expect(await db.machine.findUniqueOrThrow({ where: { id: machine.id }, select: { active: true } }))
                    .toEqual({ active: true });
                expect(activities().filter(value => value.active === false)).toEqual([]);
            }
            reader.emit.mockClear();
            await vi.advanceTimersByTimeAsync(59_999);
            expect(await db.machine.findUniqueOrThrow({ where: { id: machine.id }, select: { active: true } }))
                .toEqual({ active: true });
            expect(activities()).toEqual([]);
            await vi.advanceTimersByTimeAsync(1);
            await vi.waitFor(async () => expect(await db.machine.findUniqueOrThrow({ where: { id: machine.id },
                select: { active: true, lastActiveAt: true, updatedAt: true } }))
                .toEqual({ active: false, lastActiveAt: new Date(base + 300_000), updatedAt: contentAt }));
            await vi.waitFor(() => expect(activities()).toEqual([
                { type: 'machine-activity', id: machine.id, active: false, activeAt: base + 300_000 },
            ]));
        } finally {
            unsubscribeHostedWake();
            eventRouter.removeConnection(owner.id, connection);
            await peerDeadlines.stop();
            await stopLocalMachinePresenceTimeout();
            vi.useRealTimers();
        }
    });

    it('enrolls an already-running empty headless worker from the stream after the all producer is lost', async () => {
        const redis = await resolveRedisAdapterValidationRedisUrl({ env: {} });
        redisMemory = redis.redisMemory;
        harness.resetEnv({ SERVER_ROLE: 'all', HAPPIER_SOCKET_ADAPTER: 'redis-streams', REDIS_URL: redis.redisUrl });
        const producerRedis = redisClient = redisBoundary.client = new Redis(redis.redisUrl);
        const producer = startPresenceRedisWorker();
        const survivorRedis = new Redis(redis.redisUrl);
        redisBoundary.client = survivorRedis;
        const machines = createMachinePresenceDeadlineOwner();
        const sessions = createSessionPresenceDeadlineOwner();
        const enrolled: string[] = [];
        const survivor = startPresenceRedisWorker({ onDeadline: observation => {
                enrolled.push(observation.id);
                if (observation.kind === 'machine') machines.schedule({ accountId: observation.accountId,
                    machineId: observation.id, lastActiveAt: new Date(observation.activeAt) });
                else sessions.schedule(new Date(observation.activeAt));
            } });
        await survivor.ready;
        await Promise.all([machines.start(), sessions.start()]); // Empty census before either activation.
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const machine = await createMachine(owner.id);
        const session = await db.session.create({ data: { accountId: owner.id, tag: randomUUID(), metadata: '{}', active: false } });
        await db.accessKey.create({ data: { accountId: owner.id, machineId: machine.id, sessionId: session.id, data: 'fixture' } });
        const token = await auth.createToken(owner.id, undefined, { signIn: { none: "readiness" }, kind: 'account', authority: 'present_user' });
        const publisher = Object.assign(createFakeSocket({ data: { clientType: 'machine-scoped', machineId: machine.id,
            [VERIFIED_MACHINE_INSTALLATION_ID_SOCKET_DATA_KEY]: machine.installationId } }),
            { handshake: { auth: { token } }, disconnect: vi.fn() });
        const reader = createFakeSocket({ data: { clientType: 'user-scoped' } });
        const connection: ClientConnection = { userId: owner.id, connectionType: 'user-scoped', socket: reader as unknown as Socket };
        eventRouter.addConnection(owner.id, connection);
        machineUpdateHandler(owner.id, publisher as unknown as Socket, { operationSocketBatchLimits: {
            ok: true, limits: { maxItems: 200, maxSerializedBytes: 524_288 },
        } });
        const base = Date.now();
        vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
        vi.setSystemTime(base);
        try {
            redisBoundary.client = producerRedis;
            await getSocketHandler(publisher, 'machine-alive')({ time: base, machineId: machine.id });
            expect(await createSessionPublisherPresence().registerPublisher({ socket: {},
                binding: { accountId: owner.id, machineId: machine.id, sessionId: session.id },
                completeActivitySnapshot: { state: 'idle', activeCount: 0 } })).toMatchObject({ status: 'registered' });
            await vi.waitFor(() => expect(enrolled).toEqual(expect.arrayContaining([machine.id, session.id])));
            await vi.advanceTimersByTimeAsync(5_000);
            await producer.stop();
            await stopLocalMachinePresenceTimeout(); // Producer loss after both wakes were written.
            await vi.advanceTimersByTimeAsync(55_000);
            await vi.waitFor(async () => expect((await db.machine.findUniqueOrThrow({ where: { id: machine.id } })).active).toBe(false));
            await vi.advanceTimersByTimeAsync(60_000);
            await vi.waitFor(async () => expect((await db.session.findUniqueOrThrow({ where: { id: session.id } })).active).toBe(false));
            expect(enrolled).toEqual(expect.arrayContaining([machine.id, session.id]));
            const falsePackets = reader.emit.mock.calls.filter(([event, value]) => event === 'ephemeral'
                && (value?.type === 'machine-activity' || value?.type === 'activity') && value.active === false);
            expect(falsePackets.map(([, value]) => value.id).sort()).toEqual([machine.id, session.id].sort());
        } finally {
            await Promise.all([producer.stop(), survivor.stop(), machines.stop(), sessions.stop(), stopLocalMachinePresenceTimeout()]);
            survivorRedis.disconnect();
            eventRouter.removeConnection(owner.id, connection);
            vi.useRealTimers();
        }
    });

    it('bootstraps a stored future observation without repair, then recovers only from a fresh admitted beat', async () => {
        const owner = await db.account.create({ data: { publicKey: `presence-future-${randomUUID()}`, encryptionMode: 'plain' } });
        const machine = await createMachine(owner.id);
        const token = await auth.createToken(owner.id, undefined, { signIn: { none: "readiness" }, kind: 'account', authority: 'present_user' });
        const base = Date.now();
        const future = base + 3_600_000;
        const contentAt = new Date('2025-01-01T00:00:00.000Z');
        await db.machine.update({ where: { id: machine.id }, data: { active: true,
            lastActiveAt: new Date(future), updatedAt: contentAt } });
        const publisher = Object.assign(createFakeSocket({ data: { clientType: 'machine-scoped', machineId: machine.id,
            [VERIFIED_MACHINE_INSTALLATION_ID_SOCKET_DATA_KEY]: machine.installationId } }),
            { handshake: { auth: { token } }, disconnect: vi.fn() });
        machineUpdateHandler(owner.id, publisher as unknown as Socket, { operationSocketBatchLimits: {
            ok: true, limits: { maxItems: 200, maxSerializedBytes: 524_288 },
        } });
        const deadlines = createMachinePresenceDeadlineOwner();
        vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
        vi.setSystemTime(base);
        try {
            await deadlines.start();
            const alive = getSocketHandler(publisher, 'machine-alive');
            await alive({ machineId: machine.id, time: base });
            await vi.advanceTimersByTimeAsync(3_659_999);
            expect(await db.machine.findUniqueOrThrow({ where: { id: machine.id },
                select: { active: true, lastActiveAt: true, updatedAt: true } }))
                .toEqual({ active: true, lastActiveAt: new Date(future), updatedAt: contentAt });
            await vi.advanceTimersByTimeAsync(1);
            await vi.waitFor(async () => expect(await db.machine.findUniqueOrThrow({ where: { id: machine.id },
                select: { active: true, lastActiveAt: true, updatedAt: true } }))
                .toEqual({ active: false, lastActiveAt: new Date(future), updatedAt: contentAt }));
            await alive({ machineId: machine.id, time: Date.now() });
            expect(await db.machine.findUniqueOrThrow({ where: { id: machine.id },
                select: { active: true, lastActiveAt: true, updatedAt: true } }))
                .toEqual({ active: true, lastActiveAt: new Date(Date.now()), updatedAt: contentAt });
        } finally {
            await deadlines.stop();
            await stopLocalMachinePresenceTimeout();
            vi.useRealTimers();
        }
    });

    it.each(['armed', 'late-bootstrap'] as const)('does not let a retired row future deadline hide a newly admitted Machine lifetime (%s)', async timing => {
        const previousOwner = await db.account.create({ data: { publicKey: `presence-prior-${randomUUID()}`, encryptionMode: 'plain' } });
        const machine = await createMachine(previousOwner.id);
        const base = Date.now();
        await db.machine.update({ where: { id: machine.id }, data: { active: true, lastActiveAt: new Date(base + 3_600_000) } });
        vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
        vi.setSystemTime(base);
        const findMany = db.machine.findMany;
        let releaseBootstrap!: () => void;
        let capturedBootstrap!: () => void;
        const released = new Promise<void>(resolve => { releaseBootstrap = resolve; });
        const captured = new Promise<void>(resolve => { capturedBootstrap = resolve; });
        let bootstrap: ReturnType<typeof startLocalMachinePresenceTimeout> | undefined;
        try {
            if (timing === 'late-bootstrap') {
                // Hold only the real DB census result after it captured the old
                // row. The new public admission can commit before it is armed.
                db.machine.findMany = new Proxy(findMany, { apply(target, receiver, args: unknown[]) {
                    return Promise.resolve(Reflect.apply(target, receiver, args)).then(async rows => {
                        capturedBootstrap();
                        await released;
                        return rows;
                    });
                } });
                bootstrap = startLocalMachinePresenceTimeout();
                await captured;
                db.machine.findMany = findMany;
            } else await startLocalMachinePresenceTimeout();
            // A deleted row is not the installation identity of a subsequent
            // registration, even when a caller reuses its public Machine id.
            await db.machine.delete({ where: { id: machine.id } });
            const owner = await db.account.create({ data: { publicKey: `presence-next-${randomUUID()}`, encryptionMode: 'plain' } });
            await db.machine.create({ data: { id: machine.id, accountId: owner.id, installationId: 'next-installation',
                metadata: machine.metadata, daemonState: machine.daemonState, dataEncryptionKey: machine.dataEncryptionKey,
                active: false, lastActiveAt: new Date(base) } });
            const token = await auth.createToken(owner.id, undefined, { signIn: { none: "readiness" }, kind: 'account', authority: 'present_user' });
            const publisher = Object.assign(createFakeSocket({ data: { clientType: 'machine-scoped', machineId: machine.id,
                [VERIFIED_MACHINE_INSTALLATION_ID_SOCKET_DATA_KEY]: 'next-installation' } }),
                { handshake: { auth: { token } }, disconnect: vi.fn() });
            machineUpdateHandler(owner.id, publisher as unknown as Socket, { operationSocketBatchLimits: {
                ok: true, limits: { maxItems: 200, maxSerializedBytes: 524_288 },
            } });
            await getSocketHandler(publisher, 'machine-alive')({ time: base });
            releaseBootstrap();
            await bootstrap;
            expect(await db.machine.findUniqueOrThrow({ where: { id: machine.id }, select: { active: true, lastActiveAt: true } }))
                .toEqual({ active: true, lastActiveAt: new Date(base) });
            await vi.advanceTimersByTimeAsync(60_000);
            await vi.waitFor(async () => expect(await db.machine.findUniqueOrThrow({ where: { id: machine.id },
                select: { active: true, lastActiveAt: true } })).toEqual({ active: false, lastActiveAt: new Date(base) }));
        } finally {
            db.machine.findMany = findMany;
            releaseBootstrap();
            await bootstrap;
            await stopLocalMachinePresenceTimeout();
            vi.useRealTimers();
        }
    });

    it('retains failed SQL deadline custody until the existing timeout cadence can settle it', async () => {
        const owner = await db.account.create({ data: { publicKey: `presence-retry-${randomUUID()}`, encryptionMode: 'plain' } });
        const machine = await createMachine(owner.id);
        const base = Date.now();
        await db.machine.update({ where: { id: machine.id }, data: { active: true, lastActiveAt: new Date(base) } });
        const reader = createFakeSocket({ id: `retry-viewer-${owner.id}`, data: { clientType: 'user-scoped' } });
        const connection: ClientConnection = { userId: owner.id, connectionType: 'user-scoped', socket: reader as unknown as Socket };
        eventRouter.addConnection(owner.id, connection);
        const deadlines = createMachinePresenceDeadlineOwner();
        vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
        vi.setSystemTime(base);
        const transaction = db.$transaction;
        let transactionCalls = 0;
        // The exported client is a routing Proxy, not a spy-able own method.
        // Fail only its real database transaction boundary, then restore it.
        db.$transaction = new Proxy(transaction, { apply(target, receiver, args: unknown[]) {
            transactionCalls++;
            if (transactionCalls === 1) return Promise.reject(new Error('transient database boundary unavailable'));
            return Reflect.apply(target, receiver, args);
        } });
        try {
            deadlines.schedule({ accountId: owner.id, machineId: machine.id, lastActiveAt: new Date(base) });
            await vi.advanceTimersByTimeAsync(60_000);
            await vi.waitFor(() => expect(transactionCalls).toBe(1));
            expect(await db.machine.findUniqueOrThrow({ where: { id: machine.id }, select: { active: true } }))
                .toEqual({ active: true });
            await vi.advanceTimersByTimeAsync(60_000);
            await vi.waitFor(async () => expect(await db.machine.findUniqueOrThrow({ where: { id: machine.id },
                select: { active: true, lastActiveAt: true } })).toEqual({ active: false, lastActiveAt: new Date(base) }));
            await vi.waitFor(() => expect(reader.emit.mock.calls.filter(([event, payload]) =>
                event === 'ephemeral' && payload?.type === 'machine-activity')).toHaveLength(1));
            const settled = transactionCalls;
            await vi.advanceTimersByTimeAsync(120_000);
            expect(transactionCalls).toBe(settled);
        } finally {
            db.$transaction = transaction;
            await deadlines.stop();
            eventRouter.removeConnection(owner.id, connection);
            vi.useRealTimers();
        }
    });


    it.each(['current', 'future'] as const)('admits a genuine daemon state publication through the same presence deadline (%s)', async observation => {
        const owner = await db.account.create({ data: { publicKey: `presence-state-${randomUUID()}`, encryptionMode: 'plain' } });
        const machine = await createMachine(owner.id);
        const token = await auth.createToken(owner.id, undefined, { signIn: { none: "readiness" }, kind: 'account', authority: 'present_user' });
        const base = Date.now();
        const priorObservation = observation === 'future' ? base + 3_600_000 : base - 70_000;
        await db.machine.update({ where: { id: machine.id }, data: { active: observation === 'future',
            lastActiveAt: new Date(priorObservation), updatedAt: new Date('2025-01-01T00:00:00.000Z') } });
        const publisher = Object.assign(createFakeSocket({ data: { clientType: 'machine-scoped', machineId: machine.id,
            [VERIFIED_MACHINE_INSTALLATION_ID_SOCKET_DATA_KEY]: machine.installationId } }),
            { handshake: { auth: { token } }, disconnect: vi.fn() });
        machineUpdateHandler(owner.id, publisher as unknown as Socket, { operationSocketBatchLimits: {
            ok: true, limits: { maxItems: 200, maxSerializedBytes: 524_288 },
        } });
        const daemonState = encodePlainMachineStoredContent({ status: 'running', pid: 42 });
        writeAccountStoredContentCompatibilityForSocket(publisher as unknown as Socket,
            evaluateAccountStoredContentSocketCompatibility({
                accountStoredContentCompatibility: CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION,
            }));
        vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
        vi.setSystemTime(base);
        try {
            const reply = vi.fn();
            await getSocketHandler(publisher, 'machine-update-state')({ machineId: machine.id, daemonState,
                expectedVersion: machine.daemonStateVersion, expectedDataEncryptionKey: MACHINE_PLAIN_DATA_KEY_MARKER }, reply);
            expect(reply).toHaveBeenCalledWith({ result: 'success', version: machine.daemonStateVersion + 1 });
            const changed = await db.machine.findUniqueOrThrow({ where: { id: machine.id } });
            expect(changed.daemonState).toBe(daemonState);
            expect(changed.daemonStateVersion).toBe(machine.daemonStateVersion + 1);
            expect(changed.lastActiveAt).toEqual(new Date(observation === 'future' ? priorObservation : base));
            if (observation === 'future') return;
            const changesAfterContent = await db.accountChange.count({ where: { accountId: owner.id } });
            await vi.advanceTimersByTimeAsync(60_000);
            await vi.waitFor(async () => expect(await db.machine.findUniqueOrThrow({ where: { id: machine.id },
                select: { active: true, lastActiveAt: true, updatedAt: true, daemonState: true, daemonStateVersion: true } }))
                .toEqual({ active: false, lastActiveAt: new Date(base), updatedAt: changed.updatedAt,
                    daemonState, daemonStateVersion: machine.daemonStateVersion + 1 }));
            expect(await db.accountChange.count({ where: { accountId: owner.id } })).toBe(changesAfterContent);
        } finally {
            await stopLocalMachinePresenceTimeout();
            vi.useRealTimers();
        }
    });

    it.each([
        { event: 'machine-update-metadata', deadline: false },
        { event: 'machine-update-state', deadline: false },
        { event: 'machine-update-state', deadline: true },
    ] as const)('keeps $event storage failures structural (deadline: $deadline) after actual current-protocol admission', async ({ event, deadline }) => {
        const owner = await db.account.create({ data: { publicKey: `presence-error-${randomUUID()}`, encryptionMode: 'plain' } });
        const machine = await createMachine(owner.id);
        const token = await auth.createToken(owner.id, undefined, { signIn: { none: "readiness" }, kind: 'account', authority: 'present_user' });
        const publisher = Object.assign(createFakeSocket({ data: { clientType: 'machine-scoped', machineId: machine.id,
            [VERIFIED_MACHINE_INSTALLATION_ID_SOCKET_DATA_KEY]: machine.installationId } }),
            { handshake: { auth: { token } }, disconnect: vi.fn() });
        writeAccountStoredContentCompatibilityForSocket(publisher as unknown as Socket,
            evaluateAccountStoredContentSocketCompatibility({
                accountStoredContentCompatibility: CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION,
            }));
        machineUpdateHandler(owner.id, publisher as unknown as Socket, { operationSocketBatchLimits: {
            ok: true, limits: { maxItems: 200, maxSerializedBytes: 524_288 },
        } });
        const transaction = db.$transaction;
        const sentinel = { message: 'database-secret-message', path: '/Users/alice/private/machine.db', token: 'TOKEN_SECRET' };
        db.$transaction = new Proxy(transaction, { apply() { return Promise.reject(deadline
            ? new TransactionDeadlineExceededError(sentinel, 'machine-daemon-state') : sentinel); } });
        const logs = vi.spyOn(logging, 'log');
        const callback = vi.fn();
        try {
            await getSocketHandler(publisher, event)({ machineId: machine.id,
                expectedVersion: event === 'machine-update-state' ? machine.daemonStateVersion : machine.metadataVersion,
                expectedDataEncryptionKey: MACHINE_PLAIN_DATA_KEY_MARKER,
                ...(event === 'machine-update-state' ? { daemonState: machine.daemonState! } : { metadata: machine.metadata }),
            }, callback);
            const errorCode = deadline ? 'database_transaction_timeout' : 'internal_error';
            expect(callback).toHaveBeenCalledWith({ result: 'error', message: deadline ? errorCode : 'Internal error' });
            expect(logs).toHaveBeenCalledWith({ module: 'websocket', level: 'error', event, errorCode }, expect.any(String));
            const outward = JSON.stringify({ logs: logs.mock.calls, responses: callback.mock.calls });
            for (const secret of Object.values(sentinel)) expect(outward).not.toContain(secret);
        } finally { db.$transaction = transaction; logs.mockRestore(); }
    });

    it('keeps 137 Machines renewing for 300 seconds out of content clocks and Account changes', async () => {
        const owner = await db.account.create({ data: { publicKey: `presence-clocks-${randomUUID()}`, encryptionMode: 'plain' } });
        const machines: Awaited<ReturnType<typeof createMachine>>[] = [];
        for (let index = 0; index < 137; index++) machines.push(await createMachine(owner.id));
        const contentAt = new Date('2025-01-01T00:00:00.000Z');
        const base = Date.now() - 300_000;
        await db.machine.updateMany({ where: { accountId: owner.id }, data: {
            active: true, lastActiveAt: new Date(base), updatedAt: contentAt,
        } });
        const before = await db.account.findUniqueOrThrow({ where: { id: owner.id }, select: { seq: true } });
        const changesBefore = await db.accountChange.count({ where: { accountId: owner.id } });

        for (let elapsed = 20_000; elapsed <= 300_000; elapsed += 20_000) {
            await inTx(async tx => {
                for (const machine of machines) await persistMachinePresence(tx, {
                    accountId: owner.id, machineId: machine.id, timestamp: base + elapsed,
                });
            }, { transactionClass: 'presence-clock-contract' });
        }

        expect(await db.machine.count({ where: { accountId: owner.id, updatedAt: { not: contentAt } } }))
            .toBe(0);
        expect(await db.machine.count({ where: { accountId: owner.id, active: true, lastActiveAt: new Date(base + 300_000) } }))
            .toBe(137);
        expect(await db.account.findUniqueOrThrow({ where: { id: owner.id }, select: { seq: true } })).toEqual(before);
        expect(await db.accountChange.count({ where: { accountId: owner.id } })).toBe(changesBefore);

        // A real content writer still advances its clock. A later presence write
        // must retain that committed value, rather than restoring an old sample.
        const changed = await db.machine.update({ where: { id: machines[0]!.id }, data: { metadata: 'changed-content' } });
        expect(changed.updatedAt.getTime()).toBeGreaterThan(contentAt.getTime());
        await persistMachinePresence(db, { accountId: owner.id, machineId: changed.id, timestamp: base + 320_000 });
        expect(await db.machine.findUniqueOrThrow({ where: { id: changed.id }, select: { metadata: true, updatedAt: true, lastActiveAt: true } }))
            .toEqual({ metadata: changed.metadata, updatedAt: changed.updatedAt, lastActiveAt: new Date(base + 320_000) });
    });

    it.each(['custodian', 'revoked', 'replaced', 'newer-observation'] as const)(
        'does not revive a queued Machine after its %s fence changes', async loss => {
            const owner = await db.account.create({ data: { publicKey: `presence-fence-${randomUUID()}`, encryptionMode: 'plain' } });
            const machine = await createMachine(owner.id);
            const base = Date.now() - 100_000;
            await db.machine.update({ where: { id: machine.id }, data: { lastActiveAt: new Date(base) } });
            if (loss === 'custodian') {
                const nextOwner = await db.account.create({ data: { publicKey: `presence-next-${randomUUID()}`, encryptionMode: 'plain' } });
                await db.machine.update({ where: { id: machine.id }, data: { accountId: nextOwner.id } });
            } else if (loss === 'revoked') {
                await db.machine.update({ where: { id: machine.id }, data: { revokedAt: new Date() } });
            } else if (loss === 'replaced') {
                const replacement = await createMachine(owner.id);
                await db.machine.update({ where: { id: machine.id }, data: { replacedByMachineId: replacement.id } });
            } else {
                await db.machine.update({ where: { id: machine.id }, data: { lastActiveAt: new Date(base + 80_000) } });
            }
            const select = { active: true, lastActiveAt: true, updatedAt: true } as const;
            const before = await db.machine.findUniqueOrThrow({ where: { id: machine.id }, select });
            await persistMachinePresence(db, { accountId: owner.id, machineId: machine.id, timestamp: base + 40_000 });
            expect(await db.machine.findUniqueOrThrow({ where: { id: machine.id }, select })).toEqual(before);
        },
    );

    // Machine.accountId never changes after registration, so custodian loss is not a reachable case.
    it.each(['installation', 'revoked', 'scope', 'private_payload'] as const)(
        'admits content-free usage source settlement only while publisher authority is current (%s)', async loss => {
            const owner = await db.account.create({ data: { publicKey: `usage-${randomUUID()}`, encryptionMode: 'plain' } });
            const machine = await createMachine(owner.id);
            const token = await auth.createToken(owner.id, undefined, { signIn: { none: "readiness" }, kind: 'account', authority: 'present_user' });
            const reader = Object.assign(createFakeSocket({ id: `usage-reader-${randomUUID()}`, data: { clientType: 'user-scoped' } }),
                { disconnect: vi.fn() });
            const connection: ClientConnection = { userId: owner.id, connectionType: 'user-scoped', socket: reader as unknown as Socket };
            eventRouter.addConnection(owner.id, connection);
            const publisher = Object.assign(createFakeSocket({ data: {
                clientType: 'machine-scoped', machineId: machine.id,
                [VERIFIED_MACHINE_INSTALLATION_ID_SOCKET_DATA_KEY]: machine.installationId,
            } }), { handshake: { auth: { token } }, disconnect: vi.fn() });
            machineUpdateHandler(owner.id, publisher as unknown as Socket, { operationSocketBatchLimits: {
                ok: true, limits: { maxItems: 200, maxSerializedBytes: 524_288 },
            } });
            const payload = { type: 'usage-sources-invalidated', machineId: machine.id, installationId: machine.installationId };
            publisher.disconnect.mockImplementation(() => { publisher.connected = false; });
            const publisherConnection: ClientConnection = { userId: owner.id, connectionType: 'machine-scoped', machineId: machine.id,
                socket: publisher as unknown as Socket };
            eventRouter.addConnection(owner.id, publisherConnection);
            const wakes = () => reader.emit.mock.calls.filter(([event, value]) => event === 'ephemeral' && value?.type === payload.type)
                .map(([, value]) => value);
            try {
                const invalidate = getSocketHandler(publisher, payload.type);
                await invalidate(payload);
                expect(wakes()).toEqual([payload]);
                reader.emit.mockClear();
                // Losses arrive through their canonical owners, which disconnect the admitted socket.
                if (loss === 'installation') await inTx(tx => updateMachineInstallationIdentityInTx(tx, machine, { installationId: 'replacement' }));
                if (loss === 'revoked') await inTx(tx => revokeMachineInTx(tx, { accountId: owner.id, machineId: machine.id }));
                if (loss === 'installation' || loss === 'revoked') expect(publisher.connected).toBe(false);
                if (loss === 'scope') publisher.data!.clientType = 'user-scoped';
                await invalidate(loss === 'private_payload' ? { ...payload, root: '/private/source' } : payload);
                expect(wakes()).toEqual([]);
            } finally {
                eventRouter.removeConnection(owner.id, publisherConnection);
                eventRouter.removeConnection(owner.id, connection);
            }
        },
    );

    it.each([
        ['execution-run-updated', {}],
        ['execution-run-updated', { transcriptChanged: true }],
        ['scm-diff-summary-result-updated', {}],
    ] as const)('publishes %s %j only to its Account while the exact Machine publisher remains current', async (event, activity) => {
        const owner = await db.account.create({ data: { publicKey: `run-owner-${randomUUID()}`, encryptionMode: 'plain' } });
        const shared = await db.account.create({ data: { publicKey: `run-shared-${randomUUID()}`, encryptionMode: 'plain' } });
        const machine = await createMachine(owner.id);
        expect(await inTx(tx => setMachineAccessGrantInTx(tx, { actorAccountId: owner.id, machineId: machine.id,
            principal: { kind: 'account', accountId: shared.id }, level: 'view' }))).toMatchObject({ kind: 'saved' });
        const readers = [owner, shared].map(account => {
            const socket = Object.assign(createFakeSocket({ id: `run-reader-${account.id}`, data: { clientType: 'user-scoped' } }),
                { disconnect: vi.fn() });
            const connection: ClientConnection = { userId: account.id, connectionType: 'user-scoped', socket: socket as unknown as Socket };
            eventRouter.addConnection(account.id, connection);
            return { accountId: account.id, socket, connection };
        });
        const token = await auth.createToken(owner.id, undefined, { signIn: { none: "readiness" }, kind: 'account', authority: 'present_user' });
        const publisher = Object.assign(createFakeSocket({ data: {
            clientType: 'machine-scoped', machineId: machine.id,
            [VERIFIED_MACHINE_INSTALLATION_ID_SOCKET_DATA_KEY]: machine.installationId,
        } }), { handshake: { auth: { token } }, disconnect: vi.fn() });
        machineUpdateHandler(owner.id, publisher as unknown as Socket, { operationSocketBatchLimits: {
            ok: true, limits: { maxItems: 200, maxSerializedBytes: 524_288 },
        } });
        const identity = event === 'execution-run-updated' ? { runId: 'detached-run' }
            : ScmDiffSummaryResultRevisionHintSchema.parse({ resultId: 'accepted-proposal', revision: 10 });
        const payload = { machineId: machine.id, installationId: machine.installationId, ...identity, ...activity };
        const outboundType = 'transcriptChanged' in activity ? EXECUTION_RUN_MACHINE_TRANSCRIPT_UPDATED_TYPE_V1 : event;
        publisher.disconnect.mockImplementation(() => { publisher.connected = false; });
        const publisherConnection: ClientConnection = { userId: owner.id, connectionType: 'machine-scoped', machineId: machine.id,
            socket: publisher as unknown as Socket };
        eventRouter.addConnection(owner.id, publisherConnection);
        const updates = (index: number) => readers[index]!.socket.emit.mock.calls
            .filter(([name, value]) => name === 'ephemeral' && (value?.type === event || value?.type === outboundType))
            .map(([, value]) => value);
        try {
            const publish = getSocketHandler(publisher, event);
            await publish(payload);
            expect(updates(0)).toEqual([{ type: outboundType, machineId: machine.id, ...identity }]);
            expect(updates(1)).toEqual([]);
            readers[0]!.socket.emit.mockClear();
            for (const invalid of [{ ...payload, machineId: 'another-machine' }, { ...payload, installationId: 'another-installation' },
                { ...payload, privateContent: 'must-not-cross-this-boundary' }]) await publish(invalid);
            expect(updates(0)).toEqual([]);
            publisher.data!.clientType = 'user-scoped';
            await publish(payload);
            expect(updates(0)).toEqual([]);
            publisher.data!.clientType = 'machine-scoped';
            // An installation change disconnects the admitted socket through its canonical owner.
            await inTx(tx => updateMachineInstallationIdentityInTx(tx, machine, { installationId: 'replacement-installation' }));
            expect(publisher.connected).toBe(false);
            await publish(payload);
            expect(updates(0)).toEqual([]);
            // The daemon reconnects under its restored, verified installation.
            const installationId = machine.installationId;
            if (!installationId) throw new Error('Expected an installed publisher Machine');
            await inTx(tx => updateMachineInstallationIdentityInTx(tx, { ...machine, installationId: 'replacement-installation' },
                { installationId }));
            publisher.connected = true;
            await publish(payload);
            expect(updates(0)).toHaveLength(1);
            readers[0]!.socket.emit.mockClear();
            expect(await inTx(tx => setAccountStatusInTx(tx, { actorAccountId: owner.id, targetAccountId: owner.id,
                status: 'suspended', authority: 'account_erasure' }))).toEqual({ status: 'applied' });
            expect(publisher.connected).toBe(false);
            await publish(payload);
            expect(updates(0)).toEqual([]);
            expect(updates(1)).toEqual([]);
        } finally {
            eventRouter.removeConnection(owner.id, publisherConnection);
            for (const reader of readers) eventRouter.removeConnection(reader.accountId, reader.connection);
        }
    });

    it.each([
        { event: 'execution-run-updated', kind: 'lifecycle', mode: 'plain', accessClass: 'full' },
        { event: 'scm-diff-summary-result-updated', kind: 'lifecycle', mode: 'plain', accessClass: 'full' },
        { event: 'execution-run-updated', kind: 'transcript', mode: 'plain', accessClass: 'full' },
        { event: 'execution-run-updated', kind: 'transcript', mode: 'plain', accessClass: 'restricted' },
        { event: 'execution-run-updated', kind: 'transcript', mode: 'e2ee', accessClass: 'full' },
        { event: 'execution-run-updated', kind: 'transcript', mode: 'e2ee', accessClass: 'restricted' },
    ] as const)('delivers $event $kind only to the signed requester ($mode, $accessClass)', async ({ event, kind, mode, accessClass }) => {
        const custodian = await db.account.create({ data: { publicKey: `hint-custodian-${randomUUID()}`, encryptionMode: 'plain' } });
        const requester = await db.account.create({ data: { publicKey: `hint-requester-${randomUUID()}`, encryptionMode: mode } });
        const otherGuest = await db.account.create({ data: { encryptionMode: 'plain' } });
        const colleague = await db.account.create({ data: { encryptionMode: 'plain' } });
        const machine = await createMachine(custodian.id);
        await db.machine.update({ where: { id: machine.id }, data: { accessClass } });
        expect(await inTx(tx => setMachineAccessGrantInTx(tx, { actorAccountId: custodian.id, machineId: machine.id,
            principal: { kind: 'account', accountId: requester.id }, level: 'admin' }))).toMatchObject({ kind: 'saved' });
        expect(await inTx(tx => setMachineAccessGrantInTx(tx, { actorAccountId: custodian.id, machineId: machine.id,
            principal: { kind: 'account', accountId: otherGuest.id }, level: 'admin' }))).toMatchObject({ kind: 'saved' });
        const envelope = { v: 1 as const, requestId: randomUUID(), target: { kind: 'machine' as const, machineId: machine.id },
            input: { cwd: '/workspace' } };
        const executionAuthorization = await auth.mintExternalActionExecutionAuthorization({ accountId: requester.id,
            authentication: { kind: 'account', tokenEpoch: requester.tokenEpoch }, serverIdentityId: await getOrCreateServerIdentityId(),
            machineId: machine.id, actionId: 'execution.run.start', target: envelope.target, requestId: envelope.requestId,
            requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope) }, { input: envelope.input });
        const otherMachine = await createMachine(custodian.id);
        const otherEnvelope = { ...envelope, target: { kind: 'machine' as const, machineId: otherMachine.id } };
        const otherAuthorization = await auth.mintExternalActionExecutionAuthorization({ accountId: custodian.id,
            authentication: { kind: 'account', tokenEpoch: custodian.tokenEpoch }, serverIdentityId: await getOrCreateServerIdentityId(),
            machineId: otherMachine.id, actionId: 'execution.run.start', target: otherEnvelope.target, requestId: otherEnvelope.requestId,
            requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(otherEnvelope) }, { input: otherEnvelope.input });
        const readers = [custodian, requester, otherGuest, colleague].map(account => {
            const socket = Object.assign(createFakeSocket({ id: `hint-reader-${account.id}`, data: { clientType: 'user-scoped' } }),
                { disconnect: vi.fn() });
            const connection: ClientConnection = { userId: account.id, connectionType: 'user-scoped', socket: socket as unknown as Socket };
            eventRouter.addConnection(account.id, connection);
            return { accountId: account.id, socket, connection };
        });
        const publisher = Object.assign(createFakeSocket({ data: { clientType: 'machine-scoped', machineId: machine.id,
            [VERIFIED_MACHINE_INSTALLATION_ID_SOCKET_DATA_KEY]: machine.installationId } }), { disconnect: vi.fn() });
        machineUpdateHandler(custodian.id, publisher as unknown as Socket, { operationSocketBatchLimits: {
            ok: true, limits: { maxItems: 200, maxSerializedBytes: 524_288 },
        } });
        const identity = event === 'execution-run-updated' ? { runId: 'requester-run' } : { resultId: 'requester-result', revision: 2 };
        const activity = kind === 'transcript' ? { transcriptChanged: true } : {};
        const outboundType = kind === 'transcript' ? EXECUTION_RUN_MACHINE_TRANSCRIPT_UPDATED_TYPE_V1 : event;
        const payload = { machineId: machine.id, installationId: machine.installationId, ...identity, ...activity,
            executionAuthorizationToken: executionAuthorization.token };
        const updates = (index: number) => readers[index]!.socket.emit.mock.calls
            .filter(([name, value]) => name === 'ephemeral'
                && (value?.type === event || value?.type === EXECUTION_RUN_MACHINE_TRANSCRIPT_UPDATED_TYPE_V1)).map(([, value]) => value);
        try {
            const publish = getSocketHandler(publisher, event);
            await publish({ machineId: machine.id, installationId: machine.installationId, ...identity, ...activity });
            expect(updates(0)).toEqual([{ type: outboundType, machineId: machine.id, ...identity }]);
            expect(updates(1)).toEqual([]);
            readers[0]!.socket.emit.mockClear();
            const acknowledge = vi.fn();
            await publish(payload, acknowledge);
            expect(updates(1)).toEqual([{ type: outboundType, machineId: machine.id, ...identity }]);
            expect(updates(0)).toEqual([]);
            expect(updates(2)).toEqual([]);
            expect(updates(3)).toEqual([]);
            if (kind === 'transcript') expect(acknowledge).toHaveBeenCalledOnce();
            readers[1]!.socket.emit.mockClear();
            // The opaque token is the existing signed admission; the daemon never supplies a recipient.
            for (const invalid of [
                { ...payload, executionAuthorizationToken: otherAuthorization.token },
                { ...payload, executionAuthorizationToken: 'invalid' },
                { ...payload, executionAuthorizationToken: executionAuthorization.token.slice(0, -8) },
                { ...payload, installationId: 'another-installation' },
                { ...payload, recipientAccountId: custodian.id },
            ]) await publish(invalid);
            expect(updates(1)).toEqual([]);
            expect(updates(0)).toEqual([]);
            if (kind === 'transcript') {
                expect(await inTx(tx => removeMachineAccessGrantInTx(tx, { actorAccountId: custodian.id, machineId: machine.id,
                    principal: { kind: 'account', accountId: requester.id } }))).toMatchObject({ kind: 'removed' });
                acknowledge.mockClear();
                await publish(payload, acknowledge);
                expect(acknowledge).toHaveBeenCalledOnce();
                for (const index of readers.keys()) expect(updates(index)).toEqual([]);
            }
        } finally {
            for (const reader of readers) eventRouter.removeConnection(reader.accountId, reader.connection);
        }
    });

    // OWNER-RULINGS 2026-11-16 "Remove overbuilt re-reads": the handshake admitted this exact
    // custodian Machine socket and installation; revoke and installation change disconnect it by push.
    // A content-free invalidation to the same Account therefore reads no Machine row per event.
    it('relays content-free Machine invalidations from the admitted socket without a Machine read per event', async () => {
        const owner = await db.account.create({ data: { publicKey: `relay-${randomUUID()}`, encryptionMode: 'plain' } });
        const machine = await createMachine(owner.id);
        const reader = Object.assign(createFakeSocket({ id: `relay-reader-${randomUUID()}`, data: { clientType: 'user-scoped' } }),
            { disconnect: vi.fn() });
        const connection: ClientConnection = { userId: owner.id, connectionType: 'user-scoped', socket: reader as unknown as Socket };
        eventRouter.addConnection(owner.id, connection);
        const publisher = Object.assign(createFakeSocket({ data: {
            clientType: 'machine-scoped', machineId: machine.id,
            [VERIFIED_MACHINE_INSTALLATION_ID_SOCKET_DATA_KEY]: machine.installationId,
        } }), { disconnect: vi.fn() });
        machineUpdateHandler(owner.id, publisher as unknown as Socket, { operationSocketBatchLimits: {
            ok: true, limits: { maxItems: 200, maxSerializedBytes: 524_288 },
        } });
        const installationId = machine.installationId;
        const events = [
            ['execution-run-updated', { machineId: machine.id, installationId, runId: 'detached-run' }],
            ['execution-run-updated', { machineId: machine.id, installationId, runId: 'detached-run', transcriptChanged: true }],
            ['scm-diff-summary-result-updated', { machineId: machine.id, installationId,
                ...ScmDiffSummaryResultRevisionHintSchema.parse({ resultId: 'accepted-proposal', revision: 10 }) }],
            ['usage-sources-invalidated', { type: 'usage-sources-invalidated', machineId: machine.id, installationId }],
        ] as const;
        const reads: string[] = [];
        const stopObserving = observeSqliteRequests({ before: request => {
            reads.push(`${request.model}.${request.action}`);
        } });
        try {
            for (const [event, payload] of events) {
                for (let index = 0; index < 3; index += 1) await getSocketHandler(publisher, event)(payload);
            }
            expect(reader.emit.mock.calls.filter(([name]) => name === 'ephemeral')).toHaveLength(events.length * 3);
            expect(reads).toEqual([]);
        } finally {
            stopObserving();
            eventRouter.removeConnection(owner.id, connection);
        }
    });

    it('re-checks a machine-scoped socket once when its revoke push may have missed it, and disconnects it', async () => {
        const owner = await db.account.create({ data: { publicKey: `reconfirm-${randomUUID()}`, encryptionMode: 'plain' } });
        const machine = await createMachine(owner.id);
        const machineSocket = () => Object.assign(createFakeSocket({ data: { userId: owner.id,
            clientType: 'machine-scoped', machineId: machine.id,
            [VERIFIED_MACHINE_INSTALLATION_ID_SOCKET_DATA_KEY]: machine.installationId } }), { disconnect: vi.fn() });
        const admitted = machineSocket();
        const userScoped = Object.assign(createFakeSocket({ data: { userId: owner.id, clientType: 'user-scoped' } }),
            { disconnect: vi.fn() });
        let machineReads = 0;
        const stopObserving = observeSqliteRequests({ before: request => {
            if (request.model === 'Machine') machineReads += 1;
        } });
        try {
            expect(await isMachineScopedSocketAdmissionCurrent(admitted as unknown as Socket, owner.id)).toBe(true);
            expect(machineReads).toBe(1);
            // A revoke committed before this socket joined its Machine room: the push could not reach it.
            await db.machine.update({ where: { id: machine.id }, data: { revokedAt: new Date() } });
            expect(await isMachineScopedSocketAdmissionCurrent(machineSocket() as unknown as Socket, owner.id)).toBe(false);
            machineReads = 0;
            await reconfirmMachineScopedSocketAdmissions([admitted, userScoped] as unknown as Socket[]);
            expect(admitted.disconnect).toHaveBeenCalledWith(true);
            expect(userScoped.disconnect).not.toHaveBeenCalled();
            expect(machineReads).toBe(1);
        } finally {
            stopObserving();
        }
    });

    it('re-checks signed Machine sockets with the sign-in owner rule: gone, foreign, stale and withdrawn-legacy credentials disconnect', async () => {
        const owner = await db.account.create({ data: { publicKey: `reconfirm-signin-${randomUUID()}`, encryptionMode: 'plain' } });
        const other = await db.account.create({ data: { publicKey: `reconfirm-signin-other-${randomUUID()}`, encryptionMode: 'plain' } });
        const machine = await createMachine(owner.id);
        const kept = await db.accountSignIn.create({ data: { accountId: owner.id, kind: 'terminal' } });
        const removed = await db.accountSignIn.create({ data: { accountId: owner.id, kind: 'terminal' } });
        const foreign = await db.accountSignIn.create({ data: { accountId: other.id, kind: 'terminal' } });
        const signedSocket = (signedCredential: Readonly<{ tokenEpoch: number; signInId?: string; legacySignIn?: boolean }>) =>
            Object.assign(createFakeSocket({ data: { userId: owner.id, clientType: 'machine-scoped', machineId: machine.id,
                [VERIFIED_MACHINE_INSTALLATION_ID_SOCKET_DATA_KEY]: machine.installationId,
                ...(signedCredential.signInId ? { signInId: signedCredential.signInId } : {}),
                signedCredential: { accountId: owner.id, ...signedCredential } } }), { disconnect: vi.fn() });
        const current = signedSocket({ tokenEpoch: owner.tokenEpoch, signInId: kept.id });
        const signedOut = signedSocket({ tokenEpoch: owner.tokenEpoch, signInId: removed.id });
        const otherAccountsRow = signedSocket({ tokenEpoch: owner.tokenEpoch, signInId: foreign.id });
        const staleEpoch = signedSocket({ tokenEpoch: owner.tokenEpoch + 1, signInId: kept.id });
        const legacy = signedSocket({ tokenEpoch: owner.tokenEpoch, legacySignIn: true });
        await db.accountSignIn.delete({ where: { id: removed.id } });
        await db.account.update({ where: { id: owner.id }, data: { legacySignInsRevoked: true } });

        await reconfirmMachineScopedSocketAdmissions([current, signedOut, otherAccountsRow, staleEpoch, legacy] as unknown as Socket[]);

        expect(current.disconnect).not.toHaveBeenCalled();
        for (const socket of [signedOut, otherAccountsRow, staleEpoch, legacy]) expect(socket.disconnect).toHaveBeenCalledWith(true);
        for (const socket of [signedOut, otherAccountsRow, staleEpoch, legacy]) {
            const { signedCredential } = (socket as unknown as { data: { signedCredential: Parameters<typeof auth.isSignedCredentialCurrent>[1] } }).data;
            expect(await auth.isSignedCredentialCurrent(db, signedCredential)).toBeNull();
        }
        expect(await auth.isSignedCredentialCurrent(db, { accountId: owner.id, tokenEpoch: owner.tokenEpoch, signInId: kept.id })).not.toBeNull();
    });

    it('disconnects a signed Machine socket when its predecessor installation is retired', async () => {
        const owner = await db.account.create({ data: { encryptionMode: 'e2ee' } });
        const installationId = randomUUID();
        const machine = await db.machine.create({ data: {
            id: randomUUID(), accountId: owner.id, installationId, installationPublicKey: new Uint8Array(32),
            installationKeyIsPredecessor: true, metadata: 'opaque predecessor metadata',
        } });
        const signedCredential = {
            accountId: owner.id, tokenEpoch: owner.tokenEpoch, legacySignIn: true,
            predecessorMachine: { machineId: machine.id, installationId },
        } satisfies Parameters<typeof auth.isSignedCredentialCurrent>[1];
        const admitted = Object.assign(createFakeSocket({ data: { userId: owner.id,
            clientType: 'machine-scoped', machineId: machine.id,
            [VERIFIED_MACHINE_INSTALLATION_ID_SOCKET_DATA_KEY]: installationId, signedCredential,
        } }), { disconnect: vi.fn() });
        const sockets = [admitted] as unknown as Socket[];

        expect(await auth.isSignedCredentialCurrent(db, signedCredential)).not.toBeNull();
        await reconfirmMachineScopedSocketAdmissions(sockets);
        expect(admitted.disconnect).not.toHaveBeenCalled();

        const signIn = await db.accountSignIn.create({ data: { accountId: owner.id, kind: 'terminal' } });
        await db.machine.update({ where: { id: machine.id }, data: { signInId: signIn.id, installationKeyIsPredecessor: false } });

        await reconfirmMachineScopedSocketAdmissions(sockets);
        expect(admitted.disconnect).toHaveBeenCalledWith(true);
    });

    // P03 ORCH 2026-11-16: a failed backstop read keeps the socket (no reconnect storm during a
    // database outage), logs on a default-on warn signal, and the next reconcile re-checks it.
    it('keeps a machine-scoped socket on a failed backstop read, reports it, and re-checks at the next reconcile', async () => {
        const owner = await db.account.create({ data: { publicKey: `reconfirm-fail-${randomUUID()}`, encryptionMode: 'plain' } });
        const machine = await createMachine(owner.id);
        const admitted = Object.assign(createFakeSocket({ data: { userId: owner.id,
            clientType: 'machine-scoped', machineId: machine.id,
            [VERIFIED_MACHINE_INSTALLATION_ID_SOCKET_DATA_KEY]: machine.installationId } }), { disconnect: vi.fn() });
        await db.machine.update({ where: { id: machine.id }, data: { revokedAt: new Date() } });
        const warnings = vi.spyOn(logging, 'log');
        let failNextMachineRead = true;
        const stopObserving = observeSqliteRequests({ before: request => {
            if (request.model !== 'Machine' || !failNextMachineRead) return;
            failNextMachineRead = false;
            throw new Error('transient database boundary unavailable');
        } });
        try {
            await reconfirmMachineScopedSocketAdmissions([admitted] as unknown as Socket[]);
            expect(admitted.disconnect).not.toHaveBeenCalled();
            expect(warnings).toHaveBeenCalledWith(expect.objectContaining({ level: 'warn', event: 'machine_socket_reconfirm_failed' }),
                expect.any(String));
            await reconfirmMachineScopedSocketAdmissions([admitted] as unknown as Socket[]);
            expect(admitted.disconnect).toHaveBeenCalledWith(true);
        } finally {
            stopObserving();
            warnings.mockRestore();
        }
    });

    it('publishes only safe Machine liveness to owner, Manage and Use, excluding outsiders and retired grants', async () => {
        const account = () => db.account.create({ data: { publicKey: `presence-${randomUUID()}`, encryptionMode: 'plain' } });
        const [owner, manager, user, outsider] = await Promise.all([account(), account(), account(), account()]);
        const machine = await createMachine(owner.id);
        for (const [recipient, level] of [[manager, 'admin'], [user, 'view']] as const) {
            expect(await inTx(tx => setMachineAccessGrantInTx(tx, { actorAccountId: owner.id, machineId: machine.id,
                principal: { kind: 'account', accountId: recipient.id }, level }))).toMatchObject({ kind: 'saved' });
        }
        await db.session.create({ data: { accountId: user.id, tag: randomUUID(), metadata: 'private-requester-title-and-content' } });
        const connections: ClientConnection[] = [];
        // Only the Socket.IO adapter is replaced. EventRouter, authentication,
        // C41 grants/membership and the presence cache execute their real owners.
        const recipients = [owner, manager, user, outsider].map(account => {
            const socket = Object.assign(createFakeSocket({ id: `presence-${account.id}`, data: { clientType: 'user-scoped' } }),
                { disconnect: vi.fn() });
            const connection: ClientConnection = { userId: account.id, connectionType: 'user-scoped', socket: socket as unknown as Socket };
            eventRouter.addConnection(account.id, connection);
            connections.push(connection);
            return { accountId: account.id, socket, activities: () => socket.emit.mock.calls
                .filter(([event, payload]) => event === 'ephemeral' && payload?.type === 'machine-activity')
                .map(([, payload]) => payload) };
        });
        const token = await auth.createToken(owner.id, undefined, { signIn: { none: "readiness" }, kind: 'account', authority: 'present_user' });
        const publisher = Object.assign(createFakeSocket({ id: `publisher-${machine.id}`, data: {
            clientType: 'machine-scoped', machineId: machine.id,
            [VERIFIED_MACHINE_INSTALLATION_ID_SOCKET_DATA_KEY]: machine.installationId,
        } }), { handshake: { auth: { token } }, disconnect: vi.fn() });
        const publisherConnection: ClientConnection = { userId: owner.id, connectionType: 'machine-scoped', machineId: machine.id,
            socket: publisher as unknown as Socket };
        eventRouter.addConnection(owner.id, publisherConnection);
        connections.push(publisherConnection);
        machineUpdateHandler(owner.id, publisher as unknown as Socket, { operationSocketBatchLimits: {
            ok: true, limits: { maxItems: 200, maxSerializedBytes: 524_288 },
        } });
        try {
            vi.useFakeTimers({ toFake: ['Date'] });
            const timestamp = Date.now();
            await getSocketHandler(publisher, 'machine-alive')({ time: timestamp });
            const expected = { type: 'machine-activity', id: machine.id, active: true, activeAt: timestamp };
            for (const recipient of recipients.slice(0, 3)) expect(recipient.activities()).toEqual([expected]);
            expect(recipients[3].activities()).toEqual([]);
            expect(publisher.emit.mock.calls.filter(([event]) => event === 'ephemeral')).toEqual([]);
            for (const recipient of recipients.slice(0, 3)) {
                expect(Object.keys(recipient.activities()[0]).sort()).toEqual(['active', 'activeAt', 'id', 'type']);
                expect(JSON.stringify(recipient.activities())).not.toContain('private-requester-title-and-content');
            }
            // Only a real transition resolves the new audience after grant changes.
            expect(await markMachinePresenceInactive(db, { accountId: owner.id, machineId: machine.id,
                lastActiveAt: new Date(timestamp) })).toBe(1);
            expect(await inTx(tx => removeMachineAccessGrantInTx(tx, { actorAccountId: owner.id, machineId: machine.id,
                principal: { kind: 'account', accountId: manager.id } }))).toMatchObject({ kind: 'removed' });
            await db.account.update({ where: { id: user.id }, data: { status: 'suspended' } });
            for (const recipient of recipients) recipient.socket.emit.mockClear();
            const nextTimestamp = timestamp + 1;
            vi.setSystemTime(nextTimestamp);
            await getSocketHandler(publisher, 'machine-alive')({ machineId: machine.id, time: nextTimestamp });
            expect(recipients[0].activities()).toEqual([{ ...expected, activeAt: nextTimestamp }]);
            for (const recipient of recipients.slice(1)) expect(recipient.activities()).toEqual([]);
        } finally {
            for (const connection of connections) eventRouter.removeConnection(connection.userId, connection);
            vi.useRealTimers();
        }
    });

    it.each(['installation', 'replacement'] as const)('keeps the stale installed publisher fence when the Machine loses its %s', async loss => {
        const owner = await db.account.create({ data: { publicKey: `publisher-${randomUUID()}`, encryptionMode: 'plain' } });
        const machine = await createMachine(owner.id);
        const token = await auth.createToken(owner.id, undefined, { signIn: { none: "readiness" }, kind: 'account', authority: 'present_user' });
        const reader = Object.assign(createFakeSocket({ id: `reader-${randomUUID()}`, data: { clientType: 'user-scoped' } }),
            { disconnect: vi.fn() });
        const connection: ClientConnection = { userId: owner.id, connectionType: 'user-scoped', socket: reader as unknown as Socket };
        eventRouter.addConnection(owner.id, connection);
        const publisher = Object.assign(createFakeSocket({ id: `publisher-${machine.id}`, data: {
            clientType: 'machine-scoped', machineId: machine.id,
            [VERIFIED_MACHINE_INSTALLATION_ID_SOCKET_DATA_KEY]: machine.installationId,
        } }), { handshake: { auth: { token } }, disconnect: vi.fn() });
        machineUpdateHandler(owner.id, publisher as unknown as Socket, { operationSocketBatchLimits: {
            ok: true, limits: { maxItems: 200, maxSerializedBytes: 524_288 },
        } });
        try {
            await getSocketHandler(publisher, 'machine-alive')({ machineId: machine.id, time: Date.now() });
            expect(reader.emit.mock.calls.filter(([event, payload]) => event === 'ephemeral' && payload?.type === 'machine-activity'))
                .toHaveLength(1);
            reader.emit.mockClear();
            if (loss === 'installation') {
                await db.machine.update({ where: { id: machine.id }, data: { installationId: 'replacement-installation' } });
            } else {
                const replacement = await createMachine(owner.id);
                await db.machine.update({ where: { id: machine.id }, data: { replacedByMachineId: replacement.id } });
            }
            // Installation/replacement remains a write fence, independent of credential admission.
            expect(publisher.connected).toBe(true);
            const beforeDeniedBeat = await db.machine.findUniqueOrThrow({ where: { id: machine.id },
                select: { active: true, lastActiveAt: true, updatedAt: true } });
            await getSocketHandler(publisher, 'machine-alive')({ machineId: machine.id, time: Date.now() });
            expect(reader.emit.mock.calls.filter(([event, payload]) => event === 'ephemeral' && payload?.type === 'machine-activity'))
                .toEqual([]);
            expect(await db.machine.findUniqueOrThrow({ where: { id: machine.id },
                select: { active: true, lastActiveAt: true, updatedAt: true } })).toEqual(beforeDeniedBeat);
        } finally {
            eventRouter.removeConnection(owner.id, connection);
        }
    });

    it('preserves an authenticated custodian heartbeat for a genuinely uninstalled predecessor Machine', async () => {
        const owner = await db.account.create({ data: { publicKey: `legacy-presence-${randomUUID()}`, encryptionMode: 'plain' } });
        const machine = await createMachine(owner.id);
        await db.machine.update({ where: { id: machine.id }, data: { installationId: null } });
        const token = await auth.createToken(owner.id, undefined, { signIn: { none: "readiness" }, kind: 'account', authority: 'present_user' });
        const reader = Object.assign(createFakeSocket({ id: `legacy-reader-${randomUUID()}`, data: { clientType: 'user-scoped' } }),
            { disconnect: vi.fn() });
        const connection: ClientConnection = { userId: owner.id, connectionType: 'user-scoped', socket: reader as unknown as Socket };
        eventRouter.addConnection(owner.id, connection);
        const publisher = Object.assign(createFakeSocket({ id: `legacy-publisher-${machine.id}`, data: {
            clientType: 'machine-scoped', machineId: machine.id,
        } }), { handshake: { auth: { token } }, disconnect: vi.fn() });
        machineUpdateHandler(owner.id, publisher as unknown as Socket, { operationSocketBatchLimits: {
            ok: true, limits: { maxItems: 200, maxSerializedBytes: 524_288 },
        } });
        try {
            const timestamp = Date.now();
            await getSocketHandler(publisher, 'machine-alive')({ machineId: machine.id, time: timestamp });
            const receivedAt = Date.now();
            const stored = await db.machine.findUniqueOrThrow({ where: { id: machine.id }, select: { lastActiveAt: true } });
            const serverTimestamp = stored.lastActiveAt.getTime();
            expect(reader.emit.mock.calls.filter(([event, payload]) => event === 'ephemeral' && payload?.type === 'machine-activity')
                .map(([, payload]) => payload))
                .toEqual([{ type: 'machine-activity', id: machine.id, active: true, activeAt: serverTimestamp }]);
            expect(serverTimestamp).toBeGreaterThanOrEqual(timestamp);
            expect(serverTimestamp).toBeLessThanOrEqual(receivedAt);
        } finally {
            eventRouter.removeConnection(owner.id, connection);
        }
    });
});
