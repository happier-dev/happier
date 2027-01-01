import type { DiscussionCrewInvitation } from './projectDiscussionCrewInvitations';
import {
  type DiscussionExternalSourceV1,
  DiscussionSelectionSourceV1Schema,
  isDiscussionDocEditProposalContentV1,
  isDiscussionTaskChangeRequestV1,
  normalizeDiscussionForwardedGuestDisplayNameV1,
  readDiscussionForwardedGuestFromMessageV1,
  readDiscussionForwardedGuestV1,
  readDiscussionMentionedParticipantIdsV1,
  readDiscussionMessageExpressionV1,
  readDiscussionMessagePartsV1,
  readDiscussionReturnedTask,
} from '@happier-dev/protocol/discussions/content';
import type { DiscussionOpenedMessageV1 } from '@happier-dev/protocol/discussions/actions';
import type { DiscussionAnchorV1 } from '@happier-dev/protocol/discussions/replyTargets';
import { stripMarkdown } from '@happier-dev/protocol/messages/markdownPlainText';
import type { RegistryAssetMessageReferenceV1 } from '@happier-dev/protocol/registries';
import { formatExpressionFallbackV1, type ExpressionRefV1 } from '@happier-dev/protocol/expressions/expressionRefV1';
import type { WorkflowInvocationDetailV1 } from '@happier-dev/protocol/workflows/workflowProgressV1';
import { WorkflowDiscussionRoundProjectResultV1Schema } from '@happier-dev/protocol/workflows/workflowDiscussionRoundV1';
import type { WorkflowRunSummaryV1 } from '@happier-dev/protocol/workflows/workflowProgressV1';
import { isTerminalWorkflowRunState } from '@/components/workflows/presentation/workflowLifecyclePresentation';

import type { AgentActivityEntry } from '@/sync/domains/session/agentActivity';
import type { SessionSubagent } from '@/sync/domains/session/subagents/types';
import {
  formatAccountDisplayName,
  resolveViewerAccountDisplayName,
} from '@/sync/domains/account/formatAccountDisplayName';
import { resolveAccountActorName, resolveAccountActorPresentation, resolveUnknownAccountActorName } from '@/sync/domains/account/accountActorPresentation';
import { t } from '@/text';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import { buildMentionRefV1, parseMentionRefV1 } from '@happier-dev/protocol/runtime/input/mentionRefV1';
import { formatInlineReferenceTokenV1, INLINE_REFERENCE_ATTACHMENT_SCHEME_V1 } from '@happier-dev/protocol/runtime/input/inlineReferenceTokenV1';
import type { StoredAttachmentPayloadV1 } from '@happier-dev/protocol/transfers/attachments/attachmentPayloadV1';
import { resolveSessionMediaInlineRenderableImageMimeType } from '@/components/sessions/media/presentation';
import { readableMessageText, readableMessageTextWithReferences } from '@/components/sessions/transcript/messageDisplayText';
import { projectMessageAttachmentReference, projectMessageMentionReference, readEligibleMessageInlineReferenceTokens, type InlineMessageReference } from '@/components/sessions/transcript/references/messageStructuredReferences';
import { formatSessionInputMentionMarkerV1 } from '@happier-dev/protocol/sessions/messages/sessionInputReferenceProjectionV1';
import { isInternalTaskReferenceV1, type TriageEntryRefV1 } from '@happier-dev/protocol/tasks/entryRefV1';
import type { TodoStateV1 } from '@happier-dev/protocol/todos/todoSessionLinkV1';

type DiscussionParticipantLabels = Readonly<{
  account?: (id: string) => string | null;
  session?: (id: string) => string | null;
  isSessionVisible?: (id: string) => boolean;
}>;

type DiscussionMessageReference = InlineMessageReference &
  Readonly<{
    participant?: Extract<
      ReturnType<typeof readDiscussionMessagePartsV1>[number],
      { t: 'mention' }
    >['participant'];
    entry?: TriageEntryRefV1;
    packAsset?: RegistryAssetMessageReferenceV1;
  }>;

/**
 * "Image #N" for a message's pictures, in the order they were attached (the tray's order), as a Session
 * numbers its pictures; the inline chip and the picture's corner badge read this one map.
 */
export function readDiscussionAttachmentImageNumbers(attachments: readonly StoredAttachmentPayloadV1[]): ReadonlyMap<string, number> {
  const numbers = new Map<string, number>();
  for (const attachment of attachments) {
    if (attachment.kind === 'file' && resolveSessionMediaInlineRenderableImageMimeType({ mimeType: attachment.file.mime, path: attachment.name })) {
      numbers.set(attachment.id, numbers.size + 1);
    }
  }
  return numbers;
}

