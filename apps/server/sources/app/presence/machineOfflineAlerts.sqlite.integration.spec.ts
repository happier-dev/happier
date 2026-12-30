import { randomUUID } from 'node:crypto';
import tweetnacl from 'tweetnacl';
import { AlwaysOnServerEnrollmentSetResultV1Schema } from '@happier-dev/protocol/plans/accountPlanV1';
import { AccountNoticeArtifactBodyV1Schema, AccountNoticeArtifactHeaderV1Schema } from '@happier-dev/protocol/activity/usageNoticeArtifactV1';
import { ArtifactBodyEnvelopeV1Schema } from '@happier-dev/protocol/artifacts/artifactBinaryV1';
import { decodePlainArtifactStoredContent } from '@happier-dev/protocol';
import { openEncryptedDataKeyEnvelopeV1 } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1';
import { openSessionDataKeyBundle } from '@happier-dev/protocol/crypto/sessionDataKeyBundleWebCrypto';
import { openArtifactStoredContentBytes } from '@/app/artifacts/artifactStoredContent';
import { createSignedAccountContentBinding } from '@/testkit/accountEncryption';
import type { Socket } from 'socket.io';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { deriveAccountRemoteAlertPolicyV1, encodePlainMachineStoredContent, MACHINE_PLAIN_DATA_KEY_MARKER,
    type DeviceRemoteAlertPolicyV1 } from '@happier-dev/protocol';
