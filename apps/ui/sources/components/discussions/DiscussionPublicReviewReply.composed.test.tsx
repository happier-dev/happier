import 'fake-indexeddb/auto';
// Enter the shared Action graph through its policy owner, as DiscussionDetailsView.source does.
import '@happier-dev/protocol/actions/actionApprovalPolicy';
import * as React from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { act, renderHook, renderScreen, standardCleanup } from '@/dev/testkit';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries, answerDiscussionThreadForTests } from '@/dev/testkit/harness/homeGovernanceHarness';
import { installDisconnectedServerSocketBoundary, restoreServerAccountForTest } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { createArtifactReadBatchHttpResponse, createPlainArtifactHttpFixture } from '@/dev/testkit/harness/artifactStoreBoundary';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { DiscussionParticipantsListResponseV1Schema } from '@happier-dev/protocol/discussions/participants';
import type { DiscussionPublicReviewLinkV1 } from '@happier-dev/protocol/discussions/models';
import type { DiscussionGuestPassOnDraft } from './discussionGuestReply';

const routerPush = vi.hoisted(() => vi.fn());
vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock({ router: { push: routerPush } }).module);
vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock().module);
// The host renderer has no measured viewport, so the canonical list boundary shows the rows.
vi.mock('@legendapp/list/react-native', async importOriginal => {
    const { createCapturingLegendListMock } = await import('@/dev/testkit/mocks/legendList');
    return createCapturingLegendListMock({ original: await importOriginal<Record<string, unknown>>(), renderItemLimit: 8, memoizeItems: true }).module;
});
// The vendor's browser Markdown adapter is outside this native platform harness.
vi.mock('react-native-enriched-markdown/lib/module/web/streamingReveal.js', () => ({
    splitStreamingRevealTextParts: (text: string) => [{ text, reveal: false }],
}));
const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
installDisconnectedServerSocketBoundary();
await loadSyncSingletonForTests();
const { DiscussionDetailsView } = await import('./DiscussionDetailsView');
const { useDiscussionPost } = await import('./useDiscussionPost');
const { GuestPassOnDestinations } = await import('./DiscussionGuestPassOn');
const { DropdownMenu } = await import('@/components/ui/forms/dropdown/DropdownMenu');
const { offerGuestPassOn, useDiscussionDraft } = await import('./useDiscussionDraft');
const { AppPaneProvider } = await import('@/components/appShell/panes/AppPaneProvider');
const { SurfaceStateSizeProvider } = await import('@/components/ui/surfaces/surfaceStateSize');
const { createDiscussionClient } = await import('@/sync/api/discussions/discussionActions');
const { createDiscussionRepository } = await import('@/sync/ops/discussions/discussionRepository');
const { primeServerFeaturesSnapshot } = await import('@/sync/api/capabilities/serverFeaturesClient');
const { discussionFailureLabel } = await import('./discussionFailureLabel');
const { flushSessionDraftLocally, getSessionDraftSnapshot, resetSessionDraftRepositoryForTests } = await import('@/sync/ops/sessionDrafts/sessionDraftRepository');
const { prepareSessionDraftPersistenceStorage } = await import('@/sync/ops/sessionDrafts/sessionDraftPersistenceStorage');
const { AgentInput } = await import('@/components/sessions/agentInput');
const { t } = await import('@/text');

let connection: Awaited<ReturnType<typeof restoreServerAccountForTest>> | undefined;
afterEach(async () => {
    await standardCleanup();
    await connection?.dispose();
    connection = undefined;
    await homes.reset();
});

const discussionId = 'committed-thread';
const link: DiscussionPublicReviewLinkV1 = { artifactId: 'shared-page', shareId: 'share-1', everyoneSeesComments: false };
const linkPath = '/v1/public-shares/share-1/review-comments';

function answerReviewedPage(serverId: string, header: Readonly<Record<string, unknown>> & Readonly<{ title: string }>) {
    const page = createPlainArtifactHttpFixture({ id: link.artifactId, header: { ...header }, title: header.title,
        body: '# Shared page', isDecrypted: true, headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1 }, 'alice');
    homes.artifacts(serverId).replaceStoredRow(page);
    homes.answer(serverId, 'POST /v1/artifacts/read', { select: async body => ({ body: await createArtifactReadBatchHttpResponse(body,
        artifactId => ({ artifactId, ok: true, recipientCensus: null, artifact: page })).json() }) });
}

