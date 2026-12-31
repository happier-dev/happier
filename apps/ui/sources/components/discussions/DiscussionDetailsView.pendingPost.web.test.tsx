/** @vitest-environment jsdom */
import 'fake-indexeddb/auto';
// Initialize the shared Action policy before the Discussion catalog enters it.
import '@happier-dev/protocol/actions/actionApprovalPolicy';
import * as React from 'react';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import { captureDocPassageV1 } from '@happier-dev/protocol/artifacts/artifactPassageV1';
import { DiscussionCreateRequestV1Schema, DiscussionPostRequestV1Schema } from '@happier-dev/protocol/discussions/api';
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
const { ItemDiscussionThread } = await import('./ItemDiscussionThread');
const { ArtifactNewPassageThread } = await import('@/components/artifacts/ArtifactNewPassageThread');
const { createArtifactActionsClient } = await import('@/components/artifacts/artifactActionsClient');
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

type FirstSend = 'post' | 'task' | 'new' | 'doc';
type SendResult = 'accepted' | 'refused' | 'answer-lost' | 'retryable-refusal';

async function openDiscussion(result: SendResult, releaseFirstSend: Promise<void>, firstSend: FirstSend = 'post') {
    const accountId = 'alice';
    const homeId = crypto.randomUUID().replaceAll('-', '');
    const serverUrl = `https://discussion-pending-${homeId}.test`;
    const serverIdentityId = `srv_discussion_pending_${homeId}`;
    const serverId = await homes.addHome({ name: 'Discussion Home', serverUrl, serverIdentityId, accountId, currentAccount: true });
    const features = createRootLayoutFeaturesResponse({ features: { sessions: { enabled: true, conversations: { enabled: true } } } });
    homes.answer(serverId, '/v1/features', { body: features });
    homes.answer(serverId, '/v1/features/authenticated', { body: features });
    primeServerFeaturesSnapshot({ serverId, snapshot: { status: 'ready', features } });
    const thread = answerDiscussionThreadForTests(homes, serverId, { loseCreate: result === 'answer-lost', loseFirstRejoin: false });
    homes.answer(serverId, `/v1/discussions/${discussionId}/participants`, {
        body: DiscussionParticipantsListResponseV1Schema.parse({ discussionId, ownerAccountId: accountId, access: 'owner', grants: [], participants: [] }),
    });
    if (firstSend === 'task') {
        homes.answer(serverId, 'GET /v1/tasks/alice/first-comment-task', { body: {
            taskId: 'first-comment-task', ownerAccountId: 'alice', access: 'owner', encryptionMode: 'plain',
            encryptedDataKey: null, version: 1,
            content: { t: 'plain', v: {
                id: 'first-comment-task', title: 'Task', done: false, createdAt: 1, updatedAt: 1, createdBy: 'alice',
            } },
        } });
    }
    const creates: Array<ReturnType<typeof DiscussionCreateRequestV1Schema.parse>> = [];
    const posts: Array<ReturnType<typeof DiscussionPostRequestV1Schema.parse>> = [];
    connection = await restoreServerAccountForTest({
        serverUrl, serverIdentityId, accountId,
        request: createSessionReadBatchFetchBoundary(async (url, init) => {
            const path = new URL(String(url)).pathname;
            if (firstSend !== 'post' && init?.method === 'POST' && path === '/v1/discussions') {
                creates.push(DiscussionCreateRequestV1Schema.parse(JSON.parse(String(init.body))));
                if (creates.length === 1) {
                    await releaseFirstSend;
                    if (result === 'refused') return Response.json({ error: 'discussion_invalid_content' }, { status: 400 });
                    if (result === 'retryable-refusal') return Response.json({ error: 'discussion_content_unavailable' }, { status: 409 });
                }
            }
            if (init?.method === 'POST' && path === messagesPath) {
                posts.push(DiscussionPostRequestV1Schema.parse(JSON.parse(String(init.body))));
                if (posts.length === 1) {
                    await releaseFirstSend;
                    if (result === 'refused') return Response.json({ error: 'discussion_invalid_content' }, { status: 400 });
                }
            }
            return homes.request(url, init);
        }),
    });
    await prepareSessionDraftPersistenceStorage();
    await settleInitialHomeReadsForTest();
    getStorage().getState().applySettingsLocal({ agentInputEnterToSend: true });
    if (firstSend === 'post') {
        const created = await createDiscussionClient({ scope: { serverId, accountId }, availability: 'available' }).create({
            creationLocalId: 'pending-room', messageLocalId: 'pending-root', title: 'Release discussion',
            content: { v: 1, parts: [{ t: 'text', text: 'Ready for review.' }] },
        });
        if (created.kind !== 'succeeded') throw new Error(`The Discussion failed to open: ${created.kind}`);
    }
    Object.defineProperty(Range.prototype, 'getClientRects', { configurable: true, value: () => [] });
    Object.defineProperty(Range.prototype, 'getBoundingClientRect', { configurable: true, value: () => new DOMRect() });
    vi.spyOn(window, 'scrollBy').mockImplementation(() => {});
    const scope = { serverId: connection.serverId, accountId };
    let comment: { passage: ReturnType<typeof captureDocPassageV1>; draftId: string } | undefined;
    if (firstSend === 'doc') {
        const artifacts = createArtifactActionsClient(scope);
        const source = 'Selected passage.';
        const created = await artifacts.createArtifact({ header: { kind: 'artifact.legacy', title: 'Runbook' }, body: source });
        if (!('ok' in created) || !created.ok) throw new Error('Expected a saved Doc');
        const doc = await artifacts.readDoc({ ref: { kind: 'doc', serverId: scope.serverId, artifactId: created.value.artifactId } });
        if (!doc.ok) throw new Error('Expected a readable Doc');
        const passage = captureDocPassageV1({
            ref: doc.value.ref, revision: doc.value.artifact.revision,
            source, range: { start: 0, end: source.length },
        });
        comment = { passage, ...artifacts.startPassageComment(passage, 'plain') };
    }
    const onDocCreated = vi.fn();
    const host = document.createElement('div');
    document.body.append(host);
    container = host;
    root = createRoot(host);
    const render = async (open: boolean) => {
        await act(async () => {
            root!.render(open ? <AppPaneProvider><SurfaceStateSizeProvider size="pane">
                {comment ? <ArtifactNewPassageThread scope={scope} comment={comment}
                    onCreated={onDocCreated} onOpenDiscussion={() => {}} onClose={() => {}} />
                    : firstSend === 'task' ? <ItemDiscussionThread serverId={serverId} anchor={{
                    source: { pluginId: 'happier.triage', localId: 'internal' },
                    kindId: 'task', collisionScope: 'personal', entryId: 'first-comment-task',
                }} /> : <DiscussionDetailsView
                    target={firstSend === 'new' ? { kind: 'new', address: { serverId } }
                        : { kind: 'discussion', address: { serverId }, discussionId }}
                    active standaloneSurface={false}
                />}
            </SurfaceStateSizeProvider></AppPaneProvider> : null);
        });
    };
    const getEditor = () => vi.waitFor(() => {
        const input = host.querySelector<HTMLElement>('[data-happier-text-input][contenteditable]');
        expect(input?.getAttribute('contenteditable')).toBe('true');
        return input!;
    });
    await render(true);
    const editor = await getEditor();
    await act(async () => editor.focus());
    return { editor, host, posts, thread, creates, render, getEditor, comment, onDocCreated };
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
        const recipientChip = () => host.querySelector('[data-testid="agent-input-recipient-chip"]');
        await vi.waitFor(() => expect(recipientChip()).not.toBeNull());
        await typeText(editor, firstText);
        await pressEnter(editor);
        await vi.waitFor(() => expect(posts).toHaveLength(1));
        expect(posts[0].content).toEqual(plainTextEnvelope(firstText));
        const pendingRow = () => host.querySelector(`[data-testid^="session-discussion-message-group-"][data-testid$="-${posts[0].localId}"]`);
        const firstStatus = () => pendingRow()?.querySelector(`[data-testid="session-discussion-message-status-${posts[0].localId}"]`);
        await vi.waitFor(() => expect(pendingRow()?.textContent).toContain(firstText));
        expect(thread.messages).toHaveLength(1);
        // Without it the line above the input empties and the whole thread moves with every message.
        expect(recipientChip()).not.toBeNull();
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


it.each([
    ['task', 'accepted'],
    ['task', 'refused'],
    ['task', 'answer-lost'],
    ['new', 'accepted'],
] as const)('keeps the first send and the next draft separate in %s when create is %s', async (firstSend, result) => {
    const release = createDeferred<void>();
    try {
        const { editor, host, creates, thread, render, getEditor } = await openDiscussion(result, release.promise, firstSend);
        await typeText(editor, firstText);
        await pressEnter(editor);
        await vi.waitFor(() => expect(creates).toHaveLength(1));
        expect(creates[0].firstMessage.content).toEqual(plainTextEnvelope(firstText));
        expect(document.activeElement).toBe(editor);

        await typeText(editor, nextText);
        expect(editor.textContent).toBe(nextText);
        expect(host.textContent).toContain(firstText);
        await pressEnter(editor);
        expect(creates).toHaveLength(1);

        await render(false);
        await render(true);
        expect((await getEditor()).textContent).toBe(nextText);

        await act(async () => release.resolve());
        if (result === 'refused') {
            await vi.waitFor(() => expect(host.textContent).toContain(firstText));
            expect((await getEditor()).textContent).toBe(nextText);
            expect(thread.messages).toHaveLength(0);
        } else {
            const nextSurface = firstSend === 'task' ? 'item-discussion-thread.timeline' : 'session-discussion-details';
            await vi.waitFor(() => expect(host.querySelector(`[data-testid="${nextSurface}"]`)).not.toBeNull());
            expect((await getEditor()).textContent).toBe(nextText);
            expect(thread.messages.map(message => message.content)).toEqual([plainTextEnvelope(firstText)]);
        }
        expect(creates).toHaveLength(1);
    } finally {
        await act(async () => release.resolve());
    }
});

it.each(['task', 'doc', 'new'] as const)('removes a refused %s comment and sends the newer words as its first comment', async firstSend => {
    const release = createDeferred<void>();
    try {
        const { editor, host, creates, thread, getEditor, comment, onDocCreated } = await openDiscussion('refused', release.promise, firstSend);
        const firstComposer = comment ? `artifact:passage-new:${comment.draftId}` : 'item-discussion-thread.first';
        const dismissId = firstSend === 'new' ? 'session-discussion-mutation-dismiss' : `${firstComposer}.dismiss`;
        const dismiss = () => host.querySelector<HTMLElement>(`[data-testid="${dismissId}"]`);
        await typeText(editor, firstText);
        await pressEnter(editor);
        await vi.waitFor(() => expect(creates).toHaveLength(1));
        if (comment) {
            const { ref, revision } = comment.passage;
            expect(creates[0].anchor).toEqual({ kind: 'doc', doc: { ref, revision } });
        }
        await typeText(editor, nextText);
        await act(async () => release.resolve());

        await vi.waitFor(() => expect(dismiss()).not.toBeNull());
        const label = dismiss()!.textContent;
        expect(thread.messages).toHaveLength(0);
        await act(async () => dismiss()!.click());

        await vi.waitFor(() => expect(dismiss()).toBeNull());
        expect(label).toBe(t('common.remove'));
        const nextEditor = await getEditor();
        expect(nextEditor.textContent).toBe(nextText);
        await act(async () => nextEditor.focus());
        await pressEnter(nextEditor);
        await vi.waitFor(() => expect(thread.messages).toHaveLength(1));
        expect(creates).toHaveLength(2);
        expect(creates[1].creationLocalId).not.toBe(creates[0].creationLocalId);
        expect(creates[1].firstMessage.localId).not.toBe(creates[0].firstMessage.localId);
        expect(thread.messages[0].content).toEqual(comment ? {
            t: 'plain', v: {
                kind: 'doc_passage_comment', passage: comment.passage,
                content: { v: 1, parts: [{ t: 'text', text: nextText }] },
            },
        } : plainTextEnvelope(nextText));
        if (comment) {
            const { ref, revision } = comment.passage;
            expect(creates[1].anchor).toEqual({ kind: 'doc', doc: { ref, revision } });
            expect(creates[1].firstMessage.replyTarget).toEqual({ kind: 'doc_passage', doc: { ref, revision } });
            await vi.waitFor(() => expect(onDocCreated).toHaveBeenCalledTimes(1));
        }
    } finally {
        await act(async () => release.resolve());
    }
});

it('retries the refused first comment once and keeps the newer words in the editor', async () => {
    const release = createDeferred<void>();
    try {
        const { editor, host, creates, thread, getEditor } = await openDiscussion('retryable-refusal', release.promise, 'task');
        const retry = () => host.querySelector<HTMLElement>('[data-testid="item-discussion-thread.first.retry"]');
        await typeText(editor, firstText);
        await pressEnter(editor);
        await vi.waitFor(() => expect(creates).toHaveLength(1));
        await typeText(editor, nextText);
        await act(async () => release.resolve());

        await vi.waitFor(() => expect(retry()?.textContent).toBe(t('session.collaboration.discussion.retry')));
        expect(host.querySelector('[data-testid="item-discussion-thread.first.dismiss"]')?.textContent)
            .toBe(t('common.remove'));
        expect(thread.messages).toHaveLength(0);
        await act(async () => retry()!.click());

        await vi.waitFor(() => expect(host.querySelector('[data-testid="item-discussion-thread.timeline"]')).not.toBeNull());
        expect((await getEditor()).textContent).toBe(nextText);
        expect(creates).toHaveLength(2);
        expect(creates[1].creationLocalId).toBe(creates[0].creationLocalId);
        expect(creates[1].firstMessage).toEqual(creates[0].firstMessage);
        expect(thread.messages.map(message => message.content)).toEqual([plainTextEnvelope(firstText)]);
    } finally {
        await act(async () => release.resolve());
    }
});
