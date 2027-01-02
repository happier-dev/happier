import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { DocPassageRefV1 } from '@happier-dev/protocol/artifacts/artifactCollaborationV1';
import type { DiscussionOpenedMessageV1 } from '@happier-dev/protocol/discussions/actions';

import { createSessionFixture, renderScreen, standardCleanup } from '@/dev/testkit';
import { serveAccountHomes } from '@/dev/testkit/harness/actionHomesHttpHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { storage } from '@/sync/domains/state/storageStore';
import { buildSessionListRenderableFromSession } from '@/sync/domains/session/listing/sessionListRenderable';
import { sessionListRuntimeClock } from '@/hooks/session/sessionListRuntimeClock';
import type { DocPassageMarginThread } from './docPassageMargin';
import { Avatar } from '@/components/ui/avatar/Avatar';
import { resolveAccountActorPresentation } from '@/sync/domains/account/accountActorPresentation';
import { buildDiscussionRequesterApprovalArtifact } from '@/dev/testkit/fixtures/discussionRequesterApprovalArtifact';

const navigation = vi.hoisted(() => ({ push: vi.fn() }));
vi.mock('@/text', async () => {
  const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
  return createTextModuleMock();
});
vi.mock('expo-router', async () => {
  const { createExpoRouterMock } = await import('@/dev/testkit/mocks/router');
  return createExpoRouterMock({ router: { push: navigation.push } }).module;
});

// An approval's button asks the running sync for its Session's rows.
await loadSyncSingletonForTests();
const { createArtifactActionsClient } = await import('./artifactActionsClient');
const { ArtifactPassageThreadCard } = await import('./ArtifactPassageThreadCard');
const { getSessionComposerDraftSnapshot } = await import('@/sync/ops/sessionDrafts/sessionDraftRepository');
const { ArtifactPassageThreadReply } = await import('./ArtifactPassageThreadReply');

afterEach(() => standardCleanup());

const ref = { kind: 'doc' as const, artifactId: 'runbook', serverId: 'home' };
const firstQuote = 'Up to 5 tries';
const firstPassage: DocPassageRefV1 = { ref, revision: { headerVersion: 1, bodyVersion: 2 }, range: { start: 0, end: firstQuote.length }, quote: firstQuote };
const laterPassage: DocPassageRefV1 = { ref, revision: { headerVersion: 1, bodyVersion: 5 }, range: { start: 4, end: 20 }, quote: 'Up to 3 attempts' };
const root: DiscussionOpenedMessageV1 = {
  id: 'm1', discussionId: 'thread-1', seq: 1, authorAccountId: 'ben', accountActor: null, createdAt: 1,
  localId: null, mentionedAccountIds: [], producerV1: null,
  messageRef: { kind: 'discussion', discussion: { serverId: 'home', discussionId: 'thread-1' }, messageId: 'm1' },
  replyTarget: { kind: 'doc_passage', doc: { ref, revision: firstPassage.revision } },
  content: { kind: 'doc_passage_comment', passage: firstPassage, content: { v: 1, parts: [{ t: 'text', text: 'Still right?' }] } },
};
const thread = (
  location: DocPassageMarginThread['location'], passage: DocPassageRefV1 = firstPassage,
): Extract<DocPassageMarginThread<DiscussionOpenedMessageV1>, { guest: null }> => ({ id: 'thread-1', guest: null, discussionId: 'thread-1', passage, original: firstPassage, location, root,
  quote: passage.quote, quoteRevision: passage.revision,
  replies: [], proposal: null, acceptedProposal: null, suggestion: null });

async function mount(input: Readonly<{ thread: DocPassageMarginThread<DiscussionOpenedMessageV1>; attaching?: boolean; serverId?: string }>) {
  const handlers = { onReattach: vi.fn(), onCancelReattach: vi.fn(), onOpenHistory: vi.fn() };
  const screen = await renderScreen(
    <ArtifactPassageThreadCard thread={input.thread} focused={false} attaching={input.attaching === true}
      client={createArtifactActionsClient({ serverId: input.serverId ?? 'home', accountId: 'alice' }, vi.fn() as never)}
      docRead={{ status: 'loading' }} mountThread={() => () => {}} viewerAccountId="alice"
      onFocus={() => {}} onOpen={() => {}} {...handlers} />,
  );
  return { screen, ...handlers };
}
const id = 'artifact:passage-thread:thread-1';

