import { beforeEach, describe, expect, it, vi } from 'vitest';

const hooks = vi.hoisted(() => ({
    active: 0,
    peak: 0,
    delayMs: 25,
}));

const track = async <T>(fn: () => T): Promise<T> => {
    hooks.active += 1;
    hooks.peak = Math.max(hooks.peak, hooks.active);
    try {
        await new Promise((resolve) => setTimeout(resolve, hooks.delayMs));
        return fn();
    } finally {
        hooks.active -= 1;
    }
};

vi.mock('../checkoutIdentity.js', () => ({
    inspectGitCheckoutIdentity: vi.fn(({ cwd }: { cwd: string }) =>
        track(() => ({
            gitDirPath: `${cwd}/.git`,
            commonDirPath: '/repo/.git',
        })),
    ),
}));

vi.mock('../repositoryFileSystem.js', () => ({
    canonicalizeRepositoryPath: vi.fn((path: string) => track(() => path)),
    readRepositoryFileSystem: () => ({
        lstat: vi.fn(async (path: string) => {
            if (path === '/repo/trash/entry') {
                const err = new Error('ENOENT') as NodeJS.ErrnoException;
                err.code = 'ENOENT';
                throw err;
            }
            return {
                isDirectory: () => true,
                isSymbolicLink: () => false,
                dev: 1,
                ino: 2,
            };
        }),
        readFile: vi.fn(async () => new Uint8Array()),
        rename: vi.fn(async () => {}),
    }),
}));

vi.mock('./worktreeRetentionFacts.js', () => ({
    readGitRetentionKind: vi.fn(async () => null),
}));

import { gitWorktreeRetire } from './worktreeRetention.js';

describe('W79 scm-git worktreeRetention parallelization contract', () => {
    beforeEach(() => {
        hooks.active = 0;
        hooks.peak = 0;
    });

    it('T15 worktreeRetention: overlaps canonicalizeRepositoryPath and both inspectGitCheckoutIdentity calls', async () => {
        const result = await gitWorktreeRetire({
            context: {
                cwd: '/repo',
                projectKey: '/repo',
                detection: { isRepo: true, rootPath: '/repo', mode: '.git' },
            },
            request: {
                worktreePath: '/repo/.dev/wt',
                targetPath: '/repo/trash/entry',
                entryId: 'entry-1',
            },
        });

        expect(result.success).toBe(false);
        expect(hooks.peak).toBe(3);
    });
});
