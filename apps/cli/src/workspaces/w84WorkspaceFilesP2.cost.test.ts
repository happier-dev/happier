import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { listDirectoryEntries } from '@/rpc/handlers/fileSystem/directoryListing/listDirectoryEntries';
import { copyWorkspaceTree } from './source/copyWorkspaceTree';
import { localWorkspaceSource } from './source/localWorkspaceSource';
import { runWithWorkspaceSource, type WorkspaceSource } from './source/workspaceSource';

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
    await Promise.all(cleanups.splice(0).map((fn) => fn().catch(() => undefined)));
});

describe('W84-REVIEWS-SCM-DIFF-INDEX-P2 CLI directory listing & workspace tree copy cost contracts', () => {
    it('C12 listDirectoryEntries: overlaps stat batch and classifyDirectoryIgnores concurrently when includeGitIgnore is true', async () => {
        const dir = await mkdtemp(join(tmpdir(), 'w84-listdir-'));
        cleanups.push(() => rm(dir, { recursive: true, force: true }));
        for (let i = 0; i < 6; i += 1) {
            await writeFile(join(dir, `f-${i}.txt`), `data-${i}`);
        }

        let activePhase = 0;
        let overlapped = false;
        let inStat = false;
        let inIgnore = false;

        const delayedSource: WorkspaceSource = {
            ...localWorkspaceSource,
            id: 'w84-delayed-listdir',
            async stat(p: string) {
                inStat = true;
                activePhase += 1;
                if (inIgnore) overlapped = true;
                await new Promise((r) => setTimeout(r, 25));
                const s = await localWorkspaceSource.stat(p);
                activePhase -= 1;
                inStat = activePhase > 0;
                return s;
            },
        };

        const fakeRegistry = {
            selectBackend: vi.fn(async () => ({
                backend: {
                    workspaceIntegration: {
                        classifyDirectoryIgnores: vi.fn(async () => {
                            inIgnore = true;
                            if (inStat) overlapped = true;
                            await new Promise((r) => setTimeout(r, 25));
                            inIgnore = false;
                            return new Set(['f-1.txt']);
                        }),
                    },
                },
            })),
        } as any;

        const result = await runWithWorkspaceSource(delayedSource, () => listDirectoryEntries({
            directoryPath: dir,
            includeFiles: true,
            maxEntries: null,
            statConcurrency: 4,
            includeGitIgnore: true,
            scmRegistry: fakeRegistry,
        }));

        expect(result.gitIgnoreAvailable).toBe(true);
        expect(result.entries.find((e) => e.name === 'f-1.txt')?.gitIgnored).toBe(true);
        expect(result.entries.find((e) => e.name === 'f-0.txt')?.gitIgnored).toBe(false);
        expect(overlapped).toBe(true);
    });

    it('C13 copyWorkspaceTree: copies sibling files concurrently with zero redundant per-file mkdir or lstat calls', async () => {
        const src = await mkdtemp(join(tmpdir(), 'w84-copy-src-'));
        const dst = await mkdtemp(join(tmpdir(), 'w84-copy-dst-'));
        cleanups.push(
            () => rm(src, { recursive: true, force: true }),
            () => rm(dst, { recursive: true, force: true }),
        );
        const projectDir = join(src, 'proj');
        await mkdir(projectDir);
        const fileCount = 24;
        for (let i = 0; i < fileCount; i += 1) {
            await writeFile(join(projectDir, `item-${i}.txt`), `payload-${i}`);
        }

        let activeReads = 0;
        let peakReads = 0;
        let lstatCalls = 0;
        let mkdirCalls = 0;

        const fromSource: WorkspaceSource = {
            ...localWorkspaceSource,
            id: 'w84-copy-from',
            async lstat(p: string) {
                lstatCalls += 1;
                return localWorkspaceSource.lstat(p);
            },
            async readFile(p: string) {
                activeReads += 1;
                peakReads = Math.max(peakReads, activeReads);
                await new Promise((r) => setTimeout(r, 15));
                try {
                    return await localWorkspaceSource.readFile(p);
                } finally {
                    activeReads -= 1;
                }
            },
        };
        const toSource: WorkspaceSource = {
            ...localWorkspaceSource,
            id: 'w84-copy-to',
            async mkdir(p: string, opts?: { recursive?: boolean }) {
                mkdirCalls += 1;
                return localWorkspaceSource.mkdir(p, opts);
            },
        };

        await copyWorkspaceTree({
            from: { source: fromSource, path: projectDir },
            to: { source: toSource, path: join(dst, 'proj') },
        });

        // Concurrent sibling reads (peak >= 4), 1 root lstat (not 25!), 1 dir mkdir (not 25!).
        expect(peakReads).toBeGreaterThanOrEqual(4);
        expect(lstatCalls).toBe(1);
        expect(mkdirCalls).toBe(1);
    });
});
