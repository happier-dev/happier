import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { HAPPIER_CHOICE_ROW_METRICS, HAPPIER_STATE_LINE_METRICS, HappierBodyEdgeContext, HappierField, HappierPressable, HappierRadioChoiceList, joinHappierFacts, type HappierRadioChoiceOption } from '@happier-dev/plugin-ui/presentation';
import { formatWorkflowDefinitionRefV1, WORKFLOW_REPOSITORY_DIRECTORY_V1, WorkflowRepositoryPathV1Schema } from '@happier-dev/protocol/workflows/workflowDefinitionRefV1';
import { projectReviewTryItFeaturesV1, type ReviewTryItRecordingV1 } from '@happier-dev/protocol/reviews/reviewTryItV1';
import { serializeWorkflowDocumentYamlV1 } from '@happier-dev/protocol/workflows/workflowDocumentV1';
import type { WorkflowDefinitionV1 } from '@happier-dev/protocol/workflows/workflowV1';
import type { WorkflowProjectTargetV1 } from '@happier-dev/protocol/workflows/workflowWorkspaceV1';

import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { CorePluginUiPresentationScope } from '@/components/plugins/surfaces/CorePluginUiPresentationScope';
import { buildPluginAppPageRoutePath } from '@/components/plugins/pages/pluginAppPageRoutePath';
import { usePluginUiTheme } from '@/components/plugins/surfaces/pluginUiThemeProjection';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { TextLinkButton } from '@/components/ui/buttons/TextLinkButton';
import { showTextComparison } from '@/components/ui/code/diff/TextComparisonModal';
import { FieldTextInput } from '@/components/ui/forms/FieldTextInput';
import { ActivitySpinner } from '@/components/ui/feedback/ActivitySpinner';
import { Icon, ICON_SIZE } from '@/components/ui/icons/Icon';
import { focusRingStyle } from '@/components/ui/interactions/interactionFeedback';
import { DisclosureCaret } from '@/components/ui/lists/DisclosureCaret';
import { SelectionCheckGlyph } from '@/components/ui/selection/SelectionCheckGlyph';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { Text } from '@/components/ui/text/Text';
import { useReviewWorkflowCapture } from '@/components/workflows/authoring/useReviewWorkflowCapture';
import { useWorkflowCheckoutProject, WorkflowCheckoutNeedsProject } from '@/components/workflows/library/WorkflowCheckoutProject';
import { WorkflowRepositoryTarget } from '@/components/workflows/library/WorkflowRepositorySection';
import { isRepositoryWorkflowNameTaken } from '@/components/workflows/presentation/repositoryWorkflowPresentation';
import { resolveWorkflowProblemPresentation, type WorkflowProblemPresentation } from '@/components/workflows/presentation/workflowProblemPresentation';
import { WorkflowStartRefusal } from '@/components/workflows/run/WorkflowStartRefusal';
import { useWorkflowComposerStart } from '@/components/workflows/run/useWorkflowComposerStart';
import { useWorkflowRunComposerModal } from '@/components/workflows/run/useWorkflowRunComposerModal';
import { Typography } from '@/constants/Typography';
import { useEventCallback } from '@/hooks/ui/useEventCallback';
import { Modal, type CustomModalInjectedProps } from '@/modal';
import { ModalCardFooterActions } from '@/modal/components/card/ModalCardFooterActions';
import { useFlowSheetGutterPx } from '@/modal/components/card/ModalCardFrame';
import { useModalCardChrome } from '@/modal/components/card/useModalCardChrome';
import type { CustomModalChromeCardConfig } from '@/modal/types';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { workflowRepositoryFileName } from '@/sync/domains/workflows/workflowRepositoryFileName';
import { allocateWorkflowDefinitionId, createWorkflowDefinition } from '@/sync/domains/workflows/workflowDefinitionActions';
import { isWorkflowProjectTarget, type WorkflowAuthoringTarget } from '@/sync/domains/workflows/workflowProjectTarget';
import { readRepositoryWorkflowYaml, updateRepositoryWorkflow } from '@/sync/domains/workflows/workflowRepositoryActions';
import { createRepositoryWorkflowEditorRoute } from '@/sync/domains/workflows/workflowRepositoryEditorSeed';
import { createWorkflowRunRoute } from '@/sync/domains/workflows/workflowRunRoute';
import { useProjectAccountWorkspaceRefs } from '@/sync/domains/workspaces/projectAccountRows';
import { findWorkspaceRefByScope, resolveWorkspaceRefById, resolveWorkspaceRefProjectKeyById, sameWorkspaceProject } from '@/sync/domains/workspaces/workspaceRefs';
import { tryBuildWorkspaceCacheKey } from '@/sync/domains/workspaces/workspaceScope';
import { useMachineDisplayNamesById } from '@/sync/store/hooks';
import { t } from '@/text';
import { leafFolderName } from '@/utils/path/pathUtils';
import { useDeviceType } from '@/utils/platform/responsive';

import { readAppAddress } from '../start/ReviewTryItApp';
import { formatReviewTryItAddress } from '../start/reviewTryItDraft';
import { readAttempt, readTryItPictures, tryItExpectationTitle } from '../tryIt/ReviewTryItOutline';
import { linkAppFeatureTest, type AppFeatureTestLink } from '../tryIt/appMap/useAppMapWriter';
import { useTryItRecordingMedia } from '../tryIt/ReviewTryItPlayer';
import { projectTryItExpectations, readTryItMoment, TRY_IT_VERDICT_ORDER, type TryItExpectation, type TryItResult, type TryItTester } from '../tryIt/tryItReport';
import { TryItVerdictGlyph } from '../tryIt/tryItVerdict';
import {
  buildReviewTest, canKeepReviewTest, isStepChecked, isUndecided, readReviewTestAddress, readReviewTestSteps,
  type ReviewTestDecision, type ReviewTestDecisions, type ReviewTestStep,
} from './reviewTestDraft';
import { formatTryTime, ReviewTestPicture, ReviewTestSteps, ReviewTestTryGlyph, type ReviewTestStop } from './ReviewTestSteps';
import { useReviewTestTrials, type ReviewTestTrial, type ReviewTestTryMark } from './useReviewTestTrials';
import type { OnReviewTestSaved } from './useReviewSavedTests';

type Capture = NonNullable<Awaited<ReturnType<ReturnType<typeof useReviewWorkflowCapture>>>>;
type Place = 'repository' | 'account';
type SavedTest = Readonly<{ kind: 'repository'; workflow: string; path: string; project: WorkflowProjectTargetV1 }>
  | Readonly<{ kind: 'account'; definitionId: string; revision: Awaited<ReturnType<typeof createWorkflowDefinition>>['revision'] }>;
/** What became of naming a saved test in its feature's page. `outside`: the test isn't in the feature's project. */
type FeatureLink = AppFeatureTestLink | Readonly<{ state: 'outside' }>;

/** One expectation of the report as the test it can become. */
type TestDraft = Readonly<{
  /** The scenario's id where one tester tried it on one target; otherwise the expectation's whole key. */
  id: string;
  expectation: TryItExpectation;
  result: TryItResult;
  captured: Capture['drafts'][number];
  openEditor: Capture['prepareEditorEntry'];
  editorIndex: number;
  steps: readonly ReviewTestStep[];
  keepable: boolean;
  /** Reserved by the first save to the Home, and the same however often Save is pressed. */
  definitionId: string | null;
  selected: boolean;
  name: string;
  address: string;
  fileName: string;
  decisions: ReviewTestDecisions;
  nameTaken: boolean;
  saved: SavedTest | null;
  /** The feature of the app's map this was tried for: the name of its page, and its title. */
  feature: Readonly<{ name: string; title: string }> | null;
  link: FeatureLink | null;
}>;

