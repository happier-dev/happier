import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ActionExecutorContext } from '@happier-dev/protocol';
import { PluginError } from '@happier-dev/plugin-sdk/errors';
import { createDeploymentEnvironmentDetailV1, createDeploymentReceiptDetailV1 } from '@happier-dev/deployments/testing/v1';
import { logger } from '@/ui/logger';
import { createOwnServerDeploymentExecutor } from './ownServerDeploymentExecutor';

const context: ActionExecutorContext = {
    surface: 'cli',
    authority: 'present_user',
    actionCaller: { kind: 'host' },
};

describe('ownServerDeploymentExecutor cleanup never replaces primary result', () => {
    afterEach(() => {
        vi.restoreAllMocks();
    });

    it('preserves the primary typed failure in executeMember cleanup when runtime.release rejects and logs cleanup failure alongside it', async () => {
        const warnLocalFile = vi.spyOn(logger, 'warnLocalFile').mockImplementation(() => {});
        const detail = createDeploymentEnvironmentDetailV1();
        const machineId = detail.environment.controllerMachineId;
        const installationId = detail.targetLinks[0]!.targetLink.members[0]!.installationId;
        const base = createDeploymentReceiptDetailV1();
        const receipt = {
            ...base,
            deployment: { ...base.deployment, state: 'running' as const, revision: 1 },
            content: {
                ...base.content,
                onFailure: 'rollbackAll' as const,
                machines: [machineId],
                buildMachineId: machineId,
                machineResults: [{ machineId, state: 'failed' as const, activation: 'failed' as const, steps: [] }],
                ownServer: {
                    ...base.content.ownServer,
                    approvedInputBasis: {
                        v: 1 as const,
                        environmentId: detail.environment.id,
                        environmentRevision: detail.environment.revision,
                        targetLinkId: detail.targetLinks[0]!.targetLink.id,
                        targetLinkRevision: detail.targetLinks[0]!.targetLink.revision,
                        sourceIntent: {
                            kind: 'stored' as const,
                            contentRevision: 1,
                            composeDigest: `sha256:${'c'.repeat(64)}`,
                            document: 'services:\n  web:\n    image: nginx:alpine\n',
                            profiles: [],
                            services: ['web'],
                        },
                        manifestFingerprint: 'a'.repeat(64),
                        configInputDigests: [],
                        physicalProjectName: 'proj-1',
                        toolVersion: '2.0.0',
                        services: ['web'],
                        profiles: [],
                        members: [{ machineId, installationId }],
                        bindings: [],
                        images: [],
                    },
                    sources: [{
                        role: 'runtime' as const,
                        machineId,
                        installationId,
                        deploymentId: base.deployment.id,
                        releasePath: '/tmp/unused-release',
                    }],
                },
            },
        };
        const detailWithoutActive = {
            ...detail,
            targetLinks: [{
                ...detail.targetLinks[0]!,
                targetLink: {
                    ...detail.targetLinks[0]!.targetLink,
                    activeDeploymentId: undefined,
                },
            }],
        };

        const executor = createOwnServerDeploymentExecutor({
            serverId: detail.environment.serverId,
            machineId,
            credentials: { token: 'test', encryption: null },
            serverHttpBaseUrl: 'https://home.test',
            readEnvironment: async () => detailWithoutActive,
            readReceipt: async () => receipt as never,
            writeTransition: async () => { throw new Error('unused'); },
            runtime: {
                async acquire() {
                    return {
                        assertCurrent: async () => {
                            throw new PluginError({ code: 'service_unavailable', message: 'Primary runtime unavailable' });
                        },
                        release: async () => {
                            throw new Error('runtime_release_failed');
                        },
                    } as never;
                },
            },
        });

        const result = await executor.executeMember({
            machineId,
            installationId,
            phase: 'cleanup',
            selectedDeploymentId: base.deployment.id,
            request: {
                actionId: 'deployments.deploy',
                input: {
                    serverId: detail.environment.serverId,
                    environmentId: detail.environment.id,
                    expectedRevision: detail.environment.revision,
                    targetLinkId: detail.targetLinks[0]!.targetLink.id,
                    expectedTargetLinkRevision: detail.targetLinks[0]!.targetLink.revision,
                    requestKey: 'req-cleanup-preserve',
                    contentArtifactId: base.deployment.contentArtifactId,
                    contentHeaderVersion: base.deployment.contentHeaderVersion,
                    contentBodyVersion: base.deployment.contentBodyVersion,
                },
                receipt: {
                    ok: true,
                    environmentId: detail.environment.id,
                    revision: detail.environment.revision,
                    deploymentId: base.deployment.id,
                    deploymentRevision: 1,
                    state: 'running',
                },
                context: {
                    ...context,
                    operationAcceptance: { operationId: base.deployment.actionOperationId } as never,
                },
            },
        });

        expect(result).toMatchObject({ ok: false, errorCode: 'service_unavailable' });
        expect(warnLocalFile).toHaveBeenCalledWith(
            expect.stringContaining('cleanup failed'),
            expect.objectContaining({
                step: 'Deployment candidate cleanup runtime release',
                failureCause: expect.objectContaining({ errorClass: 'Error', phase: 'deployment.cleanup' }),
            }),
        );
    });
});
