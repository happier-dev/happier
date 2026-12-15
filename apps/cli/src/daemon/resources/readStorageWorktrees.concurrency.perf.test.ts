import { mkdtemp, mkdir, realpath, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { describe, expect, it, vi } from 'vitest';
import type { ScmBackendRegistry } from '@/scm/registry';
import { readStorageWorktrees } from './readStorageWorktrees';

vi.mock('@/scm/readWorktreeChangeFingerprint', () => ({
    readWorktreeChangeStatus: vi.fn(async () => ''),
    readWorktreeChangeFingerprint: vi.fn(async (path: string) => ({
        kind: 'available' as const,
        fingerprint: `fp:${path}`,
    })),
}));

const delay = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

describe('readStorageWorktrees concurrency cost contract', () => {
    it('overlaps candidate backend selection and repository worktree enrichment with bounded concurrency and deduplicates shared roots', async () => {
        const root = await realpath(await mkdtemp(join(tmpdir(), 'w26k-worktrees-perf-')));
        const repoCount = 10;
        const repoDirs = Array.from({ length: repoCount }, (_, index) => join(root, `repo-${index}`));
        const duplicateSubdir = join(repoDirs[0]!, 'nested-worktree');

        try {
            await Promise.all([
                ...repoDirs.map(async (dir) => {
                    await mkdir(join(dir, '.git'), { recursive: true });
                }),
                mkdir(duplicateSubdir, { recursive: true }),
            ]);

            let selectInFlight = 0;
            let selectMaxConcurrent = 0;
            let enrichInFlight = 0;
            let enrichMaxConcurrent = 0;
            const enrichCountsByRoot = new Map<string, number>();

            const resolveRoot = (cwd: string) =>
                cwd === duplicateSubdir ? repoDirs[0]! : cwd;

            const fakeBackend = {
                id: 'git',
                statusSnapshot: async ({ request }: { request: { cwd: string } }) => {
                    const repoRoot = resolveRoot(request.cwd);
                    await delay(10);
                    return {
                        success: true,
                        snapshot: {
                            repo: {
                                isRepo: true,
                                rootPath: repoRoot,
                                worktrees: [{ path: repoRoot, isMain: true }],
                            },
                            capabilities: { worktreeRetention: true },
                            pullRequestStatus: undefined,
                        },
                    };
                },
                worktreesEnrichment: async ({ request }: { request: { cwd: string; worktreePaths: string[] } }) => {
                    enrichInFlight += 1;
                    enrichMaxConcurrent = Math.max(enrichMaxConcurrent, enrichInFlight);
                    enrichCountsByRoot.set(request.cwd, (enrichCountsByRoot.get(request.cwd) ?? 0) + 1);
                    await delay(25);
                    enrichInFlight -= 1;
                    return {
                        success: true,
                        worktrees: request.worktreePaths.map((path) => ({ path })),
                    };
                },
            };

            const fakeRegistry = {
                selectBackend: async ({ cwd }: { cwd: string }) => {
                    selectInFlight += 1;
                    selectMaxConcurrent = Math.max(selectMaxConcurrent, selectInFlight);
                    await delay(20);
                    selectInFlight -= 1;
                    return {
                        backend: fakeBackend,
                        detection: { isRepo: true, rootPath: resolveRoot(cwd), mode: '.git' },
                    };
                },
            } as unknown as ScmBackendRegistry;

            const result = await readStorageWorktrees({
                cwds: [...repoDirs, duplicateSubdir],
                candidatePaths: repoDirs,
                registry: fakeRegistry,
            });

            // Proves concurrent execution (not 1-by-1 serial) while remaining bounded.
            expect(selectMaxConcurrent).toBeGreaterThan(1);
            expect(selectMaxConcurrent).toBeLessThanOrEqual(6);
            expect(enrichMaxConcurrent).toBeGreaterThan(1);
            expect(enrichMaxConcurrent).toBeLessThanOrEqual(6);

            // Duplicate CWD pointing to repo-0 must not trigger a second enrichment pass.
            expect(enrichCountsByRoot.get(repoDirs[0]!)).toBe(1);
            expect(enrichCountsByRoot.size).toBe(repoCount);

            // Every repository root is present in the output.
            expect(result.map((item) => item.path).sort()).toEqual([...repoDirs].sort());
        } finally {
            await rm(root, { recursive: true, force: true });
        }
    });
});
