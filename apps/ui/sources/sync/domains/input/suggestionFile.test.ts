import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';

const machineRipgrepMock = vi.fn();
const resolveWorkspaceTargetForSessionMock = vi.fn();

vi.mock('@/sync/ops/machineWorkspaceFileList', () => ({
    machineWorkspaceFileList: async (...args: unknown[]) => {
        const response = await machineRipgrepMock(...args) as Readonly<{
            ok?: boolean;
            success?: boolean;
            paths?: string[];
            stdout?: string;
        }>;
        if (typeof response?.ok === 'boolean') return response;
        if (response?.success === true) {
            const requestedLimit = (args[1] as Readonly<{ limit?: number }> | undefined)?.limit;
            const allPaths = String(response.stdout ?? '').split('\n').filter(Boolean);
            return {
                ok: true,
                paths: typeof requestedLimit === 'number' ? allPaths.slice(0, requestedLimit) : allPaths,
                truncated: typeof requestedLimit === 'number' && allPaths.length > requestedLimit,
            };
        }
        return { ok: false, errorCode: 'ripgrep_unavailable' };
    },
}));

vi.mock('@/sync/domains/session/resolveWorkspaceTargetForSession', () => ({
    resolveWorkspaceTargetForSession: (...args: unknown[]) => resolveWorkspaceTargetForSessionMock(...args),
}));

const credentialHarness = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(credentialHarness);
const SCOPE_A = { serverId: 'server', machineId: 'm1', rootPath: '/repo' };

