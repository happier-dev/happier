import {
    readSessionInputAuthority,
    readSessionInputRequest,
    readSessionMessageProvenance,
} from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';
import type { SessionInputReturnedAnswerV1 } from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';
import { isContinuationLocalId, readActionRequestIdFromPendingLocalId, readManagerNoticeLocalId } from '@happier-dev/protocol/sessions/pending/pendingLocalId';
import type { SessionFollowInputV1 } from '@happier-dev/protocol/sessions/follow/sessionFollowInputV1';
import type { DiscussionAddressingV1 } from '@happier-dev/protocol/discussions/references';
import type { SentFrom } from '@happier-dev/protocol/sentFrom';
import { APPROVAL_RESULT_LOCAL_ID_PREFIX, isApprovalResultLocalIdV1 } from '@happier-dev/protocol/approvals/approvalRequestV1';
import type { Message } from './messageTypes.js';
import type { TranscriptAccountActor } from './transcriptAccountActor.js';

type HostInputMessage = Readonly<{
    localId?: string | null;
    meta?: unknown;
    accountActor?: Pick<TranscriptAccountActor, 'accountId' | 'sentWithLimitedAccess'> | null;
    pendingSentWithLimitedAccess?: true;
}>;

function isSentWithLimitedAccess(message: HostInputMessage): true | undefined {
    return message.pendingSentWithLimitedAccess ?? message.accountActor?.sentWithLimitedAccess;
}

function hasHostWriter(message: HostInputMessage, ownerAccountId: string | undefined): boolean {
    return !isSentWithLimitedAccess(message)
        && (message.accountActor == null || message.accountActor.accountId === ownerAccountId);
}

function readHostInputAuthority(meta: unknown) {
    if (readSessionMessageProvenance(meta, 'stored')?.kind !== 'host') return null;
    const authority = readSessionInputAuthority(meta, 'stored');
    return authority?.v === 1 && authority.caller?.kind === 'host' ? authority : null;
}

/**
 * A Discussion message the host relayed into this Session: the words are the Discussion author's (its
 * `displayText`), so it is drawn as a message from that Discussion, never as host prose.
 */
function readHostDiscussionInputMeta(meta: unknown): DiscussionAddressingV1 | null {
    const authority = readHostInputAuthority(meta);
    return authority && !authority.followDeliveryV1 ? authority.discussionAddressing ?? null : null;
}

/** The Discussion a delivered input came from, and the Session that delivered it (null when the viewer did). */
export type DiscussionInputOrigin = Readonly<{ discussionId: string; senderSessionId: string | null }>;

/**
 * Every Discussion-delivered input names its Discussion. A host relay is the viewer's own delivery; a
 * Session-sent one (causal Session provenance plus the admitted Discussion addressing) also carries the sender.
 */
