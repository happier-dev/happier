import * as React from 'react';
import { isActionOutcomeUnknownErrorCodeV1, type ActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import { readActionFailureEnvelope } from '@happier-dev/protocol/actions/executor/actionFailureEnvelope';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import type {
    ReviewCommentBulkTransitionResponseV1,
    ReviewCommentEditResponseV1,
    ReviewCommentRedactResponseV1,
    ReviewCommentTransitionResponseV1} from '@happier-dev/protocol/reviews/comments/actions';
import type {
    ReviewCommentStateV1,
    ReviewCommentV1,
    ReviewCommentScopeV1,
} from '@happier-dev/protocol/reviews/comments/v1';
import { REVIEW_FINDINGS_VERIFY_AND_FIX_INSTRUCTIONS_V1, renderReviewFindingsForVerifyV1 } from '@happier-dev/protocol/reviews/reviewFindingsApplyInputV1';
import { readSessionComposerMessageAdmission } from '@/components/sessions/composer/readSessionComposerMessageAdmission';
import { IconButton } from '@/components/ui/buttons/IconButton';
import { TextLinkButton } from '@/components/ui/buttons/TextLinkButton';
import { ICON_SIZE } from '@/components/ui/icons/Icon';
import { SegmentedTabBar } from '@/components/ui/navigation/SegmentedTabBar';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { Text } from '@/components/ui/text/Text';
import { Modal } from '@/modal';
import { t, usePreferredLanguage } from '@/text';
import type { ActionId } from '@happier-dev/protocol/actions/actionIds';
import type { UiActionOperation } from '@/sync/ops/actions/frontDoorRuntimeActionExecutor';
import { presentActionExecutionFailure } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
import { useReviewCommentsWindow } from '@/components/sessions/reviews/findings/useReviewRunComments';
import type { ReviewRunCommentsTarget } from '@/sync/domains/reviews/comments/reviewRunComments';
import { randomUUID } from '@/platform/randomUUID';
import { createReviewCommentsActions } from '@/sync/domains/reviews/comments/actions';
import { serverAccountScopeKeySuffix, type ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import {
    recordReviewCommentWrites,
    refreshReviewCommentReply,
} from '@/sync/domains/reviews/comments/reviewRunComments';
import { partitionReviewComments, selectReviewComments } from '@/sync/domains/reviews/comments/selectors';
import {
    applyReviewCommentList,
    createEmptyReviewCommentsState,
} from '@/sync/domains/reviews/comments/store';

import { ReviewCommentsHeaderButton } from './ReviewCommentsHeaderButton';
import { ReviewCommentsHistoryView } from './ReviewCommentsHistoryView';
import type { ReviewCommentCardActions } from './ReviewCommentCard';
import { resolveReviewCommentBodyPromptDefault, resolveReviewCommentSnapshot } from './content';
import { resolveReviewCommentFileOpen } from './reviewCommentFileTarget';
import { useWorkspaceFileOpener } from '@/components/workspaces/files/useWorkspaceFileOpener';
import {
    ReviewCommentsPanel,
    type ReviewCommentBulkTransitionInput,
    type ReviewCommentBulkTransitionResult,
} from './ReviewCommentsPanel';
import {
    buildReviewCommentLabels,
    buildReviewCommentsHeaderLabels,
} from './sessionSurfaceLabels';

const ACTIVE_REVIEW_COMMENT_STATES: readonly ReviewCommentStateV1[] = [
    'proposed',
    'open',
    'delegated',
    'pending_review',
];

const REVIEW_COMMENT_UI_MUTATION_PREFIX = 'review-comment-ui';

type ReplyRecovery = Readonly<{
    refresh: () => ReturnType<typeof refreshReviewCommentReply>;
    reopenDraft: () => Promise<void>;
    checkedAbsent?: true;
}>;

type CommentMutationProblem = Readonly<{
    replyRecovery?: ReplyRecovery;
    failure: ActionExecuteFailure | null;
    recovery?: 'check-session' | 'check-session-after-failure' | 'refresh-comment';
}>;

function readCommentMutationFailure(error: unknown): ActionExecuteFailure | null {
    return readActionFailureEnvelope(error) ?? readActionFailureEnvelope(error instanceof Error ? error.cause : null);
}

async function sendCommentDelegation(send: () => Promise<unknown>,
    options?: Readonly<{ allowUnchanged: boolean }>): Promise<void | CommentMutationProblem> {
    let sent: unknown;
    try {
        sent = await send();
    } catch (error) {
        const failure = readCommentMutationFailure(error);
        if (failure && isActionOutcomeUnknownErrorCodeV1(failure.errorCode)) {
            return { failure, recovery: 'check-session' };
        }
        throw error;
    }
    if (options?.allowUnchanged && sent && typeof sent === 'object' && 'status' in sent && sent.status === 'unchanged') return;
    const admission = readSessionComposerMessageAdmission(sent);
    if (admission.kind === 'unaccepted') {
        const { receipt, code } = admission;
        return {
            failure: { ok: false, errorCode: code, error: code,
                ...(receipt?.status === 'rejected' ? { failureCause: receipt.failureCause,
                    details: receipt.details, effectAttempted: receipt.effectAttempted } : {}),
            },
            ...(!receipt || receipt.status === 'outcomeUnknown' ? { recovery: 'check-session' } : {}),
        };
    }
    const receipt = admission.receipt;
    if (receipt.status === 'failed' || receipt.status === 'cancelled') {
        // Draft custody can settle before delivery fails. The admitted input is already in the Session.
        return { failure: { ok: false, errorCode: receipt.code, error: receipt.code,
            ...('errorDetail' in receipt && receipt.errorDetail ? { details: receipt.errorDetail } : {}) },
            recovery: 'check-session-after-failure' };
    }
}

export type ReviewCommentsSessionSurfaceProps = Readonly<{
    /** The exact Home/Account owning this panel's executor and confirmed writes. */
    scope?: ServerAccountScope;
    projectId?: string;
    workspace?: ReviewCommentScopeV1['workspace'];
    workspaceId?: string;
    runId?: string;
    sessionId?: string;
    execute: (actionId: ActionId, input: unknown, options?: UiActionOperation) => Promise<unknown>;
    defaultPanelOpen?: boolean;
    /**
     * `external`: the host draws the disclosure itself (`ReviewCommentsHeaderButton compact` in its bar)
     * and owns `open`; this surface renders only the opened panel and reports its unresolved count.
     */
    header?: 'inline' | 'external';
    open?: boolean;
    onUnresolvedCountChange?: (count: number | null) => void;
    testID?: string;
}>;

function createReviewCommentClientMutationId(operation: string): string {
    return `${REVIEW_COMMENT_UI_MUTATION_PREFIX}:${operation}:${randomUUID()}`;
}

function trimPromptValue(value: string | null): string | null {
    const trimmed = value?.trim() ?? '';
    return trimmed.length > 0 ? trimmed : null;
}

export function ReviewCommentsSessionSurface(props: ReviewCommentsSessionSurfaceProps) {
    if (props.header === 'external' && props.open !== true) return null;
    // Retire reads, continuation and rows together when the addressed comment scope changes.
    const key = JSON.stringify([props.scope ? serverAccountScopeKeySuffix(props.scope) : null,
        props.projectId, props.workspace?.machineId, props.workspace?.path,
        props.workspaceId, props.sessionId, props.runId]);
    return <ScopedReviewCommentsSessionSurface key={key} {...props} />;
}

function ScopedReviewCommentsSessionSurface(props: ReviewCommentsSessionSurfaceProps) {
    const { theme } = useUnistyles();
    const { open: openWorkspaceFile, canOpen: canOpenWorkspaceFile } = useWorkspaceFileOpener();
    const resolveFileOpen = React.useCallback((comment: ReviewCommentV1) => resolveReviewCommentFileOpen(comment, {
        serverId: props.scope?.serverId, sessionId: props.sessionId, workspaceRefId: props.workspaceId, workspace: props.workspace,
    }), [props.scope?.serverId, props.sessionId, props.workspace, props.workspaceId]);
    const canOpenFile = React.useCallback((comment: ReviewCommentV1) => canOpenWorkspaceFile && resolveFileOpen(comment) !== null,
        [canOpenWorkspaceFile, resolveFileOpen]);
    const onOpenFile = React.useCallback((comment: ReviewCommentV1) => {
        const file = resolveFileOpen(comment);
        if (file) void openWorkspaceFile(file.target, file.options);
    }, [openWorkspaceFile, resolveFileOpen]);
    const language = usePreferredLanguage();
    const labels = React.useMemo(() => buildReviewCommentLabels(), [language]);
    const headerLabels = React.useMemo(() => buildReviewCommentsHeaderLabels(), [language]);
    const actions = React.useMemo(() => createReviewCommentsActions({ execute: props.execute }), [props.execute]);
    const [ownPanelOpen, setPanelOpen] = React.useState(props.defaultPanelOpen !== false);
    const externalHeader = props.header === 'external';
    const panelOpen = externalHeader ? props.open === true : ownPanelOpen;
    const [showHistory, setShowHistory] = React.useState(false);
    // The last action that failed: on the card it was taken on (null for a bulk action), with its retry.
    const [mutationFailure, setMutationFailure] = React.useState<CommentMutationProblem & Readonly<{ commentId: string | null; retry: () => void }> | null>(null);
    // Comments are read when the panel opens; until then the count is unknown, never "0".
    const [bulkTransitionResult, setBulkTransitionResult] = React.useState<ReviewCommentBulkTransitionResult | null>(null);
    const [selectedActiveStates, setSelectedActiveStates] = React.useState<readonly ReviewCommentStateV1[]>(
        ACTIVE_REVIEW_COMMENT_STATES,
    );
    const workspaceMachineId = props.workspace?.machineId;
    const workspacePath = props.workspace?.path;

    const serverId = props.scope?.serverId;
    const accountId = props.scope?.accountId;
    const target = React.useMemo<ReviewRunCommentsTarget | null>(() => {
        if (!serverId || !accountId) return null;
        const scope = { serverId, accountId };
        const run = props.runId ? { runId: props.runId } : {};
        if (props.sessionId) return { scope, sessionId: props.sessionId, ...run };
        if (workspaceMachineId && workspacePath) return { scope, workspace: { machineId: workspaceMachineId, path: workspacePath }, ...run };
        if (props.projectId) return { scope, projectId: props.projectId, ...(props.workspaceId ? { workspaceId: props.workspaceId } : {}), ...run };
        return props.workspaceId ? { scope, workspaceId: props.workspaceId, ...run } : null;
    }, [serverId, accountId, props.runId, props.sessionId, workspaceMachineId, workspacePath, props.projectId, props.workspaceId]);
    const comments = useReviewCommentsWindow({ target, enabled: panelOpen, execute: props.execute });
    const commentsState = React.useMemo(() => applyReviewCommentList(createEmptyReviewCommentsState(), {
        items: [...comments.comments], cursor: comments.cursor,
    }), [comments.comments, comments.cursor]);
    const loaded = comments.status === 'loaded' || comments.comments.length > 0;
    const loading = comments.status === 'loading' || comments.loadingMore;
    const loadFailed = !target || comments.status === 'failed' || comments.loadMoreFailed
        ? { cursor: comments.loadMoreFailed ? comments.cursor ?? undefined : undefined } : null;
    const loadComments = React.useCallback(async (cursor?: string) => {
        try {
            await (cursor ? comments.loadMore() : comments.refresh());
            setBulkTransitionResult(null);
        } catch { /* The shared owner retains rows and the failed page for explicit Retry. */ }
    }, [comments.loadMore, comments.refresh]);

    const allComments = React.useMemo(() => selectReviewComments(commentsState), [commentsState]);
    const activeComments = React.useMemo(() => partitionReviewComments(allComments).active, [allComments]);
    const activeCount = activeComments.length;
    const unresolvedCount = loaded && !commentsState.cursor ? activeCount : null;
    const onUnresolvedCountChange = props.onUnresolvedCountChange;
    React.useEffect(() => { onUnresolvedCountChange?.(unresolvedCount); }, [unresolvedCount, onUnresolvedCountChange]);
    const filteredActiveComments = React.useMemo(() => activeComments.filter(comment => selectedActiveStates.includes(comment.state)),
        [activeComments, selectedActiveStates]);
    // One empty sentence per cause: nothing yet, nothing closed yet, or the filters hide what there is.
    const activeLabels = React.useMemo(() => activeCount > 0 && filteredActiveComments.length === 0
        ? { ...labels, empty: t('files.reviewComments.durable.filteredEmpty') } : labels, [activeCount, filteredActiveComments.length, labels]);
    const historyLabels = React.useMemo(() => activeCount > 0
        ? { ...labels, empty: t('files.reviewComments.durable.historyEmpty') } : labels, [activeCount, labels]);
    const togglePanel = React.useCallback(() => {
        setPanelOpen((open) => !open);
    }, []);

    const upsertUpdatedComments = React.useCallback((updated: readonly ReviewCommentV1[]) => {
        if (props.scope) recordReviewCommentWrites(updated, props.scope);
    }, [props.scope]);

    const toggleActiveStateFilter = React.useCallback((state: ReviewCommentStateV1) => {
        setSelectedActiveStates((current) => current.includes(state)
            ? current.filter((item) => item !== state)
            : [...current, state]);
    }, []);

    const editComment = React.useCallback(async (comment: ReviewCommentV1) => {
        const nextBody = trimPromptValue(await Modal.prompt(
            t('files.reviewComments.durable.editPromptTitle'),
            t('files.reviewComments.durable.editPromptBody'),
            {
                defaultValue: resolveReviewCommentBodyPromptDefault(comment.body),
                confirmText: t('files.reviewComments.durable.edit'),
                cancelText: t('common.cancel'),
            },
        ));
        if (!nextBody) return;
        const response = await actions.edit({
            commentId: comment.id,
            reviewId: comment.reviewId,
            projectId: comment.projectId,
            workspace: comment.workspace,
            nextBody,
            expectedBodyVersion: comment.bodyVersion,
            expectedServerRevision: comment.serverRevision,
            clientMutationId: createReviewCommentClientMutationId('edit'),
        }) as ReviewCommentEditResponseV1;
        upsertUpdatedComments([response.comment]);
    }, [actions, upsertUpdatedComments]);

    const transitionComment = React.useCallback(async (input: Readonly<{
        comment: ReviewCommentV1;
        toState: ReviewCommentStateV1;
    }>) => {
        const response = await actions.transition({
            commentId: input.comment.id,
            reviewId: input.comment.reviewId,
            projectId: input.comment.projectId,
            workspace: input.comment.workspace,
            toState: input.toState,
            reason: t('files.reviewComments.durable.transitionReason'),
            expectedState: input.comment.state,
            expectedServerRevision: input.comment.serverRevision,
            clientMutationId: createReviewCommentClientMutationId('transition'),
        }) as ReviewCommentTransitionResponseV1;
        upsertUpdatedComments([response.comment]);
    }, [actions, upsertUpdatedComments]);

    const delegateComment = React.useCallback(async (original: ReviewCommentV1): Promise<void | CommentMutationProblem> => {
        if (!props.sessionId) return;
        if (original.finding && (original.reviewId || original.runId)) {
            if (!await comments.decide(original.id, 'accept')) throw new Error(t('runPage.review.couldNotSaveChoice'));
            return sendCommentDelegation(() => props.execute('review.apply', original.reviewId
                ? { sessionId: props.sessionId, reviewId: original.reviewId, commentIds: [original.id] }
                : { sessionId: props.sessionId, reviews: [{ runId: original.runId!, findings: [{ ...original.finding,
                    comment: { id: original.id, state: original.state, serverRevision: original.serverRevision,
                        projectId: original.projectId, workspace: original.workspace, sessionId: original.sessionId, runId: original.runId } }] }] }), { allowUnchanged: true });
        }
        const body = resolveReviewCommentBodyPromptDefault(original.body);
        if (body === undefined) throw new Error('review_comment_body_unavailable');
        const snapshot = resolveReviewCommentSnapshot(original.snapshot);
        const text = `${REVIEW_FINDINGS_VERIFY_AND_FIX_INSTRUCTIONS_V1}\n\nRead the current comment with reviews.comments.list before the first write. Use its current state and revision for compare-and-swap.\n\n${renderReviewFindingsForVerifyV1([{
            id: original.findingId ?? original.id,
            title: 'filePath' in original.anchor ? original.anchor.filePath : original.id,
            summary: body,
            anchor: original.anchor,
            ...(snapshot ? { snapshot } : {}),
            engineId: original.engineId, flags: original.flags, comment: original,
        }])}`;
        const problem = await sendCommentDelegation(() => props.execute('session.message.send', { sessionId: props.sessionId, message: text },
            { sessionMessageDisplayText: t('files.reviewComments.durable.headerTitle') }));
        if (problem) return problem;
        let comment = original;
        const transition = async (toState: ReviewCommentStateV1) => {
            const response = await actions.transition({
                commentId: comment.id, reviewId: comment.reviewId, projectId: comment.projectId, workspace: comment.workspace,
                toState, expectedState: comment.state, expectedServerRevision: comment.serverRevision,
                reason: t('files.reviewComments.durable.transitionReason'),
                clientMutationId: createReviewCommentClientMutationId('delegate'),
            }) as ReviewCommentTransitionResponseV1;
            comment = response.comment;
            upsertUpdatedComments([comment]);
        };
        try {
            if (comment.state === 'proposed' || comment.state === 'pending_review') await transition('open');
            if (comment.state !== 'delegated') await transition('delegated');
        } catch (error) {
            return { failure: readCommentMutationFailure(error), recovery: 'refresh-comment' };
        }
    }, [actions, comments.decide, props.execute, props.sessionId, upsertUpdatedComments]);

    const redactComment = React.useCallback(async (comment: ReviewCommentV1) => {
        const response = await actions.redact({
            commentId: comment.id,
            reviewId: comment.reviewId,
            projectId: comment.projectId,
            workspace: comment.workspace,
            expectedServerRevision: comment.serverRevision,
            redactBody: true,
            clientMutationId: createReviewCommentClientMutationId('redact'),
        }) as ReviewCommentRedactResponseV1;
        upsertUpdatedComments([response.comment]);
    }, [actions, upsertUpdatedComments]);

    const commentsById = React.useRef(commentsState.byId);
    commentsById.current = commentsState.byId;

    const bulkTransition = React.useCallback(async (input: ReviewCommentBulkTransitionInput) => {
        const groups = new Map<string, ReviewCommentV1[]>();
        for (const id of input.commentIds) {
            const comment = commentsById.current[id];
            if (!comment || comment.state === input.toState) continue;
            const key = JSON.stringify([comment.reviewId, comment.projectId, comment.workspace, comment.state]);
            const group = groups.get(key) ?? [];
            group.push(comment);
            groups.set(key, group);
        }
        const settled = await Promise.allSettled([...groups.values()].map(async (group) => {
            const first = group[0];
            if (!first) return null;
            return await actions.bulkTransition({
                reviewId: first.reviewId, projectId: first.projectId, workspace: first.workspace,
                commentIds: group.map((comment) => comment.id),
                expectedState: first.state,
                expectedServerRevisions: Object.fromEntries(group.map((comment) => [comment.id, comment.serverRevision])),
                toState: input.toState,
                reason: t('files.reviewComments.durable.bulkTransitionReason'),
                clientMutationId: createReviewCommentClientMutationId('bulk-transition'),
            }) as ReviewCommentBulkTransitionResponseV1;
        }));
        const updatedComments: ReviewCommentV1[] = [];
        const failed: ReviewCommentBulkTransitionResult['failed'][number][] = [];
        let bulkActionId: string | undefined;
        let firstError: unknown = null;
        let hasError = false;
        for (const entry of settled) {
            if (entry.status === 'rejected') {
                if (!hasError) {
                    hasError = true;
                    firstError = entry.reason;
                }
                continue;
            }
            const response = entry.value;
            if (!response) continue;
            updatedComments.push(...response.updated);
            bulkActionId = response.bulkActionId;
            failed.push(...response.failed.map((failure) => ({ commentId: failure.commentId, errorCode: failure.errorCode })));
        }
        if (updatedComments.length > 0) upsertUpdatedComments(updatedComments);
        if (bulkActionId) setBulkTransitionResult({ bulkActionId, failed });
        if (hasError) throw firstError;
    }, [actions, upsertUpdatedComments]);
    const runMutation = React.useCallback(async function runMutation(operation: () => Promise<void | CommentMutationProblem>, commentId: string | null = null) {
        setMutationFailure(null);
        let problem: void | CommentMutationProblem;
        try {
            problem = await operation();
        } catch (error) {
            problem = { failure: readCommentMutationFailure(error) };
        }
        if (problem) setMutationFailure({ ...problem, commentId, retry: () => void runMutation(operation, commentId) });
    }, []);
    /** A card's action runs on the comment as currently held, so a retry after a refresh uses its new revision. */
    const runCommentMutation = React.useCallback((comment: ReviewCommentV1, operation: (current: ReviewCommentV1) => Promise<void | CommentMutationProblem>) => runMutation(
        () => operation(commentsById.current[comment.id] ?? comment),
        comment.id,
    ), [runMutation]);
    const failureTestID = `${props.testID ?? 'review-comments'}-mutation-error`;
    const failurePresentation = React.useMemo(() => mutationFailure?.failure
        ? presentActionExecutionFailure(mutationFailure.failure, t('errors.operationFailed')) : null, [mutationFailure, language]);
    const renderMutationFailure = React.useCallback(() => {
        if (!mutationFailure) return null;
        const { replyRecovery } = mutationFailure;
        if (replyRecovery) {
            const refresh = async () => {
                const result = await replyRecovery.refresh().catch(() => 'unknown' as const);
                setMutationFailure(current => current !== mutationFailure ? current : result === 'saved' ? null
                    : { ...current, replyRecovery: { ...replyRecovery, checkedAbsent: result === 'absent' ? true : undefined } });
            };
            return <View testID={failureTestID} accessibilityRole="alert">
                <SurfaceStateCard
                    size="line"
                    kind="error"
                    title={t('toolView.pending.unknownTitle')}
                    reason={failurePresentation?.reason}
                    diagnosticCode={mutationFailure.failure?.errorCode}
                    action={{ label: t('files.reviewComments.durable.refresh'), onPress: () => void refresh(), testID: `${failureTestID}-refresh` }}
                    secondaryAction={replyRecovery.checkedAbsent
                        ? { label: t('files.reviewComments.durable.reply'), onPress: () => void replyRecovery.reopenDraft(), testID: `${failureTestID}-reply` }
                        : undefined}
                />
            </View>;
        }
        const { recovery } = mutationFailure;
        const uncertain = recovery === 'check-session';
        const refreshOnly = recovery === 'refresh-comment';
        const retry = !recovery;
        const checkSession = uncertain || recovery === 'check-session-after-failure';
        const reason = checkSession
            ? [uncertain ? null : failurePresentation?.reason, t('files.reviewComments.durable.delegationCheckSession')].filter(Boolean).join(' ')
            : failurePresentation?.reason;
        const refresh = { label: t('files.reviewComments.durable.refresh'), onPress: () => { setMutationFailure(null); void loadComments(); },
            testID: `${failureTestID}-refresh` };
        return <View testID={failureTestID} accessibilityRole="alert">
            <SurfaceStateCard
                size="line"
                kind="error"
                title={uncertain ? t('files.reviewComments.durable.delegationOutcomeUnknown')
                    : refreshOnly ? t('files.reviewComments.durable.delegationCommentNotUpdated')
                    : mutationFailure.commentId ? t('files.reviewComments.durable.actionFailed') : t('errors.operationFailed')}
                reason={reason}
                diagnosticCode={mutationFailure.failure?.errorCode}
                diagnosticDetail={failurePresentation?.technicalDetails.filter(detail => detail.key !== 'code')
                    .map(detail => `${detail.label}: ${detail.value}`).join('\n') || undefined}
                action={retry ? { label: t('common.retry'), onPress: mutationFailure.retry, testID: `${failureTestID}-retry` } : refresh}
                secondaryAction={retry ? refresh : undefined}
            />
        </View>;
    }, [mutationFailure, failureTestID, failurePresentation, loadComments, language]);
    const renderCardNotice = React.useCallback((comment: ReviewCommentV1) => mutationFailure?.commentId === comment.id ? renderMutationFailure() : null,
        [mutationFailure?.commentId, renderMutationFailure]);
    const historyCardActions = React.useMemo<ReviewCommentCardActions>(() => ({
        onOpenFile, canOpenFile,
        pendingDecision: (comment) => comments.pending[comment.id],
        onDecide: (comment, decision) => runCommentMutation(comment, async current => {
            if (!await comments.decide(current.id, decision)) throw new Error(t('runPage.review.couldNotSaveChoice'));
        }),
        onTransition: (input) => runCommentMutation(input.comment, (comment) => transitionComment({ ...input, comment })),
        renderNotice: renderCardNotice,
    }), [onOpenFile, canOpenFile, comments.pending, comments.decide, runCommentMutation, transitionComment, renderCardNotice, language]);
    const activeCardActions = React.useMemo<ReviewCommentCardActions>(() => ({
        ...historyCardActions,
        onEdit: (comment) => runCommentMutation(comment, editComment),
        onRedact: (comment) => runCommentMutation(comment, redactComment),
        ...(props.sessionId ? { onDelegate: (comment: ReviewCommentV1) => runCommentMutation(comment, delegateComment) } : {}),
    }), [historyCardActions, runCommentMutation, editComment, redactComment, props.sessionId, delegateComment]);
    const onReply = React.useCallback(async ({ parentCommentId }: Readonly<{ parentCommentId: string }>) => {
        if (!target) return;
        const draftTarget = target;
        async function openReply(defaultValue?: string) {
            const body = trimPromptValue(await Modal.prompt(
                t('files.reviewComments.durable.replyPromptTitle'),
                t('files.reviewComments.durable.replyPromptBody'),
                {
                    defaultValue,
                    confirmText: t('files.reviewComments.durable.reply'),
                    cancelText: t('common.cancel'),
                },
            ));
            if (!body) return;
            await runMutation(async () => {
                const clientMutationId = createReviewCommentClientMutationId('reply');
                try {
                    await comments.reply(parentCommentId, body, clientMutationId);
                } catch (error) {
                    const failure = readCommentMutationFailure(error);
                    if (!failure || !isActionOutcomeUnknownErrorCodeV1(failure.errorCode)) throw error;
                    return { failure, replyRecovery: {
                        refresh: () => refreshReviewCommentReply({ ...draftTarget, execute: props.execute, parentCommentId, clientMutationId }),
                        reopenDraft: () => openReply(body),
                    } };
                }
            }, parentCommentId);
        }
        await openReply();
    }, [comments.reply, props.execute, runMutation, target]);
    const onBulkTransition = React.useCallback((input: ReviewCommentBulkTransitionInput) => runMutation(() => bulkTransition(input)), [runMutation, bulkTransition]);
    const listFooter = React.useMemo(() => commentsState.cursor ? <TextLinkButton
        testID={`${props.testID ?? 'review-comments'}-load-more`}
        label={t('common.more')}
        disabled={loading}
        onPress={() => loadComments(commentsState.cursor ?? undefined)}
    /> : null, [commentsState.cursor, props.testID, loading, loadComments, language]);

    return (
        <View
            testID={props.testID}
            style={[styles.root, {
                borderBottomColor: theme.colors.border.default,
                backgroundColor: theme.colors.surface.base,
            }]}
        >
            {externalHeader ? null : <ReviewCommentsHeaderButton
                labels={headerLabels}
                unresolvedCount={unresolvedCount}
                expanded={panelOpen}
                onPress={togglePanel}
                testID={`${props.testID ?? 'review-comments'}-header`}
            />}
            {panelOpen ? (
                <View style={styles.panel}>
                    <View style={styles.bar}>
                        <View style={styles.tabs}>
                            <SegmentedTabBar
                                compact
                                segmentSizing="content"
                                tabs={[
                                    { id: 'active', label: t('files.reviewComments.durable.showActive'), testID: `${props.testID ?? 'review-comments'}-show-active` },
                                    { id: 'history', label: t('files.reviewComments.durable.showHistory'), testID: `${props.testID ?? 'review-comments'}-show-history` },
                                ]}
                                activeTabId={showHistory ? 'history' : 'active'}
                                onSelectTab={(tab) => setShowHistory(tab === 'history')}
                            />
                        </View>
                        <IconButton
                            testID={`${props.testID ?? 'review-comments'}-refresh`}
                            variant="plain"
                            iconName="arrows-clockwise"
                            iconSize={ICON_SIZE.sm}
                            accessibilityLabel={t('files.reviewComments.durable.refresh')}
                            // A returned promise is the button's own busy state while the read runs.
                            onPress={() => loadComments()}
                        />
                    </View>
                    {loadFailed ? (
                        <SurfaceStateCard size="line" kind="error" title={t('files.reviewComments.durable.loadFailed')}
                            action={{ label: t('common.retry'), onPress: () => void loadComments(loadFailed.cursor) }} />
                    ) : null}
                    {/* A card's failure sits with that card; only a bulk action's failure belongs to the whole list. */}
                    {mutationFailure && mutationFailure.commentId === null ? renderMutationFailure() : null}
                    {/* Until the first read lands the list is unknown: loading, never "No review comments yet". */}
                    {!loaded && !loadFailed ? (
                        <SurfaceStateCard size="line" kind="loading" title={t('common.loading')} />
                    ) : null}
                    {loaded && commentsState.cursor && !showHistory && selectedActiveStates.length !== ACTIVE_REVIEW_COMMENT_STATES.length
                        ? <Text variant="meta" style={{ color: theme.colors.text.secondary }}>{t('reviewWalkthrough.collection.filteredWithinLoaded')}</Text>
                        : null}
                    {!loaded ? null : showHistory ? (
                            <ReviewCommentsHistoryView
                                comments={allComments}
                                listFooter={listFooter}
                                labels={historyLabels}
                                serverId={props.scope?.serverId}
                                cardActions={historyCardActions}
                                onReply={onReply}
                                testID={`${props.testID ?? 'review-comments'}-history`}
                            />
                    ) : (
                        <ReviewCommentsPanel
                            comments={filteredActiveComments}
                            listFooter={listFooter}
                            labels={activeLabels}
                            selectedStates={selectedActiveStates}
                            stateOptions={ACTIVE_REVIEW_COMMENT_STATES}
                            onToggleState={toggleActiveStateFilter}
                            serverId={props.scope?.serverId}
                            cardActions={activeCardActions}
                            onReply={onReply}
                            onBulkTransition={onBulkTransition}
                            bulkTransitionResult={bulkTransitionResult}
                            testID={`${props.testID ?? 'review-comments'}-panel`}
                        />
                    )}
                </View>
            ) : null}
        </View>
    );
}

const styles = StyleSheet.create((theme) => ({
    // Under the Files bar the comments share the pane with the files: they size to what they hold and
    // give way past half the pane, so the comparison they are about always stays in view.
    root: { borderBottomWidth: 1, flexShrink: 1, minHeight: 0, maxHeight: '50%' },
    panel: { flexShrink: 1, minHeight: 0, gap: theme.space.s8, paddingHorizontal: theme.space.s16, paddingTop: theme.space.s8, paddingBottom: theme.space.s12 },
    bar: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: theme.space.s8 },
    tabs: { flexShrink: 1, minWidth: 0 },
}));
