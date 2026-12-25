import {
    readSessionInputAuthority,
    readSessionMessageProvenance,
} from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';
import { readActionRequestIdFromPendingLocalId } from '@happier-dev/protocol/sessions/pending/pendingLocalId';
import type { SessionFollowInputV1 } from '@happier-dev/protocol/sessions/follow/sessionFollowInputV1';
import type { DiscussionAddressingV1 } from '@happier-dev/protocol/discussions/references';
import type { SentFrom } from '@happier-dev/protocol/sentFrom';
import type { PendingMessage } from '@/sync/domains/state/storageTypes';
import { readReturnedAnswerInputMeta } from './returnedAnswer';

function readHostInputAuthority(meta: unknown) {
    if (readSessionMessageProvenance(meta, 'stored')?.kind !== 'host') return null;
    const authority = readSessionInputAuthority(meta, 'stored');
    return authority?.v === 1 && authority.caller?.kind === 'host' ? authority : null;
}

/**
 * A Discussion message the host relayed into this Session: the words are the Discussion author's (its
 * `displayText`), so it is drawn as a message from that Discussion, never as host prose.
 */
export function readHostDiscussionInputMeta(meta: unknown): DiscussionAddressingV1 | null {
    const authority = readHostInputAuthority(meta);
    return authority && !authority.followDeliveryV1 ? authority.discussionAddressing ?? null : null;
}

/** The Discussion a delivered input came from, and the Session that delivered it (null when the viewer did). */
export type DiscussionInputOrigin = Readonly<{ discussionId: string; senderSessionId: string | null }>;

/**
 * Every Discussion-delivered input names its Discussion. A host relay is the viewer's own delivery; a
 * Session-sent one (causal Session provenance plus the admitted Discussion addressing) also carries the sender.
 */
export function readDiscussionInputOrigin(meta: unknown): DiscussionInputOrigin | null {
    const hostDiscussion = readHostDiscussionInputMeta(meta);
    if (hostDiscussion) return { discussionId: hostDiscussion.discussionId, senderSessionId: null };
    const provenance = readSessionMessageProvenance(meta, 'stored');
    if (provenance?.kind !== 'happierSession') return null;
    const authority = readSessionInputAuthority(meta, 'stored');
    return authority?.v === 1 && authority.discussionAddressing && !authority.followDeliveryV1
        ? { discussionId: authority.discussionAddressing.discussionId, senderSessionId: provenance.sourceSessionId }
        : null;
}

/**
 * A new Bot's first-run seed (`buildSessionHostOnboardingInputV1`): a host kickoff the Bot answers, never the
 * person's words. Committed and pending rows both read it here. A pending seed has no Home authority yet, so its
 * row keeps the server-attested author byline: only the Session owner can admit one through the onboarding route.
 */
export function isHostOnboardingInputMeta(meta: unknown): boolean {
    const provenance = readSessionMessageProvenance(meta, 'stored');
    return provenance?.kind === 'host' && provenance.producer === 'hostOnboarding';
}

const APP_SENT_FROM: ReadonlySet<unknown> = new Set<SentFrom>(['web', 'ios', 'android', 'mac']);

/**
 * A message written in the App that a computer passed on as an Action, as for an Embed's visitor whose Session had
 * stopped. The Action keeps where it was written; the host's own lines never name the App, and an Agent can't.
 */
function isWrittenInApp(meta: unknown): boolean {
    const provenance = readSessionMessageProvenance(meta, 'stored');
    return provenance?.kind === 'host' && provenance.producer === 'sessionAction' && readHostFollowInputMeta(meta) === null
        && APP_SENT_FROM.has((meta as { sentFrom?: unknown }).sentFrom);
}

/** Pending identity comes only from Home's separate admission projection, never authored metadata. */
export function isHostAuthoredInputMeta(meta: unknown, admittedPendingFollowInput?: SessionFollowInputV1 | null): boolean {
    return admittedPendingFollowInput != null
        || (readHostInputAuthority(meta) !== null && readHostDiscussionInputMeta(meta) === null && !isWrittenInApp(meta));
}

/**
 * A message an Agent sent through the Session send Action without its own Session as the source (a colleague's
 * Session can't name it): somebody's words, so it reads as a message from that Account's Agent. The host's own
 * lines (a wake, a continuation, a decided approval) carry their own input ids and stay host prose.
 */
export function isAgentSentInput(message: Readonly<{ localId?: string | null; meta?: unknown }>): boolean {
    if (!message.localId || readActionRequestIdFromPendingLocalId(message.localId) === undefined) return false;
    const provenance = readSessionMessageProvenance(message.meta, 'stored');
    return provenance?.kind === 'host' && (provenance.producer === 'sessionAction' || provenance.producer === 'happierMcp')
        && readHostFollowInputMeta(message.meta) === null && readHostDiscussionInputMeta(message.meta) === null;
}

/** The existing admitted Follow facts distinguish a model prompt from a person's text. */
export function readHostFollowInputMeta(meta: unknown, admittedPendingFollowInput?: SessionFollowInputV1 | null): SessionFollowInputV1 | null {
    return admittedPendingFollowInput ?? readHostInputAuthority(meta)?.followDeliveryV1 ?? null;
}

/** An admitted Follow that asks the person for something: a session request, or a run/workflow needs-you event. */
export function followInputNeedsYou(input: SessionFollowInputV1): boolean {
    return 'requestEvents' in input || input.event.kind === 'needs_you';
}

/** An answer that goes along with the next turn and starts none itself. */
export function isNextTurnReturnedAnswer(message: PendingMessage): boolean {
    return readReturnedAnswerInputMeta(message.rawRecord?.meta)?.delivery === 'next_turn';
}

/**
 * A Follow update the host queued for this Session is retained until its next turn (a worker's finish
 * is told quietly, never by waking the lead), and so is an answer returned as information: it is waiting,
 * not on its way. A blocked or failed row says its own problem instead.
 */
export function isNextTurnHostInput(message: PendingMessage): boolean {
    return message.pendingDecryption?.kind !== 'loading' && message.pendingDecryptFailure?.kind !== 'decrypt_failed'
        && message.pendingDeliveryStatus !== 'blocked' && message.sendState !== 'failed'
        && (isNextTurnReturnedAnswer(message) || isHostAuthoredInputMeta(message.rawRecord?.meta, message.pendingHostFollowInput));
}

/** How many inputs in this queue only go along with the next turn: nobody's message is waiting for the Agent in them. */
export function countNextTurnHostInputs(messages: readonly PendingMessage[]): number {
    return messages.reduce((count, message) => isNextTurnHostInput(message) ? count + 1 : count, 0);
}