export type ReviewTestSheetProps = Readonly<{
  reviewId: string;
  roundOrdinal: number;
  testers: readonly TryItTester[];
  /** The tester on screen; a test is made of what this one did when it tried it. */
  preferredReviewerId?: string;
  /** The one expectation to keep: its key, or its scenario's id. Absent keeps several. */
  onlyKey?: string;
  /** The attempt on screen, when only one is kept. Absent keeps the latest. */
  attempt?: number;
  /** Where the Review's code is checked out. */
  checkout: Readonly<{ machineId: string; directory: string }> | null;
  lifetime: ServerAccountScopeLifetime;
  onSaved?: OnReviewTestSaved;
}>;

type SheetProps = ReviewTestSheetProps & Partial<CustomModalInjectedProps> & Readonly<{
  onClose: () => void;
  onSaving?: (saving: boolean) => void;
}>;

/** Where one test goes: a new file of a checkout, or a Workflow of the Home. */
export type ReviewTestDestination = Readonly<{ kind: 'repository'; project: WorkflowProjectTargetV1; path: string }>
  | Readonly<{ kind: 'account'; definitionId: string }>;
/** What the sheet asks of the Home and the Machine. */
export type ReviewTestClient = Readonly<{
  capture: ReturnType<typeof useReviewWorkflowCapture>;
  /** The identity of a new Workflow of the Home. */
  allocate: (signal: AbortSignal) => Promise<string>;
  /** What a file of the checkout says now. */
  read: (file: Readonly<{ project: WorkflowProjectTargetV1; path: string }>, signal: AbortSignal) => Promise<string>;
  save: (test: Readonly<{ title: string; definition: WorkflowDefinitionV1; to: ReviewTestDestination }>, signal: AbortSignal) => Promise<SavedTest>;
  /** Names a saved file in the page of its feature, in the checkout it was saved into. */
  link: (test: Readonly<{ feature: string; path: string; title: string; project: WorkflowProjectTargetV1 }>) => Promise<AppFeatureTestLink>;
  /** A hook: how the steps are tried before they are saved. */
  useTrials: typeof useReviewTestTrials;
}>;

const repositoryRef = (path: string) => formatWorkflowDefinitionRefV1({ kind: 'repo', path: WorkflowRepositoryPathV1Schema.parse(path) });

function useReviewTestClient(lifetime: ServerAccountScopeLifetime): ReviewTestClient {
  const capture = useReviewWorkflowCapture(lifetime.scope.serverId);
  return React.useMemo((): ReviewTestClient => ({ capture, useTrials: useReviewTestTrials, allocate: signal => allocateWorkflowDefinitionId(lifetime, undefined, signal),
    read: ({ project, path }, signal) => readRepositoryWorkflowYaml({ project, workflow: repositoryRef(path), accountLifetime: lifetime, signal }), save: async ({ definition, title, to }, signal) => {
    if (to.kind === 'account') {
      const { definitionId, revision } = await createWorkflowDefinition({ definitionId: to.definitionId, definition, metadata: { title }, accountLifetime: lifetime, signal });
      return { kind: 'account', definitionId, revision };
    }
    const receipt = await updateRepositoryWorkflow({ project: to.project, accountLifetime: lifetime, signal, expectedHash: null,
      workflow: repositoryRef(to.path), content: { title, definition } });
    return { kind: 'repository', workflow: receipt.workflow, path: receipt.path, project: to.project };
  }, link: ({ feature, path, project, title }) => linkAppFeatureTest({ lifetime, feature, test: { path, title },
    scope: { serverId: lifetime.scope.serverId, machineId: project.machineId, rootPath: project.directory } }) }), [capture, lifetime]);
}

export const momentKey = (recordingId: string, atMs: number) => `${recordingId}@${atMs}`;
const undecidedSteps = (draft: TestDraft) => draft.steps.filter(step => isUndecided(step, draft.decisions)).length;
const addressUrl = (draft: TestDraft) => readAppAddress(draft.address)?.replace(/\/$/, '') ?? null;
const addressWrong = (draft: TestDraft) => draft.address.trim() !== '' && addressUrl(draft) === null;
const keptSteps = (draft: TestDraft) => draft.steps.filter(step => draft.decisions[step.key] !== 'leave_out');
const filePath = (draft: TestDraft) => `${WORKFLOW_REPOSITORY_DIRECTORY_V1}/${draft.fileName}`;
const testOf = (draft: TestDraft, savedSecrets?: ReviewTestTrial['savedSecrets']) => buildReviewTest({ definition: draft.captured.definition!, steps: draft.steps,
  decisions: draft.decisions, address: addressUrl(draft) ?? '', agentId: draft.result.tester.agentId, savedSecrets });
const agentSteps = (draft: TestDraft) => testOf(draft).definition.blocks.filter(block => block.kind === 'step').length;
/** What each run of the test measures. */
const checksOf = (draft: TestDraft) => draft.keepable ? testOf(draft).checks : 0;
/** The tester saw it fail, and the test says so for as long as it does: a check covers every step that failed. */
const provesFailure = (draft: TestDraft) => {
  const failed = draft.steps.filter(item => item.step.verdict === 'failed');
  return failed.length > 0 && failed.every(item => isStepChecked(item, draft.decisions));
};

const stepNumber = (draft: TestDraft, key: string) => draft.steps.findIndex(step => step.key === key) + 1;
/** The try stopped in a step that the tester saw fail. */
const stopsInFailedStep = (draft: TestDraft, trial: ReviewTestTrial) => trial.failedStep !== null
  && draft.steps.some(({ key, step }) => key === trial.failedStep && step.verdict === 'failed');
/** Its check wasn't met again: it proves what the Review found. A button that is missing on the way there proves nothing. */
const failsAsReviewed = (draft: TestDraft, trial: ReviewTestTrial) => trial.reachedCheck && stopsInFailedStep(draft, trial);
/** The steps were tried, and what came of it is about the app and not about the test. */
const isProven = (draft: TestDraft, trial: ReviewTestTrial | null) => trial !== null && (trial.outcome === 'passed' || trial.outcome === 'failed' && failsAsReviewed(draft, trial));
/** The steps really ran, green or red. A start that was refused, or a Run that never got to them, tried nothing. */
const isTried = (trial: ReviewTestTrial | null) => trial !== null && trial.outcome !== null
  && (trial.outcome === 'passed' || trial.failedStep !== null);
const trialMark = (trial: ReviewTestTrial): ReviewTestTryMark => trial.outcome === null ? 'running' : trial.outcome === 'unfinished' ? 'not_run' : trial.outcome;

function trialWords(draft: TestDraft, trial: ReviewTestTrial): string {
  const steps = [...trial.steps.values()];
  if (trial.waits) return trial.waits.label;
  switch (trial.outcome) {
    case 'passed': return t('reviewTests.worked', { steps: steps.length, time: formatTryTime(trial.ms) });
    case 'failed': return t(failsAsReviewed(draft, trial) ? 'reviewTests.failsLikeReview' : 'reviewTests.stopsAt', { step: stepNumber(draft, trial.failedStep!) });
    case 'unfinished': return trial.failedStep === null ? t('reviewTests.notTried')
      : t('reviewTests.stopsAt', { step: stepNumber(draft, trial.failedStep) });
    case null: return t('reviewTests.trying', { step: Math.min(steps.length, steps.filter(step => step.mark === 'passed').length + 1), total: steps.length });
  }
}