/** The owner's link review with one comment by a guest; `answers` holds what reached the guest's side. */
async function openReview(name: string, publicReviewLinkV1: DiscussionPublicReviewLinkV1 | null | undefined, publicReviewArtifactId?: string) {
    const serverUrl = `https://public-review-${name}.test`;
    const serverIdentityId = `srv_public_review_${name}`;
    const serverId = await homes.addHome({ name: 'Review Home', serverUrl, serverIdentityId, accountId: 'alice', currentAccount: true });
    const features = createRootLayoutFeaturesResponse({ features: { sessions: { enabled: true, conversations: { enabled: true } } } });
    homes.answer(serverId, '/v1/features', { body: features });
    homes.answer(serverId, '/v1/features/authenticated', { body: features });
    primeServerFeaturesSnapshot({ serverId, snapshot: { status: 'ready', features } });
    const thread = answerDiscussionThreadForTests(homes, serverId, { loseCreate: false, loseFirstRejoin: false });
    homes.answer(serverId, `/v1/discussions/${discussionId}/participants`, { body: DiscussionParticipantsListResponseV1Schema.parse({
        discussionId, ownerAccountId: 'alice', access: 'owner', grants: [], participants: [],
    }) });
    connection = await restoreServerAccountForTest({ serverUrl, serverIdentityId, accountId: 'alice', request: homes.request });
    await prepareSessionDraftPersistenceStorage();
    const scope = { serverId, accountId: 'alice' };
    const client = createDiscussionClient({ scope, availability: 'available' });
    const created = await client.create({ creationLocalId: `review-${name}`, messageLocalId: 'review-root', title: 'Link review',
        content: { v: 1, parts: [{ t: 'text', text: 'Our own note.' }] } });
    if (created.kind !== 'succeeded') throw new Error(JSON.stringify(created));
    const stored = thread.stored()!;
    if (publicReviewLinkV1 !== undefined) Object.assign(stored.discussion, { publicReviewLinkV1 });
    // The Home names the reviewed page only to a reader that asks for it.
    if (publicReviewArtifactId) homes.answer(serverId, `/v1/discussions/${discussionId}`, { select: (_body, request) => ({
        body: { discussion: stored.discussion, ...(new URL(request.url).searchParams.get('reviewedArtifact') === '1' ? { publicReviewArtifactId } : {}) } }) });
    stored.discussion.messageSeq = 2;
    thread.messages.push({ ...stored.firstMessage, id: 'guest-comment', seq: 2, localId: null, authorAccountId: null, accountActor: null,
        producerV1: { v: 1, kind: 'public_share_guest', shareId: link.shareId },
        content: { t: 'plain', v: { v: 1, parts: [{ t: 'text', text: 'The date is wrong.' }], publicReview: { name: 'Sena',
            pin: { frameId: 'text_quote', nodeId: JSON.stringify({ kind: 'text_quote', exact: 'On 14 May' }), x: 0, y: 0 } } } } });
    const answers: Array<{ artifactId: string; comment: { localId: string; replyTo: string; content: { v: unknown } } }> = [];
    let refused: Readonly<{ status: number; body: unknown }> | undefined;
    answerReviewedPage(serverId, { kind: 'doc.v1', v: 1, title: 'Shared page' });
    homes.answer(serverId, 'GET /v1/public-shares', { body: { publicShares: [{ id: 'share-1', subject: { kind: 'artifact', id: link.artifactId },
        expiresAt: null, maxUses: null, useCount: 0, isConsentRequired: false, networkOff: false, createdAt: 1, updatedAt: 1, keyDerivation: 'fragment_v1' }] } });
    homes.answer(serverId, `GET ${linkPath}`, { body: { discussionId, nextBeforeSeq: null, comments: [] } });
    homes.answer(serverId, `POST ${linkPath}`, { select: input => {
        if (refused) return refused;
        const answer = input as (typeof answers)[number];
        answers.push(answer);
        thread.messages.push({ ...stored.firstMessage, id: 'owner-answer', seq: 3, localId: answer.comment.localId,
            content: answer.comment.content as typeof stored.firstMessage.content, replyTarget: { kind: 'message', messageId: answer.comment.replyTo } });
        return { body: { comment: { id: 'owner-answer', content: answer.comment.content, replyTo: answer.comment.replyTo, mine: true, createdAt: 3 } } };
    } });
    return { serverId, scope, client, thread, answers, refuse: (answer: typeof refused) => { refused = answer; } };
}