/** Typed Discussion parts feed the same Markdown inline seam as Session references. */
export function projectDiscussionMessageReferences(
  content: NonNullable<DiscussionOpenedMessageV1['content']>,
  labels: DiscussionParticipantLabels & Readonly<{
    task?: (entry: TriageEntryRefV1) => string | null;
    omitTask?: (entry: TriageEntryRefV1) => boolean;
    taskText?: (entry: TriageEntryRefV1) => string | undefined;
    omitTextAt?: number;
  }> = {},
  mode?: Parameters<typeof readDiscussionMessagePartsV1>[1],
  /** A thread row draws its files below the body (the Session's tiles and chips), so only authored chips stay inline. */
  unplacedAttachments: 'append' | 'omit' = 'append',
  /** A thread page draws a posted sticker or GIF as its own picture; a compact card or a preview reads its label. */
  postedExpressions: 'label' | 'below' = 'label',
): Readonly<{
  text: string;
  readableText: string;
  inline: ReadonlyMap<string, DiscussionMessageReference>;
  parts: readonly (string | DiscussionMessageReference)[];
  /** Posted stickers and GIFs to draw below the body (`below`); otherwise empty. */
  expressions: readonly ExpressionRefV1[];
}> {
  const declared = new Map<string, DiscussionMessageReference>();
  const expressions: ExpressionRefV1[] = [];
  const attachments = new Map<string, DiscussionMessageReference>();
  const entries: DiscussionMessageReference[] = [];
  const messageParts = readDiscussionMessagePartsV1(content, mode);
  // A thread numbers its pictures as a Session does; a one-line preview keeps their names.
  const imageNumbers = mode === 'preview' ? new Map<string, number>()
    : readDiscussionAttachmentImageNumbers(messageParts.flatMap(part => part.t === 'attachment' ? [part.attachment] : []));
  const sourceParts = messageParts.map(
    (part, position): string | DiscussionMessageReference => {
      if (part.t === 'text') return position === labels.omitTextAt ? '' : part.text;
      if (part.t === 'reference' || part.t === 'expression') {
        const expression = readDiscussionMessageExpressionV1(part);
        const standalone = part.t === 'expression' && part.attachment.presentation.expressionItemType !== 'emoji';
        // One preview line cannot show the picture, so it names what was posted rather than its typed `:label:`.
        if (mode === 'preview' && standalone && expression?.kind === 'pack_asset')
          return `${t('agentInput.expressions.typeSticker')} · ${expression.label}`;
        if (standalone && expression && postedExpressions === 'below') {
          expressions.push(expression);
          return '';
        }
        if (expression?.kind === 'pack_asset') {
          const packAsset = expression;
          const fallback = formatExpressionFallbackV1(packAsset);
          const ref = part.t === 'reference' ? part.reference.ref : buildMentionRefV1('expression', String(position));
          const token = formatInlineReferenceTokenV1({ label: fallback, ref });
          const reference: DiscussionMessageReference = {
            kind: packAsset.kind, ref, label: fallback, marker: fallback,
            token, glyph: 'preview', packAsset,
          };
          declared.set(reference.ref, reference);
          return reference;
        }
        if (part.t === 'expression') return expression ? formatExpressionFallbackV1(expression) : '';
        // The message's own attachment part resolves any file the author placed in the text.
        if (parseMentionRefV1(part.reference.ref)?.scheme === INLINE_REFERENCE_ATTACHMENT_SCHEME_V1) {
          return formatInlineReferenceTokenV1({ label: part.reference.label ?? part.reference.token, ref: part.reference.ref });
        }
        const reference = projectMessageMentionReference(part.reference, part.reference.label ?? '');
        if (!reference) return formatSessionInputMentionMarkerV1(part.reference);
        declared.set(reference.ref, reference);
        return reference;
      }
      if (part.t === 'attachment') {
        const imageNumber = imageNumbers.get(part.attachment.id);
        const reference = projectMessageAttachmentReference({ ...part.attachment, ...(imageNumber ? { imageNumber } : {}) });
        declared.set(reference.ref, reference);
        attachments.set(reference.ref, reference);
        return '';
      }
      if (part.t === 'triage_entry') {
        if (labels.omitTask?.(part.entry)) return '';
        const taskText = labels.taskText?.(part.entry);
        if (taskText !== undefined) return taskText;
        const label = labels.task?.(part.entry) ?? (isInternalTaskReferenceV1(part.entry)
          ? t('session.collaboration.discussion.quote.task') : 'Triage');
        entries.push({
          ref: buildMentionRefV1('triage-entry', String(entries.length)),
          kind: 'triage_entry', label, marker: `[${label}]`, glyph: 'task', entry: part.entry,
        });
        return '';
      }
      const account = part.participant.kind === 'account';
      const id =
        part.participant.kind === 'account'
          ? part.participant.accountId
          : part.participant.sessionId;
      const sessionVisible = account ? undefined : labels.isSessionVisible?.(id);
      const sessionLabel = account || sessionVisible === false ? null
        : (sessionVisible === true ? part.label : undefined) ?? labels.session?.(id);
      const label = (account ? labels.account?.(id) : sessionLabel) ?? t(
          account
            ? 'session.collaboration.discussion.collaborator'
            : 'session.collaboration.discussion.heldParticipant',
        );
      const reference: DiscussionMessageReference = {
        ref: buildMentionRefV1(account ? 'account' : 'session', id),
        kind: account ? 'happier.account' : 'happier.session',
        label,
        marker: `@${label}`,
        glyph: account ? 'assigned' : 'conversations',
        participant: part.participant,
        ...(!account ? { sessionId: id } : {}),
      };
      declared.set(reference.ref, reference);
      return reference;
    },
  );
  let text = sourceParts.map(part => typeof part === 'string' ? part : formatInlineReferenceTokenV1(part)).join('');
  const inline = new Map<string, DiscussionMessageReference & { tokenStarts: Set<number> }>();
  const initialTokens = declared.size > 0 ? readEligibleMessageInlineReferenceTokens(text) : [];
  for (const token of initialTokens) {
    const reference = declared.get(token.ref);
    if (!reference || reference.token !== undefined && reference.token !== text.slice(token.start, token.end)) continue;
    const existing = inline.get(token.ref);
    if (existing) existing.tokenStarts.add(token.start);
    else inline.set(token.ref, { ...reference, tokenStarts: new Set([token.start]) });
  }
  let appendedUnplaced = false;
  if ((unplacedAttachments === 'append' && attachments.size > 0) || entries.length > 0) {
    for (const reference of [...(unplacedAttachments === 'append' ? attachments.values() : []), ...entries]) {
      if (inline.has(reference.ref)) continue;
      const separator = text && !/\s$/u.test(text) ? ' ' : '';
      const start = text.length + separator.length;
      text += separator + formatInlineReferenceTokenV1(reference);
      inline.set(reference.ref, { ...reference, tokenStarts: new Set([start]) });
      appendedUnplaced = true;
    }
  }
  const parts: Array<string | DiscussionMessageReference> = [];
  let cursor = 0;
  if (inline.size > 0) {
    const finalTokens = appendedUnplaced ? readEligibleMessageInlineReferenceTokens(text) : initialTokens;
    for (const token of finalTokens) {
      const reference = inline.get(token.ref);
      if (!reference?.tokenStarts.has(token.start)) continue;
      if (token.start > cursor) parts.push(readableMessageText(text.slice(cursor, token.start)));
      parts.push(reference);
      cursor = token.end;
    }
  }
  const trailingReadable = cursor < text.length ? readableMessageText(text.slice(cursor)) : null;
  if (trailingReadable !== null) parts.push(trailingReadable);
  return {
    parts,
    inline,
    text,
    readableText: inline.size === 0 ? (trailingReadable ?? text) : readableMessageTextWithReferences(text, inline),
    expressions,
  };
}

export type DiscussionMessageLabelResolvers = Readonly<{
  account: (id: string) => string | null;
  session: (id: string) => string | null;
}>;
export const EMPTY_DISCUSSION_MESSAGE_LABELS: DiscussionMessageLabelResolvers = {
  account: () => null,
  session: () => null,
};
type LabelMessage = Pick<DiscussionOpenedMessageV1,
  'id' | 'content' | 'replyTarget' | 'participantDeliveryV1' | 'docEditProposalDispositionV1'>
  & Partial<Pick<DiscussionOpenedMessageV1, 'authorAccountId' | 'producerV1' | 'messageRef'>>;
export type DiscussionMessageLabelProjection = DiscussionMessageLabelResolvers & Readonly<{
  content: LabelMessage['content'];
  parent: LabelMessage | undefined;
  deliveries: LabelMessage['participantDeliveryV1'];
  decider: string | null;
  producer: LabelMessage['producerV1'];
  startsGroup: boolean;
  tracksAuthor: boolean;
  accounts: ReadonlyMap<string, string | null>;
  sessions: ReadonlyMap<string, string | null>;
}>;

function labelsUnchanged(values: ReadonlyMap<string, string | null>, resolve: (id: string) => string | null): boolean {
  for (const [id, label] of values) if (resolve(id) !== label) return false;
  return true;
}

/** Rows consume only their own/quoted references, not a changing whole-history resolver. */
export function projectDiscussionMessageLabels(
  messages: readonly LabelMessage[],
  labels: DiscussionMessageLabelResolvers,
  previous: ReadonlyMap<string, DiscussionMessageLabelProjection> = new Map<string, DiscussionMessageLabelProjection>(),
): ReadonlyMap<string, DiscussionMessageLabelProjection> {
  const byId = new Map(messages.map(message => [message.id, message]));
  let changed: Map<string, DiscussionMessageLabelProjection> | null = null;
  for (const [index, message] of messages.entries()) {
    const known = previous.get(message.id);
    const parent = message.replyTarget?.kind === 'message' ? byId.get(message.replyTarget.messageId) : undefined;
    const disposition = message.docEditProposalDispositionV1;
    const decider = disposition && disposition.state !== 'open' ? disposition.decidedBy.accountId : null;
    const previousMessage = messages[index - 1];
    const startsGroup = startsDiscussionMessageGroup(
      { authorAccountId: message.authorAccountId ?? null, producerV1: message.producerV1 ?? null, content: message.content ?? null },
      previousMessage
        ? { authorAccountId: previousMessage.authorAccountId ?? null, producerV1: previousMessage.producerV1 ?? null, content: previousMessage.content ?? null }
        : undefined,
    );
    const tracksAuthor = Boolean(!message.producerV1 && message.authorAccountId
      && (startsGroup || message.content !== null && message.messageRef !== undefined));
    if (known && known.content === message.content && known.parent === parent
      && known.deliveries === message.participantDeliveryV1 && known.decider === decider
      && known.producer === message.producerV1 && known.startsGroup === startsGroup && known.tracksAuthor === tracksAuthor
      && labelsUnchanged(known.accounts, labels.account) && labelsUnchanged(known.sessions, labels.session)) continue;
    const accountIds = new Set<string>();
    const sessionIds = new Set<string>();
    for (const content of [message.content, parent?.content]) if (content) {
      const mentioned = readDiscussionMentionedParticipantIdsV1(content);
      for (const id of mentioned.mentionedAccountIds) accountIds.add(id);
      for (const id of mentioned.mentionedSessionIds) sessionIds.add(id);
    }
    // Visible person labels read the thread's latest reconciled Account presentation,
    // not an older row-local actor snapshot. A committed human row with content exposes
    // actions even when it continues a group; an optimistic/unreadable continuation does not.
    // Recording only rendered human-label dependencies keeps unrelated rows stable.
    if (tracksAuthor && message.authorAccountId) accountIds.add(message.authorAccountId);
    if (parent && !parent.producerV1 && parent.authorAccountId) accountIds.add(parent.authorAccountId);
    const requesterAccountId = message.producerV1?.kind === 'agent'
      ? message.producerV1.actionRequestAttributionV1?.requester?.accountId ?? null
      : null;
    if (requesterAccountId) accountIds.add(requesterAccountId);
    if (decider) accountIds.add(decider);
    if (message.producerV1?.kind === 'agent') sessionIds.add(message.producerV1.sessionId);
    for (const delivery of message.participantDeliveryV1 ?? []) sessionIds.add(delivery.participantSessionId);
    const accounts = new Map<string, string | null>();
    const sessions = new Map<string, string | null>();
    for (const id of accountIds) accounts.set(id, labels.account(id));
    for (const id of sessionIds) sessions.set(id, labels.session(id));
    changed ??= new Map(previous);
    changed.set(message.id, {
      content: message.content, parent, deliveries: message.participantDeliveryV1, decider, producer: message.producerV1, startsGroup, tracksAuthor, accounts, sessions,
      account: accounts.size ? id => accounts.get(id) ?? null : EMPTY_DISCUSSION_MESSAGE_LABELS.account,
      session: sessions.size ? id => sessions.get(id) ?? null : EMPTY_DISCUSSION_MESSAGE_LABELS.session,
    });
  }
  for (const id of previous.keys()) if (!byId.has(id)) {
    changed ??= new Map(previous);
    changed.delete(id);
  }
  return changed ?? previous;
}

