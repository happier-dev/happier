import { describe, expect, it, vi } from 'vitest';

import { createDeferred } from '@/testkit/async/deferred';
import { createScmBackendRegistry } from '@/scm/registry';
import type { ScmBackend, ScmBackendContext } from '@/scm/types';
import type { WorkspaceSource } from '@/workspaces/source/workspaceSource';
import { startScmWorkspaceWatch } from './startScmWorkspaceWatch';

describe('startScmWorkspaceWatch steady-state coalescing and backend reuse', () => {
    it('coalesces metadata refresh bursts and reuses the selected backend without re-running repo detection', async () => {
        let detectRepoCalls = 0;
        let ignoredPathsCalls = 0;
        let watchInputsCalls = 0;

        const firstBurstIgnored = createDeferred<{ success: true; paths: readonly string[] }>();
        let gateNextIgnoredRead = false;

        const backend: ScmBackend = {
            id: 'git',
            selection: { modeSelectionScores: { '.git': 200 } },
            detectRepo: async ({ cwd }: Parameters<ScmBackend['detectRepo']>[0]) => {
                detectRepoCalls += 1;
                return { isRepo: true, rootPath: cwd, mode: '.git' };
            },
            ignoredPaths: async () => {
                ignoredPathsCalls += 1;
                if (gateNextIgnoredRead) {
                    gateNextIgnoredRead = false;
                    return await firstBurstIgnored.promise;
                }
                return { success: true, paths: ['dist/'] };
            },
            workspaceIntegration: {
                watchInputs: async ({ context }: Readonly<{ context: ScmBackendContext }>) => {
                    watchInputsCalls += 1;
                    return {
                        paths: [`${context.cwd}/.git/index`, `${context.cwd}/.git/HEAD`],
                        workspaceFileNames: ['.gitignore'],
                    };
                },
            },
        } as unknown as ScmBackend;

        const registry = createScmBackendRegistry([backend]);
        const fileCallbacks = new Map<string, () => void>();
        let onBeforeDirectoryChange: ((changedPath?: string) => void | Promise<void>) | undefined;

        const source = {
            kind: 'local',
            id: 'local:test',
            realpath: async (path: string) => path,
            watchTree: (...[targets, options]: Parameters<WorkspaceSource['watchTree']>) => {
                onBeforeDirectoryChange = targets[0]?.onBeforeDirectoryChange;
                queueMicrotask(() => options?.onReady?.());
                return () => undefined;
            },
            watchFile: (...[path, onFileChange, options]: Parameters<WorkspaceSource['watchFile']>) => {
                fileCallbacks.set(path, () => { void onFileChange(path); });
                queueMicrotask(() => { void options?.onWatcherAttached?.(); });
                return () => { fileCallbacks.delete(path); };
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

        try {
            await vi.waitFor(() => expect(ready).toHaveBeenCalledOnce());
            expect(unavailable).not.toHaveBeenCalled();
            expect(detectRepoCalls).toBe(1);
            expect(ignoredPathsCalls).toBe(1);
            expect(watchInputsCalls).toBe(1);

            // Simulate a burst of 12 metadata events (.git/index, .git/HEAD) while the first refresh is in flight.
            const triggerIndex = fileCallbacks.get('/repo/.git/index')!;
            const triggerHead = fileCallbacks.get('/repo/.git/HEAD')!;
            gateNextIgnoredRead = true;
            for (let i = 0; i < 6; i += 1) {
                triggerIndex();
                triggerHead();
            }

            // Let the gated in-flight refresh finish; only 1 trailing coalesced refresh should follow.
            await vi.waitFor(() => expect(ignoredPathsCalls).toBe(2));
            firstBurstIgnored.resolve({ success: true, paths: ['dist/'] });
            await vi.waitFor(() => expect(changed).toHaveBeenCalledTimes(2));
            await new Promise((resolve) => setTimeout(resolve, 25));

            // Simulate 5 directory creations invoking onBeforeDirectoryChange.
            for (let i = 0; i < 5; i += 1) {
                await onBeforeDirectoryChange?.(`/repo/dir-${i}`);
            }

            expect(unavailable).not.toHaveBeenCalled();
            // Backend was selected once at watch startup; refreshes and directory changes must never re-run detectRepo.
            expect(detectRepoCalls).toBe(1);
            // 12-event metadata burst must coalesce to at most 2 refreshes (1 in-flight + 1 trailing), not 12.
            expect(watchInputsCalls).toBeLessThanOrEqual(3); // 1 initial + 2 burst refreshes
            expect(ignoredPathsCalls).toBeLessThanOrEqual(8); // 1 initial + 2 burst refreshes + 5 dir changes
        } finally {
            dispose();
        }
    });
});