async function openPost(review: Awaited<ReturnType<typeof openReview>>) {
    const repository = createDiscussionRepository({ scope: review.scope, address: { serverId: review.serverId }, client: review.client });
    await repository.refreshDiscussion(discussionId);
    const draftAddress = { kind: 'discussion' as const, discussionId };
    const hook = await renderHook(() => {
        const snapshot = React.useSyncExternalStore(repository.subscribe, repository.getSnapshot);
        const draft = useDiscussionDraft({ scope: review.scope, address: draftAddress });
        return { draft, snapshot, post: useDiscussionPost({ scope: review.scope, discussionId, repository, mutations: snapshot.mutations,
            messages: snapshot.threads[discussionId]?.messages ?? [], draft, draftAddress, canPost: true, publicReviewName: 'Alice',
            // "Send to" addresses an Agent; an answer to a guest never carries it outside.
            recipientSelection: { prepareContent: content => 'kind' in content ? content : { ...content, parts: [
                { t: 'mention', participant: { kind: 'session', sessionId: 'agent-session' } }, ...content.parts] } } }) };
    });
    const send = async (text: string) => {
        await act(async () => { hook.getCurrent().draft.setText(text); });
        await act(async () => { await hook.getCurrent().post.send({ v: 1, parts: [{ t: 'text', text }] }); });
    };
    return { repository, hook, send };
}

it('answers a guest through the link, so the guest reads it, and keeps an ordinary message inside', async () => {
    const review = await openReview('answer', link);
    const { hook, send } = await openPost(review);
    await act(async () => { hook.getCurrent().draft.setReplyTarget({ kind: 'message', messageId: 'guest-comment' }); });
    await send('Fixed, thank you.');
    expect(review.answers).toEqual([{ artifactId: 'shared-page', comment: { localId: expect.any(String), replyTo: 'guest-comment',
        content: { t: 'plain', v: { v: 1, parts: [{ t: 'text', text: 'Fixed, thank you.' }], publicReview: { name: 'Alice' } } } } }]);
    expect(homes.requestsFor(`/v1/discussions/${discussionId}/messages`).filter(request => request.method === 'POST')).toEqual([]);
    await vi.waitFor(() => expect(hook.getCurrent().draft.text).toBe(''));
    await vi.waitFor(() => expect(hook.getCurrent().post.composerBlocked).toBe(false));
    expect(hook.getCurrent().snapshot.threads[discussionId]?.messages.at(-1)).toMatchObject({ id: 'owner-answer' });
    await hook.unmount();
});

it('keeps the text and the Discussion, and says the link is closed, when the Home no longer has it', async () => {
    const review = await openReview('closed', link);
    const { hook, send } = await openPost(review);
    await act(async () => { hook.getCurrent().draft.setReplyTarget({ kind: 'message', messageId: 'guest-comment' }); });
    review.refuse({ status: 404, body: { error: 'discussion_not_found' } });
    await send('Fixed, thank you.');
    const { post, draft, snapshot } = hook.getCurrent();
    expect(post.mutation).toMatchObject({ status: 'failed', errorCode: 'public_share_unavailable', recovery: 'dismiss' });
    expect(discussionFailureLabel(post.mutation?.errorCode)).toBe(t('session.collaboration.discussion.guestReplyClosed'));
    expect(post.composerBlocked).toBe(false);
    expect(draft.text).toBe('Fixed, thank you.');
    expect(snapshot.threads[discussionId]?.messages.map(message => message.id)).toContain('guest-comment');
    await hook.unmount();
});

