import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readdir, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { createActionExecuteFailureError } from '@happier-dev/protocol/actions/actionExecutionResult';
import { DeploymentOwnServerContentV1Schema, OwnServerDeploymentInputBasisV1Schema, type OwnServerDeploymentSourceV1 } from '@happier-dev/deployments/contracts/v1';
import { createDeploymentEnvironmentDetailV1, createDeploymentReceiptDetailV1 } from '@happier-dev/deployments/testing/v1';
import { createDeploymentReceiptHeaderV1 } from '@happier-dev/protocol/testing/deploymentHeaderFixturesV1';
import { configuration } from '@/configuration';
import { addServerProfile, adoptServerProfileHomeConnectionDescriptor } from '@/server/serverProfiles';
import * as installationStore from '@/daemon/identity/store';
import { computeWorkspaceSyncRootFingerprint } from '@/workspaces/sync/workspaceSyncRootIdentity';
import { writeProtectedLocalStateFileAtomic } from '@/utils/fs/protectedLocalState';
import { readMachineSecretGrantTestSeedForIdentity } from '@/deployments/secrets/machineSecretGrant.testkit';
import { resolveDeploymentSourcePathForHost, resolveOwnServerDeploymentIdentityForHost } from './paths';
import { createOwnServerSourceRetention } from './releaseRetention';
import { createOwnServerDeploymentRuntimeForHost } from './ownServerDeploymentHostRuntime';
import { resolveOwnServerImageArchivePathForHost } from './releaseProvenance';
import { createOwnServerDockerBoundary } from './ownServerDeployment.testkit';
import type { OwnServerDeploymentReceipt, OwnServerDeploymentRequest, OwnServerDeploymentTargetHostInput } from './ownServerDeploymentTarget';

const delay = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));

const manifestFile = (relativePath: string, bytes: string) => ({
    kind: 'file' as const,
    relativePath,
    sizeBytes: Buffer.byteLength(bytes),
    executable: false,
    digest: `sha256:${createHash('sha256').update(bytes).digest('hex')}`,
});

function createRetentionRecords() {
    const environment = createDeploymentEnvironmentDetailV1();
    environment.content.retainPreviousDeployments = 0;
    const link = environment.targetLinks[0].targetLink;
    const baseReceipt = createDeploymentReceiptDetailV1();
    const receipt: OwnServerDeploymentReceipt = {
        ...baseReceipt,
        deployment: {
            ...createDeploymentReceiptHeaderV1({
                ...baseReceipt.deployment,
                environmentId: environment.environment.id,
                targetLinkId: link.id,
                acceptedExecution: {
                    v: 1,
                    controller: { machineId: 'machine-a', installationId: 'installation-a' },
                    builder: { machineId: 'machine-a', installationId: 'installation-a' },
                },
            }),
            contentArtifactId: baseReceipt.deployment.contentArtifactId,
        },
        content: DeploymentOwnServerContentV1Schema.parse(baseReceipt.content),
    };
    const approvedInputBasis = OwnServerDeploymentInputBasisV1Schema.parse({
        v: 1,
        environmentId: environment.environment.id,
        environmentRevision: environment.environment.revision,
        targetLinkId: link.id,
        targetLinkRevision: link.revision,
        sourceIntent: receipt.content.sourceIntent,
        manifestFingerprint: 'manifest',
        configInputDigests: [],
        physicalProjectName: 'project',
        toolVersion: '2.40.1',
        services: ['app'],
        profiles: [],
        bindings: [],
        images: receipt.content.images,
        ownServer: environment.content.ownServer,
        members: link.members.map(({ machineId, installationId }) => ({ machineId, installationId })),
    });
    return { environment, link, receipt, approvedInputBasis };
}

function makeCurrentReceipt(
    template: OwnServerDeploymentReceipt,
    environmentId: string,
    targetLinkId: string,
    deploymentId: string,
    requestedAtMs: number,
): OwnServerDeploymentReceipt {
    const current = structuredClone(template);
    current.deployment = {
        ...current.deployment,
        id: deploymentId,
        environmentId,
        targetLinkId,
        requestedAtMs,
        state: 'succeeded',
    };
    current.content.machineResults = current.content.machineResults.map(row => ({
        ...row,
        currentDeploymentId: deploymentId,
    }));
    return current;
}

function makeExpiredReceipt(
    template: OwnServerDeploymentReceipt,
    environmentId: string,
    targetLinkId: string,
    approvedInputBasis: ReturnType<typeof createRetentionRecords>['approvedInputBasis'],
    deploymentId: string,
    requestedAtMs: number,
): OwnServerDeploymentReceipt {
    const row = structuredClone(template);
    row.deployment = {
        ...row.deployment,
        id: deploymentId,
        environmentId,
        targetLinkId,
        requestedAtMs,
        state: 'succeeded',
    };
    row.content.images = [];
    row.content.machineResults = [];
    row.content.ownServer = { approvedInputBasis };
    return row;
}

