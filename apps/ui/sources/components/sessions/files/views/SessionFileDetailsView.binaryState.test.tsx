import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { standardCleanup } from '@/dev/testkit';
import { createSessionFilesViewFixture, fileViewSnapshot, installSessionFilesViewBoundaries, prepareSessionFilesViewTestkit } from './sessionFilesViewTestkit';
import { createSessionFileNativeTransferBoundary } from '../sessionFileNativeTransferTestkit';
import { getActionSpec } from '@happier-dev/protocol/actions/actionSpecs';

installSessionFilesViewBoundaries({ confirmResult: true });
let fixture: Awaited<ReturnType<typeof createSessionFilesViewFixture>>;
let transfer: ReturnType<typeof createSessionFileNativeTransferBoundary>;
const filePath = 'bin.dat';
const accountId = 'alice';

// Load the real shared graph at collection, outside the File journey's operation budget.
await prepareSessionFilesViewTestkit();
beforeEach(async () => {
    standardCleanup();
    transfer = createSessionFileNativeTransferBoundary({ bytes: new Uint8Array([0, 1, 0, 2]), name: filePath });
    fixture = await createSessionFilesViewFixture({
        accountId,
        serverIdentityId: 'srv_binary_file_details',
        machineCarrierOrigin: transfer.origin,
        request: transfer.request,
        rpc: (request) => request.method === 'statFile'
            ? { success: true, exists: true, kind: 'file', sizeBytes: 4 }
            : request.method === 'scm.diff.file' ? { success: true, diff: '' } : transfer.rpc(request),
    });
    fixture.setSnapshot(fileViewSnapshot({ entries: [{
        path: filePath, kind: 'modified', includeStatus: 'unmodified', pendingStatus: 'modified',
        hasIncludedDelta: false, hasPendingDelta: true, previousPath: null,
        stats: { pendingAdded: 1, pendingRemoved: 1, includedAdded: 0, includedRemoved: 0, isBinary: true },
    }] }));
});
afterEach(async () => { standardCleanup(); await fixture?.dispose(); });

/** The page's `⋯` (one item list, `fileMenus.ts`): what it offers and choosing one. */
function fileMenu(screen: { tree: { root: { findAll: (predicate: (node: any) => boolean) => any[] } } }) {
    return screen.tree.root.findAll((node: any) => node.props?.testID === 'file-details-header.menu' && Array.isArray(node.props?.items))[0];
}