it.each([
    ['only the guest', link, 'session-discussion-reply-guest-comment'],
    ['everyone', { ...link, everyoneSeesComments: true }, 'session-discussion-reply-guest-comment'],
    ['a closed link', null, null],
    ['somebody who does not own the link', undefined, null],
] as const)('offers Reply on a guest comment by what the link allows (%s)', async (name, publicReviewLink, reply) => {
    const review = await openReview(name.replaceAll(' ', '-'), publicReviewLink);
    const screen = await renderScreen(<AppPaneProvider><SurfaceStateSizeProvider size="pane"><DiscussionDetailsView
        target={{ kind: 'discussion', address: { serverId: review.serverId }, discussionId }} active standaloneSurface={false} /></SurfaceStateSizeProvider></AppPaneProvider>);
    await vi.waitFor(() => expect(screen.getTextContent()).toContain('The date is wrong.'));
    // The ordinary message keeps the same Reply.
    expect(screen.findHostByTestId('session-discussion-reply-committed-root')).not.toBeNull();
    expect(screen.findHostByTestId('session-discussion-select-guest-comment')).toBeNull();
    if (reply === null) {
        expect(screen.findHostByTestId('session-discussion-reply-guest-comment')).toBeNull();
        return;
    }
    await screen.pressByTestIdAsync(reply);
    await vi.waitFor(() => expect(screen.findHostByTestId('session-discussion-reply-outward')).not.toBeNull());
    expect(screen.getTextContent()).toContain(publicReviewLink?.everyoneSeesComments
        ? t('session.collaboration.discussion.guestReplyEveryone') : t('session.collaboration.discussion.guestReply', { name: 'Sena' }));
});

it('lets the signed-in Discussion reader react to a guest comment with no link reply', async () => {
    const review = await openReview('guest-reaction', null);
    const screen = await renderScreen(<AppPaneProvider><SurfaceStateSizeProvider size="pane"><DiscussionDetailsView
        target={{ kind: 'discussion', address: { serverId: review.serverId }, discussionId }} active standaloneSurface={false} /></SurfaceStateSizeProvider></AppPaneProvider>);
    await vi.waitFor(() => expect(screen.getTextContent()).toContain('The date is wrong.'));
    expect(screen.findHostByTestId('session-discussion-react-committed-root')).not.toBeNull();
    expect(screen.findHostByTestId('session-discussion-reply-guest-comment')).toBeNull();
    expect(screen.findHostByTestId('session-discussion-select-guest-comment')).toBeNull();
    expect(screen.findHostByTestId('session-discussion-react-guest-comment')).not.toBeNull();
});

it('sends a guest plain text from the composer, and never an answer without its file', async () => {
    const review = await openReview('composer', link);
    const screen = await renderScreen(<AppPaneProvider><SurfaceStateSizeProvider size="pane"><DiscussionDetailsView
        target={{ kind: 'discussion', address: { serverId: review.serverId }, discussionId }} active standaloneSurface={false} /></SurfaceStateSizeProvider></AppPaneProvider>);
    const composer = () => screen.root.findByType(AgentInput).props as React.ComponentProps<typeof AgentInput>;
    const chips = () => (composer().extraActionChips ?? []).map(chip => chip.key);
    await vi.waitFor(() => expect(screen.getTextContent()).toContain('The date is wrong.'));
    const inside = chips();
    await vi.waitFor(() => expect(composer().onAttachmentsAdded).toBeDefined());
    await act(async () => { composer().onAttachmentsAdded?.([], { sources: [{ kind: 'memory', name: 'notes.txt', bytes: new Uint8Array([1, 2, 3]) }] }); });
    await vi.waitFor(() => expect(composer().attachmentRowItems).toHaveLength(1));
    await screen.pressByTestIdAsync('session-discussion-reply-guest-comment');
    await vi.waitFor(() => expect(composer().onAttachmentsAdded).toBeUndefined());
    expect(screen.getTextContent()).toContain('The date is wrong.');
    // "Send to" leaves: an answer to a guest addresses nobody inside.
    expect(inside.length - chips().length).toBe(1);
    await act(async () => { composer().onChangeText('Fixed, thank you.'); });
    expect(composer().isSendDisabled).toBe(true);
    await act(async () => { composer().onSend(); });
    expect(review.answers).toEqual([]);
    expect(composer().value).toBe('Fixed, thank you.');
    const file = composer().attachmentRowItems?.find(item => item.key !== undefined && item.label === 'notes.txt');
    expect(file).toBeDefined();
    await act(async () => { file?.onRemove?.(); });
    await vi.waitFor(() => expect(composer().isSendDisabled).toBe(false));
    await act(async () => { composer().onSend(); });
    await vi.waitFor(() => expect(review.answers).toHaveLength(1));
    expect(review.answers[0]).toMatchObject({ comment: { replyTo: 'guest-comment', content: { v: { parts: [{ t: 'text', text: 'Fixed, thank you.' }] } } } });
    await vi.waitFor(() => expect(composer().value).toBe(''));
});

