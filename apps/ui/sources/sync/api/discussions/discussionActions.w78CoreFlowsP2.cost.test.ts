import { describe, expect, it, vi } from 'vitest';
import { DiscussionCreateResponseV1Schema } from '@happier-dev/protocol/discussions/api';
import { createDiscussionActionAdapter, readDiscussionExactMessages } from './discussionActions';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());

let openInFlight = 0;
let maxOpenInFlight = 0;
let sealInFlight = 0;
let maxSealInFlight = 0;

vi.mock('@happier-dev/sync-client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@happier-dev/sync-client')>();
  return {
    ...actual,
    openSessionStoredContent: vi.fn(async (...args: Parameters<typeof actual.openSessionStoredContent>) => {
      openInFlight += 1;
      maxOpenInFlight = Math.max(maxOpenInFlight, openInFlight);
      await new Promise((resolve) => setTimeout(resolve, 15));
      try {
        return await actual.openSessionStoredContent(...args);
      } finally {
        openInFlight -= 1;
      }
    }),
    sealSessionStoredContent: vi.fn(async (...args: Parameters<typeof actual.sealSessionStoredContent>) => {
      sealInFlight += 1;
      maxSealInFlight = Math.max(maxSealInFlight, sealInFlight);
      await new Promise((resolve) => setTimeout(resolve, 15));
      try {
        return await actual.sealSessionStoredContent(...args);
      } finally {
        sealInFlight -= 1;
      }
    }),
  };
});

const scope = { serverId: 'home-a', accountId: 'account-a' };
const json = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status });

function makeSummaryAndFirstMessage() {
  const titleContent = { t: 'plain' as const, v: { v: 1, title: 'Release review' } };
  const messageContent = { t: 'plain' as const, v: { v: 1, parts: [{ t: 'text', text: 'Looks good' }] } };
  const firstMessage = {
    id: 'msg-1',
    discussionId: 'disc-1',
    localId: 'local-1',
    seq: 1,
    authorAccountId: scope.accountId,
    accountActor: { v: 1 as const, accountId: scope.accountId, profile: null },
    producerV1: null,
    content: messageContent,
    mentionedAccountIds: [],
    createdAt: 100,
  };
  const { content: _c, mentionedAccountIds: _m, discussionId: _d, ...latestBase } = firstMessage;
  const discussion = {
    id: 'disc-1',
    ownerAccountId: scope.accountId,
    encryptionMode: 'plain' as const,
    anchor: null,
    access: 'owner' as const,
    keyReadiness: true,
    dataEncryptionKey: null,
    creationLocalId: 'create-1',
    titleContent,
    firstMessage,
    latestMessage: { ...latestBase, content: messageContent },
    messageSeq: 1,
    lastReadSeq: 1,
    unreadCount: 0,
    unreadMentionCount: 0,
    recentAuthorAccountIds: [scope.accountId],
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
  };
  return { discussion, firstMessage, titleContent, messageContent };
}

describe('discussionActions W78 cost contracts', () => {
  it('overlaps title, latestMessage, and firstMessage content opening in openSummary (discussion.get)', async () => {
    openInFlight = 0;
    maxOpenInFlight = 0;
    const { discussion } = makeSummaryAndFirstMessage();
    const adapter = createDiscussionActionAdapter({
      accountE2eeCustody: 'absent',
      scope,
      accountMode: 'plain',
      encryption: null,
      availability: 'available',
      request: async () => json({ discussion }),
    });
    const res = await adapter({
      actionId: 'discussion.get',
      input: { discussionId: 'disc-1' },
      context: { surface: 'ui', serverId: scope.serverId },
    });
    expect(res).toMatchObject({ discussion: { id: 'disc-1', title: 'Release review' } });
    expect(maxOpenInFlight).toBeGreaterThanOrEqual(3);
  });

  it('overlaps title and message sealing AND response opening in discussion.create', async () => {
    openInFlight = 0;
    maxOpenInFlight = 0;
    sealInFlight = 0;
    maxSealInFlight = 0;
    const { discussion, firstMessage } = makeSummaryAndFirstMessage();
    const { firstMessage: _omitted, ...summaryOnly } = discussion;
    const createResponse = DiscussionCreateResponseV1Schema.parse({
      discussion: summaryOnly,
      firstMessage,
    });
    const adapter = createDiscussionActionAdapter({
      accountE2eeCustody: 'absent',
      scope,
      accountMode: 'plain',
      encryption: null,
      availability: 'available',
      request: async () => json(createResponse),
    });
    const res = await adapter({
      actionId: 'discussion.create',
      input: {
        creationLocalId: 'create-1',
        title: 'Release review',
        firstMessage: { localId: 'local-1', content: { v: 1, parts: [{ t: 'text', text: 'Looks good' }] } },
      },
      context: { surface: 'ui', serverId: scope.serverId },
    });
    expect(res).toMatchObject({ discussion: { id: 'disc-1', title: 'Release review' }, firstMessage: { id: 'msg-1' } });
    expect(maxSealInFlight).toBeGreaterThanOrEqual(2);
    expect(maxOpenInFlight).toBeGreaterThanOrEqual(3);
  });

  it('overlaps title opening with message opening in readDiscussionExactMessages', async () => {
    openInFlight = 0;
    maxOpenInFlight = 0;
    const { titleContent, firstMessage } = makeSummaryAndFirstMessage();
    const res = await readDiscussionExactMessages(
      {
        scope,
        accountMode: 'plain',
        encryption: null,
        availability: 'available',
        request: async () =>
          json({
            discussions: [
              {
                discussionId: 'disc-1',
                keyContext: {
                  encryptionMode: 'plain',
                  keyReadiness: true,
                  dataEncryptionKey: null,
                },
                titleContent,
                messages: [firstMessage],
              },
            ],
          }),
      },
      [{ discussionId: 'disc-1', messageId: 'msg-1' }],
    );
    expect(res).toMatchObject({
      kind: 'succeeded',
      value: { discussions: [{ discussionId: 'disc-1', title: 'Release review', messages: [{ id: 'msg-1' }] }] },
    });
    expect(maxOpenInFlight).toBeGreaterThanOrEqual(2);
  });
});
