import * as React from 'react';
import { useEventCallback } from '@/hooks/ui/useEventCallback';
import { readWorkflowReviewCompositionInputs, takeWorkflowReviewDirectory } from '@/components/workflows/run/WorkflowReviewCompositionControl';
import { useCurrentUiContextLocalCommands } from '@/components/appShell/currentUiContext/CurrentUiContextCommands';
import { View } from 'react-native';
import type { JsonValue} from '@happier-dev/protocol/json/strictJsonValue';
import type { RoleOverrideV1 } from '@happier-dev/protocol/prompts/roles/rolesV1';
import type { ManagedAcquireRunStartV1 } from '@happier-dev/protocol/machines/managed/agentStartV1';
import type { WorkflowProjectTargetV1 } from '@happier-dev/protocol/workflows/workflowWorkspaceV1';
import type { SessionManagedCreationV1 } from '@happier-dev/protocol/sessions/creation/sessionCreationCorrespondenceV1';
import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { createWorkflowRunActionChip } from '@/components/sessions/agentInput/sessionActions/createWorkflowRunActionChip';
import { WorkflowStartPicker, type WorkflowStartSelection } from '@/components/workflows/run/WorkflowStartPicker';
import { readRepositoryWorkflowCheckout } from '@/components/workflows/run/repositoryWorkflowRuns';
import { WorkflowRunComposer, type WorkflowRunComposerProps } from '@/components/workflows/run/WorkflowRunComposer';
import { findWorkflowMainInput } from '@/components/workflows/presentation/workflowBuiltinInputPresentation';
import { readWorkflowRunStartForNewComputer, useWorkflowRunNowController, withWorkflowStartVisibility } from '@/components/workflows/run/useWorkflowRunNowController';
import type { AgentInputExtraActionChip } from '@/components/sessions/agentInput/agentInputContracts';
import { Icon } from '@/components/ui/icons/Icon';
import { randomUUID } from '@/platform/randomUUID';
import { t } from '@/text';
import { useActiveServerAccountScope, useWorkspaceRefsSelector } from '@/sync/domains/state/storage';
import { resolveWorkflowProjectWorkspaceRefId, type WorkflowAuthoringTarget } from '@/sync/domains/workflows/workflowProjectTarget';
import { captureActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { createWorkflowRunRoute } from '@/sync/domains/workflows/workflowRunRoute';
import { useMachinePresenceSummary } from '@/sync/domains/machines/reachability/useMachinePresenceSummary';
import { useFeatureDecision } from '@/hooks/server/useFeatureDecision';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import type { NewSessionSimplePanelProps } from '../components/NewSessionSimplePanel';
import { sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import { managedMachineCreationIntent, type ManagedMachineAcquisitionDraft, type ManagedMachineSelectionDraft } from '@/sync/domains/state/newSessionManagedMachineDraft';
import { useActionApprovalContinuation } from '@/components/approvals/useActionApprovalContinuation';
import { useMountedRef } from '@/hooks/ui/useMountedRef';
import { managedCreationThrownFailure, runManagedMachineCreation, settleEarlierManagedCreation, type ManagedMachineCreationProgress } from '@/components/settings/machines/managed/managedMachineCreation';
import { createFrontDoorActionExecute } from '@/sync/ops/actions/frontDoorRuntimeActionExecutor';
import { runNewManagedWorkflowCreation, type AcceptedManagedWorkflowCreation } from '../modules/newManagedWorkflowCreation';
import { confirmManagedMachineDeleteReview, presentDeletedManagedMachine } from '@/components/settings/machines/managed/managedMachineDeleteReview';
import type { NewSessionManagedMachineDraftModel } from './newSessionScreenModelTypes';
import { presentNewSessionManagedRun } from './screenModel/newSessionManagedRun';
import { withManagedMachineCreationScope } from '../components/machineSelection/ManagedMachineSelectionOffers';
import { NewSessionManagedRunSlot } from '../components/NewSessionManagedRunSlot';
import { serverAccountScopeKeySuffix } from '@/sync/domains/scope/serverAccountScope';
import { HappierPressable } from '@happier-dev/plugin-ui/presentation';
import { useComposerTextSource, useComposerTextValue, type ComposerTextSource } from '@/components/sessions/agentInput/composerTextStore';

type ManagedWorkflowAttempt = {
    workflow: WorkflowStartSelection;
    draft: ManagedMachineSelectionDraft;
    acquisition: ManagedMachineAcquisitionDraft;
    accepted?: AcceptedManagedWorkflowCreation;
    /** What the Home was asked to start on that computer, also with this page closed. */
    run?: ManagedAcquireRunStartV1;
};

/**
 * Renders the workflow composer with the live prompt. Only this leaf follows the text, so a keystroke
 * re-renders the selected workflow's composer and not the New composer card around it.
 */
function WorkflowPromptLeaf(props: Readonly<{ source: ComposerTextSource; render: (prompt: string) => React.ReactElement }>) {
    return props.render(useComposerTextValue(props.source));
}

/** New's workflow selection lives at its composer leaf, alongside the existing prompt store. */
export function useNewSessionWorkflowStart(params: Readonly<{
    panelProps: NewSessionSimplePanelProps; prompt: string | ComposerTextSource; surfaceGroup?: WorkflowRunComposerProps['surfaceGroup'];
    /** The card's own composer facts (its status line, side inset and width) that the workflow composer keeps. */
    host?: Pick<WorkflowRunComposerProps, 'connectionStatus' | 'contentPaddingHorizontal' | 'maxWidthCap'>;
}>) {
    const { panelProps: props } = params;
    const promptSource = useComposerTextSource(params.prompt);
    const router = useRouter();
    const runNow = useWorkflowRunNowController();
    const { clearRefusal } = runNow;
    const scope = useActiveServerAccountScope();
    const targetIsCurrent = scope !== null && (!props.targetServerId
        || areServerProfileIdentifiersEquivalent(scope.serverId, props.targetServerId));
    const workspaceRefId = useWorkspaceRefsSelector(refs => targetIsCurrent && props.selectedMachineId && props.selectedPath
        ? resolveWorkflowProjectWorkspaceRefId({ machineId: props.selectedMachineId, directory: props.selectedPath,
            serverId: scope?.serverId, workspaceRefs: refs }) : undefined);
    const repositoryProject = React.useMemo(() => targetIsCurrent && !props.managedMachineDraft?.selection && props.selectedMachineId && props.selectedPath
        ? { machineId: props.selectedMachineId, directory: props.selectedPath, ...(workspaceRefId ? { workspaceRefId } : {}) }
        : null, [props.managedMachineDraft?.selection, props.selectedMachineId, props.selectedPath, targetIsCurrent, workspaceRefId]);
    const mounted = useMountedRef();
    const latestProps = React.useRef(props);
    latestProps.current = props;
    const managedAttempt = React.useRef<ManagedWorkflowAttempt | null>(null);
    const managedAbort = React.useRef<AbortController | null>(null);
    /** The person's Cancel of the creation in flight. */
    const managedCancel = React.useRef<AbortController | null>(null);
    const [managedBusy, setManagedBusy] = React.useState<'preparing' | 'creating' | null>(null);
    const [managedState, setManagedState] = React.useState<Readonly<{ attempt: ManagedWorkflowAttempt; progress: ManagedMachineCreationProgress }> | null>(null);
    const managedApproval = useActionApprovalContinuation({ scopeKey: `new-workflow:${scope ? serverAccountScopeKeySuffix(scope) : 'unbound'}`,
        serverId: scope?.serverId ?? '', onExecuted: () => {} });
    React.useEffect(() => () => managedAbort.current?.abort(), []);
    const retireManagedAttempt = React.useCallback(() => {
        managedAbort.current?.abort();
        managedAbort.current = null;
        managedCancel.current = null;
        managedAttempt.current = null;
        setManagedState(null);
        setManagedBusy(null);
    }, []);
    const workflowEnabled = useFeatureDecision('workflows', props.targetServerId
        ? { scopeKind: 'spawn', serverId: props.targetServerId } : { scopeKind: 'runtime' })?.state === 'enabled';
    const [selected, setSelection] = React.useState<Readonly<{
        value: WorkflowStartSelection;
        lifetime: ReturnType<typeof captureActiveServerAccountScopeLifetime>;
    }> | null>(null);
    const selection = selected !== null && (selected.lifetime !== null ? selected.lifetime.isCurrent()
        : selected.value.source.kind === 'catalog' && scope === null) ? selected.value : null;
    const selectionRef = React.useRef(selection);
    selectionRef.current = selection;
    const [values, setValues] = React.useState<WorkflowRunComposerProps['values']>({});
    const [rawTextValues, setRawTextValues] = React.useState<Readonly<Record<string, string>>>({});
    const pendingRunId = React.useRef<string | null>(null);
    const submittedPlacement = React.useRef<Readonly<{
        project: WorkflowProjectTargetV1 | null;
        managedIntent: ReturnType<typeof managedMachineCreationIntent>;
    }> | null>(null);
    // While this selection's start is unsettled, the review is the request it already sent: its inputs,
    // Roles, Team and Where. A deliberate new selection resets the id, so it never shows another's request.
    // (A first press still in flight keeps the page's controls in place: only an unknown outcome swaps them.)
    const retained = runNow.retainedRequest?.unresolved === true && runNow.retainedRequest.input.runId === pendingRunId.current
        ? runNow.retainedRequest : null;
    // An earlier choice's start may still be unsettled; its Stop belongs to that Run, not to this choice.
    const ownStop = runNow.pendingStop?.runId === pendingRunId.current ? runNow.pendingStop : null;
    const fixedProject = retained ? retained.project : selection?.repositoryProject;
    const refusedPlacement = runNow.refusal?.startRecovery === 'choose_own_machine' ? submittedPlacement.current : null;
    const refusedProject = refusedPlacement?.project ?? null;
    const currentManagedIntent = refusedPlacement ? managedMachineCreationIntent(props.managedMachineDraft?.selection) : null;
    const refusalAnswered = selection !== null && targetIsCurrent && retained === null && refusedPlacement !== null
        && (currentManagedIntent !== null
            ? !sameStrictJsonValue(currentManagedIntent, refusedPlacement.managedIntent)
            : Boolean(props.selectedMachineId) && props.selectedMachineId !== refusedProject?.machineId);
    const chooseRecoveryMachine = props.onChooseWorkflowMachine;
    const recoveryProject = selection !== null && targetIsCurrent && retained === null && chooseRecoveryMachine && !refusalAnswered
        ? refusedProject : null;
    const placedMachine = useMachinePresenceSummary(scope?.serverId, (recoveryProject ?? fixedProject)?.machineId);
    const select = React.useCallback(async (next: WorkflowStartSelection) => {
        retireManagedAttempt();
        const lifetime = captureActiveServerAccountScopeLifetime();
        const seed = takeWorkflowReviewDirectory(next.definition, {});
        if (!next.repositoryProject && seed.directory !== undefined && !props.managedMachineDraft?.selection && props.onChangeDirectory
            && await props.onChangeDirectory(seed.directory) === false) return;
        if (lifetime !== null && !lifetime.isCurrent()) return;
        const review = readWorkflowReviewCompositionInputs(next.definition);
        const main = review?.kind === 'repository' ? findWorkflowMainInput(next.definition.inputs, review.instructions) : undefined;
        const prompt = promptSource.getPrompt();
        const draft = main && prompt.trim() ? { [main.name]: prompt } : {};
        setSelection({ value: next, lifetime });
        setValues(draft); setRawTextValues(draft); pendingRunId.current = null; submittedPlacement.current = null; clearRefusal();
    }, [clearRefusal, promptSource, props.managedMachineDraft?.selection, props.onChangeDirectory, retireManagedAttempt]);
    const remove = React.useCallback(() => {
        retireManagedAttempt();
        setSelection(null); setValues({}); setRawTextValues({}); pendingRunId.current = null; submittedPlacement.current = null; clearRefusal();
    }, [clearRefusal, retireManagedAttempt]);
    React.useEffect(() => {
        if (!refusalAnswered) return;
        // A repository Workflow belongs to the reviewed checkout. A new Machine needs a new selection.
        if (selection?.repositoryProject) {
            remove();
            return;
        }
        retireManagedAttempt();
        pendingRunId.current = null;
        submittedPlacement.current = null;
        clearRefusal();
    }, [clearRefusal, refusalAnswered, remove, retireManagedAttempt, selection]);
    // The recovery offers this person's own computers only, so the choice always names one.
    const replaceMachine = React.useCallback((target: WorkflowAuthoringTarget) => {
        if (target.machineId === undefined || !recoveryProject || !selected?.lifetime?.isCurrent() || selectionRef.current !== selection) return;
        chooseRecoveryMachine?.(target.machineId);
    }, [chooseRecoveryMachine, recoveryProject, selected?.lifetime, selection]);
    useCurrentUiContextLocalCommands(selection ? [{ key: 'remove', title: t('workflows.start.remove'),
        description: 'new-session.workflow.remove', invoke: remove }] : [], { contextKey: 'new-session.workflow' });
    const chip = React.useMemo<AgentInputExtraActionChip>(() => {
        const base = createWorkflowRunActionChip({
            label: selection?.name ?? t('newSession.composerRunWorkflow'),
            pending: selection !== null,
            currentUiContextCommandScope: 'new-session.workflow',
            title: t('newSession.composerRunWorkflow'), testID: 'new-session-workflow-chip',
            renderContent: ({ requestClose, maxHeight }) => <WorkflowStartPicker onSelect={select} onRequestClose={requestClose} maxHeight={maxHeight}
                repositoryProject={repositoryProject}
                currentUiContextCommandScope="new-session.workflow" />,
        });
        return { ...base,
            render: (context) => <View style={{ flexDirection: 'row', alignItems: 'center' }}>
                {base.render(context)}
                {selection ? <HappierPressable testID="new-session-workflow-remove" accessibilityRole="button"
                    accessibilityLabel={t('workflows.start.remove')} onPress={remove}>
                    <Icon name="x" size={14} color={context.iconColor} />
                </HappierPressable> : null}
            </View> };
    }, [remove, repositoryProject, select, selection]);
    const reviewInputs = readWorkflowReviewCompositionInputs(selection?.definition);
    // Review picker edits own the seeded instructions after selection.
    const main = selection && reviewInputs?.kind !== 'repository' ? findWorkflowMainInput(selection.definition.inputs) : undefined;
    const changeRawTextValues = React.useCallback((next: Readonly<Record<string, string>>) => {
        if (main && next[main.name] !== undefined) props.setSessionPrompt(next[main.name]);
        setRawTextValues(next);
    }, [main, props.setSessionPrompt]);
    type ReviewedRunValues = Readonly<{
        inputs: Readonly<Record<string, JsonValue>> | undefined;
        roleOverrides?: readonly RoleOverrideV1[];
        visibleTeamId?: string;
        directory?: string;
        testSelection?: Parameters<WorkflowRunComposerProps['onRun']>[4];
        workflowStartFormDisclosure?: Parameters<WorkflowRunComposerProps['onRun']>[6];
    }>;
    const submittedValues = React.useRef<ReviewedRunValues | null>(null);
    const submit = useEventCallback(async (review: ReviewedRunValues,
        recovery?: Readonly<{ retryInstallation?: boolean; setupRecovery?: 'retry' | 'skip' | 'delete' }>,
        nextAcquisitionRequestId?: string): Promise<void> => {
        const { inputs, roleOverrides, visibleTeamId, directory, testSelection } = review;
        if (!selection || !workflowEnabled || !targetIsCurrent || managedAbort.current) return;
        const managed = props.managedMachineDraft;
        const draft = selection.repositoryProject ? undefined : managed?.selection;
        // Try again re-sends the retained request; today's machine and folder belong to the next start.
        const project = retained ? null : selection.repositoryProject ?? (props.selectedMachineId && props.selectedPath
            ? { machineId: props.selectedMachineId, directory: directory ?? props.selectedPath } : null);
        if (retained === null && project === null && !draft) return;
        const lifetime = captureActiveServerAccountScopeLifetime();
        if (!lifetime) return;
        const currentAttempt = managedAttempt.current;
        const attempt = currentAttempt?.workflow === selection
            && sameStrictJsonValue(managedMachineCreationIntent(currentAttempt.draft), managedMachineCreationIntent(draft))
            ? currentAttempt : null;
        const canResume = (signal: AbortSignal) =>
            mounted.current && lifetime.isCurrent() && selectionRef.current === selection && !signal.aborted;
        const preparePreset = (signal: AbortSignal, requestId = nextAcquisitionRequestId) =>
            draft && managed?.preparePresetForFirstStart?.(draft, signal, { startsSession: false, creationScope: 'task' },
                () => { if (canResume(signal)) void submit(review, undefined, requestId); });
        if (draft && !attempt && !managed?.acquisition && !retained && !recovery) {
            const cancellation = new AbortController();
            const preparation = preparePreset(cancellation.signal);
            if (preparation) {
                managedAbort.current = cancellation;
                managedCancel.current = cancellation;
                const retirement = lifetime.onRetire(() => cancellation.abort());
                setManagedBusy('preparing');
                const finish = await preparation.finally(() => {
                    retirement.dispose();
                    if (managedAbort.current === cancellation) {
                        managedAbort.current = null;
                        managedCancel.current = null;
                        if (mounted.current) setManagedBusy(null);
                    }
                });
                if (canResume(cancellation.signal)) finish();
                return;
            }
        }
        let runId = pendingRunId.current ?? (draft ? managed?.acquisition?.requestId : undefined) ?? randomUUID();
        pendingRunId.current = runId;
        if (retained === null) submittedValues.current = review;
        if (retained === null && !selection.repositoryProject && directory !== undefined && directory !== props.selectedPath) void props.onChangeDirectory?.(directory);
        const content = retained ? retained.input : {
            source: withWorkflowStartVisibility(selection.source, visibleTeamId),
            metadata: { title: selection.name, description: selection.description },
            ...(inputs === undefined ? {} : { inputs: { ...inputs } }),
            ...(roleOverrides === undefined ? {} : { roleOverrides: [...roleOverrides] }),
            ...(testSelection === undefined ? {} : { testSelection }) };
        const startRun = (target: typeof project, managedCreation?: SessionManagedCreationV1, acquiredWorkflowComputer?: true) => {
            if (retained === null) {
                submittedPlacement.current = { project: target, managedIntent: managedMachineCreationIntent(draft) };
            }
            return runNow.runNow({
                runId,
                ...(retained !== null ? { ...retained.input, ...(retained.project === undefined ? {} : { project: retained.project }) } : {
                    ...content,
                    ...(managedCreation === undefined ? {} : { managedCreation }),
                    ...(target === null ? {} : { project: target }),
                }),
                ...(acquiredWorkflowComputer ? { acquiredWorkflowComputer } : {}),
                workflowStartFormDisclosure: review.workflowStartFormDisclosure,
                isInvocationCurrent: () => lifetime.isCurrent() && selectionRef.current === selection,
                // New keeps its start form in place and says why beside Start (lab T4-ST).
                refusal: 'inline',
            });
        };
        let admitted: Awaited<ReturnType<typeof runNow.runNow>>;
        if (draft && managed) {
            if (!managed.onAcquisitionChange) return;
            const earlierAcquisition = attempt?.acquisition ?? managed.acquisition;
            const activeAttempt: ManagedWorkflowAttempt = attempt ?? { workflow: selection, draft,
                acquisition: earlierAcquisition ?? { requestId: nextAcquisitionRequestId ?? runId, selection: draft.selection } };
            managedAttempt.current = activeAttempt;
            const managedDirectory = directory ?? props.selectedPath ?? '~';
            if (draft.presetOrigin?.homeCreates && retained === null) {
                const handed = (id: string) => ({ workflowRun: readWorkflowRunStartForNewComputer({ ...content, runId: id }), directory: managedDirectory, ownComputer: true as const });
                // The computer may have started what was asked before, so changed work is another Run.
                if (activeAttempt.run && !sameStrictJsonValue(activeAttempt.run, handed(runId))) runId = pendingRunId.current = randomUUID();
                activeAttempt.run = handed(runId);
            }
            const cancellation = new AbortController();
            managedAbort.current = cancellation;
            const cancelled = new AbortController();
            if (recovery?.setupRecovery === 'delete') cancelled.abort();
            managedCancel.current = cancelled;
            const retirement = lifetime.onRetire(() => cancellation.abort());
            const isCurrent = () => mounted.current && lifetime.isCurrent() && !cancellation.signal.aborted
                && selectionRef.current === selection && managedAttempt.current === activeAttempt
                && sameStrictJsonValue(managedMachineCreationIntent(latestProps.current.managedMachineDraft?.selection), managedMachineCreationIntent(draft));
            const progress = (value: ManagedMachineCreationProgress) => {
                if (isCurrent()) setManagedState({ attempt: activeAttempt, progress: value });
            };
            let finishPresetPreparation: (() => boolean) | undefined;
            setManagedBusy('creating');
            try {
                const reviewDelete: Parameters<typeof runNewManagedWorkflowCreation>[0]['reviewDelete'] = (census, machine) =>
                    confirmManagedMachineDeleteReview(draft, lifetime.scope, census, machine);
                const creation = { draft, scope: lifetime.scope, signal: cancellation.signal, isCurrent,
                    onProgress: progress, onApprovalPending: managedApproval.requestApproval, reviewDelete };
                let retryInstallation = recovery?.retryInstallation;
                if (earlierAcquisition && !activeAttempt.accepted && !recovery) {
                    const earlier = await settleEarlierManagedCreation(createFrontDoorActionExecute(), earlierAcquisition,
                        { surface: 'ui', authority: 'present_user', serverId: lifetime.scope.serverId,
                            expectedAccountId: lifetime.scope.accountId, signal: cancellation.signal });
                    if (!isCurrent()) return;
                    if (earlier.kind === 'leftover') {
                        const removed = await runManagedMachineCreation({ ...creation,
                            acquisition: { ...earlierAcquisition, managedId: earlier.managedId, operation: undefined },
                            setupRecovery: 'delete', onAcquisitionChange: () => {} });
                        if (!isCurrent() || removed.kind !== 'delete_requested') return;
                    }
                    if (!cancelled.signal.aborted && (earlier.kind === 'ended' || earlier.kind === 'leftover')) {
                        // The earlier computer is gone. Recheck the Preset for a new acquisition and keep the Run's identity.
                        const requestId = randomUUID();
                        const preparation = retained ? undefined : preparePreset(cancellation.signal, requestId);
                        if (preparation) {
                            managedAttempt.current = null;
                            setManagedState(null);
                            managed.onAcquisitionChange(null);
                            managedCancel.current = cancellation;
                            setManagedBusy('preparing');
                            finishPresetPreparation = await preparation;
                            return;
                        }
                        activeAttempt.acquisition = { requestId, selection: draft.selection };
                    } else if (earlier.kind !== 'none') {
                        activeAttempt.acquisition = { ...earlierAcquisition, managedId: earlier.managedId };
                        if (earlier.kind === 'installation') retryInstallation = true;
                    }
                }
                // Persist paid-resource correlation before its explicit acquire can be admitted.
                managed.onAcquisitionChange(activeAttempt.acquisition);
                const result = await runNewManagedWorkflowCreation({ ...creation, acquisition: activeAttempt.acquisition,
                    accepted: activeAttempt.accepted, agentStart: activeAttempt.run, cancelRequested: cancelled.signal,
                    readScopeDraft: () => latestProps.current.managedMachineDraft?.selection ?? null,
                    onAcquisitionChange: value => {
                        activeAttempt.acquisition = value;
                        if (isCurrent()) managed.onAcquisitionChange?.(value);
                    },
                    ...recovery,
                    retryInstallation,
                    startRun: (machineId, managedCreation, acquiredWorkflowComputer) =>
                        startRun({ machineId, directory: managedDirectory }, managedCreation, acquiredWorkflowComputer),
                    onAccepted: value => { activeAttempt.accepted = value; },
                });
                if (isCurrent() && result.kind === 'delete_requested') {
                    presentDeletedManagedMachine(draft, result.managedId);
                    retireManagedAttempt();
                    managed.retire?.();
                    return;
                }
                if (!isCurrent() || result.kind !== 'accepted') return;
                if (result.binding.kind === 'incomplete') {
                    progress({ kind: 'failed', managedId: result.accepted.machine.id, code: result.binding.code });
                    return;
                }
                admitted = result.accepted.run;
            } catch (error) {
                progress(managedCreationThrownFailure(error));
                return;
            } finally {
                retirement.dispose();
                if (managedAbort.current === cancellation) {
                    managedAbort.current = null;
                    managedCancel.current = null;
                    if (mounted.current) setManagedBusy(null);
                    if (canResume(cancellation.signal)) finishPresetPreparation?.();
                }
            }
        } else {
            admitted = await startRun(project);
        }
        if (!admitted || !lifetime.isCurrent() || selectionRef.current !== selection) return;
        pendingRunId.current = null;
        submittedPlacement.current = null;
        router.push(createWorkflowRunRoute(admitted.run.id, lifetime.scope.serverId) as never);
    });
    const managedProgress = React.useMemo(() => managedState?.attempt === managedAttempt.current
        && sameStrictJsonValue(managedMachineCreationIntent(managedState?.attempt.draft), managedMachineCreationIntent(props.managedMachineDraft?.selection))
        ? managedState?.progress : undefined, [managedState, props.managedMachineDraft?.selection]);
    const managedMachineDraft: NewSessionManagedMachineDraftModel | undefined = selection && props.managedMachineDraft ? {
        ...props.managedMachineDraft, creationScope: 'task', preparingPreset: managedBusy === 'preparing', progress: managedProgress ?? { kind: 'idle' },
        retryInstallation: () => { const values = submittedValues.current; if (values) void submit(values, { retryInstallation: true }); },
        retryCreation: () => { const values = submittedValues.current; if (values) void submit(values); },
        retrySetup: () => { const values = submittedValues.current; if (values) void submit(values, { setupRecovery: 'retry' }); },
        continueWithoutSetup: () => { const values = submittedValues.current; if (values) void submit(values, { setupRecovery: 'skip' }); },
        cancel: () => {
            if (managedCancel.current) { managedCancel.current.abort(); return; }
            const values = submittedValues.current;
            if (managedAttempt.current?.acquisition.managedId && values) {
                void submit(values, { setupRecovery: 'delete' });
                return;
            }
            retireManagedAttempt();
            props.managedMachineDraft?.retire?.();
        },
    } : undefined;
    // The machine this run creates stands above its composer, as a Session draft's does (owner ruling 2026-12-05).
    const managedRun = presentNewSessionManagedRun(managedMachineDraft);
    // A machine this composer creates is for the Workflow's task: the picker it hosts names that end ("Until the task finishes").
    const hostedMachinePopover = props.machinePopover;
    const machinePopover = React.useMemo(() => withManagedMachineCreationScope(hostedMachinePopover, 'task'), [hostedMachinePopover]);
    const shownProject = recoveryProject ?? fixedProject;
    const startPlacement = React.useMemo<WorkflowRunComposerProps['startPlacement']>(() => shownProject ? {
        target: shownProject, machineName: placedMachine.name ?? shownProject.machineId,
        machineHomeDir: placedMachine.homeDir,
        ...(recoveryProject ? { onChange: replaceMachine, accountLifetime: selected?.lifetime } : {}),
        testID: 'new-session-workflow-where-chip', testIDPrefix: 'new-session-workflow-where',
    } : undefined, [placedMachine.homeDir, placedMachine.name, recoveryProject,
        replaceMachine, selected?.lifetime, shownProject]);
    const repositoryCheckout = React.useMemo(() => selection?.source.kind === 'repo'
        ? readRepositoryWorkflowCheckout(selection.source.workflow, selection.repositoryBranch, selection.repositoryProject) : null, [selection]);
    const composer = selection === null ? null : <WorkflowPromptLeaf key={selection.id} source={promptSource} render={prompt => <WorkflowRunComposer
        surfaceGroup={params.surfaceGroup} {...params.host}
        definition={selection.definition} sourceArtifactId={selection.source.kind === 'saved' ? selection.source.definitionId : null}
        repositoryCheckout={repositoryCheckout}
        inputs={selection.definition.inputs} values={main ? { ...values, [main.name]: prompt } : values}
        optionsConsumer={selection.source.kind === 'saved' ? { kind: 'workflow', workflow: selection.source.definitionId }
            : selection.source.kind === 'catalog' ? { kind: 'workflow', workflow: selection.source.workflow } : undefined}
        onChangeValues={setValues} rawTextValues={main ? { ...rawTextValues, [main.name]: prompt } : rawTextValues}
        onChangeRawTextValues={changeRawTextValues} workflowName={selection.name} preview={selection.description}
        workflowChip={chip} retainedText={main ? undefined : prompt}
        machineId={retained ? retained.project?.machineId ?? null : selection.repositoryProject?.machineId ?? props.selectedMachineId}
        directory={retained ? retained.project?.directory ?? null : selection.repositoryProject?.directory ?? props.selectedPath}
        onChangeDirectory={retained || selection.repositoryProject || props.managedMachineDraft?.selection ? undefined : props.onChangeDirectory}
        retainedRequest={retained}
        serverId={props.targetServerId}
        onRun={(inputs, roleOverrides, visibleTeamId, directory, testSelection, _resolvedTestStep, workflowStartFormDisclosure) => {
            void submit({ inputs, roleOverrides, visibleTeamId, directory, testSelection, workflowStartFormDisclosure });
        }}
        onCancel={remove}
        startDisabled={(!selection.repositoryProject && (props.managedMachineDraft?.selection
            ? !props.managedMachineDraft.onAcquisitionChange : !props.selectedMachineId)) || props.isCreating
            || !targetIsCurrent || !workflowEnabled}
        startNeedsFolder={!selection.repositoryProject && !props.managedMachineDraft?.selection && Boolean(props.selectedMachineId) && !props.selectedPath}
        pending={managedBusy !== null || runNow.isPending(pendingRunId.current ?? '')}
        pendingApproval={runNow.pendingApproval}
        pendingStop={ownStop}
        reconciling={runNow.stateFor(pendingRunId.current ?? '') === 'reconciling'}
        // A creation's failure is said once, by the run above the composer.
        startProblem={refusalAnswered ? null : runNow.refusal}
        // The page's machine, folder and Agent controls describe the next start, so the review of a
        // request already sent shows its own Where instead of them.
        authoringControls={retained || selection.repositoryProject ? undefined : { machineName: props.machineName, machinePopover,
            currentPath: props.selectedPath, folderChipState: props.folderChipState,
            onRemoveFolder: props.onRemoveFolder, pathPopover: props.pathPopover }}
        startPlacement={startPlacement}
        extraActionChips={retained || selection.repositoryProject ? undefined : props.agentInputExtraActionChips}
        // The host's own status row (a docked draft's status, new draft, collapse and close) stays in every mode.
        statusBadges={props.statusBadges} statusTrailingActions={props.statusTrailingActions}
        statusCard={managedRun ? <NewSessionManagedRunSlot presentation={managedRun} /> : undefined} />} />;
    return { chip, composer, managedMachineDraft, managedRun, workflowEnabled };
}