/** What the person reads at the step that stopped: what the page showed, or why the step couldn't be done and what helps. */
function readStop(draft: TestDraft, trial: ReviewTestTrial | null): ReviewTestStop | null {
  if (!trial || trial.outcome === null || trial.outcome === 'passed' || trial.failedStep === null) return null;
  const why = trial.seen ? null : trial.notOnPage ? t('reviewTests.notOnPage') : trial.reason ?? t('reviewTests.stepFailed');
  return { stepKey: trial.failedStep, seen: trial.seen, lines: [why, failsAsReviewed(draft, trial) ? null
    : stopsInFailedStep(draft, trial) ? t('reviewTests.checkNotReached')
    : t('reviewTests.testerGotPast', { address: draft.address.trim() ? formatReviewTryItAddress(draft.address) : null })].filter(line => line !== null) };
}

/** The tester whose steps become the test: the one on screen, else one for whom it worked. */
function testedBy(expectation: TryItExpectation, props: Pick<ReviewTestSheetProps, 'attempt' | 'onlyKey' | 'preferredReviewerId'>): TryItResult {
  const result = expectation.results.find(item => item.tester.rowId === props.preferredReviewerId) ?? expectation.results.find(item => item.verdict === 'passed') ?? expectation.results[0]!;
  const steps = props.onlyKey && props.attempt !== undefined && props.attempt !== result.attempts.at(-1) ? readAttempt(result, props.attempt) : [];
  return steps.length === 0 ? result : { ...result, steps, verdict: TRY_IT_VERDICT_ORDER.find(verdict => steps.some(step => step.verdict === verdict)) ?? result.verdict };
}

/** Reads what the testers' steps replay as, once per tester. */
function useTestDrafts(props: ReviewTestSheetProps, capture: ReviewTestClient['capture']) {
  const { onlyKey, reviewId, roundOrdinal, testers } = props;
  const [drafts, setDrafts] = React.useState<readonly TestDraft[] | null>(null);
  const [refusals, setRefusals] = React.useState<readonly Readonly<{ tester: TryItTester; problem: WorkflowProblemPresentation }>[]>([]);
  const [attempt, retry] = React.useReducer((count: number) => count + 1, 0);
  // The report as it stood when the sheet opened: a later push never replaces what the person is deciding.
  const [chosen] = React.useState(() => projectTryItExpectations(testers).filter(item => !onlyKey || item.key === onlyKey || item.scenarioId === onlyKey)
    .map(expectation => ({ expectation, result: testedBy(expectation, props) })));
  const [features] = React.useState(() => new Map(projectReviewTryItFeaturesV1(testers.map(tester => tester.report)).map(({ scenarioId, title }) => [scenarioId, { name: scenarioId, title }])));
  React.useEffect(() => {
    const controller = new AbortController();
    setRefusals([]);
    const byTester = [...groupByTester(chosen)];
    void Promise.allSettled(byTester.map(async ([reviewerId, items]) => {
      const captured = await capture({ reviewId, roundOrdinal, reviewerId, scenarios: items.map(({ expectation, result }) => ({
        scenarioId: expectation.scenarioId, targetId: expectation.targetId, ...(expectation.row === undefined ? {} : { row: expectation.row }),
        attempt: result.steps[0]!.attempt })) }, controller.signal);
      return captured ? items.map((item, index) => ({ ...item, captured, index })) : [];
    })).then(results => {
      if (controller.signal.aborted) return;
      const read = new Map(results.flatMap(result => result.status === 'fulfilled' ? result.value.map(item => [item.expectation, item] as const) : []));
      setRefusals(results.flatMap((result, index) => result.status === 'rejected'
        ? [{ tester: byTester[index]![1][0]!.result.tester, problem: resolveWorkflowProblemPresentation(result.reason) }] : []));
      const files = new Set<string>();
      const ids = new Set<string>();
      setDrafts(chosen.flatMap(({ expectation, result }): TestDraft[] => {
        const item = read.get(expectation);
        const captured = item?.captured.drafts[item.index];
        if (!item || !captured) return [];
        const name = tryItExpectationTitle(expectation);
        const fileName = workflowRepositoryFileName(name, files);
        files.add(fileName);
        const id = ids.has(expectation.scenarioId) ? expectation.key : expectation.scenarioId;
        ids.add(id);
        const keepable = canKeepReviewTest(captured);
        return [{ id, expectation, result, captured, openEditor: item.captured.prepareEditorEntry, editorIndex: item.index, keepable,
          steps: readReviewTestSteps(captured, result.steps), definitionId: null, name, fileName, address: readReviewTestAddress(result.steps),
          selected: keepable && (chosen.length === 1 || result.verdict === 'passed'), decisions: {}, nameTaken: false, saved: null,
          feature: features.get(expectation.scenarioId) ?? null, link: null }];
      }));
    });
    return () => controller.abort();
  }, [attempt, capture, chosen, features, reviewId, roundOrdinal]);
  const update = React.useCallback((id: string, change: Partial<TestDraft>) =>
    setDrafts(current => current?.map(draft => draft.id === id ? { ...draft, ...change } : draft) ?? null), []);
  return { drafts, refusals, retry, update, single: chosen.length === 1 };
}

function groupByTester<T extends Readonly<{ result: TryItResult }>>(items: readonly T[]): Map<string, T[]> {
  const groups = new Map<string, T[]>();
  for (const item of items) groups.set(item.result.tester.rowId, [...(groups.get(item.result.tester.rowId) ?? []), item]);
  return groups;
}

/** The checkout the files go to, with the Project that keeps which of its files are trusted. */
function useTestProject(checkout: ReviewTestSheetProps['checkout'], scope: ServerAccountScopeLifetime['scope']) {
  const [target, setTarget] = React.useState<WorkflowAuthoringTarget | null>(checkout);
  const folder = target && isWorkflowProjectTarget(target) && target.directory ? target : null;
  return { target, setTarget, folder, ...useWorkflowCheckoutProject(folder, scope) };
}

/**
 * What a tester did becomes a test (QA lab `qsave`): the person reads what each will do and check, decides the steps that
 * can't be replayed, says where it is kept and saves. The result stays in the sheet, with the way to open and run it.
 */
