import { beforeEach, describe, expect, it, vi } from 'vitest';

import { answerExternalActionAccountForHome } from '@/dev/testkit/harness/externalActionAccountHttpBoundary';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';

const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
/** What the Machine answers for one folder; the Home's HTTP Action boundary carries it. */
const listDirectoryOnMachine = vi.fn();
let serverId = '';
const resolveWorkspaceTargetForSessionMock = vi.fn();

vi.mock('@/sync/domains/session/resolveWorkspaceTargetForSession', () => ({
    resolveWorkspaceTargetForSession: (...args: unknown[]) => resolveWorkspaceTargetForSessionMock(...args),
}));

async function loadRepositoryDirectoryModule() {
    return await import('./repositoryDirectory');
}

beforeEach(async () => {
    await homes.reset();
    listDirectoryOnMachine.mockReset();
    resolveWorkspaceTargetForSessionMock.mockReset();
    serverId = await homes.addHome({ name: 'Files', serverUrl: 'https://repository-directory.test', serverIdentityId: 'srv_repository_directory', accountId: 'account', currentAccount: true });
    await answerExternalActionAccountForHome(homes, serverId, {
        actionId: 'daemon.filesystem.listDirectory', machineId: 'm1', tokenEpoch: 0, execute: listDirectoryOnMachine,
    });
});

/** The checkout both Sessions work in. */
async function repoTarget() {
    const { buildWorkspaceCacheKey } = await import('@/sync/domains/workspaces/workspaceScope');
    const scope = { serverId, machineId: 'm1', rootPath: '/repo' };
    return { ...scope, workspaceCacheKey: buildWorkspaceCacheKey(scope) };
}

describe('sortRepositoryDirectoryEntries', () => {
    it('sorts directories first by name, then files by name (case-insensitive)', async () => {
        const { sortRepositoryDirectoryEntries } = await loadRepositoryDirectoryModule();
        const sorted = sortRepositoryDirectoryEntries([
            { name: 'b.txt', type: 'file' as const },
            { name: 'A', type: 'directory' as const },
            { name: 'a.txt', type: 'file' as const },
            { name: 'b', type: 'directory' as const },
            { name: 'Z', type: 'directory' as const },
        ]);

        expect(sorted.map((e) => `${e.type}:${e.name}`)).toEqual([
            'directory:A',
            'directory:b',
            'directory:Z',
            'file:a.txt',
            'file:b.txt',
        ]);
    });
});

describe('listRepositoryDirectoryEntries', () => {
    it('preserves raw directory entry names for identity (no Unicode normalization)', async () => {
        const { listRepositoryDirectoryEntries } = await loadRepositoryDirectoryModule();
        resolveWorkspaceTargetForSessionMock.mockReturnValue(await repoTarget());
        listDirectoryOnMachine.mockResolvedValue({
            success: true,
            truncated: false,
            entries: [
                { name: '\u212B.txt', type: 'file', size: 12, modified: 1700000000000 },
                { name: 'a.txt', type: 'file' },
            ],
        });

        const result = await listRepositoryDirectoryEntries({ sessionId: 's', directoryPath: '' });
        expect(result.ok).toBe(true);
        if (!result.ok) return;

        // NFKC would change 'Å' to 'Å'. We must preserve the raw name.
        expect(result.entries.some((e) => e.name === 'Å.txt')).toBe(true);
        const angular = result.entries.find((e) => e.name === 'Å.txt') ?? null;
        expect(angular?.sizeBytes).toBe(12);
        expect(angular?.modifiedMs).toBe(1700000000000);
    });

    it('does not fall back to a machine-only cache key when no preferred server is available', async () => {
        const { listRepositoryDirectoryEntries } = await loadRepositoryDirectoryModule();
        resolveWorkspaceTargetForSessionMock.mockReturnValue(null);

        const result = await listRepositoryDirectoryEntries({ sessionId: 's', directoryPath: '' });
        expect(result).toEqual({ ok: false, error: 'unknown_error' });
        expect(listDirectoryOnMachine).not.toHaveBeenCalled();
    });
});

