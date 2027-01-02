import { pendingRequestOccurrenceFacts } from '@happier-dev/session-core/pending';
import { readRecord } from '@happier-dev/protocol/inputs/inputRecords';
import { isEmbedWindowContext } from '@/embed/isEmbedWindowContext';
import * as React from 'react';
import { View } from 'react-native';
import { ToolViewProps } from '../core/_registry';
import { ToolSectionView } from '../../shell/presentation/ToolSectionView';
import { PlanAnswerWords } from '../../shell/presentation/ToolOutcomeStatus';
import { MarkdownView } from '@/components/markdown/MarkdownView';
import { resolvePermissionRequestId } from '../core/resolvePermissionRequestId';
import { useSessionTranscriptSource } from '@/components/sessions/transcript/source/SessionTranscriptSourceContext';
import { useTranscriptKeptAnswer } from '@/components/sessions/transcript/source/waitingAnswers';
import { Modal } from '@/modal';
import { setPendingNavigationLanding } from '@/activity/source/pendingNavigationRuntime';
import { normalizeSessionAddress } from '@/sync/domains/session/sessionAddress';
import { t } from '@/text';
import { Text } from '@/components/ui/text/Text';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { resolvePermissionDisabledMessage } from '@/components/tools/shell/permissions/permissionDisabledMessage';
import { usePendingPromptPrimaryFocus, markTranscriptPromptAnswered } from '@/components/tools/shell/permissions/usePendingPromptPrimaryFocus';
import { toolTextBlock, type ToolDisplayTextProjector } from '../core/toolDisplayTextTypes';
import { ToolFindText, useToolFindState } from '../core/ToolFindText';
import { useTranscriptFindActive } from '@/components/sessions/transcript/find/TranscriptFindContext';
import { PermissionAnswerWaitingNotice } from '@/components/tools/shell/permissions/PermissionAnswerWaitingNotice';
import { PermissionFeedbackInput } from '@/components/tools/shell/permissions/PermissionFeedbackInput';
import { readExitPlanInput } from '@/components/sessions/plans/exitPlanApproval';
import { shouldShowGenericPermissionPromptForRequest } from '@/utils/sessions/permissions/permissionPromptPolicy';
import { alertActionFailure } from '@/utils/errors/alertActionFailure';
import { buildOfferedPlanRevisionAnswer, changedPlanAnswer, declinedPlanAnswer, readOfferedPlanAnswer, readPlanChangeOwnerOnly, readWaitingPlanAnswer, selectOfferedPlanDecline } from '@/components/sessions/plans/offeredPlanAnswer';
import { NativePlanApprovalScope, useNativePlanAnsweredByCard, useScopedNativePlanApproval } from '@/components/sessions/plans/NativePlanApprovalScope';
import { OfferedPlanTasks, savedPlanTasks } from '@/components/sessions/plans/OfferedPlanTasks';
import { PlanTasksNotSent } from '@/components/sessions/plans/PlanTaskSave';
import { canSavePlanTasks } from '@/components/sessions/plans/planTaskSaveState';
import { SleepingComputerNotice } from '@/components/tools/shell/permissions/SleepingComputerNotice';
import { buildSessionPermissionChoiceActionAnswer, isRefusingPermissionChoice, resolveSessionPermissionChoices, selectPrimaryPermissionChoice, type SessionPermissionChoice } from '@/sync/ops/sessionPermissionChoices';
import { PlanCard } from '@/components/sessions/plans/PlanCard';
import type { PlanCardContent, PlanCardModel, PlanCardState, PlanSavedJob } from '@/components/sessions/plans/planCardModel';
import { usePlanStepAgentDraft } from '@/components/sessions/plans/usePlanStepAgents';
import { useSharedSessionTaskItems } from '@/components/sessions/work/sessionWorkTaskItems';
import { usePlanCardContext } from '@/components/sessions/plans/usePlanCardContext';
import { getErrorMessage } from '@/utils/errors/getErrorMessage';
import { resolveActionExecutionErrorMessage } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
import { HappierBodyEdgeContext } from '@happier-dev/plugin-ui/presentation';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { readActionErrorCodeV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import { useSessionSelector } from '@/sync/store/hooks';
import { isSessionAccessOwner } from '@/sync/engine/sessions/normalizeSessionAccessProjection';
import { useMountedPermissionDecision } from '@/components/sessions/composer/sessionPermissionComposer';

function resolvePlan(tool: ToolViewProps['tool']) {
    const input = readExitPlanInput(tool.input);
    return { ...input, plan: input.plan ?? t('tools.exitPlanMode.planMissing') };
}

const nativeTaskStepId = (taskId: string) => `task-${taskId}`;

export const projectExitPlanDisplayText: ToolDisplayTextProjector = (tool) => {
    const { plan, tasks, checks, watchOut } = resolvePlan(tool);
    return [
        ...toolTextBlock('tool-plan', plan, 'markdown'),
        ...(tasks ?? []).flatMap(task => [
            ...toolTextBlock(`tool-plan-task-${task.id}`, task.title),
            ...toolTextBlock(`tool-plan-task-${task.id}:details`, task.details),
            ...toolTextBlock(`tool-plan-task-${task.id}:howTested`, task.howTested
                ? `${t('session.planOutput.howTested')}: ${task.howTested}` : undefined),
        ]),
        ...watchOut.flatMap((line, index) => toolTextBlock(`tool-plan-risk:${index}`, line)),
        ...checks.flatMap((check, index) => [
            ...toolTextBlock(`tool-plan-check-${index}`, check.name),
            ...toolTextBlock(`tool-plan-check-${index}:measure`, check.measure),
        ]),
    ];
};

export const ExitPlanToolView = React.memo<ToolViewProps>((props) => {
    const permissionId = resolvePermissionRequestId(props.tool);
    const request = permissionId && props.executionRun === undefined
        ? { ...props.tool.permission, id: permissionId } : null;
    return <NativePlanApprovalScope toolName={props.tool.name} request={request} input={props.tool.input}>
        <ExitPlanToolBody {...props} />
    </NativePlanApprovalScope>;
});

/** The plan where the person is asked: the prompt's frame holds the card's title, body and answers. */
export function ExitPlanPrompt({ renderFrame, ...props }: ToolViewProps & Pick<React.ComponentProps<typeof PlanCard>, 'renderFrame'>) {
    return <ExitPlanToolBody {...props} renderFrame={renderFrame} />;
}

function ExitPlanToolBody({ renderFrame, ...props }: ToolViewProps & Pick<React.ComponentProps<typeof PlanCard>, 'renderFrame'>) {
    const { messageId } = props;
    const find = useToolFindState(messageId);
    const findActive = useTranscriptFindActive();
    const card = useNativePlanCardModel(props);
    const permission = card.completion && props.tool.permission ? { ...props.tool.permission, ...card.completion } : props.tool.permission;
    const planAnswer = renderFrame === undefined && props.detailLevel !== 'full' ? readOfferedPlanAnswer({ ...props.tool, permission }) : null;
    const plan = (
        <PlanCard
            key={card.offerKey}
            model={card.model}
            framed={renderFrame !== undefined}
            folded={card.folded && renderFrame === undefined && props.detailLevel !== 'full'}
            answered={planAnswer && permission ? { started: planAnswer.glyph === 'check',
                words: <PlanAnswerWords permission={permission} serverId={props.serverId} planAnswer={planAnswer} /> } : undefined}
            renderFrame={renderFrame}
            primaryControlRef={card.primaryAnswerRef}
            renderText={text => <MarkdownView profile="document" markdown={text} findActive={findActive}
                findSourceRanges={find.ranges('tool-plan')} agentTexMath />}
            renderField={(id, text, textProps) => <ToolFindText {...textProps} messageId={messageId} blockId={`tool-plan-${id}`} text={text} />}
            tasks={card.tasks}
            savedJob={card.savedJob}
            saved={card.saved}
            supplement={card.supplement}
            settlementNotice={card.settlementNotice}
        />
    );
    return renderFrame ? plan : <ToolSectionView>{plan}</ToolSectionView>;
}

function answerOffered(choice: SessionPermissionChoice, feedback?: string) {
    const { nativeChoice } = buildSessionPermissionChoiceActionAnswer(choice, feedback);
    return { ...choice.response, ...(nativeChoice ? { nativeChoice } : {}) };
}

function useNativePlanCardModel({ tool, sessionId, messageId, interaction, executionRun }: ToolViewProps): Readonly<{
    model: PlanCardModel;
    offerKey?: string;
    completion?: NonNullable<ReturnType<typeof useScopedNativePlanApproval>>['completion'];
    /** Answered: the transcript names the plan in one line. */
    folded: boolean;
    primaryAnswerRef: ReturnType<typeof usePendingPromptPrimaryFocus>;
    tasks: React.ReactNode;
    saved: ReturnType<typeof savedPlanTasks>;
    savedJob: PlanSavedJob | undefined;
    supplement: React.ReactNode;
    settlementNotice: React.ReactNode;
}> {
    const source = useSessionTranscriptSource();
    const { plan, tasks, checks, watchOut } = resolvePlan(tool);

    const sourceInteraction = source.useInteraction();
    const permissionRequestId = resolvePermissionRequestId(tool);
    const sessionRequestId = executionRun === undefined ? permissionRequestId : null;
    const approval = useScopedNativePlanApproval(sessionRequestId);
    const activeRequest = approval?.activeRequest ?? null;
    const runRespond = executionRun?.respond;
    const runAnswerPending = permissionRequestId !== null && executionRun?.pendingRequestIds.has(permissionRequestId) === true;
    const actions = source.actions;
    const [isApproving, setIsApproving] = React.useState(false);
    const [isRejecting, setIsRejecting] = React.useState(false);
    const [isResponded, setIsResponded] = React.useState(false);
    const [isRequestingChanges, setIsRequestingChanges] = React.useState(false);
    const [changeRequestText, setChangeRequestText] = React.useState('');

    const isRunning = tool.state === 'running';
    // Approving a plan also sets how the agent goes on and writes its Tasks (`requestWaitsForMachine`).
    const waitsForMachine = sourceInteraction.machineOffline === true;
    const canApprovePermissions = !isEmbedWindowContext() && interaction?.canApprovePermissions !== false
        && (executionRun === undefined
            ? actions !== null && sourceInteraction.canApprovePermissions && !waitsForMachine
            : runRespond !== undefined);
    const answersSessionPlanHere = useNativePlanAnsweredByCard(sessionRequestId);
    const answersHere = executionRun !== undefined || answersSessionPlanHere || !shouldShowGenericPermissionPromptForRequest({ toolName: tool.name,
        requestKind: tool.permission?.kind ?? activeRequest?.kind });
    const completion = approval?.completion;
    const permissionStatus = completion?.status ?? tool.permission?.status;
    const turnId = approval?.occurrence.turnId ?? tool.permission?.turnId;
    const requestCreatedAt = approval?.occurrence.createdAt;
    const accountId = source.useAuthorship().viewerScope?.accountId;
    const occurrenceFacts = React.useMemo(() => ({ ...pendingRequestOccurrenceFacts({ turnId, createdAt: requestCreatedAt }),
        accountId }), [accountId, requestCreatedAt, turnId]);
    const { waitingAnswer, unsentAnswer } = useTranscriptKeptAnswer(source, permissionRequestId && executionRun === undefined
        ? { id: permissionRequestId, turnId: tool.permission?.turnId ?? turnId,
            createdAt: tool.permission?.requestCreatedAt ?? requestCreatedAt } : null, isRunning);
    const canInteract = answersHere && isRunning && !isResponded && canApprovePermissions
        && (!permissionStatus || permissionStatus === 'pending')
        && (executionRun === undefined
            ? approval !== null && approval.state.status !== 'overtaken' && approval.state.status !== 'started'
                && !approval.taskStartApproved && !waitingAnswer && sessionId === source.sessionId && activeRequest !== null
            : permissionRequestId !== null && !runAnswerPending);
    const taskSave = approval?.taskSave ?? null;
    const outsideEntry = useSharedSessionTaskItems(taskSave?.account?.scope, source.sessionId)?.outsideEntry;
    const stepAgents = usePlanStepAgentDraft({
        tasks: tasks ?? undefined, taskSave, serverId: source.serverId, sessionId: source.sessionId, editable: Boolean(canInteract),
        version: approval ? [approval.occurrence.id, occurrenceFacts.requestCreatedAt] : undefined, stepIdOf: nativeTaskStepId,
    });
    const { draftTasks, assignments } = stepAgents;
    const answersHeld = source.useAnswersHeld?.(Boolean(canInteract) && executionRun === undefined) === true;
    const currentRequest = React.useRef(activeRequest);
    currentRequest.current = canInteract ? activeRequest : null;
    // Start and decline press the Agent's own offered answers. A lasting grant is no answer to a plan.
    const nativeChoices = activeRequest?.nativeChoices ?? tool.permission?.nativeChoices;
    const nativeChoiceAvailability = activeRequest?.nativeChoiceAvailability ?? tool.permission?.nativeChoiceAvailability;
    const offered = React.useMemo(() => {
        if (nativeChoices === undefined) return null;
        const choices = resolveSessionPermissionChoices({ toolName: tool.name, toolInput: tool.input, nativeChoices,
            nativeChoiceAvailability });
        const refusals = choices.filter(choice => choice.availability?.allowed !== false && isRefusingPermissionChoice(choice));
        const start = selectPrimaryPermissionChoice(choices);
        return {
            start: choices.find(choice => choice.id === start),
            decline: selectOfferedPlanDecline(refusals) ?? refusals[0],
        };
    }, [nativeChoices, tool.input, tool.name, nativeChoiceAvailability]);
    const takesFeedback = offered === null ? executionRun === undefined : offered.decline?.allowsFeedback === true;
    const { incomplete, changes: changesFrom } = readRecord(tool.input);
    const ownsSession = useSessionSelector(source.sessionId, source.serverId, session => session !== null && isSessionAccessOwner(session.access, session.accessLevel));
    // Where a change goes to the Agent as a message, only the Session's owner can ask for one.
    const takesChanges = takesFeedback && (changesFrom !== 'session_owner' || ownsSession || runRespond !== undefined);
    const sleepingComputer = source.useSleepingComputer?.(Boolean(canInteract) && executionRun === undefined) ?? null;
    const { mountedComposer, redirectTarget, hasRedirectDraft, redirectsDraft } = useMountedPermissionDecision(
        executionRun === undefined && source.kind === 'app' ? sessionId : null,
        canInteract && !answersHeld && permissionRequestId && turnId ? { requestId: permissionRequestId, turnId } : null,
    );
    const declineOnly = hasRedirectDraft && !redirectsDraft;
    const hasLivePlanRequest = React.useCallback(() => executionRun !== undefined
        ? permissionRequestId !== null && !executionRun.pendingRequestIds.has(permissionRequestId)
        : activeRequest !== null && currentRequest.current === activeRequest, [activeRequest, executionRun, permissionRequestId]);
    const respondToRunPlan = React.useCallback(async (approved: boolean, choice?: SessionPermissionChoice, feedback?: string): Promise<boolean> => {
        if (!runRespond || permissionRequestId === null) return false;
        const { nativeChoice } = choice ? buildSessionPermissionChoiceActionAnswer(choice, feedback) : {};
        if (choice && !nativeChoice) return false;
        try {
            await runRespond(nativeChoice ? { requestId: permissionRequestId, nativeChoice } : { requestId: permissionRequestId, approved });
            setIsResponded(true);
            return true;
        } catch (error) {
            Modal.alert(t('common.error'), resolveActionExecutionErrorMessage(error, t('common.requestFailed')));
            return false;
        }
    }, [permissionRequestId, runRespond]);
    const disabledReason = interaction?.permissionDisabledReason
        ?? (executionRun === undefined ? sourceInteraction.permissionDisabledReason ?? (waitsForMachine ? 'machineAway' : undefined) : undefined);
    const disabledMessage = executionRun !== undefined && disabledReason === undefined
        ? undefined
        : resolvePermissionDisabledMessage(disabledReason);
    const primaryAnswerRef = usePendingPromptPrimaryFocus(permissionRequestId,
        Boolean(canInteract) && !answersHeld && !isApproving && !isRejecting && !isRequestingChanges, messageId, occurrenceFacts);
    const handleApprove = React.useCallback(async (mode?: 'default' | 'acceptEdits' | 'bypassPermissions' | 'plan', opts?: { updatedPermissions?: unknown }) => {
        if (isApproving || isRejecting || !canInteract || !hasLivePlanRequest() || (offered && !offered.start)) return;
        setIsApproving(true);
        try {
            if (runRespond) {
                await respondToRunPlan(true, offered?.start);
                return;
            }
            if (!approval || !sessionId || !actions) return;
            const permissionId = approval.occurrence.id;
            const start = async () => {
                const outcome = await actions.respondToPermission({
                    id: permissionId, ...(offered?.start ? answerOffered(offered.start) : { approved: true }),
                    ...(turnId ? { turnId } : {}),
                    ...(requestCreatedAt == null ? {} : { requestCreatedAt }),
                    ...(mode !== undefined ? { mode } : {}),
                    ...(opts?.updatedPermissions !== undefined ? { updatedPermissions: opts.updatedPermissions } : {}),
                });
                markTranscriptPromptAnswered(source, permissionId, occurrenceFacts);
                setIsResponded(outcome !== 'waiting');
                return outcome;
            };
            await approval.start(start, draftTasks, assignments);
        } catch (error) {
            console.error('Failed to approve plan:', error);
        } finally {
            setIsApproving(false);
        }
    }, [actions, source, sessionId, canInteract, hasLivePlanRequest, isApproving, isRejecting, turnId, requestCreatedAt, approval, occurrenceFacts, offered, draftTasks, assignments, runRespond, respondToRunPlan]);

    const handleApproveOptions = React.useCallback(() => {
        if (!canInteract || isApproving || isRejecting || !hasLivePlanRequest()) return;

        const suggestionsRaw = tool.permission?.suggestions;
        const suggestionList = Array.isArray(suggestionsRaw) ? suggestionsRaw : [];

        type SetModeSuggestion = Readonly<{
            type: 'setMode';
            mode: string;
            destination: 'session';
        }>;

        const isSetModeSuggestion = (value: unknown): value is SetModeSuggestion => {
            if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
            const rec = value as Record<string, unknown>;
            return (
                rec.type === 'setMode' &&
                typeof rec.mode === 'string' &&
                rec.destination === 'session'
            );
        };

        const setModeSuggestions = suggestionList.filter(isSetModeSuggestion);
        const suggestionByMode = new Map<string, SetModeSuggestion>();
        for (const suggestion of setModeSuggestions) {
            // Prefer first suggestion for a given mode to preserve provider ordering.
            if (!suggestionByMode.has(suggestion.mode)) {
                suggestionByMode.set(suggestion.mode, suggestion);
            }
        }

        const labelForMode = (mode: string): string => {
            if (mode === 'default') return t('agentInput.permissionMode.default');
            if (mode === 'acceptEdits') return t('agentInput.permissionMode.acceptEdits');
            if (mode === 'bypassPermissions') return t('agentInput.permissionMode.badgeBypassAllPermissions');
            return mode;
        };

        const standardModes = new Set(['default', 'acceptEdits', 'bypassPermissions']);
        const extraSetModeSuggestions = setModeSuggestions.filter((s) => !standardModes.has(s.mode));

        Modal.alert(t('tools.exitPlanMode.approve'), undefined, [
            ...extraSetModeSuggestions.map((suggestion) => ({
                text: `${t('tools.exitPlanMode.approve')} (${labelForMode(suggestion.mode)})`,
                onPress: () => handleApprove(undefined, { updatedPermissions: [suggestion] }),
            })),
            {
                text: `${t('tools.exitPlanMode.approve')} (${t('agentInput.permissionMode.default')})`,
                onPress: () => handleApprove('default', { updatedPermissions: [suggestionByMode.get('default') ?? { type: 'setMode', mode: 'default', destination: 'session' }] }),
            },
            {
                text: `${t('tools.exitPlanMode.approve')} (${t('agentInput.permissionMode.acceptEdits')})`,
                onPress: () => handleApprove('acceptEdits', { updatedPermissions: [suggestionByMode.get('acceptEdits') ?? { type: 'setMode', mode: 'acceptEdits', destination: 'session' }] }),
            },
            {
                text: `${t('tools.exitPlanMode.approve')} (${t('agentInput.permissionMode.badgeBypassAllPermissions')})`,
                onPress: () => handleApprove('bypassPermissions', { updatedPermissions: [suggestionByMode.get('bypassPermissions') ?? { type: 'setMode', mode: 'bypassPermissions', destination: 'session' }] }),
                style: 'destructive',
            },
            {
                text: t('common.cancel'),
                style: 'cancel',
            },
        ]);
    }, [canInteract, hasLivePlanRequest, isApproving, isRejecting, handleApprove, tool.permission?.suggestions]);

    const handleReject = React.useCallback(async () => {
        if (isApproving || isRejecting || !canInteract || !hasLivePlanRequest() || (offered && !offered.decline)) return;
        if (redirectTarget && redirectsDraft) {
            mountedComposer?.redirect([redirectTarget]);
            return;
        }
        setIsRejecting(true);
        try {
            if (runRespond) {
                await respondToRunPlan(false, offered?.decline, takesFeedback ? declinedPlanAnswer() : undefined);
                return;
            }
            if (!approval || !sessionId || !actions) return;
            const permissionId = approval.occurrence.id;
            await approval.decline(async () => {
                const outcome = await actions.respondToPermission({
                    id: permissionId, ...(offered?.decline ? answerOffered(offered.decline, takesFeedback ? declinedPlanAnswer() : undefined)
                        : { approved: false, reason: declinedPlanAnswer() }), ...(turnId ? { turnId } : {}),
                    ...(requestCreatedAt == null ? {} : { requestCreatedAt }),
                });
                markTranscriptPromptAnswered(source, permissionId, occurrenceFacts);
                setIsResponded(outcome !== 'waiting');
                return outcome;
            });
        } catch (error) {
            console.error('Failed to reject plan:', error);
        } finally {
            setIsRejecting(false);
        }
    }, [actions, source, sessionId, canInteract, hasLivePlanRequest, isApproving, isRejecting,
        redirectTarget, redirectsDraft, mountedComposer, turnId, requestCreatedAt, occurrenceFacts, approval, offered, takesFeedback, runRespond, respondToRunPlan]);

    const handleRequestChanges = React.useCallback(() => {
        if (!canInteract || isApproving || isRejecting || !hasLivePlanRequest()) return;
        setIsRequestingChanges(true);
    }, [canInteract, hasLivePlanRequest, isApproving, isRejecting]);

    const handleCancelRequestChanges = React.useCallback(() => {
        if (isApproving || isRejecting) return;
        setIsRequestingChanges(false);
        setChangeRequestText('');
    }, [isApproving, isRejecting]);

    const sendRevision = React.useCallback(async (reason: string): Promise<boolean> => {
        if (isApproving || isRejecting || !canInteract || !hasLivePlanRequest() || !takesChanges) return false;

        const trimmed = reason.trim();
        if (!trimmed) {
            Modal.alert(t('common.error'), t('tools.exitPlanMode.requestChangesEmpty'));
            return false;
        }

        setIsRejecting(true);
        try {
            if (runRespond) return await respondToRunPlan(false, offered?.decline, trimmed);
            if (!approval || !sessionId || !actions) return false;
            const permissionId = approval.occurrence.id;
            return await approval.decline(async () => {
                const outcome = await actions.respondToPermission({
                    id: permissionId, ...buildOfferedPlanRevisionAnswer(offered?.decline, trimmed), ...(turnId ? { turnId } : {}),
                    ...(requestCreatedAt == null ? {} : { requestCreatedAt }),
                });
                markTranscriptPromptAnswered(source, permissionId, occurrenceFacts);
                setIsResponded(outcome !== 'waiting');
                return outcome;
            });
        } catch (error) {
            const refusal = readPlanChangeOwnerOnly(error);
            if (refusal) {
                alertActionFailure({ reason: t('tools.exitPlanMode.planChangeOwnerOnly'), code: refusal.code ?? null,
                    failureCause: refusal.failureCause, requestId: refusal.requestId });
            } else {
                console.error('Failed to request plan changes:', error);
                Modal.alert(t('common.error'), t('tools.exitPlanMode.requestChangesFailed'));
            }
            return false;
        } finally {
            setIsRejecting(false);
        }
    }, [actions, source, sessionId, canInteract, hasLivePlanRequest, isApproving, isRejecting, turnId, requestCreatedAt, occurrenceFacts, approval, offered, takesChanges, runRespond, respondToRunPlan]);

    const content: PlanCardContent = {
        text: plan,
        steps: stepAgents.decorate((tasks ?? []).map(task => ({
            id: nativeTaskStepId(task.id), title: task.title, detail: task.details, howTested: task.howTested ?? '',
            blockedBy: task.blockedBy?.map(nativeTaskStepId), parts: task.parts,
        }))),
        checks: checks.map((check, index) => ({ id: `check-${index}`, name: check.name, measure: check.measure })),
        groups: [],
        watchOut,
    };
    const edit = (next: PlanCardContent) => {
        const { changes: _hostFact, ...original } = readRecord(tool.input);
        const originalTasks = new Map((draftTasks ?? []).map(task => [nativeTaskStepId(task.id), task]));
        const originalChecks = new Map(checks.map((check, index) => [`check-${index}`, check]));
        const nextTasks = next.steps.map(step => {
            const task = originalTasks.get(step.id);
            return { ...task, id: task?.id ?? step.id, title: step.title, details: step.detail, howTested: step.howTested?.trim() || undefined };
        });
        const nextChecks = next.checks.map(check => ({
            ...originalChecks.get(check.id), name: check.name, measure: check.measure,
        }));
        return sendRevision(changedPlanAnswer(tool.name, {
            ...original,
            plan: next.text,
            ...(tasks || nextTasks.length ? { tasks: nextTasks } : {}),
            ...(checks.length || nextChecks.length ? { checks: nextChecks } : {}),
            ...(watchOut.length || next.watchOut.length ? { watchOut: next.watchOut } : {}),
        }));
    };
    const context = usePlanCardContext(source.kind === 'app' ? source.sessionId : null, source.serverId, Boolean(canInteract));
    const attempt = approval?.state;
    const overtaken = attempt?.status === 'overtaken';
    const notSentWords = attempt?.status === 'not_sent' ? getErrorMessage(attempt.error) : '';
    const showAnswer = isResponded || tool.state === 'completed';
    const keptAnswer = waitingAnswer ?? unsentAnswer;
    // Without the offered answers a choice's id doesn't say which one it was.
    const keptChoice = keptAnswer && keptAnswer !== 'loading' && !(keptAnswer.nativeChoice && !offered)
        ? readWaitingPlanAnswer(keptAnswer, offered?.start) : null;
    const queued = waitingAnswer && keptChoice ? keptChoice === 'start' : attempt?.status === 'queued';
    const replacement = approval?.currentRequestId;
    const address = replacement ? normalizeSessionAddress(source.serverId, source.sessionId) : null;
    const state: PlanCardState = overtaken && (!completion || completion.status === 'canceled')
        ? replacement ? {
            kind: 'overtaken',
            onOpenCurrent: address ? () => setPendingNavigationLanding(address, replacement) : undefined,
        } : { kind: 'closed' }
        : approval?.taskStartApproved ? { kind: 'started' }
        : queued ? { kind: 'queued' }
        : permissionStatus === 'denied' || permissionStatus === 'canceled' ? { kind: 'closed' }
        : permissionStatus === 'approved' ? { kind: 'started' }
        : showAnswer ? { kind: 'delivered' }
        : attempt?.status === 'started' ? { kind: 'started' }
        : isApproving || isRejecting || runAnswerPending || attempt?.status === 'sending' ? { kind: 'sending', starts: !isRejecting }
        : attempt?.status === 'unconfirmed' ? { kind: 'notSent', reason: t('errors.permissionAnswerUnconfirmed') }
        : attempt?.status === 'not_sent' ? { kind: 'notSent', reason: readPlanChangeOwnerOnly(attempt.error) ? t('tools.exitPlanMode.planChangeOwnerOnly')
            // Without a sentence of its own, the refusal is only a code.
            : notSentWords === readActionErrorCodeV1(attempt.error)
                ? resolveActionExecutionErrorMessage(attempt.error, t('common.requestFailed'), { closedCodesOnly: true }) : notSentWords }
        : approval?.offerGone ? { kind: 'changed' }
        : canInteract ? { kind: 'waiting' }
        : { kind: 'readOnly', reason: answersHere && isRunning && !canApprovePermissions ? disabledMessage : undefined };
    const hasDecision = Boolean(canInteract) && !isRequestingChanges;
    const busy = isApproving || isRejecting || answersHeld;
    return {
        offerKey: approval?.offerKey, primaryAnswerRef, completion,
        folded: state.kind === 'started' || state.kind === 'closed',
        model: {
            ...context, outsideEntry, content, state, renderStepAgentPicker: stepAgents.renderPicker, startHeld: approval?.startHeld, answersHeld,
            taskSaveNews: Boolean(taskSave && taskSave.state.kind !== 'unsaved'),
            onStart: hasDecision && taskSave?.hasWorkToStart !== false && (offered === null || offered.start) ? () => handleApprove() : undefined,
            onDecline: hasDecision && (offered === null || offered.decline) ? handleReject : undefined,
            // A plan that isn't here whole can't be sent back as the whole changed plan.
            onEdit: hasDecision && takesChanges && incomplete === undefined ? edit : undefined,
            onSave: hasDecision && taskSave && canSavePlanTasks(taskSave.state) ? () => {
                if (hasLivePlanRequest()) void taskSave.save(undefined, draftTasks, assignments);
            } : undefined,
        },
        // Tasks that were never saved don't come from a plan that was replaced.
        tasks: taskSave && tasks && (!overtaken || taskSave.state.kind === 'saved')
            ? <OfferedPlanTasks save={taskSave} titles={tasks.map(task => task.title)} fromEarlierPlan={overtaken && state.kind !== 'started'} onSaveAsNew={hasDecision ? async () => {
                if (hasLivePlanRequest()) await taskSave.saveAsNew(undefined, draftTasks, assignments);
            } : null} /> : null,
        savedJob: approval?.savedJob && (sourceInteraction.canSendMessages && interaction?.canSendMessages !== false
            ? approval.savedJob : { ...approval.savedJob, issueRead: undefined }),
        saved: hasDecision ? savedPlanTasks(taskSave) : undefined,
        settlementNotice: approval?.retryTaskLinks ? <PlanTasksNotSent {...approval.retryTaskLinks} /> : null,
        supplement: <>
            {hasDecision && incomplete !== undefined ? <HappierBodyEdgeContext.Provider value>
                <SurfaceStateCard testID="exit-plan.beginning-only" kind="empty" size="line" iconName="warning-circle" accessibilitySemantics="status"
                    title={takesChanges ? `${t('session.planOutput.beginningOnly')} ${t('session.planOutput.beginningOnlyAsk')}` : t('session.planOutput.beginningOnly')} />
            </HappierBodyEdgeContext.Provider> : null}
            {sleepingComputer ? <SleepingComputerNotice computer={sleepingComputer} testIDPrefix="exit-plan" /> : null}
            {answersHere && keptAnswer ? <PermissionAnswerWaitingNotice testIDPrefix="exit-plan"
                loading={keptAnswer === 'loading'}
                notSent={!unsentAnswer ? undefined : tool.permission?.status === 'canceled' ? 'ended' : 'overtaken'}
                answer={keptChoice ? t(keptChoice === 'start' ? 'tools.exitPlanMode.approve'
                    : keptChoice === 'change' ? 'tools.exitPlanMode.requestChanges' : 'session.planOutput.decline') : undefined} /> : null}
            {canInteract && isRequestingChanges && !mountedComposer ? (
                <View>
                    <PermissionFeedbackInput
                        testID="exit-plan-request-changes-input"
                        value={changeRequestText}
                        onChangeText={setChangeRequestText}
                        placeholder={t('tools.exitPlanMode.requestChangesPlaceholder')}
                        editable={!busy}
                    />
                    <RoundButton testID="exit-plan-request-changes-cancel" size="small" display="ghost"
                        title={t('common.cancel')} onPress={handleCancelRequestChanges} disabled={busy} />
                    <RoundButton testID="exit-plan-request-changes-send" size="small"
                        title={t('tools.exitPlanMode.requestChangesSend')} onPress={() => sendRevision(changeRequestText)}
                        loading={isRejecting} disabled={busy} />
                </View>
            ) : hasDecision ? (
                <View>
                    {!mountedComposer && takesChanges ? <RoundButton testID="exit-plan-request-changes" size="small" display="ghost"
                        title={t('tools.exitPlanMode.requestChanges')} onPress={handleRequestChanges} disabled={busy} /> : null}
                    {executionRun !== undefined || offered || taskSave?.hasWorkToStart === false ? null : <RoundButton testID="exit-plan-approve-menu" size="small" display="ghost"
                        title={t('tools.exitPlanMode.approve')} trailing={<Text>⌄</Text>}
                        onPress={handleApproveOptions} disabled={busy} />}
                    {declineOnly ? <Text>{t('agentInput.permissionRedirect.declineOnly')}</Text> : null}
                </View>
            ) : null}
        </>,
    };
}