it('shows the words the guest marked and leads to them in the Document it names', async () => {
    const review = await openReview('document', link);
    const screen = await renderScreen(<AppPaneProvider><SurfaceStateSizeProvider size="pane"><DiscussionDetailsView
        target={{ kind: 'discussion', address: { serverId: review.serverId }, discussionId }} active standaloneSurface={false} /></SurfaceStateSizeProvider></AppPaneProvider>);
    await vi.waitFor(() => expect(screen.getTextContent()).toContain('On 14 May'));
    await screen.pressByTestIdAsync('discussion-reply-quote-guest-comment');
    expect(routerPush).toHaveBeenLastCalledWith('/artifacts/shared-page?thread=guest-comment&serverId=srv_public_review_document');
    await vi.waitFor(() => expect(screen.findHostByTestId('session-discussion-anchor')).not.toBeNull());
    await vi.waitFor(() => expect(screen.getTextContent()).toContain('Shared page'));
    await screen.pressByTestIdAsync('session-discussion-anchor');
    expect(routerPush).toHaveBeenLastCalledWith('/artifacts/shared-page?serverId=srv_public_review_document');
});

const passOnDraft = (serverId: string): DiscussionGuestPassOnDraft => ({ source: { v: 1 as const, discussion: { v: 1 as const, serverId, discussionId: 'link-review' }, messageId: 'guest-words' },
    contentVersion: 'b'.repeat(43), guestName: 'Lea', words: 'These three I’d take again.', localId: 'pass-on-1',
    question: null, marks: [], pictures: { kind: 'ready' as const, pictures: [] } });

async function openWithPassOn(name: string, namedReaders: readonly Readonly<{ accountId: string; name: string }>[], asked?: string) {
    const review = await openReview(name, undefined);
    if (asked) answerReviewedPage(review.serverId, { kind: 'design_preview.v1', title: 'Shared page', reviewQuestion: asked, frozenAt: 40 });
    homes.answer(review.serverId, `/v1/discussions/${discussionId}/participants`, { body: DiscussionParticipantsListResponseV1Schema.parse({
        discussionId, ownerAccountId: 'alice', access: 'owner', grants: [], participants: [], audiencePreview: { reviewedAudience: 'a'.repeat(43),
            homeReadable: false, namedReaders, hasUnnamedReaders: false, includesFutureTeamMembers: false } }) });
    // The Discussion page names its Home by the identity the Home signed in with, not by the saved profile's id.
    const homeId = `srv_public_review_${name}`;
    offerGuestPassOn({ ...review.scope, serverId: homeId }, discussionId, { draft: { ...passOnDraft(homeId),
        ...(asked ? { askedByLinkAt: 50, pictures: { kind: 'loading' as const } } : {}) }, review: { artifactId: link.artifactId } });
    const screen = await renderScreen(<AppPaneProvider><SurfaceStateSizeProvider size="pane"><DiscussionDetailsView
        target={{ kind: 'discussion', address: { serverId: review.serverId }, discussionId }} active standaloneSurface={false} /></SurfaceStateSizeProvider></AppPaneProvider>);
    await vi.waitFor(() => expect(screen.getTextContent()).toContain(t('session.collaboration.discussion.reviewedAudience.visibleTo', { who: 'Sam' })));
    const posts = () => homes.requestsFor(`/v1/discussions/${discussionId}/messages`).filter(request => request.method === 'POST');
    return { review, screen, posts };
}