function buildRetentionRequest(
    environment: ReturnType<typeof createRetentionRecords>['environment'],
    link: ReturnType<typeof createRetentionRecords>['link'],
    receipt: OwnServerDeploymentReceipt,
    signal?: AbortSignal,
): OwnServerDeploymentRequest {
    return {
        actionId: 'deployments.deploy',
        input: {
            serverId: 'home',
            environmentId: environment.environment.id,
            targetLinkId: link.id,
            expectedRevision: environment.environment.revision,
            expectedTargetLinkRevision: link.revision,
            requestKey: receipt.deployment.requestKey,
            contentArtifactId: receipt.deployment.contentArtifactId,
            contentHeaderVersion: receipt.deployment.contentHeaderVersion,
            contentBodyVersion: receipt.deployment.contentBodyVersion,
        },
        receipt: {
            ok: true,
            environmentId: environment.environment.id,
            revision: environment.environment.revision,
            deploymentId: receipt.deployment.id,
            deploymentRevision: receipt.deployment.revision,
            state: 'succeeded',
        },
        context: {
            operationAcceptance: { operationId: receipt.deployment.actionOperationId, accept() {} },
            ...(signal ? { signal } : {}),
        },
    };
}

async function withRetentionHarness<T>(
    run: (ctx: Readonly<{
        root: string;
        environment: ReturnType<typeof createRetentionRecords>['environment'];
        link: ReturnType<typeof createRetentionRecords>['link'];
        template: OwnServerDeploymentReceipt;
        approvedInputBasis: ReturnType<typeof createRetentionRecords>['approvedInputBasis'];
        identity: Awaited<ReturnType<typeof resolveOwnServerDeploymentIdentityForHost>>;
        progressPath: string;
        credentials: { token: string; encryption: null };
        baseRuntime: OwnServerDeploymentTargetHostInput['runtime'];
    }>) => Promise<T>,
): Promise<T> {
    const root = await mkdtemp(join(tmpdir(), 'happier-w26-retention-'));
    const originalHome = Object.getOwnPropertyDescriptor(configuration, 'happyHomeDir')!;
    const originalSettingsFile = Object.getOwnPropertyDescriptor(configuration, 'settingsFile')!;
    const { environment, link, receipt: template, approvedInputBasis } = createRetentionRecords();
    try {
        await createOwnServerDockerBoundary(join(root, 'tools'));
        vi.stubEnv('PATH', `${join(root, 'tools')}${delimiter}${process.env.PATH ?? ''}`);
        Object.defineProperty(configuration, 'happyHomeDir', { configurable: true, value: root });
        Object.defineProperty(configuration, 'settingsFile', { configurable: true, value: join(root, 'settings.json') });
        const profile = await addServerProfile({ name: 'home', serverUrl: 'https://home.test', webappUrl: 'https://home.test' });
        await adoptServerProfileHomeConnectionDescriptor({
            expectedProfileId: profile.id,
            observation: 'exact',
            descriptor: {
                v: 1,
                homeServerIdentityId: 'srv_retention_w26',
                canonicalServerUrl: profile.serverUrl,
                revision: 1,
                endpoints: [{ kind: 'https', url: profile.serverUrl }],
            },
        });
        vi.spyOn(installationStore, 'readOrCreateInstallationXWingSeed').mockImplementation(readMachineSecretGrantTestSeedForIdentity);
        vi.spyOn(installationStore, 'readInstallationIdentityIfExistsSync').mockReturnValue({
            version: 1,
            createdAt: 1,
            installationId: 'installation-a',
            publicKey: 'installed-public-key',
            privateKey: 'unused-by-retention',
        });
        const identity = await resolveOwnServerDeploymentIdentityForHost({
            happierHomeDir: root,
            serverId: 'home',
            environmentId: environment.environment.id,
        });
        await mkdir(join(identity.deploymentRoot, identity.environmentInstanceId), { recursive: true, mode: 0o700 });
        const progressPath = join(identity.deploymentRoot, identity.environmentInstanceId, '.release-retention', 'progress.json');
        const credentials = { token: 'unused-by-retention', encryption: null };
        const baseRuntime = createOwnServerDeploymentRuntimeForHost({
            credentials,
            serverId: 'home',
            serverHttpBaseUrl: 'https://home.test',
            machineId: 'machine-a',
            resolveRequesterIdentity: async () => ({ kind: 'unknown', reason: 'requester_authority_unavailable' } as const),
            async acquirePluginRuntimeRegistryLease() {
                throw new Error('Retention has no plugin/source/secret acquisition');
            },
        });
        return await run({
            root,
            environment,
            link,
            template,
            approvedInputBasis,
            identity,
            progressPath,
            credentials,
            baseRuntime,
        });
    } finally {
        vi.restoreAllMocks();
        vi.unstubAllEnvs();
        Object.defineProperty(configuration, 'happyHomeDir', originalHome);
        Object.defineProperty(configuration, 'settingsFile', originalSettingsFile);
        await rm(root, { recursive: true, force: true });
    }
}

