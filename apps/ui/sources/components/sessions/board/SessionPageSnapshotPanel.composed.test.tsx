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

import { SessionPageSnapshotPanel } from './SessionPageSnapshotPanel';

afterEach(() => { vi.unstubAllGlobals(); return standardCleanup(); });

const item = SessionSurfaceItemV1Schema.parse({
    v: 1, title: 'Stock list', destination: 'board',
    source: { kind: 'hostedHtml', source: artifactHtmlBundleFromBodyV1('<h1>Stock</h1>') },
    frame: 'card', height: { mode: 'auto', fallback: 'regular' },
});

it('shows both forms of the page as it was when the panel opened, then keeps exactly that copy', async () => {
    const sandbox = installHostedHtmlSandbox();
    const home = await createPlainArtifactHomeFixture('https://page-snapshot.test', { accountId: 'keeper', currentAccount: true });
    try {
        getStorage().setState({ sessions: { lead: createSessionFixture({ id: 'lead', serverId: home.home.id }) } });
        let left = 2;
        const onClose = vi.fn();
        const panel = (revision: string) => <SessionPageSnapshotPanel account={{ serverId: home.home.id, accountId: 'keeper' }}
            sessionId="lead" itemId="stock" revision={revision} item={item} onClose={onClose} testID="snapshot"
            readPage={async () => ({ ok: true, unavailablePlaces: 0,
                html: `<h1>Stock</h1><p>${left} bags left</p><a href="https://shop.example.test/clay">Clay shop</a>` })} />;
        const screen = await renderScreen(panel('r1'), sandbox.renderOptions);
        await flushHookEffects({ cycles: 4 });
        expect((await sandbox.open(screen.root, 'snapshot.frame')).received.html).toContain('2 bags left');

        // The page goes on while the person looks: the copy must not move under them.
        left = 1;
        await screen.update(panel('r2'));
        await screen.pressByTestIdAsync('snapshot.form:words');
        expect(screen.getTextContent()).toContain('2 bags left');
        expect(screen.getTextContent()).toContain('https://shop.example.test/clay');

        await screen.pressByTestIdAsync('snapshot.post');
        await vi.waitFor(() => expect(onClose).toHaveBeenCalledOnce());
        const [row] = home.boundary.list();
        expect(decodePlainArtifactStoredContent(row!.header)).toMatchObject({ title: 'Stock list',
            returned: { by: { kind: 'account', id: 'keeper', sessionId: 'lead' }, source: { itemId: 'stock', revision: 'r1' } } });
        const { body } = decodePlainArtifactStoredContent(row!.body!) as { body: string };
        const keptPage = JSON.parse(body) as { files: Record<string, { contentBase64: string }> };
        expect(atob(keptPage.files['index.html']!.contentBase64)).toContain('2 bags left');
    } finally { await home.dispose(); }
});

it('shows the Home refusal when a live page is waiting for its Home', async () => {
    const home = await createPlainArtifactHomeFixture('https://page-snapshot-awaits-home.test', { accountId: 'keeper', currentAccount: true });
    try {
        const screen = await renderScreen(<SessionPageSnapshotPanel account={{ serverId: home.home.id, accountId: 'keeper' }}
            sessionId="lead" itemId="stock" revision="r1" item={item} onClose={() => {}} testID="snapshot"
            readPage={async () => ({ ok: false, code: 'home_unreachable' })} />);
        await flushHookEffects({ cycles: 4 });
        expect(screen.getTextContent()).toContain("Can't reach this Home");
        expect(screen.findByTestId('snapshot.post')?.props.disabled).toBe(true);
        expect(home.boundary.list()).toEqual([]);
    } finally { await home.dispose(); }
});
