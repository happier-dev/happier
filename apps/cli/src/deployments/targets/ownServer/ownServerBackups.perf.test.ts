import { afterEach, describe, expect, it, vi } from 'vitest';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import nacl from 'tweetnacl';
import axios from 'axios';
import { RESTIC_RUNTIME_V1, buildResticRequestV1 } from '@happier-dev/deployments';
import {
    DeploymentBackupConfigurationV1Schema,
    DeploymentBackupManifestV1Schema,
    DeploymentEnvironmentContentV1Schema,
    DeploymentOwnServerContentV1Schema,
    OwnServerDeploymentInputBasisV1Schema,
} from '@happier-dev/deployments/contracts/v1';
import { createDeploymentEnvironmentDetailV1, createDeploymentReceiptDetailV1 } from '@happier-dev/deployments/testing/v1';
import { formatSharedSavedSecretRefV1 } from '@happier-dev/protocol/account/settings/savedSecretReferenceV1';
import { configuration as cliConfiguration, reloadConfiguration } from '@/configuration';
import { addServerProfile, adoptServerProfileHomeConnectionDescriptor } from '@/server/serverProfiles';
import { HomeConnectionDescriptorV1Schema } from '@happier-dev/protocol';
import { createEnvKeyScope } from '@/testkit/env/envScope';
import { withTempDir } from '@/testkit/fs/tempDir';
import * as identityStore from '@/daemon/identity/store';
import { sealMachineSecretGrant } from '@/deployments/secrets/machineSecretGrant';
import { machineSecretGrantTestIssuer, machineSecretGrantTestKeys, readMachineSecretGrantTestSeedForIdentity } from '@/deployments/secrets/machineSecretGrant.testkit';
import { createAuthoredAdmittedPluginRuntimeFixture, requireDaemonEntrypoint } from '@/plugins/testkit/admittedRuntime';
import { loadInstalledPlugins } from '@/plugins/discovery/load/installed';
import { projectLoadedPluginContributes } from '@/plugins/projection/registry/fullProjection';
import { createResolvedContributionRegistry } from '@/plugins/projection/registry/createResolvedContributionRegistry';
import { createVaultRepositoryPasswordCustody } from '@/deployments/backups/vaultRepositoryPassword';
import { withNativeBackupRepositoryForHost } from '@/daemon/local/services/launch/nativeResticCommand';
import { createNativeComposeLifecycle } from '@/daemon/local/services/launch/nativeComposeLifecycle';
import { createNativeComposeImageIdentity } from '@/daemon/local/services/launch/nativeComposeImageIdentity';
import { machineNativeEffectAdmission } from '@/daemon/local/services/launch/machineNativeEffectAdmission';
import { createDeploymentBackupEnvironmentForHost, createDeploymentExecEnvPortForHost } from '@/deployments/secrets/deploymentExecEnvPort';
import { createOwnServerNativeRuntime } from './nativeRuntime';
import { resolveOwnServerDeploymentIdentityForHost } from './paths';
import { createOwnServerDeploymentTargetForHost } from './ownServerDeploymentTarget';
import { createOwnServerDeploymentRuntimeForHost } from './ownServerDeploymentHostRuntime';
import { createOwnServerDockerBoundary } from './ownServerDeployment.testkit';
import { nativeRestic0191 } from '@/daemon/local/services/launch/nativeResticRegistry.testkit';
import { archive, database, installRestoreBoundary, snapshot as fixtureSnapshot, sourceManifest } from './nativeRestore.testkit';
import { prepareOwnServerBackupRepositoryOperandsForHost } from './backupDestination';
import { withOwnServerNativeBackup } from './nativeRestore';
import * as exactCommitRelease from './exactCommitRelease';
import { plugin as backupDestinationsPlugin } from '../../../../../../packages/plugins/backup-destinations/src/manifest';

afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
});

const accountId = 'c12345678901234567890';
const jwtToken = `${Buffer.from('{}').toString('base64url')}.${Buffer.from(JSON.stringify({ sub: accountId })).toString('base64url')}.signature`;

async function mountBackupDestinationsPlugin() {
    return createAuthoredAdmittedPluginRuntimeFixture({
        plugins: [{
            manifest: backupDestinationsPlugin.manifest,
            files: {
                [requireDaemonEntrypoint(backupDestinationsPlugin.manifest)]: 'export function activate() {}',
                'package.json': '{"type":"module"}',
            },
            instantiateCommittedModule: () => ({ activate: backupDestinationsPlugin.activate }),
        }],
        async resolveContributes(happyHomeDir) {
            return createResolvedContributionRegistry(projectLoadedPluginContributes({
                loadResult: await loadInstalledPlugins({ happyHomeDir }),
                provenance: 'external',
            }));
        },
    });
}

