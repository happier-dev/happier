import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { RESTIC_RUNTIME_V1 } from '@happier-dev/deployments';
import { expect, it, vi } from 'vitest';
import { plugin } from '../../../../../../packages/plugins/backup-destinations/src/manifest';
import { DeploymentBackupConfigurationV1Schema } from '@happier-dev/deployments/contracts/v1';
import { createAuthoredAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import { loadInstalledPlugins } from '@/plugins/discovery/load/installed';
import { projectLoadedPluginContributes } from '@/plugins/projection/registry/fullProjection';
import { createResolvedContributionRegistry } from '@/plugins/projection/registry/createResolvedContributionRegistry';
import { openDeploymentBackupDestinationForHost } from './backupDestination';
import { createDeploymentBackupActionForHost } from '../../actions/backups';
import { createVaultRepositoryPasswordCustody } from '../../backups/vaultRepositoryPassword';
import { configuration as cliConfiguration, reloadConfiguration } from '@/configuration';
import { readOrCreateInstallationIdentity } from '@/daemon/identity/store';
import { createEnvKeyScope } from '@/testkit/env/envScope';
import { nativeRestic0191 } from '@/daemon/local/services/launch/nativeResticRegistry.testkit';
import { installRestoreBoundary } from './nativeRestore.testkit';
import { createOwnServerDockerBoundary } from './ownServerDeployment.testkit';
import { withTempDir } from '@/testkit/fs/tempDir';
import { DEPLOYMENT_BACKUP_RUN_ACTION_ID_V1 } from '@happier-dev/protocol/deployments/deploymentActionIdsV1';

it('opens a saved path-addressed S3 destination from a cold admitted runtime', async () => {
    // Recorded #100 shape: configuration and all three role bindings exist,
    // while an enabled destination need not have executed an Action yet.
    const runtime = await createAuthoredAdmittedPluginRuntimeFixture({
        plugins: [{ manifest: plugin.manifest,
            files: { [plugin.manifest.entrypoints.daemon]: 'export function activate() {}', 'package.json': '{"type":"module"}' },
            instantiateCommittedModule: () => ({ activate: plugin.activate }) }],
        async resolveContributes(happyHomeDir) {
            return createResolvedContributionRegistry(projectLoadedPluginContributes({
                loadResult: await loadInstalledPlugins({ happyHomeDir }), provenance: 'external',
            }));
        },
        coldStart: true,
    });
    try {
        const occurrenceId = runtime.registry.readPluginOccurrenceId(plugin.manifest.id);
        expect(occurrenceId).toBeTruthy();
        expect(runtime.registry.targetActionInvocations.has(plugin.manifest.id, 's3/open')).toBe(false);
        const configuration = DeploymentBackupConfigurationV1Schema.parse({ configRevision: 1,
            destinationRef: { pluginId: plugin.manifest.id, localId: 's3' }, occurrenceId,
            config: { endpoint: 'http://minio.invalid:9000', bucket: 'backups', prefix: 'qa',
                region: 'us-east-1', addressing: 'path' },
            credentialBindings: ['repositoryPassword', 'accessKeyId', 'secretAccessKey'].map(role => ({
                purpose: 'backupDestination', configKey: 'destination', role })),
            sources: [{ kind: 'dump', sourceId: 'database', service: 'postgres', consistency: 'logical' }],
            ownership: { environmentId: 'environment', prefix: 'restore' }, retention: { kind: 'keepEverything' },
        });
        const request = { registry: runtime.registry, configuration, context: {}, signal: new AbortController().signal };
        await expect(openDeploymentBackupDestinationForHost(request)).resolves.toEqual({
            repository: 's3:http://minio.invalid:9000/backups/qa/restore',
            credentialBindings: configuration.credentialBindings, s3: { region: 'us-east-1', addressing: 'path' },
        });
        // The same captured configuration also remains usable after activation.
        await expect(openDeploymentBackupDestinationForHost(request)).resolves.toMatchObject({
            credentialBindings: configuration.credentialBindings,
        });
        const vault = DeploymentBackupConfigurationV1Schema.parse({ ...configuration,
            destinationRef: { pluginId: plugin.manifest.id, localId: 'happier-vault' },
            config: {}, credentialBindings: [] });
        const token = `${Buffer.from('{}').toString('base64url')}.${Buffer.from(JSON.stringify({ sub: 'c12345678901234567890' })).toString('base64url')}.signature`;
        await expect(openDeploymentBackupDestinationForHost({ ...request, configuration: vault,
            context: { runtimeAccountId: 'c12345678901234567891' },
            vaultHost: { credentials: { token, encryption: null, credentialProvenance: 'api_token' },
                serverHttpBaseUrl: 'https://home.example.test' } })).rejects.toMatchObject({ code: 'backup_required' });
        const accountId = 'c12345678901234567890';
        const requestedBytes: number[] = [];
        let entitled = true;
        let repositoryPrefix: string | null = null;
        const termsAcceptance = { version: '2026-01-01', previewProof: 'A'.repeat(43) };
        vi.stubGlobal('fetch', vi.fn<typeof fetch>(async (_url, init) => {
            const body = JSON.parse(String(init?.body));
            requestedBytes.push(body.requestedBytes);
            const recovering = body.operation === 'recover';
            if (!entitled) return Response.json({ error: 'vault_entitlement_required' }, { status: 403 });
            // New terms are accepted by the same request that sets a destination up.
            if (repositoryPrefix && body.termsAcceptance?.version !== termsAcceptance.version) {
                return Response.json({ error: 'terms_acceptance_required' }, { status: 403 });
            }
            return Response.json({
                endpoint: 'https://s3.us-east-005.backblazeb2.com', region: 'us-east-005', bucket: 'vault-fixture',
                prefix: 'accounts/c12345678901234567890/vault', accessKeyId: 'scoped-id', secretAccessKey: 'scoped-secret',
                expiresAt: new Date(Date.now() + 3_600_000).toISOString(), usageBytes: 7, storageBytes: 100,
                ...(recovering ? { repositoryPrefix } : {}),
            });
        }));
        try {
            await expect(openDeploymentBackupDestinationForHost({ ...request, configuration: vault,
                context: { runtimeAccountId: 'c12345678901234567890' },
                vaultHost: { credentials: { token, encryption: null, credentialProvenance: 'api_token' },
                    serverHttpBaseUrl: 'https://home.example.test' }, materializeVaultPassword: false }))
                .resolves.toMatchObject({ repository: 's3:https://s3.us-east-005.backblazeb2.com/vault-fixture/accounts/c12345678901234567890/vault/restore',
                    credentialBindings: [] });
            await withTempDir('backup-vault-admission-', async homeDir => {
                const env = createEnvKeyScope(['HAPPIER_HOME_DIR', 'PATH']);
                const toolDirectory = join(homeDir, 'tools');
                const otherMachinePassword = Buffer.alloc(32, 4).toString('base64url');
                const docker = await createOwnServerDockerBoundary(toolDirectory);
                await docker.registerRecordedImage('restic', RESTIC_RUNTIME_V1.image, nativeRestic0191);
                await installRestoreBoundary(homeDir, 'normal', { toolDirectory, environmentId: 'other',
                    repositoryPasswordDigest: createHash('sha256').update(otherMachinePassword).digest('hex') });
                try {
                    env.patch({ HAPPIER_HOME_DIR: homeDir, PATH: `${toolDirectory}:${process.env.PATH ?? ''}` });
                    reloadConfiguration();
                    const installationId = (await readOrCreateInstallationIdentity()).installationId;
                    const backupRequest = { ...request, configuration: vault, vaultOperation: 'backup' as const,
                        vaultHost: { credentials: { token, encryption: null, credentialProvenance: 'api_token' as const },
                            serverHttpBaseUrl: 'https://home.example.test' } };
                    const actionId = DEPLOYMENT_BACKUP_RUN_ACTION_ID_V1;
                    const context = { runtimeAccountId: accountId, operationAcceptance: { actionId, operationId: 'run', accept() {} } };
                    const execute = createDeploymentBackupActionForHost({ serverId: 'home', machineId: 'machine',
                        assertCurrent: async () => {},
                        backup: async ({ context }) => {
                            await openDeploymentBackupDestinationForHost({ ...backupRequest, context });
                            throw new Error('Expected the Vault to refuse without its entitlement');
                        },
                    });
                    const run = () => execute(actionId, { serverId: 'home', machineId: 'machine', installationId,
                        environmentId: 'environment', targetLinkId: 'runtime', deploymentId: 'deployment',
                        configRevision: 1, expectedRevision: 1 }, context);
                    requestedBytes.length = 0;
                    // An interrupted setup left bytes but no repository: the first backup opens with a key of its own, its phrase unsaved.
                    const opened = await openDeploymentBackupDestinationForHost({ ...backupRequest, context });
                    expect(opened.repository).toContain('/vault/restore');
                    expect(requestedBytes).toEqual([0, 1]);
                    const custody = createVaultRepositoryPasswordCustody({ homeDir, keyFile: cliConfiguration.deviceLocalSecretKeyFile });
                    expect(await custody.readRecoveryState(accountId)).toBe('notSaved');
                    // The next one keeps that key.
                    const next = await openDeploymentBackupDestinationForHost({ ...backupRequest, context });
                    expect(next.backupVaultCredentials?.repositoryPassword).toBe(opened.backupVaultCredentials?.repositoryPassword);
                    expect(opened.backupVaultCredentials?.repositoryPassword).toBe(await custody.read(accountId));

                    // Another Machine filled the Vault meanwhile: this key may not start a second repository with another phrase.
                    const initialize = () => openDeploymentBackupDestinationForHost({ ...backupRequest, vaultInitializes: true, termsAcceptance, context });
                    expect((await initialize()).backupVaultCredentials?.repositoryPassword).toBe(opened.backupVaultCredentials?.repositoryPassword);
                    repositoryPrefix = 'other';
                    await expect(initialize()).rejects.toMatchObject({ code: 'backup_vault_recovery_required' });
                    await custody.importRecovery(accountId, `happier-vault-v1:${otherMachinePassword}`, async () => 'verified');
                    expect((await initialize()).backupVaultCredentials?.repositoryPassword).toBe(otherMachinePassword);

                    entitled = false;
                    await expect(run()).resolves.toMatchObject({ ok: false, errorCode: 'vault_entitlement_required' });
                } finally {
                    env.restore();
                    reloadConfiguration();
                }
            });
        } finally { vi.unstubAllGlobals(); }
    } finally { await runtime.dispose(); }
});