describe('searchFiles', () => {
    beforeEach(async () => {
        await credentialHarness.reset();
        SCOPE_A.serverId = await credentialHarness.addHome({ name: 'Suggestions', serverUrl: 'https://suggestions.test', accountId: 'account' });
        machineRipgrepMock.mockReset();
        resolveWorkspaceTargetForSessionMock.mockReset();
        const { fileSearchCache } = await import('./suggestionFile');
        fileSearchCache.clearCache();
    });

    it('uses ripgrep results directly when available', async () => {
        machineRipgrepMock.mockResolvedValue({
            success: true,
            stdout: 'README.md\nsrc/index.ts\n',
            stderr: '',
            exitCode: 0,
        });

        const { searchFiles } = await import('./suggestionFile');
        const results = await searchFiles(SCOPE_A, '', { limit: 10 });

        expect(results.items.map((entry) => entry.fullPath)).toContain('README.md');
        expect(results.items.map((entry) => entry.fullPath)).toContain('src/index.ts');
        expect(results.items.map((entry) => entry.fullPath)).toContain('src/');
    });

    it('finds a direct name match even while the workspace inventory is incomplete', async () => {
        machineRipgrepMock.mockImplementation(async (_machineId, input) => ({
            ok: true,
            paths: input.maxDepth === 1 ? ['home-marker.txt'] : [],
            truncated: input.maxDepth !== 1,
        }));

        const { searchFiles } = await import('./suggestionFile');
        await expect(searchFiles(SCOPE_A, '', { limit: 10 })).resolves.toMatchObject({ corpusTruncated: true });
        await expect(searchFiles(SCOPE_A, 'home-marker', { limit: 10 })).resolves.toMatchObject({
            items: [expect.objectContaining({ fullPath: 'home-marker.txt' })],
            corpusTruncated: true,
        });
    });

    it('offers a direct name match without waiting for a lookup that cannot finish, and says when nothing was found in time', async () => {
        machineRipgrepMock.mockImplementation(async (_machineId, input) => input.maxDepth === 1
            ? { ok: true, paths: input.query === 'home-marker' ? ['home-marker.txt'] : [], truncated: false }
            : input.query ? { ok: false, error: 'timeout', errorCode: 'timeout' }
                : { ok: true, paths: ['src/index.ts'], truncated: true });

        const { searchFiles } = await import('./suggestionFile');
        await expect(searchFiles(SCOPE_A, 'home-marker', { limit: 10 })).resolves.toMatchObject({
            items: [expect.objectContaining({ fullPath: 'home-marker.txt' })], corpusTruncated: true,
        });
        const coldRequests = machineRipgrepMock.mock.calls.map(([, input]) => input.maxDepth);
        expect(coldRequests).toEqual([undefined, 1]);
        await expect(searchFiles(SCOPE_A, 'home-marker', { limit: 10 })).resolves.toMatchObject({
            items: [expect.objectContaining({ fullPath: 'home-marker.txt' })], corpusTruncated: true,
        });
        expect(machineRipgrepMock.mock.calls.slice(coldRequests.length).map(([, input]) => input.maxDepth)).toEqual([1]);
        await expect(searchFiles(SCOPE_A, 'not-there', { limit: 10 })).resolves.toMatchObject({ items: [], corpusTruncated: true });
    });

    it('matches hyphenated filenames and extensions', async () => {
        machineRipgrepMock.mockResolvedValue({
            success: true,
            stdout: [
                '.github/workflows/publish-github-release.yml',
                '.github/workflows/tests.yml',
                'src/index.ts',
            ].join('\n') + '\n',
            stderr: '',
            exitCode: 0,
        });

        const { searchFiles } = await import('./suggestionFile');

        const results = await searchFiles(SCOPE_A, 'publish-github-release', { limit: 50 });
        expect(results.items.some((entry) => entry.fullPath === '.github/workflows/publish-github-release.yml')).toBe(true);

        const resultsWithExt = await searchFiles(SCOPE_A, 'publish-github-release.yml', { limit: 50 });
        expect(resultsWithExt.items.some((entry) => entry.fullPath === '.github/workflows/publish-github-release.yml')).toBe(true);
    });

    it('falls back to ripgrep glob search when a partial file index misses a match', async () => {
        machineRipgrepMock.mockImplementation(async (_machineId, input) => ({
            ok: true,
            paths: input.maxDepth === 1 ? [] : input.query
                ? ['.github/workflows/publish-github-release.yml']
                : ['.github/workflows/tests.yml', 'src/index.ts'],
            truncated: input.query === undefined,
        }));

        const { searchFiles } = await import('./suggestionFile');

        const results = await searchFiles(SCOPE_A, 'publish-github-release', { limit: 50 });
        expect(results.items.some((entry) => entry.fullPath === '.github/workflows/publish-github-release.yml')).toBe(true);

        expect(results.corpusTruncated).toBe(true);
    });

    /**
     * The index identity is the workspace, so two composers on one folder must share it and
     * two on different folders must not collide. Both halves are asserted together: a key that
     * ignored the folder would pass the sharing half alone, and a key that included something
     * per-composer would pass the isolation half alone.
     */
    it('shares one file index per workspace and never across workspaces', async () => {
        const scopeSameFolderOtherSpelling = { ...SCOPE_A, rootPath: '/repo/' };
        const scopeOtherFolder = { ...SCOPE_A, rootPath: '/other' };
        const scopeOtherMachine = { ...SCOPE_A, machineId: 'm2' };

        machineRipgrepMock.mockImplementation(async (_machineId: string, input: Readonly<{ rootPath: string }>) => ({
            success: true,
            stdout: input.rootPath === '/repo' ? 'README.md\nsrc/index.ts\n' : 'OTHER.md\n',
            stderr: '',
            exitCode: 0,
        }));

        const { searchFiles } = await import('./suggestionFile');

        const first = await searchFiles(SCOPE_A, '', { limit: 10 });
        expect(first.items.some((entry) => entry.fullPath === 'README.md')).toBe(true);

        // Same folder, second composer: served from the existing index, no second ripgrep.
        await searchFiles({ ...SCOPE_A }, '', { limit: 10 });
        // A trailing separator is spelling, not identity.
        await searchFiles(scopeSameFolderOtherSpelling, '', { limit: 10 });
        expect(machineRipgrepMock).toHaveBeenCalledTimes(1);

        // A different folder on the same machine is a different index, and must return ITS
        // files — not the first folder's, which is what a collision would look like.
        const otherFolder = await searchFiles(scopeOtherFolder, '', { limit: 10 });
        expect(otherFolder.items.some((entry) => entry.fullPath === 'OTHER.md')).toBe(true);
        expect(otherFolder.items.some((entry) => entry.fullPath === 'README.md')).toBe(false);
        expect(machineRipgrepMock).toHaveBeenCalledTimes(2);

        // The same folder path on a different machine is likewise a different index.
        await searchFiles(scopeOtherMachine, '', { limit: 10 });
        expect(machineRipgrepMock).toHaveBeenCalledTimes(3);
        expect(machineRipgrepMock.mock.calls.map((call) => [call[0], (call[1] as Readonly<{ rootPath: string }>).rootPath])).toEqual([
            ['m1', '/repo'],
            ['m1', '/other'],
            ['m2', '/repo'],
        ]);
    });

    it('searches nothing when the composer has no workspace to address', async () => {
        const { searchFiles } = await import('./suggestionFile');
        await expect(searchFiles(null, '', { limit: 10 })).resolves.toEqual({ items: [], corpusTruncated: false, hasMore: false });

        expect(machineRipgrepMock).not.toHaveBeenCalled();
    });

    /**
     * A partial scope must fail closed. Passing it through would send ripgrep no `cwd`, and the
     * daemon would then search its OWN working directory (HOME) and offer files from an
     * unrelated tree — a wrong answer, not a narrower one.
     */
    it('searches nothing when the workspace address is incomplete', async () => {
        const { searchFiles } = await import('./suggestionFile');
        await expect(searchFiles({ serverId: 'server', machineId: 'm1', rootPath: '   ' }, '', { limit: 10 })).resolves.toEqual({ items: [], corpusTruncated: false, hasMore: false });
        await expect(searchFiles({ serverId: 'server', machineId: '', rootPath: '/repo' }, '', { limit: 10 })).resolves.toEqual({ items: [], corpusTruncated: false, hasMore: false });
        await expect(searchFiles({ serverId: '', machineId: 'm1', rootPath: '/repo' }, '', { limit: 10 })).resolves.toEqual({ items: [], corpusTruncated: false, hasMore: false });

        expect(machineRipgrepMock).not.toHaveBeenCalled();
    });

    it('clears the index for the workspace a session sits in, and never every workspace', async () => {
        machineRipgrepMock.mockResolvedValue({
            success: true,
            stdout: 'README.md\n',
            stderr: '',
            exitCode: 0,
        });
        resolveWorkspaceTargetForSessionMock.mockReturnValue({
            workspaceCacheKey: 'server:m1:/repo',
            machineId: 'm1',
            rootPath: '/repo',
            serverId: SCOPE_A.serverId,
        });

        const { searchFiles, fileSearchCache } = await import('./suggestionFile');
        await searchFiles(SCOPE_A, '', { limit: 10 });
        await searchFiles({ ...SCOPE_A, rootPath: '/other' }, '', { limit: 10 });
        expect(machineRipgrepMock).toHaveBeenCalledTimes(2);

        fileSearchCache.clearCache('session-1');

        // Only the cleared session's folder re-indexes; the untouched one is still cached.
        await searchFiles({ ...SCOPE_A, rootPath: '/other' }, '', { limit: 10 });
        expect(machineRipgrepMock).toHaveBeenCalledTimes(2);
        await searchFiles(SCOPE_A, '', { limit: 10 });
        expect(machineRipgrepMock).toHaveBeenCalledTimes(3);
    });

    it('clears nothing when the session addresses no workspace', async () => {
        machineRipgrepMock.mockResolvedValue({
            success: true,
            stdout: 'README.md\n',
            stderr: '',
            exitCode: 0,
        });
        resolveWorkspaceTargetForSessionMock.mockReturnValue(null);

        const { searchFiles, fileSearchCache } = await import('./suggestionFile');
        await searchFiles(SCOPE_A, '', { limit: 10 });
        expect(machineRipgrepMock).toHaveBeenCalledTimes(1);

        fileSearchCache.clearCache('session-with-no-workspace');

        // An unresolvable session must not fall through to wiping every workspace's index.
        await searchFiles(SCOPE_A, '', { limit: 10 });
        expect(machineRipgrepMock).toHaveBeenCalledTimes(1);
    });
});
