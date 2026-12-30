import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { DaemonWorkspaceFileListRequestSchema, DaemonWorkspaceFileListResponseSchema } from '@happier-dev/protocol/machines/workspaceFiles';
import { FilesystemListDirectoryInputSchema } from '@happier-dev/protocol/actions/filesystemActionFamily';
import { answerExternalActionAccountForHome } from '@/dev/testkit/harness/externalActionAccountHttpBoundary';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { markWorkspaceRepositoryDirectoryChanged } from './workspaceRepositoryDirectoryRevision';
import { tryBuildWorkspaceCacheKey } from '@/sync/domains/workspaces/workspaceScope';

const machineRipgrepMock = vi.fn();
const listDirectoryOnMachine = vi.fn();
let activeAccountLifetime: ReturnType<typeof createAccountLifetimeFixture> | null = null;

function createAccountLifetimeFixture(accountId: string) {
    let current = true;
    const retirementCallbacks = new Set<() => void>();
    return {
        scope: { serverId: 'server-a', accountId },
        isCurrent: () => current,
        onRetire(callback: () => void) {
            retirementCallbacks.add(callback);
            return { dispose: () => retirementCallbacks.delete(callback) };
        },
        retire() {
            current = false;
            for (const callback of [...retirementCallbacks]) callback();
            retirementCallbacks.clear();
        },
    };
}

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

const credentialHarness = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(credentialHarness);

/**
 * Two workspaces that differ ONLY by the server they are reached through. A machine id is
 * unique only within its server, so `m1:/repo` names two different worktrees here — which is
 * exactly the pair the poisoning defect confused.
 */
const SCOPE_A = { serverId: 'server-a', machineId: 'm1', rootPath: '/repo' };
const SCOPE_B = { serverId: 'server-b', machineId: 'm1', rootPath: '/repo' };

async function answerDirectoryReads() {
    await answerExternalActionAccountForHome(credentialHarness, SCOPE_A.serverId, {
        actionId: 'daemon.filesystem.listDirectory', machineId: SCOPE_A.machineId, tokenEpoch: 0,
        execute: (input, context) => listDirectoryOnMachine(FilesystemListDirectoryInputSchema.parse(input), context.authorization.binding.accountId),
    });
}

/**
 * THE SIGNATURE GUARD — this one is enforced by the COMPILER, not by a runtime assertion.
 *
 * `searchWorkspaceFiles` takes the workspace as ONE `scope` and derives the cache key from it
 * internally. There is no `workspaceCacheKey` parameter, so a caller physically cannot key by
 * one workspace while routing through another. The literal below does exactly that — a
 * `server-b` key next to a `server-a` scope — and it must NOT typecheck.
 *
 * Mutation proof: restore a `workspaceCacheKey` field on the owner's input type and this line
 * starts compiling, which turns the directive into an unused `@ts-expect-error` and fails
 * `yarn typecheck`. Vitest strips types, so this guard is invisible to `vitest run` by design.
 * The value is referenced and never invoked; nothing here executes.
 */
type SearchWorkspaceFilesInput = Parameters<typeof import('./workspaceFileSearch').searchWorkspaceFiles>[0];
const disagreeingKeyAndScope: SearchWorkspaceFilesInput = {
    scope: SCOPE_A,
    // @ts-expect-error - a cache key cannot be supplied alongside the scope it would contradict.
    workspaceCacheKey: 'server-b:m1:/repo',
    query: 'needle',
};
void disagreeingKeyAndScope;

const { workspaceFileSearchCache } = await import('./workspaceFileSearch');