async function activateComposeServiceForTest(input: Readonly<{
    root: string;
    homeDir: string;
    serverId: string;
    environmentId: string;
    deploymentId: string;
    machineId: string;
    installationId: string;
    service: string;
    composeYaml: string;
    image: Awaited<ReturnType<Awaited<ReturnType<typeof createOwnServerDockerBoundary>>['registerImage']>>;
}>) {
    const identity = await resolveOwnServerDeploymentIdentityForHost({
        happierHomeDir: input.homeDir,
        serverId: input.serverId,
        environmentId: input.environmentId,
    });
    const sourceDir = join(input.root, `activate-${input.deploymentId}`);
    await mkdir(sourceDir, { recursive: true });
    await writeFile(join(sourceDir, 'compose.yaml'), input.composeYaml);
    const signal = new AbortController().signal;
    const runtime = createOwnServerNativeRuntime({ cwd: sourceDir, signal, isCurrent: () => true });
    const source = {
        environmentId: input.environmentId,
        environmentInstanceId: identity.environmentInstanceId,
        deploymentId: input.deploymentId,
        machineId: input.machineId,
        installationId: input.installationId,
        rootPath: sourceDir,
        manifestFingerprint: 'sha256:fixture',
        assertCurrent: async () => {},
        commit: async () => {},
        abort: async () => {},
    };
    const envPort = createDeploymentExecEnvPortForHost({
        source,
        phase: 'runtime',
        signal,
        isCurrent: () => true,
        prepare: async () => ({ env: {}, secretValues: [], refs: [], recheck: async () => {}, dispose: () => {} }),
    });
    const project = createNativeComposeLifecycle({
        kind: 'environmentProject',
        exec: runtime.exec,
        envPort,
        source,
        files: ['compose.yaml'],
        profiles: [],
        services: [input.service],
        sourceKind: 'stored',
        images: [input.image],
        io: runtime.nativeIo,
        settleNative: runtime.settleNative,
    });
    try {
        const render = await project.render({ signal });
        await machineNativeEffectAdmission.run({
            operation: { operationId: `activate-${input.deploymentId}`, kind: 'deployments.deploy', signal },
            keys: render.keys,
            settleNative: project.settleNative,
        }, async context => {
            const activation = await project.activate({ render, context, signal });
            await activation.dispose();
        });
    } finally {
        await project.dispose();
    }
}

