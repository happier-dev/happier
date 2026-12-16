import { randomBytes, randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { DeploymentEnvironmentCreateResultV1Schema } from '@happier-dev/protocol';
import { DEPLOYMENT_BROKER_PRIVATE_EFFECT_HTTP_PATH_V1, DEPLOYMENT_BROKER_PRIVATE_OBSERVE_HTTP_PATH_V1 } from '@happier-dev/protocol/deployments/deploymentBrokerEffectV1';

import { registerDeploymentRoutes } from '@/app/api/routes/deployments/deploymentRoutes';
import { withAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { readHostedProviderPendingPage, readHostedRecoveryCandidates, readNextHostedProviderObservationAt,
    readNextHostedRecoveryStartAfter, requestCancelDeploymentInTx } from '@/app/deployments/deploymentService';
import { readHostedDeploymentReceipt } from '@/app/deployments/deploymentHostedOperation';
import { createBrokerTestAccount } from '@/app/deployments/privateBroker/privateBroker.testFixture';
import { createProjectSourceInTx } from '@/app/projects/sources/projectSourceService';
import { startDeploymentWorker } from '@/app/workers/deploymentWorker';
import { publishHomeWorkerWake } from '@/app/workers/homeWorkerWake';
import { db } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import { createAccountTokenForTests, createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';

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

    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: 'happier-deployment-worker-concurrency-',
            initEncrypt: true,
            initAuth: true,
            env: { HAPPIER_SERVER_IDENTITY_ID: serverId, AUTH_REQUIRED_LOGIN_PROVIDERS: '' },
        });
    });

    afterEach(() => {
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
            createHostedEnv: (name: string) => Promise<Readonly<{
                environmentId: string;
                targetLinkId: string;
                path: string;
                buildIntent: (operationId?: string, expectedTargetLinkRevision?: number) => Promise<Record<string, unknown>>;
                deployRaw: (operationId?: string, expectedTargetLinkRevision?: number) => Promise<{ statusCode: number; body: string; json: <T = unknown>() => T }>;
                deploy: (operationId?: string, expectedTargetLinkRevision?: number) => Promise<string>;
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
        vi.stubEnv('HAPPIER_PRIVATE_DEPLOYMENT_BROKER_SUBMIT_TOKEN', randomBytes(32).toString('base64url'));

        await withAuthenticatedTestApp(registerDeploymentRoutes, async app => {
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
                                target: { kind: 'hosted', hostedCredential },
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

                return { environmentId: env.environmentId, targetLinkId, path, buildIntent, deployRaw, deploy };
            }

            await verify({ accountId: account.id, createHostedEnv });
        }, { authentication: 'real' });
    }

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

    it('enforces same-Environment serialization through Home admission and executes the next operation in strict order after settlement', async () => {
        await withHostedEnvironments(async ({ createHostedEnv }) => {
            const envA = await createHostedEnv('env-same');
            const firstStarted = deferred();
            const releaseFirst = deferred();
            const events: string[] = [];

            const dep1Id = '00000001-0000-4000-8000-000000000001';
            const dep2Id = '00000002-0000-4000-8000-000000000002';

            const brokerTransport = vi.fn<typeof fetch>(async (_url, init) => {
                const parsed = JSON.parse(String(init?.body ?? '{}')) as { request: { environmentId: string; operationId: string } };
                events.push(`start:${parsed.request.operationId}`);
                if (parsed.request.operationId === dep1Id) {
                    firstStarted.resolve();
                    await releaseFirst.promise;
                }
                events.push(`finish:${parsed.request.operationId}`);
                return Response.json({
                    ok: true,
                    environmentId: parsed.request.environmentId,
                    result: { v: 1, state: 'succeeded', providerDeploymentId: `dpl_${parsed.request.operationId}`, observedAtMs: Date.now() },
                });
            });
            vi.stubGlobal('fetch', brokerTransport);

            const worker = startDeploymentWorker({ concurrency: 4 });
            try {
                // Home admission (createDeploymentInTx) is the canonical cross-replica serializing owner for an Environment.
                await envA.deploy(dep1Id);
                await firstStarted.promise;

                // A concurrent deploy admission for the SAME Environment while dep1 is running must be refused as busy.
                const contested = await envA.deployRaw(dep2Id);
                expect(contested.statusCode).toBe(409);
                expect(contested.json()).toMatchObject({
                    ok: false,
                    error: 'deployment_in_progress',
                    deploymentId: dep1Id,
                });
                expect(brokerTransport).toHaveBeenCalledTimes(1);

                releaseFirst.resolve();
                await worker.settled();
                await expect(db.deployment.findUniqueOrThrow({ where: { id: dep1Id } })).resolves.toMatchObject({ state: 'succeeded' });

                // Once dep1 settles, the next operation on the same Environment admits and executes cleanly in order.
                const currentLink = await db.deploymentTargetLink.findUniqueOrThrow({ where: { id: envA.targetLinkId } });
                await envA.deploy(dep2Id, currentLink.revision);
                await worker.settled();

                expect(events).toEqual([
                    `start:${dep1Id}`,
                    `finish:${dep1Id}`,
                    `start:${dep2Id}`,
                    `finish:${dep2Id}`,
                ]);
                await expect(db.deployment.findUniqueOrThrow({ where: { id: dep2Id } })).resolves.toMatchObject({ state: 'succeeded' });
            } finally {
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
});
