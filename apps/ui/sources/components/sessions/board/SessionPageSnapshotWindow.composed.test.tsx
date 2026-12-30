import * as React from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { artifactHtmlBundleFromBodyV1 } from '@happier-dev/protocol/artifacts/artifactHtmlV1';
import { DISCUSSION_AUDIENCE_ACCEPT_V1, DISCUSSION_REVIEWED_AUDIENCE_HEADER_V1 } from '@happier-dev/protocol/discussions/participants';
import { deriveDiscussionIdV1 } from '@happier-dev/protocol/discussions/sealedIdentityV1';
import { tryWriteServerEnabledBitInPlace } from '@happier-dev/protocol/features/serverEnabledBit';
import { decodePlainArtifactStoredContent } from '@happier-dev/protocol/storage/artifactStoredContent';
import { SessionSurfaceItemV1Schema } from '@happier-dev/protocol/sessions/board';

import { act, flushHookEffects, renderScreen, standardCleanup } from '@/dev/testkit';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { createSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { createPlainArtifactHomeFixture } from '@/dev/testkit/harness/artifactStoreBoundary';
import { installHostedHtmlSandbox } from '@/dev/testkit/harness/hostedHtmlSandbox';
import { getStorage } from '@/sync/domains/state/storage';
import { t } from '@/text';
import { readPresentationNotice, retirePresentationNotice } from '@/components/sessions/presentation/presentationNotices';
import { ModalCardFooterActions } from '@/modal/components/card/ModalCardFooterActions';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());

import type { CustomModalChromeConfig } from '@/modal/types';
import { projectSessionBoard } from '@/sync/domains/session/board';
import { DropdownMenu } from '@/components/ui/forms/dropdown/DropdownMenu';
import { SessionBoardSurface } from './SessionBoardSurface';
import { useSessionBoardController } from './useSessionBoardController';
import { SessionPageSnapshotWindow, type SessionPageSnapshotInput } from './SessionPageSnapshotWindow';

const ignore = () => {};