describe('releaseRetention bounded concurrency (W26-5)', () => {
    it('parallelizes pendingByTime range reads and uncoveredOrigins receipt+range reads with bounded concurrency 4 and preserves exact archive retention decisions', async () => {
        await withRetentionHarness(async ({ environment, link, template, approvedInputBasis, identity, progressPath, credentials, baseRuntime }) => {
            const current = makeCurrentReceipt(template, environment.environment.id, link.id, 'release-current', 1000);
            link.activeDeploymentId = current.deployment.id;

            const originReceipts: OwnServerDeploymentReceipt[] = [];
            const pendingReceipts: OwnServerDeploymentReceipt[] = [];
            const archivePathByOrigin = new Map<string, string>();
            const image = current.content.images[0]!;

            for (let i = 0; i < 6; i++) {
                const originId = `origin-${i}`;
                const origin = makeExpiredReceipt(template, environment.environment.id, link.id, approvedInputBasis, originId, 10 + i * 10);
                originReceipts.push(origin);

                const sha256 = createHash('sha256').update(originId).digest('hex');
                const archiveLocation = resolveOwnServerImageArchivePathForHost({ ...identity, deploymentId: originId }, sha256);
                await mkdir(archiveLocation.rootPath, { recursive: true, mode: 0o700 });
                await writeFile(archiveLocation.path, originId);
                archivePathByOrigin.set(originId, archiveLocation.path);

                const pending = makeExpiredReceipt(template, environment.environment.id, link.id, approvedInputBasis, `pending-${i}`, 100 + i * 10);
                pending.content.ownServer = {
                    approvedInputBasis,
                    imageArchives: [{
                        sha256,
                        image,
                        sizeBytes: originId.length,
                        holder: {
                            ...archiveLocation,
                            serverId: identity.homeServerIdentityId,
                            machineId: 'machine-a',
                            installationId: 'installation-a',
                        },
                    }],
                };
                pendingReceipts.push(pending);
            }

            await writeProtectedLocalStateFileAtomic(progressPath, JSON.stringify({
                v: 1,
                installationId: 'installation-a',
                lineage: [link.id],
                retainPrevious: 0,
                throughRequestedAtMs: 500,
                outstanding: pendingReceipts.map(row => ({ id: row.deployment.id, requestedAtMs: row.deployment.requestedAtMs })),
            }));

            const allHistory = [current, ...pendingReceipts, ...originReceipts];
            const originById = new Map(originReceipts.map(row => [row.deployment.id, row]));
            const liveOriginIds = new Set(['origin-0']);

            let pendingRangeInFlight = 0;
            let pendingRangePeakInFlight = 0;
            let originReceiptInFlight = 0;
            let originReceiptPeakInFlight = 0;
            let originRangeInFlight = 0;
            let originRangePeakInFlight = 0;
            let originDuplicateBodyReads = 0;

            const host: OwnServerDeploymentTargetHostInput = {
                credentials,
                serverId: 'home',
                serverHttpBaseUrl: 'https://home.test',
                machineId: 'machine-a',
                async readEnvironment() { return structuredClone(environment); },
                async readReceipt(request) {
                    const origin = originById.get(request.deploymentId);
                    if (origin) {
                        originReceiptInFlight += 1;
                        if (originReceiptInFlight > originReceiptPeakInFlight) originReceiptPeakInFlight = originReceiptInFlight;
                        try {
                            await delay(35);
                            return structuredClone(origin);
                        } finally {
                            originReceiptInFlight -= 1;
                        }
                    }
                    return structuredClone(current);
                },
                async readRetentionHeaders() {
                    return structuredClone({ environment: environment.environment, deployment: current.deployment, link });
                },
                async *readBuildHistory(request) {
                    const { requestedAtFromMs, requestedAtToMs } = request.requestedAt ?? {};
                    const isPendingRange = requestedAtToMs !== undefined && requestedAtFromMs !== undefined && requestedAtFromMs >= 100 && requestedAtFromMs < 500;
                    const isOriginRange = requestedAtToMs !== undefined && requestedAtFromMs !== undefined && requestedAtFromMs < 100;
                    if (isPendingRange) {
                        pendingRangeInFlight += 1;
                        if (pendingRangeInFlight > pendingRangePeakInFlight) pendingRangePeakInFlight = pendingRangeInFlight;
                    }
                    if (isOriginRange) {
                        originRangeInFlight += 1;
                        if (originRangeInFlight > originRangePeakInFlight) originRangePeakInFlight = originRangeInFlight;
                    }
                    try {
                        if (isPendingRange || isOriginRange) await delay(35);
                        const selected = allHistory.filter(({ deployment: { requestedAtMs } }) =>
                            (requestedAtFromMs === undefined || requestedAtMs >= requestedAtFromMs)
                            && (requestedAtToMs === undefined || requestedAtMs < requestedAtToMs));
                        if (request.liveReferences) {
                            for (const { deployment: { id } } of selected) {
                                request.liveReferences.coveredIds?.add(id);
                                if (liveOriginIds.has(id)) request.liveReferences.ids.add(id);
                            }
                            request.liveReferences.complete = true;
                        }
                        for (const row of selected) {
                            if (request.skip?.(row.deployment)) continue;
                            if (isOriginRange && row.deployment.id.startsWith('origin-')) originDuplicateBodyReads += 1;
                            yield structuredClone(row);
                        }
                    } finally {
                        if (isPendingRange) pendingRangeInFlight -= 1;
                        if (isOriginRange) originRangeInFlight -= 1;
                    }
                },
                async writeTransition() { throw new Error('Terminal retention has no receipt writer'); },
                runtime: baseRuntime,
            };

            const retention = createOwnServerSourceRetention(host);
            const request = buildRetentionRequest(environment, link, current);
            const result = await retention.retain({
                request,
                machineId: 'machine-a',
                installationId: 'installation-a',
                settledTargetLinkRevision: link.revision,
                settledDeploymentRevision: current.deployment.revision,
                activeDeploymentId: current.deployment.id,
            });

            expect(result).toMatchObject({ ok: true });
            expect(result.nativeCleanupWarnings).toBeUndefined();
            // RED on HEAD (peak === 1); GREEN with bounded concurrency 4.
            expect(pendingRangePeakInFlight).toBe(4);
            expect(originReceiptPeakInFlight).toBe(4);
            expect(originRangePeakInFlight).toBe(4);
            // Origin receipts fetched via readReceipt must remain skipped during readBuildHistory.
            expect(originDuplicateBodyReads).toBe(0);

            // Live-referenced origin-0 archive stays intact; retired origin-1..5 archives are deleted.
            await expect(readFile(archivePathByOrigin.get('origin-0')!, 'utf8')).resolves.toBe('origin-0');
            for (let i = 1; i < 6; i++) {
                await expect(readFile(archivePathByOrigin.get(`origin-${i}`)!)).rejects.toMatchObject({ code: 'ENOENT' });
            }

            const savedProgress = JSON.parse(await readFile(progressPath, 'utf8')) as { outstanding: Array<{ id: string }> };
            expect(savedProgress.outstanding.map(entry => entry.id).sort()).toEqual(['pending-0', 'release-current']);
        });
    });

    it('parallelizes sources and logs filesystem prunes with bounded concurrency 4 and preserves deterministic kept aggregation', async () => {
        // Phase 1: 6 expired build sources (1 with modified runtime file that must be kept).
        await withRetentionHarness(async ({ environment, link, template, approvedInputBasis, identity, progressPath, credentials, baseRuntime }) => {
            const current = makeCurrentReceipt(template, environment.environment.id, link.id, 'release-current', 1000);
            link.activeDeploymentId = current.deployment.id;

            const sourceReceipts: OwnServerDeploymentReceipt[] = [];
            const sourceRoots = new Map<string, string>();
            for (let i = 0; i < 6; i++) {
                const deploymentId = `src-${i}`;
                const sourceRoot = resolveDeploymentSourcePathForHost({
                    deploymentRoot: identity.deploymentRoot,
                    environmentInstanceId: identity.environmentInstanceId,
                    deploymentId,
                    materializationRole: 'build',
                });
                await mkdir(sourceRoot, { recursive: true, mode: 0o700 });
                await writeFile(join(sourceRoot, 'app.txt'), 'source');
                const entries = [manifestFile('app.txt', 'source')];
                if (i === 2) {
                    await writeFile(join(sourceRoot, 'data.sqlite'), 'source');
                    entries.push(manifestFile('data.sqlite', 'source'));
                }
                const rootFingerprint = await computeWorkspaceSyncRootFingerprint(await realpath(sourceRoot));
                if (i === 2) {
                    await writeFile(join(sourceRoot, 'data.sqlite'), 'modified-runtime-bytes');
                }
                const source: OwnServerDeploymentSourceV1 = {
                    machineId: 'machine-a',
                    installationId: 'installation-a',
                    deploymentId,
                    role: 'build',
                    rootFingerprint,
                    manifestFingerprint: 'manifest',
                    sharedBinds: [],
                    manifestEntries: entries,
                };
                const row = makeExpiredReceipt(template, environment.environment.id, link.id, approvedInputBasis, deploymentId, 10 + i);
                row.content.ownServer = { approvedInputBasis, sources: [source] };
                sourceReceipts.push(row);
                sourceRoots.set(deploymentId, sourceRoot);
            }

            let assertInFlight = 0;
            let sourceAssertPeakInFlight = 0;
            const runtime: OwnServerDeploymentTargetHostInput['runtime'] = {
                ...baseRuntime,
                async acquireRetention(req, recheck) {
                    const acquired = await baseRuntime.acquireRetention!(req, recheck);
                    return {
                        ...acquired,
                        async assertCurrent() {
                            await acquired.assertCurrent();
                            assertInFlight += 1;
                            if (assertInFlight > sourceAssertPeakInFlight) sourceAssertPeakInFlight = assertInFlight;
                            try {
                                await delay(35);
                            } finally {
                                assertInFlight -= 1;
                            }
                        },
                    };
                },
            };

            const allHistory = [current, ...sourceReceipts];
            const host: OwnServerDeploymentTargetHostInput = {
                credentials,
                serverId: 'home',
                serverHttpBaseUrl: 'https://home.test',
                machineId: 'machine-a',
                async readEnvironment() { return structuredClone(environment); },
                async readReceipt() { return structuredClone(current); },
                async readRetentionHeaders() {
                    return structuredClone({ environment: environment.environment, deployment: current.deployment, link });
                },
                async *readBuildHistory(request) {
                    if (request.liveReferences) {
                        request.liveReferences.complete = true;
                        for (const { deployment: { id } } of allHistory) request.liveReferences.coveredIds?.add(id);
                    }
                    for (const row of allHistory) {
                        if (!request.skip?.(row.deployment)) yield structuredClone(row);
                    }
                },
                async writeTransition() { throw new Error('Terminal retention has no receipt writer'); },
                runtime,
            };

            const retention = createOwnServerSourceRetention(host);
            const request = buildRetentionRequest(environment, link, current);
            const result = await retention.retain({
                request,
                machineId: 'machine-a',
                installationId: 'installation-a',
                settledTargetLinkRevision: link.revision,
                settledDeploymentRevision: current.deployment.revision,
                activeDeploymentId: current.deployment.id,
            });

            expect(result).toMatchObject({ ok: true });
            // RED on HEAD (peak === 1); GREEN with bounded concurrency 4.
            expect(sourceAssertPeakInFlight).toBe(4);
            for (let i = 0; i < 6; i++) {
                const rootDir = sourceRoots.get(`src-${i}`)!;
                if (i === 2) {
                    await expect(readFile(join(rootDir, 'data.sqlite'), 'utf8')).resolves.toBe('modified-runtime-bytes');
                } else {
                    await expect(readdir(rootDir)).rejects.toMatchObject({ code: 'ENOENT' });
                }
            }
            const savedProgress = JSON.parse(await readFile(progressPath, 'utf8')) as { outstanding: Array<{ id: string }> };
            expect(savedProgress.outstanding.map(entry => entry.id).sort()).toEqual(['release-current', 'src-2']);
        });

        // Phase 2: 6 expired real stage logs + 1 kept symlink stage log.
        await withRetentionHarness(async ({ root, environment, link, template, approvedInputBasis, identity, progressPath, credentials, baseRuntime }) => {
            const current = makeCurrentReceipt(template, environment.environment.id, link.id, 'release-current', 1000);
            link.activeDeploymentId = current.deployment.id;

            const logReceipts: OwnServerDeploymentReceipt[] = [];
            const logRoots = new Map<string, string>();
            for (let i = 0; i < 6; i++) {
                const deploymentId = `log-${i}`;
                const logRoot = resolveDeploymentSourcePathForHost({
                    deploymentRoot: identity.deploymentRoot,
                    environmentInstanceId: identity.environmentInstanceId,
                    deploymentId,
                });
                await mkdir(join(logRoot, '.happier'), { recursive: true, mode: 0o700 });
                await writeFile(join(logRoot, '.happier', 'deploy.log'), `stage-log-${i}`);
                const row = makeExpiredReceipt(template, environment.environment.id, link.id, approvedInputBasis, deploymentId, 10 + i);
                row.content.ownServer = {
                    approvedInputBasis,
                    stageLogs: [{ machineId: 'machine-a', installationId: 'installation-a', relativePath: '.happier/deploy.log' }],
                };
                logReceipts.push(row);
                logRoots.set(deploymentId, logRoot);
            }

            const keptLogId = 'log-kept';
            const keptLogRoot = resolveDeploymentSourcePathForHost({
                deploymentRoot: identity.deploymentRoot,
                environmentInstanceId: identity.environmentInstanceId,
                deploymentId: keptLogId,
            });
            await mkdir(join(keptLogRoot, '.happier'), { recursive: true, mode: 0o700 });
            const externalLog = join(root, 'external-log.txt');
            await writeFile(externalLog, 'foreign-log');
            await symlink(externalLog, join(keptLogRoot, '.happier', 'deploy.log'));
            const keptLogReceipt = makeExpiredReceipt(template, environment.environment.id, link.id, approvedInputBasis, keptLogId, 50);
            keptLogReceipt.content.ownServer = {
                approvedInputBasis,
                stageLogs: [{ machineId: 'machine-a', installationId: 'installation-a', relativePath: '.happier/deploy.log' }],
            };
            logReceipts.push(keptLogReceipt);

            let assertInFlight = 0;
            let logAssertPeakInFlight = 0;
            const runtime: OwnServerDeploymentTargetHostInput['runtime'] = {
                ...baseRuntime,
                async acquireRetention(req, recheck) {
                    const acquired = await baseRuntime.acquireRetention!(req, recheck);
                    return {
                        ...acquired,
                        async assertCurrent() {
                            await acquired.assertCurrent();
                            assertInFlight += 1;
                            if (assertInFlight > logAssertPeakInFlight) logAssertPeakInFlight = assertInFlight;
                            try {
                                await delay(35);
                            } finally {
                                assertInFlight -= 1;
                            }
                        },
                    };
                },
            };

            const allHistory = [current, ...logReceipts];
            const host: OwnServerDeploymentTargetHostInput = {
                credentials,
                serverId: 'home',
                serverHttpBaseUrl: 'https://home.test',
                machineId: 'machine-a',
                async readEnvironment() { return structuredClone(environment); },
                async readReceipt() { return structuredClone(current); },
                async readRetentionHeaders() {
                    return structuredClone({ environment: environment.environment, deployment: current.deployment, link });
                },
                async *readBuildHistory(request) {
                    if (request.liveReferences) {
                        request.liveReferences.complete = true;
                        for (const { deployment: { id } } of allHistory) request.liveReferences.coveredIds?.add(id);
                    }
                    for (const row of allHistory) {
                        if (!request.skip?.(row.deployment)) yield structuredClone(row);
                    }
                },
                async writeTransition() { throw new Error('Terminal retention has no receipt writer'); },
                runtime,
            };

            const retention = createOwnServerSourceRetention(host);
            const request = buildRetentionRequest(environment, link, current);
            const result = await retention.retain({
                request,
                machineId: 'machine-a',
                installationId: 'installation-a',
                settledTargetLinkRevision: link.revision,
                settledDeploymentRevision: current.deployment.revision,
                activeDeploymentId: current.deployment.id,
            });

            expect(result).toMatchObject({ ok: true });
            // RED on HEAD (peak === 1); GREEN with bounded concurrency 4.
            expect(logAssertPeakInFlight).toBe(4);
            for (let i = 0; i < 6; i++) {
                await expect(readdir(logRoots.get(`log-${i}`)!)).rejects.toMatchObject({ code: 'ENOENT' });
            }
            await expect(readFile(join(keptLogRoot, '.happier', 'deploy.log'), 'utf8')).resolves.toBe('foreign-log');
            const savedProgress = JSON.parse(await readFile(progressPath, 'utf8')) as { outstanding: Array<{ id: string }> };
            expect(savedProgress.outstanding.map(entry => entry.id).sort()).toEqual(['log-kept', 'release-current']);
        });
    });

    it('preserves abort and typed error propagation across pendingByTime, uncoveredOrigins, and sources prunes', async () => {
        // Case 1: Abort during pendingByTime stops scheduling remaining ranges and never acquires native runtime.
        await withRetentionHarness(async ({ environment, link, template, approvedInputBasis, progressPath, credentials, baseRuntime }) => {
            const current = makeCurrentReceipt(template, environment.environment.id, link.id, 'release-current', 1000);
            link.activeDeploymentId = current.deployment.id;
            const pendingReceipts = Array.from({ length: 6 }, (_, i) =>
                makeExpiredReceipt(template, environment.environment.id, link.id, approvedInputBasis, `abort-pending-${i}`, 100 + i * 10));

            await writeProtectedLocalStateFileAtomic(progressPath, JSON.stringify({
                v: 1,
                installationId: 'installation-a',
                lineage: [link.id],
                retainPrevious: 0,
                throughRequestedAtMs: 500,
                outstanding: pendingReceipts.map(row => ({ id: row.deployment.id, requestedAtMs: row.deployment.requestedAtMs })),
            }));

            const controller = new AbortController();
            let startedPendingRanges = 0;
            const acquireRetention = vi.fn(baseRuntime.acquireRetention!);

            const host: OwnServerDeploymentTargetHostInput = {
                credentials,
                serverId: 'home',
                serverHttpBaseUrl: 'https://home.test',
                machineId: 'machine-a',
                async readEnvironment() { return structuredClone(environment); },
                async readReceipt() { return structuredClone(current); },
                async readRetentionHeaders() {
                    return structuredClone({ environment: environment.environment, deployment: current.deployment, link });
                },
                async *readBuildHistory(request) {
                    const { requestedAtFromMs, requestedAtToMs } = request.requestedAt ?? {};
                    if (requestedAtToMs !== undefined && requestedAtFromMs !== undefined && requestedAtFromMs >= 100 && requestedAtFromMs < 500) {
                        startedPendingRanges += 1;
                        if (startedPendingRanges === 1) controller.abort(new Error('retention_aborted'));
                        await delay(20);
                    }
                    if (request.liveReferences) {
                        request.liveReferences.complete = true;
                        request.liveReferences.coveredIds?.add(current.deployment.id);
                    }
                    if (requestedAtToMs === undefined && !request.skip?.(current.deployment)) {
                        yield structuredClone(current);
                    }
                },
                async writeTransition() { throw new Error('Terminal retention has no receipt writer'); },
                runtime: { ...baseRuntime, acquireRetention },
            };

            const retention = createOwnServerSourceRetention(host);
            const request = buildRetentionRequest(environment, link, current, controller.signal);
            await expect(retention.retain({
                request,
                machineId: 'machine-a',
                installationId: 'installation-a',
                settledTargetLinkRevision: link.revision,
                settledDeploymentRevision: current.deployment.revision,
                activeDeploymentId: current.deployment.id,
            })).rejects.toThrow('retention_aborted');

            expect(startedPendingRanges).toBeLessThan(6);
            expect(acquireRetention).not.toHaveBeenCalled();
        });

        // Case 2: Typed error during uncoveredOrigins readReceipt propagates unchanged before native acquisition.
        await withRetentionHarness(async ({ environment, link, template, approvedInputBasis, identity, progressPath, credentials, baseRuntime }) => {
            const current = makeCurrentReceipt(template, environment.environment.id, link.id, 'release-current', 1000);
            link.activeDeploymentId = current.deployment.id;
            const image = current.content.images[0]!;
            const pending = makeExpiredReceipt(template, environment.environment.id, link.id, approvedInputBasis, 'pending-with-origins', 200);
            pending.content.ownServer = {
                approvedInputBasis,
                imageArchives: Array.from({ length: 6 }, (_, i) => {
                    const originId = `err-origin-${i}`;
                    const sha256 = createHash('sha256').update(originId).digest('hex');
                    const archiveLocation = resolveOwnServerImageArchivePathForHost({ ...identity, deploymentId: originId }, sha256);
                    return {
                        sha256,
                        image,
                        sizeBytes: originId.length,
                        holder: {
                            ...archiveLocation,
                            serverId: identity.homeServerIdentityId,
                            machineId: 'machine-a',
                            installationId: 'installation-a',
                        },
                    };
                }),
            };

            await writeProtectedLocalStateFileAtomic(progressPath, JSON.stringify({
                v: 1,
                installationId: 'installation-a',
                lineage: [link.id],
                retainPrevious: 0,
                throughRequestedAtMs: 500,
                outstanding: [{ id: pending.deployment.id, requestedAtMs: pending.deployment.requestedAtMs }],
            }));

            const acquireRetention = vi.fn(baseRuntime.acquireRetention!);
            const host: OwnServerDeploymentTargetHostInput = {
                credentials,
                serverId: 'home',
                serverHttpBaseUrl: 'https://home.test',
                machineId: 'machine-a',
                async readEnvironment() { return structuredClone(environment); },
                async readReceipt(request) {
                    if (request.deploymentId === 'err-origin-2') {
                        throw createActionExecuteFailureError({ ok: false, errorCode: 'target_unavailable', error: 'home_unavailable' });
                    }
                    if (request.deploymentId.startsWith('err-origin-')) {
                        await delay(20);
                        return makeExpiredReceipt(template, environment.environment.id, link.id, approvedInputBasis, request.deploymentId, 10);
                    }
                    return structuredClone(current);
                },
                async readRetentionHeaders() {
                    return structuredClone({ environment: environment.environment, deployment: current.deployment, link });
                },
                async *readBuildHistory(request) {
                    const { requestedAtFromMs, requestedAtToMs } = request.requestedAt ?? {};
                    const rows = requestedAtToMs === undefined ? [current]
                        : requestedAtFromMs === 200 ? [pending] : [];
                    if (request.liveReferences) {
                        request.liveReferences.complete = true;
                        for (const { deployment: { id } } of rows) request.liveReferences.coveredIds?.add(id);
                    }
                    for (const row of rows) {
                        if (!request.skip?.(row.deployment)) yield structuredClone(row);
                    }
                },
                async writeTransition() { throw new Error('Terminal retention has no receipt writer'); },
                runtime: { ...baseRuntime, acquireRetention },
            };

            const retention = createOwnServerSourceRetention(host);
            const request = buildRetentionRequest(environment, link, current);
            await expect(retention.retain({
                request,
                machineId: 'machine-a',
                installationId: 'installation-a',
                settledTargetLinkRevision: link.revision,
                settledDeploymentRevision: current.deployment.revision,
                activeDeploymentId: current.deployment.id,
            })).rejects.toMatchObject({ code: 'target_unavailable' });

            expect(acquireRetention).not.toHaveBeenCalled();
        });

        // Case 3: runtime.assertCurrent() conflict during sources prune fails closed and does not write progress.json.
        await withRetentionHarness(async ({ environment, link, template, approvedInputBasis, identity, progressPath, credentials, baseRuntime }) => {
            const current = makeCurrentReceipt(template, environment.environment.id, link.id, 'release-current', 1000);
            link.activeDeploymentId = current.deployment.id;

            const sourceReceipts: OwnServerDeploymentReceipt[] = [];
            for (let i = 0; i < 6; i++) {
                const deploymentId = `conflict-src-${i}`;
                const sourceRoot = resolveDeploymentSourcePathForHost({
                    deploymentRoot: identity.deploymentRoot,
                    environmentInstanceId: identity.environmentInstanceId,
                    deploymentId,
                    materializationRole: 'build',
                });
                await mkdir(sourceRoot, { recursive: true, mode: 0o700 });
                await writeFile(join(sourceRoot, 'app.txt'), 'source');
                const rootFingerprint = await computeWorkspaceSyncRootFingerprint(await realpath(sourceRoot));
                const row = makeExpiredReceipt(template, environment.environment.id, link.id, approvedInputBasis, deploymentId, 10 + i);
                row.content.ownServer = {
                    approvedInputBasis,
                    sources: [{
                        machineId: 'machine-a',
                        installationId: 'installation-a',
                        deploymentId,
                        role: 'build',
                        rootFingerprint,
                        manifestFingerprint: 'manifest',
                        sharedBinds: [],
                        manifestEntries: [manifestFile('app.txt', 'source')],
                    }],
                };
                sourceReceipts.push(row);
            }

            let inSourcesPhase = false;
            let sourceAssertCount = 0;
            const runtime: OwnServerDeploymentTargetHostInput['runtime'] = {
                ...baseRuntime,
                async acquireRetention(req, recheck) {
                    const acquired = await baseRuntime.acquireRetention!(req, recheck);
                    return {
                        ...acquired,
                        nativeIo: {
                            ...acquired.nativeIo,
                            async run(cmd) {
                                const res = await acquired.nativeIo.run(cmd);
                                if (cmd.args.includes('ps') && !cmd.args.includes('--filter')) {
                                    inSourcesPhase = true;
                                }
                                return res;
                            },
                        },
                        async assertCurrent() {
                            await acquired.assertCurrent();
                            if (inSourcesPhase) {
                                sourceAssertCount += 1;
                                if (sourceAssertCount === 2) {
                                    throw createActionExecuteFailureError({ ok: false, errorCode: 'deployment_conflict', error: 'deployment_conflict' });
                                }
                            }
                        },
                    };
                },
            };

            const allHistory = [current, ...sourceReceipts];
            const host: OwnServerDeploymentTargetHostInput = {
                credentials,
                serverId: 'home',
                serverHttpBaseUrl: 'https://home.test',
                machineId: 'machine-a',
                async readEnvironment() { return structuredClone(environment); },
                async readReceipt() { return structuredClone(current); },
                async readRetentionHeaders() {
                    return structuredClone({ environment: environment.environment, deployment: current.deployment, link });
                },
                async *readBuildHistory(request) {
                    if (request.liveReferences) {
                        request.liveReferences.complete = true;
                        for (const { deployment: { id } } of allHistory) request.liveReferences.coveredIds?.add(id);
                    }
                    for (const row of allHistory) {
                        if (!request.skip?.(row.deployment)) yield structuredClone(row);
                    }
                },
                async writeTransition() { throw new Error('Terminal retention has no receipt writer'); },
                runtime,
            };

            const retention = createOwnServerSourceRetention(host);
            const request = buildRetentionRequest(environment, link, current);
            await expect(retention.retain({
                request,
                machineId: 'machine-a',
                installationId: 'installation-a',
                settledTargetLinkRevision: link.revision,
                settledDeploymentRevision: current.deployment.revision,
                activeDeploymentId: current.deployment.id,
            })).rejects.toMatchObject({ code: 'deployment_conflict' });

            await expect(readFile(progressPath)).rejects.toMatchObject({ code: 'ENOENT' });
        });
    });
});
