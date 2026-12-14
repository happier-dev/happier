import { execFile as execFileCallback } from 'node:child_process';
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { promisify } from 'node:util';

import { afterEach, describe, expect, it, vi } from 'vitest';

import { createRegisteredScmBackendAdapter } from '@/scm/pluginBackends/registeredScmBackendAdapter';
import { createScmBackendRegistry } from '@/scm/registry';
import type { ScmBackend } from '@/scm/types';
import { localWorkspaceSource } from '@/workspaces/source/localWorkspaceSource';
import { runWithWorkspaceSource, type WorkspaceSource } from '@/workspaces/source/workspaceSource';
import { createGitScmBackendRuntimeRegistration } from '../../../../../packages/plugins/scm-git/src/backend';
import { startScmWorkspaceWatch } from './startScmWorkspaceWatch';

const execFile = promisify(execFileCallback);

const cleanup: Array<() => Promise<void> | void> = [];

afterEach(async () => {
    for (const dispose of cleanup.splice(0).reverse()) {
        await dispose();
    }
});

async function setupRealGitWatchHarness() {
    const parent = await realpath(await mkdtemp(join(tmpdir(), 'happier-w94g2-real-git-')));
    cleanup.push(() => rm(parent, { recursive: true, force: true }));
    const repoDir = join(parent, 'repo');
    await mkdir(join(repoDir, 'node_modules', 'pkg'), { recursive: true });
    await writeFile(join(repoDir, '.gitignore'), 'node_modules/\n', 'utf8');
    await execFile('git', ['init', '-q', '-b', 'main', repoDir]);

    const registration = createGitScmBackendRuntimeRegistration();
    const registry = createScmBackendRegistry([createRegisteredScmBackendAdapter({
        definition: { id: registration.id },
        qualifiedId: 'scm-git/git',
        executableDefinition: registration.runtime!,
        registration,
    })]);

    const fileCallbacks = new Map<string, () => void>();
    let onBeforeDirectoryChange: ((changedPath?: string) => void | Promise<void>) | undefined;
    let gitSpawns = 0;

    const source: WorkspaceSource = {
        ...localWorkspaceSource,
        kind: 'target',
        id: 'target:w94g2-real-git',
        spawn: (request) => {
            if (basename(request.command) === 'git') gitSpawns += 1;
            return localWorkspaceSource.spawn({
                ...request,
                env: { ...process.env, ...request.env },
            });
        },
        watchTree: (targets, options) => {
            onBeforeDirectoryChange = targets[0]?.onBeforeDirectoryChange;
            queueMicrotask(() => options?.onReady?.());
            return () => undefined;
        },
        watchFile: (path, listener, options) => {
            fileCallbacks.set(path, () => { runWithWorkspaceSource(source, () => { void listener(path); }); });
            queueMicrotask(() => { void options?.onWatcherAttached?.(); });
            return () => { fileCallbacks.delete(path); };
        },
    };

    const ready = vi.fn();
    const changed = vi.fn();
    const unavailable = vi.fn();
    const dispose = startScmWorkspaceWatch({
        source,
        directory: repoDir,
        registry,
        onReady: ready,
        onChange: changed,
        onUnavailable: unavailable,
    });
    cleanup.push(dispose);

    await vi.waitFor(() => expect(ready).toHaveBeenCalledOnce(), { timeout: 10_000 });
    expect(unavailable).not.toHaveBeenCalled();

    return {
        repoDir,
        gitDir: join(repoDir, '.git'),
        fileCallbacks,
        changed,
        unavailable,
        getOnBeforeDirectoryChange: () => onBeforeDirectoryChange,
        getGitSpawns: () => gitSpawns,
        resetGitSpawns: () => { gitSpawns = 0; },
    };
}

