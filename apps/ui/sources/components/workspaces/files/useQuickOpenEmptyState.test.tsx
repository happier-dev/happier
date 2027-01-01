import 'fake-indexeddb/auto';
import type { PropsWithChildren } from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createMachineFixture, createMachineReadBatchResponseFixture, createPlainMachineRowFixture, renderHook, standardCleanup } from '@/dev/testkit';
import { createAccountTokenForTests, createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { restoreServerAccountForTest } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { installSessionActionRpcBoundary } from '@/dev/testkit/harness/sessionActionRpcBoundary';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { createServedMachineActionRelay, servedMachineActionRelayInstallationPublicKey } from '@/dev/testkit/harness/externalActionAccountHttpBoundary';
import { FILESYSTEM_BROWSER_ACTION_IDS_V1 } from '@happier-dev/protocol/actions/filesystemActionFamily';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
let listingPaths = ['shared.ts', 'bob.ts'];
let listingTruncated = false;
installSessionActionRpcBoundary(() => ({ success: false, errorCode: 'FEATURE_UNSUPPORTED' }));
await loadSyncSingletonForTests();
const { storage } = await import('@/sync/domains/state/storage');
const { recentWorkspaceFilesState } = await import('@/sync/domains/state/filePaneUiState');
const { getPersistenceStorage } = await import('@/sync/domains/state/persistenceStorage');
const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
const { ServerCredentialAccountScopeBindingProvider, useServerCredentialAccountScopeBinding } = await import('@/sync/domains/scope/useServerCredentialAccountScopes');
const { projectChangedFilesAsScmSnapshot } = await import('@/scm/scmStatusFiles');
const { buildWorkspaceCacheKey } = await import('@/sync/domains/workspaces/workspaceScope');
const { recordWorkspaceFileOpen } = await import('@/sync/store/files/recentWorkspaceFiles');
const { workspaceFileSearchCache, searchWorkspaceFiles } = await import('@/sync/domains/workspaces/files/workspaceFileSearch');
const { readQuickOpenRecentFiles, useQuickOpenFileSources } = await import('./useQuickOpenEmptyState');
const originalState = storage.getState();
const serverUrl = 'https://recent-account-state.test';
let connection: Awaited<ReturnType<typeof restoreServerAccountForTest>> | undefined;
let serverId = '';
const address = () => ({ serverId, machineId: 'recent-machine', rootPath: '/repo' });

// A file listing travels through the Home to the Machine's daemon, which answers for the signed-in Account.
async function admitMachine(accountId: string) {
    const machine = createMachineFixture({ id: address().machineId, activeAt: Date.now(),
        installationMlDsa65PublicKey: await servedMachineActionRelayInstallationPublicKey() });
    const row = createPlainMachineRowFixture({ id: machine.id, accountId, machine });
    homes.answer(serverId, `/v1/machines/${row.id}`, { body: { machine: row } });
    homes.answer(serverId, 'POST /v1/machines/read-batch', {
        select: async input => ({ body: await createMachineReadBatchResponseFixture(input, id => id === row.id ? row : null).json() }),
    });
    const actionId = FILESYSTEM_BROWSER_ACTION_IDS_V1.listFiles;
    const relay = await createServedMachineActionRelay({
        homes: [{ serverId, serverUrl, serverIdentityId: 'srv_recent_accounts', accountId }], machineIds: [row.id], actionIds: [actionId],
        execute: () => ({ ok: true, paths: listingPaths, truncated: listingTruncated }),
    });
    for (const path of [`/v1/actions/${actionId}`, `/v1/actions/${actionId}/execution-authorization`]) {
        homes.answer(serverId, `POST ${path}`, { select: async (body, request) => {
            const response = await relay.handle({ url: new URL(request.url), method: 'POST', headers: new Headers(request.init?.headers), body });
            if (!response) throw new Error('Expected the Machine relay to handle the listing');
            return { status: response.status, body: await response.json() };
        } });
    }
    storage.getState().applyMachines([{ ...machine, access: row.access }]);
}

beforeEach(async () => {
    listingPaths = ['shared.ts', 'bob.ts'];
    listingTruncated = false;
    serverId = await homes.addHome({ name: 'Recent Home', serverUrl, serverIdentityId: 'srv_recent_accounts', accountId: 'alice', currentAccount: true });
    connection = await restoreServerAccountForTest({ serverUrl, serverIdentityId: 'srv_recent_accounts', accountId: 'alice',
        credentials: { token: createAccountTokenForTests('alice', { currentAccount: true }) }, request: homes.request });
    serverId = connection.serverId;
    workspaceFileSearchCache.clearAll();
    await vi.waitFor(() => expect(captureActiveServerAccountScopeLifetime()?.scope.accountId).toBe('alice'));
});
afterEach(async () => {
    standardCleanup();
    await connection?.dispose(); connection = undefined;
    await homes.reset();
    workspaceFileSearchCache.clearAll();
    storage.setState(originalState, true);
});

describe('Go to file change rows (QA-BREADTH B4: 59k changes, 12.1 MB per open)', () => {
    it('asks a Project checkout for one palette page of change rows, never its whole changed-file list', async () => {
        const { hasScmEntriesDemand, readScmEntriesPageSize } = await import('@/scm/refresh/scmEntriesDemand');
        const { UNIVERSAL_SEARCH_PAGE_SIZE } = await import('@/components/appShell/search/universalSearchResult');
        const scope = address();
        const slot = { kind: 'workspace' as const, scope };
        const hook = await renderHook(() => useQuickOpenFileSources({ scope }));
        try {
            expect(hasScmEntriesDemand(slot)).toBe(true);
            // Undefined here is the owner's "full list" demand: the delivery would carry every change.
            expect(readScmEntriesPageSize(slot)).toBe(UNIVERSAL_SEARCH_PAGE_SIZE);
        } finally { await hook.unmount(); }
        expect(hasScmEntriesDemand(slot)).toBe(false);
    });
});

describe('Account-owned Recent files', () => {
    it('keeps an opened file missing from a partial inventory when the tab closes', async () => {
        const scope = address();
        const lifetime = captureActiveServerAccountScopeLifetime()!;
        const path = 'nested/recent.ts';
        const deleted = 'shared.ts';
        const key = buildWorkspaceCacheKey(scope);
        recordWorkspaceFileOpen(lifetime.scope, key, path);
        recordWorkspaceFileOpen(lifetime.scope, key, deleted);
        const snapshot = projectChangedFilesAsScmSnapshot([{
            filePath: '', fileName: deleted, fullPath: deleted, status: 'deleted',
            isIncluded: false, linesAdded: 0, linesRemoved: 1,
        }], { projectKey: key, rootPath: scope.rootPath });
        storage.getState().updateWorkspaceScmSnapshot(scope, snapshot);

        let accountBinding: ReturnType<typeof useServerCredentialAccountScopeBinding>['binding'] = null;
        function Wrapper({ children }: PropsWithChildren) {
            const state = useServerCredentialAccountScopeBinding(scope.serverId);
            accountBinding = state.binding;
            return <ServerCredentialAccountScopeBindingProvider serverId={scope.serverId} state={state}>{children}</ServerCredentialAccountScopeBindingProvider>;
        }
        let activeFilePath: string | null = path;
        const hook = await renderHook(() => useQuickOpenFileSources({ scope, activeFilePath }), { wrapper: Wrapper });
        try {
            await vi.waitFor(() => expect(hook.getCurrent().accountId).toBe('alice'));
            const hydrate = async () => {
                await searchWorkspaceFiles({ scope, query: '', accountLifetime: lifetime });
                await searchWorkspaceFiles({ scope, query: '', accountLifetime: accountBinding! });
            };
            listingTruncated = true;
            await admitMachine('alice');
            await hydrate();
            activeFilePath = null;
            await hook.rerender();
            expect(hook.getCurrent().recent.map(file => file.fullPath)).toEqual([path]);
            expect(readQuickOpenRecentFiles(scope).map(file => file.fullPath)).toEqual([path]);

            listingTruncated = false;
            workspaceFileSearchCache.clearCache(scope);
            await hydrate();
            await hook.rerender();
            expect(hook.getCurrent().recent).toEqual([]);
            expect(readQuickOpenRecentFiles(scope)).toEqual([]);
        } finally { await hook.unmount(); }
    });

    it('validates twenty Recent paths without rereading the admitted listing on each open', async () => {
        const scope = address();
        const lifetime = captureActiveServerAccountScopeLifetime()!;
        // Exercise the real list-response boundary, whose existing corpus page is 5,000 paths.
        listingPaths = Array.from({ length: 5_000 }, (_, index) => `src/file-${index}.ts`);
        await admitMachine('alice');
        await searchWorkspaceFiles({ scope, query: '', accountLifetime: lifetime });
        const workspaceKey = buildWorkspaceCacheKey(scope);
        for (let index = 0; index < 20; index += 1) recordWorkspaceFileOpen(lifetime.scope, workspaceKey, listingPaths[index]!);
        let fileKindReads = 0;
        for (const file of workspaceFileSearchCache.readFiles(scope, lifetime) ?? []) {
            const kind = file.fileType;
            Object.defineProperty(file, 'fileType', { configurable: true, get: () => { fileKindReads += 1; return kind; } });
        }
        for (let open = 0; open < 3; open += 1) {
            expect(readQuickOpenRecentFiles(scope).map(file => file.fullPath)).toEqual(listingPaths.slice(0, 20).reverse());
        }
        expect(fileKindReads).toBe(0);
        listingPaths = ['fresh.ts'];
        workspaceFileSearchCache.clearCache(scope);
        await searchWorkspaceFiles({ scope, query: '', accountLifetime: lifetime });
        expect(readQuickOpenRecentFiles(scope)).toEqual([]);
        recordWorkspaceFileOpen(lifetime.scope, workspaceKey, 'fresh.ts');
        expect(readQuickOpenRecentFiles(scope).map(file => file.fullPath)).toEqual(['fresh.ts']);
    });

    it('keeps both readers isolated through a real Account replacement and listing hydration', async () => {
        const scope = address();
        const workspaceKey = buildWorkspaceCacheKey(scope);
        const aliceScope = captureActiveServerAccountScopeLifetime()!.scope;
        recordWorkspaceFileOpen(aliceScope, workspaceKey, 'alice-private.ts');
        recordWorkspaceFileOpen(aliceScope, workspaceKey, 'shared.ts');
        const hook = await renderHook(() => useQuickOpenFileSources({ scope }));
        try {
            await vi.waitFor(() => expect(hook.getCurrent().accountId).toBe('alice'));
            expect(hook.getCurrent().recent.map(file => file.fullPath)).toEqual(['shared.ts', 'alice-private.ts']);
            expect(readQuickOpenRecentFiles(scope).map(file => file.fullPath)).toEqual(['shared.ts', 'alice-private.ts']);
            const aliceLifetime = captureActiveServerAccountScopeLifetime()!;
            await act(async () => homes.switchAccount(serverId, 'bob', { currentAccount: true }));
            await vi.waitFor(() => expect(hook.getCurrent().accountId).toBe('bob'));
            await vi.waitFor(() => expect(captureActiveServerAccountScopeLifetime()?.scope.accountId).toBe('bob'));
            expect(aliceLifetime.isCurrent()).toBe(false);
            const bobLifetime = captureActiveServerAccountScopeLifetime()!;
            expect(bobLifetime.scope.accountId).toBe('bob');
            expect(workspaceFileSearchCache.readFiles(scope, bobLifetime)).toBeNull();
            expect(hook.getCurrent().recent).toEqual([]);
            expect(readQuickOpenRecentFiles(scope)).toEqual([]);
            await admitMachine('bob');
            await act(async () => { await searchWorkspaceFiles({ scope, query: '', accountLifetime: bobLifetime }); });
            expect(workspaceFileSearchCache.readFiles(scope, bobLifetime)?.map(file => file.fullPath)).toContain('bob.ts');
            await hook.rerender();
            expect(hook.getCurrent().recent).toEqual([]);
            expect(readQuickOpenRecentFiles(scope)).toEqual([]);
            await act(async () => recordWorkspaceFileOpen(bobLifetime.scope, workspaceKey, 'bob.ts'));
            expect(hook.getCurrent().recent.map(file => file.fullPath)).toEqual(['bob.ts']);
            expect(readQuickOpenRecentFiles(scope).map(file => file.fullPath)).toEqual(['bob.ts']);
            await act(async () => homes.switchAccount(serverId, 'alice', { currentAccount: true }));
            await vi.waitFor(() => expect(hook.getCurrent().accountId).toBe('alice'));
            expect(hook.getCurrent().recent.map(file => file.fullPath)).toEqual(['shared.ts', 'alice-private.ts']);
            expect(readQuickOpenRecentFiles(scope).map(file => file.fullPath)).toEqual(['shared.ts', 'alice-private.ts']);
        } finally { await hook.unmount(); }
    });

    it('does not adopt an unqualified record into the Account that happens to read it first', async () => {
        const scope = address();
        const key = buildWorkspaceCacheKey(scope);
        recentWorkspaceFilesState.set(key, ['unattributed-secret.ts']);
        const hook = await renderHook(() => useQuickOpenFileSources({ scope }));
        try {
            await vi.waitFor(() => expect(hook.getCurrent().accountId).toBe('alice'));
            expect(hook.getCurrent().recent).toEqual([]);
            expect(readQuickOpenRecentFiles(scope)).toEqual([]);
            expect(recentWorkspaceFilesState.read(key)).toEqual(['unattributed-secret.ts']);
        } finally { await hook.unmount(); }
    });

    it('keeps a refused optional history write recoverable and a serialization error loud', () => {
        const key = buildWorkspaceCacheKey(address());
        const scope = captureActiveServerAccountScopeLifetime()!.scope;
        const write = vi.spyOn(getPersistenceStorage(), 'set').mockImplementation(() => { throw new Error('device refused'); });
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
        try {
            expect(() => recordWorkspaceFileOpen(scope, key, 'readable.ts')).not.toThrow();
            expect(warn).toHaveBeenCalled();
        } finally { write.mockRestore(); warn.mockRestore(); }
        expect(() => recordWorkspaceFileOpen(scope, key, 'readable.ts')).not.toThrow();
        const cyclicPath = { self: {} };
        cyclicPath.self = cyclicPath;
        // @ts-expect-error Deliberate caller programmer error: real serialization must remain loud.
        expect(() => recordWorkspaceFileOpen(scope, key, cyclicPath)).toThrow(TypeError);
    });
});
