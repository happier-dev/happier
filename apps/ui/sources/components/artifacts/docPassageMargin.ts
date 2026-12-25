import type { DocPassageRefV1 } from '@happier-dev/protocol/artifacts/artifactCollaborationV1';

import { locateDocPassageThreadV1, locateDocPassageV1, selectCurrentDocEditProposalsV1, selectDocPassageThreadAnchorMessageV1,
  type DocPassageThreadLocationV1 } from '@happier-dev/protocol/artifacts/artifactPassageV1';
import type { DiscussionOpenedMessageV1 } from '@happier-dev/protocol/discussions/actions';
import type { DiscussionPublicReviewLinkV1 } from '@happier-dev/protocol/discussions/models';
import { decodeMarkdownTextQuoteAnchor } from '@happier-dev/protocol/artifacts/markdownTextQuoteAnchorV1';

import { readDiscussionContentPassage } from '@/components/discussions/discussionComposerDocument';
import { locatePublicReviewPinInMarkdown } from '@/components/markdown/rendering/markdownSelectionSource';

type ArtifactRevisionV1 = DocPassageRefV1['revision'];

/** The message fields the Doc margin reads; a committed opened Discussion message satisfies it. */
export type DocPassageMarginMessage = Pick<
  DiscussionOpenedMessageV1,
  | 'id'
  | 'discussionId'
  | 'seq'
  | 'authorAccountId'
  | 'createdAt'
  | 'content'
  | 'replyTarget'
  | 'docEditProposalDispositionV1'
> &
  Partial<
    Pick<
      DiscussionOpenedMessageV1,
      'accountActor' | 'producerV1' | 'messageRef'
    >
  >;

export type DocPassageMarginLocation = DocPassageThreadLocationV1;

export type DocPassageMarginThread<
  M extends DocPassageMarginMessage = DocPassageMarginMessage,
> = Readonly<{
  /** The thread's place in the Doc: its Discussion, or the guest comment it starts with. */
  id: string;
  discussionId: string;
  location: DocPassageMarginLocation;
  /** The quote and its version from the shared placement owner, including when detached; empty for a comment on the whole Doc. */
  quote: string;
  root: M;
  /** Everything after the passage root, oldest first. */
  replies: readonly M[];
  /** The suggested edit the thread's card shows: the latest, open or decided. */
  proposal: M | null;
  /** The accepted edit the current words derive from, which may precede a later open suggestion. */
  acceptedProposal: M | null;
  /**
   * The open suggestion as it would change the text being read: while its words still stand there exactly
   * once. The body paints it; otherwise its card shows the diff.
   */
  suggestion: Readonly<{ range: Readonly<{ start: number; end: number }>; after: string }> | null;
}> & (Readonly<{
  guest: null;
  /** The comment basis the thread is placed by: its latest, which a re-attachment moves past the first. */
  passage: DocPassageRefV1;
  /** The passage the thread was started on; the same as `passage` until it is re-attached. */
  original: DocPassageRefV1;
  quoteRevision: ArtifactRevisionV1;
}> | Readonly<{
  /** Written through a public link: answered through that link, or no longer once it is closed (`null`). */
  guest: Readonly<{ link: DiscussionPublicReviewLinkV1 | null }>;
  passage: null;
  original: null;
  quoteRevision: null;
}>);

export type DocPassageMarginAccepted = Readonly<{
  deciderAccountId: string;
  proposerAccountId: string | null;
  atMs: number;
  revision: ArtifactRevisionV1;
}>;

/** The words a thread is about as read now: the revised text once its edit is in this version. */
export function readDocPassageThreadQuote(thread: DocPassageMarginThread): string {
  return thread.quote;
}

type CachedMarginThreadEntry = Readonly<{
  discussionId: string;
  source: string;
  headerVersion: number;
  bodyVersion: number;
  messageCount: number;
  lastMessage: DocPassageMarginMessage | undefined;
  result: DocPassageMarginThread<DocPassageMarginMessage> | null;
}>;
const marginThreadCache = new WeakMap<object, CachedMarginThreadEntry>();

