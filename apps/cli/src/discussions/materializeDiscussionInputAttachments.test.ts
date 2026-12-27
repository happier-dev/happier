import { expect, it } from 'vitest';
import { DiscussionReadResultV1Schema } from '@happier-dev/protocol/discussions/actions';

import { createResourceDataKey } from '@/api/encryption/resourceDataKey';
import { createDiscussionActionDeps } from './discussionActionDeps';
import { materializeDiscussionInputAttachments } from './materializeDiscussionInputAttachments';

it('names a file its author removed instead of reporting it unavailable', async () => {
  const credentials = { token: 'fixture', encryption: null };
  const blobId = '7578de54-3f59-4d6d-8293-ff6e4682fd10';
  const key = await createResourceDataKey({ suite: 'legacy', purpose: 'discussion', credentials, mode: 'plain' });
  // The Home answers are the boundary; the attachment decision stays real.
  const discussion: ReturnType<typeof createDiscussionActionDeps> = {
    ...createDiscussionActionDeps({ credentials, serverId: 'home', serverHttpBaseUrl: 'https://home.example' }),
    discussionAction: async () => DiscussionReadResultV1Schema.parse({
      v: 1, serverId: 'home', discussionId: 'discussion', messageSeq: 1, hasMoreOlder: false, incomplete: false,
      messages: [{ id: 'question', discussionId: 'discussion', localId: 'question', seq: 1, authorAccountId: 'owner',
        accountActor: { v: 1, accountId: 'owner', profile: null }, producerV1: null, mentionedAccountIds: [], createdAt: 1,
        messageRef: { kind: 'discussion', discussion: { serverId: 'home', discussionId: 'discussion' }, messageId: 'question' },
        content: { v: 1, parts: [{ t: 'attachment', attachment: { kind: 'file', id: blobId, name: 'notes.txt',
          file: { blobId, mime: 'text/plain', sizeBytes: 5, sha256: 'a'.repeat(64) } } }] } }],
    }),
    readAttachmentContext: async () => key,
    readOpenedAttachment: async () => ({ blobId, removedByAccountId: 'owner' }),
  };

  await expect(materializeDiscussionInputAttachments({ serverId: 'home', discussion,
    addressing: { discussionId: 'discussion', messageId: 'question', throughSeq: 1, participantSessionId: 'session-1' },
    signal: new AbortController().signal,
    target: { sessionId: 'session-1', messageLocalId: 'question', rpc: { invokeLocal: async () => ({ success: false }) },
      resolveSessionAttachment: () => null },
  })).rejects.toMatchObject({
    code: 'discussion_attachment_removed',
    retryable: false,
  });
});