describe('ownServer backups performance (Item 1A — Findings #1 & #3)', () => {
    it('repo-only ops (inventory, verify, prune) skip sourcePort.materialize, docker compose config, and ps/inspect', async () => {
        await withTempDir('own-server-backup-repo-only-', async root => {
            const env = createEnvKeyScope(['HAPPIER_HOME_DIR', 'PATH']);
            const mounted = await mountBackupDestinationsPlugin();
            try {
                const toolDirectory = join(root, 'docker');
                const homeDir = join(root, 'home');
                await mkdir(homeDir, { recursive: true });
                env.patch({ HAPPIER_HOME_DIR: homeDir, PATH: `${toolDirectory}:${process.env.PATH ?? ''}` });
                reloadConfiguration();
                const profile = await addServerProfile({ name: 'home', serverUrl: 'https://home.test', webappUrl: 'https://home.test', use: true });
                await adoptServerProfileHomeConnectionDescriptor({
                    expectedProfileId: profile.id,
                    observation: 'exact',
                    descriptor: HomeConnectionDescriptorV1Schema.parse({
                        v: 1,
                        homeServerIdentityId: 'srv_backup_perf',
                        canonicalServerUrl: 'https://home.test',
                        revision: 1,
                        endpoints: [{ kind: 'https', url: 'https://home.test' }],
                    }),
                });
                const serverId = profile.id;

                const docker = await createOwnServerDockerBoundary(toolDirectory);
                await docker.registerRecordedImage('restic', RESTIC_RUNTIME_V1.image, nativeRestic0191);
                const appImage = await docker.registerImage('app', 'perf-1');

                const seed = new Uint8Array(32).fill(71);
                const keyPair = nacl.sign.keyPair.fromSeed(seed);
                const installationId = 'inst-backup-perf';
                const machineId = 'machine-backup-perf';
                vi.spyOn(identityStore, 'readInstallationIdentityIfExistsSync').mockReturnValue({
                    version: 1,
                    installationId,
                    publicKey: Buffer.from(keyPair.publicKey).toString('base64url'),
                    privateKey: Buffer.from(keyPair.secretKey).toString('base64url'),
                    createdAt: 1,
                });
                vi.spyOn(identityStore, 'readOrCreateInstallationXWingSeed').mockImplementation(readMachineSecretGrantTestSeedForIdentity);

                const detail = createDeploymentEnvironmentDetailV1();
                const environmentId = detail.environment.id;
                const targetLink = {
                    ...detail.targetLinks[0]!.targetLink,
                    targetKind: 'ownServer' as const,
                    machines: [machineId],
                    members: [{ machineId, installationId, state: 'active' as const }],
                };
                const occurrenceId = mounted.registry.readPluginOccurrenceId(backupDestinationsPlugin.manifest.id)!;
                const roles = ['repositoryPassword', 'accessKeyId', 'secretAccessKey'] as const;
                const bindings = roles.map(role => ({
                    purpose: 'backupDestination' as const,
                    configKey: 'destination' as const,
                    role,
                    source: { kind: 'secret' as const, ref: formatSharedSavedSecretRefV1(role), resourceRevision: 1 },
                }));
                const grants = await Promise.all(roles.map(async role => sealMachineSecretGrant({
                    issuer: machineSecretGrantTestIssuer,
                    subject: {
                        v: 1,
                        kind: 'secret',
                        machineId,
                        installationId,
                        environmentId,
                        resourceId: role,
                        resourceRevision: 1,
                    },
                    installationXWingPublicKey: (await machineSecretGrantTestKeys(seed)).xWingPublicKey,
                    content: { kind: 'secret', value: `private-${role}` },
                })));

                const composeYaml = `services:\n  app:\n    image: ${appImage.registryReference}\n`;
                const backupConfig = DeploymentBackupConfigurationV1Schema.parse({
                    configRevision: 1,
                    destinationRef: { pluginId: backupDestinationsPlugin.manifest.id, localId: 's3' },
                    occurrenceId,
                    config: { endpoint: 'https://fixture.invalid', bucket: 'backup', prefix: '' },
                    credentialBindings: roles.map(role => ({ purpose: 'backupDestination', configKey: 'destination', role })),
                    sources: [{ kind: 'dump', sourceId: 'database', service: 'app', consistency: 'logical' }],
                    ownership: { environmentId, prefix: environmentId },
                    retention: { kind: 'keepEverything' },
                });

                const sourceIntent = {
                    kind: 'stored' as const,
                    document: composeYaml,
                    composeDigest: `sha256:${createHash('sha256').update(composeYaml).digest('hex')}`,
                    contentRevision: 1,
                    profiles: [] as string[],
                    services: ['app'],
                };
                const images = [appImage];
                const approvedInputBasis = OwnServerDeploymentInputBasisV1Schema.parse({
                    v: 1,
                    environmentId,
                    environmentRevision: detail.environment.revision,
                    targetLinkId: targetLink.id,
                    targetLinkRevision: targetLink.revision,
                    sourceIntent,
                    manifestFingerprint: 'manifest-fp',
                    configInputDigests: [],
                    physicalProjectName: 'happier-perf-project',
                    toolVersion: '2.39.4',
                    services: ['app'],
                    profiles: [],
                    members: [{ machineId, installationId }],
                    bindings,
                    images,
                    health: [{ service: 'app', participates: false }],
                });
                const seedReceipt = createDeploymentReceiptDetailV1();
                const servingReceipt = {
                    ...seedReceipt,
                    deployment: {
                        ...seedReceipt.deployment,
                        environmentId,
                        targetLinkId: targetLink.id,
                        state: 'succeeded' as const,
                    },
                    content: DeploymentOwnServerContentV1Schema.parse({
                        ...seedReceipt.content,
                        sourceIntent,
                        images,
                        services: ['app'],
                        machines: [machineId],
                        buildMachineId: machineId,
                        machineResults: [],
                        ownServer: { approvedInputBasis },
                    }),
                };
                targetLink.activeDeploymentId = servingReceipt.deployment.id;

                const environment = {
                    ...detail,
                    environment: {
                        ...detail.environment,
                        serverId,
                        controllerMachineId: machineId,
                        runtimeTargetLinkId: targetLink.id,
                    },
                    content: DeploymentEnvironmentContentV1Schema.parse({
                        ...detail.content,
                        bindings,
                        backup: backupConfig,
                    }),
                    targetLinks: [{ ...detail.targetLinks[0]!, targetLink }],
                };

                await installRestoreBoundary(root, 'success', { toolDirectory, environmentId });

                // Mock Home HTTP for alert delivery (non-blocking)
                vi.spyOn(axios, 'get').mockResolvedValue({ status: 200, data: { items: [] } } as any);
                vi.spyOn(axios, 'post').mockResolvedValue({ status: 200, data: { id: 'notice-1' } } as any);

                const runtime = createOwnServerDeploymentRuntimeForHost({
                    credentials: { token: jwtToken, encryption: null },
                    resolveRequesterIdentity: async () => ({ kind: 'unknown', reason: 'requester_authority_unavailable' }),
                    serverId,
                    serverHttpBaseUrl: 'https://home.test',
                    machineId,
                    acquirePluginRuntimeRegistryLease: (async () => ({
                        registry: mounted.registry,
                        release: async () => {},
                    })) as never,
                    readEnvironmentSecretLaunchAdmission: async () => ({
                        grants,
                        assertCurrent: async () => {},
                    }),
                });

                const buildHistoryRequests: Array<Parameters<NonNullable<Parameters<typeof createOwnServerDeploymentTargetForHost>[0]['readBuildHistory']>>[0]> = [];
                const target = createOwnServerDeploymentTargetForHost({
                    credentials: { token: jwtToken, encryption: null },
                    serverId,
                    serverHttpBaseUrl: 'https://home.test',
                    machineId,
                    runtime,
                    readEnvironment: async () => environment,
                    readReceipt: async () => servingReceipt,
                    readBuildHistory: async function* (req) { buildHistoryRequests.push(req); },
                    writeTransition: async () => ({
                        ok: true,
                        deploymentId: servingReceipt.deployment.id,
                        deploymentRevision: servingReceipt.deployment.revision + 1,
                        environmentId,
                        revision: environment.environment.revision,
                        state: 'succeeded',
                    }),
                });

                // Activate the serving generation once so BEFORE (which calls project.observeActivated)
                // runs to completion and records exact BEFORE counts on the same workload.
                await activateComposeServiceForTest({
                    root,
                    homeDir,
                    serverId,
                    environmentId,
                    deploymentId: servingReceipt.deployment.id,
                    machineId,
                    installationId,
                    service: 'app',
                    composeYaml,
                    image: appImage,
                });

                // Spy on sourcePort.materialize without altering behavior
                let materializeCalls = 0;
                const origCreatePort = exactCommitRelease.createDeploymentSourceMaterializationPort;
                vi.spyOn(exactCommitRelease, 'createDeploymentSourceMaterializationPort').mockImplementation((...args) => {
                    const port = origCreatePort(...args);
                    return {
                        ...port,
                        materialize: async (...mArgs) => {
                            materializeCalls++;
                            return port.materialize(...mArgs);
                        },
                    };
                });

                const manifest = DeploymentBackupManifestV1Schema.parse({
                    ...sourceManifest,
                    environmentId,
                    snapshot: {
                        ...sourceManifest.snapshot,
                        hostname: `happier-env-${environmentId}`,
                        tags: ['happier', `env:${environmentId}`, 'kind:dump', 'src:database'],
                    },
                });
                const commonInput = {
                    serverId,
                    environmentId,
                    targetLinkId: targetLink.id,
                    deploymentId: servingReceipt.deployment.id,
                    machineId,
                    installationId,
                    expectedRevision: environment.environment.revision,
                    configRevision: 1,
                };
                const baseContext = {
                    surface: 'cli' as const,
                    authority: 'present_user' as const,
                    serverId,
                    runtimeAccountId: accountId,
                    bypassApprovals: true,
                };

                const measure = async (label: string, fn: () => Promise<unknown>) => {
                    const beforeMaterialize = materializeCalls;
                    const beforeInvocations = (await docker.readInvocations()).length;
                    const result = await fn();
                    const afterInvocations = (await docker.readInvocations()).slice(beforeInvocations);
                    const composeConfigCalls = afterInvocations.filter(call => call.args.includes('compose') && call.args.includes('config')).length;
                    const composeObserveCalls = afterInvocations.filter(call =>
                        (call.args[0] === 'ps' || call.args[0] === 'inspect')
                        && call.args.some(arg => arg.includes('com.docker.compose.project'))).length;
                    return {
                        label,
                        result,
                        materializeCalls: materializeCalls - beforeMaterialize,
                        composeConfigCalls,
                        composeObserveCalls,
                    };
                };

                const inv = await measure('inventory', () => target.backup({
                    actionId: 'deployments.backups.inventory',
                    input: commonInput,
                    context: { ...baseContext, actionRequestId: 'perf-inv-1' },
                }));
                expect(inv.result).toMatchObject({ kind: 'inventory', environmentId });
                expect(inv.materializeCalls, 'inventory must skip sourcePort.materialize').toBe(0);
                expect(inv.composeConfigCalls, 'inventory must skip docker compose config').toBe(0);
                expect(inv.composeObserveCalls, 'inventory must skip compose ps/inspect').toBe(0);

                const ver = await measure('verify', () => target.backup({
                    actionId: 'deployments.backups.verify',
                    input: {
                        ...commonInput,
                        backupOperationId: 'op-backup-1',
                        snapshotId: manifest.snapshot.snapshotId,
                        level: 'manifestReadBack',
                    },
                    manifest,
                    context: {
                        ...baseContext,
                        actionRequestId: 'perf-ver-1',
                        operationAcceptance: { actionId: 'deployments.backups.verify', operationId: 'perf-ver-1', accept() {} },
                    },
                }));
                expect(ver.result).toMatchObject({ kind: 'verified', verified: true });
                expect(ver.materializeCalls, 'verify must skip sourcePort.materialize').toBe(0);
                expect(ver.composeConfigCalls, 'verify must skip docker compose config').toBe(0);
                expect(ver.composeObserveCalls, 'verify must skip compose ps/inspect').toBe(0);

                const pru = await measure('prune', () => target.backup({
                    actionId: 'deployments.backups.prune',
                    input: { ...commonInput, retention: backupConfig.retention },
                    verification: { kind: 'verified', level: 'manifestReadBack', manifest },
                    protectedSnapshotIds: [],
                    context: {
                        ...baseContext,
                        actionRequestId: 'perf-pru-1',
                        operationAcceptance: { actionId: 'deployments.backups.prune', operationId: 'perf-pru-1', accept() {} },
                    },
                }));
                expect(pru.result).toMatchObject({ kind: 'noop' });
                expect(pru.materializeCalls, 'prune must skip sourcePort.materialize').toBe(0);
                expect(pru.composeConfigCalls, 'prune must skip docker compose config').toBe(0);
                expect(pru.composeObserveCalls, 'prune must skip compose ps/inspect').toBe(0);
                expect(buildHistoryRequests, 'Keep Everything must skip receipt history').toEqual([]);

                const activeRetention = { kind: 'keep', last: 1 } as const;
                environment.content.backup = { ...backupConfig, retention: activeRetention };
                const activePrune = await measure('prune with retention', () => target.backup({
                    actionId: 'deployments.backups.prune',
                    input: { ...commonInput, retention: activeRetention },
                    verification: { kind: 'verified', level: 'manifestReadBack', manifest },
                    protectedSnapshotIds: [],
                    context: {
                        ...baseContext,
                        actionRequestId: 'perf-pru-2',
                        operationAcceptance: { actionId: 'deployments.backups.prune', operationId: 'perf-pru-2', accept() {} },
                    },
                }));
                expect(activePrune).toMatchObject({ result: { kind: 'noop' }, materializeCalls: 0, composeConfigCalls: 0, composeObserveCalls: 0 });
                expect(buildHistoryRequests, 'Pruning under a retention policy reads only unsettled receipts')
                    .toEqual([expect.objectContaining({ unsettledOnly: true })]);
            } finally {
                env.restore();
                reloadConfiguration();
                await mounted.dispose();
            }
        });
    });

    it('runs prepareDestination and prepareResticRuntime concurrently in withNativeBackupRepositoryForHost', async () => {
        await withTempDir('own-server-backup-parallel-', async root => {
            const env = createEnvKeyScope(['PATH']);
            try {
                const toolDirectory = join(root, 'docker');
                env.patch({ PATH: `${toolDirectory}:${process.env.PATH ?? ''}` });
                const docker = await createOwnServerDockerBoundary(toolDirectory);
                await docker.registerRecordedImage('restic', RESTIC_RUNTIME_V1.image, nativeRestic0191);
                await installRestoreBoundary(root, 'success', { toolDirectory, environmentId: 'env-parallel' });

                const workDir = join(root, 'work');
                await mkdir(workDir, { recursive: true });
                const signal = new AbortController().signal;
                const baseRuntime = createOwnServerNativeRuntime({ cwd: workDir, signal, isCurrent: () => true });

                let inFlight = 0;
                let maxConcurrent = 0;
                const registryReads: string[] = [];
                let imageExports = 0;
                const wrappedIo: typeof baseRuntime.nativeIo = {
                    ...baseRuntime.nativeIo,
                    run: async request => {
                        if (request.args.includes('imagetools')) registryReads.push(request.args.join(' '));
                        if (request.args[0] === 'image' && request.args[1] === 'save') imageExports++;
                        const isResticImageResolve = request.args.some(arg => arg.includes('manifest') || arg.includes('image'));
                        if (isResticImageResolve) {
                            inFlight++;
                            maxConcurrent = Math.max(maxConcurrent, inFlight);
                            await new Promise(resolve => setTimeout(resolve, 25));
                        }
                        try { return await baseRuntime.nativeIo.run(request); }
                        finally { if (isResticImageResolve) inFlight--; }
                    },
                };

                const access = {
                    repository: 's3:https://fixture.invalid/backup/env-parallel',
                    passwordFilePath: '/run/secrets/repository-password',
                    credentialFiles: [],
                    environmentVariableNames: [],
                };
                const read = () => withNativeBackupRepositoryForHost({
                    cwd: workDir,
                    directory: workDir,
                    environmentInstanceId: 'env-inst-parallel',
                    projectName: 'happier-parallel',
                    operation: { operationId: 'op-parallel', kind: 'deployments.backups.inventory', signal },
                    runtime: { ...baseRuntime, nativeIo: wrappedIo },
                    prepareDestination: async () => {
                        inFlight++;
                        maxConcurrent = Math.max(maxConcurrent, inFlight);
                        await new Promise(resolve => setTimeout(resolve, 25));
                        inFlight--;
                        return {
                            execEnv: {
                                prepare: async () => ({
                                    handle: 'h',
                                    dispose: () => {},
                                } as any),
                            },
                            readAccess: () => access,
                        };
                    },
                }, async () => 'done');
                await read();

                expect(maxConcurrent, 'prepareDestination and restic runtime preparation should overlap').toBeGreaterThanOrEqual(2);
                // The pin already names the image: asking its registry again took seconds before every backup operation.
                expect(registryReads).toEqual([]);
                imageExports = 0;
                await read();
                expect(imageExports, 'a later read uses the proof of the same image').toBe(0);
            } finally {
                env.restore();
            }
        });
    });

    it.each([
        { operation: 'read' as const, expected: { requestedBytes: 0 } },
        { operation: 'prune' as const, expected: { requestedBytes: 0, operation: 'prune' } },
    ])('requests scoped Vault access in one HTTP call for $operation', async ({ operation, expected }) => {
        await withTempDir('own-server-vault-ro-', async homeDir => {
            const env = createEnvKeyScope(['HAPPIER_HOME_DIR']);
            const mounted = await mountBackupDestinationsPlugin();
            try {
                env.patch({ HAPPIER_HOME_DIR: homeDir });
                reloadConfiguration();
                const custody = createVaultRepositoryPasswordCustody({
                    homeDir,
                    keyFile: cliConfiguration.deviceLocalSecretKeyFile,
                });
                await custody.readOrCreate(accountId);

                const requests: unknown[] = [];
                vi.stubGlobal('fetch', vi.fn<typeof fetch>(async (_url, init) => {
                    requests.push(JSON.parse(String(init?.body)));
                    return Response.json({
                        endpoint: 'https://s3.us-east-005.backblazeb2.com',
                        region: 'us-east-005',
                        bucket: 'vault-fixture',
                        prefix: `accounts/${accountId}/vault`,
                        accessKeyId: 'scoped-id',
                        secretAccessKey: 'scoped-secret',
                        expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
                        usageBytes: 128,
                        storageBytes: 1024,
                    });
                }));

                const vaultConfig = DeploymentBackupConfigurationV1Schema.parse({
                    configRevision: 1,
                    destinationRef: { pluginId: backupDestinationsPlugin.manifest.id, localId: 'happier-vault' },
                    occurrenceId: mounted.registry.readPluginOccurrenceId(backupDestinationsPlugin.manifest.id)!,
                    config: {},
                    credentialBindings: [],
                    sources: [{ kind: 'dump', sourceId: 'database', service: 'db', consistency: 'logical' }],
                    ownership: { environmentId: 'env-vault', prefix: 'env-vault' },
                    retention: { kind: 'keepEverything' },
                });

                await prepareOwnServerBackupRepositoryOperandsForHost({
                    registry: mounted.registry,
                    configuration: vaultConfig,
                    vaultHost: {
                        credentials: { token: jwtToken, encryption: null, credentialProvenance: 'api_token' },
                        serverHttpBaseUrl: 'https://home.example.test',
                    },
                    context: { runtimeAccountId: accountId },
                    signal: new AbortController().signal,
                    isCurrent: () => true,
                    vaultOperation: operation,
                    preparation: {
                        environmentId: 'env-vault',
                        machineId: 'machine-1',
                        installationId: 'inst-1',
                        installationXWingSeed: new Uint8Array(32).fill(1),
                        bindings: [],
                        grants: [],
                        assertCurrent: async () => {},
                    },
                });

                expect(requests).toEqual([expected]);
            } finally {
                env.restore();
                reloadConfiguration();
                await mounted.dispose();
            }
        });
    });

    it('skips redundant pg_dump --version container preflight during backups.run (withOwnServerNativeBackup)', async () => {
        await withTempDir('own-server-backup-no-version-preflight-', async root => {
            const env = createEnvKeyScope(['PATH']);
            try {
                const toolDirectory = join(root, 'tools');
                env.patch({ PATH: `${toolDirectory}:${process.env.PATH ?? ''}` });
                const docker = await createOwnServerDockerBoundary(toolDirectory);
                await docker.registerRecordedImage('restic', RESTIC_RUNTIME_V1.image, nativeRestic0191);
                const workerImage = await docker.registerImage('worker', 'postgres-perf');

                const sourceDir = join(root, 'source');
                await mkdir(sourceDir, { recursive: true });
                const composePath = join(sourceDir, 'compose.yaml');
                await writeFile(composePath, `services:\n  worker:\n    image: ${workerImage.registryReference}\n`);

                const seed = new Uint8Array(32).fill(77);
                const keyPair = nacl.sign.keyPair.fromSeed(seed);
                const signal = new AbortController().signal;
                const runtime = createOwnServerNativeRuntime({ cwd: sourceDir, signal, isCurrent: () => true });
                const source = {
                    environmentId: 'finite-environment',
                    environmentInstanceId: 'env-inst-no-ver',
                    deploymentId: 'dep-no-ver',
                    machineId: 'machine-1',
                    installationId: 'inst-1',
                    rootPath: sourceDir,
                    manifestFingerprint: 'sha256:fixture',
                    assertCurrent: async () => {},
                    commit: async () => {},
                    abort: async () => {},
                };
                const envPort = createDeploymentExecEnvPortForHost({
                    source,
                    phase: 'runtime',
                    signal,
                    isCurrent: () => true,
                    prepare: async () => ({ env: {}, secretValues: [], refs: [], recheck: async () => {}, dispose: () => {} }),
                });
                const project = createNativeComposeLifecycle({
                    kind: 'environmentProject',
                    exec: runtime.exec,
                    envPort,
                    source,
                    files: ['compose.yaml'],
                    profiles: [],
                    services: ['worker'],
                    sourceKind: 'stored',
                    images: [workerImage],
                    io: runtime.nativeIo,
                    settleNative: runtime.settleNative,
                });
                const render = await project.render({ signal });
                const imageIdentity = createNativeComposeImageIdentity({
                    run: async args => {
                        const result = await runtime.nativeIo.run({
                            command: join(toolDirectory, 'docker'),
                            args,
                            cwd: sourceDir,
                            env: { PATH: `${toolDirectory}:${process.env.PATH ?? ''}` },
                        });
                        return { exitCode: result.exitCode ?? 1, stdout: result.stdout };
                    },
                    directory: async () => root,
                });
                const [runtimeImage] = await imageIdentity.resolveVariants({
                    service: 'restic',
                    reference: RESTIC_RUNTIME_V1.image,
                    platforms: ['linux/amd64'],
                });
                if (!runtimeImage) throw new Error('Expected recorded restic image');
                try {
                    await machineNativeEffectAdmission.run({
                        operation: { operationId: 'op-activate-no-ver', kind: 'deployments.deploy', signal },
                        keys: render.keys,
                        settleNative: project.settleNative,
                    }, async context => {
                        const activation = await project.activate({ render, context, signal });
                        const boundary = await installRestoreBoundary(root, 'success');
                        try {
                            const backupBinding = {
                                purpose: 'backupDestination' as const,
                                configKey: 'destination' as const,
                                role: 'repositoryPassword' as const,
                                source: { kind: 'secret' as const, ref: formatSharedSavedSecretRefV1('repositoryPassword'), resourceRevision: 1 },
                            };
                            const backupGrant = await sealMachineSecretGrant({
                                issuer: machineSecretGrantTestIssuer,
                                subject: {
                                    v: 1,
                                    kind: 'secret',
                                    machineId: 'machine-1',
                                    installationId: 'inst-1',
                                    environmentId: 'finite-environment',
                                    resourceId: 'repositoryPassword',
                                    resourceRevision: 1,
                                },
                                installationXWingPublicKey: (await machineSecretGrantTestKeys(seed)).xWingPublicKey,
                                content: { kind: 'secret', value: 'private-pass' },
                            });
                            const backupEnv = createDeploymentBackupEnvironmentForHost({
                                repository: 's3:https://fixture.invalid/backup',
                                signal,
                                isCurrent: () => true,
                                preparation: {
                                    environmentId: 'finite-environment',
                                    machineId: 'machine-1',
                                    installationId: 'inst-1',
                                    installationXWingSeed: (await machineSecretGrantTestKeys(seed)).xWingSeed,
                                    bindings: [backupBinding],
                                    grants: [backupGrant],
                                    backupDestinationUses: [backupBinding],
                                    backupConfigBaseDir: root,
                                    assertCurrent: async () => {},
                                },
                            });

                            const beforeEvents = (await readFile(boundary.eventsFile, 'utf8')).length;
                            await withOwnServerNativeBackup(
                                {
                                    project,
                                    render,
                                    activation,
                                    context,
                                    io: runtime.nativeIo,
                                    runtimeImage,
                                    ...backupEnv,
                                    readDatabaseUsername: async () => undefined,
                                    retainSource: async () => {},
                                    onStopPending: () => {},
                                },
                                [{ service: 'worker', adapter: 'postgres-v1', database }],
                                async native => {
                                    const req = buildResticRequestV1({
                                        environmentId: 'finite-environment',
                                        access: native.access,
                                        command: { kind: 'backupStdin', sourceId: 'database', filename: 'worker.dump' },
                                    });
                                    const res = await native.executeBackup(req, {
                                        kind: 'dump',
                                        sourceId: 'database',
                                        service: 'worker',
                                        consistency: 'logical',
                                    });
                                    expect(res.kind).toBe('completed');
                                },
                            );

                            const newEvents = (await readFile(boundary.eventsFile, 'utf8'))
                                .slice(beforeEvents)
                                .trim()
                                .split('\n')
                                .filter(Boolean)
                                .map(line => JSON.parse(line) as { kind: string; argv?: string[] });
                            const versionPreflights = newEvents.filter(
                                e => e.kind === 'postgres' && e.argv?.[0] === 'pg_dump' && e.argv.includes('--version'),
                            );
                            const realDumps = newEvents.filter(
                                e => e.kind === 'postgres' && e.argv?.[0] === 'pg_dump' && !e.argv.includes('--version'),
                            );
                            expect(versionPreflights, 'backups.run must not spawn pg_dump --version preflight').toHaveLength(0);
                            expect(realDumps, 'real pg_dump must still execute').toHaveLength(1);
                        } finally {
                            await activation.dispose();
                        }
                    });
                } finally {
                    await project.dispose();
                }
            } finally {
                env.restore();
            }
        });
    });

    it('takes alert delivery off the return path for backups.verify/prune/run without losing notice delivery', async () => {
        await withTempDir('own-server-backup-nonblocking-alerts-', async root => {
            const env = createEnvKeyScope(['HAPPIER_HOME_DIR', 'PATH']);
            const mounted = await mountBackupDestinationsPlugin();
            try {
                const toolDirectory = join(root, 'docker');
                const homeDir = join(root, 'home');
                await mkdir(homeDir, { recursive: true });
                env.patch({ HAPPIER_HOME_DIR: homeDir, PATH: `${toolDirectory}:${process.env.PATH ?? ''}` });
                reloadConfiguration();
                const profile = await addServerProfile({ name: 'home', serverUrl: 'https://home.test', webappUrl: 'https://home.test', use: true });
                await adoptServerProfileHomeConnectionDescriptor({
                    expectedProfileId: profile.id,
                    observation: 'exact',
                    descriptor: HomeConnectionDescriptorV1Schema.parse({
                        v: 1,
                        homeServerIdentityId: 'srv_backup_perf',
                        canonicalServerUrl: 'https://home.test',
                        revision: 1,
                        endpoints: [{ kind: 'https', url: 'https://home.test' }],
                    }),
                });
                const serverId = profile.id;

                const docker = await createOwnServerDockerBoundary(toolDirectory);
                await docker.registerRecordedImage('restic', RESTIC_RUNTIME_V1.image, nativeRestic0191);
                const appImage = await docker.registerImage('app', 'alert-perf');
                const seed = new Uint8Array(32).fill(81);
                const keyPair = nacl.sign.keyPair.fromSeed(seed);
                const installationId = 'inst-alert-perf';
                const machineId = 'machine-alert-perf';
                vi.spyOn(identityStore, 'readInstallationIdentityIfExistsSync').mockReturnValue({
                    version: 1,
                    installationId,
                    publicKey: Buffer.from(keyPair.publicKey).toString('base64url'),
                    privateKey: Buffer.from(keyPair.secretKey).toString('base64url'),
                    createdAt: 1,
                });
                vi.spyOn(identityStore, 'readOrCreateInstallationXWingSeed').mockImplementation(readMachineSecretGrantTestSeedForIdentity);

                const detail = createDeploymentEnvironmentDetailV1();
                const environmentId = detail.environment.id;
                const targetLink = {
                    ...detail.targetLinks[0]!.targetLink,
                    targetKind: 'ownServer' as const,
                    machines: [machineId],
                    members: [{ machineId, installationId, state: 'active' as const }],
                };
                const occurrenceId = mounted.registry.readPluginOccurrenceId(backupDestinationsPlugin.manifest.id)!;
                const roles = ['repositoryPassword', 'accessKeyId', 'secretAccessKey'] as const;
                const bindings = roles.map(role => ({
                    purpose: 'backupDestination' as const,
                    configKey: 'destination' as const,
                    role,
                    source: { kind: 'secret' as const, ref: formatSharedSavedSecretRefV1(role), resourceRevision: 1 },
                }));
                const grants = await Promise.all(roles.map(async role => sealMachineSecretGrant({
                    issuer: machineSecretGrantTestIssuer,
                    subject: {
                        v: 1,
                        kind: 'secret',
                        machineId,
                        installationId,
                        environmentId,
                        resourceId: role,
                        resourceRevision: 1,
                    },
                    installationXWingPublicKey: (await machineSecretGrantTestKeys(seed)).xWingPublicKey,
                    content: { kind: 'secret', value: `private-${role}` },
                })));

                const composeYaml = `services:\n  app:\n    image: ${appImage.registryReference}\n`;
                const backupConfig = DeploymentBackupConfigurationV1Schema.parse({
                    configRevision: 1,
                    destinationRef: { pluginId: backupDestinationsPlugin.manifest.id, localId: 's3' },
                    occurrenceId,
                    config: { endpoint: 'https://fixture.invalid', bucket: 'backup', prefix: '' },
                    credentialBindings: roles.map(role => ({ purpose: 'backupDestination', configKey: 'destination', role })),
                    sources: [{ kind: 'dump', sourceId: 'database', service: 'app', consistency: 'logical' }],
                    ownership: { environmentId, prefix: environmentId },
                    retention: { kind: 'keepEverything' },
                });
                const sourceIntent = {
                    kind: 'stored' as const,
                    document: composeYaml,
                    composeDigest: `sha256:${createHash('sha256').update(composeYaml).digest('hex')}`,
                    contentRevision: 1,
                    profiles: [] as string[],
                    services: ['app'],
                };
                const images = [appImage];
                const approvedInputBasis = OwnServerDeploymentInputBasisV1Schema.parse({
                    v: 1,
                    environmentId,
                    environmentRevision: detail.environment.revision,
                    targetLinkId: targetLink.id,
                    targetLinkRevision: targetLink.revision,
                    sourceIntent,
                    manifestFingerprint: 'manifest-fp',
                    configInputDigests: [],
                    physicalProjectName: 'happier-alert-project',
                    toolVersion: '2.39.4',
                    services: ['app'],
                    profiles: [],
                    members: [{ machineId, installationId }],
                    bindings,
                    images,
                    health: [{ service: 'app', participates: false }],
                });
                const seedReceipt = createDeploymentReceiptDetailV1();
                const servingReceipt = {
                    ...seedReceipt,
                    deployment: {
                        ...seedReceipt.deployment,
                        environmentId,
                        targetLinkId: targetLink.id,
                        state: 'succeeded' as const,
                    },
                    content: DeploymentOwnServerContentV1Schema.parse({
                        ...seedReceipt.content,
                        sourceIntent,
                        images,
                        services: ['app'],
                        machines: [machineId],
                        buildMachineId: machineId,
                        machineResults: [],
                        ownServer: { approvedInputBasis },
                    }),
                };
                targetLink.activeDeploymentId = servingReceipt.deployment.id;
                const environment = {
                    ...detail,
                    environment: {
                        ...detail.environment,
                        serverId,
                        controllerMachineId: machineId,
                        runtimeTargetLinkId: targetLink.id,
                    },
                    content: DeploymentEnvironmentContentV1Schema.parse({
                        ...detail.content,
                        bindings,
                        backup: backupConfig,
                    }),
                    targetLinks: [{ ...detail.targetLinks[0]!, targetLink }],
                };

                await installRestoreBoundary(root, 'success', { toolDirectory, environmentId });

                const runtime = createOwnServerDeploymentRuntimeForHost({
                    credentials: { token: jwtToken, encryption: null },
                    resolveRequesterIdentity: async () => ({ kind: 'unknown', reason: 'requester_authority_unavailable' }),
                    serverId,
                    serverHttpBaseUrl: 'https://home.test',
                    machineId,
                    acquirePluginRuntimeRegistryLease: (async () => ({
                        registry: mounted.registry,
                        release: async () => {},
                    })) as never,
                    readEnvironmentSecretLaunchAdmission: async () => ({
                        grants,
                        assertCurrent: async () => {},
                    }),
                });
                const buildHistoryRequests: Array<Parameters<NonNullable<Parameters<typeof createOwnServerDeploymentTargetForHost>[0]['readBuildHistory']>>[0]> = [];
                const target = createOwnServerDeploymentTargetForHost({
                    credentials: { token: jwtToken, encryption: null },
                    serverId,
                    serverHttpBaseUrl: 'https://home.test',
                    machineId,
                    runtime,
                    readEnvironment: async () => environment,
                    readReceipt: async () => servingReceipt,
                    readBuildHistory: async function* (req) { buildHistoryRequests.push(req); },
                    writeTransition: async () => ({
                        ok: true,
                        deploymentId: servingReceipt.deployment.id,
                        deploymentRevision: servingReceipt.deployment.revision + 1,
                        environmentId,
                        revision: environment.environment.revision,
                        state: 'succeeded',
                    }),
                });

                await activateComposeServiceForTest({
                    root,
                    homeDir,
                    serverId,
                    environmentId,
                    deploymentId: servingReceipt.deployment.id,
                    machineId,
                    installationId,
                    service: 'app',
                    composeYaml,
                    image: appImage,
                });

                // Hold the alert-delivery HTTP read with a deferred promise!
                let releaseAlertRead!: () => void;
                let alertReadReleased = false;
                const alertReadGate = new Promise<void>(resolve => {
                    releaseAlertRead = () => {
                        alertReadReleased = true;
                        resolve();
                    };
                });
                let alertNoticeStoreCalls = 0;
                const handleAlertHttp = async () => {
                    if (alertReadReleased) {
                        alertNoticeStoreCalls++;
                        return { status: 200, data: { items: [], id: 'notice-1' } } as any;
                    }
                    await alertReadGate;
                    return { status: 200, data: { items: [] } } as any;
                };
                vi.spyOn(axios, 'get').mockImplementation(() => handleAlertHttp());
                vi.spyOn(axios, 'post').mockImplementation(() => handleAlertHttp());
                vi.spyOn(axios, 'request').mockImplementation(() => handleAlertHttp());

                const manifest = DeploymentBackupManifestV1Schema.parse({
                    ...sourceManifest,
                    environmentId,
                    snapshot: {
                        ...sourceManifest.snapshot,
                        hostname: `happier-env-${environmentId}`,
                        tags: ['happier', `env:${environmentId}`, 'kind:dump', 'src:database'],
                    },
                });

                const backupPromise = target.backup({
                    actionId: 'deployments.backups.verify',
                    input: {
                        serverId,
                        environmentId,
                        targetLinkId: targetLink.id,
                        deploymentId: servingReceipt.deployment.id,
                        machineId,
                        installationId,
                        expectedRevision: environment.environment.revision,
                        configRevision: 1,
                        backupOperationId: 'op-backup-1',
                        snapshotId: manifest.snapshot.snapshotId,
                        level: 'manifestReadBack',
                    },
                    manifest,
                    context: {
                        surface: 'cli',
                        authority: 'present_user',
                        serverId: 'home',
                        runtimeAccountId: accountId,
                        bypassApprovals: true,
                        actionRequestId: 'perf-alert-nonblocking',
                        operationAcceptance: { actionId: 'deployments.backups.verify', operationId: 'perf-alert-nonblocking', accept() {} },
                    },
                });

                // Must resolve while alertReadGate is still pending (non-blocking return path)
                const outcome = await Promise.race([
                    backupPromise.then(value => ({ kind: 'returned' as const, value })),
                    new Promise<{ kind: 'blocked' }>(resolve => setTimeout(() => resolve({ kind: 'blocked' }), 20_000)),
                ]);
                expect(alertNoticeStoreCalls, 'settlement notice must not block or complete before alertReadGate releases').toBe(0);
                releaseAlertRead();

                expect(outcome.kind, 'backup action must return without blocking on alert HTTP').toBe('returned');
                if (outcome.kind === 'returned') {
                    expect(outcome.value).toMatchObject({ kind: 'verified', verified: true });
                }
                await vi.waitFor(() => {
                    expect(alertNoticeStoreCalls, 'settlement notice must still run in the background after release').toBeGreaterThanOrEqual(1);
                });
            } finally {
                env.restore();
                reloadConfiguration();
                await mounted.dispose();
            }
        });
    });
});
