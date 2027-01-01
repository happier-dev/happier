import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createDeferred, createMachineFixture, flushHookEffects, standardCleanup } from '@/dev/testkit';
import { createSessionFilesViewFixture, fileViewSnapshot, installSessionFilesViewBoundaries, prepareSessionFilesViewTestkit } from '@/components/sessions/files/views/sessionFilesViewTestkit';
import { createExternalActionAccountHttpBoundary } from '@/dev/testkit/harness/externalActionAccountHttpBoundary';
import { createAccountTokenForTests } from '@/dev/testkit/harness/homeGovernanceHarness';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import { buildScmReviewedMarksKey } from '@happier-dev/protocol/scm';
import { buildReviewUnits, buildScmReviewScopeId } from '@happier-dev/protocol/scm/comparisonOccurrences';
import { encodeBase64StoredJsonContentEnvelope } from '@/sync/encryption/base64StoredJsonContent';

installSessionFilesViewBoundaries({ platformOS: 'android' });
await prepareSessionFilesViewTestkit();
const { useAppPaneScope } = await import('@/components/appShell/panes/hooks/useAppPaneScope');
const { PaneRegionProvider } = await import('@/components/appShell/panes/paneRegionContext');
const { createSessionFileDetailsTab } = await import('@/components/sessions/panes/url/sessionPaneUrlState');
const { createSessionPaneScopeId } = await import('@/components/sessions/panes/sessionPaneScopeId');
const { FileChangesStrip } = await import('../file/changes/FileChangesRegions');
const { FilePageHeader } = await import('../file/FilePageHeader');
const { t } = await import('@/text');
const { scmStatusSync } = await import('@/scm/scmStatusSync');
const { WorkspaceFileDetailsView } = await import('./WorkspaceFileDetailsView');
const { KeyboardShortcutProvider } = await import('@/keyboard/KeyboardShortcutProvider');
const { PluginSurfaceFocusEligibilityProvider } = await import('@/components/ui/presentation/PluginSurfaceFocusEligibility');

// A checkout with many changes (QA-BREADTH B3: 59k changes, 12.1 MB per open): the open file is past the first page.
const totalFiles = 400;
const entry = { previousPath: null, kind: 'modified' as const, includeStatus: '', pendingStatus: 'M',
    hasIncludedDelta: false, hasPendingDelta: true,
    stats: { includedAdded: 0, includedRemoved: 0, pendingAdded: 1, pendingRemoved: 1, isBinary: false } };
const entries = Array.from({ length: totalFiles }, (_, index) => ({ ...entry, path: `src/file-${index}.ts` }));
type StatusPayload = Readonly<{ detail?: string; entriesPage?: Readonly<{ limit: number; cursor?: number; path?: string }> }>;
let fixture: Awaited<ReturnType<typeof createSessionFilesViewFixture>>;
let statusReads: StatusPayload[];
let failedPath: string | null;
let refreshedPath: string | null;
let fileDiff: string;
let reviewedPath: string | null;
let beforeStatusResponse: (() => Promise<void>) | undefined;
const scmPagingMachine = { operationProtocolCapabilitiesRevision: 1,
    operationProtocolCapabilities: { scmStatusSnapshotPaging: { protocolVersions: [1] } } } satisfies Parameters<typeof createMachineFixture>[0];

