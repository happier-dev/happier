import { randomUUID } from 'node:crypto';
import * as privacyKit from 'privacy-kit';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { encodePlainArtifactStoredContent } from '@happier-dev/protocol';

import { registerSavedSecretResourceRoutes } from '@/app/api/routes/account/registerSavedSecretResourceRoutes';
import { registerDeploymentRoutes } from '@/app/api/routes/deployments/deploymentRoutes';
import { withAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { createProjectSourceInTx } from '@/app/projects/sources/projectSourceService';
import { db } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import { createAccountTokenForTests, createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { observeSqliteRequests } from '@/testkit/observeSqliteRequests';
import { captureSqlTelemetry } from '@/utils/sqlTelemetry';

import { readHostedNativePreviewsForRepository } from './hostedDeploymentFindPreview';

const serverId = `srv_${'d'.repeat(32)}`;
const secretsPath = '/v1/account/saved-secrets/resources';
const headSha = 'b1c2d3e4f5a6b1c2d3e4f5a6b1c2d3e4f5a6b1c2';

type TelemetrySummary = NonNullable<Awaited<ReturnType<typeof captureSqlTelemetry>>['summary']>;

function countTableVerb(summary: TelemetrySummary, verb: string, table: string): number {
    return (summary.sqlFingerprints ?? [])
        .filter((fp) => fp.verb === verb && fp.table === table)
        .reduce((total, fp) => total + fp.count, 0);
}

type MeasuredRun<T> = Readonly<{
    result: T;
    summary: TelemetrySummary;
    maxConcurrentTxOps: number;
    overlaps: readonly string[];
}>;

async function measureTxAndSqlTelemetry<T>(label: string, fn: () => Promise<T>): Promise<MeasuredRun<T>> {
    const inFlightByTx = new Map<string, string[]>();
    let maxConcurrentTxOps = 0;
    const overlaps: string[] = [];

    const stop = observeSqliteRequests({
        before: (req) => {
            if (!req.transactionId) return;
            const opName = `${req.model ?? 'raw'}.${req.action}`;
            const active = inFlightByTx.get(req.transactionId) ?? [];
            active.push(opName);
            inFlightByTx.set(req.transactionId, active);
            if (active.length > maxConcurrentTxOps) {
                maxConcurrentTxOps = active.length;
            }
            if (active.length > 1) {
                overlaps.push(`${label} tx=${req.transactionId} concurrent=${active.length} [${active.join(', ')}]`);
            }
        },
        after: (req) => {
            if (!req.transactionId) return;
            const active = inFlightByTx.get(req.transactionId);
            if (!active || active.length === 0) return;
            const opName = `${req.model ?? 'raw'}.${req.action}`;
            const idx = active.lastIndexOf(opName);
            if (idx >= 0) active.splice(idx, 1);
            else active.pop();
        },
    });

    try {
        const captured = await captureSqlTelemetry(fn);
        if (!captured.summary) {
            throw new Error(`Expected SQL telemetry summary for ${label}`);
        }
        return {
            result: captured.result,
            summary: captured.summary,
            maxConcurrentTxOps,
            overlaps,
        };
    } finally {
        stop();
    }
}

function abortableDelay(ms: number, signal?: AbortSignal | null): Promise<void> {
    return new Promise((resolve, reject) => {
        if (signal?.aborted) {
            reject(signal.reason ?? new Error('Aborted'));
            return;
        }
        const timer = setTimeout(() => {
            signal?.removeEventListener('abort', onAbort);
            resolve();
        }, ms);
        const onAbort = () => {
            clearTimeout(timer);
            reject(signal?.reason ?? new Error('Aborted'));
        };
        signal?.addEventListener('abort', onAbort, { once: true });
    });
}

function makeRepositories(repoSlug: string) {
    return {
        sourceRepository: {
            provider: { id: 'github', kind: 'github', displayName: 'GitHub', baseUrl: 'https://github.com' },
            repository: { nameWithOwner: repoSlug },
            protocol: 'https' as const,
        },
        previewRepository: {
            kind: 'github' as const,
            deployment: 'https://github.com',
            repository: repoSlug,
        },
    };
}

describe('Wave-26 hostedDeploymentFindPreview batching, secret dedup & bounded lookup concurrency (SQLite)', () => {
    let harness: LightSqliteHarness | undefined;

    beforeAll(async () => {
        vi.stubEnv('HAPPIER_SQL_TELEMETRY', '1');
        vi.stubEnv('HAPPIER_SQL_TELEMETRY_FINGERPRINTS', '1');
        harness = await createLightSqliteHarness({
            tempDirPrefix: 'happier-w26-2-find-preview-',
            initAuth: true,
            initEncrypt: true,
            env: {
                HAPPIER_SERVER_IDENTITY_ID: serverId,
                HAPPIER_SQL_TELEMETRY: '1',
                HAPPIER_SQL_TELEMETRY_FINGERPRINTS: '1',
            },
        });
    }, 180_000);

    afterEach(() => {
        vi.restoreAllMocks();
    });

    afterAll(async () => {
        vi.unstubAllEnvs();
        if (harness) await harness.close();
    });

    async function createHostedSecret(
        app: Parameters<typeof registerDeploymentRoutes>[0],
        bearer: string,
        options: Readonly<{ value: string; purpose?: 'api_deploy' | 'cloud_machine_wake' }>,
    ) {
        const res = await app.inject({
            method: 'POST',
            url: secretsPath,
            headers: { authorization: `Bearer ${bearer}` },
            payload: {
                resourceId: randomUUID(),
                displayName: 'Vercel token',
                kind: 'token',
                encryptionMode: 'plain',
                storedContent: {
                    t: 'plain',
                    v: {
                        v: 1,
                        name: 'Vercel token',
                        kind: 'token',
                        value: options.value,
                        hostedWorkerConsents: [{ service: 'always_on', purpose: options.purpose ?? 'api_deploy' }],
                    },
                },
            },
        });
        expect(res.statusCode, res.body).toBe(200);
        return res.json<{ resourceId: string; revision: number }>();
    }

    async function createAndLinkHostedEnvironment(
        app: Parameters<typeof registerDeploymentRoutes>[0],
        params: Readonly<{
            ownerId: string;
            ownerToken: string;
            projectSourceId: string;
            previewRepository: ReturnType<typeof makeRepositories>['previewRepository'];
            name: string;
            providerResourceId: string;
            secret: Readonly<{ resourceId: string; revision: number }>;
        }>,
    ) {
        const createdEnvRes = await app.inject({
            method: 'POST',
            url: '/v1/deployments/environments',
            headers: { authorization: `Bearer ${params.ownerToken}` },
            payload: {
                serverId,
                projectSourceId: params.projectSourceId,
                requestKey: randomUUID(),
                controllerMachineId: null,
                name: params.name,
                purpose: 'standard',
                protection: 'nonProduction',
                deployerMode: 'managers',
                definition: { from: 'repository', ref: 'main' },
            },
        });
        expect(createdEnvRes.statusCode, createdEnvRes.body).toBe(200);
        const createdEnv = createdEnvRes.json<{ ok: true; environmentId: string; revision: number }>();
        expect(createdEnv.ok).toBe(true);

        const linkContent = {
            credentialPrincipal: {
                kind: 'account' as const,
                accountId: params.ownerId,
                purpose: { consumer: { pluginId: 'happier.deploy.vercel', localId: 'targets-inspect-v1' }, purpose: 'deploy.manage' },
                target: { kind: 'hosted' as const, hostedCredential: { resourceId: params.secret.resourceId, resourceRevision: params.secret.revision } },
            },
            providerIdentity: { providerAccountId: 'team_exact', providerResourceId: params.providerResourceId, providerEnvironment: 'production' },
            providerEnvironment: { kind: 'native' as const, selection: { kind: 'production' as const } },
            sourceMethod: 'gitIntegration' as const,
            repositoryAccess: { status: 'ready' as const, repository: params.previewRepository },
            preparedNative: { projectName: params.providerResourceId, gitSource: { type: 'github', repoId: '123' } },
        };

        const linkedRes = await app.inject({
            method: 'POST',
            url: `/v1/deployments/environments/${createdEnv.environmentId}/targets`,
            headers: { authorization: `Bearer ${params.ownerToken}` },
            payload: {
                serverId,
                environmentId: createdEnv.environmentId,
                expectedRevision: createdEnv.revision,
                requestKey: randomUUID(),
                role: 'runtime',
                targetId: 'runtime',
                targetKind: 'vercel',
                machines: [],
                source: { kind: 'plugin', contribution: { pluginId: 'happier.deploy.vercel', localId: 'runtime' } },
                hostedProvider: { t: 'plain', v: linkContent },
            },
        });
        expect(linkedRes.statusCode, linkedRes.body).toBe(200);
        const linked = linkedRes.json<{ ok: true; targetLinkId: string }>();
        expect(linked.ok).toBe(true);

        return {
            environmentId: createdEnv.environmentId,
            targetLinkId: linked.targetLinkId,
            providerResourceId: params.providerResourceId,
            linkContent,
        };
    }

    async function setupHostedVercelEnvironments(
        app: Parameters<typeof registerDeploymentRoutes>[0],
        options: Readonly<{
            label: string;
            count: number;
            secretValue: string;
            audience?: ReadonlyArray<Readonly<{ principal: Readonly<{ kind: 'account'; accountId: string }>; level: 'view' }>>;
        }>,
    ) {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const ownerToken = await createAccountTokenForTests(owner.id, { kind: 'account', authority: 'present_user' });
        const { sourceRepository, previewRepository } = makeRepositories(`example/w26-${options.label}-${randomUUID().slice(0, 8)}`);
        const source = await inTx(tx => createProjectSourceInTx(tx, owner.id, {
            serverId,
            requestKey: randomUUID(),
            name: `Hosted ${options.label}`,
            audience: [...(options.audience ?? [])],
            repository: sourceRepository,
        }));
        if (!source.ok) throw new Error(source.error);

        const secret = await createHostedSecret(app, ownerToken, { value: options.secretValue });
        const environments = [];
        for (let i = 0; i < options.count; i += 1) {
            environments.push(await createAndLinkHostedEnvironment(app, {
                ownerId: owner.id,
                ownerToken,
                projectSourceId: source.source.id,
                previewRepository,
                name: `Env ${options.label} ${i}`,
                providerResourceId: `prj_${options.label}_${i}`,
                secret,
            }));
        }

        return { owner, ownerToken, source: source.source, previewRepository, secret, environments };
    }

    it('keeps SQL constant for N=1 vs N=5 hosted standard Environments sharing a credential with maxConcurrentTxOps === 1', async () => {
        await withAuthenticatedTestApp(app => {
            registerDeploymentRoutes(app);
            registerSavedSecretResourceRoutes(app);
        }, async app => {
            const single = await setupHostedVercelEnvironments(app, {
                label: 'n1',
                count: 1,
                secretValue: 'vercel-secret-n1',
            });
            const multi = await setupHostedVercelEnvironments(app, {
                label: 'n5',
                count: 5,
                secretValue: 'vercel-secret-n5',
            });

            const authHeadersSeen = new Map<string, string | null>();
            const mockFetch: typeof fetch = async (url, init) => {
                const projectId = new URL(String(url)).searchParams.get('projectId') ?? 'unknown';
                authHeadersSeen.set(projectId, new Headers(init?.headers).get('authorization'));
                return new Response(JSON.stringify({
                    deployments: [{
                        uid: `dpl_${projectId}`,
                        url: `${projectId}.vercel.app`,
                        readyState: 'READY',
                        target: 'preview',
                        meta: { githubPrId: '42', githubCommitSha: headSha },
                    }],
                }), { status: 200 });
            };

            const n1 = await measureTxAndSqlTelemetry('findPreview-N1', () => readHostedNativePreviewsForRepository({
                serverId,
                projectSourceId: single.source.id,
                repository: single.previewRepository,
                findPreview: { pullRequestNumber: 42, headBranch: 'feat/w26', headSha },
                requesterAccountId: single.owner.id,
                requestId: randomUUID(),
                authentication: { authenticationAuthority: 'present_user' },
                signal: new AbortController().signal,
                fetchProvider: mockFetch,
            }));

            const n5 = await measureTxAndSqlTelemetry('findPreview-N5', () => readHostedNativePreviewsForRepository({
                serverId,
                projectSourceId: multi.source.id,
                repository: multi.previewRepository,
                findPreview: { pullRequestNumber: 42, headBranch: 'feat/w26', headSha },
                requesterAccountId: multi.owner.id,
                requestId: randomUUID(),
                authentication: { authenticationAuthority: 'present_user' },
                signal: new AbortController().signal,
                fetchProvider: mockFetch,
            }));

            expect(n1.result.nativePreviews).toHaveLength(1);
            expect(n5.result.nativePreviews).toHaveLength(5);
            for (const env of multi.environments) {
                expect(authHeadersSeen.get(env.providerResourceId)).toBe('Bearer vercel-secret-n5');
            }

            // Strictly sequential interactive transaction operations.
            expect(n1.maxConcurrentTxOps, JSON.stringify(n1.overlaps)).toBe(1);
            expect(n5.maxConcurrentTxOps, JSON.stringify(n5.overlaps)).toBe(1);

            // Eliminates N+1 DeploymentEnvironment / ProjectSource re-reads and duplicate SavedSecretResource opens.
            expect(countTableVerb(n1.summary, 'SELECT', 'DeploymentEnvironment')).toBe(1);
            expect(countTableVerb(n5.summary, 'SELECT', 'DeploymentEnvironment')).toBe(1);
            expect(countTableVerb(n1.summary, 'SELECT', 'ProjectSource')).toBe(1);
            expect(countTableVerb(n5.summary, 'SELECT', 'ProjectSource')).toBe(1);
            expect(countTableVerb(n1.summary, 'SELECT', 'SavedSecretResource')).toBe(1);
            expect(countTableVerb(n5.summary, 'SELECT', 'SavedSecretResource')).toBe(1);
            expect(countTableVerb(n1.summary, 'INSERT', 'HomeAdministrationEvent')).toBe(1);
            expect(countTableVerb(n5.summary, 'INSERT', 'HomeAdministrationEvent')).toBe(1);
            expect(n5.summary.sqlCount).toBe(n1.summary.sqlCount);

            // One batched query opens distinct credentials without mixing their provider tokens.
            const secondSecret = await createHostedSecret(app, single.ownerToken, { value: 'vercel-secret-distinct' });
            const distinctEnv = await createAndLinkHostedEnvironment(app, {
                ownerId: single.owner.id,
                ownerToken: single.ownerToken,
                projectSourceId: single.source.id,
                previewRepository: single.previewRepository,
                name: 'Env distinct secret',
                providerResourceId: 'prj_distinct_second',
                secret: secondSecret,
            });
            authHeadersSeen.clear();
            const distinctRun = await measureTxAndSqlTelemetry('findPreview-distinct-secrets', () => readHostedNativePreviewsForRepository({
                serverId,
                projectSourceId: single.source.id,
                repository: single.previewRepository,
                findPreview: { pullRequestNumber: 42, headBranch: 'feat/w26', headSha },
                requesterAccountId: single.owner.id,
                requestId: randomUUID(),
                authentication: { authenticationAuthority: 'present_user' },
                signal: new AbortController().signal,
                fetchProvider: mockFetch,
            }));
            expect(distinctRun.result.nativePreviews).toHaveLength(2);
            expect(distinctRun.maxConcurrentTxOps, JSON.stringify(distinctRun.overlaps)).toBe(1);
            expect(countTableVerb(distinctRun.summary, 'SELECT', 'DeploymentEnvironment')).toBe(1);
            expect(countTableVerb(distinctRun.summary, 'SELECT', 'ProjectSource')).toBe(1);
            expect(countTableVerb(distinctRun.summary, 'SELECT', 'SavedSecretResource')).toBe(1);
            expect(authHeadersSeen.get(single.environments[0]!.providerResourceId)).toBe('Bearer vercel-secret-n1');
            expect(authHeadersSeen.get(distinctEnv.providerResourceId)).toBe('Bearer vercel-secret-distinct');
        }, { authentication: 'real' });
    });

    it('runs external preview lookups with bounded concurrency 4, preserves deterministic order under reversed latencies, isolates per-candidate failures, and propagates aborts', async () => {
        await withAuthenticatedTestApp(app => {
            registerDeploymentRoutes(app);
            registerSavedSecretResourceRoutes(app);
        }, async app => {
            const fixture = await setupHostedVercelEnvironments(app, {
                label: 'conc',
                count: 6,
                secretValue: 'vercel-secret-conc',
            });

            // Matches SQLite `orderBy: { id: 'desc' }` in `readHostedNativePreviewsForRepository`.
            const orderedEnvs = [...fixture.environments].sort((a, b) => (
                a.environmentId < b.environmentId ? 1 : a.environmentId > b.environmentId ? -1 : 0
            ));
            const failingEnv = orderedEnvs[2]!;
            const delayByProjectId = new Map<string, number>([
                [orderedEnvs[0]!.providerResourceId, 160],
                [orderedEnvs[1]!.providerResourceId, 125],
                [orderedEnvs[2]!.providerResourceId, 90],
                [orderedEnvs[3]!.providerResourceId, 55],
                [orderedEnvs[4]!.providerResourceId, 35],
                [orderedEnvs[5]!.providerResourceId, 15],
            ]);

            let inFlight = 0;
            let peakInFlight = 0;
            const completionOrder: string[] = [];

            const { nativePreviews: results } = await readHostedNativePreviewsForRepository({
                serverId,
                projectSourceId: fixture.source.id,
                repository: fixture.previewRepository,
                findPreview: { pullRequestNumber: 42, headBranch: 'feat/w26-conc', headSha },
                requesterAccountId: fixture.owner.id,
                requestId: randomUUID(),
                authentication: { authenticationAuthority: 'present_user' },
                signal: new AbortController().signal,
                fetchProvider: async (url, init) => {
                    const projectId = new URL(String(url)).searchParams.get('projectId')!;
                    inFlight += 1;
                    if (inFlight > peakInFlight) peakInFlight = inFlight;
                    try {
                        await abortableDelay(delayByProjectId.get(projectId) ?? 10, init?.signal);
                    } finally {
                        inFlight -= 1;
                    }
                    completionOrder.push(projectId);
                    if (projectId === failingEnv.providerResourceId) {
                        return new Response(JSON.stringify({
                            error: { code: 'forbidden', message: 'Forbidden' },
                        }), { status: 403 });
                    }
                    return new Response(JSON.stringify({
                        deployments: [{
                            uid: `dpl_${projectId}`,
                            url: `${projectId}.vercel.app`,
                            readyState: 'READY',
                            target: 'preview',
                            meta: { githubPrId: '42', githubCommitSha: headSha },
                        }],
                    }), { status: 200 });
                },
            });

            expect(peakInFlight).toBeGreaterThanOrEqual(4);
            expect(peakInFlight).toBeLessThanOrEqual(4);
            expect(completionOrder.indexOf(orderedEnvs[3]!.providerResourceId))
                .toBeLessThan(completionOrder.indexOf(orderedEnvs[0]!.providerResourceId));

            expect(results.map(r => r.environmentId)).toEqual(orderedEnvs.map(e => e.environmentId));
            expect(results.map(r => r.targetLinkId)).toEqual(orderedEnvs.map(e => e.targetLinkId));

            for (const [index, env] of orderedEnvs.entries()) {
                const entry = results[index]!;
                if (index === 2) {
                    expect(entry).toMatchObject({
                        environmentId: env.environmentId,
                        targetLinkId: env.targetLinkId,
                        failure: {
                            ok: false,
                            errorCode: 'deployment_platform_key_refused',
                            error: 'deployment_platform_key_refused',
                        },
                    });
                    expect('result' in entry).toBe(false);
                } else {
                    expect(entry).toEqual({
                        environmentId: env.environmentId,
                        targetLinkId: env.targetLinkId,
                        result: {
                            v: 1,
                            kind: 'matched',
                            providerDeploymentId: `dpl_${env.providerResourceId}`,
                            url: `https://${env.providerResourceId}.vercel.app`,
                            state: 'succeeded',
                        },
                    });
                }
            }

            // Caller AbortSignal cancellation propagates rather than being downgraded to a candidate failure.
            const abortController = new AbortController();
            await expect(readHostedNativePreviewsForRepository({
                serverId,
                projectSourceId: fixture.source.id,
                repository: fixture.previewRepository,
                findPreview: { pullRequestNumber: 42, headBranch: 'feat/w26-abort', headSha },
                requesterAccountId: fixture.owner.id,
                requestId: randomUUID(),
                authentication: { authenticationAuthority: 'present_user' },
                signal: abortController.signal,
                fetchProvider: async (_url, init) => {
                    abortController.abort(new Error('caller_cancelled'));
                    await abortableDelay(200, init?.signal);
                    return new Response(JSON.stringify({ deployments: [] }), { status: 200 });
                },
            })).rejects.toThrow();
        }, { authentication: 'real' });
    });

    it('preserves exact security refusal parity for wrong-owner, non-present-user, wrong-server, and non-standard environments', async () => {
        await withAuthenticatedTestApp(app => {
            registerDeploymentRoutes(app);
            registerSavedSecretResourceRoutes(app);
        }, async app => {
            const outsider = await db.account.create({ data: { encryptionMode: 'plain' } });
            const outsiderToken = await createAccountTokenForTests(outsider.id, { kind: 'account', authority: 'present_user' });
            const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
            const ownerToken = await createAccountTokenForTests(owner.id, { kind: 'account', authority: 'present_user' });
            await db.userRelationship.createMany({
                data: [
                    { fromUserId: owner.id, toUserId: outsider.id, status: 'friend' },
                    { fromUserId: outsider.id, toUserId: owner.id, status: 'friend' },
                ],
            });

            const { sourceRepository, previewRepository } = makeRepositories(`example/w26-sec-${randomUUID().slice(0, 8)}`);
            const source = await inTx(tx => createProjectSourceInTx(tx, owner.id, {
                serverId,
                requestKey: randomUUID(),
                name: 'Hosted security parity',
                audience: [{ principal: { kind: 'account', accountId: outsider.id }, level: 'view' }],
                repository: sourceRepository,
            }));
            if (!source.ok) throw new Error(source.error);

            const ownerSecret = await createHostedSecret(app, ownerToken, { value: 'owner-vercel-token' });
            const outsiderSecret = await createHostedSecret(app, outsiderToken, { value: 'outsider-vercel-token' });

            const validEnv = await createAndLinkHostedEnvironment(app, {
                ownerId: owner.id,
                ownerToken,
                projectSourceId: source.source.id,
                previewRepository,
                name: 'Valid standard',
                providerResourceId: 'prj_sec_valid',
                secret: ownerSecret,
            });
            const previewPurposeEnv = await createAndLinkHostedEnvironment(app, {
                ownerId: owner.id,
                ownerToken,
                projectSourceId: source.source.id,
                previewRepository,
                name: 'Preview purpose',
                providerResourceId: 'prj_sec_preview',
                secret: ownerSecret,
            });
            const machineControlledEnv = await createAndLinkHostedEnvironment(app, {
                ownerId: owner.id,
                ownerToken,
                projectSourceId: source.source.id,
                previewRepository,
                name: 'Machine controlled',
                providerResourceId: 'prj_sec_machine',
                secret: ownerSecret,
            });
            const deletedEnv = await createAndLinkHostedEnvironment(app, {
                ownerId: owner.id,
                ownerToken,
                projectSourceId: source.source.id,
                previewRepository,
                name: 'Soft deleted',
                providerResourceId: 'prj_sec_deleted',
                secret: ownerSecret,
            });

            const machine = await db.machine.create({
                data: { id: randomUUID(), accountId: owner.id, metadata: '{}' },
                select: { id: true },
            });
            await db.deploymentEnvironment.update({
                where: { id: previewPurposeEnv.environmentId },
                data: {
                    purpose: 'preview',
                    previewTemplateEnvironmentId: validEnv.environmentId,
                    previewRepositoryId: source.source.id,
                    previewPullRequestId: '42',
                    previewTargetLinkId: validEnv.targetLinkId,
                },
            });
            await db.deploymentEnvironment.update({
                where: { id: machineControlledEnv.environmentId },
                data: { controllerMachineId: machine.id },
            });
            await db.deploymentEnvironment.update({
                where: { id: deletedEnv.environmentId },
                data: { deletedAt: new Date() },
            });

            // 1. Non-standard, machine-controlled, and soft-deleted environments are excluded; only the valid hosted standard environment executes.
            const calledProjects: string[] = [];
            const { nativePreviews: validOnly } = await readHostedNativePreviewsForRepository({
                serverId,
                projectSourceId: source.source.id,
                repository: previewRepository,
                findPreview: { pullRequestNumber: 42, headBranch: 'feat/w26-sec', headSha },
                requesterAccountId: owner.id,
                requestId: randomUUID(),
                authentication: { authenticationAuthority: 'present_user' },
                signal: new AbortController().signal,
                fetchProvider: async (url) => {
                    const projectId = new URL(String(url)).searchParams.get('projectId')!;
                    calledProjects.push(projectId);
                    return new Response(JSON.stringify({ deployments: [] }), { status: 200 });
                },
            });
            expect(calledProjects).toEqual(['prj_sec_valid']);
            expect(validOnly).toEqual([{
                environmentId: validEnv.environmentId,
                targetLinkId: validEnv.targetLinkId,
                result: { v: 1, kind: 'unmatched' },
            }]);

            let refusedFetchCalls = 0;
            const refusingFetch: typeof fetch = async () => {
                refusedFetchCalls += 1;
                throw new Error('Provider must not be called for refused requests');
            };

            // 2. Non-present_user authentication is refused with 0 provider calls.
            const { nativePreviews: automated } = await readHostedNativePreviewsForRepository({
                serverId,
                projectSourceId: source.source.id,
                repository: previewRepository,
                findPreview: { pullRequestNumber: 42, headBranch: 'feat/w26-sec', headSha },
                requesterAccountId: owner.id,
                requestId: randomUUID(),
                authentication: { authenticationAuthority: 'account_automation' },
                signal: new AbortController().signal,
                fetchProvider: refusingFetch,
            });
            expect(automated).toEqual([]);
            expect(refusedFetchCalls).toBe(0);

            // 3. Mismatched serverId is refused with 0 provider calls.
            const { nativePreviews: wrongServer } = await readHostedNativePreviewsForRepository({
                serverId: `srv_${'f'.repeat(32)}`,
                projectSourceId: source.source.id,
                repository: previewRepository,
                findPreview: { pullRequestNumber: 42, headBranch: 'feat/w26-sec', headSha },
                requesterAccountId: owner.id,
                requestId: randomUUID(),
                authentication: { authenticationAuthority: 'present_user' },
                signal: new AbortController().signal,
                fetchProvider: refusingFetch,
            });
            expect(wrongServer).toEqual([]);
            expect(refusedFetchCalls).toBe(0);

            // 4. Shared non-owner requester is refused by canAdmitHostedDeployment even when granted read access
            // to both the ProjectSource and the target-link Artifact with a link principal referencing their own secret.
            const linkRow = await db.deploymentTargetLink.findUniqueOrThrow({
                where: { id: validEnv.targetLinkId },
                select: { contentArtifactId: true },
            });
            if (linkRow.contentArtifactId === null) throw new Error('Expected live Target Link content');
            await db.artifactGrant.create({
                data: {
                    artifactId: linkRow.contentArtifactId,
                    principalKind: 'account',
                    accountId: outsider.id,
                    accessLevel: 'view',
                    createdByAccountId: owner.id,
                },
            });
            await db.artifact.update({
                where: { id: linkRow.contentArtifactId },
                data: {
                    body: privacyKit.decodeBase64(encodePlainArtifactStoredContent({
                        body: JSON.stringify({
                            ...validEnv.linkContent,
                            credentialPrincipal: {
                                ...validEnv.linkContent.credentialPrincipal,
                                accountId: outsider.id,
                                target: {
                                    kind: 'hosted',
                                    hostedCredential: {
                                        resourceId: outsiderSecret.resourceId,
                                        resourceRevision: outsiderSecret.revision,
                                    },
                                },
                            },
                        }),
                    })),
                },
            });

            const { nativePreviews: wrongOwner } = await readHostedNativePreviewsForRepository({
                serverId,
                projectSourceId: source.source.id,
                repository: previewRepository,
                findPreview: { pullRequestNumber: 42, headBranch: 'feat/w26-sec', headSha },
                requesterAccountId: outsider.id,
                requestId: randomUUID(),
                authentication: { authenticationAuthority: 'present_user' },
                signal: new AbortController().signal,
                fetchProvider: refusingFetch,
            });
            expect(wrongOwner).toEqual([]);
            expect(refusedFetchCalls).toBe(0);
        }, { authentication: 'real' });
    });
});
