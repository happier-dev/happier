import * as React from 'react';
import type { View } from 'react-native';
import type { WorkflowDefinitionGetResultV1 } from '@happier-dev/protocol/workflows/actionsV1';

import { Modal } from '@/modal';
import { ServerCredentialAccountScopeBindingProvider, useServerCredentialAccountScopeDisplayBinding } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import { useServerMachineRemoved } from '@/sync/domains/machines/useServerMachineRemoved';
import { useActiveMachineFacts, useActiveServerAccountScopeLifetime, useMachineListForServer } from '@/sync/domains/state/storage';
import { buildWorkflowEditorDraftFromDefinition, firstBlockingWorkflowIssue, toWorkflowRunDefinition, validateWorkflowEditorDraft } from '@/sync/domains/workflows/workflowAuthoring';
import { workflowBlockReferenceLabel } from '@/sync/domains/workflows/workflowBlockLabel';
import { getWorkflowDefinition } from '@/sync/domains/workflows/workflowDefinitionActions';
import { followWorkflowPlaceChoice, readWorkflowAuthoringTarget, toWorkflowTriggerProject, withWorkflowRunDirectory, type WorkflowAuthoringTarget } from '@/sync/domains/workflows/workflowProjectTarget';
import { accountWorkflowTriggerSets } from '@/sync/domains/workflows/workflowTriggerQuery';
import type { WorkflowTriggerProjectV1 } from '@happier-dev/protocol/workflows/workflowWorkspaceV1';
import { t } from '@/text';

import { WorkflowDefaultEngineControls } from '../editor/WorkflowDefaultEngineControls';
import { resolveWorkflowProblemPresentation } from '../presentation/workflowProblemPresentation';
import { resolveUnrememberedWorkflowProject } from '../screens/resolveContextualWorkflowTarget';
import { useWorkflowAuthoringHost } from '../screens/useWorkflowAuthoringHost';
import { useWorkflowEditorAccountMemory } from '../screens/useWorkflowEditorAccountMemory';
import { useWorkflowTriggerSets } from '../triggers/useWorkflowTriggerSets';
import { useWorkflowAccountLifetime, WorkflowAccountLifetimeProvider } from '../workflowAccountScope';
import { takeWorkflowReviewDirectory } from './WorkflowReviewCompositionControl';
import { useWorkflowCatalogEntry, useWorkflowCatalogStart, type WorkflowCatalogEntry } from './useWorkflowCatalogStart';
import { useWorkflowStartReview } from './useWorkflowStartReview';

export type WorkflowPressedStartRequest = Readonly<{
    /** A saved Workflow by its id, or the catalog entry the pressed row already holds. */
    workflow: Readonly<{ kind: 'saved'; definitionId: string }> | Readonly<{ kind: 'catalog'; entry: WorkflowCatalogEntry }>;
    /** Another Home's Workflow; the active one when absent. */
    serverId?: string;
    anchorRef?: React.RefObject<View | null>;
    /** "Choose tests…" of a suite, instead of Run now. */
    choosingTests?: boolean;
}>;

type PressedStartProps = Readonly<{
    request: WorkflowPressedStartRequest;
    /** The sheet stands, or can't: the pressed control stops saying that it is working. */
    onSettled: () => void;
}>;

/** One press on Run now away from the Workflow's page: the start review, over the page that was pressed on. */
export function WorkflowPressedStart(props: PressedStartProps): React.ReactElement | null {
    const { serverId } = props.request;
    return serverId === undefined ? <PressedStart {...props} /> : <AddressedStart {...props} serverId={serverId} />;
}

function AddressedStart(props: PressedStartProps & Readonly<{ serverId: string }>) {
    const home = useServerCredentialAccountScopeDisplayBinding(props.serverId);
    const { displayBinding, resolution } = home;
    const { onSettled } = props;
    const unavailable = !displayBinding && resolution.kind !== 'resolving';
    React.useEffect(() => {
        if (!unavailable) return;
        onSettled();
        void Modal.alert(t('workflows.start.workflow'), t('workflows.loadFailedBody'));
    }, [onSettled, unavailable]);
    if (!displayBinding) return null;
    return <ServerCredentialAccountScopeBindingProvider serverId={props.serverId} state={home}>
        <WorkflowAccountLifetimeProvider value={displayBinding}><PressedStart {...props} /></WorkflowAccountLifetimeProvider>
    </ServerCredentialAccountScopeBindingProvider>;
}