export function ReviewTestSheetView(props: SheetProps & Readonly<{
  client: ReviewTestClient;
  /** Frames of the recordings by `momentKey`. */
  pictures?: ReadonlyMap<string, string>;
}>) {
  const { client, lifetime, onClose, onSaving, pictures } = props;
  const { theme } = useUnistyles();
  const pluginTheme = usePluginUiTheme(theme);
  const gutter = useFlowSheetGutterPx();
  const router = useRouter();
  const { drafts, refusals, retry, single, update } = useTestDrafts(props, client.capture);
  const { folder, needsProject, project, setTarget, target } = useTestProject(props.checkout, lifetime.scope);
  const { useTrials } = client;
  const trials = useTrials({ project: project ?? folder, lifetime });
  const definitionOf = (draft: TestDraft): WorkflowDefinitionV1 => testOf(draft, trials.of(draft.id)?.savedSecrets).definition;
  const [chosenPlace, setPlace] = React.useState<Place | null>(null);
  const place: Place = chosenPlace ?? (props.checkout && !needsProject ? 'repository' : 'account');
  const [opened, setOpened] = React.useState<string | null>(null);
  const [choosingCheckout, setChoosingCheckout] = React.useState(false);
  const machineNames = useMachineDisplayNamesById([project?.machineId], { serverId: lifetime.scope.serverId });
  const [saving, setSaving] = React.useState(false);
  const [linking, setLinking] = React.useState<string | null>(null);
  const [problem, setProblem] = React.useState<WorkflowProblemPresentation | null>(null);
  const operation = React.useRef<AbortController | null>(null);
  const comparison = React.useRef<AbortController | null>(null);
  React.useEffect(() => {
    const retirement = lifetime.onRetire(() => { operation.current?.abort(); onClose(); });
    return () => { retirement.dispose(); operation.current?.abort(); comparison.current?.abort(); };
  }, [lifetime, onClose]);

  const keepable = React.useMemo(() => drafts?.filter(draft => draft.keepable) ?? [], [drafts]);
  const selected = React.useMemo(() => keepable.filter(draft => draft.selected), [keepable]);
  const pending = selected.filter(draft => draft.saved === null);
  const done = selected.length > 0 && pending.length === 0;
  const visibleDraft = done ? undefined : single ? keepable[0] : keepable.find(draft => draft.id === opened);
  const rowsWithCover = done ? selected : !single && keepable.length > 0 ? drafts : null;
  const { covers, readers, pictureOf } = useTestPictures(rowsWithCover, visibleDraft, lifetime, pictures);
  const undecided = pending.reduce((count, draft) => count + undecidedSteps(draft), 0);
  const nothingLeft = (draft: TestDraft) => draft.steps.every(step => draft.decisions[step.key] === 'leave_out' || step.open === null && step.leaves.length === 0);
  const blocked = undecided > 0 ? t('reviewTests.needsDecision', { count: undecided })
    : selected.length === 0 ? t('reviewTests.chooseTest')
      : pending.some(nothingLeft) ? t('reviewTests.noSteps')
        : pending.some(addressWrong) ? t('reviewWalkthrough.start.tryIt.addressInvalid') : null;
  const repositoryDestination = (draft: TestDraft) => {
    const path = WorkflowRepositoryPathV1Schema.safeParse(filePath(draft));
    return project && path.success ? { kind: 'repository' as const, project, path: path.data } : null;
  };
  const ready = blocked === null && pending.length > 0 && pending.every(draft => draft.name.trim() !== '')
    && (place === 'account' || pending.every(draft => repositoryDestination(draft) !== null));

  const { serverId } = lifetime.scope;
  const workspaceRefs = useProjectAccountWorkspaceRefs(Boolean(props.onSaved && props.checkout) || (drafts?.some(draft => draft.feature !== null) ?? false));
  /** The Review's checkout, or another one of its Project: only there is the feature's page the one that was tried. */
  const isReviewedProject = ({ machineId, directory, workspaceRefId }: WorkflowProjectTargetV1): boolean => {
    const { checkout } = props;
    if (!checkout) return false;
    if (machineId === checkout.machineId && directory === checkout.directory) return true;
    const reviewed = findWorkspaceRefByScope(workspaceRefs ?? [], { serverId, machineId: checkout.machineId, rootPath: checkout.directory });
    const chosen = workspaceRefId ? resolveWorkspaceRefById(workspaceRefs ?? [], workspaceRefId, serverId) : null;
    return reviewed !== null && chosen?.kind === 'resolved' && sameWorkspaceProject(reviewed, chosen.ref);
  };
  const linkSaved = async ({ feature, name }: TestDraft, saved: SavedTest): Promise<FeatureLink | null> => !feature ? null
    : saved.kind === 'repository' && isReviewedProject(saved.project) ? client.link({ feature: feature.name, path: saved.path, title: name.trim(), project: saved.project })
      : { state: 'outside' };
  /** Only the link: the file is written, and is never written again. */
  const linkAgain = useEventCallback(async (draft: TestDraft) => {
    if (!draft.saved || locked || !lifetime.isCurrent()) return;
    setLinking(draft.id);
    const link = await linkSaved(draft, draft.saved);
    update(draft.id, { link });
    setLinking(null);
  });

  const save = useEventCallback(async () => {
    if (!ready || operation.current || !lifetime.isCurrent()) return;
    const controller = new AbortController();
    operation.current = controller;
    const current = () => !controller.signal.aborted && lifetime.isCurrent();
    setSaving(true);
    onSaving?.(true);
    setProblem(null);
    try {
      for (const draft of pending) {
        const title = draft.name.trim();
        const definition = definitionOf(draft);
        try {
          let to: ReviewTestDestination;
          if (place === 'repository') {
            const destination = repositoryDestination(draft);
            if (!destination) return;
            to = destination;
          } else {
            const definitionId = draft.definitionId ?? await client.allocate(controller.signal);
            if (!current()) return;
            update(draft.id, { definitionId });
            to = { kind: 'account', definitionId };
          }
          const saved = await client.save({ title, definition, to }, controller.signal);
          if (!current()) return;
          if (props.onSaved && props.checkout && saved.kind === 'repository' && isReviewedProject(saved.project)) {
            const own = tryBuildWorkspaceCacheKey({ serverId, machineId: props.checkout.machineId, rootPath: props.checkout.directory });
            const destination = tryBuildWorkspaceCacheKey({ serverId, machineId: saved.project.machineId, rootPath: saved.project.directory });
            if (destination !== null && destination !== own) {
              props.onSaved(draft.expectation.key, {
                where: 'repository', title, openRoute: createRepositoryWorkflowEditorRoute(saved, lifetime),
              });
            }
          }
          const link = await linkSaved(draft, saved);
          if (!current()) return;
          update(draft.id, { saved, link });
        } catch (error) {
          if (!current()) return;
          if (isRepositoryWorkflowNameTaken(error)) { update(draft.id, { nameTaken: true }); setOpened(draft.id); continue; }
          // The owner's refusal holds for the next test too; what is saved stays saved.
          setProblem(resolveWorkflowProblemPresentation(error));
          return;
        }
      }
    } finally {
      operation.current = null;
      onSaving?.(false);
      if (current()) setSaving(false);
    }
  });
  const onSave = useEventCallback(() => { void save(); });
  /** The name is taken: what this test says beside what the file with that name says. */
  const compareWithFile = useEventCallback(async (draft: TestDraft) => {
    if (!project || !lifetime.isCurrent()) return;
    comparison.current?.abort();
    const controller = new AbortController();
    comparison.current = controller;
    const current = () => !controller.signal.aborted && lifetime.isCurrent();
    setProblem(null);
    try {
      const path = filePath(draft);
      const [oldText, newText] = await Promise.all([client.read({ project, path }, controller.signal),
        serializeWorkflowDocumentYamlV1({ kind: 'happier.workflow', version: 1, title: draft.name.trim(), definition: definitionOf(draft) })]);
      if (current()) showTextComparison({ oldText, newText, filePath: path, subtitle: t('workflows.destination.repository.compareFileSubtitle') });
    } catch (error) {
      if (current()) setProblem(resolveWorkflowProblemPresentation(error));
    }
  });

  // The steps are tried before they are saved. A test that fails as the tester saw it is as good as one that passes.
  const unproven = pending.filter(draft => !isProven(draft, trials.of(draft.id)));
  const trying = trials.current !== null;
  const locked = saving || trying || linking !== null;
  const tried = pending.every(draft => isTried(trials.of(draft.id)));
  const again = !trying && pending.length > 0 && (trials.problem !== null || pending.every(draft => trials.of(draft.id)?.outcome));
  const canTry = blocked === null && unproven.length > 0;
  const tryThem = useEventCallback((drafts: readonly TestDraft[]) => {
    trials.start(drafts.map(draft => ({ id: draft.id, title: draft.name.trim() || tryItExpectationTitle(draft.expectation), ...testOf(draft) })));
  });
  const onTry = useEventCallback(() => { if (canTry) tryThem(unproven); });
  const onTryAgain = useEventCallback(() => tryThem(pending));
  const change = (draft: TestDraft, next: Partial<TestDraft>) => { trials.forget(draft.id); update(draft.id, next); };

  // Another computer or folder can answer the same address with another app.
  const chooseTarget = (next: WorkflowAuthoringTarget) => {
    if (locked) return;
    const same = folder !== null && isWorkflowProjectTarget(next) && next.machineId === folder.machineId && next.directory === folder.directory;
    if (!same) drafts?.forEach(draft => trials.forget(draft.id));
    setTarget(next);
  };

  const goTo = (route: unknown) => { onClose(); router.push(route as never); };
  const openTest = (saved: SavedTest) => {
    if (!lifetime.isCurrent()) return;
    goTo(saved.kind === 'repository' ? createRepositoryWorkflowEditorRoute({ project: saved.project, workflow: saved.workflow }, lifetime)
      : { pathname: '/workflows/[id]', params: { id: saved.definitionId, serverId: lifetime.scope.serverId } });
  };
  const featurePath = (draft: TestDraft): string | null => {
    const refId = draft.saved?.kind === 'repository' ? draft.saved.project.workspaceRefId : undefined;
    const key = refId ? resolveWorkspaceRefProjectKeyById(workspaceRefs ?? [], refId, serverId) : null;
    return key && draft.feature ? buildPluginAppPageRoutePath({ pluginId: 'happier.qa', localId: 'qa',
      subPath: `app/${encodeURIComponent(key)}/${encodeURIComponent(draft.feature.name)}.md` }) : null;
  };
  const editDraft = (draft: TestDraft) => {
    if (!lifetime.isCurrent()) return;
    const title = draft.name.trim();
    const trial = trials.of(draft.id);
    const { definition, decidedBy, stepOf } = testOf(draft, trial?.savedSecrets);
    const failedSteps = new Set(draft.steps.filter(item => item.step.verdict === 'failed').map(item => item.key));
    const reviewTestTrial = {
      failedCheckBlockIds: [...decidedBy].filter(id => failedSteps.has(stepOf.get(id) ?? '')),
      provenDefinition: isProven(draft, trial) ? definition : null,
    };
    if (place === 'account') {
      const route = draft.openEditor(draft.editorIndex, { name: title, definition, reviewTestTrial });
      if (route) goTo(route);
      return;
    }
    const destination = repositoryDestination(draft);
    if (!destination) return;
    const route = createRepositoryWorkflowEditorRoute({ project: destination.project, workflow: '', newTest: {
      path: destination.path, reviewTestTrial, document: { kind: 'happier.workflow', version: 1, ...(title ? { title } : {}), definition },
    } }, lifetime);
    if (route) goTo(route);
  };
  const runner = useWorkflowComposerStart({ project: project ?? folder ?? undefined, accountLifetime: lifetime,
    onStarted: result => goTo(createWorkflowRunRoute(result.run.id, lifetime.scope.serverId)) });
  useWorkflowRunComposerModal({ open: runner.composerProps !== null, props: runner.composerProps, accountLifetime: lifetime, waitForStart: true });
  const runTest = (draft: TestDraft) => {
    const saved = draft.saved;
    if (!saved) return;
    runner.start({ id: saved.kind === 'repository' ? saved.workflow : saved.definitionId, name: draft.name.trim(), description: '', definition: definitionOf(draft),
      source: saved.kind === 'repository' ? { kind: 'repo', workflow: saved.workflow } : { kind: 'saved', definitionId: saved.definitionId, revision: saved.revision } });
  };

  const onlySaved = done && selected.length === 1 ? selected[0]! : null;
  const openOnly = useEventCallback(() => { if (onlySaved?.saved) openTest(onlySaved.saved); });
  const runOnly = useEventCallback(() => { if (onlySaved) runTest(onlySaved); });
  const savedCount = selected.length - pending.length;
  const canSave = keepable.length > 0;
  const status = !canSave || done || locked ? null : savedCount > 0 ? t('reviewTests.savedSome', { saved: savedCount, total: selected.length }) : blocked;
  const proven = unproven.length === 0;
  const phone = useDeviceType() === 'phone';
  const stop = trying ? { onPress: trials.stop, testID: 'review-test:stop' } : null;
  const footer = React.useMemo(() => done
    ? <ModalCardFooterActions cancel={{ onPress: onClose, title: t('common.done'), testID: 'review-test:done' }}>
      {onlySaved ? <RoundButton display="secondary" testID={`review-test:open:${onlySaved.id}`} title={t('reviewTests.openTest')} onPress={openOnly} /> : null}
      {onlySaved ? <RoundButton testID="review-test:run" title={t('reviewTests.runTest')} onPress={runOnly} /> : null}
    </ModalCardFooterActions>
    : <ModalCardFooterActions cancel={stop ? phone ? undefined : { ...stop, title: t('reviewTests.stop') }
      : { onPress: onClose, testID: 'review-test:cancel', disabled: saving, ...(canSave || !drafts ? {} : { title: t('common.close') }) }}
      status={status} statusTestID="review-test:status"
      note={canSave && !tried && !trying ? t('reviewTests.tryFirst') : null}
      // A phone sheet has no place for a second action but the line above its one button.
      noteAction={stop && phone ? { ...stop, label: t('reviewTests.stop') } : locked || blocked !== null || !tried ? null : proven ? { label: t('reviewTests.tryAgain'), onPress: onTryAgain, testID: 'review-test:again' }
        : ready ? { label: t('reviewTests.saveAnyway'), onPress: onSave, testID: 'review-test:save-anyway' } : null}>
      {!canSave ? null : proven && pending.length > 0 ? <RoundButton testID="review-test:save" title={t('reviewTests.save', { count: pending.length })} loading={saving} disabled={!ready} onPress={onSave} />
        : <RoundButton testID="review-test:try" title={again ? t('reviewTests.tryAgain') : t('reviewTests.try', { count: Math.max(1, unproven.length) })}
          loading={trying} disabled={!canTry} onPress={onTry} />}
    </ModalCardFooterActions>, [again, blocked, canSave, canTry, done, drafts, locked, onClose, onSave, onTry, onTryAgain, onlySaved, openOnly, pending.length, phone, proven, ready, runOnly, saving, status, stop?.onPress, tried, trying, unproven.length]);
  const agents = selected.reduce((count, draft) => count + agentSteps(draft), 0);
  const unchecked = selected.length > 0 && selected.every(draft => checksOf(draft) === 0);
  // A test of something that failed says that first: whether it can be saved green isn't the question.
  const failing = single && keepable[0] && provesFailure(keepable[0]) ? t(trials.of(keepable[0].id)?.outcome === 'passed' ? 'reviewTests.worksNow' : 'reviewTests.failsNow') : null;
  const chrome = React.useMemo(() => sheetChrome(done ? 'saved' : 'draft', done ? t('reviewTests.saved', { count: selected.length }) : t('reviewTests.title', { count: single ? 1 : 2 }),
    canSave && (undecided === 0 || failing) ? joinHappierFacts(failing ?? t('reviewTests.subtitle', { agents }), undecided === 0 && unchecked ? t('reviewTests.noChecks') : null) : null, footer), [agents, canSave, done, failing, footer, selected.length, single, unchecked, undecided]);
  useModalCardChrome(props.setChrome, chrome);

  const body = (draft: TestDraft) => <ReviewTestSteps steps={draft.steps} decisions={draft.decisions} disabled={locked || draft.saved !== null}
    tried={trials.of(draft.id)?.steps ?? null} stop={readStop(draft, trials.of(draft.id))} waits={trials.of(draft.id)?.waits ?? null}
    address={draft.address} onAddress={address => change(draft, { address })} pictureOf={item => pictureOf(draft.result, item.step)}
    onExpect={(stepKey, expected) => change(draft, { steps: draft.steps.map(item => item.key === stepKey && item.needsCheck ? { ...item, needsCheck: { ...item.needsCheck, expected } } : item) })}
    onDecide={(stepKey, decision: ReviewTestDecision | undefined) => change(draft, { decisions: { ...draft.decisions, [stepKey]: decision } })} />;
  const nameField = (draft: TestDraft) => <HappierField label={t('common.name')} theme={pluginTheme}>
    <FieldTextInput testID="review-test:name" accessibilityLabel={t('common.name')} value={draft.name} editable={!locked && draft.saved === null}
      onChangeText={name => update(draft.id, { name })} />
  </HappierField>;
  const fileField = (draft: TestDraft) => <><HappierField label={t('reviewTests.fileName')} aside={`${WORKFLOW_REPOSITORY_DIRECTORY_V1}/`} theme={pluginTheme} issue={draft.nameTaken ? t('reviewTests.nameTaken') : undefined}>
    <FieldTextInput testID={`review-test:file:${draft.id}`} accessibilityLabel={`${t('reviewTests.fileName')}: ${draft.name}`} monospace autoCapitalize="none"
      value={draft.fileName} editable={!locked && draft.saved === null}
      onChangeText={fileName => update(draft.id, { fileName, nameTaken: false })} />
  </HappierField>
    {draft.nameTaken ? <View style={styles.link}><TextLinkButton testID={`review-test:compare:${draft.id}`} size="body" disabled={locked}
      label={t('workflows.destination.repository.compareFile')} onPress={() => { void compareWithFile(draft); }} /></View> : null}</>;
  const editorLink = (draft: TestDraft) => draft.saved ? null : <View style={styles.link}><TextLinkButton testID={`review-test:edit:${draft.id}`} size="body"
    disabled={locked || (place === 'repository' && !repositoryDestination(draft))}
    label={t('reviewTests.openInEditor')} onPress={() => editDraft(draft)} /></View>;

  /** How trying it stands, on the line of the steps it is about. */
  const trialOf = (draft: TestDraft) => {
    const trial = trials.of(draft.id);
    return trial && <View style={styles.trial} testID="review-test:tried" accessibilityLiveRegion="polite">
      <ReviewTestTryGlyph mark={trialMark(trial)} />
      <Text variant="meta" style={trial.outcome === 'failed' ? styles.failed : styles.quiet}>{trialWords(draft, trial)}</Text>
      {trial.waits ? <TextLinkButton testID="review-test:open-run" size="meta" label={t('reviewTests.openRun')} onPress={() => goTo(createWorkflowRunRoute(trial.runId, lifetime.scope.serverId))} /> : null}
    </View>;
  };
  /** The steps couldn't be tried, which says nothing about the app: why, and where that is put right. */
  const trialProblem = (draft: TestDraft) => {
    const trial = trials.of(draft.id);
    return trial?.outcome === 'unfinished' ? <SurfaceStateCard testID={`review-test:not-tried:${draft.id}`} size="line" kind="error" title={trial.notOpened ? t('reviewTests.notOpened') : trial.reason ?? t('reviewTests.notTried')}
      reason={!trial.notOpened ? undefined : draft.address.trim() ? t('reviewTests.checkApp', { address: formatReviewTryItAddress(draft.address) }) : trial.reason ?? undefined} /> : null;
  };

  /** The test is saved and its feature doesn't name it: why, and the one step that is left. */
  const linkProblem = (draft: TestDraft) => draft.saved?.kind !== 'repository' || draft.link?.state !== 'failed' ? null
    : <SurfaceStateCard key={draft.id} testID={`review-test:link-problem:${draft.id}`} size="line" kind="error" accessibilitySemantics="alert"
      title={t('reviewTests.linkFailed', { feature: draft.feature!.title })} reason={draft.link.reason}
      icon={linking === draft.id ? <ActivitySpinner testID={`review-test:linking:${draft.id}`} size={HAPPIER_STATE_LINE_METRICS.glyphPx - 2} color={theme.colors.text.tertiary} /> : undefined}
      action={{ label: t('reviewTests.tryAgain'), testID: `review-test:link-again:${draft.id}`, onPress: () => { void linkAgain(draft); }, disabled: locked, busy: linking === draft.id }} />;
  const linkLine = (draft: TestDraft) => {
    if (draft.link?.state === 'outside') return <Text variant="meta" testID={`review-test:link-outside:${draft.id}`} style={styles.quiet}>{t('reviewTests.linkOutside')}</Text>;
    if (draft.link?.state !== 'linked') return null;
    const label = t('reviewTests.linked', { feature: draft.feature!.title });
    const path = featurePath(draft);
    return path ? <View style={styles.link}><TextLinkButton testID={`review-test:feature:${draft.id}`} size="meta" label={label} onPress={() => { if (lifetime.isCurrent()) goTo(path); }} /></View>
      : <Text variant="meta" testID={`review-test:linked:${draft.id}`} style={styles.quiet}>{label}</Text>;
  };

  let content: React.ReactNode;
  if (!drafts) {
    content = <SurfaceStateCard testID="review-test:loading" size="line" kind="loading" title={t('reviewTests.loading')} />;
  } else if (keepable.length === 0) {
    content = refusals.length > 0 && drafts.length === 0 ? null
      : <SurfaceStateCard testID="review-test:nothing" kind="empty" title={t('reviewTests.nothing')} reason={drafts[0] ? whyNot(drafts[0]) : undefined} />;
  } else if (done) {
    content = <View style={styles.list} testID="review-test:saved">{selected.map((draft, index) => <View key={draft.id} style={index > 0 ? styles.ruled : null}><View style={styles.savedRow}>
      <ReviewTestPicture uri={covers.get(draft.id)} reserveSpace={covers.has(draft.id)} />
      <View style={styles.savedLine}><View style={styles.savedWords}>
        <Text variant="body" emphasis="semiBold" style={styles.primary}>{draft.name}</Text>
        {draft.saved!.kind === 'repository' ? <Text variant="meta" selectable style={styles.path}>{draft.saved!.path}</Text> : null}
        <Text variant="meta" style={styles.quiet}>{joinHappierFacts(t(draft.saved!.kind === 'repository' ? 'reviewTests.notCommitted' : 'reviewTests.inWorkflows'),
          !unchecked && checksOf(draft) === 0 ? t('reviewTests.noChecks') : null)}</Text>
        {linkLine(draft)}
      </View>
      {onlySaved ? null : <View style={styles.rowActions}>
        <View><TextLinkButton testID={`review-test:open:${draft.id}`} size="row" label={t('reviewTests.openTest')} accessibilityLabel={`${t('reviewTests.openTest')}: ${draft.name}`}
          onPress={() => openTest(draft.saved!)} /></View>
        <View><TextLinkButton testID={`review-test:run:${draft.id}`} size="row" tone="strong" label={t('reviewTests.runTest')} accessibilityLabel={`${t('reviewTests.runTest')}: ${draft.name}`} onPress={() => runTest(draft)} /></View>
      </View>}</View>
    </View>{draft.link?.state === 'failed' ? <View style={styles.linkProblem}><HappierBodyEdgeContext.Provider value>{linkProblem(draft)}</HappierBodyEdgeContext.Provider></View> : null}</View>)}</View>;
  } else {
    const placeDetail = <View style={styles.detail}>
      {project && !choosingCheckout ? <View style={styles.checkout} testID="review-test:checkout">
        <Icon name="folder" size={ICON_SIZE.sm} color={theme.colors.text.secondary} />
        <Text variant="body" style={[styles.words, styles.primary]}>{joinHappierFacts(leafFolderName(project.directory) ?? project.directory, machineNames[project.machineId])}</Text>
        <View><TextLinkButton testID="review-test:change-checkout" size="row" label={t('reviewTests.changeDecision')} disabled={locked}
          accessibilityLabel={`${t('reviewTests.changeDecision')}: ${t('workflows.destination.repository.checkout')}`} onPress={() => setChoosingCheckout(true)} /></View>
      </View> : <WorkflowRepositoryTarget testID="review-test:project" target={target} lifetime={lifetime} onLeave={onClose} onChange={chooseTarget} />}
      {folder && needsProject ? <WorkflowCheckoutNeedsProject testID="review-test:needs-project" checkout={folder} lifetime={lifetime} onLeave={onClose} /> : null}
      {single && selected[0] ? fileField(selected[0]) : null}
    </View>;
    const places: readonly HappierRadioChoiceOption<Place>[] = [
      { id: 'repository', title: t('reviewTests.repository'), description: t('reviewTests.repositoryLine'), testID: 'review-test:place:repository',
        ...(place === 'repository' ? { detail: placeDetail } : {}) },
      { id: 'account', title: t('reviewTests.account'), description: t('reviewTests.accountLine'), testID: 'review-test:place:account' },
    ];
    const only = single ? keepable[0]! : null;
    content = <>
      {only ? <>
        {nameField(only)}
        <HappierField label={t('reviewTests.steps')} theme={pluginTheme} labelAction={trialOf(only)}><View style={styles.list}>{body(only)}</View></HappierField>
        {trialProblem(only)}
        {editorLink(only)}
      </> : <HappierField label={t('reviewTests.tests')} theme={pluginTheme} labelAction={pending.some(draft => trials.of(draft.id) !== null) ? <Text variant="meta" testID="review-test:tried" accessibilityLiveRegion="polite" style={styles.quiet}>
        {t(trying ? 'reviewTests.tryingMany' : 'reviewTests.workedMany', { done: pending.filter(draft => trials.of(draft.id)?.outcome).length,
          worked: pending.filter(draft => trials.of(draft.id)?.outcome === 'passed').length, total: pending.length })}</Text> : null}><View style={styles.list}>
        {drafts.map((draft, index) => <TestRow key={draft.id} draft={draft} ruled={index > 0} open={opened === draft.id} disabled={locked} trial={trials.of(draft.id)} next={trials.waiting.has(draft.id)} picture={covers.get(draft.id)} reservePicture={covers.has(draft.id)}
          onSelect={() => update(draft.id, { selected: !draft.selected })} onOpen={() => setOpened(opened === draft.id ? null : draft.id)}>
          <View style={styles.opened}>{nameField(draft)}{place === 'repository' ? fileField(draft) : null}<View style={styles.list}>{body(draft)}</View>{trialProblem(draft)}{editorLink(draft)}</View>
        </TestRow>)}
      </View></HappierField>}
      <WorkflowStartRefusal refusal={trials.problem} testID="review-test:try-problem" />
      {selected.length > 0 ? <HappierField label={t('reviewTests.keepIn', { count: selected.length })} theme={pluginTheme}>
        <HappierRadioChoiceList<Place> presentation="rows" theme={pluginTheme} accessibilityLabel={t('reviewTests.keepIn', { count: selected.length })} value={place}
          options={places} disabled={locked} onChange={setPlace} />
      </HappierField> : null}
      {selected.map(linkProblem)}
      {problem ? <SurfaceStateCard testID="review-test:problem" size="line" kind="error" accessibilitySemantics="alert" title={problem.title} reason={problem.message} /> : null}
    </>;
  }

  return <CorePluginUiPresentationScope>
    {readers}
    <View testID="review-test:body" style={[styles.body, { paddingHorizontal: gutter }]}>
      {refusals.map(({ tester, problem }) => <SurfaceStateCard key={tester.rowId} testID="review-test:read-problem" kind="error"
        title={single ? problem.title : joinHappierFacts(tester.name, problem.title)} reason={problem.message}
        action={canSave || problem.repair === 'none' ? undefined : { label: t('common.retry'), onPress: retry }} />)}
      {content}
      {/* Without card chrome (an embedding host), the footer ends the body. */}
      {props.setChrome ? null : footer}
    </View>
  </CorePluginUiPresentationScope>;
}

