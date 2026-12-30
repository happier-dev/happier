import { randomBytes, randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { connect as connectTls } from 'node:tls';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { buildConnector } from 'undici/index.js';
import { AutomationDefinitionCreateRequestSchema, HomeMonitorPlacementSetFailureV1Schema, HomeMonitorPlacementSetInputV1Schema, HomeMonitorPlacementSetResultV1Schema } from '@happier-dev/protocol/automations/automationApiV3';
import { AutomationTriggerIdSchema } from '@happier-dev/protocol/automations/automationTriggerIdentity';
import { HEALTH_CHECK_EVENT_REFS_V1, HOME_MONITOR_EVENT_REFS_V1 } from '@happier-dev/protocol/deployments/healthCheckV1';
import { AutomationSourceSelectorIdV1Schema } from '@happier-dev/protocol/automations/automationOccurrenceV1';
import { admitAccountWritePolicy, openAccountScopedBlobCiphertext, sealAccountScopedBlobCiphertext } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { AutomationRunExecutionRecipeV1ReadSchema, materializeAutomationRunExecutionRecipeV1 } from '@happier-dev/protocol/automations/automationRunExecutionRecipeV1';
import { formatPluginWebhookEndpointIdV1 } from '@happier-dev/protocol/plugins/webhooks/endpointV1';
import type { HomeMonitorDefinitionV1 } from '@happier-dev/protocol/deployments/healthCheckSourceV1';

import { withAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { changesRoutes } from '@/app/api/routes/changes/changesRoutes';
import { registerAutomationV3Routes } from '@/app/api/routes/automations/registerAutomationV3Routes';
import { registerAccountEncryptionMigrateRoutes } from '@/app/api/routes/account/registerAccountEncryptionMigrateRoutes';
import { registerHomeMonitorRoutes } from '@/app/api/routes/automations/registerHomeMonitorRoutes';
import { registerAccountPlanRoute } from '@/app/plans/registerAccountPlanRoute';
import { createAutomation, listAutomationDefinitionsPage, updateAutomationTrigger } from '@/app/automations/automationCrudService';
import { db } from '@/storage/db';
import { createDatabaseIntegrationHarness } from '@/testkit/databaseIntegrationHarness';
import { createSignedAccountContentBinding } from '@/testkit/accountEncryption';
import { observePrismaRequests, selectsField } from '@/testkit/observeSqliteRequests';
import { fetchAutomationAccountCurrentnessWitnessTx } from '@/app/automations/automationAccountCurrentness';
import { decodeAutomationRunCause } from '@/app/automations/automationRunCauseCodec';
import { revokePluginWebhookEndpointV1 } from '@/app/plugins/webhooks/endpointStore';
import { persistPluginWebhookHeartbeatReceiptV1 } from '@/app/plugins/webhooks/persistHeartbeatReceipt';
import { inTx } from '@/storage/inTx';
import { MACHINE_STORAGE_DOCKER_PRUNE_ACTION_ID } from '@happier-dev/protocol/actions/specs/storageActionIdsV1';
import { refreshManagedRepairHomeMonitorInTx, setHomeMonitor } from './homeMonitorPlacement';
import { managedRepairMonitorSubject } from './homeMonitorStorage';
import { admitServerMonitorProbeInTx, countAccountServerMonitorsInTx, setManagedServerEnrollmentInTx, readHostedSharedAppEligibilityInTx } from '@/app/plans/accountPlanEntitlement';
import { writeAccountPlanStateInTx } from '@/app/plans/accountPlanState';
import { startHomeMonitorWorker } from './homeMonitorWorker';
import { publishHomeMonitorWake } from './homeMonitorWake';

vi.mock('node:tls', async importOriginal => {
    const tls = await importOriginal<typeof import('node:tls')>();
    return { ...tls, connect: vi.fn(tls.connect) };
});
vi.mock('undici/index.js', async importOriginal => {
    const undici = await importOriginal<typeof import('undici/index.js')>();
    return { ...undici, buildConnector: vi.fn(undici.buildConnector) };
});

let harness: Awaited<ReturnType<typeof createDatabaseIntegrationHarness>>;
beforeAll(async () => { harness = await createDatabaseIntegrationHarness({ tempDirPrefix: 'home-monitor-', initAuth: false }); }, 120_000);
afterAll(async () => { await harness?.close(); });

async function placeHttpMonitor(name: string, due: number, definition?: HomeMonitorDefinitionV1) {
    const account = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
    const machine = await db.machine.create({ data: { id: randomUUID(), accountId: account.id,
        installationId: randomUUID(), metadata: '{}' } });
    const automation = await createAutomation({ accountId: account.id, input: AutomationDefinitionCreateRequestSchema.parse({
        automationId: randomUUID(), name, enabled: true,
        executionRecipe: { v: 1, templateVersion: 1, triggerEvidence: null,
            target: { kind: 'contributedAction', action: { pluginId: 'com.example.jobs', localId: 'investigate' } },
            template: { t: 'plain', v: { v: 1, prompt: '', actionInput: { kind: 'eventPayload' } } } },
        assignments: [{ machineId: machine.id }], triggers: [],
    }) });
    const triggerId = AutomationTriggerIdSchema.parse(randomUUID());
    const endpoint = `https://example.com/${name}`;
    expect(await setHomeMonitor({ accountId: account.id, now: new Date(due), input: {
        placement: 'server', automationId: automation.id, triggerId, expectedRevision: null,
        definition: definition ?? { kind: 'http', target: { endpoint, expectStatus: 200 },
            intervalSeconds: 60, timeoutMs: 30_000, consecutiveFailuresBeforeAlerting: 2 },
    } })).toMatchObject({ ok: true });
    return { triggerId, endpoint };
}

function holdProbe() {
    let release!: () => void;
    const pending = new Promise<void>(resolve => { release = resolve; });
    return { pending, release };
}

it('refills a bounded pool across Accounts while the oldest probe remains blocked', async () => {
    const now = Date.now();
    const slow = await placeHttpMonitor('slow', now - 2);
    const fast = await placeHttpMonitor('fast', now - 1);
    const next = await placeHttpMonitor('next', now);
    vi.stubEnv('HAPPIER_HOME_MONITOR_CONCURRENCY', '2');
    const slowResponse = holdProbe();
    const fastResponse = holdProbe();
    let activeProbes = 0;
    let maxActiveProbes = 0;
    const http = vi.fn(async (url: string) => {
        maxActiveProbes = Math.max(maxActiveProbes, ++activeProbes);
        try {
            if (url === slow.endpoint) await slowResponse.pending;
            if (url === fast.endpoint) await fastResponse.pending;
            return 200;
        } finally {
            activeProbes--;
        }
    });
    const worker = startHomeMonitorWorker({ now: () => now, http, arm: () => () => {} });
    const targets = () => http.mock.calls.map(([url]) => url);
    try {
        await vi.waitFor(() => expect(targets()).toHaveLength(2), { timeout: 3_000 });
        expect(targets()).toEqual(expect.arrayContaining([slow.endpoint, fast.endpoint]));
        fastResponse.release();
        await vi.waitFor(() => expect(targets()).toContain(next.endpoint), { timeout: 3_000 });
        expect(maxActiveProbes).toBe(2);
        const row = () => db.automationTrigger.findUniqueOrThrow({ where: { id: fast.triggerId }, select: { definitionEnvelope: true } });
        expect(JSON.parse((await row()).definitionEnvelope!)).toMatchObject({ previousStatus: 'up' });
    } finally {
        slowResponse.release();
        fastResponse.release();
        await worker.stop();
        await db.automationTrigger.updateMany({ where: { id: { in: [slow.triggerId, fast.triggerId, next.triggerId] } },
            data: { enabled: false, scheduledAt: null } });
        vi.unstubAllEnvs();
    }
});

it('shows no result for an address it refuses, and still calls the first failure after that one', async () => {
    let now = Date.now();
    const { triggerId } = await placeHttpMonitor('refused', now);
    const row = () => db.automationTrigger.findUniqueOrThrow({ where: { id: triggerId } });
    const stored = async () => JSON.parse((await row()).definitionEnvelope!);
    // Saved while a private address was still accepted, and working then.
    const { definition, ...saved } = await stored();
    await db.automationTrigger.update({ where: { id: triggerId }, data: { definitionEnvelope: JSON.stringify({
        ...saved, definition: { ...definition, target: { ...definition.target, endpoint: 'http://10.0.0.1/health' } }, previousStatus: 'up' }) } });
    const look = async (http?: () => Promise<number>) => {
        now += 60_000;
        const worker = startHomeMonitorWorker({ now: () => now, arm: () => () => {}, ...(http && { http }) });
        try { await worker.settled(); } finally { await worker.stop(); }
    };
    const runs = async () => await db.automationRun.count({ where: { automationId: (await row()).automationId } });
    try {
        await look();
        expect(await stored()).toMatchObject({ previousStatus: 'unknown' });
        await look();
        expect(await runs()).toBe(0);
        await look(async () => 500);
        await look(async () => 500);
        expect(await stored()).toMatchObject({ previousStatus: 'down' });
        expect(await runs()).toBe(1);
        expect((await stored()).cause).toMatchObject({ kind: 'http', httpStatus: 500, expectStatus: 200 });
        // A failure it already told stays one.
        await look();
        expect(await stored()).toMatchObject({ previousStatus: 'down' });
        // The person reads why it fails now, and nothing about a failure that is over.
        await look(async () => 404);
        await look(async () => 404);
        expect((await stored()).cause).toMatchObject({ httpStatus: 404, expectStatus: 200 });
        await look(async () => 200);
        expect(await stored()).toMatchObject({ previousStatus: 'up' });
        expect(await stored()).not.toHaveProperty('cause');
    } finally {
        await db.automationTrigger.updateMany({ where: { id: triggerId }, data: { enabled: false, scheduledAt: null } });
    }
});

it.each(['certificate', 'http'] as const)('alerts once when a previously passing %s check gets connection refused', async kind => {
    let now = Date.now();
    const address = '93.184.216.34';
    const { triggerId } = await placeHttpMonitor(kind, now, {
        kind, target: { endpoint: `https://${address}/health`, expectStatus: 200 },
        intervalSeconds: 60, timeoutMs: 1_000, consecutiveFailuresBeforeAlerting: 2,
    });
    const refusal = Object.assign(new Error('Connection refused'), { code: 'ECONNREFUSED' });
    let answering = true;
    vi.mocked(connectTls).mockImplementation(() => {
        const socket = Object.assign(new EventEmitter(), {
            remoteAddress: address,
            destroy() { socket.emit('close'); },
            getPeerCertificate: () => ({ fingerprint256: 'AB:CD', valid_from: new Date(now - 60_000).toISOString(),
                valid_to: new Date(now + 86_400_000).toISOString() }),
        });
        queueMicrotask(() => answering ? socket.emit('secureConnect') : socket.emit('error', refusal));
        return socket as unknown as ReturnType<typeof connectTls>;
    });
    vi.mocked(buildConnector).mockReturnValue((_options, callback) => {
        queueMicrotask(() => callback(refusal, null));
    });
    const row = () => db.automationTrigger.findUniqueOrThrow({ where: { id: triggerId } });
    const runs = async () => db.automationRun.findMany({ where: { automationId: (await row()).automationId } });
    const stored = async () => JSON.parse((await row()).definitionEnvelope!);
    const look = async () => {
        const worker = startHomeMonitorWorker({ now: () => now, arm: () => () => {},
            ...(answering && kind === 'http' && { http: async () => 200 }) });
        try { await worker.settled(); } finally { await worker.stop(); }
        now += 60_000;
    };
    try {
        await look();
        expect(await stored()).toMatchObject({ previousStatus: 'up', consecutiveFailures: 0 });
        answering = false;
        await look();
        expect.soft(await stored()).toMatchObject({ consecutiveFailures: 1 });
        expect(await runs()).toEqual([]);
        await look();
        expect.soft(await stored()).toMatchObject({ previousStatus: 'down', consecutiveFailures: 2,
            cause: { kind, reason: 'connection_failed' } });
        expect(await runs()).toMatchObject([{ causeEventLocalId: HOME_MONITOR_EVENT_REFS_V1.failed.localId }]);
        await look();
        expect(await runs()).toHaveLength(1);
    } finally {
        vi.mocked(connectTls).mockReset();
        vi.mocked(buildConnector).mockReset();
        await db.automationTrigger.update({
            where: { id: triggerId }, data: { enabled: false, scheduledAt: null },
        });
    }
});

it.each(['false', '0'])('keeps due monitors parked when the worker flag is %s', async flag => {
    const now = Date.now();
    const { triggerId } = await placeHttpMonitor('parked', now);
    vi.stubEnv('HAPPIER_HOME_MONITOR_WORKER_ENABLED', flag);
    const http = vi.fn(async () => 200);
    const arm = vi.fn(() => () => {});
    let monitorReads = 0;
    const stopObserving = observePrismaRequests(db, { before: request => {
        if (request.model === 'AutomationTrigger' && request.action === 'findFirst') monitorReads++;
    } });
    const worker = startHomeMonitorWorker({ now: () => now, http, arm });
    try {
        await worker.settled();
        publishHomeMonitorWake();
        await worker.settled();
        expect([monitorReads, http.mock.calls.length, arm.mock.calls.length]).toEqual([0, 0, 0]);
    } finally {
        await worker.stop();
        stopObserving();
        await db.automationTrigger.updateMany({ where: { id: triggerId }, data: { enabled: false, scheduledAt: null } });
        vi.unstubAllEnvs();
    }
});

it('admits the enrolled Machine check at capacity and parks and resumes monitors with entitlement', async () => {
    const plan = 'bundle-pro';
    const automationId = randomUUID();
    let clock = Date.now();
    const now = new Date(clock);
    vi.stubEnv('HAPPIER_PLANS__CONFIG', JSON.stringify({
        v: 1, graceDays: 0, supporter: null, teams: null,
        plans: [{ id: plan, name: 'Pro · Always-On', prices: [{ interval: 'month', amountMinor: 1900, currency: 'usd' }],
            limits: { sessionRetentionDays: null, subagentRetentionDays: null, toolOutputRetentionDays: null, pinnedSessions: null,
                artifactStorageBytes: null, includedManagedServers: 3, includedServerMonitors: 25 } }],
        alwaysOn: { planId: plan, managedServers: { polarProductId: randomUUID(), amountMinor: 400 },
            serverMonitors: { polarProductId: randomUUID(), amountMinor: 500 } },
    }));
    const timers = new Map<number, () => void>();
    const http = vi.fn(async () => 200);
    const worker = startHomeMonitorWorker({ now: () => clock, http, arm: (at, wake) => {
        timers.set(at, wake);
        return () => { timers.delete(at); };
    } });
    const poll = async () => {
        const [at, wake] = [...timers][0]!;
        clock = Math.max(clock, at);
        wake();
        await worker.settled();
    };
    try {
        const account = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain', plan } });
        const machineId = randomUUID();
        const otherMachineId = randomUUID();
        await db.machine.create({ data: { id: machineId, accountId: account.id, installationId: randomUUID(), metadata: '{}', active: true } });
        await db.machine.create({ data: { id: otherMachineId, accountId: account.id, installationId: randomUUID(), metadata: '{}', active: true } });
        await expect(inTx(tx => setManagedServerEnrollmentInTx(tx, account.id, { machineIds: [machineId], enabled: true }))).resolves.toBeNull();
        const automation = await createAutomation({ accountId: account.id, input: AutomationDefinitionCreateRequestSchema.parse({
            automationId, name: 'Monitor capacity', enabled: true,
            executionRecipe: { v: 1, templateVersion: 1, triggerEvidence: null,
                target: { kind: 'contributedAction', action: { pluginId: 'com.example.jobs', localId: 'investigate' } },
                template: { t: 'plain', v: { v: 1, prompt: '', actionInput: { kind: 'eventPayload' } } } },
            assignments: [{ machineId }], triggers: [],
        }) });
        const timing = { intervalSeconds: 60, timeoutMs: 1_000, consecutiveFailuresBeforeAlerting: 2 };
        const health = { ...timing, kind: 'http' as const, target: { endpoint: 'https://example.com/health', expectStatus: 200 } };
        const daemonId = AutomationTriggerIdSchema.parse(randomUUID());
        const serviceId = AutomationTriggerIdSchema.parse(randomUUID());
        const daemonCheck = { ...timing, kind: 'daemon_offline' as const, target: { machineId } };
        const service = { kind: 'machineService', machineId, serviceId: 'web' } as const;
        await withAuthenticatedTestApp(app => {
            registerHomeMonitorRoutes(app);
            registerAccountPlanRoute(app);
        }, async app => {
            const headers = { 'x-test-user-id': account.id };
            const place = async (definition: typeof health | typeof daemonCheck,
                triggerId = AutomationTriggerIdSchema.parse(randomUUID()), expectedRevision: number | null = null,
                subject?: typeof service) => {
                const response = await app.inject({ method: 'POST', url: '/v1/automations/home-monitor/placement', headers,
                    payload: { placement: 'server', automationId: automation.id, triggerId, expectedRevision, definition,
                        ...(subject && { subject }) } });
                return response.statusCode === 200 ? HomeMonitorPlacementSetResultV1Schema.parse(response.json())
                    : HomeMonitorPlacementSetFailureV1Schema.parse(response.json());
            };
            for (let index = 0; index < 25; index++) expect(await place(health)).toMatchObject({ ok: true });
            expect(await place(health)).toMatchObject({ ok: false, error: 'server_monitor_limit', current: 25 });
            expect(await place(daemonCheck, daemonId)).toMatchObject({ ok: true });
            expect(await place(health, serviceId, null, service)).toMatchObject({ ok: true });
            expect(await place({ ...daemonCheck, target: { machineId: otherMachineId } }, daemonId, 0))
                .toMatchObject({ ok: false, error: 'server_monitor_limit', current: 25 });
            const planResponse = await app.inject({ method: 'GET', url: '/v1/account/plan', headers });
            expect(planResponse.statusCode).toBe(200);
            expect(planResponse.json()).toMatchObject({ usage: { serverMonitors: 25 }, offers: { alwaysOn: {
                managedServers: { active: 1, enrolledMachines: [{ machineId }] }, serverMonitors: { active: 25 },
            } } });
        });
        const daemon = () => db.automationTrigger.findUniqueOrThrow({ where: { id: daemonId }, select: { scheduledAt: true, enabled: true } });
        await worker.settled();
        expect(await inTx(tx => countAccountServerMonitorsInTx(tx, account.id))).toBe(25);
        const probe = () => inTx(tx => admitServerMonitorProbeInTx(tx, account.id, process.env, now));
        await expect(probe()).resolves.toMatchObject({ ok: true });
        await inTx(tx => writeAccountPlanStateInTx(tx, account.id, { planEndsAt: new Date(clock - 1) }));
        await expect(probe()).resolves.toMatchObject({ ok: false, error: 'server_monitor_probe_limit', limit: 0 });
        // Placement HTTP requests use wall time, so their due times can differ.
        const latestDue = await db.automationTrigger.aggregate({ where: { automationId }, _max: { scheduledAt: true } });
        clock = Math.max(clock, latestDue._max.scheduledAt?.getTime() ?? clock);
        await poll();
        expect(timers.size).toBe(0);
        expect(await daemon()).toEqual({ scheduledAt: null, enabled: true });
        const probesBeforeRenewal = http.mock.calls.length;
        await inTx(tx => writeAccountPlanStateInTx(tx, account.id, { planEndsAt: null }));
        await worker.settled();
        if (http.mock.calls.length === probesBeforeRenewal) await poll();
        expect(http.mock.calls.length - probesBeforeRenewal).toBe(26);
        expect((await daemon()).scheduledAt).toBeInstanceOf(Date);
        await expect(inTx(tx => setManagedServerEnrollmentInTx(tx, account.id, { machineIds: [machineId], enabled: false }))).resolves.toBeNull();
        await expect(inTx(tx => countAccountServerMonitorsInTx(tx, account.id))).resolves.toBe(27);
        await expect(db.automationTrigger.count({ where: { id: { in: [daemonId, serviceId] }, enabled: true } })).resolves.toBe(2);
        await expect(db.machine.findUnique({ where: { id: machineId }, select: { active: true } })).resolves.toEqual({ active: true });
    } finally {
        await worker.stop();
        vi.unstubAllEnvs();
        await db.automationTrigger.updateMany({ where: { automationId }, data: { enabled: false, scheduledAt: null } });
    }
});

it('keeps the enrolled repair check out of Automation and Monitoring reads, account export, changes, and allowance', async () => {
    const { triggerId } = await placeHttpMonitor('visible-check', Date.now());
    const ordinary = await db.automationTrigger.findUniqueOrThrow({
        where: { id: triggerId }, select: { automation: { select: { id: true, accountId: true, assignments: { select: { machineId: true } } } } },
    });
    const { accountId, id: visibleId } = ordinary.automation;
    const machineId = ordinary.automation.assignments[0]!.machineId;
    const planId = 'repair-privacy-pro';
    vi.stubEnv('HAPPIER_PLANS__CONFIG', JSON.stringify({
        v: 1, graceDays: 0, supporter: null, teams: null,
        plans: [{ id: planId, name: 'Repair plan', prices: [{ interval: 'month', amountMinor: 1900, currency: 'usd' }],
            limits: { sessionRetentionDays: null, subagentRetentionDays: null, toolOutputRetentionDays: null, pinnedSessions: null,
                artifactStorageBytes: null, includedManagedServers: 1, includedServerMonitors: 1 } }],
        alwaysOn: { planId, managedServers: { polarProductId: randomUUID(), amountMinor: 400 },
            serverMonitors: { polarProductId: randomUUID(), amountMinor: 500 } },
    }));
    try {
        await db.account.update({ where: { id: accountId }, data: { plan: planId } });
        expect(await inTx(tx => setManagedServerEnrollmentInTx(tx, accountId, { machineIds: [machineId], enabled: true }))).toBeNull();
        await inTx(tx => refreshManagedRepairHomeMonitorInTx(tx, { accountId, machineId, enabled: true, now: new Date() }));
        const hidden = await db.automationTrigger.findFirstOrThrow({
            where: { automation: { accountId }, subjectKind: managedRepairMonitorSubject, subjectKey: machineId },
            select: { id: true, automationId: true },
        });
        await withAuthenticatedTestApp(app => {
            changesRoutes(app);
            registerAutomationV3Routes(app);
            registerAccountEncryptionMigrateRoutes(app);
            registerAccountPlanRoute(app);
        }, async app => {
            const headers = { 'x-test-user-id': accountId };
            const list = await app.inject({ url: '/v3/automations', headers });
            expect(list.statusCode, list.body).toBe(200);
            expect.soft(list.json().automations.map((automation: { id: string }) => automation.id)).toEqual([visibleId]);
            const workflowTriggers = await app.inject({ url: '/v3/automations?scope=account_inline', headers });
            expect(workflowTriggers.statusCode, workflowTriggers.body).toBe(200);
            expect.soft(workflowTriggers.json().automations.map((automation: { id: string }) => automation.id)).toEqual([visibleId]);
            const checks = await app.inject({ method: 'POST', url: '/v3/automations/query', headers,
                payload: { details: true, healthCheckSources: { includeHomeMonitors: true } } });
            expect(checks.statusCode, checks.body).toBe(200);
            expect.soft(checks.json().automations.map((automation: { id: string }) => automation.id)).toEqual([visibleId]);
            const visible = checks.json().automations.find((automation: { id: string }) => automation.id === visibleId);
            expect.soft(visible?.triggers).toEqual(expect.arrayContaining([expect.objectContaining({ id: triggerId })]));
            expect.soft((await app.inject({ url: '/v3/automations/' + hidden.automationId, headers })).statusCode).toBe(404);
            expect.soft((await app.inject({ url: '/v3/automations/' + hidden.automationId + '/runs', headers })).statusCode).toBe(404);
            const exported = await app.inject({ url: '/v1/account/encryption/migrate/automations/inventory', headers });
            expect(exported.statusCode, exported.body).toBe(200);
            expect.soft(exported.json().templates.map((template: { automationId: string }) => template.automationId)).toEqual([visibleId]);
            const plan = await app.inject({ url: '/v1/account/plan', headers });
            expect(plan.statusCode, plan.body).toBe(200);
            expect.soft(plan.json()).toMatchObject({ usage: { serverMonitors: 1 }, limits: { serverMonitors: 1 } });
            const feed = await app.inject({ url: '/v2/changes?kinds=automation', headers });
            expect(feed.statusCode, feed.body).toBe(200);
            expect.soft(feed.json().changes.map((change: { entityId: string }) => change.entityId)).toEqual([visibleId]);
        });
    } finally {
        vi.unstubAllEnvs();
        await db.automationTrigger.updateMany({ where: { automation: { accountId } }, data: { enabled: false, scheduledAt: null } });
    }
});

it('admits five Cloud Plus uptime checks, reports their usage and parks them on Free', async () => {
    let clock = Date.now();
    const now = new Date(clock);
    const timers = new Map<number, () => void>();
    const automationId = randomUUID();
    vi.stubEnv('HAPPIER_PLANS__CONFIG', 'cloud');
    const http = vi.fn(async () => 200);
    const worker = startHomeMonitorWorker({
        now: () => clock, http,
        arm: (at, wake) => {
            timers.set(at, wake);
            return () => { timers.delete(at); };
        },
    });
    try {
        const account = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain', plan: 'plus', planSource: 'manual' } });
        const machineId = randomUUID();
        await db.machine.create({ data: { id: machineId, accountId: account.id, installationId: randomUUID(), metadata: '{}', active: true } });
        const automation = await createAutomation({ accountId: account.id, input: AutomationDefinitionCreateRequestSchema.parse({
            automationId, name: 'Plus uptime', enabled: true,
            executionRecipe: { v: 1, templateVersion: 1, triggerEvidence: null,
                target: { kind: 'contributedAction', action: { pluginId: 'com.example.jobs', localId: 'investigate' } },
                template: { t: 'plain', v: { v: 1, prompt: '', actionInput: { kind: 'eventPayload' } } } },
            assignments: [{ machineId }], triggers: [],
        }) });
        const place = (index: number) => setHomeMonitor({ accountId: account.id, now, input: {
            placement: 'server', automationId: automation.id, triggerId: AutomationTriggerIdSchema.parse(randomUUID()), expectedRevision: null,
            definition: { kind: 'http', target: { endpoint: `https://example.com/plus-uptime-${index}`, expectStatus: 200 },
                intervalSeconds: 60, timeoutMs: 1_000, consecutiveFailuresBeforeAlerting: 2 },
        } });
        for (let index = 0; index < 5; index++) expect(await place(index)).toMatchObject({ ok: true });
        expect(await place(5)).toMatchObject({ ok: false, error: 'server_monitor_limit', current: 5, included: 5 });
        expect(await inTx(tx => setManagedServerEnrollmentInTx(tx, account.id, { machineIds: [machineId], enabled: true })))
            .toMatchObject({ ok: false, error: 'managed_server_limit', included: 0 });
        expect(await inTx(tx => readHostedSharedAppEligibilityInTx(tx, account.id, process.env))).toBe('always_on_required');
        await worker.settled();
        expect(http.mock.calls).toHaveLength(5);
        await withAuthenticatedTestApp(registerAccountPlanRoute, async app => {
            const response = await app.inject({ method: 'GET', url: '/v1/account/plan', headers: { 'x-test-user-id': account.id } });
            expect(response.statusCode).toBe(200);
            expect(response.json()).toMatchObject({ plan: { id: 'plus' }, limits: { includedServerMonitors: 5, serverMonitors: 5 }, usage: { serverMonitors: 5 } });
        });
        await inTx(tx => writeAccountPlanStateInTx(tx, account.id, { plan: null }));
        const [at, wake] = [...timers][0]!;
        clock = Math.max(clock, at);
        wake();
        await worker.settled();
        const checks = await db.automationTrigger.findMany({ where: { automationId }, select: { enabled: true, scheduledAt: true } });
        expect(checks).toEqual(Array.from({ length: 5 }, () => ({ enabled: true, scheduledAt: null })));
        expect(http.mock.calls).toHaveLength(5);
    } finally {
        await worker.stop();
        vi.unstubAllEnvs();
        await db.automationTrigger.updateMany({ where: { automationId }, data: { enabled: false, scheduledAt: null } });
    }
});

it.each(['plain', 'e2ee'] as const)('parks quietly and starts one durable Run per failure on a %s Account', async encryptionMode => {
    await db.account.createMany({ data: Array.from({ length: 3 }, () => ({ publicKey: randomUUID(), encryptionMode: 'plain' })) });
    const account = await db.account.create({ data: {
        ...(encryptionMode === 'e2ee' ? createSignedAccountContentBinding() : { publicKey: randomUUID() }), encryptionMode,
    } });
    const machineId = randomUUID();
    const triggerId = AutomationTriggerIdSchema.parse(randomUUID());
    await db.machine.create({ data: { id: machineId, accountId: account.id, installationId: randomUUID(), metadata: '{}' } });
    const template = { v: 1, prompt: '', actionInput: { kind: 'eventPayload' } };
    const material = { type: 'legacy' as const, secret: randomBytes(32) };
    const automation = await createAutomation({ accountId: account.id, input: AutomationDefinitionCreateRequestSchema.parse({
        automationId: randomUUID(), name: 'Investigate service health', enabled: true,
        executionRecipe: { v: 1, templateVersion: 1, triggerEvidence: null,
            target: { kind: 'contributedAction', action: { pluginId: 'com.example.jobs', localId: 'investigate' } },
            template: encryptionMode === 'e2ee' ? { t: 'encrypted', c: sealAccountScopedBlobCiphertext({
                writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
                kind: 'automation_template_payload', material,
                payload: template, randomBytes,
            }) } : { t: 'plain', v: template } },
        assignments: [{ machineId }], triggers: [],
    }) });

    let now = Date.now();
    let responseStatus = 200;
    let probes = 0;
    let monitorReads = 0;
    let accountReads = 0;
    const stopObserving = observePrismaRequests(db, { before: request => {
        if (request.model === 'AutomationTrigger' && request.action === 'findFirst') monitorReads++;
        if (request.model === 'Account') accountReads++;
    } });
    const timers = new Map<number, () => void>();
    const worker = startHomeMonitorWorker({
        now: () => now,
        arm: (at, wake) => {
            timers.set(at, wake);
            return () => { timers.delete(at); };
        },
        http: async () => {
            probes++;
            return responseStatus;
        },
    });
    try {
        await worker.settled();
        await worker.settled();
        expect([timers.size, probes, monitorReads, accountReads]).toEqual([0, 0, 1, 0]);
        expect(await setHomeMonitor({ accountId: account.id, now: new Date(now), input: {
            placement: 'server', automationId: automation.id, triggerId, expectedRevision: null,
            definition: { kind: 'http', target: { endpoint: 'https://example.com/health', expectStatus: 200 },
                intervalSeconds: 60, timeoutMs: 1_000, consecutiveFailuresBeforeAlerting: 1 },
        } })).toMatchObject({ ok: true, placement: 'server' });
        await worker.settled();
        const readRuns = () => db.automationRun.findMany({ where: { automationId: automation.id },
            orderBy: { causeOccurredAt: 'asc' }, select: { causeKind: true, causeEventLocalId: true, state: true } });
        const advance = async () => {
            now += 60_000;
            const wake = timers.get(now);
            expect(wake).toBeTypeOf('function');
            wake?.();
            await worker.settled();
        };
        const readStoredState = async () => JSON.parse((await db.automationTrigger.findUniqueOrThrow({
            where: { id: triggerId }, select: { definitionEnvelope: true },
        })).definitionEnvelope!);
        responseStatus = 503;
        await advance();
        expect(await readRuns()).toEqual([]);
        expect(await readStoredState()).toMatchObject({ previousStatus: 'up', consecutiveFailures: 1 });
        responseStatus = 200;
        await advance();
        expect(await readStoredState()).toMatchObject({ previousStatus: 'up', consecutiveFailures: 0 });
        responseStatus = 503;
        await advance();
        expect(await readRuns()).toEqual([]);
        await db.automationAssignment.updateMany({ where: { automationId: automation.id, machineId }, data: { enabled: false } });
        await advance();
        expect(await readRuns()).toEqual([]);
        // The check page reads why nothing started from the trigger it already opens.
        expect(await readStoredState()).toMatchObject({ previousStatus: 'up', consecutiveFailures: 2,
            pending: { dueMs: expect.any(Number), status: 'down', reason: 'noEnabledAssignment' } });
        const failedAt = (await readStoredState()).pending.dueMs;
        const change = () => db.accountChange.findFirstOrThrow({ where: { accountId: account.id, kind: 'automation', entityId: automation.id },
            select: { cursor: true } });
        await db.automationAssignment.updateMany({ where: { automationId: automation.id, machineId }, data: { enabled: true } });
        const beforeStart = (await change()).cursor;
        await advance();
        // An open page says "could not start" until it hears that the alert did start.
        expect((await change()).cursor).toBeGreaterThan(beforeStart);
        const alerted = await readStoredState();
        expect(alerted).toMatchObject({ previousStatus: 'down', consecutiveFailures: 2 });
        expect(alerted.pending).toBeUndefined();
        expect(await readRuns()).toEqual([{ causeKind: 'trigger', causeEventLocalId: HOME_MONITOR_EVENT_REFS_V1.failed.localId, state: 'queued' }]);
        const run = await db.automationRun.findFirstOrThrow({ where: { automationId: automation.id } });
        // The Run is about the failure as it was seen, not about the later look that could start it.
        expect(run.causeOccurredAt?.getTime()).toBe(failedAt);
        const currentness = await inTx(tx => fetchAutomationAccountCurrentnessWitnessTx(tx, account.id));
        const recipe = AutomationRunExecutionRecipeV1ReadSchema.parse(JSON.parse(run.executionInputEnvelope!));
        expect(recipe.triggerEvidence).toMatchObject({ t: 'plain', v: { payload: {
            transition: 'failed', monitorKind: 'http', options: [
                { kind: 'investigateAndDraftFixPr' },
                { kind: 'deterministicRemediation', actionId: MACHINE_STORAGE_DOCKER_PRUNE_ACTION_ID,
                    approval: 'required', target: { kind: 'chooseMachine' } },
            ],
        } } });
        expect(recipe.template.t).toBe(encryptionMode === 'e2ee' ? 'encrypted' : 'plain');
        const opened = recipe.template.t === 'encrypted'
            ? openAccountScopedBlobCiphertext({ kind: 'automation_template_payload', material, ciphertext: recipe.template.c })
            : null;
        if (encryptionMode === 'e2ee') expect(opened?.value).toEqual(template);
        expect(materializeAutomationRunExecutionRecipeV1({ recipe,
            runId: run.id, cause: decodeAutomationRunCause(run), accountCurrentness: currentness,
            ...(opened ? { openedContent: { template: opened.value, triggerEvidence: null } } : {}),
        })).toMatchObject({ kind: 'available', target: { kind: 'contributedAction', input: {
            transition: 'failed', monitorKind: 'http',
        } } });
        const beforeRecovery = (await change()).cursor;
        responseStatus = 200;
        await advance();
        expect((await change()).cursor).toBeGreaterThan(beforeRecovery);
        await advance();
        expect(await readStoredState()).toMatchObject({ previousStatus: 'up', consecutiveFailures: 0 });
        expect(probes).toBe(8);
        // Recovery is the check's own state, not something to investigate.
        expect(await readRuns()).toEqual([
            { causeKind: 'trigger', causeEventLocalId: HOME_MONITOR_EVENT_REFS_V1.failed.localId, state: 'queued' },
        ]);
        // A failure that is over before its Run could start is forgotten: the Home keeps looking while the alert waits.
        await db.automationAssignment.updateMany({ where: { automationId: automation.id, machineId }, data: { enabled: false } });
        responseStatus = 503;
        await advance();
        await advance();
        expect(await readStoredState()).toMatchObject({ previousStatus: 'up', pending: { status: 'down', reason: 'noEnabledAssignment' } });
        responseStatus = 200;
        await advance();
        const recovered = await readStoredState();
        expect(recovered).toMatchObject({ previousStatus: 'up', consecutiveFailures: 0 });
        expect(recovered.pending).toBeUndefined();
        await db.automationAssignment.updateMany({ where: { automationId: automation.id, machineId }, data: { enabled: true } });
        await advance();
        expect(await readRuns()).toHaveLength(1);
        expect(probes).toBe(12);
        const placed = await db.automation.findUniqueOrThrow({ where: { id: automation.id }, select: { templateVersion: true } });
        expect(placed.templateVersion).toBe(2);
        expect(await setHomeMonitor({ accountId: account.id, input: {
            placement: 'disabled', automationId: automation.id, triggerId, expectedRevision: 0,
        } })).toEqual({ ok: true, placement: 'disabled', revision: 1 });
        await worker.settled();
        expect([timers.size, probes]).toEqual([0, 12]);
        await expect(updateAutomationTrigger({ accountId: account.id, automationId: automation.id,
            triggerId, expectedRevision: 1, enabled: true })).rejects.toThrow('Home monitor placement');
        expect(await db.automationTrigger.findUnique({ where: { id: triggerId }, select: { revision: true, scheduledAt: true } }))
            .toEqual({ revision: 1, scheduledAt: null });
    } finally {
        await worker.stop();
        stopObserving();
        await db.automationTrigger.updateMany({ where: { id: triggerId }, data: { enabled: false, scheduledAt: null } });
    }
});

it('adds a moved check beside its computer\'s sealed source, and starts nothing again for a failure the computer already treated as one', async () => {
    const account = await db.account.create({ data: { ...createSignedAccountContentBinding(), encryptionMode: 'e2ee' } });
    const machine = await db.machine.create({ data: { id: randomUUID(), accountId: account.id, installationId: randomUUID(), metadata: '{}' } });
    const material = { type: 'legacy' as const, secret: randomBytes(32) };
    const seal = (payload: unknown, kind: 'automation_template_payload' | 'automation_trigger_definition') => sealAccountScopedBlobCiphertext({
        writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }), kind, material, payload, randomBytes });
    const automation = await createAutomation({ accountId: account.id, input: AutomationDefinitionCreateRequestSchema.parse({
        automationId: randomUUID(), name: 'Investigate service health', enabled: true,
        executionRecipe: { v: 1, templateVersion: 1, triggerEvidence: null,
            target: { kind: 'contributedAction', action: { pluginId: 'com.example.jobs', localId: 'investigate' } },
            template: { t: 'encrypted', c: seal({ v: 1, prompt: '', actionInput: { kind: 'eventPayload' } }, 'automation_template_payload') } },
        assignments: [{ machineId: machine.id }], triggers: [],
    }) });
    const sourceId = AutomationTriggerIdSchema.parse(randomUUID());
    const triggerId = AutomationTriggerIdSchema.parse(randomUUID());
    const sourceSelectorId = AutomationSourceSelectorIdV1Schema.parse(randomUUID());
    const movedFrom = { sourceSelectorId, checkId: 'readiness' };
    const sealedSource = JSON.stringify({ t: 'encrypted', c: seal({ checks: ['private path'] }, 'automation_trigger_definition') });
    await db.automationTrigger.create({ data: { id: sourceId, automationId: automation.id, kind: 'pluginEvent', enabled: true, revision: 0,
        eventPluginId: HEALTH_CHECK_EVENT_REFS_V1.status.pluginId, eventLocalId: HEALTH_CHECK_EVENT_REFS_V1.status.localId,
        sourceSelectorId, sourceContractVersion: 1, observationTransport: 'checkpointedPull',
        watcherMachineId: machine.id, watcherMachineInstallationId: machine.installationId, watcherPluginId: HEALTH_CHECK_EVENT_REFS_V1.status.pluginId,
        watcherMaterializationId: 'sealed-observer', definitionEnvelope: sealedSource } });
    const read = (id: string) => db.automationTrigger.findUniqueOrThrow({ where: { id } });
    const source = await read(sourceId);
    const definition = { name: 'Checkout', kind: 'http' as const, target: { endpoint: 'https://example.com/health', expectStatus: 200 },
        intervalSeconds: 60, timeoutMs: 1_000, consecutiveFailuresBeforeAlerting: 2 };
    let clock = Date.now();
    const timers = new Map<number, () => void>();
    const worker = startHomeMonitorWorker({ now: () => clock, http: async () => 503, arm: (at, wake) => {
        timers.set(at, wake);
        return () => { timers.delete(at); };
    } });
    try {
        expect(await setHomeMonitor({ accountId: account.id, now: new Date(clock), input: { placement: 'server', automationId: automation.id,
            triggerId, expectedRevision: null, definition, sourceSelectorId, movedFrom, previousStatus: 'down' } }))
            .toEqual({ ok: true, placement: 'server', revision: 0 });
        expect(await read(sourceId)).toEqual(source);
        expect(await read(triggerId)).toMatchObject({ eventLocalId: HOME_MONITOR_EVENT_REFS_V1.monitor.localId, watcherMachineId: null, sourceSelectorId });
        await worker.settled();
        for (let look = 0; look < 2; look++) {
            const [at, wake] = [...timers].at(-1)!;
            clock = Math.max(clock, at);
            wake();
            await worker.settled();
        }
        const { consecutiveFailures, ...stored } = JSON.parse((await read(triggerId)).definitionEnvelope!);
        expect(consecutiveFailures).toBeGreaterThanOrEqual(2);
        // The origin survives worker writes, and the Machine source remains sealed.
        expect(stored).toEqual({ v: 1, definition, movedFrom, previousStatus: 'down', cause: expect.objectContaining({ httpStatus: 503, expectStatus: 200 }) });
        expect(await db.automationRun.count({ where: { automationId: automation.id } })).toBe(0);
    } finally {
        await worker.stop();
        await db.automationTrigger.updateMany({ where: { id: triggerId }, data: { enabled: false, scheduledAt: null } });
    }
});