describe('SessionFileDetailsView (binary)', () => {
    it.each(['shared.txt', 'shared.sqlite'])('shows denied file access to %s for a Session-only recipient', async filePath => {
        const { t } = await import('@/text');
        const { createSessionAccessFixture } = await import('@/dev/testkit/fixtures/sessionFixtures');
        const { SurfaceStateCard } = await import('@/components/ui/surfaces/SurfaceStateCard');
        const { SessionFileDetailsView } = await import('./SessionFileDetailsView');
        fixture.storage.getState().applySessions([{
            ...fixture.session,
            metadataLayoutVersion: 1,
            metadata: null,
            ownerMetadataView: null,
            computerMachineBinding: null,
            access: { ...createSessionAccessFixture('edit'), sources: [{ kind: 'direct', shareId: 'session-share' }] },
        }]);
        const screen = await fixture.render(<SessionFileDetailsView serverId={fixture.home.id} sessionId="s1"
            scopeId="session:s1" filePath={filePath} />);
        expect(screen.findByType(SurfaceStateCard).props).toMatchObject({
            kind: 'denied', reason: t('errors.permissionDenied'),
        });
        expect(fixture.requests).toEqual([]);
    });

    it('keeps the daemon-unreachable state for the owner when the computer is offline', async () => {
        const { t } = await import('@/text');
        const { publishMachineInventoryForTest } = await import('@/dev/testkit/harness/machinePresence');
        const { installTransferProjection } = await import('../sessionFileTransferTestkit');
        const { SurfaceStateCard } = await import('@/components/ui/surfaces/SurfaceStateCard');
        const { SessionFileDetailsView } = await import('./SessionFileDetailsView');
        const machine = { ...fixture.storage.getState().machines[fixture.scope.machineId]!, active: false };
        installTransferProjection({ serverId: fixture.scope.serverId, accountId, session: fixture.session, machine });
        await publishMachineInventoryForTest({ serverId: fixture.scope.serverId, accountId }, [machine]);
        const screen = await fixture.render(<SessionFileDetailsView serverId={fixture.home.id} sessionId="s1"
            scopeId="session:s1" filePath={filePath} />);
        expect(screen.findByType(SurfaceStateCard).props).toMatchObject({
            kind: 'unavailable', reason: t('errors.daemonUnavailableBody'),
        });
        expect(fixture.requests).toEqual([]);
    });

    it('waits for the computer before reading a cold Project file', async () => {
        const { publishMachineInventoryForTest } = await import('@/dev/testkit/harness/machinePresence');
        const { installTransferProjection } = await import('../sessionFileTransferTestkit');
        const { FileViewerBody } = await import('@/components/workspaces/files/file/FileViewerBody');
        const { WorkspaceFileDetailsView } = await import('@/components/workspaces/files/details/WorkspaceFileDetailsView');
        const machine = fixture.storage.getState().machines[fixture.scope.machineId]!;
        const offline = { ...machine, active: false };
        const address = { serverId: fixture.scope.serverId, accountId };
        installTransferProjection({ ...address, session: fixture.session, machine: offline });
        await publishMachineInventoryForTest(address, [offline]);
        const screen = await fixture.render(<WorkspaceFileDetailsView scopeId="project:offline-file"
            scope={fixture.scope} targetKind="project" filePath={filePath} sessionIdForAugmentation={null} initialView={{ view: 'view' }} />);
        try {
            expect(screen.findByTestId('file-details-unreachable')).not.toBeNull();
            expect(fixture.requests).toEqual([]);

            await act(async () => { await publishMachineInventoryForTest(address, [{ ...machine, active: true, activeAt: Date.now() }]); });
            await vi.waitFor(() => expect(fixture.requests).toEqual(expect.arrayContaining([expect.objectContaining({ method: 'statFile' })])));
            await vi.waitFor(() => expect(screen.findAllByType(FileViewerBody)).toHaveLength(1));
        } finally {
            await screen.unmount();
        }
    });

    it.each(['its computer counts as offline', 'its own details are read again'])('keeps the drawn file while for a moment %s', async (gap) => {
        const { publishMachineInventoryForTest } = await import('@/dev/testkit/harness/machinePresence');
        const { FileViewerBody } = await import('@/components/workspaces/files/file/FileViewerBody');
        const { SessionFileDetailsView } = await import('./SessionFileDetailsView');
        const machine = fixture.storage.getState().machines[fixture.scope.machineId]!;
        const session = fixture.storage.getState().sessions.s1!;
        const page = (path: string) => <SessionFileDetailsView serverId={fixture.home.id} sessionId="s1" scopeId="session:s1" filePath={path} />;
        const screen = await fixture.render(page(filePath));
        await vi.waitFor(() => expect(screen.findAllByType(FileViewerBody)).toHaveLength(1));
        const drawn = screen.findByType(FileViewerBody).instance ?? screen.findByTestId('file-action-toolbar');
        const setGap = (open: boolean) => act(async () => {
            if (gap.includes('computer')) await publishMachineInventoryForTest({ serverId: fixture.scope.serverId, accountId }, [{ ...machine, active: !open }]);
            else fixture.storage.getState().applySessions([open ? { ...session, metadataLayoutVersion: 1, metadata: null, ownerMetadataView: null } : session]);
        });
        await setGap(true);
        expect(screen.findByTestId('file-details-scope-unavailable')).toBeNull();
        expect(screen.findAllByType(FileViewerBody)).toHaveLength(1);
        await setGap(false);
        expect(screen.findByType(FileViewerBody).instance ?? screen.findByTestId('file-action-toolbar')).toBe(drawn);
    });

    it('takes the file away once the Session may no longer read it', async () => {
        const { createSessionAccessFixture } = await import('@/dev/testkit/fixtures/sessionFixtures');
        const { FileViewerBody } = await import('@/components/workspaces/files/file/FileViewerBody');
        const { SessionFileDetailsView } = await import('./SessionFileDetailsView');
        const screen = await fixture.render(<SessionFileDetailsView serverId={fixture.home.id} sessionId="s1" scopeId="session:s1" filePath={filePath} />);
        await vi.waitFor(() => expect(screen.findAllByType(FileViewerBody)).toHaveLength(1));
        await act(async () => { fixture.storage.getState().applySessions([{ ...fixture.session, metadataLayoutVersion: 1, metadata: null,
            ownerMetadataView: null, computerMachineBinding: null,
            access: { ...createSessionAccessFixture('edit'), sources: [{ kind: 'direct', shareId: 'session-share' }] } }]); });
        expect(screen.findByTestId('file-details-scope-unavailable')).not.toBeNull();
        expect(screen.findAllByType(FileViewerBody)).toHaveLength(0);
    });

    it('keeps the download action available when the workspace scope is available', async () => {
        // A dormant Session still has an exact, reachable Workspace owner.
        fixture.storage.getState().applySessions([{ ...fixture.session, active: false }]);
        const { SessionFileDetailsView } = await import('./SessionFileDetailsView');
        const { FilePageHeader } = await import('@/components/workspaces/files/file/FilePageHeader');
        const screen = await fixture.render(<SessionFileDetailsView serverId={fixture.home.id} sessionId="s1" scopeId="session:s1" filePath={filePath} />);
        await vi.waitFor(() => expect(screen.findByTestId('file-action-toolbar')).not.toBeNull());
        expect(screen.findAllByType(FilePageHeader)).toHaveLength(1);
        expect(fileMenu(screen)?.props.items.map((item: { id: string }) => item.id)).toContain('download');
    });

    it('renders header actions even when file content is binary', async () => {
        const { SessionFileDetailsView } = await import('./SessionFileDetailsView');
        const { FilePageHeader } = await import('@/components/workspaces/files/file/FilePageHeader');
        const { FileViewerBody } = await import('@/components/workspaces/files/file/FileViewerBody');
        const screen = await fixture.render(<SessionFileDetailsView serverId={fixture.home.id} sessionId="s1" scopeId="session:s1" filePath={filePath} />);
        await vi.waitFor(() => expect(screen.findByTestId('file-action-toolbar')).not.toBeNull());
        const toolbar = screen.findAllByType(FilePageHeader);
        expect(toolbar).toHaveLength(1);
        const items = fileMenu(screen)?.props.items.map((item: { id: string }) => item.id) ?? [];
        // A binary file has no wrap; Download stays on the page's one menu. (Discard is P5's comparison arm: it
        // appears once the Session's comparison is captured, which this fixture does not serve.)
        expect(items).not.toContain('wrap');
        expect(items).toContain('download');
        expect(screen.findAllByType(FileViewerBody)).toHaveLength(1);
        expect(screen.findByType(FileViewerBody).props.viewer.kind).toBe('binary');
        await act(async () => { await fileMenu(screen)?.props.onSelect('download'); });
        expect(fixture.requests).toEqual(expect.arrayContaining([expect.objectContaining({
            targetId: 'm1',
            method: getActionSpec('daemon.filesystem.download').bindings?.rpcMethod,
            payload: expect.objectContaining({ rootPath: '/workspace', path: '/workspace/' + filePath, asZip: false }),
        })]));
    });
});