/**
 * A Discussion started from one Session answer opens with that answer, posted by whoever asked about it. The
 * committed message anchor marks it, so the answer reads as the Session's words and only the rest as the poster's.
 */
export function readDiscussionQuotedAnswer(
  anchor: DiscussionAnchorV1 | null,
  message: Pick<DiscussionOpenedMessageV1, 'seq'> & Partial<Pick<DiscussionOpenedMessageV1, 'content'>>,
): Readonly<{
  sessionId: string;
  answer: NonNullable<DiscussionOpenedMessageV1['content']>;
  remark: DiscussionOpenedMessageV1['content'];
}> | null {
  if (message.seq !== 1 || anchor?.kind !== 'session' || !anchor.messageId) return null;
  const content = message.content;
  if (!content || !('parts' in content) || content.parts[0]?.t !== 'text') return null;
  const [answer, ...remark] = content.parts;
  return { sessionId: anchor.sessionId, answer: { ...content, parts: [answer] },
    remark: remark.length > 0 ? { ...content, parts: remark } : null };
}

/**
 * An Agent that answered before writes a link and, on the line under it, whether anything is newer. On one line
 * those are two sentences, so the first one ends as the second does.
 */
export function endDiscussionPointerSentence(text: string): string {
  return text.replace(/^(\s*\[[^\]\n]+\]\(\/discussions\/[^)\s]+\?messageId=[^)\s]+\))[^\S\n]*\n\s*(?=\S)/u,
    text.trimEnd().endsWith('。') ? '$1。' : '$1. ');
}

/** Readable message content as one preview line; unknown mentions never expose raw ids. */
export function readDiscussionMessagePreview(
  content: DiscussionOpenedMessageV1['content'],
  labels: DiscussionParticipantLabels = {},
): string | null {
  if (!content) return null;
  const { inline, parts, readableText } = projectDiscussionMessageReferences(content, labels, 'preview');
  const text = stripMarkdown(inline.size === 0
    ? endDiscussionPointerSentence(readableText)
    : parts.map(part => typeof part === 'string' ? part : { literal: part.marker }));
  if (isDiscussionDocEditProposalContentV1(content)) {
    const title = t('artifacts.browser.proposal.title');
    return text ? `${title} · ${text}` : title;
  }
  // The list and Inbox already supply the speaker separately.
  if (readDiscussionForwardedGuestV1(content)?.name) {
    const guest = t('teams.role.guest');
    return text ? `${guest} · ${text}` : guest;
  }
  return text || null;
}

/** Display-only: an unacknowledged own row borrows only the exact viewer's profile. */
export function resolveDiscussionMessageAuthorLabel(
  message: Pick<
    DiscussionOpenedMessageV1,
    'authorAccountId' | 'accountActor' | 'createdAt'
  >,
  viewer?: Readonly<{
    serverId?: string;
    accountId: string;
    profile: Readonly<{
      name?: string | null;
      username?: string | null;
    }> | null;
  }>,
): string {
  const actor = message.accountActor;
  if (actor === null || actor.accountId !== message.authorAccountId) {
    if (
      actor === null &&
      message.createdAt === 0 &&
      viewer &&
      message.authorAccountId === viewer.accountId
    ) {
      return resolveViewerAccountDisplayName(
        viewer.profile ? formatAccountDisplayName(viewer.profile) : null,
      );
    }
    return t('session.collaboration.discussion.collaborator');
  }
  return resolveAccountActorName(actor, Boolean(viewer?.serverId && message.authorAccountId === viewer.accountId));
}

type DiscussionExternalSourceCarrier = Partial<Pick<DiscussionOpenedMessageV1, 'content'>>;

/**
 * Channel provenance on an inbound message (email, chat): display only. The outside sender chose these
 * names, so they never stand for a member, and the Account that posted the message is the connection's custody.
 */
export function readDiscussionExternalSource(message: DiscussionExternalSourceCarrier): DiscussionExternalSourceV1 | null {
  const content = message.content;
  return content && 'externalSource' in content && content.externalSource ? content.externalSource : null;
}

/** A comment written through a public link: the guest typed this name, so it is shown with a Guest mark and never stands for a member. */
export function readDiscussionPublicGuest(
  message: DiscussionExternalSourceCarrier & Partial<Pick<DiscussionOpenedMessageV1, 'producerV1'>>,
): Readonly<{ name: string | null }> | null {
  if (message.producerV1?.kind !== 'public_share_guest') return null;
  const content = message.content;
  return { name: content && 'publicReview' in content && content.publicReview ? content.publicReview.name : null };
}

/** The name the guest gave, independent from the Account that posted the copy. */
export function readDiscussionForwardedGuest(
  message: DiscussionExternalSourceCarrier & Partial<Pick<DiscussionOpenedMessageV1, 'authorAccountId' | 'producerV1'>>,
): { name: string | null; question?: string } | null {
  const guest = readDiscussionForwardedGuestFromMessageV1(message);
  return guest ? { ...guest, name: normalizeDiscussionForwardedGuestDisplayNameV1(guest.name) } : null;
}

export type DiscussionMessageSpeakerKind = 'person' | 'agent' | 'workflow' | 'external';

/** The kind of speaker a message shows: a member, an Agent's Session, a Workflow Run, or someone outside Happier. */
export function resolveDiscussionMessageSpeakerKind(
  message: DiscussionExternalSourceCarrier & Partial<Pick<DiscussionOpenedMessageV1, 'authorAccountId' | 'producerV1'>>,
): DiscussionMessageSpeakerKind {
  if (message.producerV1?.kind === 'agent') return 'agent';
  if (message.producerV1?.kind === 'workflow') return 'workflow';
  return readDiscussionExternalSource(message) || readDiscussionPublicGuest(message) || readDiscussionForwardedGuestFromMessageV1(message)
    ? 'external' : 'person';
}

/**
 * The external conversation a reply would leave Happier for: replies under an inbound channel message, at any
 * depth, are sent out to that conversation by its connection.
 */
type DiscussionOutwardReply =
  | { kind: 'local' }
  | { kind: 'outward'; source: DiscussionExternalSourceV1 }
  | { kind: 'missing'; messageId: string }
  | { kind: 'unavailable' };

export function resolveDiscussionOutwardReply(
  messageId: string | null,
  messageById: ReadonlyMap<string, DiscussionExternalSourceCarrier & Partial<Pick<DiscussionOpenedMessageV1, 'replyTarget'>>>,
): DiscussionOutwardReply {
  const visited = new Set<string>();
  for (let id = messageId; id !== null;) {
    if (visited.has(id)) return { kind: 'unavailable' };
    visited.add(id);
    const message = messageById.get(id);
    if (!message) return { kind: 'missing', messageId: id };
    if (!message.content) return { kind: 'unavailable' };
    const source = readDiscussionExternalSource(message);
    if (source) return { kind: 'outward', source };
    id = message.replyTarget?.kind === 'message' ? message.replyTarget.messageId : null;
  }
  return { kind: 'local' };
}

