import { randomUUID } from 'node:crypto';
import Fastify from 'fastify';
import { serializerCompiler, validatorCompiler, type ZodTypeProvider } from 'fastify-type-provider-zod';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { AutomationDefinitionCreateRequestSchema, HomeMonitorPlacementSetInputV1Schema } from '@happier-dev/protocol/automations/automationApiV3';
import { AutomationTriggerIdSchema } from '@happier-dev/protocol/automations/automationTriggerIdentity';

import { registerPluginWebhookIngressRoute } from '@/app/api/routes/plugins/webhooks/registerPluginWebhookIngressRoute';
import { createAutomation, deleteAutomationTrigger } from '@/app/automations/automationCrudService';
import { createPluginWebhookEndpointActionsV1 } from '@/app/plugins/webhooks/endpointActions';
import { db } from '@/storage/db';
import { createDatabaseIntegrationHarness } from '@/testkit/databaseIntegrationHarness';
import { setHomeMonitor } from './homeMonitorPlacement';
import { publishHomeMonitorWake } from './homeMonitorWake';
import { startHomeMonitorWorker } from './homeMonitorWorker';

const FEATURES = { HAPPIER_FEATURE_PLUGINS__ENABLED: '1', HAPPIER_FEATURE_PLUGINS_WEBHOOKS__ENABLED: '1' };
const app = Fastify({ logger: false }).withTypeProvider<ZodTypeProvider>();
let harness: Awaited<ReturnType<typeof createDatabaseIntegrationHarness>>;
beforeAll(async () => {
    harness = await createDatabaseIntegrationHarness({ tempDirPrefix: 'home-heartbeat-', initAuth: false, initEncrypt: true });
    app.setValidatorCompiler(validatorCompiler);
    app.setSerializerCompiler(serializerCompiler);
    registerPluginWebhookIngressRoute(app as never, { env: FEATURES, distributedAdmission: null });
    await app.ready();
}, 120_000);
afterAll(async () => { await app.close(); await harness?.close(); vi.unstubAllEnvs(); });

/** A Home that takes webhooks at a public address, and a Workflow of an Account with no computer. */
async function noComputer() {
    for (const [key, value] of Object.entries({ ...FEATURES, HAPPIER_PUBLIC_SERVER_URL: 'https://happier.example' })) vi.stubEnv(key, value);
    const account = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
    const automation = await createAutomation({ accountId: account.id, input: AutomationDefinitionCreateRequestSchema.parse({
        automationId: randomUUID(), name: 'Nightly backup', enabled: false,
        executionRecipe: { v: 1, templateVersion: 1, triggerEvidence: null,
            target: { kind: 'contributedAction', action: { pluginId: 'com.example.jobs', localId: 'investigate' } },
            template: { t: 'plain', v: { v: 1, prompt: '', actionInput: { kind: 'eventPayload' } } } },
        assignments: [], triggers: [],
    }) });
    const triggerId = AutomationTriggerIdSchema.parse(randomUUID());
    const place = (now: Date, target: Record<string, unknown> = { graceMs: 0 }, expectedRevision: number | null = null) => setHomeMonitor({
        accountId: account.id, now, input: HomeMonitorPlacementSetInputV1Schema.parse({ placement: 'server', automationId: automation.id,
            triggerId, expectedRevision, definition: { kind: 'heartbeat', target, intervalSeconds: 60, timeoutMs: 1_000,
                consecutiveFailuresBeforeAlerting: 1 } }),
    });
    const stored = async () => JSON.parse((await db.automationTrigger.findUniqueOrThrow({ where: { id: triggerId } })).definitionEnvelope!);
    return { accountId: account.id, automationId: automation.id, triggerId, place, stored };
}

const read = (accountId: string, webhookEndpointId: string) => createPluginWebhookEndpointActionsV1()
    .read({ accountId, input: { webhookEndpointId } });
const ping = async (publicUrl: string) => (await app.inject({ method: 'POST', url: new URL(publicUrl).pathname })).statusCode;