it('shows a guest’s words and who would read them, and posts them only on Pass it on', async () => {
    const { review, screen, posts } = await openWithPassOn('pass-on', [{ accountId: 'alice', name: 'Alice' }, { accountId: 'sam', name: 'Sam' }]);
    expect(screen.getTextContent()).toContain('These three I’d take again.');
    // What the guest wrote on is named by its own title, also when nothing had read it before.
    await vi.waitFor(() => expect(screen.getTextContent()).toContain('Shared page'));
    expect(posts()).toEqual([]);
    await screen.pressByTestIdAsync('discussion-guest-pass-on-send');
    await vi.waitFor(() => expect(screen.findHostByTestId('discussion-guest-pass-on')).toBeNull());
    expect(posts()).toHaveLength(1);
    const posted = review.thread.messages.at(-1)!;
    expect(posted).toMatchObject({ localId: 'pass-on-1', content: { t: 'plain', v: {
        parts: [{ t: 'text', text: 'These three I’d take again.' }], forwardedGuest: { name: 'Lea' } } } });
    await vi.waitFor(() => expect(screen.findHostByTestId(`session-discussion-message-passed-on-${posted.id}`)).not.toBeNull());
});

it('quotes the question the link asked on the card and in the passed message', async () => {
    const question = 'Which of these would you take again?';
    const { review, screen } = await openWithPassOn('asked', [{ accountId: 'alice', name: 'Alice' }, { accountId: 'sam', name: 'Sam' }], question);
    await vi.waitFor(() => expect(screen.getTextContent(screen.findHostByTestId('discussion-guest-pass-on')!)).toContain(question));
    await screen.pressByTestIdAsync('discussion-guest-pass-on-send');
    await vi.waitFor(() => expect(screen.findHostByTestId('discussion-guest-pass-on')).toBeNull());
    expect(review.thread.messages.at(-1)).toMatchObject({ content: { v: { forwardedGuest: { name: 'Lea', question } } } });
    await vi.waitFor(() => expect(screen.getTextContent()).toContain(question));
});

it('sends nothing when the person keeps a guest’s words', async () => {
    const { screen, posts } = await openWithPassOn('keep', [{ accountId: 'sam', name: 'Sam' }]);
    await screen.pressByTestIdAsync('discussion-guest-pass-on-keep');
    expect(screen.findHostByTestId('discussion-guest-pass-on')).toBeNull();
    expect(screen.findHostByTestId('discussion-guest-pass-on-kept')).not.toBeNull();
    expect(posts()).toEqual([]);
});