export type DiscussionMessageSpeakerLabelResolvers = Readonly<{
  account?: (accountId: string) => string | null;
  session: (sessionId: string) => string | null;
  /** Which Agent speaks for a Session the reader can see. */
  agent?: (sessionId: string) => string | null;
  workflowRun: (runId: string) => string | null;
}>;

/**
 * One display owner for who spoke a Discussion message. The Account that executed an Agent or
 * Workflow publication is custody, not speaker identity: Agents speak as their Session and
 * Workflows speak as their Run everywhere the message is quoted, replied to, or summarized.
 */
export function resolveDiscussionMessageSpeakerLabel(
  message: Pick<
    DiscussionOpenedMessageV1,
    'authorAccountId' | 'accountActor' | 'createdAt'
  > & Partial<Pick<DiscussionOpenedMessageV1, 'producerV1' | 'content'>>,
  labels: DiscussionMessageSpeakerLabelResolvers,
  viewer?: Parameters<typeof resolveDiscussionMessageAuthorLabel>[1],
): string {
  const producer = message.producerV1;
  if (producer?.kind === 'agent') {
    const returned = readDiscussionReturnedTask(message) !== null;
    // A Task's result is its agent's word: the card names the Task, so the Session's title would only repeat it.
    const speaker = (returned ? labels.agent?.(producer.sessionId) : null) ?? labels.session(producer.sessionId);
    // It was posted by a person: who can't see the Session behind it reads that person's name.
    if (speaker !== null || !returned) return speaker ?? t('session.collaboration.discussion.heldParticipant');
  }
  if (producer?.kind === 'workflow') {
    return labels.workflowRun(producer.runId) ?? t('workflows.run.untitled');
  }
  const guest = readDiscussionForwardedGuest(message) ?? readDiscussionPublicGuest(message);
  if (guest) return guest.name ?? t('teams.role.guest');
  const external = readDiscussionExternalSource(message);
  if (external) return external.senderDisplayName ?? t('session.collaboration.discussion.externalSender');
  if (message.authorAccountId) {
    const currentAccountLabel = labels.account?.(message.authorAccountId);
    if (currentAccountLabel !== undefined && currentAccountLabel !== null) return currentAccountLabel;
  }
  return resolveDiscussionMessageAuthorLabel(message, viewer);
}

/**
 * A Bot reply's quiet byline (C7): who asked, from the cause the append owner stamped. The row's
 * speaker already names the Bot that answered, so the byline does not repeat it. The requester's
 * name comes only from the sanitized projection for that exact Account; an unprojected or mismatched requester stays "another person", never the Bot's owner or poster. No
 * person cause (autonomous or older replies) says nothing. "Using <account>" is not offered: the reply
 * custody carries no exact outward-operation actor. A readable question quoted above the answer already
 * shows who asked, so the line says it only when that isn't the person who asked. An Agent's question was
 * asked by its Session, also when a person approved it: the quote names that Session, or this line does.
 */
export function resolveDiscussionReplyAttributionLine(
  message: Pick<DiscussionOpenedMessageV1, 'producerV1'> &
    Partial<Pick<DiscussionOpenedMessageV1, 'requesterAccountActor'>>,
  viewer: Readonly<{ serverId: string; accountId: string }>,
  labels?: Partial<Pick<DiscussionMessageSpeakerLabelResolvers, 'account' | 'session'>>,
  question?: Pick<DiscussionOpenedMessageV1, 'producerV1' | 'authorAccountId' | 'content'> | null,
): string | null {
  const producer = message.producerV1;
  const requester =
    producer?.kind === 'agent'
      ? producer.actionRequestAttributionV1?.requester
      : undefined;
  if (!requester) return null;
  if (question?.content && question.producerV1 === null && question.authorAccountId === requester.accountId) return null;
  if (question?.producerV1?.kind === 'agent') {
    return question.content ? null : t('session.collaboration.discussion.attribution.askedBy', {
      requester: labels?.session?.(question.producerV1.sessionId) ?? t('session.collaboration.discussion.heldParticipant'),
    });
  }
  const actor = message.requesterAccountActor;
  const name =
    requester.accountId === viewer.accountId &&
    areServerProfileIdentifiersEquivalent(requester.serverId, viewer.serverId)
      ? t('session.collaboration.discussion.attribution.you')
      : labels?.account?.(requester.accountId) ?? (actor && actor.accountId === requester.accountId
        ? resolveAccountActorPresentation(
            { ...actor, serverId: requester.serverId },
            viewer,
          ).name
        : resolveUnknownAccountActorName('sentence'));
  return t('session.collaboration.discussion.attribution.askedBy', {
    requester: name,
  });
}

/**
 * How an addressed participant answered (C3 U2), read only from the return the append owner stamped on its
 * reply. `failed` includes a turn that ended with no result: either way the person who asked got no answer.
 * A message an agent posted on its own, or a person's message, has no outcome.
 */
export type DiscussionReplyOutcome = 'answer' | 'pass' | 'failed' | 'cancelled';
type StampedReplyOutcome = Extract<
  NonNullable<DiscussionOpenedMessageV1['producerV1']>,
  { kind: 'workflow' }
>['outcome'];
function projectReplyOutcome(
  outcome: StampedReplyOutcome | undefined,
): DiscussionReplyOutcome | null {
  switch (outcome) {
    case 'answer':
      return 'answer';
    case 'pass':
      return 'pass';
    case 'failed':
    case 'terminal_no_result':
      return 'failed';
    case 'cancelled':
      return 'cancelled';
    default:
      return null;
  }
}
export function resolveDiscussionReplyOutcome(
  message: Pick<DiscussionOpenedMessageV1, 'producerV1'>,
): DiscussionReplyOutcome | null {
  const producer = message.producerV1;
  return producer?.kind === 'agent'
    ? projectReplyOutcome(producer.replyReturn?.outcome)
    : null;
}

/**
 * Whether an answer was given without the messages that came between its question and it: the one case in
 * which "it read the discussion up to the question" tells the reader something. A pattern's answers read what
 * their round gives them, so the line never stands under those.
 */
export function answeredWithoutLaterDiscussionMessages(
  message: Pick<DiscussionOpenedMessageV1, 'producerV1' | 'replyTarget'>,
  previous: Readonly<{ id: string }> | undefined,
): boolean {
  return previous !== undefined
    && resolveDiscussionReplyOutcome(message) === 'answer'
    && resolveDiscussionWorkflowAttribution(message) === null
    && message.replyTarget?.kind === 'message'
    && message.replyTarget.messageId !== previous.id;
}

/**
 * A message published for a Workflow (C4): an Agent's protected reply return carries the exact
 * Workflow Run; its generic runId can identify an ordinary execution run. Producer kind still owns
 * speaker identity; the stamped outcome distinguishes a published answer from a pass, failure or stop.
 */
export function resolveDiscussionWorkflowAttribution(
  message: Pick<DiscussionOpenedMessageV1, 'producerV1'>,
): Readonly<{ runId: string; invocationRecordId: string; outcome: DiscussionReplyOutcome | null }> | null {
  const producer = message.producerV1;
  if (!producer || producer.kind === 'public_share_guest') return null;
  const workflow = producer.kind === 'workflow' ? producer : producer.replyReturn?.workflow;
  if (!workflow) return null;
  return {
    runId: workflow.runId,
    invocationRecordId: workflow.invocationRecordId,
    outcome: projectReplyOutcome(
      producer.kind === 'workflow' ? producer.outcome : producer.replyReturn?.outcome,
    ),
  };
}

export function discussionMessageReferencesRun(
  message: (Pick<DiscussionOpenedMessageV1, 'producerV1'> & Partial<Pick<DiscussionOpenedMessageV1, 'content'>>) | null | undefined,
): boolean {
  if (!message) return false;
  const { producerV1, content } = message;
  return resolveDiscussionWorkflowAttribution(message) !== null
    || (producerV1?.kind === 'agent' && producerV1.runId !== undefined)
    || (content != null && 'kind' in content && content.kind === 'workflow_result');
}

/**
 * How a message reads in the thread (C3 DISC-19). A reply that stopped but kept a partial answer is
 * still an answer worth reading, so it renders as a message marked stopped. Passed, failed and
 * bodiless stopped replies say nothing anyone has to read past: a compact notice under their byline.
 */
