import tweetnacl from 'tweetnacl';
import { decodePlainArtifactStoredContent } from '@happier-dev/protocol';
import { AccountNoticeArtifactHeaderV1Schema } from '@happier-dev/protocol/activity/usageNoticeArtifactV1';
import { openEncryptedDataKeyEnvelopeV1 } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1';
import { openSessionDataKeyBundle } from '@happier-dev/protocol/crypto/sessionDataKeyBundleWebCrypto';
import { openArtifactStoredContentBytes } from '@/app/artifacts/artifactStoredContent';
import { randomBytes, randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { deriveAccountRemoteAlertPolicyV1, type DeviceRemoteAlertPolicyV1 } from '@happier-dev/protocol/account/settings/accountRemoteAlertPolicy';
import { BUILT_IN_EXPO_PUSH_NOTIFICATION_CHANNEL_ID } from '@happier-dev/protocol/account/settings/notificationChannels';
import { AutomationDefinitionCreateRequestSchema } from '@happier-dev/protocol/automations/automationApiV3';
import { AutomationTriggerIdSchema } from '@happier-dev/protocol/automations/automationTriggerIdentity';
import { admitAccountWritePolicy, sealAccountScopedBlobCiphertext } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { HEALTH_CHECK_EVENT_REFS_V1 } from '@happier-dev/protocol/deployments/healthCheckV1';

import { toAutomationDefinitionDetailApiDto } from '@/app/automations/automationApiProjection';
import { createAutomation, deleteAutomationTrigger, listAutomationDefinitionsPage } from '@/app/automations/automationCrudService';
import { setHomeMonitor } from '@/app/workers/homeMonitorPlacement';
import { startHomeMonitorWorker } from '@/app/workers/homeMonitorWorker';
import { createProjectSourceInTx } from '@/app/projects/sources/projectSourceService';
import { db } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import { createSignedAccountContentBinding } from '@/testkit/accountEncryption';
import { createDatabaseIntegrationHarness } from '@/testkit/databaseIntegrationHarness';

// Only the external push service is replaced; the check, its result, the alert choice and the devices are the Home's own.
const send = vi.hoisted(() => vi.fn(async (messages: unknown[]) => messages.map(() => ({ status: 'ok' }))));
vi.mock('expo-server-sdk', () => ({ Expo: class {
    static isExpoPushToken() { return true; }
    chunkPushNotifications(messages: unknown[]) { return [messages]; }
    async sendPushNotificationsAsync(messages: unknown[]) { return await send(messages); }
    async getPushNotificationReceiptsAsync() { return {}; }
} }));
const sent = () => send.mock.calls.flatMap(([batch]) => batch as Array<Record<string, unknown>>);

const device: DeviceRemoteAlertPolicyV1 = { v: 1, enabled: true, nativeConsumer: 'ios_service_extension_v1',
    quietHoursOverride: { mode: 'account' }, foregroundBehavior: 'account', previewCeiling: 'title_only', soundVolume: 1 };
const ALL_DAY = { quietHours: { enabled: true, timezone: 'UTC', windows: [{ startLocalTime: '00:00', endLocalTime: '12:00' },
    { startLocalTime: '12:00', endLocalTime: '00:00' }] } };

describe('a failing check of the Home (real SQLite)', () => {
    let harness: Awaited<ReturnType<typeof createDatabaseIntegrationHarness>>;
    beforeAll(async () => {
        vi.stubEnv('HAPPIER_SERVER_IDENTITY_ID', 'srv_check_home');
        vi.stubEnv('HAPPIER_FEATURE_SESSIONS_FOLLOWING__ENABLED', 'true');
        harness = await createDatabaseIntegrationHarness({ tempDirPrefix: 'home-check-alert-', initAuth: false, initEncrypt: true });
    }, 120_000);
    afterAll(async () => { await harness?.close(); vi.unstubAllEnvs(); });
    afterEach(async () => {
        send.mockClear();
        await db.automationTrigger.updateMany({ data: { enabled: false, scheduledAt: null } });
    });

    type Saved = Readonly<{
        mode?: 'plain' | 'e2ee'; settings?: unknown; device?: DeviceRemoteAlertPolicyV1 | null;
        starts?: 'nothing' | 'workflow' | 'workflowWithoutComputer'; environmentAlerts?: unknown; sealedEnvironment?: true;
    }>;
    async function save({ mode = 'plain', settings, device: devicePolicy = null, starts = 'nothing', environmentAlerts, sealedEnvironment }: Saved) {
        const account = await db.account.create({ data: { ...(mode === 'e2ee' ? createSignedAccountContentBinding() : { publicKey: randomUUID() }),
            encryptionMode: mode, settingsVersion: 4 } });
        const policy = settings === undefined ? null : deriveAccountRemoteAlertPolicyV1(settings);
        // Settings the Home cannot read moved on since: the last choice it was told still counts.
        if (policy) await db.account.update({ where: { id: account.id }, data: { remoteAlertPolicy: { settingsVersion: 3, policy } } });
        const token = `ExponentPushToken[${randomUUID()}]`;
        await db.accountPushToken.create({ data: { accountId: account.id, token, ...(devicePolicy ? { remoteAlerts: devicePolicy } : {}) } });
        const machine = await db.machine.create({ data: { id: randomUUID(), accountId: account.id, installationId: randomUUID(), metadata: '{}' } });
        const base = { automationId: randomUUID(), name: 'Storefront', enabled: true, triggers: [] };
        const automation = await createAutomation({ accountId: account.id, input: starts === 'nothing'
            ? { ...base, assignments: [], observationOnly: { kind: 'observationOnly', templateVersion: 1 } }
            : AutomationDefinitionCreateRequestSchema.parse({ ...base, assignments: [{ machineId: machine.id }],
                executionRecipe: { v: 1, templateVersion: 1, triggerEvidence: null,
                    target: { kind: 'contributedAction', action: { pluginId: 'com.example.jobs', localId: 'investigate' } },
                    template: { t: 'plain', v: { v: 1, prompt: '', actionInput: { kind: 'eventPayload' } } } } }) });
        if (starts === 'workflowWithoutComputer') await db.automationAssignment.updateMany({ where: { automationId: automation.id }, data: { enabled: false } });
        if (environmentAlerts !== undefined) {
            const stored = { v: 1, sourceInstanceId: 'storefront', displayLabel: 'Storefront', filter: null, maximumObservationAgeMs: null,
                sourceConfig: { v: 1, subject: { kind: 'environment', environmentId: randomUUID() }, checks: [], alerts: environmentAlerts } };
            const envelope = sealedEnvironment ? { t: 'encrypted', c: sealAccountScopedBlobCiphertext({
                writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }), kind: 'automation_trigger_definition',
                material: { type: 'legacy', secret: randomBytes(32) }, payload: stored, randomBytes }) } : { t: 'plain', v: stored };
            await db.automationTrigger.create({ data: { id: randomUUID(), automationId: automation.id, kind: 'pluginEvent', enabled: true, revision: 0,
                eventPluginId: HEALTH_CHECK_EVENT_REFS_V1.status.pluginId, eventLocalId: HEALTH_CHECK_EVENT_REFS_V1.status.localId,
                sourceSelectorId: randomUUID(), sourceContractVersion: 1, observationTransport: 'checkpointedPull',
                watcherMachineId: machine.id, watcherMachineInstallationId: machine.installationId,
                watcherPluginId: HEALTH_CHECK_EVENT_REFS_V1.status.pluginId, watcherMaterializationId: 'observer',
                definitionEnvelope: JSON.stringify(envelope) } });
        }
        return { accountId: account.id, automationId: automation.id, token };
    }

    /** Runs one check on a freshly started Home: what each look finds, in order. */
    async function look(saved: Readonly<{ accountId: string; automationId: string }>, found: readonly number[],
        { unnamed, ...added }: Readonly<{ startsNothing?: true; unnamed?: true; subject?: { kind: 'environment'; environmentId: string } }> = {},
        afterLook?: (reading: number, triggerId: string) => Promise<void>) {
        const triggerId = AutomationTriggerIdSchema.parse(randomUUID());
        let clock = Date.now();
        const timers = new Map<number, () => void>();
        let next = 0;
        expect(await setHomeMonitor({ accountId: saved.accountId, now: new Date(clock), input: { placement: 'server',
            automationId: saved.automationId, triggerId, expectedRevision: null, ...added, definition: { kind: 'http',
                target: { endpoint: 'https://private-shop.example.com/health?token=private', expectStatus: 200 }, ...(unnamed ? {} : { name: 'Private checkout' }),
                intervalSeconds: 60, timeoutMs: 1_000, consecutiveFailuresBeforeAlerting: 2 } } })).toMatchObject({ ok: true });
        const worker = startHomeMonitorWorker({ now: () => clock, http: async () => found[next++]!, arm: (at, wake) => {
            timers.set(at, wake);
            return () => { timers.delete(at); };
        } });
        try {
            await worker.settled();
            await afterLook?.(next, triggerId);
            while (next < found.length) {
                const [at, wake] = [...timers].at(-1)!;
                clock = Math.max(clock, at);
                wake();
                await worker.settled();
                await afterLook?.(next, triggerId);
            }
        } finally { await worker.stop(); }
        return triggerId;
    }
    const activeArtifacts = (accountId: string) => db.artifact.findMany({ where: { accountId, deletedAt: null } });

    it.each(['plain', 'e2ee'] as const)('opens, recovers and reopens the Inbox notice without a phone (%s Account)', async mode => {
        const recipient = tweetnacl.box.keyPair();
        const { id: accountId } = await db.account.create({ data: { encryptionMode: mode,
            ...(mode === 'e2ee' ? createSignedAccountContentBinding(recipient.publicKey) : { publicKey: randomUUID() }) } });
        const automationId = randomUUID();
        const saved = { accountId, automationId };
        const noticeIds: string[] = [];
        vi.stubEnv('HAPPIER_FEATURE_SESSIONS_FOLLOWING__ENABLED', 'false');
        try {
            await look(saved, [200, 503, 503, 404, 200, 200, 503, 503], { startsNothing: true }, async (reading, triggerId) => {
                const rows = await activeArtifacts(accountId);
                if (reading < 3) {
                    expect(rows).toHaveLength(0);
                    return;
                }
                const recovered = reading >= 5;
                const reopened = reading === 8;
                expect(rows).toHaveLength(reopened ? 2 : 1);
                const headers = await Promise.all(rows.map(async row => {
                    const bytes = openArtifactStoredContentBytes({ accountId, artifactId: row.id, field: 'header',
                        mode, content: row.header, dataEncryptionKey: row.dataEncryptionKey })!;
                    if (mode === 'plain') return AccountNoticeArtifactHeaderV1Schema.parse(decodePlainArtifactStoredContent(bytes));
                    const key = openEncryptedDataKeyEnvelopeV1({ envelope: row.dataEncryptionKey,
                        recipientSecretKeyOrSeed: recipient.secretKey });
                    expect(key).toBeTruthy();
                    const opened = await openSessionDataKeyBundle(bytes, key!);
                    if (opened.status !== 'authenticated') throw new Error(`Could not open Inbox notice: ${opened.status}`);
                    return AccountNoticeArtifactHeaderV1Schema.parse(opened.value);
                }));
                const open = headers.findIndex(header => header.healthPhase === 'open');
                const update = headers.findIndex(header => header.healthPhase === 'recovered');
                if (!recovered || reopened) {
                    expect(headers[open]).toMatchObject({ type: 'update', source: { kind: 'host', topic: 'home_check' },
                        homeCheck: { automationId, triggerId, name: 'Private checkout' }, title: 'Private checkout is failing',
                        body: 'Answers 503, expected 200.' });
                    if (reading === 3) {
                        noticeIds.push(rows[open]!.id);
                        const { automations } = await listAutomationDefinitionsPage({ accountId, limit: 10, details: true });
                        const detail = toAutomationDefinitionDetailApiDto(automations[0]!, { mode, version: 0, contentKeyFingerprint: null }, null);
                        const trigger = detail.triggers[0];
                        expect(trigger).toMatchObject({ id: triggerId, kind: 'pluginEvent' });
                        if (trigger?.kind !== 'pluginEvent' || !trigger.triggerDefinitionEnvelope) throw new Error('Missing Home check definition');
                        expect(JSON.parse(trigger.triggerDefinitionEnvelope)).toMatchObject({ previousStatus: 'down' });
                        expect(JSON.parse(trigger.triggerDefinitionEnvelope)).not.toHaveProperty('openNoticeId');
                    }
                    if (reading === 4) expect(rows[open]!.id).toBe(noticeIds[0]);
                    if (reopened) expect(rows[open]!.id).not.toBe(noticeIds[0]);
                } else expect(open).toBe(-1);
                if (recovered) {
                    expect(headers[update]).toMatchObject({ type: 'update', title: 'Private checkout is passing again' });
                    expect(headers[update]).not.toHaveProperty('body');
                    if (reading === 5) noticeIds.push(rows[update]!.id);
                    expect(rows[update]!.id).toBe(noticeIds[1]);
                }
            });
        } finally { vi.stubEnv('HAPPIER_FEATURE_SESSIONS_FOLLOWING__ENABLED', 'true'); }
        expect(sent()).toEqual([]);
    });

    it.each([
        { protection: 'nonProduction', expectedType: 'update' },
        { protection: 'production', expectedType: 'blocked' },
        { protection: 'production', expectedType: 'update', foreign: true },
    ] as const)('places each new outage using readable Environment protection ($protection, $expectedType)', async scenario => {
        const saved = await save({});
        const owner = 'foreign' in scenario ? await save({}) : saved;
        const source = await inTx(tx => createProjectSourceInTx(tx, owner.accountId, {
            serverId: 'srv_check_home', requestKey: randomUUID(), name: 'Storefront', audience: [],
        }));
        if (!source.ok) throw new Error(source.error);
        const environment = await db.deploymentEnvironment.create({ data: {
            projectSourceId: source.source.id, createdByAccountId: owner.accountId,
            protection: scenario.protection, purpose: 'standard', deployerMode: 'managers',
            contentHeaderVersion: 1, contentBodyVersion: 1,
        } });
        const ids: string[] = [];
        await look(saved, [200, 503, 503, 503, 200, 503, 503, 503], {
            subject: { kind: 'environment', environmentId: environment.id },
        }, async reading => {
            if (reading < 3 || reading === 5 || reading === 6) return;
            const artifacts = await activeArtifacts(saved.accountId);
            const open = artifacts.flatMap(row => {
                const bytes = openArtifactStoredContentBytes({ accountId: saved.accountId, artifactId: row.id,
                    field: 'header', mode: 'plain', content: row.header, dataEncryptionKey: row.dataEncryptionKey })!;
                const header = AccountNoticeArtifactHeaderV1Schema.parse(decodePlainArtifactStoredContent(bytes));
                return header.healthPhase === 'open' ? [{ id: row.id, type: header.type }] : [];
            });
            expect(open).toEqual([{ id: expect.any(String), type: scenario.expectedType }]);
            if (reading === 3 || reading === 7) ids.push(open[0]!.id);
            else expect(open[0]!.id).toBe(ids.at(-1));
        });
        expect(ids).toHaveLength(2);
        expect(ids[0]).not.toBe(ids[1]);
    });

    it.each(['retire open notice', 'publish recovery'] as const)('retries recovery after failing to %s', async fault => {
        const saved = await save({});
        const readStored = async (id: string) => JSON.parse((await db.automationTrigger.findUniqueOrThrow({ where: { id } })).definitionEnvelope!);
        let openedId = '';
        let recoveredId: string | undefined;
        let injected = false;
        try {
            await look(saved, [200, 503, 503, 200, 200, 200], {}, async (reading, triggerId) => {
                if (reading === 3) {
                    const [open] = await activeArtifacts(saved.accountId);
                    openedId = open!.id;
                    expect((await readStored(triggerId)).openNoticeId).toBe(openedId);
                    // Real SQLite aborts one operation for just this test Account.
                    const operation = fault === 'retire open notice'
                        ? `UPDATE OF "deletedAt" ON "Artifact" WHEN OLD."id" = '${openedId}'`
                        : `INSERT ON "Artifact" WHEN NEW."accountId" = '${saved.accountId}'`;
                    await db.$executeRawUnsafe(`CREATE TRIGGER "fail_home_monitor_recovery" BEFORE ${operation} BEGIN SELECT RAISE(ABORT, 'injected test failure'); END`);
                    injected = true;
                }
                if (reading === 4) {
                    expect(await readStored(triggerId)).toMatchObject({ previousStatus: 'up', openNoticeId: openedId });
                    expect((await activeArtifacts(saved.accountId)).map(row => row.id))
                        .toEqual(fault === 'retire open notice' ? [openedId] : []);
                    await db.$executeRawUnsafe('DROP TRIGGER "fail_home_monitor_recovery"');
                    injected = false;
                }
                if (reading >= 5) {
                    const [recovery, ...others] = await activeArtifacts(saved.accountId);
                    expect(others).toEqual([]);
                    expect(recovery).toBeDefined();
                    expect(recovery!.id).not.toBe(openedId);
                    if (reading === 5) recoveredId = recovery!.id;
                    expect(recovery!.id).toBe(recoveredId);
                    const bytes = openArtifactStoredContentBytes({ accountId: saved.accountId, artifactId: recovery!.id,
                        field: 'header', mode: 'plain', content: recovery!.header, dataEncryptionKey: recovery!.dataEncryptionKey })!;
                    expect(decodePlainArtifactStoredContent(bytes)).toMatchObject({ healthPhase: 'recovered' });
                    expect(await readStored(triggerId)).not.toHaveProperty('openNoticeId');
                }
            });
        } finally {
            if (injected) await db.$executeRawUnsafe('DROP TRIGGER "fail_home_monitor_recovery"');
        }
    });

    it.each(['delete', 'move'] as const)('clears the open notice when the person chooses to %s the check', async action => {
        const saved = await save({});
        const triggerId = await look(saved, FAILS);
        expect(await activeArtifacts(saved.accountId)).toHaveLength(1);
        if (action === 'delete') {
            expect(await deleteAutomationTrigger({ ...saved, triggerId, expectedRevision: 0 })).toBeTruthy();
        } else {
            expect(await setHomeMonitor({ accountId: saved.accountId, input: { placement: 'disabled',
                automationId: saved.automationId, triggerId, expectedRevision: 0 } })).toMatchObject({ ok: true });
        }
        await vi.waitFor(async () => expect(await activeArtifacts(saved.accountId)).toHaveLength(0));
    });

    const FAILS = [200, 503, 503, 503];

    it.each(['plain', 'e2ee'] as const)('tells every device of its own %s Account once, with ids only and without sound, when no alert choice is known', async mode => {
        const saved = await save({ mode });
        await save({});
        const triggerId = await look(saved, [200, 503, 503, 503, 200]);
        expect(sent()).toHaveLength(1);
        expect(sent()[0]).toMatchObject({ to: saved.token, title: 'Happier', body: 'A check your Home runs is failing. Answers 503, expected 200.', priority: 'normal',
            data: { v: 1, topic: 'home_check', serverId: 'srv_check_home', accountId: saved.accountId, automationId: saved.automationId, triggerId } });
        expect(sent()[0]).not.toHaveProperty('sound');
        expect(JSON.stringify(sent())).not.toMatch(/private/i);
    });

    it.each([
        ['service alerts are off', { attentionDeliveryPolicyV1: { events: { service_health: { enabled: false } } } }],
        ['push notifications are off', { attentionDeliveryPolicyV1: { channels: { expo_push: { enabled: false } } } }],
        ['it is quiet time', { sessionRemoteAlertsEnabled: true, attentionDeliveryPolicyV1: ALL_DAY }],
    ])('writes Inbox notices and sends no push when %s, for a Home that only knows the last choice it was told', async (_name, settings) => {
        const saved = await save({ mode: 'e2ee', settings });
        await look(saved, FAILS);
        await look(saved, FAILS);
        expect(sent()).toEqual([]);
        expect(await activeArtifacts(saved.accountId)).toHaveLength(2);
    });

    it('sounds as the person chose when the alert choice is known, and leaves out a device that is off', async () => {
        const settings = { sessionRemoteAlertsEnabled: true };
        const saved = await save({ settings, device });
        await db.accountPushToken.create({ data: { accountId: saved.accountId, token: 'ExponentPushToken[off]', remoteAlerts: { ...device, enabled: false } } });
        await look(saved, FAILS);
        expect(sent()).toHaveLength(1);
        expect(sent()[0]).toMatchObject({ to: saved.token, priority: 'high' });
        expect(sent()[0]).toHaveProperty('sound');
    });

    it('says nothing on a Home that cannot be told that these alerts are off', async () => {
        vi.stubEnv('HAPPIER_FEATURE_SESSIONS_FOLLOWING__ENABLED', 'false');
        try { await look(await save({}), FAILS); } finally { vi.stubEnv('HAPPIER_FEATURE_SESSIONS_FOLLOWING__ENABLED', 'true'); }
        expect(sent()).toEqual([]);
    });

    it('leaves out a device that is off when that is all this Home was told', async () => {
        const saved = await save({ mode: 'e2ee', device: { ...device, enabled: false } });
        await db.accountPushToken.create({ data: { accountId: saved.accountId, token: 'ExponentPushToken[on]' } });
        await look(saved, FAILS);
        expect(sent().map(message => message.to)).toEqual(['ExponentPushToken[on]']);
        expect(sent()[0]).not.toHaveProperty('sound');
    });

    it.each(['plain', 'e2ee'] as const)('tells about a check a person without a computer added with no Workflow, once per failure (%s Account)', async mode => {
        const account = await db.account.create({ data: mode === 'plain' ? { publicKey: randomUUID(), encryptionMode: mode }
            : { encryptionMode: mode, ...createSignedAccountContentBinding() } });
        await db.accountPushToken.create({ data: { accountId: account.id, token: 'ExponentPushToken[phone]' } });
        const automationId = randomUUID();
        const triggerId = await look({ accountId: account.id, automationId }, [200, 503, 503, 503, 200, 503, 503], { startsNothing: true });
        expect(sent()).toHaveLength(2);
        expect(sent()[0]!.data).toMatchObject({ topic: 'home_check', automationId, triggerId });
        expect(await db.automationRun.count({ where: { automationId } })).toBe(0);
        expect(await db.automation.findUniqueOrThrow({ where: { id: automationId }, select: { accountId: true, enabled: true, name: true } }))
            .toEqual({ accountId: account.id, enabled: true, name: 'Private checkout' });
    });

    it('repeats a rate-limited phone once while retaining one Inbox notice', async () => {
        const account = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
        await db.accountPushToken.create({ data: { accountId: account.id, token: 'ExponentPushToken[rate-limited]' } });
        let attempts = 0;
        send.mockImplementation(async (messages: unknown[]) => {
            attempts += 1;
            return messages.map(() => attempts === 1
                ? { status: 'error', message: 'MessageRateExceeded', details: { error: 'MessageRateExceeded' } }
                : { status: 'ok' });
        });
        const automationId = randomUUID();
        const triggerId = await look({ accountId: account.id, automationId }, [200, 503, 503], { startsNothing: true });
        expect(attempts).toBe(2);
        expect(sent()).toHaveLength(2);
        expect(sent()[1]!.data).toMatchObject({ topic: 'home_check', automationId, triggerId });
        expect(await activeArtifacts(account.id)).toHaveLength(1);
    });

    it('leaves the news to the Workflow a failure starts, and tells when that Workflow could not start', async () => {
        const starts = await save({ starts: 'workflow' });
        const startedTriggerId = await look(starts, FAILS);
        expect(await db.automationRun.count({ where: { automationId: starts.automationId } })).toBe(1);
        expect(sent()).toEqual([]);
        expect(await activeArtifacts(starts.accountId)).toHaveLength(0);
        await deleteAutomationTrigger({ ...starts, triggerId: startedTriggerId, expectedRevision: 0 });
        const waiting = await save({ starts: 'workflowWithoutComputer' });
        await look(waiting, [200, 503, 503, 503, 200], { unnamed: true }, async (reading, triggerId) => {
            if (reading < 3) return;
            const rows = await activeArtifacts(waiting.accountId);
            expect(rows).toHaveLength(1);
            const row = rows[0]!;
            const bytes = openArtifactStoredContentBytes({ accountId: waiting.accountId, artifactId: row.id, field: 'header',
                mode: 'plain', content: row.header, dataEncryptionKey: row.dataEncryptionKey })!;
            expect(AccountNoticeArtifactHeaderV1Schema.parse(decodePlainArtifactStoredContent(bytes))).toMatchObject({
                homeCheck: { automationId: waiting.automationId, triggerId, name: 'private-shop.example.com/health' },
                healthPhase: reading < 5 ? 'open' : 'recovered',
                title: `private-shop.example.com/health ${reading < 5 ? 'is failing' : 'is passing again'}`,
            });
        });
        expect(sent()).toHaveLength(1);
    });

    it.each([
        ['nobody', { channels: [], phases: ['open', 'recovered'] }, 0],
        ['recoveries only', { channels: [{ channelId: BUILT_IN_EXPO_PUSH_NOTIFICATION_CHANNEL_ID }], phases: ['recovered'] }, 0],
        ['another channel', { channels: [{ channelId: 'team-webhook' }], phases: ['open'] }, 0],
        ['the phone', { channels: [{ channelId: BUILT_IN_EXPO_PUSH_NOTIFICATION_CHANNEL_ID }], phases: ['open'] }, 1],
    ])('follows an Environment that tells %s', async (_name, environmentAlerts, notices) => {
        const saved = await save({ environmentAlerts });
        await look(saved, FAILS);
        expect(sent()).toHaveLength(notices);
        expect(await activeArtifacts(saved.accountId)).toHaveLength(1);
    });

    it('tells the person when the Environment\'s own choice is sealed', async () => {
        await look(await save({ mode: 'e2ee', environmentAlerts: { channels: [], phases: ['open'] }, sealedEnvironment: true }), FAILS);
        expect(sent()).toHaveLength(1);
    });
});
