import { expect, it, vi } from 'vitest';
import { plugin } from '../../../../../../packages/plugins/backup-destinations/src/manifest';
import { DeploymentBackupConfigurationV1Schema } from '@happier-dev/deployments/contracts/v1';
import { createAuthoredAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import { loadInstalledPlugins } from '@/plugins/discovery/load/installed';
import { projectLoadedPluginContributes } from '@/plugins/projection/registry/fullProjection';
import { createResolvedContributionRegistry } from '@/plugins/projection/registry/createResolvedContributionRegistry';
import { openDeploymentBackupDestinationForHost } from './backupDestination';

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
        vi.stubGlobal('fetch', vi.fn<typeof fetch>(async () => Response.json({
            endpoint: 'https://s3.us-east-005.backblazeb2.com', region: 'us-east-005', bucket: 'vault-fixture',
            prefix: 'accounts/c12345678901234567890/vault', accessKeyId: 'scoped-id', secretAccessKey: 'scoped-secret',
            expiresAt: new Date(Date.now() + 3_600_000).toISOString(), usageBytes: 0, storageBytes: 100,
        })));
        try {
            await expect(openDeploymentBackupDestinationForHost({ ...request, configuration: vault,
                context: { runtimeAccountId: 'c12345678901234567890' },
                vaultHost: { credentials: { token, encryption: null, credentialProvenance: 'api_token' },
                    serverHttpBaseUrl: 'https://home.example.test' }, materializeVaultPassword: false }))
                .resolves.toMatchObject({ repository: 's3:https://s3.us-east-005.backblazeb2.com/vault-fixture/accounts/c12345678901234567890/vault/restore',
                    credentialBindings: [] });
        } finally { vi.unstubAllGlobals(); }
    } finally { await runtime.dispose(); }
});
