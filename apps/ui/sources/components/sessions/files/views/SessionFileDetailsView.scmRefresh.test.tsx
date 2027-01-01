import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ScmStatusSnapshotRequest } from '@happier-dev/protocol/scm';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import { createDeferred, flushHookEffects, standardCleanup } from '@/dev/testkit';
import { createSessionFilesViewFixture, fileViewSnapshot, installSessionFilesViewBoundaries, prepareSessionFilesViewTestkit } from './sessionFilesViewTestkit';
import { transferMachine } from '../sessionFileTransferTestkit';
import { createSessionFileNativeTransferBoundary } from '../sessionFileNativeTransferTestkit';

installSessionFilesViewBoundaries();
let fixture: Awaited<ReturnType<typeof createSessionFilesViewFixture>>;
let diffVersion = 1;
let pagedStatus: ReturnType<typeof fileViewSnapshot> | null;
let heldHeadPages: Promise<void>[];
let transfer: ReturnType<typeof createSessionFileNativeTransferBoundary>;
const diff = (version: number) => 'diff --git a/src/a.txt b/src/a.txt\n--- a/src/a.txt\n+++ b/src/a.txt\n@@ -1 +1 @@\n-old\n+new-' + version + '\n';
const snapshot = (pendingAdded: number) => fileViewSnapshot({ fetchedAt: pendingAdded ? 1 : 2, entries: [{
    path: 'src/a.txt', kind: 'modified', includeStatus: 'unmodified', pendingStatus: 'modified',
    hasIncludedDelta: false, hasPendingDelta: true, previousPath: null,
    stats: { pendingAdded, pendingRemoved: 0, includedAdded: 0, includedRemoved: 0, isBinary: false },
}], capabilities: { writeCommitPathSelection: true, writeCommitLineSelection: true } });

// Load the shared runtime graph during collection, outside this file-refresh operation's budget.
await prepareSessionFilesViewTestkit();
const { SessionFileDetailsView } = await import('./SessionFileDetailsView');
const { FilePageHeader } = await import('@/components/workspaces/files/file/FilePageHeader');
const { scmStatusSync } = await import('@/scm/scmStatusSync');
beforeEach(async () => {
    standardCleanup();
    diffVersion = 1;
    pagedStatus = null;
    heldHeadPages = [];
    transfer = createSessionFileNativeTransferBoundary({ bytes: new TextEncoder().encode('file-content'), name: 'a.txt' });
    fixture = await createSessionFilesViewFixture({
        serverIdentityId: 'srv_scm_refresh',
        machine: transferMachine({ id: 'm1', storageMode: 'plain', presenceProtocolVersion: 1,
            operationProtocolCapabilitiesRevision: 1,
            operationProtocolCapabilities: { scmStatusSnapshotPaging: { protocolVersions: [1] } } }),
        machineCarrierOrigin: 'http://127.0.0.1:48126', request: transfer.request,
        rpc: (request) => {
            if (request.method === 'statFile') return { success: true, exists: true, kind: 'file', sizeBytes: 12 };
            if (request.method === 'scm.diff.file') return { success: true, diff: diff(diffVersion) };
            if (request.method === RPC_METHODS.SCM_STATUS_SNAPSHOT) {
                if (!pagedStatus) return { success: true, snapshot: snapshot(1) };
                const { detail, entriesPage: page } = request.payload as ScmStatusSnapshotRequest;
                const { entries } = pagedStatus;
                if (detail) return { success: true, snapshot: { ...pagedStatus, detail, entries: [] } };
                if (!page) return { success: true, snapshot: pagedStatus };
                const cursor = page.cursor ?? 0;
                const end = cursor + page.limit;
                const response = { success: true, snapshot: {
                    ...pagedStatus,
                    entries: page.path ? entries.filter(entry => entry.path === page.path) : entries.slice(cursor, end),
                    entriesPage: { totalFiles: entries.length, nextCursor: !page.path && end < entries.length ? end : null },
                } };
                const heldHead = !page.path && !page.cursor ? heldHeadPages.shift() : undefined;
                return heldHead?.then(() => response) ?? response;
            }
            return transfer.rpc(request);
        },
    });
    fixture.setSnapshot(snapshot(1));
});
afterEach(async () => { standardCleanup(); await fixture?.dispose(); });