export type DiscussionReplyPresentation =
  | Readonly<{ kind: 'message'; stopped: boolean }>
  | Readonly<{
      kind: 'notice';
      outcome: Exclude<DiscussionReplyOutcome, 'answer'>;
    }>;
function readStampedOutcome(
  message: Pick<DiscussionOpenedMessageV1, 'producerV1'>,
): DiscussionReplyOutcome | null {
  return (
    resolveDiscussionReplyOutcome(message) ??
    resolveDiscussionWorkflowAttribution(message)?.outcome ??
    null
  );
}
export function resolveDiscussionReplyPresentation(
  message: Pick<DiscussionOpenedMessageV1, 'producerV1' | 'content'>,
): DiscussionReplyPresentation {
  const outcome = readStampedOutcome(message);
  if (outcome === null || outcome === 'answer')
    return { kind: 'message', stopped: false };
  const hasBody =
    message.content !== null &&
    projectDiscussionMessageReferences(message.content).readableText.trim() !==
      '';
  return outcome === 'cancelled' && hasBody
    ? { kind: 'message', stopped: true }
    : { kind: 'notice', outcome };
}

function discussionMessageProducerClass(
  message: Pick<DiscussionOpenedMessageV1, 'producerV1'>,
): string {
  // Each producer speaks for itself: two Sessions or two Runs in a row never share one byline.
  const producer = message.producerV1;
  if (producer === null) return 'human';
  if (producer.kind === 'agent') return `agent:${producer.sessionId}`;
  return producer.kind === 'workflow' ? `workflow:${producer.runId}` : `guest:${producer.shareId}`;
}

/**
 * Whether a message opens its own speaker group (byline and face). A reply with a stamped outcome
 * always does: it answers one question, and must never read as part of the message before it. So does a
 * request to change a Task's result, which is a line of its own.
 */
export function startsDiscussionMessageGroup(
  message: Pick<DiscussionOpenedMessageV1, 'authorAccountId' | 'producerV1'> & DiscussionExternalSourceCarrier,
  previous:
    | (Pick<DiscussionOpenedMessageV1, 'authorAccountId' | 'producerV1'> & DiscussionExternalSourceCarrier)
    | undefined,
): boolean {
  // An outside sender is never a continuation of the member whose connection posted for them, or of another sender.
  const externalSpeaker = (entry: DiscussionExternalSourceCarrier) => {
    const source = readDiscussionExternalSource(entry);
    return source ? `${source.conversationDisplayName}\u0000${source.senderDisplayName ?? ''}` : null;
  };
  return (
    !previous ||
    readDiscussionForwardedGuestFromMessageV1(message) !== null ||
    readDiscussionForwardedGuestFromMessageV1(previous) !== null ||
    externalSpeaker(previous) !== externalSpeaker(message) ||
    readStampedOutcome(message) !== null ||
    isDiscussionTaskChangeRequestV1(message) || isDiscussionTaskChangeRequestV1(previous) ||
    message.authorAccountId === null ||
    previous.authorAccountId === null ||
    previous.authorAccountId !== message.authorAccountId ||
    discussionMessageProducerClass(previous) !==
      discussionMessageProducerClass(message)
  );
}

/**
 * The typed value of a Workflow result, readable beside its summary. A value that only repeats the
 * summary adds nothing and is not shown again; structured values read as indented JSON.
 */
export function readDiscussionWorkflowResultDetail(
  content: DiscussionOpenedMessageV1['content'],
): string | null {
  if (!content || !('kind' in content) || content.kind !== 'workflow_result')
    return null;
  const { value, summary } = content;
  if (typeof value === 'string')
    return value.trim() === '' || value.trim() === summary.trim()
      ? null
      : value;
  return value !== null && typeof value === 'object'
    ? JSON.stringify(value, null, 2)
    : String(value);
}

/**
 * Where a shared Bot's requester-bound request reads in the thread (C7 "External write needs
 * confirmation"): under the Bot reply stamped with the same admitted cause, else under the message
 * that asked. A one-line outcome (passed, failed, stopped) is not a place for a card, so the ask keeps
 * it. A request whose anchor is not loaded here is not placed rather than guessed.
 */
export function placeDiscussionRequesterApprovals<
  T extends Readonly<{ requestRef: string; originMessageId: string }>,
>(
  messages: ReadonlyArray<Pick<DiscussionOpenedMessageV1, 'id' | 'producerV1'>>,
  approvals: ReadonlyArray<T>,
  previous: ReadonlyMap<string, ReadonlyArray<T>> = new Map<string, ReadonlyArray<T>>(),
): ReadonlyMap<string, ReadonlyArray<T>> {
  const placed = new Map<string, ReadonlyArray<T>>();
  if (approvals.length === 0) return previous.size === 0 ? previous : placed;
  const messageIds = new Set(messages.map((message) => message.id));
  const replyByRequestRef = new Map<string, string>();
  for (const message of messages) {
    const requestRef =
      message.producerV1?.kind === 'agent'
        ? message.producerV1.actionRequestAttributionV1?.requestRef
        : undefined;
    const outcome = resolveDiscussionReplyOutcome(message);
    if (requestRef && (outcome === null || outcome === 'answer'))
      replyByRequestRef.set(requestRef, message.id);
  }
  for (const approval of approvals) {
    const anchor =
      replyByRequestRef.get(approval.requestRef) ??
      (messageIds.has(approval.originMessageId)
        ? approval.originMessageId
        : null);
    if (!anchor) continue;
    placed.set(anchor, [...(placed.get(anchor) ?? []), approval]);
  }
  for (const [id, group] of placed) {
    const known = previous.get(id);
    if (known?.length === group.length && group.every((approval, index) => approval === known[index])) placed.set(id, known);
  }
  return placed.size === previous.size && [...placed].every(([id, group]) => previous.get(id) === group) ? previous : placed;
}

export type DiscussionTimelineMessage = Pick<
  DiscussionOpenedMessageV1,
  'id' | 'seq'
> & Partial<Pick<DiscussionOpenedMessageV1, 'producerV1' | 'addressingV1' | 'participantDeliveryV1' | 'replyTarget'>>;

export type DiscussionWorkflowRound = Readonly<{
  runId: string;
  index: number;
  messageIds: readonly string[];
  digestMessageId: string | null;
  speakerCount: number;
  sitOut: readonly string[];
  allPassed: boolean;
  finished: boolean;
}>;

function sameStringArray(left: readonly string[], right: readonly string[]): boolean {
  if (left.length !== right.length) return false;
  for (let i = 0; i < left.length; i += 1) {
    if (left[i] !== right[i]) return false;
  }
  return true;
}

function sameDiscussionWorkflowRound(left: DiscussionWorkflowRound, right: DiscussionWorkflowRound): boolean {
  return left.runId === right.runId
    && left.index === right.index
    && left.digestMessageId === right.digestMessageId
    && left.speakerCount === right.speakerCount
    && left.allPassed === right.allPassed
    && left.finished === right.finished
    && sameStringArray(left.messageIds, right.messageIds)
    && sameStringArray(left.sitOut, right.sitOut);
}

