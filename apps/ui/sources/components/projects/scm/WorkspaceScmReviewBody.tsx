import * as React from 'react';
import { View } from 'react-native';
import { isJsonObject } from '@happier-dev/protocol/json/strictJsonValue';

import { ScmComparisonBar, SCM_COMPARISON_ACTIONS_GAP_PX, ScmComparisonExplainToggle, ScmComparisonStartReview, ScmComparisonViewSwitch } from '@/components/sessions/files/comparison/ScmComparisonBar';
import { ScmComparisonHeader } from '@/components/sessions/files/comparison/ScmComparisonHeader';
import { ScmComparisonPhoneHeader, type ScmComparisonMenuSection } from '@/components/sessions/files/comparison/ScmComparisonPhoneHeader';
import { ScmComparisonMoreMenu } from '@/components/sessions/files/comparison/ScmComparisonMoreMenu';
import { ScmComparisonScopePicker } from '@/components/sessions/files/comparison/ScmComparisonScopePicker';
import type { FilesComparisonScopeOption } from '@/components/sessions/files/comparison/filesComparison';
import { WalkthroughAnalysisFact, WalkthroughReviewedFact } from '@/components/sessions/files/walkthrough/WalkthroughAtoms';
import { WalkthroughExplainNotes, WalkthroughFileStops, WALKTHROUGH_EXPLAIN_COLUMN_WIDTH_PX } from '@/components/sessions/files/walkthrough/WalkthroughExplainNotes';
import { createWalkthroughCaptionFocus, WalkthroughCaptionLane } from '@/components/sessions/files/walkthrough/WalkthroughCaptions';
import { useWalkthroughCaptionCommands } from '@/components/sessions/files/walkthrough/useWalkthroughCaptionCommands';
import { useCurrentUiContextLocalCommands } from '@/components/appShell/currentUiContext/CurrentUiContextCommands';
import type { WalkthroughReading, WalkthroughReadingSummary } from '@/components/sessions/files/walkthrough/walkthroughReading';
import type { WalkthroughViewLayout } from '@/components/sessions/files/walkthrough/WalkthroughView';
import { ChangedFilesLayoutSwitch } from '@/components/sessions/panes/git/display/GitDisplayMenu';
import { useScmComparisonLayout } from './useScmComparisonLayout';
import { resolveSessionScmReviewViewLabel, type SessionScmReviewComparison, type SessionScmReviewView } from '@/components/sessions/panes/details/sessionDetailsTabBuilders';
import type { ChangedFilesReview } from '@/components/workspaces/scm/review/ChangedFilesReview';
import { acknowledgeActiveReviewFileRequest, publishActiveReviewFile, readActiveReviewFile, requestActiveReviewFile, useActiveReviewFileRequest } from '@/components/workspaces/scm/review/activeReviewFile';
import { scmComparisonKey } from '@/components/sessions/files/comparison/filesComparison';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { t } from '@/text';

export type ScmReviewComparisonChrome = NonNullable<React.ComponentProps<typeof ChangedFilesReview>['comparisonChrome']>;
const SHOW_FILES = 'walkthrough.files.show';
const READ_IN_WALKTHROUGH = 'walkthrough.files.read_in_walkthrough';
export type ScmReviewViewContext = Readonly<{
    layout: WalkthroughViewLayout;
    /**
     * The bar with a view's own actions and its menu rows (the wide `⋯`; on a phone, rows of the comparison menu).
     * `review` is the review's status once one exists (lab WT5-R6): it takes Start review's place on the wide bar,
     * and Start review moves into the `⋯`.
     */
    renderBar: (actions?: React.ReactNode, sections?: readonly ScmComparisonMenuSection[], review?: React.ReactNode) => React.ReactNode;
    onShowFiles: () => void;
    initialStopId?: string;
    /** Drawn inside a page that already names and heads the comparison (see `hosted`). */
    hosted?: boolean;
}>;

