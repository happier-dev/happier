import { matchesDiscussionTaskAnchorV1 } from '@happier-dev/protocol/actions/discussionActionFamily';
import type { TriageEntryRefV1 } from '@happier-dev/protocol/tasks/entryRefV1';
import type {
    SessionDraftAddressV2} from '@happier-dev/protocol/drafts/sessionDraftsV2';
import type {
    DiscussionCreateResultV1,
    DiscussionDetailsResultV1,
    DiscussionListInputV1,
    DiscussionListResultV1,
    DiscussionOpenedMessageV1,
    DiscussionOpenedSummaryV1,
    DiscussionPostResultV1,
    DiscussionReadStateResultV1,
} from '@happier-dev/protocol/discussions/actions';
import type {
    DiscussionMessageContentV1} from '@happier-dev/protocol/discussions/content';
import type { DiscussionGuestPassOnSourceV1 } from '@happier-dev/protocol/discussions/equality';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import {
    clearObservedDiscussionDraft, flushSessionDraft, getSessionDraftSnapshot, saveSessionDraftsForSend,
    releaseDiscussionDraftSubmission, setDiscussionDraftReconnect, type SessionDraftCurrentness,
} from '@/sync/ops/sessionDrafts/sessionDraftRepository';
import { readInviterCrewSessionId, type createDiscussionClient, type DiscussionClientFailure, type DiscussionClientOutcome, type DiscussionMutationKeyContext, type DiscussionPostOutcome } from '@/sync/api/discussions/discussionActions';
import { DISCUSSION_HOME_REQUEST_INTERRUPTED } from '@/sync/api/discussions/discussionHttp';
import { projectActionFailureCauseV1, type ActionFailureCauseV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import { watchMountedDiscussions, type DiscussionMessageChanges, type MountedDiscussionChangeWatch } from '@/sync/domains/discussions/discussionChangeWatch';
import type { DiscussionAnchorV1, DiscussionReplyTargetV1 } from '@happier-dev/protocol/discussions/replyTargets';
import type { DiscussionCreateInputV1 } from '@happier-dev/protocol/discussions/actions';
import { DiscussionInitialParticipantsV1Schema, type DiscussionInitialParticipantV1, type DiscussionParticipantsListResponseV1 } from '@happier-dev/protocol/discussions/participants';
import type { DiscussionAttachmentRemovedV1 } from '@happier-dev/protocol/discussions/attachments';
import { DISCUSSION_NOT_TRACKED_CODE_V1 } from '@happier-dev/protocol/discussions/api';
import type { DiscussionMessageRefV1 } from '@happier-dev/protocol/discussions/messageRefs';
import type { DiscussionAttentionResultV1 } from '@happier-dev/protocol/discussions/actions';
import type { DiscussionAttentionQueryV1, DiscussionSessionAnswerV1 } from '@happier-dev/protocol/discussions/api';
import { classifyAccountActorLabelV1 } from '@happier-dev/protocol/account/accountDisplayProfileV1';
import { DISCUSSION_ITEM_COMMENT_ANCHOR_KINDS_V1, matchesDiscussionListAnchorKindV1 } from '@happier-dev/protocol/discussions/listing/discussionListFilterV1';
import type { PreparedAttachmentSource } from '@/sync/domains/attachments/prepareAttachmentPayloads';
import { DISCUSSION_RECENT_AUTHOR_AVATAR_STACK_V1, type DiscussionPublicReviewLinkV1 } from '@happier-dev/protocol/discussions/models';
import { fireAndForget } from '@/utils/system/fireAndForget';
import { isDemoUnavailable } from '@/sync/runtime/demoUnavailable';
import { retainDeep } from '@/sync/domains/state/structuralSharing';
import { discussionAskedReplies, isOwnDiscussionPost, readOpenedAskedRequest } from '@/sync/domains/discussions/discussionAskedRequests';

export type DiscussionGuestPassOnSubmission = Readonly<{
    ok: true;
    serverId: string;
    source: DiscussionGuestPassOnSourceV1;
    request: Readonly<{ discussionId: string; localId: string; reviewedAudience: string;
        content: DiscussionMessageContentV1; attachmentSources?: readonly PreparedAttachmentSource[] }>;
}>;

export type DiscussionRepositoryClient = Readonly<Pick<ReturnType<typeof createDiscussionClient>,
    'participants' | 'setParticipantPolicy' | 'invite' | 'inviteExecutableParticipant' | 'removeParticipant' | 'leave' | 'transferOwner' | 'listGrants' | 'setGrant' | 'removeGrant' | 'getSettings' | 'setSettings' | 'mutateReaction'> & {
    readBatch: ReturnType<typeof createDiscussionClient>['readBatch'];
    exactMessages: ReturnType<typeof createDiscussionClient>['exactMessages'];
    attention(input?: DiscussionAttentionQueryV1, signal?: AbortSignal): Promise<DiscussionClientOutcome<DiscussionAttentionResultV1>>;
    list(input?: DiscussionListInputV1, signal?: AbortSignal): Promise<DiscussionClientOutcome<DiscussionListResultV1>>;
    get(discussionId: string, signal?: AbortSignal): Promise<DiscussionClientOutcome<DiscussionDetailsResultV1>>;
    read: ReturnType<typeof createDiscussionClient>['read'];
    create(input: Readonly<{ creationLocalId: string; messageLocalId: string; title: string; expectedItemEncryptionMode?: DiscussionCreateInputV1['expectedItemEncryptionMode']; content: DiscussionMessageContentV1; mentionedAccountIds?: readonly string[]; mentionedSessionIds?: readonly string[]; anchor?: DiscussionAnchorV1; participants?: readonly NonNullable<DiscussionCreateInputV1['participants']>[number][]; onResolvedParticipants?: (participants: readonly DiscussionInitialParticipantV1[]) => void; replyTarget?: DiscussionReplyTargetV1; attachmentSources?: readonly PreparedAttachmentSource[] }>, signal?: AbortSignal): Promise<DiscussionClientOutcome<DiscussionCreateResultV1>>;
    post(input: Readonly<{ discussionId: string; localId: string; reviewedAudience?: string; guestPassOnSource?: DiscussionGuestPassOnSourceV1; content: DiscussionMessageContentV1; mentionedAccountIds?: readonly string[]; mentionedSessionIds?: readonly string[]; replyTarget?: DiscussionReplyTargetV1; publicReviewLink?: DiscussionPublicReviewLinkV1 | null; sessionAnswer?: Omit<DiscussionSessionAnswerV1, 'serverId'>; attachmentSources?: readonly PreparedAttachmentSource[] }>, signal?: AbortSignal, keyContext?: DiscussionMutationKeyContext, recoverCrew?: 'addressed' | readonly string[]): Promise<DiscussionPostOutcome>;
    rename(discussionId: string, title: string, signal?: AbortSignal, keyContext?: DiscussionMutationKeyContext): Promise<DiscussionClientOutcome<DiscussionDetailsResultV1>>;
    archive(discussionId: string, signal?: AbortSignal): Promise<DiscussionClientOutcome<DiscussionDetailsResultV1>>;
    restore(discussionId: string, signal?: AbortSignal): Promise<DiscussionClientOutcome<DiscussionDetailsResultV1>>;
    readState(discussionId: string, lastReadSeq: number, signal?: AbortSignal): Promise<DiscussionClientOutcome<DiscussionReadStateResultV1>>;
}>;

type DiscussionRepositoryAccessResult<K extends keyof DiscussionRepositoryClient> =
    Promise<Awaited<ReturnType<DiscussionRepositoryClient[K]>> | DiscussionClientFailure>;

export type DiscussionRepositoryStatus = 'idle' | 'loading' | 'ready' | 'offline' | 'locked' | 'error' | 'revoked';
export type DiscussionMutationStatus = 'sending' | 'checking' | 'outcome_unknown' | 'approval_pending' | 'failed' | 'observed_success';
/**
 * How a settled failure can be left behind: a transient failure keeps its
 * identity for an explicit retry, a definitive refusal is dismissed and the
 * retained draft is sent again as a fresh attempt.
 */
export type DiscussionMutationRecovery = 'retry' | 'dismiss';

export type DiscussionDraftSubmission = Readonly<{
    scope: ServerAccountScope;
    address: Extract<SessionDraftAddressV2, { kind: 'discussion' | 'newDiscussion' }>;
    currentness: SessionDraftCurrentness;
    keepComposerOnReconnect?: true;
}>;

type AttachmentIntent = Readonly<{
    /** Sources and tray settlement live with the in-memory attempt, never in the persisted snapshot. */
    attachmentSources?: readonly PreparedAttachmentSource[];
    settleAttachments?: (status: DiscussionMutationStatus, errorCode?: string) => void;
}>;

type CreateIntent = AttachmentIntent & Readonly<{
    kind: 'create';
    creationLocalId: string;
    messageLocalId: string;
    expectedItemEncryptionMode?: DiscussionCreateInputV1['expectedItemEncryptionMode'];
    title: string;
    content: DiscussionMessageContentV1;
    mentionedAccountIds?: readonly string[];
    mentionedSessionIds?: readonly string[];
    anchor?: DiscussionAnchorV1;
    participants?: readonly NonNullable<DiscussionCreateInputV1['participants']>[number][];
    replyTarget?: DiscussionReplyTargetV1;
    draftSubmission: DiscussionDraftSubmission;
}>;

type PostIntent = AttachmentIntent & Readonly<{
    kind: 'post';
    onDefaultResponderUnavailable?(localId: string, waitingSlotId?: string): void;
    discussionId: string;
    localId: string;
    /** Null marks a definite refusal that needs a fresh review. */
    reviewedAudience?: string | null;
    content: DiscussionMessageContentV1;
    mentionedAccountIds?: readonly string[];
    mentionedSessionIds?: readonly string[];
    replyTarget?: DiscussionReplyTargetV1;
    draftSubmission: DiscussionDraftSubmission;
}>;

type MutationIntent = CreateIntent | PostIntent;

function mutationLocalId(intent: MutationIntent): string {
    return intent.kind === 'create' ? intent.creationLocalId : intent.localId;
}

function isInterruptedDiscussionRequest(cause: ActionFailureCauseV1 | undefined): boolean {
    return cause?.phase === DISCUSSION_HOME_REQUEST_INTERRUPTED.phase;
}

function isDiscussionHomeOffline(code: string | undefined): boolean {
    return code === 'endpoint_offline' || code === 'server_unreachable' || code === 'transport_unavailable';
}

function waitsForDiscussionReconnect(mutation: DiscussionRepositoryMutation | undefined): boolean {
    return mutation?.status === 'outcome_unknown'
        && (isDiscussionHomeOffline(mutation.errorCode) || isInterruptedDiscussionRequest(mutation.failureCause));
}

type DiscussionIntentObservation = 'observed' | 'unsettled' | 'unavailable';

export type DiscussionRepositoryMutation = Readonly<{
    kind: MutationIntent['kind'];
    localId: string;
    messageLocalId?: string;
    discussionId?: string;
    expectedItemEncryptionMode?: CreateIntent['expectedItemEncryptionMode'];
    status: DiscussionMutationStatus;
    artifactId?: string;
    errorCode?: string;
    failureCause?: ActionFailureCauseV1;
    recovery?: DiscussionMutationRecovery;
    /** The submitted words are still held beside the editable draft. */
    heldComposer?: true;
    /** The people this refused message names who are not in the Discussion. */
    missingAccountIds?: readonly string[];
    content: DiscussionMessageContentV1;
    mentionedAccountIds?: readonly string[];
    mentionedSessionIds?: readonly string[];
    draftSubmission: DiscussionDraftSubmission;
}>;

/** A dismissable refusal keeps its reason visible but no longer holds the composer. */
export function discussionMutationBlocksComposer(mutation: DiscussionRepositoryMutation | null): boolean {
    return mutation !== null && !(mutation.status === 'failed' && mutation.recovery === 'dismiss' && !mutation.heldComposer);
}

type ListPage = Readonly<{
    requestCursor: string | null;
    hasArchived?: boolean;
    rows: readonly DiscussionOpenedSummaryV1[];
    nextCursor: string | null;
    incomplete: boolean;
}>;

// Session, Doc and item comment lists share retained pages and invalidation.
export const ITEM_COMMENTS_DISCUSSION_LIST_SCOPE = Object.freeze({ commentsOnItems: true } as const);
export const MY_WORK_DISCUSSION_LIST_SCOPE = Object.freeze({ scope: 'myWork' } as const);
type DocListAnchor = Readonly<{ anchorDocArtifactId: string }>;
/** The Discussions that hold what guests wrote through one Artifact's public links; only the links' owner has any. */
type PublicReviewListAnchor = Readonly<{ publicReviewArtifactId: string }>;
type TaskListAnchor = Readonly<{ anchorTask: TriageEntryRefV1 }>;
export type DiscussionListScope = string | TaskListAnchor | DocListAnchor | PublicReviewListAnchor | typeof ITEM_COMMENTS_DISCUSSION_LIST_SCOPE | typeof MY_WORK_DISCUSSION_LIST_SCOPE;
type ListAnchor = DiscussionListScope;
const isTaskListAnchor = (anchor?: ListAnchor): anchor is TaskListAnchor => typeof anchor === 'object' && 'anchorTask' in anchor;
const isDocListAnchor = (anchor?: ListAnchor): anchor is DocListAnchor => typeof anchor === 'object' && 'anchorDocArtifactId' in anchor;
const isPublicReviewListAnchor = (anchor?: ListAnchor): anchor is PublicReviewListAnchor => typeof anchor === 'object' && 'publicReviewArtifactId' in anchor;
const isMyWorkListScope = (anchor?: ListAnchor): anchor is typeof MY_WORK_DISCUSSION_LIST_SCOPE => typeof anchor === 'object' && 'scope' in anchor;
const listAnchorKey = (anchor: ListAnchor) => JSON.stringify(typeof anchor === 'string' ? ['session', anchor]
    : isTaskListAnchor(anchor) ? ['task', anchor.anchorTask.source.pluginId, anchor.anchorTask.source.localId, anchor.anchorTask.kindId, anchor.anchorTask.entryId, anchor.anchorTask.collisionScope ?? null]
    : isDocListAnchor(anchor) ? ['doc', anchor.anchorDocArtifactId]
        : isPublicReviewListAnchor(anchor) ? ['publicReview', anchor.publicReviewArtifactId] : isMyWorkListScope(anchor) ? ['myWork'] : ['itemComments']);
function listAnchorInput(anchor?: ListAnchor): Pick<DiscussionListInputV1, 'anchorTask' | 'anchorSessionId' | 'anchorDocArtifactId' | 'publicReviewArtifactId' | 'anchorKinds' | 'scope'> {
    if (anchor === undefined) return {};
    if (typeof anchor === 'string') return { anchorSessionId: anchor };
    if (isTaskListAnchor(anchor) || isDocListAnchor(anchor) || isPublicReviewListAnchor(anchor) || isMyWorkListScope(anchor)) return anchor;
    return { anchorKinds: [...DISCUSSION_ITEM_COMMENT_ANCHOR_KINDS_V1] };
}
function matchesListAnchor(row: DiscussionOpenedSummaryV1, accountId: string, anchor?: ListAnchor): boolean {
    if (isTaskListAnchor(anchor)) return matchesDiscussionTaskAnchorV1(row.anchor, anchor.anchorTask, accountId);
    if (typeof anchor === 'string') return row.anchor?.kind === 'session' && row.anchor.sessionId === anchor;
    if (isDocListAnchor(anchor)) return row.anchor?.kind === 'doc' && row.anchor.doc.ref.artifactId === anchor.anchorDocArtifactId && row.archivedAt === null;
    if (isPublicReviewListAnchor(anchor)) return row.publicReviewLinkV1?.artifactId === anchor.publicReviewArtifactId;
    return matchesDiscussionListAnchorKindV1(row.anchor?.kind, anchor ? DISCUSSION_ITEM_COMMENT_ANCHOR_KINDS_V1 : undefined);
}

export type DiscussionRepositoryListSnapshot = Readonly<{
    items: readonly DiscussionOpenedSummaryV1[];
    nextCursor: string | null;
    status: DiscussionRepositoryStatus;
    errorCode: string | null;
    incomplete: boolean;
}>;

/** Search only opened display facts. Message bodies, ciphertext and opaque ids are never inputs. */
export function selectDiscussionListSearch(
    list: DiscussionRepositoryListSnapshot,
    query: string,
    sourceLabels: ReadonlyMap<string, readonly string[]>,
    previous?: DiscussionRepositoryListSnapshot,
): DiscussionRepositoryListSnapshot {
    const needle = query.trim().toLocaleLowerCase();
    if (!needle) return list;
    const matches = list.items.filter(row => [row.title,
        ...(row.participantAccounts ?? []).flatMap(actor => {
            const classification = classifyAccountActorLabelV1(actor, false);
            return classification.kind === 'profile' ? [classification.label, actor.profile?.username] : [];
        }),
        ...(sourceLabels.get(row.id) ?? []),
    ].some(label => label?.toLocaleLowerCase().includes(needle)));
    const sameItems = (items: readonly DiscussionOpenedSummaryV1[]) => items.length === matches.length
        && items.every((row, index) => row === matches[index]);
    const items = previous && sameItems(previous.items) ? previous.items : sameItems(list.items) ? list.items : matches;
    const incomplete = list.incomplete || list.nextCursor !== null || list.status !== 'ready';
    if (previous && previous.items === items && previous.incomplete === incomplete && previous.status === list.status
        && previous.nextCursor === list.nextCursor && previous.errorCode === list.errorCode) return previous;
    return items === list.items && incomplete === list.incomplete ? list : { ...list, items, incomplete };
}

type DiscussionLinkedHistory = Readonly<{
    oldestSeq: number;
    newestSeq: number;
    hasMoreOlder: boolean;
}>;

export type DiscussionRepositoryThreadSnapshot = Readonly<{
    summary: DiscussionOpenedSummaryV1 | null;
    /** AccountChange revision admitted by the shared exact-summary reader. */
    changeRevision?: number;
    messages: readonly DiscussionOpenedMessageV1[];
    hasMoreOlder: boolean;
    /** The oldest ordinary history-page row; independently opened rows do not advance paging. */
    oldestHistorySeq?: number;
    newestHistorySeq?: number;
    /** Coverage established by paging from a linked row outside ordinary history. */
    linkedHistory?: Readonly<Record<string, DiscussionLinkedHistory>>;
    messageSeq: number;
    status: DiscussionRepositoryStatus;
    errorCode: string | null;
    /** The Team whose sign-in alone withholds this thread (`team_authentication_required`). */
    signInTeamId?: string;
    /** Set with a refusal: this device had shown the Discussion, so its loss may be named. */
    hadContent?: true;
    incomplete: boolean;
}>;

function findLinkedHistory(thread: DiscussionRepositoryThreadSnapshot, messageId: string | undefined): DiscussionLinkedHistory | undefined {
    if (!messageId || thread.oldestHistorySeq === undefined) return undefined;
    const retained = thread.linkedHistory?.[messageId];
    if (retained) return retained.oldestSeq < thread.oldestHistorySeq ? retained : undefined;
    const linked = thread.messages.find(row => row.id === messageId);
    if (!linked || linked.seq >= thread.oldestHistorySeq) return undefined;
    return { oldestSeq: linked.seq, newestSeq: linked.seq, hasMoreOlder: linked.seq > 1 };
}

const NO_HISTORY_MESSAGES: readonly DiscussionOpenedMessageV1[] = [];

export function selectDiscussionHistory(thread: DiscussionRepositoryThreadSnapshot | null | undefined, messageId: string | undefined) {
    if (!thread) return { messages: NO_HISTORY_MESSAGES, hasMoreOlder: false, hasMoreNewer: false };
    const linked = findLinkedHistory(thread, messageId);
    const hasMoreNewer = linked !== undefined && linked.newestSeq + 1 < thread.oldestHistorySeq!;
    const start = linked?.oldestSeq ?? thread.oldestHistorySeq;
    const end = hasMoreNewer ? linked.newestSeq : undefined;
    const messages = (start === undefined || (thread.messages[0]?.seq ?? start) >= start)
        && (end === undefined || (thread.messages.at(-1)?.seq ?? end) <= end)
        ? thread.messages : thread.messages.filter(row => (start === undefined || row.seq >= start) && (end === undefined || row.seq <= end));
    return { messages, hasMoreOlder: linked?.hasMoreOlder ?? thread.hasMoreOlder, hasMoreNewer };
}

/**
 * Whether a query has any archived Discussion at all. `unknown` is the
 * honest answer before a read settles and after one is refused; a reader must
 * never present it as emptiness.
 */
export type DiscussionArchivedExistence = 'unknown' | 'empty' | 'present';

export type DiscussionRepositoryCollectionSnapshot = Readonly<{
    lists: Readonly<Record<'active' | 'archived', DiscussionRepositoryListSnapshot>>;
    archivedExistence: DiscussionArchivedExistence;
}>;

export type DiscussionRepositorySnapshot = DiscussionRepositoryCollectionSnapshot & Readonly<{
    address: Readonly<{ serverId: string }>;
    anchors: Readonly<Record<string, DiscussionRepositoryCollectionSnapshot>>;
    threads: Readonly<Record<string, DiscussionRepositoryThreadSnapshot>>;
    mutations: Readonly<Record<string, DiscussionRepositoryMutation>>;
    attention: DiscussionRepositoryAttentionSnapshot;
}>;

export type DiscussionRepositoryAttentionSnapshot = Readonly<{
    discussions: readonly DiscussionRepositoryAttentionEntry[];
    nextCursor: string | null;
    status: DiscussionRepositoryStatus;
    errorCode: string | null;
    incomplete: boolean;
}>;

export type DiscussionRepositoryMutationOutcome<T> =
    | Readonly<{ kind: 'succeeded'; value: T }>
    | Readonly<{ kind: 'checking' }>
    | Readonly<{ kind: 'approval_request_created'; artifactId: string }>
    | Readonly<{ kind: 'failed'; errorCode: string }>;

export type DiscussionReadStateWriteOutcome =
    | Readonly<{ kind: 'succeeded'; lastReadSeq: number }>
    | Readonly<{ kind: 'retryable'; errorCode: string }>
    | Readonly<{ kind: 'stopped'; errorCode: string }>;

const EMPTY_LIST: DiscussionRepositoryListSnapshot = Object.freeze({ items: [], nextCursor: null, status: 'idle', errorCode: null, incomplete: false });
const EMPTY_ATTENTION: DiscussionRepositoryAttentionSnapshot = Object.freeze({ discussions: [], nextCursor: null,
    status: 'idle', errorCode: null, incomplete: false });
const EMPTY_COLLECTION: DiscussionRepositoryCollectionSnapshot = Object.freeze({
    lists: Object.freeze({ active: EMPTY_LIST, archived: EMPTY_LIST }), archivedExistence: 'unknown',
});

function emptyThread(): DiscussionRepositoryThreadSnapshot {
    return { summary: null, messages: [], hasMoreOlder: false, messageSeq: 0, status: 'idle', errorCode: null, incomplete: false };
}

function hasSameThreadFacts(
    previous: DiscussionRepositoryThreadSnapshot,
    next: DiscussionRepositoryThreadSnapshot,
): boolean {
    const previousKeys = Object.keys(previous) as (keyof DiscussionRepositoryThreadSnapshot)[];
    const nextKeys = Object.keys(next) as (keyof DiscussionRepositoryThreadSnapshot)[];
    return previousKeys.length === nextKeys.length
        && previousKeys.every(key => Object.hasOwn(next, key) && previous[key] === next[key]);
}

function flattenListPages(pages: readonly ListPage[], previous: readonly DiscussionOpenedSummaryV1[]): readonly DiscussionOpenedSummaryV1[] {
    const seen = new Set<string>();
    const rows: DiscussionOpenedSummaryV1[] = [];
    for (const page of pages) {
        for (const row of page.rows) {
            if (seen.has(row.id)) continue;
            seen.add(row.id);
            rows.push(row);
        }
    }
    return rows.length === previous.length && rows.every((row, index) => row === previous[index]) ? previous : rows;
}

/** Reconcile newly opened boundary facts before publishing them to any consumer. */
function reconcileAttentionFacts<T>(previous: T | undefined, incoming: T): T {
    if (previous === incoming) return incoming;
    if (!previous || !incoming || typeof previous !== 'object' || typeof incoming !== 'object'
        || Array.isArray(previous) !== Array.isArray(incoming)) return incoming;
    const before = previous as Readonly<Record<string, unknown>>;
    const after = incoming as Readonly<Record<string, unknown>>;
    const keys = Object.keys(after);
    let unchanged = keys.length === Object.keys(before).length;
    const values: [string, unknown][] = [];
    for (const key of keys) {
        const value = reconcileAttentionFacts(before[key], after[key]);
        values.push([key, value]);
        if (!Object.hasOwn(before, key) || value !== before[key]) unchanged = false;
    }
    return unchanged ? previous : (Array.isArray(incoming) ? values.map(([, value]) => value) : Object.fromEntries(values)) as T;
}

export type DiscussionRepositoryAttentionEntry = DiscussionAttentionResultV1['discussions'][number] & Readonly<{
    answeredAskedRequestIds?: readonly string[];
}>;
type AttentionEntry = DiscussionRepositoryAttentionEntry;

function reconcileAttentionEntry(previous: AttentionEntry | undefined, incoming: AttentionEntry): AttentionEntry {
    if (!previous || previous === incoming) return incoming;
    const discussion = reconcileAttentionFacts(previous.discussion, incoming.discussion);
    // Occurrences are identified by both role and original message, independent of page/order.
    const byIdentity = new Map(previous.occurrences.map(occurrence => [`${occurrence.type}:${occurrence.message.id}`, occurrence]));
    const reconciled = incoming.occurrences.map(occurrence => {
        const current = byIdentity.get(`${occurrence.type}:${occurrence.message.id}`);
        const message = reconcileAttentionFacts(current?.message, occurrence.message);
        return current && message === current.message ? current : { ...occurrence, message };
    });
    const occurrences = reconciled.length === previous.occurrences.length
        && reconciled.every((occurrence, index) => occurrence === previous.occurrences[index]) ? previous.occurrences : reconciled;
    return discussion === previous.discussion && occurrences === previous.occurrences ? previous : { discussion, occurrences };
}

function hasUnreadableSummaryContent(rows: readonly DiscussionOpenedSummaryV1[]): boolean {
    return rows.some(row => row.title === null || row.latestMessage.content === null);
}

export function mergeDiscussionMessages(
    previous: readonly DiscussionOpenedMessageV1[],
    incoming: readonly DiscussionOpenedMessageV1[],
    reconcileRead?: (current: DiscussionOpenedMessageV1 | undefined, row: DiscussionOpenedMessageV1) => DiscussionOpenedMessageV1,
): readonly DiscussionOpenedMessageV1[] {
    if (incoming.length === 0) return previous;
    const byId = new Map(previous.map((row) => [row.id, row]));
    let changed = false;
    for (const incomingRow of incoming) {
        const current = byId.get(incomingRow.id);
        const row = reconcileRead ? reconcileRead(current, incomingRow) : incomingRow;
        const decision = current?.docEditProposalDispositionV1;
        // Decisions close once. A response captured before that commit cannot
        // reopen the proposal or restore content hidden by the settled projection.
        // Incoming null content still hides; a current terminal read can reopen it.
        let reconciled = decision && decision.state !== 'open' && row.docEditProposalDispositionV1?.state === 'open'
            ? { ...row, content: current?.content === null ? null : row.content, docEditProposalDispositionV1: decision } : row;
        const retainedRemovals = current?.removedAttachments;
        if (retainedRemovals?.length) {
            // A read captured before a removal may arrive after its receipt. Removed bytes cannot be restored.
            const newRemovals = row.removedAttachments?.filter(removal =>
                !retainedRemovals.some(retained => retained.blobId === removal.blobId));
            reconciled = { ...reconciled, removedAttachments: newRemovals?.length ? [...retainedRemovals, ...newRemovals] : retainedRemovals };
        }
        if (current) {
            const reactions = reconciled.content !== null
                ? !reconcileRead && reconciled.reactions === undefined
                    ? current.reactions
                    : retainDeep(current.reactions, reconciled.reactions)
                : reconciled.reactions;
            if (reactions !== reconciled.reactions) reconciled = { ...reconciled, reactions };
        }
        // Overlapping history pages can repeat immutable messages, and their
        // mutable admission/disposition projection can change without a new seq.
        // Use the canonical reference to carry the read order across partial row updates.
        const retained = current
            ? current === reconciled || JSON.stringify(current) === JSON.stringify(reconciled)
                ? current : { ...reconciled, messageRef: current.messageRef }
            : reconciled;
        if (retained !== current) { byId.set(row.id, retained); changed = true; }
    }
    return changed ? [...byId.values()].sort((left, right) => left.seq - right.seq || left.id.localeCompare(right.id)) : previous;
}

function signInTeamOf(outcome: DiscussionClientOutcome<unknown>): Readonly<{ signInTeamId?: string }> {
    return outcome.kind === 'failed' ? { signInTeamId: outcome.signInTeamId } : {};
}

function statusForFailure(errorCode: string): DiscussionRepositoryStatus {
    if (errorCode === 'offline' || errorCode === 'unavailable' || errorCode === 'canceled') return 'offline';
    if (errorCode === 'locked' || errorCode === 'discussion_encryption_mode_mismatch' || errorCode === 'discussion_content_unavailable') return 'locked';
    if (errorCode === 'forbidden' || errorCode === 'discussion_read_denied') return 'revoked';
    return 'error';
}

/** Source refusal hides retained quote material, while a transport outage preserves it. */
export function isDiscussionSourceContentRefusal(errorCode: string | null | undefined): boolean {
    return errorCode === 'discussion_content_unavailable' || errorCode === 'discussion_access_forbidden';
}

/** The detail surface's read-access projection, shared with its draft/presence eligibility. */
export function selectDiscussionThreadAccessState(snapshot: DiscussionRepositorySnapshot, discussionId: string): Readonly<{
    accessRevoked: boolean; sourceRefused: boolean;
}> {
    const thread = snapshot.threads[discussionId];
    // A current resource read can admit this thread without admitting the Home
    // list. Whole-Home access loss clears summaries; only then use its refusal.
    const useCollectionRefusal = thread?.summary == null;
    return {
        accessRevoked: thread?.status === 'revoked' || useCollectionRefusal
            && (snapshot.lists.active.status === 'revoked' || snapshot.lists.archived.status === 'revoked'),
        sourceRefused: isDiscussionSourceContentRefusal(thread?.errorCode)
            || useCollectionRefusal && (isDiscussionSourceContentRefusal(snapshot.lists.active.errorCode)
                || isDiscussionSourceContentRefusal(snapshot.lists.archived.errorCode)),
    };
}

function isExplicitAccessLoss(errorCode: string): boolean {
    return errorCode === 'forbidden'
        || errorCode === 'discussion_read_denied'
        || isDiscussionSourceContentRefusal(errorCode)
        // Protected Discussion reads intentionally collapse a missing resource and
        // lost access into the same nondisclosing result. Once private content was
        // loaded, retaining it is unsafe whichever underlying condition caused it.
        || errorCode === 'discussion_not_found'
        || errorCode === 'team_authentication_required';
}

/** One Team's sign-in withholds that Team's Discussions, never the whole Home's. */
function isHomeAccessLoss(errorCode: string): boolean {
    return isExplicitAccessLoss(errorCode) && errorCode !== 'team_authentication_required';
}

/**
 * A definitive refusal will be earned again by resending the identical intent:
 * the typed domain vocabulary says the request itself, the target, or the
 * viewer's standing was refused. Everything else (offline, transport, a
 * pending E2EE key, an unknown code) keeps the identity for an explicit retry.
 */
function isDefinitiveMutationRefusal(errorCode: string): boolean {
    return errorCode === 'discussion_post_denied'
        || errorCode === 'discussion_access_forbidden'
        || errorCode === 'discussion_manage_denied'
        || errorCode === 'discussion_invalid_content'
        || errorCode === 'discussion_invalid_mention'
        || errorCode === 'discussion_subject_ineligible'
        || errorCode === 'discussion_invalid_reply_target'
        || errorCode === 'doc_passage_mismatch'
        || errorCode === 'discussion_archived'
        || errorCode === 'public_share_unavailable'
        || errorCode === 'discussion_encryption_mode_mismatch'
        || errorCode === 'discussion_idempotency_conflict'
        || errorCode === 'discussions_unavailable';
}

function recoveryForFailure(errorCode: string): DiscussionMutationRecovery {
    return isDefinitiveMutationRefusal(errorCode) ? 'dismiss' : 'retry';
}

function isPermanentReadStateRefusal(errorCode: string): boolean {
    return isDemoUnavailable(errorCode) || isExplicitAccessLoss(errorCode)
        || errorCode === DISCUSSION_NOT_TRACKED_CODE_V1
        || errorCode === 'discussion_read_cursor_invalid'
        || errorCode === 'discussions_unavailable';
}

export function createDiscussionRepository(options: Readonly<{
    scope: ServerAccountScope;
    address: Readonly<{ serverId: string }>;
    client: DiscussionRepositoryClient;
}>) {
    const findOwnMessage = (messages: readonly DiscussionOpenedMessageV1[], localId: string) => messages.find(row =>
        row.localId === localId && row.authorAccountId === options.scope.accountId);
    const canReplayDelivery = (message: DiscussionOpenedMessageV1 | undefined): message is DiscussionOpenedMessageV1
        & Readonly<{ localId: string; content: DiscussionMessageContentV1 }> => Boolean(message?.localId && message.content
            && message.producerV1 === null && message.authorAccountId === options.scope.accountId);
    const listeners = new Set<() => void>();
    let reactionOrder = 0;
    const messageObservations = new WeakMap<DiscussionOpenedMessageV1['messageRef'], { order: number; writeStart?: number }>();
    const captureReactionRead = (discussionId: string, signal?: AbortSignal) => {
        const order = ++reactionOrder;
        const conflicts: DiscussionOpenedMessageV1[] = [];
        return {
            merge: (current: readonly DiscussionOpenedMessageV1[], incoming: readonly DiscussionOpenedMessageV1[]) =>
                mergeDiscussionMessages(current, incoming, (retained, row) => {
                    // An unopened row cannot establish that the reaction set is empty.
                    if (row.content === null) return row;
                    const ref = retained?.messageRef ?? row.messageRef;
                    const observation = messageObservations.get(ref);
                    if (retained && observation && observation.order > order) {
                        if (observation.writeStart === undefined) return retained;
                        if (observation.writeStart < order
                            && retainDeep(retained.reactions, row.reactions) !== retained.reactions) conflicts.push(retained);
                        return { ...row, reactions: retained.reactions };
                    }
                    messageObservations.set(ref, { order });
                    return row;
                }),
            // When the read and a save could have snapshotted in either order,
            // reuse the exact batch to settle the affected rows after both answers.
            reconcile: () => conflicts.length > 0 ? readRetainedMessageBatch(discussionId, conflicts, signal) : undefined,
        };
    };
    const listPages: Record<'active' | 'archived', ListPage[]> = { active: [], archived: [] };
    const anchorPages = new Map<string, { anchor: ListAnchor; pages: Record<'active' | 'archived', ListPage[]> }>();
    const retainedAnchors = () => [...anchorPages.values()].map(entry => entry.anchor);
    const listInFlight = new Map<string, Promise<void>>();
    const summaryInFlight = new Map<string, Promise<boolean>>();
    const mountedAnchors = new Map<string, { anchor: ListAnchor; count: number }>();
    const mountedThreads = new Map<string, number>();
    const mountedSummaries = new Map<string, number>();
    const summaryObservers = new Map<string, Set<(messageSeqs?: readonly number[]) => void>>();
    const settingsObservers = new Map<string, Set<() => void>>();
    const notifySummaryObservers = (discussionId: string, messageSeqs?: readonly number[]) => {
        for (const listener of [...summaryObservers.get(discussionId) ?? []]) listener(messageSeqs);
    };
    const intents = new Map<string, MutationIntent>();
    let client = options.client;
    let mountedWatch: MountedDiscussionChangeWatch | null = null;
    let mountReferences = 0;
    let homeMountReferences = 0;
    let attentionMountReferences = 0;
    let attentionDemand: AbortController | null = null;
    let demandRead: AbortController | null = null;
    // Something changed while the loaded My work list was covered; it is read again when shown.
    let myWorkChangedWhileCovered = false;
    let attentionInFlight: Promise<void> | null = null;
    let attentionFrontierInFlight: Promise<void> | null = null;
    const exactAttentionInFlight = new Map<string, Promise<void>>();
    let attentionPages: DiscussionAttentionResultV1[] = [];
    let accessLossEpoch = 0;
    const resourceEpochs = new Map<string, number>();
    // When sighting stops at a request, a reply can resume the same read without treating its own post as a sighting.
    const visibleReadBeyondAsk = new Map<string, number>();
    const captureOperation = (discussionId?: string) => ({ home: accessLossEpoch, discussionId,
        resource: discussionId === undefined ? 0 : resourceEpochs.get(discussionId) ?? 0 });
    const isCurrentOperation = (operation: ReturnType<typeof captureOperation>) => operation.home === accessLossEpoch
        && (operation.discussionId === undefined || operation.resource === (resourceEpochs.get(operation.discussionId) ?? 0));
    let homeCollection = EMPTY_COLLECTION;
    let snapshot: DiscussionRepositorySnapshot = {
        address: options.address,
        ...homeCollection,
        anchors: {},
        threads: {},
        mutations: {},
        attention: EMPTY_ATTENTION,
    };

    const observedDocs = new Map<string, { members: Set<string>; listeners: Set<() => void> }>();
    const pendingDocNotifications = new Set<() => void>();
    const getDocListSnapshot = (artifactId: string): DiscussionRepositoryListSnapshot => getListSnapshot({ anchorDocArtifactId: artifactId }).lists.active;
    const notifyDocList = (artifactId: string, previous: DiscussionRepositoryListSnapshot) => {
        const observed = observedDocs.get(artifactId);
        if (!observed) return;
        const query = getDocListSnapshot(artifactId);
        if (query === previous) return;
        if (query.items !== previous.items) observed.members = new Set(query.items.map(row => row.id));
        for (const listener of observed.listeners) pendingDocNotifications.add(listener);
    };
    const notifyDocThread = (discussionId: string, previous: DiscussionRepositoryThreadSnapshot | undefined) => {
        const next = snapshot.threads[discussionId];
        if (previous?.summary === next?.summary && previous?.messages === next?.messages
            && (previous?.status === 'revoked') === (next?.status === 'revoked')) return;
        for (const doc of observedDocs.values()) {
            if (doc.members.has(discussionId)) for (const listener of doc.listeners) pendingDocNotifications.add(listener);
        }
    };
    let publicationBatchDepth = 0;
    let hasPendingPublication = false;
    const notifyListeners = () => {
        const docNotifications = pendingDocNotifications.size ? [...pendingDocNotifications] : null;
        if (docNotifications) pendingDocNotifications.clear();
        for (const listener of listeners) listener();
        if (docNotifications) for (const listener of docNotifications) listener();
    };
    const publish = (next: DiscussionRepositorySnapshot, change?:
        { doc: string; before: DiscussionRepositoryListSnapshot } | { thread: string } | { resetDocs: true }) => {
        if (next === snapshot) return;
        const previous = snapshot;
        if (next.lists !== homeCollection.lists || next.archivedExistence !== homeCollection.archivedExistence) {
            homeCollection = { lists: next.lists, archivedExistence: next.archivedExistence };
        }
        snapshot = next;
        if (mountReferences === 0 && previous.mutations !== next.mutations) syncChangeWatch();
        if (previous.lists !== next.lists && !change && observedDocs.size) {
            const fallback = (lists: typeof previous.lists) => lists.active.status === 'revoked' && lists.archived.status === 'revoked'
                ? lists.active : EMPTY_LIST;
            const before = fallback(previous.lists);
            if (before !== fallback(next.lists)) {
                for (const artifactId of observedDocs.keys()) {
                    if (!previous.anchors[listAnchorKey({ anchorDocArtifactId: artifactId })]) notifyDocList(artifactId, before);
                }
            }
        }
        if (change) {
            if ('doc' in change) notifyDocList(change.doc, change.before);
            else if ('thread' in change) notifyDocThread(change.thread, previous.threads[change.thread]);
            else for (const doc of observedDocs.values()) {
                doc.members.clear();
                for (const listener of doc.listeners) pendingDocNotifications.add(listener);
            }
        }
        if (publicationBatchDepth > 0) hasPendingPublication = true;
        else notifyListeners();
    };
    const batchPublications = <T>(operation: () => T): T => {
        publicationBatchDepth += 1;
        try {
            return operation();
        } finally {
            publicationBatchDepth -= 1;
            if (publicationBatchDepth === 0 && hasPendingPublication) {
                hasPendingPublication = false;
                notifyListeners();
            }
        }
    };
    const purgeAccessLost = (errorCode: string) => {
        accessLossEpoch += 1;
        visibleReadBeyondAsk.clear();
        listInFlight.clear();
        summaryInFlight.clear();
        attentionPages = [];
        listPages.active = [];
        listPages.archived = [];
        anchorPages.clear();
        intents.clear();
        const revoked: DiscussionRepositoryListSnapshot = Object.freeze({
            items: [], nextCursor: null, status: 'revoked', errorCode, incomplete: false,
        });
        publish({
            address: options.address,
            lists: { active: revoked, archived: revoked },
            archivedExistence: 'unknown',
            anchors: {},
            threads: {},
            mutations: {},
            attention: { ...EMPTY_ATTENTION, status: 'revoked', errorCode },
        }, { resetDocs: true });
        for (const id of summaryObservers.keys()) notifySummaryObservers(id);
    };
    const getListSnapshot = (anchorSessionId?: ListAnchor): DiscussionRepositoryCollectionSnapshot => anchorSessionId === undefined
        ? homeCollection : snapshot.anchors[listAnchorKey(anchorSessionId)]
            ?? (snapshot.lists.active.status === 'revoked' && snapshot.lists.archived.status === 'revoked' ? homeCollection : EMPTY_COLLECTION);
    const pagesFor = (anchorSessionId?: ListAnchor) => {
        if (anchorSessionId === undefined) return listPages;
        const key = listAnchorKey(anchorSessionId);
        let entry = anchorPages.get(key);
        if (!entry) { entry = { anchor: anchorSessionId, pages: { active: [], archived: [] } }; anchorPages.set(key, entry); }
        return entry.pages;
    };
    const updateCollection = (value: DiscussionRepositoryCollectionSnapshot, anchorSessionId?: ListAnchor) => publish(anchorSessionId === undefined
        ? { ...snapshot, ...value } : { ...snapshot, anchors: { ...snapshot.anchors, [listAnchorKey(anchorSessionId)]: value } },
        isDocListAnchor(anchorSessionId) && observedDocs.has(anchorSessionId.anchorDocArtifactId)
            ? { doc: anchorSessionId.anchorDocArtifactId, before: getListSnapshot(anchorSessionId).lists.active } : undefined);
    const updateList = (state: 'active' | 'archived', value: DiscussionRepositoryListSnapshot, anchorSessionId?: ListAnchor) => {
        const current = getListSnapshot(anchorSessionId);
        const previous = current.lists[state];
        if (previous.items === value.items && previous.nextCursor === value.nextCursor && previous.status === value.status
            && previous.errorCode === value.errorCode && previous.incomplete === value.incomplete) return;
        updateCollection({ ...current, lists: { ...current.lists, [state]: value } }, anchorSessionId);
    };
    const withAnsweredAskedRequests = (entry: AttentionEntry, messages: readonly DiscussionOpenedMessageV1[]): AttentionEntry => {
        if (messages.length === 0 && !entry.answeredAskedRequestIds) return entry;
        const accountId = options.scope.accountId;
        const requests = entry.occurrences.filter(({ message }) =>
            message.seq > (entry.discussion.lastReadSeq ?? 0) && readOpenedAskedRequest(message, accountId));
        const answered = requests.length ? discussionAskedReplies(messages, accountId) : null;
        const ids = answered ? [...new Set(requests.filter(({ message }) => answered(message)).map(({ message }) => message.id))] : [];
        const previous = entry.answeredAskedRequestIds;
        if (ids.length === (previous?.length ?? 0) && ids.every((id, index) => id === previous?.[index])) return entry;
        if (ids.length) return { ...entry, answeredAskedRequestIds: ids };
        return { discussion: entry.discussion, occurrences: entry.occurrences };
    };
    const updateThread = (discussionId: string, value: DiscussionRepositoryThreadSnapshot) => {
        const previous = snapshot.threads[discussionId];
        const firstMessage = value.summary?.firstMessage;
        const canonicalRoot = firstMessage && value.messages.find(row => row.id === firstMessage.id);
        const summary = canonicalRoot && canonicalRoot !== firstMessage ? { ...value.summary!, firstMessage: canonicalRoot } : value.summary;
        const next = summary === value.summary ? value : { ...value, summary };
        if (!previous || !hasSameThreadFacts(previous, next)) {
            let attention = snapshot.attention;
            if (previous?.messages !== next.messages && attention.discussions.length > 0) {
                const index = attention.discussions.findIndex(entry => entry.discussion.id === discussionId);
                if (index >= 0) {
                    const entry = attention.discussions[index]!;
                    const updated = withAnsweredAskedRequests(entry, next.messages);
                    if (updated !== entry) attention = { ...attention, discussions: attention.discussions.map((row, i) => i === index ? updated : row) };
                }
            }
            publish({ ...snapshot, attention, threads: { ...snapshot.threads, [discussionId]: next } }, { thread: discussionId });
        }
        if (summary !== value.summary && canonicalRoot) {
            // Scoped discovery and ordinary lists retain the same summary facts;
            // an updated root must not leave a second readable body/disposition there.
            for (const anchor of [undefined, ...retainedAnchors()]) {
                const pages = pagesFor(anchor);
                for (const state of ['active', 'archived'] as const) {
                    pages[state] = pages[state].map(page => ({ ...page, rows: page.rows.map(row =>
                        row.id === discussionId && row.firstMessage ? { ...row, firstMessage: canonicalRoot } : row) }));
                    const list = getListSnapshot(anchor).lists[state];
                    applyListPages(state, list.status, list.errorCode, anchor);
                }
            }
        }
    };
    const updateMutation = (localId: string, value: DiscussionRepositoryMutation | null) => {
        const previous = snapshot.mutations[localId];
        const settle = intents.get(localId)?.settleAttachments;
        const mutations = { ...snapshot.mutations };
        if (value) mutations[localId] = value;
        else delete mutations[localId];
        publish({ ...snapshot, mutations });
        if (value && (value.status !== previous?.status || value.errorCode !== previous?.errorCode)) {
            settle?.(value.status, value.errorCode);
        }
    };
    const markMutationObservedSuccess = (localId: string) => {
        const current = snapshot.mutations[localId];
        if (!current || current.status === 'observed_success') return;
        const { artifactId: _artifactId, errorCode: _errorCode, failureCause: _failureCause, recovery: _recovery,
            missingAccountIds: _missingAccountIds, heldComposer: _heldComposer, ...retained } = current;
        const submission = current.draftSubmission;
        if (submission) void (async () => {
            if (!clearObservedDiscussionDraft({ ...submission, localId })) return;
            const { scope, address } = submission;
            // Even if the first local write fails, hand the pending clear to the draft outbox.
            await saveSessionDraftsForSend({ scope }).catch(() => undefined);
            await flushSessionDraft({ scope, address });
        })().catch(() => undefined);
        updateMutation(localId, { ...retained, status: 'observed_success' });
    };
    const updateArchivedExistence = (value: DiscussionArchivedExistence, anchorSessionId?: ListAnchor) => {
        const current = getListSnapshot(anchorSessionId);
        if (current.archivedExistence === value) return;
        updateCollection({ ...current, archivedExistence: value }, anchorSessionId);
    };
    const applyListPages = (state: 'active' | 'archived', status: DiscussionRepositoryStatus, errorCode: string | null, anchorSessionId?: ListAnchor) => {
        const pages = pagesFor(anchorSessionId)[state];
        const current = getListSnapshot(anchorSessionId).lists[state];
        const items = flattenListPages(pages, current.items);
        updateList(state, {
            items,
            nextCursor: pages.at(-1)?.nextCursor ?? null,
            status,
            errorCode,
            incomplete: pages.some((page) => page.incomplete),
        }, anchorSessionId);
        // Loaded archived rows are a stronger answer than the bounded probe, so
        // the list settling replaces it. A failed or still-loading read leaves
        // the last proven answer alone rather than inventing emptiness.
        if (state === 'archived' && (items.length > 0 || status === 'ready' || status === 'locked')) {
            updateArchivedExistence(items.length > 0 ? 'present' : pages.at(-1)?.nextCursor ? 'unknown' : 'empty', anchorSessionId);
        }
    };
    const purgeDiscussion = (discussionId: string, errorCode: string, input: Readonly<{ docAdmissionKnown?: boolean; signInTeamId?: string }> = {}) => {
        resourceEpochs.set(discussionId, (resourceEpochs.get(discussionId) ?? 0) + 1);
        visibleReadBeyondAsk.delete(discussionId);
        const retained = snapshot.threads[discussionId];
        // Losing the whole Home already withdrew every row, so what this device held is no longer known.
        let hadContent = Boolean(retained?.hadContent || retained?.summary || retained?.messages.length)
            || snapshot.lists.active.status === 'revoked'
            || snapshot.attention.discussions.some(entry => entry.discussion.id === discussionId);
        for (const anchor of [undefined, ...retainedAnchors()]) {
            const pages = pagesFor(anchor);
            for (const state of ['active', 'archived'] as const) {
                hadContent ||= pages[state].some(page => page.rows.some(row => row.id === discussionId));
                const lostDocAdmission = isDocListAnchor(anchor) && !input.docAdmissionKnown
                    && pages[state].some(page => page.rows.some(row => row.id === discussionId));
                pages[state] = pages[state].map(page => ({ ...page,
                    rows: page.rows.filter(row => row.id !== discussionId),
                    incomplete: page.incomplete || lostDocAdmission,
                }));
                const current = getListSnapshot(anchor).lists[state];
                // An exact refusal withdraws content, but does not prove a new
                // complete Doc count. Only scoped discovery can establish zero.
                applyListPages(state, lostDocAdmission ? 'locked' : current.status,
                    lostDocAdmission ? errorCode : current.errorCode, anchor);
            }
            if (pages.archived.length === 0) updateArchivedExistence('unknown', anchor);
        }
        const mutations = { ...snapshot.mutations };
        for (const [localId, mutation] of Object.entries(mutations)) {
            if (mutation.discussionId !== discussionId) continue;
            delete mutations[localId];
            intents.delete(localId);
        }
        attentionPages = attentionPages.map(page => ({ ...page, discussions: page.discussions.filter(entry => entry.discussion.id !== discussionId) }));
        publish({ ...snapshot, mutations, attention: { ...snapshot.attention,
            discussions: snapshot.attention.discussions.filter(entry => entry.discussion.id !== discussionId) }, threads: { ...snapshot.threads,
            [discussionId]: { ...emptyThread(), status: errorCode === 'discussion_content_unavailable' ? 'locked' : 'revoked', errorCode,
                ...(input.signInTeamId === undefined ? {} : { signInTeamId: input.signInTeamId }),
                ...(hadContent ? { hadContent } : {}) } } },
            { thread: discussionId });
        notifySummaryObservers(discussionId);
    };
    const applySummary = (incoming: DiscussionOpenedSummaryV1, summaryRead?: Readonly<{ changeRevision?: number }>) => batchPublications(() => {
        const current = snapshot.threads[incoming.id];
        const firstMessage = incoming.firstMessage === undefined ? current?.summary?.firstMessage : incoming.firstMessage;
        const loadedLatestMessage = current?.messages.find(message => message.id === incoming.latestMessage.id);
        // A list preview can carry a relationship-only actor change for a
        // message already opened in the thread. Reconcile that projection, but
        // never hydrate an unopened or partial history from summary data.
        const projectedLatestMessage = loadedLatestMessage ? {
            ...loadedLatestMessage,
            accountActor: incoming.latestMessage.accountActor,
            ...(incoming.latestMessage.requesterAccountActor === undefined ? {} : {
                requesterAccountActor: incoming.latestMessage.requesterAccountActor,
            }),
        } : undefined;
        const summaryMessages = [firstMessage, projectedLatestMessage]
            .filter((message): message is DiscussionOpenedMessageV1 => message !== null && message !== undefined);
        const messages = summaryMessages.length > 0
            ? mergeDiscussionMessages(current?.messages ?? [], summaryMessages) : current?.messages;
        const root = firstMessage && messages?.find(message => message.id === firstMessage.id);
        const publicReviewHasGuestReaders = incoming.publicReviewHasGuestReaders ?? current?.summary?.publicReviewHasGuestReaders;
        const withRoot = root && root !== incoming.firstMessage ? { ...incoming, firstMessage: root } : incoming;
        const candidate = publicReviewHasGuestReaders === incoming.publicReviewHasGuestReaders
            ? withRoot : { ...withRoot, publicReviewHasGuestReaders };
        // One admitted summary can itself be unchanged (e.g. a deliberate warm
        // detail refresh). Preserve that fact here, never by comparing a whole
        // inventory again each time a changed row is patched.
        let row = candidate;
        if (current?.summary) {
            // Scoped summaries contain this optional field in schema order;
            // an exact get omits it and the retained root is appended above.
            // Compare the canonical root separately, not its property position.
            const { firstMessage: previousRoot, ...previousFacts } = current.summary;
            const { firstMessage: nextRoot, ...nextFacts } = candidate;
            if (previousRoot === nextRoot && JSON.stringify(previousFacts) === JSON.stringify(nextFacts)) row = current.summary;
        }
        for (const anchorSessionId of [undefined, ...retainedAnchors()]) {
            // Exact summaries report visibility. Only a scoped page establishes My work membership.
            if (isMyWorkListScope(anchorSessionId)) continue;
            const pages = pagesFor(anchorSessionId);
            const docScoped = isDocListAnchor(anchorSessionId);
            const existing = [...pages.active, ...pages.archived].flatMap(page => page.rows).find(item => item.id === row.id);
            // Only scoped discovery can add a Doc root. An exact resource read
            // can update an admitted row, retaining that root until its own read.
            // A closed link no longer names its Artifact; what its guests wrote stays with the Document.
            const admitted = matchesListAnchor(row, options.scope.accountId, anchorSessionId) && (!docScoped || existing !== undefined)
                || isPublicReviewListAnchor(anchorSessionId) && existing !== undefined && row.publicReviewLinkV1 === null;
            if (!admitted && !existing) continue;
            const state = isTaskListAnchor(anchorSessionId) || row.archivedAt === null ? 'active' : 'archived';
            const other = state === 'active' ? 'archived' : 'active';
            pages[other] = pages[other].map(page => {
                if (!page.rows.some(item => item.id === row.id)) return page;
                const rows = page.rows.filter(item => item.id !== row.id);
                return { ...page, rows, incomplete: docScoped ? page.incomplete : hasUnreadableSummaryContent(rows) };
            });
            const target = getListSnapshot(anchorSessionId).lists[state];
            const edge = target.items.at(-1);
            const withinLoadedWindow = !target.nextCursor || !edge
                || row.latestMessage.createdAt > edge.latestMessage.createdAt
                || row.latestMessage.createdAt === edge.latestMessage.createdAt && row.id >= edge.id;
            const items = [...target.items];
            const index = items.findIndex(item => item.id === row.id);
            const previous = index < 0 ? undefined : items[index];
            if (index >= 0) items.splice(index, 1);
            if (admitted && withinLoadedWindow) {
                const withRoot = docScoped && row.firstMessage === undefined && existing?.firstMessage !== undefined
                    ? { ...row, firstMessage: existing.firstMessage } : row;
                // Only the Doc list names its current suggestion; an exact read of the Discussion leaves it as listed.
                const projected = docScoped && row.currentDocProposal === undefined && existing?.currentDocProposal !== undefined
                    ? { ...withRoot, currentDocProposal: existing.currentDocProposal } : withRoot;
                const reordered = !previous || previous.latestMessage.createdAt !== row.latestMessage.createdAt;
                const position = reordered ? items.findIndex(item => row.latestMessage.createdAt > item.latestMessage.createdAt
                    || row.latestMessage.createdAt === item.latestMessage.createdAt && row.id > item.id) : index;
                items.splice(position < 0 ? items.length : position, 0, projected);
            }
            if (pages[state].length === 0 && items.length > 0) pages[state] = [{
                requestCursor: null, rows: items, nextCursor: null,
                incomplete: !docScoped && hasUnreadableSummaryContent(items) }];
            else {
                let offset = 0;
                pages[state] = pages[state].map((page, pageIndex) => {
                    const end = pageIndex === pages[state].length - 1 ? items.length : offset + page.rows.length;
                    const rows = items.slice(offset, end);
                    offset = end;
                    return { ...page, rows, incomplete: docScoped ? page.incomplete : hasUnreadableSummaryContent(rows) };
                });
            }
            // Exact reads repair the readability of admitted rows without proving
            // query membership, paging completeness, or recovery from a failed read.
            // Doc discovery retains its separate root-admission incompleteness.
            for (const listState of [other, state] as const) {
                const current = getListSnapshot(anchorSessionId).lists[listState];
                applyListPages(listState, current.status, current.errorCode, anchorSessionId);
            }
        }
        const thread = snapshot.threads[row.id];
        // A first summary opens its label, not its history. Only the message read settles that empty thread.
        if (thread || row.firstMessage || summaryRead) updateThread(row.id, { ...(thread ?? emptyThread()), summary: row,
            ...(messages ? { messages } : {}), messageSeq: Math.max(thread?.messageSeq ?? 0, row.messageSeq),
            ...(summaryRead ? { errorCode: null, status: !thread || thread.status === 'idle' ? 'idle' : thread.status === 'loading' ? 'loading'
                : thread?.incomplete || row.title === null ? 'locked' : 'ready',
                ...(summaryRead.changeRevision === undefined ? {} : { changeRevision: summaryRead.changeRevision }) } : {}) });
    });

    /** Admit scoped discovery and its opened roots under the same custody as thread reads. */
    const readList = async (input: DiscussionListInputV1, signal?: AbortSignal): Promise<DiscussionClientOutcome<DiscussionListResultV1>> => {
        const operation = captureOperation();
        const epochs = new Map(resourceEpochs);
        const outcome = await client.list(input, signal);
        if (signal?.aborted) return { kind: 'failed', errorCode: 'canceled' };
        if (!isCurrentOperation(operation)) return { kind: 'failed', errorCode: 'discussion_read_denied' };
        if (outcome.kind !== 'succeeded') {
            if (outcome.kind === 'failed' && isHomeAccessLoss(outcome.errorCode)) purgeAccessLost(outcome.errorCode);
            return outcome;
        }
        if (outcome.value.discussions.some(row => (epochs.get(row.id) ?? 0) !== (resourceEpochs.get(row.id) ?? 0))) {
            // This response lost custody; it is not a new Home-wide refusal.
            return { kind: 'failed', errorCode: 'discussion_read_stale' };
        }
        if (outcome.value.serverId !== options.scope.serverId || outcome.value.discussions.some(row => {
            const root = row.firstMessage;
            return (input.anchorDocArtifactId !== undefined && (row.anchor?.kind !== 'doc'
                || row.anchor.doc.ref.artifactId !== input.anchorDocArtifactId || root === undefined))
                || (root && (root.seq !== 1 || root.discussionId !== row.id || root.messageRef.messageId !== root.id
                    || root.messageRef.discussion.discussionId !== row.id || root.messageRef.discussion.serverId !== options.scope.serverId));
        })) return { kind: 'failed', errorCode: 'discussion_invalid_content' };
        for (const row of outcome.value.discussions) {
            // Without its key a comment stays listed as unread here; with one, no root means it was withdrawn.
            if (row.firstMessage === null && row.keyReadiness) purgeDiscussion(row.id, 'discussion_content_unavailable', { docAdmissionKnown: true });
            else applySummary(row);
        }
        return { kind: 'succeeded', value: { ...outcome.value,
            discussions: outcome.value.discussions.map(row => snapshot.threads[row.id]?.summary ?? row) } };
    };

    const loadListPage = async (state: 'active' | 'archived', cursor: string | null,
        previous: ReadonlyMap<string, DiscussionOpenedSummaryV1>, anchorSessionId?: ListAnchor) => {
        const operationEpoch = accessLossEpoch;
        const epochs = new Map(resourceEpochs);
        // The exact Task lookup includes archived threads, as the item composer does.
        const input = { ...(isTaskListAnchor(anchorSessionId) ? {} : { state }), ...(cursor ? { cursor } : {}), ...listAnchorInput(anchorSessionId) };
        const docScoped = isDocListAnchor(anchorSessionId);
        // The accepted page belongs to all joined readers, even when search demand ends.
        const outcome = await (docScoped ? readList(input, undefined) : client.list(input, undefined));
        if (operationEpoch !== accessLossEpoch) return { kind: 'failed' as const, errorCode: 'discussion_read_denied' };
        if (outcome.kind !== 'succeeded') return outcome;
        // A genuine full-query refresh can return unchanged facts. Reconcile
        // those rows once at admission, not during every targeted list patch.
        const rows = outcome.value.discussions.filter(row => (epochs.get(row.id) ?? 0) === (resourceEpochs.get(row.id) ?? 0)).map(row => {
            const retained = previous.get(row.id);
            return retained && JSON.stringify(retained) === JSON.stringify(row) ? retained : row;
        });
        // Ids in every loaded projection, gathered once per page instead of rescanned per arriving row.
        let loadedIds: Set<string> | undefined;
        const isLoaded = (id: string) => (loadedIds ??= new Set([listPages, ...[...anchorPages.values()].map(entry => entry.pages)]
            .flatMap(pages => [...pages.active, ...pages.archived]).flatMap(page => page.rows.map(item => item.id)))).has(id);
        // My work's preview is scoped to the viewer's delivery policy.
        if (!isMyWorkListScope(anchorSessionId)) for (const row of rows) {
            if (snapshot.threads[row.id]?.summary || isLoaded(row.id)) applySummary(row);
        }
        return { kind: 'succeeded' as const, value: {
            requestCursor: cursor,
            hasArchived: outcome.value.hasArchived,
            rows,
            nextCursor: outcome.value.nextCursor,
            // The scoped read already settled root admission. Opening the
            // content of each admitted root is independent of page completeness.
            incomplete: !docScoped && outcome.value.incomplete,
        } satisfies ListPage };
    };

    const listReadKey = (state: 'active' | 'archived', anchorSessionId?: ListAnchor) => JSON.stringify([anchorSessionId ?? null, state]);
    const readListPages = (state: 'active' | 'archived', append: boolean, signal?: AbortSignal, anchorSessionId?: ListAnchor,
        input: Readonly<{ complete?: boolean }> = {}): Promise<void> => {
        const key = listReadKey(state, anchorSessionId);
        const existing = listInFlight.get(key);
        if (existing) return existing;
        if (signal?.aborted) return Promise.resolve();
        const operationEpoch = accessLossEpoch;
        const epochs = new Map(resourceEpochs);
        const queryPages = pagesFor(anchorSessionId);
        const retained = getListSnapshot(anchorSessionId).lists[state];
        let cursor = append ? queryPages[state].at(-1)?.nextCursor ?? null : null;
        if (append && !cursor) return Promise.resolve();
        const pageCount = append ? 1 : Math.max(1, queryPages[state].length);
        const previous = new Map(retained.items.map(row => [row.id, row]));
        const firstPage = loadListPage(state, cursor, previous, anchorSessionId);
        const pending = Promise.resolve().then(async () => {
            if (operationEpoch !== accessLossEpoch) return;
            let replacement: ListPage[] = append ? [...queryPages[state]] : [];
            const visited = new Set<string | null>();
            for (let index = 0; index < pageCount || (input.complete && !signal?.aborted); index += 1) {
                if (visited.has(cursor)) {
                    updateList(state, { ...getListSnapshot(anchorSessionId).lists[state], status: 'error', errorCode: 'discussion_invalid_content' }, anchorSessionId);
                    return;
                }
                visited.add(cursor);
                // The accepted page belongs to every joined reader. Canceling
                // search demand stops further traversal, not shared page custody.
                const outcome = await (index === 0 ? firstPage : loadListPage(state, cursor, previous, anchorSessionId));
                if (operationEpoch !== accessLossEpoch) return;
                if (outcome.kind === 'failed' && outcome.errorCode === 'canceled') {
                    const current = getListSnapshot(anchorSessionId).lists[state];
                    updateList(state, { ...current, status: input.complete && queryPages[state].length > 0
                        ? 'ready' : retained.status, errorCode: retained.errorCode }, anchorSessionId);
                    return;
                }
                if (outcome.kind !== 'succeeded') {
                    const code = outcome.kind === 'failed' ? outcome.errorCode : 'outcome_unknown';
                    if (isHomeAccessLoss(code)) purgeAccessLost(code);
                    else updateList(state, { ...getListSnapshot(anchorSessionId).lists[state], status: statusForFailure(code), errorCode: outcome.kind === 'failed' ? outcome.errorCode : outcome.kind }, anchorSessionId);
                    return;
                }
                if (append) {
                    replacement = [...queryPages[state]];
                    const pageIndex = replacement.findIndex(page => page.requestCursor === cursor);
                    if (pageIndex >= 0) replacement[pageIndex] = outcome.value;
                    else replacement.push(outcome.value);
                } else replacement.push(outcome.value);
                cursor = outcome.value.nextCursor;
                if (input.complete && !isDocListAnchor(anchorSessionId)) {
                    queryPages[state] = replacement.map(page => ({ ...page,
                        rows: page.rows.filter(row => (epochs.get(row.id) ?? 0) === (resourceEpochs.get(row.id) ?? 0)),
                    }));
                    applyListPages(state, 'loading', null, anchorSessionId);
                }
                if (!cursor) break;
            }
            queryPages[state] = replacement.map(page => ({ ...page,
                rows: page.rows.filter(row => (epochs.get(row.id) ?? 0) === (resourceEpochs.get(row.id) ?? 0)),
            }));
            // A successful collection read may contain individual unreadable titles or previews.
            applyListPages(state, 'ready', null, anchorSessionId);
            if (isDocListAnchor(anchorSessionId) && input.complete && !cursor) {
                const admittedIds = new Set(queryPages[state].flatMap(page => page.rows.map(row => row.id)));
                const absent = retained.items.filter(row => !admittedIds.has(row.id) && row.firstMessage);
                // An absent row may have been archived. Revalidate resource access
                // together, then recheck the exact source of each still-active root.
                const readable = await readSummaryBatch(absent.map(row => row.id), signal);
                for (const row of absent) {
                    if (row.firstMessage && readable.has(row.id) && snapshot.threads[row.id]?.summary?.archivedAt === null) {
                        await readExactMessage(row.id, row.firstMessage.id, signal);
                    }
                }
            }
            const hasArchived = replacement[0]?.hasArchived;
            if (state === 'active' && !append && !signal?.aborted && !isDocListAnchor(anchorSessionId)
                && queryPages.archived.length === 0) {
                const archivedRowHeld = getListSnapshot(anchorSessionId).lists.archived.items.length > 0;
                updateArchivedExistence(archivedRowHeld || hasArchived === true ? 'present'
                    : hasArchived === false ? 'empty' : 'unknown', anchorSessionId);
            }
        }).finally(() => { if (listInFlight.get(key) === pending) listInFlight.delete(key); });
        listInFlight.set(key, pending);
        updateList(state, { ...retained, status: retained.status === 'ready' || retained.status === 'locked' ? retained.status : 'loading', errorCode: null }, anchorSessionId);
        return pending;
    };

    const refreshList = (state: 'active' | 'archived', signal?: AbortSignal, anchorSessionId?: ListAnchor,
        input?: Readonly<{ complete?: boolean }>) => readListPages(state, false, signal, anchorSessionId, input);
    const loadMoreList = (state: 'active' | 'archived', signal?: AbortSignal, anchorSessionId?: ListAnchor,
        input?: Readonly<{ complete?: boolean }>) => readListPages(state, true, signal, anchorSessionId, input);

    /** Search demand extends the same query's retained page frontier, never a second list. */
    const loadCompleteList = async (state: 'active' | 'archived', signal?: AbortSignal, anchorSessionId?: ListAnchor): Promise<void> => {
        const operationEpoch = accessLossEpoch;
        const key = listReadKey(state, anchorSessionId);
        while (listInFlight.has(key)) await listInFlight.get(key);
        if (operationEpoch !== accessLossEpoch || signal?.aborted) return;
        const current = getListSnapshot(anchorSessionId).lists[state];
        if (current.status === 'revoked') return;
        if (current.status === 'idle' || (!pagesFor(anchorSessionId)[state].length && current.status !== 'ready')
            || ((current.status === 'error' || current.status === 'offline') && !current.nextCursor)) {
            await refreshList(state, signal, anchorSessionId, { complete: true });
        } else if (current.nextCursor) await loadMoreList(state, signal, anchorSessionId, { complete: true });
    };

    const isGuestReviewMessage = (row: DiscussionOpenedMessageV1) => row.producerV1?.kind === 'public_share_guest';

    const refreshMessages = async (discussionId: string, signal?: AbortSignal, refreshedRootId?: string,
        changes?: DiscussionMessageChanges, snapshotRecovery = false): Promise<Readonly<{ status: DiscussionRepositoryStatus; errorCode: string }> | null> => {
        const operationEpoch = captureOperation(discussionId);
        const retained = snapshot.threads[discussionId] ?? emptyThread();
        if (retained.oldestHistorySeq === undefined && retained.newestHistorySeq === undefined) {
            updateThread(discussionId, { ...retained, status: 'loading', errorCode: null });
        }
        const messages = retained.messages;
        const reactionRead = captureReactionRead(discussionId, signal);
        let messageSeq = retained.messageSeq;
        let observedHasMoreOlder: boolean | null = null;
        let oldestHistorySeq = retained.oldestHistorySeq;
        let newestHistorySeq = retained.newestHistorySeq;
        const received: DiscussionOpenedMessageV1[] = [];
        let rereadOlderPage = false;
        // A scoped root or exact focused row does not establish a history cursor.
        let afterSeq = oldestHistorySeq === undefined ? undefined : newestHistorySeq;
        // Snapshot recovery already refreshes retained rows in the exact batch.
        // Incremental refreshes still revisit content that can change in place.
        if (oldestHistorySeq !== undefined && !snapshotRecovery) {
            const firstMutable = messages.find(row => row.seq >= oldestHistorySeq!
                && (row.content === null || row.docEditProposalDispositionV1?.state === 'open'));
            if (firstMutable) afterSeq = firstMutable.seq - 1;
        }
        for (;;) {
            const announcedSeq = snapshot.threads[discussionId]?.summary?.messageSeq ?? 0;
            const outcome = await client.read(discussionId, afterSeq === undefined ? {} : { afterSeq }, signal);
            if (!isCurrentOperation(operationEpoch)) return null;
            // Equal reads share one request. An empty page older than the summary
            // answered an earlier change, so ask again for this one.
            if (outcome.kind === 'succeeded' && outcome.value.messages.length === 0
                && outcome.value.messageSeq < announcedSeq && !rereadOlderPage) {
                rereadOlderPage = true;
                continue;
            }
            if (outcome.kind !== 'succeeded') {
                const code = outcome.kind === 'failed' ? outcome.errorCode : outcome.kind;
                if (isExplicitAccessLoss(code)) {
                    purgeDiscussion(discussionId, code, signInTeamOf(outcome));
                    return null;
                }
                if (statusForFailure(code) === 'revoked') {
                    updateThread(discussionId, { ...emptyThread(), status: 'revoked', errorCode: code });
                    return null;
                }
                // Reporting this read's failure must not republish the thread as it
                // looked before the await: another surface may have loaded newer
                // messages, and the pages this read did receive are still valid.
                const failed = reactionRead.merge(
                    (snapshot.threads[discussionId] ?? retained).messages,
                    received,
                );
                const status = statusForFailure(code);
                updateThread(discussionId, {
                    ...(snapshot.threads[discussionId] ?? retained),
                    messages: failed,
                    incomplete: failed.some((row) => row.content === null),
                    status, errorCode: code,
                });
                return { status, errorCode: code };
            }
            received.push(...outcome.value.messages);
            if (afterSeq === undefined) {
                observedHasMoreOlder = outcome.value.hasMoreOlder;
                oldestHistorySeq = outcome.value.messages[0]?.seq;
            }
            messageSeq = Math.max(messageSeq, outcome.value.messageSeq);
            const highest = outcome.value.messages.reduce((highest, row) => Math.max(highest, row.seq), afterSeq ?? 0);
            if (outcome.value.messages.length > 0) newestHistorySeq = Math.max(newestHistorySeq ?? 0, highest);
            if (highest >= messageSeq
                || outcome.value.messages.length === 0
                || (afterSeq !== undefined && highest <= afterSeq)) {
                break;
            }
            afterSeq = highest;
        }
        // Another mounted surface can publish newer rows while this read is in
        // flight, so the response reconciles against the current thread instead of
        // the snapshot it captured before awaiting.
        const current = snapshot.threads[discussionId] ?? retained;
        const merged = reactionRead.merge(current.messages, received);
        const incomplete = merged.some((row) => row.content === null);
        updateThread(discussionId, {
            ...current,
            messages: merged,
            hasMoreOlder: observedHasMoreOlder ?? current.hasMoreOlder,
            oldestHistorySeq: current.oldestHistorySeq === undefined ? oldestHistorySeq
                : Math.min(current.oldestHistorySeq, oldestHistorySeq ?? current.oldestHistorySeq),
            newestHistorySeq: newestHistorySeq === undefined ? current.newestHistorySeq
                : Math.max(current.newestHistorySeq ?? 0, newestHistorySeq),
            messageSeq: Math.max(current.messageSeq, messageSeq),
            status: incomplete ? 'locked' : 'ready',
            errorCode: null,
            incomplete,
        });
        const correction = reactionRead.reconcile();
        if (correction) {
            await correction;
            if (!isCurrentOperation(operationEpoch) || signal?.aborted) return null;
        }
        // A proven single append on caught-up history cannot change earlier
        // originals. Ambiguous changes can carry delivery or attachment changes.
        if (changes?.appendedSeq === undefined || (retained.newestHistorySeq ?? 0) < changes.appendedSeq - 1) {
            const receivedIds = new Set(received.map(row => row.id));
            const requiresExactFallback = (row: DiscussionOpenedMessageV1) =>
                !!row.addressingV1?.participantSessionIds.length || changes?.seqs.has(row.seq) === true
                || (row.seq < (oldestHistorySeq ?? 0)
                    && (row.content === null || row.docEditProposalDispositionV1?.state === 'open'));
            const originals = messages.filter(row => (snapshotRecovery || requiresExactFallback(row) || isGuestReviewMessage(row))
                && !receivedIds.has(row.id) && row.id !== refreshedRootId);
            await readRetainedMessageBatch(discussionId, originals, signal, requiresExactFallback);
            if (!isCurrentOperation(operationEpoch) || signal?.aborted) return null;
        }
        for (const intent of intents.values()) {
            if (intent.kind === 'post'
                && intent.discussionId === discussionId
                && findOwnMessage(merged, intent.localId)) {
                markMutationObservedSuccess(intent.localId);
            }
        }
        return null;
    };

    const settleSummaryRead = (discussionId: string, outcome: DiscussionClientOutcome<DiscussionOpenedSummaryV1>,
        retained: DiscussionRepositoryThreadSnapshot, changeRevision?: number, snapshotRecovery = false) => {
        if (outcome.kind !== 'succeeded') {
            const code = outcome.kind === 'failed' ? outcome.errorCode : outcome.kind;
            if (isExplicitAccessLoss(code)) {
                purgeDiscussion(discussionId, code, signInTeamOf(outcome));
                return { ok: false as const };
            }
            const status = statusForFailure(code);
            updateThread(discussionId, { ...(snapshot.threads[discussionId] ?? retained), status, errorCode: code });
            if (changeRevision !== undefined) notifySummaryObservers(discussionId);
            return { ok: false as const, failure: { status, errorCode: code } };
        }
        applySummary(outcome.value, { changeRevision });
        if (changeRevision !== undefined || retained.errorCode || snapshotRecovery) notifySummaryObservers(discussionId);
        return { ok: true as const };
    };

    const trackSummaryRead = (discussionId: string, pending: Promise<boolean>) => {
        // Its caller receives a refused read; the next read only waits for this one to end.
        const tracked = pending.catch(() => false).finally(() => {
            if (summaryInFlight.get(discussionId) === tracked) summaryInFlight.delete(discussionId);
        });
        summaryInFlight.set(discussionId, tracked);
    };

    const refreshSummaryInternal = (
        discussionId: string,
        signal?: AbortSignal,
        changeRevision?: number,
        snapshotRecovery = false,
    ): Promise<Readonly<{ ok: true }> | Readonly<{ ok: false; failure?: Readonly<{ status: DiscussionRepositoryStatus; errorCode: string }> }>> => {
        const operationEpoch = captureOperation(discussionId);
        const preceding = summaryInFlight.get(discussionId);
        // Each invalidation needs a fresh authoritative read, but an older HTTP
        // snapshot must not settle after the next one and overwrite its preview.
        const pending = (async () => {
            if (preceding) await preceding;
            if (!isCurrentOperation(operationEpoch) || signal?.aborted) return { ok: false as const };
            const retained = snapshot.threads[discussionId] ?? emptyThread();
            const outcome = await client.get(discussionId, signal);
            if (!isCurrentOperation(operationEpoch) || signal?.aborted && outcome.kind !== 'succeeded') return { ok: false as const };
            return settleSummaryRead(discussionId, outcome.kind === 'succeeded'
                ? { kind: 'succeeded', value: outcome.value.discussion } : outcome, retained, changeRevision, snapshotRecovery);
        })();
        trackSummaryRead(discussionId, pending.then(result => result.ok));
        return pending;
    };

    const refreshSummary = (discussionId: string, signal?: AbortSignal, changeRevision?: number, snapshotRecovery = false): Promise<boolean> =>
        refreshSummaryInternal(discussionId, signal, changeRevision, snapshotRecovery).then(result => result.ok);

    const readSummaryBatch = async (discussionIds: readonly string[], signal?: AbortSignal): Promise<ReadonlySet<string>> => {
        if (discussionIds.length === 0 || signal?.aborted) return new Set();
        if (discussionIds.length === 1) {
            const id = discussionIds[0]!;
            return new Set(await refreshSummary(id, signal) ? [id] : []);
        }
        const operations = discussionIds.map(id => ({ id, epoch: captureOperation(id), preceding: summaryInFlight.get(id) }));
        const pending = (async () => {
            await Promise.all(operations.map(operation => operation.preceding));
            const ids = operations.filter(operation => isCurrentOperation(operation.epoch)).map(operation => operation.id);
            const readable = new Set<string>();
            if (ids.length === 0 || signal?.aborted) return readable;
            const outcome = await client.readBatch(ids, signal);
            const summaries = new Map(outcome.kind === 'succeeded' ? outcome.value.discussions.map(row => [row.id, row]) : []);
            return batchPublications(() => {
                for (const { id, epoch } of operations) {
                    if (!isCurrentOperation(epoch)) continue;
                    const summary = summaries.get(id);
                    const resolution: DiscussionClientOutcome<DiscussionOpenedSummaryV1> = outcome.kind !== 'succeeded' ? outcome
                        : summary ? { kind: 'succeeded', value: summary }
                            : outcome.value.refusals.get(id) ?? { kind: 'failed', errorCode: 'discussion_not_found' };
                    const result = settleSummaryRead(id, resolution, snapshot.threads[id] ?? emptyThread());
                    if (result.ok) readable.add(id);
                }
                return readable;
            });
        })();
        for (const id of discussionIds) trackSummaryRead(id, pending.then(readable => readable.has(id)));
        return pending;
    };

    const refreshSummaries = async (discussionIds: readonly string[], signal?: AbortSignal): Promise<void> => {
        const cold: string[] = [];
        const existing: Promise<boolean>[] = [];
        for (const id of new Set(discussionIds)) {
            if (snapshot.threads[id]) continue;
            const pending = summaryInFlight.get(id);
            if (pending) existing.push(pending);
            else cold.push(id);
        }
        await Promise.all([readSummaryBatch(cold, signal), ...existing]);
    };

    const refreshDiscussion = async (
        discussionId: string,
        signal?: AbortSignal,
        demand?: Readonly<{ includeFirstMessage?: boolean; initialSummary?: DiscussionOpenedSummaryV1 }>,
    ): Promise<void> => {
        // A reopen or retry may have missed changes outside the incremental page.
        const refreshHistory = () => refreshMessages(discussionId, signal, undefined, undefined, true);
        if (demand?.initialSummary && demand.initialSummary.id === discussionId) {
            applySummary(demand.initialSummary, {});
            const messagesFailure = await refreshHistory();
            if (messagesFailure) return;
        } else {
            const [summaryResult, messagesFailure] = await Promise.all([
                refreshSummaryInternal(discussionId, signal),
                refreshHistory(),
            ]);
            const failure = messagesFailure ?? (!summaryResult.ok ? summaryResult.failure : undefined);
            if (failure) {
                const settled = snapshot.threads[discussionId];
                if (settled && settled.status !== 'revoked' && settled.errorCode === null) {
                    updateThread(discussionId, { ...settled, status: failure.status, errorCode: failure.errorCode });
                }
                return;
            }
            if (!summaryResult.ok) return;
        }
        const thread = snapshot.threads[discussionId];
        if (demand?.includeFirstMessage && !thread?.summary?.firstMessage && (thread?.status === 'ready' || thread?.status === 'locked')
            && !thread.messages.some(message => message.seq === 1)) {
            await readMessagePage(discussionId, { afterSeq: 0 }, signal);
        }
    };

    const settleMessageRead = async <Page extends Readonly<{ messages: readonly DiscussionOpenedMessageV1[]; messageSeq?: number }>>(
        discussionId: string,
        outcome: DiscussionClientOutcome<Page>,
        reactionRead: ReturnType<typeof captureReactionRead>,
        pageFacts?: (current: DiscussionRepositoryThreadSnapshot, page: Page) => Partial<DiscussionRepositoryThreadSnapshot>,
    ): Promise<readonly DiscussionOpenedMessageV1[] | null> => {
        const current = snapshot.threads[discussionId] ?? emptyThread();
        if (outcome.kind !== 'succeeded') {
            const code = outcome.kind === 'failed' ? outcome.errorCode : outcome.kind;
            if (isExplicitAccessLoss(code)) purgeDiscussion(discussionId, code, signInTeamOf(outcome));
            else updateThread(discussionId, { ...current, status: statusForFailure(code), errorCode: code });
            return null;
        }
        const messages = reactionRead.merge(current.messages, outcome.value.messages);
        const incomplete = messages.some(row => row.content === null);
        const root = outcome.value.messages.some(message => message.seq === 1) ? messages.find(message => message.seq === 1) : undefined;
        const summary = root && current.summary ? { ...current.summary, firstMessage: root } : current.summary;
        updateThread(discussionId, { ...current, ...pageFacts?.(current, outcome.value), summary, messages,
            messageSeq: Math.max(current.messageSeq, outcome.value.messageSeq ?? current.messageSeq),
            status: incomplete ? 'locked' : 'ready', errorCode: null, incomplete });
        const correction = reactionRead.reconcile();
        if (correction) await correction;
        return outcome.value.messages;
    };

    type MessagePage = Extract<Awaited<ReturnType<DiscussionRepositoryClient['read']>>, { kind: 'succeeded' }>['value'];

    const readMessagePage = async (discussionId: string, query: Parameters<DiscussionRepositoryClient['read']>[1],
        signal?: AbortSignal, pageFacts?: (current: DiscussionRepositoryThreadSnapshot, page: MessagePage) => Partial<DiscussionRepositoryThreadSnapshot>,
    ): Promise<readonly DiscussionOpenedMessageV1[] | null> => {
        const operationEpoch = captureOperation(discussionId);
        const reactionRead = captureReactionRead(discussionId, signal);
        const outcome = await client.read(discussionId, query, signal);
        // A read that its caller gave up says nothing about the retained thread.
        if (!isCurrentOperation(operationEpoch) || signal?.aborted && outcome.kind !== 'succeeded') return null;
        return settleMessageRead(discussionId, outcome, reactionRead, pageFacts);
    };

    const readExactMessage = async (discussionId: string, messageId: string, signal?: AbortSignal): Promise<DiscussionOpenedMessageV1 | null> => {
        const messages = await readMessagePage(discussionId, { messageId }, signal);
        return messages?.some(row => row.id === messageId)
            ? snapshot.threads[discussionId]?.messages.find(row => row.id === messageId && row.content !== null) ?? null : null;
    };

    const readRetainedMessageBatch = async (discussionId: string, rows: readonly DiscussionOpenedMessageV1[],
        signal?: AbortSignal, requiresExactFallback?: (row: DiscussionOpenedMessageV1) => boolean): Promise<void> => {
        if (rows.length === 0 || signal?.aborted) return;
        const operation = captureOperation(discussionId);
        const reactionRead = captureReactionRead(discussionId, signal);
        const outcome = await client.exactMessages(rows.map(row => ({ discussionId, messageId: row.id })), signal, { includeReactions: true });
        if (!isCurrentOperation(operation)) return;
        if (outcome.kind !== 'succeeded') {
            await settleMessageRead(discussionId, outcome, reactionRead);
            return;
        }
        const group = outcome.value.discussions.find(row => row.discussionId === discussionId);
        if (group) await settleMessageRead(discussionId, { kind: 'succeeded', value: group }, reactionRead);
        if (!isCurrentOperation(operation) || signal?.aborted) return;
        const reopenedIds = new Set(group?.messages.map(row => row.id));
        const ownedReview = snapshot.threads[discussionId]?.summary?.publicReviewLinkV1 !== undefined;
        const removedIds = new Set<string>();
        for (const row of rows) {
            if (reopenedIds.has(row.id)) continue;
            const review = ownedReview || isGuestReviewMessage(row);
            if (!review && !requiresExactFallback?.(row)) continue;
            // A batch can omit unreadable content. An admitted exact read returning no row proves removal.
            const exact = await readMessagePage(discussionId, { messageId: row.id }, signal);
            if (!isCurrentOperation(operation) || signal?.aborted) return;
            if (review && exact?.length === 0) removedIds.add(row.id);
        }
        const thread = snapshot.threads[discussionId];
        if (thread && removedIds.size > 0) {
            const messages = thread.messages.filter(row => !removedIds.has(row.id));
            const incomplete = messages.some(row => row.content === null);
            updateThread(discussionId, { ...thread, messages, incomplete,
                status: thread.status === 'locked' && thread.errorCode === null && !incomplete ? 'ready' : thread.status });
        }
    };

    const settleLinkedHistory = (current: DiscussionRepositoryThreadSnapshot, messageId: string, linked: DiscussionLinkedHistory) => {
        const linkedHistory = { ...current.linkedHistory };
        // Through this point the bounded pages have joined the ordinary history.
        if (linked.newestSeq + 1 >= current.oldestHistorySeq!) {
            delete linkedHistory[messageId];
            return linked.oldestSeq < current.oldestHistorySeq!
                ? { linkedHistory, oldestHistorySeq: linked.oldestSeq, hasMoreOlder: linked.hasMoreOlder }
                : { linkedHistory };
        }
        linkedHistory[messageId] = linked;
        return { linkedHistory };
    };

    const loadOlderMessages = async (discussionId: string, signal?: AbortSignal, messageId?: string): Promise<boolean> => {
        const retained = snapshot.threads[discussionId] ?? emptyThread();
        const linked = findLinkedHistory(retained, messageId);
        const beforeSeq = linked?.oldestSeq ?? retained.oldestHistorySeq;
        if (beforeSeq === undefined || !(linked?.hasMoreOlder ?? retained.hasMoreOlder)) return false;
        updateThread(discussionId, { ...retained, status: 'loading', errorCode: null });
        const page = await readMessagePage(discussionId, { beforeSeq }, signal, (current, page) => {
            const oldestSeq = page.messages[0]?.seq ?? beforeSeq;
            const currentLinked = linked && findLinkedHistory(current, messageId);
            if (messageId && currentLinked) {
                if (oldestSeq > currentLinked.oldestSeq) return {};
                return settleLinkedHistory(current, messageId, { ...currentLinked, oldestSeq, hasMoreOlder: page.hasMoreOlder });
            }
            if (current.oldestHistorySeq !== undefined && oldestSeq > current.oldestHistorySeq) return {};
            return { oldestHistorySeq: oldestSeq, hasMoreOlder: page.hasMoreOlder };
        });
        return page !== null;
    };

    const loadNewerMessages = async (discussionId: string, messageId: string, signal?: AbortSignal): Promise<boolean> => {
        const retained = snapshot.threads[discussionId];
        if (!retained || retained.oldestHistorySeq === undefined) return false;
        const throughSeq = retained.oldestHistorySeq;
        const linked = findLinkedHistory(retained, messageId);
        if (!linked || linked.newestSeq + 1 >= throughSeq) return false;
        const page = await readMessagePage(discussionId, { afterSeq: linked.newestSeq, throughSeq }, signal, (current, page) => {
            const currentLinked = findLinkedHistory(current, messageId);
            if (!currentLinked) return {};
            // Home walks past withheld rows, so an empty bounded page exhausts this interval too.
            const newestSeq = Math.max(currentLinked.newestSeq, page.messages.at(-1)?.seq ?? throughSeq);
            return settleLinkedHistory(current, messageId, { ...currentLinked, newestSeq });
        });
        return page !== null;
    };

    const recordMutation = (intent: MutationIntent, status: DiscussionMutationStatus, detail?: Pick<DiscussionRepositoryMutation, 'artifactId' | 'errorCode' | 'failureCause' | 'recovery' | 'missingAccountIds'>) => {
        const localId = mutationLocalId(intent);
        intents.set(localId, intent);
        const submission = intent.draftSubmission;
        const showsHeldComposer = intent.kind === 'create'
            ? status === 'failed' || status === 'outcome_unknown' || status === 'approval_pending'
            : detail?.recovery === 'dismiss';
        const attempt = showsHeldComposer && submission
            ? getSessionDraftSnapshot(submission.scope, submission.address)?.localSupplement.discussionMutationAttempt : undefined;
        updateMutation(localId, {
            kind: intent.kind, localId,
            ...(intent.kind === 'create' ? { messageLocalId: intent.messageLocalId,
                ...(intent.expectedItemEncryptionMode ? { expectedItemEncryptionMode: intent.expectedItemEncryptionMode } : {}),
            } : { discussionId: intent.discussionId }),
            status,
            content: intent.content,
            ...(intent.mentionedAccountIds ? { mentionedAccountIds: intent.mentionedAccountIds } : {}),
            ...(intent.mentionedSessionIds ? { mentionedSessionIds: intent.mentionedSessionIds } : {}),
            draftSubmission: intent.draftSubmission,
            ...(attempt?.heldComposer && (attempt.kind === 'create' ? attempt.creationLocalId : attempt.localId) === localId
                ? { heldComposer: true } : {}),
            ...detail,
        });
    };

    const completeCreate = (intent: CreateIntent, value: DiscussionCreateResultV1) => {
        applySummary(value.discussion);
        const retained = snapshot.threads[value.discussion.id] ?? emptyThread();
        updateThread(value.discussion.id, {
            ...retained,
            summary: value.discussion,
            messages: mergeDiscussionMessages(retained.messages, [value.firstMessage]),
            messageSeq: value.discussion.messageSeq,
            hasMoreOlder: retained.messages.length > 0 ? retained.hasMoreOlder : false,
            status: value.firstMessage.content === null ? 'locked' : 'ready',
            errorCode: null,
            incomplete: retained.incomplete || value.firstMessage.content === null,
        });
        const mutation = snapshot.mutations[intent.creationLocalId];
        if (mutation) updateMutation(intent.creationLocalId, { ...mutation, discussionId: value.discussion.id });
        markMutationObservedSuccess(intent.creationLocalId);
    };

    const completePost = (intent: Pick<PostIntent, 'discussionId' | 'localId'>, value: DiscussionPostResultV1) => batchPublications(() => {
        const retained = snapshot.threads[intent.discussionId] ?? emptyThread();
        const summary = retained.summary;
        const { id, localId, seq, authorAccountId, accountActor, requesterAccountActor, producerV1, content, createdAt } = value.message;
        const contiguous = retained.newestHistorySeq !== undefined && seq === retained.newestHistorySeq + 1;
        if (summary && value.messageSeq === seq && seq === summary.messageSeq + 1 && authorAccountId === options.scope.accountId && producerV1 === null) {
            applySummary({ ...summary, messageSeq: seq, latestMessage: { id, localId, seq, authorAccountId, accountActor,
                requesterAccountActor, producerV1, content, createdAt },
                recentAuthorAccountIds: [authorAccountId, ...summary.recentAuthorAccountIds.filter(id => id !== authorAccountId)]
                    .slice(0, DISCUSSION_RECENT_AUTHOR_AVATAR_STACK_V1),
            });
        }
        updateThread(intent.discussionId, {
            ...(snapshot.threads[intent.discussionId] ?? retained),
            messages: mergeDiscussionMessages(retained.messages, [value.message]),
            ...(contiguous ? { newestHistorySeq: seq } : {}),
            messageSeq: Math.max(retained.messageSeq, value.messageSeq),
            status: retained.incomplete || value.message.content === null ? 'locked' : 'ready',
            errorCode: null,
            incomplete: retained.incomplete || value.message.content === null,
        });
        markMutationObservedSuccess(intent.localId);
        if (isOwnDiscussionPost(value.message, options.scope.accountId)) {
            fireAndForget(repository.setReadState(intent.discussionId, seq, undefined, 'answer'), { tag: 'discussion.answer.readState' });
        }
    });

    const findCreatedDiscussionInList = async (
        intent: CreateIntent,
        state: 'active' | 'archived',
        operationEpoch: number,
        signal?: AbortSignal,
    ): Promise<
        | { kind: 'found'; row: DiscussionOpenedSummaryV1 }
        | { kind: 'absent' }
        | { kind: 'unavailable' }
    > => {
        let cursor: string | null = null;
        const visitedCursors = new Set<string>();
        for (;;) {
            const outcome = await client.list({ state, creationLocalId: intent.creationLocalId, ...(cursor ? { cursor } : {}) }, signal);
            if (operationEpoch !== accessLossEpoch) return { kind: 'unavailable' };
            if (outcome.kind !== 'succeeded') {
                return { kind: 'unavailable' };
            }
            const found = outcome.value.discussions.find((row) => row.creationLocalId === intent.creationLocalId);
            if (found) return { kind: 'found', row: found };
            const nextCursor = outcome.value.nextCursor;
            if (!nextCursor || visitedCursors.has(nextCursor)) return { kind: 'absent' };
            visitedCursors.add(nextCursor);
            cursor = nextCursor;
        }
    };

    const reconcileCreate = async (intent: CreateIntent, signal?: AbortSignal): Promise<DiscussionIntentObservation> => {
        const operationEpoch = accessLossEpoch;
        // A create can commit and then be archived — by this Account elsewhere
        // or by another collaborator — before the one-shot reconciler runs.
        // Observing only the active projection reports a committed discussion
        // as never created and leaves the attempt open for a duplicate resend,
        // so both existing list projections are observed before concluding
        // absence. Neither adds a route: this is the same paged list owner.
        let found: DiscussionOpenedSummaryV1 | null = null;
        for (const state of ['active', 'archived'] as const) {
            const outcome = await findCreatedDiscussionInList(intent, state, operationEpoch, signal);
            if (outcome.kind === 'unavailable') return 'unavailable';
            if (outcome.kind === 'found') {
                found = outcome.row;
                break;
            }
        }
        if (!found) return 'unsettled';
        // Resource/message existence cannot prove the post-create key-delivery
        // step completed. An explicit retry reuses this intent and the original
        // authorized envelope through the same create Action and shared runner.
        if (found.encryptionMode === 'e2ee' && intent.participants?.some(participant => participant.kind === 'account')) return 'unsettled';
        const resourceOperation = captureOperation(found.id);
        const messages = await client.read(found.id, { localId: intent.messageLocalId }, signal);
        if (operationEpoch !== accessLossEpoch || !isCurrentOperation(resourceOperation)) return 'unavailable';
        if (messages.kind !== 'succeeded') {
            if (messages.kind === 'failed' && isExplicitAccessLoss(messages.errorCode)) {
                purgeDiscussion(found.id, messages.errorCode);
                intents.delete(intent.creationLocalId);
                updateMutation(intent.creationLocalId, null);
            }
            return 'unavailable';
        }
        const firstMessage = findOwnMessage(messages.value.messages, intent.messageLocalId);
        if (!firstMessage || firstMessage.seq !== 1) return 'unavailable';
        completeCreate(intent, {
            v: 1,
            serverId: options.address.serverId,
            discussion: found,
            firstMessage,
        });
        return 'observed';
    };

    const reconcilePost = async (intent: PostIntent, signal?: AbortSignal): Promise<DiscussionIntentObservation> => {
        const operationEpoch = captureOperation(intent.discussionId);
        const retained = snapshot.threads[intent.discussionId] ?? emptyThread();
        const alreadyPublished = findOwnMessage(retained.messages, intent.localId);
        if (alreadyPublished) {
            completePost(intent, {
                v: 1,
                serverId: options.address.serverId,
                message: alreadyPublished,
                messageSeq: retained.messageSeq,
            });
            return 'observed';
        }
        const outcome = await client.read(intent.discussionId, { localId: intent.localId }, signal);
        if (!isCurrentOperation(operationEpoch)) return 'unavailable';
        if (outcome.kind !== 'succeeded') {
            if (outcome.kind === 'failed' && isExplicitAccessLoss(outcome.errorCode)) purgeDiscussion(intent.discussionId, outcome.errorCode);
            return 'unavailable';
        }
        const found = findOwnMessage(outcome.value.messages, intent.localId);
        if (!found) return 'unsettled';
        completePost(intent, { v: 1, serverId: options.address.serverId, message: found, messageSeq: outcome.value.messageSeq });
        return 'observed';
    };

    const reconcileRecordedIntent = async (intent: MutationIntent, signal?: AbortSignal, reconnected = false): Promise<void> => {
        const localId = mutationLocalId(intent);
        const previous = snapshot.mutations[localId];
        let observation: DiscussionIntentObservation;
        try {
            observation = intent.kind === 'create' ? await reconcileCreate(intent, signal) : await reconcilePost(intent, signal);
        } catch {
            observation = 'unavailable';
        }
        const retained = snapshot.mutations[localId];
        if (retained !== previous || observation === 'observed') return;
        if (reconnected && !signal?.aborted && observation === 'unsettled' && waitsForDiscussionReconnect(retained)) {
            await retry(localId, signal, { reconnected: true });
        } else if (retained?.status === 'checking') {
            recordMutation(intent, 'outcome_unknown', { errorCode: 'outcome_unknown', failureCause: retained.failureCause });
        }
    };

    const retainReconnectAttempt = (intent: MutationIntent, retryOnReconnect: boolean) => {
        // Upload sources belong to the live attempt. A reopened draft can still
        // observe its message, but cannot replay bytes it no longer has. Neither can
        // it replay a participant that was not resolved to a person or a Session yet.
        const participants = intent.kind === 'create' && intent.participants
            ? DiscussionInitialParticipantsV1Schema.safeParse(intent.participants) : null;
        const reviewedAudience = intent.kind === 'post' ? intent.reviewedAudience : undefined;
        if (setDiscussionDraftReconnect({ scope: intent.draftSubmission.scope, address: intent.draftSubmission.address,
            localId: mutationLocalId(intent),
            retryOnReconnect: reviewedAudience === undefined && retryOnReconnect && !intent.attachmentSources?.length && participants?.success !== false,
            reviewedAudience,
            keepComposerOnReconnect: intent.draftSubmission.keepComposerOnReconnect,
            ...(participants?.success ? { participants: participants.data } : {}) })) {
            void saveSessionDraftsForSend({ scope: intent.draftSubmission.scope }).catch(() => undefined);
        }
    };

    const restoreHeldComposer = (intent: MutationIntent) => {
        const { scope, address } = intent.draftSubmission;
        releaseDiscussionDraftSubmission({ scope, address, localId: mutationLocalId(intent), keepAttempt: true });
    };

    const recordUnknownOutcome = (intent: MutationIntent, errorCode: string, failureCause: ActionFailureCauseV1 | undefined,
        signal?: AbortSignal, retryOnReconnect = true) => {
        const waitForReconnect = retryOnReconnect && (isDiscussionHomeOffline(errorCode) || isInterruptedDiscussionRequest(failureCause)) && !signal?.aborted;
        if (intent.kind === 'create' || intent.draftSubmission.keepComposerOnReconnect || !waitForReconnect) {
            restoreHeldComposer(intent);
        }
        if (waitForReconnect) {
            retainReconnectAttempt(intent, true);
            recordMutation(intent, 'outcome_unknown', { errorCode, failureCause });
        } else {
            retainReconnectAttempt(intent, false);
            recordMutation(intent, 'checking', { failureCause: isInterruptedDiscussionRequest(failureCause) ? undefined : failureCause });
        }
        // A lost response can leave the Home readable and the message committed.
        // Look for it now; only the reconnect path can resend it.
        return reconcileRecordedIntent(intent, signal);
    };

    const holdComposerForSend = (intent: MutationIntent, isCurrent: () => boolean) => {
        const { scope, address } = intent.draftSubmission;
        const localId = mutationLocalId(intent);
        const attempt = getSessionDraftSnapshot(scope, address)?.localSupplement.discussionMutationAttempt;
        if (!attempt || (attempt.kind === 'create' ? attempt.creationLocalId : attempt.localId) !== localId) return null;
        const reviewedAudience = intent.kind === 'post' ? intent.reviewedAudience : undefined;
        setDiscussionDraftReconnect({ scope, address, localId, holdComposer: true,
            retryOnReconnect: reviewedAudience === undefined && attempt.retryOnReconnect === true, reviewedAudience });
        // The held submission, including its identity, is durable before Home can accept it.
        return saveSessionDraftsForSend({ scope }).then(() => null, (error: unknown) =>
            projectActionFailureCauseV1(error, 'discussion.draft_persist')).then(persistenceFailure => {
            if (!isCurrent()) return { kind: 'failed', errorCode: 'discussion_read_denied' } as const;
            if (snapshot.mutations[localId]?.status !== 'sending') return { kind: 'checking' } as const;
            if (!persistenceFailure) return null;
            restoreHeldComposer(intent);
            const failure = { kind: 'failed', errorCode: 'session_draft_unavailable', failureCause: persistenceFailure } as const;
            recordMutation(intent, 'failed', { errorCode: failure.errorCode, failureCause: failure.failureCause, recovery: 'retry' });
            return failure;
        });
    };

    const executeCreate = async (initialIntent: CreateIntent, signal?: AbortSignal): Promise<DiscussionRepositoryMutationOutcome<DiscussionCreateResultV1>> => {
        let intent = initialIntent;
        const operationEpoch = accessLossEpoch;
        recordMutation(intent, 'sending');
        const holding = holdComposerForSend(intent, () => operationEpoch === accessLossEpoch);
        if (holding) {
            const failure = await holding;
            if (failure) return failure;
        }
        const { settleAttachments: _settleAttachments, ...input } = intent;
        const outcome = await client.create({ ...input, onResolvedParticipants: participants => {
            // The front door owns resolution. Retain its concrete choice in the
            // existing mutation intent before approval or an uncertain write.
            if (operationEpoch !== accessLossEpoch) return;
            intent = { ...intent, participants: [...participants] };
            intents.set(intent.creationLocalId, intent);
        } }, signal);
        if (operationEpoch !== accessLossEpoch) return { kind: 'failed', errorCode: 'discussion_read_denied' };
        if (outcome.kind === 'succeeded') {
            completeCreate(intent, outcome.value);
            return outcome;
        }
        if (outcome.kind === 'approval_request_created') {
            retainReconnectAttempt(intent, false);
            recordMutation(intent, 'approval_pending', { artifactId: outcome.artifactId });
            return { kind: 'approval_request_created', artifactId: outcome.artifactId };
        }
        if (outcome.errorCode === 'outcome_unknown' || isDiscussionHomeOffline(outcome.errorCode)) {
            void recordUnknownOutcome(intent, outcome.errorCode, outcome.failureCause, signal);
            return { kind: 'checking' };
        }
        retainReconnectAttempt(intent, false);
        restoreHeldComposer(intent);
        // This proposed resource/participant set can be refused without losing
        // Account-wide access. Home retirement belongs to the lifetime owner.
        recordMutation(intent, 'failed', { errorCode: outcome.errorCode, failureCause: outcome.failureCause, recovery: recoveryForFailure(outcome.errorCode) });
        return outcome;
    };

    // A Home wake can arrive before the corresponding HTTP response.
    const pendingPosts = new Map<string, Set<Promise<DiscussionPostOutcome>>>();
    const readMutationKeyContext = (discussionId: string): DiscussionMutationKeyContext | undefined => {
        const row = snapshot.threads[discussionId]?.summary;
        if (row?.keyReadiness && (row.encryptionMode === 'plain' || row.dataEncryptionKey !== null)) return row;
    };
    const invalidateMutationKeyContext = (discussionId: string, context: DiscussionMutationKeyContext | undefined, code: string) => {
        const thread = snapshot.threads[discussionId];
        const summary = thread?.summary;
        if (context && thread && summary && context.encryptionMode === summary.encryptionMode && context.dataEncryptionKey === summary.dataEncryptionKey
            && (code === 'discussion_data_key_changed' || code === 'discussion_encryption_mode_mismatch' || code === 'reaction_content_mode_mismatch' || code === 'binary_account_mode_mismatch')) {
            updateThread(discussionId, { ...thread, summary: { ...summary, dataEncryptionKey: null, keyReadiness: false } });
        }
    };
    const executePost = async (intent: PostIntent, signal?: AbortSignal,
        waitForObservation = false, recoverCrew = true): Promise<DiscussionRepositoryMutationOutcome<DiscussionPostResultV1>> => {
        if (intent.reviewedAudience === null) return { kind: 'failed', errorCode: 'discussion_audience_changed' };
        const operationEpoch = captureOperation(intent.discussionId);
        recordMutation(intent, 'sending');
        const { scope, address } = intent.draftSubmission;
        const attempt = getSessionDraftSnapshot(scope, address)?.localSupplement.discussionMutationAttempt;
        const holding = holdComposerForSend(intent, () => isCurrentOperation(operationEpoch));
        if (holding) {
            const failure = await holding;
            if (failure) return failure;
        }
        const context = readMutationKeyContext(intent.discussionId);
        // The link is read when sending, so a retry follows what the link allows now.
        const { settleAttachments: _settleAttachments, reviewedAudience, onDefaultResponderUnavailable, ...input } = intent;
        const pending = client.post({ ...input, ...(reviewedAudience === undefined ? {} : { reviewedAudience }), publicReviewLink: snapshot.threads[intent.discussionId]?.summary?.publicReviewLinkV1 },
            signal, context, recoverCrew ? 'addressed' : undefined);
        const posts = pendingPosts.get(intent.discussionId) ?? new Set();
        posts.add(pending);
        pendingPosts.set(intent.discussionId, posts);
        let outcome: DiscussionPostOutcome;
        try { outcome = await pending; }
        finally {
            posts.delete(pending);
            if (posts.size === 0) pendingPosts.delete(intent.discussionId);
        }
        if (!isCurrentOperation(operationEpoch)) return { kind: 'failed', errorCode: 'discussion_read_denied' };
        if (outcome.kind === 'succeeded') {
            completePost(intent, outcome.value);
            if (outcome.value.defaultResponderUnavailable && outcome.value.message.localId === intent.localId) {
                onDefaultResponderUnavailable?.(intent.localId, outcome.value.waitingDefaultResponderSlotId);
            }
            return outcome;
        }
        if (outcome.kind === 'approval_request_created') {
            retainReconnectAttempt(intent, false);
            recordMutation(intent, 'approval_pending', { artifactId: outcome.artifactId });
            return { kind: 'approval_request_created', artifactId: outcome.artifactId };
        }
        if (outcome.stage !== 'participant_restart' && (outcome.errorCode === 'outcome_unknown'
            || (outcome.stage !== 'participant_invitation' && isDiscussionHomeOffline(outcome.errorCode)))) {
            const observation = recordUnknownOutcome(intent, outcome.errorCode,
                outcome.stage === 'participant_invitation' ? undefined : outcome.failureCause, signal, !waitForObservation);
            if (waitForObservation) await observation;
            return { kind: 'checking' };
        }
        if (outcome.errorCode === 'discussion_audience_changed') intent = { ...intent, reviewedAudience: null };
        retainReconnectAttempt(intent, false);
        // A refused participant or a recoverable audience mismatch leaves the loaded thread readable.
        const refusedDestination = outcome.stage !== undefined
            || (outcome.errorCode === 'discussion_access_forbidden' && outcome.missingAccountIds !== undefined);
        if (!refusedDestination && isExplicitAccessLoss(outcome.errorCode)) purgeDiscussion(intent.discussionId, outcome.errorCode);
        else {
            if (!refusedDestination) invalidateMutationKeyContext(intent.discussionId, context, outcome.errorCode);
            if (attempt?.retryOnReconnect !== true) {
                restoreHeldComposer(intent);
            }
            recordMutation(intent, 'failed', { errorCode: outcome.errorCode, failureCause: outcome.failureCause, recovery: recoveryForFailure(outcome.errorCode),
                ...(outcome.missingAccountIds ? { missingAccountIds: outcome.missingAccountIds } : {}) });
        }
        return outcome;
    };

    const retry = async (localId: string, signal?: AbortSignal,
        options?: Readonly<{ waitForObservation?: boolean; reviewedAudience?: string; reconnected?: true }>):
        Promise<DiscussionRepositoryMutationOutcome<DiscussionCreateResultV1 | DiscussionPostResultV1>> => {
        const intent = intents.get(localId);
        if (!intent) return { kind: 'failed', errorCode: 'discussion_retry_not_found' };
        const mutation = snapshot.mutations[localId];
        if (mutation?.status === 'sending') return { kind: 'checking' };
        if (mutation?.status === 'approval_pending' && mutation.artifactId) {
            return { kind: 'approval_request_created', artifactId: mutation.artifactId };
        }
        if (intent.kind === 'create') return executeCreate(intent, signal);
        if (intent.reviewedAudience === null && options?.reviewedAudience !== undefined) {
            await refreshSummary(intent.discussionId, signal);
            if (intents.get(localId) !== intent || snapshot.mutations[localId]?.status !== 'failed') return { kind: 'checking' };
            return executePost({ ...intent, reviewedAudience: options.reviewedAudience }, signal, options.waitForObservation);
        }
        return executePost(intent, signal, options?.waitForObservation, !options?.reconnected);
    };

    const grantMissingDiscussionReaders = async (discussionId: string, missing: readonly string[], accessLevel: 'view' | 'edit',
        signal?: AbortSignal): Promise<Exclude<Awaited<DiscussionRepositoryAccessResult<'listGrants' | 'setGrant'>>, { kind: 'succeeded' }> | null> => {
        // Somebody added since the refusal keeps the access they were given; a grant sets exactly its level.
        const listed = await applyAccessOutcome(discussionId, () => client.listGrants(discussionId, signal), signal);
        if (listed.kind !== 'succeeded') return listed;
        const held = new Set(listed.value.grants.flatMap(({ principal }) => principal.kind === 'account' ? [principal.accountId] : []));
        for (const accountId of missing) {
            if (held.has(accountId)) continue;
            signal?.throwIfAborted();
            const outcome = await applyAccessOutcome(discussionId, () => client.setGrant({ discussionId,
                principal: { kind: 'account', accountId }, accessLevel }, signal), signal);
            if (outcome.kind !== 'succeeded') return outcome;
        }
        return null;
    };

    /** An explicit share with the people the Home named, followed by the same message. */
    const inviteMissingAndRetry = async (localId: string): Promise<DiscussionRepositoryMutationOutcome<DiscussionPostResultV1>
        | { kind: 'not_invited'; outcome: NonNullable<Awaited<ReturnType<typeof grantMissingDiscussionReaders>>> }> => {
        const intent = intents.get(localId);
        const mutation = snapshot.mutations[localId];
        if (intent?.kind !== 'post' || !mutation?.missingAccountIds) return { kind: 'failed' as const, errorCode: 'discussion_retry_not_found' };
        const outcome = await grantMissingDiscussionReaders(intent.discussionId, mutation.missingAccountIds,
            mutation.errorCode === 'discussion_access_forbidden' ? 'view' : 'edit');
        return outcome ? { kind: 'not_invited' as const, outcome } : executePost(intent);
    };

    const adoptPendingIntent = (intent: MutationIntent, retryOnReconnect?: true): void => {
        const localId = mutationLocalId(intent);
        if (intents.has(localId)) return;
        if (intent.kind === 'post' && intent.reviewedAudience === null) {
            recordMutation(intent, 'failed', { errorCode: 'discussion_audience_changed', recovery: 'retry' });
            return;
        }
        if (retryOnReconnect) {
            recordMutation(intent, 'outcome_unknown', { errorCode: 'outcome_unknown', failureCause: DISCUSSION_HOME_REQUEST_INTERRUPTED });
        } else {
            recordMutation(intent, 'checking');
        }
        void reconcileRecordedIntent(intent, undefined, retryOnReconnect);
    };

    const applyLifecycleOutcome = (discussionId: string, outcome: DiscussionClientOutcome<DiscussionDetailsResultV1>,
        operationEpoch: ReturnType<typeof captureOperation>): DiscussionClientOutcome<DiscussionDetailsResultV1> => {
        if (!isCurrentOperation(operationEpoch)) return { kind: 'failed' as const, errorCode: 'discussion_read_denied' };
        if (outcome.kind === 'succeeded') applySummary(outcome.value.discussion);
        else if (outcome.kind === 'failed' && isExplicitAccessLoss(outcome.errorCode)) purgeDiscussion(discussionId, outcome.errorCode);
        return outcome;
    };

    const applyAccessOutcome = async <TOutcome extends DiscussionClientOutcome<unknown>
        | Readonly<{ kind: 'checking'; value?: unknown }>>(discussionId: string,
        operation: () => Promise<TOutcome>, signal?: AbortSignal, refresh: boolean | 'invitation' = true): Promise<TOutcome | DiscussionClientFailure> => {
        const epoch = captureOperation(discussionId);
        const outcome = await operation();
        if (!isCurrentOperation(epoch)) return { kind: 'failed', errorCode: 'discussion_read_denied' };
        if ((outcome.kind === 'succeeded' || outcome.kind === 'checking') && outcome.value !== undefined) {
            const value = outcome.value;
            const unchangedInvitation = refresh === 'invitation' && outcome.kind === 'succeeded'
                && value !== null && typeof value === 'object' && 'changed' in value && value.changed === false;
            if (value !== null && typeof value === 'object' && 'access' in value
                && value.access === null) purgeDiscussion(discussionId, 'discussion_read_denied');
            else if (refresh && !unchangedInvitation) {
                await refreshDiscussion(discussionId, signal);
                if (!isCurrentOperation(epoch)) return { kind: 'failed', errorCode: 'discussion_read_denied' };
            }
        } else if (outcome.kind === 'failed') {
            // An invitation can refuse the destination's access while the current reader still has theirs.
            if (refresh === 'invitation' && isDiscussionSourceContentRefusal(outcome.errorCode)) await refreshSummary(discussionId, signal);
            else if (isExplicitAccessLoss(outcome.errorCode)) purgeDiscussion(discussionId, outcome.errorCode);
        }
        return outcome;
    };

    const reconcilePendingIntents = async (
        reconnected: boolean | undefined,
        shouldReconcile: (mutation: DiscussionRepositoryMutation | undefined) => boolean,
    ): Promise<void> => {
        await Promise.all([...intents.values()].map(async intent => {
            if (shouldReconcile(snapshot.mutations[mutationLocalId(intent)])) {
                await reconcileRecordedIntent(intent, undefined, reconnected);
            }
        }));
    };

    const refreshMyWork = async (): Promise<void> => {
        const scope = MY_WORK_DISCUSSION_LIST_SCOPE;
        myWorkChangedWhileCovered = !mountedAnchors.has(listAnchorKey(scope));
        if (myWorkChangedWhileCovered) return;
        const epoch = accessLossEpoch;
        await Promise.all((['active', 'archived'] as const).map(async state => {
            if (state === 'archived' && getListSnapshot(scope).lists[state].status === 'idle') return;
            await listInFlight.get(listReadKey(state, scope));
            if (epoch === accessLossEpoch && mountedAnchors.has(listAnchorKey(scope))) await refreshList(state, undefined, scope);
        }));
    };

    const refreshChangedRetainedMessages = (discussionId: string, changes: DiscussionMessageChanges, refreshedRootId?: string) =>
        readRetainedMessageBatch(discussionId, (snapshot.threads[discussionId]?.messages ?? [])
            .filter(row => changes.seqs.has(row.seq) && row.id !== refreshedRootId));

    const refreshLoaded = async (discussionIds: readonly string[], revisions: ReadonlyMap<string, number>, refresh?: Readonly<{
        readStateOnlyIds?: ReadonlySet<string>;
        docArtifactIds?: ReadonlySet<string>;
        attentionAlreadyRefreshed?: boolean;
        myWorkAlreadyRefreshed?: boolean;
        reconnected?: boolean;
        snapshotRecovery?: boolean;
        messageChanges?: ReadonlyMap<string, DiscussionMessageChanges>;
    }>): Promise<void> => {
        const { readStateOnlyIds, docArtifactIds, messageChanges } = refresh ?? {};
        const work: Promise<unknown>[] = [];
        const mounted = [...mountedAnchors.values()].map(entry => entry.anchor);
        const anchors = [...(homeMountReferences > 0 ? [undefined] : []), ...mounted.filter(anchor => !isMyWorkListScope(anchor))];
        if (!refresh?.myWorkAlreadyRefreshed && discussionIds.some(id => !messageChanges?.get(id)?.exactOnly)) {
            work.push(refreshMyWork());
        }
        // Doc discovery is qualified by its source; attention membership still
        // belongs to its own query when an Artifact changes.
        if (docArtifactIds?.size) {
            if (attentionMountReferences > 0 && !refresh?.attentionAlreadyRefreshed) work.push(refreshAttentionAfterChange());
            for (const anchor of anchors) if (isDocListAnchor(anchor) && docArtifactIds.has(anchor.anchorDocArtifactId)) work.push((async () => {
                const epoch = accessLossEpoch;
                const pending = listInFlight.get(listReadKey('active', anchor));
                if (pending) await pending;
                if (epoch === accessLossEpoch) await refreshList('active', undefined, anchor, { complete: true });
            })());
            // A guest list that failed is asked again with its Document; a settled one is told about its own changes.
            for (const anchor of anchors) if (isPublicReviewListAnchor(anchor) && docArtifactIds.has(anchor.publicReviewArtifactId)
                && ['error', 'offline'].includes(getListSnapshot(anchor).lists.active.status)) work.push(refreshList('active', undefined, anchor, { complete: true }));
        }
        for (const discussionId of discussionIds) {
            const changed = messageChanges?.get(discussionId);
            const thread = snapshot.threads[discussionId];
            const summary = thread?.summary;
            // Attention has its own scoped summary. A held detail still needs
            // access revalidation even when its surface has closed.
            const refreshDetail = anchors.length > 0 || mountedThreads.has(discussionId)
                || mountedSummaries.has(discussionId) || !!thread;
            if (attentionMountReferences > 0 && !refresh?.attentionAlreadyRefreshed && !docArtifactIds?.size
                && !changed?.exactOnly && (!readStateOnlyIds?.has(discussionId) || !refreshDetail)) {
                work.push(refreshAttentionDiscussion(discussionId));
            }
            const docSourceChanged = summary?.anchor?.kind === 'doc' && docArtifactIds?.has(summary.anchor.doc.ref.artifactId);
            if (changed?.seqs.size && changed.appendedSeq === undefined && summaryObservers.has(discussionId)) {
                notifySummaryObservers(discussionId, [...changed.seqs]);
            }
            if (changed?.exactOnly && !docSourceChanged) {
                if (thread) work.push(refreshChangedRetainedMessages(discussionId, changed));
                continue;
            }
            if (!refreshDetail) continue;
            work.push((async () => {
                const epoch = accessLossEpoch;
                await Promise.all(anchors.flatMap(anchor => (['active', 'archived'] as const)
                    .map(state => listInFlight.get(listReadKey(state, anchor)))));
                if (epoch !== accessLossEpoch) return;
                if (changed?.appendedSeq !== undefined && !docSourceChanged) {
                    const seq = changed.appendedSeq;
                    const covered = () => {
                        const thread = snapshot.threads[discussionId];
                        return thread?.summary && thread.summary.messageSeq >= seq && (thread.newestHistorySeq ?? 0) >= seq
                            && thread.messages.some(message => message.seq === seq && message.authorAccountId === options.scope.accountId && message.producerV1 === null);
                    };
                    const pending = pendingPosts.get(discussionId);
                    if (!covered() && pending) await Promise.allSettled(pending);
                    if (epoch !== accessLossEpoch) return;
                    if (covered()) {
                        const thread = snapshot.threads[discussionId]!;
                        const revision = revisions.get(discussionId);
                        if (revision !== undefined && revision > (thread.changeRevision ?? 0)) {
                            updateThread(discussionId, { ...thread, changeRevision: revision });
                            notifySummaryObservers(discussionId);
                        }
                        return;
                    }
                }
                const retained = anchors.map(anchor => ({ anchor, collection: getListSnapshot(anchor) }));
                const retainedSummary = snapshot.threads[discussionId]?.summary;
                const root = retainedSummary?.anchor?.kind === 'doc' ? retainedSummary.firstMessage : undefined;
                if (!await refreshSummary(discussionId, undefined, revisions.get(discussionId), refresh?.snapshotRecovery)) return;
                const row = snapshot.threads[discussionId]?.summary;
                if (!row) return;
                if (readStateOnlyIds?.has(discussionId) && !docArtifactIds?.size) {
                    const operation = captureOperation(discussionId);
                    if (attentionInFlight) await attentionInFlight;
                    if (!isCurrentOperation(operation)) return;
                    const current = snapshot.threads[discussionId]?.summary ?? row;
                    const entry = snapshot.attention.discussions.find(entry => entry.discussion.id === discussionId);
                    if (entry) {
                        const occurrences = entry.occurrences.filter(occurrence => occurrence.type === 'decision'
                            || current.lastReadSeq !== null && occurrence.message.seq > current.lastReadSeq);
                        replaceAttentionDiscussion(discussionId, occurrences.length ? { discussion: current, occurrences } : null);
                    }
                    return;
                }
                // Detail admission alone cannot prove continued Doc-root access.
                // The exact root read withdraws all retained content on refusal.
                if (root) await readExactMessage(discussionId, root.id);
                if (epoch !== accessLossEpoch || snapshot.threads[discussionId]?.summary === null) return;
                const reads: Promise<unknown>[] = [];
                if (mountedThreads.has(discussionId)) reads.push(refreshMessages(discussionId, undefined, root?.id,
                    docSourceChanged && changed ? { seqs: changed.seqs, exactOnly: false } : changed, refresh?.snapshotRecovery));
                else if (changed?.seqs.size) reads.push(refreshChangedRetainedMessages(discussionId, changed, root?.id));
                else if (refresh?.snapshotRecovery && thread?.messages.length) reads.push(
                    readRetainedMessageBatch(discussionId, thread.messages.filter(message => message.id !== root?.id)));
                for (const { anchor, collection } of retained) {
                    const known = [...collection.lists.active.items, ...collection.lists.archived.items].find(item => item.id === discussionId);
                    if (!matchesListAnchor(row, options.scope.accountId, anchor)) continue;
                    const state = isTaskListAnchor(anchor) || row.archivedAt === null ? 'active' : 'archived';
                    const list = collection.lists[state];
                    // A summary can prove archived existence without opening a
                    // disclosure the reader has not requested. Its list remains lazy.
                    if (state === 'archived' && list.status === 'idle') continue;
                    const edge = list.items.at(-1);
                    const beyondLoadedEdge = known && known.latestMessage.createdAt !== row.latestMessage.createdAt
                        && list.nextCursor !== null && edge && (row.latestMessage.createdAt < edge.latestMessage.createdAt
                            || row.latestMessage.createdAt === edge.latestMessage.createdAt && row.id < edge.id);
                    if (!known || beyondLoadedEdge) reads.push(refreshList(state, undefined, anchor, { complete: isDocListAnchor(anchor) }));
                }
                await Promise.all(reads);
            })());
        }
        await Promise.all(work);
        await reconcilePendingIntents(refresh?.reconnected, mutation => {
            const status = mutation?.status;
            return status === 'checking' || status === 'outcome_unknown' || status === 'approval_pending';
        });
    };

    const publishAttention = (incoming: DiscussionRepositoryAttentionSnapshot): void => {
        const previous = snapshot.attention;
        const byId = new Map(previous.discussions.map(entry => [entry.discussion.id, entry]));
        const reconciled = incoming.discussions.map(entry => {
            const previousEntry = byId.get(entry.discussion.id);
            const next = reconcileAttentionEntry(previousEntry, entry);
            const thread = snapshot.threads[entry.discussion.id];
            return next !== previousEntry && thread ? withAnsweredAskedRequests(next, thread.messages) : next;
        });
        const discussions = reconciled.length === previous.discussions.length
            && reconciled.every((entry, index) => entry === previous.discussions[index]) ? previous.discussions : reconciled;
        if (discussions === previous.discussions && incoming.nextCursor === previous.nextCursor
            && incoming.incomplete === previous.incomplete && incoming.status === previous.status && incoming.errorCode === previous.errorCode) return;
        publish({ ...snapshot, attention: { ...incoming, discussions } });
    };

    const readAttentionPages = async (append: boolean, signal?: AbortSignal): Promise<void> => {
        const operation = captureOperation();
        const previous = snapshot.attention;
        const showLoading = append || previous.status !== 'ready';
        if (showLoading) publishAttention({ ...previous, status: 'loading', errorCode: append ? previous.errorCode : null });
        const pages = append ? [...attentionPages] : [];
        const pageCount = append ? 1 : Math.max(1, attentionPages.length);
        let cursor = append ? previous.nextCursor : null;
        for (let index = 0; index < pageCount; index += 1) {
            const outcome = await client.attention(cursor ? { cursor } : {}, signal);
            if (!isCurrentOperation(operation)) return;
            if (signal?.aborted || (outcome.kind === 'failed' && outcome.errorCode === 'canceled')) {
                if (showLoading) publishAttention(previous);
                return;
            }
            if (outcome.kind !== 'succeeded' || outcome.value.serverId !== options.scope.serverId) {
                const code = outcome.kind === 'failed' ? outcome.errorCode : 'discussion_invalid_content';
                if (isHomeAccessLoss(code)) purgeAccessLost(code);
                else publish({ ...snapshot, attention: { ...snapshot.attention, status: statusForFailure(code), errorCode: code } });
                return;
            }
            pages.push(outcome.value);
            cursor = outcome.value.nextCursor;
            if (!cursor) break;
        }
        const byDiscussion = new Map<string, DiscussionAttentionResultV1['discussions'][number]>();
        for (const page of pages) for (const entry of page.discussions) {
            const current = byDiscussion.get(entry.discussion.id);
            byDiscussion.set(entry.discussion.id, current ? { ...entry, occurrences: [...current.occurrences, ...entry.occurrences] } : entry);
        }
        const discussions = [...byDiscussion.values()];
        attentionPages = pages;
        publishAttention({ discussions, nextCursor: cursor,
            incomplete: pages.some(page => page.incomplete), status: 'ready', errorCode: null });
    };
    const startAttentionWindowRead = (append: boolean, signal?: AbortSignal): Promise<void> => {
        const pending = readAttentionPages(append, signal).finally(() => {
            if (attentionInFlight === pending) attentionInFlight = null;
            if (attentionFrontierInFlight === pending) attentionFrontierInFlight = null;
        });
        attentionFrontierInFlight = attentionInFlight = pending;
        return pending;
    };
    const refreshAttention = (signal?: AbortSignal): Promise<void> =>
        attentionInFlight ?? startAttentionWindowRead(false, signal);
    // A change may commit after a pending HTTP read took its snapshot. Share
    // demanded reads, but reread after that snapshot before settling a change.
    const refreshAttentionAfterChange = async (signal?: AbortSignal): Promise<void> => {
        const operation = captureOperation();
        if (attentionInFlight) await attentionInFlight;
        if (isCurrentOperation(operation)) await refreshAttention(signal);
    };

    const replaceAttentionDiscussion = (discussionId: string,
        replacement: DiscussionAttentionResultV1['discussions'][number] | null, incomplete = false): void => {
        const previous = snapshot.attention;
        const current = previous.discussions.find(entry => entry.discussion.id === discussionId);
        if (replacement) replacement = reconcileAttentionEntry(current, replacement);
        const nextIncomplete = previous.incomplete || incomplete;
        if ((replacement === current || replacement === null && current === undefined)
            && nextIncomplete === previous.incomplete && previous.status === 'ready' && previous.errorCode === null) return;
        const discussions = snapshot.attention.discussions.filter(entry => entry.discussion.id !== discussionId);
        if (replacement) {
            const newest = replacement.occurrences[0]!.message;
            const position = discussions.findIndex(entry => {
                const other = entry.occurrences[0]!.message;
                return newest.createdAt > other.createdAt || newest.createdAt === other.createdAt && newest.id > other.id;
            });
            discussions.splice(position < 0 ? discussions.length : position, 0, replacement);
        }
        // Keep page custody coherent for the next older-page demand too.
        attentionPages = attentionPages.map(page => ({ ...page,
            discussions: page.discussions.filter(entry => entry.discussion.id !== discussionId) }));
        if (replacement && attentionPages[0]) attentionPages[0] = { ...attentionPages[0],
            discussions: [replacement, ...attentionPages[0].discussions] };
        publishAttention({ ...snapshot.attention, discussions,
            incomplete: nextIncomplete, status: 'ready', errorCode: null });
    };

    // The global cursor describes the retained occurrence window, not a count
    // of Discussions. Refresh one id inside that window without moving its edge.
    const refreshAttentionDiscussion = (discussionId: string, signal?: AbortSignal): Promise<void> => {
        const preceding = attentionInFlight;
        const frontier = attentionFrontierInFlight;
        const precedingExact = exactAttentionInFlight.get(discussionId);
        const operation = captureOperation(discussionId);
        const read = (async () => {
            if (frontier || precedingExact) await Promise.all([frontier, precedingExact]);
            if (!isCurrentOperation(operation) || signal?.aborted) return;
            const afterCursor = snapshot.attention.nextCursor;
            const entries: DiscussionAttentionResultV1['discussions'][number][] = [];
            let cursor: string | null = null;
            let incomplete = false;
            do {
                const outcome = await client.attention({ discussionId, ...(afterCursor ? { afterCursor } : {}), ...(cursor ? { cursor } : {}) }, signal);
                if (!isCurrentOperation(operation) || signal?.aborted) return;
                if (outcome.kind !== 'succeeded' || outcome.value.serverId !== options.scope.serverId
                    || outcome.value.discussions.some(entry => entry.discussion.id !== discussionId)) {
                    const code = outcome.kind === 'failed' ? outcome.errorCode : 'discussion_invalid_content';
                    if (isExplicitAccessLoss(code)) {
                        purgeDiscussion(discussionId, code);
                        return;
                    }
                    return { kind: 'failed' as const, code };
                }
                entries.push(...outcome.value.discussions);
                incomplete ||= outcome.value.incomplete;
                cursor = outcome.value.nextCursor;
            } while (cursor);
            const occurrences = entries.flatMap(entry => entry.occurrences);
            const first = entries[0];
            const replacement = first && occurrences.length > 0 ? { ...first, occurrences } : null;
            return { kind: 'succeeded' as const, replacement, incomplete };
        })();
        // Reads for different ids share the frontier. Settle in admission order
        // so failure publication and the next older page keep their existing custody.
        const pending = Promise.all([preceding, read]).then(([, result]) => {
            if (!result || !isCurrentOperation(operation) || signal?.aborted) return;
            if (result.kind === 'succeeded') replaceAttentionDiscussion(discussionId, result.replacement, result.incomplete);
            else if (result.code !== 'canceled') publish({ ...snapshot, attention: {
                ...snapshot.attention, status: statusForFailure(result.code), errorCode: result.code } });
        }).finally(() => {
            if (attentionInFlight === pending) attentionInFlight = null;
            if (exactAttentionInFlight.get(discussionId) === pending) exactAttentionInFlight.delete(discussionId);
        });
        exactAttentionInFlight.set(discussionId, pending);
        attentionInFlight = pending;
        return pending;
    };

    const refreshMountedListsAndAttention = async (deliveryPolicyChanged = false): Promise<void> => {
        const epoch = accessLossEpoch;
        const anchors = [...(homeMountReferences > 0 ? [undefined] : []), ...[...mountedAnchors.values()].map(entry => entry.anchor)];
        if (!anchors.some(isMyWorkListScope)) myWorkChangedWhileCovered = true;
        await Promise.all([
            ...anchors.flatMap(anchor => (['active', 'archived'] as const)
                .filter(state => state === 'active' || getListSnapshot(anchor).lists[state].status !== 'idle')
                .map(async state => {
                    if (deliveryPolicyChanged) {
                        await listInFlight.get(listReadKey(state, anchor));
                        if (epoch !== accessLossEpoch || (anchor === undefined
                            ? homeMountReferences === 0 : !mountedAnchors.has(listAnchorKey(anchor)))) return;
                    }
                    await refreshList(state, undefined, anchor, { complete: isDocListAnchor(anchor) });
                })),
            ...(attentionMountReferences > 0 ? [refreshAttentionAfterChange()] : []),
        ]);
    };

    const refreshMountedSnapshot = async (reconnected: boolean): Promise<void> => {
        const epoch = accessLossEpoch;
        await refreshMountedListsAndAttention();
        if (epoch !== accessLossEpoch) return;
        await refreshLoaded([...new Set([...mountedThreads.keys(), ...mountedSummaries.keys()])], new Map(),
            { attentionAlreadyRefreshed: true, myWorkAlreadyRefreshed: true, reconnected, snapshotRecovery: true });
    };

    const hasWaitingReconnect = () => Object.values(snapshot.mutations).some(waitsForDiscussionReconnect);
    const syncChangeWatch = (): void => {
        // An offline send owns the same Home subscription after the last surface closes.
        if (mountReferences === 0 && !hasWaitingReconnect()) {
            mountedWatch?.dispose();
            mountedWatch = null;
            return;
        }
        if (mountedWatch) return;
        mountedWatch = watchMountedDiscussions({ scope: options.scope, address: options.address,
            includeDocSourceChanges: artifactId => artifactId === undefined
                ? attentionMountReferences > 0 || [...mountedAnchors.values()].some(entry => isDocListAnchor(entry.anchor))
                : mountedAnchors.has(listAnchorKey({ anchorDocArtifactId: artifactId })),
            onSnapshotInvalidated: reconnected => { void refreshMountedSnapshot(reconnected); },
            onDeliveryPolicyInvalidated: () => { void refreshMountedListsAndAttention(true); },
            readNotCurrent: () => {
                if (hasWaitingReconnect()) return true;
                const failed = (status: DiscussionRepositoryStatus | undefined) => status === 'offline' || status === 'error';
                if (attentionMountReferences > 0 && failed(snapshot.attention.status)) return true;
                const anchors = [...(homeMountReferences > 0 ? [undefined] : []), ...[...mountedAnchors.values()].map(entry => entry.anchor)];
                if (anchors.some(anchor => failed(getListSnapshot(anchor).lists.active.status)
                    || failed(getListSnapshot(anchor).lists.archived.status))) return true;
                return [...mountedThreads.keys(), ...mountedSummaries.keys()].some(id => failed(snapshot.threads[id]?.status));
            },
            onSettingsInvalidated: discussionId => {
                for (const listener of settingsObservers.get(discussionId) ?? []) listener();
            },
            onInvalidated: (discussionIds, revisions, readStateOnlyIds, docArtifactIds, messageChanges) => {
                void refreshLoaded(discussionIds, revisions, { readStateOnlyIds, docArtifactIds, messageChanges });
            } });
    };

    const readStateRefusal = (discussionId: string, errorCode: string): DiscussionReadStateWriteOutcome => {
        if (isExplicitAccessLoss(errorCode)) purgeDiscussion(discussionId, errorCode);
        return errorCode === 'approval_request_created' || isPermanentReadStateRefusal(errorCode)
            ? { kind: 'stopped', errorCode }
            : { kind: 'retryable', errorCode };
    };

    const resolveAskedRead = async (discussionId: string, seq: number, intent: 'visible' | 'answer',
        operation: ReturnType<typeof captureOperation>, signal?: AbortSignal): Promise<number | DiscussionReadStateWriteOutcome> => {
        const thread = snapshot.threads[discussionId];
        const entry = snapshot.attention.discussions.find(row => row.discussion.id === discussionId);
        const threadSummary = thread?.summary;
        const attentionSummary = entry?.discussion;
        const summary = !attentionSummary || (threadSummary && (
            (threadSummary.lastReadSeq ?? 0) > (attentionSummary.lastReadSeq ?? 0)
            || (threadSummary.lastReadSeq === attentionSummary.lastReadSeq && threadSummary.messageSeq >= attentionSummary.messageSeq)))
            ? threadSummary : attentionSummary;
        const current = summary?.lastReadSeq ?? 0;
        const settled = { kind: 'succeeded' as const, lastReadSeq: current };
        const seen = visibleReadBeyondAsk.get(discussionId) ?? 0;
        const requested = intent === 'answer' ? Math.max(seq, seen) : seq;
        const reachesKnownHead = summary != null && requested <= summary.messageSeq;
        if (requested <= current || (reachesKnownHead && summary?.lastReadSeq != null && summary.unreadMentionCount === 0)) {
            return intent === 'answer' ? settled : seq;
        }
        const accountId = options.scope.accountId;
        const answer = intent === 'answer' ? thread?.messages.find(message => message.seq === seq) : undefined;
        if (intent === 'answer' && !answer) return settled;
        const messages = new Map(entry?.occurrences.map(({ message }) => [message.id, message]));
        for (const message of thread?.messages ?? []) {
            if (message.content !== null || !messages.has(message.id)) messages.set(message.id, message);
        }
        const throughSeq = Math.max(requested, thread?.newestHistorySeq ?? 0);
        const coversInterval = thread?.oldestHistorySeq !== undefined && thread.oldestHistorySeq <= current + 1
            && (thread.newestHistorySeq ?? 0) >= requested;
        if (summary && !coversInterval) {
            // The thread page and the Inbox window can both start after an unread request.
            const knownMentions = [...messages.values()].filter(message => message.seq > current
                && message.seq <= summary.messageSeq && !isOwnDiscussionPost(message, accountId)
                && message.mentionedAccountIds.includes(accountId)).length;
            if (!reachesKnownHead || summary.unreadMentionCount > knownMentions) {
                for (let afterSeq = current; afterSeq < throughSeq;) {
                    const page = await client.read(discussionId, { afterSeq, throughSeq }, signal);
                    if (!isCurrentOperation(operation)) return { kind: 'stopped', errorCode: 'discussion_read_denied' };
                    if (page.kind !== 'succeeded') return readStateRefusal(discussionId,
                        page.kind === 'failed' ? page.errorCode : page.kind);
                    for (const message of page.value.messages) {
                        if (message.content !== null || !messages.has(message.id)) messages.set(message.id, message);
                    }
                    const next = page.value.messages.at(-1)?.seq ?? afterSeq;
                    if (next <= afterSeq || next >= page.value.messageSeq) break;
                    afterSeq = next;
                }
            }
        }
        const unread = [...messages.values()].filter(message => message.seq > current && !isOwnDiscussionPost(message, accountId));
        const requests = unread.filter(message => readOpenedAskedRequest(message, accountId));
        const answered = discussionAskedReplies([...messages.values()], accountId);
        if (answer && !requests.some(request => request.seq < answer.seq && answered(request))) return settled;
        let target = answer ? (visibleReadBeyondAsk.get(discussionId) ?? 0) : seq;
        let firstUnanswered = Infinity;
        for (const request of requests) {
            // The final answer can clear the way through an earlier, out-of-order answer too.
            if (answered(request)) {
                if (answer) target = Math.max(target, request.seq);
            } else {
                firstUnanswered = Math.min(firstUnanswered, request.seq);
            }
        }
        target = Math.min(target, firstUnanswered - 1);
        for (const message of unread) {
            if (message.content === null && message.mentionedAccountIds.includes(accountId)) {
                target = Math.min(target, message.seq - 1);
            }
        }
        if (intent === 'visible' && target < seq) {
            visibleReadBeyondAsk.set(discussionId, Math.max(visibleReadBeyondAsk.get(discussionId) ?? 0, seq));
        }
        return target <= current ? settled : target;
    };

    const repository = {
        scope: options.scope,
        getSnapshot: (): DiscussionRepositorySnapshot => snapshot,
        getListSnapshot,
        getDocListSnapshot,
        subscribeDoc(artifactId: string, listener: () => void): () => void {
            let doc = observedDocs.get(artifactId);
            if (!doc) {
                doc = { members: new Set(getDocListSnapshot(artifactId).items.map(row => row.id)), listeners: new Set() };
                observedDocs.set(artifactId, doc);
            }
            doc.listeners.add(listener);
            return () => {
                doc.listeners.delete(listener);
                pendingDocNotifications.delete(listener);
                if (!doc.listeners.size) observedDocs.delete(artifactId);
            };
        },
        subscribe(listener: () => void) { listeners.add(listener); return () => listeners.delete(listener); },
        /** Share the settled window only while attention demand has stayed mounted. */
        acquireAttention(): () => void {
            const cold = attentionDemand === null;
            const demand = attentionDemand ??= new AbortController();
            const unmount = repository.mount({ attention: true });
            if (cold || snapshot.attention.status !== 'ready' || snapshot.attention.incomplete || !attentionPages.length) {
                fireAndForget((async () => {
                    // A previous mount may still be settling its cancellation.
                    if (demandRead?.signal.aborted && attentionInFlight) await attentionInFlight;
                    if (demand.signal.aborted) return;
                    if (attentionInFlight) return await attentionInFlight;
                    demandRead = demand;
                    try { await refreshAttention(demand.signal); }
                    finally { if (demandRead === demand) demandRead = null; }
                })(), { tag: 'Inbox.discussions.refresh' });
            }
            return () => {
                unmount();
                if (attentionDemand !== demand || attentionMountReferences !== 0) return;
                attentionDemand = null;
                demand.abort();
            };
        },
        /** Plugin observations borrow canonical summary custody, never a second loader. */
        async readSummaryObservation(discussionId: string, signal?: AbortSignal): Promise<DiscussionClientOutcome<Readonly<{ discussionId: string; revision: number }>>> {
            const operation = captureOperation(discussionId);
            if (signal?.aborted) return { kind: 'failed', errorCode: 'canceled' };
            const pending = summaryInFlight.get(discussionId);
            if (pending) await pending;
            else {
                const thread = snapshot.threads[discussionId];
                // Mounted demand receives push freshness. A new unobserved read
                // or an explicit retry after a transport refusal needs a fresh
                // canonical read; concurrent consumers join its in-flight owner.
                const observed = mountedThreads.has(discussionId) || mountedSummaries.has(discussionId);
                if (!observed || !thread?.summary && !thread?.errorCode
                    || thread?.errorCode && !isExplicitAccessLoss(thread.errorCode)) await refreshSummary(discussionId);
            }
            if (!isCurrentOperation(operation)) return { kind: 'failed', errorCode: snapshot.threads[discussionId]?.errorCode ?? 'discussion_read_denied' };
            if (signal?.aborted) return { kind: 'failed', errorCode: 'canceled' };
            const thread = snapshot.threads[discussionId];
            return thread?.summary && !thread.errorCode
                ? { kind: 'succeeded', value: { discussionId, revision: thread.changeRevision ?? 0 } }
                : { kind: 'failed', errorCode: thread?.errorCode ?? 'discussion_not_found' };
        },
        subscribeSummaryObservation(discussionId: string, listener: (messageSeqs?: readonly number[]) => void) {
            const observers = summaryObservers.get(discussionId) ?? new Set<typeof listener>();
            summaryObservers.set(discussionId, observers);
            observers.add(listener);
            return () => { observers.delete(listener); if (!observers.size) summaryObservers.delete(discussionId); };
        },
        subscribeSettingsChanges(discussionId: string, listener: () => void) {
            const observers = settingsObservers.get(discussionId) ?? new Set<() => void>();
            settingsObservers.set(discussionId, observers);
            observers.add(listener);
            return () => { observers.delete(listener); if (!observers.size) settingsObservers.delete(discussionId); };
        },
        /** Dependent private reads share the resource's existing currentness and access-loss owner. */
        captureReadOperation(discussionId: string) {
            const operation = captureOperation(discussionId);
            return {
                isCurrent: () => isCurrentOperation(operation),
                observeFailure(errorCode: string) {
                    if (!isCurrentOperation(operation)) return;
                    if (isExplicitAccessLoss(errorCode)) {
                        purgeDiscussion(discussionId, errorCode);
                        return;
                    }
                    const summary = snapshot.threads[discussionId]?.summary;
                    if (summary) invalidateMutationKeyContext(discussionId, summary, errorCode);
                },
            };
        },
        /** Existing access epochs, not message arrivals, identify an admitted read lifetime. */
        getReadCurrentnessKey(discussionId: string) {
            return `${accessLossEpoch}:${resourceEpochs.get(discussionId) ?? 0}`;
        },
        setClient(nextClient: DiscussionRepositoryClient) { client = nextClient; },
        refreshList,
        refreshDocList: (artifactId: string, signal?: AbortSignal) => refreshList('active', signal, { anchorDocArtifactId: artifactId }, { complete: true }),
        readList,
        refreshAttention,
        async loadMoreAttention(signal?: AbortSignal) {
            while (attentionInFlight) await attentionInFlight;
            if (!snapshot.attention.nextCursor) return;
            return startAttentionWindowRead(true, signal);
        },
        loadMoreList,
        loadCompleteList,
        refreshSummary,
        refreshSummaries,
        refreshAnchoredList(anchorSessionId: string, state: 'active' | 'archived', signal?: AbortSignal) { return refreshList(state, signal, anchorSessionId); },
        loadMoreAnchoredList(anchorSessionId: string, state: 'active' | 'archived', signal?: AbortSignal) { return loadMoreList(state, signal, anchorSessionId); },
        refreshDiscussion,
        /** Reopen one committed message in its own Home without acquiring unrelated history. */
        async openMessage(ref: DiscussionMessageRefV1, signal?: AbortSignal): Promise<DiscussionOpenedMessageV1 | null> {
            if (ref.discussion.serverId !== options.address.serverId) return null;
            const discussionId = ref.discussion.discussionId;
            if (!await refreshSummary(discussionId, signal)) return null;
            return readExactMessage(discussionId, ref.messageId, signal);
        },
        /** Apply an admitted removal to a message already held by this Account's projection. */
        recordAttachmentRemoval(discussionId: string, messageId: string, removal: DiscussionAttachmentRemovedV1): void {
            const thread = snapshot.threads[discussionId];
            const message = thread?.messages.find(row => row.id === messageId);
            if (!thread || !message) return;
            const messages = mergeDiscussionMessages(thread.messages, [{ ...message, removedAttachments: [removal] }]);
            updateThread(discussionId, { ...thread, messages });
        },
        refreshMessages: (discussionId: string, signal?: AbortSignal, refreshedRootId?: string, changedMessageSeqs?: ReadonlySet<number>) =>
            refreshMessages(discussionId, signal, refreshedRootId,
                changedMessageSeqs ? { seqs: changedMessageSeqs, exactOnly: false } : undefined).then(() => undefined),
        loadOlderMessages,
        loadNewerMessages,
        create(input: Omit<CreateIntent, 'kind'>, signal?: AbortSignal): Promise<DiscussionRepositoryMutationOutcome<DiscussionCreateResultV1>> {
            return executeCreate({ kind: 'create', ...input }, signal);
        },
        post(input: Omit<PostIntent, 'kind'>, signal?: AbortSignal, options?: Readonly<{ waitForObservation: boolean }>):
            Promise<DiscussionRepositoryMutationOutcome<DiscussionPostResultV1>> {
            return executePost({ kind: 'post', ...input }, signal, options?.waitForObservation);
        },
        async passOnGuestComment(prepared: DiscussionGuestPassOnSubmission): Promise<{ ok: true } | { ok: false; errorCode: string }> {
            if (!areServerProfileIdentifiersEquivalent(options.scope.serverId, prepared.serverId)) {
                return { ok: false, errorCode: 'discussion_guest_pass_on_different_home' };
            }
            const { request, source } = prepared;
            const operation = captureOperation(request.discussionId);
            const outcome = await client.post({ ...request, guestPassOnSource: source }, undefined, readMutationKeyContext(request.discussionId));
            if (!isCurrentOperation(operation)) return { ok: false, errorCode: 'discussion_read_denied' };
            if (outcome.kind === 'failed') return { ok: false, errorCode: outcome.errorCode };
            if (outcome.kind !== 'succeeded') return { ok: false, errorCode: 'outcome_unknown' };
            completePost(request, outcome.value);
            return { ok: true };
        },
        /** A short answer that never stood in the composer: no draft to keep; the same `localId` asks for the same post again. */
        async reply(input: Pick<PostIntent, 'discussionId' | 'localId' | 'content' | 'replyTarget'>
            & Readonly<{ sessionAnswer?: Omit<DiscussionSessionAnswerV1, 'serverId'> }>, signal?: AbortSignal): Promise<DiscussionRepositoryMutationOutcome<DiscussionPostResultV1>> {
            const operation = captureOperation(input.discussionId);
            const outcome = await client.post({ ...input, publicReviewLink: snapshot.threads[input.discussionId]?.summary?.publicReviewLinkV1 },
                signal, readMutationKeyContext(input.discussionId));
            if (!isCurrentOperation(operation)) return { kind: 'failed', errorCode: 'discussion_read_denied' };
            if (outcome.kind === 'succeeded') completePost(input, outcome.value);
            else if (outcome.kind === 'failed') {
                if (outcome.errorCode === 'outcome_unknown' || isDiscussionHomeOffline(outcome.errorCode)) return { kind: 'checking' };
                if (isExplicitAccessLoss(outcome.errorCode)) purgeDiscussion(input.discussionId, outcome.errorCode);
            }
            return outcome;
        },
        readOwnPost(discussionId: string, localId: string): DiscussionOpenedMessageV1 | undefined {
            return findOwnMessage(snapshot.threads[discussionId]?.messages ?? [], localId);
        },
        /** Release an old question's local retry when Start replaces its reviewed inputs. */
        supersedePost(discussionId: string, localId: string) {
            const mutation = snapshot.mutations[localId];
            if (mutation?.kind !== 'post' || mutation.discussionId !== discussionId
                || (mutation.status !== 'checking' && mutation.status !== 'outcome_unknown' && mutation.status !== 'observed_success')) return;
            if (mutation.draftSubmission && mutation.status !== 'observed_success') {
                const { scope, address } = mutation.draftSubmission;
                releaseDiscussionDraftSubmission({ scope, address, localId });
            }
            updateMutation(localId, null);
            intents.delete(localId);
        },
        canRetryDelivery(message: DiscussionOpenedMessageV1,
            roster?: Readonly<{ participants: readonly DiscussionParticipantsListResponseV1['participants'][number][] }> | null): boolean {
            return canReplayDelivery(message) && (message.participantDeliveryV1?.some(delivery => delivery.disposition === 'pending'
                || (delivery.disposition === 'held' && roster?.participants.some(row =>
                    readInviterCrewSessionId(row) === delivery.participantSessionId))) ?? false);
        },
        /** Replay the author's committed Post Action; never allocate a second ask or disturb the draft. */
        async retryDelivery(discussionId: string, messageId: string, signal?: AbortSignal): Promise<DiscussionPostOutcome> {
            const message = snapshot.threads[discussionId]?.messages.find(message => message.id === messageId);
            if (!canReplayDelivery(message)) return { kind: 'failed', errorCode: 'discussion_read_denied' };
            const operation = captureOperation(discussionId);
            const unsettledSessionIds = message.participantDeliveryV1?.flatMap(delivery =>
                delivery.disposition === 'failed' ? [] : [delivery.participantSessionId]);
            const outcome = await client.post({ discussionId, localId: message.localId, content: message.content,
                mentionedAccountIds: message.mentionedAccountIds, replyTarget: message.replyTarget }, signal, undefined, unsettledSessionIds);
            if (!isCurrentOperation(operation)) return { kind: 'failed', errorCode: 'discussion_read_denied' };
            if (outcome.kind === 'succeeded') {
                const retained = snapshot.threads[discussionId] ?? emptyThread();
                updateThread(discussionId, { ...retained, messages: mergeDiscussionMessages(retained.messages, [outcome.value.message]),
                    messageSeq: Math.max(retained.messageSeq, outcome.value.messageSeq) });
            }
            return outcome;
        },
        /**
         * One reaction change on a committed message. The server answers with that message's settled fact set, which
         * replaces the retained one. The client opens context on demand when the thread has none.
         */
        async mutateReaction(discussionId: string, messageId: string,
            change: Parameters<DiscussionRepositoryClient['mutateReaction']>[2], signal?: AbortSignal):
            ReturnType<DiscussionRepositoryClient['mutateReaction']> {
            const operation = captureOperation(discussionId);
            const threadAtWriteStart = snapshot.threads[discussionId];
            const context = threadAtWriteStart?.summary ?? undefined;
            const writeStart = ++reactionOrder;
            const outcome = await client.mutateReaction(context ?? discussionId, messageId, change, signal);
            if (!isCurrentOperation(operation)) return { kind: 'failed', errorCode: 'discussion_read_denied' } as const;
            if (outcome.kind === 'failed') invalidateMutationKeyContext(discussionId, context, outcome.errorCode);
            if (outcome.kind !== 'succeeded') return outcome;
            const retained = snapshot.threads[discussionId];
            const current = retained?.messages.find(row => row.id === messageId);
            if (retained && current) {
                if ((messageObservations.get(current.messageRef)?.order ?? 0) > writeStart) {
                    // A read settled during the write, possibly confirming an empty set.
                    // Read again only when those facts and the save disagree.
                    const observed = current.reactions ?? [];
                    if (retainDeep(observed, outcome.value) !== observed) await readExactMessage(discussionId, messageId, signal);
                } else {
                    const reactions = retainDeep(current.reactions, outcome.value);
                    messageObservations.set(current.messageRef, { order: ++reactionOrder, writeStart });
                    updateThread(discussionId, { ...retained, messages: mergeDiscussionMessages(retained.messages, [{ ...current, reactions }]) });
                }
            }
            if (!isCurrentOperation(operation)) return { kind: 'failed', errorCode: 'discussion_read_denied' };
            const settled = snapshot.threads[discussionId]?.messages.find(row => row.id === messageId);
            return settled ? { ...outcome, value: settled.reactions ?? [] } : outcome;
        },
        retry,
        inviteMissingAndRetry,
        shareMissingReaders: (discussionId: string, missing: readonly string[], signal?: AbortSignal): ReturnType<typeof grantMissingDiscussionReaders> =>
            grantMissingDiscussionReaders(discussionId, missing, 'view', signal),
        adoptPendingIntent,
        acknowledgeObservedSuccess(localId: string) {
            if (snapshot.mutations[localId]?.status !== 'observed_success') return false;
            updateMutation(localId, null);
            intents.delete(localId);
            return true;
        },
        /**
         * Drops a settled failure together with its retry identity. The draft
         * owner restores the refused text if the editor is still empty.
         */
        dismissFailure(localId: string) {
            const mutation = snapshot.mutations[localId];
            if (mutation?.status !== 'failed') return false;
            if (mutation.kind === 'create') releaseDiscussionDraftSubmission({ ...mutation.draftSubmission, localId });
            updateMutation(localId, null);
            intents.delete(localId);
            return true;
        },
        async rename(discussionId: string, title: string, signal?: AbortSignal): Promise<DiscussionClientOutcome<DiscussionDetailsResultV1>> {
            const operationEpoch = captureOperation(discussionId);
            const context = readMutationKeyContext(discussionId);
            const outcome = await client.rename(discussionId, title, signal, context);
            if (outcome.kind === 'failed' && isCurrentOperation(operationEpoch)) invalidateMutationKeyContext(discussionId, context, outcome.errorCode);
            return applyLifecycleOutcome(discussionId, outcome, operationEpoch);
        },
        async archive(discussionId: string, signal?: AbortSignal): Promise<DiscussionClientOutcome<DiscussionDetailsResultV1>> {
            const operationEpoch = captureOperation(discussionId);
            const response = await client.archive(discussionId, signal);
            return batchPublications(() => {
                const outcome = applyLifecycleOutcome(discussionId, response, operationEpoch);
                if (outcome.kind === 'succeeded') {
                    visibleReadBeyondAsk.delete(discussionId);
                    if (snapshot.attention.discussions.some(entry => entry.discussion.id === discussionId)) replaceAttentionDiscussion(discussionId, null);
                }
                return outcome;
            });
        },
        async restore(discussionId: string, signal?: AbortSignal): Promise<DiscussionClientOutcome<DiscussionDetailsResultV1>> {
            const operationEpoch = captureOperation(discussionId);
            return applyLifecycleOutcome(discussionId, await client.restore(discussionId, signal), operationEpoch);
        },
        participants: (discussionId: string, signal?: AbortSignal, includeAudience?: true, reviewedAudience?: string): DiscussionRepositoryAccessResult<'participants'> =>
            applyAccessOutcome(discussionId, () => client.participants(discussionId, signal, includeAudience, reviewedAudience), signal, false),
        getSettings: (discussionId: string, signal?: AbortSignal): DiscussionRepositoryAccessResult<'getSettings'> =>
            applyAccessOutcome(discussionId, () => client.getSettings(discussionId, signal), signal, false),
        setSettings: (discussionId: string, settings: Parameters<DiscussionRepositoryClient['setSettings']>[1], signal?: AbortSignal): DiscussionRepositoryAccessResult<'setSettings'> =>
            applyAccessOutcome(discussionId, () => client.setSettings(discussionId, settings, signal), signal, false),
        setParticipantPolicy: (input: Parameters<DiscussionRepositoryClient['setParticipantPolicy']>[0], signal?: AbortSignal): DiscussionRepositoryAccessResult<'setParticipantPolicy'> =>
            applyAccessOutcome(input.discussionId, () => client.setParticipantPolicy(input, signal), signal),
        listGrants: (discussionId: string, signal?: AbortSignal): DiscussionRepositoryAccessResult<'listGrants'> =>
            applyAccessOutcome(discussionId, () => client.listGrants(discussionId, signal), signal, false),
        invite: (input: Parameters<DiscussionRepositoryClient['invite']>[0], signal?: AbortSignal): DiscussionRepositoryAccessResult<'invite'> =>
            applyAccessOutcome(input.discussionId, () => client.invite(input, signal), signal, 'invitation'),
        inviteExecutableParticipant: (input: Parameters<DiscussionRepositoryClient['inviteExecutableParticipant']>[0], signal?: AbortSignal): DiscussionRepositoryAccessResult<'inviteExecutableParticipant'> =>
            applyAccessOutcome(input.discussionId, () => client.inviteExecutableParticipant(input, signal), signal, 'invitation'),
        removeParticipant: (input: Parameters<DiscussionRepositoryClient['removeParticipant']>[0], signal?: AbortSignal): DiscussionRepositoryAccessResult<'removeParticipant'> =>
            applyAccessOutcome(input.discussionId, () => client.removeParticipant(input, signal), signal),
        leave: (discussionId: string, signal?: AbortSignal): DiscussionRepositoryAccessResult<'leave'> =>
            applyAccessOutcome(discussionId, () => client.leave(discussionId, signal), signal),
        transferOwner: (input: Parameters<DiscussionRepositoryClient['transferOwner']>[0], signal?: AbortSignal): DiscussionRepositoryAccessResult<'transferOwner'> =>
            applyAccessOutcome(input.discussionId, () => client.transferOwner(input, signal), signal),
        setGrant: (input: Parameters<DiscussionRepositoryClient['setGrant']>[0], signal?: AbortSignal): DiscussionRepositoryAccessResult<'setGrant'> =>
            applyAccessOutcome(input.discussionId, () => client.setGrant(input, signal), signal),
        removeGrant: (input: Parameters<DiscussionRepositoryClient['removeGrant']>[0], signal?: AbortSignal): DiscussionRepositoryAccessResult<'removeGrant'> =>
            applyAccessOutcome(input.discussionId, () => client.removeGrant(input, signal), signal),
        async setReadState(discussionId: string, lastReadSeq: number, signal?: AbortSignal,
            intent: 'visible' | 'explicit' | 'answer' = 'visible'): Promise<DiscussionReadStateWriteOutcome> {
            const operationEpoch = captureOperation(discussionId);
            if (intent !== 'explicit') {
                const resolution = await resolveAskedRead(discussionId, lastReadSeq, intent, operationEpoch, signal);
                if (typeof resolution !== 'number') return resolution;
                if (!isCurrentOperation(operationEpoch)) return { kind: 'stopped', errorCode: 'discussion_read_denied' };
                lastReadSeq = resolution;
            }
            const outcome = await client.readState(discussionId, lastReadSeq, signal);
            if (!isCurrentOperation(operationEpoch)) {
                return { kind: 'stopped', errorCode: 'discussion_read_denied' };
            }
            if (outcome.kind === 'succeeded') {
                const confirmedCursor = outcome.value.cursor.lastReadSeq;
                if ((visibleReadBeyondAsk.get(discussionId) ?? 0) <= confirmedCursor) visibleReadBeyondAsk.delete(discussionId);
                const attention = snapshot.attention;
                const retained = attentionMountReferences > 0 && outcome.value.cursor.didChange === false
                    && attention.status === 'ready' && !attention.incomplete && !attentionFrontierInFlight
                    && !exactAttentionInFlight.has(discussionId)
                    ? attention.discussions.find(entry => entry.discussion.id === discussionId) : undefined;
                const alreadyCurrent = retained?.discussion.lastReadSeq === confirmedCursor
                    && retained.occurrences.every(occurrence => occurrence.type === 'decision' || occurrence.message.seq > confirmedCursor);
                if (attentionMountReferences > 0 && !alreadyCurrent) await refreshAttentionDiscussion(discussionId, signal);
                return { kind: 'succeeded', lastReadSeq: confirmedCursor };
            }
            return readStateRefusal(discussionId, outcome.kind === 'failed' ? outcome.errorCode : outcome.kind);
        },
        mount(input?: Readonly<{ anchorTask?: TriageEntryRefV1; anchorSessionId?: string; anchorDocArtifactId?: string; publicReviewArtifactId?: string; commentsOnItems?: true; scope?: 'myWork'; discussionId?: string; projection?: 'summary'; attention?: boolean }>) {
            const reopenedWithWaitingIntent = mountReferences === 0 && mountedWatch !== null;
            mountReferences += 1;
            const anchor: ListAnchor | undefined = input?.anchorTask ? { anchorTask: input.anchorTask }
                : input?.anchorDocArtifactId !== undefined ? { anchorDocArtifactId: input.anchorDocArtifactId }
                : input?.publicReviewArtifactId !== undefined ? { publicReviewArtifactId: input.publicReviewArtifactId }
                : input?.commentsOnItems ? ITEM_COMMENTS_DISCUSSION_LIST_SCOPE
                    : input?.scope === 'myWork' ? MY_WORK_DISCUSSION_LIST_SCOPE : input?.anchorSessionId;
            const threadId = input?.discussionId;
            const threadMounts = input?.projection === 'summary' ? mountedSummaries : mountedThreads;
            if (input?.attention) attentionMountReferences += 1;
            else if (threadId !== undefined) threadMounts.set(threadId, (threadMounts.get(threadId) ?? 0) + 1);
            else if (anchor === undefined) homeMountReferences += 1;
            else { const key = listAnchorKey(anchor); mountedAnchors.set(key, { anchor, count: (mountedAnchors.get(key)?.count ?? 0) + 1 }); }
            if (isMyWorkListScope(anchor) && myWorkChangedWhileCovered) void refreshMyWork();
            syncChangeWatch();
            if (reopenedWithWaitingIntent) void reconcilePendingIntents(true, waitsForDiscussionReconnect);
            const watch = mountedWatch;
            let released = false;
            return () => {
                if (released || mountedWatch !== watch) return;
                released = true;
                mountReferences -= 1;
                if (input?.attention) attentionMountReferences -= 1;
                else if (threadId !== undefined) {
                    const remaining = (threadMounts.get(threadId) ?? 1) - 1;
                    if (remaining > 0) threadMounts.set(threadId, remaining);
                    else threadMounts.delete(threadId);
                }
                else if (anchor === undefined) homeMountReferences -= 1;
                else {
                    const key = listAnchorKey(anchor);
                    const remaining = (mountedAnchors.get(key)?.count ?? 1) - 1;
                    if (remaining > 0) mountedAnchors.set(key, { anchor, count: remaining });
                    else mountedAnchors.delete(key);
                }
                if (mountReferences === 0) syncChangeWatch();
            };
        },
        isMounted: () => mountReferences > 0,
        clear() {
            accessLossEpoch += 1;
            mountedWatch?.dispose();
            mountedWatch = null;
            mountReferences = 0;
            homeMountReferences = 0;
            attentionMountReferences = 0;
            attentionDemand?.abort();
            attentionDemand = null;
            demandRead = null;
            attentionPages = [];
            attentionInFlight = null;
            attentionFrontierInFlight = null;
            exactAttentionInFlight.clear();
            listInFlight.clear();
            summaryInFlight.clear();
            mountedAnchors.clear();
            mountedThreads.clear();
            mountedSummaries.clear();
            listPages.active = [];
            listPages.archived = [];
            anchorPages.clear();
            resourceEpochs.clear();
            visibleReadBeyondAsk.clear();
            intents.clear();
            publish({ address: options.address, lists: { active: EMPTY_LIST, archived: EMPTY_LIST }, archivedExistence: 'unknown',
                attention: EMPTY_ATTENTION, anchors: {}, threads: {}, mutations: {} }, { resetDocs: true });
            for (const id of summaryObservers.keys()) notifySummaryObservers(id);
        },
    };
    return repository;
}

export type DiscussionRepository = ReturnType<typeof createDiscussionRepository>;