it.each([['while the link is on', 'offer', link, undefined], ['after the link is off', 'offer-off', null, link.artifactId]] as const)(
    'offers Pass on for a guest’s words in the review, and for no other message there, %s', async (_when, name, reviewLink, reviewed) => {
    const review = await openReview(name, reviewLink, reviewed);
    const screen = await renderScreen(<AppPaneProvider><SurfaceStateSizeProvider size="pane"><DiscussionDetailsView
        target={{ kind: 'discussion', address: { serverId: review.serverId }, discussionId }} active standaloneSurface={false} /></SurfaceStateSizeProvider></AppPaneProvider>);
    await vi.waitFor(() => expect(screen.getTextContent()).toContain('The date is wrong.'));
    const offered = () => screen.findAllByType(DropdownMenu).filter(node => (node.props.items as readonly { id: string }[]).some(item => item.id === 'passOn'))
        .map(node => node.props.testID as string);
    await vi.waitFor(() => expect(offered()).toEqual(['session-discussion-message-menu-guest-comment']));
    if (!reviewLink) return;
    const destinationId = 'destination';
    const open = (id: string) => renderScreen(<AppPaneProvider><SurfaceStateSizeProvider size="pane"><DiscussionDetailsView
        target={{ kind: 'discussion', address: { serverId: review.serverId }, discussionId: id }} active standaloneSurface={false} />
    </SurfaceStateSizeProvider></AppPaneProvider>);
    const offer = screen.findAllByType(DropdownMenu)
        .find(node => node.props.testID === 'session-discussion-message-menu-guest-comment')!
        .props.items.find((item: { id: string }) => item.id === 'passOn')!.submenu!;
    const destination = answerDiscussionThreadForTests(homes, review.serverId, { discussionId: destinationId,
        loseCreate: false, loseFirstRejoin: false, losePost: true });
    const created = await review.client.create({ creationLocalId: 'other-discussion', messageLocalId: 'other-root',
        title: 'The other Discussion', content: { v: 1, parts: [{ t: 'text', text: 'Discussion opener.' }] } });
    expect(created.kind).toBe('succeeded');
    homes.answer(review.serverId, `/v1/discussions/${destinationId}/participants`, { body: DiscussionParticipantsListResponseV1Schema.parse({
        discussionId: destinationId, ownerAccountId: 'alice', access: 'owner', grants: [], participants: [],
        audiencePreview: { reviewedAudience: 'a'.repeat(43), homeReadable: false, namedReaders: [{ accountId: 'sam', name: 'Sam' }],
            hasUnnamedReaders: false, includesFutureTeamMembers: false },
    }) });
    const picker: React.ReactNode = offer.renderContent!({ maxHeight: 400, maxWidth: 400, placement: 'bottom', requestClose: () => {} });
    // The row supplies the selection callback; use the actual destination created above.
    if (!React.isValidElement<React.ComponentProps<typeof GuestPassOnDestinations>>(picker) || picker.type !== GuestPassOnDestinations) {
        throw new Error('The review did not provide its destination picker');
    }
    await act(async () => { picker.props.onChoose(destination.stored()!.discussion.id); });
    await screen.unmount();

    const scope = { ...review.scope, serverId: `srv_public_review_${name}` };
    const address = { kind: 'discussion' as const, discussionId: destinationId };
    const reload = async () => {
        await flushSessionDraftLocally({ scope, address });
        resetSessionDraftRepositoryForTests();
    };
    const waitForCard = async (screen: Awaited<ReturnType<typeof open>>) => {
        await vi.waitFor(() => {
            const card = screen.findHostByTestId('discussion-guest-pass-on');
            expect(card, screen.getTextContent()).not.toBeNull();
            expect(screen.getTextContent(card!)).toContain('The date is wrong.');
            expect(screen.getTextContent(card!)).toContain('Sam');
        });
    };
    await reload();
    // Read through the fresh draft owner before remounting. A surviving module-level card
    // would otherwise make an in-process reload appear to restore its words.
    const held = getSessionDraftSnapshot(scope, address)?.localSupplement.discussionGuestPassOn;
    expect(held).toMatchObject({ words: 'The date is wrong.', artifactId: link.artifactId,
        marks: [{ frameId: 'text_quote', draftId: expect.any(String) }] });
    expect(getSessionDraftSnapshot({ ...scope, accountId: 'someone-else' }, address)?.localSupplement ?? {}).toEqual({});

    const summary = destination.stored()!.discussion;
    const writable = summary.capabilities;
    Object.assign(summary, { capabilities: { ...writable, postMessages: false } });
    const readOnly = await open(destinationId);
    await vi.waitFor(() => {
        const refusal = readOnly.findHostByTestId('discussion-guest-pass-on-problem');
        expect(refusal, readOnly.getTextContent()).not.toBeNull();
        expect(readOnly.getTextContent(refusal!)).toContain(discussionFailureLabel('discussion_publication_read_only'));
    });
    expect(readOnly.getTextContent()).toContain('The date is wrong.');
    await readOnly.unmount();
    Object.assign(summary, { capabilities: writable });
    await reload();

    let reopened = await open(destinationId);
    await waitForCard(reopened);
    await reopened.pressByTestIdAsync('discussion-guest-pass-on-send');
    await vi.waitFor(() => expect(reopened.findHostByTestId('discussion-guest-pass-on-problem')).not.toBeNull());
    expect(destination.messages).toHaveLength(2);
    const firstPost = destination.messages.at(-1)!;
    expect(firstPost.localId).toBe(held?.localId);
    await reopened.unmount();
    await reload();

    reopened = await open(destinationId);
    await waitForCard(reopened);
    await reopened.pressByTestIdAsync('discussion-guest-pass-on-send');
    await vi.waitFor(() => expect(reopened.findHostByTestId('discussion-guest-pass-on')).toBeNull());
    expect(homes.requestsFor(`/v1/discussions/${destinationId}/messages`).filter(request => request.method === 'POST')).toHaveLength(2);
    expect(destination.messages).toHaveLength(2);
    expect(destination.messages.at(-1)).toEqual(firstPost);
    await reopened.unmount();
    await reload();
    expect(getSessionDraftSnapshot(scope, address)?.localSupplement.discussionGuestPassOn).toBeUndefined();
});