it('keeps a check with the Environment it was added for: through a look, an edit and a pause, for its own Account only', async () => {
    const [account, other] = await Promise.all([0, 1].map(() => db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } })));
    const environmentId = randomUUID();
    const subject = { kind: 'environment' as const, environmentId };
    const automationId = randomUUID();
    const triggerId = AutomationTriggerIdSchema.parse(randomUUID());
    const definition = { kind: 'http' as const, target: { endpoint: 'https://example.com/health', expectStatus: 200 },
        intervalSeconds: 60, timeoutMs: 1_000, consecutiveFailuresBeforeAlerting: 2 };
    const place = (accountId: string, input: object) => setHomeMonitor({ accountId, input: HomeMonitorPlacementSetInputV1Schema.parse({
        placement: 'server', expectedRevision: null, definition, startsNothing: true, ...input }) });
    const stored = async () => JSON.parse((await db.automationTrigger.findUniqueOrThrow({ where: { id: triggerId } })).definitionEnvelope!);
    const listed = async (accountId: string, id: string) => (await listAutomationDefinitionsPage({ accountId, limit: 10, details: true,
        healthCheckSources: { environmentId: id } })).automations.flatMap(row => row.triggers.map(trigger => trigger.id));
    const hint = async () => (await db.accountChange.findFirstOrThrow({ where: { accountId: account!.id, kind: 'automation', entityId: automationId } })).hint;
    let worker: ReturnType<typeof startHomeMonitorWorker> | undefined;
    try {
        expect(await place(account!.id, { automationId, triggerId, subject })).toMatchObject({ ok: true, revision: 0 });
        expect(await place(account!.id, { automationId: randomUUID(), triggerId: randomUUID() })).toMatchObject({ ok: true });
        expect(await hint()).toEqual({ deploymentSavedCheckEnvironmentId: environmentId });
        expect(await listed(account!.id, environmentId)).toEqual([triggerId]);
        expect(await listed(account!.id, randomUUID())).toEqual([]);
        expect(await listed(other!.id, environmentId)).toEqual([]);

        // What the Home sees names the Environment too, so only its page reads it again.
        await db.accountChange.updateMany({ where: { accountId: account!.id }, data: { hint: { deploymentSavedCheckEnvironmentId: 'before' } } });
        worker = startHomeMonitorWorker({ http: async () => 200 });
        await worker.settled();
        expect(await stored()).toMatchObject({ subject, previousStatus: 'up' });
        expect(await hint()).toEqual({ deploymentSavedCheckEnvironmentId: environmentId });

        expect(await place(account!.id, { automationId, triggerId, startsNothing: undefined, expectedRevision: 0,
            definition: { ...definition, intervalSeconds: 300 } })).toMatchObject({ ok: true, revision: 1 });
        expect(await stored()).toMatchObject({ subject, definition: { intervalSeconds: 300 } });
        expect(await setHomeMonitor({ accountId: account!.id, input: { placement: 'disabled', automationId, triggerId, expectedRevision: 1 } }))
            .toMatchObject({ ok: true });
        expect(await listed(account!.id, environmentId)).toEqual([triggerId]);
        await worker.stop();
        worker = undefined;
        const edited = HomeMonitorPlacementSetInputV1Schema.parse({
            placement: 'server', automationId, triggerId, expectedRevision: 2, preserveEnabled: true,
            definition: { ...definition, intervalSeconds: 600 },
        });
        expect(await setHomeMonitor({ accountId: account!.id, input: edited })).toMatchObject({ ok: true, revision: 3 });
        const saved = () => db.automationTrigger.findUniqueOrThrow({ where: { id: triggerId } });
        expect(await stored()).toMatchObject({ definition: { intervalSeconds: 600 } });
        expect(await saved()).toMatchObject({ enabled: false, scheduledAt: null, revision: 3 });
        const resume = HomeMonitorPlacementSetInputV1Schema.parse({
            placement: 'server', automationId, triggerId, expectedRevision: 3,
            definition: { ...definition, intervalSeconds: 600 },
        });
        const now = new Date();
        expect(await setHomeMonitor({ accountId: account!.id, input: resume, now })).toMatchObject({ ok: true, revision: 4 });
        expect(await saved()).toMatchObject({ enabled: true, scheduledAt: now, revision: 4 });
    } finally {
        await worker?.stop();
        await db.automationTrigger.updateMany({ where: { automation: { accountId: account!.id } }, data: { enabled: false, scheduledAt: null } });
    }
});

