import * as React from 'react';
import { useShallow } from 'zustand/react/shallow';
import { retainKeyedRows } from '@/sync/domains/state/structuralSharing';
import type { ActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import { readActionFailureEnvelope } from '@happier-dev/protocol/actions/executor/actionFailureEnvelope';
import { TRIAGE_SOURCES_TARGET_PLUGIN_ID_V1 } from '@happier-dev/triage-protocol/v1';

import { readReviewRunActionPayload } from '@happier-dev/protocol/actions/executor/executionRuns';
import { REVIEW_APPLY_ACTION_ID_V1, REVIEW_FOLLOW_UP_ACTION_ID_V1, SESSION_OPEN_ACTION_ID_V1, WORKFLOW_RUN_GET_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { ReviewFollowUpFailureCodeSchema } from '@happier-dev/protocol/execution/runs/index';
import { isExecutionRunActive } from '@happier-dev/protocol/execution/runs/responseSchemas';
import type { ReviewFindingsV2 } from '@happier-dev/protocol/messages/structured/reviewFindingsV2';
import type { ReviewQuestion } from '@happier-dev/protocol/reviews/ReviewQuestion';
import type { PluginUiNewSessionSeedV1 } from '@happier-dev/protocol/plugins/ui';
import { isReviewFindingFixedV1, wasFixedReviewFindingFoundAgainV1, readReviewFindingFixCommitV1, REVIEW_COMMENT_TERMINAL_DECISION_STATES_V1, type ReviewTriageStatus } from '@happier-dev/protocol/reviews/reviewTriageStatus';
import { ReviewCommentListResponseV1Schema } from '@happier-dev/protocol/reviews/comments/actions';
import { readReviewFindingFixCheckV1, type ReviewCommentV1 } from '@happier-dev/protocol/reviews/comments/v1';
import { REVIEW_APPLY_FINDINGS_CHANGED_V1, ReviewApplyFindingsChangedDetailsV1Schema,
    ReviewFindingsApplyResultV1Schema } from '@happier-dev/protocol/reviews/reviewApplyV1';
import { projectSessionSpawnNewActionResultV1, projectSessionSpawnNewRefusalFailureV1 } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewResultV1';
import type { ReviewArtifactV1 } from '@happier-dev/protocol/reviews/reviewArtifactV1';
import { decodeLegacyReviewStartInput, ReviewStartInputSchema } from '@happier-dev/protocol/reviews/reviewStart';
import { WorkflowRunGetResultV1Schema } from '@happier-dev/protocol/workflows/actionsV1';
import { formatCodeCommitShortOid } from '@/components/projects/files/code/codeEntryHistoryPresentation';
import { describeReviewFixesSoFar, reviewHandoverRecord, newReviewStartAttempt, readReviewStartFailure, settleReviewStartAttempt, type ReviewHandover, type ReviewStartAttempt } from '../handover/reviewHandover';
import { readSessionComposerMessageAdmission } from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';
import { SESSION_INPUT_PENDING_CODE } from '@/sync/runtime/orchestration/serverScopedRpc/serverScopedSessionSendMessage';
import { isReviewFindingFoundAgainReplyV1, projectReviewFindingRoundStatusV1, readReviewFindingRevisedBodyV1, reviewFindingFoundAgainReasonV1,
    type ReviewFindingRoundContextV1 } from '@happier-dev/protocol/reviews/comments/findingIdentity';

import { findPendingNewSessionFirstTurnBySource, projectSettledNewSessionFirstTurn } from '@/components/sessions/new/navigation/presentCreatedNewSession';
import { isAnotherAccountsUnsentMessage, isRetryableNewSessionFirstTurn, type RetryableNewSessionFirstTurn } from '@/components/sessions/pending/pendingMessageVisualState';
import { resendNewSessionFirstTurn } from '@/components/sessions/pending/resendNewSessionFirstTurn';
import { requireActionSuccess } from '@/sync/ops/actions/actionResult';
import { joinPendingSessionSpawn } from '@/sync/ops/actions/sessionSpawnNewAction';
import { selectSessionRunActionOwner } from '@/components/sessions/shell/sessionViewStableSession';
import { createReviewCommentReplyMutationId, readOwnReviewFindingDecisionUndo } from '@/sync/domains/reviews/comments/reviewRunComments';
import { useStorage } from '@/sync/domains/state/storage';
import { loadPendingOutboxForSession } from '@/sync/domains/state/pendingOutboxPersistence';
import { resolveSessionListHomeSubscriptionKeys } from '@/sync/domains/session/listing/sessionListRowStateLookup';
import { useMountedActionExecution } from '@/components/approvals/useMountedActionExecution';
import type { ReviewFindingDecision } from '@/components/sessions/reviews/findings/ReviewFindingRow';
import { readReviewFindingDecision } from '@/components/sessions/reviews/findings/reviewFindingComment';
import type { ReviewFindingAskContext, ReviewFindingPendingQuestion, ReviewFindingThreadEntryView } from '@/components/sessions/reviews/findings/ReviewFindingThread';
import type { ReviewFollowUpRecipient } from '@/components/sessions/reviews/findings/ReviewFollowUpComposer';
import {
    formatReviewerSet, mergeReviewFindings, sortReviewFindingRows,
    type ReviewFindingRowModel, type ReviewFindingSource, type ReviewMember,
} from '@/components/sessions/reviews/findings/reviewFindingsMerge';
import { describeReviewFollowUpFailure, type ReviewFollowUpAvailability } from '@/components/sessions/reviews/findings/reviewFollowUpAvailability';
import type { ServerAccountScope, ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { t } from '@/text';
import { fireAndForget } from '@/utils/system/fireAndForget';
import { isFailureOfHomeItself, isFailureToReachHome, isUncausedFailureCode, resolveActionExecutionErrorMessage } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
import { buildProjectNewSessionSeed } from '@/components/projects/detail/projectRouteState';
import { readPluginNewSessionSeedV1 } from '@/components/sessions/new/newSessionSeedComposer';
import { resolveServerScopedMachine } from '@/sync/domains/machines/resolveServerScopedMachine';
import { filterVisibleMachines } from '@/sync/domains/machines/resolveServerScopedMachines';
import { getStorage } from '@/sync/domains/state/storageStore';
import { openSessionAuthoringAction } from '@/sync/ops/actions/sessionAuthoringActions';
import { openSessionAuthoringSeed } from '@/sync/ops/actions/openSessionAuthoringSeed';
import { reserveClipboardTextFromUi } from '@/utils/ui/clipboard';
import { buildReviewFindingTaskDraft, isOpenReviewFinding, projectReviewFindingRoots, projectReviewFindingThreadComments, readReviewFindingStanding } from './reviewFindingRoots';
import type { FindingReviewers } from '../detail/useFindingReviewers';
import { useReviewQuestionRuns } from '../detail/useReviewQuestionRuns';
import { reviewRosterOf, reviewRoundReviewerIdentity, reviewRoundReviewerName } from '../reviewRoundReviewers';
export { projectReviewFindingRoots } from './reviewFindingRoots';
import type { ReviewFindingBulkDecisionResult } from '@/sync/domains/reviews/comments/reviewRunComments';

export type ReviewFindingsMember = ReviewMember & Readonly<{
    /** Review content can have multiple producers within one Workflow Run. */
    reviewerContentKey?: string;
    /** The producing Session, when admitted for reviewer follow-up. */
    sessionId: string | null;
    /** Where the reviewer ran: a reviewer without a Session is reached there. */
    machineId?: string | null;
    followUp: ReviewFollowUpAvailability;
    threadRefsByFindingId: Readonly<Record<string, readonly string[]>>;
    questions: readonly ReviewQuestion[];
    assumptions: readonly ReviewFindingsV2['assumptions'][number][];
}>;

const NO_PENDING: Readonly<Record<string, ReviewTriageStatus>> = Object.freeze({});
const EMPTY_THREAD: readonly ReviewFindingThreadEntryView[] = Object.freeze([]);
const EMPTY_COMMENTS: readonly ReviewCommentV1[] = Object.freeze([]);

export type ReviewFindingDecisionTarget = Readonly<{ comment: ReviewCommentV1; runId?: string }>;

/** Tasks stores canonical comment references, never an engine's local finding id or body. */
function taskOriginOf(comments: readonly ReviewCommentV1[]) {
    const reviewId = comments[0]?.reviewId;
    return reviewId && comments.every(comment => comment.reviewId === reviewId)
        ? { reviewId, findingIds: [...new Set(comments.map(comment => comment.id))] }
        : null;
}

function sourceDecision(source: ReviewFindingSource, pending: Readonly<Record<string, ReviewTriageStatus>>): ReviewFindingDecision | 'undecided' {
    if (!source.comment) return 'undecided';
    return readReviewFindingDecision(source.comment.reviewTriageStatus, source.comment.state, pending[source.comment.id]);
}

/** A merged row's decision is its sources' decision when they agree; otherwise none is shown. */
function rowDecision(row: ReviewFindingRowModel, pending: Readonly<Record<string, ReviewTriageStatus>>): ReviewFindingDecision | 'undecided' {
    const decided = row.sources.filter((source) => source.comment !== null);
    if (decided.length === 0) return 'undecided';
    const first = sourceDecision(decided[0]!, pending);
    return decided.every((source) => sourceDecision(source, pending) === first) ? first : 'undecided';
}

/** A merged row is fixed when every source that has a comment was resolved (the protocol's fixed fact). */
function rowFixed(row: ReviewFindingRowModel, pending: Readonly<Record<string, ReviewTriageStatus>>): boolean {
    const decided = row.sources.filter((source) => source.comment !== null);
    return decided.length > 0 && decided.every(source => isReviewFindingFixedV1(source.comment?.state, pending[source.comment!.id]));
}

/**
 * Who found a finding (N7): named whenever the round had several reviewers, so a reader can tell them apart, and never
 * for a one-reviewer round. Saved and run findings decide it here alike.
 */
function findingAttribution(roundReviewerCount: number, reviewers: readonly Readonly<{ label: string; backendId: string }>[]) {
    return roundReviewerCount > 1 && reviewers.length > 0 ? { label: formatReviewerSet(reviewers.map(reviewer => reviewer.label)),
        backendIds: reviewers.map(reviewer => reviewer.backendId).filter(Boolean) } : null;
}

type ReviewHandoverSubject = Readonly<{
    title: string; round: ReviewArtifactV1['rounds'][number]; rounds: ReviewArtifactV1['rounds']; firstWorkflowRunId: string | null;
}>;

type AnsweringRun = NonNullable<ReviewFindingAskContext['endedRun']>;
const NO_ENDED_RUNS: ReadonlyMap<string, AnsweringRun> = new Map();

const FOLLOW_UP_AVAILABLE: ReviewFollowUpAvailability = Object.freeze({ available: true });

/** A person's own words in a finding's conversation; everything else there answers them. */
function isPersonsReply(entry: ReviewFindingThreadEntryView): boolean {
    return entry.kind === 'comment' && entry.comment.author.kind === 'user';
}

type ReviewApplyDestination = { kind: 'session'; sessionId: string } | { kind: 'newSession' };
export type ReviewApplyPreview = Readonly<{
    commentIds: readonly string[];
    titlesByCommentId: ReadonlyMap<string, string>;
    placement: PluginUiNewSessionSeedV1['placement'];
}>;
type SendReviewApply = Readonly<{
    text: string; rowIds: readonly string[]; destination: ReviewApplyDestination; preview?: ReviewApplyPreview;
}>;

type PreparedReviewApply = Extract<ReturnType<typeof ReviewFindingsApplyResultV1Schema.parse>, { status: 'prepared' }>;

/** Where the reviewed code is, when this person can start a Session there; otherwise the draft keeps its usual place. */
function reviewedPlacementSeed(scope: ServerAccountScope, workspace: ReviewCommentV1['workspace'],
    capture: ReviewFindingRoundContextV1['comparisonCapture']): Pick<PluginUiNewSessionSeedV1, 'placement'> {
    // Findings from several folders open in the one the shown round captured.
    const folder = workspace ?? (capture ? { machineId: capture.target.machineId, path: capture.input.cwd } : null);
    const machine = folder?.path ? resolveServerScopedMachine(getStorage().getState(), scope.serverId, folder.machineId) : null;
    return folder?.path && machine && filterVisibleMachines([machine]).length > 0
        ? buildProjectNewSessionSeed({ serverId: scope.serverId, machineId: folder.machineId, rootPath: folder.path }) : {};
}

function buildReviewApplyDraft(result: PreparedReviewApply, scope: ServerAccountScope,
    roundCapture: ReviewFindingRoundContextV1['comparisonCapture']) {
    const placement = reviewedPlacementSeed(scope, result.workspace, roundCapture);
    const cards = result.evidence ? { ...placement, forgeEvidence: result.evidence,
        prompt: t('runPage.review.implementFixesRequest', { count: result.evidence.items.length }) } : null;
    // Findings too large or too many for cards keep the complete text in the field.
    const seed = cards && readPluginNewSessionSeedV1(cards) ? cards : { ...placement, prompt: result.prompt };
    return { seed, prompt: result.prompt, commentIds: result.commentIds };
}

/** Questions go to every reviewer named, so any of them that can't take one decides. */
export function followUpOf(members: readonly ReviewFindingsMember[]): ReviewFollowUpAvailability {
    return members.find((member) => !member.followUp.available)?.followUp ?? FOLLOW_UP_AVAILABLE;
}

export function recipientOf(members: readonly ReviewFindingsMember[]): ReviewFollowUpRecipient {
    const labels = members.map((member) => member.reviewerLabel);
    return {
        label: formatReviewerSet(labels),
        accessibilityLabel: labels.length === 1
            ? t('runPage.review.toReviewer', { reviewer: labels[0]! })
            : t('runPage.review.followUpsGoToAll', { count: labels.length }),
        backendIds: members.map((member) => member.backendId),
    };
}

function waitingLabelOf(members: readonly ReviewFindingsMember[]): string {
    return members.length === 1
        ? t('runPage.review.waitingForAnswer', { reviewer: members[0]!.reviewerLabel })
        : t('runPage.review.waitingForAnswers');
}

type FindingChoice = ReviewFindingDecision | 'reopen';
type LostChoices = Readonly<Record<string, Readonly<{ choice: FindingChoice; cause: ActionExecuteFailure | null }>>>;
/** A choice on one finding that wasn't saved. `retry` makes the same choice again, unless its cause asks for something else. */
export type ReviewUnsavedChoice = Readonly<{ failure: ActionExecuteFailure | null; retry: (() => void) | null }>;
const NO_LOST_CHOICES: LostChoices = Object.freeze({});
const NO_UNSAVED_CHOICES: ReadonlyMap<string, ReviewUnsavedChoice> = new Map();

/** One decision, reviewer conversation, and verify-and-fix model for the Run and Review surfaces. */
export function useReviewFindingsModel<const Member extends ReviewFindingsMember>(params: Readonly<{
    members: readonly Member[];
    /** The Review resource supplies sealed findings; it supplies no Session follow-up authority. */
    record?: Readonly<{ round: ReviewFindingRoundContextV1 & Pick<Parameters<typeof reviewRoundReviewerName>[0],
        'reviewerDisplayNames' | 'reviewerAgentIds' | 'reviewerEngineIds'> & { startedAt: number; reviewedHead?: string; comparisonId?: string };
        /** The Review's roster (`reviewRosterOf`), so a finding names its reviewer as every round does. */
        roster?: ReturnType<typeof reviewRosterOf>;
        /** Who held each reviewer's place, round by round. */
        rounds?: Parameters<typeof projectReviewFindingRoundStatusV1>[2];
        implementationRunIds?: readonly string[];
        comments: readonly ReviewCommentV1[] }>;
    /** The opened finding's reviewers, which a finished round doesn't read by itself. */
    openedReviewers?: FindingReviewers<Member>;
    reviewerCount: number;
    scope: ServerAccountScope | null;
    accountLifetime: ServerAccountScopeLifetime | null;
    serverId: string | null;
    /** The selected fix Session; this may differ from the finding's producing Session. */
    sessionId: string | null;
    draftRunId?: string;
    reviewId?: string;
    task?: import('@happier-dev/protocol/todos/taskResourceAddressV1').TaskResourceAddressV1;
    canAct: boolean;
    pending: Readonly<Record<string, ReviewTriageStatus>>;
    selectedRowIds?: readonly string[];
    onDecideComment: (target: ReviewFindingDecisionTarget, decision: ReviewFindingDecision) => Promise<boolean>;
    onUndoDecision?: (commentId: string, expectedServerRevision: number) => Promise<boolean>;
    /** Keeps a question with its finding, as the person's own reply. */
    onReplyComment?: (target: ReviewFindingDecisionTarget, body: string, clientMutationId?: string) => Promise<void>;
    /** Reads the finding's replies again, so an answer that was saved shows before its Run counts as ended without one. */
    onRefreshComments?: () => Promise<void>;
    /** Opens a finding marked fixed again. */
    onReopenComment?: (target: ReviewFindingDecisionTarget) => Promise<void>;
    onBulkDecideComments?: (commentIds: readonly string[], decision: ReviewTriageStatus) => Promise<ReviewFindingBulkDecisionResult>;
}>) {
    const { members, record, openedReviewers, reviewerCount, scope, accountLifetime, serverId, sessionId, draftRunId, canAct, pending, onDecideComment, onReplyComment } = params;
    const reviewId = params.reviewId ?? record?.round.reviewId;
    const recordReviewId = record?.round.reviewId;
    const { task } = params;
    const taskRoundOrdinal = task ? record?.round.roundOrdinal : undefined;
    const roundCapture = record?.round.comparisonCapture;
    const followUpExecution = useMountedActionExecution(scope);
    const canActRef = React.useRef(canAct);
    const pendingRef = React.useRef(pending);
    React.useLayoutEffect(() => {
        canActRef.current = canAct;
        pendingRef.current = pending;
    }, [canAct, pending]);
    const openedMembers = openedReviewers?.members;
    const reviewerSessionIds = React.useMemo(() => [...new Set(
        [...members, ...(openedMembers ?? [])].flatMap(member => member.sessionId === null ? [] : [member.sessionId]),
    )], [members, openedMembers]);
    const reviewerSessionScope = React.useMemo(() => ({
        sessions: reviewerSessionIds,
        sessionListRowsByServerId: reviewerSessionIds.length ? resolveSessionListHomeSubscriptionKeys(serverId) : [],
    }), [reviewerSessionIds, serverId]);
    const ownedReviewerSessions = useStorage(useShallow(state => reviewerSessionIds.filter(id =>
        selectSessionRunActionOwner(state, id, serverId))), reviewerSessionScope);
    const canFollowUp = React.useCallback((target: { sessionId: string | null }) =>
        canAct && (target.sessionId === null || ownedReviewerSessions.includes(target.sessionId)), [canAct, ownedReviewerSessions]);
    const memberByRunId = React.useMemo(() => new Map(members.map((member) => [member.runId, member] as const)), [members]);
    const rows = React.useMemo(() => record ? [] : sortReviewFindingRows(mergeReviewFindings(members)), [members, Boolean(record)]);
    const rowById = React.useMemo(() => new Map(rows.map((row) => [row.rowId, row] as const)), [rows]);
    const roundOrdinal = record?.round.roundOrdinal;
    const native = React.useMemo(() => projectReviewFindingRoots(recordReviewId ?? '', record?.comments ?? EMPTY_COMMENTS, roundOrdinal),
        [record?.comments, recordReviewId, roundOrdinal]);
    const { rows: sealedRows, unavailableFindings } = native;
    const rootById = React.useMemo(() => new Map(sealedRows.map(row => [row.rowId, row.comment] as const)), [sealedRows]);
    // Retained payloads keep the current reviewer's local finding id; durable roots may originate in an older round.
    const readNativeSources = React.useCallback((reviewers: readonly Member[]) => {
        const sources = new Map<string, { member: Member; finding: Member['findings'][number] }[]>();
        if (!record || reviewers.length === 0) return sources;
        const nativeRootById = new Map<string, ReviewCommentV1>();
        const rootByRunAndFindingKey = new Map<string, ReviewCommentV1>();
        for (const root of native.roots) {
            if (!nativeRootById.has(root.id)) nativeRootById.set(root.id, root);
            if (root.parentCommentId || !root.runId || !root.findingId) continue;
            const key = `${root.runId}\0${root.findingId}`;
            if (!rootByRunAndFindingKey.has(key)) rootByRunAndFindingKey.set(key, root);
        }
        for (const member of reviewers) {
            for (const finding of member.findings) {
                const referenced = finding.comment ? (rootById.get(finding.comment.id) ?? nativeRootById.get(finding.comment.id)) : undefined;
                const root = referenced ?? rootByRunAndFindingKey.get(`${member.runId}\0${finding.id}`) ?? null;
                if (!root?.appearances?.some(appearance => appearance.roundOrdinal === record.round.roundOrdinal && appearance.runId === member.runId)) continue;
                const held = sources.get(root.id) ?? [];
                held.push({ member, finding });
                sources.set(root.id, held);
            }
        }
        return sources;
    }, [native.roots, record, rootById]);
    const nativeSourcesByRowId = React.useMemo(() => readNativeSources(members), [members, readNativeSources]);
    // Opening a finding reads its reviewers. They reach that row alone, so the list and its other rows stay as they are.
    const openedSourcesByRowId = React.useMemo(() => readNativeSources(openedReviewers?.members ?? []), [openedReviewers?.members, readNativeSources]);
    const openedSourcesRef = React.useRef(openedSourcesByRowId);
    React.useLayoutEffect(() => { openedSourcesRef.current = openedSourcesByRowId; }, [openedSourcesByRowId]);
    const selectedRows = React.useMemo(() => params.selectedRowIds === undefined ? null : new Set(params.selectedRowIds), [params.selectedRowIds]);
    const selectedCommentIds = React.useMemo(() => selectedRows === null ? undefined : [...new Set([...selectedRows].flatMap(id => {
        const root = rootById.get(id);
        return root ? [root.id] : rowById.get(id)?.sources.flatMap(source => source.comment ? [source.comment.id] : []) ?? [];
    }))], [rootById, rowById, selectedRows]);
    const acceptedRows = React.useMemo(() => {
        const accepted = record
            ? sealedRows.filter(row => readReviewFindingDecision(row.comment.reviewTriageStatus, row.comment.state, pending[row.rowId]) === 'accept'
                && !isReviewFindingFixedV1(row.comment.state, pending[row.rowId]))
            : rows.filter(row => rowDecision(row, pending) === 'accept' && !rowFixed(row, pending));
        return selectedRows === null ? accepted : accepted.filter(row => selectedRows.has(row.rowId));
    }, [Boolean(record), pending, rows, sealedRows, selectedRows]);
    const acceptedCount = acceptedRows.length;
    const hasPendingDecisions = Object.keys(pending).length > 0;

    const [pendingQuestionByRowId, setPendingQuestionByRowId] = React.useState<Readonly<Record<string, ReviewFindingPendingQuestion>>>({});
    /** The Runs answering each finding's last question; `ended` once all of them are over and nothing arrived. */
    const [answeringByRowId, setAnsweringByRowId] = React.useState<Readonly<Record<string, Readonly<{ runs: readonly AnsweringRun[]; ended: boolean }>>>>({});
    const [replyToQuestion, setReplyToQuestion] = React.useState<Readonly<{ member: Member; question: ReviewQuestion }> | null>(null);
    const preparedDraft = React.useRef<Readonly<{
        accountLifetime: ServerAccountScopeLifetime; reviewId: string; selection: string;
    }> & ReviewApplyPreview | null>(null);
    const [errorState, setError] = React.useState<string | ActionExecuteFailure | null>(null);
    // Each stays with its finding until it is made again, made otherwise or the finding shows it.
    const [lostChoices, setLostChoices] = React.useState(NO_LOST_CHOICES);
    const failure = typeof errorState === 'object' ? errorState : null;
    const changed = failure?.errorCode === REVIEW_APPLY_FINDINGS_CHANGED_V1
        ? ReviewApplyFindingsChangedDetailsV1Schema.safeParse(failure.details).data : undefined;
    const draftTitles = preparedDraft.current?.accountLifetime === accountLifetime && preparedDraft.current?.reviewId === reviewId
        ? preparedDraft.current?.titlesByCommentId : undefined;
    const error = changed ? [t('session.reviewFindings.errors.applyAcceptedFailed'),
        ...changed.commentIds.map(id => draftTitles?.get(id) ?? rootById.get(id)?.finding?.title ?? id)].join('\n')
        : typeof errorState === 'string' ? errorState
        : errorState ? resolveActionExecutionErrorMessage(errorState, t('runPage.review.couldNotSaveChoice')) : null;
    const recordFailure = React.useCallback((cause: unknown, fallback = t('runPage.review.couldNotSaveChoice')) => {
        const failure = readActionFailureEnvelope(cause) ?? readActionFailureEnvelope(cause instanceof Error ? cause.cause : null);
        setError(failure ?? fallback);
        return failure;
    }, []);
    const recordLostChoice = React.useCallback((rowId: string, choice: FindingChoice, error?: unknown) => {
        const cause = readActionFailureEnvelope(error) ?? readActionFailureEnvelope(error instanceof Error ? error.cause : null);
        setLostChoices(current => ({ ...current, [rowId]: { choice, cause } }));
    }, []);
    const forgetLostChoice = React.useCallback((rowId: string) => setLostChoices(current => {
        if (!(rowId in current)) return current;
        const { [rowId]: _made, ...others } = current;
        return others;
    }), []);
    /** Once the Home answers again, "can't reach this Home" is no longer true. */
    const dismissHomeUnreachable = React.useCallback(() => setError(current =>
        typeof current === 'object' && isFailureToReachHome(current) ? null : current), []);
    const [isApplying, setIsApplying] = React.useState(false);
    const implementationInteraction = React.useRef(false);
    const [pendingApply, setPendingApply] = React.useState<(Readonly<{
        accountLifetime: ServerAccountScopeLifetime; sessionId: string;
    }> & ({ kind: 'outbox'; localIds: readonly string[] }
        | { kind: 'firstTurn'; localId: string })) | null>(null);
    const threadEntriesByRowId = React.useMemo(() => {
        const entriesByRowId = new Map<string, ReviewFindingThreadEntryView[]>();
        if (record) {
            const rowByThreadId = new Map(sealedRows.map(row => [row.comment.threadId, row]));
            for (const comment of projectReviewFindingThreadComments(record.comments, record.round.roundOrdinal, record.rounds)) {
                if (!comment.parentCommentId) continue;
                const row = rowByThreadId.get(comment.threadId);
                if (!row) continue;
                const entries = entriesByRowId.get(row.rowId) ?? [];
                const { author } = comment;
                // Several reviewers of one Workflow can share its Run; then none of them is named.
                const reviewerIds = new Set(author.kind === 'executionRun' ? row.comment.appearances?.flatMap(appearance =>
                    appearance.runId === author.runId ? [appearance.reviewerId] : []) : undefined);
                const reviewerId = reviewerIds.size === 1 ? [...reviewerIds][0] : undefined;
                entries.push({ kind: 'comment', threadId: comment.threadId, generatedAtMs: comment.createdAt, comment,
                    ...(reviewerId ? { reviewerLabel: reviewRoundReviewerName(record.round, reviewerId, record.roster) } : {}) });
                entriesByRowId.set(row.rowId, entries);
            }
            for (const entries of entriesByRowId.values()) entries.sort((left, right) => left.generatedAtMs - right.generatedAtMs);
            return entriesByRowId;
        }
        for (const row of rows) {
            const entries = row.sources.flatMap((source) => (source.member.threadsByFindingId[source.finding.id] ?? [])
                .map((entry) => ({ ...entry, reviewerLabel: source.member.reviewerLabel })));
            if (entries.length > 0) entriesByRowId.set(row.rowId, entries.sort((left, right) => left.generatedAtMs - right.generatedAtMs));
        }
        return entriesByRowId;
    }, [record, rows, sealedRows]);

    // A question's pending echo gives way once its answer has arrived in the thread.
    const answerCountByRowIdRef = React.useRef<Readonly<Record<string, number>>>({});
    React.useEffect(() => {
        const previous = answerCountByRowIdRef.current;
        const answers = Object.fromEntries(Array.from(threadEntriesByRowId.entries())
            .map(([rowId, entries]) => [rowId, entries.filter(entry => !isPersonsReply(entry)).length]));
        const answered = Object.keys(pendingQuestionByRowId).filter(rowId => (answers[rowId] ?? 0) > (previous[rowId] ?? 0));
        answerCountByRowIdRef.current = answers;
        if (answered.length === 0) return;
        setPendingQuestionByRowId((current) => {
            const next = { ...current };
            for (const rowId of answered) delete next[rowId];
            return next;
        });
    }, [pendingQuestionByRowId, threadEntriesByRowId]);

    // Waiting ends with the Run that was asked: it can fail, or answer without being able to save it here.
    const answeringRuns = React.useMemo(() => Object.entries(answeringByRowId)
        .flatMap(([rowId, { runs, ended }]) => rowId in pendingQuestionByRowId && !ended ? runs : []), [answeringByRowId, pendingQuestionByRowId]);
    const { runs: answeringReads } = useReviewQuestionRuns({ runs: answeringRuns, accountLifetime, enabled: answeringRuns.length > 0, includeStructured: false });
    const { onRefreshComments } = params;
    React.useEffect(() => {
        for (const [rowId, answering] of Object.entries(answeringByRowId)) {
            if (answering.ended || !(rowId in pendingQuestionByRowId) || !answering.runs.every(({ runId }) => {
                const read = answeringReads.get(runId);
                return read?.run ? !isExecutionRunActive(read.run) : read?.unavailableReason === 'run_missing';
            })) continue;
            fireAndForget(Promise.resolve(onRefreshComments?.()).catch(() => undefined).then(() => setAnsweringByRowId(current =>
                current[rowId] === answering ? { ...current, [rowId]: { ...answering, ended: true } } : current)),
            { tag: 'useReviewFindingsModel.answerEnded' });
        }
    }, [answeringByRowId, answeringReads, onRefreshComments, pendingQuestionByRowId]);
    const endedRunByRowId = React.useMemo(() => {
        const ended = Object.entries(answeringByRowId).filter(([, answering]) => answering.ended);
        return ended.length > 0 ? new Map(ended.map(([rowId, { runs }]) => [rowId, runs[0]!])) : NO_ENDED_RUNS;
    }, [answeringByRowId]);

    const decide = React.useCallback((rowId: string, decision: ReviewFindingDecision) => {
        if (!canActRef.current) return;
        // A choice the person has made otherwise since is no longer theirs to make again.
        const notSaved = (commentId: string, error?: unknown) => {
            const later = pendingRef.current[commentId];
            if (later === undefined || later === decision) recordLostChoice(rowId, decision, error);
        };
        const root = rootById.get(rowId);
        if (root) {
            if (readReviewFindingDecision(root.reviewTriageStatus, root.state, pendingRef.current[root.id]) === decision) return;
            setError(null);
            forgetLostChoice(rowId);
            fireAndForget(onDecideComment({ comment: root }, decision).then(saved => {
                if (!saved) notSaved(root.id);
            }).catch(error => { notSaved(root.id, error); }), { tag: 'useReviewFindingsModel.decide' });
            return;
        }
        const row = rowById.get(rowId);
        if (!row) return;
        setError(null);
        forgetLostChoice(rowId);
        // A merged row's decision is recorded on every reviewer's comment for it.
        const decidedIds = new Set<string>();
        for (const source of row.sources) {
            if (!source.comment || sourceDecision(source, pendingRef.current) === decision) continue;
            if (decidedIds.has(source.comment.id)) continue;
            const commentId = source.comment.id;
            decidedIds.add(commentId);
            fireAndForget(
                onDecideComment({ comment: source.comment, runId: source.member.runId }, decision).then((saved) => {
                    if (!saved) notSaved(commentId);
                }).catch(error => { notSaved(commentId, error); }),
                { tag: 'useReviewFindingsModel.decide' },
            );
        }
    }, [forgetLostChoice, onDecideComment, recordLostChoice, rootById, rowById]);

    const { onReopenComment, onUndoDecision } = params;
    const undoDecision = React.useCallback(async (rowId: string, expectedServerRevision: number): Promise<boolean> => {
        if (!canActRef.current || !onUndoDecision || !rootById.has(rowId)) return false;
        setError(null);
        forgetLostChoice(rowId);
        try {
            return await onUndoDecision(rowId, expectedServerRevision);
        } catch (error) {
            recordFailure(error);
            return false;
        }
    }, [forgetLostChoice, onUndoDecision, recordFailure, rootById]);
    const reopen = React.useCallback((rowId: string) => {
        const root = rootById.get(rowId);
        if (!root || !canActRef.current || !onReopenComment) return;
        setError(null);
        forgetLostChoice(rowId);
        fireAndForget(onReopenComment({ comment: root }).catch(error => { recordLostChoice(rowId, 'reopen', error); }), { tag: 'useReviewFindingsModel.reopen' });
    }, [forgetLostChoice, onReopenComment, recordLostChoice, rootById]);
    const bulkDecide = React.useCallback(async (rowIds: readonly string[], decision: ReviewTriageStatus): Promise<ReviewFindingBulkDecisionResult> => {
        const ids = [...new Set(rowIds)];
        if (!canActRef.current || !params.onBulkDecideComments) return { updated: [], failed: ids };
        const commentIds = ids.filter(id => rootById.has(id));
        if (commentIds.length === 0) return { updated: [], failed: ids };
        setError(null);
        try {
            const result = await params.onBulkDecideComments(commentIds, decision);
            const updated = new Set(result.updated);
            const failed = ids.filter(id => !updated.has(id));
            if (failed.length > 0) setError(result.failure ?? t('runPage.review.couldNotSaveChoice'));
            return { updated: ids.filter(id => updated.has(id)), failed, ...(result.failure ? { failure: result.failure } : {}) };
        } catch (error) {
            const failure = recordFailure(error);
            return { updated: [], failed: ids, ...(failure ? { failure } : {}) };
        }
    }, [params.onBulkDecideComments, recordFailure, rootById]);

    const sendFollowUp = React.useCallback(async (params: Readonly<{
        sessionId: string | null;
        machineId?: string | null;
        runId: string;
        findingIds: readonly string[];
        messageMarkdown: string;
        continuedReviewId?: string;
        threadId?: string;
        replyToQuestionId?: string;
    }>): Promise<Readonly<{ run: AnsweringRun | null }> | null> => {
        if (!(params.sessionId || params.machineId) || !scope || !accountLifetime?.isCurrent()) return null;
        try {
            // The question goes to the review run that reported the finding.
            const result = await followUpExecution.execute('execution.run.action', {
                sessionId: params.sessionId,
                runId: params.runId,
                actionId: REVIEW_FOLLOW_UP_ACTION_ID_V1,
                input: {
                    findingIds: [...params.findingIds],
                    ...(params.continuedReviewId ? { continuedReviewId: params.continuedReviewId } : {}),
                    ...(params.threadId ? { threadId: params.threadId } : {}),
                    ...(params.replyToQuestionId ? { replyToQuestionId: params.replyToQuestionId } : {}),
                    messageMarkdown: params.messageMarkdown,
                },
            }, { retainEffectResult: true,
                ...(!params.sessionId && params.machineId ? { executionRunTargetMachineId: params.machineId } : {}) });
            // Preserve the admission receipt; the draft owner settles its captured
            // fields against the Account lifetime even after this view closes.
            if (result.ok) {
                const started = readReviewRunActionPayload(result.result);
                const runId = started && typeof started === 'object' && 'runId' in started && typeof started.runId === 'string' ? started.runId : null;
                if (!runId) return { run: null };
                if (params.sessionId) return { run: { kind: 'execution', runId, sessionId: params.sessionId } };
                return { run: params.machineId ? { kind: 'execution', runId, machineId: params.machineId } : null };
            }
            if (!accountLifetime.isCurrent() || !followUpExecution.isCurrent()) return null;
            const code = ReviewFollowUpFailureCodeSchema.safeParse('errorCode' in result ? result.errorCode : undefined);
            // The runtime words its refusal in English; a known one is told in the person's language.
            recordFailure(code.success ? { ...result, error: describeReviewFollowUpFailure(code.data) } : result,
                describeReviewFollowUpFailure(undefined));
            return null;
        } catch (error) {
            if (!accountLifetime.isCurrent() || !followUpExecution.isCurrent()) return null;
            recordFailure(error, describeReviewFollowUpFailure(undefined));
            return null;
        }
    }, [accountLifetime, followUpExecution.execute, followUpExecution.isCurrent, recordFailure, scope]);

    /** Sends to each target; accepted when at least one reviewer took it (the others say why not), with the Runs that answer. */
    const sendToEach = React.useCallback(async (targets: readonly Parameters<typeof sendFollowUp>[0][]) => {
        const availableTargets = targets.filter(canFollowUp);
        if (availableTargets.length === 0) return null;
        setError(null);
        const sent = await Promise.all(availableTargets.map((target) => sendFollowUp(target)));
        const taken = sent.flatMap(answer => answer ? [answer] : []);
        return taken.length > 0 ? taken.flatMap(({ run }) => run ? [run] : []) : null;
    }, [canFollowUp, sendFollowUp]);

    const askAboutRow = React.useCallback(async (rowId: string, messageMarkdown: string) => {
        const row = rowById.get(rowId);
        const sources = record ? nativeSourcesByRowId.get(rowId) ?? openedSourcesRef.current.get(rowId)
            : row?.sources.flatMap(({ member: { runId }, finding }) => {
                const member = memberByRunId.get(runId);
                return member ? [{ member, finding }] : [];
            });
        if (!sources) return false;
        // One thread per finding and reviewer: a merged row asks each reviewer in its own thread.
        const sent = await sendToEach(sources.map((source) => {
            const threadId = source.member.threadsByFindingId[source.finding.id]?.at(-1)?.threadId;
            const continuedReviewId = rootById.get(rowId)?.reviewId ?? source.finding.comment?.reviewId;
            return { sessionId: source.member.sessionId, machineId: source.member.machineId, runId: source.member.runId,
                findingIds: [source.finding.id], messageMarkdown, ...(threadId ? { threadId } : {}),
                ...(continuedReviewId ? { continuedReviewId } : {}) };
        }));
        if (!sent) return false;
        const root = rootById.get(rowId);
        const reply = root && onReplyComment ? { parentCommentId: root.id, clientMutationId: createReviewCommentReplyMutationId() } : null;
        setPendingQuestionByRowId((current) => ({ ...current, [rowId]: { body: messageMarkdown, reply } }));
        setAnsweringByRowId(({ [rowId]: _previous, ...current }) => sent.length > 0 ? { ...current, [rowId]: { runs: sent, ended: false } } : current);
        const targets = root ? [{ comment: root }]
            : [...new Map(row?.sources.flatMap(source => source.comment?.reviewId
                ? [[source.comment.id, { comment: source.comment, runId: source.member.runId }] as const] : [])).values()];
        if (onReplyComment) fireAndForget(Promise.all(targets.map(target => onReplyComment(target, messageMarkdown, reply?.clientMutationId)))
            .catch(error => {
                const message = t('runPage.review.questionNotKept');
                const failure = recordFailure(error, message);
                if (failure) setError({ ...failure, error: message });
            }), { tag: 'useReviewFindingsModel.keepQuestion' });
        return true;
    }, [memberByRunId, nativeSourcesByRowId, onReplyComment, record, recordFailure, rootById, rowById, sendToEach]);

    const askReviewers = React.useCallback(async (messageMarkdown: string) => {
        const targets = replyToQuestion
            ? [{
                sessionId: replyToQuestion.member.sessionId, machineId: replyToQuestion.member.machineId,
                runId: replyToQuestion.member.runId,
                findingIds: replyToQuestion.question.findingIds ?? [],
                messageMarkdown,
                replyToQuestionId: replyToQuestion.question.id,
            }]
            : members.map((member) => ({ sessionId: member.sessionId, machineId: member.machineId, runId: member.runId, findingIds: [], messageMarkdown }));
        const sent = await sendToEach(targets);
        if (sent) setReplyToQuestion(null);
        return sent !== null;
    }, [members, replyToQuestion, sendToEach]);

    const commentIdsForRows = React.useCallback((rowIds: readonly string[] | undefined) => rowIds === undefined ? selectedCommentIds
        : [...new Set(rowIds.flatMap(id => rootById.has(id) ? [id]
            : rowById.get(id)?.sources.flatMap(source => source.comment ? [source.comment.id] : []) ?? []))],
    [rootById, rowById, selectedCommentIds]);
    const requestedCommentIds = React.useCallback((rowIds: readonly string[]) => [...new Set(rowIds.flatMap(rowId => {
        const ids = commentIdsForRows([rowId]);
        return ids?.length ? ids : [rowId];
    }))], [commentIdsForRows]);
    const eligibleForImplementation = React.useCallback((rowIds?: readonly string[]) => {
        const picked = rowIds && new Set(rowIds);
        return acceptedRows.flatMap(row => {
            if (picked && !picked.has(row.rowId)) return [];
            const commentIds = commentIdsForRows([row.rowId]);
            return commentIds?.length ? [{ rowId: row.rowId, commentIds, path: row.finding.filePath }] : [];
        });
    }, [acceptedRows, commentIdsForRows]);
    const implementationSelection = React.useCallback((rowIds?: readonly string[]) => {
        const selected = rowIds ?? params.selectedRowIds;
        return JSON.stringify([reviewId ?? [...new Set(members.map(member => member.runId))].sort(),
            selected === undefined ? null : [...new Set(selected)].sort()]);
    }, [members, params.selectedRowIds, reviewId]);
    const retryApply = React.useCallback(async (sessionId: string, localIds: readonly string[]): Promise<string | null> => {
        if (!accountLifetime?.isCurrent() || !canActRef.current || isApplying) return null;
        setIsApplying(true);
        setError(null);
        try {
            await Promise.all(localIds.map(localId => followUpExecution.executeValue('session.pending.retry', { sessionId, localId })));
            const pending = await loadPendingOutboxForSession(sessionId, accountLifetime.scope);
            const remaining = pending.map(row => row.localId).filter(localId => localIds.includes(localId));
            if (!accountLifetime.isCurrent()) return null;
            if (remaining.length > 0) {
                setPendingApply({ kind: 'outbox', accountLifetime, sessionId, localIds: remaining });
                recordFailure({ ok: false, errorCode: SESSION_INPUT_PENDING_CODE, error: SESSION_INPUT_PENDING_CODE },
                    t('session.reviewFindings.errors.applyAcceptedFailed'));
                return null;
            }
            setPendingApply(current => current?.sessionId === sessionId ? null : current);
            return sessionId;
        } catch (error) {
            if (followUpExecution.isCurrent()) recordFailure(error, t('session.reviewFindings.errors.applyAcceptedFailed'));
            return null;
        } finally {
            setIsApplying(false);
        }
    }, [accountLifetime, followUpExecution.executeValue, followUpExecution.isCurrent, isApplying, recordFailure]);

    const retryForSelection = React.useCallback(async (sessionId: string, rowIds?: readonly string[], editedText?: string): Promise<boolean | null> => {
        if (!accountLifetime?.isCurrent() || !canActRef.current || isApplying) return false;
        try {
            const selection = implementationSelection(rowIds);
            const pending = await loadPendingOutboxForSession(sessionId, accountLifetime.scope);
            const localIds = pending.filter(row => row.operation === 'enqueue' && row.reviewApplyRetrySelection === selection
                && (editedText === undefined || row.text === editedText.trim())).map(row => row.localId);
            return localIds.length > 0 ? (await retryApply(sessionId, localIds)) !== null : null;
        } catch (error) {
            if (followUpExecution.isCurrent()) recordFailure(error, t('session.reviewFindings.errors.applyAcceptedFailed'));
            return false;
        }
    }, [accountLifetime, followUpExecution.isCurrent, implementationSelection, isApplying, recordFailure, retryApply]);

    const fixStart = React.useRef<(ReviewStartAttempt & Readonly<{ work: string; lifetime: ServerAccountScopeLifetime; settled?: true }>) | null>(null);
    const retryFirstTurn = React.useCallback(async ({ sessionId, localId }: Readonly<{
        sessionId: string;
        localId: string;
    }>): Promise<string | null> => {
        if (!accountLifetime?.isCurrent() || !canActRef.current || isApplying) return null;
        setIsApplying(true);
        setError(null);
        try {
            const readFirstTurn = () => getStorage().getState().sessionPending[sessionId]?.messages
                .find((message): message is RetryableNewSessionFirstTurn =>
                    message.localId === localId && isRetryableNewSessionFirstTurn(message)
                    && !isAnotherAccountsUnsentMessage(message, accountLifetime.scope));
            if (readFirstTurn()) {
                const settled = await resendNewSessionFirstTurn({ sessionId, scope: accountLifetime.scope, localId,
                    executor: { execute: (actionId, input, caller = { surface: 'ui' }) =>
                        followUpExecution.executeForCaller(actionId, input, caller) } });
                if (!accountLifetime.isCurrent()) return null;
                if (!settled && readFirstTurn()) {
                    setPendingApply({ kind: 'firstTurn', accountLifetime, sessionId, localId });
                    return null;
                }
            }
            setPendingApply(current => current?.kind === 'firstTurn' && current.sessionId === sessionId
                && current.localId === localId ? null : current);
            if (fixStart.current?.sessionId === sessionId) fixStart.current = null;
            return sessionId;
        } catch (error) {
            if (followUpExecution.isCurrent()) recordFailure(error, t('session.reviewFindings.errors.applyAcceptedFailed'));
            return null;
        } finally {
            setIsApplying(false);
        }
    }, [accountLifetime, followUpExecution.executeForCaller, followUpExecution.isCurrent, isApplying, recordFailure]);

    const implementFixes = React.useCallback(async (sessionId: string | null, rowIds?: readonly string[],
        edited?: Readonly<{ text: string; commentIds: readonly string[] }>): Promise<boolean> => {
        if (!sessionId) return false;
        const retried = await retryForSelection(sessionId, rowIds, edited?.text);
        if (retried !== null) return retried;
        const commentIds = edited?.commentIds ?? commentIdsForRows(rowIds);
        const capturedLifetime = accountLifetime;
        if (!canActRef.current || !scope || !capturedLifetime?.isCurrent() || hasPendingDecisions
            || (!edited && acceptedCount === 0)) return false;
        setError(null);
        setIsApplying(true);
        try {
            const operation = { reviewApplyRetrySelection: implementationSelection(rowIds) };
            let results: readonly unknown[];
            const reviewIds = reviewId ? [reviewId] : [...new Set(members.flatMap(member => [...member.commentByFindingId.values()]
                .map(comment => comment.reviewId).filter((reviewId): reviewId is string => Boolean(reviewId))))];
            if (edited && reviewIds.length !== 1) return false;
            if (reviewIds.length > 0) {
                results = await Promise.all(reviewIds.map(reviewId => followUpExecution.executeValue('review.apply',
                    { sessionId, reviewId, ...(taskRoundOrdinal ? { roundOrdinal: taskRoundOrdinal, task } : {}), ...(commentIds === undefined ? {} : { commentIds }), ...(edited ? { text: edited.text } : {}) }, operation)));
            } else {
                // Legacy unbound runs have no Review resource yet; retain their admitted
                // run-scoped input until the producer materializes a Review identity.
                results = [await followUpExecution.executeValue('review.apply', { sessionId, reviews: members.map(member => ({
                    runId: member.runId,
                    findings: member.findings.map(finding => {
                        const comment = member.commentByFindingId.get(finding.id);
                        return { ...finding,
                            ...(comment ? { comment: { id: comment.id, state: comment.state, serverRevision: comment.serverRevision,
                                ...(comment.projectId ? { projectId: comment.projectId } : {}),
                                ...(comment.workspace ? { workspace: comment.workspace } : {}),
                                ...(comment.sessionId ? { sessionId: comment.sessionId } : {}),
                                ...(comment.runId ? { runId: comment.runId } : {}),
                            } } : {}),
                            threadRefs: member.threadRefsByFindingId[finding.id] ?? [],
                        };
                    }),
                })) }, operation)];
            }
            const messages = results.map(value => ReviewFindingsApplyResultV1Schema.parse(value))
                .filter(result => result.status !== 'unchanged');
            const admissions = messages.map(readSessionComposerMessageAdmission);
            // Pending already owns the exact operation. Keep its address so a retry never prepares the findings again.
            const localIds = admissions.flatMap(admission => admission.kind === 'unaccepted'
                && admission.receipt?.status === 'outcomeUnknown' && admission.code === SESSION_INPUT_PENDING_CODE
                ? [admission.receipt.localId] : []);
            if (localIds.length > 0) setPendingApply({ kind: 'outbox', accountLifetime: capturedLifetime, sessionId, localIds });
            const unaccepted = admissions.find(admission => admission.kind === 'unaccepted');
            if (!unaccepted) return messages.length > 0;
            recordFailure({ ok: false, errorCode: unaccepted.code, error: unaccepted.code, details: unaccepted.receipt },
                t('session.reviewFindings.errors.applyAcceptedFailed'));
            return false;
        } catch (e) {
            if (followUpExecution.isCurrent()) recordFailure(e, t('session.reviewFindings.errors.applyAcceptedFailed'));
            return false;
        } finally {
            setIsApplying(false);
        }
    }, [acceptedCount, task, taskRoundOrdinal, accountLifetime, followUpExecution.executeValue, followUpExecution.isCurrent, hasPendingDecisions, implementationSelection, members, recordFailure, retryForSelection, reviewId, scope, commentIdsForRows]);

    /** The Review Action prepares one fresh prompt; each destination keeps its own admission and approval. */
    const withPreparedApply = React.useCallback(async <T>(
        destination: 'draft' | 'prompt',
        rowIds: readonly string[] | undefined,
        consume: (result: PreparedReviewApply, lifetime: ServerAccountScopeLifetime,
            webWrite: ReturnType<typeof reserveClipboardTextFromUi>) => T | Promise<T>,
    ): Promise<T | null> => {
        const capturedLifetime = accountLifetime;
        if ((destination === 'draft' && !canActRef.current) || !reviewId || !scope || !capturedLifetime?.isCurrent()
            || hasPendingDecisions || acceptedCount === 0) return null;
        const commentIds = commentIdsForRows(rowIds);
        // WebKit reserves the pending Blob during the gesture.
        const webWrite = destination === 'prompt' ? reserveClipboardTextFromUi() : null;
        setError(null);
        setIsApplying(true);
        try {
            const result = ReviewFindingsApplyResultV1Schema.parse(await followUpExecution.executeValue('review.apply',
                { reviewId, destination, ...(commentIds === undefined ? {} : { commentIds }) }));
            return result.status === 'prepared' && capturedLifetime.isCurrent()
                ? await consume(result, capturedLifetime, webWrite) : null;
        } catch (error) {
            if (followUpExecution.isCurrent()) recordFailure(error, t('session.reviewFindings.errors.applyAcceptedFailed'));
            return null;
        } finally {
            await webWrite?.refuse();
            setIsApplying(false);
        }
    }, [acceptedCount, accountLifetime, followUpExecution.executeValue, followUpExecution.isCurrent,
        hasPendingDecisions, recordFailure, reviewId, scope, commentIdsForRows]);

    const prepareDraft = React.useCallback((rowIds?: readonly string[]) => withPreparedApply('draft', rowIds, (result, lifetime) => {
        const draft = buildReviewApplyDraft(result, lifetime.scope, roundCapture);
        const requestedRows = rowIds ?? eligibleForImplementation().map(row => row.rowId);
        if (reviewId) {
            const titlesByCommentId = new Map<string, string>();
            for (const rowId of requestedRows) {
                const title = rootById.get(rowId)?.finding?.title ?? rowById.get(rowId)?.finding.title;
                if (title) for (const commentId of commentIdsForRows([rowId]) ?? []) titlesByCommentId.set(commentId, title);
            }
            const preview = { commentIds: requestedCommentIds(requestedRows), titlesByCommentId, placement: draft.seed.placement };
            preparedDraft.current = { ...preview, accountLifetime: lifetime, reviewId, selection: implementationSelection(requestedRows) };
            return { ...draft, preview };
        }
        return { ...draft, preview: undefined };
    }), [commentIdsForRows, eligibleForImplementation, implementationSelection, requestedCommentIds, reviewId, rootById, roundCapture, rowById, withPreparedApply]);

    const openStartedSession = React.useCallback((sessionId: string) => {
        // Presentation cannot change the settlement of a first input already accepted by the Session.
        fireAndForget(followUpExecution.execute(SESSION_OPEN_ACTION_ID_V1, { sessionId }), { tag: 'useReviewFindingsModel.openStartedSession' });
    }, [followUpExecution.execute]);

    const sendInNewSession = React.useCallback(async (text: string, rowIds: readonly string[], commentIds: readonly string[],
        previewed?: Pick<ReviewApplyPreview, 'placement'>): Promise<boolean> => {
        const lifetime = accountLifetime;
        if (!canActRef.current || !reviewId || !lifetime?.isCurrent() || hasPendingDecisions) return false;
        const seedPlacement = previewed ? previewed.placement : (await prepareDraft(rowIds))?.seed.placement;
        if (!lifetime.isCurrent() || !canActRef.current) return false;
        const placement = seedPlacement?.kind === 'exactTarget' ? seedPlacement : undefined;
        const executionTarget = placement && { serverId: placement.serverId, machineId: placement.machineId };
        const sourceKey = JSON.stringify([REVIEW_APPLY_ACTION_ID_V1, implementationSelection(rowIds),
            placement ? [placement.serverId, placement.machineId, placement.directory] : null]);
        const pending = findPendingNewSessionFirstTurnBySource({ sourceKey, text, authorScope: lifetime.scope });
        if (pending) {
            const sessionId = await retryFirstTurn(pending);
            if (sessionId) {
                fixStart.current = null;
                openStartedSession(sessionId);
            }
            return sessionId !== null;
        }
        const work = JSON.stringify([reviewId, taskRoundOrdinal, task, sourceKey, commentIds, text]);
        const previous = fixStart.current?.work === work && fixStart.current.lifetime === lifetime && !fixStart.current.settled ? fixStart.current : null;
        const submitted = taskRoundOrdinal ? previous ?? { ...newReviewStartAttempt(), work, lifetime } : null;
        fixStart.current = submitted;
        const settle = (outcome: Parameters<typeof settleReviewStartAttempt>[2]) => {
            if (submitted && fixStart.current === submitted) {
                fixStart.current = settleReviewStartAttempt(submitted, previous, outcome, true)
                    ?? (outcome.kind === 'failed' && outcome.sessionId
                        ? { ...submitted, settled: true, sessionId: outcome.sessionId } : null);
            }
        };
        setError(null);
        setIsApplying(true);
        try {
            const result = ReviewFindingsApplyResultV1Schema.parse(await followUpExecution.executeValue('review.apply', {
                reviewId, commentIds, destination: 'newSession', text,
                ...(submitted ? { creationKey: submitted.creationKey } : {}),
                ...(taskRoundOrdinal ? { roundOrdinal: taskRoundOrdinal, task } : {}),
                ...(executionTarget ? { executionTarget, directory: placement?.directory } : {}),
            }));
            if (result.status !== 'spawned' || !lifetime.isCurrent()) return false;
            let spawn = result.spawn;
            if (!taskRoundOrdinal && spawn.type === 'pending' && spawn.operation) {
                const settled = await joinPendingSessionSpawn({
                    spawn, operation: spawn.operation,
                    executionTarget: executionTarget ?? { serverId: lifetime.scope.serverId, machineId: spawn.operation.machineId },
                    execute: followUpExecution.executeForCaller,
                    context: { expectedAccountId: lifetime.scope.accountId, signal: followUpExecution.getSignal() },
                });
                requireActionSuccess(settled);
                spawn = projectSessionSpawnNewActionResultV1(settled.result);
            }
            if (!lifetime.isCurrent()) return false;
            if (spawn.type !== 'success') {
                const failure = spawn.type === 'error' ? projectSessionSpawnNewRefusalFailureV1(spawn)
                    : { ok: false, errorCode: 'action_outcome_unknown', error: 'action_outcome_unknown', details: spawn };
                settle({ kind: 'failed', reason: failure.error, settled: spawn.type !== 'pending' });
                recordFailure(failure, t('session.reviewFindings.errors.applyAcceptedFailed'));
                return false;
            }
            const { sessionId, initialInput } = spawn;
            if (initialInput.status === 'outcomeUnknown') {
                projectSettledNewSessionFirstTurn({
                    sessionId, text, authorScope: lifetime.scope, localId: initialInput.localId, sourceKey,
                }, initialInput);
                setPendingApply({ kind: 'firstTurn', accountLifetime: lifetime, sessionId, localId: initialInput.localId });
            }
            if (initialInput.status === 'outcomeUnknown' || initialInput.status === 'rejected') {
                settle({ kind: 'failed', reason: initialInput.code, settled: false, sessionId });
                recordFailure({ ok: false, errorCode: initialInput.code, error: initialInput.code, details: initialInput },
                    t('session.reviewFindings.errors.applyAcceptedFailed'));
                return false;
            }
            if (initialInput.status === 'notRequested') return false;
            settle({ kind: 'given' });
            openStartedSession(sessionId);
            return true;
        } catch (error) {
            if (followUpExecution.isCurrent()) {
                const failure = readActionFailureEnvelope(error) ?? readActionFailureEnvelope(error instanceof Error ? error.cause : null);
                settle({ kind: 'failed', reason: failure?.error ?? 'action_outcome_unknown', ...readReviewStartFailure(failure, true) });
                recordFailure(error, t('session.reviewFindings.errors.applyAcceptedFailed'));
            }
            return false;
        } finally {
            setIsApplying(false);
        }
    }, [accountLifetime, task, taskRoundOrdinal, followUpExecution.executeForCaller, followUpExecution.executeValue, followUpExecution.getSignal,
        followUpExecution.isCurrent, hasPendingDecisions, implementationSelection, openStartedSession, prepareDraft, recordFailure, retryFirstTurn, reviewId]);

    const chooseDestination = React.useCallback(async <T>(open: () => Promise<T>): Promise<T | null> => {
        if (isApplying || implementationInteraction.current) return null;
        implementationInteraction.current = true;
        setIsApplying(true);
        try {
            return await open();
        } finally {
            implementationInteraction.current = false;
            setIsApplying(false);
        }
    }, [isApplying]);

    const send = React.useCallback(async ({ text, rowIds, destination, preview }: SendReviewApply): Promise<boolean> => {
        if (isApplying || implementationInteraction.current) return false;
        implementationInteraction.current = true;
        try {
            const selection = implementationSelection(rowIds);
            const draft = preparedDraft.current;
            if (preview && accountLifetime && reviewId) {
                preparedDraft.current = { ...preview, accountLifetime, reviewId, selection };
            }
            const previewed = preview ?? (draft && draft.accountLifetime === accountLifetime && draft.reviewId === reviewId && draft.selection === selection
                ? draft : undefined);
            // Keep the entire original draft selection. An unavailable row still reaches the Review as an explicit refusal.
            const commentIds = previewed?.commentIds ?? requestedCommentIds(rowIds);
            if (destination.kind === 'session') return await implementFixes(destination.sessionId, rowIds, { text, commentIds });
            return await sendInNewSession(text, rowIds, commentIds, previewed);
        } finally {
            implementationInteraction.current = false;
        }
    }, [accountLifetime, implementationSelection, implementFixes, isApplying, requestedCommentIds, reviewId, sendInNewSession]);

    const applyPreparedPrompt = React.useCallback(async (destination: 'newSession' | 'clipboard', rowIds?: readonly string[]) =>
        (await withPreparedApply(destination === 'newSession' ? 'draft' : 'prompt', rowIds, async (result, lifetime, webWrite) => {
            if (destination === 'newSession') {
                const { seed } = buildReviewApplyDraft(result, lifetime.scope, roundCapture);
                if (reviewId && taskRoundOrdinal) {
                    const opened = await openSessionAuthoringSeed({ seed, scope: lifetime.scope, accountLifetime: lifetime,
                        isCurrent: followUpExecution.isCurrent, recordAssociation: reviewHandoverRecord(reviewId, taskRoundOrdinal),
                        reviewHandover: { reviewId, roundOrdinal: taskRoundOrdinal, task } });
                    return opened.kind === 'opened';
                }
                const opened = await openSessionAuthoringAction({ seed }, lifetime,
                    { executeAction: followUpExecution.execute, isCurrent: followUpExecution.isCurrent });
                return opened.kind === 'opened';
            }
            await followUpExecution.executeValue('clipboard.write', { text: result.prompt }, webWrite ? {
                executorOptions: { writeReservedClipboardText: webWrite.write },
            } : undefined);
            return true;
        })) ?? false, [reviewId, task, taskRoundOrdinal, followUpExecution.execute, followUpExecution.executeValue, followUpExecution.isCurrent, roundCapture, withPreparedApply]);

    const openingHandover = React.useRef(false);
    const withHandover = React.useCallback(async ({ title, round, rounds, firstWorkflowRunId }: ReviewHandoverSubject, canGive: () => boolean,
        consume: (handover: ReviewHandover, lifetime: ServerAccountScopeLifetime) => unknown) => {
        if (openingHandover.current || !canGive() || !reviewId || !scope || !accountLifetime) return;
        openingHandover.current = true;
        setError(null);
        try {
            // The draft starts from saved Review evidence, regardless of which finding pages the screen has read. The
            // fixed findings are only in the history.
            const [comments, firstRun] = await Promise.all([
                followUpExecution.executeValue('reviews.comments.list', { reviewId, includeHistory: true, allPages: true }),
                firstWorkflowRunId ? followUpExecution.execute(WORKFLOW_RUN_GET_ACTION_ID_V1,
                    { runId: firstWorkflowRunId, includeUsage: false }).catch(() => null) : null,
            ]);
            if (!canGive() || !followUpExecution.isCurrent()) return;
            const accepted = firstRun?.ok ? WorkflowRunGetResultV1Schema.safeParse(firstRun.result).data : undefined;
            const originalRequest = ReviewStartInputSchema.safeParse(
                decodeLegacyReviewStartInput(accepted?.acceptedContext.inputs.reviewInput),
            ).data?.instructions;
            const { items } = ReviewCommentListResponseV1Schema.parse(comments);
            const { rows, unavailableFindings } = projectReviewFindingRoots(reviewId,
                items.filter(comment => !comment.tombstone && !comment.flags.redacted), round.ordinal);
            const someUnavailable = unavailableFindings.some(({ state }) => !REVIEW_COMMENT_TERMINAL_DECISION_STATES_V1.some(ended => ended === state));
            const roundContext = { ...round, reviewId, roundOrdinal: round.ordinal };
            const openFindings = rows.filter(({ comment }) => isOpenReviewFinding(readReviewFindingStanding(comment, roundContext, rounds)));
            const tried = describeReviewFixesSoFar(reviewId, rounds, rows.filter(({ comment }) =>
                readReviewFindingDecision(comment.reviewTriageStatus, comment.state) !== 'reject'));
            const roster = reviewRosterOf(rounds);
            const checks = round.reviewerOutcomes?.flatMap(reviewer => [
                `- ${reviewRoundReviewerName(round, reviewer.reviewerId, roster)}: ${reviewer.outcome}`,
                ...(reviewer.tryIt?.steps.map(step => {
                    const verification = step.verification ? ` (${step.verification})` : '';
                    const detail = step.observed ?? step.reason;
                    return `  - ${step.title}: ${step.verdict}${verification}${detail ? ` — ${detail}` : ''}`;
                }) ?? []),
            ]) ?? [];
            const capture = round.comparisonCapture;
            const source = capture?.input.source;
            const inPlaceCapture = source?.kind === 'workingTree' || source?.kind === 'session' ? capture : undefined;
            const prompt = [
                `Continue the work from this saved Review: ${title}`,
                `Review round ${round.ordinal}: ${round.state}${round.summary ? `\n${round.summary}` : ''}`,
                source?.kind === 'branch' ? `Reviewed branch: ${source.head}` : null,
                inPlaceCapture ? `Use the current branch in ${inPlaceCapture.input.cwd}.` : null,
                round.reviewedHead ? `Reviewed commit: ${round.reviewedHead}` : null,
                checks.length ? `Recorded checks:\n${checks.join('\n')}` : null,
                tried,
                openFindings.length ? `Open findings:\n${openFindings.map(({ finding, comment }) =>
                    `- ${finding.title}${finding.filePath ? ` (${finding.filePath})` : ''}: ${readReviewFindingRevisedBodyV1(comment) ?? finding.summary}`).join('\n')}` : null,
                someUnavailable ? 'Some saved findings could not be opened.' : null,
            ].filter(Boolean).join('\n\n');
            const placement = inPlaceCapture ? {
                ...buildProjectNewSessionSeed({ serverId: scope.serverId, machineId: inPlaceCapture.target.machineId, rootPath: inPlaceCapture.input.cwd }),
                checkoutIntent: 'reuseWorkspace' as const,
            } : reviewedPlacementSeed(scope, undefined, capture);
            const directoryHint = !placement.placement && capture?.input.cwd
                ? { kind: 'currentTarget' as const, directory: capture.input.cwd } : undefined;
            await consume({ seed: { ...placement, placement: placement.placement ?? directoryHint, prompt }, openTitles: openFindings.map(({ finding }) => finding.title),
                branch: source?.kind === 'branch' ? formatCodeCommitShortOid(source.head) : null,
                ...(originalRequest ? { originalRequest } : {}) }, accountLifetime);
        } catch (error) {
            if (canGive() && followUpExecution.isCurrent()) recordFailure(error);
        } finally {
            openingHandover.current = false;
        }
    }, [accountLifetime, followUpExecution.execute, followUpExecution.executeValue, followUpExecution.isCurrent, recordFailure, reviewId, scope]);
    const openHandoverDraft = React.useCallback((subject: ReviewHandoverSubject, canGive: () => boolean) => {
        if (!reviewId) return;
        return withHandover(subject, canGive, ({ seed, originalRequest }, lifetime) => {
            const prompt = originalRequest && originalRequest !== subject.title
                ? `${seed.prompt}\n\nOriginal request:\n${originalRequest}` : seed.prompt;
            return openSessionAuthoringSeed({
                seed: { ...seed, prompt }, scope: lifetime.scope, accountLifetime: lifetime, isCurrent: canGive,
                recordAssociation: reviewHandoverRecord(reviewId, subject.round.ordinal),
                ...(task ? { reviewHandover: { reviewId, roundOrdinal: subject.round.ordinal, task } } : {}),
            });
        });
    }, [task, reviewId, withHandover]);

    const questions = React.useMemo(() => members.flatMap(member => member.questions
        .filter(question => question.status !== 'superseded').map(question => ({ member, question }))), [members]);
    const assumptions = React.useMemo(() => members.flatMap(member => member.assumptions
        .map(assumption => ({ member, assumption }))), [members]);
    const dockMembers = React.useMemo(() => (replyToQuestion ? [replyToQuestion.member] : members).filter(canFollowUp), [canFollowUp, members, replyToQuestion]);
    const followUp = React.useMemo(() => followUpOf(dockMembers), [dockMembers]);
    const dockRecipient = React.useMemo(() => recipientOf(dockMembers), [dockMembers]);
    const askContextOf = React.useCallback((asked: readonly Member[], rowId: string, runId?: string | null): ReviewFindingAskContext | null => asked.length > 0 ? {
        sessionId: asked[0]!.sessionId, serverId, accountLifetime, draftRunId: runId ?? asked[0]!.runId,
        recipient: recipientOf(asked), waitingLabel: waitingLabelOf(asked), endedRun: endedRunByRowId.get(rowId),
    } : null, [accountLifetime, endedRunByRowId, serverId]);
    const settledFindingId = openedReviewers?.settledFindingId ?? null;
    const reviewerSessionId = openedReviewers?.reviewerSessionId ?? null;
    const unavailableFollowUp = openedReviewers?.unavailableFollowUp ?? null;
    /** What the opened finding's own row adds: its reviewer's field, or why it can't be asked. */
    const openedConversation = React.useMemo(() => {
        if (settledFindingId === null) return null;
        const sources = openedSourcesByRowId.get(settledFindingId);
        const asked = sources?.map(source => source.member).filter(canFollowUp) ?? [];
        if (sources?.length && asked.length === 0) return null;
        if (unavailableFollowUp) return { rowId: settledFindingId, askContext: null, followUp: unavailableFollowUp };
        return { rowId: settledFindingId, askContext: askContextOf(asked, settledFindingId), followUp: asked.length > 0 ? followUpOf(asked)
            : reviewerSessionId !== null ? { available: false as const, reason: t('runs.openSession'), session: { sessionId: reviewerSessionId, serverId } }
            : { available: false as const, reason: describeReviewFollowUpFailure('review_follow_up_resume_unavailable') } };
    }, [askContextOf, canFollowUp, openedSourcesByRowId, reviewerSessionId, serverId, settledFindingId, unavailableFollowUp]);
    const scopeServerId = scope?.serverId;
    const scopeAccountId = scope?.accountId;
    const baseRowViews = React.useMemo(() => {
        const reviewContextFor = (comment: ReviewCommentV1 | null | undefined) =>
            scopeServerId && comment?.reviewId
                ? { serverId: scopeServerId, reviewId: comment.reviewId, commentId: comment.id }
                : undefined;
        const noOriginal: (typeof rows)[number]['sources'][number]['member']['originalByFindingId'][string] | null = null;
        const noFixCommit: ReturnType<typeof readReviewFindingFixCommitV1> = null;
        const noAppearance: ReturnType<typeof projectReviewFindingRoundStatusV1> = null;
        const noCurrentBodyMarkdown: ReturnType<typeof readReviewFindingRevisedBodyV1> = undefined;
        return record ? sealedRows.map(row => {
        const rowMembers = nativeSourcesByRowId.get(row.rowId)?.map(source => source.member).filter(canFollowUp) ?? [];
        // Who found it in the opened round; when nobody did, who reported it last before it.
        const upToRound = row.comment.appearances?.filter(appearance => appearance.roundOrdinal <= record.round.roundOrdinal) ?? [];
        const lastRound = Math.max(...upToRound.map(appearance => appearance.roundOrdinal));
        const reviewers = upToRound.filter(appearance => appearance.roundOrdinal === lastRound).map(appearance => {
            const reviewer = reviewRoundReviewerIdentity(record.round, appearance.reviewerId, record.roster);
            return { label: reviewer.name, backendId: reviewer.agentId ?? '' };
        });
        const fixed = isReviewFindingFixedV1(row.comment.state, undefined);
        const fixCheck = readReviewFindingFixCheckV1(row.comment, record.round, record.implementationRunIds);
        const appearance = projectReviewFindingRoundStatusV1(row.comment, record.round, record.rounds);
        const originRound = appearance === 'new' || (!row.comment.appearances?.length
            && (row.comment.roundOrdinal ?? 1) === record.round.roundOrdinal);
        return {
            rowId: row.rowId, finding: row.finding,
            reviewContext: reviewContextFor(row.comment),
            currentBodyMarkdown: readReviewFindingRevisedBodyV1(row.comment),
            taskOrigin: taskOriginOf([row.comment]),
            decision: readReviewFindingDecision(row.comment.reviewTriageStatus, row.comment.state, undefined),
            fixed,
            fixCheck,
            isFindingOriginRound: originRound,
            // The commit its fix recorded when it resolved the finding ("Fixed in a5c09e2").
            fixCommit: readReviewFindingFixCommitV1(row.comment, undefined),
            // A fixed finding has nothing left to decide: no decision control (and so no Fix it).
            decisionEditable: canAct && !isReviewFindingFixedV1(row.comment.state, undefined),
            undoDecisionRevision: canAct && onUndoDecision && scopeAccountId
                ? readOwnReviewFindingDecisionUndo(row.comment, scopeAccountId)?.serverRevision ?? null : null,
            decidable: true, reviewers,
            attribution: findingAttribution(reviewerCount, reviewers),
            original: noOriginal, followUp: rowMembers.length > 0 ? followUpOf(rowMembers) : null,
            threadEntries: threadEntriesByRowId.get(row.rowId) ?? EMPTY_THREAD,
            askContext: askContextOf(rowMembers, row.rowId),
            appearance,
            foundAgain: wasFixedReviewFindingFoundAgainV1(row.comment, appearance === 'still_there', record.round.startedAt),
            reworded: (threadEntriesByRowId.get(row.rowId) ?? EMPTY_THREAD).some(entry => entry.kind === 'comment'
                && isReviewFindingFoundAgainReplyV1(entry.comment, record.round.roundOrdinal)),
            // The round that opens a fixed finding again names itself as the reason.
            reopened: row.comment.state === 'open' && row.comment.transitions.some(transition => transition.fromState === 'resolved'
                && transition.toState === 'open' && transition.reason === reviewFindingFoundAgainReasonV1(record.round.roundOrdinal)),
        };
    }) : rows.map(row => {
        const rowMembers = row.sources.map(source => memberByRunId.get(source.member.runId)!);
        const asked = rowMembers.filter(canFollowUp);
        const displayedSource = row.sources.find(source => source.finding === row.finding);
        return {
            rowId: row.rowId,
            finding: row.finding,
            reviewContext: reviewContextFor(displayedSource?.comment),
            currentBodyMarkdown: noCurrentBodyMarkdown,
            taskOrigin: taskOriginOf(row.sources.flatMap(source => source.comment ? [source.comment] : [])),
            decision: rowDecision(row, NO_PENDING),
            fixed: rowFixed(row, NO_PENDING),
            fixCheck: undefined,
            isFindingOriginRound: false,
            fixCommit: noFixCommit,
            decisionEditable: canAct && !rowFixed(row, NO_PENDING),
            undoDecisionRevision: null,
            decidable: row.sources.some(source => source.comment !== null),
            reviewers: rowMembers.map(member => ({ label: member.reviewerLabel, backendId: member.backendId })),
            attribution: findingAttribution(reviewerCount, rowMembers.map(member => ({ label: member.reviewerLabel, backendId: member.backendId }))),
            original: displayedSource?.member.originalByFindingId[row.finding.id] ?? null,
            followUp: asked.length ? followUpOf(asked) : null,
            threadEntries: threadEntriesByRowId.get(row.rowId) ?? EMPTY_THREAD,
            askContext: askContextOf(asked, row.rowId, draftRunId),
            appearance: noAppearance,
            foundAgain: false,
            reworded: false,
            reopened: false,
        };
    });
    }, [accountLifetime, askContextOf, canAct, canFollowUp, draftRunId, memberByRunId, nativeSourcesByRowId, onUndoDecision,
        record, reviewerCount, rows, scopeAccountId, scopeServerId, sealedRows, serverId, threadEntriesByRowId]);

    const previousRows = React.useRef<readonly (Omit<(typeof baseRowViews)[number], 'fixCommit'> & Readonly<{ fixCommit: ReturnType<typeof readReviewFindingFixCommitV1> }>)[]>([]);
    const rowViews = React.useMemo(() => {
        const next = baseRowViews.map(row => {
            const root = rootById.get(row.rowId);
            const merged = rowById.get(row.rowId);
            const decision = root ? readReviewFindingDecision(root.reviewTriageStatus, root.state, pending[row.rowId])
                : merged ? rowDecision(merged, pending) : row.decision;
            const fixed = root ? isReviewFindingFixedV1(root.state, pending[row.rowId])
                : merged ? rowFixed(merged, pending) : row.fixed;
            const fixCommit = root ? readReviewFindingFixCommitV1(root, pending[row.rowId]) : row.fixCommit;
            const undoDecisionRevision = pending[row.rowId] === undefined ? row.undoDecisionRevision : null;
            return decision === row.decision && fixed === row.fixed && fixCommit === row.fixCommit
                && undoDecisionRevision === row.undoDecisionRevision ? row
                : { ...row, decision, fixed, fixCommit, undoDecisionRevision, decisionEditable: canAct && !fixed };
        });
        const retained = retainKeyedRows(previousRows.current, next, row => row.rowId);
        previousRows.current = retained;
        return retained;
    }, [baseRowViews, canAct, pending, rootById, rowById]);

    // The Home can have kept a choice whose reply was lost: a finding that shows the choice has nothing to say. A refusal
    // with a cause of its own needs something else than the same again.
    const unsavedChoiceByRowId = React.useMemo(() => {
        const unsaved = rowViews.flatMap((row): readonly (readonly [string, ReviewUnsavedChoice])[] => {
            const lost = lostChoices[row.rowId];
            if (!lost || (lost.choice === 'reopen' ? !row.fixed : row.decision === lost.choice)) return [];
            const { choice, cause } = lost;
            return [[row.rowId, { failure: cause, retry: cause === null || isFailureToReachHome(cause) || isFailureOfHomeItself(cause) || isUncausedFailureCode(cause.errorCode)
                ? () => choice === 'reopen' ? reopen(row.rowId) : decide(row.rowId, choice) : null }]];
        });
        return unsaved.length > 0 ? new Map(unsaved) : NO_UNSAVED_CHOICES;
    }, [decide, lostChoices, reopen, rowViews]);

    const createTask = React.useCallback(async (rowIds: readonly string[]): Promise<boolean> => {
        if (!canActRef.current) return false;
        const draft = buildReviewFindingTaskDraft(baseRowViews, rowIds);
        if (!draft) return false;
        setError(null);
        try {
            const result = await followUpExecution.execute('action.invoke', {
                action: { pluginId: TRIAGE_SOURCES_TARGET_PLUGIN_ID_V1, localId: 'tasks/open-create-v1' },
                input: draft,
            }, { retainEffectResult: true });
            if (result.ok && result.result && typeof result.result === 'object' && 'status' in result.result
                && result.result.status === 'applied') return true;
            if (!followUpExecution.isCurrent()) return false;
            recordFailure(result, t('common.error'));
        } catch (error) {
            if (followUpExecution.isCurrent()) recordFailure(error, t('common.error'));
        }
        return false;
    }, [followUpExecution.execute, followUpExecution.isCurrent, recordFailure, baseRowViews]);

    const createTaskForRow = React.useCallback(async (rowId: string) => { await createTask([rowId]); }, [createTask]);

    return {
        rows: rowViews,
        openHandoverDraft,
        withHandover,
        openedConversation,
        unavailableFindings,
        questions,
        assumptions,
        followUp,
        pendingQuestionByRowId,
        onDecide: decide,
        onUndoDecision: undoDecision,
        onDecideMany: bulkDecide,
        onReopen: reopen,
        onAsk: askAboutRow,
        createTask,
        onCreateTask: createTaskForRow,
        canFollowUp,
        dockMembers,
        dockRecipient,
        askReviewers,
        setReplyToQuestion,
        implement: {
            openPendingSession: fixStart.current?.lifetime === accountLifetime && fixStart.current?.sessionId
                ? () => {
                    const pending = fixStart.current;
                    if (pending?.lifetime === accountLifetime && pending?.sessionId && pending.lifetime.isCurrent()) openStartedSession(pending.sessionId);
                }
                : null,
            count: acceptedCount,
            eligible: eligibleForImplementation,
            chooseDestination,
            run: () => { fireAndForget(implementFixes(sessionId), { tag: 'useReviewFindingsModel.implementFixes' }); },
            runInSession: (sessionId: string, rowIds?: readonly string[]) => implementFixes(sessionId, rowIds),
            retryInSession: pendingApply && pendingApply.accountLifetime === accountLifetime
                ? pendingApply.kind === 'firstTurn' ? () => retryFirstTurn(pendingApply) : () => retryApply(pendingApply.sessionId, pendingApply.localIds)
                : null,
            runInNewSession: (rowIds?: readonly string[]) => applyPreparedPrompt('newSession', rowIds),
            copyPrompt: (rowIds?: readonly string[]) => applyPreparedPrompt('clipboard', rowIds),
            prepareDraft,
            send,
            retryForSelection,
            busy: isApplying,
            decisionsPending: hasPendingDecisions,
            disabled: !sessionId || acceptedCount === 0 || hasPendingDecisions || isApplying,
            destinationDisabled: acceptedCount === 0 || hasPendingDecisions || isApplying,
        },
        approval: followUpExecution.approval,
        error,
        failure,
        /** The choices that weren't saved, each at its finding. */
        unsavedChoiceByRowId,
        /** The last action found no Home to answer it. */
        failedToReachHome: isFailureToReachHome(failure),
        dismissHomeUnreachable,
    };
}
