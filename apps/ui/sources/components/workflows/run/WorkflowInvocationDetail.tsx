import { readWorkflowReturnedResultTextV1 } from '@happier-dev/protocol/workflows/workflowWorkspaceV1';
import { useUnistyles } from 'react-native-unistyles';
import { focusRingStyle } from '@/components/ui/interactions/interactionFeedback';
import { readReturnedLines } from '@/components/results/returnedLines';
import * as React from 'react';
import { HappierPressable, HAPPIER_PRESS_FEEDBACK_V1 } from '@happier-dev/plugin-ui/presentation';
import { View } from 'react-native';
import { stripMarkdown } from '@happier-dev/protocol/messages/markdownPlainText';
import { sameStrictJsonValue, type JsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import { isRecord } from '@happier-dev/protocol/common/records';
import { WorkspaceAddressV1Schema } from '@happier-dev/protocol/workspaces/workspaceRefV1';
import { findActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import { resolveApprovalPresentationInput } from '@happier-dev/protocol/actions/actionApprovalPresentation';

import {
    WorkflowAuthoredInputV1Schema,
    type WorkflowInvocationRecoveryV1,
    type WorkflowProgressEnvelopeV1,
    type WorkflowInvocationLifecycleV1,
} from '@happier-dev/protocol/workflows/workflowProgressV1';

import { ExecutionRunPromptCard } from '@/components/tools/shell/permissions/ExecutionRunPromptCard';
import type {
    ExecutionRunPromptResponse,
    ExecutionRunPromptResponseTarget,
} from '@/components/tools/shell/permissions/executionRunPromptResponseTarget';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { ToolbarButton } from '@/components/ui/buttons/ToolbarButton';
import { Switch } from '@/components/ui/forms/Switch';
import { Item } from '@/components/ui/lists/Item';
import { workStatusSurfaceStyle } from '@/components/work/status/workStatusTreatment';
import { MarkdownView } from '@/components/markdown/MarkdownView';
import { LabelledWords } from '@/components/ui/text/LabelledWords';
import { Text } from '@/components/ui/text/Text';
import { t } from '@/text';
import { presentSessionRuntimeIssue } from '@/components/sessions/presentation/sessionRuntimeIssuePresentation';

import { MultiTextInput } from '@/components/ui/forms/MultiTextInput';

import { describeWorkflowInvocationAttempt, formatWorkflowFailureRemedyLabel, type WorkflowFailureRemedy } from '@/components/workflows/presentation/workflowLifecyclePresentation';
import { describeWorkflowReviewUpdateRefusal } from '@/components/workflows/presentation/workflowReviewUpdateRefusal';
import { describeWorkflowStepEnding, describeWorkflowStepStop } from '@/components/workflows/presentation/workflowProblemPresentation';
import { formatWorkflowUsageLabel } from '@/components/workflows/presentation/workflowUsagePresentation';
import { WorkflowResultContractSchema } from '@happier-dev/protocol/workflows/workflowV1';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { IconButton } from '@/components/ui/buttons/IconButton';
import { Icon, ICON_SIZE } from '@/components/ui/icons/Icon';
import { useClipboardWrite } from '@/hooks/ui/useClipboardWrite';
import { SectionContentRow } from '@/components/ui/lists/SectionContentRow';
import { TechnicalDetailsDisclosure, type TechnicalDetailsLine } from '@/components/ui/lists/TechnicalDetailsDisclosure';
import { CountedDisclosureItem } from '@/components/ui/lists/CountedDisclosureItem';
import { ListPresentationProvider } from '@/components/ui/lists/listPresentation';
import type { WorkflowValuePresentationContext } from '../presentation/workflowValuePresentation';
import { useCheckoutName } from '@/components/projects/useAccountCheckouts';
import { useWorkflowAppReading } from '../presentation/useWorkflowAppReading';
import { readWorkflowActionStep, type WorkflowCheckReading } from '../presentation/workflowActionStepReading';
import { describeExperimentReadingProblem } from '@/components/experiments/experimentReadingProblem';
import { createExperimentNumberFormat } from '@/components/experiments/experimentUnits';
import { WorkflowResultRows, WorkflowReviewValue } from './WorkflowReviewCard';
import { useAnsweredByLabel } from './workflowAnsweredBy';
import { WorkflowRunFailureAgentActions, type WorkflowRunInvestigationSubject } from './WorkflowRunFailureAgentActions';

import { workflowRunStyles as styles } from './workflowRunStyles';
import type {
    WorkflowInvocationRecoveryPresentation,
    WorkflowRecoveryContinuation,
    WorkflowSetupOutcome,
} from './workflowRunDetailPresentation';
import { resolveWorkflowRecoveryChoices } from './workflowRunDetailPresentation';
import { projectWorkflowInvocationRequests } from './workflowPermissionRequests';
import { ExecutionRunPromptSource } from '@/components/tools/shell/permissions/ExecutionRunPromptSource';

const NO_PENDING_REQUESTS: ReadonlySet<string> = new Set();
const NO_ACTION_INPUT: Readonly<Record<string, unknown>> = Object.freeze({});

/**
 * One exact selected invocation.
 *
 * Everything shown here comes from the authorized opened progress projection
 * the caller was handed: this component holds no envelope opener, no Account
 * codec and no lifecycle of its own. Which recovery actions exist is likewise
 * the recovery projection's answer, not a guess from a missing runtime handle,
 * so a possibly-active input can never be replaced from this surface.
 */
export type WorkflowInvocationDetailProps = Readonly<{
    /** The authorized opened progress for the selected row, when it has been read. */
    progress: WorkflowProgressEnvelopeV1 | null;
    /** Canonical Run final output, projected only onto its producing invocation. */
    finalResult?: Readonly<{ value: JsonValue }> | null;
    resultAction?: React.ReactNode;
    /** Status is the exact index fact, including stopped attempts without execution content. */
    lifecycle?: WorkflowInvocationLifecycleV1 | null;
    /** The exact owning Run on its Home, supplied by the Run page. */
    investigationSubject?: WorkflowRunInvestigationSubject | null;
    recovery: WorkflowInvocationRecoveryPresentation;
    /** A test stopped here because its control wasn't found: its repair takes the recovery card's place. */
    locatorRepair?: React.ReactNode;
    /** The film of the test this step belongs to. It leads a repair, which is decided on what it shows, and follows any other failure. */
    testFilm?: React.ReactNode;
    /**
     * The workspace's source block label, already resolved against the frozen
     * definition. `null` means the workspace is not step-derived, or that block
     * is not present in the read definition.
     */
    workspaceSourceLabel: string | null;
    /** The frozen definition, for the names of the values this step was given. */
    definition?: WorkflowValuePresentationContext | null;
    /** This step's title, as its pane's header says it. */
    stepTitle?: string;
    /** Why this row is waiting or was skipped, when its canonical facts say so. */
    cause?: string | null;
    contentUnavailable?: boolean;
    /** The step's result is already shown above these facts (its review card, or the Run's embedded Review). */
    resultShownAbove?: boolean;
    /** These facts sit inside the review card, so their sheets share its edges. */
    insideReviewCard?: boolean;
    /** Undefined retains older callers' notice; null means Review already presents this state. */
    contentReadState?: React.ReactNode;
    /** Read the exact historical attempt; never selects its value for this attempt. */
    onSelectInvocation?: (invocationId: string) => void;
    /** Back to the attempt that replaced this one; absent while this is the newest. */
    onSelectLatestAttempt?: () => void;
    /**
     * Answers a request recorded for this invocation's detached Execution Run.
     * The host supplies it only while the exact evidence is confirmed; a
     * rejection is shown by the canonical card that sent it.
     */
    isRunOwner?: boolean;
    onRespondToRequest?: (response: ExecutionRunPromptResponse) => Promise<void>;
    /**
     * Requests whose answer is already in flight. Their controls stay
     * withdrawn until the host sees that answer settle, so the same request
     * cannot be allowed and denied in the same moment.
     */
    pendingRequestIds?: ReadonlySet<string>;
    onCopyWorkspace?: (directory: string) => void;
    onOpenWorkspace?: (workspaceRefId: string, directory: string) => void;
    onReattach?: () => void;
    onRetrySameConversation?: () => void;
    onRetryFreshAgent?: () => void;
    onRetry?: () => void;
    onRetryWithReplacement?: (input: WorkflowRecoveryContinuation) => void;
    onContinuePrepared?: (choice: WorkflowRecoveryContinuation) => void;
    /** Acknowledgement is owned by the host: it is submitted with the operation. */
    uncertaintyAcknowledged?: boolean;
    onAcknowledgeUncertainPriorEffects?: () => void;
    onStartReviewedNewRun?: () => void;
    onRunWithAnotherAgent?: () => void;
    onRestoreWorkspace?: () => void;
    /**
     * A durable Run operation the host issued is unsettled. Every durable
     * action here is withdrawn as busy until it settles; inspection, copying
     * and the reviewed text stay live.
     */
    operationPending?: boolean;
    /**
     * The reviewed text buffers for this exact invocation, owned above the
     * Activity/Flow switch.
     *
     * This detail is remounted by that switch — it is a list footer in one arm
     * and a scroll child in the other — so a buffer kept here was discarded
     * mid-sentence whenever someone checked the graph while writing a
     * continuation. `undefined` means nothing has been typed yet, which is what
     * lets a prepared continuation still seed itself from the execution owner.
     */
    continuationText: string | undefined;
    onChangeContinuationText: (next: string) => void;
    replacementText: string | undefined;
    onChangeReplacementText: (next: string) => void;
    /** The Run's Machine as the machine owner sees it; an unreachable one heads the recovery card. */
    machine?: Readonly<{ name: string; reachable: boolean }> | null;
    /**
     * The Run page's own way forward when this step has no recovery choice (Stop, Run again, or the
     * workflow it came from), so the card names what the person can do rather than only what they can't.
     */
    noChoicesNext?: 'stop' | 'run_again' | 'open_workflow' | null;
    /** The page offers to start the Run's sleeping computer, or the Run goes on by itself: this card names no way on. */
    goesOn?: boolean;
    /** The Run page owns its primary action; its recovery choices can share the secondary treatment. */
    recoveryPrimaryDisplay?: 'default' | 'secondary';
    /** The Run's own Run again, shown as this card's primary when the step has no recovery choice of its own. */
    onRunAgain?: () => void;
    /** What a finished Machine setup step installed, read from the Run's frozen Setup input. */
    setupOutcome?: WorkflowSetupOutcome | null;
    /**
     * A Machine setup step: its operation id and the folder the daemon ran in are not the person's to act on,
     * so they wait under Technical details instead of reading as the step's result and workspace.
     */
    machineSetupStep?: boolean;
    /** Opens the Run's Machine at the page its failure's remedy names, for a failure running again can't fix. */
    onOpenMachineRemedy?: (remedy: WorkflowFailureRemedy) => void;
    /**
     * Opens the workflow this Run came from with this failed step as the place to re-run from (Plan D `UD4`);
     * present only when the page can open that workflow.
     */
    onDebugInEditor?: () => void;
    /** The selected Wait's authored question, when the selection is a Wait in the frozen definition. */
    waitPrompt?: string | null;
    testIDPrefix: string;
}>;

/**
 * One reviewed text buffer.
 *
 * Accepting a prepared continuation and replacing a failed step's input are two
 * different decisions, so each gets its own instance of this hook: one
 * disclosure, one draft, one submit. Sharing a single buffer between them meant
 * opening either revealed the other's half-written text — and could submit it.
 *
 * A prepared instance is seeded from whatever the execution owner already
 * resolved, so ordinary recovery is read-and-accept rather than a prompt
 * reconstruction.
 */
function useReviewedContinuation(
    prepared: WorkflowInvocationRecoveryV1 | null,
    buffer: Readonly<{ text: string | undefined; onChangeText: (next: string) => void }>,
    initiallyOpen = prepared === null,
): Readonly<{
    text: string;
    setText: (next: string) => void;
    open: boolean;
    toggle: () => void;
    document: WorkflowRecoveryContinuation['document'];
    input: WorkflowRecoveryContinuation['input'];
}> {
    const preparedDocument = prepared?.input.kind === 'replacement' ? prepared.input.value.document : null;
    const text = buffer.text ?? preparedDocument?.text ?? '';
    const setText = buffer.onChangeText;
    // The Protocol's continuation always carries an authored input. When the
    // owner prepared one there is something to accept, so editing stays
    // disclosed; when it only says "the original objective", the person has to
    // supply the continuation, so the field opens rather than hiding behind a
    // disclosure that looks optional. Text the person already wrote keeps it
    // open, so a buffer that survived a view switch is not hidden behind a
    // collapsed row — the owner's prepared seed is not such text, or a prepared
    // continuation could never open closed.
    const [open, setOpen] = React.useState(initiallyOpen || (buffer.text ?? '').length > 0);
    const toggle = React.useCallback(() => setOpen((current) => !current), []);
    return {
        text,
        setText,
        open,
        toggle,
        document: {
            text,
            references: preparedDocument?.references ?? [],
            attachments: preparedDocument?.attachments ?? [],
        },
        input: prepared?.input.kind === 'replacement' ? prepared.input.value.input : [],
    };
}

/**
 * An Action step keeps what it was given on its execution. A plugin Action's is stored without its confidential
 * values; a built-in Action's own observation projection leaves them out here.
 */
function readActionInvocationInput(execution: WorkflowProgressEnvelopeV1['execution'] | undefined): JsonValue | undefined {
    if (execution?.kind !== 'action') return undefined;
    const input = findActionSpec(execution.actionId) === undefined ? execution.input
        : resolveApprovalPresentationInput({ actionId: execution.actionId, actionArgs: execution.input }) as JsonValue;
    return isRecord(input) && Object.keys(input).length > 0 ? input as JsonValue : undefined;
}

function prepareInvocationInput(progress: WorkflowProgressEnvelopeV1 | null, displayedWaitPrompt: string | null | undefined,
    machineSetupStep: boolean) {
    // A Machine setup step shows its own software and technical lines instead.
    const input = progress?.input ?? (machineSetupStep ? undefined : readActionInvocationInput(progress?.execution));
    if (input === undefined || progress?.blockKind !== 'wait' || !displayedWaitPrompt) return input;
    const authored = WorkflowAuthoredInputV1Schema.safeParse(input);
    if (!authored.success) return input;
    const { document, input: values, renderedText } = authored.data;
    const onlyRepeatedPrompt = document.text === displayedWaitPrompt
        && document.references.length === 0 && document.attachments.length === 0 && values.length === 0
        && (renderedText === undefined || renderedText === displayedWaitPrompt);
    return onlyRepeatedPrompt ? undefined : input;
}

function isBareRefusal(value: unknown): boolean {
    return value !== null && typeof value === 'object' && 'ok' in value && value.ok === false
        && Object.keys(value).every(key => key === 'ok' || key === 'error' || key === 'errorCode');
}

/** What a check expected and what the page showed, one under the other as in a tester's report. */
function WorkflowCheckAnswers({ check, testIDPrefix }: Readonly<{ check: WorkflowCheckReading; testIDPrefix: string }>): React.ReactElement {
    return (
        <SectionContentRow testID={`${testIDPrefix}-check`}>
            <View style={styles.section}>
                <LabelledWords label={t('reviewWalkthrough.detail.tryIt.expected')} words={check.expected} testID={`${testIDPrefix}-check-expected`} />
                <LabelledWords label={t('workflowSuites.check.shown')} words={check.observed} emphasized={!check.met} testID={`${testIDPrefix}-check-shown`} />
            </View>
        </SectionContentRow>
    );
}

export function WorkflowInvocationDetail(props: WorkflowInvocationDetailProps): React.ReactElement {
    const { theme } = useUnistyles();
    const { recovery, testIDPrefix } = props;
    const execution = props.progress?.execution;
    const answeredBy = useAnsweredByLabel(props.progress?.review?.resultSource);
    const recordedResult = props.finalResult != null ? props.finalResult.value : props.progress?.result;
    const namesCheckout = execution?.kind === 'action' && isRecord(execution.input) && Object.values(execution.input).some(value => WorkspaceAddressV1Schema.safeParse(value).success);
    const nameCheckout = useCheckoutName(namesCheckout);
    const { serverId, environmentId } = execution?.kind === 'action' && isRecord(execution.input) ? execution.input : NO_ACTION_INPUT;
    const appName = useWorkflowAppReading(typeof serverId === 'string' ? serverId : null,
        typeof serverId === 'string' && typeof environmentId === 'string' ? environmentId : null)?.title ?? null;
    // A Machine setup step shows its own software instead; a result shown above stays out of the pane altogether.
    const actionStep = React.useMemo(() => props.machineSetupStep === true || props.progress === null || props.progress.input !== undefined ? null
        : readWorkflowActionStep({ execution: props.progress.execution, result: props.resultShownAbove === true ? undefined : props.progress.result, nameCheckout, appName }),
    [appName, nameCheckout, props.machineSetupStep, props.progress, props.resultShownAbove]);
    const visibleResult = actionStep !== null && recordedResult !== undefined && props.progress?.result !== undefined
        && sameStrictJsonValue(recordedResult, props.progress.result) ? actionStep.result : recordedResult;
    const reportText = readWorkflowReturnedResultTextV1(visibleResult);
    // Only a structured result offers Copy; the copy owner demands its Home only then (as an Item's copy does).
    const resultCopyable = visibleResult !== undefined && visibleResult !== null && typeof visibleResult === 'object';
    const writeClipboard = useClipboardWrite(undefined, { enabled: resultCopyable });
    const workspace = recovery.workspace;
    // A step that worked in the home folder with nothing else to say ("~") gets no row (FIN-DESIGN-REVIEW H4).
    const workspaceInformative = props.machineSetupStep !== true && workspace != null && (workspace.displayDirectory !== '~' || workspace.branchName !== null
        || workspace.checkoutRootPath !== workspace.directory || props.workspaceSourceLabel != null);
    const prepared = recovery.preparedRecovery;
    const continuation = useReviewedContinuation(prepared, {
        text: props.continuationText,
        onChangeText: props.onChangeContinuationText,
    });
    /** The replacement retry's own buffer; it never inherits the prepared text. */
    const replacement = useReviewedContinuation(null, {
        text: props.replacementText,
        onChangeText: props.onChangeReplacementText,
    }, false);
    /**
     * Which conversation a replacement retry uses.
     *
     * The execution owner may allow both; choosing by "whichever capability is
     * true first" made the fresh-agent arm unreachable whenever same-conversation
     * recovery was also available. Same conversation stays the default because it
     * preserves the agent's history.
     */
    const [replacementConversation, setReplacementConversation] =
        React.useState<WorkflowRecoveryContinuation['conversation']>(
            recovery.canRetrySameConversation ? 'same_conversation' : 'fresh_agent',
        );
    const replacementConversationChoices = ([
        ...(recovery.canRetrySameConversation ? ['same_conversation' as const] : []),
        ...(recovery.canRetryFreshAgent ? ['fresh_agent' as const] : []),
    ]);
    const effectiveReplacementConversation = replacementConversationChoices.includes(replacementConversation)
        ? replacementConversation
        : replacementConversationChoices[0] ?? 'same_conversation';
    // Blocked until this exact attempt is acknowledged; nothing here can bypass
    // an unresolved outcome, which stays the Action owner's refusal.
    const acknowledgementSatisfied = !recovery.requiresUncertaintyAcknowledgement
        || props.uncertaintyAcknowledged === true;
    const operationPending = props.operationPending === true;
    // The Protocol's continuation input is required and its text is non-empty,
    // so an unwritten continuation is refused here rather than rejected later.
    const continuationSubmittable = acknowledgementSatisfied
        && continuation.document.text.trim().length > 0
        && !operationPending;
    const replacementSubmittable = acknowledgementSatisfied
        && replacement.document.text.trim().length > 0
        && !operationPending;
    const retryable = acknowledgementSatisfied && !operationPending;
    const pendingRequests = React.useMemo(() => projectWorkflowInvocationRequests(props.progress), [props.progress]);
    /**
     * Requests are answered through the canonical Session prompt cards,
     * addressed to the one Execution Run that owns them. Only a detached run
     * records them here; nothing about this invocation grants a Session's
     * authority, and last-known content that could not be confirmed as current
     * is shown without a responder.
     */
    const detachedExecutionRunId = props.progress?.execution?.kind === 'detached_run'
        ? props.progress.execution.runId
        : null;
    const respondToRequest = props.contentUnavailable === true ? undefined : props.onRespondToRequest;
    const pendingRequestIds = props.pendingRequestIds ?? NO_PENDING_REQUESTS;
    const executionRunTarget = React.useMemo((): ExecutionRunPromptResponseTarget | null => (
        detachedExecutionRunId === null ? null : {
            executionRunId: detachedExecutionRunId,
            pendingRequestIds,
            ...(respondToRequest === undefined ? {} : { respond: respondToRequest }),
        }
    ), [detachedExecutionRunId, pendingRequestIds, respondToRequest]);
    const attempt = props.progress === null ? null : describeWorkflowInvocationAttempt(props.progress.attempt);
    const stopped = props.lifecycle === 'cancelled' || props.lifecycle === 'cancel_requested';
    const resultContract = React.useMemo(() => {
        const parsed = WorkflowResultContractSchema.safeParse(props.progress?.resultContract);
        return parsed.success ? parsed.data : undefined;
    }, [props.progress?.resultContract]);
    const previousAttemptRecordId = props.progress?.previousAttemptRecordId;
    // Usage reads only when a step reported it: never zero, never a dash, and no "Not reported" row
    // (FIN-DESIGN-REVIEW H4 supersedes UX-26's explicit-unavailable row). A Review step reports its reviewers' usage.
    const usageLabel = props.progress === null
        ? null
        // Missing usage is no fact worth a row (FIN-DESIGN-REVIEW H4); a settled step that reported none says nothing.
        : props.progress.usage === undefined
            ? null
            : formatWorkflowUsageLabel(props.progress.usage, {
                tokens: t('usage.tokens'),
                input: t('usage.tokenMix.input'),
                output: t('usage.tokenMix.output'),
            });

    const {
        prepared: preparedOffered, reattach: reattachOffered, retrySame: retrySameOffered, retryFresh: retryFreshOffered, retry: retryOffered,
        replacement: replacementOffered, restore: restoreOffered, reviewed: reviewedNewRunOffered, another: anotherAgentOffered,
        offered: offeredChoices, choiceOffered, noChoices, waitLine,
    } = resolveWorkflowRecoveryChoices(recovery, props);
    // Only this attempt's recorded failure explains what happened. Connectivity only affects recovery.
    const failureCause = recovery.failureCause ?? null;
    const usageLimitWait = recovery.usageLimitWait ?? null;
    const unavailableMachine = recovery.unavailableMachine ?? null;
    // A step whose content could not be read shows that one problem; a second card saying only "This step
    // did not finish" beside it would be two problems for one cause (FIN-DESIGN-REVIEW H3).
    const unreadable = props.contentUnavailable === true && failureCause === null && !choiceOffered;
    const locatorRepair = props.locatorRepair ?? null;
    const answerChangeRefusal = describeWorkflowReviewUpdateRefusal(props.progress?.reason ?? null);
    const showRecoveryCard = locatorRepair === null && !unreadable && (choiceOffered || recovery.workspaceUnavailable || failureCause !== null
        || props.lifecycle === 'failed' || props.lifecycle === 'outcome_uncertain');
    const reportedMessage = failureCause?.kind === 'reported_failure' ? failureCause.headline : null;
    const causeHeadline = reportedMessage
        ?? props.cause
        ?? (failureCause?.kind === 'cause_not_recorded' ? t('workflows.recovery.causeNotRecorded') : null)
        ?? t('workflows.recovery.didNotFinish');
    // With choices, the description says what they keep; without, the one sentence saying when they
    // appear is the sheet's content, so the card never draws an empty tinted sheet under its title.
    const recoveryDescription = recovery.repairGuidance ?? (choiceOffered ? t('workflows.recovery.keptBody') : undefined);
    // With no choice of its own, a step the Run can replay puts Run again right under its failure: the line then
    // says only why, and the button is the way forward.
    const runAgainShown = noChoices && usageLimitWait === null && (unavailableMachine === null || unavailableMachine.gone?.runAgainMakesNew === true) && props.noChoicesNext === 'run_again'
        && props.onRunAgain !== undefined;
    // A failure only a Machine setting can fix leads to that setting; Run again stays beside it, quieter.
    const remedy = noChoices && props.onOpenMachineRemedy !== undefined ? recovery.remedy ?? null : null;
    // One filled action in this card (DESIGN-ACCEPT-6 NF-10): the first recovery choice, else the Machine remedy, else
    // Run again, unless the page already leads with it; otherwise Investigate. Everything else stays secondary.
    const paneLead = (props.recoveryPrimaryDisplay ?? 'default') === 'secondary' ? 'investigate'
        : offeredChoices.length > 0 ? 'choice'
            : remedy !== null ? 'remedy'
                : runAgainShown && recovery.repairGuidance == null ? 'runAgain' : 'investigate';
    const investigationSubject = props.investigationSubject && (failureCause !== null || props.lifecycle === 'failed'
        || props.lifecycle === 'outcome_uncertain') ? props.investigationSubject : null;
    // A failed step can be fixed in its workflow and re-run from here; it is always the quieter way beside Run again.
    const debugShown = props.lifecycle === 'failed' && props.onDebugInEditor !== undefined;
    const recoveryActions = runAgainShown || remedy !== null || debugShown ? (
        <>
            {remedy !== null ? (
                <RoundButton
                    testID={`${testIDPrefix}-recovery-remedy-${remedy}`}
                    size="small"
                    display={paneLead === 'remedy' ? 'default' : 'secondary'}
                    title={formatWorkflowFailureRemedyLabel(remedy)}
                    onPress={() => props.onOpenMachineRemedy?.(remedy)}
                />
            ) : null}
            {runAgainShown ? (
                <RoundButton
                    testID={`${testIDPrefix}-recovery-run-again`}
                    size="small"
                    display={paneLead === 'runAgain' ? 'default' : 'secondary'}
                    title={t('workflows.run.runAgain')}
                    onPress={props.onRunAgain}
                />
            ) : null}
            {debugShown ? (
                <RoundButton
                    testID={`${testIDPrefix}-recovery-debug-in-editor`}
                    size="small"
                    display="secondary"
                    title={t('workflows.run.debugInEditor')}
                    onPress={props.onDebugInEditor}
                />
            ) : null}
        </>
    ) : null;
    const choiceDisplay = (choice: (typeof offeredChoices)[number]) =>
        paneLead === 'choice' && offeredChoices[0] === choice ? 'default' : 'secondary';
    const noChoicesLine = !noChoices || (props.goesOn === true && usageLimitWait === null) ? null
        : waitLine ?? resolveNoChoicesLine(runAgainShown ? null : props.noChoicesNext ?? null);
    // A failed step's own result is the detail of what went wrong; it waits one quiet tap away in its card.
    const failureDetails = props.lifecycle === 'failed' && props.finalResult == null && props.waitPrompt == null
        ? props.progress?.result : undefined;
    // A refusal that carries nothing but its code is already said by the card and kept under Technical details.
    const readableFailureDetails = isBareRefusal(failureDetails) ? undefined : actionStep === null ? failureDetails : failureDetails === undefined ? undefined : actionStep.result;
    // An interruption needs you; only a reported failure reads as failed (lab run-A_failed / _interrupted).
    // With nothing to choose yet nothing needs you, so the card stays quiet (DESIGN-18 R1b).
    const recoveryTone = !choiceOffered ? 'neutral' as const
        : reportedMessage === null && unavailableMachine !== null
            || props.lifecycle !== 'failed' ? 'attention' as const : 'danger' as const;
    // The acknowledgement row explains itself unless the card's head already says it (an uncertain step).
    const headSaysEffects = props.lifecycle === 'outcome_uncertain' && props.cause != null && causeHeadline === props.cause;
    // A reported failure's typed code (and its raw cause, when the head says something else) waits under
    // Technical details, one tap away from the readable head (lab run-R1 failed inspector). The recovery
    // owner decides which attempts carry one; a finished step never does.
    const reportedFailure = failureCause?.kind === 'reported_failure' ? failureCause : null;
    const setupOperationId = props.machineSetupStep === true ? readSetupOperationId(props.progress?.result) : null;
    const setupDirectory = props.machineSetupStep === true ? workspace?.directory ?? null : null;
    const technicalLines = React.useMemo((): TechnicalDetailsLine[] => {
        const lines: TechnicalDetailsLine[] = [];
        if (reportedFailure !== null) {
            lines.push({ key: 'failure-code', label: t('workflows.run.technical.failureCode'), value: reportedFailure.code });
            if (reportedFailure.message !== null && reportedFailure.message.length > 0 && reportedFailure.message !== causeHeadline) {
                lines.push({ key: 'failure-cause', label: t('workflows.run.technical.failureCause'), value: reportedFailure.message });
            }
            const diagnostics = reportedFailure.diagnostics;
            // The Agent's typed cause reads as the runtime-issue owner's Details read it everywhere else.
            if (reportedFailure.runtimeIssue) {
                for (const line of presentSessionRuntimeIssue(reportedFailure.runtimeIssue, { sessionRestart: 'unavailable' }).technicalLines) {
                    lines.push({ ...line, key: `failure-runtime-${line.key}` });
                }
            }
            if (diagnostics != null) {
                lines.push({ key: 'failure-cause-phase', label: t('approvals.failureTechnicalLabels.causePhase'), value: diagnostics.phase });
                lines.push({ key: 'failure-error-class', label: t('approvals.failureTechnicalLabels.errorClass'), value: diagnostics.errorClass });
                if (diagnostics.errorCode !== null) lines.push({ key: 'failure-cause-code', label: t('approvals.failureTechnicalLabels.causeCode'), value: diagnostics.errorCode });
                if ('nativeErrorCode' in diagnostics && diagnostics.nativeErrorCode) {
                    lines.push({ key: 'failure-native-code', label: t('approvals.failureTechnicalLabels.nativeErrorCode'), value: diagnostics.nativeErrorCode });
                }
                if ('nativeErrorReason' in diagnostics && diagnostics.nativeErrorReason) {
                    lines.push({ key: 'failure-native-reason', label: t('approvals.failureTechnicalLabels.nativeErrorReason'), value: diagnostics.nativeErrorReason });
                }
                if (diagnostics.httpStatus !== null && diagnostics.httpStatus !== reportedFailure.runtimeIssue?.failureCause?.httpStatus) {
                    lines.push({ key: 'failure-http-status', label: t('approvals.failureTechnicalLabels.httpStatus'), value: String(diagnostics.httpStatus) });
                }
            }
        }
        if (setupOperationId !== null) {
            lines.push({ key: 'setup-operation', label: t('workflows.run.technical.operation'), value: setupOperationId });
        }
        if (setupDirectory !== null) {
            lines.push({ key: 'setup-directory', label: t('workflows.workspace.title'), value: setupDirectory });
        }
        if (actionStep !== null) lines.push(...actionStep.technicalLines);
        return lines;
    }, [actionStep, causeHeadline, reportedFailure, setupDirectory, setupOperationId]);
    const reading = props.progress?.reading?.reading;
    const showResult = props.resultShownAbove !== true && props.machineSetupStep !== true
        && !(failureDetails !== undefined && showRecoveryCard)
        && (visibleResult !== undefined || (props.waitPrompt != null && (stopped || props.lifecycle === 'completed')));
    const visibleInput = actionStep !== null ? undefined : prepareInvocationInput(props.progress, props.insideReviewCard === true || showResult ? props.waitPrompt : null,
        props.machineSetupStep === true);
    return (
        <View testID={`${testIDPrefix}-selected-detail`} style={styles.section}>
            {/* The state and the time are the pane's subtitle (DESIGN-16 D5); the body says what happened. */}
            {props.contentUnavailable === true ? props.contentReadState !== undefined ? props.contentReadState : (
                <Text
                    testID={`${testIDPrefix}-content-unavailable`}
                    style={styles.provenance}
                    accessibilityRole="text"
                    accessibilityLiveRegion="polite"
                    role="status"
                >
                    {/* Two different situations wore the same sentence. With
                        nothing opened the private content genuinely cannot be
                        read here; with last-known content still on screen the
                        honest statement is that it could not be confirmed as
                        current — and its actions are withdrawn above. */}
                    {props.progress === null
                        ? t('workflows.contentUnavailable')
                        : t('workflows.run.evidenceStale')}
                </Text>
            ) : null}
            {/* A retried attempt says which one it is, in the same words as its row. */}
            {attempt?.retried ? (
                <Text testID={`${testIDPrefix}-invocation-attempt`} style={styles.provenance}>
                    {attempt.label}
                </Text>
            ) : null}
            {[
                { id: 'previous-attempt', label: t('workflows.review.previousAttempt'), onPress: previousAttemptRecordId === undefined || props.onSelectInvocation === undefined
                    ? undefined : () => props.onSelectInvocation?.(previousAttemptRecordId) },
                { id: 'latest-attempt', label: t('workflows.review.latestAttempt'), onPress: props.onSelectLatestAttempt },
            ].map(({ id, label, onPress }) => onPress === undefined ? null : (
                <HappierPressable key={id} testID={`${testIDPrefix}-${id}`} accessibilityRole="link"
                    onPress={onPress} style={(state) => [styles.actionTarget, styles.focusTarget, state.pressed ? { opacity: HAPPIER_PRESS_FEEDBACK_V1.opacitySubtle } : null, focusRingStyle({ focused: state.focused, color: theme.colors.border.focus })]}>
                    <Text style={styles.action}>{label}</Text>
                </HappierPressable>
            ))}
            {showRecoveryCard || locatorRepair !== null || props.cause === undefined || props.cause === null ? null : (
                <Text testID={`${testIDPrefix}-invocation-cause`} style={styles.provenance}>
                    {props.cause}
                </Text>
            )}
            {/* An unavailable tool approval can accompany a completed step's answer. A record the cause already says in words stays out. */}
            {/* The answer counts all the same, so this stands beside it. */}
            {answerChangeRefusal === null ? null : <Text testID={`${testIDPrefix}-answer-change-refused`} style={styles.provenance}>{answerChangeRefusal}</Text>}
            {showRecoveryCard || locatorRepair !== null || answerChangeRefusal !== null || props.progress?.reason?.message === undefined
                || (props.cause != null && describeWorkflowStepEnding(props.progress) !== null)
                || (props.lifecycle === 'completed' && props.progress.reason.code !== 'execution_run_interaction_unavailable') ? null : (
                // An attempt tried again keeps its failure without a card: its code has the words, the message only its producer's.
                <Text style={styles.provenance}>{describeWorkflowStepStop(props.progress.reason, props.stepTitle ?? null)}</Text>
            )}
            {executionRunTarget === null || pendingRequests.length === 0 ? null : (
                <ExecutionRunPromptSource key={executionRunTarget.executionRunId} runId={executionRunTarget.executionRunId}>
                <View testID={`${testIDPrefix}-permission-requests`} style={styles.section}>
                    <Text style={styles.sectionLabel}>{t('workflows.run.needsYou')}</Text>
                    {pendingRequests.map((request) => {
                        const pendingRequest = {
                            id: request.requestId,
                            tool: request.tool,
                            kind: request.kind,
                            arguments: request.arguments,
                            createdAt: null,
                            ...(request.nativeChoices !== undefined ? { nativeChoices: request.nativeChoices } : {}),
                            ...(request.mcpTool ? { mcpTool: request.mcpTool } : {}),
                        };
                        return (
                            <ExecutionRunPromptCard
                                key={request.requestId}
                                request={pendingRequest}
                                executionRun={executionRunTarget}
                                canApprovePermissions={executionRunTarget.respond !== undefined}
                                disabledReason={props.isRunOwner === false ? 'waitingForOwner' : undefined}
                            />
                        );
                    })}
                </View>
                </ExecutionRunPromptSource>
            )}
            {/*
              * Recovery leads the pane (lab run-A_failed / run-A_interrupted, DESIGN-17 R1): one card in the
              * hold card's anatomy, headed by what happened, then only the choices the recovery projection
              * offers, each with its consequence and one primary. With none, the card says when they appear.
              */}
            {locatorRepair === null ? null : props.testFilm ?? null}
            {locatorRepair}
            {!showRecoveryCard ? null : (
                <View testID={`${testIDPrefix}-recovery-card`}><ListPresentationProvider value="page">
                    {/* The card leads the pane under its own header; no section spacer above it. */}
                    <ItemGroup header="none" containerStyle={recoveryTone === 'neutral' ? undefined : [styles.recoveryCard, workStatusSurfaceStyle(recoveryTone)]}>
                        {/* The card's head, inside its sheet as the hold card's is: what happened, then what it means now. */}
                        <Item
                            testID={`${testIDPrefix}-recovery-cause`}
                            title={causeHeadline}
                            titleLines={0}
                            subtitle={recoveryDescription ?? noChoicesLine ?? undefined}
                            subtitleLines={0}
                            showChevron={false}
                        />
                        {actionStep?.check == null ? null : <WorkflowCheckAnswers check={actionStep.check} testIDPrefix={testIDPrefix} />}
                        {failureCause?.kind === 'reported_failure' && failureCause.reset ? (
                            <SectionContentRow>
                                <Text testID={`${testIDPrefix}-runtime-issue-reset`} style={styles.provenance}>
                                    {failureCause.reset}
                                </Text>
                            </SectionContentRow>
                        ) : null}
                        {recovery.remainingNotStartedSiblingCount === null
                            || recovery.remainingNotStartedSiblingCount === 0 ? null : (
                                <SectionContentRow>
                                    <Text testID={`${testIDPrefix}-remaining-not-started`} style={styles.provenance}>
                                        {t('workflows.recovery.remainingNotStarted', {
                                            count: recovery.remainingNotStartedSiblingCount,
                                        })}
                                    </Text>
                                </SectionContentRow>
                            )}
                        {/*
                          * Uncertain prior effects are acknowledged for this exact attempt, above the choices
                          * they gate — never as a blanket setting and never inherited from a sibling selection.
                          */}
                        {recovery.requiresUncertaintyAcknowledgement && choiceOffered
                            && props.onAcknowledgeUncertainPriorEffects !== undefined ? (
                                <Item
                                    testID={`${testIDPrefix}-uncertain-effects`}
                                    title={t('workflows.recovery.acknowledgeEffects')}
                                    subtitle={headSaysEffects ? undefined : t('workflows.recovery.uncertainEffects', {
                                        block: props.stepTitle ?? t('workflows.run.untitled'),
                                    })}
                                    showChevron={false}
                                    rightElementOutsidePressable
                                    rightElement={(
                                        <Switch
                                            testID={`${testIDPrefix}-acknowledge-uncertain`}
                                            accessibilityLabel={t('workflows.recovery.acknowledgeEffects')}
                                            value={props.uncertaintyAcknowledged === true}
                                            onValueChange={() => props.onAcknowledgeUncertainPriorEffects?.()}
                                        />
                                    )}
                                />
                            ) : null}
                        {/*
                          * A prepared continuation: the execution owner already resolved the objective, result
                          * contract and recorded context, so continuing is one press. Editing it is disclosed.
                          */}
                        {preparedOffered && prepared !== null ? (
                            <View testID={`${testIDPrefix}-prepared-recovery`}>
                                <Item
                                    title={prepared.conversation === 'same_conversation'
                                        ? t('workflows.recovery.sameConversationTitle')
                                        : t('workflows.recovery.freshAgent')}
                                    subtitle={prepared.conversation === 'same_conversation'
                                        ? t('workflows.recovery.resumeSameConversationExplain', {
                                            block: props.stepTitle ?? t('workflows.run.untitled'),
                                        })
                                        : t('workflows.recovery.freshAgentExplain')}
                                    showChevron={false}
                                    rightElementOutsidePressable
                                    rightElement={(
                                        <RoundButton
                                            testID={`${testIDPrefix}-continue-prepared`}
                                            size="small"
                                            display={choiceDisplay('prepared')}
                                            loading={operationPending}
                                            disabled={!continuationSubmittable}
                                            title={prepared.conversation === 'same_conversation'
                                                ? t('workflows.recovery.resumeSameConversation')
                                                : t('workflows.recovery.startFresh')}
                                            onPress={() => {
                                                if (!continuationSubmittable) return;
                                                props.onContinuePrepared?.({
                                                    conversation: prepared.conversation,
                                                    document: continuation.document,
                                                    input: continuation.input,
                                                });
                                            }}
                                        />
                                    )}
                                />
                                <Item
                                    testID={`${testIDPrefix}-edit-continuation`}
                                    title={t('workflows.recovery.editContinuation')}
                                    accessibilityRole="button"
                                    accessibilityExpanded={continuation.open}
                                    showChevron={false}
                                    rightElement={<Icon name={continuation.open ? 'caret-up' : 'caret-down'} size={ICON_SIZE.sm} color={theme.colors.text.secondary} />}
                                    onPress={continuation.toggle}
                                />
                                {continuation.open ? (
                                    <SectionContentRow>
                                        <MultiTextInput
                                            testID={`${testIDPrefix}-continuation-input`}
                                            value={continuation.text}
                                            onChangeText={continuation.setText}
                                            placeholder={t('workflows.recovery.continuationPlaceholder')}
                                            accessibilityLabel={t('workflows.recovery.continuationPlaceholder')}
                                            submitBehavior="newline"
                                        />
                                    </SectionContentRow>
                                ) : null}
                            </View>
                        ) : null}
                        {reattachOffered ? (
                            <Item
                                title={t('workflows.recovery.reattach')}
                                subtitle={t('workflows.recovery.reattachExplain')}
                                showChevron={false}
                                rightElementOutsidePressable
                                rightElement={(
                                    <RoundButton
                                        testID={`${testIDPrefix}-reattach`}
                                        size="small"
                                        display={choiceDisplay('reattach')}
                                        loading={operationPending}
                                        disabled={operationPending}
                                        title={t('workflows.recovery.reattach')}
                                        onPress={props.onReattach}
                                    />
                                )}
                            />
                        ) : null}
                        {retrySameOffered ? (
                            <Item
                                title={t('workflows.recovery.sameConversationTitle')}
                                subtitle={t('workflows.recovery.resumeSameConversationExplain', {
                                    block: props.stepTitle ?? t('workflows.run.untitled'),
                                })}
                                showChevron={false}
                                rightElementOutsidePressable
                                rightElement={(
                                    <RoundButton
                                        testID={`${testIDPrefix}-retry-same`}
                                        size="small"
                                        display={choiceDisplay('same')}
                                        loading={operationPending}
                                        disabled={!retryable}
                                        title={t('workflows.recovery.resumeSameConversation')}
                                        onPress={() => {
                                            if (!retryable) return;
                                            props.onRetrySameConversation?.();
                                        }}
                                    />
                                )}
                            />
                        ) : null}
                        {retryFreshOffered ? (
                            <Item
                                title={t('workflows.recovery.freshAgent')}
                                subtitle={t('workflows.recovery.freshAgentBody')}
                                showChevron={false}
                                rightElementOutsidePressable
                                rightElement={(
                                    <RoundButton
                                        testID={`${testIDPrefix}-retry-fresh`}
                                        size="small"
                                        display={choiceDisplay('fresh')}
                                        loading={operationPending}
                                        disabled={!retryable}
                                        title={t('workflows.recovery.startFresh')}
                                        onPress={() => {
                                            if (!retryable) return;
                                            props.onRetryFreshAgent?.();
                                        }}
                                    />
                                )}
                            />
                        ) : null}
                        {retryOffered ? (
                            <Item
                                title={t('workflows.recovery.retry')}
                                subtitle={t('workflows.recovery.retryExplain')}
                                showChevron={false}
                                rightElementOutsidePressable
                                rightElement={(
                                    <RoundButton
                                        testID={`${testIDPrefix}-retry`}
                                        size="small"
                                        display={choiceDisplay('retry')}
                                        loading={operationPending}
                                        disabled={!retryable}
                                        title={t('workflows.recovery.retry')}
                                        onPress={() => {
                                            if (!retryable) return;
                                            props.onRetry?.();
                                        }}
                                    />
                                )}
                            />
                        ) : null}
                        {/* Retry distinguishes repeating the original input from an inspected replacement. */}
                        {replacementOffered ? (
                            <View testID={`${testIDPrefix}-retry-replacement`}>
                                <Item
                                    testID={`${testIDPrefix}-use-replacement-input`}
                                    title={t('workflows.recovery.useReplacementInput')}
                                    accessibilityRole="button"
                                    accessibilityExpanded={replacement.open}
                                    showChevron={false}
                                    rightElement={<Icon name={replacement.open ? 'caret-up' : 'caret-down'} size={ICON_SIZE.sm} color={theme.colors.text.secondary} />}
                                    onPress={replacement.toggle}
                                />
                                {replacement.open ? (
                                    <SectionContentRow>
                                        <MultiTextInput
                                            testID={`${testIDPrefix}-replacement-input`}
                                            value={replacement.text}
                                            onChangeText={replacement.setText}
                                            placeholder={t('workflows.recovery.continuationPlaceholder')}
                                            accessibilityLabel={t('workflows.recovery.continuationPlaceholder')}
                                            submitBehavior="newline"
                                        />
                                        <View style={styles.actions}>
                                            {replacementConversationChoices.length < 2 ? null : (
                                                <View
                                                    accessibilityRole="radiogroup"
                                                    accessibilityLabel={t('workflows.conversation.title')}
                                                    style={styles.actions}
                                                >
                                                    {replacementConversationChoices.map((choice) => (
                                                        <HappierPressable
                                                            key={choice}
                                                            testID={`${testIDPrefix}-replacement-conversation-${choice}`}
                                                            accessibilityRole="radio"
                                                            checked={effectiveReplacementConversation === choice}
                                                            accessibilityLabel={choice === 'same_conversation'
                                                                ? t('workflows.recovery.resumeSameConversation')
                                                                : t('workflows.recovery.freshAgent')}
                                                            onPress={() => setReplacementConversation(choice)}
                                                            style={(state) => [styles.actionTarget, styles.focusTarget, state.pressed ? { opacity: HAPPIER_PRESS_FEEDBACK_V1.opacitySubtle } : null, focusRingStyle({ focused: state.focused, color: theme.colors.border.focus })]}
                                                        >
                                                            <Text style={effectiveReplacementConversation === choice
                                                                ? styles.action
                                                                : styles.provenance}
                                                            >
                                                                {choice === 'same_conversation'
                                                                    ? t('workflows.recovery.resumeSameConversation')
                                                                    : t('workflows.recovery.freshAgent')}
                                                            </Text>
                                                        </HappierPressable>
                                                    ))}
                                                </View>
                                            )}
                                            <RoundButton
                                                testID={`${testIDPrefix}-submit-replacement`}
                                                size="small"
                                                loading={operationPending}
                                                disabled={!replacementSubmittable}
                                                title={t('workflows.run.retryStep')}
                                                onPress={() => {
                                                    if (!replacementSubmittable) return;
                                                    props.onRetryWithReplacement?.({
                                                        conversation: effectiveReplacementConversation,
                                                        document: replacement.document,
                                                        input: replacement.input,
                                                    });
                                                }}
                                            />
                                        </View>
                                    </SectionContentRow>
                                ) : null}
                            </View>
                        ) : null}
                        {/*
                          * Exactly one of D4's arms is reachable, so the row names that one. Restoring keeps
                          * this Run's completed work; only the reviewed new Run can repeat it.
                          */}
                        {restoreOffered ? (
                            <Item
                                title={t('workflows.workspace.restore')}
                                subtitle={t('workflows.workspace.unavailableRestoreBody')}
                                subtitleTestID={`${testIDPrefix}-workspace-unavailable-body`}
                                showChevron={false}
                                rightElementOutsidePressable
                                rightElement={(
                                    <RoundButton
                                        testID={`${testIDPrefix}-restore-workspace`}
                                        size="small"
                                        display={choiceDisplay('restore')}
                                        loading={operationPending}
                                        disabled={operationPending}
                                        title={t('workflows.workspace.restore')}
                                        onPress={props.onRestoreWorkspace}
                                    />
                                )}
                            />
                        ) : null}
                        {reviewedNewRunOffered ? (
                            <Item
                                title={t('workflows.recovery.startReviewedRun')}
                                subtitle={recovery.workspaceUnavailable
                                    ? t('workflows.workspace.unavailableNewRunBody')
                                    : t('workflows.recovery.repeatedEffectWarning')}
                                subtitleTestID={recovery.workspaceUnavailable ? `${testIDPrefix}-workspace-unavailable-body` : undefined}
                                showChevron={false}
                                rightElementOutsidePressable
                                rightElement={(
                                    <RoundButton
                                        testID={`${testIDPrefix}-start-reviewed-new-run`}
                                        size="small"
                                        display={choiceDisplay('reviewed')}
                                        title={t('workflows.recovery.startReviewedRun')}
                                        onPress={props.onStartReviewedNewRun}
                                    />
                                )}
                            />
                        ) : null}
                        {anotherAgentOffered ? (
                            <Item
                                title={t('workflows.start.runWithAnotherAgent')}
                                subtitle={t('workflows.recovery.repeatedEffectWarning')}
                                showChevron={false}
                                rightElementOutsidePressable
                                rightElement={(
                                    <RoundButton
                                        testID={`${testIDPrefix}-run-another-agent`}
                                        size="small"
                                        display={choiceDisplay('another')}
                                        loading={operationPending}
                                        disabled={operationPending}
                                        title={t('workflows.start.runWithAnotherAgent')}
                                        onPress={props.onRunWithAnotherAgent}
                                    />
                                )}
                            />
                        ) : null}
                        {investigationSubject !== null ? (
                            // Investigate and the card's recovery actions share one row, the leading one first (FIN-DESIGN-ACCEPT-9 P4).
                            <SectionContentRow>
                                <WorkflowRunFailureAgentActions subject={investigationSubject} testIDPrefix={testIDPrefix}
                                    emphasis={paneLead === 'investigate' ? 'primary' : 'secondary'}
                                    actions={recoveryActions} />
                            </SectionContentRow>
                        ) : recoveryActions !== null ? (
                            <SectionContentRow><View style={styles.actions}>{recoveryActions}</View></SectionContentRow>
                        ) : null}
                        {readableFailureDetails === undefined || !showRecoveryCard ? null : (
                            <CountedDisclosureItem
                                testID={`${testIDPrefix}-recovery-what-went-wrong`}
                                title={t('workflows.recovery.whatWentWrong')}
                                showDivider
                            >
                                <WorkflowReviewValue value={readableFailureDetails} contract={resultContract}
                                    testIDPrefix={`${testIDPrefix}-invocation-result`} />
                                {failureDetails === null || typeof failureDetails !== 'object' ? null : (
                                    <Item testID={`${testIDPrefix}-invocation-result-copy`} title={t('common.copy')}
                                        copy={JSON.stringify(failureDetails, null, 2)} showChevron={false} />
                                )}
                            </CountedDisclosureItem>
                        )}
                        {recovery.workspaceUnavailable && !restoreOffered && !reviewedNewRunOffered ? (
                            <SectionContentRow>
                                <Text testID={`${testIDPrefix}-workspace-unavailable-body`} style={styles.provenance}>
                                    {t('workflows.workspace.unavailableBody')}
                                </Text>
                            </SectionContentRow>
                        ) : null}
                        {recovery.waitingForStop ? (
                            <SectionContentRow>
                                <Text testID={`${testIDPrefix}-recovery-waiting-for-stop`} style={styles.provenance}>
                                    {t('workflows.recovery.waitingForStop')}
                                </Text>
                            </SectionContentRow>
                        ) : null}
                    </ItemGroup>
                </ListPresentationProvider></View>
            )}
            {showRecoveryCard || recovery.remainingNotStartedSiblingCount === null
                || recovery.remainingNotStartedSiblingCount === 0 ? null : (
                    <Text testID={`${testIDPrefix}-remaining-not-started`} style={styles.provenance}>
                        {t('workflows.recovery.remainingNotStarted', {
                            count: recovery.remainingNotStartedSiblingCount,
                        })}
                    </Text>
                )}
            {showRecoveryCard || !recovery.waitingForStop ? null : (
                <Text testID={`${testIDPrefix}-recovery-waiting-for-stop`} style={styles.provenance}>
                    {t('workflows.recovery.waitingForStop')}
                </Text>
            )}
            {locatorRepair === null ? props.testFilm ?? null : null}
            {/* A finished Machine setup leads with what it installed; several packages open to their list. */}
            {props.setupOutcome == null ? null : (
                <View testID={`${testIDPrefix}-setup-outcome`}><ListPresentationProvider value="page">
                    <ItemGroup header="none">
                        {props.setupOutcome.packages.length === 1 ? (
                            <Item title={props.setupOutcome.label} titleLines={0} showChevron={false} />
                        ) : (
                            <CountedDisclosureItem title={props.setupOutcome.label}>
                                {props.setupOutcome.packages.map((name) => (
                                    <Item key={name} title={name} showChevron={false} />
                                ))}
                            </CountedDisclosureItem>
                        )}
                    </ItemGroup>
                </ListPresentationProvider></View>
            )}
            {actionStep?.check == null || showRecoveryCard ? null : (
                <View testID={`${testIDPrefix}-invocation-check`}><ListPresentationProvider value="page">
                    <ItemGroup header="none">
                        <Item title={t(actionStep.check.met ? 'workflowSuites.check.matched' : 'workflowSuites.check.notMatched')} titleLines={0} showChevron={false} />
                        <WorkflowCheckAnswers check={actionStep.check} testIDPrefix={testIDPrefix} />
                    </ItemGroup>
                </ListPresentationProvider></View>
            )}
            {reading === undefined || reading.kind === 'series' ? null : (
                <View testID={`${testIDPrefix}-invocation-reading`}><ListPresentationProvider value="page">
                    <ItemGroup header="none">
                        <SectionContentRow>
                            {reading.kind === 'value' ? <>
                                <Text selectable style={styles.readingValue}>{createExperimentNumberFormat(reading.unit).format(reading.value)}</Text>
                                <Text selectable style={styles.provenance}>{`${reading.measure} · ${reading.subject}`}</Text>
                            </> : <Text style={styles.decidedWord}>{describeExperimentReadingProblem({ kind: 'unreadable', reason: reading.reason, wrote: null })}</Text>}
                        </SectionContentRow>
                    </ItemGroup>
                </ListPresentationProvider></View>
            )}
            {props.progress?.reportOutcome?.status === 'kept' || props.progress?.reportOutcome?.status === 'discarded' ? (
                <SectionContentRow>
                    <Text style={styles.provenance}>{t(props.progress.reportOutcome.status === 'kept'
                        ? 'sessionWork.cameBack.notKept.notListed'
                        : 'sessionWork.cameBack.notKept.locked')}</Text>
                </SectionContentRow>
            ) : null}
            {showResult ? (
                // The answer reads as the card it was typed in: the Wait's question heads it and the value
                // sits in the review card's own rows (DESIGN-16 D4, D5). Any other step's own result heads
                // "Result"; "Final output" is the Run's, and only one step carries it.
                <View testID={`${testIDPrefix}-invocation-result`}><ListPresentationProvider value="page">
                    <ItemGroup {...(props.waitPrompt ? {
                        // The question is Markdown here as it was while it waited, so its links still open.
                        title: <View accessibilityRole="header" aria-level={2}>
                            <MarkdownView testID={`${testIDPrefix}-invocation-question`} markdown={props.waitPrompt} textStyle={styles.answeredQuestion} />
                        </View>,
                        accessibilityLabel: stripMarkdown(props.waitPrompt),
                    } : { title: props.waitPrompt ?? t('workflows.input.result') })}
                        // A Wait decided without a value reads as a decided line under its question, not as a field
                        // holding the word (U8 R4 A3, lab `prauto-approved`).
                        {...(visibleResult === undefined ? { surface: 'none' as const } : {})}
                        // The exact structured value stays one Copy away, never printed as JSON: Copy sits in the
                        // region's header (lab run-A_completed), not as a row inside the value (FIN-DESIGN-ACCEPT-2 F6).
                        {...(!resultCopyable ? {} : {
                            action: <IconButton testID={`${testIDPrefix}-invocation-result-copy`} variant="plain" iconName="copy"
                                accessibilityLabel={t('common.copy')} tooltip={t('common.copy')}
                                onPress={() => { void writeClipboard(JSON.stringify(recordedResult, null, 2)); }} />,
                        })}>
                        {visibleResult !== undefined ? (
                            <>
                                <WorkflowReviewValue value={reportText === null ? visibleResult : readReturnedLines(reportText)}
                                    blockKind={props.finalResult != null ? undefined : props.progress?.blockKind}
                                    contract={props.finalResult != null || (reportText !== null && typeof visibleResult !== 'string') ? undefined : resultContract}
                                    testIDPrefix={`${testIDPrefix}-invocation-result`} />
                                {props.resultAction ? <SectionContentRow>{props.resultAction}</SectionContentRow> : null}
                                {answeredBy === null ? null : (
                                    <SectionContentRow testID={`${testIDPrefix}-invocation-answered-by`}>
                                        <Text style={styles.provenance}>{answeredBy}</Text>
                                    </SectionContentRow>
                                )}
                            </>
                        ) : stopped ? (
                            <SectionContentRow testID={`${testIDPrefix}-invocation-unanswered`}>
                                <Text style={styles.provenance}>{t('workflows.run.notAnswered')}</Text>
                            </SectionContentRow>
                        ) : (
                            // A completed Wait with nothing to fill in was continued, not left unanswered: the decision
                            // leads in the label weight, who made it follows.
                            <SectionContentRow testID={`${testIDPrefix}-invocation-continued`}>
                                <View style={styles.decidedLine}>
                                    <Icon name="check" size={ICON_SIZE.sm} color={theme.colors.text.secondary} />
                                    <Text style={styles.decidedWord}>{t('workflows.run.waitContinued')}</Text>
                                    {answeredBy === null ? null : <Text style={styles.provenance}>{answeredBy}</Text>}
                                </View>
                            </SectionContentRow>
                        )}
                    </ItemGroup>
                </ListPresentationProvider></View>
            ) : null}
            {/* What the step returned leads; what it was given follows it (FIN-DESIGN-REVIEW H4). */}
            {visibleInput === undefined && !actionStep?.inputRows.length ? null : (
                // What the step was given reads in the same card anatomy as what it returned.
                <View testID={`${testIDPrefix}-invocation-input`}><ListPresentationProvider value="page" pageInsets={props.insideReviewCard === true ? 'contained' : 'standard'}>
                    <ItemGroup title={t('workflows.input.label')}>
                        {visibleInput === undefined
                            ? <WorkflowResultRows rows={actionStep?.inputRows ?? []} testIDPrefix={`${testIDPrefix}-invocation-input`} />
                            : <WorkflowReviewValue value={visibleInput} contract={undefined} definition={props.definition}
                                testIDPrefix={`${testIDPrefix}-invocation-input`} />}
                    </ItemGroup>
                </ListPresentationProvider></View>
            )}
            {/*
              * The quiet facts in one meta block (DESIGN-17 R1): usage and where the step worked.
              * A settled step's missing usage reads "Not reported" in quiet meta, never a bare dash.
              */}
            {usageLabel === null && !workspaceInformative && technicalLines.length === 0 ? null : (
                <View testID={`${testIDPrefix}-invocation-meta`}><ListPresentationProvider value="page" pageInsets={props.insideReviewCard === true ? 'contained' : 'standard'}>
                    <ItemGroup header="none">
                        {usageLabel === null ? null : (
                            <Item
                                title={t('usage.tokens')}
                                showChevron={false}
                                mode="info"
                                rightElement={(
                                    <Text
                                        testID={`${testIDPrefix}-invocation-usage`}
                                        style={styles.metric}
                                    >
                                        {usageLabel}
                                    </Text>
                                )}
                            />
                        )}
                        {!workspaceInformative || workspace === null ? null : (
                            <Item
                                testID={`${testIDPrefix}-workspace`}
                                title={t('workflows.workspace.title')}
                                subtitle={workspace.displayDirectory}
                                subtitleTestID={`${testIDPrefix}-workspace-path`}
                                subtitleStyle={styles.detailValue}
                                showChevron={false}
                                mode="info"
                                bottomElementInset="text"
                                bottomElement={(
                                    <View style={styles.section}>
                                        {workspace.checkoutRootPath === workspace.directory ? null : (
                                            <Text testID={`${testIDPrefix}-workspace-checkout-root`} style={styles.provenance}>
                                                {t('workflows.workspace.projectCheckout')}: {workspace.displayCheckoutRootPath}
                                            </Text>
                                        )}
                                        {workspace.branchName === null ? null : (
                                            <Text testID={`${testIDPrefix}-workspace-branch`} style={styles.provenance}>
                                                {t('workflows.editor.branch')}: {workspace.branchName}
                                            </Text>
                                        )}
                                        {props.workspaceSourceLabel === null ? null : (
                                            <Text testID={`${testIDPrefix}-workspace-source`} style={styles.provenance}>
                                                {t('workflows.workspace.fromStep', { block: props.workspaceSourceLabel })}
                                            </Text>
                                        )}
                                        {props.onCopyWorkspace === undefined
                                            && (workspace.workspaceRefId === null || props.onOpenWorkspace === undefined) ? null : (
                                                <View style={styles.actions}>
                                                    {props.onCopyWorkspace === undefined ? null : (
                                                        <ToolbarButton
                                                            testID={`${testIDPrefix}-copy-workspace`}
                                                            label={t('files.repositoryTree.actions.copyPath')}
                                                            onPress={() => props.onCopyWorkspace?.(workspace.directory)}
                                                            size="md"
                                                        />
                                                    )}
                                                    {workspace.workspaceRefId === null || props.onOpenWorkspace === undefined ? null : (
                                                        <ToolbarButton
                                                            testID={`${testIDPrefix}-open-workspace`}
                                                            label={t('sessionInfo.openWorkspaceTitle')}
                                                            onPress={() => props.onOpenWorkspace?.(
                                                                workspace.workspaceRefId!,
                                                                workspace.directory,
                                                            )}
                                                            size="md"
                                                        />
                                                    )}
                                                </View>
                                            )}
                                    </View>
                                )}
                            />
                        )}
                        {technicalLines.length === 0 ? null : (
                            <TechnicalDetailsDisclosure
                                testID={`${testIDPrefix}-invocation-technical`}
                                title={t('workflows.run.technicalDetails')}
                                lines={technicalLines}
                            />
                        )}
                    </ItemGroup>
                </ListPresentationProvider></View>
            )}
        </View>
    );
}

/**
 * The card's one line when the step has no recovery choice and what the person can do on this page.
 * Unavailable choices alone establish neither activity nor prior effects.
 */
function resolveNoChoicesLine(
    next: 'stop' | 'run_again' | 'open_workflow' | null,
): string {
    const why = t('workflows.recovery.noChoices');
    const then = next === 'stop' ? t('workflows.recovery.nextStop')
        : next === 'run_again' ? t('workflows.recovery.nextRunAgain')
            : next === 'open_workflow' ? t('workflows.recovery.nextOpenWorkflow') : null;
    return then === null ? why : `${why} ${then}`;
}

/** The operation a Machine setup step's result names (`{ operationId }`), for its Technical details. */
function readSetupOperationId(result: JsonValue | undefined): string | null {
    if (!isRecord(result)) return null;
    const operationId = result.operationId;
    return typeof operationId === 'string' && operationId.length > 0 ? operationId : null;
}
