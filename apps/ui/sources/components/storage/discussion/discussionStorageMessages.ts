import * as React from 'react';
import type { ActionFailureCauseV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { StorageInventoryItemV1 } from '@happier-dev/protocol/artifacts/artifactActionsV1';
import type { DiscussionOpenedMessageV1 } from '@happier-dev/protocol/discussions/actions';
import { readDiscussionAttachmentPayloadsV1 } from '@happier-dev/protocol/discussions/content';

import { resolveDiscussionMessageAuthorLabel } from '@/components/discussions/discussionTimelineProjection';
import { useShareViewerProfile } from '@/components/sharing/useShareViewerProfile';
import { useStorageExactDemand, type StorageExactBatch } from '@/components/storage/useStorageExactDemand';
import { createDiscussionClient } from '@/sync/api/discussions/discussionActions';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';

/** What a stored file's row needs from the message that carries it. */
export type DiscussionStorageMessage = Pick<
  DiscussionOpenedMessageV1,
  'id' | 'content' | 'authorAccountId' | 'accountActor' | 'createdAt'
>;

/** A file's message as the page's exact read opened it, with the title of the Discussion it lives in. */
export type DiscussionStorageExactMessage = Readonly<{
  message: DiscussionStorageMessage;
  discussionTitle: string | null;
}>;

/** The Discussions owner's typed refusal of a page's exact read (`errorCode`, and its cause when it names one). */
export type DiscussionStorageExactFailure = Readonly<{ code: string; failureCause?: ActionFailureCauseV1 }>;

/**
 * The page's messages by `discussionId`/`messageId`: an entry once the exact read settled it, `null` where the Home
 * left it out (missing, not readable, locked), absent while it is being read or when its read failed (`failed`).
 */
export type DiscussionStorageExactMessages = Readonly<{
  messages: ReadonlyMap<string, DiscussionStorageExactMessage | null>;
  /** The page's pairs are read here: one absent from `messages` is still being read (its row shimmers), not unknown. */
  reading: boolean;
  /** Pairs whose read failed: they are not being read and were not left out. */
  failed: ReadonlySet<string>;
  /** The first failed read's typed refusal; `null` while none failed. */
  failure: DiscussionStorageExactFailure | null;
  /** Asks again, once, for each failed read's same pairs; `null` while none failed. */
  retry: (() => void) | null;
}>;

export function discussionStorageMessageKey(
  discussionId: string,
  messageId: string,
): string {
  return `${discussionId}\u0000${messageId}`;
}

/** A file's name and size in its message, including files within a folder attachment. */
export function readDiscussionAttachmentDetails(
  message: DiscussionStorageMessage,
  blobId: string,
): Readonly<{ name: string; sizeBytes: number }> | null {
  if (!message.content) return null;
  for (const attachment of readDiscussionAttachmentPayloadsV1(
    message.content,
  )) {
    if (attachment.kind === 'file' && attachment.file.blobId === blobId)
      return { name: attachment.name, sizeBytes: attachment.file.sizeBytes };
    if (attachment.kind !== 'folder') continue;
    const entry = attachment.entries.find(
      (candidate) => candidate.file.blobId === blobId,
    );
    if (entry) return {
      name: `${attachment.name}/${entry.relativePath}`,
      sizeBytes: entry.file.sizeBytes,
    };
  }
  return null;
}

const NO_HELD: ReadonlySet<string> = new Set();

async function readExactMessages(
  scope: ServerAccountScope,
  keys: readonly string[],
  signal: AbortSignal,
): Promise<StorageExactBatch<DiscussionStorageExactMessage, DiscussionStorageExactFailure>> {
  const pairs = keys.map(key => {
    const [discussionId, messageId] = key.split('\u0000') as [string, string];
    return { discussionId, messageId };
  });
  try {
    const outcome = await createDiscussionClient({ scope, availability: 'available' }).exactMessages(pairs, signal);
    if (outcome.kind === 'failed') {
      return { kind: 'failed', failure: { code: outcome.errorCode, ...(outcome.failureCause ? { failureCause: outcome.failureCause } : {}) } };
    }
    if (outcome.kind === 'succeeded') {
      const answers = new Map<string, DiscussionStorageExactMessage>();
      for (const discussion of outcome.value.discussions) {
        for (const message of discussion.messages) {
          answers.set(discussionStorageMessageKey(discussion.discussionId, message.id), { message, discussionTitle: discussion.title });
        }
      }
      return { kind: 'answered', answers };
    }
  } catch {
    // The client settles its own failures as outcomes.
  }
  return { kind: 'failed', failure: { code: 'outcome_unknown' } };
}

/**
 * The messages that name a storage page's Discussion files: at most ONE exact read
 * (`createDiscussionClient().exactMessages`) per page, for the page's distinct message pairs this surface neither
 * holds nor has asked about yet, however many files or Discussions the page holds, and one more per failed read only
 * on an explicit Retry. `held` is the surface's own loaded messages by `discussionStorageMessageKey` (an open
 * Discussion's thread window); a page whose every pair is held reads nothing. Titles and messages are opened on this
 * device by the Discussions API owner. A message the Home leaves out settles `null`; a failed read keeps its typed
 * refusal and its pairs for Retry, and never fails the rest of the list.
 */
export function useDiscussionStorageExactMessages(
  scope: ServerAccountScope | null,
  items: readonly StorageInventoryItemV1[],
  held: ReadonlySet<string> = NO_HELD,
): DiscussionStorageExactMessages {
  const keys = React.useMemo(() => {
    const keys = new Set<string>();
    for (const item of items) {
      if (item.location.kind !== 'discussion') continue;
      const key = discussionStorageMessageKey(
        item.location.discussionId,
        item.location.messageId,
      );
      if (!held.has(key)) keys.add(key);
    }
    return [...keys];
  }, [held, items]);
  const { answers: messages, failed, failure, retry } = useStorageExactDemand(scope, keys, readExactMessages);
  const reading = scope !== null && keys.length > 0;
  return React.useMemo(
    () => ({ messages, reading, failed, failure, retry }),
    [failed, failure, messages, reading, retry],
  );
}

/** Who sent a file's message, as the Discussion's timeline names them ("Mika Tanaka", or "You"). */
export function useDiscussionStorageAuthorLabel(
  scope: ServerAccountScope | null,
): (message: DiscussionStorageMessage) => string {
  const profile = useShareViewerProfile(scope);
  const serverId = scope?.serverId;
  const accountId = scope?.accountId ?? null;
  return React.useCallback(
    (message: DiscussionStorageMessage) =>
      resolveDiscussionMessageAuthorLabel(
        message,
        accountId === null ? undefined : { serverId, accountId, profile },
      ),
    [accountId, profile, serverId],
  );
}
