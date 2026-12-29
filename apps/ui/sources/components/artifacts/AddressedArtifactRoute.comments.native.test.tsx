import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, expect, it, vi } from 'vitest';
import { captureDocPassageV1 } from '@happier-dev/protocol/artifacts/artifactPassageV1';
import { tryWriteServerEnabledBitInPlace } from '@happier-dev/protocol/features/serverEnabledBit';
import { standardCleanup } from '@/dev/testkit';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { createPlainArtifactHttpFixture } from '@/dev/testkit/harness/artifactStoreBoundary';
import { answerDiscussionThreadForTests, createHomeGovernanceHarness } from '@/dev/testkit/harness/homeGovernanceHarness';
import {
  createSessionFilesViewFixture,
  installSessionFilesViewBoundaries,
  prepareSessionFilesViewTestkit,
} from '@/components/sessions/files/views/sessionFilesViewTestkit';
import type { DecryptedArtifact } from '@/sync/domains/artifacts/artifactTypes';

const navigation = vi.hoisted(() => ({ params: {} as Record<string, string>, push: vi.fn() }));

// A phone reads its selection from the native text menu, so the page needs no browser DOM.
installSessionFilesViewBoundaries({ platformOS: 'ios' });
vi.doMock('expo-router', async () => {
  const { createExpoRouterMock } = await import('@/dev/testkit/mocks/router');
  return { ...createExpoRouterMock({ router: { push: navigation.push } }).module, useLocalSearchParams: () => navigation.params };
});
// The vendor's browser Markdown adapter is outside this native platform harness.
vi.doMock('react-native-enriched-markdown/lib/module/web/streamingReveal.js', () => ({
  splitStreamingRevealTextParts: (text: string) => [{ text, reveal: false }],
}));
await prepareSessionFilesViewTestkit();
await import('@/app/(app)/artifacts/[id]');
await import('@/components/discussions/DiscussionRouteScreen');

const ID = '10000000-0000-4000-8000-000000000001';
const COMMENT = 'Is this still right?';
const WAIT = { timeout: 10_000 };
const discussions = createHomeGovernanceHarness();
type Home = Awaited<ReturnType<typeof createSessionFilesViewFixture>> & Readonly<{
  name: string; accountId: string; serverId: string; serverIdentityId: string; body: string;
  thread: ReturnType<typeof answerDiscussionThreadForTests>;
}>;
let homes: Home[] = [];

afterEach(async () => {
  standardCleanup();
  for (const home of homes.reverse()) await home.dispose();
  homes = [];
  await discussions.reset();
  navigation.params = {};
  navigation.push.mockClear();
});

async function createHome(name: string, accountId: string, documentBody?: string): Promise<Home> {
  const features = createRootLayoutFeaturesResponse();
  for (const id of ['sharing.session', 'sessions.conversations'] as const) {
    if (!tryWriteServerEnabledBitInPlace(features, id, true)) throw new Error(`Cannot enable ${id}`);
  }
  const serverUrl = `https://${name}.test`;
  const serverIdentityId = `srv_${name.replace('-', '_')}`;
  const fixture = await createSessionFilesViewFixture({ serverUrl, serverIdentityId, accountId, featureOverrides: { features: features.features },
    request: async (url, init) => new URL(String(url)).pathname.startsWith('/v1/discussions')
      ? await discussions.request(url, init) : Response.json({}, { status: 404 }) });
  const body = documentBody ?? `Passage on ${name}.`;
  const artifact: DecryptedArtifact = { id: ID, sourceServerId: fixture.scope.serverId, title: `Notes on ${name}`, isDecrypted: true,
    header: { kind: 'markdown', title: `Notes on ${name}` }, body, ownerAccountId: accountId, access: 'owner', storageMode: 'plain',
    headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1 };
  fixture.artifacts.replaceStoredRow(createPlainArtifactHttpFixture(artifact, accountId));
  fixture.storage.getState().addArtifact(artifact);
  const serverId = await discussions.addHome({ name, serverUrl, serverIdentityId, accountId, credentials: fixture.credentials, active: false });
  const home = { ...fixture, name, accountId, serverId, serverIdentityId, body,
    thread: answerDiscussionThreadForTests(discussions, serverId, { accountId, loseCreate: false, loseFirstRejoin: false }) };
  homes.push(home);
  return home;
}

