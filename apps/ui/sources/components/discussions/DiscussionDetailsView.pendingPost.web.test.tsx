/** @vitest-environment jsdom */
import 'fake-indexeddb/auto';
// Initialize the shared Action policy before the Discussion catalog enters it.
import '@happier-dev/protocol/actions/actionApprovalPolicy';
import * as React from 'react';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import { DiscussionPostRequestV1Schema } from '@happier-dev/protocol/discussions/api';
import { DiscussionParticipantsListResponseV1Schema } from '@happier-dev/protocol/discussions/participants';
import { TEXT_INPUT_LARGE_TEXT_VALUE_LENGTH_LIMIT } from '@/components/ui/forms/largeTextInputPolicy';
import { createDeferred } from '@/dev/testkit';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { answerDiscussionThreadForTests, createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { installDisconnectedServerSocketBoundary, restoreServerAccountForTest, settleInitialHomeReadsForTest } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { createSessionReadBatchFetchBoundary } from '@/dev/testkit/harness/sessionReadBatchHttpBoundary';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { installAgentInputCommonModuleMocks } from '@/components/sessions/agentInput/agentInputTestHelpers';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
// Select the browser editor as Metro does. The editor, composer, draft and post path stay real.
vi.mock('@/components/ui/forms/MultiTextInput', async () => import('@/components/ui/forms/MultiTextInput.web'));
installAgentInputCommonModuleMocks({ reactNative: async () => vi.importActual('react-native-web') });
vi.doMock('react-native', async () => vi.importActual('react-native-web'));
vi.doMock('react-native-reanimated', async () => {
    const { createReanimatedModuleMock } = await import('@/dev/testkit/mocks/reanimated');
    const mock = createReanimatedModuleMock();
    const rn = await vi.importActual<typeof import('react-native-web')>('react-native-web');
    const hosts = { View: rn.View, ScrollView: rn.ScrollView, Text: rn.Text };
    return { ...mock, ...hosts, default: { ...mock.default, ...hosts } };
});
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module);
// jsdom supplies no measured viewport for the virtualized timeline.
vi.mock('@legendapp/list/react-native', async importOriginal => {
    const { createCapturingLegendListMock } = await import('@/dev/testkit/mocks/legendList');
    return createCapturingLegendListMock({ original: await importOriginal<Record<string, unknown>>(), renderItemLimit: 4, memoizeItems: true }).module;
});
vi.mock('react-native-enriched-markdown/lib/module/web/streamingReveal.js', () => ({
    splitStreamingRevealTextParts: (text: string) => [{ text, reveal: false }],
}));

const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
installDisconnectedServerSocketBoundary();
await loadSyncSingletonForTests();
const { DiscussionDetailsView } = await import('./DiscussionDetailsView');
const { AppPaneProvider } = await import('@/components/appShell/panes/AppPaneProvider');
const { SurfaceStateSizeProvider } = await import('@/components/ui/surfaces/surfaceStateSize');
const { createDiscussionClient } = await import('@/sync/api/discussions/discussionActions');
const { primeServerFeaturesSnapshot } = await import('@/sync/api/capabilities/serverFeaturesClient');
const { getStorage } = await import('@/sync/domains/state/storage');
const { prepareSessionDraftPersistenceStorage } = await import('@/sync/ops/sessionDrafts/sessionDraftPersistenceStorage');
const { t } = await import('@/text');

const discussionId = 'committed-thread';
const messagesPath = `/v1/discussions/${discussionId}/messages`;
const firstText = 'First message goes out.';
const nextText = 'Entire second message stays here.';
let connection: Awaited<ReturnType<typeof restoreServerAccountForTest>> | undefined;
let root: Root | undefined;
let container: HTMLDivElement | undefined;

afterEach(async () => {
    await act(async () => root?.unmount());
    container?.remove();
    root = undefined;
    container = undefined;
    await connection?.dispose();
    connection = undefined;
    await homes.reset();
    vi.restoreAllMocks();
});