const whyNot = (draft: TestDraft): string => t(draft.captured.unresolved.some(item => item.reason === 'unsupported_target') ? 'reviewTests.onlyBrowser' : 'reviewTests.noSteps');

function TestRow(props: Readonly<{ draft: TestDraft; ruled: boolean; open: boolean; disabled: boolean; picture: string | undefined; reservePicture: boolean;
  trial: ReviewTestTrial | null; next: boolean;
  onSelect: () => void; onOpen: () => void; children: React.ReactNode }>) {
  const { draft, open, trial } = props;
  const { theme } = useUnistyles();
  const count = undecidedSteps(draft);
  const kept = keptSteps(draft);
  const checks = checksOf(draft);
  const locked = props.disabled || draft.saved !== null;
  return <View style={props.ruled ? styles.ruled : null} testID={`review-test:row:${draft.id}`}>
    <View style={styles.testRow}>
      <HappierPressable testID={`review-test:select:${draft.id}`} accessibilityRole="checkbox" checked={draft.selected} disabled={!draft.keepable || locked}
        accessibilityLabel={t('reviewTests.select', { name: draft.name })} onPress={props.onSelect}
        style={({ focused }) => [styles.check, draft.keepable ? null : styles.off, focusRingStyle({ focused, color: theme.colors.border.focus })]}>
        <SelectionCheckGlyph state={draft.selected ? 'checked' : 'unchecked'} />
      </HappierPressable>
      <HappierPressable testID={`review-test:expand:${draft.id}`} expanded={open} disabled={!draft.keepable} accessibilityLabel={draft.name} onPress={props.onOpen}
        style={({ focused }) => [styles.testOpen, focusRingStyle({ focused, color: theme.colors.border.focus })]}>
        <ReviewTestPicture uri={props.picture} reserveSpace={props.reservePicture} />
        <View style={styles.words}>
          <Text variant="body" emphasis="medium" style={draft.keepable ? styles.primary : styles.quiet}>{draft.name}</Text>
          {!draft.keepable ? <Text variant="meta" style={styles.quiet}>{whyNot(draft)}</Text>
            : draft.nameTaken ? <Text variant="meta" style={styles.attention}>{t('reviewTests.nameTaken')}</Text>
            : count > 0 ? <Text variant="meta" style={styles.attention}>{t('reviewTests.needsDecision', { count })}</Text>
              : trial ? <Text variant="meta" testID={`review-test:tried:${draft.id}`} style={trial.outcome === 'failed' ? styles.failed : styles.quiet}>{trialWords(draft, trial)}</Text>
              : <Text variant="meta" style={styles.quiet}>{t('reviewTests.summary', { steps: kept.length, checks })}</Text>}
          {draft.keepable && !trial && provesFailure(draft) ? <Text variant="meta" style={styles.quiet}>{t('reviewTests.failsNow')}</Text> : null}
        </View>
        {trial || props.next ? <ReviewTestTryGlyph mark={trial ? trialMark(trial) : 'waiting'} /> : <TryItVerdictGlyph verdict={draft.result.verdict} />}
        {draft.keepable ? <DisclosureCaret expanded={open} density="row" /> : null}
      </HappierPressable>
    </View>
    {open ? props.children : null}
  </View>;
}