import { decodeBase64 } from 'privacy-kit';
import { SessionInputMachineTargetV1Schema } from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';
import { auth } from '@/app/auth/auth';
import { db } from '@/storage/db';
import { createDatabaseIntegrationHarness } from '@/testkit/databaseIntegrationHarness';
import { machineUpdateHandler } from '@/app/api/socket/machineUpdateHandler';
import { VERIFIED_MACHINE_INSTALLATION_ID_SOCKET_DATA_KEY } from '@/app/api/socket/machineSocketInstallationProof';
import { withAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { registerAlwaysOnServerEnrollmentRoutes } from '@/app/api/routes/machines/registerAlwaysOnServerEnrollmentRoutes';
import { createFakeSocket, getSocketHandler } from '@/app/api/testkit/socketHarness';
import { createMachinePresenceDeadlineOwner, recordMachineDisconnect, resolvePresenceTimeoutConfig,
    stopLocalMachinePresenceTimeout } from './timeout';
import { submitMachineRemoteAlerts } from '@/app/activity/remoteAlerts/submitMachineRemoteAlerts';
import { inTx } from '@/storage/inTx';
import { eraseManagedComputerNoticeEpisodesForAccountInTx, managedComputerNoticeAccountPrefix } from '@/app/activity/managedComputerNoticeEpisodes';
import { writeAccountSettingsInTx } from '@/app/accountSettings/writeAccountSettingsInTx';
import { buildMachineOfflineAlertSettingMutation } from '@happier-dev/protocol/actions/settings/machineOfflineAlertSetting';
import { accountSettingsParse } from '@happier-dev/protocol/account/settings/accountSettings';
import { MachineRemoteAlertV1Schema } from '@happier-dev/protocol/push/machineRemoteAlert';
import { captureSqlTelemetry } from '@/utils/sqlTelemetry';

// Only the external Expo delivery boundary is replaced; policy, presence,
// authentication, ownership and persistence run through their real owners.
const send = vi.hoisted(() => vi.fn(async (messages: unknown[]) => messages.map(() => ({ status: 'ok' }))));
vi.mock('expo-server-sdk', () => ({ Expo: class {
    static isExpoPushToken() { return true; }
    chunkPushNotifications(messages: unknown[]) { return [messages]; }
    async sendPushNotificationsAsync(messages: unknown[]) { return await send(messages); }
    async getPushNotificationReceiptsAsync() { return {}; }
} }));
const device: DeviceRemoteAlertPolicyV1 = { v: 1, enabled: true, nativeConsumer: 'ios_service_extension_v1',
    quietHoursOverride: { mode: 'account' }, foregroundBehavior: 'account', previewCeiling: 'title_only', soundVolume: 1 };
const config = { sessionTimeoutMs: 600_000, machineTimeoutMs: 600_000, tickMs: 60_000 };
const messages = () => send.mock.calls.flatMap(([batch]) => batch as Array<Record<string, unknown>>);

function countSqlTable(
    summary: NonNullable<Awaited<ReturnType<typeof captureSqlTelemetry>>['summary']>,
    table: string,
): number {
    return (summary.sqlFingerprints ?? [])
        .filter((fp) => fp.table === table)
        .reduce((total, fp) => total + fp.count, 0);
}

async function expireMachines(): Promise<void> {
    const deadlines = createMachinePresenceDeadlineOwner(config.machineTimeoutMs);
    try {
        await deadlines.start();
        await vi.waitFor(async () => expect(await db.machine.count({ where: {
            active: true, revokedAt: null, replacedByMachineId: null,
            lastActiveAt: { lte: new Date(Date.now() - config.machineTimeoutMs) },
        } })).toBe(0));
    } finally { await deadlines.stop(); }
}

describe('opted-in Machine offline presence alerts (real SQLite)', () => {
    let harness: Awaited<ReturnType<typeof createDatabaseIntegrationHarness>>;
    beforeAll(async () => {
        vi.stubEnv('HAPPIER_SQL_TELEMETRY', '1');
        vi.stubEnv('HAPPIER_SQL_TELEMETRY_FINGERPRINTS', '1');
        harness = await createDatabaseIntegrationHarness({ tempDirPrefix: 'machine-offline-alert-', initAuth: true, initEncrypt: true,
            env: { HANDY_MASTER_SECRET: 'machine-offline-alert-secret', AUTH_REQUIRED_LOGIN_PROVIDERS: '', SERVER_ROLE: 'all',
                HAPPIER_SERVER_IDENTITY_ID: 'srv_offline_home',
                HAPPIER_SQL_TELEMETRY: '1', HAPPIER_SQL_TELEMETRY_FINGERPRINTS: '1' } });
    }, 600_000);
    afterAll(async () => { await harness?.close(); vi.unstubAllEnvs(); });
    afterEach(async () => { vi.useRealTimers(); await stopLocalMachinePresenceTimeout(); send.mockClear(); });
    const account = () => db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
    async function enroll(accountId: string, machineIds: string[]) {
        const row = await db.account.update({ where: { id: accountId }, data: { settingsVersion: { increment: 1 } } });
        await db.account.update({ where: { id: accountId }, data: { remoteAlertPolicy: { settingsVersion: row.settingsVersion,
            policy: deriveAccountRemoteAlertPolicyV1({ machineOfflineAlertsV1: { machineIds }, sessionRemoteAlertsEnabled: false }) } } });
        const token = `ExponentPushToken[${randomUUID()}]`;
        await db.accountPushToken.create({ data: { accountId, token, remoteAlerts: device } });
        return token;
    }
    async function machine(accountId: string, kind: 'persistent' | 'ephemeral_session_runner' = 'persistent') {
        return await db.machine.create({ data: { id: randomUUID(), accountId, kind,
            metadata: encodePlainMachineStoredContent({ host: 'private-machine-name', platform: 'linux', happyCliVersion: 'test',
                homeDir: '/home/test', happyHomeDir: '/home/test/.happier' }),
            daemonState: encodePlainMachineStoredContent({ status: 'running' }),
            dataEncryptionKey: decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER),
            installationId: 'offline-installation', active: true, lastActiveAt: new Date(Date.now() - 700_000) } });
    }
    it('admits a live daemon reboot only within its window and once in that occurrence', async () => {
        vi.useFakeTimers({ toFake: ['Date'], now: Date.parse('2026-12-20T21:59:00Z') });
        try {
            const owner = await account();
            const row = await machine(owner.id);
            await db.machine.update({ where: { id: row.id }, data: { maintenancePolicyV1: {
                v: 1, window: { v: 1, schedule: { kind: 'daily', timeZone: 'UTC', startTime: '22:00', endTime: '02:00' } },
                grants: { reboot: 'automatic', osUpdates: 'ask', happierUpdates: 'ask' },
            } } });
            const socket = Object.assign(createFakeSocket({ data: { clientType: 'machine-scoped', machineId: row.id,
                [VERIFIED_MACHINE_INSTALLATION_ID_SOCKET_DATA_KEY]: row.installationId } }), { disconnect: vi.fn() });
            machineUpdateHandler(owner.id, socket as unknown as Socket, { operationSocketBatchLimits: {
                ok: true, limits: { maxItems: 200, maxSerializedBytes: 524_288 } } });
            const report = getSocketHandler(socket, 'machine-automatic-restart');
            const ack = vi.fn();
            const first = randomUUID();
            const bootedAt = Date.now() - 3_600_000;
            await report({ phase: 'dispatch', operationId: first, bootedAt }, ack);
            expect(ack).toHaveBeenLastCalledWith({ ok: false });
            vi.setSystemTime(new Date('2026-12-20T22:00:00Z'));
            await report({ phase: 'dispatch', operationId: first, bootedAt }, ack);
            expect(ack).toHaveBeenLastCalledWith({ ok: true });
            // The daemon knows no restart was sent. Drop the reply, then retry in the same overnight occurrence.
            await report({ phase: 'cancel', operationId: first }, () => {});
            vi.setSystemTime(new Date('2026-12-21T01:00:00Z'));
            const next = randomUUID();
            await report({ phase: 'dispatch', operationId: next, bootedAt }, ack);
            expect(ack).toHaveBeenLastCalledWith({ ok: true });
            await report({ phase: 'cancel', operationId: first }, ack);
            expect(ack).toHaveBeenLastCalledWith({ ok: true });
            await report({ phase: 'dispatch', operationId: randomUUID(), bootedAt }, ack);
            expect(ack).toHaveBeenLastCalledWith({ ok: false });
            await report({ phase: 'ready', bootedAt: Date.now() }, ack);
            expect(ack).toHaveBeenLastCalledWith({ ok: true });
            await report({ phase: 'dispatch', operationId: randomUUID(), bootedAt }, ack);
            expect(ack).toHaveBeenLastCalledWith({ ok: false });
        } finally { vi.useRealTimers(); }
    });

    function automaticPolicyAt(atMs: number) {
        const clock = (at: number) => new Date(at).toISOString().slice(11, 16);
        return { v: 1, window: { v: 1, schedule: { kind: 'daily', timeZone: 'UTC',
            startTime: clock(atMs - 5 * 60_000), endTime: clock(atMs + 60 * 60_000) } },
        grants: { reboot: 'automatic', osUpdates: 'ask', happierUpdates: 'ask' } };
    }
    async function prepareAutomaticRestart() {
        const restartPolicy = automaticPolicyAt(Date.now());
        const owner = await account();
        const row = await machine(owner.id);
        await db.machine.update({ where: { id: row.id }, data: { maintenancePolicyV1: restartPolicy, active: false } });
        const socket = Object.assign(createFakeSocket({ data: { clientType: 'machine-scoped', machineId: row.id,
            [VERIFIED_MACHINE_INSTALLATION_ID_SOCKET_DATA_KEY]: row.installationId } }), { disconnect: vi.fn() });
        machineUpdateHandler(owner.id, socket as unknown as Socket, { operationSocketBatchLimits: {
            ok: true, limits: { maxItems: 200, maxSerializedBytes: 524_288 } } });
        const restart = getSocketHandler(socket, 'machine-automatic-restart');
        const ack = vi.fn();
        const dispatchedAt = Date.now();
        const bootedAt = dispatchedAt - 3_600_000;
        await restart({ phase: 'dispatch', operationId: randomUUID(), bootedAt }, ack);
        expect(ack).toHaveBeenLastCalledWith({ ok: true });
        const receipt = { key: `machine-automatic-restart:${encodeURIComponent(owner.id)}:${row.id}` };
        const { dueAt } = JSON.parse((await db.simpleCache.findUniqueOrThrow({ where: receipt })).value);
        return { owner, row, restart, ack, dispatchedAt, bootedAt, receipt, dueAt, restartPolicy,
            alive: () => getSocketHandler(socket, 'machine-alive')({ time: Date.now() }) };
    }

    it('keeps Automatic after same-boot reconnect with fresh presence at the restart deadline', async () => {
        vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
        try {
            const { owner, row, restart, ack, bootedAt, receipt, dueAt, alive, restartPolicy } = await prepareAutomaticRestart();
            await vi.advanceTimersByTimeAsync(dueAt - Date.now() - 1);
            await alive();
            await restart({ phase: 'ready', bootedAt }, ack);
            expect(ack).toHaveBeenLastCalledWith({ ok: true });
            expect(await db.simpleCache.findUnique({ where: receipt })).not.toBeNull();

            await vi.advanceTimersByTimeAsync(1);
            await stopLocalMachinePresenceTimeout();
            expect(await db.simpleCache.findUnique({ where: receipt })).toBeNull();
            expect(await db.machine.findUniqueOrThrow({ where: { id: row.id } })).toMatchObject({
                active: true, maintenancePolicyV1: restartPolicy,
            });
            expect(await db.artifact.count({ where: { accountId: owner.id } })).toBe(0);
        } finally { await stopLocalMachinePresenceTimeout(); vi.useRealTimers(); }
    });

    it('accepts a timely boot reported 15 minutes after dispatch when the Home was away', async () => {
        vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
        try {
            const { owner, row, restart, ack, dispatchedAt, receipt, alive, restartPolicy } = await prepareAutomaticRestart();
            await stopLocalMachinePresenceTimeout();
            vi.setSystemTime(dispatchedAt + 15 * 60_000);
            const deadlines = createMachinePresenceDeadlineOwner(config.machineTimeoutMs);
            try {
                await deadlines.start();
                await alive();
                await restart({ phase: 'ready', bootedAt: dispatchedAt + 2 * 60_000 }, ack);
                expect(ack).toHaveBeenLastCalledWith({ ok: true });
                expect(await db.simpleCache.findUnique({ where: receipt })).toBeNull();
                expect(await db.machine.findUniqueOrThrow({ where: { id: row.id } })).toMatchObject({
                    maintenancePolicyV1: restartPolicy,
                });
                expect(await db.artifact.count({ where: { accountId: owner.id } })).toBe(0);
            } finally { await deadlines.stop(); }
        } finally { await stopLocalMachinePresenceTimeout(); vi.useRealTimers(); }
    });

    it.each(['plain', 'e2ee'] as const)('keeps a restart deadline through a Home restart and reports once (%s)', async mode => {
        const recipient = tweetnacl.box.keyPair();
        const owner = mode === 'plain' ? await account() : await db.account.create({ data: {
            encryptionMode: mode, ...createSignedAccountContentBinding(recipient.publicKey),
        } });
        const outsider = await account();
        const row = await machine(owner.id);
        const policy = automaticPolicyAt(Date.now());
        await db.machine.update({ where: { id: row.id }, data: { maintenancePolicyV1: policy, active: false } });
        const socket = Object.assign(createFakeSocket({ data: { clientType: 'machine-scoped', machineId: row.id,
            [VERIFIED_MACHINE_INSTALLATION_ID_SOCKET_DATA_KEY]: row.installationId } }), { disconnect: vi.fn() });
        machineUpdateHandler(owner.id, socket as unknown as Socket, { operationSocketBatchLimits: {
            ok: true, limits: { maxItems: 200, maxSerializedBytes: 524_288 } } });
        const ack = vi.fn();
        const operationId = randomUUID();
        const bootedAt = Date.now() - 3_600_000;
        await getSocketHandler(socket, 'machine-automatic-restart')({ phase: 'dispatch', operationId, bootedAt }, ack);
        expect(ack).toHaveBeenLastCalledWith({ ok: true });

        // A transport reconnect before reboot cannot clear the deadline. A new boot can.
        const returned = await machine(owner.id);
        await db.machine.update({ where: { id: returned.id }, data: { maintenancePolicyV1: policy, active: false } });
        const returningSocket = Object.assign(createFakeSocket({ data: { clientType: 'machine-scoped', machineId: returned.id,
            [VERIFIED_MACHINE_INSTALLATION_ID_SOCKET_DATA_KEY]: returned.installationId } }), { disconnect: vi.fn() });
        machineUpdateHandler(owner.id, returningSocket as unknown as Socket, { operationSocketBatchLimits: {
            ok: true, limits: { maxItems: 200, maxSerializedBytes: 524_288 } } });
        const ready = getSocketHandler(returningSocket, 'machine-automatic-restart');
        await ready({ phase: 'dispatch', operationId: randomUUID(), bootedAt }, ack);
        await ready({ phase: 'ready', bootedAt: Date.now() }, ack);
        expect(ack).toHaveBeenLastCalledWith({ ok: true });
        const silent = getSocketHandler(socket, 'machine-automatic-restart');
        await silent({ phase: 'ready', bootedAt }, ack);
        expect(ack).toHaveBeenLastCalledWith({ ok: true });
        await stopLocalMachinePresenceTimeout();
        const persisted = await db.simpleCache.findFirstOrThrow({
            where: { key: { startsWith: `machine-automatic-restart:${encodeURIComponent(owner.id)}:` } },
        });
        vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'], now: JSON.parse(persisted.value).dueAt + 1 });
        const presenceTimeoutMs = 1_000;
        try {
            const beforeGrace = createMachinePresenceDeadlineOwner(presenceTimeoutMs);
            try {
                await beforeGrace.start();
                await vi.advanceTimersByTimeAsync(presenceTimeoutMs - 1);
            } finally { await beforeGrace.stop(); }
            expect(await db.simpleCache.findUnique({ where: { key: persisted.key } })).not.toBeNull();
            expect(await db.machine.findUniqueOrThrow({ where: { id: row.id } })).toMatchObject({ maintenancePolicyV1: policy });

            for (let replay = 0; replay < 2; replay++) {
                const deadlines = createMachinePresenceDeadlineOwner(presenceTimeoutMs);
                try {
                    await deadlines.start();
                    await vi.advanceTimersByTimeAsync(presenceTimeoutMs);
                } finally { await deadlines.stop(); }
                expect(await db.machine.findUniqueOrThrow({ where: { id: row.id } })).toMatchObject({
                    maintenancePolicyV1: { ...policy, grants: { ...policy.grants, reboot: 'ask' } },
                });
            }
            expect(await db.machine.findUniqueOrThrow({ where: { id: returned.id } })).toMatchObject({ maintenancePolicyV1: policy });
            const artifacts = await db.artifact.findMany({ where: { accountId: owner.id } });
            expect(artifacts).toHaveLength(1);
            const [artifact] = artifacts;
            const header = openArtifactStoredContentBytes({ accountId: owner.id, artifactId: artifact!.id, field: 'header',
                mode, content: artifact!.header, dataEncryptionKey: artifact!.dataEncryptionKey })!;
            let decoded: unknown;
            if (mode === 'e2ee') {
                const key = openEncryptedDataKeyEnvelopeV1({ envelope: artifact!.dataEncryptionKey,
                    recipientSecretKeyOrSeed: recipient.secretKey });
                expect(key).not.toBeNull();
                const opened = await openSessionDataKeyBundle(header, key!);
                if (opened.status !== 'authenticated') throw new Error('Expected authenticated Inbox content');
                decoded = opened.value;
            } else {
                decoded = decodePlainArtifactStoredContent(header);
            }
            expect(AccountNoticeArtifactHeaderV1Schema.parse(decoded)).toMatchObject({
                title: 'A computer didn’t come back after a restart',
                source: { kind: 'host', topic: 'managed_computer', cause: 'missed_restart',
                    target: { kind: 'machine', id: row.id } },
            });
            expect(JSON.stringify(decoded)).not.toContain('private-machine-name');
            expect(await db.artifact.count({ where: { accountId: outsider.id } })).toBe(0);
        } finally { vi.useRealTimers(); }
    });
    it.each(['unannounced', 'ordinary-offline', 'missed-restart', 'after-an-earlier-outage'] as const)(
        'handles a retained service start limit once for an %s outage', async outage => {
            const owner = await account();
            const outsider = await account();
            const row = await machine(owner.id);
            const startedAt = Date.now();
            await db.machine.update({ where: { id: row.id }, data: {
                createdAt: new Date(startedAt - 3_600_000),
            } });
            const handlers = (accountId: string) => {
                const socket = Object.assign(createFakeSocket({ data: { clientType: 'machine-scoped', machineId: row.id,
                    [VERIFIED_MACHINE_INSTALLATION_ID_SOCKET_DATA_KEY]: row.installationId } }), { disconnect: vi.fn() });
                machineUpdateHandler(accountId, socket as unknown as Socket, { operationSocketBatchLimits: {
                    ok: true, limits: { maxItems: 200, maxSerializedBytes: 524_288 } } });
                return {
                    report: getSocketHandler(socket, 'machine-automatic-restart'),
                    alive: getSocketHandler(socket, 'machine-alive'),
                };
            };
            const { report, alive } = handlers(owner.id);
            const ack = vi.fn();
            const bootedAt = startedAt - 3_600_000;
            let occurredAt = startedAt;

            if (outage === 'ordinary-offline') {
                await enroll(owner.id, [row.id]);
                await expireMachines();
                expect(messages()).toHaveLength(1);
            } else if (outage === 'missed-restart') {
                const policy = automaticPolicyAt(Date.now());
                await db.machine.update({ where: { id: row.id }, data: { maintenancePolicyV1: policy, active: false } });
                await report({ phase: 'dispatch', operationId: randomUUID(), bootedAt }, ack);
                await stopLocalMachinePresenceTimeout();
                const receipt = await db.simpleCache.findFirstOrThrow({
                    where: { key: { startsWith: `machine-automatic-restart:${encodeURIComponent(owner.id)}:` } },
                });
                const dueAt = JSON.parse(receipt.value).dueAt;
                await report({ phase: 'ready', bootedAt: dueAt + 1 }, ack);
                expect(ack).toHaveBeenLastCalledWith({ ok: true });
            }
            if (outage === 'after-an-earlier-outage') {
                const pushToken = await enroll(owner.id, [row.id]);
                await expireMachines();
                expect(messages()).toHaveLength(1);
                await db.accountPushToken.delete({ where: { accountId_token: { accountId: owner.id, token: pushToken } } });
                await alive({ machineId: row.id, time: Date.now() });
                expect(await db.machine.findUniqueOrThrow({ where: { id: row.id } })).toMatchObject({ active: true });
                await db.machine.update({ where: { id: row.id }, data: { lastActiveAt: new Date(Date.now() - 700_000) } });
                await expireMachines();
                occurredAt = Date.now();
                await alive({ machineId: row.id, time: Date.now() });
                expect(messages()).toHaveLength(1);
            }
            const observation = { phase: 'start-limit', occurredAt } as const;
            await handlers(outsider.id).report(observation, ack);
            expect(ack).toHaveBeenLastCalledWith({ ok: false });
            await report(observation, ack);
            expect(ack).toHaveBeenLastCalledWith({ ok: true });
            await report(observation, ack);
            expect(ack).toHaveBeenLastCalledWith({ ok: true });

            const notices = async () => (await db.artifact.findMany({ where: { accountId: owner.id } })).map(artifact => {
                const header = openArtifactStoredContentBytes({ accountId: owner.id, artifactId: artifact.id,
                    field: 'header', mode: 'plain', content: artifact.header, dataEncryptionKey: artifact.dataEncryptionKey })!;
                return AccountNoticeArtifactHeaderV1Schema.parse(decodePlainArtifactStoredContent(header)).source;
            });
            const source = (cause: string) => ({ kind: 'host', topic: 'managed_computer', cause,
                target: { kind: 'machine', id: row.id } });
            expect(await notices()).toEqual(outage === 'ordinary-offline' ? []
                : [source(outage === 'missed-restart' ? 'missed_restart' : 'repeated_restarts')]);
            expect(await db.artifact.count({ where: { accountId: outsider.id } })).toBe(0);
            if (outage === 'unannounced') {
                await report({ ...observation, occurredAt: startedAt + 1 }, ack);
                expect(await notices()).toEqual([source('repeated_restarts'), source('repeated_restarts')]);
            }
        });
    it('alerts only the enrolled owner for both Machine kinds without Sessions, once per timeout transition', async () => {
        const owner = await account();
        const outsider = await account();
        const [persistent, runner, unenrolled, fresh] = await Promise.all([
            machine(owner.id), machine(owner.id, 'ephemeral_session_runner'), machine(owner.id), machine(owner.id),
        ]);
        await db.machine.update({ where: { id: fresh.id }, data: { lastActiveAt: new Date() } });
        const token = await enroll(owner.id, [persistent.id, runner.id, fresh.id]);
        await enroll(outsider.id, [persistent.id, runner.id]);
        await expireMachines();
        expect(messages()).toHaveLength(2);
        expect(messages().map(message => message.to)).toEqual([token, token]);
        expect(messages().map(message => message.data)).toEqual(expect.arrayContaining([persistent, runner].map(row => ({
            type: 'machine_alert', v: 1, serverId: 'srv_offline_home', accountId: owner.id, machineId: row.id,
            phase: 'offline', previewBehavior: 'status_only',
        }))));
        expect(JSON.stringify(messages())).not.toContain('private-machine-name');
        expect(await db.machine.findUnique({ where: { id: unenrolled.id } })).toMatchObject({ active: false });
        await expireMachines();
        expect(messages()).toHaveLength(2);
        const sessionId = randomUUID();
        await db.session.create({ data: { id: sessionId, accountId: owner.id, tag: randomUUID(), metadata: '{}',
            active: true, thinking: true, thinkingAt: new Date(), lastActiveAt: new Date(),
            runtimeMachineTarget: SessionInputMachineTargetV1Schema.parse({ homeId: 'srv_offline_home',
                accountId: owner.id, sessionId, machineId: persistent.id, installationId: persistent.installationId }),
        } });
        await db.machine.update({ where: { id: persistent.id },
            data: { active: true, lastActiveAt: new Date(Date.now() - 700_000) } });
        await expireMachines();
        expect(messages()).toHaveLength(3);
        expect(messages()[2]).toMatchObject({ to: token, data: { machineId: persistent.id, phase: 'offline' } });
    });
    it('does not recreate an erased offline marker when Expo responds after retirement', async () => {
        const owner = await account();
        const row = await machine(owner.id);
        await enroll(owner.id, [row.id]);
        send.mockImplementationOnce(async deliveries => {
            await inTx(async tx => {
                await tx.account.update({ where: { id: owner.id }, data: { status: 'disabled' } });
                await eraseManagedComputerNoticeEpisodesForAccountInTx(tx, owner.id);
            });
            return deliveries.map(() => ({ status: 'ok' }));
        });
        await expireMachines();
        expect(messages()).toHaveLength(1);
        expect(await db.simpleCache.count({
            where: { key: { startsWith: managedComputerNoticeAccountPrefix(owner.id) } },
        })).toBe(0);
    });
    it.each(['stale', 'revoked', 'replaced', 'device_disabled'] as const)(
        'fails closed for an enrolled Machine with %s delivery authority', async loss => {
            const owner = await account();
            const row = await machine(owner.id);
            const token = await enroll(owner.id, [row.id]);
            if (loss === 'stale') await db.account.update({ where: { id: owner.id },
                data: { settingsVersion: { increment: 1 } } });
            if (loss === 'revoked') await db.machine.update({ where: { id: row.id }, data: { revokedAt: new Date() } });
            if (loss === 'replaced') {
                const replacement = await machine(owner.id);
                await db.machine.update({ where: { id: row.id }, data: { replacedByMachineId: replacement.id } });
            }
            if (loss === 'device_disabled') await db.accountPushToken.update({
                where: { accountId_token: { accountId: owner.id, token } }, data: { remoteAlerts: { ...device, enabled: false } } });
            await expireMachines();
            expect(messages()).toEqual([]);
        },
    );
    it('sends content-free silent recovery on admitted alive, and fails closed after consent becomes stale', async () => {
        const owner = await account();
        const row = await machine(owner.id);
        await enroll(owner.id, [row.id]);
        await db.machine.update({ where: { id: row.id }, data: { active: false } });
        const token = await auth.createToken(owner.id, undefined, { signIn: { none: "readiness" }, kind: 'account', authority: 'present_user' });
        const socket = Object.assign(createFakeSocket({ data: { clientType: 'machine-scoped', machineId: row.id,
            [VERIFIED_MACHINE_INSTALLATION_ID_SOCKET_DATA_KEY]: row.installationId } }), { handshake: { auth: { token } }, disconnect: vi.fn() });
        machineUpdateHandler(owner.id, socket as unknown as Socket, { operationSocketBatchLimits: {
            ok: true, limits: { maxItems: 200, maxSerializedBytes: 524_288 } } });
        await getSocketHandler(socket, 'machine-alive')({ machineId: row.id, time: Date.now() });
        expect(messages()).toHaveLength(1);
        expect(messages()[0]).toMatchObject({ data: { type: 'machine_alert', phase: 'recovered', machineId: row.id },
            _contentAvailable: true });
        for (const key of ['title', 'body', 'sound']) expect(messages()[0]).not.toHaveProperty(key);
        // LOCAL admission is committed synchronously. A continuing beat
        // is not a second recovery and does not repeat the dismissal push.
        await getSocketHandler(socket, 'machine-alive')({ machineId: row.id, time: Date.now() });
        expect(messages()).toHaveLength(1);
        for (const message of messages()) {
            expect(message).toMatchObject({ data: { phase: 'recovered' }, _contentAvailable: true });
            for (const key of ['title', 'body', 'sound']) expect(message).not.toHaveProperty(key);
        }
        send.mockClear();
        await db.account.update({ where: { id: owner.id }, data: { settingsVersion: { increment: 1 } } });
        await getSocketHandler(socket, 'machine-alive')({ machineId: row.id, time: Date.now() });
        expect(messages()).toEqual([]);
    });
    it('claims a full recovery batch without per-Machine writes and sends each visible return once', async () => {
        const owner = await account();
        const machines = await Promise.all(Array.from({ length: 4 }, () => machine(owner.id)));
        await db.machine.updateMany({ where: { accountId: owner.id }, data: { active: false } });
        await enroll(owner.id, []);
        const previous = await db.account.findUniqueOrThrow({ where: { id: owner.id } });
        let settings = accountSettingsParse({});
        for (const row of machines) {
            settings = accountSettingsParse(buildMachineOfflineAlertSettingMutation(settings, row.id, true));
        }
        expect(await inTx(tx => writeAccountSettingsInTx({
            tx, accountId: owner.id, expectedVersion: previous.settingsVersion,
            next: { kind: 'v2', content: { t: 'plain', v: settings }, remoteAlertPolicy: deriveAccountRemoteAlertPolicyV1(settings) },
        }))).toMatchObject({ status: 'success' });

        const delegate = db.simpleCache;
        const updateMany = delegate.updateMany.bind(delegate);
        const directClaims = vi.spyOn(delegate, 'updateMany').mockImplementation(updateMany);
        const input = { phase: 'recovered' as const, machines: machines.map(row => ({ accountId: owner.id, machineId: row.id })) };
        try {
            await Promise.all([submitMachineRemoteAlerts(input), submitMachineRemoteAlerts(input)]);
            const visible = messages().filter(message => typeof message.body === 'string');
            expect(visible.map(message => MachineRemoteAlertV1Schema.parse(message.data).machineId).sort())
                .toEqual(machines.map(row => row.id).sort());
            expect(directClaims).not.toHaveBeenCalled();
        } finally {
            delegate.updateMany = updateMany;
        }
    });
    it.each([
        { online: false, optOut: false, deliveryDisabled: false },
        { online: true, optOut: false, deliveryDisabled: false },
        { online: false, optOut: true, deliveryDisabled: false },
        { online: false, optOut: false, deliveryDisabled: true },
    ])('composes settings enrollment ($online, optOut=$optOut, deliveryDisabled=$deliveryDisabled) with one requested return and quiet ordinary recovery', async ({ online, optOut, deliveryDisabled }) => {
        const owner = await account();
        const row = await machine(owner.id);
        const pushToken = `ExponentPushToken[${randomUUID()}]`;
        const initialCacheKeys = new Set((await db.simpleCache.findMany({ select: { key: true } })).map(item => item.key));
        let requestKeys: string[] = [];
        const recoveryRequests = () => db.simpleCache.count({ where: { key: { in: requestKeys } } });
        const visibleMessages = () => messages().filter(message => typeof message.body === 'string' && message.body.trim().length > 0);
        await db.accountPushToken.create({ data: { accountId: owner.id, token: pushToken, remoteAlerts: device } });
        await db.machine.update({ where: { id: row.id }, data: { active: online,
            lastActiveAt: online ? new Date() : row.lastActiveAt } });
        // UI and agent settings Actions share this keyed mutation producer.
        const enabledSettings = accountSettingsParse(buildMachineOfflineAlertSettingMutation(accountSettingsParse({}), row.id, true));
        const settings = deliveryDisabled ? accountSettingsParse({ ...enabledSettings, attentionDeliveryPolicyV1: {
            ...enabledSettings.attentionDeliveryPolicyV1, channels: { ...enabledSettings.attentionDeliveryPolicyV1.channels,
                expo_push: { ...enabledSettings.attentionDeliveryPolicyV1.channels.expo_push, enabled: false } },
        } }) : enabledSettings;
        const write = (expectedVersion: number, nextSettings: typeof settings) => inTx(async tx => {
            const result = await writeAccountSettingsInTx({ tx, accountId: owner.id, expectedVersion,
                next: { kind: 'v2', content: { t: 'plain', v: nextSettings }, remoteAlertPolicy: deriveAccountRemoteAlertPolicyV1(nextSettings) } });
            if (expectedVersion === 0 && result.status === 'success') {
                // Capture real producer state before post-commit publication,
                // without duplicating its private storage-key encoding.
                requestKeys = (await tx.simpleCache.findMany({ select: { key: true } }))
                    .map(item => item.key).filter(key => !initialCacheKeys.has(key));
            }
            return result;
        });
        expect(await write(0, settings)).toMatchObject({ status: 'success', version: 1 });
        // An unrelated settings save must retain, not re-arm, the same request.
        expect(await write(1, settings)).toMatchObject({ status: 'success', version: 2 });
        if (optOut) {
            const disabled = accountSettingsParse(buildMachineOfflineAlertSettingMutation(settings, row.id, false));
            expect(await write(2, disabled)).toMatchObject({ status: 'success', version: 3 });
        }
        await db.machine.update({ where: { id: row.id }, data: { active: false } });
        const token = await auth.createToken(owner.id, undefined, { signIn: { none: "readiness" }, kind: 'account', authority: 'present_user' });
        const socket = Object.assign(createFakeSocket({ data: { clientType: 'machine-scoped', machineId: row.id,
            [VERIFIED_MACHINE_INSTALLATION_ID_SOCKET_DATA_KEY]: row.installationId } }), { handshake: { auth: { token } }, disconnect: vi.fn() });
        machineUpdateHandler(owner.id, socket as unknown as Socket, { operationSocketBatchLimits: {
            ok: true, limits: { maxItems: 200, maxSerializedBytes: 524_288 } } });
        const alive = getSocketHandler(socket, 'machine-alive');
        await Promise.all([alive({ machineId: row.id, time: Date.now() }), alive({ machineId: row.id, time: Date.now() })]);
        if (optOut || deliveryDisabled) {
            expect(messages()).toEqual([]);
            expect(await recoveryRequests()).toBe(0);
            if (deliveryDisabled) {
                expect(await write(2, enabledSettings)).toMatchObject({ status: 'success', version: 3 });
                await db.machine.update({ where: { id: row.id }, data: { active: false } });
                await alive({ machineId: row.id, time: Date.now() });
                expect(messages()).toHaveLength(1);
                expect(visibleMessages()).toHaveLength(0);
            }
            return;
        }
        expect(messages().length).toBeGreaterThan(0);
        for (const message of messages()) {
            expect(message).toMatchObject({ to: pushToken });
            expect(MachineRemoteAlertV1Schema.parse(message.data)).toMatchObject({ phase: 'recovered', machineId: row.id });
        }
        expect(visibleMessages()).toHaveLength(online ? 0 : 1);
        expect(await recoveryRequests()).toBe(0);
        expect(JSON.stringify(messages())).not.toContain('private-machine-name');
        await alive({ machineId: row.id, time: Date.now() });
        expect(visibleMessages()).toHaveLength(online ? 0 : 1);
        // Re-saving consent after delivery and a later outage stay ordinary.
        expect(await write(2, settings)).toMatchObject({ status: 'success', version: 3 });
        await db.machine.update({ where: { id: row.id }, data: { active: false } });
        await alive({ machineId: row.id, time: Date.now() });
        expect(visibleMessages()).toHaveLength(online ? 0 : 1);
    });

    it('skips push-token reads and write transactions on unenrolled or ordinary recoveries, and narrows offline push-token reads to enrolled accounts (real SQLite)', async () => {
        const unenrolledAccounts = await Promise.all(Array.from({ length: 12 }, () => account()));
        const unenrolledMachines = await Promise.all(unenrolledAccounts.map(async (owner, index) => {
            if (index % 2 === 1) {
                await enroll(owner.id, []);
            } else {
                await db.accountPushToken.create({
                    data: { accountId: owner.id, token: `ExponentPushToken[${randomUUID()}]`, remoteAlerts: device },
                });
            }
            const row = await machine(owner.id);
            return { accountId: owner.id, machineId: row.id };
        }));

        const enrolledOwner = await account();
        const enrolledRow = await machine(enrolledOwner.id);
        await enroll(enrolledOwner.id, [enrolledRow.id]);

        // 1. Unenrolled recovery batch: 0 AccountPushToken reads, 0 SimpleCache reads, 0 write TXs, 0 Expo sends.
        const unenrolledRecovery = await captureSqlTelemetry(() =>
            submitMachineRemoteAlerts({ phase: 'recovered', machines: unenrolledMachines }),
        );
        expect(unenrolledRecovery.summary).toBeDefined();
        expect(unenrolledRecovery.summary!.txCount).toBe(0);
        expect(countSqlTable(unenrolledRecovery.summary!, 'AccountPushToken')).toBe(0);
        expect(countSqlTable(unenrolledRecovery.summary!, 'SimpleCache')).toBe(0);
        expect(messages()).toEqual([]);

        // 2. Ordinary enrolled recovery (no armed one-shot request): 0 write TXs, still sends silent dismissal.
        const ordinaryRecovery = await captureSqlTelemetry(() =>
            submitMachineRemoteAlerts({
                phase: 'recovered',
                machines: [{ accountId: enrolledOwner.id, machineId: enrolledRow.id }],
            }),
        );
        expect(ordinaryRecovery.summary).toBeDefined();
        expect(ordinaryRecovery.summary!.txCount).toBe(0);
        expect(countSqlTable(ordinaryRecovery.summary!, 'SimpleCache')).toBe(1);
        expect(messages()).toHaveLength(1);
        expect(messages()[0]).toMatchObject({
            _contentAvailable: true,
            data: { type: 'machine_alert', phase: 'recovered', machineId: enrolledRow.id },
        });
        expect(messages()[0]).not.toHaveProperty('body');

        // 3. Mixed offline timeout wave: queries AccountPushToken only for the enrolled account.
        send.mockClear();
        const queriedTokenAccountIds: string[][] = [];
        const tokenDelegate = db.accountPushToken;
        const originalFindMany = tokenDelegate.findMany.bind(tokenDelegate);
        const tokenSpy = vi.spyOn(tokenDelegate, 'findMany').mockImplementation(((args: unknown) => {
            const where = (args as { where?: { accountId?: { in?: string[] } } } | undefined)?.where;
            queriedTokenAccountIds.push([...(where?.accountId?.in ?? [])]);
            return originalFindMany(args as never);
        }) as typeof tokenDelegate.findMany);
        try {
            const mixedOffline = await captureSqlTelemetry(() =>
                submitMachineRemoteAlerts({
                    phase: 'offline',
                    machines: [...unenrolledMachines, { accountId: enrolledOwner.id, machineId: enrolledRow.id }],
                }),
            );
            expect(mixedOffline.summary).toBeDefined();
            expect(mixedOffline.summary!.txCount).toBe(0);
            expect(queriedTokenAccountIds).toEqual([[enrolledOwner.id]]);
            expect(messages()).toHaveLength(1);
            expect(messages()[0]).toMatchObject({
                data: { type: 'machine_alert', phase: 'offline', machineId: enrolledRow.id },
            });
        } finally {
            tokenSpy.mockRestore();
            tokenDelegate.findMany = originalFindMany;
        }
    });

    it('consumes and deletes an armed recovery notice even when remoteAlertPolicy is stale without querying push tokens (real SQLite)', async () => {
        const owner = await account();
        const row = await machine(owner.id);
        await db.machine.update({ where: { id: row.id }, data: { active: false } });
        await db.accountPushToken.create({
            data: { accountId: owner.id, token: `ExponentPushToken[${randomUUID()}]`, remoteAlerts: device },
        });
        const settings = accountSettingsParse(buildMachineOfflineAlertSettingMutation(accountSettingsParse({}), row.id, true));
        const initialCacheKeys = new Set((await db.simpleCache.findMany({ select: { key: true } })).map(item => item.key));
        let requestKeys: string[] = [];
        expect(await inTx(async tx => {
            const res = await writeAccountSettingsInTx({
                tx,
                accountId: owner.id,
                expectedVersion: 0,
                next: { kind: 'v2', content: { t: 'plain', v: settings }, remoteAlertPolicy: deriveAccountRemoteAlertPolicyV1(settings) },
            });
            requestKeys = (await tx.simpleCache.findMany({ select: { key: true } }))
                .map(item => item.key)
                .filter(key => !initialCacheKeys.has(key));
            return res;
        })).toMatchObject({ status: 'success', version: 1 });
        expect(requestKeys).toHaveLength(1);

        // Bump settingsVersion so remoteAlertPolicy becomes stale.
        await db.account.update({ where: { id: owner.id }, data: { settingsVersion: { increment: 1 } } });

        const staleRecovery = await captureSqlTelemetry(() =>
            submitMachineRemoteAlerts({ phase: 'recovered', machines: [{ accountId: owner.id, machineId: row.id }] }),
        );
        expect(staleRecovery.summary).toBeDefined();
        expect(staleRecovery.summary!.txCount).toBe(1);
        expect(countSqlTable(staleRecovery.summary!, 'AccountPushToken')).toBe(0);
        expect(messages()).toEqual([]);
        expect(await db.simpleCache.count({ where: { key: { in: requestKeys } } })).toBe(0);
    });

    it.each(['plain', 'e2ee'] as const)('leaves one Inbox outage and return for an enrolled Home computer without a phone (%s)', async mode => {
        vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
        const { machineTimeoutMs } = resolvePresenceTimeoutConfig();
        const recipient = tweetnacl.box.keyPair();
        const owner = mode === 'plain' ? await account() : await db.account.create({ data: {
            encryptionMode: mode, ...createSignedAccountContentBinding(recipient.publicKey),
        } });
        const row = await machine(owner.id);
        await db.machine.update({ where: { id: row.id }, data: { active: false } });
        const token = await auth.createToken(owner.id, undefined,
            { signIn: { none: 'readiness' }, kind: 'account', authority: 'present_user' });
        const socket = Object.assign(createFakeSocket({ data: { clientType: 'machine-scoped', machineId: row.id,
            [VERIFIED_MACHINE_INSTALLATION_ID_SOCKET_DATA_KEY]: row.installationId } }),
        { handshake: { auth: { token } }, disconnect: vi.fn() });
        machineUpdateHandler(owner.id, socket as unknown as Socket, { operationSocketBatchLimits: {
            ok: true, limits: { maxItems: 200, maxSerializedBytes: 524_288 },
        } });
        const alive = async () => {
            socket.connected = true;
            await getSocketHandler(socket, 'machine-alive')({ machineId: row.id, time: Date.now() });
        };
        const disconnect = async () => {
            socket.connected = false;
            await recordMachineDisconnect({ accountId: owner.id, machineId: row.id }, async () => true, async () => {});
        };
        const readPresence = () => db.machine.findUniqueOrThrow({ where: { id: row.id }, select: { active: true, lastActiveAt: true } });
        const accountArtifacts = { where: { accountId: owner.id } };
        const countNotices = () => db.artifact.count(accountArtifacts);
        const openNotice = async (
            artifact: Awaited<ReturnType<typeof db.artifact.findMany>>[number],
            cause: 'went_offline' | 'back_online',
        ) => {
            const key = mode === 'e2ee' ? openEncryptedDataKeyEnvelopeV1({ envelope: artifact.dataEncryptionKey,
                recipientSecretKeyOrSeed: recipient.secretKey }) : null;
            if (mode === 'e2ee' && !key) throw new Error('Inbox data key was not sealed to the recipient');
            const read = async (field: 'header' | 'body') => {
                const bytes = openArtifactStoredContentBytes({ accountId: owner.id, artifactId: artifact.id, field,
                    mode, content: artifact[field], dataEncryptionKey: artifact.dataEncryptionKey });
                if (!bytes) throw new Error(`Inbox artifact has no readable ${field}`);
                const plain = decodePlainArtifactStoredContent(bytes);
                if (!key) return plain;
                expect(plain).toBeNull();
                const opened = await openSessionDataKeyBundle(bytes, key);
                if (opened.status !== 'authenticated') throw new Error('Expected authenticated Inbox content');
                return opened.value;
            };
            const source = { kind: 'host', topic: 'managed_computer', cause, target: { kind: 'machine', id: row.id } };
            const header = AccountNoticeArtifactHeaderV1Schema.parse(await read('header'));
            expect(header).toMatchObject({ type: 'update', source });
            expect(header.source).toEqual(source);
            const envelope = ArtifactBodyEnvelopeV1Schema.parse(await read('body'));
            if (typeof envelope.body !== 'string') throw new Error('Inbox notice body is not inline');
            const body = AccountNoticeArtifactBodyV1Schema.parse(JSON.parse(envelope.body));
            expect(body.source).toEqual(source);
            expect(JSON.stringify({ header, body })).not.toContain('private-machine-name');
            return header;
        };

        await alive();
        expect(await readPresence()).toEqual({ active: true, lastActiveAt: new Date() });
        await withAuthenticatedTestApp(registerAlwaysOnServerEnrollmentRoutes, async app => {
            const enrolled = await app.inject({ method: 'POST', url: '/v1/machines/always-on/enrollment/set',
                headers: { 'x-test-user-id': owner.id }, payload: { machineId: row.id, enabled: true } });
            expect(enrolled.statusCode, enrolled.body).toBe(200);
            expect(AlwaysOnServerEnrollmentSetResultV1Schema.parse(enrolled.json())).toMatchObject({
                ok: true, machineId: row.id, enabled: true,
            });
        });
        const initialSettings = accountSettingsParse({});
        const settings = accountSettingsParse(buildMachineOfflineAlertSettingMutation(initialSettings, row.id, true));
        const save = (expectedVersion: number, next: typeof settings) => inTx(tx => writeAccountSettingsInTx({
            tx, accountId: owner.id, expectedVersion,
            next: { kind: 'v2', content: mode === 'plain' ? { t: 'plain', v: next } : { t: 'encrypted', c: `opaque-settings-${expectedVersion}` },
                remoteAlertPolicy: deriveAccountRemoteAlertPolicyV1(next) },
        }));
        expect(await save(0, settings)).toMatchObject({ status: 'success', version: 1 });
        expect(await db.accountPushToken.count({ where: { accountId: owner.id } })).toBe(0);

        await disconnect();
        expect(await readPresence()).toMatchObject({ active: false });
        await vi.advanceTimersByTimeAsync(machineTimeoutMs - 1);
        expect(await countNotices()).toBe(0);
        await alive();
        await vi.advanceTimersByTimeAsync(1);
        expect(await readPresence()).toMatchObject({ active: true });
        expect(await countNotices()).toBe(0);

        // One owner also restarts during the wait, as during a Home deployment.
        await alive();
        await disconnect();
        const replacement = mode === 'e2ee' ? createMachinePresenceDeadlineOwner() : null;
        if (replacement) {
            await stopLocalMachinePresenceTimeout();
            await replacement.start();
        }
        try {
            await vi.advanceTimersByTimeAsync(machineTimeoutMs - 1);
            expect(await countNotices()).toBe(0);
            await vi.advanceTimersByTimeAsync(1);
        } finally {
            if (replacement) await replacement.stop();
            else await stopLocalMachinePresenceTimeout();
        }
        const outage = await db.artifact.findMany(accountArtifacts);
        expect(outage).toHaveLength(1);
        const outageNotice = await openNotice(outage[0]!, 'went_offline');

        await alive();
        await alive();
        expect(await readPresence()).toMatchObject({ active: true });
        const afterReturn = await db.artifact.findMany(accountArtifacts);
        expect(afterReturn).toHaveLength(1);
        expect(afterReturn[0]!.id).not.toBe(outage[0]!.id);
        const returned = await openNotice(afterReturn[0]!, 'back_online');
        expect(returned.title).not.toBe(outageNotice.title);

        const disabled = accountSettingsParse(buildMachineOfflineAlertSettingMutation(settings, row.id, false));
        expect(await save(1, disabled)).toMatchObject({ status: 'success', version: 2 });
        await disconnect();
        await vi.advanceTimersByTimeAsync(machineTimeoutMs);
        await stopLocalMachinePresenceTimeout();
        await alive();
        expect(await countNotices()).toBe(1);
        const forComputer = messages().filter(message => MachineRemoteAlertV1Schema.safeParse(message.data).data?.machineId === row.id);
        expect(forComputer).toEqual([]);
    });

    it('tells the person once when a server this Home looks after stays away, and refuses another person\'s server', async () => {
        const owner = await account();
        const outsider = await account();
        const [server, foreign] = await Promise.all([machine(owner.id), machine(outsider.id)]);
        const token = `ExponentPushToken[${randomUUID()}]`;
        await db.accountPushToken.create({ data: { accountId: owner.id, token, remoteAlerts: device } });
        // "Looked after by" in the App: the enrolment, then the existing offline alert for the same server.
        const lookAfter = async (machineId: string, status: number) => await withAuthenticatedTestApp(app => {
            registerAlwaysOnServerEnrollmentRoutes(app);
        }, async app => {
            const enrolled = await app.inject({ method: 'POST', url: '/v1/machines/always-on/enrollment/set',
                headers: { 'x-test-user-id': owner.id }, payload: { machineId, enabled: true } });
            expect(enrolled.statusCode, enrolled.body).toBe(status);
            if (status !== 200) return;
            const settings = accountSettingsParse(buildMachineOfflineAlertSettingMutation(accountSettingsParse({}), machineId, true));
            expect(await inTx(tx => writeAccountSettingsInTx({ tx, accountId: owner.id, expectedVersion: 0,
                next: { kind: 'v2', content: { t: 'plain', v: settings }, remoteAlertPolicy: deriveAccountRemoteAlertPolicyV1(settings) },
            }))).toMatchObject({ status: 'success' });
        });
        await lookAfter(foreign.id, 404);
        await lookAfter(server.id, 200);

        await expireMachines();
        await expireMachines();

        const told = messages().filter(message => message.to === token);
        expect(told).toEqual([expect.objectContaining({
            data: expect.objectContaining({ type: 'machine_alert', phase: 'offline', accountId: owner.id, machineId: server.id }) })]);
    });
});