async function openDiscussion(result: 'accepted' | 'refused', releaseFirstPost: Promise<void>) {
    const accountId = 'alice';
    const serverUrl = `https://discussion-pending-${result}.test`;
    const serverIdentityId = `srv_discussion_pending_${result}`;
    const serverId = await homes.addHome({ name: 'Discussion Home', serverUrl, serverIdentityId, accountId, currentAccount: true });
    const features = createRootLayoutFeaturesResponse({ features: { sessions: { enabled: true, conversations: { enabled: true } } } });
    homes.answer(serverId, '/v1/features', { body: features });
    homes.answer(serverId, '/v1/features/authenticated', { body: features });
    primeServerFeaturesSnapshot({ serverId, snapshot: { status: 'ready', features } });
    const thread = answerDiscussionThreadForTests(homes, serverId, { loseCreate: false, loseFirstRejoin: false });
    homes.answer(serverId, `/v1/discussions/${discussionId}/participants`, {
        body: DiscussionParticipantsListResponseV1Schema.parse({ discussionId, ownerAccountId: accountId, access: 'owner', grants: [], participants: [] }),
    });
    const posts: Array<ReturnType<typeof DiscussionPostRequestV1Schema.parse>> = [];
    connection = await restoreServerAccountForTest({
        serverUrl, serverIdentityId, accountId,
        request: createSessionReadBatchFetchBoundary(async (url, init) => {
            if (init?.method === 'POST' && new URL(String(url)).pathname === messagesPath) {
                posts.push(DiscussionPostRequestV1Schema.parse(JSON.parse(String(init.body))));
                if (posts.length === 1) {
                    await releaseFirstPost;
                    if (result === 'refused') return Response.json({ error: 'discussion_invalid_content' }, { status: 400 });
                }
            }
            return homes.request(url, init);
        }),
    });
    await prepareSessionDraftPersistenceStorage();
    await settleInitialHomeReadsForTest();
    getStorage().getState().applySettingsLocal({ agentInputEnterToSend: true });
    const created = await createDiscussionClient({ scope: { serverId, accountId }, availability: 'available' }).create({
        creationLocalId: 'pending-room', messageLocalId: 'pending-root', title: 'Release discussion',
        content: { v: 1, parts: [{ t: 'text', text: 'Ready for review.' }] },
    });
    if (created.kind !== 'succeeded') throw new Error(`The Discussion failed to open: ${created.kind}`);
    Object.defineProperty(Range.prototype, 'getClientRects', { configurable: true, value: () => [] });
    Object.defineProperty(Range.prototype, 'getBoundingClientRect', { configurable: true, value: () => new DOMRect() });
    vi.spyOn(window, 'scrollBy').mockImplementation(() => {});
    const host = document.createElement('div');
    document.body.append(host);
    container = host;
    root = createRoot(host);
    await act(async () => {
        root!.render(<AppPaneProvider><SurfaceStateSizeProvider size="pane"><DiscussionDetailsView
            target={{ kind: 'discussion', address: { serverId }, discussionId: created.value.discussion.id }}
            active standaloneSurface={false}
        /></SurfaceStateSizeProvider></AppPaneProvider>);
    });
    const editor = await vi.waitFor(() => {
        const input = host.querySelector<HTMLElement>('[data-happier-text-input]');
        expect(input?.getAttribute('contenteditable')).toBe('true');
        return input!;
    });
    await act(async () => editor.focus());
    return { editor, host, posts, thread };
}

async function typeText(editor: HTMLElement, value: string) {
    await act(async () => {
        // jsdom has no default browser text editing. Emulate the browser's insertion and input event.
        const selection = window.getSelection()!;
        const text = document.createTextNode(value);
        selection.getRangeAt(0).insertNode(text);
        selection.collapse(text, text.length);
        editor.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: value }));
    });
}