beforeEach(async () => {
    standardCleanup();
    statusReads = [];
    failedPath = null;
    refreshedPath = null;
    fileDiff = '';
    reviewedPath = null;
    beforeStatusResponse = undefined;
    const read = await createExternalActionAccountHttpBoundary({ serverUrl: 'https://session-file-views.test',
        serverIdentityId: 'srv_scm_row', accountId: 'alice', machineId: 'm1', tokenEpoch: 0,
        // The Machine row the Home serves on refresh carries the daemon's paging capability, as the stored fixture does.
        machine: scmPagingMachine,
        actionId: 'daemon.filesystem.readFile',
        execute: async () => ({ success: true, content: Buffer.from('export const x = 1;\n').toString('base64') }) });
    fixture = await createSessionFilesViewFixture({ serverIdentityId: 'srv_scm_row',
        machine: createMachineFixture({ id: 'm1', ...scmPagingMachine }),
        credentials: { token: createAccountTokenForTests('alice', { currentAccount: true }) },
        request: async (url, init) => {
            const parsed = new URL(String(url));
            if (parsed.pathname === '/v1/machines/m1') return Response.json({ machine: read.machine });
            if (parsed.pathname === '/v1/kv/bulk' && reviewedPath) {
                const scopeId = buildScmReviewScopeId({ repositoryRootPath: fixture.scope.rootPath, source: { kind: 'workingTree' } });
                const key = buildScmReviewedMarksKey(scopeId);
                const { keys } = JSON.parse(String(init?.body)) as { keys: string[] };
                const record = { v: 1 as const, scopeId, reviewedChangeKeys: buildReviewUnits(reviewedPath, undefined, fileDiff).map(unit => unit.key) };
                return Response.json({ values: keys.includes(key)
                    ? [{ key, value: encodeBase64StoredJsonContentEnvelope({ t: 'plain', v: record }), version: 1 }] : [] });
            }
            return await read.handle(parsed, init) ?? new Response('{}', { status: 404 });
        },
        rpc: async (request) => {
            if (request.method === RPC_METHODS.SCM_STATUS_SNAPSHOT) {
                const input = (request.payload ?? {}) as StatusPayload;
                statusReads.push(input);
                await beforeStatusResponse?.();
                const base = fileViewSnapshot({ entries: [] });
                const totals = { ...base.totals, pendingFiles: totalFiles, pendingAdded: totalFiles, pendingRemoved: totalFiles };
                const summary = { changedFiles: totalFiles, includedAdded: 0, includedRemoved: 0, pendingAdded: totalFiles, pendingRemoved: totalFiles };
                if (input.detail) return { success: true, snapshot: { ...base, totals, summary, detail: input.detail } };
                const page = input.entriesPage;
                if (page?.path && page.path === failedPath) {
                    return { success: false, errorCode: 'COMMAND_TIMEOUT', error: 'Snapshot timed out' };
                }
                const cursor = page?.cursor ?? 0;
                const visibleEntries = refreshedPath ? [{ ...entry, path: refreshedPath }, ...entries.slice(1)] : entries;
                const rows = page?.path ? visibleEntries.filter(row => row.path === page.path)
                    : page ? visibleEntries.slice(cursor, cursor + page.limit) : visibleEntries;
                return { success: true, snapshot: { ...base, entries: rows, totals, summary,
                    ...(page ? { entriesPage: { totalFiles, nextCursor: !page.path && cursor + page.limit < totalFiles ? cursor + page.limit : null } } : {}) } };
            }
            if (request.method === RPC_METHODS.SCM_DIFF_FILE) return { success: true, diff: fileDiff };
            return { success: true, exists: true, kind: 'file', sizeBytes: 20 };
        } });
    // The Project header already read the shared counts; the file opens on top of that summary slot.
    fixture.storage.getState().updateWorkspaceScmSnapshot(fixture.scope, { ...fileViewSnapshot(), detail: 'summary',
        summary: { changedFiles: totalFiles, includedAdded: 0, includedRemoved: 0, pendingAdded: totalFiles, pendingRemoved: totalFiles } });
});
afterEach(async () => { standardCleanup(); await fixture?.dispose(); });

function render(filePath: string) {
    return <PluginSurfaceFocusEligibilityProvider active><KeyboardShortcutProvider handlers={{}}>
        <WorkspaceFileDetailsView scopeId="project:scm-row" scope={fixture.scope} filePath={filePath} sessionIdForAugmentation={null} />
    </KeyboardShortcutProvider></PluginSurfaceFocusEligibilityProvider>;
}

it('reads the open file\'s own change row, never the checkout\'s whole changed-file list', async () => {
    const filePath = 'src/file-321.ts';
    const screen = await fixture.render(render(filePath));
    try {
        await vi.waitFor(() => expect(statusReads.some(read => read.entriesPage?.path === filePath)).toBe(true));
        await flushHookEffects({ cycles: 20 });
        expect(statusReads.filter(read => !read.detail && !read.entriesPage), 'full changed-file list reads').toHaveLength(0);
        expect(fixture.storage.getState().getWorkspaceScmSnapshot(fixture.scope)?.entries.map(row => row.path)).toContain(filePath);
    } finally { await screen.unmount(); }
});

it('loads the next SCM page when continuing from a directly opened changed file', async () => {
    const filePath = entries[0]!.path;
    fileDiff = 'diff --git a/src/file-0.ts b/src/file-0.ts\n--- a/src/file-0.ts\n+++ b/src/file-0.ts\n@@ -1 +1 @@\n-old\n+new\n';
    reviewedPath = filePath;
    const scopeId = createSessionPaneScopeId(fixture.session.id, fixture.scope.serverId);
    const changesScope = { kind: 'workingTree' } as const;
    const destination = createSessionFileDetailsTab({ path: entries[1]!.path, view: 'changes', changesScope })!;
    let pane!: ReturnType<typeof useAppPaneScope>;
    function Scene() {
        pane = useAppPaneScope(scopeId);
        return <PaneRegionProvider region="details">
            <WorkspaceFileDetailsView scopeId={scopeId} scope={fixture.scope} filePath={filePath}
                sessionIdForAugmentation={fixture.session.id} initialView={{ view: 'changes' }} />
        </PaneRegionProvider>;
    }
    const screen = await fixture.render(<PluginSurfaceFocusEligibilityProvider active><KeyboardShortcutProvider handlers={{}}>
        <Scene />
    </KeyboardShortcutProvider></PluginSurfaceFocusEligibilityProvider>);
    try {
        await act(async () => { pane.openDetailsTab(createSessionFileDetailsTab({ path: filePath, view: 'changes', changesScope })!, { present: false }); });
        await vi.waitFor(() => expect(fixture.storage.getState().getWorkspaceScmSnapshot(fixture.scope)?.entriesPage?.nextCursor).toBe(1));
        const getStrip = () => screen.findByType(FileChangesStrip).props.review.controller.strip;
        await vi.waitFor(() => expect(getStrip().fileComplete).toBe(true));
        expect(getStrip().canLoadNextFile).toBe(true);
        const nextId = screen.findByTestId('review-bar-next-file') ? 'review-bar-next-file' : 'review-strip-next-file';
        expect(screen.findByTestId(nextId)).toBeTruthy();
        expect(statusReads.some(read => (read.entriesPage?.cursor ?? 0) > 0)).toBe(false);
        await screen.pressByTestIdAsync(nextId);
        await vi.waitFor(() => expect(pane.scopeState?.details.tabs.map(tab => tab.key)).toContain(destination.key));
        expect(statusReads.filter(read => !read.detail && !read.entriesPage)).toHaveLength(0);
    } finally { await screen.unmount(); }
});

