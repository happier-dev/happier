import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { EventEmitter } from 'node:events';
import tweetnacl from 'tweetnacl';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { signMachineInstallationProof, verifyMachineInstallationProof } from '@happier-dev/protocol/machines/identity/installationIdentity';
import { serializeAutomationStoredWorkflowDefinitionRecipeV2 } from '@happier-dev/protocol/automations/automationWorkflowRecipeV2';
import { machinesRoutes } from '@/app/api/routes/machines/machinesRoutes';
import { createAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { admitAutomationRunTx } from '@/app/automations/automationRunAdmissionService';
import { db } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import { restoreEnv, snapshotEnv } from '@/testkit/env';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { createHostedPresetSandboxProvisioner, startHostedPresetWorker } from './hostedPresetWorker';
import { ManagedMachineError } from '@/app/machines/managed/managedRows';
import { emitHostedPresetWake, subscribeHostedPresetWake } from '@/app/automations/automationScheduleWake';

const homeId = `srv_${'b'.repeat(32)}`;
const initialEnv = snapshotEnv();
let harness: LightSqliteHarness | undefined;

beforeAll(async () => {
    harness = await createLightSqliteHarness({ tempDirPrefix: 'hosted-preset-worker-', initAuth: true,
        initEncrypt: true, env: { HAPPIER_SERVER_IDENTITY_ID: homeId } });
}, 120_000);
afterAll(async () => {
    try { await harness?.close(); } finally { restoreEnv(initialEnv); }
});

it('wakes on committed Home-owned Run admission and binds one fresh sandbox', async () => {
    const account = await db.account.create({ data: { encryptionMode: 'plain' } });
    const presetId = randomUUID();
    const app = createAuthenticatedTestApp();
    machinesRoutes(app);
    await app.ready();
    try {
        const saved = await app.inject({ method: 'POST', url: '/v1/machines/presets/create',
            headers: { 'x-test-user-id': account.id }, payload: {
                homeId, id: presetId, owner: { kind: 'account', accountId: account.id },
                contentEncryptionMode: 'plain', retention: { kind: 'unused', afterMs: 60_000, effect: 'delete' },
                wakeOnAcceptedMessage: true, content: { t: 'plain', v: { v: 1, name: 'Hosted Sandbox',
                    launch: { provider: { pluginId: 'happier.machine.hosted', localId: 'sandbox' },
                        schemaVersion: 1, name: 'Hosted Sandbox', choices: {} } } }, recipients: [],
            } });
        expect(saved.statusCode, saved.body).toBe(200);
    } finally { await app.close(); }
    const recipe = serializeAutomationStoredWorkflowDefinitionRecipeV2({
        v: 2, templateVersion: 2, triggerEvidence: null,
        workflow: { t: 'plain', v: { workspace: { directory: '/repo' }, executionTarget: { kind: 'session' },
            inlineDefinition: { version: 1, blocks: [{ kind: 'action', id: 'notice',
                actionId: 'notifications.notify_me', input: { message: { kind: 'literal', value: 'Run' } } }] } } },
        presetTarget: { homeId, presetId },
    });
    if (recipe.kind !== 'available') throw new Error('Recipe serialization failed');
    const automation = await db.automation.create({ data: { accountId: account.id, name: 'Hosted Run',
        enabled: true, templateVersion: 2, templateCiphertext: recipe.serialized } });
    expect(await db.machine.count()).toBe(0);
    const requests: unknown[] = [];
    const sandboxKeys = tweetnacl.sign.keyPair();
    const server = createServer(async (request, response) => {
        const chunks: Buffer[] = [];
        for await (const chunk of request) chunks.push(Buffer.from(chunk));
        requests.push({ path: request.url, method: request.method, body: JSON.parse(Buffer.concat(chunks).toString()) });
        response.writeHead(200, { 'content-type': 'application/json' });
        response.end(JSON.stringify({ nativeResource: { vmId: randomUUID() },
            installationPublicKey: encodeBase64(sandboxKeys.publicKey, 'base64url') }));
    });
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Expected TCP address');
    const provisionSandbox = createHostedPresetSandboxProvisioner({ env: {
        HAPPIER_HOSTED_PRESET_PROVISIONER_URL: `http://127.0.0.1:${address.port}`,
    } });
    const worker = startHostedPresetWorker({ redisEnabled: false, provisionSandbox });
    try {
        await worker.settled();
        const now = new Date();
        const admitted = await inTx(tx => admitAutomationRunTx({ tx, accountId: account.id,
            automationId: automation.id, cause: { kind: 'manual', invokedAt: now.getTime() },
            manualIdempotencyKey: randomUUID(), triggerEvidenceEnvelope: null, now,
            recipeFeaturePolicy: { workflowsEnabled: true } }));
        expect(admitted.kind).toBe('admitted');
        if (admitted.kind !== 'admitted') throw new Error('Run admission failed');
        await vi.waitFor(async () => {
            const run = await db.automationRun.findUniqueOrThrow({ where: { id: admitted.run.id },
                include: { assignments: true } });
            expect(run.managedCreationId).toBeTruthy();
            expect(run.assignments).toHaveLength(1);
            expect(await db.machine.count()).toBe(1);
        });
        worker.wake();
        worker.wake();
        await worker.settled();
        expect(requests).toHaveLength(1);
        expect(requests[0]).toMatchObject({ method: 'POST', path: '/v1/hosted-presets/provision',
            body: { homeId, presetId, requestId: admitted.run.id } });
        expect(Object.keys((requests[0] as { body: Record<string, unknown> }).body)).toEqual([
            'homeId', 'requestId', 'presetId', 'managedId',
        ]);
        const enrolled = await db.machine.findFirstOrThrow({ where: { accountId: account.id } });
        const payload = { version: 1 as const, machineId: enrolled.id,
            installationId: enrolled.installationId!, accountId: account.id,
            nativeCredentialBindingRead: { requestBodyDigest: 'a'.repeat(43) } };
        const proof = signMachineInstallationProof({ payload, privateKey: sandboxKeys.secretKey });
        expect(verifyMachineInstallationProof({ payload, proof,
            publicKey: enrolled.installationPublicKey! })).toBe(true);
        const connection = Object.assign(new EventEmitter(), {
            status: 'ready', subscribe: vi.fn(async () => 1), disconnect: vi.fn(),
        });
        const redisClient = { publish: vi.fn(async () => 1), duplicate: () => connection } as unknown as
            NonNullable<NonNullable<Parameters<typeof subscribeHostedPresetWake>[1]>['redisClient']>;
        const fallbackWorker = startHostedPresetWorker({ serverRole: 'worker', redisEnabled: true,
            redisClient, fallbackPollMs: 25, provisionSandbox });
        try {
            await fallbackWorker.settled();
            const queued = await db.automationRun.create({ data: {
                accountId: account.id, automationId: automation.id, state: 'queued',
                causeKind: 'manual', causeOccurredAt: new Date(),
                scheduledAt: new Date(), dueAt: new Date(),
            } });
            await vi.waitFor(async () => {
                const run = await db.automationRun.findUniqueOrThrow({ where: { id: queued.id },
                    include: { assignments: true } });
                expect(run.assignments).toHaveLength(1);
                expect(await db.machine.count()).toBe(2);
            });
            expect(requests).toHaveLength(2);
        } finally { await fallbackWorker.stop(); }
        const unavailableRun = await db.automationRun.create({ data: {
            accountId: account.id, automationId: automation.id, state: 'queued',
            causeKind: 'manual', causeOccurredAt: new Date(),
            scheduledAt: new Date(), dueAt: new Date(),
        } });
        const onError = vi.fn();
        const unavailableWorker = startHostedPresetWorker({ redisEnabled: false,
            provisionSandbox: createHostedPresetSandboxProvisioner({ env: {} }), onError });
        try {
            await unavailableWorker.settled();
            expect(onError).toHaveBeenCalledWith(expect.objectContaining({ code: 'provider_unavailable' }));
            expect(await db.machine.count()).toBe(2);
            expect((await db.automationRun.findUniqueOrThrow({ where: { id: unavailableRun.id },
                include: { assignments: true } })).assignments).toHaveLength(0);
            expect(requests).toHaveLength(2);
        } finally { await unavailableWorker.stop(); }
    } finally {
        await worker.stop();
        await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    }
});

it('fails closed without a configured provisioner', async () => {
    const provision = createHostedPresetSandboxProvisioner({ env: {} });
    await expect(provision({ job: { kind: 'hosted_runtime_controller_job', homeId,
        requesterAccountId: randomUUID(), requestId: randomUUID(), presetId: randomUUID() },
        managed: { id: randomUUID() } as Parameters<typeof provision>[0]['managed'],
        signal: new AbortController().signal })).rejects.toMatchObject({ code: 'provider_unavailable' } satisfies Partial<ManagedMachineError>);
});

it.each([undefined, '', 'not a key!', encodeBase64(new Uint8Array(31), 'base64')])(
    'fails closed for missing or invalid sandbox installation key %s', async installationPublicKey => {
        const provision = createHostedPresetSandboxProvisioner({ env: {
            HAPPIER_HOSTED_PRESET_PROVISIONER_URL: 'https://sandbox.example',
        }, fetch: async () => new Response(JSON.stringify({ nativeResource: { vmId: 'sandbox' },
            installationPublicKey }), { status: 200 }) });
        await expect(provision({ job: { kind: 'hosted_runtime_controller_job', homeId,
            requesterAccountId: randomUUID(), requestId: randomUUID(), presetId: randomUUID() },
            managed: { id: randomUUID() } as Parameters<typeof provision>[0]['managed'],
            signal: new AbortController().signal })).rejects.toMatchObject({ code: 'provider_unavailable' });
    },
);

it('delivers remote Redis wakes once and ignores this process publisher', async () => {
    const connection = Object.assign(new EventEmitter(), {
        status: 'ready', subscribe: vi.fn(async () => 1), disconnect: vi.fn(),
    });
    const publish = vi.fn(async (_channel: string, _message: string) => 1);
    const redisClient = { publish, duplicate: () => connection } as unknown as
        NonNullable<NonNullable<Parameters<typeof subscribeHostedPresetWake>[1]>['redisClient']>;
    const wake = vi.fn();
    const unsubscribe = subscribeHostedPresetWake(wake, { redisEnabled: true, redisClient });
    try {
        await vi.waitFor(() => expect(wake).toHaveBeenCalledTimes(1));
        wake.mockClear();
        emitHostedPresetWake();
        expect(wake).toHaveBeenCalledTimes(1);
        const origin = publish.mock.calls[0]?.[1];
        if (!origin) throw new Error('Expected published origin');
        connection.emit('message', 'happier:hosted-preset:wake', origin);
        expect(wake).toHaveBeenCalledTimes(1);
        connection.emit('message', 'happier:hosted-preset:wake', randomUUID());
        expect(wake).toHaveBeenCalledTimes(2);
    } finally { unsubscribe(); }
    expect(connection.disconnect).toHaveBeenCalledTimes(1);
});