it.each(['daemon_offline', 'http'] as const)('settles %s through Home admission', async kind => {
    if (kind === 'daemon_offline') vi.stubEnv('HAPPIER_PRESENCE_MACHINE_TIMEOUT_MS', '90000');
    const plan = 'monitor-budget';
    if (kind === 'http') vi.stubEnv('HAPPIER_PLANS__CONFIG', JSON.stringify({ v: 1, graceDays: 0, supporter: null, teams: null,
        plans: [{ id: plan, name: 'Pro · Always-On', prices: [{ interval: 'month', amountMinor: 1900, currency: 'usd' }],
            limits: { sessionRetentionDays: null, subagentRetentionDays: null, toolOutputRetentionDays: null, pinnedSessions: null,
                artifactStorageBytes: null, includedServerMonitors: 25, serverMonitorProbesPerMonth: 1 } }],
    }));
    const account = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain', plan: kind === 'http' ? plan : null } });
    const outsider = await db.account.create({ data: { publicKey: randomUUID() } });
    let now = Date.UTC(2026, 11, 31, 23, 55);
    const machine = await db.machine.create({ data: { id: randomUUID(), accountId: account.id, installationId: randomUUID(),
        metadata: '{}', lastActiveAt: new Date(now), active: true } });
    const foreign = await db.machine.create({ data: { id: randomUUID(), accountId: outsider.id, installationId: randomUUID(), metadata: '{}' } });
    const automation = await createAutomation({ accountId: account.id, input: AutomationDefinitionCreateRequestSchema.parse({
        automationId: randomUUID(), name: 'Investigate missing observation', enabled: true,
        executionRecipe: { v: 1, templateVersion: 1, triggerEvidence: null,
            target: { kind: 'contributedAction', action: { pluginId: 'com.example.jobs', localId: 'investigate' } },
            template: { t: 'plain', v: { v: 1, prompt: '', actionInput: { kind: 'eventPayload' } } } },
        assignments: [{ machineId: machine.id }], triggers: [],
    }) });
    const triggerId = AutomationTriggerIdSchema.parse(randomUUID());
    const timers = new Map<number, () => void>();
    const http = vi.fn(async () => 200);
    const worker = startHomeMonitorWorker({ now: () => now, http, arm: (at, wake) => {
        timers.set(at, wake);
        return () => { timers.delete(at); };
    } });
    const runs = () => db.automationRun.findMany({ where: { automationId: automation.id }, orderBy: { causeOccurredAt: 'asc' } });
    const advance = async (minutes = 1) => {
        const due = now + 60_000;
        now += 60_000 * minutes;
        const wake = timers.get(due);
        expect(wake).toBeTypeOf('function');
        wake?.();
        await worker.settled();
    };
    const timing = { intervalSeconds: 60, timeoutMs: 1_000, consecutiveFailuresBeforeAlerting: 1 };
    const place = (definition: unknown) => setHomeMonitor({ accountId: account.id, now: new Date(now), input: HomeMonitorPlacementSetInputV1Schema.parse({
        placement: 'server', automationId: automation.id, triggerId, expectedRevision: null, definition,
    }) });
    try {
        await worker.settled();
        if (kind === 'daemon_offline') await expect(place({ ...timing, kind, target: { machineId: foreign.id } }))
            .resolves.toEqual({ ok: false, error: 'machine_monitor_unavailable' });
        // An address only the Home's own network reaches would never get a result, so it is refused at once.
        else for (const endpoint of ['https://127.0.0.1/health', 'https://100.64.0.5/health', 'https://[fd7a::1]/health']) {
            await expect(place({ ...timing, kind, target: { endpoint, expectStatus: 200 } }))
                .resolves.toEqual({ ok: false, error: 'monitor_address_not_public' });
        }
        expect(await place(kind === 'daemon_offline' ? { ...timing, kind, target: { machineId: machine.id } }
            : { ...timing, kind, target: { endpoint: 'https://example.com/health', expectStatus: 200 } })).toMatchObject({ ok: true });
        await worker.settled();
        if (kind === 'http') {
            const usage = (period: string) => db.hostedUsageBucket.findUnique({
                where: { ownerKind_ownerId_period_metric: {
                    ownerKind: 'account', ownerId: account.id, metric: 'server_monitor_probes', period,
                } },
                select: { reserved: true, settled: true },
            });
            await advance();
            expect(http).toHaveBeenCalledTimes(1);
            expect(await usage('2026-12')).toEqual({ reserved: 0, settled: 1 });
            await advance();
            expect(http).toHaveBeenCalledTimes(1);
            await advance(3);
            expect(http).toHaveBeenCalledTimes(2);
            expect(await usage('2026-12')).toEqual({ reserved: 0, settled: 1 });
            expect(await usage('2027-01')).toEqual({ reserved: 0, settled: 1 });
            expect(await runs()).toEqual([]);
        } else {
            await advance();
            await advance();
            expect(await runs()).toEqual([]);
            expect(JSON.parse((await db.automationTrigger.findUniqueOrThrow({ where: { id: triggerId } })).definitionEnvelope!))
                .toMatchObject({ previousStatus: 'up', consecutiveFailures: 1 });
            let accountCurrentnessReads = 0;
            const stopObserving = observePrismaRequests(db, { before: request => {
                if (request.model === 'Account' && selectsField(request, 'accountScopedWriteV2At')) accountCurrentnessReads += 1;
            } });
            try {
                await advance();
            } finally { stopObserving(); }
            expect(accountCurrentnessReads).toBe(1);
            const failed = await runs();
            expect(failed.map(value => value.causeEventLocalId)).toEqual([HOME_MONITOR_EVENT_REFS_V1.daemonOffline.localId]);
            const recipe = AutomationRunExecutionRecipeV1ReadSchema.parse(JSON.parse(failed[0]!.executionInputEnvelope!));
            expect(recipe.triggerEvidence).toMatchObject({ t: 'plain', v: { payload: {
                monitorKind: 'daemon_offline', options: expect.arrayContaining([expect.objectContaining({
                    approval: 'required', target: { kind: 'machine', machineId: machine.id },
                })]),
            } } });
            await db.machine.update({ where: { id: machine.id }, data: { lastActiveAt: new Date(now) } });
            await advance();
            expect(await runs()).toHaveLength(1);
            await db.machine.update({ where: { id: machine.id }, data: { active: false, lastActiveAt: new Date(now + 60_000) } });
            await advance();
            expect(await runs()).toHaveLength(1);
            await advance();
            expect((await runs()).at(-1)?.causeEventLocalId).toBe(HOME_MONITOR_EVENT_REFS_V1.daemonOffline.localId);
            expect(await runs()).toHaveLength(2);
            expect(http).not.toHaveBeenCalled();
        }
    } finally {
        await worker.stop();
        await db.automationTrigger.updateMany({ where: { id: triggerId }, data: { enabled: false, scheduledAt: null } });
        vi.unstubAllEnvs();
    }
});