it('asks once for an unchanged file\'s row and settles', async () => {
    const filePath = 'src/unchanged.ts';
    const screen = await fixture.render(render(filePath));
    try {
        await vi.waitFor(() => expect(statusReads.some(read => read.entriesPage?.path === filePath)).toBe(true));
        await flushHookEffects({ cycles: 30 });
        expect(statusReads.filter(read => read.entriesPage?.path === filePath)).toHaveLength(1);
        expect(statusReads.filter(read => !read.detail && !read.entriesPage)).toHaveLength(0);
        expect(screen.findByType(FilePageHeader).props.summaryFacts).toContain(t('detailsSurface.file.noChanges'));
    } finally { await screen.unmount(); }
});

it('keeps No changes hidden after a failed lookup and accepts a same-count checkout refresh', async () => {
    const filePath = 'src/recovering.ts';
    failedPath = filePath;
    const screen = await fixture.render(render(filePath));
    try {
        await vi.waitFor(() => expect(statusReads.some(read => read.entriesPage?.path === filePath)).toBe(true));
        await flushHookEffects({ cycles: 30 });
        const facts = () => (screen.findByType(FilePageHeader).props.summaryFacts ?? []) as readonly string[];
        expect(facts()).toContain(t('detailsSurface.file.lines', { count: 1 }));
        expect(facts()).not.toContain(t('detailsSurface.file.noChanges'));
        expect(statusReads.filter(read => read.entriesPage?.path === filePath)).toHaveLength(1);
        failedPath = null;
        refreshedPath = filePath;
        await scmStatusSync.invalidateFromUserAndAwait(fixture.scope);
        await vi.waitFor(() => expect(fixture.storage.getState().getWorkspaceScmSnapshot(fixture.scope)?.entries)
            .toContainEqual(expect.objectContaining({ path: filePath })));
        expect(facts()).not.toContain(t('detailsSurface.file.noChanges'));
    } finally { await screen.unmount(); }
});

it('uses a file row from the checkout refresh instead of issuing its queued exact lookup', async () => {
    const filePath = 'src/superseded.ts';
    const held = fixture.storage.getState().getWorkspaceScmSnapshot(fixture.scope)!;
    fixture.storage.getState().updateWorkspaceScmSnapshot(fixture.scope, {
        ...held, detail: undefined, entries: entries.slice(0, 1),
        entriesPage: { totalFiles, nextCursor: 1 },
        totals: { ...held.totals, pendingFiles: totalFiles, pendingAdded: totalFiles, pendingRemoved: totalFiles },
    });
    const firstRead = createDeferred<void>();
    const finishFirstRead = createDeferred<void>();
    beforeStatusResponse = () => {
        beforeStatusResponse = undefined;
        firstRead.resolve();
        return finishFirstRead.promise;
    };
    const refreshing = scmStatusSync.invalidateFromUserAndAwait(fixture.scope);
    await firstRead.promise;
    const screen = await fixture.render(render(filePath));
    try {
        await flushHookEffects({ cycles: 30 });
        expect(scmStatusSync.getSync(fixture.session.id, fixture.scope.serverId)).toBe(scmStatusSync.getWorkspaceSync(fixture.scope));
        refreshedPath = filePath;
        scmStatusSync.invalidateFromMutation(fixture.session.id, fixture.scope.serverId);
        finishFirstRead.resolve();
        await refreshing;
        await vi.waitFor(() => {
            const header = screen.findByType(FilePageHeader);
            expect(header.props.statusLabel).toBe(t('detailsSurface.file.statusModified'));
            expect(header.props.modes.map((mode: { id: string }) => mode.id)).toContain('changes');
        });
        await scmStatusSync.getWorkspaceSync(fixture.scope).awaitQueue();

        expect(statusReads.filter(read => read.entriesPage?.path === filePath)).toHaveLength(0);
        expect(screen.findByType(FilePageHeader).props.summaryFacts ?? []).not.toContain(t('detailsSurface.file.noChanges'));
    } finally {
        finishFirstRead.resolve();
        await screen.unmount();
    }
});
