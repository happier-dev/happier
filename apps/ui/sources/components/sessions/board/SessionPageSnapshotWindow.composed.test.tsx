import * as React from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { artifactHtmlBundleFromBodyV1 } from '@happier-dev/protocol/artifacts/artifactHtmlV1';
import { decodePlainArtifactStoredContent } from '@happier-dev/protocol/storage/artifactStoredContent';
import { SessionSurfaceItemV1Schema } from '@happier-dev/protocol/sessions/board';

import { flushHookEffects, renderScreen, standardCleanup } from '@/dev/testkit';
import { createSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { createPlainArtifactHomeFixture } from '@/dev/testkit/harness/artifactStoreBoundary';
import { installHostedHtmlSandbox } from '@/dev/testkit/harness/hostedHtmlSandbox';
import { getStorage } from '@/sync/domains/state/storage';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());

import type { CustomModalChromeConfig } from '@/modal/types';
import { projectSessionBoard } from '@/sync/domains/session/board';
import { SessionBoardSurface } from './SessionBoardSurface';
import { useSessionBoardController } from './useSessionBoardController';
import { SessionPageSnapshotWindow, type SessionPageSnapshotInput } from './SessionPageSnapshotWindow';

const ignore = () => {};

/** The card frame draws the footer the window publishes. */
function SnapshotWindow(props: SessionPageSnapshotInput & Readonly<{ onClose: () => void }>) {
    const [chrome, setChrome] = React.useState<CustomModalChromeConfig | null>(null);
    return <><SessionPageSnapshotWindow {...props} setChrome={setChrome} onOpen={ignore} />{chrome?.kind === 'card' ? chrome.footer : null}</>;
}

afterEach(() => { vi.unstubAllGlobals(); return standardCleanup(); });

const item = SessionSurfaceItemV1Schema.parse({
    v: 1, title: 'Stock list', destination: 'board',
    source: { kind: 'hostedHtml', source: artifactHtmlBundleFromBodyV1('<h1>Stock</h1>') },
    frame: 'card', height: { mode: 'auto', fallback: 'regular' },
});

it('shows both forms of the page as it was when the window opened, then keeps exactly that copy', async () => {
    const sandbox = installHostedHtmlSandbox();
    const home = await createPlainArtifactHomeFixture('https://page-snapshot.test', { accountId: 'keeper', currentAccount: true });
    try {
        getStorage().setState({ sessions: { lead: createSessionFixture({ id: 'lead', serverId: home.home.id }) } });
        let left = 2;
        const onClose = vi.fn();
        const panel = (revision: string) => <SnapshotWindow account={{ serverId: home.home.id, accountId: 'keeper' }}
            sessionId="lead" itemId="stock" revision={revision} item={item} onClose={onClose}
            readPage={async () => ({ ok: true, unavailablePlaces: 0,
                html: `<h1>Stock</h1><p>${left} bags left</p><a href="https://shop.example.test/clay">Clay shop</a>` })} />;
        const screen = await renderScreen(panel('r1'), sandbox.renderOptions);
        await flushHookEffects({ cycles: 4 });
        expect((await sandbox.open(screen.root, 'page-snapshot.frame')).received.html).toContain('2 bags left');

        // The page goes on while the person looks: the copy must not move under them.
        left = 1;
        await screen.update(panel('r2'));
        await screen.pressByTestIdAsync('page-snapshot.form:words');
        expect(screen.getTextContent()).toContain('2 bags left');
        expect(screen.getTextContent()).toContain('https://shop.example.test/clay');

        await screen.pressByTestIdAsync('page-snapshot.post');
        await vi.waitFor(() => expect(onClose).toHaveBeenCalledOnce());
        const [row] = home.boundary.list();
        expect(decodePlainArtifactStoredContent(row!.header)).toMatchObject({ title: 'Stock list',
            returned: { by: { kind: 'account', id: 'keeper', sessionId: 'lead' }, source: { itemId: 'stock', revision: 'r1' } } });
        const { body } = decodePlainArtifactStoredContent(row!.body!) as { body: string };
        const keptPage = JSON.parse(body) as { files: Record<string, { contentBase64: string }> };
        expect(atob(keptPage.files['index.html']!.contentBase64)).toContain('2 bags left');
    } finally { await home.dispose(); }
});

