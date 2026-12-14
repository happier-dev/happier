import { afterEach, describe, expect, it, vi } from 'vitest';
import { createHash } from 'node:crypto';
import { logger } from '@/ui/logger';
import { createDeploymentEnvironmentDetailV1, createDeploymentReceiptDetailV1 } from '@happier-dev/deployments/testing/v1';
import * as nativeComposeLifecycle from '@/daemon/local/services/launch/nativeComposeLifecycle';
import * as exactCommitRelease from './exactCommitRelease';
import * as pathsModule from './paths';
import * as stageLogModule from './stageLog';
import * as sourceProvenanceModule from './sourceProvenance';
import * as releaseProvenanceModule from './releaseProvenance';
import * as accountArtifactStore from '@/api/artifacts/accountArtifactStore';
import * as committedServiceHealthDelivery from '@/notifications/activity/committedServiceHealthDelivery';
import { prepareOwnServerDeploymentCandidate } from './prepareCandidate';
import { buildOwnServerDeploymentReceipt } from './buildReceipt';
import { executeOwnServerRollout } from './ownServerRollout';
import { createBackupSettlementNotices } from '@/deployments/deploymentSettlementNotices';

describe('nested deploy cleanup never replaces primary result', () => {
    afterEach(() => {
        vi.restoreAllMocks();
    });

    it('prepareOwnServerDeploymentCandidate preserves prepared candidate when project.dispose, source.abort, and runtime.release all reject', async () => {
        const warnLocalFile = vi.spyOn(logger, 'warnLocalFile').mockImplementation(() => {});
        const detail = createDeploymentEnvironmentDetailV1();
        const machineId = detail.environment.buildMachineId!;
        const targetLinkId = detail.targetLinks[0]!.targetLink.id;
        const projectDispose = vi.fn().mockRejectedValue(new Error('project_dispose_failed'));
        const sourceAbort = vi.fn().mockRejectedValue(new Error('source_abort_failed'));
        const runtimeRelease = vi.fn().mockRejectedValue(new Error('runtime_release_failed'));

        vi.spyOn(exactCommitRelease, 'matchesDeploymentSourceIntentForHost').mockReturnValue(true);
        vi.spyOn(exactCommitRelease, 'createDeploymentSourceMaterializationPort').mockReturnValue({
            materialize: vi.fn().mockResolvedValue({
                environmentId: detail.environment.id,
                environmentInstanceId: 'env-inst-1',
                deploymentId: 'cand-1',
                machineId,
                installationId: 'inst-1',
                rootPath: '/tmp/cand-1',
                abort: sourceAbort,
                commit: vi.fn(),
            }),
        } as never);
        vi.spyOn(nativeComposeLifecycle, 'createNativeComposeLifecycle').mockReturnValue({
            prepareImages: vi.fn().mockResolvedValue({
                images: [{
                    service: 'web',
                    platform: 'linux/amd64',
                    registryReference: 'nginx:alpine',
                    manifestDigest: `sha256:${'f'.repeat(64)}`,
                    configDigest: `sha256:${'a'.repeat(64)}`,
                }],
            }),
            dispose: projectDispose,
        } as never);

        const prepared = await prepareOwnServerDeploymentCandidate({
            environment: detail,
            targetLinkId,
            machineId,
            stageContent: async () => 'cand-1',
            context: {},
            runtime: {
                acquire: vi.fn() as never,
                acquireCandidate: vi.fn().mockResolvedValue({
                    sourceIntent: {
                        kind: 'stored',
                        contentRevision: 1,
                        composeDigest: `sha256:${'b'.repeat(64)}`,
                        document: 'services:\n  web:\n    image: nginx:alpine\n',
                        profiles: [],
                        services: ['web'],
                    },
                    source: {
                        environmentId: detail.environment.id,
                        environmentInstanceId: 'env-inst-1',
                        deploymentId: 'cand-1',
                        machineId,
                        installationId: 'inst-1',
                        deploymentRoot: '/tmp/deploy-root',
                        artifactDirectory: '/tmp/deploy-artifacts',
                    },
                    secrets: {},
                    exec: {},
                    nativeIo: {},
                    assertCurrent: async () => {},
                    assertSourceCurrent: async () => {},
                    settleNative: async () => {},
                    release: runtimeRelease,
                }),
            } as never,
        });

        expect(prepared.buildMachineId).toBe(machineId);
        expect(prepared.images).toHaveLength(1);
        expect(projectDispose).toHaveBeenCalledTimes(1);
        expect(sourceAbort).toHaveBeenCalledTimes(1);
        expect(runtimeRelease).toHaveBeenCalledTimes(1);
        expect(warnLocalFile).toHaveBeenCalledTimes(3);
    });

    it('buildOwnServerDeploymentReceipt preserves settled build transition when project.dispose, stageOutput.close, and runtime.release reject', async () => {
        const warnLocalFile = vi.spyOn(logger, 'warnLocalFile').mockImplementation(() => {});
        const detail = createDeploymentEnvironmentDetailV1();
        const machineId = detail.environment.buildMachineId!;
        const installationId = detail.targetLinks[0]!.targetLink.members[0]!.installationId;
        const targetLinkId = detail.targetLinks[0]!.targetLink.id;
        const targetLinkRevision = detail.targetLinks[0]!.targetLink.revision;
        const base = createDeploymentReceiptDetailV1();
        const image = {
            service: 'web',
            platform: 'linux/amd64',
            registryReference: 'nginx:alpine',
            manifestDigest: `sha256:${'f'.repeat(64)}`,
            configDigest: `sha256:${'a'.repeat(64)}`,
        };
        const composeDocument = 'services:\n  web:\n    image: nginx:alpine\n';
        const sourceIntent = {
            kind: 'stored' as const,
            contentRevision: detail.environment.revision,
            composeDigest: `sha256:${createHash('sha256').update(composeDocument).digest('hex')}`,
            document: composeDocument,
            profiles: [],
            services: ['web'],
        };
        detail.content = {
            ...detail.content,
            definition: sourceIntent,
        };
        const receipt = {
            ...base,
            deployment: {
                ...base.deployment,
                environmentId: detail.environment.id,
                targetLinkId,
                state: 'running' as const,
                revision: 2,
                acceptedExecution: {
                    controller: { machineId, installationId },
                    builder: { machineId, installationId },
                    members: [{ machineId, installationId }],
                },
            },
            content: {
                ...base.content,
                sourceIntent,
                machines: detail.targetLinks[0]!.targetLink.machines,
                buildMachineId: machineId,
                images: [image],
                steps: [],
                machineResults: [],
                ownServer: {
                    ...base.content.ownServer,
                    approvedInputBasis: {
                        v: 1 as const,
                        environmentId: detail.environment.id,
                        environmentRevision: detail.environment.revision,
                        targetLinkId,
                        targetLinkRevision,
                        sourceIntent,
                        manifestFingerprint: 'd'.repeat(64),
                        configInputDigests: [],
                        physicalProjectName: 'proj-build',
                        toolVersion: '2.0.0',
                        services: ['web'],
                        profiles: [],
                        members: detail.targetLinks[0]!.targetLink.members.map(({ machineId: memberMachineId, installationId: memberInstallationId }) => ({
                            machineId: memberMachineId,
                            installationId: memberInstallationId,
                        })),
                        runtimeProjections: [{
                            machineId,
                            installationId,
                            physicalProjectName: 'proj-build',
                            manifestFingerprint: 'd'.repeat(64),
                            configInputDigests: [],
                            toolVersion: '2.0.0',
                            platform: 'linux/amd64',
                            services: ['web'],
                            profiles: [],
                            servicePlatforms: [{ service: 'web', platform: 'linux/amd64' }],
                        }],
                        bindings: detail.content.bindings,
                        images: [image],
                        ...(detail.content.ownServer ? { ownServer: detail.content.ownServer } : {}),
                    },
                },
            },
        };

        const projectDispose = vi.fn().mockRejectedValue(new Error('build_project_dispose_failed'));
        const stageOutputClose = vi.fn().mockRejectedValue(new Error('stage_output_close_failed'));
        const runtimeRelease = vi.fn().mockRejectedValue(new Error('build_runtime_release_failed'));

        vi.spyOn(pathsModule, 'resolveOwnServerDeploymentIdentityForHost').mockResolvedValue({
            homeServerIdentityId: detail.environment.serverId,
            environmentId: detail.environment.id,
            environmentInstanceId: 'env-inst-1',
            deploymentRoot: '/tmp/deploy-root',
        } as never);
        vi.spyOn(exactCommitRelease, 'matchesDeploymentSourceIntentForHost').mockReturnValue(true);
        vi.spyOn(exactCommitRelease, 'createDeploymentSourceMaterializationPort').mockReturnValue({
            materialize: vi.fn().mockResolvedValue({
                environmentId: detail.environment.id,
                environmentInstanceId: 'env-inst-1',
                deploymentId: receipt.deployment.id,
                machineId,
                installationId,
                rootPath: '/tmp/build-1',
                abort: vi.fn(),
                commit: vi.fn().mockResolvedValue(undefined),
            }),
        } as never);
        vi.spyOn(stageLogModule, 'openOwnServerDeploymentStageLog').mockResolvedValue({
            close: stageOutputClose,
            appendRedacted: vi.fn(),
            beginStep: vi.fn(),
            snapshot: () => undefined,
        } as never);
        vi.spyOn(stageLogModule, 'captureOwnServerDeploymentStageLog').mockImplementation(content => content);
        vi.spyOn(sourceProvenanceModule, 'captureOwnServerDeploymentSource').mockResolvedValue({
            role: 'build',
            machineId,
            installationId,
            deploymentId: receipt.deployment.id,
            manifestFingerprint: 'd'.repeat(64),
            manifestEntries: [],
            rootFingerprint: 'e'.repeat(64),
            sharedBinds: [],
        } as never);
        vi.spyOn(sourceProvenanceModule, 'replaceOwnServerDeploymentSource').mockImplementation((_existing, next) => [next] as never);
        vi.spyOn(releaseProvenanceModule, 'adoptOwnServerImageArchives').mockResolvedValue([{
            image,
            holder: {
                serverId: detail.environment.serverId,
                machineId,
                installationId,
                rootPath: '/tmp/deploy-root',
                path: 'archives/web.tar',
            },
            sha256: 'e'.repeat(64),
            sizeBytes: 128,
        }] as never);
        vi.spyOn(nativeComposeLifecycle, 'createNativeComposeLifecycle').mockReturnValue({
            describeBuild: vi.fn().mockResolvedValue({
                keys: [{ kind: 'composeProject', dockerEndpoint: 'local', projectName: 'proj-build' }],
                buildServices: [],
                buildSecretVariables: [],
            }),
            prepareImages: vi.fn().mockResolvedValue({ images: [image] }),
            exportImages: vi.fn().mockResolvedValue([]),
            settleNative: vi.fn().mockResolvedValue(undefined),
            dispose: projectDispose,
        } as never);

        const settledResponse = {
            ok: true as const,
            environmentId: detail.environment.id,
            revision: detail.environment.revision,
            deploymentId: receipt.deployment.id,
            deploymentRevision: 3,
            state: 'running' as const,
        };

        const outcome = await buildOwnServerDeploymentReceipt(
            {
                serverId: detail.environment.serverId,
                machineId,
                credentials: { token: 'tok', encryption: null },
                serverHttpBaseUrl: 'https://home.test',
                readEnvironment: async () => detail,
                readReceipt: async () => receipt as never,
                writeTransition: vi.fn().mockResolvedValue(settledResponse),
                runtime: {
                    acquire: vi.fn().mockResolvedValue({
                        sourceIntent,
                        buildExecutionDirectory: '/tmp/build-exec-1',
                        source: {
                            environmentId: detail.environment.id,
                            environmentInstanceId: 'env-inst-1',
                            deploymentId: receipt.deployment.id,
                            machineId,
                            installationId,
                            deploymentRoot: '/tmp/deploy-root',
                            artifactDirectory: '/tmp/deploy-artifacts',
                        },
                        secrets: {},
                        exec: {},
                        nativeIo: {},
                        assertCurrent: async () => {},
                        assertSourceCurrent: async () => {},
                        settleNative: async () => {},
                        release: runtimeRelease,
                    }),
                },
            } as never,
            {
                actionId: 'deployments.deploy',
                input: {
                    serverId: detail.environment.serverId,
                    environmentId: detail.environment.id,
                    expectedRevision: detail.environment.revision,
                    targetLinkId,
                    expectedTargetLinkRevision: targetLinkRevision,
                    requestKey: 'req-build-cleanup',
                    contentArtifactId: receipt.deployment.contentArtifactId,
                    contentHeaderVersion: receipt.deployment.contentHeaderVersion,
                    contentBodyVersion: receipt.deployment.contentBodyVersion,
                },
                receipt: {
                    environmentId: detail.environment.id,
                    revision: detail.environment.revision,
                    deploymentId: receipt.deployment.id,
                    deploymentRevision: receipt.deployment.revision,
                    state: 'queued',
                },
                context: {
                    operationAcceptance: { operationId: receipt.deployment.actionOperationId } as never,
                },
            } as never,
            { environment: detail, receipt: receipt as never },
        );

        expect(outcome).toEqual(settledResponse);
        expect(projectDispose).toHaveBeenCalledTimes(1);
        expect(stageOutputClose).toHaveBeenCalledTimes(1);
        expect(runtimeRelease).toHaveBeenCalledTimes(1);
        expect(warnLocalFile).toHaveBeenCalledTimes(3);
    });

    it('executeOwnServerRollout preserves settled failed receipt when candidate cleanup fails and logs cleanup failure beside it', async () => {
        const warnLocalFile = vi.spyOn(logger, 'warnLocalFile').mockImplementation(() => {});
        const detail = createDeploymentEnvironmentDetailV1();
        const link = {
            ...detail.targetLinks[0]!.targetLink,
            activeDeploymentId: undefined,
        };
        const machineId = link.members[0]!.machineId;
        const installationId = link.members[0]!.installationId;
        const base = createDeploymentReceiptDetailV1();
        const sourceIntent = {
            kind: 'stored' as const,
            contentRevision: 1,
            composeDigest: `sha256:${'f'.repeat(64)}`,
            document: 'services:\n  web:\n    image: nginx:alpine\n',
            profiles: [],
            services: ['web'],
        };
        let receipt = {
            ...base,
            deployment: {
                ...base.deployment,
                environmentId: detail.environment.id,
                targetLinkId: link.id,
                state: 'queued' as const,
                revision: 2,
                acceptedExecution: {
                    controller: { machineId, installationId },
                    members: [{ machineId, installationId }],
                },
            },
            content: {
                ...base.content,
                onFailure: 'rollbackAll' as const,
                sourceIntent,
                machines: detail.targetLinks[0]!.targetLink.machines,
                buildMachineId: machineId,
                images: [],
                steps: [],
                machineResults: [],
                ownServer: {
                    ...base.content.ownServer,
                    approvedInputBasis: {
                        v: 1 as const,
                        environmentId: detail.environment.id,
                        environmentRevision: detail.environment.revision,
                        targetLinkId: link.id,
                        targetLinkRevision: link.revision,
                        sourceIntent,
                        manifestFingerprint: 'a'.repeat(64),
                        configInputDigests: [],
                        physicalProjectName: 'proj-rollout',
                        toolVersion: '2.0.0',
                        services: ['web'],
                        profiles: [],
                        members: detail.targetLinks[0]!.targetLink.members.map(({ machineId: memberMachineId, installationId: memberInstallationId }) => ({
                            machineId: memberMachineId,
                            installationId: memberInstallationId,
                        })),
                        bindings: [],
                        images: [],
                    },
                },
            },
        };
        const controller = new AbortController();
        const outcome = await executeOwnServerRollout(
            {
                serverId: detail.environment.serverId,
                machineId,
                credentials: { token: 'tok', encryption: null },
                serverHttpBaseUrl: 'https://home.test',
                readEnvironment: async () => ({ ...detail, targetLinks: [{ ...detail.targetLinks[0]!, targetLink: link }] }),
                readReceipt: async () => receipt as never,
                writeTransition: vi.fn().mockImplementation(async (transition: { state: 'failed' | 'running'; content: typeof receipt.content }) => {
                    receipt = {
                        ...receipt,
                        deployment: { ...receipt.deployment, state: transition.state as typeof receipt.deployment.state, revision: receipt.deployment.revision + 1 },
                        content: transition.content,
                    };
                    return {
                        ok: true as const,
                        environmentId: detail.environment.id,
                        revision: detail.environment.revision,
                        deploymentId: receipt.deployment.id,
                        deploymentRevision: receipt.deployment.revision,
                        state: transition.state,
                    };
                }),
                dispatchMember: vi.fn().mockImplementation(async ({ phase }: { phase: string }) => {
                    if (phase === 'activate') {
                        return { ok: false as const, errorCode: 'deployment_image_unavailable', error: 'deployment_image_unavailable' };
                    }
                    if (phase === 'cleanup') {
                        return { ok: false as const, errorCode: 'deployment_generation_required', error: 'cleanup failed' };
                    }
                    return { ok: true as const };
                }),
            } as never,
            {
                actionId: 'deployments.deploy',
                input: {
                    serverId: detail.environment.serverId,
                    environmentId: detail.environment.id,
                    expectedRevision: detail.environment.revision,
                    targetLinkId: link.id,
                    expectedTargetLinkRevision: link.revision,
                    requestKey: 'req-rollout-cleanup',
                    contentArtifactId: receipt.deployment.contentArtifactId,
                    contentHeaderVersion: receipt.deployment.contentHeaderVersion,
                    contentBodyVersion: receipt.deployment.contentBodyVersion,
                },
                receipt: {
                    environmentId: detail.environment.id,
                    revision: detail.environment.revision,
                    deploymentId: receipt.deployment.id,
                    deploymentRevision: receipt.deployment.revision,
                    state: 'queued',
                },
                context: {
                    operationAcceptance: { operationId: receipt.deployment.actionOperationId } as never,
                },
            } as never,
            {
                environment: { ...detail, targetLinks: [{ ...detail.targetLinks[0]!, targetLink: link }] },
                link,
                receipt: receipt as never,
                servingReceipt: null,
                retainedSourceIntent: null,
                signal: controller.signal,
            },
        );

        expect(outcome).toMatchObject({
            ok: true,
            state: 'failed',
            deploymentId: receipt.deployment.id,
        });
        expect(receipt.content.failure).toMatchObject({ code: 'deployment_image_unavailable' });
        expect(warnLocalFile).toHaveBeenCalledWith(
            expect.stringContaining('Cleanup failed'),
            expect.objectContaining({
                step: 'rollout_candidate_cleanup',
                failureCause: expect.objectContaining({ errorCode: 'deployment_generation_required', phase: 'deployment.rollout.cleanup' }),
            }),
        );
    });

    it('createBackupSettlementNotices surfaces degraded writer restart beside a completed backup run', async () => {
        const writeNotice = vi.fn().mockResolvedValue({ changed: true, artifactId: 'notice-1' });
        vi.spyOn(accountArtifactStore, 'createCredentialedAccountArtifactStore').mockReturnValue({
            writeNotice,
        } as never);
        vi.spyOn(committedServiceHealthDelivery, 'createCommittedServiceHealthDelivery').mockReturnValue(vi.fn() as never);

        const token = `h.${Buffer.from(JSON.stringify({ sub: 'acc-1' })).toString('base64url')}.s`;
        const publish = createBackupSettlementNotices({
            serverId: 'srv-1',
            credentials: { token, encryption: null },
            serverHttpBaseUrl: 'https://home.test',
        } as never);

        await publish({
            environment: {
                environment: {
                    id: 'env-1',
                    projectSourceId: 'proj-1',
                    revision: 4,
                    controllerMachineId: 'm-1',
                } as never,
                content: { name: 'Production' },
            },
            targetLinkId: 'link-1',
            check: 'run',
            operationId: 'op-backup-degraded',
            configRevision: 2,
            outcome: 'succeeded',
            degradedWriters: ['worker-a'],
            delivery: { kind: 'unavailable', code: 'settings_unavailable' },
        });

        expect(writeNotice).toHaveBeenCalledWith(expect.objectContaining({
            healthPhase: 'open',
            source: { kind: 'host', topic: 'service_health', subject: { kind: 'backup', environmentId: 'env-1', check: 'writer_restart' } },
            title: expect.stringContaining('writer restart'),
            body: expect.stringContaining('worker-a'),
        }));
        const firstNotice = writeNotice.mock.calls[0]![0];
        const { AccountNoticeArtifactHeaderV1Schema } = await import('@happier-dev/protocol/activity/usageNoticeArtifactV1');
        expect(() => AccountNoticeArtifactHeaderV1Schema.parse({
            v: 1, kind: 'account_notice.v1', status: 'open', source: firstNotice.source,
            page: firstNotice.page, title: firstNotice.title, body: firstNotice.body,
            type: firstNotice.type, healthPhase: firstNotice.healthPhase, resolved: firstNotice.resolved,
        })).not.toThrow();

        // A later healthy backup writes to the backup/run subject and cannot overwrite the open backup/writer_restart warning,
        // and backup/writer_restart never shares the environment/health aggregate outage key or another Environment's key.
        writeNotice.mockClear();
        await publish({
            environment: {
                environment: {
                    id: 'env-1',
                    projectSourceId: 'proj-1',
                    revision: 4,
                    controllerMachineId: 'm-1',
                } as never,
                content: { name: 'Production' },
            },
            targetLinkId: 'link-1',
            check: 'run',
            operationId: 'op-backup-next',
            configRevision: 2,
            outcome: 'succeeded',
            delivery: { kind: 'unavailable', code: 'settings_unavailable' },
        });
        expect(writeNotice).toHaveBeenCalledWith(expect.objectContaining({
            healthPhase: 'recovered',
            source: expect.objectContaining({
                subject: { kind: 'backup', environmentId: 'env-1', check: 'run' },
            }),
        }));
    });
});
