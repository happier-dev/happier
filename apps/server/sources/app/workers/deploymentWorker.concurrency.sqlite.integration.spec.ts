import { fork } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { fileURLToPath } from 'node:url';
import { randomBytes, randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { createDeploymentReadControllerV1 } from '@happier-dev/deployments';
import { ChangesResponseSchema } from '@happier-dev/protocol/changes';
import { DeploymentReceiptGetResultV1Schema, readDeploymentAccountChangeV1 } from '@happier-dev/protocol/deployments/deploymentActionsV1';
import { projectDeploymentReceiptCancellableV1 } from '@happier-dev/deployments/contracts/v1';
import { DeploymentEnvironmentCreateResultV1Schema, hasDeploymentReceiptContentV1 } from '@happier-dev/protocol';
import { DEPLOYMENT_BROKER_PRIVATE_EFFECT_HTTP_PATH_V1, DEPLOYMENT_BROKER_PRIVATE_OBSERVE_HTTP_PATH_V1 } from '@happier-dev/protocol/deployments/deploymentBrokerEffectV1';

import { changesRoutes } from '@/app/api/routes/changes/changesRoutes';
import { accountRoutes } from '@/app/api/routes/account/accountRoutes';
import { registerDeploymentRoutes } from '@/app/api/routes/deployments/deploymentRoutes';
import { withAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { readDeploymentReceiptInTx } from '@/app/deployments/deploymentReadService';
import { readHostedProviderPendingPage, readHostedRecoveryCandidates, readNextHostedProviderObservationAt,
    readNextHostedRecoveryStartAfter, requestCancelDeploymentInTx } from '@/app/deployments/deploymentService';
import { readHostedDeploymentReceipt } from '@/app/deployments/deploymentHostedOperation';
import { recordAdmittedBrokerHostedPush } from '@/app/deployments/deploymentService';
import { readPlainDeploymentReceiptContentInTx } from '@/app/deployments/deploymentStoredContent';
import { createBrokerTestAccount } from '@/app/deployments/privateBroker/privateBroker.testFixture';
import { createProjectSourceInTx } from '@/app/projects/sources/projectSourceService';
import { startSplitRoleWakes } from '@/app/automations/automationScheduleWake';
import { startDeploymentWorker } from '@/app/workers/deploymentWorker';
import { publishHomeWorkerWake } from '@/app/workers/homeWorkerWake';
import { db } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import { observeSqliteRequests, pauseSqliteRequest } from '@/testkit/observeSqliteRequests';
import { createAccountTokenForTests, createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';

const duplicateWakeConnection = vi.hoisted(() => vi.fn());

vi.mock('@/storage/redis/redis', async (importOriginal) => ({
    ...await importOriginal<typeof import('@/storage/redis/redis')>(),
    getRedisClient: () => ({ duplicate: duplicateWakeConnection }),
}));

async function deployFromOtherApi(request: Readonly<{ url: string; bearer: string; payload: Record<string, unknown> }>) {
    const child = fork(fileURLToPath(new URL('./deploymentWorkerWakeApi.child.ts', import.meta.url)), [], {
        execArgv: [
            '--conditions=happier-source',
            '--import', new URL('../../../../../packages/cli-common/registerSourceRuntime.mjs', import.meta.url).href,
            '--import', 'tsx',
        ],
        stdio: ['ignore', 'ignore', 'pipe', 'ipc'],
    });
    const publishedChannels: string[] = [];
    type HttpResponse = { statusCode: number; body: string };
    let receivedResponse: HttpResponse | undefined;
    let stderr = '';
    child.stderr?.setEncoding('utf8').on('data', (chunk: string) => { stderr += chunk; });
    child.on('message', (message: { publishedChannel: string } | HttpResponse) => {
        if ('publishedChannel' in message) publishedChannels.push(message.publishedChannel);
        else receivedResponse = message;
    });
    const response = await new Promise<HttpResponse | undefined>((resolve, reject) => {
        child.once('error', reject);
        child.once('close', (code) => {
            if (code === 0) resolve(receivedResponse);
            else reject(new Error(`Deployment API fixture exited with code ${code}: ${stderr}`));
        });
        child.send(request, error => { if (error) reject(error); });
    });
    if (!response) throw new Error('Deployment API did not return an HTTP response');
    expect(response.statusCode, response.body).toBe(200);
    expect(publishedChannels).toEqual(['happier:home-deployments:changed']);
    return (JSON.parse(response.body) as { deploymentId: string }).deploymentId;
}

const activeCheckCounter = vi.hoisted(() => ({ count: 0 }));

vi.mock('@/app/deployments/deploymentService', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@/app/deployments/deploymentService')>();
    return {
        ...actual,
        isHostedDeploymentExecutionActiveInTx: async (...args: Parameters<typeof actual.isHostedDeploymentExecutionActiveInTx>) => {
            activeCheckCounter.count += 1;
            return await actual.isHostedDeploymentExecutionActiveInTx(...args);
        },
    };
});

const serverId = `srv_${'b'.repeat(32)}`;
const sha = 'b'.repeat(40);
const pluginId = 'happier.deploy.vercel';
const gitRepository = { kind: 'github', deployment: 'https://github.com', repository: 'example/backend' } as const;
const hostedCredential = { resourceId: 'broker:vercel', resourceRevision: 1 } as const;
const providerEnvironment = { kind: 'native', selection: { kind: 'production' } } as const;
const privateOrigin = 'https://private-broker.invalid';

function deferred<T = void>() {
    let resolve!: (value: T | PromiseLike<T>) => void;
    let reject!: (reason?: unknown) => void;
    const promise = new Promise<T>((res, rej) => {
        resolve = res;
        reject = rej;
    });
    return { promise, resolve, reject };
}

function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
    return Promise.race([
        promise,
        new Promise<T>((_, reject) => setTimeout(() => reject(new Error(`Timed out after ${ms}ms waiting for ${label}`)), ms)),
    ]);
}

describe('deploymentWorker concurrent Environments and keyed wake coalescing', () => {
    let harness: LightSqliteHarness;
    let startupStatements: string[] | undefined;

    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: 'happier-deployment-worker-concurrency-',
            initEncrypt: true,
            initAuth: true,
            onSqliteStatementAttempt: sql => startupStatements?.push(sql),
            env: { HAPPIER_SERVER_IDENTITY_ID: serverId, AUTH_REQUIRED_LOGIN_PROVIDERS: '' },
        });
    });

    afterEach(async () => {
        // The worker scans the whole fixture database, including receipts from earlier cases.
        await db.deployment.updateMany({
            where: { state: { in: ['queued', 'running'] } },
            data: { state: 'cancelled', settledAt: new Date() },
        });
        vi.restoreAllMocks();
        vi.unstubAllEnvs();
        vi.unstubAllGlobals();
        vi.useRealTimers();
    });

    afterAll(async () => {
        await harness.close();
    });

    async function withHostedEnvironments(
        verify: (ctx: Readonly<{
            accountId: string;
            bearer: string;
            get: (url: string) => Promise<{ statusCode: number; body: string; json: <T = unknown>() => T }>;
            createHostedEnv: (name: string) => Promise<Readonly<{
                environmentId: string;
                targetLinkId: string;
                path: string;
                buildIntent: (operationId?: string, expectedTargetLinkRevision?: number) => Promise<Record<string, unknown>>;
                deployRaw: (operationId?: string, expectedTargetLinkRevision?: number) => Promise<{ statusCode: number; body: string; json: <T = unknown>() => T }>;
                deploy: (operationId?: string, expectedTargetLinkRevision?: number) => Promise<string>;
                push: (operationId: string, commitSha: string) => Promise<Awaited<ReturnType<typeof recordAdmittedBrokerHostedPush>>>;
            }>>;
        }>) => Promise<void>,
    ) {
        const account = await db.account.create({ data: { encryptionMode: 'plain' } });
        const source = await inTx(tx => createProjectSourceInTx(tx, account.id, {
            serverId,
            requestKey: randomUUID(),
            name: 'Hosted concurrency fixture',
            audience: [],
            repository: {
                provider: { id: 'github', kind: 'github', displayName: 'GitHub', baseUrl: 'https://github.com' },
                repository: { nameWithOwner: 'example/backend', defaultBranch: 'main' },
                protocol: 'https',
            },
        }));
        if (!source.ok) throw new Error(source.error);
        const createdSource = source.source;
        const bearer = await createAccountTokenForTests(account.id, { kind: 'account', authority: 'present_user' });
        const { signEffect } = await createBrokerTestAccount({ homeId: serverId, accountId: account.id });

        vi.stubEnv('HAPPIER_PRIVATE_DEPLOYMENT_BROKER_ORIGIN', privateOrigin);
        vi.stubEnv('HAPPIER_DEPLOYMENT_CREDENTIAL_CUSTODY', 'broker');
        vi.stubEnv('HAPPIER_PRIVATE_DEPLOYMENT_BROKER_SUBMIT_TOKEN', randomBytes(32).toString('base64url'));

        await withAuthenticatedTestApp(async app => {
            changesRoutes(app);
            await registerDeploymentRoutes(app);
        }, async app => {
            const get = (url: string) => app.inject({ method: 'GET', url, headers: { authorization: `Bearer ${bearer}` } });
            const post = (url: string, payload: object) => app.inject({
                method: 'POST',
                url,
                headers: { authorization: `Bearer ${bearer}` },
                payload,
            });

            async function createHostedEnv(name: string) {
                const envRes = await post('/v1/deployments/environments', {
                    serverId,
                    projectSourceId: createdSource.id,
                    requestKey: randomUUID(),
                    controllerMachineId: null,
                    name,
                    purpose: 'standard',
                    protection: 'nonProduction',
                    deployerMode: 'managers',
                    definition: { from: 'repository', ref: 'main' },
                });
                expect(envRes.statusCode, envRes.body).toBe(200);
                const env = DeploymentEnvironmentCreateResultV1Schema.parse(envRes.json());
                if (!env.ok) throw new Error(env.error);
                const path = `/v1/deployments/environments/${env.environmentId}`;
                const claim = {
                    credentialPrincipal: {
                        kind: 'account' as const,
                        accountId: account.id,
                        purpose: { consumer: { pluginId, localId: 'targets-inspect-v1' }, purpose: 'deploy.manage' as const },
                        target: { kind: 'hosted' as const, hostedCredential },
                    },
                    providerIdentity: { providerAccountId: 'team_exact', providerResourceId: `prj_${name}`, providerEnvironment: 'production' as const },
                    providerEnvironment,
                    repositoryAccess: { status: 'ready' as const, repository: gitRepository },
                    preparedNative: { projectName: name, gitSource: { type: 'github' as const, repoId: '123' } },
                    sourceMethod: 'gitIntegration' as const,
                };
                const linked = await post(`${path}/targets`, {
                    serverId,
                    environmentId: env.environmentId,
                    expectedRevision: env.revision,
                    requestKey: randomUUID(),
                    role: 'runtime',
                    targetId: 'runtime',
                    targetKind: 'vercel',
                    machines: [],
                    source: { kind: 'plugin', contribution: { pluginId, localId: 'runtime' } },
                    hostedProvider: { t: 'plain', v: claim },
                });
                expect(linked.statusCode, linked.body).toBe(200);
                const { targetLinkId, targetLinkRevision } = linked.json<{ targetLinkId: string; targetLinkRevision: number }>();

                const buildIntent = async (operationId: string = randomUUID(), expectedTargetLinkRevision = targetLinkRevision) => ({
                    serverId,
                    environmentId: env.environmentId,
                    targetLinkId,
                    hostedCredential,
                    commitSha: sha,
                    brokerEffect: await signEffect({
                        ...hostedCredential,
                        brokerId: 'private-broker',
                        homeId: serverId,
                        accountId: account.id,
                        tenantId: 'tenant',
                        projectId: 'project',
                        projectSourceId: createdSource.id,
                        sourceRevision: createdSource.revision,
                        repository: { ...gitRepository, kind: 'github' },
                        providerAccountId: 'team_exact',
                        providerProjectId: `prj_${name}`,
                        providerEnvironment,
                        environmentId: env.environmentId,
                        targetLinkId,
                        expectedTargetLinkRevision,
                        operation: 'vercel.deploy',
                        operationId,
                        commitSha: sha,
                        issuedAt: Date.now(),
                        expiresAt: Date.now() + 60_000,
                    }),
                });

                const deployRaw = async (operationId?: string, expectedTargetLinkRevision?: number) =>
                    await post(`${path}/deploy`, await buildIntent(operationId, expectedTargetLinkRevision));

                const deploy = async (operationId?: string, expectedTargetLinkRevision?: number) => {
                    const submitted = await deployRaw(operationId, expectedTargetLinkRevision);
                    expect(submitted.statusCode, submitted.body).toBe(200);
                    return submitted.json<{ deploymentId: string }>().deploymentId;
                };
                const push = async (operationId: string, commitSha: string) => recordAdmittedBrokerHostedPush({
                    operationId,
                    accountId: account.id,
                    environmentId: env.environmentId,
                    targetLinkId,
                    claim,
                    source: { id: createdSource.id },
                    branch: 'main',
                    commitSha,
                    credential: hostedCredential,
                }, serverId);

                return { environmentId: env.environmentId, targetLinkId, path, buildIntent, deployRaw, deploy, push };
            }

            await verify({ accountId: account.id, bearer, get, createHostedEnv });
        }, { authentication: 'real' });
    }

    function refuseFirstWakeSubscription() {
        const subscribe = vi.fn<(channel: string) => Promise<number>>()
            .mockRejectedValueOnce(new Error('Redis temporarily refused SUBSCRIBE'))
            .mockResolvedValue(1);
        const connection = Object.assign(new EventEmitter(), {
            status: 'ready',
            subscribe,
            options: { retryStrategy: () => 50 },
            disconnect: vi.fn(),
        });
        duplicateWakeConnection.mockReturnValueOnce(connection);
        return connection;
    }

    it('starts exactly one deployment committed by another API during ready-link SUBSCRIBE refusal', async () => {
        await withHostedEnvironments(async ({ bearer, createHostedEnv }) => {
            const env = await createHostedEnv('missed-wake');
            const url = `${env.path}/deploy`;
            const payload = await env.buildIntent();
            vi.stubEnv('REDIS_URL', 'redis://localhost:6379');
            const connection = refuseFirstWakeSubscription();
            const broker = vi.fn<typeof fetch>(async input => {
                expect(String(input)).toBe(`${privateOrigin}${DEPLOYMENT_BROKER_PRIVATE_EFFECT_HTTP_PATH_V1}`);
                return Response.json({
                    ok: true,
                    environmentId: env.environmentId,
                    result: { v: 1, state: 'succeeded', providerDeploymentId: 'dpl_missed_wake', observedAtMs: Date.now() },
                });
            });
            vi.stubGlobal('fetch', broker);
            vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
            const worker = startDeploymentWorker({ redisEnabled: true });
            try {
                await worker.settled();
                expect(connection.subscribe).toHaveBeenCalledTimes(1);

                const id = await deployFromOtherApi({ url, bearer, payload });
                expect(await db.deployment.findUnique({ where: { id }, select: { state: true } })).toEqual({ state: 'queued' });
                expect(broker).not.toHaveBeenCalled();

                await vi.advanceTimersByTimeAsync(50);
                await worker.settled();
                expect(broker).toHaveBeenCalledTimes(1);
                expect(await db.deployment.findUnique({ where: { id }, select: { state: true } })).toEqual({ state: 'succeeded' });
            } finally {
                await worker.stop();
                vi.useRealTimers();
            }
        });
        // The other API loads its whole source in a process of its own, which takes a minute on a busy computer.
    }, 600_000);

    it.each([0, 1000])('uses one SQL statement for initial queue discovery with %i waiting starts', async waiting => {
        await withHostedEnvironments(async ({ createHostedEnv }) => {
            if (waiting > 0) {
                const environment = await createHostedEnv('startup-backlog');
                const id = await environment.deploy();
                const row = await db.deployment.findUniqueOrThrow({ where: { id } });
                if (!row.acceptedHostedOperation) throw new Error('Expected a hosted receipt');
                const { environmentId, targetLinkId, operation, acceptedHostedOperation,
                    contentHeaderVersion, contentBodyVersion } = row;
                await db.deployment.createMany({ data: Array.from({ length: waiting - 1 }, () => ({
                    environmentId, targetLinkId, operation, acceptedHostedOperation, contentHeaderVersion,
                    contentBodyVersion, state: 'queued', requestKey: randomUUID(), actionOperationId: randomUUID(),
                })) });
            }

            const discovery = pauseSqliteRequest(request => request.model === 'Deployment'
                && request.action === 'findMany'
                && (request.args as { where?: { state?: string } }).where?.state === 'queued', 'after');
            startupStatements = [];
            const worker = startDeploymentWorker({ concurrency: 1 });
            try {
                await withTimeout(discovery.reached, 10_000, 'initial queue discovery');
                expect(startupStatements).toHaveLength(1);
                expect(startupStatements[0]).toMatch(/SELECT[\s\S]*Deployment/i);
            } finally {
                const stopped = worker.stop();
                discovery.restore();
                await stopped;
                startupStatements = undefined;
            }
        });
    });

    it('starts a waiting deployment once when two startup scans compete', async () => {
        await withHostedEnvironments(async ({ createHostedEnv }) => {
            const environment = await createHostedEnv('startup-race');
            const id = await environment.deploy();
            const broker = vi.fn<typeof fetch>(async () => Response.json({
                ok: true, environmentId: environment.environmentId,
                result: { v: 1, state: 'succeeded', providerDeploymentId: 'dpl_startup_race', observedAtMs: Date.now() },
            }));
            vi.stubGlobal('fetch', broker);
            const arrived = deferred();
            const release = deferred();
            let arrivals = 0;
            const stopObserving = observeSqliteRequests({ after: async (request, result) => {
                if (request.model !== 'Deployment' || request.action !== 'findMany' || !Array.isArray(result)
                    || !result.some(candidate => candidate.id === id)) return;
                arrivals += 1;
                if (arrivals === 2) arrived.resolve();
                await release.promise;
            } });
            const workers = [startDeploymentWorker(), startDeploymentWorker()];
            try {
                await withTimeout(arrived.promise, 10_000, 'both workers discover the waiting deployment');
                release.resolve();
                await Promise.all(workers.map(worker => worker.settled()));
                expect(broker).toHaveBeenCalledTimes(1);
                await expect(db.deployment.findUniqueOrThrow({ where: { id } })).resolves.toMatchObject({ state: 'succeeded' });
            } finally {
                release.resolve();
                stopObserving();
                await Promise.all(workers.map(worker => worker.stop()));
            }
        });
    });

    it('cancels the last deployment listener’s retry without cancelling due-work recovery', async () => {
        const deploymentConnection = refuseFirstWakeSubscription();
        const dueWorkConnection = refuseFirstWakeSubscription();
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
        const worker = startDeploymentWorker({ redisEnabled: true });
        const scanVoice = vi.fn();
        const dueWork = startSplitRoleWakes('test-home', scanVoice);
        try {
            await worker.settled();
            expect(deploymentConnection.subscribe).toHaveBeenCalledTimes(1);
            expect(dueWorkConnection.subscribe).toHaveBeenCalledTimes(1);
            expect(scanVoice).not.toHaveBeenCalled();

            await worker.stop();
            await vi.advanceTimersByTimeAsync(50);
            expect(deploymentConnection.disconnect).toHaveBeenCalledTimes(1);
            expect(deploymentConnection.subscribe).toHaveBeenCalledTimes(1);
            expect(scanVoice).toHaveBeenCalledTimes(1);
        } finally {
            await worker.stop();
            await dueWork.stop();
            vi.useRealTimers();
        }
    });

    it('claims and completes an independent Environment while another Environment is blocked in a slow broker call, bounded by concurrency', async () => {
        await withHostedEnvironments(async ({ createHostedEnv }) => {
            const envA = await createHostedEnv('env-a');
            const envB = await createHostedEnv('env-b');
            const envC = await createHostedEnv('env-c');

            const envABrokerStarted = deferred();
            const releaseEnvA = deferred();
            const envBBrokerStarted = deferred();
            const releaseEnvB = deferred();
            let inFlightBrokerCalls = 0;
            let maxConcurrentBrokerCalls = 0;
            const startedOrder: string[] = [];

            const brokerTransport = vi.fn<typeof fetch>(async (url, init) => {
                expect(String(url)).toBe(`${privateOrigin}${DEPLOYMENT_BROKER_PRIVATE_EFFECT_HTTP_PATH_V1}`);
                const parsed = JSON.parse(String(init?.body ?? '{}')) as { request: { environmentId: string; operationId: string } };
                const { environmentId } = parsed.request;
                startedOrder.push(environmentId);
                inFlightBrokerCalls += 1;
                maxConcurrentBrokerCalls = Math.max(maxConcurrentBrokerCalls, inFlightBrokerCalls);
                try {
                    if (environmentId === envA.environmentId) {
                        envABrokerStarted.resolve();
                        await releaseEnvA.promise;
                    } else if (environmentId === envB.environmentId) {
                        envBBrokerStarted.resolve();
                        await releaseEnvB.promise;
                    }
                    return Response.json({
                        ok: true,
                        environmentId,
                        result: { v: 1, state: 'succeeded', providerDeploymentId: `dpl_${environmentId}`, observedAtMs: Date.now() },
                    });
                } finally {
                    inFlightBrokerCalls -= 1;
                }
            });
            vi.stubGlobal('fetch', brokerTransport);

            const worker = startDeploymentWorker({ concurrency: 2 });
            try {
                const depA = await envA.deploy();
                await envABrokerStarted.promise;

                // Env B must claim and enter its broker call while Env A is still blocked.
                const depB = await envB.deploy();
                await withTimeout(envBBrokerStarted.promise, 3_000, 'Env B broker call while Env A is blocked');

                // Env C must wait while concurrency=2 slots (Env A + Env B) are occupied.
                const depC = await envC.deploy();
                await new Promise(resolve => setTimeout(resolve, 25));
                expect(maxConcurrentBrokerCalls).toBe(2);
                await expect(db.deployment.findUniqueOrThrow({ where: { id: depC } })).resolves.toMatchObject({ state: 'queued' });

                // Releasing Env B lets Env B settle AND Env C claim + complete while Env A is STILL blocked!
                releaseEnvB.resolve();
                await vi.waitFor(async () => {
                    const [rowB, rowC] = await Promise.all([
                        db.deployment.findUniqueOrThrow({ where: { id: depB } }),
                        db.deployment.findUniqueOrThrow({ where: { id: depC } }),
                    ]);
                    expect(rowB.state).toBe('succeeded');
                    expect(rowC.state).toBe('succeeded');
                });
                await expect(db.deployment.findUniqueOrThrow({ where: { id: depA } })).resolves.toMatchObject({ state: 'running' });

                releaseEnvA.resolve();
                await worker.settled();
                await expect(db.deployment.findUniqueOrThrow({ where: { id: depA } })).resolves.toMatchObject({ state: 'succeeded' });
                expect(brokerTransport).toHaveBeenCalledTimes(3);
                expect(maxConcurrentBrokerCalls).toBe(2);
            } finally {
                releaseEnvA.resolve();
                releaseEnvB.resolve();
                await worker.stop();
            }
        });
    });

    it.each([
        { name: 'one queued push', admitThird: false },
        { name: 'two queued pushes', admitThird: true },
    ])('deploys the last admitted commit after the running push settles with $name', async ({ admitThird }) => {
        await withHostedEnvironments(async ({ accountId, get, createHostedEnv }) => {
            const envA = await createHostedEnv('env-same');
            const firstStarted = deferred();
            const releaseFirst = deferred();
            const events: string[] = [];

            const admittedId = (prefix: string) => prefix + randomUUID().slice(prefix.length);
            const dep1Id = admittedId('00000001');
            const dep2Id = admittedId('00000003');
            const dep3Id = admittedId('00000002');
            const newestId = admitThird ? dep3Id : dep2Id;
            const dep4Id = randomUUID();

            const brokerTransport = vi.fn<typeof fetch>(async (_url, init) => {
                const parsed = JSON.parse(String(init?.body ?? '{}')) as {
                    operationId?: string;
                    request?: { operationId: string };
                };
                const operationId = parsed.operationId ?? parsed.request?.operationId;
                if (!operationId) throw new Error('Missing operation id in deployment broker request');
                events.push(`start:${operationId}`);
                if (operationId === dep1Id) {
                    firstStarted.resolve();
                    await releaseFirst.promise;
                }
                events.push(`finish:${operationId}`);
                return Response.json({
                    ok: true,
                    ...(parsed.request ? { environmentId: envA.environmentId } : {}),
                    result: { v: 1, state: 'succeeded', providerDeploymentId: `dpl_${operationId}`, observedAtMs: Date.now() },
                });
            });
            vi.stubGlobal('fetch', brokerTransport);

            const unexpectedRead = async () => { throw new Error('Expected only the open receipt to be read'); };
            const controller = createDeploymentReadControllerV1({
                scope: { accountId, serverId },
                transport: {
                    listEnvironments: unexpectedRead,
                    readEnvironment: unexpectedRead,
                    listHistory: unexpectedRead,
                    async readReceipt(scope, environmentId, deploymentId) {
                        const response = await get(`/v1/deployments/environments/${environmentId}/deployments/${deploymentId}?serverId=${scope.serverId}`);
                        const result = DeploymentReceiptGetResultV1Schema.parse(response.json());
                        if (!result.ok) throw new Error(result.error);
                        return { ok: true, value: { deployment: result.deployment, content: null } };
                    },
                },
            });
            const worker = startDeploymentWorker({ concurrency: 4 });
            try {
                const first = await envA.push(dep1Id, 'a'.repeat(40));
                expect(first).toMatchObject({ ok: true });
                await firstStarted.promise;

                const second = await envA.push(dep2Id, 'b'.repeat(40));
                expect(second).toMatchObject({ ok: true });
                const openReceipt = controller.acquireReceipt(envA.environmentId, dep2Id, { mounted: true, visible: true, focused: true });
                await openReceipt.refresh();
                expect(openReceipt.getSnapshot().value?.deployment).toMatchObject({ id: dep2Id, state: 'queued' });
                if (admitThird) {
                    const third = await envA.push(dep3Id, 'c'.repeat(40));
                    expect(third).toMatchObject({ ok: true });
                    await expect(db.deployment.findUniqueOrThrow({ where: { id: dep3Id } }))
                        .resolves.toMatchObject({ state: 'queued' });
                }
                expect(brokerTransport).toHaveBeenCalledTimes(1);
                const cursor = await get('/v2/cursor');
                expect(cursor.statusCode, cursor.body).toBe(200);

                releaseFirst.resolve();
                await vi.waitFor(async () => {
                    await expect(db.deployment.findUniqueOrThrow({ where: { id: dep1Id } }))
                        .resolves.toMatchObject({ state: 'succeeded' });
                    await expect(db.deployment.findUniqueOrThrow({ where: { id: newestId } }))
                        .resolves.toMatchObject({ state: 'succeeded' });
                    if (admitThird) {
                        await expect(db.deployment.findUniqueOrThrow({ where: { id: dep2Id } }))
                            .resolves.toMatchObject({ state: 'skipped' });
                    }
                });
                expect(events).toEqual([
                    `start:${dep1Id}`, `finish:${dep1Id}`,
                    `start:${newestId}`, `finish:${newestId}`,
                ]);
                const changes = await get(`/v2/changes?after=${cursor.json<{ cursor: number }>().cursor}`);
                expect(changes.statusCode, changes.body).toBe(200);
                for (const change of ChangesResponseSchema.parse(changes.json()).changes) {
                    const hint = readDeploymentAccountChangeV1(change);
                    if (hint) controller.invalidate(hint);
                }
                await vi.waitFor(() => {
                    expect(openReceipt.getSnapshot().value?.deployment, 'open receipt after the account changes').toMatchObject({
                        id: dep2Id, state: admitThird ? 'skipped' : 'succeeded',
                    });
                });

                const currentLink = await db.deploymentTargetLink.findUniqueOrThrow({ where: { id: envA.targetLinkId } });
                expect(currentLink.activeDeploymentId).toBe(newestId);
                await envA.deploy(dep4Id, currentLink.revision);
                await worker.settled();
                expect(events).toEqual([
                    `start:${dep1Id}`, `finish:${dep1Id}`, `start:${newestId}`, `finish:${newestId}`,
                    `start:${dep4Id}`, `finish:${dep4Id}`,
                ]);
                await expect(db.deployment.findUniqueOrThrow({ where: { id: dep4Id } })).resolves.toMatchObject({ state: 'succeeded' });
            } finally {
                controller.retire();
                releaseFirst.resolve();
                await worker.stop();
            }
        });
    });

    it('drains only due observations and stale unacknowledged receipts while keeping both future deadlines', async () => {
        await withHostedEnvironments(async ({ createHostedEnv }) => {
            const now = Date.now();
            vi.stubGlobal('fetch', vi.fn<typeof fetch>(async (_url, init) => {
                const { request } = JSON.parse(String(init?.body)) as { request: { environmentId: string } };
                return Response.json({ ok: true, environmentId: request.environmentId, result: {
                    v: 1, state: 'running', providerDeploymentId: `dpl_${request.environmentId}`, observedAtMs: now,
                } });
            }));
            const deploymentIds: string[] = [];
            const worker = startDeploymentWorker();
            try {
                for (const name of ['due', 'future-first', 'future-later', 'stale', 'recover-later']) {
                    const env = await createHostedEnv(name);
                    deploymentIds.push(await env.deploy());
                }
                await worker.settled();
            } finally {
                await worker.stop();
            }
            const deadlines = [now, now + 60_000, now + 120_000];
            const staleAfterMs = 5 * 60_000;
            const cutoff = new Date(now - staleAfterMs);
            const nextRecoveryStart = new Date(cutoff.getTime() + 60_000);
            for (const [index, id] of deploymentIds.entries()) {
                const row = await db.deployment.findUniqueOrThrow({ where: { id } });
                const receipt = readHostedDeploymentReceipt(row.acceptedHostedOperation);
                expect(receipt?.pendingAtProvider).toBeDefined();
                if (!receipt?.pendingAtProvider) throw new Error('Missing acknowledgement');
                const { pendingAtProvider, ...unacknowledged } = receipt;
                const nextObservationAtMs = deadlines[index];
                await db.deployment.update({ where: { id }, data: {
                    startedAt: index === 4 ? nextRecoveryStart : new Date(cutoff.getTime() - 1),
                    acceptedHostedOperation: nextObservationAtMs === undefined ? unacknowledged : {
                        ...unacknowledged, pendingAtProvider: { ...pendingAtProvider, nextObservationAtMs },
                    },
                } });
            }
            const rows = await readHostedProviderPendingPage('', 100, now);
            expect(rows.map(row => row.id)).toEqual([deploymentIds[0]]);
            await expect(readNextHostedProviderObservationAt(now)).resolves.toBe(deadlines[1]);
            const stale = await readHostedRecoveryCandidates(cutoff, 100);
            expect(stale.map(row => row.id)).toEqual([deploymentIds[3]]);
            await expect(readNextHostedRecoveryStartAfter(cutoff)).resolves.toEqual(nextRecoveryStart);

            const observe = vi.fn<typeof fetch>(async (url, init) => {
                expect(String(url)).toBe(`${privateOrigin}${DEPLOYMENT_BROKER_PRIVATE_OBSERVE_HTTP_PATH_V1}`);
                const { effect, providerDeploymentId } = JSON.parse(String(init?.body)) as {
                    effect: { environmentId: string }; providerDeploymentId: string;
                };
                return Response.json({ ok: true, environmentId: effect.environmentId, result: {
                    v: 1, state: 'succeeded', providerDeploymentId, observedAtMs: Date.now(),
                } });
            });
            vi.stubGlobal('fetch', observe);
            const restarted = startDeploymentWorker({ staleRunningAfterMs: staleAfterMs });
            try {
                await restarted.settled();
                const states = await Promise.all(deploymentIds.map(id => db.deployment.findUniqueOrThrow({ where: { id } })));
                expect(states.map(row => row.state)).toEqual(['succeeded', 'running', 'running', 'outcome_unknown', 'running']);
                expect(observe).toHaveBeenCalledTimes(1);
            } finally {
                await restarted.stop();
            }
        });
    });

    it('makes two Vercel observations across a 15-second window after a minute pending', async () => {
        await withHostedEnvironments(async ({ createHostedEnv }) => {
            const env = await createHostedEnv('vercel-pending-cadence');
            const startedAt = Date.now();
            let now = startedAt;
            vi.spyOn(Date, 'now').mockImplementation(() => now);
            const observedAt: number[] = [];
            vi.stubGlobal('fetch', vi.fn<typeof fetch>(async url => {
                if (String(url) === `${privateOrigin}${DEPLOYMENT_BROKER_PRIVATE_OBSERVE_HTTP_PATH_V1}`) {
                    observedAt.push(now - startedAt);
                } else {
                    expect(String(url)).toBe(`${privateOrigin}${DEPLOYMENT_BROKER_PRIVATE_EFFECT_HTTP_PATH_V1}`);
                }
                return Response.json({ ok: true, environmentId: env.environmentId, result: {
                    v: 1, state: 'running', providerDeploymentId: 'dpl_vercel_pending', observedAtMs: now,
                } });
            }));

            const worker = startDeploymentWorker();
            try {
                const deploymentId = await env.deploy();
                await worker.settled();
                await expect(db.deployment.findUniqueOrThrow({ where: { id: deploymentId } })).resolves.toMatchObject({
                    state: 'running', acceptedHostedOperation: { pendingAtProvider: {
                        providerDeploymentId: 'dpl_vercel_pending', nextObservationAtMs: startedAt + 1_000,
                    } },
                });

                for (const elapsed of [75_000, 76_000, 89_999, 90_000]) {
                    now = startedAt + elapsed;
                    publishHomeWorkerWake('deployment');
                    await worker.settled();
                }
                expect(observedAt).toEqual([75_000, 90_000]);
            } finally { await worker.stop(); }
        });
    });

    it('coalesces 20 unrelated wakes during a blocked provider call without causing 20 active execution reads', async () => {
        await withHostedEnvironments(async ({ accountId, createHostedEnv }) => {
            const envA = await createHostedEnv('env-wakes');
            const otherEnv = await createHostedEnv('env-wakes-other');
            const brokerStarted = deferred();
            const releaseBroker = deferred();

            const brokerTransport = vi.fn<typeof fetch>(async (_url, init) => {
                const parsed = JSON.parse(String(init?.body ?? '{}')) as { request: { environmentId: string } };
                brokerStarted.resolve();
                await releaseBroker.promise;
                return Response.json({
                    ok: true,
                    environmentId: parsed.request.environmentId,
                    result: { v: 1, state: 'succeeded', providerDeploymentId: 'dpl_wakes', observedAtMs: Date.now() },
                });
            });
            vi.stubGlobal('fetch', brokerTransport);

            // Hold concurrency=1 occupied by envA so otherEnv's real deploy/cancel wakes arrive while envA is blocked.
            const worker = startDeploymentWorker({ concurrency: 1 });
            try {
                const depA = await envA.deploy();
                await brokerStarted.promise;
                activeCheckCounter.count = 0;

                // 20 real unrelated wakes emitted by deploymentService.ts (10 real enqueue + 10 real cancel) -> 0 active reads for depA.
                for (let i = 0; i < 10; i += 1) {
                    const otherDepId = await otherEnv.deploy();
                    const otherRow = await db.deployment.findUniqueOrThrow({ where: { id: otherDepId } });
                    const cancelled = await inTx(tx => requestCancelDeploymentInTx(tx, accountId, {
                        serverId,
                        environmentId: otherEnv.environmentId,
                        deploymentId: otherDepId,
                        expectedReceiptRevision: otherRow.revision,
                    }));
                    expect(cancelled.ok).toBe(true);
                }
                await new Promise(resolve => setTimeout(resolve, 25));
                expect(activeCheckCounter.count).toBe(0);

                // 20 generic unkeyed wakes in a burst -> coalesced to at most 1 active read (never 20).
                for (let i = 0; i < 20; i += 1) {
                    publishHomeWorkerWake('deployment');
                }
                await new Promise(resolve => setTimeout(resolve, 25));
                expect(activeCheckCounter.count).toBeGreaterThanOrEqual(1);
                expect(activeCheckCounter.count).toBeLessThanOrEqual(2);

                releaseBroker.resolve();
                await worker.settled();
                await expect(db.deployment.findUniqueOrThrow({ where: { id: depA } })).resolves.toMatchObject({ state: 'succeeded' });
            } finally {
                releaseBroker.resolve();
                await worker.stop();
            }
        });
    });

    it('aborts only the cancelled Environment on cancel and settles cleanly to outcome_unknown on shutdown without retrying mutations', async () => {
        await withHostedEnvironments(async ({ accountId, createHostedEnv }) => {
            const envA = await createHostedEnv('env-cancel-a');
            const envB = await createHostedEnv('env-cancel-b');
            const envAStarted = deferred();
            const envBStarted = deferred();
            const releaseEnvB = deferred();
            let envAAborted = false;
            let envBAborted = false;

            const brokerTransport = vi.fn<typeof fetch>(async (_url, init) => {
                const parsed = JSON.parse(String(init?.body ?? '{}')) as { request: { environmentId: string } };
                const signal = init?.signal;
                if (!signal) throw new Error('Expected AbortSignal on broker request');
                if (parsed.request.environmentId === envA.environmentId) {
                    envAStarted.resolve();
                    return new Promise<Response>((_resolve, reject) => {
                        signal.addEventListener('abort', () => {
                            envAAborted = true;
                            reject(signal.reason);
                        }, { once: true });
                    });
                }
                envBStarted.resolve();
                await new Promise<void>((resolve, reject) => {
                    signal.addEventListener('abort', () => {
                        envBAborted = true;
                        reject(signal.reason);
                    }, { once: true });
                    void releaseEnvB.promise.then(resolve);
                });
                return Response.json({
                    ok: true,
                    environmentId: parsed.request.environmentId,
                    result: { v: 1, state: 'succeeded', providerDeploymentId: 'dpl_b', observedAtMs: Date.now() },
                });
            });
            vi.stubGlobal('fetch', brokerTransport);

            const worker = startDeploymentWorker({ concurrency: 4 });
            try {
                const depA = await envA.deploy();
                const depB = await envB.deploy();
                await withTimeout(Promise.all([envAStarted.promise, envBStarted.promise]), 3_000, 'Env A and Env B concurrent broker calls');

                // Cancel ONLY depA through the real service producer; depB must keep running unaffected.
                const rowA = await db.deployment.findUniqueOrThrow({ where: { id: depA } });
                const cancelled = await inTx(tx => requestCancelDeploymentInTx(tx, accountId, {
                    serverId,
                    environmentId: envA.environmentId,
                    deploymentId: depA,
                    expectedReceiptRevision: rowA.revision,
                }));
                expect(cancelled.ok).toBe(true);

                await vi.waitFor(() => expect(envAAborted).toBe(true));
                expect(envBAborted).toBe(false);

                releaseEnvB.resolve();
                await worker.settled();

                const settledA = await db.deployment.findUniqueOrThrow({ where: { id: depA } });
                expect(settledA.state).toBe('outcome_unknown');
                expect(settledA.cancelRequestedAt).not.toBeNull();
                await expect(db.deployment.findUniqueOrThrow({ where: { id: depB } })).resolves.toMatchObject({ state: 'succeeded' });
                expect(brokerTransport).toHaveBeenCalledTimes(2);
            } finally {
                releaseEnvB.resolve();
                await worker.stop();
            }

            // Now test shutdown (worker.stop()) with an in-flight broker call -> typed outcome_unknown, zero retry.
            const envC = await createHostedEnv('env-shutdown-c');
            const envCStarted = deferred();
            let envCAborted = false;
            brokerTransport.mockImplementationOnce(async (_url, init) => {
                const signal = init?.signal;
                if (!signal) throw new Error('Expected AbortSignal on broker request');
                envCStarted.resolve();
                return new Promise<Response>((_resolve, reject) => {
                    signal.addEventListener('abort', () => {
                        envCAborted = true;
                        reject(signal.reason);
                    }, { once: true });
                });
            });

            const worker2 = startDeploymentWorker({ concurrency: 4 });
            const depC = await envC.deploy();
            await envCStarted.promise;
            await worker2.stop();

            expect(envCAborted).toBe(true);
            await expect(db.deployment.findUniqueOrThrow({ where: { id: depC } })).resolves.toMatchObject({
                state: 'outcome_unknown',
                acceptedHostedOperation: { outcome: { error: 'broker_operation_outcome_uncertain' } },
            });
            expect(brokerTransport).toHaveBeenCalledTimes(3);
        });
    });

    it('runs pending observation I/O under the bounded execution owner without blocking an independent Environment deploy', async () => {
        await withHostedEnvironments(async ({ createHostedEnv }) => {
            const envA = await createHostedEnv('env-obs-a');
            const envB = await createHostedEnv('env-obs-b');

            const observeAStarted = deferred();
            const releaseObserveA = deferred();

            const brokerTransport = vi.fn<typeof fetch>(async (url, init) => {
                const parsed = JSON.parse(String(init?.body ?? '{}')) as {
                    request?: { environmentId: string };
                    effect?: { environmentId: string };
                };
                if (String(url) === `${privateOrigin}${DEPLOYMENT_BROKER_PRIVATE_EFFECT_HTTP_PATH_V1}`) {
                    const environmentId = parsed.request!.environmentId;
                    if (environmentId === envA.environmentId) {
                        return Response.json({
                            ok: true, environmentId,
                            result: { v: 1, state: 'queued', providerDeploymentId: 'dpl_obs_a', observedAtMs: Date.now() },
                        });
                    }
                    return Response.json({
                        ok: true, environmentId,
                        result: { v: 1, state: 'succeeded', providerDeploymentId: 'dpl_obs_b', observedAtMs: Date.now() },
                    });
                }
                expect(String(url)).toBe(`${privateOrigin}${DEPLOYMENT_BROKER_PRIVATE_OBSERVE_HTTP_PATH_V1}`);
                const environmentId = parsed.effect!.environmentId;
                expect(environmentId).toBe(envA.environmentId);
                observeAStarted.resolve();
                await releaseObserveA.promise;
                return Response.json({
                    ok: true, environmentId,
                    result: { v: 1, state: 'succeeded', providerDeploymentId: 'dpl_obs_a', observedAtMs: Date.now() },
                });
            });
            vi.stubGlobal('fetch', brokerTransport);

            const worker = startDeploymentWorker({ concurrency: 2 });
            try {
                const depA = await envA.deploy();
                await withTimeout(observeAStarted.promise, 4_000, 'Env A observation start');

                // While Env A's observation HTTP call is held open, Env B's independent deploy must claim and settle immediately.
                const depB = await envB.deploy();
                await withTimeout(vi.waitFor(async () => {
                    await expect(db.deployment.findUniqueOrThrow({ where: { id: depB } }))
                        .resolves.toMatchObject({ state: 'succeeded' });
                }, { timeout: 2_500 }), 3_000, 'Env B settle while Env A observation is held');

                // Env A is still in-flight until released.
                await expect(db.deployment.findUniqueOrThrow({ where: { id: depA } }))
                    .resolves.toMatchObject({ state: 'running' });

                releaseObserveA.resolve();
                await worker.settled();
                await expect(db.deployment.findUniqueOrThrow({ where: { id: depA } }))
                    .resolves.toMatchObject({ state: 'succeeded' });
            } finally {
                releaseObserveA.resolve();
                await worker.stop();
            }
        });
    });

    it.each([
        { name: 'leaves an armed deadline alone', enqueue: false, concurrency: 2 },
        { name: 'drains queued work as capacity returns', enqueue: true, concurrency: 1 },
    ])('after a still-pending observation $name', async ({ enqueue, concurrency }) => {
        await withHostedEnvironments(async ({ createHostedEnv }) => {
            const env = await createHostedEnv('pending-observation-idle-drain');
            const following = enqueue ? await createHostedEnv('pending-observation-following-deploy') : undefined;
            let now = Date.now();
            vi.spyOn(Date, 'now').mockImplementation(() => now);
            const observeStarted = deferred();
            const releaseObserve = deferred();
            vi.stubGlobal('fetch', vi.fn<typeof fetch>(async (url, init) => {
                let environmentId = env.environmentId;
                if (String(url) === `${privateOrigin}${DEPLOYMENT_BROKER_PRIVATE_OBSERVE_HTTP_PATH_V1}`) {
                    observeStarted.resolve();
                    await releaseObserve.promise;
                } else {
                    const { request } = JSON.parse(String(init?.body)) as { request: { environmentId: string } };
                    environmentId = request.environmentId;
                }
                return Response.json({ ok: true, environmentId, result: {
                    v: 1, state: environmentId === env.environmentId ? 'running' : 'succeeded',
                    providerDeploymentId: `dpl_${environmentId}`, observedAtMs: now,
                } });
            }));

            const worker = startDeploymentWorker({ concurrency });
            try {
                const deploymentId = await env.deploy();
                await worker.settled();
                const queued = await db.deployment.findUniqueOrThrow({ where: { id: deploymentId } });
                const pending = readHostedDeploymentReceipt(queued.acceptedHostedOperation)?.pendingAtProvider;
                if (!pending) throw new Error('Pending deployments must retain the next observation');
                now = pending.nextObservationAtMs;
                publishHomeWorkerWake('deployment');
                await withTimeout(observeStarted.promise, 4_000, 'pending provider observation start');
                const nextDeploymentId = await following?.deploy();
                if (nextDeploymentId) {
                    await expect(db.deployment.findUniqueOrThrow({ where: { id: nextDeploymentId } })).resolves.toMatchObject({ state: 'queued' });
                }

                let queueReads = 0;
                const stop = observeSqliteRequests({ before: request => {
                    if (request.model === 'Deployment'
                        && (request.action === 'findFirst' || request.action === 'findMany')
                        && (request.args as { where?: { state?: string } }).where?.state === 'queued') queueReads++;
                } });
                try {
                    releaseObserve.resolve();
                    await worker.settled();
                } finally { stop(); }
                if (nextDeploymentId) {
                    await expect(db.deployment.findUniqueOrThrow({ where: { id: nextDeploymentId } })).resolves.toMatchObject({ state: 'succeeded' });
                } else {
                    expect(queueReads).toBe(0);
                }
                await expect(db.deployment.findUniqueOrThrow({ where: { id: deploymentId } })).resolves.toMatchObject({ state: 'running' });
            } finally {
                releaseObserve.resolve();
                await worker.stop();
            }
        });
    });

    async function withBrokerlessHostedEnvironments(
        verify: (ctx: Readonly<{
            accountId: string;
            createBrokerlessEnv: (name: string) => Promise<Readonly<{
                environmentId: string;
                deploy: () => Promise<string>;
            }>>;
            revokeCredential: () => Promise<void>;
        }>) => Promise<void>,
    ) {
        const account = await db.account.create({ data: { encryptionMode: 'plain' } });
        const source = await inTx(tx => createProjectSourceInTx(tx, account.id, {
            serverId,
            requestKey: randomUUID(),
            name: 'Brokerless settlement fixture',
            audience: [],
            repository: {
                provider: { id: 'github', kind: 'github', displayName: 'GitHub', baseUrl: 'https://github.com' },
                repository: { nameWithOwner: 'example/backend', defaultBranch: 'main' },
                protocol: 'https',
            },
        }));
        if (!source.ok) throw new Error(source.error);
        const createdSource = source.source;
        const bearer = await createAccountTokenForTests(account.id, { kind: 'account', authority: 'present_user' });

        vi.stubEnv('HAPPIER_PRIVATE_DEPLOYMENT_BROKER_ORIGIN', undefined);
        vi.stubEnv('HAPPIER_DEPLOYMENT_CREDENTIAL_CUSTODY', undefined);
        vi.stubEnv('HAPPIER_PRIVATE_DEPLOYMENT_BROKER_SUBMIT_TOKEN', undefined);

        await withAuthenticatedTestApp(app => {
            accountRoutes(app);
            registerDeploymentRoutes(app);
        }, async app => {
            const post = (url: string, payload: object) => app.inject({
                method: 'POST',
                url,
                headers: { authorization: `Bearer ${bearer}` },
                payload,
            });
            const saved = await post('/v1/account/saved-secrets/resources', {
                resourceId: randomUUID(),
                displayName: 'Vercel Home token',
                kind: 'token',
                encryptionMode: 'plain',
                storedContent: {
                    t: 'plain',
                    v: {
                        v: 1,
                        name: 'Vercel Home token',
                        kind: 'token',
                        value: 'vercel-home-fixture-token',
                        hostedWorkerConsents: [{ service: 'always_on', purpose: 'api_deploy' }],
                    },
                },
            });
            expect(saved.statusCode, saved.body).toBe(200);
            const { resourceId, revision: resourceRevision } = saved.json<{ resourceId: string; revision: number }>();
            const homeCredential = { resourceId, resourceRevision };

            async function createBrokerlessEnv(name: string) {
                const envRes = await post('/v1/deployments/environments', {
                    serverId,
                    projectSourceId: createdSource.id,
                    requestKey: randomUUID(),
                    controllerMachineId: null,
                    name,
                    purpose: 'standard',
                    protection: 'nonProduction',
                    deployerMode: 'managers',
                    definition: { from: 'repository', ref: 'main' },
                });
                expect(envRes.statusCode, envRes.body).toBe(200);
                const env = DeploymentEnvironmentCreateResultV1Schema.parse(envRes.json());
                if (!env.ok) throw new Error(env.error);
                const path = `/v1/deployments/environments/${env.environmentId}`;
                const linked = await post(`${path}/targets`, {
                    serverId,
                    environmentId: env.environmentId,
                    expectedRevision: env.revision,
                    requestKey: randomUUID(),
                    role: 'runtime',
                    targetId: 'runtime',
                    targetKind: 'vercel',
                    machines: [],
                    source: { kind: 'plugin', contribution: { pluginId, localId: 'runtime' } },
                    hostedProvider: {
                        t: 'plain',
                        v: {
                            credentialPrincipal: {
                                kind: 'account',
                                accountId: account.id,
                                purpose: { consumer: { pluginId, localId: 'targets-inspect-v1' }, purpose: 'deploy.manage' },
                                target: { kind: 'hosted', hostedCredential: homeCredential },
                            },
                            providerIdentity: { providerAccountId: 'team_exact', providerResourceId: `prj_${name}`, providerEnvironment: 'production' },
                            providerEnvironment,
                            repositoryAccess: { status: 'ready', repository: gitRepository },
                            preparedNative: { projectName: name, gitSource: { type: 'github', repoId: '123' } },
                            sourceMethod: 'gitIntegration',
                        },
                    },
                });
                expect(linked.statusCode, linked.body).toBe(200);
                const { targetLinkId } = linked.json<{ targetLinkId: string }>();
                const deploy = async () => {
                    const submitted = await post(`${path}/deploy`, {
                        serverId,
                        environmentId: env.environmentId,
                        targetLinkId,
                        hostedCredential: homeCredential,
                        commitSha: sha,
                        requestKey: randomUUID(),
                    });
                    expect(submitted.statusCode, submitted.body).toBe(200);
                    return submitted.json<{ deploymentId: string }>().deploymentId;
                };
                return { environmentId: env.environmentId, deploy };
            }

            await verify({
                accountId: account.id,
                createBrokerlessEnv,
                revokeCredential: async () => {
                    await db.savedSecretResource.deleteMany({ where: { id: resourceId, ownerAccountId: account.id } });
                },
            });
        }, { authentication: 'real' });
    }

    function stubBrokerlessVercelFetch(providerFetch: typeof fetch) {
        const fetchWithProjectTraffic: typeof fetch = async (input, init) => {
            const url = new URL(String(input));
            if ((init?.method ?? 'GET') === 'GET' && url.origin === 'https://api.vercel.com'
                && url.pathname.startsWith('/v9/projects/prj_env-')
                && url.searchParams.get('teamId') === 'team_exact'
                && url.searchParams.get('rollbackInfo') === 'true') {
                return Response.json({
                    id: decodeURIComponent(url.pathname.slice('/v9/projects/'.length)),
                    accountId: 'team_exact',
                    autoAssignCustomDomains: true,
                });
            }
            if (url.origin !== 'https://api.vercel.com' || !/^\/v(?:12|13)\/deployments(?:\/|$)/u.test(url.pathname)) {
                throw new Error(`Unexpected provider request: ${init?.method ?? 'GET'} ${url.pathname}`);
            }
            return providerFetch(input, init);
        };
        vi.stubGlobal('fetch', fetchWithProjectTraffic);
    }

    it('settles non-Broker thrown typed pre-submit refusals as failed with exact typed code preserved', async () => {
        await withBrokerlessHostedEnvironments(async ({ createBrokerlessEnv }) => {
            const envForbidden = await createBrokerlessEnv('env-refusal-403');
            const envNeedsGit = await createBrokerlessEnv('env-refusal-git');

            const providerFetch = vi.fn<typeof fetch>()
                .mockResolvedValueOnce(Response.json(
                    { error: { code: 'forbidden', message: 'Insufficient permissions' } },
                    { status: 403 },
                ))
                .mockResolvedValueOnce(Response.json(
                    { error: { code: 'repo_not_found', action: 'Install GitHub App', message: 'Missing repo grant' } },
                    { status: 400 },
                ));
            stubBrokerlessVercelFetch(providerFetch);

            const worker = startDeploymentWorker({ concurrency: 1 });
            try {
                const depForbidden = await envForbidden.deploy();
                await worker.settled();
                await expect(db.deployment.findUniqueOrThrow({ where: { id: depForbidden } })).resolves.toMatchObject({
                    state: 'failed',
                    acceptedHostedOperation: { outcome: { error: 'deployment_platform_key_refused' } },
                });

                const depNeedsGit = await envNeedsGit.deploy();
                await worker.settled();
                await expect(db.deployment.findUniqueOrThrow({ where: { id: depNeedsGit } })).resolves.toMatchObject({
                    state: 'failed',
                    acceptedHostedOperation: { outcome: { error: 'needsGitAccess' } },
                });
            } finally {
                await worker.stop();
            }
        });
    });

    it('keeps non-Broker lost reply, possibly-submitted 5xx, deadline timeout, and cancellation as outcome_unknown', async () => {
        await withBrokerlessHostedEnvironments(async ({ createBrokerlessEnv }) => {
            const envLostReply = await createBrokerlessEnv('env-lost-reply');
            const envServer500 = await createBrokerlessEnv('env-server-500');
            const envTimeout = await createBrokerlessEnv('env-timeout');
            const envCancel = await createBrokerlessEnv('env-cancel');

            const providerFetch = vi.fn<typeof fetch>()
                .mockRejectedValueOnce(new TypeError('fetch failed'))
                .mockResolvedValueOnce(Response.json(
                    { error: { code: 'internal_server_error', message: 'Upstream failure' } },
                    { status: 500 },
                ));
            stubBrokerlessVercelFetch(providerFetch);

            const worker = startDeploymentWorker({ concurrency: 1 });
            try {
                const depLostReply = await envLostReply.deploy();
                await worker.settled();
                await expect(db.deployment.findUniqueOrThrow({ where: { id: depLostReply } })).resolves.toMatchObject({
                    state: 'outcome_unknown',
                    acceptedHostedOperation: { outcome: { error: 'outcome_unknown' } },
                });

                const depServer500 = await envServer500.deploy();
                await worker.settled();
                await expect(db.deployment.findUniqueOrThrow({ where: { id: depServer500 } })).resolves.toMatchObject({
                    state: 'outcome_unknown',
                    acceptedHostedOperation: { outcome: { error: 'outcome_unknown' } },
                });
            } finally {
                await worker.stop();
            }

            // Deadline timeout -> outcome_unknown with provider_outcome_unknown
            providerFetch.mockImplementationOnce(async (_url, init) => await new Promise<Response>((_resolve, reject) => {
                init?.signal?.addEventListener('abort', () => reject(init.signal?.reason), { once: true });
            }));
            const timeoutWorker = startDeploymentWorker({ staleRunningAfterMs: 5_000, executionTimeoutMs: 40, concurrency: 1 });
            try {
                const depTimeout = await envTimeout.deploy();
                await timeoutWorker.settled();
                await expect(db.deployment.findUniqueOrThrow({ where: { id: depTimeout } })).resolves.toMatchObject({
                    state: 'outcome_unknown',
                    acceptedHostedOperation: { outcome: { error: 'provider_outcome_unknown' } },
                });
            } finally {
                await timeoutWorker.stop();
            }

            // Cancellation / shutdown -> outcome_unknown with cancelled
            const cancelStarted = deferred();
            providerFetch.mockImplementationOnce(async (_url, init) => {
                cancelStarted.resolve();
                return await new Promise<Response>((_resolve, reject) => {
                    init?.signal?.addEventListener('abort', () => reject(init.signal?.reason), { once: true });
                });
            });
            const cancelWorker = startDeploymentWorker({ concurrency: 1 });
            const depCancel = await envCancel.deploy();
            await cancelStarted.promise;
            await cancelWorker.stop();
            await expect(db.deployment.findUniqueOrThrow({ where: { id: depCancel } })).resolves.toMatchObject({
                state: 'outcome_unknown',
                acceptedHostedOperation: { outcome: { error: 'cancelled' } },
            });
        });
    });

    it('applies the same failure classification rule to Broker definitive refusals vs uncertain or effectAttempted failures', async () => {
        await withHostedEnvironments(async ({ createHostedEnv }) => {
            const envRefusal = await createHostedEnv('env-broker-refusal');
            const envUncertain = await createHostedEnv('env-broker-uncertain');
            const envAttempted = await createHostedEnv('env-broker-attempted');

            const brokerFetch = vi.fn<typeof fetch>()
                .mockResolvedValueOnce(Response.json({
                    ok: false,
                    errorCode: 'deployment_access_denied',
                    error: 'deployment_access_denied',
                }))
                .mockResolvedValueOnce(Response.json({
                    ok: false,
                    errorCode: 'outcome_unknown',
                    error: 'outcome_unknown',
                }))
                .mockResolvedValueOnce(Response.json({
                    ok: false,
                    errorCode: 'provider_request_failed',
                    error: 'provider_request_failed',
                    effectAttempted: true,
                }));
            vi.stubGlobal('fetch', brokerFetch);

            const worker = startDeploymentWorker({ concurrency: 1 });
            try {
                const depRefusal = await envRefusal.deploy();
                await worker.settled();
                await expect(db.deployment.findUniqueOrThrow({ where: { id: depRefusal } })).resolves.toMatchObject({
                    state: 'failed',
                    acceptedHostedOperation: { outcome: { error: 'deployment_access_denied' } },
                });

                const depUncertain = await envUncertain.deploy();
                await worker.settled();
                await expect(db.deployment.findUniqueOrThrow({ where: { id: depUncertain } })).resolves.toMatchObject({
                    state: 'outcome_unknown',
                    acceptedHostedOperation: { outcome: { error: 'outcome_unknown' } },
                });

                const depAttempted = await envAttempted.deploy();
                await worker.settled();
                await expect(db.deployment.findUniqueOrThrow({ where: { id: depAttempted } })).resolves.toMatchObject({
                    state: 'outcome_unknown',
                    acceptedHostedOperation: { outcome: { error: 'provider_request_failed' } },
                });
            } finally {
                await worker.stop();
            }
        });
    });

    it('settles accepted Brokerless builds as failed on provider rejection and outcome_unknown when observation access is lost', async () => {
        await withBrokerlessHostedEnvironments(async ({ createBrokerlessEnv, revokeCredential }) => {
            const envProviderRejected = await createBrokerlessEnv('env-obs-provider-rejected');
            const envLostHttpAccess = await createBrokerlessEnv('env-obs-lost-403');
            const envLostCredential = await createBrokerlessEnv('env-obs-lost-cred');

            const providerFetch = vi.fn<typeof fetch>(async (url, init) => {
                const { pathname } = new URL(String(url));
                if (init?.method === 'POST' && pathname === '/v13/deployments') {
                    const body = JSON.parse(new TextDecoder().decode(init.body as Uint8Array)) as { project: string };
                    const id = `dpl_${body.project}`;
                    return Response.json({
                        id, projectId: body.project, name: body.project, target: 'production', readyState: 'BUILDING',
                    });
                }
                if (pathname === '/v13/deployments/dpl_prj_env-obs-provider-rejected') {
                    return Response.json({
                        id: 'dpl_prj_env-obs-provider-rejected', projectId: 'prj_env-obs-provider-rejected',
                        name: 'env-obs-provider-rejected', target: 'production', readyState: 'ERROR',
                        errorCode: 'BUILD_FAILED', errorMessage: 'Build failed',
                    });
                }
                if (pathname === '/v13/deployments/dpl_prj_env-obs-lost-403') {
                    return Response.json(
                        { error: { code: 'forbidden', message: 'Token revoked' } },
                        { status: 403 },
                    );
                }
                throw new Error(`Unexpected provider request: ${init?.method ?? 'GET'} ${pathname}`);
            });
            stubBrokerlessVercelFetch(providerFetch);

            const worker = startDeploymentWorker({ concurrency: 1 });
            try {
                // 1) Provider authoritatively rejects the accepted build -> failed.
                const depRejected = await envProviderRejected.deploy();
                await vi.waitFor(async () => {
                    await expect(db.deployment.findUniqueOrThrow({ where: { id: depRejected } })).resolves.toMatchObject({
                        state: 'failed',
                        settledAt: expect.any(Date),
                        acceptedHostedOperation: {
                            outcome: { result: { state: 'failed', providerDeploymentId: 'dpl_prj_env-obs-provider-rejected' } },
                        },
                    });
                }, { timeout: 5_000 });

                // 2) Provider refuses status read (403) on an accepted build -> outcome_unknown (NOT failed).
                const depLost403 = await envLostHttpAccess.deploy();
                await vi.waitFor(async () => {
                    await expect(db.deployment.findUniqueOrThrow({ where: { id: depLost403 } })).resolves.toMatchObject({
                        state: 'outcome_unknown',
                        settledAt: null,
                        acceptedHostedOperation: {
                            outcome: { error: 'deployment_platform_key_refused', failureCause: { httpStatus: 403 } },
                        },
                    });
                }, { timeout: 5_000 });

                // 3) Saved credential becomes unavailable before observation runs on an accepted build -> outcome_unknown (NOT failed).
                const depLostCred = await envLostCredential.deploy();
                await vi.waitFor(async () => {
                    const row = await db.deployment.findUniqueOrThrow({ where: { id: depLostCred } });
                    const receipt = readHostedDeploymentReceipt(row.acceptedHostedOperation);
                    expect(receipt?.pendingAtProvider?.providerDeploymentId).toBe('dpl_prj_env-obs-lost-cred');
                }, { timeout: 5_000 });
                await revokeCredential();
                await vi.waitFor(async () => {
                    await expect(db.deployment.findUniqueOrThrow({ where: { id: depLostCred } })).resolves.toMatchObject({
                        state: 'outcome_unknown',
                        settledAt: null,
                        acceptedHostedOperation: { outcome: { error: expect.any(String) } },
                    });
                }, { timeout: 5_000 });
            } finally {
                await worker.stop();
            }
        });
    });

    it('settles accepted Broker builds as failed on provider rejection and outcome_unknown when observation access is lost', async () => {
        await withHostedEnvironments(async ({ createHostedEnv }) => {
            const envProviderRejected = await createHostedEnv('env-broker-obs-rejected');
            const envLostAccess = await createHostedEnv('env-broker-obs-lost-403');

            const brokerFetch = vi.fn<typeof fetch>(async (url, init) => {
                const body = JSON.parse(String(init?.body ?? '{}'));
                if (String(url).endsWith(DEPLOYMENT_BROKER_PRIVATE_EFFECT_HTTP_PATH_V1)) {
                    const envId = body.request.environmentId as string;
                    return Response.json({
                        ok: true,
                        environmentId: envId,
                        result: { v: 1, state: 'running', providerDeploymentId: `dpl_${envId}`, observedAtMs: Date.now() },
                    });
                }
                if (String(url).endsWith(DEPLOYMENT_BROKER_PRIVATE_OBSERVE_HTTP_PATH_V1)) {
                    const envId = body.effect.environmentId as string;
                    if (envId === envProviderRejected.environmentId) {
                        return Response.json({
                            ok: true,
                            environmentId: envId,
                            result: { v: 1, state: 'failed', providerDeploymentId: `dpl_${envId}`, observedAtMs: Date.now() },
                        });
                    }
                    return Response.json({
                        ok: false,
                        errorCode: 'deployment_platform_key_refused',
                        error: 'deployment_platform_key_refused',
                        failureCause: {
                            phase: 'deployment.vercel.broker',
                            errorClass: 'Error',
                            errorCode: 'forbidden',
                            httpStatus: 403,
                        },
                    });
                }
                throw new Error(`Unexpected broker request: ${String(url)}`);
            });
            vi.stubGlobal('fetch', brokerFetch);

            const worker = startDeploymentWorker({ concurrency: 1 });
            try {
                const depRejected = await envProviderRejected.deploy();
                await vi.waitFor(async () => {
                    await expect(db.deployment.findUniqueOrThrow({ where: { id: depRejected } })).resolves.toMatchObject({
                        state: 'failed',
                        settledAt: expect.any(Date),
                        acceptedHostedOperation: {
                            outcome: { result: { state: 'failed', providerDeploymentId: `dpl_${envProviderRejected.environmentId}` } },
                        },
                    });
                }, { timeout: 5_000 });

                const depLost403 = await envLostAccess.deploy();
                await vi.waitFor(async () => {
                    await expect(db.deployment.findUniqueOrThrow({ where: { id: depLost403 } })).resolves.toMatchObject({
                        state: 'outcome_unknown',
                        settledAt: null,
                        acceptedHostedOperation: {
                            outcome: { error: 'deployment_platform_key_refused', failureCause: { httpStatus: 403 } },
                        },
                    });
                }, { timeout: 5_000 });
            } finally {
                await worker.stop();
            }
        });
    });

    it('defers accepted Broker observation instead of settling outcome_unknown when broker reports retryable failure', async () => {
        await withHostedEnvironments(async ({ createHostedEnv }) => {
            const envRetryable = await createHostedEnv('env-broker-obs-retryable');
            const envBarrier = await createHostedEnv('env-broker-obs-barrier');
            let observeAttempts = 0;

            const brokerFetch = vi.fn<typeof fetch>(async (url, init) => {
                const body = JSON.parse(String(init?.body ?? '{}'));
                if (String(url).endsWith(DEPLOYMENT_BROKER_PRIVATE_EFFECT_HTTP_PATH_V1)) {
                    const envId = body.request.environmentId as string;
                    return Response.json({
                        ok: true,
                        environmentId: envId,
                        result: {
                            v: 1,
                            state: envId === envBarrier.environmentId ? 'succeeded' : 'running',
                            providerDeploymentId: `dpl_${envId}`,
                            observedAtMs: Date.now(),
                        },
                    });
                }
                if (String(url).endsWith(DEPLOYMENT_BROKER_PRIVATE_OBSERVE_HTTP_PATH_V1)) {
                    observeAttempts += 1;
                    return Response.json({
                        ok: false,
                        errorCode: 'deployment_unavailable',
                        error: 'deployment_unavailable',
                        details: { retryable: true },
                    });
                }
                throw new Error(`Unexpected broker request: ${String(url)}`);
            });
            vi.stubGlobal('fetch', brokerFetch);

            const worker = startDeploymentWorker({ concurrency: 1 });
            try {
                const depId = await envRetryable.deploy();
                await vi.waitFor(() => {
                    expect(observeAttempts).toBeGreaterThanOrEqual(1);
                }, { timeout: 5_000 });
                // With concurrency: 1, this follow-up deploy only settles after the observation turn has completed.
                const barrierDepId = await envBarrier.deploy();
                await vi.waitFor(async () => {
                    await expect(db.deployment.findUniqueOrThrow({ where: { id: barrierDepId } })).resolves.toMatchObject({
                        state: 'succeeded',
                    });
                }, { timeout: 5_000 });
                // On a retryable broker failure, the deployment must stay running (not settle as outcome_unknown).
                await expect(db.deployment.findUniqueOrThrow({ where: { id: depId } })).resolves.toMatchObject({
                    state: 'running',
                    settledAt: null,
                });
            } finally {
                await worker.stop();
            }
        });
    });

    it('cancels a brokerless running Vercel deployment at the provider and settles to cancelled or reconciled failed, while late Stop is a no-op', async () => {
        await withBrokerlessHostedEnvironments(async ({ accountId, createBrokerlessEnv }) => {
            const envCancelOk = await createBrokerlessEnv('env-running-stop-ok');
            const envCancelError = await createBrokerlessEnv('env-running-stop-err');
            const calls: Array<{ method: string; url: string }> = [];

            const providerFetch = vi.fn<typeof fetch>(async (url, init) => {
                const method = String(init?.method ?? 'GET').toUpperCase();
                const urlString = String(url);
                calls.push({ method, url: urlString });

                if (method === 'POST' && urlString.includes('/v13/deployments')) {
                    const body = JSON.parse(new TextDecoder().decode(init?.body as Uint8Array)) as { project: string };
                    const id = body.project === 'prj_env-running-stop-ok' ? 'dpl_stop_ok' : 'dpl_stop_err';
                    return Response.json({
                        id,
                        projectId: body.project,
                        name: body.project,
                        readyState: 'BUILDING',
                        target: 'production',
                    });
                }
                if (method === 'PATCH' && urlString.includes('/v12/deployments/dpl_stop_ok/cancel')) {
                    return Response.json({
                        id: 'dpl_stop_ok',
                        projectId: 'prj_env-running-stop-ok',
                        name: 'env-running-stop-ok',
                        readyState: 'CANCELED',
                        target: 'production',
                    });
                }
                if (method === 'PATCH' && urlString.includes('/v12/deployments/dpl_stop_err/cancel')) {
                    // Vercel returns 400 when the deployment already settled ERROR before cancel arrived.
                    return Response.json(
                        { error: { code: 'deployment_not_running', message: 'Deployment is already terminal' } },
                        { status: 400 },
                    );
                }
                if (method === 'GET' && urlString.includes('/v13/deployments/dpl_stop_err')) {
                    return Response.json({
                        id: 'dpl_stop_err',
                        projectId: 'prj_env-running-stop-err',
                        name: 'env-running-stop-err',
                        readyState: 'ERROR',
                        errorCode: 'STATIC_BUILD_NO_OUT_DIR',
                        errorMessage: 'No Output Directory named "public" found',
                        target: 'production',
                    });
                }
                throw new Error(`Unexpected provider request: ${method} ${urlString}`);
            });
            stubBrokerlessVercelFetch(providerFetch);

            const worker = startDeploymentWorker({ concurrency: 2 });
            try {
                // Case 1: Accepted running Vercel deployment -> Stop -> PATCH /cancel -> CANCELED -> settled cancelled.
                const depOk = await envCancelOk.deploy();
                await vi.waitFor(async () => {
                    const row = await db.deployment.findUniqueOrThrow({ where: { id: depOk } });
                    const receipt = readHostedDeploymentReceipt(row.acceptedHostedOperation);
                    expect(row.state).toBe('running');
                    expect(receipt?.pendingAtProvider?.providerDeploymentId).toBe('dpl_stop_ok');
                }, { timeout: 5_000 });

                const runningOk = await db.deployment.findUniqueOrThrow({ where: { id: depOk } });
                const mountedReceipt = await inTx(async tx => {
                    const receipt = await readDeploymentReceiptInTx(tx, accountId, {
                        serverId, environmentId: envCancelOk.environmentId, deploymentId: depOk,
                    });
                    expect(receipt).toMatchObject({ ok: true, deployment: { state: 'running' }, cancellable: true });
                    if (!receipt.ok) throw new Error(receipt.error);
                    if (!hasDeploymentReceiptContentV1(receipt.deployment)) throw new Error('Running deployment receipt has no artifact');
                    const opened = await readPlainDeploymentReceiptContentInTx(tx, accountId, { kind: 'account', accountId }, receipt.deployment);
                    expect(opened).toMatchObject({ ok: true, content: { platform: expect.any(Object) } });
                    if (!opened.ok || !opened.content) throw new Error('Running deployment receipt content is unavailable');
                    return {
                        observation: opened.content.platform?.observation,
                        cancellable: projectDeploymentReceiptCancellableV1({ deployment: receipt.deployment, content: opened.content }, receipt.cancellable),
                    };
                });
                expect(mountedReceipt).toMatchObject({
                    observation: { state: 'running', providerDeploymentId: 'dpl_stop_ok' }, cancellable: true,
                });
                const stopOk = await inTx(tx => requestCancelDeploymentInTx(tx, accountId, {
                    serverId,
                    environmentId: envCancelOk.environmentId,
                    deploymentId: depOk,
                    expectedReceiptRevision: runningOk.revision,
                }));
                expect(stopOk.ok).toBe(true);

                await vi.waitFor(async () => {
                    const settled = await db.deployment.findUniqueOrThrow({ where: { id: depOk } });
                    expect(settled.state).toBe('cancelled');
                    expect(settled.settledAt).not.toBeNull();
                    expect(readHostedDeploymentReceipt(settled.acceptedHostedOperation)?.pendingAtProvider).toBeUndefined();
                }, { timeout: 5_000 });
                expect(calls.some(call => call.method === 'PATCH' && call.url.includes('/v12/deployments/dpl_stop_ok/cancel'))).toBe(true);

                // Late Stop on already-settled cancelled receipt must be a no-op keeping revision unchanged.
                const settledOk = await db.deployment.findUniqueOrThrow({ where: { id: depOk } });
                const lateOk = await inTx(tx => requestCancelDeploymentInTx(tx, accountId, {
                    serverId,
                    environmentId: envCancelOk.environmentId,
                    deploymentId: depOk,
                    expectedReceiptRevision: settledOk.revision,
                }));
                expect(lateOk).toMatchObject({ ok: true, state: 'cancelled', deploymentRevision: settledOk.revision });
                await expect(db.deployment.findUniqueOrThrow({ where: { id: depOk } })).resolves.toMatchObject({
                    state: 'cancelled',
                    revision: settledOk.revision,
                });

                // Case 2: Exact NO-MACHINE-PARITY-1218 case — Vercel settled ERROR / STATIC_BUILD_NO_OUT_DIR before cancel took effect.
                const depErr = await envCancelError.deploy();
                await vi.waitFor(async () => {
                    const row = await db.deployment.findUniqueOrThrow({ where: { id: depErr } });
                    const receipt = readHostedDeploymentReceipt(row.acceptedHostedOperation);
                    expect(row.state).toBe('running');
                    expect(receipt?.pendingAtProvider?.providerDeploymentId).toBe('dpl_stop_err');
                }, { timeout: 5_000 });

                const runningErr = await db.deployment.findUniqueOrThrow({ where: { id: depErr } });
                const stopErr = await inTx(tx => requestCancelDeploymentInTx(tx, accountId, {
                    serverId,
                    environmentId: envCancelError.environmentId,
                    deploymentId: depErr,
                    expectedReceiptRevision: runningErr.revision,
                }));
                expect(stopErr.ok).toBe(true);

                await vi.waitFor(async () => {
                    const settled = await db.deployment.findUniqueOrThrow({ where: { id: depErr } });
                    expect(settled.state).toBe('failed');
                    expect(settled.settledAt).not.toBeNull();
                    expect(readHostedDeploymentReceipt(settled.acceptedHostedOperation)?.pendingAtProvider).toBeUndefined();
                }, { timeout: 5_000 });
                expect(calls.some(call => call.method === 'PATCH' && call.url.includes('/v12/deployments/dpl_stop_err/cancel'))).toBe(true);
                expect(calls.some(call => call.method === 'GET' && call.url.includes('/v13/deployments/dpl_stop_err'))).toBe(true);

                // Late Stop on already-settled failed receipt must leave revision unchanged.
                const settledErr = await db.deployment.findUniqueOrThrow({ where: { id: depErr } });
                const lateErr = await inTx(tx => requestCancelDeploymentInTx(tx, accountId, {
                    serverId,
                    environmentId: envCancelError.environmentId,
                    deploymentId: depErr,
                    expectedReceiptRevision: settledErr.revision,
                }));
                expect(lateErr).toMatchObject({ ok: true, state: 'failed', deploymentRevision: settledErr.revision });
            } finally {
                await worker.stop();
            }
        });
    });

    it('dispatches private-broker cancel once on running Stop and continues observing until terminal without repeating cancel', async () => {
        await withHostedEnvironments(async ({ accountId, createHostedEnv }) => {
            const envBrokerStop = await createHostedEnv('env-broker-running-stop');
            let cancelCalls = 0;
            let observeCalls = 0;

            const brokerFetch = vi.fn<typeof fetch>(async (url, init) => {
                const urlString = String(url);
                const body = JSON.parse(String(init?.body ?? '{}'));
                if (urlString.endsWith(DEPLOYMENT_BROKER_PRIVATE_EFFECT_HTTP_PATH_V1)) {
                    return Response.json({
                        ok: true,
                        environmentId: body.request.environmentId,
                        result: {
                            v: 1,
                            state: 'running',
                            providerDeploymentId: 'dpl_broker_stop',
                            observedAtMs: Date.now(),
                        },
                    });
                }
                if (urlString.endsWith('/v1/private/deployments/cancel')) {
                    cancelCalls += 1;
                    // Provider accepted cancel asynchronously; deployment is still running.
                    return Response.json({
                        ok: true,
                        environmentId: envBrokerStop.environmentId,
                        result: {
                            v: 1,
                            state: 'running',
                            providerDeploymentId: 'dpl_broker_stop',
                            observedAtMs: Date.now(),
                        },
                    });
                }
                if (urlString.endsWith(DEPLOYMENT_BROKER_PRIVATE_OBSERVE_HTTP_PATH_V1)) {
                    observeCalls += 1;
                    return Response.json({
                        ok: true,
                        environmentId: envBrokerStop.environmentId,
                        result: {
                            v: 1,
                            state: 'cancelled',
                            providerDeploymentId: 'dpl_broker_stop',
                            observedAtMs: Date.now(),
                        },
                    });
                }
                throw new Error(`Unexpected broker request: ${urlString}`);
            });
            vi.stubGlobal('fetch', brokerFetch);

            const worker = startDeploymentWorker({ concurrency: 1 });
            try {
                const depId = await envBrokerStop.deploy();
                await vi.waitFor(async () => {
                    const row = await db.deployment.findUniqueOrThrow({ where: { id: depId } });
                    const receipt = readHostedDeploymentReceipt(row.acceptedHostedOperation);
                    expect(row.state).toBe('running');
                    expect(receipt?.pendingAtProvider?.providerDeploymentId).toBe('dpl_broker_stop');
                }, { timeout: 5_000 });

                const running = await db.deployment.findUniqueOrThrow({ where: { id: depId } });
                const cancelled = await inTx(tx => requestCancelDeploymentInTx(tx, accountId, {
                    serverId,
                    environmentId: envBrokerStop.environmentId,
                    deploymentId: depId,
                    expectedReceiptRevision: running.revision,
                }));
                expect(cancelled.ok).toBe(true);

                // First wake dispatches provider cancel once (returns still running).
                await vi.waitFor(() => {
                    expect(cancelCalls).toBe(1);
                }, { timeout: 5_000 });

                // Fast-forward nextObservationAtMs so the follow-up observation tick runs immediately.
                const afterCancel = await db.deployment.findUniqueOrThrow({ where: { id: depId } });
                const pendingReceipt = readHostedDeploymentReceipt(afterCancel.acceptedHostedOperation);
                expect(pendingReceipt?.pendingAtProvider).toBeDefined();
                if (pendingReceipt?.pendingAtProvider) {
                    await db.deployment.update({
                        where: { id: depId },
                        data: {
                            acceptedHostedOperation: {
                                ...pendingReceipt,
                                pendingAtProvider: { ...pendingReceipt.pendingAtProvider, nextObservationAtMs: Date.now() - 1 },
                            },
                        },
                    });
                }
                publishHomeWorkerWake('deployment');

                await vi.waitFor(async () => {
                    const settled = await db.deployment.findUniqueOrThrow({ where: { id: depId } });
                    expect(settled.state).toBe('cancelled');
                    expect(settled.settledAt).not.toBeNull();
                }, { timeout: 5_000 });
                expect(cancelCalls).toBe(1);
                expect(observeCalls).toBeGreaterThanOrEqual(1);
            } finally {
                await worker.stop();
            }
        });
    });

    it('fetches up to concurrency distinct-environment queued candidates in one findMany query per drain wave', async () => {
        await withHostedEnvironments(async ({ createHostedEnv }) => {
            const envs = await Promise.all([
                createHostedEnv('env-batch-1'),
                createHostedEnv('env-batch-2'),
                createHostedEnv('env-batch-3'),
                createHostedEnv('env-batch-4'),
                createHostedEnv('env-batch-5'),
            ]);
            const queued: Array<{ deploymentId: string; operationId: string; environmentId: string }> = [];
            for (let i = 0; i < envs.length; i += 1) {
                const operationId = `0000001${i + 1}-0000-4000-8000-00000000000${i + 1}`;
                const deploymentId = await envs[i]!.deploy(operationId);
                queued.push({ deploymentId, operationId, environmentId: envs[i]!.environmentId });
            }
            const ordered = [...queued].sort((a, b) => (a.deploymentId < b.deploymentId ? -1 : a.deploymentId > b.deploymentId ? 1 : 0));

            const fourStarted = deferred();
            const releaseFirstWave = deferred();
            const startedOperationIds: string[] = [];
            let inFlight = 0;
            let maxInFlight = 0;

            vi.stubGlobal('fetch', vi.fn<typeof fetch>(async (_url, init) => {
                const parsed = JSON.parse(String(init?.body ?? '{}')) as { request: { environmentId: string; operationId: string } };
                startedOperationIds.push(parsed.request.operationId);
                inFlight += 1;
                maxInFlight = Math.max(maxInFlight, inFlight);
                if (startedOperationIds.length === 4) fourStarted.resolve();
                try {
                    if (startedOperationIds.length <= 4) {
                        await releaseFirstWave.promise;
                    }
                    return Response.json({
                        ok: true,
                        environmentId: parsed.request.environmentId,
                        result: { v: 1, state: 'succeeded', providerDeploymentId: `dpl_${parsed.request.operationId}`, observedAtMs: Date.now() },
                    });
                } finally {
                    inFlight -= 1;
                }
            }));

            let findFirstCount = 0;
            let findManyCount = 0;
            const stopObserving = observeSqliteRequests({
                before: request => {
                    if (request.model !== 'Deployment') return;
                    if ((request.args as { where?: { state?: string } }).where?.state !== 'queued') return;
                    if (request.action === 'findFirst') findFirstCount += 1;
                    if (request.action === 'findMany') findManyCount += 1;
                },
            });

            const worker = startDeploymentWorker({ concurrency: 4 });
            try {
                await withTimeout(fourStarted.promise, 4_000, 'first wave of 4 concurrent deployments');
                await new Promise(resolve => setTimeout(resolve, 25));

                expect(findFirstCount).toBe(0);
                expect(findManyCount).toBe(1);
                expect(maxInFlight).toBe(4);
                expect(startedOperationIds).toEqual(ordered.slice(0, 4).map(entry => entry.operationId));
                await expect(db.deployment.findUniqueOrThrow({ where: { id: ordered[4]!.deploymentId } })).resolves.toMatchObject({ state: 'queued' });

                releaseFirstWave.resolve();
                await worker.settled();

                expect(findFirstCount).toBe(0);
                expect(maxInFlight).toBe(4);
                for (const entry of ordered) {
                    await expect(db.deployment.findUniqueOrThrow({ where: { id: entry.deploymentId } })).resolves.toMatchObject({ state: 'succeeded' });
                }
            } finally {
                releaseFirstWave.resolve();
                await worker.stop();
                stopObserving();
            }
        });
    });

    it('continues claiming remaining batched candidates when an earlier candidate loses a claim race', async () => {
        await withHostedEnvironments(async ({ createHostedEnv }) => {
            const env1 = await createHostedEnv('env-race-1');
            const env2 = await createHostedEnv('env-race-2');
            const env3 = await createHostedEnv('env-race-3');
            const entries = [
                { operationId: '00000021-0000-4000-8000-000000000001', deploymentId: await env1.deploy('00000021-0000-4000-8000-000000000001') },
                { operationId: '00000022-0000-4000-8000-000000000002', deploymentId: await env2.deploy('00000022-0000-4000-8000-000000000002') },
                { operationId: '00000023-0000-4000-8000-000000000003', deploymentId: await env3.deploy('00000023-0000-4000-8000-000000000003') },
            ].sort((a, b) => (a.deploymentId < b.deploymentId ? -1 : a.deploymentId > b.deploymentId ? 1 : 0));
            const [first, second, third] = entries as [typeof entries[0], typeof entries[0], typeof entries[0]];

            const completedOperationIds: string[] = [];
            vi.stubGlobal('fetch', vi.fn<typeof fetch>(async (_url, init) => {
                const parsed = JSON.parse(String(init?.body ?? '{}')) as { request: { environmentId: string; operationId: string } };
                completedOperationIds.push(parsed.request.operationId);
                return Response.json({
                    ok: true,
                    environmentId: parsed.request.environmentId,
                    result: { v: 1, state: 'succeeded', providerDeploymentId: `dpl_${parsed.request.operationId}`, observedAtMs: Date.now() },
                });
            }));

            let findFirstCount = 0;
            let findManyCount = 0;
            let raceInjected = false;
            const stopObserving = observeSqliteRequests({
                before: request => {
                    if (request.model !== 'Deployment') return;
                    if ((request.args as { where?: { state?: string } }).where?.state !== 'queued') return;
                    if (request.action === 'findFirst') findFirstCount += 1;
                    if (request.action === 'findMany') findManyCount += 1;
                },
                after: async request => {
                    if (raceInjected || request.model !== 'Deployment') return;
                    if (request.action !== 'findFirst' && request.action !== 'findMany') return;
                    if ((request.args as { where?: { state?: string } }).where?.state !== 'queued') return;
                    raceInjected = true;
                    // Simulate another worker claiming the earliest candidate right after the batch query returns.
                    await db.deployment.update({
                        where: { id: first.deploymentId },
                        data: { state: 'running', startedAt: new Date() },
                    });
                },
            });

            const worker = startDeploymentWorker({ concurrency: 4 });
            try {
                await worker.settled();

                expect(raceInjected).toBe(true);
                expect(findFirstCount).toBe(0);
                expect(findManyCount).toBeGreaterThanOrEqual(1);
                expect(completedOperationIds).toEqual([second.operationId, third.operationId]);
                await expect(db.deployment.findUniqueOrThrow({ where: { id: first.deploymentId } })).resolves.toMatchObject({ state: 'running' });
                await expect(db.deployment.findUniqueOrThrow({ where: { id: second.deploymentId } })).resolves.toMatchObject({ state: 'succeeded' });
                await expect(db.deployment.findUniqueOrThrow({ where: { id: third.deploymentId } })).resolves.toMatchObject({ state: 'succeeded' });
            } finally {
                await worker.stop();
                stopObserving();
            }
        });
    });
});
