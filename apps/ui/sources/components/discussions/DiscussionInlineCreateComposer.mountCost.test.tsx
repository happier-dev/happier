import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';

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
import { resetSessionDraftRepositoryForTests } from '@/sync/ops/sessionDrafts/sessionDraftRepository';
import type { ServerCredentialAccountScopeBinding } from '@/sync/domains/scope/useServerCredentialAccountScopes';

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
  onRetire: () => () => {},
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