/** Round identity and outcomes come from the recorded builtin coordinates, never inferred consensus. */
export function projectDiscussionWorkflowRounds<TMessage extends DiscussionTimelineMessage>(
  params: Readonly<{
    messages: readonly TMessage[];
    run: WorkflowRunSummaryV1;
    invocations: readonly WorkflowInvocationDetailV1[];
  }>,
  previous?: readonly DiscussionWorkflowRound[],
): readonly DiscussionWorkflowRound[] {
  if (params.invocations.length === 0) return [];
  type RoundAccumulator = {
    messageIds: string[];
    digestMessageId: string | null;
    latestContext?: WorkflowInvocationDetailV1;
    latestContextSeq: bigint;
    latestOutcomes?: WorkflowInvocationDetailV1;
    latestOutcomesSeq: bigint;
    latestDefaultDigest?: WorkflowInvocationDetailV1;
    latestDefaultDigestSeq: bigint;
    latestSelectedDigest?: WorkflowInvocationDetailV1;
    latestSelectedDigestSeq: bigint;
    replySlots: Set<string>;
  };
  const rounds = new Map<number, RoundAccumulator>();
  const roundByInvocation = new Map<string, number>();
  const blockIdByInvocation = new Map<string, string>();
  for (const fact of params.invocations) {
    if (fact.index.runId !== params.run.id) continue;
    const scope = fact.progress.invocationPath.scope;
    let coordinateIndex: number | undefined;
    for (let i = 0; i < scope.length; i += 1) {
      const part = scope[i]!;
      if (part.kind === 'iteration' && part.blockId === 'rounds') {
        coordinateIndex = part.index;
        break;
      }
    }
    if (coordinateIndex === undefined) continue;
    let round = rounds.get(coordinateIndex);
    if (!round) {
      round = {
        messageIds: [],
        digestMessageId: null,
        latestContextSeq: -1n,
        latestOutcomesSeq: -1n,
        latestDefaultDigestSeq: -1n,
        latestSelectedDigestSeq: -1n,
        replySlots: new Set<string>(),
      };
      rounds.set(coordinateIndex, round);
    }
    const blockId = fact.progress.invocationPath.blockId;
    roundByInvocation.set(fact.index.id, coordinateIndex);
    blockIdByInvocation.set(fact.index.id, blockId);
    if (blockId === 'reply') {
      const parentId = fact.index.parentRecordId ?? '';
      const ordinal = fact.index.memberOrdinal;
      round.replySlots.add(`${parentId.length}:${parentId}:${ordinal === undefined ? '' : ordinal}`);
    }
    if (fact.index.lifecycle !== 'superseded') {
      if (blockId === 'context') {
        const seq = BigInt(fact.index.sequence);
        if (!round.latestContext || seq > round.latestContextSeq) {
          round.latestContext = fact;
          round.latestContextSeq = seq;
        }
      } else if (blockId === 'outcomes') {
        const seq = BigInt(fact.index.sequence);
        if (!round.latestOutcomes || seq > round.latestOutcomesSeq) {
          round.latestOutcomes = fact;
          round.latestOutcomesSeq = seq;
        }
      } else if (blockId === 'default-digest') {
        const seq = BigInt(fact.index.sequence);
        if (!round.latestDefaultDigest || seq > round.latestDefaultDigestSeq) {
          round.latestDefaultDigest = fact;
          round.latestDefaultDigestSeq = seq;
        }
      } else if (blockId === 'selected-digest') {
        const seq = BigInt(fact.index.sequence);
        if (!round.latestSelectedDigest || seq > round.latestSelectedDigestSeq) {
          round.latestSelectedDigest = fact;
          round.latestSelectedDigestSeq = seq;
        }
      }
    }
  }
  if (rounds.size === 0) return [];
  for (const message of params.messages) {
    const workflow = resolveDiscussionWorkflowAttribution({ producerV1: message.producerV1 ?? null });
    if (workflow?.runId !== params.run.id) continue;
    const index = roundByInvocation.get(workflow.invocationRecordId);
    if (index === undefined) continue;
    const round = rounds.get(index)!;
    round.messageIds.push(message.id);
    const blockId = blockIdByInvocation.get(workflow.invocationRecordId);
    if (blockId === 'default-digest' || blockId === 'selected-digest') round.digestMessageId = message.id;
  }
  let latest = -1;
  for (const index of rounds.keys()) if (index > latest) latest = index;
  let previousByIndex: Map<number, DiscussionWorkflowRound> | null = null;
  if (previous && previous.length > 0) {
    for (const entry of previous) {
      if (entry.runId !== params.run.id) continue;
      previousByIndex ??= new Map();
      previousByIndex.set(entry.index, entry);
    }
  }
  const sortedRounds = [...rounds].sort(([left], [right]) => left - right);
  const parsedOutcomes = new Map<number, ReturnType<typeof WorkflowDiscussionRoundProjectResultV1Schema.safeParse>>();
  const parseOutcomeForRound = (roundIndex: number) => {
    const cached = parsedOutcomes.get(roundIndex);
    if (cached) return cached;
    const parsed = WorkflowDiscussionRoundProjectResultV1Schema.safeParse(rounds.get(roundIndex)?.latestOutcomes?.progress.result);
    parsedOutcomes.set(roundIndex, parsed);
    return parsed;
  };
  const result: DiscussionWorkflowRound[] = [];
  for (const [index, round] of sortedRounds) {
    if (round.messageIds.length === 0) continue;
    const preparation = WorkflowDiscussionRoundProjectResultV1Schema.safeParse(round.latestContext?.progress.result);
    const outcome = parseOutcomeForRound(index);
    const priorOutcome = rounds.has(index - 1) ? parseOutcomeForRound(index - 1) : null;
    const passed = priorOutcome?.success ? priorOutcome.data.outcomeReferences.filter(ref => ref.kind === 'pass') : [];
    const digest = round.latestDefaultDigest ?? round.latestSelectedDigest;
    const allPassed = outcome.success && outcome.data.allPassed;
    const nextRound: DiscussionWorkflowRound = {
      runId: params.run.id,
      index,
      messageIds: round.messageIds,
      digestMessageId: round.digestMessageId,
      speakerCount: preparation.success ? preparation.data.nextParticipants.length : round.replySlots.size,
      sitOut: passed.flatMap(ref => ref.executionSessionId ? [ref.executionSessionId]
        : ref.participant.kind === 'session' ? [ref.participant.session.sessionId] : []),
      allPassed,
      // A failed or stopped current round keeps its partial replies and recovery visible.
      finished: digest?.index.lifecycle === 'completed' || index < latest || allPassed || params.run.state === 'succeeded',
    };
    const known = previousByIndex?.get(index);
    result.push(known && sameDiscussionWorkflowRound(known, nextRound) ? known : nextRound);
  }
  if (previous && previous.length === result.length && result.every((entry, idx) => entry === previous[idx])) {
    return previous;
  }
  return result;
}

export type DiscussionTimelineMessageRow<TMessage extends DiscussionTimelineMessage = DiscussionOpenedMessageV1> = Readonly<{
      kind: 'human_message';
      message: TMessage;
      labels?: DiscussionMessageLabelProjection;
    }>;

export type DiscussionTimelineItem<
  TMessage extends DiscussionTimelineMessage = DiscussionOpenedMessageV1,
> =
  | DiscussionTimelineMessageRow<TMessage>
  | Readonly<{
      /** The original question's admitted Session, until its stamped return is loaded. */
      kind: 'participant_reply';
      message: TMessage;
      sessionId: string;
      delivery?: NonNullable<DiscussionOpenedMessageV1['participantDeliveryV1']>[number];
    }>
  | Readonly<{
      kind: 'workflow_round';
      round: DiscussionWorkflowRound;
      rows: readonly DiscussionTimelineMessageRow<TMessage>[];
    }>
  | Readonly<{
      kind: 'agent_activity_reference';
      anchorSeq: number;
      entry: AgentActivityEntry;
      subagent: SessionSubagent;
    }>
  | Readonly<{
      /** A managed Pattern run, shown right under the message that started it. */
      kind: 'workflow_run';
      run: WorkflowRunSummaryV1;
      /** A `workflow_run_end` closes it below its last published reply, so its operations live there. */
      endRow?: true;
    }>
  | Readonly<{
      /** The quiet end row after a finished run's last published reply here (lab T4 FD). */
      kind: 'workflow_run_end';
      run: WorkflowRunSummaryV1;
    }>
  | Readonly<{
      /** A Task this viewer made here; nobody else sees the row. */
      kind: 'made_task';
      task: DiscussionMadeTask;
    }>
  | Readonly<{
      /** Somebody invited a Crew's members here; read from who takes part, never a message of its own. */
      kind: 'crew_invitation';
      invitation: DiscussionCrewInvitation;
    }>;

export type DiscussionMadeTask = Readonly<{ entry: TriageEntryRefV1; title: string; createdAt: number; state?: TodoStateV1; fromMessages?: number; resultKept?: boolean }>;

type AgentActivityReference = Extract<
  DiscussionTimelineItem,
  { kind: 'agent_activity_reference' }
>;

function compareReferences(
  left: AgentActivityReference,
  right: AgentActivityReference,
): number {
  const leftStartedAt = left.entry.startedAtMs;
  const rightStartedAt = right.entry.startedAtMs;
  if (leftStartedAt !== rightStartedAt) {
    if (leftStartedAt === null) return 1;
    if (rightStartedAt === null) return -1;
    return leftStartedAt - rightStartedAt;
  }
  return (left.entry.runId ?? '').localeCompare(right.entry.runId ?? '');
}

