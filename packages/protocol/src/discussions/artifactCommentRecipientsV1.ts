import { deriveCanvasCommentDiscussionCreationLocalIdV1, deriveDocCommentDiscussionCreationLocalIdV1 } from '../artifacts/artifactCollaborationActionsV1.js';
import type { ItemRecipientAdmissionV1 } from '../teams/itemShareRecordV1.js';
import type { DiscussionTitleV1 } from './content.js';
import type { DiscussionReplyTargetV1 } from './replyTargets.js';
import { deriveDiscussionIdV1 } from './sealedIdentityV1.js';

/** What a thread's first message says beside its encrypted content. */
export type DiscussionFirstMessageV1 = Readonly<{ authorAccountId: string | null; localId: string | null; replyTarget?: DiscussionReplyTargetV1 | undefined }>;

/** The Artifact that a message comments on, as the message's stored reply target names it. */
export const readCommentTargetArtifactIdV1 = (target: DiscussionReplyTargetV1 | undefined): string | null =>
  target?.kind === 'doc_passage' ? target.doc.ref.artifactId : target?.kind === 'canvas_node' ? target.canvas.ref.artifactId : null;

/**
 * The Artifact a thread was started on and who started it. Both stand beside the encrypted content, where the Home
 * writes them. A comment thread's id follows from exactly these facts, and its creator sealed that id into the title:
 * a thread started elsewhere has another id and gives null.
 */
export function readCommentedArtifactV1(title: DiscussionTitleV1 | null, first: DiscussionFirstMessageV1 | null | undefined):
  Readonly<{ artifactId: string; commenterAccountId: string }> | null {
  const { authorAccountId, localId, replyTarget } = first ?? {};
  if (!title?.discussionId || !authorAccountId || !localId) return null;
  const creationLocalId = replyTarget?.kind === 'doc_passage' ? deriveDocCommentDiscussionCreationLocalIdV1({ ref: replyTarget.doc.ref, localId })
    : replyTarget?.kind === 'canvas_node' ? deriveCanvasCommentDiscussionCreationLocalIdV1({ ref: replyTarget.canvas.ref, localId }) : null;
  const artifactId = readCommentTargetArtifactIdV1(replyTarget);
  return artifactId && creationLocalId && deriveDiscussionIdV1({ createdByAccountId: authorAccountId, creationLocalId }) === title.discussionId
    ? { artifactId, commenterAccountId: authorAccountId } : null;
}

/**
 * Whom this device may give the key of a comment thread because they read the Artifact. `readArtifactReaders` is the
 * Artifact's own decision (`admitArtifactReadersV1`). Somebody else's thread is passed on only when that decision
 * also names the person who started it. Null when there is nothing for this device to pass on: only the owner of a
 * Document, or anybody of a Team's Document, answers for somebody else's thread.
 */
export async function admitArtifactCommentRecipientsV1(input: Readonly<{
  accountId: string;
  title: DiscussionTitleV1 | null;
  first: DiscussionFirstMessageV1 | null | undefined;
  readArtifactReaders(artifactId: string): Promise<ItemRecipientAdmissionV1>;
}>): Promise<ItemRecipientAdmissionV1 | null> {
  const commented = readCommentedArtifactV1(input.title, input.first);
  if (!commented) return null;
  const readers = await input.readArtifactReaders(commented.artifactId);
  return commented.commenterAccountId === input.accountId || readers(input.accountId) && readers(commented.commenterAccountId) ? readers : null;
}
