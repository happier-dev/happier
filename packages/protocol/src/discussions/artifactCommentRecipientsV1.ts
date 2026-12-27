import { z } from 'zod/mini';
import type { DiscussionAnchorV1, DiscussionReplyTargetV1 } from './replyTargets.js';

type DiscussionCreationTargetV1 = Readonly<{
  anchor?: DiscussionAnchorV1 | undefined;
  firstMessage: Readonly<{ replyTarget?: DiscussionReplyTargetV1 | undefined }>;
}>;

export const DiscussionCommentItemModeV1Schema = z.enum(['plain', 'e2ee']);
export type DiscussionCommentItemModeV1 = z.infer<typeof DiscussionCommentItemModeV1Schema>;

/** A comment takes its containing resource's mode; a standalone Discussion takes its Account's mode. */
export function resolveDiscussionCreationModeV1(
  accountMode: DiscussionCommentItemModeV1, itemMode?: DiscussionCommentItemModeV1,
): DiscussionCommentItemModeV1 {
  return itemMode ?? accountMode;
}


/** What a client asks for when it creates a Discussion. Without an anchor, it belongs to the Document or Design its first message is about. */
export function withDiscussionCreationAnchorV1<T extends DiscussionCreationTargetV1>(created: T): T {
  const { replyTarget } = created.firstMessage;
  if (created.anchor) return created;
  if (replyTarget?.kind === 'doc_passage') return { ...created, anchor: { kind: 'doc', doc: replyTarget.doc } };
  return replyTarget?.kind === 'canvas_node' ? { ...created, anchor: { kind: 'canvas', canvas: replyTarget.canvas } } : created;
}

/** The item a new Discussion comments on. An anchor alone is only a link: the first message has to be about that same item. */
export function readCommentedArtifactIdV1({ anchor, firstMessage: { replyTarget } }: DiscussionCreationTargetV1): string | null {
  if (anchor?.kind === 'doc' && replyTarget?.kind === 'doc_passage' && anchor.doc.ref.artifactId === replyTarget.doc.ref.artifactId) {
    return anchor.doc.ref.artifactId;
  }
  return anchor?.kind === 'canvas' && replyTarget?.kind === 'canvas_node' && anchor.canvas.ref.artifactId === replyTarget.canvas.ref.artifactId
    ? anchor.canvas.ref.artifactId : null;
}