type TestPicture = Readonly<{ uri: string | undefined; settled: boolean }>;
type TestPictures = ReadonlyMap<number, TestPicture>;
type TestPictureRequests = { recording: ReviewTryItRecordingV1; times: Set<number> };
type ReadTestPictures = (id: string, times: readonly number[], pictures: ReadonlyMap<number, string> | null, settled: boolean) => void;

function testPictureMoment(result: TryItResult, step: TryItResult['steps'][number]) {
  const moment = readTryItMoment(result.tester.report, step);
  return moment && moment.stillAtMs !== null ? { recording: moment.recording, time: moment.stillAtMs } : null;
}

/** Closed rows need only their cover. The sheet retains settled stills when a row closes. */
function useTestPictures(rows: readonly TestDraft[] | null, open: TestDraft | undefined, lifetime: ServerAccountScopeLifetime,
  supplied: ReadonlyMap<string, string> | undefined) {
  // A null recording was unavailable. Pictures are visible during a batch, which keeps its request until it finishes.
  const [read, setRead] = React.useState<ReadonlyMap<string, TestPictures | null>>(() => new Map());
  const keep = React.useCallback<ReadTestPictures>((id, times, pictures, settled) => setRead(previous => {
    if (pictures === null) return new Map(previous).set(id, null);
    const next = new Map(previous.get(id));
    for (const time of times) next.set(time, { uri: pictures.get(time) ?? next.get(time)?.uri, settled });
    return new Map(previous).set(id, next);
  }), []);
  const requests = new Map<string, TestPictureRequests>();
  const request = (recording: ReviewTryItRecordingV1, time: number) => {
    const id = recording.recordingId;
    const entry = requests.get(id) ?? { recording, times: new Set<number>() };
    entry.times.add(time);
    requests.set(id, entry);
  };
  const lookup = (id: string, time: number) => supplied ? supplied.get(momentKey(id, time)) : read.get(id)?.get(time)?.uri;
  const covers = new Map<string, string | undefined>();
  for (const draft of rows ?? []) {
    const checked = new Set<string>();
    for (const step of [...draft.result.steps].reverse()) {
      const moment = testPictureMoment(draft.result, step);
      if (!moment) continue;
      const { recording, time } = moment;
      const id = recording.recordingId;
      if (checked.has(id)) continue;
      const picture = lookup(id, time);
      if (!supplied || picture !== undefined) covers.set(draft.id, picture);
      if (supplied && picture === undefined) continue;
      const known = read.get(id);
      const pending = !supplied && known !== null && !known?.get(time)?.settled;
      if (pending) request(recording, time);
      if (pending || picture !== undefined) break;
      // A failed recording batch can't supply this cover. The preceding recording still can.
      checked.add(id);
    }
  }
  if (open && !supplied && requests.size === 0) {
    for (const step of open.result.steps) {
      const moment = testPictureMoment(open.result, step);
      if (!moment) continue;
      const known = read.get(moment.recording.recordingId);
      if (known !== null && !known?.get(moment.time)?.settled) request(moment.recording, moment.time);
    }
  }
  const readers = [...requests.values()].map(({ recording, times }) =>
    <RecordingPictures key={recording.recordingId} recording={recording} timesKey={[...times].sort((a, b) => a - b).join(',')} lifetime={lifetime} known={read.get(recording.recordingId)} onRead={keep} />);
  const pictureOf = (result: TryItResult, step: TryItResult['steps'][number]) => {
    const moment = testPictureMoment(result, step);
    return moment ? lookup(moment.recording.recordingId, moment.time) : undefined;
  };
  return { covers, readers, pictureOf };
}

