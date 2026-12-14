import { afterEach, describe, expect, it, vi } from 'vitest';
import { logger } from '@/ui/logger';
import { createPreviewEnrollmentForHost } from './previewEnrollment';
import { createDeploymentBackupConfigureActionForHost } from './actions/backupConfigure';
import { createDeploymentEnvironmentDetailV1 } from '@happier-dev/deployments/testing/v1';

describe('deployment plugin runtime registry lease cleanup never replaces primary result', () => {
    afterEach(() => {
        vi.restoreAllMocks();
    });

    it('previewEnrollment.watchOptions preserves its result when lease.release rejects in finally', async () => {
        const warnLocalFile = vi.spyOn(logger, 'warnLocalFile').mockImplementation(() => {});
        const release = vi.fn().mockRejectedValue(new Error('lease_release_failed'));
        const enrollment = createPreviewEnrollmentForHost({
            serverId: 'srv-1',
            machineId: 'm-1',
            acquirePluginRuntimeRegistryLease: async () => ({
                registry: {
                    contributes: {
                        automationEligibleEvents: [],
                    },
                } as never,
                release,
            }),
            readEnvironment: vi.fn() as never,
            listEnvironments: vi.fn() as never,
        });

        const result = await enrollment.watchOptions(
            {
                v: 1,
                enabled: true,
                forkPreviews: 'off',
                repository: { kind: 'github', deployment: 'https://github.com', repository: 'owner/repo' },
                runtimeTargetLinkId: 'rt-1',
                domain: null,
                bindingBlueprints: [],
                data: [],
            },
            {},
        );

        expect(result).toEqual({ ok: false, errorCode: 'source_unavailable', error: 'source_unavailable' });
        expect(release).toHaveBeenCalledTimes(1);
        expect(warnLocalFile).toHaveBeenCalledWith(
            expect.stringContaining('Cleanup failed'),
            expect.objectContaining({
                step: 'plugin_runtime_registry_lease',
                failureCause: expect.objectContaining({ phase: 'deployment.preview_enrollment.cleanup' }),
            }),
        );
    });

    it('backupConfigure preserves its typed result when lease.release rejects in finally', async () => {
        const warnLocalFile = vi.spyOn(logger, 'warnLocalFile').mockImplementation(() => {});
        const release = vi.fn().mockRejectedValue(new Error('lease_release_failed'));
        const detail = createDeploymentEnvironmentDetailV1();
        detail.environment.serverId = 'srv-1';
        detail.content.backup = {
            configRevision: 1,
            destinationRef: { pluginId: 'happier.backup', localId: 's3' },
            occurrenceId: 'occ-1',
            config: { endpoint: 'https://s3.test', bucket: 'b', region: 'us-east-1' },
            credentialBindings: [],
            ownership: { environmentId: detail.environment.id, prefix: 'p' },
            retention: { kind: 'keepEverything' },
            sources: [{ kind: 'dump', sourceId: 'db', service: 'postgres', consistency: 'logical' }],
        };

        const configure = createDeploymentBackupConfigureActionForHost({
            serverId: 'srv-1',
            readEnvironment: async () => detail as never,
            acquirePluginRuntimeRegistryLease: async () => ({
                registry: {
                    contributes: { backupDestinations: [] },
                    readPluginOccurrenceId: () => undefined,
                } as never,
                release,
            }),
            executeNative: async () => ({ test: { kind: 'reachable' } } as never),
            saveBackup: vi.fn() as never,
            saveBackupBindings: async () => ({ ok: true, revision: 2 }),
            resolveCreationDefaults: vi.fn() as never,
            readActiveBackupAutomationIds: async () => [],
        });

        const result = await configure(
            {
                serverId: 'srv-1',
                environmentId: detail.environment.id,
                expectedRevision: detail.environment.revision,
                intent: 'rekeyAndSave',
                replacement: { ref: 'shared:sec-1', resourceRevision: 1 },
            } as never,
            {},
        );

        expect(result).toMatchObject({
            kind: 'configured',
            environmentId: detail.environment.id,
            revision: 2,
        });
        expect(release).toHaveBeenCalledTimes(1);
        expect(warnLocalFile).toHaveBeenCalledWith(
            expect.stringContaining('Cleanup failed'),
            expect.objectContaining({
                step: 'plugin_runtime_registry_lease',
                failureCause: expect.objectContaining({ phase: 'deployment.backup_configure.cleanup' }),
            }),
        );
    });
});
