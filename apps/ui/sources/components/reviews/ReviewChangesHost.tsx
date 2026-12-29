import * as React from 'react';
import { View } from 'react-native';
import { HappierPressable } from '@happier-dev/plugin-ui/presentation';
import { StyleSheet } from 'react-native-unistyles';
import type { ReviewCommentV1 } from '@happier-dev/protocol/reviews/comments/v1';
import type { ScmComparison } from '@happier-dev/protocol/scm/comparison';
import { resolveReviewSourceSessionIdV1, type ReviewRoundComparisonCaptureV1 } from '@happier-dev/protocol/reviews/reviewArtifactV1';

import { useHydrateSession } from '@/hooks/session/useHydrateSessionForRoute';
import { WorkspaceScmReviewBody, type ScmReviewComparisonChrome, type ScmReviewViewContext } from '@/components/projects/scm/WorkspaceScmReviewBody';
import { CapturedComparisonFilesView } from '@/components/sessions/files/comparison/CapturedComparisonFilesView';
import { resolveFilesComparisonLabel } from '@/components/sessions/files/comparison/filesComparison';
import { useCapturedScmComparison } from '@/components/sessions/files/comparison/useCapturedScmComparison';
import type { useScmDiffSummaryBinding } from '@/components/sessions/files/comparison/useScmDiffSummaryBinding';
import { useSessionScmDiffSummaryBinding } from '@/components/sessions/files/comparison/useSessionScmDiffSummaryBinding';
import { useWorkspaceScmDiffSummaryBinding } from '@/components/projects/scm/useWorkspaceScmDiffSummaryBinding';
import { useScmReviewedMarks, type ScmReviewedMarks } from '@/components/sessions/files/comparison/useScmReviewedMarks';
import { ScmWalkthroughEntry } from '@/components/sessions/files/walkthrough/ScmWalkthroughEntry';
import type { SessionScmReviewComparison, SessionScmReviewView } from '@/components/sessions/panes/details/sessionDetailsTabBuilders';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { resolveItemGroupContentHorizontalInsetPx } from '@/components/ui/lists/itemGroupSpacing';
import { useLayoutPresentationActive } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { withInlineCode } from '@/components/ui/text/InlineCode';
import { Text } from '@/components/ui/text/Text';
import { useCheckoutReachability, describeCheckoutUnreachable } from '@/components/workspaces/reachability/checkoutReachabilityModel';
import { requestActiveReviewFileForComparison } from '@/components/workspaces/scm/review/activeReviewFile';
import { useWorkspaceFileOpener } from '@/components/workspaces/files/useWorkspaceFileOpener';
import { Modal } from '@/modal';
import { SCM_REVIEW_LIMITS } from '@/scm/review/scmReviewLimits';
import { classifyMachineReadAccessRefusal } from '@/sync/domains/machines/machineDaemonRpcErrors';
import { scmReviewComparisonOfSource } from '@/sync/domains/scm/diffSummary/selection';
import { areServerAccountScopesEqual, type ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { useServerCredentialAccountScopeBinding } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import type { ScmDiffSummaryHost } from '@/sync/ops/scmDiffSummary/results';
import { t } from '@/text';

import { reviewSeverityLabel } from '@/components/sessions/reviews/findings/reviewFindingPresentation';
import { ReviewFindingCode } from './finding/ReviewFindingBody';
import { useReviewCommentDraftWriter } from './useReviewCommentDraftWriter';

import { ReviewCommentSnapshotView } from './ReviewCommentSnapshotView';
import { resolveReviewCommentBodyText, resolveReviewCommentSnapshot, splitReviewCommentBody } from './content';
import { buildReviewCommentLabels } from './sessionSurfaceLabels';
import { ReviewFindingAnchor, ReviewFindingAnchorContext } from './ReviewFindingAnchor';

type ReviewChangesView = 'files' | 'walkthrough';

export type ReviewChangesHostProps = Readonly<{
    reviewId: string;
    roundOrdinal: number;
    scope: ServerAccountScope;
    capture: ReviewRoundComparisonCaptureV1 | null;
    /** Hydrated comments already filtered by the detail's selected round and reviewers. */
    comments: readonly ReviewCommentV1[];
    view: ReviewChangesView;
    onSelectView: (view: ReviewChangesView) => void;
    onOpenComment: (commentId: string) => void;
    /** The opened Review's finding rows, sharing its decisions and row identities. */
    renderFileNotes?: ScmReviewComparisonChrome['renderFileNotes'];
    onOpenFile?: (path: string) => void;
    active?: boolean;
    /** The container already stands on its page's edge (an entry's tab), so the changes add no inset of their own. */
    contained?: true;
}>;

const ignore = () => {};
const NO_SCOPE_OPTIONS = [] as const;

function reportCommentError(error: string) {
    Modal.alert(t('common.error'), error);
}

/**
 * Without the full changes, each finding keeps its sealed code excerpt (lab `detail-nomachine`): the
 * finding's title and severity, then the captured lines in the shared code frame under their file.
 */
const ReviewEvidenceExcerptRow = React.memo(function ReviewEvidenceExcerptRow(props: Readonly<{
    comment: ReviewCommentV1;
    snapshot: ReturnType<typeof resolveReviewCommentSnapshot>;
    labels: ReturnType<typeof buildReviewCommentLabels>;
    onOpenComment: (commentId: string) => void;
}>) {
    const { comment, snapshot, labels, onOpenComment } = props;
    // A finding's own title names its excerpt; a plain comment falls back to its body's title line.
    const title = comment.finding?.title ?? splitReviewCommentBody(resolveReviewCommentBodyText(comment.body, labels)).title;
    const path = 'filePath' in comment.anchor ? comment.anchor.filePath : null;
    const line = comment.anchor.kind === 'line' ? comment.anchor.line
        : 'startLine' in comment.anchor ? comment.anchor.startLine : null;
    const handleOpen = React.useCallback(() => {
        onOpenComment(comment.id);
    }, [comment.id, onOpenComment]);
    const excerptProps = React.useMemo(
        () => (snapshot?.kind === 'text' ? capturedExcerpt(snapshot, path, line) : null),
        [line, path, snapshot],
    );
    // The computer cuts a finding's excerpt from one side of the file, so its lines follow each other. Lines a person
    // picked in the changes can mix added and deleted ones, and then no single numbering is right.
    const excerptLocated = line !== null && ((snapshot?.kind === 'text' && snapshot.source === 'workingTree') || comment.finding !== undefined);
    const singleCommentList = React.useMemo(() => [comment], [comment]);
    return <View style={excerptStyles.item}>
        <HappierPressable testID={`review-changes-excerpt:${comment.id}`} accessibilityRole="button"
            onPress={handleOpen} style={excerptStyles.head}>
            <Text variant="label" emphasis="semiBold" style={excerptStyles.title} numberOfLines={2}>
                {title ? withInlineCode(title) : path ?? t('common.open')}
            </Text>
            {comment.findingSeverity ? <Text variant="label" style={excerptStyles.severity}>
                {reviewSeverityLabel(comment.findingSeverity)}</Text> : null}
        </HappierPressable>
        {comment.anchor.kind === 'file' && comment.finding
            ? <ReviewFindingAnchor comment={comment} onOpen={onOpenComment} /> : null}
        {snapshot?.kind === 'text' && excerptProps ? <ReviewFindingCode
            unifiedDiff={excerptProps.unifiedDiff}
            highlightLineIds={excerptProps.highlightLineIds}
            path={path}
            located={excerptLocated}
            reviewComments={singleCommentList}
            reviewCommentSource={snapshot.source === 'workingTree' ? 'file' : 'diff'} /> : null}
        <ReviewCommentSnapshotView comment={comment} labels={labels} />
    </View>;
});

const ReviewEvidenceExcerpts = React.memo(function ReviewEvidenceExcerpts(props: Pick<ReviewChangesHostProps, 'comments' | 'onOpenComment'>) {
    const labels = React.useMemo(() => buildReviewCommentLabels(), []);
    const excerpts = React.useMemo(() => props.comments.flatMap(comment => {
        const snapshot = resolveReviewCommentSnapshot(comment.snapshot);
        return snapshot?.kind === 'none' ? [] : [{ comment, snapshot }];
    }), [props.comments]);
    if (excerpts.length === 0) return null;
    return <View testID="review-changes-sealed-excerpts" style={excerptStyles.list}>
        {excerpts.map(({ comment, snapshot }) => (
            <ReviewEvidenceExcerptRow
                key={comment.id}
                comment={comment}
                snapshot={snapshot}
                labels={labels}
                onOpenComment={props.onOpenComment}
            />
        ))}
    </View>;
});

/**
 * A captured excerpt as the finding's Where draws code: its lines numbered from where they sit in the file (the
 * numbers are drawn only when the excerpt knows them), the lines the finding is about banded. The lines go in as one context hunk under the file's diff header; a row's id
 * is `c:<raw line index>`, so the excerpt's first line follows the two file lines and the hunk header.
 */
function capturedExcerpt(snapshot: Readonly<{ beforeContext: readonly string[]; selectedLines: readonly string[]; afterContext: readonly string[] }>,
    path: string | null, startLine: number | null) {
    const lines = [...snapshot.beforeContext, ...snapshot.selectedLines, ...snapshot.afterContext];
    const first = Math.max(1, (startLine ?? 1) - snapshot.beforeContext.length);
    const file = path ?? 'excerpt';
    const header = [`--- a/${file}`, `+++ b/${file}`, `@@ -${first},${lines.length} +${first},${lines.length} @@`];
    const unifiedDiff = [...header, ...lines.map(text => ` ${text}`)].join('\n');
    const highlightLineIds = new Set(snapshot.selectedLines.map((_, index) => `c:${header.length + snapshot.beforeContext.length + index}`));
    return { unifiedDiff, highlightLineIds };
}

/** Explain why the full changes cannot be shown, then show the retained excerpts. */
export function ReviewChangesUnavailable(props: Pick<ReviewChangesHostProps, 'comments' | 'onOpenComment' | 'contained'> &
    (Readonly<{ reason: string | null }> | Readonly<{ noComparison: true }>)) {
    const noComparison = 'noComparison' in props;
    return <View style={[excerptStyles.list, props.contained ? null : excerptStyles.inset]}>
        <SurfaceStateCard testID="review-changes-unavailable" kind="empty" layout="inline"
            title={t(noComparison ? 'reviewWalkthrough.detail.noComparisonAvailable' : 'reviewWalkthrough.detail.noMachineTitle')}
            reason={noComparison ? undefined : props.reason ?? t('reviewWalkthrough.detail.noMachineReason')} />
        <ReviewEvidenceExcerpts comments={props.comments} onOpenComment={props.onOpenComment} />
    </View>;
}

const excerptStyles = StyleSheet.create((theme) => ({
    list: { gap: theme.space.s16 },
    // On the Review page's sheet edge, with the glance and tabs above it.
    inset: { paddingHorizontal: resolveItemGroupContentHorizontalInsetPx() },
    viewport: { flex: 1, minHeight: 0 },
    item: { gap: theme.space.s6 },
    head: { flexDirection: 'row', alignItems: 'baseline', gap: theme.space.s8, flexWrap: 'wrap' },
    title: { color: theme.colors.text.primary, flexShrink: 1 },
    severity: { color: theme.colors.text.secondary },
}));

export function ReviewChangesHost(props: ReviewChangesHostProps) {
    // A finding under its line opens the finding on this page.
    return <ReviewFindingAnchorContext.Provider value={props.onOpenComment}>
        <ScopedReviewChanges {...props} />
    </ReviewFindingAnchorContext.Provider>;
}

function ScopedReviewChanges(props: ReviewChangesHostProps) {
    const { resolution } = useServerCredentialAccountScopeBinding(props.scope.serverId);
    if (resolution.kind === 'resolving') return <SurfaceStateCard kind="loading" title={t('common.loading')} />;
    if (resolution.kind !== 'bound' || !areServerAccountScopesEqual(resolution.scope, props.scope)) return null;
    const capture = props.capture;
    const comparison = capture && scmReviewComparisonOfSource(capture.input.source, capture.input.comparisonId);
    if (!capture || !comparison) return <ReviewChangesUnavailable noComparison contained={props.contained} comments={props.comments} onOpenComment={props.onOpenComment} />;
    const identity = JSON.stringify([props.scope.serverId, props.scope.accountId, props.reviewId, props.roundOrdinal, capture.input.comparisonId]);
    return <BoundReviewChanges key={identity} {...props} identity={identity} capture={capture} comparison={comparison} />;
}

function BoundReviewChanges(props: ReviewChangesHostProps & Readonly<{
    identity: string;
    capture: ReviewRoundComparisonCaptureV1;
    comparison: SessionScmReviewComparison;
}>) {
    const presented = useLayoutPresentationActive() && props.active !== false;
    const { capture, comparison, identity, scope } = props;
    const { machineId } = capture.target;
    const { cwd } = capture.input;
    const sessionId = resolveReviewSourceSessionIdV1(capture);
    const { serverId } = scope;
    const host: ScmDiffSummaryHost = React.useMemo(() => ({ machineId }), [machineId]);
    const machine = React.useMemo(() => ({ machineId, basePath: cwd }), [machineId, cwd]);
    const workspaceScope = React.useMemo(() => ({ serverId, machineId, rootPath: cwd }), [serverId, machineId, cwd]);
    const reachability = useCheckoutReachability(workspaceScope);
    const [indexPageSize, setIndexPageSize] = React.useState<number | null>(null);
    const activeReviewFile = React.useMemo(() => ({ key: identity, presented, externalLifecycle: true }), [identity, presented]);
    const index = useCapturedScmComparison({ host, comparisonSessionId: sessionId, machine, identity: machine,
        serverId, comparison, active: presented && props.view === 'files' && !reachability.unreachable, indexPageSize });
    const [walkthroughComparison, setWalkthroughComparison] = React.useState<ScmComparison | null>(null);
    const readingMarks = presented && !reachability.unreachable;
    const marks = useScmReviewedMarks({ host, serverId, comparisonSessionId: sessionId,
        comparison: readingMarks ? index.comparison ?? walkthroughComparison : null,
        source: readingMarks && props.view === 'files'
            ? { repositoryRootPath: cwd, source: capture.input.source, changeKeys: [] } : undefined,
        observation: 'keyed' });
    const limits = SCM_REVIEW_LIMITS;
    const saveGutterComment = useReviewCommentDraftWriter(scope, props.reviewId, props.roundOrdinal);
    const openFile = React.useCallback((path: string) => {
        if (props.onOpenFile) props.onOpenFile(path);
        else requestActiveReviewFileForComparison(identity, path, comparison);
    }, [comparison, identity, props.onOpenFile]);
    const fileOpener = useWorkspaceFileOpener();
    const openPhoneFile = React.useCallback((path: string) => {
        if (props.onOpenFile) props.onOpenFile(path);
        else void fileOpener.openCaptured({ scope: workspaceScope, path, comparison,
            review: { reviewId: props.reviewId, roundOrdinal: props.roundOrdinal },
            ...(sessionId ? { comparisonSessionId: sessionId } : {}) });
    }, [comparison, fileOpener, props.onOpenFile, props.reviewId, props.roundOrdinal, sessionId, workspaceScope]);
    const selectView = React.useCallback((view: SessionScmReviewView) => {
        if (view !== 'commits') props.onSelectView(view);
    }, [props.onSelectView]);
    const scopeLabel = resolveFilesComparisonLabel(comparison, null);
    const renderFiles = React.useCallback((chrome: ScmReviewComparisonChrome) => (
        index.comparison ? <CapturedComparisonFilesView comparison={index.comparison}
            comparisonChrome={props.renderFileNotes ? { ...chrome, renderFileNotes: props.renderFileNotes } : chrome}
            host={host} comparisonSessionId={sessionId} serverId={serverId}
            workspaceScope={workspaceScope} activeReviewFile={activeReviewFile} marks={marks}
            onOpenFile={openPhoneFile}
            reviewComments={props.comments}
            {...limits} page={index.page} onLoadMore={index.loadMore} loadingMore={index.loading} error={index.error}
            onRefresh={index.retry} onUpsertReviewCommentDraft={saveGutterComment} onReviewCommentError={reportCommentError} /> : null
    ), [activeReviewFile, host, index.comparison, index.error, index.loadMore, index.loading, index.page, index.retry, limits, marks, openPhoneFile, props.comments, props.renderFileNotes, saveGutterComment, serverId, sessionId, workspaceScope]);
    const renderWalkthrough = React.useCallback((context: ScmReviewViewContext) => (
        <ReviewChangesWalkthrough context={context} capture={capture} comparison={comparison}
            scopeLabel={scopeLabel} serverId={serverId} machine={machine} marks={marks}
            onComparisonRead={setWalkthroughComparison}
            onOpenFile={context.layout === 'phone' ? openPhoneFile : openFile} />
    ), [capture, comparison, machine, marks, openFile, openPhoneFile, scopeLabel, serverId]);
    const unavailable = reachability.unreachable ? describeCheckoutUnreachable(reachability) : index.error;
    const notShared = !index.comparison && index.failure !== null && classifyMachineReadAccessRefusal(index.failure) === 'access-denied';
    if (reachability.unreachable || notShared) return <ReviewChangesUnavailable reason={notShared ? null : unavailable} contained={props.contained} comments={props.comments} onOpenComment={props.onOpenComment} />;
    const filesState = index.comparison ? null : unavailable ? <>
        <SurfaceStateCard size="line" kind="error" title={unavailable} action={{ label: t('common.retry'), onPress: index.retry }} />
        <ReviewEvidenceExcerpts comments={props.comments} onOpenComment={props.onOpenComment} />
    </> : <SurfaceStateCard kind="loading" title={t('common.loading')} />;
    // The changes keep the page's column, on the edge its sections and tabs stand on.
    return <View style={[props.contained ? null : excerptStyles.inset, excerptStyles.viewport]}><WorkspaceScmReviewBody hosted comparison={comparison} view={props.view} scopeLabel={scopeLabel}
        scopeOptions={NO_SCOPE_OPTIONS} onSelectComparison={ignore} onSelectView={selectView} rootPath={cwd}
        activeReviewFile={activeReviewFile} onVisibleFileRowCountChange={setIndexPageSize}
        explain={false} onExplainChange={ignore} filesState={filesState}
        renderFiles={renderFiles}
        renderWalkthrough={renderWalkthrough} /></View>;
}

type ReviewChangesWalkthroughProps = Readonly<{
    context: ScmReviewViewContext;
    capture: ReviewRoundComparisonCaptureV1;
    comparison: SessionScmReviewComparison;
    scopeLabel: string;
    serverId: string;
    machine: Readonly<{ machineId: string; basePath: string }>;
    marks: ScmReviewedMarks;
    onComparisonRead: (comparison: ScmComparison) => void;
    onOpenFile: (path: string) => void;
}>;

function ReviewChangesWalkthrough(props: ReviewChangesWalkthroughProps) {
    const sessionId = resolveReviewSourceSessionIdV1(props.capture);
    return sessionId ? <SessionReviewChangesWalkthrough {...props} sessionId={sessionId} />
        : <WorkspaceReviewChangesWalkthrough {...props} />;
}

function SessionReviewChangesWalkthrough(props: ReviewChangesWalkthroughProps & Readonly<{ sessionId: string }>) {
    useHydrateSession(props.sessionId, 'ReviewChangesHost', { serverId: props.serverId, hydrateMessages: false });
    const bound = useSessionScmDiffSummaryBinding({ sessionId: props.sessionId, serverId: props.serverId,
        comparison: props.comparison, output: 'walkthrough' });
    return <ReviewChangesWalkthroughView {...props} bound={bound} />;
}

function WorkspaceReviewChangesWalkthrough(props: ReviewChangesWalkthroughProps) {
    const bound = useWorkspaceScmDiffSummaryBinding({ machineId: props.machine.machineId, rootPath: props.machine.basePath,
        serverId: props.serverId, comparison: props.comparison, output: 'walkthrough' });
    return <ReviewChangesWalkthroughView {...props} bound={bound} />;
}

function ReviewChangesWalkthroughView(props: ReviewChangesWalkthroughProps & Readonly<{ bound: ReturnType<typeof useScmDiffSummaryBinding> }>) {
    const { capturedComparison } = props.bound;
    const { onComparisonRead } = props;
    React.useLayoutEffect(() => {
        if (capturedComparison) onComparisonRead(capturedComparison);
    }, [capturedComparison, onComparisonRead]);
    return <ScmWalkthroughEntry {...props.context} bound={props.bound} comparison={props.comparison} scopeLabel={props.scopeLabel}
        sessionId={resolveReviewSourceSessionIdV1(props.capture)} displayMachineId={props.machine.machineId} serverId={props.serverId}
        reviewedMarks={props.marks} onOpenFile={props.onOpenFile} />;
}
