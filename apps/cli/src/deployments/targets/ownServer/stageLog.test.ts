import { mkdtemp, mkdir, readdir, readFile, rename, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { captureOwnServerDeploymentStageLog, openOwnServerDeploymentStageLog, readOwnServerDeploymentStageLogs } from './stageLog';
import { stripDurableDeploymentReceiptTextExcerpts } from '../../deploymentFailure';
import { DeploymentOwnServerContentV1Schema } from '@happier-dev/deployments/contracts/v1';
import { resolveOwnServerDeploymentEnvironmentInstanceIdForHost } from './paths';
import { MANAGED_SERVICE_NATIVE_LOG_PAGE_BYTES } from '@/plugins/runtime/invocation/services/managedServiceNativeLogBudget';
import { createStablePluginUiResourceWatchOwner } from '@/plugins/runtime/invocation/services/uiResourceWatch';
import { DaemonPluginUiResourceReadRequestSchema } from '@happier-dev/protocol/daemon/contributionRegistryProjection';
import { createActionExecutor, type ActionExecutorDeps } from '@happier-dev/protocol/actions/actionExecutor';
import { DeploymentStageLogsReadInputV1Schema } from '@happier-dev/protocol/deployments/deploymentReadsV1';
import { createHash } from 'node:crypto';
import { logger } from '@/ui/logger';

const nativeWriteBoundary = vi.hoisted(() => ({ failure: undefined as Error | undefined }));
// The native filesystem adapter is a system boundary; stage-log state and custody stay real.
vi.mock('node:fs', async importOriginal => {
    const actual = await importOriginal<typeof import('node:fs')>();
    return { ...actual, writeSync: (...args: Parameters<typeof actual.writeSync>) => {
        if (nativeWriteBoundary.failure) {
            const error = nativeWriteBoundary.failure;
            nativeWriteBoundary.failure = undefined;
            throw error;
        }
        return Reflect.apply(actual.writeSync, actual, args);
    } };
});

const pauseLogDirectoryRead = vi.hoisted(() => ({ gate: undefined as (() => Promise<void>) | undefined }));
vi.mock('node:fs/promises', async importOriginal => {
    const actual = await importOriginal<typeof import('node:fs/promises')>();
    return { ...actual, async lstat(...args: Parameters<typeof actual.lstat>) {
        const gate = pauseLogDirectoryRead.gate;
        pauseLogDirectoryRead.gate = undefined;
        await gate?.();
        return Reflect.apply(actual.lstat, actual, args);
    } };
});

describe('operation-owned deployment stage file', () => {
    it.each(['alias', 'whole-log read'] as const)('keeps live invalidations attached through %s', async mode => {
        const root = await mkdtemp(join(tmpdir(), 'happier-stage-identity-'));
        const deploymentRoot = join(root, 'physical', 'deployments');
        const placement = { deploymentRoot, environmentInstanceId: resolveOwnServerDeploymentEnvironmentInstanceIdForHost('home', 'environment'),
            deploymentId: 'deployment', machineId: 'runtime', installationId: 'installation' };
        const releaseReader = Promise.withResolvers<void>();
        const readerPaused = Promise.withResolvers<void>();
        const lifetime = new AbortController();
        let watch: { dispose(): Promise<void> } | undefined;
        let reader: ReturnType<typeof readOwnServerDeploymentStageLogs> | undefined;
        const file = await openOwnServerDeploymentStageLog(placement);
        const distinct = await openOwnServerDeploymentStageLog({ ...placement, deploymentId: 'other' });
        try {
            await file.beginStep({ stepId: 'build' });
            file.appendRedacted('stdout', Buffer.from('initial\n'));
            const receipt = { deployment: { environmentId: 'environment', id: 'deployment' }, content: {
                buildMachineId: 'runtime', machines: ['runtime'], ownServer: { stageLogs: [file.provenance] },
            } };
            const host = { deploymentRoot, serverId: 'home', machineId: 'runtime', installationId: 'installation' };
            let watchRoot = deploymentRoot;
            if (mode === 'alias') {
                const alias = join(root, 'alias');
                await symlink(join(root, 'physical'), alias, 'junction');
                watchRoot = join(alias, 'deployments');
            } else {
                pauseLogDirectoryRead.gate = () => { readerPaused.resolve(); return releaseReader.promise; };
                reader = readOwnServerDeploymentStageLogs(host, receipt);
                await readerPaused.promise;
            }
            const invalidate = vi.fn();
            expect(await readOwnServerDeploymentStageLogs({ ...host, deploymentRoot: watchRoot }, receipt, {
                observation: { signal: lifetime.signal, invalidate, accept(value) { watch = value; } },
            })).toMatchObject({ kind: 'page', page: { text: 'initial\n' } });
            releaseReader.resolve();
            if (reader) expect(await reader).toMatchObject({ kind: 'page', page: { text: 'initial\n' } });
            distinct.appendRedacted('stdout', Buffer.from('other\n'));
            expect(invalidate).not.toHaveBeenCalled();
            file.appendRedacted('stdout', Buffer.from('next\n'));
            expect(invalidate).toHaveBeenCalledOnce();
        } finally {
            pauseLogDirectoryRead.gate = undefined;
            releaseReader.resolve();
            await reader;
            lifetime.abort();
            await watch?.dispose();
            await distinct.close();
            await file.close();
            await rm(root, { recursive: true, force: true });
        }
    });

    it('records a native stage-log write failure without rejecting diagnostic cleanup', async () => {
        const deploymentRoot = await mkdtemp(join(tmpdir(), 'happier-stage-write-failure-'));
        const logged = vi.spyOn(logger, 'warnLocalFile').mockImplementation(() => {});
        let file: Awaited<ReturnType<typeof openOwnServerDeploymentStageLog>> | undefined;
        try {
            file = await openOwnServerDeploymentStageLog({ deploymentRoot,
                environmentInstanceId: resolveOwnServerDeploymentEnvironmentInstanceIdForHost('home', 'environment'),
                deploymentId: 'deployment', machineId: 'runtime', installationId: 'installation' });
            file.appendRedacted('stdout', Buffer.from('successful redacted write'));
            file.assertWritten();
            nativeWriteBoundary.failure = Object.assign(new Error('PRIVATE native write details'), { code: 'ENOSPC' });
            file.appendRedacted('stderr', Buffer.from('PRIVATE rejected bytes'));
            expect(() => file?.assertWritten()).toThrowError(expect.objectContaining({ code: 'deployment_log_unavailable' }));
            await expect(file.close()).resolves.toBeUndefined();
            expect(logged).toHaveBeenCalledOnce();
            expect(logged).toHaveBeenCalledWith('[Deployment] Stage log write failed', expect.objectContaining({
                phase: 'deployment.logs.write', errorClass: 'Error', errorCode: 'ENOSPC',
            }));
            expect(JSON.stringify(logged.mock.calls)).not.toContain('PRIVATE');
        } finally {
            nativeWriteBoundary.failure = undefined;
            logged.mockRestore();
            await file?.close();
            await rm(deploymentRoot, { recursive: true, force: true });
        }
    });

    it('closes an in-flight open range before later-step bytes and joins only repeated selected-step segments', async () => {
        const deploymentRoot = await mkdtemp(join(tmpdir(), 'happier-stage-boundary-'));
        try {
            const placement = { deploymentRoot, environmentInstanceId: resolveOwnServerDeploymentEnvironmentInstanceIdForHost('home', 'environment'),
                deploymentId: 'deployment', machineId: 'runtime', installationId: 'installation' };
            const file = await openOwnServerDeploymentStageLog(placement);
            try {
                await file.beginStep({ stepId: 'build' });
                file.appendRedacted('stdout', Buffer.from('build first\n'));
                const receipt = { deployment: { environmentId: 'environment', id: 'deployment' }, content: {
                    buildMachineId: 'runtime', machines: ['runtime'], ownServer: { stageLogs: [file.provenance] },
                } };
                const host = { deploymentRoot, serverId: 'home', machineId: 'runtime', installationId: 'installation' };
                const inFlight = readOwnServerDeploymentStageLogs(host, receipt, { ref: 'build' });
                await file.beginStep({ stepId: 'cleanup' });
                file.appendRedacted('stdout', Buffer.from('cleanup is not build\n'));
                expect(await inFlight).toMatchObject({ kind: 'page', page: { text: 'build first\n' } });
                await file.beginStep({ stepId: 'build' });
                file.appendRedacted('stderr', Buffer.from('build resumed [REDACTED]\n'));
                const current = { ...receipt, content: { ...receipt.content, ownServer: { stageLogs: [file.provenance] } } };
                expect(await readOwnServerDeploymentStageLogs(host, current, { ref: 'build' }))
                    .toMatchObject({ kind: 'page', page: { text: 'build first\nbuild resumed [REDACTED]\n' } });
                const lifetime = new AbortController();
                let release: { dispose(): Promise<void> } | undefined;
                try {
                    const attaching = readOwnServerDeploymentStageLogs(host, current, { ref: 'build', tail: true,
                        observation: { signal: lifetime.signal, emit() {}, accept(value) { release = value; } } });
                    await file.beginStep({ stepId: 'cleanup' });
                    file.appendRedacted('stdout', Buffer.from('later cleanup is not build\n'));
                    expect(await attaching).toMatchObject({ kind: 'page', page: { text: 'build first\nbuild resumed [REDACTED]\n' } });
                } finally { lifetime.abort(); await release?.dispose(); }
            } finally { await file.close(); }
        } finally { await rm(deploymentRoot, { recursive: true, force: true }); }
    });

    it('delivers a retained build-stage append as an invalidation digest through the existing admitted host Resource watch and closes its exact reference', async () => {
        const deploymentRoot = await mkdtemp(join(tmpdir(), 'happier-stage-resource-'));
        const resourceOwner = createStablePluginUiResourceWatchOwner({ isPluginConsumerCurrent: () => false, readPluginOccurrenceId: () => null });
        try {
            const placement = { deploymentRoot, environmentInstanceId: resolveOwnServerDeploymentEnvironmentInstanceIdForHost('home', 'environment'),
                deploymentId: 'deployment', machineId: 'runtime', installationId: 'installation' };
            const file = await openOwnServerDeploymentStageLog(placement);
            await file.beginStep({ stepId: 'build' });
            file.appendRedacted('stdout', Buffer.from('one [REDACTED]\n'));
            const receipt = { deployment: { environmentId: 'environment', id: 'deployment' }, content: {
                buildMachineId: 'runtime', machines: ['runtime'], ownServer: { stageLogs: [file.provenance] },
            } };
            const host = { deploymentRoot, serverId: 'home', machineId: 'runtime', installationId: 'installation' };
            const initial = await readOwnServerDeploymentStageLogs(host, receipt, { ref: 'build', tail: true });
            if (initial.kind !== 'page') throw new Error('Expected retained stage tail');
            const resource = { hostRead: 'deployments.logs' as const, input: { serverId: 'home', machineId: 'runtime', installationId: 'installation',
                environmentId: 'environment', deploymentId: 'deployment', targetLinkId: 'target', kind: 'build' as const, ref: 'build', tail: true as const },
                sourceRevision: initial.page.sourceRevision };
            expect(DaemonPluginUiResourceReadRequestSchema.parse({ machineId: 'runtime', resource })).toEqual({ machineId: 'runtime', resource });
            const digest = (value: unknown) => `sha256:${createHash('sha256').update(JSON.stringify(value)).digest('hex')}`;
            const emitSpy = vi.fn();
            await resourceOwner.openHost({ accountId: 'account', subscriptionId: 'build', resource, async bind(signal, emit) {
                let subscription: { dispose(): Promise<void> } | undefined;
                const value = await readOwnServerDeploymentStageLogs(host, receipt, { ref: 'build', tail: true,
                    observation: { signal, invalidate: nextDigest => { void emit(nextDigest); }, emit: emitSpy, accept: value => { subscription = value; } } });
                if (!subscription) throw new Error('Expected sink watch');
                return { digest: digest(value), dispose: () => subscription!.dispose() };
            } });
            file.appendRedacted('stdout', Buffer.from('two [REDACTED]\n'));
            const request = { hostAccountId: 'account', subscriptionId: 'build', resource };
            const event = await resourceOwner.next(request);
            expect(event).toMatchObject({ status: 'event', event: { kind: 'invalidated' } });
            if (event.status !== 'event' || event.event.kind !== 'invalidated') throw new Error('Expected invalidation resource edge');
            expect(emitSpy).not.toHaveBeenCalled();
            expect('pages' in event.event ? event.event.pages : undefined).toBeUndefined();
            const delta = await readOwnServerDeploymentStageLogs(host, receipt, { ref: 'build', cursor: initial.page.nextCursor! });
            if (delta.kind !== 'page') throw new Error('Expected delta stage page');
            expect(delta.page.text).toBe('two [REDACTED]\n');
            expect(event.event.digest).toBe(`sha256:${createHash('sha256').update(JSON.stringify(delta.page.nextCursor)).digest('hex')}`);
            expect(await resourceOwner.close({ ...request, resource: { ...resource, input: { ...resource.input, ref: 'other-step' } } })).toBe(false);
            expect(await resourceOwner.close(request)).toBe(true);
            await file.close();
        } finally { resourceOwner.retire(); await rm(deploymentRoot, { recursive: true, force: true }); }
    });
    it('invalidates only changed selected-step tails after reopen, without pushing raw bytes or unrelated-step delivery', async () => {
        const deploymentRoot = await mkdtemp(join(tmpdir(), 'happier-stage-follow-'));
        try {
            const placement = { deploymentRoot, environmentInstanceId: resolveOwnServerDeploymentEnvironmentInstanceIdForHost('home', 'environment'),
                deploymentId: 'deployment', machineId: 'runtime', installationId: 'installation' };
            const first = await openOwnServerDeploymentStageLog(placement);
            await first.beginStep({ stepId: 'build' });
            first.appendRedacted('stdout', Buffer.from('before restart [REDACTED]\n'));
            const receipt = { deployment: { environmentId: 'environment', id: 'deployment' }, content: {
                buildMachineId: 'runtime', machines: ['runtime'], ownServer: { stageLogs: [first.provenance] },
            } };
            await first.close();
            const controller = new AbortController();
            const invalidated: string[] = [];
            const emitSpy = vi.fn();
            let release: { dispose(): Promise<void> } | undefined;
            const initial = await readOwnServerDeploymentStageLogs({ deploymentRoot, serverId: 'home', machineId: 'runtime', installationId: 'installation' },
                receipt, { ref: 'build', tail: true, observation: { signal: controller.signal,
                    invalidate: nextDigest => { invalidated.push(nextDigest); },
                    emit: emitSpy, accept: value => { release = value; } } });
            expect(initial).toMatchObject({ kind: 'page', page: { text: 'before restart [REDACTED]\n' } });
            expect(release).toBeDefined();
            const reopened = await openOwnServerDeploymentStageLog({ ...placement, expected: first.provenance });
            await reopened.beginStep({ stepId: 'build' });
            reopened.appendRedacted('stderr', Buffer.from('after restart [REDACTED]\n'));
            await vi.waitFor(() => expect(invalidated).toHaveLength(1));
            expect(invalidated[0]).toMatch(/^sha256:[0-9a-f]{64}$/u);
            expect(emitSpy).not.toHaveBeenCalled();
            await reopened.beginStep({ stepId: 'cleanup' });
            for (let i = 0; i < 100; i++) reopened.appendRedacted('stdout', Buffer.from('unrelated cleanup\n'));
            await new Promise<void>(resolve => setImmediate(resolve));
            expect(invalidated).toHaveLength(1);
            expect(emitSpy).not.toHaveBeenCalled();
            controller.abort();
            await release?.dispose();
            await reopened.beginStep({ stepId: 'build' });
            reopened.appendRedacted('stdout', Buffer.from('closed consumer\n'));
            await reopened.close();
            await new Promise<void>(resolve => setImmediate(resolve));
            expect(invalidated).toHaveLength(1);
            expect(emitSpy).not.toHaveBeenCalled();
        } finally { await rm(deploymentRoot, { recursive: true, force: true }); }
    });
    it('invalidates with changing digests across consecutive appends and rotation, never calling emit with raw bytes or pages', async () => {
        const deploymentRoot = await mkdtemp(join(tmpdir(), 'happier-stage-delta-'));
        try {
            const environmentInstanceId = resolveOwnServerDeploymentEnvironmentInstanceIdForHost('home', 'environment');
            const placement = { deploymentRoot, environmentInstanceId,
                deploymentId: 'deployment', machineId: 'runtime', installationId: 'installation' };
            const file = await openOwnServerDeploymentStageLog(placement);
            await file.beginStep({ stepId: 'build' });
            file.appendRedacted('stdout', Buffer.from('line1\n'));
            const receipt = { deployment: { environmentId: 'environment', id: 'deployment' }, content: {
                buildMachineId: 'runtime', machines: ['runtime'], ownServer: { stageLogs: [file.provenance] },
            } };
            const host = { deploymentRoot, serverId: 'home', machineId: 'runtime', installationId: 'installation' };
            const controller = new AbortController();
            const emitSpy = vi.fn();
            const invalidated: string[] = [];
            let release: { dispose(): Promise<void> } | undefined;
            const initial = await readOwnServerDeploymentStageLogs(host, receipt, {
                ref: 'build', tail: true,
                observation: {
                    signal: controller.signal,
                    invalidate: digest => { invalidated.push(digest); },
                    emit: emitSpy,
                    accept: value => { release = value; },
                },
            });
            expect(initial).toMatchObject({ kind: 'page', page: { text: 'line1\n' } });
            file.appendRedacted('stdout', Buffer.from('line2\n'));
            await vi.waitFor(() => expect(invalidated).toHaveLength(1));
            file.appendRedacted('stdout', Buffer.from('line3\n'));
            await vi.waitFor(() => expect(invalidated).toHaveLength(2));
            expect(invalidated[0]).toMatch(/^sha256:[0-9a-f]{64}$/u);
            expect(invalidated[1]).toMatch(/^sha256:[0-9a-f]{64}$/u);
            expect(invalidated[1]).not.toBe(invalidated[0]);
            expect(emitSpy).not.toHaveBeenCalled();
            // Rotation / truncation moves sourceRevision/offset: invalidates with a fresh digest.
            await file.close();
            const logPath = join(deploymentRoot, environmentInstanceId, 'releases', 'deployment', '.happier', 'deploy.log');
            await rename(logPath, `${logPath}.old`);
            await writeFile(logPath, '', { mode: 0o600 });
            const rotated = await openOwnServerDeploymentStageLog({ ...placement, expected: file.provenance });
            await rotated.beginStep({ stepId: 'build' });
            rotated.appendRedacted('stdout', Buffer.from('rotated\n'));
            await vi.waitFor(() => expect(invalidated).toHaveLength(3));
            expect(invalidated[2]).toMatch(/^sha256:[0-9a-f]{64}$/u);
            expect(invalidated[2]).not.toBe(invalidated[1]);
            expect(emitSpy).not.toHaveBeenCalled();
            controller.abort();
            await release?.dispose();
            await rotated.close();
        } finally { await rm(deploymentRoot, { recursive: true, force: true }); }
    });
    it('coalesces overlapping rapid appends into invalidations and never falls back to emit when invalidate is absent', async () => {
        const deploymentRoot = await mkdtemp(join(tmpdir(), 'happier-stage-coalesce-'));
        try {
            const placement = { deploymentRoot, environmentInstanceId: resolveOwnServerDeploymentEnvironmentInstanceIdForHost('home', 'environment'),
                deploymentId: 'deployment', machineId: 'runtime', installationId: 'installation' };
            const file = await openOwnServerDeploymentStageLog(placement);
            await file.beginStep({ stepId: 'build' });
            file.appendRedacted('stdout', Buffer.from('init\n'));
            const receipt = { deployment: { environmentId: 'environment', id: 'deployment' }, content: {
                buildMachineId: 'runtime', machines: ['runtime'], ownServer: { stageLogs: [file.provenance] },
            } };
            const host = { deploymentRoot, serverId: 'home', machineId: 'runtime', installationId: 'installation' };
            const controller = new AbortController();
            const invalidated: string[] = [];
            const emitSpy = vi.fn();
            const noInvalidateEmitSpy = vi.fn();
            let release: { dispose(): Promise<void> } | undefined;
            let noInvalidateRelease: { dispose(): Promise<void> } | undefined;
            await readOwnServerDeploymentStageLogs(host, receipt, {
                ref: 'build', tail: true,
                observation: {
                    signal: controller.signal,
                    invalidate: digest => { invalidated.push(digest); },
                    emit: emitSpy,
                    accept: value => { release = value; },
                },
            });
            await readOwnServerDeploymentStageLogs(host, receipt, {
                ref: 'build', tail: true,
                observation: {
                    signal: controller.signal,
                    emit: noInvalidateEmitSpy,
                    accept: value => { noInvalidateRelease = value; },
                },
            });
            file.appendRedacted('stdout', Buffer.from('chunk-a\n'));
            file.appendRedacted('stdout', Buffer.from('chunk-b\n'));
            file.appendRedacted('stdout', Buffer.from('chunk-c\n'));
            await vi.waitFor(() => expect(invalidated.length).toBeGreaterThanOrEqual(1));
            const latest = await readOwnServerDeploymentStageLogs(host, receipt, { ref: 'build', tail: true });
            if (latest.kind !== 'page') throw new Error('Expected latest stage tail');
            expect(latest.page.text).toBe('init\nchunk-a\nchunk-b\nchunk-c\n');
            await vi.waitFor(() => expect(invalidated.at(-1))
                .toBe(`sha256:${createHash('sha256').update(JSON.stringify(latest.page.nextCursor)).digest('hex')}`));
            expect(emitSpy).not.toHaveBeenCalled();
            expect(noInvalidateEmitSpy).not.toHaveBeenCalled();
            controller.abort();
            await release?.dispose();
            await noInvalidateRelease?.dispose();
            await file.close();
        } finally { await rm(deploymentRoot, { recursive: true, force: true }); }
    });
    it('associates masked bytes with step refs, pages only that step and retains the association after reopen', async () => {
        const deploymentRoot = await mkdtemp(join(tmpdir(), 'happier-stage-refs-'));
        try {
            const placement = { deploymentRoot, environmentInstanceId: resolveOwnServerDeploymentEnvironmentInstanceIdForHost('home', 'environment'),
                deploymentId: 'deployment', machineId: 'runtime', installationId: 'installation' };
            const changes: unknown[] = [];
            const file = await openOwnServerDeploymentStageLog({ ...placement, onProvenance: async value => { changes.push(value); } });
            await file.beginStep({ stepId: 'source' });
            file.appendRedacted('stdout', Buffer.from('source [REDACTED]\n'));
            await file.beginStep({ stepId: 'build' });
            await file.beginStep({ stepId: 'build' }); // Same phase is not another publication.
            const build = `${'猫'.repeat(3000)}build [REDACTED]\n`;
            file.appendRedacted('stderr', Buffer.from(build));
            await file.beginStep({ stepId: 'cleanup' });
            file.appendRedacted('stdout', Buffer.from('cleanup only\n'));
            const provenance = file.provenance;
            await file.close();
            expect(changes).toHaveLength(3);
            expect(provenance.steps).toEqual([
                { ref: 'source', range: { start: 0, end: Buffer.byteLength('source [REDACTED]\n') } },
                { ref: 'build', range: { start: Buffer.byteLength('source [REDACTED]\n'),
                    end: Buffer.byteLength(`source [REDACTED]\n${build}`) } },
                { ref: 'cleanup', range: { start: Buffer.byteLength(`source [REDACTED]\n${build}`), end: null } },
            ]);
            const receipt = { deployment: { environmentId: 'environment', id: 'deployment' }, content: {
                buildMachineId: 'runtime', machines: ['runtime'], ownServer: { stageLogs: [provenance] },
            } };
            const host = { deploymentRoot, serverId: 'home', machineId: 'runtime', installationId: 'installation' };
            const first = await readOwnServerDeploymentStageLogs(host, receipt, { ref: 'build' });
            expect(first.kind).toBe('page');
            if (first.kind !== 'page') throw new Error('Expected selected step page');
            expect(Buffer.byteLength(first.page.text)).toBeLessThanOrEqual(MANAGED_SERVICE_NATIVE_LOG_PAGE_BYTES);
            expect(first.page.truncated).toBe(true);
            const second = await readOwnServerDeploymentStageLogs(host, receipt, { ref: 'build', cursor: first.page.nextCursor! });
            expect(second.kind).toBe('page');
            if (second.kind !== 'page') throw new Error('Expected selected step continuation');
            expect(first.page.text + second.page.text).toBe(build);
            expect(second.page.truncated).toBe(false);
            expect(await readOwnServerDeploymentStageLogs(host, receipt, { ref: 'missing' }))
                .toMatchObject({ kind: 'unavailable', reason: 'admission_unavailable' });
            expect(await readOwnServerDeploymentStageLogs(host, receipt, { ref: 'source', cursor: first.page.nextCursor! }))
                .toMatchObject({ kind: 'source-changed' });
            const reopened = await openOwnServerDeploymentStageLog({ ...placement, expected: provenance });
            await reopened.beginStep({ stepId: 'cleanup' });
            reopened.appendRedacted('stdout', Buffer.from('after restart\n'));
            await reopened.close();
            expect(await readOwnServerDeploymentStageLogs(host, receipt, { ref: 'cleanup' }))
                .toMatchObject({ kind: 'page', page: { text: 'cleanup only\nafter restart\n' } });
        } finally { await rm(deploymentRoot, { recursive: true, force: true }); }
    });
    it('saves a completed multipage step without rereading its end cursor', async () => {
        const deploymentRoot = await mkdtemp(join(tmpdir(), 'happier-stage-save-'));
        const reference = { serverId: 'home', environmentId: 'environment', deploymentId: 'deployment',
            targetLinkId: 'target', machineId: 'runtime', installationId: 'installation', kind: 'build', ref: 'build' } as const;
        const { environmentId, deploymentId, targetLinkId, machineId, installationId } = reference;
        const expected = Buffer.from(`\uFEFF${'a'.repeat(MANAGED_SERVICE_NATIVE_LOG_PAGE_BYTES - 4)}猫 [REDACTED]\n`);
        try {
            const file = await openOwnServerDeploymentStageLog({ deploymentRoot, deploymentId, machineId, installationId,
                environmentInstanceId: resolveOwnServerDeploymentEnvironmentInstanceIdForHost(reference.serverId, environmentId) });
            try {
                await file.beginStep({ stepId: 'build' });
                file.appendRedacted('stdout', expected);
                await file.beginStep({ stepId: 'cleanup' });
                file.appendRedacted('stderr', Buffer.from('cleanup only\n'));
                file.assertWritten();
            } finally { await file.close(); }
            const receipt = { deployment: { environmentId, id: deploymentId }, content: {
                buildMachineId: machineId, ownServer: { stageLogs: [file.provenance] },
            } };
            let reads = 0;
            const saved: Buffer[] = [];
            const actions = createActionExecutor({
                async deploymentAction(actionId, input) {
                    expect(actionId).toBe('deployments.logs.read');
                    // Fail deterministically if the export requests another page after the end read.
                    expect(++reads).toBeLessThanOrEqual(3);
                    const { cursor, ref, serverId } = DeploymentStageLogsReadInputV1Schema.parse(input);
                    const logs = await readOwnServerDeploymentStageLogs({ deploymentRoot, serverId, machineId, installationId },
                        receipt, { cursor, ref });
                    return { ok: true, kind: 'build', environmentId, deploymentId, targetLinkId, machineId, installationId, logs };
                },
                async saveClientFile({ bytes }) { saved.push(Buffer.from(bytes)); return { status: 'saved' }; },
            } as ActionExecutorDeps);
            const result = await actions.execute('files.save', { fileName: 'build.log', source: { kind: 'deploymentLog', reference } },
                { surface: 'ui', authority: 'present_user', runtimeAccountId: 'owner', serverId: reference.serverId,
                    actionCaller: { kind: 'host' } });
            expect(reads).toBe(3);
            expect(result).toEqual({ ok: true, result: { status: 'saved' } });
            expect(saved).toEqual([expected]);
        } finally { await rm(deploymentRoot, { recursive: true, force: true }); }
    });
    it('keeps raw stage-log bytes out of receipt provenance and serves them only from the access-controlled stage log', async () => {
        const deploymentRoot = await mkdtemp(join(tmpdir(), 'happier-stage-excerpt-'));
        try {
            const environmentInstanceId = resolveOwnServerDeploymentEnvironmentInstanceIdForHost('home', 'environment');
            const file = await openOwnServerDeploymentStageLog({ deploymentRoot, environmentInstanceId,
                deploymentId: 'receipt', machineId: 'builder', installationId: 'installation' });
            try {
                expect(file.hasOutput).toBe(false);
                const unlabeledBuildKitSecret = 'unlabeled-buildkit-file-secret-sentinel';
                file.appendRedacted('stdout', Buffer.from(`masked [REDACTED]\n${unlabeledBuildKitSecret}\n`));
                file.appendRedacted('stderr', Buffer.from('failure [REDACTED]\n'));
                expect(file.hasOutput).toBe(true);
                expect(file.provenance.excerpt).toBeUndefined();
                const receipt = { deployment: { environmentId: 'environment', id: 'receipt' }, content: {
                    buildMachineId: 'builder', machines: ['builder'], ownServer: { stageLogs: [file.provenance] },
                } };
                expect(JSON.stringify(receipt.content)).not.toContain(unlabeledBuildKitSecret);
                expect(JSON.stringify(receipt.content)).not.toContain('masked [REDACTED]');
                const host = { deploymentRoot, serverId: 'home', machineId: 'builder', installationId: 'installation' };
                const page = await readOwnServerDeploymentStageLogs(host, receipt);
                expect(page).toMatchObject({ kind: 'page', page: {
                    text: `masked [REDACTED]\n${unlabeledBuildKitSecret}\nfailure [REDACTED]\n`,
                    truncated: false,
                } });
            } finally { await file.close(); }
        } finally { await rm(deploymentRoot, { recursive: true, force: true }); }
    });
    it('strips carried-forward legacy stage-log excerpts from other Machines on multi-Machine rollout updates', () => {
        const legacySecret = 'legacy-member-a-stage-excerpt-secret';
        const sourceIntent = {
            kind: 'stored' as const,
            contentRevision: 1,
            composeDigest: `sha256:${'b'.repeat(64)}`,
            document: 'services:\n  app:\n    image: nginx\n',
            profiles: [],
            services: ['app'],
        };
        const historical = DeploymentOwnServerContentV1Schema.parse({
            sourceIntent,
            machines: ['machine-a', 'machine-b'],
            buildMachineId: 'machine-a',
            onFailure: 'rollbackAll',
            images: [],
            machineResults: [],
            steps: [],
            ownServer: {
                approvedInputBasis: {
                    v: 1,
                    environmentId: 'env-multi',
                    environmentRevision: 1,
                    targetLinkId: 'link-multi',
                    targetLinkRevision: 1,
                    sourceIntent,
                    manifestFingerprint: 'fp-multi',
                    configInputDigests: [],
                    physicalProjectName: 'proj-multi',
                    toolVersion: '2.29.0',
                    services: ['app'],
                    profiles: [],
                    members: [
                        { machineId: 'machine-a', installationId: 'installation-a' },
                        { machineId: 'machine-b', installationId: 'installation-b' },
                    ],
                    bindings: [],
                    images: [],
                },
                stageLogs: [{
                    machineId: 'machine-a',
                    installationId: 'installation-a',
                    relativePath: '.happier/deploy.log',
                    excerpt: { text: legacySecret, truncated: true },
                    steps: [{ ref: 'activate', range: { start: 0, end: 64 } }],
                }],
            },
        });
        const memberBProvenance = {
            machineId: 'machine-b',
            installationId: 'installation-b',
            relativePath: '.happier/deploy.log' as const,
            steps: [{ ref: 'activate', range: { start: 0, end: null } }],
        };
        const captured = captureOwnServerDeploymentStageLog(historical, { provenance: memberBProvenance });
        const durable = stripDurableDeploymentReceiptTextExcerpts(captured);
        expect(durable.ownServer?.stageLogs).toEqual([
            {
                machineId: 'machine-a',
                installationId: 'installation-a',
                relativePath: '.happier/deploy.log',
                steps: [{ ref: 'activate', range: { start: 0, end: 64 } }],
            },
            memberBProvenance,
        ]);
        expect(JSON.stringify(captured)).not.toContain(legacySecret);
        expect(JSON.stringify(durable)).not.toContain(legacySecret);
    });
    it('pages UTF-8 bytes including BOM and a malformed byte, follows appends after reopen, and refuses rotation or cancellation', async () => {
        const deploymentRoot = await mkdtemp(join(tmpdir(), 'happier-stage-reader-'));
        try {
            const instance = resolveOwnServerDeploymentEnvironmentInstanceIdForHost('home', 'environment');
            const placement = { deploymentRoot, environmentInstanceId: instance, deploymentId: 'deployment',
                machineId: 'runtime', installationId: 'installation', async assertCurrent() {} };
            const file = await openOwnServerDeploymentStageLog(placement);
            const bytes = Buffer.concat([Buffer.from(`\uFEFF${'a'.repeat(8187)}`), Buffer.from([0xff]), Buffer.from('猫 after')]);
            file.appendRedacted('stdout', bytes); file.assertWritten();
            const host = { deploymentRoot, serverId: 'home', machineId: placement.machineId, installationId: placement.installationId };
            const receipt = { deployment: { environmentId: 'environment', id: 'deployment' }, content: {
                buildMachineId: 'historical-builder', machines: ['runtime'], ownServer: { stageLogs: [file.provenance] },
            } };
            const first = await readOwnServerDeploymentStageLogs(host, receipt);
            expect(await readOwnServerDeploymentStageLogs({ ...host, serverId: 'other-home' }, receipt))
                .toMatchObject({ kind: 'unavailable' });
            expect(first.kind).toBe('page');
            if (first.kind !== 'page') throw new Error('Expected admitted stage page');
            expect(first.page.text).toBe(`\uFEFF${'a'.repeat(8187)}�`);
            expect(first.page.truncated).toBe(true);
            expect(first.page.nextCursor?.token).toBe('8191');
            const second = await readOwnServerDeploymentStageLogs(host, receipt, { cursor: first.page.nextCursor! });
            expect(second.kind).toBe('page');
            if (second.kind !== 'page') throw new Error('Expected UTF-8 continuation');
            expect(second.page.text).toBe('猫 after');
            expect(second.page.nextCursor?.token).toBe(String(bytes.length));
            await file.close();
            const resumed = await openOwnServerDeploymentStageLog({ ...placement, expected: file.provenance });
            resumed.appendRedacted('stderr', Buffer.from(' PORT=3000 [REDACTED]\n')); await resumed.close();
            const tail = await readOwnServerDeploymentStageLogs(host, receipt, { cursor: second.page.nextCursor! });
            expect(tail).toMatchObject({ kind: 'page', page: { text: ' PORT=3000 [REDACTED]\n', truncated: false } });
            const path = join(deploymentRoot, instance, 'releases', 'deployment', '.happier', 'deploy.log');
            if (process.platform !== 'win32') expect((await stat(path)).mode & 0o777).toBe(0o600);
            await rename(path, `${path}.retained`);
            await writeFile(path, bytes, { mode: 0o600 });
            // Retained placement authorizes this private stage file. Its
            // inode is a cursor-rotation fact, not another persisted authority.
            const rotated = await openOwnServerDeploymentStageLog({ ...placement, expected: file.provenance });
            rotated.appendRedacted('stdout', Buffer.from(' after rotation')); await rotated.close();
            expect(await readOwnServerDeploymentStageLogs(host, receipt, { cursor: second.page.nextCursor! }))
                .toMatchObject({ kind: 'source-changed' });
            expect(await readOwnServerDeploymentStageLogs(host, receipt))
                .toMatchObject({ kind: 'page', page: { text: `\uFEFF${'a'.repeat(8187)}�` } });
            const cancellation = new AbortController(); cancellation.abort();
            await expect(readOwnServerDeploymentStageLogs(host, receipt, { signal: cancellation.signal })).rejects.toThrow();
            expect(await readOwnServerDeploymentStageLogs({ ...host, installationId: 'replacement' }, receipt))
                .toMatchObject({ kind: 'unavailable' });
        } finally { await rm(deploymentRoot, { recursive: true, force: true }); }
    });
    it('refuses a missing receipt-owned log without creating a replacement file', async () => {
        const deploymentRoot = await mkdtemp(join(tmpdir(), 'happier-stage-missing-'));
        const logged = vi.spyOn(logger, 'warnLocalFile').mockImplementation(() => {});
        try {
            const instance = resolveOwnServerDeploymentEnvironmentInstanceIdForHost('home', 'environment');
            const placement = { deploymentRoot, environmentInstanceId: instance, deploymentId: 'deployment',
                machineId: 'runtime', installationId: 'installation', async assertCurrent() {} };
            const file = await openOwnServerDeploymentStageLog(placement);
            file.appendRedacted('stdout', Buffer.from('retained redacted bytes')); await file.close();
            const host = { deploymentRoot, serverId: 'home', machineId: 'runtime', installationId: 'installation' };
            const receipt = { deployment: { environmentId: 'environment', id: 'deployment' }, content: {
                buildMachineId: 'runtime', machines: ['runtime'], ownServer: { stageLogs: [file.provenance] },
            } };
            expect(await readOwnServerDeploymentStageLogs(host, receipt)).toMatchObject({ kind: 'page' });
            const directory = join(deploymentRoot, instance, 'releases', 'deployment', '.happier');
            await rename(join(directory, 'deploy.log'), join(directory, 'retained.log'));
            expect(await readOwnServerDeploymentStageLogs(host, receipt)).toEqual({ kind: 'unavailable', reason: 'unavailable' });
            expect(logged).toHaveBeenCalledWith('[Deployment] Stage log read failed', expect.objectContaining({
                phase: 'deployment.logs.read', errorCode: 'ENOENT',
            }));
            expect(JSON.stringify(logged.mock.calls)).not.toContain(deploymentRoot);
            await expect(openOwnServerDeploymentStageLog({ ...placement, expected: file.provenance })).rejects.toThrow();
            expect(await readdir(directory)).toEqual(['retained.log']);
            expect(await readFile(join(directory, 'retained.log'), 'utf8')).toBe('retained redacted bytes');
        } finally { logged.mockRestore(); await rm(deploymentRoot, { recursive: true, force: true }); }
    });
    it('never chmods or writes into an existing foreign release without a retained placement', async () => {
        const deploymentRoot = await mkdtemp(join(tmpdir(), 'happier-stage-foreign-'));
        try {
            const release = join(deploymentRoot, 'environment', 'releases', 'deployment');
            await mkdir(release, { recursive: true, mode: 0o755 });
            await writeFile(join(release, 'foreign'), 'foreign bytes');
            const mode = (await stat(release)).mode;
            await expect(openOwnServerDeploymentStageLog({ deploymentRoot, environmentInstanceId: 'environment',
                deploymentId: 'deployment', machineId: 'machine', installationId: 'installation' }))
                .rejects.toThrow();
            expect((await stat(release)).mode).toBe(mode);
            expect(await readdir(release)).toEqual(['foreign']);
            expect(await readFile(join(release, 'foreign'), 'utf8')).toBe('foreign bytes');
        } finally { await rm(deploymentRoot, { recursive: true, force: true }); }
    });
});
