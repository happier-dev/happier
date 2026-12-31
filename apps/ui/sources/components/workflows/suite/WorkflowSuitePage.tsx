import type { WorkflowBlockRemoval } from '@happier-dev/protocol/workflows/workflowDefinitionEditV1';
import * as React from 'react';
import { View } from 'react-native';

import type { AuthoringComposerScope } from '@/components/sessions/authoring/ScopedAuthoringComposer';
import type { SessionAuthoringControlFacts } from '@/components/sessions/authoring/controls/sessionAuthoringFieldControls';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { ListPresentationProvider } from '@/components/ui/lists/listPresentation';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { resolveWorkflowIssueBlockId, type WorkflowDraftValidation } from '@/sync/domains/workflows/workflowAuthoring';
import type { WorkflowEditorDraft } from '@/sync/domains/workflows/workflowEditorDraft';
import { t } from '@/text';

import { useWorkflowEditorSelector, type WorkflowEditorDraftStore } from '../editor/workflowEditorDraftStore';
import type { WorkflowBlockEditActionContext } from '../editor/workflowBlockEditActions';
import { formatWorkflowIssueText } from '../editor/workflowIssueText';
import { useWorkflowRunWindow, type WorkflowRunWindow } from '../library/workflowLibraryReads';
import { isTerminalWorkflowRunState } from '../presentation/workflowLifecyclePresentation';
import { WorkflowSentenceWhenHeadingContext } from '../sentence/WorkflowSentenceChip';
import { WorkflowPullRequestStartContext } from '../triggers/WorkflowTriggerTestsRow';
import { useWorkflowSuiteRunResults } from './useWorkflowSuiteRunResults';
import { SHOWN_SUITE_RUNS, WorkflowSuiteLastRuns } from './WorkflowSuiteLastRuns';
import type { SuitePlace } from './suiteStartingStateSources';
import { WorkflowSuitePullRequestSection } from './WorkflowSuitePullRequestSection';
import { WorkflowSuiteRepairsItem } from './WorkflowSuiteRepairsItem';
import { WorkflowSuiteStartingState } from './WorkflowSuiteStartingState';
import { WorkflowSuiteTests } from './WorkflowSuiteTests';

const NO_ISSUES: ReadonlyMap<string, string> = new Map();
const NO_RUNS: WorkflowRunWindow['rows'] = [];
const sameEntries = (left: ReadonlyMap<string, string>, right: ReadonlyMap<string, string>) => left.size === right.size
    && [...left].every(([id, text]) => right.get(id) === text);

/** What each step still needs, by the step it is said on. */
function readBlockIssues(draft: WorkflowEditorDraft, validation: WorkflowDraftValidation): ReadonlyMap<string, string> {
    const issues = new Map<string, string>();
    for (const issue of validation.issues) {
        if (issue.severity !== 'error') continue;
        const blockId = resolveWorkflowIssueBlockId(draft, issue);
        if (blockId !== null && !issues.has(blockId)) issues.set(blockId, formatWorkflowIssueText(issue, draft));
    }
    return issues.size === 0 ? NO_ISSUES : issues;
}

/**
 * A suite, as the editor shows it: what its last runs said, its tests, what they start from, where and when they
 * run. The draft, its history, validation, Run and every setting are the editor's own; this page only arranges them.
 */
