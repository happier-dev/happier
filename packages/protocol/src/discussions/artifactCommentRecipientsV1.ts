import type { DiscussionMessageV1, DiscussionSummaryV1 } from './models.js';
import { DiscussionMessageContentV1Schema, isDiscussionArtifactEditProposalContentV1 } from './content.js';
import { z } from '../zodRuntimePolicy.js';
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

/** The Artifact identity named in a Discussion's stored anchor. */
export function readDiscussionAnchorArtifactIdV1(anchor: DiscussionAnchorV1 | null | undefined): string | null {
  return anchor?.kind === 'doc' ? anchor.doc.ref.artifactId : anchor?.kind === 'canvas' ? anchor.canvas.ref.artifactId : null;
}

/** The item a new Discussion comments on. An anchor alone is only a link: the first message has to be about that same item. */
export function readCommentedArtifactIdV1({ anchor, firstMessage: { replyTarget } }: DiscussionCreationTargetV1): string | null {
  const anchorArtifactId = readDiscussionAnchorArtifactIdV1(anchor);
  const replyArtifactId = anchor?.kind === 'doc' && replyTarget?.kind === 'doc_passage' ? replyTarget.doc.ref.artifactId
    : anchor?.kind === 'canvas' && replyTarget?.kind === 'canvas_node' ? replyTarget.canvas.ref.artifactId : null;
  return anchorArtifactId === replyArtifactId ? anchorArtifactId : null;
}

/** The committed first message establishes whether an anchored Discussion was created as an item comment. */
export async function isPlainItemCommentDiscussionV1(
  row: Pick<DiscussionSummaryV1, 'id' | 'anchor' | 'firstMessage'>,
  readFirstMessage: () => Promise<DiscussionMessageV1 | undefined>,
): Promise<boolean> {
  const { anchor } = row;
  if (anchor?.kind !== 'doc' && anchor?.kind !== 'canvas') return false;
  const firstMessage = row.firstMessage ?? await readFirstMessage();
  if (firstMessage?.discussionId !== row.id || firstMessage.seq !== 1 || firstMessage.content.t !== 'plain') return false;
  const content = DiscussionMessageContentV1Schema.safeParse(firstMessage.content.v);
  return content.success && !isDiscussionArtifactEditProposalContentV1(content.data)
    && readCommentedArtifactIdV1({ anchor, firstMessage }) !== null;
}
