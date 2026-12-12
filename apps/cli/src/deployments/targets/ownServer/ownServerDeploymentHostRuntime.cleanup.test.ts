import { afterEach, describe, expect, it, vi } from 'vitest';
import { logger } from '@/ui/logger';
import { createDeploymentEnvironmentDetailV1 } from '@happier-dev/deployments/testing/v1';
import { DeploymentBackupConfigurationV1Schema } from '@happier-dev/deployments/contracts/v1';
import { prepareS3Destination } from '@happier-dev/plugins-backup-destinations';
import * as deploymentExecEnvPort from '@/deployments/secrets/deploymentExecEnvPort';
import { prepareOwnServerPreMigrationBackupOperandsForHost } from './backupDestination';
import { createOwnServerDeploymentRuntimeForHost } from './ownServerDeploymentHostRuntime';
import * as identityStore from '@/daemon/identity/store';
import * as pathsModule from './paths';
import * as nativeRuntimeModule from './nativeRuntime';
import nacl from 'tweetnacl';
import { readMachineSecretGrantTestSeedForIdentity } from '@/deployments/secrets/machineSecretGrant.testkit';

describe('ownServerDeploymentHostRuntime and backupDestination cleanup never replaces primary result', () => {
    afterEach(() => {
        vi.restoreAllMocks();
    });

    it('prepareOwnServerPreMigrationBackupOperandsForHost preserves unsupported_action error when prepared.dispose rejects', async () => {
        const warnLocalFile = vi.spyOn(logger, 'warnLocalFile').mockImplementation(() => {});
        const dispose = vi.fn().mockRejectedValue(new Error('backup_env_dispose_failed'));
        vi.spyOn(deploymentExecEnvPort, 'createDeploymentBackupEnvironmentForHost').mockReturnValue({
            execEnv: {} as never,
            readAccess: () => ({ repository: 's3:https://s3.test/b', readOnly: false } as never),
            databases: new Map(),
            dispose,
        } as never);

        const openedS3 = prepareS3Destination(
            { endpoint: 'https://s3.test', bucket: 'b', prefix: '', region: 'us-east-1', addressing: 'path' },
            undefined,
            'env-1',
        );

        const controller = new AbortController();
        const configuration = DeploymentBackupConfigurationV1Schema.parse({
            configRevision: 1,
            destinationRef: { pluginId: 'happier.backup', localId: 's3' },
            occurrenceId: 'occ-1',
            config: { endpoint: 'https://s3.test', bucket: 'b', prefix: '', region: 'us-east-1' },
            credentialBindings: openedS3.credentialBindings.map(({ purpose, configKey, role }) => ({ purpose, configKey, role })),
            ownership: { environmentId: 'env-1', prefix: 'env-1' },
            retention: { kind: 'keepEverything' },
            sources: [{ kind: 'volume', sourceId: 'vol-1', service: 'app', volume: 'data', consistency: 'stopDuringCopy' }],
        });

        await expect(prepareOwnServerPreMigrationBackupOperandsForHost({
            registry: {
                contributes: {
                    backupDestinations: [{
                        identity: { pluginId: 'happier.backup', localId: 's3' },
                        definition: {
                            actions: { open: { pluginId: 'happier.backup', localId: 'open' } },
                        },
                    }],
                },
                activateContributionsOnDemand: vi.fn().mockResolvedValue(undefined),
                targetActionInvocations: {
                    invoke: vi.fn().mockResolvedValue({
                        status: 'executed',
                        value: {
                            repository: openedS3.repository,
                            credentialBindings: openedS3.credentialBindings,
                            s3: { region: openedS3.config.region, addressing: openedS3.config.addressing },
                        },
                    }),
                },
            } as never,
            configuration,
            data: [],
            preparation: {
                environmentId: 'env-1',
                machineId: 'm-1',
                installationId: 'inst-1',
                installationXWingSeed: new Uint8Array(32),
                bindings: openedS3.credentialBindings.map(({ purpose, configKey, role }) => ({
                    purpose,
                    configKey,
                    role,
                    source: { kind: 'secret' as const, ref: 'shared:sec-1', resourceRevision: 1 },
                })),
                grants: [],
                assertCurrent: async () => {},
            } as never,
            context: {} as never,
            signal: controller.signal,
            isCurrent: () => true,
        })).rejects.toMatchObject({
            code: 'unsupported_action',
        });

        expect(dispose).toHaveBeenCalledTimes(1);
        expect(warnLocalFile).toHaveBeenCalledWith(
            expect.stringContaining('Cleanup failed'),
            expect.objectContaining({
                step: 'pre_migration_backup_operands',
                failureCause: expect.objectContaining({ phase: 'deployment.backup.cleanup' }),
            }),
        );
    });

    it('ownServerDeploymentHostRuntime.acquire catch preserves primary error and runs subsequent cleanup when secretAdmission.release and lease.release reject', async () => {
        const warnLocalFile = vi.spyOn(logger, 'warnLocalFile').mockImplementation(() => {});
        const seed = new Uint8Array(32).fill(7);
        const keys = nacl.sign.keyPair.fromSeed(seed);
        const detail = createDeploymentEnvironmentDetailV1();
        const machineId = detail.targetLinks[0]!.targetLink.members[0]!.machineId;
        const installationId = detail.targetLinks[0]!.targetLink.members[0]!.installationId;
        detail.environment.serverId = 'srv-1';

        vi.spyOn(identityStore, 'readInstallationIdentityIfExistsSync').mockReturnValue({
            version: 1,
            installationId,
            publicKey: Buffer.from(keys.publicKey).toString('base64url'),
            privateKey: Buffer.from(keys.secretKey).toString('base64url'),
            createdAt: 1,
        });
        vi.spyOn(identityStore, 'readOrCreateInstallationXWingSeed').mockImplementation(readMachineSecretGrantTestSeedForIdentity);
        vi.spyOn(pathsModule, 'resolveOwnServerDeploymentIdentityForHost').mockResolvedValue({
            homeServerIdentityId: 'srv-1',
            environmentId: detail.environment.id,
            environmentInstanceId: 'env-inst-1',
            deploymentRoot: '/tmp/own-server-test-root',
        } as never);
        vi.spyOn(nativeRuntimeModule, 'createOwnServerNativeRuntime').mockImplementation(() => {
            throw new Error('primary_native_runtime_init_failed');
        });

        const secretRelease = vi.fn().mockRejectedValue(new Error('secret_admission_release_failed'));
        const leaseRelease = vi.fn().mockRejectedValue(new Error('lease_release_failed'));
        const runtime = createOwnServerDeploymentRuntimeForHost({
            serverId: 'srv-1',
            machineId,
            credentials: { token: 'tok', encryption: null },
            serverHttpBaseUrl: 'https://home.test',
            readEnvironmentSecretLaunchAdmission: async () => ({
                grants: [],
                bindings: [],
                release: secretRelease,
            } as never),
            acquirePluginRuntimeRegistryLease: async () => ({
                registry: {
                    projectManagedServices: { listProjectServices: () => [] },
                } as never,
                release: leaseRelease,
            }),
            assertInstalledCurrent: async () => {},
        } as never);

        await expect(runtime.acquire({
            actionId: 'deployments.backups.verify',
            materialization: { kind: 'deployment', deploymentId: 'dep-1' },
            input: {
                serverId: 'srv-1',
                environmentId: detail.environment.id,
                targetLinkId: detail.targetLinks[0]!.targetLink.id,
            },
            context: {},
        } as never, {
            environment: detail,
            content: {
                sourceIntent: {
                    kind: 'stored',
                    contentRevision: 1,
                    composeDigest: `sha256:${'c'.repeat(64)}`,
                    document: 'services:\n  web:\n    image: nginx:alpine\n',
                    profiles: [],
                    services: ['web'],
                },
            } as never,
        })).rejects.toThrow('primary_native_runtime_init_failed');

        expect(secretRelease).toHaveBeenCalledTimes(1);
        expect(leaseRelease).toHaveBeenCalledTimes(1);
        expect(warnLocalFile).toHaveBeenCalledWith(
            expect.stringContaining('Cleanup failed'),
            expect.objectContaining({
                step: 'secret_admission',
                failureCause: expect.objectContaining({ phase: 'deployment.own_server.runtime.cleanup' }),
            }),
        );
        expect(warnLocalFile).toHaveBeenCalledWith(
            expect.stringContaining('Cleanup failed'),
            expect.objectContaining({
                step: 'plugin_runtime_registry_lease',
                failureCause: expect.objectContaining({ phase: 'deployment.own_server.runtime.cleanup' }),
            }),
        );
    });
});
