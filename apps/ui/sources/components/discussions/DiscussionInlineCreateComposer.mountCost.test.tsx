import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { captureDocPassageV1 } from '@happier-dev/protocol/artifacts/artifactPassageV1';
import type { DiscussionOpenedSummaryV1 } from '@happier-dev/protocol/discussions/actions';
import type { TriageEntryRefV1 } from '@happier-dev/protocol/tasks/entryRefV1';

import {
  flushHookEffects,
  renderScreen,
  standardCleanup,
} from '@/dev/testkit';
import {
  clearDiscussionRepositoryRegistryForTests,
  getDiscussionRepository,
} from '@/sync/ops/discussions/discussionRepositoryRegistry';
import { resetSessionDraftRepositoryForTests, writeDiscussionSessionDraft } from '@/sync/ops/sessionDrafts/sessionDraftRepository';
import type { ServerCredentialAccountScopeBinding } from '@/sync/domains/scope/useServerCredentialAccountScopes';

import { AgentInput } from '@/components/sessions/agentInput';

import { DiscussionComposer } from './DiscussionComposer';
import { DiscussionInlineCreateComposer } from './DiscussionInlineCreateComposer';
import { useNewDiscussionCreate } from './useNewDiscussionCreate';

const discussionApi = vi.hoisted(() => ({
  list: vi.fn(),
  create: vi.fn(),
}));

vi.mock('@/text', async () =>
  (await import('@/dev/testkit/mocks/text')).createTextModuleMock(),
);

vi.mock('@/sync/api/discussions/discussionActions', async (importOriginal) => ({
  ...(await importOriginal<
    typeof import('@/sync/api/discussions/discussionActions')
  >()),
  createDiscussionClient: () => ({
    list: discussionApi.list,
    create: discussionApi.create,
    get: () => new Promise(() => {}),
    read: () => new Promise(() => {}),
    readState: () => new Promise(() => {}),
    post: vi.fn(),
    rename: vi.fn(),
    archive: vi.fn(),
    restore: vi.fn(),
  }),
}));

afterEach(() => {
  standardCleanup();
  clearDiscussionRepositoryRegistryForTests();
  resetSessionDraftRepositoryForTests();
  vi.clearAllMocks();
});

const SCOPE = { serverId: 'server-f6', accountId: 'account-f6' } as const;
const ADDRESS = { serverId: SCOPE.serverId } as const;
const BINDING: ServerCredentialAccountScopeBinding = {
  scope: SCOPE,
  isCurrent: () => true,
  subscribe: () => () => {},
  onRetire: () => ({ dispose() {} }),
} as unknown as ServerCredentialAccountScopeBinding;

const TASK_ANCHOR = {
  kind: 'task' as const,
  entry: {
    source: { pluginId: 'happier.triage', localId: 'internal' },
    kindId: 'task',
    collisionScope: 'personal',
    entryId: 'task-f6',
  } as TriageEntryRefV1,
};

function makeCreatedDiscussion(creationLocalId: string): DiscussionOpenedSummaryV1 {
  return {
    id: 'disc-f6-1',
    ownerAccountId: SCOPE.accountId,
    encryptionMode: 'plain',
    access: 'owner',
    keyReadiness: true,
    dataEncryptionKey: null,
    anchor: TASK_ANCHOR,
    creationLocalId,
    title: 'First anchored comment',
    latestMessage: {
      id: 'msg-f6-1',
      localId: 'local-msg-1',
      seq: 1,
      createdAt: 1_000,
      sender: { kind: 'account', accountId: SCOPE.accountId },
      content: { t: 'plain', text: 'First anchored comment' },
    },
    unreadCount: 0,
    lastReadSeq: 1,
    archivedAt: null,
    createdAt: 1_000,
    updatedAt: 1_000,
    revision: 1,
    participantCount: 1,
  } as unknown as DiscussionOpenedSummaryV1;
}