/**
 * Joins already loaded Discussion rows to the canonical Session Agent roster.
 *
 * Launch provenance is display-only: every referenced message must already be present in this
 * exact Discussion page, and the exact Run must resolve through the canonical activity owner.
 * Missing data omits the card; this function never fetches or authorizes anything.
 */
export function buildDiscussionTimelineItems<
  TMessage extends DiscussionTimelineMessage,
>(
  params: Readonly<{
    serverId: string;
    discussionId: string;
    messages: readonly TMessage[];
    subagents: readonly SessionSubagent[];
    readExecutionRunEntry: (runId: string) => AgentActivityEntry | null;
    /** The authorized managed Run list for this Discussion; a Run whose starting message isn't loaded waits for it. */
    workflowRuns?: readonly WorkflowRunSummaryV1[];
    /** Each Run's committed replies published here (`projectWorkflowRunPublishedAnswerIds`); a finished Run ends after its last. */
    workflowRunAnswerIds?: ReadonlyMap<string, readonly string[]>;
    workflowRounds?: readonly DiscussionWorkflowRound[];
    messageLabels?: ReadonlyMap<string, DiscussionMessageLabelProjection>;
  }>,
  previous: readonly DiscussionTimelineItem<TMessage>[] = [],
): readonly DiscussionTimelineItem<TMessage>[] {
  const previousMessages = new Map<string, Extract<DiscussionTimelineItem<TMessage>, { kind: 'human_message' }>>();
  const previousRuns = new Map<string, Extract<DiscussionTimelineItem<TMessage>, { kind: 'workflow_run' }>>();
  const previousRunEnds = new Map<string, Extract<DiscussionTimelineItem<TMessage>, { kind: 'workflow_run_end' }>>();
  const previousRounds = new Map<string, Extract<DiscussionTimelineItem<TMessage>, { kind: 'workflow_round' }>>();
  const roundKey = (runId: string, index: number, messageId: string) => `${runId.length}:${runId}:${index}:${messageId}`;
  const previousReferences = new Map<string, AgentActivityReference>();
  const previousParticipants = new Map<string, Extract<DiscussionTimelineItem<TMessage>, { kind: 'participant_reply' }>>();
  const participantKey = (messageId: string, sessionId: string) => `${messageId.length}:${messageId}:${sessionId}`;
  for (const item of previous) {
    if (item.kind === 'agent_activity_reference') previousReferences.set(item.entry.runId ?? item.subagent.id, item);
    else if (item.kind === 'human_message') previousMessages.set(item.message.id, item);
    else if (item.kind === 'workflow_run') previousRuns.set(item.run.id, item);
    else if (item.kind === 'workflow_run_end') previousRunEnds.set(item.run.id, item);
    else if (item.kind === 'participant_reply') previousParticipants.set(participantKey(item.message.id, item.sessionId), item);
    else if (item.kind === 'workflow_round') {
      for (const row of item.rows) previousMessages.set(row.message.id, row);
      previousRounds.set(roundKey(item.round.runId, item.round.index, item.rows[0]!.message.id), item);
    }
  }
  const messageById = new Map(
    params.messages.map((message) => [message.id, message]),
  );
  const returnedParticipants = new Set<string>();
  for (const message of params.messages) {
    const producer = message.producerV1;
    if (producer?.kind === 'agent' && producer.replyReturn && message.replyTarget?.kind === 'message'
      && areServerProfileIdentifiersEquivalent(producer.replyReturn.serverId, params.serverId)) {
      returnedParticipants.add(participantKey(message.replyTarget.messageId, producer.sessionId));
    }
  }
  const referencesByAnchorSeq = new Map<number, AgentActivityReference[]>();

  for (const subagent of params.subagents) {
    if (subagent.kind !== 'execution_run') continue;
    const runId = subagent.runRef?.runId;
    if (!runId) continue;

    const launchOrigin = subagent.runRef?.launchOrigin;
    if (
      !launchOrigin
      || typeof launchOrigin !== 'object'
      || (launchOrigin as { discussionId?: unknown }).discussionId !== params.discussionId
    )
      continue;
    const sourceResult = DiscussionSelectionSourceV1Schema.safeParse(
      launchOrigin,
    );
    if (!sourceResult.success) continue;
    const source = sourceResult.data;
    if (
      !areServerProfileIdentifiersEquivalent(
        source.serverId,
        params.serverId,
      ) ||
      source.discussionId !== params.discussionId
    )
      continue;

    let anchorSeq = -1;
    let sourceResolved = true;
    for (const messageId of source.messageIds) {
      const message = messageById.get(messageId);
      if (!message) {
        sourceResolved = false;
        break;
      }
      anchorSeq = Math.max(anchorSeq, message.seq);
    }
    if (!sourceResolved || anchorSeq < 0) continue;

    const entry = params.readExecutionRunEntry(runId);
    if (!entry || entry.kind !== 'execution_run' || entry.runId !== runId)
      continue;
    const known = previousReferences.get(runId);
    const reference: AgentActivityReference = known && known.anchorSeq === anchorSeq
      && known.entry === entry && known.subagent === subagent ? known : {
      kind: 'agent_activity_reference',
      anchorSeq,
      entry,
      subagent,
    };
    const atAnchor = referencesByAnchorSeq.get(anchorSeq);
    if (atAnchor) atAnchor.push(reference);
    else referencesByAnchorSeq.set(anchorSeq, [reference]);
  }

  for (const references of referencesByAnchorSeq.values())
    references.sort(compareReferences);

  const workflowRunsByMessageId = new Map<string, WorkflowRunSummaryV1[]>();
  for (const run of params.workflowRuns ?? []) {
    const origin =
      run.origin.kind === 'direct' ? run.origin.discussion : undefined;
    if (
      !origin ||
      origin.discussion.discussionId !== params.discussionId ||
      !areServerProfileIdentifiersEquivalent(
        origin.discussion.serverId,
        params.serverId,
      )
    )
      continue;
    const atMessage = workflowRunsByMessageId.get(origin.messageId);
    if (atMessage) atMessage.push(run);
    else workflowRunsByMessageId.set(origin.messageId, [run]);
  }
  // The thread reads downward in time: Run again starts a newer Run under the same message, below the earlier one.
  for (const runs of workflowRunsByMessageId.values())
    runs.sort((left, right) => left.createdAt.localeCompare(right.createdAt) || left.id.localeCompare(right.id));

  // A finished Run with replies here ends after the last of them that is loaded, in thread order.
  const runEndsAfterMessageId = new Map<string, WorkflowRunSummaryV1[]>();
  const endingRunIds = new Set<string>();
  const threadIndexById = params.workflowRunAnswerIds && params.workflowRunAnswerIds.size > 0
    ? new Map(params.messages.map((message, index) => [message.id, index])) : null;
  for (const runs of threadIndexById ? workflowRunsByMessageId.values() : []) {
    for (const run of runs) {
      if (!isTerminalWorkflowRunState(run.state)) continue;
      let lastIndex = -1;
      for (const answerId of params.workflowRunAnswerIds?.get(run.id) ?? []) {
        lastIndex = Math.max(lastIndex, threadIndexById?.get(answerId) ?? -1);
      }
      const last = params.messages[lastIndex];
      if (last === undefined) continue;
      endingRunIds.add(run.id);
      const atMessage = runEndsAfterMessageId.get(last.id);
      if (atMessage) atMessage.push(run);
      else runEndsAfterMessageId.set(last.id, [run]);
    }
  }

  const items: DiscussionTimelineItem<TMessage>[] = [];
  const startedRunIds = new Set<string>();
  for (const message of params.messages) {
    const labels = params.messageLabels?.get(message.id);
    const known = previousMessages.get(message.id);
    items.push(known?.message === message && known.labels === labels
      ? known : { kind: 'human_message', message, ...(labels ? { labels } : {}) });
    const participantSessionIds = message.addressingV1?.participantSessionIds;
    if (participantSessionIds && participantSessionIds.length > 0) {
      const watcherIds = message.addressingV1?.watcherSessionIds;
      const watchers = watcherIds && watcherIds.length > 0 ? new Set(watcherIds) : null;
      const deliveries = message.participantDeliveryV1;
      let deliveryBySessionId: Map<string, NonNullable<DiscussionOpenedMessageV1['participantDeliveryV1']>[number]> | null = null;
      if (deliveries && deliveries.length > 1) {
        deliveryBySessionId = new Map();
        for (let i = 0; i < deliveries.length; i += 1) {
          const item = deliveries[i]!;
          const sid = item.participantSessionId;
          if (!deliveryBySessionId.has(sid)) deliveryBySessionId.set(sid, item);
        }
      }
      for (const sessionId of participantSessionIds) {
        const key = participantKey(message.id, sessionId);
        if (watchers?.has(sessionId) || returnedParticipants.has(key)) continue;
        const delivery = deliveryBySessionId
          ? deliveryBySessionId.get(sessionId)
          : deliveries && deliveries.length === 1 && deliveries[0]!.participantSessionId === sessionId
            ? deliveries[0]
            : undefined;
        const previousParticipant = previousParticipants.get(key);
        items.push(previousParticipant?.message === message && previousParticipant.delivery === delivery ? previousParticipant
          : { kind: 'participant_reply', message, sessionId, ...(delivery ? { delivery } : {}) });
      }
    }
    // The end row closes an earlier Run before any Run this message starts.
    for (const run of runEndsAfterMessageId.get(message.id) ?? []) {
      if (!startedRunIds.has(run.id)) continue;
      const knownEnd = previousRunEnds.get(run.id);
      items.push(knownEnd?.run === run ? knownEnd : { kind: 'workflow_run_end', run });
    }
    for (const run of workflowRunsByMessageId.get(message.id) ?? []) {
      startedRunIds.add(run.id);
      const endRow = endingRunIds.has(run.id);
      const knownRun = previousRuns.get(run.id);
      items.push(knownRun?.run === run && (knownRun.endRow === true) === endRow ? knownRun
        : { kind: 'workflow_run', run, ...(endRow ? { endRow: true as const } : {}) });
    }
    items.push(...(referencesByAnchorSeq.get(message.seq) ?? []));
  }
  const roundByMessageId = new Map<string, DiscussionWorkflowRound>();
  for (const round of params.workflowRounds ?? []) {
    if (!startedRunIds.has(round.runId)) continue;
    for (const id of round.messageIds) roundByMessageId.set(id, round);
  }
  const grouped: DiscussionTimelineItem<TMessage>[] = [];
  for (let index = 0; index < items.length; index += 1) {
    const item = items[index]!;
    const round = item.kind === 'human_message' ? roundByMessageId.get(item.message.id) : undefined;
    if (item.kind !== 'human_message' || !round) { grouped.push(item); continue; }
    const rows = [item];
    // Preserve human interruptions and other run/activity rows in their original chronology.
    while (index + 1 < items.length) {
      const next = items[index + 1]!;
      if (next.kind !== 'human_message' || roundByMessageId.get(next.message.id) !== round) break;
      rows.push(next);
      index += 1;
    }
    const known = previousRounds.get(roundKey(round.runId, round.index, item.message.id));
    grouped.push(known?.round === round && known.rows.length === rows.length && rows.every((row, index) => row === known.rows[index])
      ? known : { kind: 'workflow_round', round, rows });
  }
  return grouped.length === previous.length && grouped.every((item, index) => item === previous[index]) ? previous : grouped;
}

