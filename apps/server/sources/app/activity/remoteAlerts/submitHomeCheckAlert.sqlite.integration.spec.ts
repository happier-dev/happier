import { randomBytes, randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { deriveAccountRemoteAlertPolicyV1, type DeviceRemoteAlertPolicyV1 } from '@happier-dev/protocol/account/settings/accountRemoteAlertPolicy';
import { BUILT_IN_EXPO_PUSH_NOTIFICATION_CHANNEL_ID } from '@happier-dev/protocol/account/settings/notificationChannels';
import { AutomationDefinitionCreateRequestSchema } from '@happier-dev/protocol/automations/automationApiV3';
import { AutomationTriggerIdSchema } from '@happier-dev/protocol/automations/automationTriggerIdentity';
import { admitAccountWritePolicy, sealAccountScopedBlobCiphertext } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { HEALTH_CHECK_EVENT_REFS_V1 } from '@happier-dev/protocol/deployments/healthCheckV1';

import { createAutomation } from '@/app/automations/automationCrudService';
import { setHomeMonitor } from '@/app/workers/homeMonitorPlacement';
import { startHomeMonitorWorker } from '@/app/workers/homeMonitorWorker';
import { db } from '@/storage/db';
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
        harness = await createDatabaseIntegrationHarness({ tempDirPrefix: 'home-check-alert-', initAuth: false });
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
    async function look(saved: Readonly<{ accountId: string; automationId: string }>, found: readonly number[], added: Readonly<{ startsNothing?: true }> = {}) {
        const triggerId = AutomationTriggerIdSchema.parse(randomUUID());
        let clock = Date.now();
        const timers = new Map<number, () => void>();
        let next = 0;
        expect(await setHomeMonitor({ accountId: saved.accountId, now: new Date(clock), input: { placement: 'server',
            automationId: saved.automationId, triggerId, expectedRevision: null, ...added, definition: { kind: 'http',
                target: { endpoint: 'https://private-shop.example.com/health', expectStatus: 200 }, name: 'Private checkout',
                intervalSeconds: 60, timeoutMs: 1_000, consecutiveFailuresBeforeAlerting: 2 } } })).toMatchObject({ ok: true });
        const worker = startHomeMonitorWorker({ now: () => clock, http: async () => found[next++]!, arm: (at, wake) => {
            timers.set(at, wake);
            return () => { timers.delete(at); };
        } });
        try {
            await worker.settled();
            while (next < found.length) {
                const [at, wake] = [...timers].at(-1)!;
                clock = Math.max(clock, at);
                wake();
                await worker.settled();
            }
        } finally { await worker.stop(); }
        return triggerId;
    }
    const FAILS = [200, 503, 503, 503];

    it.each(['plain', 'e2ee'] as const)('tells every device of its own %s Account once, with ids only and without sound, when no alert choice is known', async mode => {
        const saved = await save({ mode });
        await save({});
        const triggerId = await look(saved, [200, 503, 503, 503, 200]);
        expect(sent()).toHaveLength(1);
        expect(sent()[0]).toMatchObject({ to: saved.token, title: 'Happier', body: 'A check your Home runs is failing.', priority: 'normal',
            data: { v: 1, topic: 'home_check', serverId: 'srv_check_home', accountId: saved.accountId, automationId: saved.automationId, triggerId } });
        expect(sent()[0]).not.toHaveProperty('sound');
        expect(JSON.stringify(sent())).not.toMatch(/private/i);
    });

    it.each([
        ['service alerts are off', { attentionDeliveryPolicyV1: { events: { service_health: { enabled: false } } } }],
        ['push notifications are off', { attentionDeliveryPolicyV1: { channels: { expo_push: { enabled: false } } } }],
        ['it is quiet time', { sessionRemoteAlertsEnabled: true, attentionDeliveryPolicyV1: ALL_DAY }],
    ])('says nothing when %s, for a Home that only knows the last choice it was told', async (_name, settings) => {
        const saved = await save({ mode: 'e2ee', settings });
        await look(saved, FAILS);
        await look(saved, FAILS);
        expect(sent()).toEqual([]);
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

    it('leaves the news to the Workflow a failure starts, and tells when that Workflow could not start', async () => {
        const starts = await save({ starts: 'workflow' });
        await look(starts, FAILS);
        expect(await db.automationRun.count({ where: { automationId: starts.automationId } })).toBe(1);
        expect(sent()).toEqual([]);
        await look(await save({ starts: 'workflowWithoutComputer' }), FAILS);
        expect(sent()).toHaveLength(1);
    });

    it.each([
        ['nobody', { channels: [], phases: ['open', 'recovered'] }, 0],
        ['recoveries only', { channels: [{ channelId: BUILT_IN_EXPO_PUSH_NOTIFICATION_CHANNEL_ID }], phases: ['recovered'] }, 0],
        ['another channel', { channels: [{ channelId: 'team-webhook' }], phases: ['open'] }, 0],
        ['the phone', { channels: [{ channelId: BUILT_IN_EXPO_PUSH_NOTIFICATION_CHANNEL_ID }], phases: ['open'] }, 1],
    ])('follows an Environment that tells %s', async (_name, environmentAlerts, notices) => {
        await look(await save({ environmentAlerts }), FAILS);
        expect(sent()).toHaveLength(notices);
    });

    it('tells the person when the Environment\'s own choice is sealed', async () => {
        await look(await save({ mode: 'e2ee', environmentAlerts: { channels: [], phases: ['open'] }, sealedEnvironment: true }), FAILS);
        expect(sent()).toHaveLength(1);
    });
});
