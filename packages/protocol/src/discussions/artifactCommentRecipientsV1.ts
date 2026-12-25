import type { DiscussionAnchorV1, DiscussionReplyTargetV1 } from './replyTargets.js';

type DiscussionCreationTargetV1 = Readonly<{ anchor?: DiscussionAnchorV1 | undefined; firstMessage: Readonly<{ replyTarget?: DiscussionReplyTargetV1 | undefined }> }>;

/** What a client asks for when it creates a Discussion. Without an anchor, it belongs to the Document or Design its first message is about. */
export function withDiscussionCreationAnchorV1<T extends DiscussionCreationTargetV1>(created: T): T {
  const { replyTarget } = created.firstMessage;
  if (created.anchor) return created;
  if (replyTarget?.kind === 'doc_passage') return { ...created, anchor: { kind: 'doc', doc: replyTarget.doc } };
  return replyTarget?.kind === 'canvas_node' ? { ...created, anchor: { kind: 'canvas', canvas: replyTarget.canvas } } : created;
}

/** The item a new Discussion comments on. An anchor alone is only a link: the first message has to be about that same item. */
export function readCommentedArtifactIdV1({ anchor, firstMessage: { replyTarget } }: DiscussionCreationTargetV1): string | null {
  const anchored = anchor?.kind === 'doc' ? anchor.doc.ref.artifactId : anchor?.kind === 'canvas' ? anchor.canvas.ref.artifactId : null;
  const about = replyTarget?.kind === 'doc_passage' ? replyTarget.doc.ref.artifactId : replyTarget?.kind === 'canvas_node' ? replyTarget.canvas.ref.artifactId : null;
  return anchored === about ? anchored : null;
}
