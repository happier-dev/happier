import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';

import { resolveConnectedServiceMaterializedRootDir } from '../materialize/resolveConnectedServiceMaterializedRootDir';
import { createAdoptedExecutionRunRootCleanup } from './createAdoptedExecutionRunRootCleanup';
import { configuration, reloadConfiguration } from '@/configuration';
import { retainExecutionRunState } from '@/daemon/executionRunRegistry';
import { createEnvKeyScope } from '@/testkit/env/envScope';
import type { ExecutionRunState } from '@/agent/runtime/bridges/executionRun/executionRunTypes';

describe('createAdoptedExecutionRunRootCleanup', () => {
    it('preserves a recovered native home until its Run becomes unavailable', async () => {
        const sandbox = await mkdtemp(join(tmpdir(), 'happier-adopted-home-retention-'));
        const envScope = createEnvKeyScope(['HAPPIER_HOME_DIR']);
        try {
            envScope.patch({ HAPPIER_HOME_DIR: join(sandbox, 'cli') });
            reloadConfiguration();
            const state: ExecutionRunState = {
                runId: 'run-retained', callId: 'call', sidechainId: 'side', sessionId: null, depth: 0,
                intent: 'review', backendTarget: { kind: 'builtInAgent', agentId: 'codex' }, backendId: 'codex',
                instructions: '', permissionMode: 'read_only', retentionPolicy: 'resumable',
                runClass: 'bounded', ioMode: 'request_response', status: 'succeeded', startedAtMs: 1, finishedAtMs: 2,
                resumeHandle: { kind: 'provider_session.v1', backendTarget: { kind: 'backend', backendId: 'codex' }, providerSessionId: 'thread' },
            };
            await retainExecutionRunState(state);
            const base = join(sandbox, 'managed');
            const home = resolveConnectedServiceMaterializedRootDir({ baseDir: base, agentId: 'codex', materializationKey: state.runId });
            await mkdir(home, { recursive: true });
            const removeRoot = vi.fn(async () => undefined);
            const cleanup = createAdoptedExecutionRunRootCleanup({ materializationBaseDir: base,
                materializedRoot: home, agentId: 'codex', materializationKey: state.runId, removeRoot });
            await cleanup?.();
            expect(removeRoot).not.toHaveBeenCalled();
            await retainExecutionRunState({ ...state, resumeHandle: null });
            await mkdir(join(home, 'sessions'));
            await writeFile(join(home, 'sessions', 'rollout.jsonl'), '{}');
            await cleanup?.();
            expect(removeRoot).not.toHaveBeenCalled();
            await rm(join(home, 'sessions'), { recursive: true });
            await cleanup?.();
            expect(removeRoot).toHaveBeenCalledWith(home);
        } finally {
            envScope.restore(); reloadConfiguration(); await rm(sandbox, { recursive: true, force: true });
        }
    });

    it('releases an adopted home with proven Run retention despite unavailable unrelated custody', async () => {
        const sandbox = await mkdtemp(join(tmpdir(), 'happier-adopted-home-unrelated-'));
        const envScope = createEnvKeyScope(['HAPPIER_HOME_DIR']);
        try {
            envScope.patch({ HAPPIER_HOME_DIR: join(sandbox, 'cli') });
            reloadConfiguration();
            const state: ExecutionRunState = {
                runId: 'current-run', callId: 'call', sidechainId: 'side', sessionId: null, depth: 0,
                intent: 'review', backendTarget: { kind: 'builtInAgent', agentId: 'codex' }, backendId: 'codex',
                instructions: '', permissionMode: 'read_only', retentionPolicy: 'resumable',
                runClass: 'bounded', ioMode: 'request_response', status: 'running', startedAtMs: 1,
            };
            await retainExecutionRunState(state);
            const digest = createHash('sha256').update(JSON.stringify(['unrelated'])).digest('hex');
            await writeFile(join(configuration.happyHomeDir, 'tmp', 'daemon-execution-runs', `state-${digest}.sealed`), 'unreadable');
            const base = join(sandbox, 'managed');
            const home = resolveConnectedServiceMaterializedRootDir({ baseDir: base, agentId: 'codex', materializationKey: state.runId });
            await mkdir(home, { recursive: true });
            const removeRoot = vi.fn(async () => undefined);
            const cleanup = createAdoptedExecutionRunRootCleanup({ materializationBaseDir: base,
                materializedRoot: home, agentId: 'codex', materializationKey: state.runId, removeRoot });
            await expect(cleanup!()).resolves.toBeUndefined();
            expect(removeRoot).not.toHaveBeenCalled();
            await retainExecutionRunState({ ...state, status: 'failed', finishedAtMs: 2 });
            await expect(cleanup!()).rejects.toMatchObject({ code: 'execution_run_home_retention_unavailable' });
            expect(removeRoot).not.toHaveBeenCalled();
        } finally {
            envScope.restore(); reloadConfiguration(); await rm(sandbox, { recursive: true, force: true });
        }
    });

    it('removes the emptied Run folder with its home, but not one another Agent still uses', async () => {
        const base = await mkdtemp(join(tmpdir(), 'happier-adopted-home-folder-'));
        try {
            const homeOf = (agentId: string) => resolveConnectedServiceMaterializedRootDir({ baseDir: base, agentId, materializationKey: 'run_shared' });
            const cleanup = (agentId: string) => createAdoptedExecutionRunRootCleanup({ materializationBaseDir: base,
                materializedRoot: homeOf(agentId), agentId, materializationKey: 'run_shared',
                removeRoot: async root => { await rm(root, { recursive: true }); } })!();
            const qualified = 'example.agent/local';
            await mkdir(homeOf('codex'), { recursive: true });
            await mkdir(homeOf(qualified), { recursive: true });
            await cleanup(qualified);
            expect(await readdir(dirname(homeOf('codex')))).toEqual(['codex']);
            await cleanup('codex');
            expect(await readdir(base)).toEqual([]);
        } finally { await rm(base, { recursive: true, force: true }); }
    });

    it('accepts only the exact canonical run-key and agent root', () => {
        const expected = resolveConnectedServiceMaterializedRootDir({
            baseDir: '/managed/materialized',
            agentId: 'codex',
            materializationKey: 'run_abc',
        });
        const removeRoot = vi.fn(async () => undefined);
        expect(createAdoptedExecutionRunRootCleanup({
            materializationBaseDir: '/managed/materialized',
            materializedRoot: expected,
            agentId: 'codex',
            materializationKey: 'run_abc',
            removeRoot,
        })).not.toBeNull();
        expect(createAdoptedExecutionRunRootCleanup({
            materializationBaseDir: '/managed/materialized',
            materializedRoot: '/managed/materialized/another-run/codex',
            agentId: 'codex',
            materializationKey: 'run_abc',
            removeRoot,
        })).toBeNull();
        expect(createAdoptedExecutionRunRootCleanup({
            materializationBaseDir: '/managed/materialized',
            materializedRoot: '/managed/materialized-sibling/run/codex',
            agentId: 'codex',
            materializationKey: 'run_abc',
            removeRoot,
        })).toBeNull();
    });

    it('does not follow a symlinked canonical parent outside the base', async () => {
        const sandbox = await mkdtemp(join(tmpdir(), 'happier-dev-run-root-'));
        try {
            const base = join(sandbox, 'managed');
            const outside = join(sandbox, 'outside');
            const expected = resolveConnectedServiceMaterializedRootDir({
                baseDir: base,
                agentId: 'codex',
                materializationKey: 'run_abc',
            });
            await mkdir(base, { recursive: true });
            await mkdir(join(outside, 'codex'), { recursive: true });
            await symlink(outside, dirname(expected), 'dir');
            const removeRoot = vi.fn(async () => undefined);
            const cleanup = createAdoptedExecutionRunRootCleanup({
                materializationBaseDir: base,
                materializedRoot: expected,
                agentId: 'codex',
                materializationKey: 'run_abc',
                removeRoot,
            });

            await cleanup?.();

            expect(removeRoot).not.toHaveBeenCalled();
        } finally {
            await rm(sandbox, { recursive: true, force: true });
        }
    });
});