const NO_TEST_PICTURES: ReadonlyMap<number, string> = new Map();

/** The requested frames of one recording, read by one decoder of their own. */
function RecordingPictures(props: Readonly<{ recording: ReviewTryItRecordingV1; timesKey: string; lifetime: ServerAccountScopeLifetime;
  known: TestPictures | null | undefined; onRead: ReadTestPictures }>) {
  const { onRead, recording, timesKey } = props;
  const { uri, failed } = useTryItRecordingMedia(recording, props.lifetime, true);
  const [batchKey, setBatchKey] = React.useState(timesKey);
  // A fallback can add demand while this recording is decoding. Finish the batch already in use.
  if (batchKey !== timesKey) {
    const requested = new Set(timesKey.split(','));
    if (batchKey.split(',').some(time => !requested.has(time))) setBatchKey(timesKey);
  }
  const unreadTimes = React.useEffectEvent((times: readonly number[]) => times.filter(time => props.known?.get(time)?.uri === undefined));
  React.useEffect(() => {
    const times = batchKey.split(',').map(Number);
    const id = recording.recordingId;
    if (failed) onRead(id, times, null, true);
    if (!uri) return;
    const controller = new AbortController();
    const unread = unreadTimes(times);
    const settle = (pictures: ReadonlyMap<number, string>) => { if (!controller.signal.aborted) onRead(id, times, pictures, true); };
    if (unread.length === 0) {
      settle(NO_TEST_PICTURES);
      return;
    }
    void readTryItPictures(uri, unread, controller.signal, undefined, (time, picture) => {
      if (!controller.signal.aborted) onRead(id, [time], new Map([[time, picture]]), false);
    }).then(settle, () => settle(NO_TEST_PICTURES));
    return () => controller.abort();
  }, [batchKey, failed, onRead, recording.recordingId, uri]);
  return null;
}

