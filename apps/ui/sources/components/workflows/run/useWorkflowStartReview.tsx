import * as React from 'react';
import type { ExperimentStartSeed } from '@/components/experiments/experimentStartDraft';
import type { View } from 'react-native';
import { ActionSessionAddressV1Schema } from '@happier-dev/protocol/actions/sessionTargetV1';
import type { JsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import type { RoleOverrideV1 } from '@happier-dev/protocol/prompts/roles/rolesV1';
import type { WorkflowRunStartRequestV1 } from '@happier-dev/protocol/workflows/actionsV1';
import type { WorkflowTestSelectionRequestV1 } from '@happier-dev/protocol/workflows/workflowTestSelectionV1';

import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { useMountedRef } from '@/hooks/ui/useMountedRef';
import type { WorkspaceRefV1 } from '@/sync/domains/workspaces/workspaceRefModel';
import { captureActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { useWorkspaceScopeForSession } from '@/sync/domains/session/resolveWorkspaceScopeForSession';
import { useSessionContentDemand } from '@/sync/domains/session/useSessionContentDemand';
import type { Machine } from '@/sync/domains/state/storageTypes';
import { isWorkflowPoolProject, isWorkflowTriggerProject, withWorkflowRunDirectory, type WorkflowAuthoringTarget, type WorkflowPoolProject } from '@/sync/domains/workflows/workflowProjectTarget';
import { createWorkflowRunRoute } from '@/sync/domains/workflows/workflowRunRoute';
import { useServerScopedMachine } from '@/sync/store/hooks';
import { getMachineDisplayName } from '@/utils/sessions/machineUtils';

import { useWorkflowAccountLifetime } from '../workflowAccountScope';
import { useWorkflowRunComposerModal, type WorkflowRunComposerModalProps } from './useWorkflowRunComposerModal';
import { useWorkflowRunNowController, withWorkflowStartVisibility } from './useWorkflowRunNowController';

const selectMachineName = (machine: Machine | null): string | null => (machine ? getMachineDisplayName(machine) : null);

export type WorkflowStartReviewSubject = Readonly<{
    name: string;
    /** The reference that its input options are read for. */
    workflow: string;
    /** What Start sends; `null` while the definition can't be run. */
    source: WorkflowRunStartRequestV1['source'] | null;
    metadata: WorkflowRunStartRequestV1['metadata'];
    /** The input that chooses the Session, whose checkout then is the place (some built-ins). */
    startSessionInput?: string;
}> & Pick<WorkflowRunComposerModalProps, 'inputs' | 'definition' | 'draftIssue' | 'sourceArtifactId' | 'preview' | 'includesUnsavedEdits' | 'agentControl'>;

/**
 * The start review of one Workflow, hung from the control that was pressed: its inputs, its place, one admission
 * and the way to the Run. The caller names the Workflow and holds the place; a refusal stays in the sheet.
 */
export function useWorkflowStartReview(params: Readonly<{
    open: boolean;
    onClose: () => void;
    subject: WorkflowStartReviewSubject;
    /** Stable identity of this start, so that opening it again finds a start whose outcome is still unknown. */
    intentKey: string;
    serverId: string | null;
    /** What the person reads and chooses as the place. */
    target: WorkflowAuthoringTarget | null;
    /** What the Run gets, when the definition itself says that it starts without a folder; otherwise `target`. */
    project?: WorkflowAuthoringTarget | null;
    onChangeTarget: (target: WorkflowAuthoringTarget) => void;
    machines: readonly Machine[];
    workspaceRefs: readonly WorkspaceRefV1[];
    anchorRef?: React.RefObject<View | null>;
    waitForStart?: boolean;
    /** Inputs the opening place already knows; the person can still change them. */
    initialValues?: Readonly<Record<string, JsonValue | undefined>>;
    offeredVersions?: WorkflowRunComposerModalProps['offeredVersions'];
    experimentSeed?: ExperimentStartSeed;
    choosingTests?: boolean;
    testIDPrefix: string;
}>): React.ReactElement | null {
    const { open, onClose, subject, serverId, target, onChangeTarget, machines, testIDPrefix } = params;
    const router = useRouter();
    const accountLifetime = useWorkflowAccountLifetime();
    const [focusedLifetime] = React.useState(captureActiveServerAccountScopeLifetime);
    const lifetime = accountLifetime === undefined ? focusedLifetime : accountLifetime;
    const mounted = useMountedRef();
    const isCurrent = React.useCallback(() => mounted.current && lifetime?.isCurrent() === true, [lifetime, mounted]);
    const projectDirectoryContext = { serverId, workspaceRefs: params.workspaceRefs };
    /** A Machine Pool held for the next Run instead of `target`. */
    const [runPool, setRunPool] = React.useState<WorkflowPoolProject | null>(null);
    const [values, setValues] = React.useState<Readonly<Record<string, JsonValue | undefined>>>(params.initialValues ?? {});
    const [rawTextValues, setRawTextValues] = React.useState<Readonly<Record<string, string>>>({});
    const chooseSession = subject.startSessionInput;
    const selectedSession = chooseSession ? ActionSessionAddressV1Schema.safeParse(values[chooseSession]).data : undefined;
    const checkoutSessionId = open ? selectedSession?.sessionId : undefined;
    useSessionContentDemand(checkoutSessionId && serverId ? [{ sessionId: checkoutSessionId, serverId }] : [],
        { tag: 'workflows.startCheckoutSession', hydrate: 'viewport' });
    const selectedWorkspace = useWorkspaceScopeForSession(checkoutSessionId, serverId);
    const sessionProject = selectedWorkspace ? { machineId: selectedWorkspace.machineId, directory: selectedWorkspace.rootPath } : null;
    const ownProject = params.project === undefined ? target : params.project;
    const runTarget = chooseSession ? sessionProject
        : runPool ?? (ownProject && isWorkflowTriggerProject(ownProject) ? ownProject : null);
    const startDisabled = subject.source === null || runTarget === null || runTarget.directory.trim().length === 0;
    const runNow = useWorkflowRunNowController(accountLifetime, params.intentKey);
    const changeValues = (next: typeof values) => {
        if (chooseSession && runNow.refusal) {
            const nextSession = ActionSessionAddressV1Schema.safeParse(next[chooseSession]).data;
            if (nextSession?.sessionId !== selectedSession?.sessionId || nextSession?.serverId !== selectedSession?.serverId) {
                runNow.clearRefusal();
            }
        }
        setValues(next);
    };
    // While a start is unsettled, the review shows the Where it already sent, without a setter.
    const retained = runNow.retainedRequest;
    const admit = async (inputs: Readonly<Record<string, JsonValue>> | undefined, roleOverrides?: readonly RoleOverrideV1[],
        visibleTeamId?: string, directory?: string, testSelection?: WorkflowTestSelectionRequestV1,
        workflowStartFormDisclosure?: Parameters<WorkflowRunComposerModalProps['onRun']>[6],
        settings?: Parameters<WorkflowRunComposerModalProps['onRun']>[7]) => {
        if (!isCurrent() || subject.source === null || runTarget === null || startDisabled) return;
        const project = chooseSession || directory === undefined || isWorkflowPoolProject(runTarget) ? runTarget
            : withWorkflowRunDirectory(runTarget, directory, projectDirectoryContext);
        if (!chooseSession && retained === null && !isWorkflowPoolProject(project) && project !== runTarget) onChangeTarget(project);
        const accepted = await runNow.runNow({
            source: withWorkflowStartVisibility(subject.source, visibleTeamId),
            ...(subject.definition === undefined ? {} : { reviewedDefinition: subject.definition }),
            metadata: subject.metadata, ...(inputs === undefined ? {} : { inputs: { ...inputs } }),
            ...(roleOverrides === undefined ? {} : { roleOverrides: [...roleOverrides] }), project,
            ...(settings === undefined ? {} : { settings }),
            ...(testSelection === undefined ? {} : { testSelection }), workflowStartFormDisclosure,
            ...(selectedSession ? { originSessionId: selectedSession.sessionId } : {}), isInvocationCurrent: isCurrent,
            refusal: 'inline' });
        if (accepted !== null && isCurrent()) {
            onClose();
            router.push(createWorkflowRunRoute(accepted.run.id, lifetime?.scope.serverId) as never);
        }
    };
    const shownTarget = retained?.project ?? (chooseSession ? sessionProject : target);
    const shownPool = retained || chooseSession ? null : runPool;
    const reviewedProject = retained?.project ?? runTarget;
    const shownMachineName = useServerScopedMachine(serverId, shownTarget?.machineId ?? null, selectMachineName);
    return useWorkflowRunComposerModal({ open, waitForStart: params.waitForStart, anchorRef: params.anchorRef, props: {
        experimentSeed: params.experimentSeed, inputs: subject.inputs, definition: subject.definition, draftIssue: subject.draftIssue, workflowName: subject.name, choosingTests: params.choosingTests, offeredVersions: params.offeredVersions,
        sourceArtifactId: subject.sourceArtifactId, includesUnsavedEdits: retained === null && subject.includesUnsavedEdits,
        agentControl: subject.agentControl,
        optionsConsumer: { kind: 'workflow', workflow: subject.workflow },
        preview: subject.preview, values, onChangeValues: changeValues, rawTextValues, onChangeRawTextValues: setRawTextValues,
        machineId: shownPool ? null : shownTarget?.machineId ?? null, directory: reviewedProject?.directory ?? null, serverId,
        ...(retained || chooseSession || shownPool ? {} : { onChangeDirectory: (directory: string) => {
            if (ownProject && isWorkflowTriggerProject(ownProject)) onChangeTarget(withWorkflowRunDirectory(ownProject, directory, projectDirectoryContext));
        } }),
        retainedRequest: retained,
        ...(chooseSession ? {} : { startPlacement: { target: shownTarget, machines, machineName: shownMachineName,
            accountLifetime, pool: shownPool,
            ...(retained?.project ? {} : { onChange: (next: WorkflowAuthoringTarget) => { setRunPool(null); onChangeTarget(next); }, onChangePool: setRunPool }),
            testID: `${testIDPrefix}:run-where`, testIDPrefix: `${testIDPrefix}:run` } }),
        onStartPlacementRecovered: runNow.clearRefusal,
        onRun: (inputs, overrides, visibleTeamId, directory, testSelection, _resolvedTestStep, workflowStartFormDisclosure, settings) => {
            void admit(inputs, overrides, visibleTeamId, directory, testSelection, workflowStartFormDisclosure, settings);
        },
        onCancel: () => { runNow.clearRefusal(); onClose(); },
        pending: runNow.isPending(runNow.pendingRunId ?? ''),
        pendingApproval: runNow.pendingApproval,
        pendingStop: runNow.pendingStop,
        pendingComputer: runNow.pendingComputer,
        startProblem: runNow.refusal,
        reconciling: runNow.stateFor(runNow.pendingRunId ?? '') === 'reconciling',
        startDisabled,
    } });
}