function computeDocPassageMarginThread<M extends DocPassageMarginMessage>(
  thread: Readonly<{ discussionId: string; messages: readonly M[] }>,
  source: string,
  revision: ArtifactRevisionV1,
): DocPassageMarginThread<M> | null {
  const ordered = [...thread.messages].sort(
    (left, right) => left.seq - right.seq,
  );
  const root = ordered.find(
    (message) => message.replyTarget?.kind === 'doc_passage',
  );
  const original = root ? readDiscussionContentPassage(root.content) : null;
  if (!root || !original) return null;
  // Re-attaching is a later comment with its own passage basis (`doc.comment.reply` without a parent);
  // the thread is placed by the latest readable one and keeps the first as what it was started on.
  const anchor = selectDocPassageThreadAnchorMessageV1(ordered.filter(message => message.content !== null));
  const passage = readDiscussionContentPassage(anchor?.content) ?? original;
  const replies = ordered.filter((message) => message !== root);
  const proposals = ordered.flatMap((message) =>
    message.content !== null && 'kind' in message.content && message.content.kind === 'doc_edit_proposal'
      ? [{ seq: message.seq, message, docArtifactId: message.content.proposal.target.ref.artifactId }] : [],
  );
  // Each suggestion keeps its own disposition: the edit in the revision being read is the one
  // accepted into it, whether or not a later suggestion on the same words is still open.
  const { location, quote, quoteRevision, acceptedProposal } = locateDocPassageThreadV1({ target: passage,
    source, revision, messages: ordered });
  // Accepted placement remains separate: declining a later suggestion must not erase its receipt behind the older Accept.
  const proposal = selectCurrentDocEditProposalsV1(proposals, (entry) => entry.docArtifactId)
    .get(passage.ref.artifactId)?.message ?? null;
  const open = (proposal?.docEditProposalDispositionV1?.state ?? 'open') === 'open' ? proposal : null;
  const openContent = open?.content && 'kind' in open.content && open.content.kind === 'doc_edit_proposal'
    ? open.content.proposal : null;
  const suggestionPlace = openContent ? locateDocPassageV1({ target: openContent.target, source, revision }) : null;
  const suggestion = openContent && suggestionPlace && suggestionPlace.state !== 'detached'
    ? { range: suggestionPlace.range, after: openContent.after } : null;
  return {
    id: thread.discussionId,
    discussionId: thread.discussionId,
    guest: null,
    passage,
    original,
    location,
    quote,
    quoteRevision,
    root,
    replies,
    proposal,
    acceptedProposal,
    suggestion,
  };
}

/**
 * Place each passage thread of a Doc against the revision being read.
 *
 * A passage is found by `locateDocPassageV1` (its stored source range at its own revision, an
 * unambiguous unchanged quote at another; never the first duplicate). Accepted replacement text
 * follows that same placement rule in subsequent revisions.
 */