it('sends a comment to the Home its document link names, where the next open reads it', async () => {
  // Each Home is its own server and Account. Both hold a document under this id, because a
  // server stores a comment only beside a document it can read.
  const other = await createHome('other-home', 'alice-on-other');
  const current = await createHome('current-home', 'alice-on-current');
  const { ArtifactDetailScreen } = await import('@/app/(app)/artifacts/[id]');
  const { DiscussionRouteScreen } = await import('@/components/discussions/DiscussionRouteScreen');
  const { RoundButton } = await import('@/components/ui/buttons/RoundButton');
  const documentLink = { id: ID, serverId: other.serverId };
  navigation.params = documentLink;
  const page = await current.render(<ArtifactDetailScreen />);
  const passageMenu = () => page.findAllByType('EnrichedMarkdownText' as never)
    .find(run => String(run.props.markdown).includes(other.body))?.props.contextMenuItems as readonly {
      onPress: (event: { text: string; renderedText: string; selection: { start: number; end: number } }) => void;
    }[] | undefined;
  await vi.waitFor(() => expect(passageMenu()?.length).toBe(1), WAIT);
  await act(async () => passageMenu()![0]!.onPress({ text: 'Passage', renderedText: other.body, selection: { start: 0, end: 7 } }));
  expect(navigation.push).toHaveBeenCalledOnce();
  await page.unmount();

  // Follow the pushed route as it is, then write and send as a person does.
  navigation.params = Object.fromEntries(new URL(String(navigation.push.mock.calls[0]![0]), 'https://app.test').searchParams);
  const composer = await current.render(<DiscussionRouteScreen kind="new" />);
  await vi.waitFor(() => expect(composer.findByTestId('new-session-composer-input')).not.toBeNull(), WAIT);
  await act(async () => composer.changeTextByTestId('new-session-composer-input', COMMENT));
  await vi.waitFor(() => expect(composer.findByTestId('new-session-composer-send')?.props.disabled).toBe(false), WAIT);
  await composer.pressByTestIdAsync('new-session-composer-send');
  await vi.waitFor(() => expect(homes.flatMap(home => home.thread.messages)).not.toEqual([]), WAIT);

  expect(homes.map(home => ({ home: home.name, received: home.thread.messages.map(message => message.content) }))).toEqual([
    { home: 'other-home', received: [{ t: 'plain', v: {
      kind: 'doc_passage_comment',
      // The saved passage names the Home by its own identity, which every device knows it by.
      passage: expect.objectContaining({ quote: 'Passage', ref: { kind: 'doc', artifactId: ID, serverId: other.serverIdentityId } }),
      content: { v: 1, parts: [{ t: 'text', text: COMMENT }] },
    } }] },
    { home: 'current-home', received: [] },
  ]);
  // A refused send would leave no message, so also compare what was posted at all.
  const posted = discussions.requests.filter(request => request.method === 'POST' && request.path.startsWith('/v1/discussions'));
  expect(new Set(posted.map(request => request.serverId))).toEqual(new Set([other.serverId]));
  await composer.unmount();

  // The count comes from what each Home answers now: its stored message, or nothing.
  const sentBefore = discussions.requests.length;
  navigation.params = documentLink;
  const reopened = await current.render(<ArtifactDetailScreen />);
  await vi.waitFor(() => expect({
    comments: reopened.findAllByType(RoundButton).filter(button => button.props.testID === 'artifact:comments').map(button => button.props.title),
    asked: [...new Set(discussions.requests.slice(sentBefore).filter(request => request.path.includes(`anchorDocArtifactId=${ID}`)).map(request => request.serverId))],
    // Nothing is compared here; a failure shows every request the page sent.
    requests: discussions.requests.slice(sentBefore).map(request => `${request.method} ${request.serverId} ${request.path}`),
  }).toEqual({ comments: ['1'], asked: [other.serverId], requests: expect.any(Array) }), WAIT);
  const discussionId = other.thread.stored()!.discussion.id;
  navigation.params = { discussionId, serverId: other.serverId };
  const thread = await current.render(<DiscussionRouteScreen kind="discussion" />);
  await vi.waitFor(() => expect(thread.getTextContent()).toContain('Notes on other-home'), WAIT);
  expect(thread.getTextContent()).not.toContain('Notes on current-home');
  navigation.push.mockClear();
  await thread.pressByTestIdAsync('session-discussion-anchor');
  const anchorUrl = new URL(String(navigation.push.mock.lastCall?.[0]), 'https://app.test');
  expect(anchorUrl.pathname).toBe(`/artifacts/${ID}`);
  navigation.params = { id: ID, ...Object.fromEntries(anchorUrl.searchParams) };
  await thread.unmount();
  const anchor = await current.render(<ArtifactDetailScreen />);
  await vi.waitFor(() => expect(anchor.getTextContent()).toContain('Notes on other-home'), WAIT);
  expect(anchor.getTextContent()).not.toContain('Notes on current-home');
  await anchor.unmount();
  const replyRoute = `/v1/discussions/${discussionId}/messages`;
  discussions.answer(other.serverId, `POST ${replyRoute}`, {
    select: () => ({ status: 400, body: { error: 'discussion_encryption_mode_mismatch' } }),
  });
  const { ArtifactPassageThreadReply } = await import('./ArtifactPassageThreadReply');
  const { DiscussionComposer } = await import('@/components/discussions/DiscussionComposer');
  const { SurfaceStateCard } = await import('@/components/ui/surfaces/SurfaceStateCard');
  const margin = await current.render(<ArtifactPassageThreadReply serverId={other.serverId} discussionId={discussionId}
    resolveAccountLabel={() => null} resolveSessionLabel={() => null} onOpen={() => {}} />);
  const replyComposer = () => margin.findAllByType(DiscussionComposer)[0];
  const reply = 'Keep the refused margin reply.';
  await vi.waitFor(() => expect(replyComposer()).toBeDefined(), WAIT);
  await act(async () => replyComposer()!.props.onChange({ text: reply, mentions: [] }));
  await act(async () => replyComposer()!.props.onSend({ v: 1, parts: [{ t: 'text', text: reply }] }));
  const refusal = () => margin.findAllByType(SurfaceStateCard).find(card => card.props.kind === 'warning');
  await vi.waitFor(() => expect(refusal()?.props.title)
    .toBe('This item is encrypted now. Start a new comment here; your text is kept.'), WAIT);
  expect(discussions.requests.filter(request => request.method === 'POST' && request.path === replyRoute)
    .map(request => request.serverId)).toEqual([other.serverId]);
  expect(other.thread.messages).toHaveLength(1);
  await act(async () => refusal()!.props.action.onPress());
  expect(replyComposer()!.props.value.text).toBe(reply);
  discussions.answer(other.serverId, `POST ${replyRoute}`, {
    select: () => { throw new TypeError('Network request failed'); },
  });
  const queued = 'Keep the offline passage reply visible.';
  await act(async () => replyComposer()!.props.onChange({ text: queued, mentions: [] }));
  await act(async () => replyComposer()!.props.onSend({ v: 1, parts: [{ t: 'text', text: queued }] }));
  await vi.waitFor(() => expect(refusal()).toBeDefined(), WAIT);
  expect(replyComposer()!.props.value.text).toBe(queued);
  expect(other.thread.messages).toHaveLength(1);
  await margin.unmount();
  await reopened.unmount();
});