it('gives a heartbeat check its own address with no computer behind it, and takes its pings until the check is deleted', async () => {
    const check = await noComputer();
    let now = Date.now();
    expect(await check.place(new Date(now))).toMatchObject({ ok: true, placement: 'server' });
    const { webhookEndpointId } = (await check.stored()).definition.target;
    const address = await read(check.accountId, webhookEndpointId);
    expect(address).toMatchObject({ webhookEndpointId, readiness: 'ready', sourceInstanceId: check.triggerId });
    expect(address).not.toHaveProperty('targetMaterialization');
    expect(new URL(address.publicUrl).origin).toBe('https://happier.example');

    // Another person neither reads the address nor puts it behind a check of their own.
    const other = await noComputer();
    await expect(read(other.accountId, webhookEndpointId)).rejects.toThrow();
    expect(await other.place(new Date(now), { graceMs: 0, webhookEndpointId })).toEqual({ ok: false, error: 'heartbeat_endpoint_unavailable' });
    expect(await db.pluginWebhookEndpoint.count({ where: { accountId: other.accountId } })).toBe(0);

    // Turned on once it may start a cloud computer.
    await db.automation.update({ where: { id: check.automationId }, data: { enabled: true } });
    const timers = new Map<number, () => void>();
    const worker = startHomeMonitorWorker({ now: () => now, arm: (at, wake) => {
        timers.set(at, wake);
        return () => { timers.delete(at); };
    } });
    const advance = async () => {
        now += 60_000;
        timers.get(now)?.();
        await worker.settled();
    };
    try {
        await worker.settled();
        expect((await check.stored()).previousStatus).not.toBe('down');
        vi.setSystemTime(now);
        expect(await ping(address.publicUrl)).toBe(202);
        await advance();
        expect(await check.stored()).toMatchObject({ previousStatus: 'up' });
        await advance();
        expect(await check.stored()).toMatchObject({ pending: { status: 'down' } });
        vi.setSystemTime(now);
        expect(await ping(address.publicUrl)).toBe(202);
        await advance();
        expect((await check.stored()).pending).toBeUndefined();

        // Paused for an hour, the job has one interval to ping again before silence counts.
        await db.automation.update({ where: { id: check.automationId }, data: { enabled: false } });
        for (let minute = 0; minute < 60; minute++) await advance();
        await db.automation.update({ where: { id: check.automationId }, data: { enabled: true } });
        publishHomeMonitorWake();
        await worker.settled();
        expect(await check.stored()).toMatchObject({ previousStatus: 'up' });
        expect((await check.stored()).pending).toBeUndefined();
        await advance();
        expect(await check.stored()).toMatchObject({ pending: { status: 'down' } });

        // A busy Home that looks late every time excuses the job once, not for as long as it stays busy.
        vi.setSystemTime(now);
        expect(await ping(address.publicUrl)).toBe(202);
        await advance();
        const lookLate = async () => {
            now += 180_000;
            publishHomeMonitorWake();
            await worker.settled();
        };
        await lookLate();
        expect((await check.stored()).pending).toBeUndefined();
        await lookLate();
        expect(await check.stored()).toMatchObject({ pending: { status: 'down' } });
    } finally {
        await worker.stop();
        vi.useRealTimers();
    }

    const { revision } = await db.automationTrigger.findUniqueOrThrow({ where: { id: check.triggerId } });
    expect(await deleteAutomationTrigger({ accountId: check.accountId, automationId: check.automationId, triggerId: check.triggerId,
        expectedRevision: revision })).not.toBeNull();
    expect(await ping(address.publicUrl)).toBe(404);
    expect(await read(check.accountId, webhookEndpointId)).toMatchObject({ readiness: 'targetUnavailable' });
}, 60_000);

it('keeps the address when the check changes', async () => {
    const check = await noComputer();
    const now = new Date();
    await check.place(now);
    const { webhookEndpointId } = (await check.stored()).definition.target;
    expect(await check.place(now, { graceMs: 60_000 }, 0)).toMatchObject({ ok: true });
    expect((await check.stored()).definition.target).toEqual({ graceMs: 60_000, webhookEndpointId });
    expect(await db.pluginWebhookEndpoint.count({ where: { accountId: check.accountId } })).toBe(1);
});

it.each([
    ['takes no webhooks', { HAPPIER_FEATURE_PLUGINS_WEBHOOKS__ENABLED: '0' }, 'feature_unavailable'],
    ['has no public address', { HAPPIER_PUBLIC_SERVER_URL: '' }, 'heartbeat_endpoint_unavailable'],
] as const)('says so when the Home %s, and saves nothing', async (_name, env, error) => {
    const check = await noComputer();
    for (const [key, value] of Object.entries(env)) vi.stubEnv(key, value);
    expect(await check.place(new Date())).toEqual({ ok: false, error });
    expect(await db.automationTrigger.count({ where: { automationId: check.automationId } })).toBe(0);
    expect(await db.pluginWebhookEndpoint.count({ where: { accountId: check.accountId } })).toBe(0);
});
