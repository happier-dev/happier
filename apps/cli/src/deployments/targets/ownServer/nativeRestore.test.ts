import { createHash } from 'node:crypto';
import { BACKUP_VAULT_DESTINATION_REF_V1 } from '@happier-dev/protocol/plugins/contributions/backupDestinations';
import { createDeferred } from '@/testkit/async/deferred';
import { machineSecretGrantTestIssuer } from '@/deployments/secrets/machineSecretGrant.testkit';
import { describe, expect, it, onTestFailed } from 'vitest';
import { readFile, writeFile, access, mkdir } from 'node:fs/promises';
import { watch } from 'node:fs';
import { join } from 'node:path';
import { formatSharedSavedSecretRefV1 } from '@happier-dev/protocol/account/settings/savedSecretReferenceV1';
import { OwnServerDeploymentInputBasisV1Schema, DeploymentOwnServerContentV1Schema, environmentSecretBindingIdentityV1, type EnvironmentSecretBindingV1, type DeploymentBackupConfigurationV1 } from '@happier-dev/deployments/contracts/v1';
import { readDeploymentReceiptArtifactV1 } from '@happier-dev/deployment-protocol';
import { createDeploymentReceiptArtifactHeaderV1 } from '@happier-dev/deployments';
import { createDeploymentReceiptDetailV1 } from '@happier-dev/deployments/testing/v1';
import { createDeploymentReceiptHeaderV1 } from '@happier-dev/protocol/testing/deploymentHeaderFixturesV1';
import type { OwnServerDeploymentReceipt } from './ownServerDeploymentTarget';
import { RESTIC_RUNTIME_V1, buildResticRequestV1, runDeploymentBackupV1, type DeploymentBackupRunInputV1,
    type ResticAccessV1, type DeploymentRestoreResolvedCaptureV1 } from '@happier-dev/deployments';
import { sealMachineSecretGrant } from '@/deployments/secrets/machineSecretGrant';
import * as backupEnvironment from '@/deployments/secrets/deploymentExecEnvPort';
import { createOwnServerDatabaseUsernameReaderForHost } from './backupDestination';
import { machineNativeEffectAdmission } from '@/daemon/local/services/launch/machineNativeEffectAdmission';
import { createNativeComposeImageIdentity } from '@/daemon/local/services/launch/nativeComposeImageIdentity';
import { nativeRestic0191 } from '@/daemon/local/services/launch/nativeResticRegistry.testkit';
import { withFiniteComposeFixture } from '@/daemon/local/services/launch/serviceExec.testkit';
import * as adapter from './nativeRestore';
import { publishOwnServerDeploymentReceiptContentForHost } from './ownServerDeploymentExecutor';
import { DeploymentRollbackActionInputV1Schema } from '@happier-dev/protocol/deployments/deploymentActionsV1';