describe('F6: DiscussionInlineCreateComposer mount cost contract', () => {
  it.each(['plain', 'e2ee'] as const)('keeps the Doc margin draft when Home refuses its opened mode (%s)', async (itemEncryptionMode) => {
    const draftId = 'doc-margin';
    const text = 'Keep this draft';
    const passage = captureDocPassageV1({
      ref: { kind: 'doc', artifactId: 'runbook', serverId: SCOPE.serverId },
      revision: { headerVersion: 1, bodyVersion: 1 },
      source: 'Selected passage.',
      range: { start: 0, end: 17 },
    });
    writeDiscussionSessionDraft({ scope: SCOPE, address: { kind: 'newDiscussion', draftId },
      patch: { text, passage: { ...passage, itemEncryptionMode } } });
    discussionApi.list.mockResolvedValue({ kind: 'succeeded', value: { discussions: [] } });
    discussionApi.create.mockResolvedValue({ kind: 'failed', errorCode: 'discussion_encryption_mode_mismatch',
      failureCause: { phase: 'discussion.create', errorClass: 'Error', errorCode: 'discussion_encryption_mode_mismatch', httpStatus: 400 } });

    const screen = await renderScreen(<DiscussionInlineCreateComposer testID="doc-margin"
      binding={BINDING} draftId={draftId} onCreated={vi.fn()} />);
    const composer = () => screen.findAllByType(DiscussionComposer)[0]!;
    await act(async () => {
      await composer().props.onSend({ v: 1, parts: [{ t: 'text', text }] });
      await flushHookEffects();
    });
    expect(discussionApi.create).toHaveBeenCalledWith(expect.objectContaining({ expectedItemEncryptionMode: itemEncryptionMode }), undefined);
    expect(screen.findByTestId('doc-margin.needsPerson')?.findAll(node =>
      node.props.children === 'artifacts.browser.passage.commentModeChanged').length).toBeGreaterThan(0);
    expect(composer().props.value).toMatchObject({ text });
  });
  it('sends a file as a Doc passage’s first comment without a title', async () => {
    const draftId = 'doc-margin-file';
    const passage = captureDocPassageV1({
      ref: { kind: 'doc', artifactId: 'runbook', serverId: SCOPE.serverId },
      revision: { headerVersion: 1, bodyVersion: 1 },
      source: 'Selected passage.',
      range: { start: 0, end: 17 },
    });
    if (!passage) throw new Error('Expected the selected Doc passage');
    writeDiscussionSessionDraft({ scope: SCOPE, address: { kind: 'newDiscussion', draftId }, patch: { passage } });
    const onCreated = vi.fn();
    discussionApi.create.mockImplementation(async input => {
      const row = makeCreatedDiscussion(input.creationLocalId);
      const firstMessage = { ...row.latestMessage, discussionId: row.id, localId: input.messageLocalId,
        authorAccountId: SCOPE.accountId, accountActor: null, producerV1: null, content: input.content, mentionedAccountIds: [],
        replyTarget: { kind: 'doc_passage', doc: { ref: passage.ref, revision: passage.revision } } };
      return { kind: 'succeeded', value: { v: 1, serverId: SCOPE.serverId,
        discussion: { ...row, anchor: { kind: 'doc', doc: firstMessage.replyTarget.doc }, latestMessage: firstMessage }, firstMessage } };
    });
    const screen = await renderScreen(<DiscussionInlineCreateComposer testID="doc-margin"
      binding={BINDING} draftId={draftId} onCreated={onCreated} />);
    await act(async () => {
      await screen.findByType(AgentInput).props.onAttachmentsAdded([], { sources: [{ kind: 'memory', name: 'notes.txt', bytes: new Uint8Array([1, 2, 3]) }] });
    });
    expect(screen.findByType(AgentInput).props.hasSendableAttachments).toBe(true);
    await screen.pressByTestIdAsync('new-session-composer-send');
    await flushHookEffects();
    expect(discussionApi.create).toHaveBeenCalledWith(expect.objectContaining({
      content: expect.objectContaining({ kind: 'doc_passage_comment', passage, content: { v: 1, parts: [
        expect.objectContaining({ t: 'attachment', attachment: expect.objectContaining({ name: 'notes.txt' }) }),
      ] } }),
    }), undefined);
    expect(discussionApi.create).toHaveBeenCalledOnce();
    expect(onCreated).toHaveBeenCalledOnce();
  });

  it('mounts 0 Account-wide Discussions home lists when an anchor is present, and still creates + notifies onCreated on submit', async () => {
    // Prime the singleton repository so we can observe repository.mount calls directly at the owner boundary.
    const repo = getDiscussionRepository({
      scope: SCOPE,
      address: ADDRESS,
      client: {
        list: discussionApi.list,
        create: discussionApi.create,
        get: () => new Promise(() => {}),
        read: () => new Promise(() => {}),
        readState: () => new Promise(() => {}),
        post: vi.fn(),
        rename: vi.fn(),
        archive: vi.fn(),
        restore: vi.fn(),
      } as never,
      accountLifetime: BINDING,
    });
    const mountSpy = vi.spyOn(repo, 'mount');
    const onCreated = vi.fn();

    let submitFn!: ReturnType<typeof useNewDiscussionCreate>['submit'];
    function Harness() {
      const create = useNewDiscussionCreate({
        scope: SCOPE,
        address: ADDRESS,
        accountLifetime: BINDING,
        draftId: 'task-f6-draft',
        anchor: TASK_ANCHOR,
        onCreated,
      });
      submitFn = create.submit;
      return null;
    }

    await renderScreen(
      <>
        <DiscussionInlineCreateComposer
          testID="inline-create"
          binding={BINDING}
          draftId="task-f6-composer-draft"
          anchor={TASK_ANCHOR}
          onCreated={onCreated}
        />
        <Harness />
      </>,
    );
    await act(async () => {
      await flushHookEffects();
    });

    // Opening an anchored inline composer must trigger 0 Account-wide home mounts.
    const homeMounts = mountSpy.mock.calls.filter(([arg]) => arg === undefined);
    expect(homeMounts).toHaveLength(0);
    expect(discussionApi.list).not.toHaveBeenCalled();

    // Creating the anchored Discussion on Send still succeeds and notifies onCreated.
    discussionApi.create.mockImplementationOnce(async (input: { creationLocalId: string }) => {
      const discussion = makeCreatedDiscussion(input.creationLocalId);
      return {
        kind: 'succeeded' as const,
        value: {
          discussion,
          firstMessage: discussion.latestMessage,
        },
      };
    });

    await act(async () => {
      await submitFn({
        v: 1,
        parts: [{ t: 'text', text: 'First anchored comment' }],
      });
      await flushHookEffects();
    });

    expect(discussionApi.create).toHaveBeenCalledTimes(1);
    expect(onCreated).toHaveBeenCalledTimes(1);
    expect(onCreated.mock.calls[0]?.[0]?.id).toBe('disc-f6-1');
  });
});
