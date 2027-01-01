import type { ReactElement, ReactNode } from 'react';
import type { TriageEntryRefV1 } from '@happier-dev/plugin-sdk/protocol';

import { useOptionalPluginUiPresentationHost } from '../presentationHost/context.js';

export type AnchoredDiscussionThreadProps = Readonly<{
  /** The item the comments are about: a Task or a source entry, by its complete qualified reference. */
  anchor: TriageEntryRefV1;
  /**
   * `internal`: private comments beside an external item's public ones. With `externalComment` the host's one
   * composer offers Internal | `sourceName` in its footer, keeps the person's last choice per item, and says under
   * it who will read what is sent. Default `thread`: the item's own comments (a Happier task), with no choice.
   */
  audience?: 'thread' | 'internal';
  /** The source's name for the Internal copy ("nothing here is posted to GitHub"). */
  sourceName?: string;
  /**
   * The item owner's own decision that this person cannot write here (View only), passed through as it was
   * decided. The thread then offers no composer. The host still decides every post.
   */
  readOnly?: boolean;
  /** An external item's public destination for the same editor. The source owns its write and result. */
  externalComment?: Readonly<{
    placeholder: string;
    /** Send's name and tooltip while the source is chosen ("Post to GitHub"). */
    sendLabel: string;
    /** Where the comment lands, as the source names the item ("acme/web#127"), for the line under the composer. */
    destination?: string;
    /** Why this person cannot post to the source here, as the source states it; it replaces that line. */
    unavailableReason?: string;
    pending: boolean;
    disabled: boolean;
    onSend: (text: string) => Promise<boolean>;
    /** The public editor when this host cannot provide a Discussion composer. */
    fallback?: ReactNode;
  }>;
  /** Chronological item rows, with equal times in the item's event order. */
  itemActivity?: Readonly<{
    rows: readonly Readonly<{ id: string; at: number; content: ReactNode }>[];
    before?: ReactNode;
    /** The item's Activity while its Discussion is unavailable or has yet to be created. */
    fallback: ReactNode;
  }>;
  /** A comment was committed to the item's Happier thread. */
  onPosted?: () => void;
  testID?: string;
  /** Shown by hosts without Happier's Discussions (an isolated web frame). */
  fallback?: ReactNode;
}>;

/**
 * Comments on one item, drawn by Happier's own Discussion timeline and composer: one thread per item, created
 * by its first comment. Access follows the item (a Task's people), mentions of someone who cannot see the
 * item are held with "Share first?", and every key and decryption stays in the host. Your plugin never reads
 * the messages or the Discussion's identity.
 *
 * ```tsx
 * <AnchoredDiscussionThread anchor={task.entryRef} readOnly={task.edit === null} />
 * ```
 */
export function AnchoredDiscussionThread({
  fallback,
  ...input
}: AnchoredDiscussionThreadProps): ReactElement {
  return (
    <>
      {useOptionalPluginUiPresentationHost()?.renderAnchoredDiscussionThread?.(
        input,
      ) ?? fallback ?? input.itemActivity?.fallback}
    </>
  );
}