describe('workspaceFileSearch', () => {
    beforeEach(async () => {
        // Isolate the state this suite owns without reloading the complete
        // workspace dependency graph inside each test's execution budget.
        workspaceFileSearchCache.clearAll();
        machineRipgrepMock.mockReset();
        listDirectoryOnMachine.mockReset();
        listDirectoryOnMachine.mockResolvedValue({ success: false, error: 'Directory unavailable' });
        activeAccountLifetime = null;
        await credentialHarness.reset();
        SCOPE_A.serverId = await credentialHarness.addHome({ name: 'Files A', serverUrl: 'https://files-a.test',
            serverIdentityId: 'srv_files_search_a', accountId: 'account-a', currentAccount: true });
        SCOPE_B.serverId = await credentialHarness.addHome({ name: 'Files B', serverUrl: 'https://files-b.test', accountId: 'account-b', active: false });
    });

    it('queries the admitted file index without rescanning a full listing page and refreshes after an inventory change', async () => {
        const lifetime = createAccountLifetimeFixture('account-a');
        const paths = Array.from({ length: 59_000 }, (_, index) => `src/file-${String(index).padStart(5, '0')}.ts`);
        machineRipgrepMock.mockResolvedValue({ ok: true, paths, truncated: false });
        const { searchWorkspaceFiles } = await import('./workspaceFileSearch');
        await searchWorkspaceFiles({ scope: SCOPE_A, query: '', resultType: 'file', accountLifetime: lifetime });
        let fileKindReads = 0;
        for (const file of workspaceFileSearchCache.readFiles(SCOPE_A, lifetime) ?? []) {
            const kind = file.fileType;
            Object.defineProperty(file, 'fileType', { configurable: true, get: () => { fileKindReads += 1; return kind; } });
        }
        const last = await searchWorkspaceFiles({ scope: SCOPE_A, query: 'file-04999.ts', resultType: 'file', accountLifetime: lifetime });
        const first = await searchWorkspaceFiles({ scope: SCOPE_A, query: 'file-00000.ts', resultType: 'file', accountLifetime: lifetime });
        expect(last[0]?.fullPath).toBe('src/file-04999.ts');
        expect(first[0]?.fullPath).toBe('src/file-00000.ts');
        expect(fileKindReads).toBe(0);
        expect(await searchWorkspaceFiles({ scope: SCOPE_A, query: 'not-in-this-workspace', resultType: 'file', accountLifetime: lifetime })).toEqual([]);
        expect(machineRipgrepMock).toHaveBeenCalledTimes(1);
        // PERF FILE-FIND: the SCM-owned workspace revision, rather than elapsed time,
        // is the boundary at which a filename inventory becomes obsolete.
        markWorkspaceRepositoryDirectoryChanged(tryBuildWorkspaceCacheKey(SCOPE_A));
        machineRipgrepMock.mockResolvedValue({ ok: true, paths: ['src/fresh.ts'], truncated: false });
        expect((await searchWorkspaceFiles({ scope: SCOPE_A, query: 'fresh', resultType: 'file', accountLifetime: lifetime }))[0]?.fullPath)
            .toBe('src/fresh.ts');
        expect(machineRipgrepMock).toHaveBeenCalledTimes(2);
    });

    it.each(['ripgrep', 'directory'] as const)('finds a fuzzy-only match beyond 5000 paths in a 6000-path %s corpus', async source => {
        const paths = [...Array.from({ length: 5999 }, (_, index) => `unrelated-${index}.ts`), 'promptMapper.ts'];
        if (source === 'ripgrep') machineRipgrepMock.mockImplementation((_machineId: string, request: { query?: string; limit?: number }) => {
            const selected = request.query ? paths.filter(path => path.includes(request.query!)) : paths;
            return { ok: true, paths: selected.slice(0, request.limit), truncated: request.limit !== undefined && selected.length > request.limit };
        });
        else {
            machineRipgrepMock.mockResolvedValue({ ok: false, errorCode: 'ripgrep_unavailable' });
            await answerDirectoryReads();
            listDirectoryOnMachine.mockResolvedValue({ success: true, entries: paths.map(name => ({ name, type: 'file' })) });
        }
        const { searchWorkspaceFiles } = await import('./workspaceFileSearch');
        const page = await searchWorkspaceFiles({ scope: SCOPE_A, query: 'prmptMapper', resultType: 'file', includeCoverage: true });
        expect(page.items[0]?.fullPath).toBe('promptMapper.ts');
        expect(page.corpusTruncated).toBe(false);
    });

    it('orders glob results by the canonical filename relevance ranker', async () => {
        machineRipgrepMock.mockResolvedValue({ ok: true, paths: [
            'src/other/happier-guide.ts',
            'happier.ts',
            'src/happier/index.ts',
        ], truncated: false });
        const { searchWorkspaceFiles } = await import('./workspaceFileSearch');
        const page = await searchWorkspaceFiles({
            scope: SCOPE_A, query: 'happier', mode: 'glob', resultType: 'file', includeCoverage: true,
        });
        expect(page.items.map(item => item.fullPath)).toEqual([
            'happier.ts',
            'src/other/happier-guide.ts',
            'src/happier/index.ts',
        ]);
    });

    it('retains the admitted index when a partial-corpus query discovers no new paths', async () => {
        const lifetime = createAccountLifetimeFixture('account-a');
        machineRipgrepMock.mockResolvedValueOnce({ ok: true, paths: Array.from({ length: 5_000 }, (_, index) => `src/file-${index}.ts`), truncated: true })
            .mockResolvedValue({ ok: true, paths: [], truncated: false });
        const { searchWorkspaceFiles } = await import('./workspaceFileSearch');
        await searchWorkspaceFiles({ scope: SCOPE_A, query: '', resultType: 'file', accountLifetime: lifetime });
        let inventoryNameReads = 0;
        for (const file of workspaceFileSearchCache.readFiles(SCOPE_A, lifetime) ?? []) {
            const name = file.fileName;
            Object.defineProperty(file, 'fileName', { configurable: true, get: () => { inventoryNameReads += 1; return name; } });
        }
        expect(await searchWorkspaceFiles({ scope: SCOPE_A, query: 'zzzzzzzzzzzzzz', resultType: 'file', accountLifetime: lifetime })).toEqual([]);
        expect(inventoryNameReads).toBe(0);
    });

    it('indexes the offline Recent/Changed inventory once per change and retires it with the Account', () => {
        const lifetime = createAccountLifetimeFixture('account-a');
        let inventoryNameReads = 0;
        const changed = Array.from({ length: 54_935 }, (_, index) => ({
            fullPath: `src/file-${index}.ts`, filePath: 'src/',
            get fileName() { inventoryNameReads += 1; return `file-${index}.ts`; },
        }));
        const recent = [{ fullPath: 'recent.ts', filePath: '', fileName: 'recent.ts', fileType: 'file' as const }];
        const index = workspaceFileSearchCache.readLocalIndex(SCOPE_A, lifetime, { recent, changed })!;
        expect(inventoryNameReads).toBe(54_935);
        inventoryNameReads = 0;
        expect(workspaceFileSearchCache.readLocalIndex(SCOPE_A, lifetime, { recent, changed })).toBe(index);
        expect(index.search('file-54934.ts')[0]?.fullPath).toBe('src/file-54934.ts');
        expect(index.byPath.get('recent.ts')?.fileName).toBe('recent.ts');
        expect(inventoryNameReads).toBe(0);
        const next = workspaceFileSearchCache.readLocalIndex(SCOPE_A, lifetime, {
            recent, changed: [...changed.slice(0, -1), { fullPath: 'fresh.ts', fileName: 'fresh.ts', filePath: '' }],
        })!;
        expect(next.byPath.has('src/file-54934.ts')).toBe(false);
        expect(next.search('fresh.ts')[0]?.fullPath).toBe('fresh.ts');
        lifetime.retire();
        expect(workspaceFileSearchCache.readLocalIndex(SCOPE_A, lifetime, { recent, changed })).toBeNull();
        expect(workspaceFileSearchCache.readFiles(SCOPE_A, createAccountLifetimeFixture('account-b'))).toBeNull();
    });

    it('keeps literal file-list names instead of trimming repository identities', async () => {
        machineRipgrepMock.mockResolvedValue({ ok: true, paths: [' leading /line\nbreak /name ', ' '], truncated: false });
        const { searchWorkspaceFiles } = await import('./workspaceFileSearch');
        const results = await searchWorkspaceFiles({ scope: SCOPE_A, query: '', limit: 50 });
        expect(results.filter(file => file.fileType === 'file').map(file => file.fullPath))
            .toEqual(expect.arrayContaining([' leading /line\nbreak /name ', ' ']));
    });

    it('ranks exact basenames and stems before prefixes and fuzzy matches before applying the limit', async () => {
        machineRipgrepMock.mockResolvedValue({ success: true, stdout: [
            'src/normalizeSecretStringPromptInput.ts',
            'src/promptInputHelper.ts',
            'src/promptInput.test.ts',
            'packages/a/promptInput.ts',
            'packages/b/promptInput.ts',
            'promptInput/child.ts',
        ].join('\n') });
        const { searchWorkspaceFiles } = await import('./workspaceFileSearch');
        const results = await searchWorkspaceFiles({ scope: SCOPE_A, query: 'PROMPTINPUT', limit: 4 });
        expect(results.map((file) => file.fullPath)).toEqual([
            'promptInput/', 'packages/a/promptInput.ts', 'packages/b/promptInput.ts', 'src/promptInput.test.ts',
        ]);
        expect((await searchWorkspaceFiles({ scope: SCOPE_A, query: 'promptInput.ts', limit: 2 })).map((file) => file.fullPath))
            .toEqual(['packages/a/promptInput.ts', 'packages/b/promptInput.ts']);
        expect((await searchWorkspaceFiles({ scope: SCOPE_A, query: 'packages/b/promptInput.ts', limit: 1 }))[0]?.fullPath)
            .toBe('packages/b/promptInput.ts');
    });

    it.each(['rel', 'releaseCliDryRunTestkit.mjq', 'packages/quicksearchcost/releaseCliDryRunTestkit.mjq'])(
        'matches each path in one forward pass at fixture scale: %s', async (query) => {
            // QUICKSEARCH3: bitap repeated each path for every allowed error and 32-character pattern block.
            const { createWorkspaceFileSearchIndex } = await import('./workspaceFileSearchMatcher');
            const files = Array.from({ length: 55_000 }, (_, index) => {
                const fileName = `releaseCliDryRunTestkit${index}.mjs`;
                const filePath = 'packages/quicksearchcost/';
                return { fileName, filePath, fullPath: `${filePath}${fileName}`, fileType: 'file' as const };
            });
            const index = createWorkspaceFileSearchIndex(files);
            const corpusCharacters = files.reduce((sum, file) => sum + file.fullPath.length, 0);
            const charAt = String.prototype.charAt;
            let scannedCharacters = 0;
            // Count primitive character reads without retaining millions of spy call records or replacing internal logic.
            String.prototype.charAt = function (this: string, position: number) {
                if (this.startsWith('packages/quicksearchcost/')) scannedCharacters += 1;
                return charAt.call(this, position);
            };
            try {
                index.search(query);
            } finally {
                String.prototype.charAt = charAt;
            }
            expect(scannedCharacters, query).toBeLessThanOrEqual(corpusCharacters);
            expect(index.search('rCDRT').map(result => result.item)).toHaveLength(files.length);
            expect(index.search('releaseCliDryRunTestkitz')).toEqual([]);
        });

    it('matches subsequences and whitespace-separated path fragments without accepting substitutions', async () => {
        // WAVE48-B #52: these actual offered rows hid the camelCase abbreviation target.
        machineRipgrepMock.mockResolvedValue({ ok: true, paths: [
            'scripts/release/releaseCliDryRunTestkit.mjs', 'scripts/release/notes.md', 'apps/cli/src/dryRun.ts',
            'packages/plugin-sdk/src/testing/registrationScope.dynamicResources.test.ts',
            'apps/cli/src/plugins/runtime/resolveExecutablePluginRuntimeRegistry.dynamicResources.test.ts',
            'apps/cli/src/session/actions/createCliActionDeps.readiness.composed.test.ts',
            'scripts/release/publish_run_contracts_auto_defaults.contract.test.mjs',
            'apps/ui/sources/components/ui/code/view/readCodeViewReadingLine.ts',
            'apps/cli/src/transfers/rpc/registerComposerMediaStageLifecycleRpcHandlers.ts',
            'packages/tests/suites/contracts/releasedV021.clientReaders.test.ts',
            'packages/cli-common/src/firstPartyRuntime/personalHome/relocationTransfer.durableCleanup.test.ts',
            'apps/server/sources/app/teams/replayLogo.contention.postgres.dbcontract.spec.ts',
            'apps/stack/scripts/repo_local_effective_db_provider.test.mjs',
            'apps/ui/sources/components/sessions/composer/repositoryComposerDocumentOwner.test.ts',
            'apps/ui/sources/components/sessions/composer/repositoryComposerDocumentOwner.ts',
            'apps/cli/src/api/session/messageRole/resolveClaudeSessionMessageRole.ts',
            'apps/cli/src/configuration/resolveCliHappyHomeDir.ts',
            'apps/cli/src/api/session/messageRole/resolveCodexSessionMessageRole.ts',
            'apps/ui/sources/components/sessions/transcript/messageActions/resolveCommittedMessageRef.ts',
            'apps/ui/sources/sync/domains/session/resolveMachineTargetForSessionFromState.displayIdentityWork.test.ts',
            'apps/ui/tools/migrations/rewrite-renderer-create-to-renderScreen.test.ts',
            'apps/ui/tools/migrations/rewrite-renderer-create-to-renderScreen.ts',
            'packages/tests/suites/stress/rpc.duplicateListenerPolicy.test.ts',
        ], truncated: false });
        const { searchWorkspaceFiles } = await import('./workspaceFileSearch');
        const search = async (query: string) => (await searchWorkspaceFiles({ scope: SCOPE_A, query, resultType: 'file', limit: 10 })).map(file => file.fullPath);
        expect(await search('relaseCliDryRunTestkit')).toEqual(['scripts/release/releaseCliDryRunTestkit.mjs']);
        expect(await search('release notes')).toContain('scripts/release/notes.md');
        expect((await search('rCDRT'))[0]).toBe('scripts/release/releaseCliDryRunTestkit.mjs');
        expect((await search('rcdrt'))[0]).toBe('scripts/release/releaseCliDryRunTestkit.mjs');
        expect(await search('releaseCliDryRunTestkitz')).toEqual([]);
    });

    it('uses path-segment and camelCase bonuses inside the existing relevance ranking', async () => {
        machineRipgrepMock.mockResolvedValue({ ok: true, paths: [
            'src/aaaFractalMoon.ts', 'src/fileMatcher.ts', 'src/abc/fm.ts', 'src/abc/folder/main.ts', 'src/abc/foalMode.ts',
        ], truncated: false });
        const { searchWorkspaceFiles } = await import('./workspaceFileSearch');
        const search = async (query: string) => (await searchWorkspaceFiles({ scope: SCOPE_A, query, resultType: 'file', limit: 10 })).map(file => file.fullPath);
        // Literal stem still beats boundary abbreviations; among subsequences, boundaries beat incidental letters.
        expect((await search('fm'))[0]).toBe('src/abc/fm.ts');
        const names = await search('fM');
        expect(names).toEqual(expect.arrayContaining(['src/fileMatcher.ts', 'src/aaaFractalMoon.ts']));
        expect(names.indexOf('src/fileMatcher.ts')).toBeLessThan(names.indexOf('src/aaaFractalMoon.ts'));
        const paths = await search('abc/fm');
        expect(paths).toEqual(expect.arrayContaining(['src/abc/folder/main.ts', 'src/abc/foalMode.ts']));
        expect(paths.indexOf('src/abc/folder/main.ts')).toBeLessThan(paths.indexOf('src/abc/foalMode.ts'));
    });

    it('prefers a filename subsequence to incidental directory-letter matches', async () => {
        machineRipgrepMock.mockResolvedValue({ ok: true, paths: [
            'apps/ui/sources/components/workspaces/files/repositoryTree/computeExpandedPathsForReveal.ts',
            'apps/ui/sources/sync/domains/workspaces/files/workspaceFileSearch.ts',
        ], truncated: false });
        const { searchWorkspaceFiles } = await import('./workspaceFileSearch');
        const results = await searchWorkspaceFiles({ scope: SCOPE_A, query: 'wrkspaceFileSerch', resultType: 'file' });
        expect(results[0]?.fullPath).toBe('apps/ui/sources/sync/domains/workspaces/files/workspaceFileSearch.ts');
    });

    it('does not reuse the same server, machine, and root cache across Account lifetimes', async () => {
        activeAccountLifetime = createAccountLifetimeFixture('account-a');
        machineRipgrepMock.mockResolvedValueOnce({ success: true, stdout: 'src/account-a.ts\n' });

        const mod = await import('./workspaceFileSearch');
        await expect(mod.searchWorkspaceFiles({ scope: SCOPE_A, query: '', limit: 50, accountLifetime: activeAccountLifetime }))
            .resolves.toEqual(expect.arrayContaining([expect.objectContaining({ fullPath: 'src/account-a.ts' })]));

        activeAccountLifetime.retire();
        activeAccountLifetime = createAccountLifetimeFixture('account-b');
        machineRipgrepMock.mockResolvedValueOnce({ success: true, stdout: 'src/account-b.ts\n' });

        const accountBFiles = await mod.searchWorkspaceFiles({ scope: SCOPE_A, query: '', limit: 50, accountLifetime: activeAccountLifetime });
        expect(accountBFiles).toEqual(expect.arrayContaining([expect.objectContaining({ fullPath: 'src/account-b.ts' })]));
        expect(accountBFiles).not.toEqual(expect.arrayContaining([expect.objectContaining({ fullPath: 'src/account-a.ts' })]));
        expect(machineRipgrepMock).toHaveBeenCalledTimes(2);
    });

    it('prefers filename matches, word boundaries and natural filenames with interchangeable separators', async () => {
        machineRipgrepMock.mockResolvedValue({ ok: true, paths: [
            'src/foo/bar.ts', 'foo.ts', 'src/afoo.ts', 'src/my-foo.ts',
            'src/my_settings.ts', 'src/my-settings.ts', 'src/my settings.ts',
            'src/item10.ts', 'src/item2.ts',
        ], truncated: false });
        const { searchWorkspaceFiles } = await import('./workspaceFileSearch');
        const search = async (query: string) => (await searchWorkspaceFiles({ scope: SCOPE_A, query, resultType: 'file', limit: 100 })).map(file => file.fullPath);
        const foo = await search('foo');
        expect(foo[0]).toBe('foo.ts');
        expect(foo.indexOf('src/my-foo.ts')).toBeLessThan(foo.indexOf('src/afoo.ts'));
        expect(await search('my settings')).toEqual(expect.arrayContaining(['src/my_settings.ts', 'src/my-settings.ts', 'src/my settings.ts']));
        expect(await search('item')).toEqual(['src/item2.ts', 'src/item10.ts']);
    });

    it('rejects late index publication from a retired Account lifetime', async () => {
        activeAccountLifetime = createAccountLifetimeFixture('account-a');
        let releaseAccountA!: (value: { success: boolean; stdout: string }) => void;
        machineRipgrepMock.mockImplementationOnce(() => new Promise((resolve) => {
            releaseAccountA = resolve;
        }));

        const mod = await import('./workspaceFileSearch');
        const pendingAccountA = mod.searchWorkspaceFiles({ scope: SCOPE_A, query: '', limit: 50, accountLifetime: activeAccountLifetime });
        await vi.waitFor(() => expect(machineRipgrepMock).toHaveBeenCalledTimes(1));

        activeAccountLifetime.retire();
        activeAccountLifetime = createAccountLifetimeFixture('account-b');
        releaseAccountA({ success: true, stdout: 'src/stale-account-a.ts\n' });

        await expect(pendingAccountA).rejects.toMatchObject({ code: 'WORKSPACE_FILE_SEARCH_UNAVAILABLE' });

        machineRipgrepMock.mockResolvedValueOnce({ success: true, stdout: 'src/current-account-b.ts\n' });
        const accountBFiles = await mod.searchWorkspaceFiles({ scope: SCOPE_A, query: '', limit: 50, accountLifetime: activeAccountLifetime });
        expect(accountBFiles.map((entry) => entry.fullPath)).toContain('src/current-account-b.ts');
        expect(accountBFiles.map((entry) => entry.fullPath)).not.toContain('src/stale-account-a.ts');
    });

    it('binds an inactive selected workspace search to its exact supplied credential lifetime', async () => {
        activeAccountLifetime = createAccountLifetimeFixture('account-a');
        const inactiveAccountB = createAccountLifetimeFixture('account-b');
        machineRipgrepMock.mockResolvedValueOnce({ success: true, stdout: 'src/account-b.ts\n' });

        const mod = await import('./workspaceFileSearch');
        const accountBFiles = await mod.searchWorkspaceFiles({
            scope: SCOPE_B,
            query: '',
            limit: 50,
            accountLifetime: inactiveAccountB,
        });
        expect(accountBFiles.map((entry) => entry.fullPath)).toContain('src/account-b.ts');

        inactiveAccountB.retire();
        await expect(mod.searchWorkspaceFiles({
            scope: SCOPE_B,
            query: '',
            limit: 50,
            accountLifetime: inactiveAccountB,
        })).rejects.toMatchObject({ code: 'WORKSPACE_FILE_SEARCH_UNAVAILABLE' });
    });

    it('keeps simultaneously valid Account lifetime caches isolated', async () => {
        const accountA = createAccountLifetimeFixture('account-a');
        const accountB = createAccountLifetimeFixture('account-b');
        let releaseAccountA!: (value: { success: boolean; stdout: string }) => void;
        machineRipgrepMock
            .mockImplementationOnce(() => new Promise((resolve) => {
                releaseAccountA = resolve;
            }))
            .mockResolvedValueOnce({ success: true, stdout: 'src/account-b.ts\n' });

        const mod = await import('./workspaceFileSearch');
        const pendingAccountA = mod.searchWorkspaceFiles({
            scope: SCOPE_A,
            query: '',
            limit: 50,
            accountLifetime: accountA,
        });
        await vi.waitFor(() => expect(machineRipgrepMock).toHaveBeenCalledTimes(1));

        await expect(mod.searchWorkspaceFiles({
            scope: SCOPE_A,
            query: '',
            limit: 50,
            accountLifetime: accountB,
        })).resolves.toEqual(expect.arrayContaining([
            expect.objectContaining({ fullPath: 'src/account-b.ts' }),
        ]));

        releaseAccountA({ success: true, stdout: 'src/account-a.ts\n' });
        await expect(pendingAccountA).resolves.toEqual(expect.arrayContaining([
            expect.objectContaining({ fullPath: 'src/account-a.ts' }),
        ]));

        await expect(mod.searchWorkspaceFiles({
            scope: SCOPE_A,
            query: '',
            limit: 50,
            accountLifetime: accountB,
        })).resolves.toEqual(expect.arrayContaining([
            expect.objectContaining({ fullPath: 'src/account-b.ts' }),
        ]));
        expect(machineRipgrepMock).toHaveBeenCalledTimes(2);
    });

    it('retires only the affected Account lifetime cache partition', async () => {
        const accountA = createAccountLifetimeFixture('account-a');
        const accountB = createAccountLifetimeFixture('account-b');
        machineRipgrepMock
            .mockResolvedValueOnce({ success: true, stdout: 'src/account-a.ts\n' })
            .mockResolvedValueOnce({ success: true, stdout: 'src/account-b.ts\n' });

        const mod = await import('./workspaceFileSearch');
        await mod.searchWorkspaceFiles({ scope: SCOPE_A, query: '', accountLifetime: accountA });
        await mod.searchWorkspaceFiles({ scope: SCOPE_A, query: '', accountLifetime: accountB });

        accountA.retire();
        await expect(mod.searchWorkspaceFiles({
            scope: SCOPE_A,
            query: '',
            accountLifetime: accountA,
        })).rejects.toMatchObject({ code: 'WORKSPACE_FILE_SEARCH_UNAVAILABLE' });
        await expect(mod.searchWorkspaceFiles({
            scope: SCOPE_A,
            query: '',
            accountLifetime: accountB,
        })).resolves.toEqual(expect.arrayContaining([
            expect.objectContaining({ fullPath: 'src/account-b.ts' }),
        ]));
        expect(machineRipgrepMock).toHaveBeenCalledTimes(2);
    });

    it('clears one workspace from every valid Account lifetime partition', async () => {
        const accountA = createAccountLifetimeFixture('account-a');
        const accountB = createAccountLifetimeFixture('account-b');
        machineRipgrepMock
            .mockResolvedValueOnce({ success: true, stdout: 'src/account-a-before.ts\n' })
            .mockResolvedValueOnce({ success: true, stdout: 'src/account-b-before.ts\n' })
            .mockResolvedValueOnce({ success: true, stdout: 'src/account-a-after.ts\n' })
            .mockResolvedValueOnce({ success: true, stdout: 'src/account-b-after.ts\n' });

        const mod = await import('./workspaceFileSearch');
        await mod.searchWorkspaceFiles({ scope: SCOPE_A, query: '', accountLifetime: accountA });
        await mod.searchWorkspaceFiles({ scope: SCOPE_A, query: '', accountLifetime: accountB });

        mod.workspaceFileSearchCache.clearCache(SCOPE_A);

        await expect(mod.searchWorkspaceFiles({
            scope: SCOPE_A,
            query: '',
            accountLifetime: accountA,
        })).resolves.toEqual(expect.arrayContaining([
            expect.objectContaining({ fullPath: 'src/account-a-after.ts' }),
        ]));
        await expect(mod.searchWorkspaceFiles({
            scope: SCOPE_A,
            query: '',
            accountLifetime: accountB,
        })).resolves.toEqual(expect.arrayContaining([
            expect.objectContaining({ fullPath: 'src/account-b-after.ts' }),
        ]));
        expect(machineRipgrepMock).toHaveBeenCalledTimes(4);
    });

    it('throws a typed unavailable error only when ripgrep and directory traversal both fail', async () => {
        machineRipgrepMock.mockResolvedValue({ success: false, stdout: '', stderr: 'missing', exitCode: 127 });
        await answerDirectoryReads();

        const mod = await import('./workspaceFileSearch');
        await expect(mod.searchWorkspaceFiles({ scope: SCOPE_A, query: '', limit: 50 }))
            .rejects.toMatchObject({ code: 'WORKSPACE_FILE_SEARCH_UNAVAILABLE' });
    });

    it('returns a successful empty result when directory traversal answers with an empty workspace', async () => {
        machineRipgrepMock.mockResolvedValue({ success: false, stdout: '', stderr: 'missing', exitCode: 127 });
        await answerDirectoryReads();
        listDirectoryOnMachine.mockResolvedValue({ success: true, entries: [] });

        const mod = await import('./workspaceFileSearch');
        await expect(mod.searchWorkspaceFiles({ scope: SCOPE_A, query: '', limit: 50 })).resolves.toEqual([]);
        await expect(mod.searchWorkspaceFiles({ scope: SCOPE_A, query: '', limit: 50 })).resolves.toEqual([]);
        expect(machineRipgrepMock).toHaveBeenCalledTimes(1);
        expect(listDirectoryOnMachine).toHaveBeenCalledTimes(1);
    });

    it('returns a successful empty result from ripgrep without consulting traversal', async () => {
        machineRipgrepMock.mockResolvedValue({ success: true, stdout: '', stderr: '', exitCode: 0 });
        await answerDirectoryReads();

        const mod = await import('./workspaceFileSearch');
        await expect(mod.searchWorkspaceFiles({ scope: SCOPE_A, query: '', limit: 50 })).resolves.toEqual([]);
        await expect(mod.searchWorkspaceFiles({ scope: SCOPE_A, query: '', limit: 50 })).resolves.toEqual([]);
        expect(machineRipgrepMock).toHaveBeenCalledTimes(1);
        expect(listDirectoryOnMachine).not.toHaveBeenCalled();
    });

    it('preserves a successful directory fallback when ripgrep is unavailable', async () => {
        activeAccountLifetime = createAccountLifetimeFixture('account-a');
        machineRipgrepMock.mockResolvedValue({ success: false, stdout: '', stderr: 'missing', exitCode: 127 });
        await answerDirectoryReads();
        listDirectoryOnMachine.mockResolvedValueOnce({
            success: true,
            entries: [{ name: 'README.md', type: 'file' }],
        });

        const mod = await import('./workspaceFileSearch');
        await expect(mod.searchWorkspaceFiles({ scope: SCOPE_A, query: 'readme', limit: 50 }))
            .resolves.toEqual([expect.objectContaining({ fullPath: 'README.md', fileType: 'file' })]);
        expect(listDirectoryOnMachine).toHaveBeenCalledWith({ rootPath: '/repo', path: '/repo' }, 'account-a');
    });

    it.each(['refused', 'thrown'] as const)('retains readable siblings and marks fallback coverage partial after a %s child read', async failure => {
        machineRipgrepMock.mockResolvedValue({ ok: false, errorCode: 'ripgrep_unavailable' });
        await answerDirectoryReads();
        listDirectoryOnMachine.mockImplementation(async ({ path }: { path: string }) => {
            if (path === '/repo') return { success: true, entries: [
                { name: 'unreadable', type: 'directory' }, { name: 'readable', type: 'directory' },
            ] };
            if (path === '/repo/unreadable') {
                if (failure === 'thrown') throw new Error('Directory read failed');
                return { success: false, errorCode: 'permission_denied', error: 'Directory read refused' };
            }
            return { success: true, entries: [{ name: 'keep.ts', type: 'file' }] };
        });
        const { searchWorkspaceFiles } = await import('./workspaceFileSearch');
        const page = await searchWorkspaceFiles({ scope: SCOPE_A, query: '', includeCoverage: true });
        expect(page.items.some(item => item.fullPath === 'readable/keep.ts')).toBe(true);
        expect(page.corpusTruncated).toBe(true);
    });

    it('applies the requested result type before the row limit without removing folders from the shared corpus', async () => {
        machineRipgrepMock.mockResolvedValue({
            success: true,
            stdout: 'alpha/one.ts\nalpha/two.ts\nalpha/three.ts\n',
            stderr: '',
            exitCode: 0,
        });

        const mod = await import('./workspaceFileSearch');
        const filesOnly = await mod.searchWorkspaceFiles({
            scope: SCOPE_A,
            query: 'alpha',
            limit: 2,
            resultType: 'file',
        });
        expect(filesOnly).toHaveLength(2);
        expect(filesOnly.every((entry) => entry.fileType === 'file')).toBe(true);

        const sharedCorpus = await mod.searchWorkspaceFiles({ scope: SCOPE_A, query: '', limit: 20 });
        expect(sharedCorpus.some((entry) => entry.fileType === 'folder')).toBe(true);
    });

    it('indexes hidden paths consistently in the initial ripgrep and directory fallback corpora', async () => {
        machineRipgrepMock.mockResolvedValueOnce({ success: true, stdout: '.github/workflows/ci.yml\n' });

        const mod = await import('./workspaceFileSearch');
        await mod.searchWorkspaceFiles({ scope: SCOPE_A, query: 'ci', limit: 20 });
        expect(machineRipgrepMock).toHaveBeenCalledWith(
            'm1',
            { rootPath: '/repo', includeHidden: true },
            expect.objectContaining({ serverId: SCOPE_A.serverId }),
        );

        machineRipgrepMock.mockResolvedValueOnce({ success: false, stdout: '', stderr: 'missing', exitCode: 127 });
        await answerDirectoryReads();
        listDirectoryOnMachine
            .mockResolvedValueOnce({
                success: true,
                entries: [
                    { name: '.git', type: 'directory' },
                    { name: '.github', type: 'directory' },
                ],
            })
            .mockResolvedValueOnce({ success: true, entries: [{ name: 'ci.yml', type: 'file' }] });
        const hiddenFallback = await mod.searchWorkspaceFiles({
            scope: { ...SCOPE_A, rootPath: '/fallback' },
            query: 'ci',
            limit: 20,
            resultType: 'file',
        });
        expect(hiddenFallback).toEqual([expect.objectContaining({ fullPath: '.github/ci.yml' })]);
        expect(listDirectoryOnMachine).toHaveBeenCalledTimes(2);
    });

    /**
     * The index is filed under the scope it was READ through. Two scopes differing only by
     * `serverId` name two different worktrees, so they must build two indexes and neither may
     * be served the other's files.
     *
     * The glob fallback is deliberately starved (empty stdout) so it cannot mask a shared
     * index: without that, B's miss on A's index silently falls through to a per-keystroke
     * glob that returns B's files anyway, and the test passes under the very regression it
     * exists to catch. Asserted two independent ways — the INDEX-BUILD calls (`--files`
     * without `--iglob`) must be one per server, and B must not see A's file.
     */
    it('indexes files via ripgrep and caches per workspace scope, keeping two servers apart', async () => {
        machineRipgrepMock.mockImplementation((
            _machineId: string,
            input: Readonly<{ query?: string }>,
            options: Readonly<{ serverId?: string | null }> | undefined,
        ) => Promise.resolve({
            success: true,
            stdout: input.query
                ? ''
                : options?.serverId === SCOPE_B.serverId ? 'src/beta.ts\n' : 'src/alpha.ts\nREADME.md\n',
            stderr: '',
            exitCode: 0,
        }));

        const mod = await import('./workspaceFileSearch');
        const indexBuildServerIds = () => machineRipgrepMock.mock.calls
            .filter((call) => !(call[1] as Readonly<{ query?: string }>).query)
            .map((call) => (call[2] as Readonly<{ serverId?: string | null }> | undefined)?.serverId);

        const resA1 = await mod.searchWorkspaceFiles({ scope: SCOPE_A, query: 'alpha', limit: 50 });
        expect(resA1.some((r) => r.fullPath === 'src/alpha.ts')).toBe(true);

        const resA2 = await mod.searchWorkspaceFiles({ scope: SCOPE_A, query: 'readme', limit: 50 });
        expect(resA2.some((r) => r.fullPath === 'README.md')).toBe(true);

        // Same workspace should not re-index twice in a row.
        expect(indexBuildServerIds()).toEqual([SCOPE_A.serverId]);

        // B asks for a file that exists only in A's worktree. Under a key that ignored
        // `serverId` the two share one index and B would be handed `src/alpha.ts`.
        const resB = await mod.searchWorkspaceFiles({ scope: SCOPE_B, query: 'alpha', limit: 50 });
        expect(resB.some((r) => r.fullPath === 'src/alpha.ts')).toBe(false);
        expect(indexBuildServerIds()).toEqual([SCOPE_A.serverId, SCOPE_B.serverId]);

        // ...and B's own file is there, read through B.
        const resBOwn = await mod.searchWorkspaceFiles({ scope: SCOPE_B, query: 'beta', limit: 50 });
        expect(resBOwn.some((r) => r.fullPath === 'src/beta.ts')).toBe(true);
    });

    it('aborts a superseded workspace revision and never publishes its late inventory over the current revision', async () => {
        const lifetime = createAccountLifetimeFixture('account-a');
        let releaseOld!: (value: { ok: true; paths: string[]; truncated: false }) => void;
        machineRipgrepMock
            .mockImplementationOnce(() => new Promise(resolve => { releaseOld = resolve; }))
            .mockResolvedValue({ ok: true, paths: ['src/current.ts'], truncated: false });
        const { searchWorkspaceFiles } = await import('./workspaceFileSearch');
        const pending = searchWorkspaceFiles({ scope: SCOPE_A, query: '', accountLifetime: lifetime });
        const rejected = expect(pending).rejects.toMatchObject({ name: 'AbortError' });
        await vi.waitFor(() => expect(machineRipgrepMock).toHaveBeenCalledTimes(1));

        markWorkspaceRepositoryDirectoryChanged(tryBuildWorkspaceCacheKey(SCOPE_A));
        expect(machineRipgrepMock.mock.calls[0]?.[2]?.signal.aborted).toBe(true);
        const current = await searchWorkspaceFiles({ scope: SCOPE_A, query: 'current', accountLifetime: lifetime });
        releaseOld({ ok: true, paths: ['src/stale.ts'], truncated: false });
        await rejected;
        expect(current.map(item => item.fullPath)).toEqual(['src/current.ts']);
        expect(workspaceFileSearchCache.readFiles(SCOPE_A, lifetime)?.map(item => item.fullPath)).not.toContain('src/stale.ts');
        expect(machineRipgrepMock).toHaveBeenCalledTimes(2);
    });

    it('cancels superseded keystrokes while sharing one cold enumeration until the workspace revision changes', async () => {
        activeAccountLifetime = createAccountLifetimeFixture('account-a');
        let releaseFirstIndex!: (value: { success: boolean; stdout: string }) => void;
        let callCount = 0;
        machineRipgrepMock.mockImplementation((_machineId: string, input: Readonly<{ query?: string }>) => {
            if (input.query) {
                return Promise.resolve({ success: true, stdout: '' });
            }
            callCount += 1;
            if (callCount === 1) {
                return new Promise<{ success: boolean; stdout: string }>((resolve) => {
                    releaseFirstIndex = resolve;
                });
            }
            return Promise.resolve({ success: true, stdout: 'src/current.ts\n' });
        });

        const mod = await import('./workspaceFileSearch');
        const controller = new AbortController();
        const pending = mod.searchWorkspaceFiles({
            scope: SCOPE_A,
            query: 'late',
            signal: controller.signal,
        });

        await vi.waitFor(() => expect(machineRipgrepMock).toHaveBeenCalledTimes(1));
        expect(machineRipgrepMock.mock.calls[0]?.[2]).toMatchObject({
            serverId: SCOPE_A.serverId,
            accountId: 'account-a',
            signal: expect.any(AbortSignal),
        });

        controller.abort();
        await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
        const current = mod.searchWorkspaceFiles({
            scope: SCOPE_A,
            query: 'shared',
            limit: 50,
        });
        releaseFirstIndex({ success: true, stdout: 'src/shared.ts\n' });
        expect((await current).map(entry => entry.fullPath)).toEqual(['src/shared.ts']);
        expect(callCount).toBe(1);
        markWorkspaceRepositoryDirectoryChanged(tryBuildWorkspaceCacheKey(SCOPE_A));
        expect((await mod.searchWorkspaceFiles({ scope: SCOPE_A, query: 'current' })).map(entry => entry.fullPath)).toEqual(['src/current.ts']);
        expect(callCount).toBe(2);
    });

    /**
     * The clear path and the fill path must agree on the identity. They no longer pass a key
     * to each other — both derive it from the scope — and this pins that agreement end to end:
     * clearing scope A forces A to re-index while B's index survives untouched.
     */
    it('clears exactly the scope it is given, leaving another server\'s index intact', async () => {
        machineRipgrepMock.mockImplementation((
            _machineId: string,
            _input: Readonly<{ query?: string }>,
            options: Readonly<{ serverId?: string | null }> | undefined,
        ) => Promise.resolve({
            success: true,
            stdout: options?.serverId === SCOPE_B.serverId ? 'src/only-on-b.ts\n' : 'src/a.ts\n',
            stderr: '',
            exitCode: 0,
        }));

        const mod = await import('./workspaceFileSearch');

        await mod.searchWorkspaceFiles({ scope: SCOPE_A, query: 'a', limit: 50 });
        await mod.searchWorkspaceFiles({ scope: SCOPE_B, query: 'only-on-b', limit: 50 });
        expect(machineRipgrepMock).toHaveBeenCalledTimes(2);

        mod.workspaceFileSearchCache.clearCache(SCOPE_A);

        // A lost its index and rebuilds it...
        const afterClearA = await mod.searchWorkspaceFiles({ scope: SCOPE_A, query: 'a', limit: 50 });
        expect(afterClearA.some((r) => r.fullPath === 'src/a.ts')).toBe(true);
        expect(machineRipgrepMock).toHaveBeenCalledTimes(3);

        // ...while B was never touched, so it is still served from cache.
        const afterClearB = await mod.searchWorkspaceFiles({ scope: SCOPE_B, query: 'only-on-b', limit: 50 });
        expect(afterClearB.some((r) => r.fullPath === 'src/only-on-b.ts')).toBe(true);
        expect(machineRipgrepMock).toHaveBeenCalledTimes(3);
    });

    it('keeps complete transport-admitted fallback results while limiting the visible page', async () => {
        const indexPaths = ['src/index.ts'];
        const globPaths = Array.from({ length: 400 }, (_, i) => `pkg/zeta-${String(i).padStart(3, '0')}.ts`);

        machineRipgrepMock.mockImplementation((_machineId: string, input: Readonly<{ query?: string }>) => {
            const isGlob = Boolean(input.query);
            return Promise.resolve({
                ok: true,
                paths: isGlob ? globPaths : indexPaths,
                truncated: !isGlob,
            });
        });

        const mod = await import('./workspaceFileSearch');

        // Reads back the whole cache: an empty query short-circuits to `cache.files`
        // without issuing another ripgrep call.
        const countIngestedZetaFiles = async (rootPath: string): Promise<number> => {
            const all = await mod.searchWorkspaceFiles({
                scope: { ...SCOPE_A, rootPath },
                query: '',
                limit: 1000,
            });
            return all.filter((entry) => entry.fileType === 'file' && entry.fileName.startsWith('zeta-')).length;
        };

        const floorResults = await mod.searchWorkspaceFiles({
            scope: { ...SCOPE_A, rootPath: '/repo-floor' },
            query: 'zeta',
            limit: 4,
        });
        expect(machineRipgrepMock.mock.calls.some((call) => Boolean((call[1] as Readonly<{ query?: string }>).query))).toBe(true);
        expect(floorResults.length).toBe(4);
        expect(await countIngestedZetaFiles('/repo-floor')).toBe(400);

        await mod.searchWorkspaceFiles({
            scope: { ...SCOPE_A, rootPath: '/repo-multiple' },
            query: 'zeta',
            limit: 20,
        });
        expect(await countIngestedZetaFiles('/repo-multiple')).toBe(400);
    });

    it.each([
        { run: 'complete lookup', recursiveBudget: undefined, expected: ['packages/README.md', 'README.backup.md'] },
        { run: 'expired lookup', recursiveBudget: 0, expected: ['README.backup.md'] },
    ])('searches past a weak root hit on a partial inventory ($run)', async ({ recursiveBudget, expected }) => {
        const rootPath = await mkdtemp(join(tmpdir(), 'workspace-file-search-'));
        const checkout = fileURLToPath(new URL('../../../../../../..', import.meta.url));
        const execute = promisify(execFile);
        // Keep the UI process and the daemon's source-runtime aliases independent, as with RPC.
        const serveFileList = `
            const { registerWorkspaceFileListHandler } = await import('./apps/cli/src/rpc/handlers/workspaceFileList.ts');
            const request = JSON.parse(process.argv[1]);
            let list;
            registerWorkspaceFileListHandler({ registerHandler: (_, handler) => { list = handler; } }, request.rootPath);
            process.stdout.write(JSON.stringify(await list(request)));
        `;
        try {
            await mkdir(join(rootPath, 'packages'));
            await Promise.all(['unrelated.ts', 'README.backup.md', 'packages/README.md']
                .map((path) => writeFile(join(rootPath, path), '')));
            machineRipgrepMock.mockImplementation(async (_machineId: string, input: unknown) => {
                const request = DaemonWorkspaceFileListRequestSchema.parse(input);
                if (!request.query) return { ok: true, paths: ['unrelated.ts'], truncated: true };
                const boundedRequest = request.maxDepth === undefined && recursiveBudget !== undefined
                    ? { ...request, budgetMs: recursiveBudget }
                    : request;
                const { stdout } = await execute(process.execPath, [
                    '--conditions=happier-source', '--import', './packages/cli-common/registerSourceRuntime.mjs',
                    '--input-type=module', '-e', serveFileList, JSON.stringify(boundedRequest),
                ], { cwd: checkout, env: { ...process.env, TSX_TSCONFIG_PATH: join(checkout, 'apps/cli/tsconfig.runtime.json') } });
                return DaemonWorkspaceFileListResponseSchema.parse(JSON.parse(stdout));
            });
            const { searchWorkspaceFiles } = await import('./workspaceFileSearch');
            const page = await searchWorkspaceFiles({
                scope: { ...SCOPE_A, rootPath }, query: 'README', resultType: 'file', includeCoverage: true,
            });
            expect(page.items.map(({ fullPath }) => fullPath)).toEqual(expected);
            expect(page.corpusTruncated).toBe(true);
            expect(machineRipgrepMock.mock.calls.map(([, request]) => [request.query || '', request.maxDepth]))
                .toEqual([['', undefined], ['README', 1], ['README', undefined]]);
        } finally {
            await rm(rootPath, { recursive: true, force: true });
        }
    });

    it('retains glob-discovered matches in the partial index when the next query adds no paths', async () => {
        machineRipgrepMock
            .mockResolvedValueOnce({ ok: true, paths: ['src/index.ts'], truncated: true })
            .mockResolvedValueOnce({ ok: true, paths: [], truncated: false })
            .mockResolvedValueOnce({ ok: true, paths: ['.github/workflows/publish-github-release.yml'], truncated: false })
            .mockResolvedValue({ ok: true, paths: [], truncated: false });

        const mod = await import('./workspaceFileSearch');

        const search = () => mod.searchWorkspaceFiles({
            scope: { ...SCOPE_A, rootPath: '/repo-reindex' },
            query: 'publish-github-release',
            limit: 50,
        });

        const first = await search();
        expect(first.some((r) => r.fullPath === '.github/workflows/publish-github-release.yml')).toBe(true);
        // One index build + the root's own level + one targeted glob.
        expect(machineRipgrepMock).toHaveBeenCalledTimes(3);

        const second = await search();
        expect(second.some((r) => r.fullPath === '.github/workflows/publish-github-release.yml')).toBe(true);
        // Partial coverage still queries the daemon; the retained matcher supplies
        // the earlier discovery even when this query contributes no new paths.
        expect(machineRipgrepMock).toHaveBeenCalledTimes(5);
    });

    it('queries the complete workspace when a truncated cache has only a weak local match', async () => {
        machineRipgrepMock
            .mockResolvedValueOnce({
                ok: true,
                paths: ['src/needle-ish.ts'],
                truncated: true,
            })
            .mockResolvedValueOnce({ ok: true, paths: [], truncated: false })
            .mockResolvedValueOnce({
                ok: true,
                paths: ['packages/exact-needle.ts'],
                truncated: false,
            });

        const mod = await import('./workspaceFileSearch');
        const page = await mod.searchWorkspaceFiles({
            scope: SCOPE_A,
            query: 'needle',
            limit: 20,
            resultType: 'file',
            includeCoverage: true,
        });

        expect(machineRipgrepMock).toHaveBeenCalledTimes(3);
        expect(machineRipgrepMock.mock.calls[2]?.[1]).toEqual(expect.objectContaining({ query: 'needle' }));
        expect(page.items).toEqual(expect.arrayContaining([
            expect.objectContaining({ fullPath: 'packages/exact-needle.ts' }),
        ]));
        expect(page.corpusTruncated).toBe(true);
        expect(page.hasMore).toBe(true);
    });

    it('queries a truncated corpus with no local hit and merges the daemon matches without losing coverage', async () => {
        machineRipgrepMock.mockImplementation((_machineId: string, input: { query?: string; maxDepth?: number }) => ({
            ok: true,
            paths: !input.query ? ['src/unrelated.ts'] : input.maxDepth === 1 ? [] : ['packages/exact-needle.ts'],
            truncated: !input.query,
        }));
        const { searchWorkspaceFiles } = await import('./workspaceFileSearch');
        const input = { scope: SCOPE_A, query: 'needle', limit: 20, resultType: 'file' as const, includeCoverage: true as const };
        const page = await searchWorkspaceFiles(input);
        expect(page.items.map((item) => item.fullPath)).toEqual(['packages/exact-needle.ts']);
        expect(page.corpusTruncated).toBe(true);
        expect(page.hasMore).toBe(true);
        const repeated = await searchWorkspaceFiles(input);
        expect(repeated.items.map((item) => item.fullPath)).toEqual(['packages/exact-needle.ts']);
        expect(machineRipgrepMock).toHaveBeenCalledTimes(5);
    });

    it('surfaces a genuine targeted-query failure instead of an empty partial result', async () => {
        machineRipgrepMock
            .mockResolvedValueOnce({ ok: true, paths: ['src/unrelated.ts'], truncated: true })
            .mockResolvedValueOnce({ ok: false, errorCode: 'ripgrep_failed', exitCode: 2 });
        const { searchWorkspaceFiles } = await import('./workspaceFileSearch');
        await expect(searchWorkspaceFiles({ scope: SCOPE_A, query: 'needle', includeCoverage: true }))
            .rejects.toMatchObject({ code: 'WORKSPACE_FILE_SEARCH_UNAVAILABLE', errorCode: 'ripgrep_failed' });
    });

    it('reports page overflow independently of a complete filename corpus', async () => {
        machineRipgrepMock.mockResolvedValue({ ok: true, paths: ['src/needle.ts', 'src/needle.test.ts'], truncated: false });
        const { searchWorkspaceFiles } = await import('./workspaceFileSearch');
        const page = await searchWorkspaceFiles({ scope: SCOPE_A, query: 'needle', resultType: 'file', limit: 1, includeCoverage: true });
        expect(page.items).toHaveLength(1);
        expect(page.corpusTruncated).toBe(false);
        expect(page.hasMore).toBe(true);
    });

    it.each([1001, 5000, 6000])(
        'preserves a requested glob page of %i paths within the transport budget', async (requestedLimit) => {
            const paths = Array.from({ length: requestedLimit }, (_, index) => `file-${index}.ts`);
            machineRipgrepMock.mockImplementation((_machineId: string, input: unknown) => {
                const request = DaemonWorkspaceFileListRequestSchema.parse(input);
                const limit = request.limit ?? paths.length;
                return DaemonWorkspaceFileListResponseSchema.parse({
                    ok: true, paths: paths.slice(0, limit), truncated: paths.length > limit,
                });
            });
            const { searchWorkspaceFiles } = await import('./workspaceFileSearch');
            const page = await searchWorkspaceFiles({
                scope: SCOPE_A, mode: 'glob', query: '*.ts', resultType: 'file',
                limit: requestedLimit, includeCoverage: true,
            });
            expect(page.items.map((item) => item.fullPath)).toEqual(paths);
            expect(page.corpusTruncated).toBe(false);
            expect(page.hasMore).toBe(false);
        },
    );

    it('queries globs directly without warming or contaminating the workspace fuzzy corpus', async () => {
        machineRipgrepMock
            .mockResolvedValueOnce({ ok: true, paths: ['nested/needle.ts'], truncated: true })
            .mockResolvedValueOnce({ ok: true, paths: ['current.ts'], truncated: false });
        const { searchWorkspaceFiles } = await import('./workspaceFileSearch');
        const controller = new AbortController();
        const page = await searchWorkspaceFiles({ scope: SCOPE_A, mode: 'glob', query: '*.ts', includeHidden: false,
            signal: controller.signal, includeCoverage: true });
        expect(machineRipgrepMock).toHaveBeenCalledTimes(1);
        expect(machineRipgrepMock.mock.calls[0]?.[1]).toEqual(expect.objectContaining({ query: '*.ts', includeHidden: false }));
        expect(machineRipgrepMock.mock.calls[0]?.[2]).toEqual(expect.objectContaining({ serverId: SCOPE_A.serverId, signal: controller.signal }));
        expect(page.items.map((item) => item.fullPath)).toEqual(['nested/needle.ts', 'nested/']);
        expect(page.corpusTruncated).toBe(true);
        expect(page.hasMore).toBe(true);
        const fuzzy = await searchWorkspaceFiles({ scope: SCOPE_A, query: '', resultType: 'file' });
        expect(fuzzy.map((item) => item.fullPath)).toEqual(['current.ts']);
        expect(machineRipgrepMock).toHaveBeenCalledTimes(2);
    });

    /**
     * A workspace is addressed by `{ serverId, machineId, rootPath }` — all three, because a
     * machine id is only unique within the server that reaches it. `serverId` already keys the
     * cache and already routes the directory fallback, so dropping it on the *ripgrep* path is
     * silent: the entries look right and land under the right key, but they were read through
     * whichever server `machineRpcWithServerScope` falls back to when handed no scope.
     * The index build and targeted lookups are separate reads, and each must retain the scope.
     */
    it('routes all file-list reads through the server the workspace is addressed to', async () => {
        machineRipgrepMock.mockImplementation((_machineId: string, input: Readonly<{ query?: string; maxDepth?: number }>) => Promise.resolve({
            ok: true,
            paths: !input.query ? ['src/index.ts'] : input.maxDepth === 1 ? [] : ['pkg/needle-file.ts'],
            truncated: !input.query,
        }));

        const mod = await import('./workspaceFileSearch');

        const results = await mod.searchWorkspaceFiles({
            scope: SCOPE_B,
            query: 'needle-file',
            limit: 50,
        });
        expect(results.some((r) => r.fullPath === 'pkg/needle-file.ts')).toBe(true);

        // The index build and both targeted lookups use the workspace's Home.
        expect(machineRipgrepMock).toHaveBeenCalledTimes(3);
        for (const call of machineRipgrepMock.mock.calls) {
            const [machineId, input, options] = call as [
                string,
                Readonly<{ rootPath: string }>,
                Readonly<{ serverId?: string | null }> | undefined,
            ];
            expect(machineId).toBe('m1');
            expect(input.rootPath).toBe('/repo');
            expect(options?.serverId).toBe(SCOPE_B.serverId);
        }
    });
});