function PressedStart(props: PressedStartProps) {
    const { workflow } = props.request;
    return workflow.kind === 'catalog' ? <CatalogStart {...props} entry={workflow.entry} />
        : <SavedStart {...props} definitionId={workflow.definitionId} />;
}

function usePressedStartLifetime() {
    const accountLifetime = useWorkflowAccountLifetime();
    const activeLifetime = useActiveServerAccountScopeLifetime(accountLifetime === undefined);
    return accountLifetime === undefined ? activeLifetime : accountLifetime;
}

/** Open from the press on, until the person closes it, it has started, or its Account is gone. */
function useReviewOpen() {
    const lifetime = usePressedStartLifetime();
    const [open, setOpen] = React.useState(true);
    const close = React.useCallback(() => setOpen(false), []);
    React.useEffect(() => {
        const retirement = lifetime?.onRetire(close);
        return () => retirement?.dispose();
    }, [close, lifetime]);
    return { lifetime, open, close };
}

function CatalogStart(props: PressedStartProps & Readonly<{ entry: WorkflowCatalogEntry }>) {
    const { lifetime, open, close } = useReviewOpen();
    React.useEffect(props.onSettled, [props.onSettled]);
    const entry = useWorkflowCatalogEntry(props.entry);
    return useWorkflowCatalogStart({ entry, serverId: lifetime?.scope.serverId ?? null, open, onClose: close,
        anchorRef: props.request.anchorRef }).review;
}

function SavedStart(props: PressedStartProps & Readonly<{ definitionId: string }>) {
    const { definitionId, onSettled } = props;
    const lifetime = usePressedStartLifetime();
    const [saved, setSaved] = React.useState<WorkflowDefinitionGetResultV1 | null>(null);
    React.useEffect(() => {
        if (!lifetime?.isCurrent()) { onSettled(); return; }
        const controller = new AbortController();
        void getWorkflowDefinition({ definitionId, accountLifetime: lifetime, signal: controller.signal }).then(result => {
            if (!controller.signal.aborted) setSaved(result);
        }, error => {
            if (controller.signal.aborted) return;
            onSettled();
            if (lifetime.isCurrent()) void Modal.alert(t('workflows.start.workflow'), resolveWorkflowProblemPresentation(error).message);
        });
        return () => controller.abort();
    }, [definitionId, lifetime, onSettled]);
    return saved === null ? null : <SavedStartReview saved={saved} anchorRef={props.request.anchorRef} choosingTests={props.request.choosingTests} onSettled={onSettled} />;
}