export function readDiscussionInputOrigin(message: HostInputMessage, ownerAccountId: string | undefined): DiscussionInputOrigin | null {
    const { meta } = message;
    const hostDiscussion = hasHostWriter(message, ownerAccountId) ? readHostDiscussionInputMeta(meta) : null;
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
function isOnboarding(meta: unknown): boolean {
    const provenance = readSessionMessageProvenance(meta, 'stored');
    return provenance?.kind === 'host' && provenance.producer === 'hostOnboarding';
}

export function isHostOnboardingInput(message: HostInputMessage, ownerAccountId: string | undefined): boolean {
    return isOnboarding(message.meta) && hasHostWriter(message, ownerAccountId);
}

function isApprovalResult(message: HostInputMessage): boolean {
    return isApprovalResultLocalIdV1(message.localId)
        && readSessionMessageProvenance(message.meta, 'stored')?.kind === 'host';
}

export function readHostApprovalResultArtifactId(message: HostInputMessage, ownerAccountId: string | undefined): string | null {
    return message.localId && isApprovalResult(message) && hasHostWriter(message, ownerAccountId)
        ? message.localId.slice(APPROVAL_RESULT_LOCAL_ID_PREFIX.length) : null;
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
function isHostAuthoredInputMeta(meta: unknown, admittedPendingFollowInput?: SessionFollowInputV1 | null): boolean {
    return admittedPendingFollowInput != null
        || (readHostInputAuthority(meta) !== null && readHostDiscussionInputMeta(meta) === null && !isWrittenInApp(meta));
}

export function isHostAuthoredInput(message: HostInputMessage, admittedPendingFollowInput: SessionFollowInputV1 | null | undefined, ownerAccountId: string | undefined): boolean {
    return hasHostWriter(message, ownerAccountId) && isHostAuthoredInputMeta(message.meta, admittedPendingFollowInput);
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

/**
 * An input a computer itself sent, waiting or delivered. While it waits it carries the host's request, once delivered
 * its authority. Every message the App sends waits with a host request too, so its producer tells the two apart.
 */
export function isHostSentInput(message: HostInputMessage, ownerAccountId: string | undefined): boolean {
    return hasHostWriter(message, ownerAccountId) && isComputerSentInput(message);
}

function isComputerSentInput(message: HostInputMessage): boolean {
    if (isAgentSentInput(message)) return false;
    if (isHostAuthoredInputMeta(message.meta)) return true;
    const provenance = readSessionMessageProvenance(message.meta, 'stored');
    const request = readSessionInputRequest(message.meta, 'stored');
    return provenance?.kind === 'host' && provenance.producer === 'sessionAction'
        && request?.v === 1 && request.producer === 'sessionAction' && request.caller?.kind === 'host'
        && !request.discussionAddressing && !isWrittenInApp(message.meta);
}

/** A continuation id marks the owner's automatic line, including rows from before Home recorded authors. */
export function readHostContinuationInput(message: HostInputMessage, ownerAccountId: string | undefined): boolean | undefined {
    if (!isContinuationLocalId(message.localId)) return undefined;
    return hasHostWriter(message, ownerAccountId);
}

export type HostManagerNotice = NonNullable<ReturnType<typeof readManagerNoticeLocalId>>;

export function readHostManagerNotice(message: HostInputMessage, ownerAccountId: string | undefined): HostManagerNotice | null {
    const notice = readManagerNoticeLocalId(message.localId);
    return notice && isHostSentInput(message, ownerAccountId) ? notice : null;
}

/** An admitted Host Follow projected with its writer rather than just its stored routing facts. */
export function readHostFollowInput(message: HostInputMessage, admittedPendingFollowInput: SessionFollowInputV1 | null | undefined, ownerAccountId: string | undefined): SessionFollowInputV1 | null {
    return hasHostWriter(message, ownerAccountId) ? readHostFollowInputMeta(message.meta, admittedPendingFollowInput) : null;
}

/** The existing admitted Follow facts distinguish a model prompt from a person's text. */
function readHostFollowInputMeta(meta: unknown, admittedPendingFollowInput?: SessionFollowInputV1 | null): SessionFollowInputV1 | null {
    return admittedPendingFollowInput ?? readHostInputAuthority(meta)?.followDeliveryV1 ?? null;
}

/** Protected return facts, shared by the transcript quote and its derived request index. */
export function readReturnedAnswer(message: Message): SessionInputReturnedAnswerV1 | null {
    if (message.kind !== 'user-text') return null;
    const authority = readSessionInputAuthority(message.meta, 'stored');
    return authority?.v === 1 ? (authority.returnedAnswer ?? null) : null;
}

/**
 * A line the host put into the Session for its Agent: a decided approval's result, a Follow update, a manager
 * notice, a continuation or a Bot's first run. Its text is the Agent's input and can hold a payload with ids;
 * a reader gets words made from it, or no row, never the text itself.
 */
export function isHostWrittenInput(
    message: HostInputMessage,
    admittedPendingFollowInput: SessionFollowInputV1 | null | undefined,
    ownerAccountId: string | undefined,
): boolean {
    return hasHostWriter(message, ownerAccountId) && hasHostWrittenInputShape(message, admittedPendingFollowInput);
}

/** An attributed candidate stays hidden until its Session owner is available to identify its writer. */
export function isUnattributedHostInput(
    message: HostInputMessage,
    ownerAccountId: string | undefined,
    admittedPendingFollowInput?: SessionFollowInputV1 | null,
): boolean {
    return ownerAccountId === undefined && message.accountActor != null && !isSentWithLimitedAccess(message)
        && (hasHostWrittenInputShape(message, admittedPendingFollowInput) || isComputerSentInput(message));
}

function hasHostWrittenInputShape(message: HostInputMessage, admittedPendingFollowInput: SessionFollowInputV1 | null | undefined): boolean {
    return isContinuationLocalId(message.localId)
        || isOnboarding(message.meta)
        || isApprovalResult(message)
        || (readManagerNoticeLocalId(message.localId) !== null && isComputerSentInput(message))
        || (!isAgentSentInput(message) && isHostAuthoredInputMeta(message.meta, admittedPendingFollowInput));
}