describe('SessionFileDetailsView (SCM refresh)', () => {
    it.each(['cold', 'last-known clean'] as const)('loads Changes beyond the first page from a %s Session file link', async (initialStatus) => {
        const changed = snapshot(1).entries[0]!;
        pagedStatus = fileViewSnapshot({ entries: [{ ...changed, path: 'src/0.txt' }, changed] });
        const firstHead = createDeferred<void>();
        const secondHead = createDeferred<void>();
        heldHeadPages = [firstHead.promise, secondHead.promise];
        fixture.setSnapshot(initialStatus === 'cold' ? null : fileViewSnapshot());
        const { parseSessionPaneUrlState, createSessionPaneDetailsTab } = await import('@/components/sessions/panes/url/sessionPaneUrlState');
        const { readWorkspaceFileLinkView } = await import('@/utils/url/sessionFileDeepLink');
        const { t } = await import('@/text');
        const url = new URL(`/session/${fixture.session.id}?details=file&path=src%2Fa.txt`, 'https://happier.test');
        const target = parseSessionPaneUrlState(Object.fromEntries(url.searchParams))?.details;
        if (target?.kind !== 'file') throw new Error('Expected the address to open a file');
        const tab = createSessionPaneDetailsTab(target)!;
        try {
            const screen = await fixture.render(<SessionFileDetailsView sessionId={fixture.session.id} serverId={fixture.scope.serverId}
                scopeId={`session:${fixture.session.id}`} filePath={target.path} initialView={readWorkspaceFileLinkView(tab.resource)} />);
            expect(screen.findByTestId('file-action-toolbar')).not.toBeNull();
            await vi.waitFor(() => expect(heldHeadPages).toHaveLength(1));

            // Keep the queue occupied while the first page publishes and the file view admits its lookup.
            const refreshAfterOpen = scmStatusSync.invalidateFromMutationAndAwait(fixture.scope);
            await act(async () => firstHead.resolve());
            await vi.waitFor(() => expect(heldHeadPages).toHaveLength(0));
            await flushHookEffects({ cycles: 20 });
            expect(fixture.storage.getState().getWorkspaceScmSnapshot(fixture.scope)?.entries.map(entry => entry.path)).toEqual(['src/0.txt']);

            // This refresh shares the next queue cycle with the already-admitted file lookup.
            const refreshDuringLookup = scmStatusSync.invalidateFromMutationAndAwait(fixture.scope);
            await act(async () => {
                secondHead.resolve();
                await Promise.all([refreshAfterOpen, refreshDuringLookup, scmStatusSync.getWorkspaceSync(fixture.scope).awaitQueue()]);
            });
            await vi.waitFor(() => {
                const header = screen.findByType(FilePageHeader);
                expect(header.props.statusLabel).toBe(t('detailsSurface.file.statusModified'));
                expect(header.props.modes.map((mode: { id: string }) => mode.id)).toEqual(expect.arrayContaining(['view', 'changes']));
            });
            expect(fixture.storage.getState().getWorkspaceScmSnapshot(fixture.scope)?.entriesPage).toEqual({ totalFiles: 2, nextCursor: 1 });
            const pages = fixture.requests.filter(request => request.method === RPC_METHODS.SCM_STATUS_SNAPSHOT)
                .map(request => request.payload as ScmStatusSnapshotRequest).filter(request => !request.detail);
            expect(pages).toContainEqual(expect.objectContaining({ entriesPage: { limit: 1, path: 'src/a.txt' } }));
            expect(pages.every(request => request.entriesPage?.limit === 1)).toBe(true);
        } finally {
            firstHead.resolve();
            secondHead.resolve();
        }
    });

    it('opens a repository-relative captured file under its retained base when the Session cwd is nested', async () => {
        const metadata = fixture.session.metadata;
        if (!metadata) throw new Error('The nested Session fixture must have workspace metadata');
        fixture.storage.getState().applySessions([{ ...fixture.session, metadata: { ...metadata, path: '/repo/nested' } }]);
        const { WorkspaceFileOpenInputSchema } = await import('@happier-dev/protocol/actions/workspaceActionFamily');
        const { buildWorkspaceFileLink, readWorkspaceFileLinkView } = await import('@/utils/url/sessionFileDeepLink');
        const { parseSessionPaneUrlState, createSessionPaneDetailsTab } = await import('@/components/sessions/panes/url/sessionPaneUrlState');
        const { WorkspaceFileDetailsView } = await import('@/components/workspaces/files/details/WorkspaceFileDetailsView');
        const file = WorkspaceFileOpenInputSchema.parse({ target: { kind: 'session', sessionId: fixture.session.id, serverId: fixture.scope.serverId },
            path: 'nested/a.ts', rootPath: '/repo', view: 'view' });
        const url = new URL(buildWorkspaceFileLink(file), 'https://happier.test');
        const target = parseSessionPaneUrlState(Object.fromEntries(url.searchParams))!.details!;
        const tab = createSessionPaneDetailsTab(target)!;
        const view = readWorkspaceFileLinkView(tab.resource);
        const screen = await fixture.render(<SessionFileDetailsView sessionId={fixture.session.id} serverId={fixture.scope.serverId}
            scopeId="session:nested-open" filePath={file.path} initialView={view} />);
        expect(screen.tree.root.findByType(WorkspaceFileDetailsView).props.scope).toMatchObject({ rootPath: '/repo' });
        await vi.waitFor(() => expect(fixture.requests.some(request => request.method === 'daemon.filesystem.readFile')).toBe(true));
        const reads = fixture.requests.filter(request => request.method === 'daemon.filesystem.readFile');
        expect(reads.map(request => request.payload)).toEqual(expect.arrayContaining([expect.objectContaining({ path: '/repo/nested/a.ts' })]));
        expect(JSON.stringify(reads.map(request => request.payload))).not.toContain('/repo/nested/nested/a.ts');
    });

    it('prepares an image preview from only that file revision, preserving fresh bytes', async () => {
        const { WorkspaceFileDetailsView } = await import('@/components/workspaces/files/details/WorkspaceFileDetailsView');
        const { FileViewerBody } = await import('@/components/workspaces/files/file/FileViewerBody');
        const marker = 'fileopen-unrelated-image-path';
        const imageEntry = { ...snapshot(1).entries[0]!, path: 'asset.png', stats: { ...snapshot(1).entries[0]!.stats, isBinary: true } };
        const largeSnapshot = fileViewSnapshot({ entries: [imageEntry, ...Array.from({ length: 2_000 }, (_, index) => ({
            ...imageEntry, path: `${marker}/${index}.txt`,
        }))] });
        fixture.setSnapshot(largeSnapshot);
        const stringify = JSON.stringify;
        let serializedUnrelatedPathCharacters = 0;
        const serialization = vi.spyOn(JSON, 'stringify').mockImplementation((...args) => {
            const value: unknown = args[0];
            if (Array.isArray(value)) for (const entry of value) {
                if (typeof entry === 'string' && entry.includes(marker)) serializedUnrelatedPathCharacters += entry.length;
            }
            return Reflect.apply(stringify, JSON, args);
        });
        try {
            const screen = await fixture.render(<WorkspaceFileDetailsView scope={fixture.scope} scopeId="project:fileopen-image-cost"
                filePath="asset.png" initialView={{ view: 'view' }} />);
            await vi.waitFor(() => expect(screen.tree.root.findByType(FileViewerBody).props.source.enabled).toBe(true));
            await vi.waitFor(() => expect(transfer.prepares).toHaveLength(1));
            expect(fixture.requests.filter(request => request.method === RPC_METHODS.DAEMON_FILESYSTEM_DOWNLOAD)).toHaveLength(1);
            expect(serializedUnrelatedPathCharacters).toBe(0);
            await act(async () => {
                transfer.setPayload(new TextEncoder().encode('updatedimage'), 'asset.png');
                fixture.setSnapshot({ ...largeSnapshot, fetchedAt: 2, entries: [{ ...imageEntry,
                    stats: { ...imageEntry.stats, pendingAdded: 0 } }, ...largeSnapshot.entries.slice(1)] });
            });
            await flushHookEffects({ cycles: 20 });
            await vi.waitFor(() => expect(transfer.prepares).toHaveLength(2));
            expect(fixture.requests.filter(request => request.method === RPC_METHODS.DAEMON_FILESYSTEM_DOWNLOAD)).toHaveLength(2);
            expect(serializedUnrelatedPathCharacters).toBe(0);
        } finally { serialization.mockRestore(); }
    });

    it('opens a changed file in Changes when no launch view was requested', async () => {
        const { WorkspaceFileDetailsView } = await import('@/components/workspaces/files/details/WorkspaceFileDetailsView');
        const { FileContentPanel } = await import('@/components/workspaces/files/file/FileContentPanel');
        const screen = await fixture.render(<WorkspaceFileDetailsView scope={fixture.scope} scopeId="project:default-file-view"
            filePath="src/a.txt" />);
        await vi.waitFor(() => expect(screen.tree.root.findByType(FileContentPanel).props.diffContent).toBe(diff(1)));
        expect(transfer.prepares).toHaveLength(0);
    });

    it('opens a text file without constructing a repository-sized media preview identity', async () => {
        const { WorkspaceFileDetailsView } = await import('@/components/workspaces/files/details/WorkspaceFileDetailsView');
        const { FileContentPanel } = await import('@/components/workspaces/files/file/FileContentPanel');
        const marker = 'fileopen-text-page-cost';
        const largeSnapshot = fileViewSnapshot({ entries: [...snapshot(1).entries, ...Array.from({ length: 2_000 }, (_, index) => ({
            ...snapshot(1).entries[0]!, path: `${marker}/${index}.txt`,
        }))] });
        fixture.setSnapshot(largeSnapshot);
        const stringify = JSON.stringify;
        let serializedMediaRevisionCharacters = 0;
        const serialization = vi.spyOn(JSON, 'stringify').mockImplementation((...args) => {
            const value: unknown = args[0];
            if (Array.isArray(value) && value[0] === 'src/a.txt' && typeof value[2] === 'string' && value[2].includes(marker)) {
                serializedMediaRevisionCharacters += value[2].length;
            }
            return Reflect.apply(stringify, JSON, args);
        });
        try {
            const screen = await fixture.render(<WorkspaceFileDetailsView scope={fixture.scope} scopeId="project:fileopen-cost"
                filePath="src/a.txt" initialView={{ view: 'changes' }} />);
            await vi.waitFor(() => expect(screen.tree.root.findByType(FileContentPanel).props.diffContent).toBe(diff(1)));
            expect(serializedMediaRevisionCharacters).toBe(0);
            await act(async () => {
                diffVersion = 2;
                fixture.setSnapshot({ ...largeSnapshot, fetchedAt: 2, entries: largeSnapshot.entries.map((entry, index) => index === 0
                    ? { ...entry, stats: { ...entry.stats, pendingAdded: 0 } } : entry) });
            });
            await flushHookEffects({ cycles: 20 });
            await vi.waitFor(() => expect(screen.tree.root.findByType(FileContentPanel).props.diffContent).toBe(diff(2)));
            expect(serializedMediaRevisionCharacters).toBe(0);
        } finally { serialization.mockRestore(); }
    });

    it('refreshes diff content in-place when SCM entry fingerprint changes', async () => {
        const { WorkspaceFileDetailsView } = await import('@/components/workspaces/files/details/WorkspaceFileDetailsView');
        const { FileContentPanel } = await import('@/components/workspaces/files/file/FileContentPanel');
        const { FileLoadingState } = await import('@/components/workspaces/files/file/FileScreenState');
        // This contract is the live Uncommitted diff. Session-scope Changes uses a captured comparison.
        const screen = await fixture.render(<WorkspaceFileDetailsView scope={fixture.scope} scopeId="project:scm-refresh"
            filePath="src/a.txt" initialView={{ view: 'changes' }} />);
        await vi.waitFor(() => expect(screen.tree.root.findByType(FileContentPanel).props.diffContent).toBe(diff(1)));
        await act(async () => {
            diffVersion = 2;
            fixture.setSnapshot(snapshot(0));
        });
        await flushHookEffects({ cycles: 20 });
        expect(fixture.storage.getState().getWorkspaceScmSnapshot(fixture.scope)?.entries[0]?.stats.pendingAdded).toBe(0);
        expect(screen.tree.root.findAllByType(FileContentPanel)).toHaveLength(1);
        await vi.waitFor(() => expect(screen.tree.root.findByType(FileContentPanel).props.diffContent).toBe(diff(2)));
        expect(screen.tree.root.findAllByType(FileLoadingState)).toHaveLength(0);
    });

    it('keeps an unknown Session origin unresolved across Home focus changes until it is hydrated', async () => {
        const { SessionFileDetailsView } = await import('./SessionFileDetailsView');
        const { WorkspaceFileDetailsView } = await import('@/components/workspaces/files/details/WorkspaceFileDetailsView');
        const { upsertServerProfile } = await import('@/sync/domains/server/serverProfiles');
        const { setActiveServer } = await import('@/sync/domains/server/serverRuntime');
        fixture.storage.setState({ sessions: { s1: { ...fixture.session, serverId: undefined } },
            sessionListRowsByServerId: {}, ordinarySessionListMembershipByServerId: {}, sessionListIndexByServerId: {}, concurrentSessionListCacheByServerId: {} });
        const screen = await fixture.render(<SessionFileDetailsView sessionId="s1" scopeId="session:s1" filePath="src/a.txt" />);
        expect(screen.findByTestId('file-details-scope-unavailable')).not.toBeNull();
        expect(screen.tree.root.findAllByType(WorkspaceFileDetailsView)).toHaveLength(0);
        const secondHome = await upsertServerProfile({ serverUrl: 'https://session-file-views-second.test' });
        await act(async () => {
            await setActiveServer({ serverId: secondHome.id });
            // The focused Home publishes its Machine inventory through the real
            // store, just as Sync does; no fabricated hook subscription is used.
            const machine = fixture.storage.getState().machines.m1!;
            fixture.storage.setState((state) => ({ machineListByServerId: { ...state.machineListByServerId, [secondHome.id]: [machine] } }));
        });
        expect(screen.findByTestId('file-details-scope-unavailable')).not.toBeNull();
        expect(screen.tree.root.findAllByType(WorkspaceFileDetailsView)).toHaveLength(0);
        await act(async () => { fixture.storage.getState().applySessions([fixture.session]); });
        const hydratedScope = screen.tree.root.findByType(WorkspaceFileDetailsView).props.scope;
        expect(hydratedScope).toMatchObject(fixture.scope);
    });

    it('shows a file loading while its Session is being read, and opens it once the Session is there', async () => {
        const { WorkspaceFileDetailsView } = await import('@/components/workspaces/files/details/WorkspaceFileDetailsView');
        const serverId = fixture.scope.serverId;
        fixture.storage.setState((state) => ({ sessions: {}, sessionListRowsByServerId: {}, sessionListIndexByServerId: {},
            ordinarySessionListMembershipByServerId: {}, concurrentSessionListCacheByServerId: {},
            machines: {}, machineListByServerId: { [serverId]: [] },
            machineListStatusByServerId: { ...state.machineListStatusByServerId, [serverId]: 'idle' } }));
        const screen = await fixture.render(<SessionFileDetailsView sessionId="s1" serverId={serverId} scopeId="session:s1" filePath="src/a.txt" />);
        expect(screen.findByTestId('file-details-loading')).not.toBeNull();
        expect(screen.findByTestId('file-details-scope-unavailable')).toBeNull();
        await act(async () => { fixture.storage.getState().applySessions([fixture.session]); });
        expect(screen.findByTestId('file-details-scope-unavailable')).toBeNull();
        expect(screen.tree.root.findByType(WorkspaceFileDetailsView).props.scope).toMatchObject({ rootPath: fixture.scope.rootPath });
    });
});