export function WorkflowSuitePage(props: Readonly<{
    draftStore: WorkflowEditorDraftStore;
    readValidation: (draft: WorkflowEditorDraft) => WorkflowDraftValidation;
    revealIssues: boolean;
    onChange: WorkflowBlockEditActionContext['onChange'];
    onBlockRemoved?: (removal: WorkflowBlockRemoval) => void;
    onSelectBlock: (blockId: string | null) => void;
    onOpenStep: (blockId: string, anchorRef: React.RefObject<View | null>) => void;
    /** Shows the whole ordinary editor of its steps. */
    onEditSteps: () => void;
    /** Opens the one place of what the suite does by itself after its tests. */
    onOpenSuiteSettings: () => void;
    editable: boolean;
    /** Names the Agents the suite's settings choose between. */
    authoringFacts: SessionAuthoringControlFacts | undefined;
    composerScope: AuthoringComposerScope;
    /** A saved suite's own reference; its Runs are read by it. */
    currentWorkflowRef: string | null | undefined;
    accountLifetime: ServerAccountScopeLifetime | null | undefined;
    repository?: React.ComponentProps<typeof WorkflowSuiteTests>['repository'];
    /** The Runs of a suite that is a file in a repository, which only its host can tell apart. */
    repositoryRuns: WorkflowRunWindow | null;
    place: React.ReactNode;
    /** The computer and folder what it starts from is read on; `null` until somebody chose them. */
    startingPlace: SuitePlace | null;
    triggers: React.ReactNode;
    testIDPrefix: string;
}>): React.ReactElement {
    const { accountLifetime, currentWorkflowRef, draftStore, editable, onChange, readValidation, revealIssues } = props;
    const prefix = `${props.testIDPrefix}-suite`;
    const readsOwnRuns = props.repositoryRuns === null && currentWorkflowRef != null;
    const ownRuns = useWorkflowRunWindow(readsOwnRuns ? `source:${currentWorkflowRef}` : 'all',
        { enabled: readsOwnRuns, ...(accountLifetime === undefined ? {} : { accountLifetime }) });
    const runs = props.repositoryRuns ?? (readsOwnRuns ? ownRuns : null);
    const [allRuns, setAllRuns] = React.useState(false);
    const finished = React.useMemo(() => (runs?.rows ?? []).flatMap(({ id, summary }) => summary !== null && isTerminalWorkflowRunState(summary.state) ? [id] : []), [runs?.rows]);
    const newest = finished[0];
    const wanted = React.useMemo(() => {
        const shown = new Set((runs?.rows ?? []).slice(0, allRuns ? undefined : SHOWN_SUITE_RUNS).map((row) => row.id));
        return finished.filter((id) => id === newest || shown.has(id));
    }, [allRuns, finished, newest, runs?.rows]);
    const results = useWorkflowSuiteRunResults({ finishedRunIds: wanted, accountLifetime: runs?.accountLifetime ?? null });
    const issues = useWorkflowEditorSelector(draftStore, (draft) => revealIssues ? readBlockIssues(draft, readValidation(draft)) : NO_ISSUES, sameEntries);
    const onPullRequest = React.useMemo(() => <WorkflowSuitePullRequestSection draftStore={draftStore} onChange={onChange} editable={editable} testIDPrefix={`${prefix}-pull-request`} />,
        [draftStore, editable, onChange, prefix]);
    return (
        <View testID={prefix}>
            <ListPresentationProvider value="page" pageInsets="contained">
                {/* A suite nobody saved yet has no Runs to speak of. */}
                {runs === null ? null : <WorkflowSuiteLastRuns runs={runs} results={results} expanded={allRuns} onChangeExpanded={setAllRuns} testIDPrefix={prefix} />}
                <WorkflowSuiteTests draftStore={draftStore} onChange={props.onChange} onBlockRemoved={props.onBlockRemoved} onSelect={props.onSelectBlock}
                    onOpenStep={props.onOpenStep} onEditSteps={props.onEditSteps} editable={props.editable} runs={runs?.rows ?? NO_RUNS} results={results}
                    issues={issues} composerScope={props.composerScope} currentWorkflowRef={currentWorkflowRef} accountLifetime={accountLifetime} testIDPrefix={`${prefix}-tests`}
                    {...(props.repository === undefined ? {} : { repository: props.repository })} />
                <WorkflowSuiteStartingState draftStore={draftStore} onChange={props.onChange} editable={props.editable} place={props.startingPlace}
                    accountLifetime={accountLifetime} suiteId={props.repositoryRuns === null ? currentWorkflowRef : null} issues={issues} onOpenStep={props.onOpenStep} testIDPrefix={`${prefix}-starting`} />
                <ItemGroup title={t('workflowSuites.page.runsOn')} surface="none" constrainToContentWidth={false}>{props.place}</ItemGroup>
                {props.triggers === undefined || props.triggers === null ? null : (
                    <ItemGroup title={t('workflowSuites.page.when')} surface="none" constrainToContentWidth={false}>
                        <WorkflowPullRequestStartContext.Provider value={onPullRequest}>
                            <WorkflowSentenceWhenHeadingContext.Provider value>{props.triggers}</WorkflowSentenceWhenHeadingContext.Provider>
                        </WorkflowPullRequestStartContext.Provider>
                    </ItemGroup>
                )}
                <ItemGroup title={t('workflowSuites.page.afterwards')} constrainToContentWidth={false}>
                    <WorkflowSuiteRepairsItem testID={`${prefix}-repairs`} draftStore={draftStore} authoringFacts={props.authoringFacts} onPress={props.onOpenSuiteSettings} />
                </ItemGroup>
            </ListPresentationProvider>
        </View>
    );
}