/** The card frame draws the footer the window publishes. */
function SnapshotWindow(props: SessionPageSnapshotInput & Readonly<{ onClose: () => void; onOpen?: (href: string) => void }>) {
    const [chrome, setChrome] = React.useState<CustomModalChromeConfig | null>(null);
    return <><SessionPageSnapshotWindow {...props} setChrome={setChrome} onOpen={props.onOpen ?? ignore} />{chrome?.kind === 'card' ? chrome.footer : null}</>;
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

        // This Home has no Discussions, so there is nobody to send it to.
        expect(screen.findByTestId('page-snapshot.where')).toBeNull();
        expect(home.requests.some(request => request.path.startsWith('/v1/user/search'))).toBe(false);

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

it('posts into a Discussion only with the people the window showed, as one copy beside the person\'s own snapshot', async () => {
    const sandbox = installHostedHtmlSandbox();
    const features = createRootLayoutFeaturesResponse();
    if (!tryWriteServerEnabledBitInPlace(features, 'sessions.conversations', true)) throw new Error('No Conversations feature');
    let readers = ['sam'];
    let archived = false;
    let strangers = false;
    let answerLost = false;
    let answer = Promise.resolve();
    let hangs: 'readers' | 'message' = 'message';
    let olderHome = true;
    let shown = Promise.resolve();
    const messages: Readonly<{ localId: string; content: unknown }>[] = [];
    const discussion = { id: 'shop-crew', ownerAccountId: 'keeper', encryptionMode: 'plain', anchor: null, access: 'owner', keyReadiness: true, dataEncryptionKey: null,
        creationLocalId: 'crew', titleContent: { t: 'plain', v: { v: 1, title: 'Shop crew' } },
        latestMessage: { id: 'first', localId: 'first', seq: 1, authorAccountId: 'keeper', accountActor: { v: 1, accountId: 'keeper', profile: null },
            producerV1: null, content: { t: 'plain', v: { v: 1, parts: [{ t: 'text', text: 'Hello' }] } }, createdAt: 1 },
        messageSeq: 1, lastReadSeq: 1, unreadCount: 0, unreadMentionCount: 0, recentAuthorAccountIds: ['keeper'], archivedAt: null,
        capabilities: { postMessages: true, rename: true, archive: true, restore: false, askAgent: false, sendToSession: false, manageAccess: true, leave: false } };
    const home = await createPlainArtifactHomeFixture('https://page-snapshot-discussion.test', { accountId: 'keeper', currentAccount: true, serverFeatures: features,
        handleRequest: async (path, init) => {
            const url = new URL(path, 'https://home.test');
            if (strangers && init?.method === 'PUT' && url.pathname.endsWith('/access/grants') && String(init.body).includes('helena')) {
                return Response.json({ error: 'artifact_subject_ineligible' }, { status: 403 });
            }
            if (answerLost && init?.method === 'PUT' && url.pathname.endsWith('/access/grants')) {
                await home.boundary.handle(path, init);
                throw new TypeError('Network request failed');
            }
            if (url.pathname === '/v1/user/search') return peopleAnswer(['Sam'], url);
            if (url.pathname === '/v1/discussions') return Response.json({ discussions: [discussion], nextCursor: null });
            if (url.pathname === '/v1/discussions/shop-crew') return Response.json({ discussion });
            if (url.pathname === '/v1/discussions/shop-crew/participants') {
                const headers = new Headers(init?.headers);
                const receipt = readers.join('+');
                const reviewed = headers.get(DISCUSSION_REVIEWED_AUDIENCE_HEADER_V1);
                if (!reviewed) await shown;
                if (reviewed && hangs === 'readers') await answer;
                return Response.json({ discussionId: 'shop-crew', ownerAccountId: 'keeper', access: 'owner', participants: [],
                    grants: readers.map(accountId => ({ principal: { kind: 'account', accountId }, accessLevel: 'view', createdAt: 1, createdByAccountId: 'keeper', display: { name: accountId } })),
                    ...(!olderHome && headers.get('accept') === DISCUSSION_AUDIENCE_ACCEPT_V1 ? { audiencePreview: { reviewedAudience: receipt,
                        ...(reviewed ? { matchesReviewedAudience: reviewed === receipt } : {}), homeReadable: true, hasUnnamedReaders: false, includesFutureTeamMembers: false,
                        namedReaders: readers.map(accountId => ({ accountId, name: { sam: 'Sam', helena: 'Helena', tom: 'Tom' }[accountId]! })) } } : {}) });
            }
            if (url.pathname === '/v1/discussions/shop-crew/messages') {
                if (init?.method !== 'POST') return Response.json({ messages: [], messageSeq: 1, hasMoreOlder: false });
                if (hangs === 'message') await answer;
                if (archived) return Response.json({ error: 'discussion_archived' }, { status: 409 });
                const { localId, content } = JSON.parse(String(init.body)) as { localId: string; content: unknown };
                messages.push({ localId, content });
                return Response.json({ message: { ...discussion.latestMessage, id: 'posted', discussionId: 'shop-crew', seq: 2, localId, content, mentionedAccountIds: [] }, messageSeq: 2 });
            }
            return null;
        } });
    try {
        getStorage().setState({ sessions: { lead: createSessionFixture({ id: 'lead', serverId: home.home.id }) } });
        const onClose = vi.fn();
        const screen = await renderScreen(<SnapshotWindow account={{ serverId: home.home.id, accountId: 'keeper' }}
            sessionId="lead" itemId="stock" revision="r1" item={item} onClose={onClose}
            readPage={async () => ({ ok: true, unavailablePlaces: 0, html: '<h1>Stock</h1>' })} />, sandbox.renderOptions);
        await vi.waitFor(() => expect(screen.findByTestId('page-snapshot.where')).not.toBeNull());
        expect(screen.getTextContent()).toContain('Only you can see it');

        await screen.pressByTestIdAsync('page-snapshot.where.trigger');
        const menu = () => screen.findAllByType(DropdownMenu).find(node => node.props.testID === 'page-snapshot.where.menu')!;
        await vi.waitFor(() => expect(menu().props.open).toBe(true));
        expect(menu().props.items.map((row: { title: string }) => row.title)).toEqual(['Only you', 'Shop crew', 'A message to Sam']);
        await act(async () => menu().props.onSelect('shop-crew'));
        // A Home that can't say who reads it: the window says so and offers another try instead of a silent button.
        await vi.waitFor(() => expect(screen.findByTestId('page-snapshot.readers-unavailable')).not.toBeNull());
        expect(screen.findByTestId('page-snapshot.post')?.props.disabled).toBe(true);
        olderHome = false;
        // Nothing can go out while the readers are still being read.
        let show = () => {};
        shown = new Promise<void>(resolve => { show = resolve; });
        await screen.pressByTestIdAsync('page-snapshot.readers-retry');
        await vi.waitFor(() => expect(screen.findByTestId('page-snapshot.readers-unavailable')).toBeNull());
        expect(screen.getTextContent()).not.toContain('Visible to');
        expect(screen.findByTestId('page-snapshot.post')?.props.disabled).toBe(true);
        await act(async () => show());
        await vi.waitFor(() => expect(screen.getTextContent()).toContain('Visible to Sam'));
        expect(screen.findByTestId('page-snapshot.post')?.props.disabled).toBe(false);
        expect(screen.getTextContent()).toContain('Everybody in Shop crew sees it');

        // Helena joins while the window is open: nothing goes out, and the window shows her before the next press.
        readers = ['sam', 'helena'];
        await screen.pressByTestIdAsync('page-snapshot.post');
        await vi.waitFor(() => expect(screen.getTextContent()).toContain('Visible to Sam and Helena'));
        expect(screen.getTextContent()).toContain('Not sent. More people can read this now.');
        expect(home.boundary.list()).toEqual([]);

        // The Home gives Sam the copy, but its answer is lost: he may be able to open it, wherever the next one goes.
        answerLost = true;
        await screen.pressByTestIdAsync('page-snapshot.post');
        await vi.waitFor(() => expect(screen.getTextContent()).toContain('People in Shop crew may be able to open the copy already.'));
        expect(home.boundary.list().flatMap(row => home.boundary.readGrants(row.id)).map(grant => grant.principal)).toEqual([{ kind: 'account', accountId: 'sam' }]);
        await act(async () => menu().props.onSelect('only-you'));
        expect(screen.getTextContent()).toContain('People in Shop crew may be able to open the copy already.');
        expect(screen.getTextContent()).not.toContain('Only you can see it');
        await act(async () => menu().props.onSelect('shop-crew'));
        await vi.waitFor(() => expect(screen.findByTestId('page-snapshot.post')?.props.disabled).toBe(false));
        answerLost = false;

        // The Home gives the copy to Sam and not to Helena: the window says why, and that somebody has it.
        strangers = true;
        await screen.pressByTestIdAsync('page-snapshot.post');
        await vi.waitFor(() => expect(screen.getTextContent()).toContain('Helena can’t be given access. You can share only with friends and teammates. Others in Shop crew can already open the copy.'));
        // That stays true wherever the next one goes.
        await act(async () => menu().props.onSelect('only-you'));
        expect(screen.getTextContent()).toContain('People in Shop crew can open the copy already');
        expect(screen.getTextContent()).not.toContain('Only you can see it');
        await act(async () => menu().props.onSelect('shop-crew'));
        await vi.waitFor(() => expect(screen.findByTestId('page-snapshot.post')?.props.disabled).toBe(false));
        strangers = false;

        archived = true;
        await screen.pressByTestIdAsync('page-snapshot.post');
        await vi.waitFor(() => expect(screen.getTextContent()).toContain(`${t('session.collaboration.discussion.archivedNotice')} People in Shop crew can open the copy already`));
        expect(onClose).not.toHaveBeenCalled();
        archived = false;
        // Tom joins after the copy went out: the window says both, and the next press goes on with that copy.
        readers = ['sam', 'helena', 'tom'];
        await screen.pressByTestIdAsync('page-snapshot.post');
        await vi.waitFor(() => expect(screen.getTextContent()).toContain('More people can read this now. People in Shop crew can open the copy already'));
        expect(messages).toEqual([]);
        await screen.pressByTestIdAsync('page-snapshot.post');
        await vi.waitFor(() => expect(onClose).toHaveBeenCalledOnce());

        // The person's own snapshot says where it came from; the copy in the Discussion names only its day.
        const rows = home.boundary.list().map(row => ({ id: row.id, header: decodePlainArtifactStoredContent(row.header) as { title: string; returned?: unknown } }));
        expect(rows).toHaveLength(2);
        const own = rows.find(row => row.header.returned)!;
        const copy = rows.find(row => !row.header.returned)!;
        expect(copy.header.title).toMatch(/^Stock list, /u);
        expect(home.boundary.readGrants(own.id)).toEqual([]);
        expect(home.boundary.readGrants(copy.id).map(grant => grant.principal)).toEqual([{ kind: 'account', accountId: 'sam' }, { kind: 'account', accountId: 'helena' }, { kind: 'account', accountId: 'tom' }]);
        expect(messages).toHaveLength(1);
        expect(JSON.stringify(messages)).toContain(copy.id);
        expect(JSON.stringify(messages)).not.toContain(own.id);

        // The connection hangs while a post is under way, before anything is made or at its last step: Cancel can't take
        // it back, but the window can be closed. The post goes on, and either end of it is said outside.
        await screen.unmount();
        for (const [at, refused] of [['readers', true], ['readers', false], ['message', true], ['message', false]] as const) {
            hangs = at;
            const posted = messages.length;
            retirePresentationNotice();
            let settle = () => {};
            answer = new Promise<void>(resolve => { settle = resolve; });
            archived = refused;
            const again = await renderScreen(<SnapshotWindow account={{ serverId: home.home.id, accountId: 'keeper' }}
                sessionId="lead" itemId="stock" revision="r1" item={item} onClose={vi.fn()}
                readPage={async () => ({ ok: true, unavailablePlaces: 0, html: '<h1>Stock</h1>' })} />, sandbox.renderOptions);
            await vi.waitFor(() => expect(again.findByTestId('page-snapshot.where')).not.toBeNull());
            await act(async () => again.findAllByType(DropdownMenu).find(node => node.props.testID === 'page-snapshot.where.menu')!.props.onSelect('shop-crew'));
            await vi.waitFor(() => expect(again.findByTestId('page-snapshot.post')?.props.disabled).toBe(false));
            const cancelDisabled = () => again.findAllByType(ModalCardFooterActions).at(-1)!.props.cancel.disabled;
            expect(cancelDisabled()).toBe(false);
            await again.pressByTestIdAsync('page-snapshot.post');
            await vi.waitFor(() => expect(cancelDisabled()).toBe(true));
            await again.unmount();
            expect(readPresentationNotice()).toBeNull();
            settle();
            await vi.waitFor(() => expect(readPresentationNotice()).toMatchObject(refused
                ? { severity: 'error', message: expect.stringContaining('People in Shop crew can open the copy already.') }
                : { severity: 'info', message: 'Your snapshot is in Shop crew' }));
            expect(messages).toHaveLength(posted + (refused ? 0 : 1));
        }
        retirePresentationNotice();
    } finally { await home.dispose(); }
});

function peopleAnswer(names: readonly string[], url: URL) {
    const query = (url.searchParams.get('query') ?? '').toLowerCase();
    return Response.json({ nextCursor: null, users: names.filter(name => name.toLowerCase().startsWith(query)).map(name => ({ id: name.toLowerCase(), firstName: name, lastName: null,
        username: name.toLowerCase(), avatar: null, bio: null, status: 'friend', publicKey: null })) });
}

it('sends a snapshot as a message to one person, who alone sees it, also when there is no Discussion yet', async () => {
    const sandbox = installHostedHtmlSandbox();
    const features = createRootLayoutFeaturesResponse();
    if (!tryWriteServerEnabledBitInPlace(features, 'sessions.conversations', true)) throw new Error('No Conversations feature');
    let peopleFail = true;
    let forbidden = true;
    let answerLost = false;
    let modeFails = false;
    const sent: Readonly<{ participants: unknown; content: unknown }>[] = [];
    const home = await createPlainArtifactHomeFixture('https://page-snapshot-person.test', { accountId: 'keeper', currentAccount: true, serverFeatures: features,
        answerAccountMode: () => modeFails ? Response.json({ error: 'forbidden' }, { status: 403 }) : null,
        handleRequest: async (path, init) => {
            const url = new URL(path, 'https://home.test');
            if (url.pathname === '/v1/user/search') return peopleFail ? Response.json({ error: 'internal' }, { status: 500 })
                : peopleAnswer(['Sam', 'Tom', 'Ana', 'Ben', 'Cleo', 'Dora', 'Emil', 'Finn'], url);
            if (url.pathname !== '/v1/discussions') return null;
            if (init?.method !== 'POST') return Response.json({ discussions: [], nextCursor: null });
            if (forbidden) return Response.json({ error: 'discussion_access_forbidden' }, { status: 403 });
            const { creationLocalId, titleContent, participants, firstMessage: { localId, content } } = JSON.parse(String(init.body));
            sent.push({ participants, content });
            if (answerLost) throw new TypeError('Network request failed');
            const id = deriveDiscussionIdV1({ createdByAccountId: 'keeper', creationLocalId })!;
            const latestMessage = { id: 'first', localId, seq: 1, authorAccountId: 'keeper', accountActor: { v: 1, accountId: 'keeper', profile: null }, producerV1: null, content, createdAt: 1 };
            return Response.json({ firstMessage: { ...latestMessage, discussionId: id, mentionedAccountIds: [] },
                discussion: { id, ownerAccountId: 'keeper', encryptionMode: 'plain', anchor: null, access: 'owner', keyReadiness: true, dataEncryptionKey: null, creationLocalId, titleContent,
                    latestMessage, messageSeq: 1, lastReadSeq: 1, unreadCount: 0, unreadMentionCount: 0, recentAuthorAccountIds: ['keeper'], archivedAt: null,
                    capabilities: { postMessages: true, rename: true, archive: true, restore: false, askAgent: false, sendToSession: false, manageAccess: true, leave: false } } });
        } });
    try {
        getStorage().setState({ sessions: { lead: createSessionFixture({ id: 'lead', serverId: home.home.id }) } });
        const onClose = vi.fn();
        const screen = await renderScreen(<SnapshotWindow account={{ serverId: home.home.id, accountId: 'keeper' }}
            sessionId="lead" itemId="stock" revision="r1" item={item} onClose={onClose}
            readPage={async () => ({ ok: true, unavailablePlaces: 0, html: '<h1>Stock</h1>' })} />, sandbox.renderOptions);
        const menu = () => screen.findAllByType(DropdownMenu).find(node => node.props.testID === 'page-snapshot.where.menu')!;
        const rows = () => menu().props.items.map((row: { title: string }) => row.title);
        // People that couldn't be read are said to be missing, and one press reads them again.
        await vi.waitFor(() => expect(screen.findByTestId('page-snapshot.where')).not.toBeNull());
        expect(rows()).toEqual(['Only you', 'Couldn’t load people']);
        peopleFail = false;
        await act(async () => menu().props.onSelect(menu().props.items[1].id));
        await vi.waitFor(() => expect(rows()).toHaveLength(9));
        // The Home looks for somebody who isn't on the first page.
        expect(menu().props.search).toBe(true);
        await act(async () => menu().props.searchControl.onValueChange('sam'));
        await vi.waitFor(() => expect(rows()).toEqual(['Only you', 'A message to Sam']));
        expect(home.requests.some(request => request.path.includes('query=sam'))).toBe(true);
        // Whether the Home can read it is known before anything can be posted, or the window says that it isn't.
        modeFails = true;
        await act(async () => menu().props.onSelect('person:sam'));
        await vi.waitFor(() => expect(screen.getTextContent()).toContain('Couldn’t check who can read this'));
        expect(screen.findByTestId('page-snapshot.post')?.props.disabled).toBe(true);
        modeFails = false;
        await screen.pressByTestIdAsync('page-snapshot.readers-retry');
        await vi.waitFor(() => expect(screen.getTextContent()).toContain('This Home can read it'));
        await vi.waitFor(() => expect(screen.getTextContent()).toContain('Only Sam sees it'));
        // He stays chosen whatever the list shows next.
        await act(async () => menu().props.searchControl.onValueChange('tom'));
        await vi.waitFor(() => expect(rows()).toEqual(['Only you', 'A message to Tom']));
        expect(menu().props.selectedId).toBe('person:sam');
        const text = screen.getTextContent();
        for (const words of ['A message to Sam', 'Sam sees', 'Without the live page', 'Only Sam sees it']) expect(text).toContain(words);
        // Who sees it is said once.
        expect(text).not.toContain('Visible to Sam');

        // Sam has the copy, but no Discussion could be started: the window says that he can open it.
        await screen.pressByTestIdAsync('page-snapshot.post');
        await vi.waitFor(() => expect(screen.getTextContent()).toContain('Sam can open the copy already.'));
        expect(onClose).not.toHaveBeenCalled();
        expect(screen.getTextContent()).not.toContain('Your snapshot may have arrived.');
        // An answer is lost, then the next press is refused: the person still reads that it may be there.
        forbidden = false;
        answerLost = true;
        await screen.pressByTestIdAsync('page-snapshot.post');
        await vi.waitFor(() => expect(screen.getTextContent()).toContain('Not confirmed yet.'));
        forbidden = true;
        await vi.waitFor(() => expect(screen.findByTestId('page-snapshot.post')?.props.disabled).toBe(false));
        await screen.pressByTestIdAsync('page-snapshot.post');
        await vi.waitFor(() => expect(screen.getTextContent()).toContain('Permission denied. Your snapshot may have arrived. Sam can open the copy already.'));
        forbidden = false;
        answerLost = false;
        await vi.waitFor(() => expect(screen.findByTestId('page-snapshot.post')?.props.disabled).toBe(false));
        sent.length = 0;
        await screen.pressByTestIdAsync('page-snapshot.post');
        await vi.waitFor(() => expect(onClose).toHaveBeenCalledOnce());
        expect(readPresentationNotice()).toMatchObject({ severity: 'info', message: 'Your snapshot went to Sam' });
        const documents = home.boundary.list().map(row => ({ id: row.id, returned: 'returned' in decodePlainArtifactStoredContent(row.header), readers: home.boundary.readGrants(row.id).map(grant => grant.principal) }));
        expect(documents).toHaveLength(2);
        const copy = documents.find(document => !document.returned)!;
        expect(copy.readers).toEqual([{ kind: 'account', accountId: 'sam' }]);
        expect(documents.find(document => document.returned)!.readers).toEqual([]);
        expect(sent).toEqual([{ participants: [{ kind: 'account', accountId: 'sam' }], content: expect.anything() }]);
        expect(JSON.stringify(sent)).toContain(copy.id);
        retirePresentationNotice();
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