describe('warmRepositoryDirectoryCache', () => {
    it('dedupes in-flight warms and reuses cached entries across sessions in the same workspace', async () => {
        const { clearCachedRepositoryDirectoryEntries, warmRepositoryDirectoryCache } =
            await loadRepositoryDirectoryModule();
        resolveWorkspaceTargetForSessionMock.mockReturnValue(await repoTarget());
        clearCachedRepositoryDirectoryEntries({ sessionId: 's' });

        let resolve!: (value: any) => void;
        const pending = new Promise((r) => {
            resolve = r as any;
        });

        listDirectoryOnMachine.mockReturnValueOnce(pending);

        const first = warmRepositoryDirectoryCache({ sessionId: 's', directoryPath: '' });
        const second = warmRepositoryDirectoryCache({ sessionId: 's', directoryPath: '' });

        await vi.waitFor(() => expect(listDirectoryOnMachine).toHaveBeenCalled());

        resolve({
            success: true,
            truncated: false,
            entries: [
                { name: 'src', type: 'directory' },
                { name: 'a.txt', type: 'file' },
            ],
        });

        const res1 = await first;
        const res2 = await second;
        expect(res1.ok).toBe(true);
        expect(res2.ok).toBe(true);
        expect(listDirectoryOnMachine).toHaveBeenCalledTimes(1);

        // Subsequent warms should be satisfied from cache without another filesystem list call.
        listDirectoryOnMachine.mockClear();
        const cached = await warmRepositoryDirectoryCache({ sessionId: 's', directoryPath: '' });
        expect(cached.ok).toBe(true);
        expect(listDirectoryOnMachine).not.toHaveBeenCalled();

        // A second session attached to the same machine+path should reuse the same cache.
        const cachedSecondSession = await warmRepositoryDirectoryCache({ sessionId: 's2', directoryPath: '' });
        expect(cachedSecondSession.ok).toBe(true);
        expect(listDirectoryOnMachine).not.toHaveBeenCalled();
    });
});

describe('clearCachedRepositoryDirectoryEntries', () => {
    it('clears all cached directories for a workspace (via a session) without affecting other workspaces', async () => {
        const {
            clearCachedRepositoryDirectoryEntries,
            getCachedRepositoryDirectoryEntries,
            setCachedRepositoryDirectoryEntries,
        } = await loadRepositoryDirectoryModule();
        resolveWorkspaceTargetForSessionMock.mockImplementation((sessionId: string) => {
            if (sessionId === 'session-1' || sessionId === 'session-2') {
                return {
                    workspaceCacheKey: 'server:m1:/repo',
                    machineId: 'm1',
                    rootPath: '/repo',
                    serverId: 'server',
                };
            }
            return {
                workspaceCacheKey: 'server:m2:/other',
                machineId: 'm2',
                rootPath: '/other',
                serverId: 'server',
            };
        });

        setCachedRepositoryDirectoryEntries({
            sessionId: 'session-1',
            directoryPath: '',
            entries: [{ name: 'src', type: 'directory' }],
        });
        setCachedRepositoryDirectoryEntries({
            sessionId: 'session-1',
            directoryPath: 'src',
            entries: [{ name: 'index.ts', type: 'file' }],
        });
        setCachedRepositoryDirectoryEntries({
            sessionId: 'session-2',
            directoryPath: '',
            entries: [{ name: 'README.md', type: 'file' }],
        });

        clearCachedRepositoryDirectoryEntries({ sessionId: 'session-1' });

        expect(getCachedRepositoryDirectoryEntries({ sessionId: 'session-1', directoryPath: '' })).toBeNull();
        expect(getCachedRepositoryDirectoryEntries({ sessionId: 'session-1', directoryPath: 'src' })).toBeNull();
        // session-2 is the same workspace; it should also be cleared.
        expect(getCachedRepositoryDirectoryEntries({ sessionId: 'session-2', directoryPath: '' })).toBeNull();
    });
});