it('opens both addressed passage threads in a retained phone Doc', async () => {
  const beginning = 'Start of the release notes.';
  const ending = 'The rollback checklist is at the end.';
  const body = [beginning, ...Array.from({ length: 10 }, (_, index) => `Release detail ${index + 1}.`), ending].join('\n\n');
  const home = await createHome('passage-home', 'alice-on-passage-home', body);
  const scope = { serverId: home.scope.serverId, accountId: home.accountId };
  const { ArtifactDetailScreen } = await import('@/app/(app)/artifacts/[id]');
  const { DiscussionRouteScreen } = await import('@/components/discussions/DiscussionRouteScreen');
  const { createArtifactActionsClient } = await import('./artifactActionsClient');

  const writeComment = async (quote: string, comment: string, thread: Home['thread']) => {
    const start = body.indexOf(quote);
    const passage = captureDocPassageV1({
      ref: { kind: 'doc', artifactId: ID, serverId: scope.serverId },
      revision: { headerVersion: 1, bodyVersion: 1 }, source: body, range: { start, end: start + quote.length },
    });
    const { href } = createArtifactActionsClient(scope).startPassageComment(passage, 'plain');
    navigation.params = Object.fromEntries(new URL(href, 'https://app.test').searchParams);
    const composer = await home.render(<DiscussionRouteScreen kind="new" />);
    await vi.waitFor(() => expect(composer.findByTestId('new-session-composer-input')).not.toBeNull(), WAIT);
    await act(async () => composer.changeTextByTestId('new-session-composer-input', comment));
    await vi.waitFor(() => expect(composer.findByTestId('new-session-composer-send')?.props.disabled).toBe(false), WAIT);
    await composer.pressByTestIdAsync('new-session-composer-send');
    await vi.waitFor(() => expect(thread.stored()).not.toBeNull(), WAIT);
    await composer.unmount();
    return thread.stored()!;
  };
  const firstText = 'Check the start of the release notes.';
  const first = await writeComment(beginning, firstText, home.thread);
  const secondThread = answerDiscussionThreadForTests(discussions, home.serverId, {
    accountId: home.accountId, discussionId: 'second-thread', loseCreate: false, loseFirstRejoin: false,
  });
  const secondText = 'Confirm the rollback checklist.';
  const second = await writeComment(ending, secondText, secondThread);
  discussions.answer(home.serverId, 'GET /v1/discussions', { select: (_input, request) => {
    const query = new URL(request.url).searchParams;
    return { body: { discussions: query.get('anchorDocArtifactId') === ID
      ? [first, second].map(row => ({ ...row.discussion, firstMessage: row.firstMessage })) : [], nextCursor: null } };
  } });

  const deepLink = (thread: string) => ({ id: ID, serverId: home.serverId, thread });
  navigation.params = deepLink(first.discussion.id);
  const doc = await home.render(<ArtifactDetailScreen />);
  try {
    await vi.waitFor(() => expect(doc.getTextContent()).toContain(firstText), WAIT);
    navigation.params = deepLink(second.discussion.id);
    await doc.update(home.wrap(<ArtifactDetailScreen />));
    await vi.waitFor(() => expect(doc.getTextContent()).toContain(secondText), WAIT);
    expect(doc.getTextContent()).not.toContain(firstText);
  } finally { await doc.unmount(); }
});