describe('ArtifactPassageThreadCard re-attachment', () => {
  it('offers the originating Doc thread the same in-place review for its agent edit proposal as the Session', async () => {
    const previousState = storage.getState();
    const { Modal } = await import('@/modal');
    vi.spyOn(Modal, 'show').mockReturnValue('doc-proposal-review');
    try {
      const approval = buildDiscussionRequesterApprovalArtifact({ serverId: 'home', discussionId: 'thread-1',
        originMessageId: root.id, requesterAccountId: 'alice', actionId: 'doc.edit.propose' });
      await act(async () => storage.setState({ isDataReady: true }));
      const view = await mount({ thread: thread({ state: 'exact', range: firstPassage.range }) });
      expect(view.screen.findByTestId('session-discussion-waiting-approval-review')).toBeNull();
      await act(async () => storage.getState().applyArtifacts([approval]));
      await view.screen.pressByTestIdAsync('session-discussion-waiting-approval-review');
      expect(Modal.show).toHaveBeenCalledWith(expect.objectContaining({
        props: expect.objectContaining({ artifactId: approval.id, serverId: 'home' }),
      }));
    } finally {
      await act(async () => storage.setState(previousState));
    }
  });

  it('carries the document Home in the return link when opening an approval', async () => {
    const previousState = storage.getState();
    try {
      const approval = buildDiscussionRequesterApprovalArtifact({ serverId: 'home', discussionId: 'thread-1',
        originMessageId: root.id, requesterAccountId: 'alice', executionAccountId: 'ben' });
      await act(async () => {
        storage.setState({ isDataReady: true });
        storage.getState().applyArtifacts([approval]);
      });
      const { screen } = await mount({ thread: thread({ state: 'exact', range: firstPassage.range }) });
      await screen.pressByTestIdAsync('approval-requester-thread-open');
      const opened = new URL(navigation.push.mock.lastCall?.[0], 'https://app.test');
      expect(opened.searchParams.get('completionHref')).toBe('/artifacts/runbook?serverId=home');
    } finally {
      await act(async () => storage.setState(previousState));
    }
  });

  it('keeps the same person avatar identity in the Doc root and latest reply as in the Discussion', async () => {
    const source = thread({ state: 'exact', range: firstPassage.range });
    const actor = { v: 1 as const, accountId: 'ben', profile: { firstName: null, lastName: null, username: null, name: 'Ben', avatarUrl: null } };
    const message = { ...root, accountActor: actor };
    const view = await mount({ thread: { ...source, root: message, replies: [{ ...message, id: 'reply', seq: 2 }] } });
    const expected = resolveAccountActorPresentation({ ...actor, serverId: 'home' }, { serverId: 'home', accountId: 'alice' }).avatar;
    expect(view.screen.findAllByType(Avatar).map(node => node.props.id)).toEqual([expected.id, expected.id]);
  });

  it('lets the ages of a comment and its latest reply grow while the thread stays beside the Doc', async () => {
    const message = { ...root, createdAt: Date.now() - 7 * 3_600_000 };
    const view = await mount({ thread: { ...thread({ state: 'exact', range: firstPassage.range }), root: message,
      replies: [{ ...message, id: 'reply', seq: 2, createdAt: Date.now() - 3 * 3_600_000 }] } });
    const text = () => view.screen.getTextContent();
    expect(text()).toContain('time.compactAge.hours(count=7)');
    expect(text()).toContain('time=time.compactAge.hours(count=3)');
    vi.useFakeTimers({ now: Date.now(), toFake: ['Date', 'setTimeout', 'clearTimeout'] });
    try {
        // The App's one clock takes up the timers of this test.
        await act(async () => { sessionListRuntimeClock.requestWake({}, Date.now() + 1); vi.advanceTimersByTime(1); });
        await act(async () => { vi.advanceTimersByTime(3_660_000); });
      expect(text()).toContain('time.compactAge.hours(count=8)');
      expect(text()).toContain('time=time.compactAge.hours(count=4)');
    } finally {
        vi.useRealTimers();
    }
  });

  it('renders typed Discussion mentions through the shared chips beside the Doc passage', async () => {
    const source = thread({ state: 'exact', range: { start: 0, end: 11 } });
    const view = await mount({ thread: { ...source, root: { ...source.root, content: {
      v: 1,
      parts: [
        { t: 'text', text: 'Ask ' },
        { t: 'mention', participant: { kind: 'account', accountId: 'alice' } },
        { t: 'text', text: ' about this passage' },
      ],
    } } } });
    const run = view.screen.findAllByType('EnrichedMarkdownText')[0];
    expect(run?.props.markdown).toBe('Ask [artifacts.browser.passage.you](happier-ref:account:alice) about this passage');
    expect(run?.props.selectable).toBe(true);
  });

  it('names a mentioned person who has written nothing in the thread', async () => {
    const home = await serveAccountHomes({ homes: [{ key: 'home', serverUrl: 'https://doc-mention.test', accountId: 'alice' }],
      route: request => request.path === '/v1/user/profiles' ? Response.json({ users: [{ id: 'carol', name: 'Carol', firstName: '', lastName: null,
        username: 'carol', avatar: null, bio: null, status: 'none', publicKey: null }] }) : undefined });
    try {
      const source = thread({ state: 'exact', range: firstPassage.range });
      const { screen } = await mount({ serverId: home.homes.home!.id, thread: { ...source, root: { ...source.root, content: {
        v: 1, parts: [{ t: 'mention', participant: { kind: 'account', accountId: 'carol' } }, { t: 'text', text: ' Is nine right?' }],
      } } } });
      await vi.waitFor(() => expect(screen.findAllByType('EnrichedMarkdownText')[0]?.props.markdown)
        .toBe('[Carol](happier-ref:account:carol) Is nine right?'));
      await screen.unmount();
    } finally { await home.dispose(); }
  });

  it('renders a message without mentions as Markdown too, so an answer keeps its emphasis and code blocks', async () => {
    const source = thread({ state: 'exact', range: { start: 0, end: 11 } });
    const markdown = '1. **Choose names** that describe intent.\n\n```ts\nconst activeUsers = users.filter(isActive);\n```';
    const view = await mount({ thread: { ...source, root: { ...source.root, content: { v: 1, parts: [{ t: 'text', text: markdown }] } } } });
    const runs = view.screen.findAllByType('EnrichedMarkdownText');
    expect(runs[0]?.props.markdown).toBe('1. **Choose names** that describe intent.');
    expect(view.screen.getTextContent()).toContain('const activeUsers = users.filter(isActive);');
    expect(view.screen.getTextContent()).not.toContain('```');
  });

  it('keeps a sent Session mention named beside its Doc passage even before that Session answers', async () => {
    const previousState = storage.getState();
    try {
      const session = createSessionFixture({ id: 'runbook-agent', serverId: 'home', metadataLayoutVersion: 1,
        metadata: { path: '', host: '' }, ownerMetadataView: { name: 'Support runbook', host: 'box', path: '/runbook' } });
      await act(async () => storage.setState({ sessionListRowsByServerId: { home: { 'runbook-agent': buildSessionListRenderableFromSession(session) } } }));
      const source = thread({ state: 'exact', range: firstPassage.range });
      const view = await mount({ thread: { ...source, root: { ...source.root, content: {
        v: 1, parts: [{ t: 'text', text: 'Ask ' }, { t: 'mention', participant: { kind: 'session', sessionId: 'runbook-agent' } }],
      } } } });
      expect(view.screen.findAllByType('EnrichedMarkdownText')[0]?.props.markdown)
        .toBe('Ask [Support runbook](happier-ref:session:runbook-agent)');
    } finally {
      await act(async () => storage.setState(previousState));
    }
  });

  it('offers to attach a changed passage to new text, beside its revision, and asks for the selection while attaching', async () => {
    const view = await mount({ thread: thread({ state: 'detached' }) });
    expect(view.screen.findByTestId(`${id}.compare`)).not.toBeNull();
    await act(async () => view.screen.findByTestId(`${id}.reattach`)!.props.onPress());
    expect(view.onReattach).toHaveBeenCalledOnce();
    const attaching = await mount({ thread: thread({ state: 'detached' }), attaching: true });
    expect(attaching.screen.findByTestId(`${id}.reattach`)).toBeNull();
    expect(attaching.screen.findByTestId(`${id}.reattaching`)).not.toBeNull();
    await act(async () => attaching.screen.findByTestId(`${id}.reattach-cancel`)!.props.onPress());
    expect(attaching.onCancelReattach).toHaveBeenCalledOnce();
  });

  it('offers nothing for a passage that is still placed and keeps the original quote and version of a re-attached thread', async () => {
    const placed = await mount({ thread: thread({ state: 'exact', range: { start: 0, end: 11 } }) });
    expect(placed.screen.findByTestId(`${id}.reattach`)).toBeNull();
    expect(placed.screen.findByTestId(`${id}.earlier`)).toBeNull();
    const moved = await mount({ thread: thread({ state: 'exact', range: laterPassage.range }, laterPassage) });
    expect(moved.screen.findByTestId(`${id}.reattach`)).toBeNull();
    expect(moved.screen.getTextContent()).toContain('Up to 3 attempts');
    expect(moved.screen.findByTestId(`${id}.earlier`)).not.toBeNull();
    expect(moved.screen.getTextContent()).toContain('Up to 5 tries');
  });

  it('opens the version of the displayed accepted quote after newer edits detach it', async () => {
    const view = await mount({ thread: {
      ...thread({ state: 'detached' }, laterPassage),
      quote: laterPassage.quote,
      quoteRevision: laterPassage.revision,
    } });
    const text = view.screen.getTextContent();
    expect(text).toContain(laterPassage.quote);
    expect(text).toContain(firstPassage.quote);
    expect(text).not.toContain(`artifacts.browser.passage.changedReason(n=${laterPassage.revision.bodyVersion})`);
    await view.screen.pressByTestIdAsync(`${id}.compare`);
    expect(view.onOpenHistory).toHaveBeenCalledWith(laterPassage.revision.bodyVersion);
  });

  it('names who suggested the edit on its card, since the margin shows the suggestion without its message byline', async () => {
    const source = thread({ state: 'exact', range: { start: 0, end: 11 } });
    const proposal: DiscussionOpenedMessageV1 = {
      ...root, id: 'm2', seq: 2, createdAt: 2,
      authorAccountId: 'mei', accountActor: { accountId: 'mei', profile: { name: 'Mei Kato' } } as DiscussionOpenedMessageV1['accountActor'],
      messageRef: { ...root.messageRef, messageId: 'm2' },
      replyTarget: { kind: 'message', messageId: 'm1' },
      content: { kind: 'doc_edit_proposal', proposal: {
        target: firstPassage, baseRevision: firstPassage.revision, before: firstPassage.quote, after: 'Up to 3 attempts', reason: 'Budget changed.',
      } },
    };
    const view = await mount({ thread: { ...source, replies: [proposal], proposal } });
    const card = view.screen.findByTestId(`${id}.proposal`);
    expect(card).not.toBeNull();
    const cardText = card!.findAll((node) => typeof node.props?.children === 'string').map((node) => node.props.children).join(' ');
    expect(cardText).toContain('Mei Kato');
  });

  it('leaves every suggestion to its card and shows the last thing somebody said in the reply line', async () => {
    const suggestion = (messageId: string, seq: number): DiscussionOpenedMessageV1 => ({
      ...root, id: messageId, seq, createdAt: seq,
      messageRef: { ...root.messageRef, messageId }, replyTarget: { kind: 'message', messageId: 'm1' },
      content: { kind: 'doc_edit_proposal', proposal: {
        target: firstPassage, baseRevision: firstPassage.revision, before: firstPassage.quote, after: `After ${messageId}`, reason: 'Budget changed.',
      } },
    });
    const said: DiscussionOpenedMessageV1 = { ...root, id: 'm2', seq: 2, createdAt: 2,
      messageRef: { ...root.messageRef, messageId: 'm2' }, replyTarget: { kind: 'message', messageId: 'm1' },
      content: { v: 1, parts: [{ t: 'text', text: 'Three is enough.' }] } };
    const first = suggestion('m3', 3);
    const second = suggestion('m4', 4);
    const source = thread({ state: 'exact', range: { start: 0, end: 11 } });
    const onlySuggestions = await mount({ thread: { ...source, replies: [first, second], proposal: second } });
    expect(onlySuggestions.screen.findByTestId(`${id}.reply`)).toBeNull();
    expect(onlySuggestions.screen.findByTestId(`${id}.proposal`)).not.toBeNull();
    standardCleanup();
    const talked = await mount({ thread: { ...source, replies: [said, first, second], proposal: second } });
    const line = talked.screen.findByTestId(`${id}.reply`)!;
    expect(line.findAll((node) => node.props?.message?.id === said.id).length).toBeGreaterThan(0);
  });

  it('names an agent reply by its Session in the latest-reply line, not as the Account that runs it', async () => {
    const previousState = storage.getState();
    try {
      const agentSession = createSessionFixture({ id: 'runbook-agent', serverId: 'home', metadataLayoutVersion: 1,
        metadata: { path: '', host: '' }, ownerMetadataView: { name: 'Support runbook', host: 'box', path: '/runbook' } });
      await act(async () => {
        storage.setState({ sessionListRowsByServerId: { home: { 'runbook-agent': buildSessionListRenderableFromSession(agentSession) } } });
      });
      const source = thread({ state: 'exact', range: { start: 0, end: 11 } });
      const reply: DiscussionOpenedMessageV1 = {
        ...root, id: 'm2', seq: 2, createdAt: 2, authorAccountId: 'alice',
        producerV1: { kind: 'agent', sessionId: 'runbook-agent' } as DiscussionOpenedMessageV1['producerV1'],
        messageRef: { ...root.messageRef, messageId: 'm2' }, replyTarget: { kind: 'message', messageId: 'm1' },
        content: { v: 1, parts: [{ t: 'text', text: 'Updated.' }] },
      };
      const view = await mount({ thread: { ...source, replies: [reply] } });
      const line = view.screen.findByTestId(`${id}.reply`);
      expect(view.screen.getTextContent(line!)).toContain('Support runbook');
    } finally {
      await act(async () => { storage.setState(previousState); });
    }
  });

  it('draws an agent reply with the Agent\'s mark, never the face of the Account that runs it', async () => {
    const source = thread({ state: 'exact', range: { start: 0, end: 11 } });
    const actor = { v: 1 as const, accountId: 'alice', profile: { firstName: null, lastName: null, username: null, name: 'QA owner', avatarUrl: null } };
    const reply: DiscussionOpenedMessageV1 = {
      ...root, id: 'm2', seq: 2, createdAt: 2, authorAccountId: 'alice', accountActor: actor,
      producerV1: { kind: 'agent', sessionId: 'runbook-agent' } as DiscussionOpenedMessageV1['producerV1'],
      messageRef: { ...root.messageRef, messageId: 'm2' }, replyTarget: { kind: 'message', messageId: 'm1' },
      content: { v: 1, parts: [{ t: 'text', text: 'Updated.' }] },
    };
    const view = await mount({ thread: { ...source, replies: [reply] } });
    const line = view.screen.findByTestId(`${id}.reply`)!;
    expect(line.findAllByType(Avatar)).toHaveLength(0);
    expect(line.findAll((node) => node.props?.testID === `${id}.reply.face-agent`).length).toBeGreaterThan(0);
  });

  it('puts the suggestion before the conversation, names its Agent and says once that the passage changed', async () => {
    const previousState = storage.getState();
    try {
      const agentSession = createSessionFixture({ id: 'runbook-agent', serverId: 'home', metadataLayoutVersion: 1,
        metadata: { path: '', host: '', v: 1, agentPresentation: { v: 1, agentId: 'claude' } }, ownerMetadataView: { name: 'Write one line about refund timing, then say done', host: 'box', path: '/runbook' } });
      await act(async () => {
        storage.setState({ sessionListRowsByServerId: { home: { 'runbook-agent': buildSessionListRenderableFromSession(agentSession) } } });
      });
      const byAgent = (messageId: string, seq: number, content: DiscussionOpenedMessageV1['content']): DiscussionOpenedMessageV1 => ({
        ...root, id: messageId, seq, createdAt: seq, authorAccountId: 'alice', content,
        producerV1: { kind: 'agent', sessionId: 'runbook-agent' } as DiscussionOpenedMessageV1['producerV1'],
        messageRef: { ...root.messageRef, messageId }, replyTarget: { kind: 'message', messageId: 'm1' },
      });
      const proposal = byAgent('m2', 2, { kind: 'doc_edit_proposal', proposal: {
        target: firstPassage, baseRevision: firstPassage.revision, before: firstPassage.quote, after: 'Up to 3 attempts', reason: 'Budget changed.',
      } });
      const reply = byAgent('m3', 3, { v: 1, parts: [{ t: 'text', text: 'Suggested below.' }] });
      const orderOf = (screen: Awaited<ReturnType<typeof mount>>['screen']) => [...new Set(screen.findAll((node) => typeof node.type === 'string'
        && [`${id}.proposal`, `${id}.reply`, `${id}.detached`].includes(node.props?.testID)).map((node) => node.props.testID.slice(id.length + 1)))];
      const open = await mount({ thread: { ...thread({ state: 'detached' }), replies: [proposal, reply], proposal } });
      expect(orderOf(open.screen)).toEqual(['proposal', 'reply', 'detached']);
      const title = open.screen.findByTestId(`${id}.proposal`)!
        .findAll((node) => typeof node.props?.children === 'string').map((node) => node.props.children).join(' ');
      expect(title).toContain('artifacts.browser.proposal.titleBy(who=Claude)');
      expect(open.screen.getTextContent().split('artifacts.browser.passage.changed')).toHaveLength(2);

      const settled = { ...proposal, docEditProposalDispositionV1: { state: 'declined', decidedBy: { accountId: 'alice' }, decidedAt: 4 } } as unknown as DiscussionOpenedMessageV1;
      const decided = await mount({ thread: { ...thread({ state: 'exact', range: { start: 0, end: 11 } }), replies: [settled, reply], proposal: settled } });
      expect(orderOf(decided.screen)).toEqual(['proposal', 'reply']);
    } finally {
      await act(async () => { storage.setState(previousState); });
    }
  });

  it('opens the reply composer after the thread\'s outcome card, never between the message and its outcome', async () => {
    const source = thread({ state: 'exact', range: { start: 0, end: 11 } });
    const proposal: DiscussionOpenedMessageV1 = {
      ...root, id: 'm2', seq: 2, createdAt: 2,
      messageRef: { ...root.messageRef, messageId: 'm2' }, replyTarget: { kind: 'message', messageId: 'm1' },
      content: { kind: 'doc_edit_proposal', proposal: {
        target: firstPassage, baseRevision: firstPassage.revision, before: firstPassage.quote, after: 'Up to 3 attempts', reason: 'Budget changed.',
      } },
    };
    const screen = await renderScreen(
      <ArtifactPassageThreadCard thread={{ ...source, replies: [proposal], proposal }} focused attaching={false}
        client={createArtifactActionsClient({ serverId: 'home', accountId: 'alice' }, vi.fn() as never)}
        docRead={{ status: 'loading' }} mountThread={() => () => {}} viewerAccountId="alice"
        onFocus={() => {}} onOpen={() => {}} onReattach={vi.fn()} onCancelReattach={vi.fn()} onOpenHistory={vi.fn()} />,
    );
    // The composer mounts last in the card (it draws nothing here without a postable Discussion, so its mount is the fact).
    const order = screen.findAll((node) => node.type === ArtifactPassageThreadReply
      || (typeof node.type === 'string' && node.props?.testID === `${id}.proposal`)).map((node) => node.type === ArtifactPassageThreadReply ? 'composer' : 'proposal');
    expect(order[0]).toBe('proposal');
    expect(order.at(-1)).toBe('composer');
  });

  it('asks for a new suggestion in the thread beside the Doc, without leaving the Doc', async () => {
    const source = thread({ state: 'detached' });
    const proposal: DiscussionOpenedMessageV1 = {
      ...root, id: 'm2', seq: 2, createdAt: 2,
      messageRef: { ...root.messageRef, messageId: 'm2' }, replyTarget: { kind: 'message', messageId: 'm1' },
      content: { kind: 'doc_edit_proposal', proposal: {
        target: firstPassage, baseRevision: firstPassage.revision, before: firstPassage.quote, after: 'Up to 3 attempts', reason: 'Budget changed.',
      } },
    };
    const docRead = { status: 'ready', value: { ref, openCommentCount: 1, artifact: {
      artifactId: 'runbook', ownerAccountId: 'alice', access: 'owner', publicAudience: 'none', header: { title: 'Runbook' },
      seq: 1, createdAt: 1, updatedAt: 2, body: 'No limit any more', revision: laterPassage.revision,
    } } } as unknown as React.ComponentProps<typeof ArtifactPassageThreadCard>['docRead'];
    const onFocus = vi.fn();
    const screen = await renderScreen(
      <ArtifactPassageThreadCard thread={{ ...source, replies: [proposal], proposal }} focused={false} attaching={false}
        client={createArtifactActionsClient({ serverId: 'home', accountId: 'alice' }, vi.fn() as never)}
        docRead={docRead} mountThread={() => () => {}} viewerAccountId="alice"
        onFocus={onFocus} onOpen={() => {}} onReattach={vi.fn()} onCancelReattach={vi.fn()} onOpenHistory={vi.fn()} />,
    );
    await act(async () => { await screen.pressByTestIdAsync(`${id}.proposal.askRedo`); });
    expect(getSessionComposerDraftSnapshot({ serverId: 'home', accountId: 'alice' }, { kind: 'discussion', discussionId: 'thread-1' })
      ?.composer.text.value).toContain('artifacts.browser.proposal.redoRequest');
    expect(onFocus).toHaveBeenCalledOnce();
    expect(navigation.push).not.toHaveBeenCalled();
  });

  it('names an agent suggestion by its Session on the proposal card, not as the Account that runs it', async () => {
    const previousState = storage.getState();
    try {
      const agentSession = createSessionFixture({ id: 'runbook-agent', serverId: 'home', metadataLayoutVersion: 1,
        metadata: { path: '', host: '' }, ownerMetadataView: { name: 'Support runbook', host: 'box', path: '/runbook' } });
      await act(async () => {
        storage.setState({ sessionListRowsByServerId: { home: { 'runbook-agent': buildSessionListRenderableFromSession(agentSession) } } });
      });
      const source = thread({ state: 'exact', range: { start: 0, end: 11 } });
      const proposal: DiscussionOpenedMessageV1 = {
        ...root, id: 'm2', seq: 2, createdAt: 2, authorAccountId: 'alice',
        accountActor: { accountId: 'alice', profile: { name: 'QA owner' } } as DiscussionOpenedMessageV1['accountActor'],
        producerV1: { kind: 'agent', sessionId: 'runbook-agent' } as DiscussionOpenedMessageV1['producerV1'],
        messageRef: { ...root.messageRef, messageId: 'm2' }, replyTarget: { kind: 'message', messageId: 'm1' },
        content: { kind: 'doc_edit_proposal', proposal: {
          target: firstPassage, baseRevision: firstPassage.revision, before: firstPassage.quote,
          after: 'Up to 3 attempts', reason: 'Budget changed.',
        } },
      };
      const view = await mount({ thread: { ...source, replies: [proposal], proposal } });
      const card = view.screen.findByTestId(`${id}.proposal`);
      const cardText = card!.findAll((node) => typeof node.props?.children === 'string').map((node) => node.props.children).join(' ');
      expect(cardText).toContain('Support runbook');
      expect(cardText).not.toContain('QA owner');
    } finally {
      await act(async () => { storage.setState(previousState); });
    }
  });
});