it('clears Passing when a moved heartbeat endpoint is revoked and lets a live endpoint wait for its first ping', async () => {
    const account = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
    const machine = await db.machine.create({ data: { id: randomUUID(), accountId: account.id, installationId: randomUUID(), metadata: '{}' } });
    const automation = await createAutomation({ accountId: account.id, input: AutomationDefinitionCreateRequestSchema.parse({
        automationId: randomUUID(), name: 'Moved heartbeat checks', enabled: true,
        executionRecipe: { v: 1, templateVersion: 1, triggerEvidence: null,
            target: { kind: 'contributedAction', action: { pluginId: 'com.example.jobs', localId: 'investigate' } },
            template: { t: 'plain', v: { v: 1, prompt: '', actionInput: { kind: 'eventPayload' } } } },
        assignments: [{ machineId: machine.id }], triggers: [],
    }) });
    const addHeartbeat = async () => {
        const route = await db.pluginWebhookRoute.create({
            data: { opaqueRouteId: randomUUID(), verifierKind: 'capabilityUrl_v1', routingKind: 'accountEndpoint' },
        });
        return db.pluginWebhookEndpoint.create({ data: {
            id: formatPluginWebhookEndpointIdV1(randomBytes(16)), accountId: account.id, pluginId: HOME_MONITOR_EVENT_REFS_V1.monitor.pluginId,
            webhookContributionId: 'health-heartbeat', sourceInstanceId: randomUUID(), checkId: 'heartbeat',
            routeId: route.id, setupKind: 'capabilityUrlV1', routingKind: 'accountEndpoint',
        } });
    };
    const [revoked, live] = await Promise.all([addHeartbeat(), addHeartbeat()]);
    const sourceSelectorId = AutomationSourceSelectorIdV1Schema.parse(randomUUID());
    await db.automationTrigger.create({ data: { id: AutomationTriggerIdSchema.parse(randomUUID()), automationId: automation.id,
        kind: 'pluginEvent', enabled: true, revision: 0, eventPluginId: HEALTH_CHECK_EVENT_REFS_V1.status.pluginId,
        eventLocalId: HEALTH_CHECK_EVENT_REFS_V1.status.localId, sourceSelectorId, sourceContractVersion: 1,
        observationTransport: 'checkpointedPull', watcherMachineId: machine.id, watcherMachineInstallationId: machine.installationId,
        watcherPluginId: HEALTH_CHECK_EVENT_REFS_V1.status.pluginId, watcherMaterializationId: 'heartbeat-observer',
        definitionEnvelope: JSON.stringify({ t: 'plain', v: { checks: ['heartbeat'] } }) } });
    const movedId = AutomationTriggerIdSchema.parse(randomUUID());
    const liveId = AutomationTriggerIdSchema.parse(randomUUID());
    let now = Date.now();
    const timers = new Map<number, () => void>();
    const worker = startHomeMonitorWorker({ now: () => now, arm: (at, wake) => {
        timers.set(at, wake);
        return () => { timers.delete(at); };
    } });
    const status = async (id: string) => JSON.parse((await db.automationTrigger.findUniqueOrThrow({ where: { id } })).definitionEnvelope!).previousStatus;
    vi.stubEnv('HAPPIER_FEATURE_PLUGINS_WEBHOOKS__ENABLED', '1');
    try {
        const place = async (triggerId: typeof movedId, webhookEndpointId: string) => {
            expect(await setHomeMonitor({ accountId: account.id, now: new Date(now), input: {
                placement: 'server', automationId: automation.id, triggerId, expectedRevision: null,
                ...(triggerId === movedId ? { sourceSelectorId } : {}),
                definition: { kind: 'heartbeat', target: { webhookEndpointId, graceMs: 0 },
                    intervalSeconds: 60, timeoutMs: 1_000, consecutiveFailuresBeforeAlerting: 1 },
            } })).toMatchObject({ ok: true, placement: 'server' });
            await worker.settled();
        };
        const advance = async () => {
            now += 60_000;
            const wake = timers.get(now);
            expect(wake).toBeTypeOf('function');
            wake?.();
            await worker.settled();
        };
        await place(movedId, revoked.id);
        await inTx(tx => persistPluginWebhookHeartbeatReceiptV1(tx, { endpointId: revoked.id, receivedAt: new Date(now) }));
        await advance();
        await place(liveId, live.id);
        expect(await status(movedId)).toBe('up');
        expect(await status(liveId)).toBeUndefined();
        expect(await revokePluginWebhookEndpointV1({ accountId: account.id, webhookEndpointId: revoked.id,
            idempotencyKey: randomUUID(), expectedRevision: revoked.revision, now: new Date(now) })).toMatchObject({ kind: 'revoked' });
        await advance();
        expect(await status(movedId)).toBe('unknown');
        expect(await status(liveId)).toBeUndefined();
        expect(await db.automationRun.count({ where: { automationId: automation.id } })).toBe(0);
    } finally {
        await worker.stop();
        vi.unstubAllEnvs();
        await db.automationTrigger.updateMany({ where: { automationId: automation.id }, data: { enabled: false, scheduledAt: null } });
    }
});