it.each([
  { surface: 'new comment', text: '' },
  { surface: 'new comment', text: 'Ready to deploy' },
  { surface: 'reply', text: '' },
  { surface: 'reply', text: 'Ready to deploy' },
])('restores and sends a custom emoji in a $surface with draft text "$text"', async ({ surface, text }) => {
  const home = await createHome('passage-home', 'alice-on-passage-home');
  const scope = { serverId: home.scope.serverId, accountId: home.accountId };
  const { createArtifactActionsClient } = await import('./artifactActionsClient');
  const { ArtifactNewPassageThread } = await import('./ArtifactNewPassageThread');
  const { ArtifactPassageThreadReply } = await import('./ArtifactPassageThreadReply');
  const { DiscussionRouteScreen } = await import('@/components/discussions/DiscussionRouteScreen');
  const { seedDiscussionDraft } = await import('@/components/discussions/useDiscussionDraft');
  const { buildExpressionAttachment } = await import('@/components/expressions/expressionChoice');
  const { AgentInput } = await import('@/components/sessions/agentInput');

  const passage = captureDocPassageV1({
    ref: { kind: 'doc', artifactId: ID, serverId: scope.serverId },
    revision: { headerVersion: 1, bodyVersion: 1 },
    source: home.body,
    range: { start: 0, end: 7 },
  });
  const { draftId, href } = createArtifactActionsClient(scope).startPassageComment(passage, 'plain');
  let composer: React.ReactElement;
  if (surface === 'new comment') {
    // The full page can name a new discussion before it has any message text.
    seedDiscussionDraft({ scope, address: { kind: 'newDiscussion', draftId },
      title: 'Release notes', text: '', mentions: [] });
    composer = <ArtifactNewPassageThread scope={scope} comment={{ draftId, passage }}
      onCreated={() => {}} onOpenDiscussion={() => {}} onClose={() => {}} />;
  } else {
    navigation.params = Object.fromEntries(new URL(href, 'https://app.test').searchParams);
    const root = await home.render(<DiscussionRouteScreen kind="new" />);
    await vi.waitFor(() => expect(root.findByTestId('new-session-composer-input')).not.toBeNull(), WAIT);
    await act(async () => root.changeTextByTestId('new-session-composer-input', COMMENT));
    await vi.waitFor(() => expect(root.findByTestId('new-session-composer-send')?.props.disabled).toBe(false), WAIT);
    await root.pressByTestIdAsync('new-session-composer-send');
    await vi.waitFor(() => expect(home.thread.messages).toHaveLength(1), WAIT);
    await root.unmount();
    composer = <ArtifactPassageThreadReply serverId={home.serverId} discussionId={home.thread.stored()!.discussion.id}
      resolveAccountLabel={() => null} resolveSessionLabel={() => null} onOpen={() => {}} />;
  }

  const emoji = buildExpressionAttachment({ kind: 'pack_asset', packId: 'emoji-pack', assetId: 'ship', version: '2', label: 'ready' },
    'Emoji', 'emoji');
  const first = await home.render(composer);
  const expressionControl = () => first.findAllByType(AgentInput)[0]?.props.onExpressionAttachment;
  await vi.waitFor(() => expect(expressionControl()).toBeTypeOf('function'), WAIT);
  if (text) await act(async () => first.changeTextByTestId('new-session-composer-input', text));
  await act(async () => expressionControl()!(emoji, 'draft'));
  const previousMessages = home.thread.messages.length;
  await first.unmount();

  const reopened = await home.render(composer);
  const chip = `composer-attachment:${emoji.instanceId}`;
  expect(reopened.findByTestId(chip)).not.toBeNull();
  expect(reopened.findByTestId('new-session-composer-send')?.props.disabled).toBe(false);
  await reopened.pressByTestIdAsync('new-session-composer-send');
  await vi.waitFor(() => expect(home.thread.messages).toHaveLength(previousMessages + 1), WAIT);
  const message = { v: 1, parts: [...(text ? [{ t: 'text', text: `${text} ` }] : []), { t: 'expression', attachment: emoji }] };
  expect(home.thread.messages.at(-1)?.content).toEqual({ t: 'plain', v: surface === 'new comment'
    ? { kind: 'doc_passage_comment', passage: expect.objectContaining({ quote: 'Passage' }), content: message }
    : message });
  await reopened.unmount();
});