export type WorkspaceScmReviewBodyProps = Readonly<{
    comparison: SessionScmReviewComparison | null;
    view: SessionScmReviewView;
    views?: readonly SessionScmReviewView[];
    /** False where the host draws the views as its own tabs. */
    viewSwitch?: boolean;
    scopeLabel: string;
    scopeDetail?: string | null;
    scopeOptions: readonly FilesComparisonScopeOption[];
    onLoadMoreEvidenceSessions?: () => void;
    evidenceSessionId?: string;
    onSelectComparison: (comparison: SessionScmReviewComparison, evidenceSessionId?: string) => void;
    onSelectView: (view: SessionScmReviewView) => void;
    activeReviewFile?: Readonly<{ key: string; navigationKey?: string; presented: boolean }>;
    rootPath?: string | null;
    fileCount?: number | null;
    changeCount?: number | null;
    reading?: WalkthroughReading | null;
    readingSummary?: WalkthroughReadingSummary | null;
    explainEvidence?: Readonly<{ present?: (path: string) => void; matches: (path: string, unifiedDiff: string) => boolean }>;
    modelLabel?: string | null;
    /** The writing Agent's mark beside "Opus 5.5 read all 14", when its run names one. */
    analysisMark?: React.ReactNode;
    marksAvailable?: boolean;
    /** The Account marks are still being read: the reviewed fact holds its room, unseen. */
    marksPending?: boolean;
    explain: boolean;
    onExplainChange: (value: boolean) => void;
    onExplainDraft?: () => void;
    commitsCount?: number | null;
    onProposeCommits?: (() => void) | null;
    proposeCommits?: React.ReactNode;
    onStartReview?: () => void;
    /** Run QA on exactly this comparison; a row of the menu, under the same conditions as Start review. */
    onRunQa?: () => void;
    reviewDisabled?: boolean;
    reviewDisabledReason?: string | null;
    renderFiles: (chrome: ScmReviewComparisonChrome) => React.ReactNode;
    onVisibleFileRowCountChange?: (count: number) => void;
    filesState?: React.ReactNode;
    renderWalkthrough: (context: ScmReviewViewContext) => React.ReactNode;
    renderCommits?: (context: ScmReviewViewContext) => React.ReactNode;
    /**
     * The host's mode control (the Project page's Review | Git). It leads the one comparison bar, so a
     * host's mode and the review's views sit on one line; a stacked header keeps it on its own line above.
     */
    hostSwitch?: React.ReactNode;
    /** The host's own Files bar actions (the review comments disclosure), first in the bar's action group. */
    barActions?: React.ReactNode;
    /** The region a bar action opens (review comments): drawn under the Files bar, above the files. */
    barPanel?: React.ReactNode;
    /** The same host actions as rows of the Files menu (the bar's ⋯, or the phone header's menu). */
    barMenuSection?: ScmComparisonMenuSection | null;
    /**
     * Hosted by a page that already names the comparison, its scope and its state (a Review's Changes tab): the
     * bar is the view switch and its actions, without the scope, its file count or a review's status, on every
     * width; the Files header keeps only the person's marks; the Walkthrough draws no header of its own.
     */
    hosted?: boolean;
}>;

const REVIEW_VIEWS: readonly SessionScmReviewView[] = ['files', 'walkthrough'];
// The host control and the view switch read as one group, divided like the view switch from the scope.
const HOST_SWITCH_STYLE = { flexDirection: 'row', alignItems: 'center' } as const;
const HOST_SWITCH_STACKED_STYLE = { paddingHorizontal: 12, paddingTop: 8 } as const;

/** Explicit list navigation may choose a comparison; restoration stays on the tab's own channel. */
function useReviewFileRequest(requestKey: string | null, activeKey: string | null,
    props: WorkspaceScmReviewBodyProps, presented: boolean) {
    const focus = useActiveReviewFileRequest(requestKey);
    const handledFocus = React.useRef(focus?.comparison ? null : focus?.nonce ?? null);
    React.useEffect(() => {
        if (!focus || !presented || handledFocus.current === focus.nonce) return;
        if (focus.comparison && (!props.comparison || scmComparisonKey(focus.comparison) !== scmComparisonKey(props.comparison))) {
            props.onSelectComparison(focus.comparison);
            return;
        }
        if (focus.comparison && props.view !== 'files') {
            props.onSelectView('files');
            return;
        }
        handledFocus.current = focus.nonce;
        if (requestKey && focus.comparison) acknowledgeActiveReviewFileRequest(requestKey, focus.nonce);
        if (activeKey && requestKey !== activeKey) requestActiveReviewFile(activeKey, focus.path);
        props.onSelectView('files');
    }, [focus, presented, requestKey, activeKey, props.comparison, props.view, props.onSelectComparison, props.onSelectView]);
}