it('admits a durable failure on heartbeat expiry and recovers after a new accepted receipt', async () => {
    const account = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
    const machineId = randomUUID();
    await db.machine.create({ data: { id: machineId, accountId: account.id, installationId: randomUUID(), metadata: '{}' } });
    const automation = await createAutomation({ accountId: account.id, input: AutomationDefinitionCreateRequestSchema.parse({
        automationId: randomUUID(), name: 'Investigate missing heartbeat', enabled: true,
        executionRecipe: { v: 1, templateVersion: 1, triggerEvidence: null,
            target: { kind: 'contributedAction', action: { pluginId: 'com.example.jobs', localId: 'investigate' } },
            template: { t: 'plain', v: { v: 1, prompt: '', actionInput: { kind: 'eventPayload' } } } },
        assignments: [{ machineId }], triggers: [],
    }) });
    const route = await db.pluginWebhookRoute.create({
        data: { opaqueRouteId: randomUUID(), verifierKind: 'capabilityUrl_v1', routingKind: 'accountEndpoint' },
    });
    const endpoint = await db.pluginWebhookEndpoint.create({ data: {
        id: formatPluginWebhookEndpointIdV1(randomBytes(16)), accountId: account.id, pluginId: HOME_MONITOR_EVENT_REFS_V1.monitor.pluginId,
        webhookContributionId: 'health-heartbeat', sourceInstanceId: randomUUID(), checkId: 'heartbeat',
        routeId: route.id, setupKind: 'capabilityUrlV1', routingKind: 'accountEndpoint',
    } });
    let now = Date.now();
    await inTx(tx => persistPluginWebhookHeartbeatReceiptV1(tx, { endpointId: endpoint.id, receivedAt: new Date(now) }));
    const triggerId = AutomationTriggerIdSchema.parse(randomUUID());
    const timers = new Map<number, () => void>();
    const worker = startHomeMonitorWorker({ now: () => now, arm: (at, wake) => {
        timers.set(at, wake);
        return () => { timers.delete(at); };
    } });
    const readEvents = async () => (await db.automationRun.findMany({ where: { automationId: automation.id },
        orderBy: { causeOccurredAt: 'asc' }, select: { causeEventLocalId: true },
    })).map(run => run.causeEventLocalId);
    const advance = async () => {
        now += 60_000;
        const wake = timers.get(now);
        expect(wake).toBeTypeOf('function');
        wake?.();
        await worker.settled();
    };
    vi.stubEnv('HAPPIER_FEATURE_PLUGINS_WEBHOOKS__ENABLED', '1');
    try {
        await worker.settled();
        expect(await setHomeMonitor({ accountId: account.id, now: new Date(now), input: {
            placement: 'server', automationId: automation.id, triggerId, expectedRevision: null,
            definition: { kind: 'heartbeat', target: { webhookEndpointId: endpoint.id, graceMs: 0 },
                intervalSeconds: 60, timeoutMs: 1_000, consecutiveFailuresBeforeAlerting: 1 },
        } })).toMatchObject({ ok: true, placement: 'server' });
        await worker.settled();
        await advance();
        expect(await readEvents()).toEqual([]);
        await advance();
        expect(await readEvents()).toEqual([HOME_MONITOR_EVENT_REFS_V1.failed.localId]);
        await inTx(tx => persistPluginWebhookHeartbeatReceiptV1(tx, { endpointId: endpoint.id, receivedAt: new Date(now) }));
        await advance();
        expect(await readEvents()).toEqual([HOME_MONITOR_EVENT_REFS_V1.failed.localId]);
        expect(JSON.parse((await db.automationTrigger.findUniqueOrThrow({ where: { id: triggerId } })).definitionEnvelope!))
            .toMatchObject({ previousStatus: 'up' });
        // A ping also ends a failure whose Run could not start yet.
        const stored = async () => JSON.parse((await db.automationTrigger.findUniqueOrThrow({ where: { id: triggerId } })).definitionEnvelope!);
        await db.automationAssignment.updateMany({ where: { automationId: automation.id, machineId }, data: { enabled: false } });
        await advance();
        await advance();
        expect(await stored()).toMatchObject({ previousStatus: 'up', pending: { status: 'down' } });
        await inTx(tx => persistPluginWebhookHeartbeatReceiptV1(tx, { endpointId: endpoint.id, receivedAt: new Date(now) }));
        await advance();
        expect(await stored()).toMatchObject({ previousStatus: 'up', consecutiveFailures: 0 });
        expect((await stored()).pending).toBeUndefined();
    } finally {
        vi.unstubAllEnvs();
        await worker.stop();
        await db.automationTrigger.updateMany({ where: { id: triggerId }, data: { enabled: false, scheduledAt: null } });
    }
});

