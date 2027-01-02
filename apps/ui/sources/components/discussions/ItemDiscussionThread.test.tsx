import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { tryWriteServerEnabledBitInPlace } from '@happier-dev/protocol/features/serverEnabledBit';
import type { DiscussionOpenedSummaryV1 } from '@happier-dev/protocol/discussions/actions';
import type { TriageEntryRefV1 } from '@happier-dev/protocol/tasks/entryRefV1';
import { formatInlineReferenceTokenV1 } from '@happier-dev/protocol/runtime/input/inlineReferenceTokenV1';
import { MENTION_KIND_V1 } from '@happier-dev/protocol/runtime/input/mentionRefV1';

import {
  changeTextTestInstance,
  flushHookEffects,
  renderScreen,
  standardCleanup,
} from '@/dev/testkit';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { createSessionAccessFixture, createSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { buildSessionListRenderableFromSession } from '@/sync/domains/session/listing/sessionListRenderable';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import {
  primeServerFeaturesSnapshot,
  resetServerFeaturesClientForTests,
} from '@/sync/api/capabilities/serverFeaturesClient';
import {
  setActiveServerId,
  upsertServerProfile,
} from '@/sync/domains/server/serverProfiles';
import { clearPersistenceStorage } from '@/sync/domains/state/persistenceStorage';
import { storage } from '@/sync/domains/state/storage';
import { clearDiscussionRepositoryRegistryForTests } from '@/sync/ops/discussions/discussionRepositoryRegistry';
import { flushSessionDraftLocally, resetSessionDraftRepositoryForTests } from '@/sync/ops/sessionDrafts/sessionDraftRepository';

import { AgentInput } from '@/components/sessions/agentInput';
import { AppPaneProvider } from '@/components/appShell/panes/AppPaneProvider';

import { t } from '@/text';

import { DestinationInstanceHost } from '@/components/appShell/workspace/DestinationInstanceHost';

import { DiscussionDetailsView } from './DiscussionDetailsView';
import { DiscussionComposer } from './DiscussionComposer';
import { ItemDiscussionThread } from './ItemDiscussionThread';
import { buildDiscussionAccountMentionPayload } from './discussionComposerDocument';
import { seedDiscussionDraft } from './useDiscussionDraft';

const credentials = vi.hoisted(() => ({
  serverId: '',
  accountId: 'item-thread-account',
}));
const discussionApi = vi.hoisted(() => ({
  list: vi.fn(),
  create: vi.fn(),
  get: vi.fn(() => new Promise(() => {})),
  read: vi.fn(() => new Promise(() => {})),
  getSettings: vi.fn(() => new Promise(() => {})),
}));

vi.mock('@/text', async () =>
  (await import('@/dev/testkit/mocks/text')).createTextModuleMock(),
);
vi.mock(
  'expo-router',
  async () =>
    (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module,
);

// HTTP is the replaced boundary: the item lookup, the one create path (repository, draft, composer)
// and the Discussion page stay real. An opened thread's reads stay pending, so the page holds its frame.
vi.mock('@/sync/api/discussions/discussionActions', async (importOriginal) => ({
  ...(await importOriginal<
    typeof import('@/sync/api/discussions/discussionActions')
  >()),
  createDiscussionClient: () => ({
    list: discussionApi.list,
    create: discussionApi.create,
    get: discussionApi.get,
    read: discussionApi.read,
    getSettings: discussionApi.getSettings,
    readState: () => new Promise(() => {}),
    post: vi.fn(),
    rename: vi.fn(),
    archive: vi.fn(),
    restore: vi.fn(),
  }),
}));

// Device credential storage is the boundary; scope resolution stays real.
vi.mock('@/auth/storage/tokenStorage', async (importOriginal) => {
  const { createTokenStorageModuleMock } =
    await import('@/dev/testkit/mocks/tokenStorage');
  return createTokenStorageModuleMock({
    importOriginal,
    tokenStorage: {
      getCredentialsForServerUrl: async (_url, options) =>
        options?.serverId === credentials.serverId
          ? {
              token: `header.${Buffer.from(JSON.stringify({ sub: credentials.accountId })).toString('base64')}.signature`,
              secret: 'test-secret',
            }
          : null,
    },
  });
});

afterEach(() => {
  standardCleanup();
  clearDiscussionRepositoryRegistryForTests();
  resetSessionDraftRepositoryForTests();
  storage.setState(storage.getInitialState(), true);
  resetServerFeaturesClientForTests();
  clearPersistenceStorage();
  vi.clearAllMocks();
});

const { defaultDiscussionTaskTitleV1 } = await import('@happier-dev/protocol/actions/discussionActionFamily');
const TASK: TriageEntryRefV1 = {
  source: { pluginId: 'happier.triage', localId: 'internal' },
  kindId: 'task',
  collisionScope: 'personal',
  entryId: 'task-7',
} as TriageEntryRefV1;
const ID = 'item-discussion-thread';

function thread(id: string): DiscussionOpenedSummaryV1 {
  return {
    id,
    ownerAccountId: credentials.accountId,
    encryptionMode: 'plain',
    access: 'owner',
    keyReadiness: true,
    dataEncryptionKey: null,
    anchor: { kind: 'task', entry: TASK },
    creationLocalId: null,
    title: 'Fix the login',
    latestMessage: {
      id: `${id}-1`,
      localId: null,
      seq: 1,
      authorAccountId: credentials.accountId,
      accountActor: null,
      producerV1: null,
      createdAt: 1,
    },
    messageSeq: 1,
    lastReadSeq: 1,
    unreadCount: 0,
    unreadMentionCount: 0,
    recentAuthorAccountIds: [credentials.accountId],
    archivedAt: null,
    capabilities: {
      postMessages: true,
      rename: true,
      archive: true,
      restore: false,
      askAgent: true,
      sendToSession: true,
      manageAccess: true,
      leave: false,
    },
  } as DiscussionOpenedSummaryV1;
}

function createdInActivity(input: { creationLocalId: string; messageLocalId: string; content: unknown }) {
  const discussion = thread('created-thread');
  const firstMessage = {
    ...discussion.latestMessage,
    discussionId: discussion.id,
    localId: input.messageLocalId,
    content: input.content,
    mentionedAccountIds: [],
  };
  return {
    kind: 'succeeded' as const,
    value: { v: 1, serverId: credentials.serverId,
      discussion: { ...discussion, creationLocalId: input.creationLocalId, latestMessage: firstMessage }, firstMessage },
  };
}

const listed = (discussions: readonly DiscussionOpenedSummaryV1[]) =>
  Promise.resolve({
    kind: 'succeeded' as const,
    value: {
      v: 1 as const,
      serverId: credentials.serverId,
      discussions: [...discussions],
      nextCursor: null,
      incomplete: false,
    },
  });

async function mount(
  props: Partial<React.ComponentProps<typeof ItemDiscussionThread>> = {},
  wrap: (thread: React.ReactElement) => React.ReactElement = (thread) => thread,
) {
  await loadSyncSingletonForTests();
  const profile = await upsertServerProfile({
    name: 'Item Home',
    serverUrl: 'https://item-thread.example.test',
  });
  const features = createRootLayoutFeaturesResponse();
  for (const feature of [
    'sharing.session',
    'sessions.conversations',
  ] as const) {
    if (!tryWriteServerEnabledBitInPlace(features, feature, true))
      throw new Error(`Unable to enable ${feature}`);
  }
  primeServerFeaturesSnapshot({
    serverId: profile.id,
    snapshot: { status: 'ready', features },
  });
  credentials.serverId = profile.id;
  await setActiveServerId(profile.id, { scope: 'device' });
  const scope = { serverId: profile.id, accountId: credentials.accountId };
  storage.setState(() => ({
    profileScope: scope,
    settingsScope: scope,
    settingsVersion: 1,
  }));
  // The item thread always mounts inside the app's panes (a Triage page or detail), as the Discussion page needs.
  const screen = await renderScreen(
    <AppPaneProvider>
      {wrap(<ItemDiscussionThread serverId={profile.id} anchor={TASK} {...props} />)}
    </AppPaneProvider>,
  );
  await flushHookEffects({ cycles: 4 });
  return { screen, scope };
}

function composerInput(screen: Awaited<ReturnType<typeof renderScreen>>) {
  const input = screen.root
    .findAll(
      (node) =>
        node.props.testID === 'new-session-composer-input' &&
        (typeof node.props.onChangeText === 'function' ||
          typeof node.props.onComposerChange === 'function'),
    )
    .at(-1);
  expect(input).toBeDefined();
  return input!;
}

const ISSUE: TriageEntryRefV1 = {
  source: { pluginId: 'fixture.github', localId: 'issues' },
  kindId: 'issue',
  collisionScope: 'acme/web',
  entryId: '127',
} as TriageEntryRefV1;
const CHOICE = 'session-discussion-composer-audience';

function external(onSend: (text: string) => Promise<boolean>) {
  return { placeholder: 'Reply on GitHub…', sendLabel: 'Post to GitHub', destination: 'acme/web#127',
    pending: false, disabled: false, onSend };
}

function noteText(screen: Awaited<ReturnType<typeof renderScreen>>): string | null {
  const note = screen.findByTestId(`${ID}.note`);
  if (!note) return null;
  const read = (node: unknown): string => typeof node === 'string' ? node
    : Array.isArray(node) ? node.map(read).join('')
    : node && typeof node === 'object' && 'children' in node ? read((node as { children: unknown }).children) : '';
  return read(note);
}

describe('ItemDiscussionThread', () => {
  it('chooses Internal or the source in the composer’s footer on one mounted editor, keeping its text', async () => {
    discussionApi.list.mockImplementation(() => listed([]));
    const onSend = vi.fn(async () => true);
    const { screen } = await mount({ anchor: ISSUE, audience: 'internal', sourceName: 'GitHub', externalComment: external(onSend) });
    const input = composerInput(screen);
    // An external item opens on its source, the choice it names in the footer.
    expect(input.props.placeholder).toBe('Reply on GitHub…');
    expect(screen.findByTestId(`${CHOICE}:external`)).not.toBeNull();
    const publicNote = noteText(screen);
    expect(publicNote).toBe(t('session.collaboration.discussion.controls.externalAudienceAt', { destination: 'acme/web#127', source: 'GitHub' }));
    await act(async () => { changeTextTestInstance(input, 'Keep this draft'); });

    await screen.pressByTestIdAsync(`${CHOICE}:internal`);
    await flushHookEffects({ cycles: 2 });
    expect(composerInput(screen)).toBe(input);
    expect(composerInput(screen).props.value).toBe('Keep this draft');
    expect(composerInput(screen).props.placeholder).toBe(t('session.collaboration.discussion.controls.itemCommentPlaceholder'));
    expect(noteText(screen)).toBe(t('session.collaboration.discussion.controls.internalAudiencePersonal'));

    await screen.pressByTestIdAsync(`${CHOICE}:external`);
    await flushHookEffects({ cycles: 2 });
    expect(composerInput(screen)).toBe(input);
    expect(composerInput(screen).props.value).toBe('Keep this draft');
    expect(noteText(screen)).toBe(publicNote);
  });

  it('sends to the chosen target: the source’s comment for the source, the item’s internal thread for Internal', async () => {
    discussionApi.list.mockImplementation(() => listed([]));
    discussionApi.create.mockResolvedValue({ kind: 'failed', errorCode: 'discussion_invalid_content' });
    const onSend = vi.fn(async () => true);
    const { screen } = await mount({ anchor: ISSUE, audience: 'internal', sourceName: 'GitHub', externalComment: external(onSend) });
    await act(async () => { changeTextTestInstance(composerInput(screen), 'Public words'); });
    await screen.pressByTestIdAsync('new-session-composer-send');
    await flushHookEffects({ cycles: 4 });
    expect(onSend).toHaveBeenCalledExactlyOnceWith('Public words');
    expect(discussionApi.create).not.toHaveBeenCalled();
    expect(composerInput(screen).props.value).toBe('');

    await screen.pressByTestIdAsync(`${CHOICE}:internal`);
    await act(async () => { changeTextTestInstance(composerInput(screen), 'Private words'); });
    await screen.pressByTestIdAsync('new-session-composer-send');
    await flushHookEffects({ cycles: 4 });
    expect(onSend).toHaveBeenCalledOnce();
    expect(discussionApi.create).toHaveBeenCalledOnce();
    expect(discussionApi.create.mock.calls[0]![0]).toMatchObject({ anchor: { kind: 'task', entry: ISSUE } });
    await screen.pressByTestIdAsync(`${ID}.first.dismiss`);
    expect(composerInput(screen).props.value).toBe('Private words');
  });

  it('keeps the last choice for each item, on this device', async () => {
    discussionApi.list.mockImplementation(() => listed([]));
    const first = await mount({ anchor: ISSUE, audience: 'internal', sourceName: 'GitHub', externalComment: external(async () => true) });
    await first.screen.pressByTestIdAsync(`${CHOICE}:internal`);
    await first.screen.unmount();

    const again = await mount({ anchor: ISSUE, audience: 'internal', sourceName: 'GitHub', externalComment: external(async () => true) });
    expect(composerInput(again.screen).props.placeholder).toBe(t('session.collaboration.discussion.controls.itemCommentPlaceholder'));
    await again.screen.unmount();

    const other = await mount({ anchor: { ...ISSUE, entryId: '128' } as TriageEntryRefV1, audience: 'internal', sourceName: 'GitHub',
      externalComment: external(async () => true) });
    expect(composerInput(other.screen).props.placeholder).toBe('Reply on GitHub…');
  });

  it('notes that a Happier agent mentioned in a source comment is not notified there, and still sends it', async () => {
    discussionApi.list.mockImplementation(() => listed([{ ...thread('thread-1'), anchor: { kind: 'task', entry: ISSUE } }]));
    const onSend = vi.fn(async () => true);
    const { screen, scope } = await mount({ anchor: ISSUE, audience: 'internal', sourceName: 'GitHub', externalComment: external(onSend) });
    const ref = 'session:reviewer-session';
    const token = formatInlineReferenceTokenV1({ ref, label: 'Claude' });
    await act(async () => {
      seedDiscussionDraft({
        scope,
        address: { kind: 'discussion', discussionId: 'thread-1' },
        text: `Ask ${token} to fix it`,
        mentions: [{ kind: MENTION_KIND_V1.session, ref, label: 'Claude', tokenText: token, start: 4, end: 4 + token.length }],
      });
    });
    await flushHookEffects({ cycles: 2 });
    expect(noteText(screen)).toContain(t('session.collaboration.discussion.controls.externalMentionNotNotified', { name: 'Claude', source: 'GitHub' }));
    await screen.pressByTestIdAsync('new-session-composer-send');
    await flushHookEffects({ cycles: 4 });
    expect(onSend).toHaveBeenCalledExactlyOnceWith('Ask Claude to fix it');
  });

  it('offers no choice on an item without an external side, and its note says who reads it', async () => {
    discussionApi.list.mockImplementation(() => listed([]));
    const { screen } = await mount();
    expect(screen.findByTestId(`${CHOICE}:internal`)).toBeNull();
    expect(screen.findByTestId(`${CHOICE}:external`)).toBeNull();
    expect(noteText(screen)).toBe(t('session.collaboration.discussion.controls.taskAudience'));
  });

  it('finds the item’s one thread through the exact item filter and draws the Discussion page', async () => {
    discussionApi.list.mockImplementation(() => listed([thread('thread-1')]));
    const { screen } = await mount();
    // The answer belongs to every reader of this item, so leaving one of them doesn't cancel it.
    expect(discussionApi.list).toHaveBeenCalledWith({ anchorTask: TASK }, undefined);
    expect(screen.findByTestId(`${ID}.timeline`)).not.toBeNull();
    expect(screen.findByTestId(`${ID}.first`)).toBeNull();
    // The thread is named after its first words: a head would say a single comment twice.
    expect(screen.findByTestId('session-discussion-header')).toBeNull();
  });

  it('opens at the comment its address leads to', async () => {
    discussionApi.list.mockImplementation(() => listed([thread('thread-7')]));
    const { screen } = await mount({}, (thread) => (
      <DestinationInstanceHost tabId="task" focused visible
        ref={{ kind: 'plugin:happier.triage:tasks', params: { commentId: 'comment-3' } }}
        pathname="/plugins/happier.triage/tasks/task-7?commentId=comment-3"
        navigation={{ push() {}, replace() {}, back() {} }}>{thread}</DestinationInstanceHost>
    ));
    expect(screen.findByType(DiscussionDetailsView).props.target)
      .toMatchObject({ discussionId: 'thread-7', messageId: 'comment-3' });
  });

  it('keeps an answer that arrives after leaving to its own item, reads again on opening, and says when the read breaks', async () => {
    const unhandled = vi.fn();
    process.on('unhandledRejection', unhandled);
    try {
      let answer!: (discussions: readonly DiscussionOpenedSummaryV1[]) => void;
      discussionApi.list.mockImplementationOnce(() => new Promise((resolve) => {
        answer = (discussions) => { void listed(discussions).then(resolve); };
      }));
      const left = await mount();
      await left.screen.unmount();
      discussionApi.list.mockImplementation(() => listed([]));
      const next = await mount({ anchor: { ...TASK, entryId: 'task-8' } });
      await act(async () => { answer([thread('late')]); });
      await flushHookEffects({ cycles: 4 });
      expect(unhandled).not.toHaveBeenCalled();
      expect(next.screen.findByTestId(`${ID}.timeline`)).toBeNull();
      expect(next.screen.findByTestId('new-session-composer-input')).not.toBeNull();
      await next.screen.unmount();

      discussionApi.list.mockImplementation(() => Promise.resolve({ kind: 'failed', errorCode: 'outcome_unknown' }));
      const broken = await mount({ anchor: { ...TASK, entryId: 'task-9' } });
      // A read that failed is no unsent comment: it says the comments could not be loaded, and Try again reads them.
      const state = broken.screen.root.findAll((node) => node.props.testID === `${ID}.failed` && node.props.title)[0];
      expect(state?.props.title).toBe(t('sessionConversation.discussion.errorTitle'));
      discussionApi.list.mockImplementation(() => listed([]));
      await act(async () => { state!.props.action.onPress(); });
      await flushHookEffects({ cycles: 4 });
      expect(broken.screen.findByTestId('new-session-composer-input')).not.toBeNull();
      await broken.screen.unmount();
      const again = await mount({ anchor: { ...TASK, entryId: 'task-9' } });
      expect(again.screen.findByTestId('new-session-composer-input')).not.toBeNull();
      await again.screen.unmount();
    } finally {
      process.off('unhandledRejection', unhandled);
    }
  });

  it('offers a first comment when the item has no thread, and only says so when the item is View only', async () => {
    discussionApi.list.mockImplementation(() => listed([]));
    const writable = await mount();
    expect(writable.screen.findByTestId(`${ID}.timeline`)).toBeNull();
    expect(
      writable.screen.findByTestId('new-session-composer-input'),
    ).not.toBeNull();
    await writable.screen.unmount();
    const readOnly = await mount({ readOnly: true });
    expect(readOnly.screen.findByTestId(`${ID}.empty`)).not.toBeNull();
    expect(
      readOnly.screen.findByTestId('new-session-composer-input'),
    ).toBeNull();
  });

  it('restores an unsent first comment after reloading only its own task', async () => {
    discussionApi.list.mockImplementation(() => listed([]));
    const { screen, scope } = await mount();
    await act(async () => {
      changeTextTestInstance(composerInput(screen), 'Keep this first comment');
    });
    expect(composerInput(screen).props.value).toBe('Keep this first comment');
    await flushSessionDraftLocally({ scope });
    await screen.unmount();
    resetSessionDraftRepositoryForTests();

    const other = await mount({ anchor: { ...TASK, entryId: 'task-8' } });
    expect(composerInput(other.screen).props.value).toBe('');
    await other.screen.unmount();

    const reopened = await mount();
    expect(composerInput(reopened.screen).props.value).toBe('Keep this first comment');
    await reopened.screen.unmount();
  });

  it('seats the first comment as a flat card in the item’s page, flush with its column, with the item’s own line', async () => {
    discussionApi.list.mockImplementation(() => listed([]));
    const { screen } = await mount();
    const seat = screen.root
      .findAll((node) => typeof node.props.onSend === 'function' && 'panelPresentation' in node.props)
      .at(-1);
    expect(seat?.props.panelPresentation).toBe('document');
    expect(seat?.props.contentPaddingHorizontal).toBe(0);
    expect(seat?.props.maxWidthCap).toBeNull();
    expect(composerInput(screen).props.placeholder).toBe(
      t('session.collaboration.discussion.controls.itemCommentPlaceholder'),
    );
  });

  it.each([
    ['nothing', ''],
    ['the next comment typed while it was sending', 'Never mind, I have it'],
  ])('creates the thread anchored to the item on the first Send, then opens it with %s in its composer', async (_case, next) => {
    discussionApi.list.mockImplementation(() => listed([]));
    let confirm!: () => void;
    const confirmed = new Promise<void>((resolve) => { confirm = resolve; });
    discussionApi.create.mockImplementation(async input => confirmed.then(() => createdInActivity(input)));
    const onPosted = vi.fn();
    const { screen } = await mount({ onPosted });
    await act(async () => {
      changeTextTestInstance(composerInput(screen), 'Can someone take this?');
    });
    await screen.pressByTestIdAsync('new-session-composer-send');
    await flushHookEffects();
    if (next) await act(async () => { changeTextTestInstance(composerInput(screen), next); });
    await act(async () => { confirm(); });
    await flushHookEffects();
    expect(discussionApi.create).toHaveBeenCalledOnce();
    expect(discussionApi.create.mock.calls[0]![0]).toMatchObject({
      anchor: { kind: 'task', entry: TASK },
    });
    expect(onPosted).toHaveBeenCalledOnce();
    expect(screen.findByTestId(`${ID}.timeline`)).not.toBeNull();
    expect(composerInput(screen).props.value).toBe(next);
  });

  it('sends a file as an item’s first Activity comment without a title', async () => {
    discussionApi.list.mockImplementation(() => listed([]));
    const onPosted = vi.fn();
    discussionApi.create.mockImplementation(async input => createdInActivity(input));
    const { screen } = await mount({ onPosted });
    const composer = screen.findByType(AgentInput);
    await act(async () => {
      await composer.props.onAttachmentsAdded([], { sources: [{ kind: 'memory', name: 'notes.txt', bytes: new Uint8Array([1, 2, 3]) }] });
    });
    expect(screen.findByType(AgentInput).props.hasSendableAttachments).toBe(true);
    await screen.pressByTestIdAsync('new-session-composer-send');
    await flushHookEffects();
    expect(discussionApi.create).toHaveBeenCalledWith(expect.objectContaining({
      anchor: { kind: 'task', entry: TASK },
      content: { v: 1, parts: [expect.objectContaining({ t: 'attachment', attachment: expect.objectContaining({ name: 'notes.txt' }) })] },
    }), undefined);
    expect(discussionApi.create).toHaveBeenCalledOnce();
    expect(onPosted).toHaveBeenCalledOnce();
    expect(screen.findByTestId(`${ID}.timeline`)).not.toBeNull();
  });

  it('retries an unconfirmed first Activity comment with its original identity', async () => {
    discussionApi.list.mockImplementation(() => listed([]));
    discussionApi.create
      .mockResolvedValueOnce({ kind: 'failed', errorCode: 'outcome_unknown' })
      .mockImplementationOnce(async input => createdInActivity(input));
    const onPosted = vi.fn();
    const { screen } = await mount({ onPosted });
    await act(async () => { changeTextTestInstance(composerInput(screen), 'First comment'); });
    await screen.pressByTestIdAsync('new-session-composer-send');
    await flushHookEffects({ cycles: 4 });
    expect(screen.findByTestId(`${ID}.first.needsPerson`)).not.toBeNull();
    await screen.pressByTestIdAsync(`${ID}.first.retry`);
    await flushHookEffects({ cycles: 4 });
    expect(discussionApi.create.mock.calls).toHaveLength(2);
    const [first, retry] = discussionApi.create.mock.calls.map(([request]) => request);
    // The App shows the Task's own name for this title; the comment's words would name the whole thread.
    expect(first.title).toBe(defaultDiscussionTaskTitleV1(TASK));
    expect(retry).toMatchObject({
      title: first.title,
      creationLocalId: first.creationLocalId,
      messageLocalId: first.messageLocalId,
      content: first.content,
    });
    expect(onPosted).toHaveBeenCalledOnce();
    expect(screen.findByTestId(`${ID}.timeline`)).not.toBeNull();
  });

  it.each([
    { chat: 'own chat', sessionId: 'own-bot' },
    { chat: 'member’s chat', sessionId: 'member-bot' },
    { chat: 'outside chat', sessionId: 'outside-bot' },
    { chat: 'outside chat they may only view', sessionId: 'outside-bot', access: 'view' as const },
    { chat: 'outside chat known only from the list', sessionId: 'outside-bot', listOnly: true },
  ])('handles a Task comment addressed to the $chat', async ({ sessionId, access = 'edit' as const, listOnly = false }) => {
    const chat = createSessionFixture({
      id: sessionId, serverId: credentials.serverId, access: createSessionAccessFixture(access),
    });
    if (listOnly) {
      storage.setState(state => ({ sessions: Object.fromEntries(Object.entries(state.sessions).filter(([id]) => id !== sessionId)) }));
      storage.getState().applyServerScopedSessionListRows(credentials.serverId,
        [buildSessionListRenderableFromSession(chat)], { source: 'rowOnly', mode: 'append' });
    } else storage.setState(state => ({ sessions: { ...state.sessions, [sessionId]: chat } }));
    discussionApi.list.mockImplementation(() => listed([]));
    discussionApi.create.mockImplementation(async input => input.mentionedSessionIds?.includes('outside-bot')
      ? { kind: 'failed', errorCode: 'discussion_access_forbidden' } : createdInActivity(input));
    const onPosted = vi.fn();
    const { screen } = await mount({ onPosted });
    const composer = () => screen.findByType(DiscussionComposer).props;
    const ref = `session:${sessionId}`;
    const tokenText = formatInlineReferenceTokenV1({ ref, label: 'Market Bot' });
    const text = `Ask ${tokenText} to review the Task`;
    await act(async () => composer().onChange({
      ...composer().value, text,
      mentions: [{ kind: MENTION_KIND_V1.session, ref, label: 'Market Bot', tokenText, start: 4, end: 4 + tokenText.length }],
    }));
    await screen.pressByTestIdAsync('new-session-composer-send');
    await flushHookEffects();
    expect(discussionApi.create).toHaveBeenCalledOnce();
    expect(discussionApi.create.mock.calls[0]?.[0].participants).toContainEqual(
      expect.objectContaining({ kind: 'session', sessionId }),
    );
    if (sessionId === 'outside-bot') {
      const recovery = expect(screen.getTextContent());
      if (access === 'edit') recovery.toContain('session.collaboration.discussion.controls.taskChatCannotRead');
      else recovery.not.toContain('session.collaboration.discussion.controls.taskChatCannotRead');
      expect(composerInput(screen).props.value).toBe(text);
      expect(onPosted).not.toHaveBeenCalled();
      await screen.pressByTestIdAsync(`${ID}.first.dismiss`);
      expect(composerInput(screen).props.value).toBe(text);
    } else {
      expect(onPosted).toHaveBeenCalledOnce();
      expect(screen.findByTestId(`${ID}.timeline`)).not.toBeNull();
    }
  });

  it.each(['task-teammate', 'outsider'])('leaves Task sharing to the Home when sending an Activity mention to %s', async accountId => {
    discussionApi.list.mockImplementation(() => listed([]));
    discussionApi.create.mockImplementation(async input => input.mentionedAccountIds?.includes('outsider')
      ? { kind: 'failed', errorCode: 'discussion_task_share_required' } : createdInActivity(input));
    const onPosted = vi.fn();
    const { screen } = await mount({ onPosted });
    const composer = () => screen.findByType(DiscussionComposer).props;
    const tokenText = '@Recipient';
    await act(async () => composer().onChange({
      ...composer().value, text: `${tokenText} can you review?`,
      mentions: [{ ...buildDiscussionAccountMentionPayload(accountId, 'Recipient'), tokenText, start: 0, end: tokenText.length }],
    }));
    await screen.pressByTestIdAsync('new-session-composer-send');
    await flushHookEffects();
    expect(discussionApi.create).toHaveBeenCalledOnce();
    const request = discussionApi.create.mock.calls[0]?.[0];
    expect(request.participants ?? []).toEqual([]);
    expect(request.content.parts).toContainEqual(expect.objectContaining({ t: 'mention',
      participant: { kind: 'account', accountId } }));
    if (accountId === 'outsider') {
      expect(onPosted).not.toHaveBeenCalled();
      expect(screen.getTextContent()).toContain(t('session.collaboration.discussion.controls.taskShareRequired'));
      await screen.pressByTestIdAsync(`${ID}.first.dismiss`);
      await act(async () => composer().onChange({ ...composer().value, text: 'Can you review?', mentions: [] }));
      await screen.pressByTestIdAsync('new-session-composer-send');
      await flushHookEffects();
      expect(discussionApi.create).toHaveBeenCalledTimes(2);
      expect(discussionApi.create.mock.calls[1]?.[0]).toMatchObject({
        content: { v: 1, parts: [{ t: 'text', text: 'Can you review?' }] }, mentionedAccountIds: [],
      });
    }
    expect(onPosted).toHaveBeenCalledOnce();
    expect(screen.findByTestId(`${ID}.timeline`)).not.toBeNull();
  });

  it('opens the thread another device created first instead of leaving the refusal in place', async () => {
    discussionApi.list
      .mockImplementationOnce(() => listed([]))
      .mockImplementation(() => listed([thread('other-device')]));
    discussionApi.create.mockResolvedValue({
      kind: 'failed',
      errorCode: 'discussion_task_thread_exists',
    });
    const { screen } = await mount();
    await act(async () => {
      changeTextTestInstance(composerInput(screen), 'First!');
    });
    await screen.pressByTestIdAsync('new-session-composer-send');
    await flushHookEffects({ cycles: 4 });
    expect(discussionApi.list).toHaveBeenCalledTimes(2);
    expect(screen.findByTestId(`${ID}.timeline`)).not.toBeNull();
  });

  it('tells an Internal thread’s writer who reads it, and that an addressed agent answers only here', async () => {
    discussionApi.list.mockImplementation(() => listed([]));
    const uncreated = await mount({
      audience: 'internal',
      sourceName: 'Linear',
    });
    expect(noteText(uncreated.screen)).toBe(t('session.collaboration.discussion.controls.internalAudiencePersonal'));
    await uncreated.screen.unmount();

    discussionApi.list.mockImplementation(() => listed([{ ...thread('thread-1'), sharedWithTeamScope: 'team' }]));
    const { screen, scope } = await mount({
      audience: 'internal',
      sourceName: 'Linear',
    });
    expect(screen.findByTestId(`${ID}.timeline`)).not.toBeNull();
    expect(noteText(screen)).toBe(t('session.collaboration.discussion.controls.internalAudienceShared', { source: 'Linear' }));
    const ref = 'session:reviewer-session';
    const token = formatInlineReferenceTokenV1({ ref, label: 'Reviewer' });
    await act(async () => {
      seedDiscussionDraft({
        scope,
        address: { kind: 'discussion', discussionId: 'thread-1' },
        text: `Ask ${token}`,
        mentions: [
          {
            kind: MENTION_KIND_V1.session,
            ref,
            label: 'Reviewer',
            tokenText: token,
            start: 4,
            end: 4 + token.length,
          },
        ],
      });
    });
    await flushHookEffects({ cycles: 2 });
    expect(noteText(screen)).toBe(t('session.collaboration.discussion.controls.internalAgentGuard', { source: 'Linear' }));
  });

  it('seeds DiscussionDetailsView from list({ anchorTask }) without re-fetching get or standalone settings', async () => {
    discussionApi.list.mockImplementation(() => listed([thread('thread-seeded')]));
    const { screen } = await mount();
    expect(screen.findByTestId(`${ID}.timeline`)).not.toBeNull();
    // Cost contract (R2-UI-1): summary already returned by list({ anchorTask }) must not be re-fetched via get(),
    // messages read starts immediately, and standalone check-in settings are not fetched for an embedded item thread.
    expect(discussionApi.get).toHaveBeenCalledTimes(0);
    expect(discussionApi.read).toHaveBeenCalledTimes(1);
    expect(discussionApi.getSettings).toHaveBeenCalledTimes(0);
  });
});