/** One comparison's Files/Walkthrough presentation. Hosts supply admitted evidence and effects. */
export const WorkspaceScmReviewBody = React.memo(function WorkspaceScmReviewBody(props: WorkspaceScmReviewBodyProps) {
    const activeKey = props.activeReviewFile?.key ?? null;
    const navigationKey = props.activeReviewFile?.navigationKey ?? null;
    const presenterId = React.useId();
    const presented = props.activeReviewFile?.presented === true;
    React.useEffect(() => {
        if (!activeKey) return;
        const activePath = readActiveReviewFile(activeKey).activePath;
        for (const key of [activeKey, navigationKey]) {
            if (key) publishActiveReviewFile(key, { presented, activePath, presenterId });
        }
        return () => {
            for (const key of [activeKey, navigationKey]) {
                if (key) publishActiveReviewFile(key, { presented: false, activePath: null, presenterId });
            }
        };
    }, [activeKey, navigationKey, presented, presenterId]);
    useReviewFileRequest(activeKey, activeKey, props, presented);
    useReviewFileRequest(navigationKey, activeKey, props, presented);
    const hosted = props.hosted === true;
    // A saved Review can start paging its capture before the host lays out its body.
    const { onLayout, stacked, rail, visibleFileRowCount } = useScmComparisonLayout({ estimateInitialFileRowCount: hosted });
    React.useEffect(() => {
        if (presented && props.view === 'files' && visibleFileRowCount !== null) props.onVisibleFileRowCountChange?.(visibleFileRowCount);
    }, [presented, props.view, visibleFileRowCount, props.onVisibleFileRowCountChange]);
    const views = props.views ?? REVIEW_VIEWS;
    const reading = props.reading;
    const readingHeader = reading ?? props.readingSummary;
    const stopCount = reading?.stops.length ?? props.readingSummary?.stopCount ?? 0;
    // Explicit code navigation reveals the active file; a view switch retains Files' own scroll and folding.
    const showFiles = React.useCallback(() => {
        if (activeKey) {
            const path = readActiveReviewFile(activeKey).activePath;
            if (path) requestActiveReviewFile(activeKey, path);
        }
        props.onSelectView('files');
    }, [activeKey, props.onSelectView]);
    const comparisonKey = props.comparison ? scmComparisonKey(props.comparison) : null;
    const [walkthroughLanding, setWalkthroughLanding] = React.useState<{ comparisonKey: string | null; stopId: string } | null>(null);
    React.useEffect(() => {
        if (props.view !== 'walkthrough') setWalkthroughLanding(null);
    }, [props.view]);
    const readInWalkthrough = React.useCallback((stopId: string) => {
        setWalkthroughLanding({ comparisonKey, stopId });
        props.onSelectView('walkthrough');
    }, [comparisonKey, props.onSelectView]);
    // Explain's line captions: one pairing per comparison body, read by the notes and by each captioned file's code.
    const [captionFocus] = React.useState(createWalkthroughCaptionFocus);
    const captioned = props.explain && reading && reading.captionsByPath.size > 0 ? reading : null;
    const filesReady = props.view === 'files' && !props.filesState;
    useWalkthroughCaptionCommands(captionFocus, filesReady ? captioned?.captionsByPath ?? null : null);
    useCurrentUiContextLocalCommands(props.view === 'walkthrough' && views.includes('files') ? [{
        key: SHOW_FILES,
        title: t('walkthrough.none.showFiles'),
        description: `${SHOW_FILES} — Show the active file in Files.`,
        invoke: showFiles,
    }] : filesReady && props.explain && reading?.stops.length && views.includes('walkthrough') ? [{
        key: READ_IN_WALKTHROUGH,
        title: t('walkthrough.explain.readInWalkthrough'),
        description: `${READ_IN_WALKTHROUGH} — Open a stop from Files Explain with {stopId: string} from the walkthrough.`,
        invoke(input) {
            if (!isJsonObject(input) || typeof input.stopId !== 'string') return false;
            const stopId = input.stopId;
            if (!reading.stops.some((stop) => stop.id === stopId)) return false;
            readInWalkthrough(stopId);
            return true;
        },
    }] : [], { contextKey: comparisonKey ?? undefined });
    const { chrome, renderBar, renderStateBar } = React.useMemo(() => {
        // An empty comparison says so once, in the review's own empty state: the bar and the stacked header
        // keep the scope's name but don't add "0 files" beside it.
        const countShown = (fileCount: number | null) => (fileCount === 0 ? null : fileCount);
        const renderLeading = (fileCount: number | null) => <>
            {props.hostSwitch ? <View style={HOST_SWITCH_STYLE}>{props.hostSwitch}</View> : null}
            {props.viewSwitch === false ? null : <ScmComparisonViewSwitch view={props.view} views={views} onSelect={props.onSelectView} commitsCount={props.commitsCount}
                divided={!hosted} />}
            {hosted ? null : <ScmComparisonScopePicker options={props.scopeOptions} current={props.comparison} currentLabel={props.scopeLabel}
                currentEvidenceSessionId={props.evidenceSessionId}
                fileCount={countShown(fileCount)} onSelect={props.onSelectComparison} onLoadMoreEvidenceSessions={props.onLoadMoreEvidenceSessions} />}
        </>;
        // A comparison with no changes has nothing to review or to commit: no action is offered for it.
        const noChanges = props.fileCount === 0;
        const onStartReview = noChanges ? undefined : props.onStartReview;
        const onRunQa = noChanges ? undefined : props.onRunQa;
        const runQaSection: ScmComparisonMenuSection | null = onRunQa ? {
            id: 'run-qa',
            items: [{ id: 'start', testID: 'scm-comparison-run-qa', title: t('reviewWalkthrough.start.tryIt.runQa'),
                disabled: props.reviewDisabled, subtitle: props.reviewDisabledReason ?? undefined }],
            onSelect: () => { if (!props.reviewDisabled) onRunQa(); },
        } : null;
        const withRunQa = (sections?: readonly ScmComparisonMenuSection[]) => runQaSection ? [runQaSection, ...(sections ?? [])] : sections;
        const proposeCommits = noChanges ? null : props.proposeCommits;
        const onProposeCommits = noChanges ? null : props.onProposeCommits;
        const trailing = <>
            {onStartReview ? <ScmComparisonStartReview disabled={props.reviewDisabled} disabledReason={props.reviewDisabledReason}
                onPress={onStartReview} /> : null}
            {proposeCommits}
        </>;
        // Once a review exists its status holds Start review's place (lab WT5-R6), so the bar stays one row; a
        // second review is still one choice away, as the first row of the `⋯`.
        const startReviewSection: ScmComparisonMenuSection | null = onStartReview ? {
            id: 'review',
            items: [{ id: 'start', testID: 'scm-comparison-start-review', title: t('scmComparison.startReview'),
                disabled: props.reviewDisabled, subtitle: props.reviewDisabledReason ?? undefined }],
            onSelect: () => { if (!props.reviewDisabled) onStartReview(); },
        } : null;
        // The phone menu already lists Start review and Propose commits as rows; only the view's own parts join it.
        const renderPhoneHeader = (fileCount: number | null, actions?: React.ReactNode, sections?: readonly ScmComparisonMenuSection[], fileActions = true) => <ScmComparisonPhoneHeader
            view={props.view} views={views} scope={{ options: props.scopeOptions, current: props.comparison,
                currentEvidenceSessionId: props.evidenceSessionId,
                currentLabel: props.scopeLabel, fileCount: countShown(fileCount), onSelect: props.onSelectComparison,
                onLoadMoreEvidenceSessions: props.onLoadMoreEvidenceSessions }}
            onSelectView={props.onSelectView}
            onStartReview={noChanges ? null : onStartReview ?? (() => {})} reviewDisabled={props.reviewDisabled || !onStartReview || !fileActions}
            reviewDisabledReason={props.reviewDisabledReason} onProposeCommits={fileActions ? onProposeCommits : null} extraActions={actions} sections={sections} />;
        // The host's actions belong to the files they act on (the review comments panel opens over Files).
        const withBarMenu = (sections?: readonly ScmComparisonMenuSection[]) => withRunQa(props.barMenuSection ? [props.barMenuSection, ...(sections ?? [])] : sections);
        const renderBar = (actions?: React.ReactNode, sections?: readonly ScmComparisonMenuSection[], review?: React.ReactNode) => {
            if (hosted) return <ScmComparisonBar leading={renderLeading(null)}
                trailing={<>{actions}{sections ? <ScmComparisonMoreMenu sections={sections} interactiveTargetGapPx={SCM_COMPARISON_ACTIONS_GAP_PX} /> : null}</>} />;
            if (stacked) return renderPhoneHeader(props.fileCount ?? readingHeader?.source.fileCount ?? null, <>{actions}{review}</>, withRunQa(sections));
            const menu = review && startReviewSection ? [startReviewSection, ...(withRunQa(sections) ?? [])] : withRunQa(sections);
            return <ScmComparisonBar leading={renderLeading(props.fileCount ?? null)}
                trailing={<>{actions}{review ? <>{review}{proposeCommits}</> : trailing}{menu ? <ScmComparisonMoreMenu sections={menu} interactiveTargetGapPx={SCM_COMPARISON_ACTIONS_GAP_PX} /> : null}</>} />;
        };
        // While a state stands in for the files (loading, not a repository, unreachable), the bar keeps its
        // place and its views, but nothing offers to act on files that are not there.
        const renderStateBar = () => stacked && !hosted
            ? renderPhoneHeader(null, undefined, undefined, false)
            : <ScmComparisonBar leading={renderLeading(null)} trailing={props.barActions} />;
        const chrome: ScmReviewComparisonChrome = {
            // On a phone the stacked header under this one counts the files; the phone header names only the scope.
            renderBar: stacked && !hosted ? (_coverage, actions, sections) => renderPhoneHeader(null, actions, withBarMenu(sections)) : undefined,
            renderBarLeading: (coverage) => renderLeading(coverage.fileCount),
            barTrailing: <>{props.barActions}{trailing}</>,
            belowBar: props.barPanel,
            menuSections: withBarMenu(),
            // An empty comparison has nothing to head or explain: the review's own empty state stands alone.
            renderHeader: (coverage, facts) => coverage.fileCount === 0 && !readingHeader ? null : <><ScmComparisonHeader
                viewLabel={resolveSessionScmReviewViewLabel(props.view)} scopeLabel={props.scopeLabel} scopeDetail={props.scopeDetail} hosted={hosted}
                title={readingHeader?.title ?? null} coverage={coverage} changeCount={props.changeCount ?? readingHeader?.source.changeCount ?? null}
                analysis={readingHeader?.analysis ? <WalkthroughAnalysisFact parts={readingHeader.analysis.parts} analysed={readingHeader.analysis.analysed}
                    total={readingHeader.analysis.total} model={props.modelLabel} stopped={readingHeader.phase === 'cancelled' || readingHeader.phase === 'failed'}
                    unavailableCount={readingHeader.source.unavailableCount} mark={props.analysisMark} /> : null}
                reviewed={<>{readingHeader && (props.marksAvailable || props.marksPending) ? <WalkthroughReviewedFact count={readingHeader.reviewedCount} total={stopCount} pending={!props.marksAvailable} /> : null}
                    {facts?.viewed ?? null}</>}
                changedSinceViewedCount={facts?.changedSinceViewedCount} notShown={facts?.notShown}
                stacked={stacked} accessoryPlacement={stacked || !rail ? 'below' : 'trailing'} accessory={<>
                    {readingHeader ? <ScmComparisonExplainToggle value={props.explain} onChange={props.onExplainChange} /> : null}
                    {facts?.viewedFilter ?? null}
                    {stacked ? <ChangedFilesLayoutSwitch testIDPrefix="scm-comparison-layout" /> : null}
                </>} />
                {/* No walkthrough from the session that made these changes: Files offers one (lab p-changes FILES). */}
                {/* On the header's own inset, so its mark and Explain line up with "Files" above, not the rail's edge. */}
                {!readingHeader && props.onExplainDraft ? <View style={{ paddingVertical: 8, paddingHorizontal: stacked ? 16 : 24 }}>
                    <SurfaceStateCard testID="scm-comparison-explain-with-agent" kind="empty" layout="inline" iconName="sparkle"
                        title={t('projects.review.noWalkthroughTitle')}
                        reason={t('projects.review.noWalkthroughBody', { count: coverage.fileCount ?? 0 })}
                        action={{ label: t('projects.review.explain'), onPress: props.onExplainDraft,
                            testID: 'scm-comparison-explain-with-agent-action' }} />
                </View> : null}</>,
            indexPlacement: stacked ? 'phone' : rail ? 'rail' : 'stream',
            rootPath: props.rootPath,
            presentFileEvidence: props.explain && reading ? props.explainEvidence?.present : undefined,
            matchesHunkEvidence: props.explain && reading ? props.explainEvidence?.matches : undefined,
            renderHunkNotes: props.explain && reading ? (path, hunkIndex, placement) => <WalkthroughExplainNotes
                reading={reading} path={path} hunkIndex={hunkIndex} placement={placement} onReadInWalkthrough={readInWalkthrough}
                captionFocus={captioned ? captionFocus : null} /> : null,
            renderLineCaptions: captioned ? (path, unifiedDiff, renderDiff) => {
                const captions = captioned.captionsByPath.get(path);
                return captions ? <WalkthroughCaptionLane path={path} captions={captions} focus={captionFocus} unifiedDiff={unifiedDiff}
                    onReadInWalkthrough={readInWalkthrough}>{renderDiff}</WalkthroughCaptionLane> : null;
            } : null,
            hunkNotesColumnWidth: WALKTHROUGH_EXPLAIN_COLUMN_WIDTH_PX,
            renderIndexAccessory: props.explain && reading ? (path) => <WalkthroughFileStops reading={reading} path={path} /> : null,
        };
        return { chrome, renderBar, renderStateBar };
    }, [stacked, hosted, rail, views, props.viewSwitch, reading, readingHeader, stopCount, readInWalkthrough, props.hostSwitch, props.view, props.onSelectView,
        props.commitsCount, props.scopeOptions, props.comparison, props.scopeLabel, props.evidenceSessionId,
        props.onSelectComparison, props.onLoadMoreEvidenceSessions, props.fileCount, props.onStartReview, props.onRunQa, props.proposeCommits, props.onProposeCommits,
        props.reviewDisabled, props.reviewDisabledReason, props.barMenuSection, props.barActions, props.barPanel,
        props.scopeDetail, props.changeCount, props.modelLabel, props.analysisMark, props.marksAvailable,
        props.marksPending, props.explain, props.explainEvidence, props.onExplainChange, props.onExplainDraft, props.rootPath, captioned, captionFocus]);
    const context: ScmReviewViewContext = {
        layout: stacked ? 'phone' : rail ? 'wide' : 'narrow',
        renderBar,
        onShowFiles: showFiles,
        initialStopId: walkthroughLanding && walkthroughLanding.comparisonKey === comparisonKey ? walkthroughLanding.stopId : undefined,
        hosted,
    };
    return <View style={{ flex: 1, minHeight: 0 }} onLayout={onLayout}>
        {stacked && props.hostSwitch ? <View style={HOST_SWITCH_STACKED_STYLE}>{props.hostSwitch}</View> : null}
        {props.view === 'walkthrough' ? props.renderWalkthrough(context)
            : props.view === 'commits' && props.renderCommits ? props.renderCommits(context)
                : props.filesState ? <>{renderStateBar()}{props.filesState}</> : props.renderFiles(chrome)}
    </View>;
});