it('fences a stale replica whose probe outlives its claim deadline so it cannot overwrite newer state or emit stale transitions', async () => {
    const account = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
    const machineId = randomUUID();
    await db.machine.create({ data: { id: machineId, accountId: account.id, installationId: randomUUID(), metadata: '{}' } });
    const automation = await createAutomation({ accountId: account.id, input: AutomationDefinitionCreateRequestSchema.parse({
        automationId: randomUUID(), name: 'Cross-replica timeout fence', enabled: true,
        executionRecipe: { v: 1, templateVersion: 1, triggerEvidence: null,
            target: { kind: 'contributedAction', action: { pluginId: 'com.example.jobs', localId: 'investigate' } },
            template: { t: 'plain', v: { v: 1, prompt: '', actionInput: { kind: 'eventPayload' } } } },
        assignments: [{ machineId }], triggers: [],
    }) });
    const triggerId = AutomationTriggerIdSchema.parse(randomUUID());
    const intervalSeconds = 10;
    const intervalMs = intervalSeconds * 1_000;
    let clock = Date.now();
    expect(await setHomeMonitor({ accountId: account.id, now: new Date(clock), input: {
        placement: 'server', automationId: automation.id, triggerId, expectedRevision: null,
        definition: { kind: 'http', target: { endpoint: 'https://example.com/cross-replica-timeout', expectStatus: 200 },
            intervalSeconds, timeoutMs: intervalMs, consecutiveFailuresBeforeAlerting: 2 },
    } })).toMatchObject({ ok: true, placement: 'server' });

    const timersA = new Map<number, () => void>();
    const timersB = new Map<number, () => void>();
    let replicaAProbe: ReturnType<typeof holdProbe> | null = null;
    let replicaAProbeStarted: (() => void) | null = null;
    let replicaAStatus = 200;
    let replicaBStatus = 200;

    const replicaA = startHomeMonitorWorker({
        now: () => clock,
        arm: (at, wake) => {
            timersA.set(at, wake);
            return () => { timersA.delete(at); };
        },
        http: async () => {
            if (replicaAProbe) {
                replicaAProbeStarted?.();
                await replicaAProbe.pending;
            }
            return replicaAStatus;
        },
    });
    const replicaB = startHomeMonitorWorker({
        now: () => clock,
        arm: (at, wake) => {
            timersB.set(at, wake);
            return () => { timersB.delete(at); };
        },
        http: async () => replicaBStatus,
    });

    const readTrigger = async () => {
        const row = await db.automationTrigger.findUniqueOrThrow({
            where: { id: triggerId },
            select: { scheduledAt: true, definitionEnvelope: true },
        });
        return { scheduledAt: row.scheduledAt, state: JSON.parse(row.definitionEnvelope!) };
    };
    const readRuns = () => db.automationRun.findMany({
        where: { automationId: automation.id },
        orderBy: { causeOccurredAt: 'asc' },
        select: { causeEventLocalId: true },
    });
    const wakeReplica = (timers: Map<number, () => void>, at: number) => {
        clock = Math.max(clock, at);
        const due = [...timers.entries()].find(([armedAt]) => armedAt <= clock);
        expect(due?.[1]).toBeTypeOf('function');
        due?.[1]();
    };

    try {
        // 1. Prime monitor to { previousStatus: 'up', consecutiveFailures: 1 } (one failure shy of 'failed' transition).
        await replicaA.settled();
        await replicaB.settled();
        expect((await readTrigger()).state).toMatchObject({ previousStatus: 'up', consecutiveFailures: 0 });

        replicaBStatus = 503;
        const tPrime = (await readTrigger()).scheduledAt!.getTime();
        wakeReplica(timersB, tPrime);
        await replicaB.settled();
        expect((await readTrigger()).state).toMatchObject({ previousStatus: 'up', consecutiveFailures: 1 });
        expect(await readRuns()).toEqual([]);

        // 2. Stale transition race: Replica A claims at t0 and stalls past nextDeadlineA;
        //    Replica B re-claims at nextDeadlineA and commits healthy 200 ({ previousStatus: 'up', consecutiveFailures: 0 });
        //    Replica A's late 503 tries to settle a 'failed' transition and must be fenced out.
        const t0 = (await readTrigger()).scheduledAt!.getTime();
        replicaAStatus = 503;
        replicaAProbe = holdProbe();
        const aStarted1 = new Promise<void>(resolve => { replicaAProbeStarted = resolve; });
        wakeReplica(timersA, t0);
        await aStarted1;

        const nextDeadlineA1 = (await readTrigger()).scheduledAt!.getTime();
        expect(nextDeadlineA1).toBe(t0 + intervalMs);

        replicaBStatus = 200;
        wakeReplica(timersB, nextDeadlineA1);
        await replicaB.settled();

        const afterB1 = await readTrigger();
        const nextDeadlineB1 = afterB1.scheduledAt!.getTime();
        expect(nextDeadlineB1).toBe(nextDeadlineA1 + intervalMs);
        expect(afterB1.state).toMatchObject({ previousStatus: 'up', consecutiveFailures: 0 });
        expect(afterB1.state.pending).toBeUndefined();
        expect(await readRuns()).toEqual([]);

        const releaseA1 = replicaAProbe;
        replicaAProbe = null;
        replicaAProbeStarted = null;
        releaseA1.release();
        await replicaA.settled();

        const afterLateA1 = await readTrigger();
        expect(afterLateA1.scheduledAt?.getTime()).toBe(nextDeadlineB1);
        expect(afterLateA1.state).toMatchObject({ previousStatus: 'up', consecutiveFailures: 0 });
        expect(afterLateA1.state.pending).toBeUndefined();
        expect(await readRuns()).toEqual([]);

        // 3. Stale non-transition overwrite race: Replica A claims at nextDeadlineB1 (snapshot: up/0) and stalls;
        //    Replica B re-claims twice with 503 -> commits { previousStatus: 'down', consecutiveFailures: 2 } + 1 'failed' Run;
        //    Replica A's late 503 tries to write { previousStatus: 'up', consecutiveFailures: 1 } and must be fenced out.
        replicaAStatus = 503;
        replicaAProbe = holdProbe();
        const aStarted2 = new Promise<void>(resolve => { replicaAProbeStarted = resolve; });
        wakeReplica(timersA, nextDeadlineB1);
        await aStarted2;

        const nextDeadlineA2 = (await readTrigger()).scheduledAt!.getTime();
        expect(nextDeadlineA2).toBe(nextDeadlineB1 + intervalMs);

        replicaBStatus = 503;
        wakeReplica(timersB, nextDeadlineA2);
        await replicaB.settled();
        expect((await readTrigger()).state).toMatchObject({ previousStatus: 'up', consecutiveFailures: 1 });

        const nextDeadlineB2 = (await readTrigger()).scheduledAt!.getTime();
        wakeReplica(timersB, nextDeadlineB2);
        await replicaB.settled();
        const afterB3 = await readTrigger();
        const nextDeadlineB3 = afterB3.scheduledAt!.getTime();
        expect(afterB3.state).toMatchObject({ previousStatus: 'down', consecutiveFailures: 2 });
        expect(await readRuns()).toEqual([{ causeEventLocalId: HOME_MONITOR_EVENT_REFS_V1.failed.localId }]);

        const releaseA2 = replicaAProbe;
        replicaAProbe = null;
        replicaAProbeStarted = null;
        releaseA2.release();
        await replicaA.settled();

        const afterLateA2 = await readTrigger();
        expect(afterLateA2.scheduledAt?.getTime()).toBe(nextDeadlineB3);
        expect(afterLateA2.state).toMatchObject({ previousStatus: 'down', consecutiveFailures: 2 });
        expect(await readRuns()).toEqual([{ causeEventLocalId: HOME_MONITOR_EVENT_REFS_V1.failed.localId }]);
    } finally {
        replicaAProbe?.release();
        await replicaA.stop();
        await replicaB.stop();
        await db.automationTrigger.updateMany({ where: { id: triggerId }, data: { enabled: false, scheduledAt: null } });
    }
});
