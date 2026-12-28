import { afterEach, describe, expect, it, vi } from 'vitest';
import { PluginError } from '@happier-dev/plugin-sdk/errors';
import { createDeploymentReceiptDetailV1 } from '@happier-dev/deployments/testing/v1';
import { logger } from '@/ui/logger';
import {
    observeOwnServerNativeRestoreDestination,
    observeOwnServerNativeVolumeRestoreDestination,
    withOwnServerNativeBackup,
} from './nativeRestore';
import { createNativeSqliteRestore } from './nativeSqliteRestore';
import { restoreOwnServerDeploymentServices } from './restoreOwnServerDeploymentServices';
import * as nativeComposeDiscovery from '@/daemon/local/services/launch/nativeComposeDiscovery';
import * as nativeComposeEngine from '@/daemon/local/services/launch/nativeComposeEngine';
import * as serviceCommandModule from '@/daemon/local/services/launch/serviceCommand';
import * as execModule from '@/plugins/runtime/invocation/services/exec';
import * as nativeRuntimeModule from './nativeRuntime';
import * as pathsModule from './paths';
import { machineNativeEffectAdmission } from '@/daemon/local/services/launch/machineNativeEffectAdmission';

describe('restore and service recovery cleanup never replaces primary result', () => {
    afterEach(() => {
        vi.restoreAllMocks();
    });

    it('observeOwnServerNativeVolumeRestoreDestination preserves observed destination when services.dispose rejects, while keeping settleNative as required join on success', async () => {
        const warnLocalFile = vi.spyOn(logger, 'warnLocalFile').mockImplementation(() => {});
        const controller = new AbortController();
        const dispose = vi.fn().mockRejectedValue(new Error('services_dispose_failed'));
        const settleNative = vi.fn().mockResolvedValue(undefined);
        const containerId = 'a'.repeat(64);
        const project = { settleNative };
        const activation = {
            composeArgs: ['compose', '--project-name', 'proj'],
            authorizeServiceObserver: () => ({ command: 'docker', args: ['compose', '--project-name', 'proj'], cwd: '/tmp', env: {}, release: dispose }),
            nativeIdsForService: () => [containerId],
            nativeFactsForService: () => undefined,
            isCurrent: () => true,
            services: ['app'],
        };
        const io = {
            run: vi.fn().mockImplementation(async (cmd: { args?: string[] }) => {
                const args = cmd.args ?? [];
                if (args.includes('inspect')) {
                    return {
                        exitCode: 0,
                        stdout: JSON.stringify([{
                            Id: containerId,
                            State: { Status: 'running' },
                            Config: { Labels: { 'com.docker.compose.project': 'proj', 'com.docker.compose.service': 'app' } },
                            NetworkSettings: { Ports: {} },
                        }]),
                        stderr: '',
                        timedOut: false,
                        cancelled: false,
                    };
                }
                return {
                    exitCode: 0,
                    stdout: `${containerId}\n`,
                    stderr: '',
                    timedOut: false,
                    cancelled: false,
                };
            }),
        };
        const render = {
            engineId: 'local',
            namedVolumes: [{ volume: 'data', physicalName: 'proj_data' }],
            review: {
                services: [{
                    name: 'app',
                    mounts: [{ type: 'volume' as const, source: 'data', target: '/data', readOnly: false }],
                }],
            },
        };

        const observed = await machineNativeEffectAdmission.run(
            {
                operation: { operationId: 'op-vol-1', kind: 'restore', signal: controller.signal },
                keys: [{ kind: 'composeProject', dockerEndpoint: 'local', projectName: 'proj' }],
                settleNative,
            },
            context => observeOwnServerNativeVolumeRestoreDestination(
                { project: project as never, activation: activation as never, io: io as never, render: render as never, context, readDatabaseUsername: vi.fn() },
                { operationId: 'op-vol-1', environmentId: 'env-1', revision: 1, target: { service: 'app', adapter: 'volume-v1', volume: 'data' } },
            ),
        );

        expect(observed).toMatchObject({
            environmentId: 'env-1',
            service: 'app',
            volume: 'data',
            currentVolume: 'proj_data',
            runningServices: ['app'],
            writerServices: ['app'],
        });
        expect(dispose).toHaveBeenCalledTimes(1);
        expect(warnLocalFile).toHaveBeenCalledWith(
            expect.stringContaining('Cleanup failed'),
            expect.objectContaining({
                step: 'restore_services',
                failureCause: expect.objectContaining({ phase: 'deployment.restore.cleanup' }),
            }),
        );

        // On success, settleNative is a required native join step and must NOT be swallowed.
        settleNative.mockRejectedValueOnce(new Error('native_join_failed'));
        await expect(machineNativeEffectAdmission.run(
            {
                operation: { operationId: 'op-vol-2', kind: 'restore', signal: controller.signal },
                keys: [{ kind: 'composeProject', dockerEndpoint: 'local', projectName: 'proj' }],
                settleNative: async () => {},
            },
            context => observeOwnServerNativeVolumeRestoreDestination(
                { project: project as never, activation: activation as never, io: io as never, render: render as never, context, readDatabaseUsername: vi.fn() },
                { operationId: 'op-vol-2', environmentId: 'env-1', revision: 1, target: { service: 'app', adapter: 'volume-v1', volume: 'data' } },
            ),
        )).rejects.toThrow('native_join_failed');
    });

    it('observeOwnServerNativeRestoreDestination preserves primary error when settleNative and services.dispose both reject', async () => {
        const warnLocalFile = vi.spyOn(logger, 'warnLocalFile').mockImplementation(() => {});
        const controller = new AbortController();
        const dispose = vi.fn().mockRejectedValue(new Error('services_dispose_failed'));
        const settleNative = vi.fn().mockRejectedValue(new Error('settle_native_failed'));
        const containerId = 'b'.repeat(64);
        const project = { settleNative };
        const activation = {
            composeArgs: ['compose', '--project-name', 'proj'],
            authorizeServiceObserver: () => ({ command: 'docker', args: ['compose', '--project-name', 'proj'], cwd: '/tmp', env: {}, release: dispose }),
            nativeIdsForService: () => [containerId],
            nativeFactsForService: () => undefined,
            isCurrent: () => true,
            services: ['app'],
        };
        const io = {
            run: vi.fn().mockResolvedValue({
                exitCode: 1,
                stdout: '',
                stderr: 'inspect failed',
                timedOut: false,
                cancelled: false,
            }),
        };
        const render = {
            engineId: 'local',
            namedVolumes: [],
            review: {
                services: [{
                    name: 'app',
                    mounts: [{ type: 'volume' as const, source: 'dbvol', target: '/var/lib/sqlite', readOnly: false }],
                }],
            },
        };

        await expect(machineNativeEffectAdmission.run(
            {
                operation: { operationId: 'op-db-1', kind: 'restore', signal: controller.signal },
                keys: [{ kind: 'composeProject', dockerEndpoint: 'local', projectName: 'proj' }],
                settleNative: async () => {},
            },
            context => observeOwnServerNativeRestoreDestination(
                { project: project as never, activation: activation as never, io: io as never, render: render as never, context, readDatabaseUsername: vi.fn() },
                { operationId: 'op-db-1', environmentId: 'env-1', revision: 1, target: { service: 'app', adapter: 'sqlite-v1', path: '/var/lib/sqlite/app.db' } },
            ),
        )).rejects.toThrow('A service of the app has unknown native state');

        expect(dispose).toHaveBeenCalledTimes(1);
        expect(warnLocalFile).toHaveBeenCalledTimes(2);
    });

    it('withOwnServerNativeBackup preserves primary result when attachment.dispose rejects and logs warning', async () => {
        const warnLocalFile = vi.spyOn(logger, 'warnLocalFile').mockImplementation(() => {});
        const controller = new AbortController();
        const attachmentDispose = vi.fn().mockImplementation(() => {
            throw new Error('attachment_dispose_failed');
        });
        const settleNative = vi.fn().mockResolvedValue(undefined);
        const project = { settleNative };
        const execEnv = {
            prepare: vi.fn().mockResolvedValue({ dispose: attachmentDispose }),
        };
        const context = {
            operation: { operationId: 'op-backup-1', signal: controller.signal },
            keys: [{ kind: 'composeProject' as const, dockerEndpoint: 'local', projectName: 'proj' }],
            settleNative,
            isCurrent: () => true,
        };

        const result = await withOwnServerNativeBackup(
            {
                project: project as never,
                render: { review: { services: [] }, namedVolumes: [] } as never,
                context: context as never,
                execEnv: execEnv as never,
                readAccess: () => ({ repository: 's3:test', readOnly: false } as never),
            } as never,
            undefined,
            async () => ({ ok: true as const, snapshots: 3 }),
        );

        expect(result).toEqual({ ok: true, snapshots: 3 });
        expect(attachmentDispose).toHaveBeenCalledTimes(1);
        expect(warnLocalFile).toHaveBeenCalledWith(
            expect.stringContaining('Cleanup failed'),
            expect.objectContaining({
                step: 'backup_attachment',
                failureCause: expect.objectContaining({ phase: 'deployment.restore.cleanup' }),
            }),
        );
    });

    it('withOwnServerNativeBackup executeBackup preserves volume restic result and snapshot id when writer restart reports nonzero or rejects', async () => {
        const warnLocalFile = vi.spyOn(logger, 'warnLocalFile').mockImplementation(() => {});
        const controller = new AbortController();
        const settleNative = vi.fn().mockResolvedValue(undefined);
        const execEnv = {
            prepare: vi.fn().mockResolvedValue({ dispose: vi.fn() }),
        };
        const containerId = 'c'.repeat(64);
        const activation = {
            composeArgs: ['compose', '--project-name', 'proj'],
            authorizeServiceObserver: () => ({ command: 'docker', args: ['compose', '--project-name', 'proj'], cwd: '/tmp', env: {}, release: vi.fn() }),
            nativeIdsForService: () => [containerId],
            nativeFactsForService: () => undefined,
            isCurrent: () => true,
            services: ['app'],
        };
        let dockerCalls = 0;
        let stopped = false;
        const io = {
            run: vi.fn().mockImplementation(async (cmd: { args?: string[] }) => {
                dockerCalls += 1;
                const args = cmd.args ?? [];
                if (args.includes('inspect')) {
                    return {
                        exitCode: 0,
                        stdout: JSON.stringify([{
                            Id: containerId,
                            State: { Status: stopped ? 'exited' : 'running' },
                            Config: { Labels: { 'com.docker.compose.project': 'proj', 'com.docker.compose.service': 'app' } },
                            NetworkSettings: { Ports: {} },
                        }]),
                        stderr: '',
                        timedOut: false,
                        cancelled: false,
                    };
                }
                if (args.includes('ps')) {
                    return {
                        exitCode: 0,
                        stdout: `${containerId}\n`,
                        stderr: '',
                        timedOut: false,
                        cancelled: false,
                    };
                }
                // stop succeeds
                if (args.includes('stop')) {
                    stopped = true;
                    return { exitCode: 0, stdout: '', stderr: '', timedOut: false, cancelled: false };
                }
                // start fails nonzero
                if (args.includes('start')) {
                    return { exitCode: 1, stdout: '', stderr: 'failed to restart writer', timedOut: false, cancelled: false };
                }
                return { exitCode: 0, stdout: '', stderr: '', timedOut: false, cancelled: false };
            }),
        };
        const resticOutput = JSON.stringify({ message_type: 'summary', snapshot_id: 'snap-12345678' });
        vi.spyOn(serviceCommandModule, 'executeAdmittedServiceCommand').mockResolvedValue({
            kind: 'completed',
            exitCode: 0,
            stdout: resticOutput,
            stdoutTruncated: false,
        } as never);
        const project = {
            settleNative,
            admitResticCommand: vi.fn().mockResolvedValue({} as never),
        };
        const render = {
            engineId: 'local',
            keys: [{ kind: 'composeProject' as const, dockerEndpoint: 'local', projectName: 'proj' }],
            namedVolumes: [{ volume: 'data', physicalName: 'proj_data' }],
            review: {
                services: [{
                    name: 'app',
                    mounts: [{ type: 'volume' as const, source: 'data', target: '/data', readOnly: false }],
                }],
            },
        };

        const result = await machineNativeEffectAdmission.run(
            {
                operation: { operationId: 'op-vol-backup-1', kind: 'backup', signal: controller.signal },
                keys: render.keys,
                settleNative,
            },
            context => withOwnServerNativeBackup(
                {
                    project: project as never,
                    activation: activation as never,
                    io: io as never,
                    render: render as never,
                    context,
                    execEnv: execEnv as never,
                    runtimeImage: 'restic:latest' as never,
                    readAccess: () => ({ repository: 's3:test', readOnly: false } as never),
                    readDatabaseUsername: vi.fn(),
                } as never,
                [{ service: 'app', volume: 'data' }],
                ({ executeBackup }) => executeBackup({ argv: ['backup'] } as never, {
                    kind: 'volume', sourceId: 'data', service: 'app', volume: 'data', consistency: 'stopDuringCopy',
                }),
            ),
        );

        expect(dockerCalls).toBeGreaterThanOrEqual(3);
        expect(result).toMatchObject({
            kind: 'completed',
            exitCode: 0,
            stdout: resticOutput,
        });
        expect(warnLocalFile).toHaveBeenCalledWith(
            expect.stringContaining('Cleanup failed'),
            expect.objectContaining({
                step: 'volume_backup_writer_restart',
                failureCause: expect.objectContaining({ phase: 'deployment.backup.cleanup', errorCode: 'outcome_unknown' }),
            }),
        );
    });

    it('withOwnServerNativeBackup restarts all sibling writers independently, clears expected-down for all writers, and reports degraded writers when one writer restart fails', async () => {
        const warnLocalFile = vi.spyOn(logger, 'warnLocalFile').mockImplementation(() => {});
        const controller = new AbortController();
        const settleNative = vi.fn().mockResolvedValue(undefined);
        const execEnv = {
            prepare: vi.fn().mockResolvedValue({ dispose: vi.fn() }),
        };
        const writer1Id = '1'.repeat(64);
        const writer2Id = '2'.repeat(64);
        const expectedDownHistory: string[][] = [];
        const degradedWriters: string[] = [];
        const startedContainers: string[] = [];
        const stoppedById = new Set<string>();
        const activation = {
            composeArgs: ['compose', '--project-name', 'proj'],
            authorizeServiceObserver: () => ({ command: 'docker', args: ['compose', '--project-name', 'proj'], cwd: '/tmp', env: {}, release: vi.fn() }),
            nativeIdsForService: (name: string) => [name === 'writer-1' ? writer1Id : writer2Id],
            nativeFactsForService: () => undefined,
            isCurrent: () => true,
            services: ['writer-1', 'writer-2'],
        };
        const io = {
            run: vi.fn().mockImplementation(async (cmd: { args?: string[] }) => {
                const args = cmd.args ?? [];
                const targetId = args.includes(writer1Id) ? writer1Id : args.includes(writer2Id) ? writer2Id
                    : args.some(arg => arg.includes('writer-1')) ? writer1Id : writer2Id;
                const serviceName = targetId === writer1Id ? 'writer-1' : 'writer-2';
                if (args.includes('inspect')) {
                    return {
                        exitCode: 0,
                        stdout: JSON.stringify([{
                            Id: targetId,
                            State: { Status: stoppedById.has(targetId) ? 'exited' : 'running' },
                            Config: { Labels: { 'com.docker.compose.project': 'proj', 'com.docker.compose.service': serviceName } },
                            NetworkSettings: { Ports: {} },
                        }]),
                        stderr: '',
                        timedOut: false,
                        cancelled: false,
                    };
                }
                if (args.includes('ps')) {
                    return { exitCode: 0, stdout: `${targetId}\n`, stderr: '', timedOut: false, cancelled: false };
                }
                if (args.includes('stop')) {
                    stoppedById.add(targetId);
                    return { exitCode: 0, stdout: '', stderr: '', timedOut: false, cancelled: false };
                }
                if (args.includes('start')) {
                    startedContainers.push(serviceName);
                    if (serviceName === 'writer-1') {
                        return { exitCode: 1, stdout: '', stderr: 'writer-1 start failed', timedOut: false, cancelled: false };
                    }
                    stoppedById.delete(targetId);
                    return { exitCode: 0, stdout: '', stderr: '', timedOut: false, cancelled: false };
                }
                return { exitCode: 0, stdout: '', stderr: '', timedOut: false, cancelled: false };
            }),
        };
        const resticOutput = JSON.stringify({ message_type: 'summary', snapshot_id: 'snap-two-writers' });
        vi.spyOn(serviceCommandModule, 'executeAdmittedServiceCommand').mockResolvedValue({
            kind: 'completed',
            exitCode: 0,
            stdout: resticOutput,
            stdoutTruncated: false,
        } as never);
        const project = {
            settleNative,
            admitResticCommand: vi.fn().mockResolvedValue({} as never),
        };
        const render = {
            engineId: 'local',
            keys: [{ kind: 'composeProject' as const, dockerEndpoint: 'local', projectName: 'proj' }],
            namedVolumes: [{ volume: 'data', physicalName: 'proj_data' }],
            review: {
                services: [
                    { name: 'writer-1', mounts: [{ type: 'volume' as const, source: 'data', target: '/data', readOnly: false }] },
                    { name: 'writer-2', mounts: [{ type: 'volume' as const, source: 'data', target: '/data', readOnly: false }] },
                ],
            },
        };

        const result = await machineNativeEffectAdmission.run(
            {
                operation: { operationId: 'op-vol-backup-two-writers', kind: 'backup', signal: controller.signal },
                keys: render.keys,
                settleNative,
            },
            context => withOwnServerNativeBackup(
                {
                    project: project as never,
                    activation: activation as never,
                    io: io as never,
                    render: render as never,
                    context,
                    execEnv: execEnv as never,
                    runtimeImage: 'restic:latest' as never,
                    readAccess: () => ({ repository: 's3:test', readOnly: false } as never),
                    readDatabaseUsername: vi.fn(),
                    onExpectedDownServicesChanged: async (services: readonly string[]) => { expectedDownHistory.push([...services]); },
                    onWriterRestartFailed: (services: readonly string[]) => { degradedWriters.push(...services); },
                } as never,
                [{ service: 'writer-1', volume: 'data' }],
                ({ executeBackup }) => executeBackup({ argv: ['backup'] } as never, {
                    kind: 'volume', sourceId: 'data', service: 'writer-1', volume: 'data', consistency: 'stopDuringCopy',
                }),
            ),
        );

        // 1. Primary snapshot result is preserved.
        expect(result).toMatchObject({ kind: 'completed', exitCode: 0, stdout: resticOutput });
        // 2. writer-2 STILL received its restart attempt even though writer-1 failed!
        expect(startedContainers).toEqual(['writer-1', 'writer-2']);
        // 3. Expected-down was cleared for BOTH writers (final state is empty []).
        expect(expectedDownHistory.at(-1)).toEqual([]);
        // 4. Degraded writer-1 restart is reported beside the completed snapshot.
        expect(degradedWriters).toEqual(['writer-1']);
        expect(warnLocalFile).toHaveBeenCalled();

        // 5. A subsequent backup when writer-1 was already stopped does NOT fabricate a new restart failure
        // (preserving intentionally stopped writers); writer-1's prior restart failure stays open on the
        // environment/health notice subject rather than being overwritten by a healthy backup/run notice.
        degradedWriters.length = 0;
        const secondResult = await machineNativeEffectAdmission.run(
            {
                operation: { operationId: 'op-vol-backup-two-writers-2', kind: 'backup', signal: controller.signal },
                keys: render.keys,
                settleNative,
            },
            secondContext => withOwnServerNativeBackup(
                {
                    project: project as never,
                    activation: activation as never,
                    io: io as never,
                    render: render as never,
                    context: secondContext,
                    execEnv: execEnv as never,
                    runtimeImage: 'restic:latest' as never,
                    readAccess: () => ({ repository: 's3:test', readOnly: false } as never),
                    readDatabaseUsername: vi.fn(),
                    onExpectedDownServicesChanged: async (services: readonly string[]) => { expectedDownHistory.push([...services]); },
                    onWriterRestartFailed: (services: readonly string[]) => { degradedWriters.push(...services); },
                } as never,
                [{ service: 'writer-1', volume: 'data' }],
                ({ executeBackup }) => executeBackup({ argv: ['backup'] } as never, {
                    kind: 'volume', sourceId: 'data', service: 'writer-1', volume: 'data', consistency: 'stopDuringCopy',
                }),
            ),
        );
        expect(secondResult).toMatchObject({ kind: 'completed', exitCode: 0, stdout: resticOutput });
        expect(degradedWriters).toEqual([]);
    });

    it('nativeSqliteRestore.backup preserves backup result when owned.dispose rejects and still disposes owned when settleNative rejects on error', async () => {
        const warnLocalFile = vi.spyOn(logger, 'warnLocalFile').mockImplementation(() => {});
        const controller = new AbortController();
        const ownedDispose = vi.fn().mockRejectedValue(new Error('sqlite_stage_dispose_failed'));
        const settleNative = vi.fn().mockResolvedValue(undefined);
        const openVolumeRestoreStage = vi.fn().mockResolvedValue({
            admit: vi.fn().mockRejectedValue(new PluginError({ code: 'backup_failed', message: 'Primary sqlite backup failure' })),
            dispose: ownedDispose,
        });
        const project = {
            settleNative,
            openVolumeRestoreStage,
            prepareSqliteRuntime: vi.fn().mockResolvedValue({ image: 'sqlite:latest', reference: 'ref' }),
            prepareResticRuntime: vi.fn().mockResolvedValue('restic:latest'),
            admitResticCommand: vi.fn(),
        };
        const sqlite = createNativeSqliteRestore(
            {
                project: project as never,
                render: { review: { services: [] }, namedVolumes: [] } as never,
                context: { operation: { operationId: 'op-sqlite-1', signal: controller.signal } } as never,
                runtimeImage: 'restic:latest' as never,
            },
            vi.fn(),
        );

        // When primary fails AND both settleNative and owned.dispose reject, primary error is preserved and owned.dispose still runs!
        settleNative.mockRejectedValueOnce(new Error('settle_native_failed'));
        await expect(sqlite.backup({} as never, { service: 'app', path: '/data/app.db' }))
            .rejects.toThrow('Primary sqlite backup failure');
        expect(ownedDispose).toHaveBeenCalledTimes(1);
        expect(warnLocalFile).toHaveBeenCalledTimes(2);
    });

    it('restoreOwnServerDeploymentServices preserves produced recovery rows and runs subsequent cleanup when launch.release rejects', async () => {
        const warnLocalFile = vi.spyOn(logger, 'warnLocalFile').mockImplementation(() => {});
        const controller = new AbortController();
        const requestStop = vi.fn().mockResolvedValue(undefined);
        const settleNative = vi.fn().mockResolvedValue(undefined);
        const launchRelease = vi.fn().mockRejectedValue(new Error('launch_release_failed'));
        const resolveSystemTool = vi.fn().mockResolvedValue({ executable: '/usr/bin/docker' });

        vi.spyOn(pathsModule, 'resolveOwnServerDeploymentIdentityForHost').mockResolvedValue({
            homeServerIdentityId: 'srv-1',
            environmentId: createDeploymentReceiptDetailV1().deployment.environmentId,
            environmentInstanceId: 'env-inst-1',
            deploymentRoot: '/tmp/deploy-root',
        } as never);
        vi.spyOn(nativeRuntimeModule, 'createOwnServerNativeRuntime').mockReturnValue({
            exec: { systemTools: { resolve: resolveSystemTool } },
            nativeIo: { run: vi.fn() },
            settleNative,
        } as never);
        vi.spyOn(execModule, 'authorizePluginExecLaunchForHost').mockResolvedValue({
            command: '/usr/bin/docker',
            args: [],
            cwd: '/tmp',
            env: {},
            release: launchRelease,
        } as never);
        vi.spyOn(execModule, 'readPluginExecProcessCustodyForHost').mockReturnValue({
            requestStop,
        } as never);
        vi.spyOn(nativeComposeEngine, 'readNativeComposeEngine').mockResolvedValue({ id: 'engine-1' } as never);
        vi.spyOn(nativeComposeEngine, 'retainNativeDockerContainerRemoval').mockReturnValue(vi.fn() as never);
        vi.spyOn(nativeComposeDiscovery, 'readColdNativeComposeTargetsForHost').mockResolvedValue(null);

        const base = createDeploymentReceiptDetailV1();
        const receipt = {
            ...base,
            content: {
                ...base.content,
                ownServer: {
                    ...base.content.ownServer,
                    approvedInputBasis: {
                        v: 1 as const,
                        environmentId: base.deployment.environmentId,
                        environmentRevision: 1,
                        targetLinkId: base.deployment.targetLinkId,
                        targetLinkRevision: 1,
                        sourceIntent: {
                            kind: 'stored' as const,
                            contentRevision: 1,
                            composeDigest: `sha256:${'a'.repeat(64)}`,
                            document: 'services:\n  web:\n    image: nginx:alpine\n',
                            profiles: [],
                            services: ['web'],
                        },
                        manifestFingerprint: 'b'.repeat(64),
                        configInputDigests: [],
                        physicalProjectName: 'proj-restore',
                        toolVersion: '2.0.0',
                        services: ['web'],
                        profiles: [],
                        members: [{ machineId: 'm-1', installationId: 'inst-1' }],
                        bindings: [],
                        images: [],
                    },
                },
            },
        };

        const rows = await restoreOwnServerDeploymentServices({
            serverId: 'srv-1',
            machineId: 'm-1',
            installationId: 'inst-1',
            receipt: receipt as never,
            owner: {
                resolveEnvironmentService: () => undefined,
                superviseProject: vi.fn(),
            } as never,
            signal: controller.signal,
            isCurrent: () => true,
        });

        expect(rows).toHaveLength(1);
        expect(rows[0]).toMatchObject({
            name: 'web',
            unavailableReason: 'unavailable',
            failureCause: expect.objectContaining({ errorCode: 'service_unavailable' }),
        });
        expect(launchRelease).toHaveBeenCalledTimes(1);
        expect(settleNative).toHaveBeenCalledTimes(1);
        expect(requestStop).toHaveBeenCalledTimes(1);
        expect(warnLocalFile).toHaveBeenCalledWith(
            expect.stringContaining('Cleanup failed'),
            expect.objectContaining({
                step: 'launch_lease',
                failureCause: expect.objectContaining({ phase: 'deployment.service_restoration.cleanup' }),
            }),
        );
    });
});