export function buildDocPassageMargin<M extends DocPassageMarginMessage>(
  input: Readonly<{
    source: string;
    revision: ArtifactRevisionV1;
    threads: readonly Readonly<{
      discussionId: string;
      messages: readonly M[];
    }>[];
  }>,
): Readonly<{
  threads: readonly DocPassageMarginThread<M>[];
  accepted: DocPassageMarginAccepted | null;
  unreadable: number;
}> {
  const threads: DocPassageMarginThread<M>[] = [];
  let accepted: DocPassageMarginAccepted | null = null;
  let unreadable = 0;
  for (const thread of input.threads) {
    const cacheKey: object = thread.messages.length === 1 ? thread.messages[0]! : thread.messages;
    const cached = marginThreadCache.get(cacheKey);
    let placed: DocPassageMarginThread<M> | null;
    if (
      cached
      && cached.discussionId === thread.discussionId
      && cached.source === input.source
      && cached.headerVersion === input.revision.headerVersion
      && cached.bodyVersion === input.revision.bodyVersion
      && cached.messageCount === thread.messages.length
      && cached.lastMessage === thread.messages[thread.messages.length - 1]
    ) {
      placed = cached.result as DocPassageMarginThread<M> | null;
    } else {
      placed = computeDocPassageMarginThread(thread, input.source, input.revision);
      marginThreadCache.set(cacheKey, {
        discussionId: thread.discussionId,
        source: input.source,
        headerVersion: input.revision.headerVersion,
        bodyVersion: input.revision.bodyVersion,
        messageCount: thread.messages.length,
        lastMessage: thread.messages[thread.messages.length - 1],
        result: placed,
      });
    }
    if (!placed) {
      unreadable += 1;
      continue;
    }
    const disposition = placed.acceptedProposal?.docEditProposalDispositionV1;
    if (disposition?.state === 'accepted' && placed.acceptedProposal) {
      if (!accepted || disposition.decidedBy.atMs > accepted.atMs) {
        accepted = {
          deciderAccountId: disposition.decidedBy.accountId,
          proposerAccountId: placed.acceptedProposal.authorAccountId,
          atMs: disposition.decidedBy.atMs,
          revision: disposition.acceptedRevision,
        };
      }
    }
    threads.push(placed);
  }
  return { threads: orderDocPassageThreads(threads), accepted, unreadable };
}

/** Threads in the order their passages stand in the Doc; one without a place follows the placed ones. */
export function orderDocPassageThreads<M extends DocPassageMarginMessage>(
  threads: readonly DocPassageMarginThread<M>[],
): readonly DocPassageMarginThread<M>[] {
  const position = (thread: DocPassageMarginThread<M>) =>
    thread.location.state === 'detached'
      ? Number.POSITIVE_INFINITY
      : thread.location.range.start;
  return [...threads].sort((left, right) => position(left) - position(right));
}

/** The words a public link's guest marked, on one line; empty when the comment is about the whole Doc. */
export function readPublicReviewQuote(content: DocPassageMarginMessage['content']): string {
  const pin = content && 'publicReview' in content ? content.publicReview?.pin : undefined;
  return (pin && decodeMarkdownTextQuoteAnchor(pin)?.exact.replace(/\s+/gu, ' ').trim()) ?? '';
}

/**
 * The guest comments of a Doc's public links as passage threads. One link has one Discussion with every guest in
 * it, so each guest comment that answers nothing starts a thread, and what was answered under it follows.
 */
export function buildDocGuestThreads<M extends DocPassageMarginMessage>(
  input: Readonly<{
    source: string;
    reviews: readonly Readonly<{ summary: Readonly<{ id: string; publicReviewLinkV1?: DiscussionPublicReviewLinkV1 | null }>; messages: readonly M[] }>[];
  }>,
): readonly DocPassageMarginThread<M>[] {
  return input.reviews.flatMap(({ summary, messages }) => {
    const ordered = [...messages].sort((left, right) => left.seq - right.seq);
    const roots = new Map<string, M>();
    const replies = new Map<string, M[]>();
    for (const message of ordered) {
      const parentId = message.replyTarget?.kind === 'message' ? message.replyTarget.messageId : null;
      const root = parentId === null ? undefined : roots.get(parentId);
      if (root) {
        roots.set(message.id, root);
        replies.get(root.id)!.push(message);
      } else if (message.producerV1?.kind === 'public_share_guest') {
        roots.set(message.id, message);
        replies.set(message.id, []);
      }
    }
    return [...replies].map(([rootId, answers]) => {
      const root = roots.get(rootId)!;
      const pin = root.content && 'publicReview' in root.content ? root.content.publicReview?.pin : undefined;
      const range = pin ? locatePublicReviewPinInMarkdown(input.source, pin) : null;
      return {
        id: root.id,
        discussionId: summary.id,
        guest: { link: summary.publicReviewLinkV1 ?? null },
        passage: null,
        original: null,
        location: range ? { state: 'exact' as const, range } : { state: 'detached' as const },
        quote: readPublicReviewQuote(root.content),
        quoteRevision: null,
        root,
        replies: answers,
        proposal: null,
        acceptedProposal: null,
        suggestion: null,
      };
    });
  });
}