async function pressEnter(editor: HTMLElement) {
    await act(async () => { editor.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', keyCode: 13, bubbles: true, cancelable: true })); });
}

function plainTextEnvelope(text: string) {
    return { t: 'plain', v: { v: 1, parts: [{ t: 'text', text }] } };
}

it.each(['accepted', 'refused'] as const)('keeps focus and first and second messages separate when the first post is %s', async result => {
    const release = createDeferred<void>();
    try {
        const { editor, host, posts, thread } = await openDiscussion(result, release.promise);
        await typeText(editor, firstText);
        await pressEnter(editor);
        await vi.waitFor(() => expect(posts).toHaveLength(1));
        expect(posts[0].content).toEqual(plainTextEnvelope(firstText));
        const pendingRow = () => host.querySelector(`[data-testid^="session-discussion-message-group-"][data-testid$="-${posts[0].localId}"]`);
        const firstStatus = () => pendingRow()?.querySelector(`[data-testid="session-discussion-message-status-${posts[0].localId}"]`);
        await vi.waitFor(() => expect(pendingRow()?.textContent).toContain(firstText));
        expect(thread.messages).toHaveLength(1);
        expect(editor.getAttribute('contenteditable')).toBe('true');
        expect(document.activeElement).toBe(editor);
        expect(editor.textContent).toBe('');

        await typeText(editor, nextText);
        await pressEnter(editor);
        expect(editor.textContent).toBe(nextText);
        expect(document.activeElement).toBe(editor);
        expect(posts).toHaveLength(1);

        await act(async () => release.resolve());
        if (result === 'refused') {
            await vi.waitFor(() => expect(firstStatus()?.textContent).toContain(t('session.collaboration.discussion.invalidContent')));
            expect(pendingRow()?.textContent).toContain(firstText);
            expect(editor.textContent).toBe(nextText);
            expect(thread.messages).toHaveLength(1);
            return;
        }

        await vi.waitFor(() => expect(pendingRow()).toBeNull());
        expect(editor.textContent).toBe(nextText);
        await pressEnter(editor);
        await vi.waitFor(() => expect(thread.messages).toHaveLength(3));
        expect(posts.map(post => post.content)).toEqual([plainTextEnvelope(firstText), plainTextEnvelope(nextText)]);
        expect(thread.messages.slice(1).map(message => message.content)).toEqual([plainTextEnvelope(firstText), plainTextEnvelope(nextText)]);
        expect(posts[1].localId).not.toBe(posts[0].localId);
        await vi.waitFor(() => expect(editor.textContent).toBe(''));
    } finally {
        release.resolve();
    }
});


it('clears the focused editor after sending buffered long text', async () => {
    const release = createDeferred<void>();
    const buffered = 'x'.repeat(TEXT_INPUT_LARGE_TEXT_VALUE_LENGTH_LIMIT) + '!';
    try {
        const { editor, posts } = await openDiscussion('accepted', release.promise);
        await act(async () => {
            // Shift+Mod+V keeps a large paste inline. Paste and Enter happen before the debounce can fire.
            editor.dispatchEvent(new KeyboardEvent('keydown', { key: 'v', ctrlKey: true, shiftKey: true, bubbles: true }));
            const paste = new Event('paste', { bubbles: true, cancelable: true });
            Object.defineProperty(paste, 'clipboardData', { value: {
                types: ['text/plain'], files: [], items: [],
                getData: (type: string) => type === 'text/plain' ? buffered : '',
            } });
            editor.dispatchEvent(paste);
            expect(editor.textContent?.length).toBe(buffered.length);
            editor.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', keyCode: 13, bubbles: true, cancelable: true }));
        });
        await vi.waitFor(() => expect(posts).toHaveLength(1));
        expect(posts[0].content).toEqual(plainTextEnvelope(buffered));
        expect(document.activeElement).toBe(editor);
        expect(editor.textContent?.length).toBe(0);
    } finally {
        await act(async () => release.resolve());
    }
});