export type DiscussionTimelineWithItemActivity<TMessage extends DiscussionTimelineMessage, TActivity> =
  DiscussionTimelineItem<TMessage> | Readonly<{ kind: 'item_activity'; activity: TActivity }>;

/** Interleave the item facts while preserving the thread's message sequence and attached rows. */
export function placeItemDiscussionActivity<
  TMessage extends DiscussionTimelineMessage & Pick<DiscussionOpenedMessageV1, 'createdAt'>,
  TActivity extends Readonly<{ at: number }>,
>(
  items: readonly DiscussionTimelineItem<TMessage>[],
  orderedRows: readonly TActivity[] | undefined,
): readonly DiscussionTimelineWithItemActivity<TMessage, TActivity>[] {
  if (!orderedRows?.length) return items;
  const merged: DiscussionTimelineWithItemActivity<TMessage, TActivity>[] = [];
  let index = 0;
  for (const item of items) {
    const message = item.kind === 'human_message' ? item.message
      : item.kind === 'workflow_round' ? item.rows[0]?.message : undefined;
    if (message !== undefined) {
      // An optimistic message has no committed time and follows committed activity.
      const before = message.createdAt || Infinity;
      while (index < orderedRows.length && orderedRows[index]!.at < before) {
        merged.push({ kind: 'item_activity', activity: orderedRows[index++]! });
      }
    }
    merged.push(item);
  }
  for (; index < orderedRows.length; index += 1) {
    merged.push({ kind: 'item_activity', activity: orderedRows[index]! });
  }
  return merged;
}

/** Each Task stands under the last message that was there when it was made. One older than the loaded messages waits for them. */
export function placeDiscussionMadeTasks<TMessage extends DiscussionTimelineMessage & Pick<DiscussionOpenedMessageV1, 'createdAt'>>(
  items: readonly DiscussionTimelineItem<TMessage>[],
  tasks: readonly DiscussionMadeTask[],
): readonly DiscussionTimelineItem<TMessage>[] {
  if (tasks.length === 0) return items;
  const after = new Map<number, DiscussionMadeTask[]>();
  for (const task of [...tasks].sort((left, right) => left.createdAt - right.createdAt)) {
    let index = items.length - 1;
    for (; index >= 0; index -= 1) {
      const item = items[index]!;
      const message = item.kind === 'human_message' ? item.message : item.kind === 'workflow_round' ? item.rows[item.rows.length - 1]?.message : undefined;
      if (message !== undefined && message.createdAt > 0 && message.createdAt <= task.createdAt) break;
    }
    if (index >= 0) after.set(index, [...after.get(index) ?? [], task]);
  }
  if (after.size === 0) return items;
  return items.flatMap((item, index) => [item, ...(after.get(index) ?? []).map(task => ({ kind: 'made_task' as const, task }))]);
}

/** Each joint invitation stands under the last message that was there before it; one before every message leads the thread. */
export function placeDiscussionCrewInvitations<TMessage extends DiscussionTimelineMessage>(
  items: readonly DiscussionTimelineItem<TMessage>[],
  invitations: readonly DiscussionCrewInvitation[],
): readonly DiscussionTimelineItem<TMessage>[] {
  if (invitations.length === 0) return items;
  const after = new Map<number, DiscussionCrewInvitation[]>();
  for (const invitation of invitations) {
    const seq = invitation.afterMessageSeq;
    let index = -1;
    if (seq !== null) items.forEach((item, at) => {
      if (item.kind === 'human_message' ? item.message.seq === seq : item.kind === 'workflow_round' && item.rows.some(row => row.message.seq === seq)) index = at;
    });
    after.set(index, [...after.get(index) ?? [], invitation]);
  }
  const rows = (index: number) => (after.get(index) ?? []).map(invitation => ({ kind: 'crew_invitation' as const, invitation }));
  return [...rows(-1), ...items.flatMap((item, index) => [item, ...rows(index)])];
}

/**
 * The canonical rows a reader has actually been shown as readable content.
 *
 * A visible row whose content the Discussion cipher could not open is an
 * unavailable placeholder, not something read. The private cursor is one
 * monotone sequence, so a later readable row must not carry it past an earlier
 * unread unreadable one: only rows before the first retained unreadable row
 * above the confirmed cursor qualify. An unreadable row the cursor already
 * covers was read before and blocks nothing. Optimistic or unknown rows are
 * never in `messages` and never qualify.
 */
export function resolveReadableVisibleDiscussionSeqs(
  input: Readonly<{
    messages: readonly Pick<
      DiscussionOpenedMessageV1,
      'id' | 'seq' | 'content'
    >[];
    visibleMessageIds: ReadonlySet<string>;
    /** The confirmed private read cursor, or null when this viewer has none. */
    lastReadSeq: number | null;
  }>,
): readonly number[] {
  const seqs: number[] = [];
  for (const message of input.messages) {
    if (message.content === null) {
      if (input.lastReadSeq !== null && message.seq <= input.lastReadSeq)
        continue;
      break;
    }
    if (input.visibleMessageIds.has(message.id)) seqs.push(message.seq);
  }
  return seqs;
}
