import { afterEach, describe, expect, it, vi } from 'vitest';
import { createTempDirSync, removeTempDirSync } from '@/testkit/fs/tempDir';
import { openDeploymentStageLog, readDeploymentStageLogs } from './stageLog';
import { resolveOwnServerDeploymentEnvironmentInstanceIdForHost } from './ownServer/paths';

const openReadSpy = vi.hoisted(() => ({ count: 0 }));

vi.mock('@/utils/fs/protectedLocalState', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@/utils/fs/protectedLocalState')>();
    return {
        ...actual,
        openProtectedLocalStateFile: async (path: string, mode: 'r' | 'a') => {
            if (mode === 'r') openReadSpy.count += 1;
            return actual.openProtectedLocalStateFile(path, mode);
        },
    };
});

const tempDirs: string[] = [];
afterEach(() => {
    for (const dir of tempDirs.splice(0)) removeTempDirSync(dir);
});

describe('stageLog Pass 2 live tail performance contract', () => {
    it('invalidates live log observers from in-memory byte offset without re-opening/reading 64KB from disk per chunk', async () => {
        const deploymentRoot = createTempDirSync('happier-stage-log-perf-');
        tempDirs.push(deploymentRoot);

        const host = {
            deploymentRoot,
            serverId: 'server-1',
            machineId: 'machine-1',
            installationId: 'install-1',
        };
        const environmentId = 'env-1';
        const deploymentId = 'dep-1';
        const environmentInstanceId = resolveOwnServerDeploymentEnvironmentInstanceIdForHost(host.serverId, environmentId);

        const writer = await openDeploymentStageLog({
            deploymentRoot,
            environmentInstanceId,
            deploymentId,
            machineId: host.machineId,
            installationId: host.installationId,
        });
        await writer.beginStep({ stepId: 'build' });

        const controller = new AbortController();
        const digests: string[] = [];
        let disposeWatch: (() => Promise<void>) | undefined;
        openReadSpy.count = 0;

        try {
            const initial = await readDeploymentStageLogs(
                host,
                {
                    deployment: { id: deploymentId, environmentId },
                    content: {
                        buildMachineId: host.machineId,
                        ownServer: { stageLogs: [writer.provenance] },
                    },
                },
                {
                    ref: 'build',
                    tail: true,
                    observation: {
                        signal: controller.signal,
                        invalidate: (digest) => { digests.push(digest); },
                        accept: (watch) => { disposeWatch = watch.dispose; },
                    },
                },
            );
            expect(initial.kind).toBe('page');
            const opensAfterInitial = openReadSpy.count;
            expect(opensAfterInitial).toBe(1);

            const encoder = new TextEncoder();
            for (let i = 0; i < 20; i++) {
                writer.appendRedacted('stdout', encoder.encode(`build line ${i}\n`));
                await Promise.resolve();
            }
            // Wait a tick for any async drain tasks to settle.
            await new Promise(resolve => setTimeout(resolve, 25));

            expect(digests.length).toBeGreaterThanOrEqual(1);
            // Appending 20 chunks must not re-open/re-read the log file on disk for every chunk.
            expect(openReadSpy.count - opensAfterInitial).toBe(0);

            // A subsequent pull read must still return all 20 lines intact.
            const latest = await readDeploymentStageLogs(
                host,
                {
                    deployment: { id: deploymentId, environmentId },
                    content: {
                        buildMachineId: host.machineId,
                        ownServer: { stageLogs: [writer.provenance] },
                    },
                },
                { ref: 'build' },
            );
            expect(latest.kind).toBe('page');
            if (latest.kind === 'page') {
                expect(latest.page.text).toContain('build line 0\n');
                expect(latest.page.text).toContain('build line 19\n');
            }
        } finally {
            controller.abort();
            await disposeWatch?.();
            await writer.close();
        }
    });
});