function SavedStartReview(props: Readonly<{ saved: WorkflowDefinitionGetResultV1 }>
    & Pick<WorkflowPressedStartRequest, 'anchorRef' | 'choosingTests'> & Pick<PressedStartProps, 'onSettled'>) {
    const { saved, onSettled } = props;
    const { definitionId } = saved;
    const accountLifetime = useWorkflowAccountLifetime();
    const { lifetime, open, close } = useReviewOpen();
    const serverId = lifetime?.scope.serverId ?? null;
    const focusedMachines = useActiveMachineFacts(accountLifetime === undefined);
    const addressedMachines = useMachineListForServer(serverId ?? '', accountLifetime !== undefined);
    const machines = accountLifetime === undefined ? focusedMachines : addressedMachines ?? [];
    const { recentMachinePaths, workflowProjectTargetsByDefinitionId, workspaceRefs } = useWorkflowEditorAccountMemory(accountLifetime);

    /** The saved Workflow with what the person changes in this review; nothing of it is saved. */
    const [savedDraft] = React.useState(() => buildWorkflowEditorDraftFromDefinition({
        draftId: definitionId, name: saved.metadata.title, definition: saved.definition, editability: saved.editability,
        captureProvenance: saved.metadata.captureProvenance }));
    const [draft, setDraft] = React.useState(savedDraft);
    const [chosenProject, setChosenProject] = React.useState<WorkflowTriggerProjectV1 | null>(null);

    const remembered = workflowProjectTargetsByDefinitionId[definitionId] ?? null;
    const rememberedRemoved = useServerMachineRemoved(serverId, remembered?.machineId);
    const needsPlace = remembered === null || rememberedRemoved;
    const triggerRequest = React.useMemo(() => needsPlace ? { workflow: definitionId } : null, [definitionId, needsPlace]);
    const triggers = useWorkflowTriggerSets(triggerRequest, accountLifetime);
    // Where it runs is settled only once its triggers are read: asking for a computer before that would be wrong.
    const placeSettled = !needsPlace || triggers.status !== 'loading';
    const startProject = React.useMemo(() => {
        const project = needsPlace ? resolveUnrememberedWorkflowProject({
            triggerPlace: accountWorkflowTriggerSets(triggers.sets)[0]?.project,
            ...(rememberedRemoved && remembered?.machineId ? { removedMachineId: remembered.machineId } : {}),
            machines, scope: lifetime?.isCurrent() ? lifetime.scope : null, recentMachinePaths,
        }) : remembered;
        const { directory } = takeWorkflowReviewDirectory(saved.definition, {});
        return project && directory !== undefined ? withWorkflowRunDirectory(project, directory, { serverId, workspaceRefs }) : project;
    }, [lifetime, machines, needsPlace, recentMachinePaths, remembered, rememberedRemoved, saved.definition, serverId, triggers.sets, workspaceRefs]);
    const project = chosenProject ?? startProject;
    const target = React.useMemo(() => readWorkflowAuthoringTarget(project, draft.defaults.conversation), [draft.defaults.conversation, project]);
    const canEdit = saved.access !== 'view' && saved.editability === undefined;
    const changeTarget = (next: WorkflowAuthoringTarget) => {
        const nextProject = toWorkflowTriggerProject(next);
        setChosenProject(nextProject);
        if (canEdit) setDraft(current => followWorkflowPlaceChoice(current, nextProject));
    };

    const { authoringFacts } = useWorkflowAuthoringHost({ projectTarget: project, serverId });
    const readDraft = React.useCallback(() => draft, [draft]);
    const subject = React.useMemo(() => {
        const validation = validateWorkflowEditorDraft(draft);
        const issue = firstBlockingWorkflowIssue(validation);
        const definition = validation.normalizedDefinition;
        const { title, description } = saved.metadata;
        return {
            name: title, workflow: definitionId, sourceArtifactId: definitionId,
            source: issue !== null || definition === undefined ? null
                : { kind: 'inline' as const, sourceArtifactId: definitionId, definition: toWorkflowRunDefinition(definition) },
            metadata: { title, ...(description?.trim() ? { description: description.trim() } : {}),
                ...(saved.metadata.captureProvenance === undefined ? {} : { captureProvenance: saved.metadata.captureProvenance }) },
            inputs: draft.inputs, definition, draftIssue: issue === null ? null : { issue, draft },
            preview: description?.trim() || draft.blocks.map(block => workflowBlockReferenceLabel(block)).join('\n'),
            includesUnsavedEdits: draft !== savedDraft,
        };
    }, [definitionId, draft, saved.metadata, savedDraft]);
    const review = useWorkflowStartReview({
        open: open && placeSettled, onClose: close, anchorRef: props.anchorRef,
        // Without edit access only the sheet can change where it runs.
        waitForStart: !canEdit,
        choosingTests: props.choosingTests,
        intentKey: `saved:${definitionId}`,
        serverId, target, project, onChangeTarget: changeTarget, machines, workspaceRefs, testIDPrefix: 'workflow-start',
        subject: { ...subject, ...(canEdit ? { agentControl: <WorkflowDefaultEngineControls defaults={draft.defaults} roles={draft.roles}
            readDraft={readDraft} editable presentation="selects" onChange={setDraft} facts={authoringFacts}
            testIDPrefix="workflow-run-inputs-review-engine" /> } : {}) },
    });
    React.useEffect(() => { if (placeSettled) onSettled(); }, [onSettled, placeSettled]);
    return review;
}