it('shows the newest snapshot under the live page that is open by itself, and says when the page was written since', async () => {
    const sandbox = installHostedHtmlSandbox();
    const home = await createPlainArtifactHomeFixture('https://page-snapshot-under.test', { accountId: 'keeper', currentAccount: true });
    try {
        getStorage().setState({ sessions: { lead: createSessionFixture({ id: 'lead', serverId: home.home.id }) } });
        const post = async (itemId: string, revision: string) => {
            const onClose = vi.fn();
            const screen = await renderScreen(<SnapshotWindow account={{ serverId: home.home.id, accountId: 'keeper' }}
                sessionId="lead" itemId={itemId} revision={revision} item={item} onClose={onClose}
                readPage={async () => ({ ok: true, unavailablePlaces: 0, html: '<h1>Stock</h1>' })} />, sandbox.renderOptions);
            await flushHookEffects({ cycles: 4 });
            await screen.pressByTestIdAsync('page-snapshot.post');
            await vi.waitFor(() => expect(onClose).toHaveBeenCalledOnce());
            await screen.unmount();
        };
        await post('stock', 'r1');
        await post('another-page', 'r2');

        const board = (revision: string) => projectSessionBoard({
            layout: { revision: 'l1', outcome: { status: 'ready', value: { v: 1, tabs: [{ id: 'overview', title: 'Overview', items: [{ itemId: 'stock', width: 'full' }] }] } } },
            items: new Map([['stock', { revision, outcome: { status: 'ready' as const, value: item } }]]),
            capabilities: { readTranscript: true, editSessionRecords: false },
            freshness: 'fresh', reachability: 'reachable', loading: 'idle', incomplete: false,
        });
        function Page({ revision, alone }: Readonly<{ revision: string; alone: boolean }>) {
            const snapshot = React.useMemo(() => board(revision), [revision]);
            const controller = useSessionBoardController({ sessionId: 'lead', serverId: home.home.id, actions: null,
                binding: { status: 'ready', snapshot, refresh: () => {} } });
            return <SessionBoardSurface sessionId="lead" serverId={home.home.id} controller={controller} host="details" density="full" layout="grid"
                {...(alone ? { focusedItemId: 'stock' } : {})} />;
        }
        const screen = await renderScreen(<Page revision="r1" alone />, sandbox.renderOptions);
        await vi.waitFor(() => expect(screen.findByTestId('page-snapshot-card')).not.toBeNull());
        expect(screen.findAllByTestId('page-snapshot-card:fact')).toEqual([]);
        await screen.update(<Page revision="r2" alone />);
        expect(screen.getTextContent()).toContain('This page has changed since');

        // Beside other cards it would only repeat itself.
        await screen.update(<Page revision="r2" alone={false} />);
        await flushHookEffects({ cycles: 4 });
        expect(screen.findByTestId('page-snapshot-card')).toBeNull();
    } finally { await home.dispose(); }
});

it('shows the Home refusal when a live page is waiting for its Home', async () => {
    const home = await createPlainArtifactHomeFixture('https://page-snapshot-awaits-home.test', { accountId: 'keeper', currentAccount: true });
    try {
        const screen = await renderScreen(<SnapshotWindow account={{ serverId: home.home.id, accountId: 'keeper' }}
            sessionId="lead" itemId="stock" revision="r1" item={item} onClose={() => {}}
            readPage={async () => ({ ok: false, code: 'home_unreachable' })} />);
        await flushHookEffects({ cycles: 4 });
        expect(screen.getTextContent()).toContain("Can't reach this Home");
        expect(screen.findByTestId('page-snapshot.post')?.props.disabled).toBe(true);
        expect(home.boundary.list()).toEqual([]);
    } finally { await home.dispose(); }
});
