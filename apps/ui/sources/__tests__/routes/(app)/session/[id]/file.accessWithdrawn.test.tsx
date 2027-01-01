import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { createDeferred, standardCleanup } from '@/dev/testkit';
import { createPlainSessionByIdResponseFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { createSessionReadBatchFetchBoundary } from '@/dev/testkit/harness/sessionReadBatchHttpBoundary';
import { createSessionFileNativeTransferBoundary } from '@/components/sessions/files/sessionFileNativeTransferTestkit';
import { createSessionFilesViewFixture, fileViewSnapshot, installSessionFilesViewBoundaries, prepareSessionFilesViewTestkit } from '@/components/sessions/files/views/sessionFilesViewTestkit';

const params: Record<string, string> = { id: 's1', path: 'letter.dat' };
const viewport = { width: 390, height: 844, scale: 1, fontScale: 1 };
installSessionFilesViewBoundaries({ platformOS: 'web', reactNativeOverrides: { useWindowDimensions: () => viewport } });
vi.doMock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock({ params: () => params }).module);
await prepareSessionFilesViewTestkit();

let fixture: Awaited<ReturnType<typeof createSessionFilesViewFixture>>;
/** The Home's answer about the Session once it was withdrawn; until then it still hands the Session out. */
let refusal: ReturnType<typeof createDeferred<Response>> | null = null;
beforeEach(async () => {
    standardCleanup();
    refusal = null;
    const transfer = createSessionFileNativeTransferBoundary({ bytes: new Uint8Array([0, 1, 0, 2]), name: params.path! });
    const readSession = createSessionReadBatchFetchBoundary(async () =>
        refusal?.promise ?? Response.json(createPlainSessionByIdResponseFixture(fixture.session)));
    fixture = await createSessionFilesViewFixture({
        serverIdentityId: 'srv_file_withdrawn',
        machineCarrierOrigin: transfer.origin,
        request: async (url, init) => new URL(String(url)).pathname === '/v2/sessions/read-batch'
            ? readSession(url, init) : transfer.request(url, init),
        rpc: request => request.method === 'statFile'
            ? { success: true, exists: true, kind: 'file', sizeBytes: 4 }
            : request.method === 'scm.diff.file' ? { success: true, diff: '' } : transfer.rpc(request),
    });
    fixture.setSnapshot(fileViewSnapshot());
    params.serverId = fixture.home.id;
});
afterEach(async () => { standardCleanup(); await fixture?.dispose(); });

it("doesn't show a file again whose Session was withdrawn while the page was hidden, before the Home has answered", async () => {
    const { FileScreen } = await import('@/app/(app)/session/[id]/file');
    const { RetainedPanelSurface } = await import('@/components/ui/panels/RetainedPanelSurface');
    const { FileViewerBody } = await import('@/components/workspaces/files/file/FileViewerBody');
    const page = (shown: boolean) => fixture.wrap(<RetainedPanelSurface isActive={shown} suspendWhenHidden><FileScreen /></RetainedPanelSurface>);
    const screen = await fixture.render(<></>);
    await screen.update(page(true));
    await vi.waitFor(async () => { await act(async () => {}); expect(screen.findAllByType(FileViewerBody)).toHaveLength(1); });
    await screen.update(page(false));

    refusal = createDeferred<Response>();
    await act(async () => { fixture.receiveUpdate({ t: 'session-share-revoked', sessionId: 's1', shareId: 'share-1' }); });
    await vi.waitFor(() => expect(fixture.storage.getState().sessions.s1).toBeUndefined());
    await screen.update(page(true));
    expect(screen.findAllByType(FileViewerBody)).toHaveLength(0);

    await act(async () => { refusal!.resolve(Response.json({ error: 'Session not found' }, { status: 404 })); });
    await vi.waitFor(async () => { await act(async () => {}); expect(screen.findByTestId('session-invalid-link')).not.toBeNull(); });
    await screen.unmount();
});
