import type { ReactElement } from 'react';

import { useOptionalPluginUiPresentationHost } from '../presentationHost/context.js';

/** One line of the code a comment hangs on, numbered as its own side of the change counts. */
export type CommentWalkLine = Readonly<{ kind: 'context' | 'removed' | 'added'; number: number; text: string }>;

export type CommentWalkComment = Readonly<{
  id: string;
  /** Who wrote it, as the source names them. */
  author: string;
  authorIsBot?: boolean;
  /** When it was written, in words the person reads ("12:04", "2 days ago"). */
  written?: string;
  /** What it says, as Markdown. */
  body: string;
  path?: string;
  line?: number;
  /** The lines it is about, or the change it proposes for them. */
  lines?: readonly CommentWalkLine[];
  /** What was answered so far, oldest first. */
  answers?: readonly Readonly<{ id: string; author: string; body: string }>[];
  /** Shows the whole file. The walk closes first and keeps its choices. */
  onOpenFile?: () => void;
  /** Opens the comment where it was written. */
  onOpenSource?: () => void;
}>;

/** What became of a press. `message` says why in the person's words. */
export type CommentWalkResult =
  | Readonly<{ status: 'done' }>
  /** It may have arrived. The walk doesn't offer the same answer to that comment again. */
  | Readonly<{ status: 'uncertain'; message: string }>
  | Readonly<{ status: 'failed'; message: string }>;

export type CommentWalkProps = Readonly<{
  /** The comments that are open in the source, in the order to go through them. */
  comments: readonly CommentWalkComment[];
  /** Where the comments live ("GitHub"). */
  sourceName: string;
  /** The hosting service's kind ("github"), for its mark. */
  sourceKind?: string;
  /** How the source names the item they are on ("#48"). */
  subject: string;
  /** Who gets the chosen comments, left out while nobody is known. */
  recipient?: Readonly<{ label: string; agentId?: string }>;
  /** Writes one answer in the source, at once. */
  onReply: (commentId: string, text: string) => Promise<CommentWalkResult>;
  /** Why this person can't answer there, as the source states it. */
  replyUnavailableReason?: string;
  /** Hands the chosen comments over in one message that begins with `text`. Left out, nothing can be fixed from here. */
  onFix?: (commentIds: readonly string[], text: string) => Promise<CommentWalkResult>;
  /**
   * An object that lives as long as the choices should: make it once, where your page stays mounted. Left out, they
   * go when this unmounts, such as when your page shows another tab.
   */
  keep?: object;
  testID?: string;
}>;

/**
 * The comments people and bots wrote on an item elsewhere, decided one at a time in Happier's own walk: leave it,
 * reply there, or have it fixed. It draws how many are open and the button that opens the walk. The source keeps every
 * comment's state. Happier stores no choice: they last while your page is open. A host without the walk draws nothing.
 *
 * ```tsx
 * <CommentWalk comments={open} sourceName="GitHub" subject="#48" onReply={reply} onFix={fix} />
 * ```
 */
export function CommentWalk(props: CommentWalkProps): ReactElement {
  return <>{useOptionalPluginUiPresentationHost()?.renderCommentWalk?.(props) ?? null}</>;
}