describe('startScmWorkspaceWatch W94-G2 statusPaths, ignorePaths, and onBeforeDirectoryChange cost contract', () => {
    it('routes volatile statusPaths directly to onChange with 0 ignoredPaths and 0 watchInputs calls, routes ignorePaths with 0 watchInputs calls, and keeps config/HEAD full refresh exact', async () => {
        let ignoredPathsCalls = 0;
        let watchInputsCalls = 0;
        let currentBranch = 'main';
        let ignoredList: readonly string[] = ['node_modules/', 'dist/', 'excluded/'];

        const backend: ScmBackend = {
            id: 'git',
            selection: { modeSelectionScores: { '.git': 200 } },
            detectRepo: async ({ cwd }: { cwd: string }) => ({ isRepo: true, rootPath: cwd, mode: '.git' }),
            ignoredPaths: async () => {
                ignoredPathsCalls += 1;
                return { success: true, paths: ignoredList };
            },
            workspaceIntegration: {
                isAdministrativeWorkspacePath: ({ relativePath }: { relativePath: string }) => {
                    const normalized = relativePath.replace(/\\/g, '/').replace(/^\.\//, '').toLowerCase();
                    return normalized === '.git' || normalized.startsWith('.git/');
                },
                watchInputs: async ({ context }: { context: { cwd: string } }) => {
                    watchInputsCalls += 1;
                    return {
                        paths: [
                            `${context.cwd}/.git/HEAD`,
                            `${context.cwd}/.git/config`,
                            `${context.cwd}/.git/config.worktree`,
                        ],
                        ignorePaths: [
                            `${context.cwd}/.git/index`,
                            `${context.cwd}/.git/info/exclude`,
                        ],
                        statusPaths: [
                            `${context.cwd}/.git/refs/heads/${currentBranch}`,
                            `${context.cwd}/.git/refs/stash`,
                            `${context.cwd}/.git/packed-refs`,
                        ],
                        workspaceFileNames: ['.gitignore', '.git'],
                    };
                },
            },
        } as unknown as ScmBackend;

        const registry = createScmBackendRegistry([backend]);
        const fileCallbacks = new Map<string, () => void>();
        const stoppedPaths: string[] = [];
        let watchTreeCount = 0;
        let onBeforeDirectoryChange: ((changedPath?: string) => void | Promise<void>) | undefined;
        let onFileChange: ((changedPath?: string) => void | Promise<void>) | undefined;

        const source = {
            kind: 'local',
            id: 'local:w94g2-unit',
            realpath: async (path: string) => path,
            watchTree: (
                targets: ReadonlyArray<{
                    onBeforeDirectoryChange?: (changedPath?: string) => void | Promise<void>;
                    onFileChange?: (changedPath?: string) => void | Promise<void>;
                }>,
                options?: { onReady?: () => void },
            ) => {
                watchTreeCount += 1;
                onBeforeDirectoryChange = targets[0]?.onBeforeDirectoryChange;
                onFileChange = targets[0]?.onFileChange;
                queueMicrotask(() => options?.onReady?.());
                return () => undefined;
            },
            watchFile: (
                path: string,
                listener: (changedPath: string) => void | Promise<void>,
                options?: { onWatcherAttached?: () => void | Promise<void> },
            ) => {
                fileCallbacks.set(path, () => { void listener(path); });
                queueMicrotask(() => { void options?.onWatcherAttached?.(); });
                return () => {
                    fileCallbacks.delete(path);
                    stoppedPaths.push(path);
                };
            },
        } as unknown as WorkspaceSource;

        const ready = vi.fn();
        const changed = vi.fn();
        const unavailable = vi.fn();
        const dispose = startScmWorkspaceWatch({
            source,
            directory: '/repo',
            registry,
            onReady: ready,
            onChange: changed,
            onUnavailable: unavailable,
        });
        cleanup.push(dispose);

        await vi.waitFor(() => expect(ready).toHaveBeenCalledOnce());
        expect(unavailable).not.toHaveBeenCalled();
        expect(ignoredPathsCalls).toBe(1);
        expect(watchInputsCalls).toBe(1);
        expect(watchTreeCount).toBe(1);

        // 1. Volatile statusPaths fire onChange immediately with ZERO ignoredPaths and ZERO watchInputs calls.
        expect(fileCallbacks.has('/repo/.git/refs/heads/main')).toBe(true);
        expect(fileCallbacks.has('/repo/.git/refs/stash')).toBe(true);
        expect(fileCallbacks.has('/repo/.git/packed-refs')).toBe(true);

        fileCallbacks.get('/repo/.git/refs/heads/main')!();
        fileCallbacks.get('/repo/.git/refs/stash')!();
        fileCallbacks.get('/repo/.git/packed-refs')!();
        await new Promise((resolve) => setTimeout(resolve, 15));

        expect(changed).toHaveBeenCalledTimes(3);
        expect(ignoredPathsCalls).toBe(1);
        expect(watchInputsCalls).toBe(1);

        // 2. ignorePaths (.git/index, .git/info/exclude) refresh ignoredPaths + tree if changed, with ZERO watchInputs calls.
        changed.mockClear();
        ignoredList = ['node_modules/', 'dist/']; // simulates `git add -f excluded/tracked.ts`
        fileCallbacks.get('/repo/.git/index')!();
        await vi.waitFor(() => expect(changed).toHaveBeenCalledTimes(1));
        expect(ignoredPathsCalls).toBe(2);
        expect(watchInputsCalls).toBe(1);
        expect(watchTreeCount).toBe(2);

        changed.mockClear();
        fileCallbacks.get('/repo/.git/info/exclude')!();
        await vi.waitFor(() => expect(changed).toHaveBeenCalledTimes(1));
        expect(ignoredPathsCalls).toBe(3);
        expect(watchInputsCalls).toBe(1);

        // 3. onBeforeDirectoryChange skips readIgnored on already-ignored and administrative subtrees.
        await onBeforeDirectoryChange?.('/repo/.git');
        await onBeforeDirectoryChange?.('/repo/.git/objects');
        await onBeforeDirectoryChange?.('/repo/.git/refs/heads');
        await onBeforeDirectoryChange?.('/repo/node_modules');
        await onBeforeDirectoryChange?.('/repo/node_modules/pkg');
        await onBeforeDirectoryChange?.('/repo/dist/chunks');
        expect(ignoredPathsCalls).toBe(3);

        // 4. onBeforeDirectoryChange STILL runs readIgnored on non-ignored directories and undefined paths.
        await onBeforeDirectoryChange?.('/repo/src/new');
        await onBeforeDirectoryChange?.('/repo/future-ignored');
        await onBeforeDirectoryChange?.(undefined);
        expect(ignoredPathsCalls).toBe(6);

        // 5. Config/HEAD paths and .gitignore STILL refresh BOTH ignoredPaths AND watchInputs and reconcile branch statusPaths.
        changed.mockClear();
        currentBranch = 'feature/w94g2';
        fileCallbacks.get('/repo/.git/HEAD')!();
        await vi.waitFor(() => expect(changed).toHaveBeenCalledTimes(1));
        expect(ignoredPathsCalls).toBe(7);
        expect(watchInputsCalls).toBe(2);
        expect(stoppedPaths).toContain('/repo/.git/refs/heads/main');
        expect(fileCallbacks.has('/repo/.git/refs/heads/main')).toBe(false);
        expect(fileCallbacks.has('/repo/.git/refs/heads/feature/w94g2')).toBe(true);

        // New branch ref stays in statusPaths (0 ignoredPaths, 0 watchInputs).
        changed.mockClear();
        fileCallbacks.get('/repo/.git/refs/heads/feature/w94g2')!();
        await new Promise((resolve) => setTimeout(resolve, 15));
        expect(changed).toHaveBeenCalledTimes(1);
        expect(ignoredPathsCalls).toBe(7);
        expect(watchInputsCalls).toBe(2);

        // .git/config and .gitignore still trigger full refresh.
        changed.mockClear();
        fileCallbacks.get('/repo/.git/config')!();
        await vi.waitFor(() => expect(changed).toHaveBeenCalledTimes(1));
        expect(ignoredPathsCalls).toBe(8);
        expect(watchInputsCalls).toBe(3);

        changed.mockClear();
        await onFileChange?.('/repo/.gitignore');
        await vi.waitFor(() => expect(changed).toHaveBeenCalledTimes(1));
        expect(ignoredPathsCalls).toBe(9);
        expect(watchInputsCalls).toBe(4);
        expect(unavailable).not.toHaveBeenCalled();
    });

    it('remains 100% backward-compatible with plugins returning only paths and workspaceFileNames', async () => {
        let ignoredPathsCalls = 0;
        let watchInputsCalls = 0;

        const legacyBackend: ScmBackend = {
            id: 'legacy-scm',
            selection: { modeSelectionScores: { '.git': 200 } },
            detectRepo: async ({ cwd }: { cwd: string }) => ({ isRepo: true, rootPath: cwd, mode: '.git' }),
            ignoredPaths: async () => {
                ignoredPathsCalls += 1;
                return { success: true, paths: ['build/'] };
            },
            workspaceIntegration: {
                watchInputs: async ({ context }: { context: { cwd: string } }) => {
                    watchInputsCalls += 1;
                    return {
                        paths: [`${context.cwd}/.legacy/state`],
                        workspaceFileNames: ['.legacyignore'],
                    };
                },
            },
        } as unknown as ScmBackend;

        const registry = createScmBackendRegistry([legacyBackend]);
        const fileCallbacks = new Map<string, () => void>();

        const source = {
            kind: 'local',
            id: 'local:w94g2-legacy',
            realpath: async (path: string) => path,
            watchTree: (_targets: unknown, options?: { onReady?: () => void }) => {
                queueMicrotask(() => options?.onReady?.());
                return () => undefined;
            },
            watchFile: (
                path: string,
                listener: (changedPath: string) => void | Promise<void>,
                options?: { onWatcherAttached?: () => void | Promise<void> },
            ) => {
                fileCallbacks.set(path, () => { void listener(path); });
                queueMicrotask(() => { void options?.onWatcherAttached?.(); });
                return () => { fileCallbacks.delete(path); };
            },
        } as unknown as WorkspaceSource;

        const ready = vi.fn();
        const changed = vi.fn();
        const unavailable = vi.fn();
        const dispose = startScmWorkspaceWatch({
            source,
            directory: '/legacy-repo',
            registry,
            onReady: ready,
            onChange: changed,
            onUnavailable: unavailable,
        });
        cleanup.push(dispose);

        await vi.waitFor(() => expect(ready).toHaveBeenCalledOnce());
        expect(ignoredPathsCalls).toBe(1);
        expect(watchInputsCalls).toBe(1);

        fileCallbacks.get('/legacy-repo/.legacy/state')!();
        await vi.waitFor(() => expect(changed).toHaveBeenCalledTimes(1));
        expect(ignoredPathsCalls).toBe(2);
        expect(watchInputsCalls).toBe(2);
        expect(unavailable).not.toHaveBeenCalled();
    });

    it('spawns 0 real scm-git subprocesses on volatile statusPaths (refs/heads/main, refs/stash, packed-refs)', { timeout: 20_000 }, async () => {
        const harness = await setupRealGitWatchHarness();
        harness.resetGitSpawns();
        harness.changed.mockClear();

        harness.fileCallbacks.get(join(harness.gitDir, 'refs', 'heads', 'main'))!();
        await vi.waitFor(() => expect(harness.changed).toHaveBeenCalledTimes(1), { timeout: 10_000 });
        expect(harness.getGitSpawns()).toBe(0);

        harness.changed.mockClear();
        harness.fileCallbacks.get(join(harness.gitDir, 'refs', 'stash'))!();
        await vi.waitFor(() => expect(harness.changed).toHaveBeenCalledTimes(1), { timeout: 10_000 });
        expect(harness.getGitSpawns()).toBe(0);

        harness.changed.mockClear();
        harness.fileCallbacks.get(join(harness.gitDir, 'packed-refs'))!();
        await vi.waitFor(() => expect(harness.changed).toHaveBeenCalledTimes(1), { timeout: 10_000 });
        expect(harness.getGitSpawns()).toBe(0);
    });

    it('cuts real scm-git subprocesses on .git/index and .git/info/exclude from 10 to 1 (0 watchInputs spawns)', { timeout: 20_000 }, async () => {
        const harness = await setupRealGitWatchHarness();
        harness.resetGitSpawns();
        harness.changed.mockClear();

        harness.fileCallbacks.get(join(harness.gitDir, 'index'))!();
        await vi.waitFor(() => expect(harness.changed).toHaveBeenCalledTimes(1), { timeout: 10_000 });
        expect(harness.getGitSpawns()).toBe(1);

        harness.resetGitSpawns();
        harness.changed.mockClear();
        harness.fileCallbacks.get(join(harness.gitDir, 'info', 'exclude'))!();
        await vi.waitFor(() => expect(harness.changed).toHaveBeenCalledTimes(1), { timeout: 10_000 });
        expect(harness.getGitSpawns()).toBe(1);
    });

    it('spawns 0 real scm-git subprocesses on onBeforeDirectoryChange for .git/objects and node_modules/pkg, and 1 for non-ignored directories', { timeout: 20_000 }, async () => {
        const harness = await setupRealGitWatchHarness();
        harness.resetGitSpawns();

        await harness.getOnBeforeDirectoryChange()?.(join(harness.gitDir, 'objects'));
        await harness.getOnBeforeDirectoryChange()?.(join(harness.repoDir, 'node_modules', 'pkg'));
        expect(harness.getGitSpawns()).toBe(0);

        await harness.getOnBeforeDirectoryChange()?.(join(harness.repoDir, 'src'));
        expect(harness.getGitSpawns()).toBe(1);
    });
});
