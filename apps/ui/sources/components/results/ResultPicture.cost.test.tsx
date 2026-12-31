import * as React from 'react';
import { Platform, View } from 'react-native';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ARTIFACT_PLAIN_DATA_KEY_MARKER, encodePlainArtifactStoredContent } from '@happier-dev/protocol/storage/artifactStoredContent';

import { renderScreen } from '@/dev/testkit';
import { createEmptyAccountBootstrapHttpResponse } from '@/dev/testkit/fixtures/accountBootstrapHttpBoundary';
import { createArtifactReadBatchHttpResponse } from '@/dev/testkit/harness/artifactStoreBoundary';
import { serveActionHomes } from '@/dev/testkit/harness/actionHomesHttpHarness';
import { waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import type { Artifact } from '@/sync/domains/artifacts/artifactTypes';
import { retireActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { getStorage } from '@/sync/domains/state/storage';
import { sync } from '@/sync/sync';

import { ResultPicture } from './ResultPicture';
import { ReturnedEdition } from './ReturnedEdition';
import { ReturnedResults } from './ReturnedResults';

vi.mock('@/text', async () => (await import('@/dev/testkit/mocks/text')).createTextModuleMock());

/** The browser's knowledge of what is on screen. */
const screenOf = new Map<Element, (visible: boolean) => void>();
class ScreenObserver {
    constructor(private readonly notify: (entries: readonly { isIntersecting: boolean }[]) => void) {}
    observe(node: Element) { screenOf.set(node, visible => this.notify([{ isIntersecting: visible }])); }
    disconnect() {}
}

const initialState = getStorage().getState();
const platform = Platform.OS;
let disposeHome: (() => Promise<void>) | undefined;
beforeEach(() => {
    Object.defineProperty(Platform, 'OS', { configurable: true, value: 'web' });
    vi.stubGlobal('IntersectionObserver', ScreenObserver);
});
afterEach(async () => {
    await act(async () => {
        sync?.disconnectServer();
        await disposeHome?.();
        disposeHome = undefined;
        retireActiveServerAccountScopeLifetime();
        getStorage().setState(initialState, true);
    });
    vi.unstubAllGlobals();
    screenOf.clear();
    Object.defineProperty(Platform, 'OS', { configurable: true, value: platform });
});

const OLD_WORDS = 'What version two said';

/** A Home whose notes all have a version 3; the rows show version 2, whose words nobody holds yet. */
async function listOf(count: number) {
    const reads: string[] = [];
    let open = 0;
    let most = 0;
    const served = await serveActionHomes({ homes: [{ key: 'owner', serverUrl: 'https://result-pictures.test', accountId: 'owner', currentAccount: true }],
        route: async request => {
            const id = /^\/v1\/artifacts\/(note-\d+)/u.exec(request.path)?.[1];
            if (!id) {
                const init = { method: request.method, ...(request.body === undefined ? {} : { body: JSON.stringify(request.body) }) };
                return createEmptyAccountBootstrapHttpResponse(request.url.pathname + request.url.search, init) ?? undefined;
            }
            reads.push(request.path);
            most = Math.max(most, ++open);
            await Promise.resolve();
            open -= 1;
            if (request.path.endsWith('/revisions/2')) return Response.json({ bodyVersion: 2,
                body: encodePlainArtifactStoredContent({ body: `${OLD_WORDS} in ${id}` }), createdAt: 2_000, sizeBytes: 10 });
            return Response.json({ id, ownerAccountId: 'owner', access: 'owner', publicAudience: 'none', encryptionMode: 'plain',
                headerVersion: 3, bodyVersion: 3, seq: 3, createdAt: 1, updatedAt: 3_000,
                header: encodePlainArtifactStoredContent({ title: 'Note', mime: 'text/markdown' }),
                body: encodePlainArtifactStoredContent({ body: 'Newest words' }), dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER } satisfies Artifact);
        } });
    disposeHome = served.dispose;
    expect(await sync.awaitBootstrapForegroundAcquisition()).toBe(true);
    const serverId = served.homes.owner!.id;
    const nodes: Element[] = [];
    const screen = await renderScreen(<View>{Array.from({ length: count }, (_, index) =>
        <ResultPicture key={index} icon="file-text" size="regular" entry={{ serverId, artifactId: `note-${index}`, bodyVersion: 2 }} />)}</View>,
        { createNodeMock: () => { const node = {} as Element; nodes.push(node); return node; } });
    const show = (from: number, to: number, visible: boolean) => act(async () => {
        [...screenOf.values()].slice(from, to).forEach(notify => notify(visible));
    });
    const drawn = () => screen.getTextContent().split(OLD_WORDS).length - 1;
    return { screen, reads, show, drawn, most: () => most };
}

describe('ResultPicture', () => {
    it('draws the addressed Home’s retained version and leaves only report facts when that Home refuses', async () => {
        const reads: string[] = [];
        const served = await serveActionHomes({ homes: [
            { key: 'shared', serverUrl: 'https://shared-pictures.test', accountId: 'guest' },
            { key: 'closed', serverUrl: 'https://closed-pictures.test', accountId: 'other-guest' },
            { key: 'focused', serverUrl: 'https://focused-pictures.test', accountId: 'focused-owner', currentAccount: true },
        ], route: request => {
            if (request.path === '/v1/artifacts/note' || request.path === '/v1/artifacts/note/revisions/2') {
                reads.push(`${request.home}:${request.accountId}:${request.path}`);
                if (request.home !== 'shared') return Response.json({ error: 'Artifact not found' }, { status: 404 });
                if (request.path.endsWith('/revisions/2')) return Response.json({ bodyVersion: 2,
                    body: encodePlainArtifactStoredContent({ body: 'Words from the shared edition' }), createdAt: 2_000, sizeBytes: 10 });
                return Response.json({ id: 'note', ownerAccountId: 'shared-owner', access: 'view', publicAudience: 'none', encryptionMode: 'plain',
                    headerVersion: 3, bodyVersion: 3, seq: 3, createdAt: 1, updatedAt: 3_000,
                    header: encodePlainArtifactStoredContent({ title: 'Private stored title', mime: 'text/markdown' }),
                    body: encodePlainArtifactStoredContent({ body: 'Newest words' }), dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER } satisfies Artifact);
            }
            const init = { method: request.method, ...(request.body === undefined ? {} : { body: JSON.stringify(request.body) }) };
            return createEmptyAccountBootstrapHttpResponse(request.url.pathname + request.url.search, init) ?? undefined;
        } });
        disposeHome = served.dispose;
        expect(await sync.awaitBootstrapForegroundAcquisition()).toBe(true);
        const header = { title: 'Focused Home’s title', mime: 'text/markdown', excerpt: 'Focused Home’s private words' };
        getStorage().getState().applyArtifacts([{ id: 'note', title: header.title, header, rawHeader: header,
            bodyVersion: 2, headerVersion: 1, seq: 1, createdAt: 1, updatedAt: 1, isDecrypted: true }]);
        const reference = { kind: 'artifact', artifactId: 'note', bodyVersion: 2, title: 'Title sent in the report', mime: 'text/markdown' } as const;
        const items = [{ key: 'note', testID: 'note-result', reference, onOpen: () => true }];
        const screen = await renderScreen(<View>
            <ReturnedResults serverId={served.homes.shared!.id} testID="shared-report" items={items} />
            <ReturnedResults serverId={served.homes.closed!.id} testID="closed-report" items={items} />
        </View>, { createNodeMock: () => ({}) });
        expect(screen.getTextContent()).not.toContain('Focused Home’s private words');

        await act(async () => { [...screenOf.values()].forEach(notify => notify(true)); });
        const shared = () => screen.getTextContent(screen.findByTestId('shared-report')!);
        const closed = () => screen.getTextContent(screen.findByTestId('closed-report')!);
        await waitForHomeGovernance(() => {
            expect(reads).toContain('closed:other-guest:/v1/artifacts/note');
            expect(shared()).toContain('Words from the shared edition');
        });
        expect(reads.sort()).toEqual(['closed:other-guest:/v1/artifacts/note', 'shared:guest:/v1/artifacts/note', 'shared:guest:/v1/artifacts/note/revisions/2']);
        expect(closed()).toContain('Title sent in the report');
        expect(closed()).toContain('sessionWork.cameBack.kind.document');
        expect(closed()).not.toContain('Words from the shared edition');
        expect(screen.getTextContent()).not.toContain('Newest words');
        expect(screen.getTextContent()).not.toContain('Private stored title');
        await screen.unmount();
    });

    it('says of a copy its Home keeps from the reader that it can’t be opened, and not of one that only failed to load', async () => {
        const reads: string[] = [];
        const served = await serveActionHomes({ homes: [
            { key: 'closed', serverUrl: 'https://closed-copy.test', accountId: 'nora', currentAccount: true },
            { key: 'down', serverUrl: 'https://down-copy.test', accountId: 'tom' },
            { key: 'keyless', serverUrl: 'https://keyless-copy.test', accountId: 'ana' },
        ], route: request => {
            // Ana has access, and the Home-managed storage of her Account holds no key: the Home sends what it is, not what it says.
            if (request.home === 'keyless' && request.path === '/v1/artifacts/copy') return Response.json({ error: 'recipient_key_unavailable', reason: 'plain_account' }, { status: 409 });
            if (request.home === 'keyless' && request.path === '/v1/artifacts/read') return createArtifactReadBatchHttpResponse(request.body, artifactId => ({ artifactId, ok: true,
                artifact: { id: artifactId, ownerAccountId: 'ella', access: 'view', publicAudience: 'none', encryptionMode: 'e2ee', kindHint: 'html',
                    availability: { kind: 'locked', reason: 'encryption_material_unavailable' }, headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1 } }));
            if (request.path.startsWith('/v1/artifacts/copy')) {
                reads.push(request.home);
                return request.home === 'closed' ? Response.json({ error: 'Artifact not found' }, { status: 404 })
                    : Response.json({ error: 'internal' }, { status: 500 });
            }
            const init = { method: request.method, ...(request.body === undefined ? {} : { body: JSON.stringify(request.body) }) };
            return createEmptyAccountBootstrapHttpResponse(request.url.pathname + request.url.search, init) ?? undefined;
        } });
        disposeHome = served.dispose;
        expect(await sync.awaitBootstrapForegroundAcquisition()).toBe(true);
        const row = (key: 'closed' | 'down' | 'keyless') => <ReturnedEdition testID={key} serverId={served.homes[key]!.id} artifactId="copy" bodyVersion={1} title="Stock list" posted />;
        const screen = await renderScreen(<View>{row('closed')}{row('down')}{row('keyless')}</View>, { createNodeMock: () => ({}) });
        await act(async () => { [...screenOf.values()].forEach(notify => notify(true)); });
        await waitForHomeGovernance(() => {
            expect(reads).toContain('down');
            expect(screen.getTextContent(screen.findByTestId('closed')!)).toContain('sessionWork.cameBack.copyWithheld');
            expect(screen.getTextContent(screen.findByTestId('keyless')!)).toContain('sessionWork.cameBack.copyWithheld');
        });
        expect(screen.findByTestId('keyless')!.props.onPress).toBeUndefined();
        expect(screen.getTextContent(screen.findByTestId('closed')!)).toContain('Stock list');
        expect(screen.findByTestId('closed')!.props.onPress).toBeUndefined();
        expect(screen.getTextContent(screen.findByTestId('down')!)).not.toContain('sessionWork.cameBack.copyWithheld');
        expect(screen.findByTestId('down')!.props.onPress).toBeTypeOf('function');
        // Nothing asks again for what stays closed.
        expect(reads.filter(home => home === 'closed')).toHaveLength(1);
        await screen.unmount();
    });

    it.each([2, 50])('reads only what is on screen, one after another, and never twice (a list of %i)', async count => {
        const { screen, reads, show, drawn, most } = await listOf(count);
        expect(screenOf.size).toBe(count);
        expect(reads).toEqual([]);

        await show(0, 2, true);
        await waitForHomeGovernance(() => expect(drawn()).toBe(2));
        const first = reads.length;
        // The entry and the version that came back, for each of the two rows on screen, whatever the length of the list.
        expect(reads.map(path => path.replace('/v1/artifacts/', '')).sort()).toEqual(['note-0', 'note-0/revisions/2', 'note-1', 'note-1/revisions/2']);
        expect(most()).toBe(1);
        expect(screen.getTextContent()).not.toContain('Newest words');

        await show(0, 2, false);
        await show(0, 2, true);
        expect(drawn()).toBe(2);
        expect(reads).toHaveLength(first);
        await screen.unmount();
    });
});