/** The sheet on the open Account, with the recordings' own frames. */
export function ReviewTestSheet(props: SheetProps) {
  const client = useReviewTestClient(props.lifetime);
  return <ReviewTestSheetView {...props} client={client} />;
}

/** The sheet keeps a part it isn't given, so a line that no longer holds is taken away with `null`. */
const sheetChrome = (screenKey: 'draft' | 'saved', title: string, subtitle: string | null, footer?: React.ReactNode): CustomModalChromeCardConfig => ({ kind: 'card', header: 'question', title,
  subtitle, screenKey, phonePresentation: 'sheet', scrollHost: 'bounded', bodyScroll: 'auto', dimensions: { size: 'md' }, testID: 'review-test-sheet', ...(footer ? { footer } : {}) });

/** Opens "Save as test" for one expectation of the report, or for several. */
export function showReviewTestSheet(props: ReviewTestSheetProps): void {
  if (!props.lifetime.isCurrent()) return;
  let saving = false;
  Modal.show({ component: ReviewTestSheet, chrome: sheetChrome('draft', t('reviewTests.title', { count: props.onlyKey ? 1 : 2 }), null),
    props: { ...props, onSaving: (next: boolean) => { saving = next; } }, onDismissRequest: () => !saving });
}

const styles = StyleSheet.create(theme => ({
  body: { gap: theme.space.s16 },
  list: { borderWidth: StyleSheet.hairlineWidth, borderColor: theme.colors.border.default, borderRadius: HAPPIER_CHOICE_ROW_METRICS.radiusPx, overflow: 'hidden' },
  ruled: { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: theme.colors.border.default },
  testRow: { flexDirection: 'row', alignItems: 'stretch' },
  check: { justifyContent: 'center', paddingLeft: theme.space.s14, paddingRight: theme.space.s6 },
  off: { opacity: 0.4 },
  testOpen: { flex: 1, minWidth: 0, flexDirection: 'row', alignItems: 'center', gap: theme.space.s12, paddingLeft: theme.space.s6, paddingRight: theme.space.s14,
    paddingVertical: theme.space.s10, minHeight: 56 },
  opened: { gap: theme.space.s12, paddingHorizontal: theme.space.s14, paddingBottom: theme.space.s14, paddingTop: theme.space.s4 },
  savedRow: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s12, paddingHorizontal: theme.space.s14, paddingVertical: theme.space.s12 },
  linkProblem: { paddingHorizontal: theme.space.s14, paddingBottom: theme.space.s12 },
  rowActions: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s14 },
  // Two buttons stand beside the words where both fit, and below them on a phone.
  savedLine: { flex: 1, minWidth: 0, flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: theme.space.s12, rowGap: theme.space.s8 },
  savedWords: { flexGrow: 1, flexShrink: 1, flexBasis: 200, minWidth: 0, gap: theme.space.s2 },
  words: { flex: 1, minWidth: 0, gap: theme.space.s2 },
  primary: { color: theme.colors.text.primary },
  quiet: { color: theme.colors.text.secondary },
  attention: { color: theme.colors.state.attention.textForeground },
  failed: { color: theme.colors.state.danger.textForeground },
  trial: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s6, flexShrink: 1, marginVertical: -theme.space.s2 },
  path: { ...Typography.mono(), color: theme.colors.text.secondary },
  detail: { gap: theme.space.s12 },
  checkout: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s8 },
  link: { alignSelf: 'flex-start' },
}));