import { archive, volumeTarFixture, database, sourceManifest, installRestoreBoundary } from './nativeRestore.testkit';
import { ActionOperationSnapshotV1Schema } from '@happier-dev/protocol/actions/operations/v1';
import { getActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import { createActionOperationStore } from '@/daemon/actionOperations/actionOperationStore';
import { createActionOperationRunner } from '@/daemon/actionOperations/actionOperationRunner';
import { createOwnServerExpectedDownPublisher } from './expectedDown';
import { readDeploymentFailureRecoveryV1 } from '@happier-dev/protocol/deployments/deploymentFailureRecoveryV1';
import { projectDeploymentException, projectDeploymentFailure } from '@/deployments/deploymentFailure';
import { createDeploymentBackupActionForHost } from '@/deployments/actions/backups';
import { readOrCreateInstallationIdentitySync } from '@/daemon/identity/store';
import { createActionExecutor } from '@happier-dev/protocol/actions/actionExecutor';
import { createDeploymentApprovalScopeResolverV1 } from '@happier-dev/protocol/deployments/deploymentApprovalScopeV1';
import { machineSecretGrantTestKeys } from '@/deployments/secrets/machineSecretGrant.testkit';

describe('native restore adapter', () => {
    it.each([false, true])('overlaps writer observation with the PostgreSQL probe and joins it before cleanup (credential failure: %s)', async failCredential => {
        await withFiniteComposeFixture(async ({ project, root, source, io }) => {
            const render = await project.render();
            const activation = await machineNativeEffectAdmission.run({ operation: { operationId: 'observe-restore-seed', kind: 'deploy' },
                keys: render.keys, settleNative: project.settleNative }, context => project.activate({ render, context }));
            await source.commit();
            await installRestoreBoundary(root, 'safety');

            const writerIds = activation.nativeIdsForService('writer');
            const refusal = new Error('test credential source unavailable');
            let credentialPending = false;
            let writerListsWhileCredentialPending = 0;
            let writerInspections = 0;
            const countsAtCleanup: number[] = [];
            const observation = machineNativeEffectAdmission.run({ operation: { operationId: 'observe-restore', kind: 'restore' },
                keys: render.keys, settleNative: project.settleNative }, context => adapter.observeOwnServerNativeRestoreDestination({
                    project: { ...project, async settleNative() {
                        countsAtCleanup.push(writerInspections);
                        await project.settleNative();
                    } }, render, activation, context,
                    io: { ...io, async run(input) {
                        const args = input.args ?? [];
                        if (args.includes('label=com.docker.compose.service=writer') && credentialPending) {
                            writerListsWhileCredentialPending++;
                        }
                        const result = await io.run(input);
                        if (args.includes('inspect') && writerIds.some(id => args.includes(id))) writerInspections++;
                        return result;
                    } },
                    async readDatabaseUsername() {
                        credentialPending = true;
                        await new Promise<void>(resolve => setImmediate(resolve));
                        credentialPending = false;
                        if (failCredential) throw refusal;
                        return undefined;
                    },
                }, { operationId: 'observe-restore', environmentId: source.environmentId, revision: 1,
                    target: { service: 'worker', adapter: 'postgres-v1', database } }));

            if (failCredential) await expect(observation).rejects.toBe(refusal);
            else await expect(observation).resolves.toMatchObject({ databaseExists: true, hasMeaningfulData: true, writerServices: ['writer'] });
            expect(writerListsWhileCredentialPending).toBe(1);
            expect(countsAtCleanup).toEqual([1]);
        }, { nativeExecutableIo: true, writerService: true });
    }, 60_000);

    it('explains why restore cannot protect a PostgreSQL service that keeps restarting', async () => {
        await withFiniteComposeFixture(async ({ project, root, source, io }) => {
            const render = await project.render();
            await machineNativeEffectAdmission.run({ operation: { operationId: 'crash-loop-seed', kind: 'deploy' },
                keys: render.keys, settleNative: project.settleNative }, context => project.activate({ render, context }));
            await source.commit();

            const dockerStatePath = join(root, 'tools', 'docker-state.json');
            const dockerState = JSON.parse(await readFile(dockerStatePath, 'utf8'));
            const worker = dockerState.containers.find((row: { Config: { Labels: Record<string, string> } }) =>
                row.Config.Labels['com.docker.compose.service'] === 'worker');
            worker.State.Status = 'restarting';
            worker.State.Health = { Status: 'unhealthy' };
            await writeFile(dockerStatePath, JSON.stringify(dockerState));

            const incumbent = await project.observeActivated({ render, purpose: 'retire' });
            expect(incumbent.kind).toBe('active');
            if (incumbent.kind !== 'active') throw new Error('Expected the retained Compose generation');

            const observation = machineNativeEffectAdmission.run({ operation: { operationId: 'crash-loop-restore', kind: 'restore' },
                keys: render.keys, settleNative: project.settleNative }, context => adapter.observeOwnServerNativeRestoreDestination({
                    project, render, activation: incumbent.activation, context, io, readDatabaseUsername: async () => undefined,
                }, { operationId: 'crash-loop-restore', environmentId: source.environmentId, revision: 1,
                    target: { service: 'worker', adapter: 'postgres-v1', database } }));
            await expect(observation).rejects.toMatchObject({ code: 'restore_destination_not_running' });
        }, { nativeExecutableIo: true });
    }, 60_000);

    it('sees the empty database a new PostgreSQL service creates as nothing to protect', async () => {
        await withFiniteComposeFixture(async ({ project, root, source, io }) => {
            const render = await project.render();
            const activation = await machineNativeEffectAdmission.run({ operation: { operationId: 'observe-empty-seed', kind: 'deploy' },
                keys: render.keys, settleNative: project.settleNative }, context => project.activate({ render, context }));
            await source.commit();
            await installRestoreBoundary(root, 'emptyDatabase');
            const observed = await machineNativeEffectAdmission.run({ operation: { operationId: 'observe-empty', kind: 'restore' },
                keys: render.keys, settleNative: project.settleNative }, context => adapter.observeOwnServerNativeRestoreDestination({
                    project, render, activation, context, io, readDatabaseUsername: async () => undefined,
                }, { operationId: 'observe-empty', environmentId: source.environmentId, revision: 1,
                    target: { service: 'worker', adapter: 'postgres-v1', database } }));
            expect(observed).toMatchObject({ databaseExists: true, hasMeaningfulData: false });
        }, { nativeExecutableIo: true });
    }, 60_000);

    it('can still look at the destination while a stopped restore has the database `postgres` set aside', async () => {
        await withFiniteComposeFixture(async ({ project, root, source, io }) => {
            const render = await project.render();
            const activation = await machineNativeEffectAdmission.run({ operation: { operationId: 'observe-aside-seed', kind: 'deploy' },
                keys: render.keys, settleNative: project.settleNative }, context => project.activate({ render, context }));
            await source.commit();
            await installRestoreBoundary(root, 'postgresSetAside');
            const observed = await machineNativeEffectAdmission.run({ operation: { operationId: 'observe-aside', kind: 'restore' },
                keys: render.keys, settleNative: project.settleNative }, context => adapter.observeOwnServerNativeRestoreDestination({
                    project, render, activation, context, io, readDatabaseUsername: async () => undefined,
                }, { operationId: 'observe-aside', environmentId: source.environmentId, revision: 1,
                    target: { service: 'worker', adapter: 'postgres-v1', database: 'postgres' } }));
            expect(observed).toMatchObject({ databaseExists: false, hasMeaningfulData: false });
        }, { nativeExecutableIo: true });
    }, 60_000);

    it.each(['running', 'unknown', 'restarting'])('starts both volume observations and settles both before cleanup (other service: %s)', async otherService => {
        const unknownState = otherService === 'unknown';
        await withFiniteComposeFixture(async ({ project, root, source, io }) => {
            const render = await project.render();
            const activation = await machineNativeEffectAdmission.run({ operation: { operationId: 'parallel-restore-seed', kind: 'deploy' },
                keys: render.keys, settleNative: project.settleNative }, context => project.activate({ render, context }));
            await source.commit();
            if (otherService === 'restarting') {
                const path = join(root, 'tools', 'docker-state.json');
                const state = JSON.parse(await readFile(path, 'utf8'));
                for (const row of state.containers) if (row.Config.Labels['com.docker.compose.service'] === 'writer') row.State.Status = 'restarting';
                await writeFile(path, JSON.stringify(state));
            }
            const requested: string[] = [];
            const settled: string[] = [];
            const countsAtCleanup: number[] = [];
            const started = createDeferred();
            const releaseFirst = createDeferred();
            const releaseSibling = createDeferred();
            const observation = machineNativeEffectAdmission.run({ operation: { operationId: 'parallel-restore', kind: 'restore' },
                keys: render.keys, settleNative: project.settleNative }, context => adapter.observeOwnServerNativeVolumeRestoreDestination({
                    project: { ...project, async settleNative() {
                        countsAtCleanup.push(settled.length);
                        await project.settleNative();
                    } }, render, activation, context,
                    io: { ...io, async run(input) {
                        const args = input.args ?? [];
                        const service = render.services.find(name => args.includes(`label=com.docker.compose.service=${name}`));
                        if (!service) return io.run(input);
                        requested.push(service);
                        started.resolve();
                        await (service === render.services[0] ? releaseFirst.promise : releaseSibling.promise);
                        try {
                            if (unknownState && service === render.services[0]) return { exitCode: 1, stdout: '', stderr: '' };
                            return await io.run(input);
                        } finally { settled.push(service); }
                    } },
                    async readDatabaseUsername() { return undefined; },
                }, { operationId: 'parallel-restore', environmentId: source.environmentId, revision: 1,
                    target: { service: 'worker', adapter: 'volume-v1', volume: 'data' } }));
            const recorded = observation.then(value => ({ value }), error => ({ error }));
            let concurrent: string[];
            let cleanupBeforeSibling: number[];
            try {
                await Promise.race([started.promise, recorded.then(outcome => { throw new Error('No native inspection started', { cause: outcome }); })]);
                await new Promise<void>(resolve => setImmediate(resolve));
                concurrent = [...requested];
                releaseFirst.resolve();
                await new Promise<void>(resolve => setImmediate(resolve));
                cleanupBeforeSibling = [...countsAtCleanup];
            } finally {
                releaseFirst.resolve();
                releaseSibling.resolve();
            }
            const outcome = await recorded;
            expect([...concurrent].sort()).toEqual(['worker', 'writer']);
            expect(cleanupBeforeSibling).toEqual([]);
            expect(countsAtCleanup).toEqual([2]);
            if (unknownState) expect(outcome).toMatchObject({ error: { code: 'deployment_operation_not_started' } });
            // One that crashes and starts again writes whenever it is up, so it is stopped like the others.
            else expect(outcome).toMatchObject({ value: { runningServices: render.services, writerServices: render.services } });
        }, { nativeExecutableIo: true, namedVolume: true, writerService: true });
    }, 60_000);

    it('preserves ordinary receipt publication failures outside caller cancellation', async () => {
        const observed = createDeploymentReceiptDetailV1();
        const receipt: OwnServerDeploymentReceipt = { deployment: observed.deployment,
            content: DeploymentOwnServerContentV1Schema.parse(observed.content) };
        const failure = new Error('receipt storage unavailable');
        await expect(publishOwnServerDeploymentReceiptContentForHost(receipt, receipt.content,
            { signal: new AbortController().signal }, async () => { throw failure; })).rejects.toBe(failure);
    });

    it.each(['success', 'amcheckMissing', 'failure', 'cancel', 'missingTool', 'healthFailure', 'cancelPublication', 'safety', 'vaultFolder', 'copySafety', 'copySafetyFailure', 'receiptCapture', 'publicRestore', 'publicRestoreMissing', 'publicRestoreUnknown', 'publicRestoreFailure', 'publicRestoreCleanupFailure', 'rollbackUnhealthyCandidate', 'dumpFailure', 'repositoryOnly', 'volumeBackup', 'volumeBackupFailure', 'volumeRestore', 'volumeRestoreStopped', 'volumeRestoreNoHealthCheck', 'volumeRestoreFailure', 'volumeUpload', 'volumeUploadStopRefused', 'volumeUploadStaleMount', 'volumeRender', 'sqlUploadUnsafe', 'sqlUploadBinary', 'sqlUploadCustom', 'sqlUploadCustomChunks', 'sqliteBackup', 'mongoBackupRestore', 'backupNotRunning', 'backupNoneRunning', 'backupRestarting', 'backupVolumeRestarting', 'backupUnbound'] as const)(
        'settles the real restore and releases its one backup preparation: %s', async mode => {
            await withFiniteComposeFixture(async ({ project, docker, source, root, exec, io }) => {
                await docker.registerRecordedImage('restic', RESTIC_RUNTIME_V1.image, nativeRestic0191);
                const images = createNativeComposeImageIdentity({ directory: async () => root, async run(args) {
                    const tool = await exec.systemTools.resolve({ toolId: 'docker', purpose: 'deployment-native-compose', cwd: source.rootPath });
                    const result = await exec.run({ executable: tool.executable, cwd: source.rootPath, args });
                    if (result.termination.observed.kind !== 'exit') throw new Error('Expected native image metadata');
                    return { exitCode: result.termination.observed.exitCode, stdout: Buffer.from(result.stdout).toString('utf8') };
                } });
                const [runtimeImage] = await images.resolveVariants({ service: 'restic', reference: RESTIC_RUNTIME_V1.image, platforms: ['linux/amd64'] });
                if (!runtimeImage) throw new Error('Expected the recorded restic image');
                const render = await project.render();
                const activation = await machineNativeEffectAdmission.run({ operation: { operationId: 'restore-seed', kind: 'deploy' },
                    keys: render.keys, settleNative: project.settleNative }, context => project.activate({ render, context }));
                await source.commit();
                const copying = mode === 'copySafety' || mode === 'copySafetyFailure';
                const boundary = await installRestoreBoundary(root, mode === 'cancelPublication' || mode === 'rollbackUnhealthyCandidate' ? 'healthFailure'
                    : mode === 'publicRestoreMissing' ? 'amcheckMissing' : mode === 'publicRestoreFailure' ? 'failure' : copying ? 'safety' : mode);
                if (mode === 'volumeRestoreFailure') onTestFailed(async () => {
                    const events = (await readFile(boundary.eventsFile, 'utf8')).trim().split('\n').filter(Boolean)
                        .map(line => JSON.parse(line)).map(row => ({ kind: row.kind, operation: row.operation,
                            errorClass: row.errorClass, fixtureCode: row.fixtureCode }));
                    const invocations = (await docker.readInvocations()).map(row => ({
                        command: row.args.includes('compose') ? 'compose' : row.args[0],
                        operation: row.args.includes('compose') ? ['up', 'stop', 'start', 'ps', 'config'].find(value => row.args.includes(value)) : undefined,
                    }));
                    console.error('volume-recovery-boundary', JSON.stringify({ events, invocations: invocations.slice(-20) }));
                });
                if (mode === 'copySafetyFailure') {
                    const state = JSON.parse(await readFile(boundary.stateFile, 'utf8'));
                    await writeFile(boundary.stateFile, JSON.stringify({ ...state, mode: 'dumpFailure' }));
                }
                const seed = new Uint8Array(32).fill(48);
                const restoreKeys = await machineSecretGrantTestKeys(seed);
                const roles = ['repositoryPassword', 'accessKeyId', 'secretAccessKey'] as const;
                const bindings = roles.map((role): Extract<EnvironmentSecretBindingV1, { purpose: 'backupDestination' }> => ({
                    purpose: 'backupDestination', configKey: 'destination', role,
                    source: { kind: 'secret', ref: formatSharedSavedSecretRefV1(role), resourceRevision: 1 } }));
                const grants = await Promise.all(roles.map(async role => sealMachineSecretGrant({ issuer: machineSecretGrantTestIssuer, subject: { v: 1, kind: 'secret',
                    environmentId: source.environmentId, machineId: source.machineId, installationId: source.installationId,
                    resourceId: role, resourceRevision: 1 }, installationXWingPublicKey: (await machineSecretGrantTestKeys(seed)).xWingPublicKey,
                    content: { kind: 'secret', value: role === 'repositoryPassword' ? 'repository-private' : role === 'accessKeyId' ? 'access-private' : 'secret-private' } })));
                const username = "database user\\' --literal";
                const usernameGrantRef = crypto.randomUUID();
                const usernameBinding: Extract<EnvironmentSecretBindingV1, { purpose: 'variable' }> = {
                    purpose: 'variable', phase: 'runtime', name: 'LOGICAL_USER', grantRef: usernameGrantRef, source: mode === 'receiptCapture' || mode === 'dumpFailure'
                        ? { kind: 'secret', ref: formatSharedSavedSecretRefV1('logical-user'), resourceRevision: 1 }
                        : { kind: 'value', value: username } };
                const usernameGrant = usernameBinding.source.kind === 'secret'
                    ? await sealMachineSecretGrant({ issuer: machineSecretGrantTestIssuer, subject: { v: 1, kind: 'secret', environmentId: source.environmentId,
                        machineId: source.machineId, installationId: source.installationId, resourceId: 'logical-user', resourceRevision: 1 },
                        installationXWingPublicKey: (await machineSecretGrantTestKeys(seed)).xWingPublicKey, content: { kind: 'secret', value: username } })
                    : await sealMachineSecretGrant({ issuer: machineSecretGrantTestIssuer, subject: { v: 1, kind: 'environmentValues',
                    environmentId: source.environmentId, machineId: source.machineId, installationId: source.installationId,
                    binding: { purpose: 'variable', phase: 'runtime', grantRef: usernameGrantRef } },
                    installationXWingPublicKey: (await machineSecretGrantTestKeys(seed)).xWingPublicKey,
                    content: { kind: 'environmentValues', definition: usernameBinding.source,
                        binding: { purpose: 'variable', phase: 'runtime', name: usernameBinding.name, grantRef: usernameGrantRef } } });
                const controller = new AbortController();
                let passwordPath: string | undefined;
                let destinationPasswordPath: string | undefined;
                let pending = 0;
                const progressPhases: string[] = [];
                const stoppedServices: string[][] = [];
                const expectedDownServices: string[][] = [];
                const observed = createDeploymentReceiptDetailV1();
                let observedReceipt: OwnServerDeploymentReceipt = { deployment: observed.deployment,
                    content: DeploymentOwnServerContentV1Schema.parse(observed.content) };
                const destination = { environmentId: copying ? 'copy-destination' : source.environmentId, revision: 1, adapter: 'postgres-v1' as const,
                    service: 'worker', database, stagingDatabase: 'restore-stage', recoveryDatabase: 'restore-old',
                    databaseExists: mode === 'safety' || copying, hasMeaningfulData: mode === 'safety' || copying,
                    writerServices: mode === 'healthFailure' || mode === 'cancelPublication' ? ['writer'] : [] };
                const operationStore = createActionOperationStore();
                const operationScope = { accountId: 'account', machineId: source.machineId };
                let publishExpectedDown: ((services: readonly string[]) => Promise<void>) | undefined;
                try {
                    const executeNative = async () => {
                    await machineNativeEffectAdmission.run({ operation: { operationId: `restore-${mode}`, kind: 'restore', signal: controller.signal },
                        keys: render.keys, settleNative: project.settleNative }, async context => {
                        const prepareEnvironment = () => backupEnvironment.createDeploymentBackupEnvironmentForHost({ repository: 's3:https://fixture.invalid/backup',
                            signal: context.operation.signal!, isCurrent: () => true, preparation: {
                                environmentId: source.environmentId, machineId: source.machineId, installationId: source.installationId,
                                installationXWingSeed: restoreKeys.xWingSeed, bindings, backupDestinationUses: bindings, grants,
                                backupConfigBaseDir: root, assertCurrent: source.assertCurrent } });
                        const environment = prepareEnvironment();
                        let repositoryOverride: string | undefined;
                        const readAccess = () => {
                            const selected = environment.readAccess();
                            passwordPath = selected.credentialFiles[0]?.hostPath;
                            return repositoryOverride ? { ...selected, repository: repositoryOverride } : selected;
                        };
                        const input = { project, render, activation, context, io, ...environment, readAccess, runtimeImage,
                            retainSource: () => source.commit(),
                            readDatabaseUsername: createOwnServerDatabaseUsernameReaderForHost({
                                data: [mode === 'mongoBackupRestore'
                                    ? { engine: 'mongo', service: 'worker', logicalBackup: { adapter: 'mongo-v1', database: 'MONGO_DATABASE' } }
                                    : { engine: 'postgres', service: 'worker', logicalBackup: {
                                        adapter: 'postgres-v1', ...(mode === 'success' ? {} : { username: usernameBinding.name }) } }], preparation: {
                                    environmentId: source.environmentId, machineId: source.machineId, installationId: source.installationId,
                                    installationXWingSeed: (await machineSecretGrantTestKeys(seed)).xWingSeed, bindings: [usernameBinding],
                                    grants: [usernameGrant], assertCurrent: source.assertCurrent } }),
                            operationProgress: { update(progress: Readonly<{ phase?: string }>) {
                                if (progress.phase) progressPhases.push(progress.phase);
                            } },
                            onStopPending: () => { pending++; },
                            async onExpectedDownServicesChanged(services: readonly string[]) {
                                expectedDownServices.push([...services]);
                                await publishExpectedDown?.(services);
                                if (publishExpectedDown) {
                                    const snapshot = ActionOperationSnapshotV1Schema.parse(operationStore.get(operationScope, 'native-backup'));
                                    expect(snapshot.domainRef).toMatchObject(services.length
                                        ? { kind: 'deployment', expectedDown: { operation: 'backup',
                                            serviceIds: services.map(service => `instance/${service}`), domains: [] } }
                                        : { kind: 'deployment', environmentId: source.environmentId });
                                    if (!services.length) expect(snapshot.domainRef).not.toHaveProperty('expectedDown');
                                }
                                if ((mode === 'volumeBackup' || mode === 'volumeBackupFailure') && services.length) {
                                    const dockerState = JSON.parse(await readFile(`${root}/tools/docker-state.json`, 'utf8'));
                                    expect(dockerState.containers.find((row: { Config: { Labels: Record<string, string> } }) =>
                                        row.Config.Labels['com.docker.compose.service'] === 'worker').State.Status).toBe('running');
                                }
                            },
                            async onIncumbentServicesChanged(services: readonly string[]) {
                                stoppedServices.push([...services]);
                                if (mode !== 'cancelPublication') return;
                                // Stop arrives after acknowledged native stop but before its private receipt write.
                                if (services.length && !controller.signal.aborted) controller.abort();
                                expect(context.operation.signal?.aborted).toBe(false);
                                observedReceipt = await publishOwnServerDeploymentReceiptContentForHost(observedReceipt,
                                    { ...observedReceipt.content, machineResults: [{ machineId: source.machineId,
                                        installationId: source.installationId, steps: [], activation: 'pending', health: 'unknown',
                                        incumbentStopped: services.length > 0 }] }, { signal: controller.signal }, async request => {
                                        // Persistence boundary mirrors the Artifact/HTTP writer's caller-signal cancellation.
                                        request.context.signal?.throwIfAborted();
                                        return { ok: true, environmentId: request.environmentId, deploymentId: request.deploymentId,
                                            revision: 1, deploymentRevision: request.expectedRevision + 1, state: request.state };
                                    });
                            } };
                        if (mode === 'volumeRender') {
                            const candidate = project.createVolumeRestoreCandidate([{ volume: 'data', physicalName: 'happier-volume-restore-stage' }]);
                            try { expect((await candidate.render()).namedVolumes).toEqual([{ volume: 'data', physicalName: 'happier-volume-restore-stage' }]); }
                            finally { await candidate.dispose(); }
                            return;
                        }
                        if (mode === 'sqliteBackup') {
                            const configuration: DeploymentBackupConfigurationV1 = { configRevision: 1,
                                destinationRef: { pluginId: 'example.storage', localId: 's3' }, occurrenceId: 'storage', config: { bucket: 'backup' },
                                credentialBindings: roles.map(role => ({ purpose: 'backupDestination', configKey: 'destination', role })),
                                sources: [{ kind: 'dump', sourceId: 'database', service: 'worker', consistency: 'logical' }],
                                ownership: { environmentId: source.environmentId, prefix: source.environmentId }, retention: { kind: 'keepEverything' } };
                            const backup = await Reflect.apply(adapter.withOwnServerNativeBackup, undefined, [input,
                                [{ environmentId: source.environmentId, service: 'worker', adapter: 'sqlite-v1', path: '/data/database.sqlite' }],
                                (native: Readonly<{ access: ResticAccessV1; signal: AbortSignal; executeBackup: DeploymentBackupRunInputV1['execute'] }>) =>
                                    Reflect.apply(runDeploymentBackupV1, undefined, [{ environmentId: source.environmentId, configuration,
                                        data: [{ engine: 'sqlite', service: 'worker', logicalBackup: { adapter: 'sqlite-v1', path: '/data/database.sqlite' } }],
                                        access: native.access, signal: native.signal, execute: native.executeBackup }])]);
                            expect(backup).toMatchObject({ kind: 'verified', manifests: [{ kind: 'dump',
                                snapshot: { paths: ['/worker.sqlite'] }, producerChecksumSha256: expect.any(String) }] });
                            const events = (await readFile(boundary.eventsFile, 'utf8')).trim().split('\n').filter(Boolean).map(line => JSON.parse(line));
                            expect(events.some(row => row.kind === 'sqlite' && row.operation === 'vacuum')).toBe(true);
                            expect(events.some(row => row.kind === 'nativeControl' && row.operation === 'stop')).toBe(false);
                            return;
                        }
                        if (mode === 'backupNotRunning' || mode === 'backupNoneRunning' || mode === 'backupRestarting' || mode === 'backupVolumeRestarting' || mode === 'backupUnbound') {
                            // A rollback took database-2 out of what runs; its volume and its backup source stayed.
                            const configuration: DeploymentBackupConfigurationV1 = { configRevision: 1,
                                destinationRef: { pluginId: 'example.storage', localId: 's3' }, occurrenceId: 'storage', config: { bucket: 'backup' },
                                credentialBindings: roles.map(role => ({ purpose: 'backupDestination', configKey: 'destination', role })),
                                sources: [{ kind: 'dump', sourceId: 'added', service: 'database-2', consistency: 'logical' },
                                    { kind: 'volume', sourceId: 'added-files', service: 'database-2', volume: 'database-2-data', consistency: 'stopDuringCopy' },
                                    mode === 'backupVolumeRestarting' ? { kind: 'volume', sourceId: 'files', service: 'worker', volume: 'data', consistency: 'stopDuringCopy' }
                                        : { kind: 'dump', sourceId: 'database', service: 'worker', consistency: 'logical' }],
                                ownership: { environmentId: source.environmentId, prefix: source.environmentId }, retention: { kind: 'keepEverything' } };
                            const targets = (['database-2', 'worker'] as const).map(service => ({ service, adapter: 'postgres-v1' as const, database }));
                            const backup = () => adapter.withOwnServerNativeBackup(input, mode === 'backupUnbound' ? targets.slice(0, 1) : targets,
                                native => runDeploymentBackupV1({ environmentId: source.environmentId, configuration,
                                    data: targets.map(target => ({ engine: 'postgres', service: target.service,
                                        logicalBackup: { adapter: 'postgres-v1', database: 'DATABASE_NAME' } })),
                                    restoreTargets: targets, access: native.access, signal: native.signal, execute: native.executeBackup }));
                            if (mode === 'backupUnbound') {
                                // The database runs, but its connection variable is missing: that is what the person has to fix.
                                await expect(backup()).rejects.toMatchObject({ code: 'secret_missing' });
                                return;
                            }
                            if (mode === 'backupNotRunning') {
                                await expect(backup()).resolves.toMatchObject({ kind: 'verified', manifests: [{ sourceId: 'database' }],
                                    missingServices: ['database-2'] });
                                return;
                            }
                            // The same holds for a database that is still part of the app but stopped, or that keeps crashing: the engine calls it "restarting".
                            const dockerStatePath = `${root}/tools/docker-state.json`;
                            const dockerState = JSON.parse(await readFile(dockerStatePath, 'utf8'));
                            for (const row of dockerState.containers) if (row.Config.Labels['com.docker.compose.service'] === 'worker') row.State.Status = mode === 'backupNoneRunning' ? 'exited' : 'restarting';
                            await writeFile(dockerStatePath, JSON.stringify(dockerState));
                            await expect(backup()).rejects.toMatchObject({ code: 'backup_source_not_running',
                                details: { missingServices: ['database-2', 'worker'] } });
                            return;
                        }
                        if (mode === 'mongoBackupRestore') {
                            const configuration: DeploymentBackupConfigurationV1 = { configRevision: 1,
                                destinationRef: { pluginId: 'example.storage', localId: 's3' }, occurrenceId: 'storage', config: { bucket: 'backup' },
                                credentialBindings: roles.map(role => ({ purpose: 'backupDestination', configKey: 'destination', role })),
                                sources: [{ kind: 'dump', sourceId: 'database', service: 'worker', consistency: 'logical' }],
                                ownership: { environmentId: source.environmentId, prefix: source.environmentId }, retention: { kind: 'keepEverything' } };
                            const backup = await adapter.withOwnServerNativeBackup(input,
                                [{ service: 'worker', adapter: 'mongo-v1', database: 'app' }],
                                native => runDeploymentBackupV1({ environmentId: source.environmentId, configuration,
                                    data: [{ engine: 'mongo', service: 'worker', logicalBackup: { adapter: 'mongo-v1', database: 'MONGO_DATABASE' } }],
                                    restoreTargets: [{ adapter: 'mongo-v1', service: 'worker', database: 'app' }],
                                    access: native.access, signal: native.signal, execute: native.executeBackup }));
                            expect(backup).toMatchObject({ kind: 'verified',
                                manifests: [{ kind: 'dump', snapshot: { paths: ['/worker.archive.gz'] }, producerChecksumSha256: expect.any(String) }],
                                restoreCaptures: [{ sourceFormat: 'mongoArchive', target: { adapter: 'mongo-v1', service: 'worker', database: 'app' } }] });
                            if (!backup || typeof backup !== 'object' || !('restoreCaptures' in backup) || !Array.isArray(backup.restoreCaptures)) {
                                throw new Error('Expected verified backup with restoreCaptures');
                            }
                            const capture = backup.restoreCaptures[0]!;
                            const mongoDestination = { environmentId: source.environmentId, revision: 1, adapter: 'mongo-v1' as const,
                                service: 'worker', database: 'app', hasMeaningfulData: true, writerServices: ['writer'] };
                            const safetyBackup = { environmentId: source.environmentId, configuration,
                                data: [{ engine: 'mongo' as const, service: 'worker', logicalBackup: { adapter: 'mongo-v1' as const } }],
                                restoreTargets: [{ adapter: 'mongo-v1' as const, service: 'worker', database: 'app' }] };
                            const readEvents = async () => (await readFile(boundary.eventsFile, 'utf8')).trim().split('\n').filter(Boolean).map(line => JSON.parse(line));
                            const beforeRestore = (await readEvents()).length;
                            const prepareEnv = prepareEnvironment();
                            const prepared = await adapter.prepareOwnServerNativeRestore({ ...input, ...prepareEnv }, {
                                operationId: 'mongo-restore-prepare', source: capture.source, sourceFormat: 'mongoArchive',
                                destination: mongoDestination, safetyBackup }, { ...input, ...prepareEnvironment() });
                            expect(prepared).toMatchObject({ kind: 'prepared', sourceFormat: 'mongoArchive', destination: mongoDestination });
                            // The check saves nothing: the app still writes, and those writes would be in neither copy.
                            expect(prepared).not.toHaveProperty('safetyBackup');
                            expect((await readEvents()).slice(beforeRestore).filter(row => row.kind === 'mongo')).toEqual([]);
                            const confirmEnv = prepareEnvironment();
                            const restored = await adapter.confirmOwnServerNativeRestore({ ...input, ...confirmEnv }, {
                                prepare: prepared, source: capture.source, sourceFormat: 'mongoArchive', destination: mongoDestination },
                                { backup: safetyBackup, input: { ...input, ...prepareEnvironment() } });
                            expect(restored).toMatchObject({ kind: 'restored', verified: true, nextAction: 'none', destination: mongoDestination,
                                safetyBackup: { kind: 'verified', restoreCaptures: [{ sourceFormat: 'mongoArchive', target: { adapter: 'mongo-v1', database: 'app' } }] } });
                            const events = await readEvents();
                            expect(events.slice(beforeRestore).filter(row => row.kind === 'mongo' || row.kind === 'nativeControl')
                                .map(row => `${row.kind}:${row.operation}`)).toEqual(['nativeControl:stop', 'mongo:dump', 'mongo:restore', 'nativeControl:start']);
                            expect(events).toContainEqual(expect.objectContaining({ kind: 'mongo', operation: 'dump',
                                argv: ['mongodump', '--archive', '--gzip', '--db=app'] }));
                            expect(events).toContainEqual(expect.objectContaining({ kind: 'mongo', operation: 'restore',
                                argv: ['mongorestore', '--archive', '--gzip', '--drop', '--nsInclude=app.*'], bytes: archive.length }));
                            return;
                        }
                        if (mode === 'sqlUploadUnsafe' || mode === 'sqlUploadBinary' || mode === 'sqlUploadCustom' || mode === 'sqlUploadCustomChunks') {
                            const custom = mode === 'sqlUploadCustom' || mode === 'sqlUploadCustomChunks';
                            const bytes = custom ? archive : mode === 'sqlUploadBinary' ? Buffer.from('SQLite format 3\0\0\0\0\0')
                                : Buffer.from('SELECT 1;\n\\! touch /tmp/happier-import-must-not-execute\n');
                            const { execEnv: _execEnv, readAccess: _readAccess, ...common } = input;
                            const upload = { kind: 'upload' as const, transferId: 'completed-sql-upload', filePath: join(root, 'private-upload.sql'),
                                sizeBytes: bytes.length, sha256: (await import('node:crypto')).createHash('sha256').update(bytes).digest('hex'),
                                readChunk: async ({ offset, length }: { offset: number; length: number }) =>
                                    bytes.subarray(offset, offset + (mode === 'sqlUploadCustomChunks' ? Math.min(length, 2) : length)) };
                            const preparation = adapter.prepareOwnServerNativeRestore({ ...common, upload }, {
                                operationId: 'unsafe-sql-prepare', source: { kind: 'upload', transferId: upload.transferId,
                                    sizeBytes: upload.sizeBytes, sha256: upload.sha256 }, sourceFormat: 'postgresSql', destination,
                            });
                            if (custom) await expect(preparation).resolves.toMatchObject({ kind: 'prepared', sourceFormat: 'postgresCustom' });
                            else await expect(preparation).rejects.toMatchObject({ code: 'unsupported_action' });
                            const events = (await readFile(boundary.eventsFile, 'utf8')).trim().split('\n').filter(Boolean).map(line => JSON.parse(line));
                            expect(events.some(row => row.kind === 'nativeControl' || row.kind === 'imported'
                                || row.argv?.[0] === 'createdb' && !row.argv.includes('--version')),
                                JSON.stringify(events.map(row => ({ kind: row.kind, operation: row.operation,
                                    services: row.services, command: row.argv?.[0] })))).toBe(false);
                            if (custom) expect(events.some(row => row.argv?.[0] === 'pg_restore' && row.argv.includes('--list'))).toBe(true);
                            return;
                        }
                        if (mode === 'volumeRestore' || mode === 'volumeRestoreStopped' || mode === 'volumeRestoreNoHealthCheck' || mode === 'volumeRestoreFailure' || mode === 'volumeUpload' || mode === 'volumeUploadStopRefused' || mode === 'volumeUploadStaleMount') {
                            const staleMount = mode === 'volumeUploadStaleMount';
                            const uploadVolume = staleMount || mode === 'volumeUpload' || mode === 'volumeUploadStopRefused';
                            const volumeSnapshot = { ...sourceManifest, sourceId: 'data', kind: 'volume' as const, producerChecksumSha256: undefined,
                                snapshot: { ...sourceManifest.snapshot, paths: ['/happier/source'],
                                    tags: ['happier', `env:${source.environmentId}`, 'kind:volume', 'src:data'] } };
                            const state = JSON.parse(await readFile(boundary.stateFile, 'utf8'));
                            await writeFile(boundary.stateFile, JSON.stringify({ ...state,
                                snapshot: { ...state.snapshot, paths: volumeSnapshot.snapshot.paths, tags: volumeSnapshot.snapshot.tags } }));
                            const dockerStatePath = join(root, 'tools', 'docker-state.json');
                            const dockerState = JSON.parse(await readFile(dockerStatePath, 'utf8'));
                            dockerState.retainContainersForVolumeNameOnlyChanges = true;
                            const stoppedWriter = dockerState.containers.find((row: { Config: { Labels: Record<string, string> } }) =>
                                row.Config.Labels['com.docker.compose.service'] === 'writer');
                            if (mode === 'volumeRestoreStopped') stoppedWriter.State.Status = 'exited';
                            if (mode === 'volumeRestoreNoHealthCheck') dockerState.health.worker = 'not_reported';
                            // The bound volume came from an earlier restore; what that one replaced is left behind.
                            // An external volume carries no project label, so it is never Happier's to delete.
                            const bound = dockerState.volumes.find((row: { name: string }) => row.name === 'fixture-physical-data');
                            bound.replaces = 'first-data';
                            bound.restoredAt = '2026-12-01T10:00:00.000Z';
                            dockerState.volumes.push({ name: 'first-data', ...(mode === 'volumeRestoreStopped' ? {} : { project: bound.project }) });
                            await writeFile(dockerStatePath, JSON.stringify(dockerState));
                            const capture = { operationId: 'volume-restore-prepare', source: volumeSnapshot, sourceFormat: 'volume',
                                destination: { environmentId: source.environmentId, revision: 1, adapter: 'volume-v1',
                                    service: 'worker', volume: 'data', currentVolume: 'fixture-physical-data',
                                    stagingVolume: 'happier-volume-restore-stage', hasMeaningfulData: false,
                                    writerServices: ['worker'], runningServices: ['worker'] } };
                            if (staleMount) {
                                dockerState.retainStaleVolumeBinding = capture.destination.stagingVolume;
                                await writeFile(dockerStatePath, JSON.stringify(dockerState));
                                const currentVolumePath = join(root, 'tools', `volume-${capture.destination.currentVolume}`);
                                await mkdir(currentVolumePath, { recursive: true });
                                await writeFile(join(currentVolumePath, 'restored.txt'), 'incumbent\n');
                            }
                            let nativeInput: adapter.OwnServerNativeRestoreInput | adapter.OwnServerNativeUploadRestoreInput = input;
                            let admittedCapture: unknown = capture;
                            if (uploadVolume) {
                                const bytes = volumeTarFixture;
                                const filePath = join(root, 'uploaded.tar');
                                await writeFile(filePath, bytes);
                                const upload = { kind: 'upload' as const, transferId: 'completed-volume-upload', filePath,
                                    sizeBytes: bytes.length, sha256: (await import('node:crypto')).createHash('sha256').update(bytes).digest('hex'),
                                    readChunk: async ({ offset, length }: { offset: number; length: number }) => bytes.subarray(offset, offset + length) };
                                const { execEnv: _execEnv, readAccess: _readAccess, ...common } = input;
                                nativeInput = { ...common, upload };
                                admittedCapture = { ...capture, sourceFormat: 'volumeTar',
                                    source: { kind: 'upload', transferId: upload.transferId, sizeBytes: upload.sizeBytes, sha256: upload.sha256 } };
                            }
                            const prepared = await Reflect.apply(adapter.prepareOwnServerNativeRestore, undefined, [nativeInput, { ...admittedCapture as object, removeEarlierCopies: true }]);
                            // An external volume is never announced; nothing about it is Happier's to remove.
                            if (mode === 'volumeRestoreStopped') expect(prepared).not.toHaveProperty('earlierCopies');
                            else expect(prepared.earlierCopies).toEqual([{ name: 'first-data', restoredAt: '2026-12-01T10:00:00.000Z' }]);
                            // Confirmation is a fresh host admission. The first phase's
                            // retained P42 attachment has already been disposed.
                            if (!('upload' in nativeInput)) {
                                const confirmationEnvironment = prepareEnvironment();
                                nativeInput = { ...nativeInput, ...confirmationEnvironment, readAccess() {
                                    const access = confirmationEnvironment.readAccess();
                                    passwordPath = access.credentialFiles[0]?.hostPath;
                                    return access;
                                } };
                            }
                            if (mode === 'volumeUploadStopRefused') {
                                // A service that doesn't stop could still write, so nothing is replaced and its name is told.
                                const refused = await Reflect.apply(adapter.confirmOwnServerNativeRestore, undefined, [{ ...nativeInput,
                                    io: { ...io, run: async (request: Parameters<typeof io.run>[0]) => request.args?.includes('stop')
                                        ? { exitCode: 1, stdout: '', stderr: 'permission denied' } : io.run(request) } }, { ...prepared, prepare: prepared }]);
                                expect(refused).toMatchObject({ kind: 'notActivated', code: 'service_not_stopped', runningService: 'worker' });
                                expect(JSON.parse(await readFile(dockerStatePath, 'utf8')).containers).toContainEqual(expect.objectContaining({
                                    State: expect.objectContaining({ Status: 'running' }),
                                    Mounts: [expect.objectContaining({ Name: capture.destination.currentVolume })] }));
                                return;
                            }
                            const restored = await Reflect.apply(adapter.confirmOwnServerNativeRestore, undefined, [nativeInput,
                                { ...prepared, prepare: prepared }]);
                            if (uploadVolume) {
                                const tool = await exec.systemTools.resolve({ toolId: 'docker', purpose: 'deployment-native-compose', cwd: source.rootPath });
                                const marker = await exec.run({ executable: tool.executable, cwd: source.rootPath,
                                    args: ['compose', '--file', join(source.rootPath, 'compose.yaml'), 'exec', '-T', 'worker', 'cat', '/data/restored.txt'] });
                                expect(marker.termination.observed).toMatchObject({ kind: 'exit', exitCode: 0 });
                                expect(Buffer.from(marker.stdout).toString('utf8')).toBe(staleMount ? 'incumbent\n' : 'restored\n');
                            }
                            const nativeOperations = (await docker.readInvocations()).slice(-8).map(row => row.args.slice(0, 3));
                            if (staleMount) {
                                expect(await readFile(join(root, 'tools', `volume-${capture.destination.stagingVolume}`, 'restored.txt'), 'utf8'))
                                    .toBe('restored\n');
                                expect(restored, 'A verified stage with the running service still mounted on incumbent data must roll back')
                                    .toMatchObject({ kind: 'rolledBack', verified: false });
                            } else expect(restored, JSON.stringify({ restored, nativeOperations, nativeFailures: await docker.readFailures() }))
                                .toMatchObject(mode === 'volumeRestoreFailure'
                                    ? { kind: 'rolledBack', verified: false, nextAction: 'checkServiceHealth', code: 'restore_failed',
                                        failureCause: { phase: 'deployment.native.compose.native_compose_command_failed' } }
                                    : { kind: 'restored', verified: true });
                            const stateAfter = JSON.parse(await readFile(`${root}/tools/docker-state.json`, 'utf8'));
                            expect(stateAfter.containers.filter((row: { State: { Status: string }; Config: { Labels: Record<string, string> } }) =>
                                row.State.Status === 'running' && row.Config.Labels['com.docker.compose.service'] === 'worker'))
                                .toEqual([expect.objectContaining({ Mounts: [expect.objectContaining({ Name: staleMount || mode === 'volumeRestoreFailure'
                                    ? capture.destination.currentVolume : capture.destination.stagingVolume })] })]);
                            const volumesAfter = stateAfter.volumes.map((row: { name: string }) => row.name);
                            expect(volumesAfter).toContain(capture.destination.currentVolume);
                            if (mode === 'volumeRestore' || mode === 'volumeUpload') {
                                expect(volumesAfter).not.toContain('first-data');
                                expect(restored).toMatchObject({ replacedCopy: { name: capture.destination.currentVolume } });
                                expect(restored).not.toHaveProperty('earlierCopies');
                                // The restored volume counts as the Environment's data and names what it replaced.
                                expect(stateAfter.volumes.find((row: { name: string }) => row.name === capture.destination.stagingVolume))
                                    .toMatchObject({ project: bound.project, replaces: capture.destination.currentVolume });
                            } else {
                                expect(volumesAfter).toContain('first-data');
                                if (mode === 'volumeRestoreNoHealthCheck') expect(restored).toMatchObject({ earlierCopies: { names: ['first-data'] } });
                                if (mode === 'volumeRestoreStopped') expect(restored.earlierCopies).toEqual({ names: ['first-data'] });
                            }
                            if (mode === 'volumeRestoreStopped') expect(stateAfter.containers.filter((row: { Config: { Labels: Record<string, string> } }) =>
                                row.Config.Labels['com.docker.compose.service'] === 'writer')).toEqual([
                                expect.objectContaining({ Id: stoppedWriter.Id, State: expect.objectContaining({ Status: 'exited' }) })]);
                            const requests = (await docker.readInvocations()).filter(row => row.args[0] === 'create' && row.args.includes('restore'));
                            if (uploadVolume) {
                                const tarRequests = (await docker.readInvocations()).filter(row => row.args[0] === 'create' && row.args.includes('/bin/tar'));
                                expect(tarRequests).toHaveLength(2);
                                const extraction = tarRequests.find(row => row.args.includes('-xf'));
                                expect(extraction?.args).toContain('type=volume,source=happier-volume-restore-stage,target=/happier/staging,volume-nocopy');
                                expect(extraction?.args).toContain('--read-only');
                                expect(extraction?.args).toContain('none');
                                expect(tarRequests.some(row => row.args.includes('--repo') || row.args.includes('RESTIC_PASSWORD_FILE'))).toBe(false);
                            } else {
                                expect(requests).toHaveLength(1);
                                expect(requests[0]?.args).toContain('--verify');
                                expect(requests[0]?.args).toContain('type=volume,source=happier-volume-restore-stage,target=/happier/staging,volume-nocopy');
                            }
                            return;
                        }
                        if (mode === 'volumeBackup' || mode === 'volumeBackupFailure') {
                            const result = await adapter.withOwnServerNativeBackup(input, undefined, native =>
                                native.executeBackup(buildResticRequestV1({ access: native.access,
                                    environmentId: source.environmentId, command: { kind: 'backupPaths', sourceId: 'uploads', paths: ['/happier/source'] } }),
                                { kind: 'volume', sourceId: 'uploads', service: 'worker', volume: 'data', consistency: 'stopDuringCopy' }));
                            expect(result).toMatchObject({ kind: 'completed', exitCode: mode === 'volumeBackupFailure' ? 7 : 0 });
                            expect(expectedDownServices).toEqual([['worker'], []]);
                            const events = (await readFile(boundary.eventsFile, 'utf8')).trim().split('\n').map(line => JSON.parse(line));
                            expect(events.filter(row => row.kind === 'nativeControl').map(row => [row.operation, row.services]))
                                .toEqual([['stop', ['worker']], ['start', ['worker']]]);
                            expect(events.some(row => row.kind === 'postgres')).toBe(false);
                            const create = (await docker.readInvocations()).find(row => row.args[0] === 'create' && row.args.includes('backup'));
                            expect(create?.args).toContain('type=volume,source=fixture-physical-data,target=/happier/source,readonly,volume-nocopy');
                            return;
                        }
                        if (mode === 'repositoryOnly') {
                            const result = await adapter.withOwnServerNativeBackup(input, undefined, native =>
                                native.executeBackup(buildResticRequestV1({ access: native.access,
                                    environmentId: source.environmentId, command: { kind: 'config' } })));
                            expect(result).toMatchObject({ kind: 'completed', exitCode: 0 });
                            return;
                        }
                        if (mode === 'safety') await adapter.observeOwnServerNativeRestoreDestination(input, {
                            operationId: 'username-observation', environmentId: source.environmentId, revision: 1, target: destination });
                        const capture = { source: sourceManifest, destination, sourceFormat: 'postgresCustom' as const };
                        // Prepare/confirm are separate real lifecycle invocations; each owns
                        // one preparation, and prepare leaves no password file behind.
                        const configuration: DeploymentBackupConfigurationV1 = { configRevision: 1,
                            destinationRef: { pluginId: 'example.storage', localId: 's3' }, occurrenceId: 'storage', config: { bucket: 'backup' },
                            credentialBindings: roles.map(role => ({ purpose: 'backupDestination', configKey: 'destination', role })),
                            sources: [{ kind: 'dump', sourceId: 'safety', service: 'worker', consistency: 'logical' }],
                            ownership: { environmentId: source.environmentId, prefix: source.environmentId }, retention: { kind: 'keepEverything' } };
                        if (mode === 'vaultFolder') {
                            const phrase = 'repository-private';
                            const digest = (value: string) => createHash('sha256').update(value).digest('hex');
                            const sampled = 's3:https://fixture.invalid/vault/sample';
                            const chosen = 's3:https://fixture.invalid/vault/chosen';
                            const state = JSON.parse(await readFile(boundary.stateFile, 'utf8'));
                            const cases = [
                                { repository: sampled, passwordDigest: digest(phrase), outcome: 'prepared' },
                                { repository: chosen, passwordDigest: digest('different-fixture-phrase'), outcome: 'backup_vault_recovery_required' },
                                { repository: chosen, passwordDigest: undefined, outcome: 'backup_repository_missing' },
                                { repository: chosen, passwordDigest: digest(phrase), outcome: 'prepared' },
                            ];
                            const outcomes: string[] = [];
                            for (const { repository, passwordDigest, outcome } of cases) {
                                await writeFile(boundary.stateFile, JSON.stringify({ ...state,
                                    repositoryPasswordDigests: { [sampled]: digest(phrase), [chosen]: passwordDigest },
                                    missingRepositoryPrefix: passwordDigest === undefined ? chosen : undefined }));
                                await writeFile(boundary.eventsFile, '');
                                const vault = backupEnvironment.createDeploymentBackupEnvironmentForHost({
                                    repository, signal: context.operation.signal!, isCurrent: () => true,
                                    backupVaultCredentials: { repositoryPassword: phrase, accessKeyId: 'fixture-access',
                                        secretAccessKey: 'fixture-secret', readOnly: true },
                                    preparation: { environmentId: source.environmentId, machineId: source.machineId,
                                        installationId: source.installationId, installationXWingSeed: restoreKeys.xWingSeed,
                                        bindings: [], grants: [], backupDestinationUses: [],
                                        backupConfigBaseDir: root, assertCurrent: source.assertCurrent },
                                });
                                const prepared = await adapter.prepareOwnServerNativeRestore({ ...input, ...vault, readAccess() {
                                    const selected = vault.readAccess();
                                    passwordPath = selected.credentialFiles[0]?.hostPath;
                                    return selected;
                                } }, {
                                    ...capture, operationId: 'restore-vault-folder',
                                    configuration: { ...configuration, destinationRef: BACKUP_VAULT_DESTINATION_REF_V1, credentialBindings: [] },
                                }).catch((error: unknown) => error);
                                const log = await readFile(boundary.eventsFile, 'utf8');
                                expect(log.includes(phrase)).toBe(false);
                                expect(JSON.stringify(prepared).includes(phrase)).toBe(false);
                                const events = log.trim().split('\n').filter(Boolean).map(line => JSON.parse(line));
                                const commands = events.filter(row => row.kind === 'restic').map(row => row.argv);
                                expect(commands[0], JSON.stringify({ outcome, code: prepared instanceof Error && 'code' in prepared ? prepared.code : undefined }))
                                    .toContain(repository);
                                expect(commands[0]).toContain('config');
                                if (outcome === 'prepared') {
                                    expect(prepared).toMatchObject({ kind: 'prepared', repository: { repository } });
                                    expect(commands.some(argv => argv.includes('dump'))).toBe(true);
                                    outcomes.push('prepared');
                                } else {
                                    expect(commands).toHaveLength(1);
                                    expect(events.some(row => row.kind === 'imported' || row.kind === 'rename')).toBe(false);
                                    expect(prepared).toBeInstanceOf(Error);
                                    expect(prepared instanceof Error && prepared.message.includes(phrase)).toBe(false);
                                    const projected = projectDeploymentException(prepared);
                                    expect(JSON.stringify(projected).includes(phrase)).toBe(false);
                                    outcomes.push(projected.errorCode);
                                    const recovery = readDeploymentFailureRecoveryV1(projected.errorCode, projected.details);
                                    expect(recovery.nextAction.destination).toBe(outcome === 'backup_repository_missing' ? 'backupSetup' : 'settings');
                                }
                            }
                            expect(outcomes).toEqual(cases.map(testCase => testCase.outcome));
                            expect(JSON.stringify(await docker.readInvocations()).includes(phrase)).toBe(false);
                            return;
                        }
                        if (copying) {
                            const observed = await adapter.observeOwnServerNativeRestoreDestination(input, {
                                operationId: `restore-${mode}`, environmentId: destination.environmentId, revision: 1, target: destination });
                            expect(observed).toMatchObject({ databaseExists: true, hasMeaningfulData: true });
                            const destinationBindings = bindings.map(binding => ({ ...binding,
                                source: { kind: 'secret' as const, ref: formatSharedSavedSecretRefV1(`destination-${binding.role}`), resourceRevision: 1 } }));
                            const destinationGrants = await Promise.all(roles.map(async role => sealMachineSecretGrant({ issuer: machineSecretGrantTestIssuer, subject: { v: 1, kind: 'secret',
                                environmentId: destination.environmentId, machineId: source.machineId, installationId: source.installationId,
                                resourceId: `destination-${role}`, resourceRevision: 1 }, installationXWingPublicKey: (await machineSecretGrantTestKeys(seed)).xWingPublicKey,
                                content: { kind: 'secret', value: `destination-private-${role}` } })));
                            const openDestination = async () => backupEnvironment.createDeploymentBackupEnvironmentForHost({
                                repository: 's3:https://fixture.invalid/destination-backup', signal: context.operation.signal!, isCurrent: () => true,
                                preparation: { environmentId: destination.environmentId, machineId: source.machineId, installationId: source.installationId,
                                    installationXWingSeed: (await machineSecretGrantTestKeys(seed)).xWingSeed, bindings: destinationBindings, backupDestinationUses: destinationBindings,
                                    grants: destinationGrants, backupConfigBaseDir: root, assertCurrent: source.assertCurrent } });
                            const destinationUsernameBinding = { purpose: 'variable' as const, phase: 'runtime' as const,
                                name: 'LOGICAL_USER', grantRef: crypto.randomUUID(), source: { kind: 'value' as const, value: 'destination-database-user' } };
                            const destinationUsernameGrant = await sealMachineSecretGrant({ issuer: machineSecretGrantTestIssuer, subject: { v: 1, kind: 'environmentValues',
                                environmentId: destination.environmentId, machineId: source.machineId, installationId: source.installationId,
                                binding: { purpose: 'variable', phase: 'runtime', grantRef: destinationUsernameBinding.grantRef } },
                                installationXWingPublicKey: (await machineSecretGrantTestKeys(seed)).xWingPublicKey,
                                content: { kind: 'environmentValues', definition: destinationUsernameBinding.source,
                                    binding: { purpose: 'variable', phase: 'runtime', name: destinationUsernameBinding.name,
                                        grantRef: destinationUsernameBinding.grantRef } } });
                            // Each phase opens its own credentials and gives them up again.
                            const destinationInput = async (destinationEnvironment: Awaited<ReturnType<typeof openDestination>>) => ({ ...input, ...destinationEnvironment,
                                readAccess() {
                                    const selected = destinationEnvironment.readAccess();
                                    destinationPasswordPath = selected.credentialFiles[0]?.hostPath;
                                    return selected;
                                },
                                readDatabaseUsername: createOwnServerDatabaseUsernameReaderForHost({
                                    data: [{ engine: 'postgres', service: 'worker', logicalBackup: {
                                        adapter: 'postgres-v1', username: destinationUsernameBinding.name } }],
                                    preparation: { environmentId: destination.environmentId, machineId: source.machineId,
                                        installationId: source.installationId, installationXWingSeed: (await machineSecretGrantTestKeys(seed)).xWingSeed,
                                        bindings: [destinationUsernameBinding], grants: [destinationUsernameGrant], assertCurrent: source.assertCurrent } }) });
                            const safetyBackup = { environmentId: destination.environmentId,
                                configuration: { ...configuration, ownership: { environmentId: destination.environmentId, prefix: destination.environmentId } },
                                data: [{ engine: 'postgres' as const, service: 'worker', logicalBackup: { adapter: 'postgres-v1' as const } }] };
                            const prepared = await adapter.prepareOwnServerNativeRestore(input, { ...capture, operationId: `restore-${mode}`,
                                safetyBackup }, await destinationInput(await openDestination()));
                            expect(prepared.repository?.repository).toBe('s3:https://fixture.invalid/backup');
                            const confirmed = await adapter.confirmOwnServerNativeRestore({ ...input, ...prepareEnvironment() }, { ...capture, prepare: prepared },
                                { backup: safetyBackup, input: await destinationInput(await openDestination()) });
                            expect(confirmed).toMatchObject(mode === 'copySafetyFailure' ? { kind: 'notActivated', code: 'backup_failed' }
                                : { kind: 'restored', safetyBackup: { kind: 'verified', manifests: [{ environmentId: destination.environmentId }] } });
                            const events = (await readFile(boundary.eventsFile, 'utf8')).trim().split('\n').filter(Boolean).map(line => JSON.parse(line));
                            const sourceCommands = events.filter(row => row.kind === 'restic' && row.argv[row.argv.indexOf('--repo') + 1] === 's3:https://fixture.invalid/backup');
                            expect(sourceCommands.length).toBeGreaterThan(0);
                            expect(sourceCommands.every(row => !row.argv.includes('backup') && !row.argv.includes('init')
                                && !row.argv.includes('forget') && !row.argv.includes('prune'))).toBe(true);
                            expect(events.find(row => row.kind === 'restic' && row.argv.includes('backup'))?.argv)
                                .toContain('s3:https://fixture.invalid/destination-backup');
                            expect(events.find(row => row.kind === 'postgres' && row.argv[0] === 'pg_dump' && !row.argv.includes('--version'))?.argv)
                                .toContain('--username=destination-database-user');
                            expect(events.some(row => row.kind === 'rename')).toBe(mode !== 'copySafetyFailure');
                            expect(JSON.parse(await readFile(boundary.stateFile, 'utf8')).names).toContain(database);
                            return;
                        }
                        let recoveryReceipt: OwnServerDeploymentReceipt | undefined;
                        let restoreInput = input;
                        const forRecordedCapture = (resolved: DeploymentRestoreResolvedCaptureV1) => {
                            expect(resolved.configuration).toEqual(configuration);
                            const selectedIdentities = new Set(resolved.configuration.credentialBindings.map(environmentSecretBindingIdentityV1));
                            const environment = backupEnvironment.createDeploymentBackupEnvironmentForHost({ repository: resolved.repository.repository,
                                signal: context.operation.signal!, isCurrent: () => true, preparation: {
                                    environmentId: resolved.destination.environmentId, machineId: source.machineId, installationId: source.installationId,
                                    installationXWingSeed: restoreKeys.xWingSeed, bindings, grants,
                                    backupDestinationUses: bindings.filter(binding => selectedIdentities.has(environmentSecretBindingIdentityV1(binding))),
                                    backupConfigBaseDir: root, assertCurrent: source.assertCurrent } });
                            restoreInput = { ...input, ...environment, readAccess() {
                                const selected = environment.readAccess();
                                passwordPath = selected.credentialFiles[0]?.hostPath;
                                return { ...selected, repository: repositoryOverride ?? selected.repository };
                            } };
                            return restoreInput;
                        };
                        if (mode === 'receiptCapture' || mode === 'publicRestore' || mode === 'publicRestoreMissing' || mode === 'publicRestoreUnknown' || mode === 'publicRestoreFailure' || mode === 'publicRestoreCleanupFailure' || mode === 'rollbackUnhealthyCandidate' || mode === 'dumpFailure') {
                            const seedReceipt = createDeploymentReceiptDetailV1();
                            const approvedInputBasis = OwnServerDeploymentInputBasisV1Schema.parse({ v: 1,
                                environmentId: source.environmentId, environmentRevision: 1, targetLinkId: seedReceipt.deployment.targetLinkId,
                                targetLinkRevision: 1, sourceIntent: seedReceipt.content.sourceIntent, manifestFingerprint: 'manifest',
                                configInputDigests: [], physicalProjectName: 'project', toolVersion: '2.39.4', services: ['worker'], profiles: [],
                                members: [{ machineId: 'machine-a', installationId: 'installation-a' }], bindings: [],
                                images: seedReceipt.content.images, health: [{ service: 'worker', participates: false }] });
                            const receipt: OwnServerDeploymentReceipt = { ...seedReceipt,
                                deployment: { ...seedReceipt.deployment, environmentId: source.environmentId },
                                content: DeploymentOwnServerContentV1Schema.parse({ ...seedReceipt.content, ownServer: { approvedInputBasis } }),
                            };
                            const backup = adapter.runOwnServerNativePreMigrationBackup(input, {
                                receipt, destination, context: { signal: controller.signal },
                                backup: { environmentId: source.environmentId, configuration,
                                    data: [{ engine: 'postgres', service: 'worker', logicalBackup: { adapter: 'postgres-v1' } }] },
                                async writeTransition(request) {
                                    expect(request.expectedRevision).toBe(receipt.deployment.revision);
                                    const header = { ...receipt.deployment, contentBodyVersion: receipt.deployment.contentBodyVersion + 1 };
                                    const opened = readDeploymentReceiptArtifactV1(header, { artifactId: header.contentArtifactId,
                                        revision: { headerVersion: header.contentHeaderVersion, bodyVersion: header.contentBodyVersion },
                                        header: createDeploymentReceiptArtifactHeaderV1('Recovery', request.content), body: JSON.stringify(request.content) });
                                    if (!opened.ok) throw new Error(opened.error);
                                    expect(opened.content.ownServer?.preMigrationBackup?.source.snapshot.snapshotId).toBe('d'.repeat(64));
                                    return { ok: true, deploymentId: receipt.deployment.id, deploymentRevision: receipt.deployment.revision + 1,
                                        environmentId: source.environmentId, revision: 2, state: request.state };
                                },
                            });
                            if (mode === 'dumpFailure') {
                                const identity = readOrCreateInstallationIdentitySync();
                                const executor = createActionExecutor({
                                    deploymentBackupAction: createDeploymentBackupActionForHost({ serverId: 'home', machineId: source.machineId,
                                        async assertCurrent(context) { context.signal?.throwIfAborted(); },
                                        // The genuine native backup rejection crosses the host port unchanged.
                                        async backup() { await backup; throw new Error('Expected the native dump to fail'); },
                                    }),
                                    resolveEnvironmentApprovalScope: createDeploymentApprovalScopeResolverV1(
                                        async () => { throw new Error('Unexpected full Environment read'); },
                                        async ({ environmentId }) => ({ ok: true, environment: {
                                            id: environmentId, projectSourceId: 'source', purpose: 'standard',
                                        } })),
                                });
                                const result = await executor.execute('deployments.backups.run', { serverId: 'home',
                                    environmentId: source.environmentId, machineId: source.machineId,
                                    installationId: identity.installationId, targetLinkId: receipt.deployment.targetLinkId,
                                    deploymentId: receipt.deployment.id, expectedRevision: receipt.deployment.revision, configRevision: 1,
                                }, { surface: 'cli', authority: 'present_user', serverId: 'home', runtimeAccountId: 'account',
                                    bypassApprovals: true, actionRequestId: 'native-dump-failure',
                                    operationAcceptance: { actionId: 'deployments.backups.run', operationId: 'native-dump-failure', accept() {} } });
                                expect(result).toMatchObject({ ok: false, errorCode: 'backup_failed',
                                    details: { nativeFailure: { exitCode: 7, stderr: expect.stringContaining('pg_dump: connection for user'),
                                        stderrTruncated: false } } });
                                expect(JSON.stringify(result)).not.toContain(username);
                                expect(JSON.stringify(result)).not.toContain(JSON.stringify(username).slice(1, -1));
                                expect(JSON.parse(await readFile(boundary.stateFile, 'utf8')).safetySnapshot).toBeUndefined();
                                expect(await docker.readOperationContainerIds()).toEqual([]);
                                return;
                            }
                            const completed = await backup;
                            if (mode === 'receiptCapture') {
                                const observer = activation.authorizeServiceObserver();
                                try {
                                    expect(observer.secretRedactionLease?.redact(username)).not.toContain(username);
                                    expect(observer.secretRedactionLease?.redact(JSON.stringify(username)))
                                        .not.toContain(JSON.stringify(username).slice(1, -1));
                                } finally { await observer.release(); }
                            }
                            recoveryReceipt = completed.receipt;
                            expect(recoveryReceipt.content.ownServer?.preMigrationBackup?.target.database).toBe(database);
                            expect(recoveryReceipt.content.ownServer?.preMigrationBackup?.repository.repository).toBe('s3:https://fixture.invalid/backup');
                            repositoryOverride = 's3:https://fixture.invalid/changed-destination';
                            // ID selection refuses before a fresh P42 acquisition/native effect.
                            passwordPath = undefined;
                            await expect(adapter.prepareOwnServerNativeRestore(forRecordedCapture, { operationId: 'unknown-backup', destination,
                                receipt: recoveryReceipt, restoreBackupId: 'f'.repeat(64) })).rejects.toMatchObject({ code: 'backup_required' });
                            expect(passwordPath).toBeUndefined();
                        }
                        if (mode === 'publicRestore' || mode === 'publicRestoreMissing' || mode === 'publicRestoreUnknown' || mode === 'publicRestoreFailure' || mode === 'publicRestoreCleanupFailure' || mode === 'rollbackUnhealthyCandidate') {
                            if (!recoveryReceipt) throw new Error('Expected the completed pre-migration receipt');
                            const action = DeploymentRollbackActionInputV1Schema.parse({ serverId: 'home',
                                environmentId: source.environmentId, deploymentId: 'retained-code', restoreBackupId: 'd'.repeat(64) });
                            if (!('restoreBackupId' in action) || !action.restoreBackupId) throw new Error('Expected rollback restoreBackupId');
                            for (const scenario of ['unknown', 'otherEnvironment', 'foreignSnapshot', 'noBackup'] as const) {
                                const receipt = structuredClone(recoveryReceipt);
                                if (scenario === 'otherEnvironment') receipt.deployment.environmentId = 'other-environment';
                                if (scenario === 'foreignSnapshot') receipt.content.ownServer!.preMigrationBackup!.source.snapshot.tags = ['happier', 'env:other'];
                                if (scenario === 'noBackup') delete receipt.content.ownServer!.preMigrationBackup;
                                let factories = 0;
                                await expect(adapter.executeOwnServerNativeRestore(capture => { factories++; return forRecordedCapture(capture); }, {
                                    receipt, operationId: 'public-restore', destination,
                                    restoreBackupId: scenario === 'unknown' ? 'f'.repeat(64) : action.restoreBackupId!,
                                })).rejects.toMatchObject({ code: scenario === 'otherEnvironment' ? 'stale_input' : 'backup_required' });
                                expect(factories).toBe(0);
                            }
                            if (mode === 'publicRestoreUnknown') {
                                // The destination changed after admission. Preserve the restore owner's
                                // uncertainty rather than reclassifying it as terminal failure.
                                await boundary.setDatabaseNameObservations([[database, destination.stagingDatabase]]);
                                await expect(adapter.executeOwnServerNativeRestore(forRecordedCapture, {
                                    receipt: recoveryReceipt, operationId: 'public-restore-unknown', destination,
                                    restoreBackupId: action.restoreBackupId!,
                                })).rejects.toMatchObject({ code: 'outcome_unknown', details: { kind: 'outcome_unknown' } });
                                return;
                            }
                            if (mode === 'publicRestoreFailure') {
                                const failure = await adapter.executeOwnServerNativeRestore(forRecordedCapture, {
                                    receipt: recoveryReceipt, operationId: 'public-restore-failure', destination,
                                    restoreBackupId: action.restoreBackupId!,
                                }).then(() => { throw new Error('Expected native integrity failure'); }, error => {
                                    expect(error).toMatchObject({ code: 'restore_failed', details: {
                                        kind: 'notActivated', nativeFailure: { exitCode: 1, stderr: '', stderrTruncated: false },
                                    } });
                                    return projectDeploymentFailure('restore_failed', error);
                                });
                                expect(failure).toMatchObject({ ok: false, errorCode: 'restore_failed', details: {
                                    nativeFailure: { exitCode: 1, stderr: '', stderrTruncated: false },
                                } });
                                return;
                            }
                            if (mode === 'publicRestoreCleanupFailure') {
                                const failure = await adapter.executeOwnServerNativeRestore(forRecordedCapture, {
                                    receipt: recoveryReceipt, operationId: 'public-restore-cleanup-failure', destination,
                                    restoreBackupId: action.restoreBackupId!,
                                }).then(() => { throw new Error('Expected native import failure'); }, error => {
                                    expect(error).toMatchObject({ details: { kind: 'notActivated',
                                        recoveryFailureCause: { errorCode: 'restore_failed' } } });
                                    return projectDeploymentFailure('restore_failed', error);
                                });
                                expect(failure).toMatchObject({ ok: false, errorCode: 'restore_failed',
                                    failureCause: { nativeErrorReason: 'postgresql_amcheck_create_denied' },
                                    details: {
                                        nativeFailure: { exitCode: 1, stderr: 'pg_restore: ERROR:  permission denied to create extension "amcheck"' },
                                        recoveryFailureCause: { errorCode: 'restore_failed' } } });
                                return;
                            }
                            const admitted: DeploymentRestoreResolvedCaptureV1[] = [];
                            const beforeRestore = (await docker.readInvocations()).length;
                            const restored = await adapter.executeOwnServerNativeRestore(capture => {
                                admitted.push(capture); return forRecordedCapture(capture);
                            }, {
                                receipt: recoveryReceipt, operationId: 'public-restore', destination, restoreBackupId: action.restoreBackupId!,
                            });
                            expect(restored).toMatchObject({ kind: 'restored', verified: mode !== 'publicRestoreMissing',
                                ...(mode === 'publicRestoreMissing' ? { integrity: { kind: 'unavailable', reason: 'amcheck_extension_missing',
                                    nextAction: 'installAmcheckAndRunIntegrityCheck' } } : {}),
                                source: recoveryReceipt.content.ownServer!.preMigrationBackup!.source, destination });
                            const recorded = recoveryReceipt.content.ownServer!.preMigrationBackup!;
                            expect(admitted).toEqual([{ source: recorded.source, sourceFormat: recorded.sourceFormat,
                                destination, configuration: recorded.configuration, repository: recorded.repository }]);
                            const nativeCalls = (await docker.readInvocations()).slice(beforeRestore);
                            if (mode === 'rollbackUnhealthyCandidate') {
                                const dockerState = JSON.parse(await readFile(join(root, 'tools', 'docker-state.json'), 'utf8'));
                                expect(dockerState.health.worker).toBe('unhealthy');
                                const events = (await readFile(boundary.eventsFile, 'utf8')).trim().split('\n').map(line => JSON.parse(line));
                                expect(events).toContainEqual(expect.objectContaining({ kind: 'postgres', argv: expect.arrayContaining(['SELECT 1']) }));
                            }
                            // P42 creates a unique private directory per credential group.
                            // Observe its actual file mounts across both native phases.
                            const credentialGroups = nativeCalls
                                .flatMap(call => call.args.filter(arg => arg.includes('target=/run/happier/backup/repository-password')));
                            expect(credentialGroups.length).toBeGreaterThan(0);
                            expect(new Set(credentialGroups).size).toBe(1);
                            return;
                        }
                        const safetyBackup = { environmentId: source.environmentId, configuration,
                            data: [{ engine: 'postgres' as const, service: 'worker', logicalBackup: { adapter: 'postgres-v1' as const } }] };
                        const prepared = recoveryReceipt ? await adapter.prepareOwnServerNativeRestore(forRecordedCapture,
                            { receipt: recoveryReceipt, restoreBackupId: 'd'.repeat(64), destination, operationId: `restore-${mode}` })
                            : await adapter.prepareOwnServerNativeRestore(input, { ...capture, operationId: `restore-${mode}`,
                            ...(mode === 'safety' ? { safetyBackup } : {}) });
                        const preparedPassword = passwordPath;
                        if (!preparedPassword) throw new Error('Expected actual P42 password material');
                        await expect(access(preparedPassword)).rejects.toMatchObject({ code: 'ENOENT' });
                        // The standalone prepare phase retired its attachment.
                        // A separately admitted confirmation owns fresh P42 material.
                        if ('kind' in prepared.source && prepared.source.kind === 'upload') throw new Error('Expected repository restore preparation');
                        if (!prepared.repository || prepared.sourceFormat === 'postgresSql' || prepared.sourceFormat === 'volumeTar') {
                            throw new Error('Expected repository restore format and target');
                        }
                        restoreInput = forRecordedCapture({ source: prepared.source, sourceFormat: prepared.sourceFormat,
                            destination: prepared.destination, configuration, repository: prepared.repository });
                        let watcher: ReturnType<typeof watch> | undefined;
                        const stopped = mode === 'cancel' ? new Promise<void>((resolve, reject) => {
                            let issued = false;
                            watcher = watch(join(root, 'tools'), (_event, file) => {
                                if (String(file) !== 'restore-events.jsonl' || issued) return;
                                void (async () => {
                                    const events = await readFile(boundary.eventsFile, 'utf8');
                                    if (!events.includes('"kind":"rename"') || issued) return;
                                    issued = true;
                                    watcher?.close();
                                    expect(context.operation.signal?.aborted).toBe(false);
                                    if (!passwordPath) throw new Error('Expected retained backup material');
                                    await access(passwordPath);
                                    controller.abort();
                                    expect(pending).toBe(1);
                                    expect(context.operation.signal?.aborted).toBe(false);
                                    await access(passwordPath);
                                    await writeFile(join(root, 'tools', 'release-rename'), 'release');
                                    resolve();
                                })().catch(reject);
                            });
                        }) : Promise.resolve();
                        try {
                            const [result] = await Promise.all([
                                adapter.confirmOwnServerNativeRestore(restoreInput, { source: prepared.source, sourceFormat: prepared.sourceFormat,
                                    destination: prepared.destination, prepare: prepared },
                                    mode === 'safety' ? { backup: safetyBackup, input: restoreInput } : undefined), stopped,
                            ]);
                            if (mode === 'safety') expect(result.safetyBackup).toMatchObject({ kind: 'verified',
                                manifests: [{ snapshot: { snapshotId: 'd'.repeat(64) }, producerChecksumSha256: sourceManifest.producerChecksumSha256 }] });
                            expect(result).toMatchObject(mode === 'failure'
                                ? { kind: 'notActivated', verified: false, code: 'restore_failed',
                                    nativeFailure: { exitCode: 1, stderr: '', stderrTruncated: false } }
                                : mode === 'healthFailure' || mode === 'cancelPublication' ? { kind: 'rolledBack', verified: false, code: 'restore_failed' }
                                    : mode === 'amcheckMissing' ? { kind: 'restored', verified: false, nextAction: 'installAmcheckAndRunIntegrityCheck',
                                        integrity: { kind: 'unavailable', reason: 'amcheck_extension_missing', nextAction: 'installAmcheckAndRunIntegrityCheck' } }
                                    : { kind: 'restored', verified: true });
                            if (mode === 'success') {
                                expect(progressPhases).toContain('restore.restore.running');
                                expect(progressPhases).toContain('restore.health.completed');
                                expect(result.steps).toContainEqual({ id: 'restore', status: 'completed' });
                            }
                            expect(pending).toBe(mode === 'cancel' || mode === 'cancelPublication' ? 1 : 0);
                            if (mode === 'cancel' || mode === 'cancelPublication') expect(context.operation.signal?.aborted).toBe(true);
                        } finally { watcher?.close(); }
                    });
                    };
                    if (mode === 'volumeBackup' || mode === 'volumeBackupFailure') {
                        const spec = getActionSpec('deployments.backups.run');
                        const runner = createActionOperationRunner({ store: operationStore, generateOperationId: () => 'native-backup',
                            resolveAction: () => ({ actionId: spec.id, title: spec.title, operation: spec.operation }) });
                        const observed = await runner.observe({ actionId: spec.id, scope: operationScope, input: {},
                            execute: async ({ publishOwnerUpdate }) => {
                                publishExpectedDown = createOwnServerExpectedDownPublisher({ serverId: 'home',
                                    environmentId: source.environmentId, targetLinkId: 'link', deploymentId: 'deployment',
                                    machineId: source.machineId, installationId: source.installationId,
                                    environmentInstanceId: 'instance', operation: 'backup',
                                    context: { operationOwnerUpdate: { update: publishOwnerUpdate } }, readDomains: async () => [] });
                                await executeNative();
                                return { ok: true, result: {} };
                            } });
                        expect(observed).toMatchObject({ ok: true });
                    } else await executeNative();
                } catch (error) {
                    if (mode !== 'missingTool') throw error;
                    expect(error).toMatchObject({ code: 'unsupported_action' });
                } finally { await activation.dispose(); }
                if (mode === 'volumeUpload' || mode === 'volumeUploadStopRefused' || mode === 'volumeUploadStaleMount' || mode === 'volumeRender' || mode === 'sqlUploadUnsafe' || mode === 'sqlUploadBinary' || mode === 'sqlUploadCustom' || mode === 'sqlUploadCustomChunks') { expect(passwordPath).toBeUndefined(); return; }
                if (!passwordPath) throw new Error('Expected an acquired backup environment');
                if (mode === 'dumpFailure') {
                    // Natural dump exit plus the exact restic helper's proven
                    // removal settles custody despite an invalid backup stream.
                    await expect(access(passwordPath)).rejects.toMatchObject({ code: 'ENOENT' });
                    await machineNativeEffectAdmission.run({ operation: { operationId: 'backup-reconcile', kind: 'backup' },
                        keys: render.keys, settleNative: project.settleNative }, async () => {});
                }
                await expect(access(passwordPath)).rejects.toMatchObject({ code: 'ENOENT' });
                if (mode === 'vaultFolder') {
                    expect(await docker.readOperationContainerIds()).toEqual([]);
                    return;
                }
                if (copying) {
                    if (!destinationPasswordPath) throw new Error('Expected destination-owned backup credentials');
                    await expect(access(destinationPasswordPath)).rejects.toMatchObject({ code: 'ENOENT' });
                    expect(await docker.readOperationContainerIds()).toEqual([]);
                    return;
                }
                const events = (await readFile(boundary.eventsFile, 'utf8')).trim().split('\n').filter(Boolean).map(line => JSON.parse(line));
                if (mode !== 'repositoryOnly' && mode !== 'mongoBackupRestore') {
                    const commands = events.filter(row => row.kind === 'postgres');
                    for (const command of commands) {
                        if (command.argv.includes('--version') || command.argv.includes('--username=restore-stage') || mode === 'success') expect(command.argv).not.toContain(`--username=${username}`);
                        else expect(command.argv).toContain(`--username=${username}`);
                    }
                }
                if (mode === 'backupNotRunning' || mode === 'backupNoneRunning' || mode === 'backupRestarting' || mode === 'backupVolumeRestarting' || mode === 'backupUnbound' || mode === 'sqliteBackup' || mode === 'mongoBackupRestore' || mode === 'volumeBackup' || mode === 'volumeBackupFailure' || mode === 'volumeRestore' || mode === 'volumeRestoreStopped' || mode === 'volumeRestoreNoHealthCheck' || mode === 'volumeRestoreFailure') {
                    expect(await docker.readOperationContainerIds()).toEqual([]);
                    expect(events.some(row => row.kind === 'imported')).toBe(false);
                    return;
                }
                if (mode === 'repositoryOnly') {
                    expect(events.filter(row => row.kind === 'restic')).toHaveLength(1);
                    expect(events.some(row => row.kind === 'postgres' || row.kind === 'nativeControl')).toBe(false);
                    expect(JSON.parse(await readFile(boundary.stateFile, 'utf8')).safetySnapshot).toBeUndefined();
                } else if (mode === 'missingTool') expect(events.some(row => row.argv?.[0] === 'createdb' && !row.argv.includes('--version'))).toBe(false);
                else if (mode === 'publicRestoreUnknown') expect(events.some(row => row.kind === 'imported')).toBe(false);
                else if (mode !== 'failure' && mode !== 'publicRestoreFailure' && mode !== 'publicRestoreCleanupFailure' && mode !== 'dumpFailure') {
                    expect(events.find(row => row.kind === 'imported')).toMatchObject({ bytes: archive.length });
                    expect(JSON.parse(await readFile(boundary.stateFile, 'utf8')).names)
                        .toEqual(mode === 'safety' ? [destination.recoveryDatabase, destination.database]
                            : [mode === 'healthFailure' || mode === 'cancelPublication' ? destination.stagingDatabase : destination.database]);
                    if (mode === 'success' || mode === 'amcheckMissing') {
                        const integrityProbes = events.filter(row => row.argv?.[0] === 'psql'
                            && row.argv.at(-1) === "SELECT EXISTS (SELECT 1 FROM pg_catalog.pg_extension WHERE extname = 'amcheck')");
                        expect(integrityProbes.map(row => row.argv.find((arg: string) => arg.startsWith('--dbname='))))
                            .toEqual(["--dbname=dbname='restore-stage'",
                                "--dbname=dbname='live\\\\db\\'=literal'"]);
                    }
                    expect(events.some(row => row.argv?.includes('--install-missing'))).toBe(false);
                    expect(events.some(row => row.argv?.[0] === 'pg_amcheck' && !row.argv.includes('--version')
                        && row.argv.at(-1) === "dbname='live\\\\db\\'=literal'")).toBe(mode !== 'amcheckMissing' && mode !== 'publicRestoreMissing');
                }
                if (mode === 'healthFailure' || mode === 'cancelPublication') {
                    expect(stoppedServices).toEqual([['writer'], [], ['writer'], []]);
                    if (mode === 'cancelPublication') {
                        expect(observedReceipt.content.machineResults).toEqual(observed.content.machineResults);
                    }
                    expect(events.filter(row => row.kind === 'nativeControl').map(row => [row.operation, row.services]))
                        .toEqual([['stop', ['writer']], ['start', ['writer']], ['stop', ['writer']], ['start', ['writer']]]);
                    expect(events.filter(row => row.kind === 'rename').map(row => [row.from, row.to]))
                        .toEqual([[destination.stagingDatabase, destination.database], [destination.database, destination.stagingDatabase]]);
                }
                if (mode === 'safety' || mode === 'receiptCapture') {
                    expect(events.find(row => row.argv?.[0] === 'pg_dump' && !row.argv.includes('--version'))?.argv)
                        .toEqual(['pg_dump', `--username=${username}`, '-Fc', '--no-owner', '--no-acl', "dbname='live\\\\db\\'=literal'"]);
                    expect(events.find(row => row.kind === 'safetyBytes')).toMatchObject({ bytes: archive.length });
                }
                if (mode === 'receiptCapture') {
                    expect(events.filter(row => row.kind === 'restic').map(row => row.argv[row.argv.indexOf('--repo') + 1]))
                        .toEqual(expect.arrayContaining(['s3:https://fixture.invalid/backup']));
                    expect(events.some(row => row.kind === 'restic' && row.argv.includes('s3:https://fixture.invalid/changed-destination'))).toBe(false);
                }
                expect(await docker.readOperationContainerIds()).toEqual([]);
            }, { nativeExecutableIo: true, ...(mode === 'backupVolumeRestarting' || mode === 'volumeBackup' || mode === 'volumeBackupFailure' || mode === 'volumeRestore' || mode === 'volumeRestoreStopped' || mode === 'volumeRestoreNoHealthCheck' || mode === 'volumeRestoreFailure' || mode === 'volumeUpload' || mode === 'volumeUploadStopRefused' || mode === 'volumeUploadStaleMount' || mode === 'volumeRender' || mode === 'sqliteBackup' ? { namedVolume: true } : {}),
                ...(mode === 'sqliteBackup' ? { sqliteRuntime: true } : {}),
                ...(mode === 'healthFailure' || mode === 'cancelPublication' || mode === 'volumeRestoreStopped' || mode === 'mongoBackupRestore' ? { writerService: true } : {}) });
        }, 60_000);
});
