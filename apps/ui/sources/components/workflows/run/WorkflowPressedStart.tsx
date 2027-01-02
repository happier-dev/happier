import * as React from 'react';
import type { View } from 'react-native';
import type { WorkflowDefinitionGetResultV1 } from '@happier-dev/protocol/workflows/actionsV1';

import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { Modal } from '@/modal';
import { ServerCredentialAccountScopeBindingProvider, useServerCredentialAccountScopeDisplayBinding } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import { useServerMachineRemoved } from '@/sync/domains/machines/useServerMachineRemoved';
import { useActiveMachineFacts, useActiveServerAccountScopeLifetime, useMachineListForServer } from '@/sync/domains/state/storage';
import { projectWorkflowCaptureMetadata } from '@/sync/domains/workflows/workflowCaptureMetadata';
import { buildWorkflowEditorDraftFromDefinition, firstBlockingWorkflowIssue, toWorkflowRunDefinition, validateWorkflowEditorDraft } from '@/sync/domains/workflows/workflowAuthoring';
import { workflowStepNamesPreview } from '@/sync/domains/workflows/workflowBlockLabel';
import { getWorkflowDefinition } from '@/sync/domains/workflows/workflowDefinitionActions';
import { followWorkflowPlaceChoice, readWorkflowAuthoringTarget, toWorkflowTriggerProject, withWorkflowRunDirectory, type WorkflowAuthoringTarget } from '@/sync/domains/workflows/workflowProjectTarget';
import { accountWorkflowTriggerSets } from '@/sync/domains/workflows/workflowTriggerQuery';
import { getRepositoryWorkflow, type RepositoryWorkflowDefinition } from '@/sync/domains/workflows/workflowRepositoryActions';
import { createWorkflowRunRoute } from '@/sync/domains/workflows/workflowRunRoute';
import type { WorkflowActionOperation } from '@/sync/domains/workflows/callWorkflowAction';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import type { WorkflowProjectTargetV1, WorkflowTriggerProjectV1 } from '@happier-dev/protocol/workflows/workflowWorkspaceV1';
import { t } from '@/text';

import { WorkflowDefaultEngineControls } from '../editor/WorkflowDefaultEngineControls';
import { repositoryWorkflowTitle, resolveRepositoryWorkflowProblem } from '../presentation/repositoryWorkflowPresentation';
import { resolveWorkflowProblemPresentation } from '../presentation/workflowProblemPresentation';
import { resolveUnrememberedWorkflowProject } from '../screens/resolveContextualWorkflowTarget';
import { useWorkflowAuthoringHost } from '../screens/useWorkflowAuthoringHost';
import { useWorkflowEditorAccountMemory } from '../screens/useWorkflowEditorAccountMemory';
import { useWorkflowTriggerSets } from '../triggers/useWorkflowTriggerSets';
import { useWorkflowAccountLifetime, WorkflowAccountLifetimeProvider } from '../workflowAccountScope';
import { takeWorkflowReviewDirectory } from './WorkflowReviewCompositionControl';
import { useWorkflowCatalogEntry, useWorkflowCatalogStart, type WorkflowCatalogEntry } from './useWorkflowCatalogStart';
import { useWorkflowComposerStart } from './useWorkflowComposerStart';
import { useWorkflowRunComposerModal } from './useWorkflowRunComposerModal';
import { useWorkflowStartReview } from './useWorkflowStartReview';

export type WorkflowPressedStartRequest = Readonly<{
    /** A saved Workflow by its id, the catalog entry the pressed row already holds, or a repository's file in its checkout. */
    workflow: Readonly<{ kind: 'saved'; definitionId: string }> | Readonly<{ kind: 'catalog'; entry: WorkflowCatalogEntry }>
        | Readonly<{ kind: 'repository'; project: WorkflowProjectTargetV1; workflow: string }>;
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
        : workflow.kind === 'repository' ? <RepositoryStart {...props} project={workflow.project} workflow={workflow.workflow} />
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

/** The pressed Workflow as it is now; one that can't be read says why over the page. */
function usePressedWorkflow<Workflow>(read: (operation: WorkflowActionOperation & Readonly<{ accountLifetime: ServerAccountScopeLifetime }>) => Promise<Workflow>,
    describeProblem: (error: unknown) => string, onSettled: () => void) {
    const lifetime = usePressedStartLifetime();
    const [workflow, setWorkflow] = React.useState<Workflow | null>(null);
    React.useEffect(() => {
        if (!lifetime?.isCurrent()) { onSettled(); return; }
        const controller = new AbortController();
        void read({ accountLifetime: lifetime, signal: controller.signal }).then(result => {
            if (!controller.signal.aborted) setWorkflow(result);
        }, error => {
            if (controller.signal.aborted) return;
            onSettled();
            if (lifetime.isCurrent()) void Modal.alert(t('workflows.start.workflow'), describeProblem(error));
        });
        return () => controller.abort();
    }, [describeProblem, lifetime, onSettled, read]);
    return workflow;
}

const describeSavedProblem = (error: unknown) => resolveWorkflowProblemPresentation(error).message;
const describeRepositoryProblem = (error: unknown) => {
    const { title, message } = resolveRepositoryWorkflowProblem(error);
    return message ?? title;
};

function RepositoryStart(props: PressedStartProps & Readonly<{ project: WorkflowProjectTargetV1; workflow: string }>) {
    const { project, workflow, onSettled } = props;
    const read = React.useCallback((operation: Parameters<Parameters<typeof usePressedWorkflow>[0]>[0]) =>
        getRepositoryWorkflow({ ...operation, project, workflow }), [project, workflow]);
    const file = usePressedWorkflow(read, describeRepositoryProblem, onSettled);
    return file === null ? null : <RepositoryStartReview file={file} project={project} anchorRef={props.request.anchorRef}
        choosingTests={props.request.choosingTests} onSettled={onSettled} />;
}

/** A repository's file runs in the checkout it was listed in, so its review has no other place to choose. */
function RepositoryStartReview(props: Readonly<{ file: RepositoryWorkflowDefinition; project: WorkflowProjectTargetV1 }>
    & Pick<WorkflowPressedStartRequest, 'anchorRef' | 'choosingTests'> & Pick<PressedStartProps, 'onSettled'>) {
    const { file, project, choosingTests, onSettled } = props;
    const router = useRouter();
    const lifetime = usePressedStartLifetime();
    const { start, composerProps } = useWorkflowComposerStart({ project, accountLifetime: lifetime,
        intentKey: JSON.stringify(['repository', project.machineId, project.directory, file.workflow]),
        onStarted: (result, serverId) => router.push(createWorkflowRunRoute(result.run.id, serverId) as never) });
    const open = React.useRef(start);
    React.useEffect(() => {
        const { branch, document, path, workflow } = file;
        open.current({ id: workflow, name: document.title ?? repositoryWorkflowTitle(path), description: document.description ?? '',
            definition: document.definition, source: { kind: 'repo', workflow }, repositoryBranch: branch });
        onSettled();
    }, [file, onSettled]);
    const review = React.useMemo(() => composerProps && { ...composerProps, choosingTests }, [choosingTests, composerProps]);
    // A file the person hasn't trusted yet is shown before it starts.
    return useWorkflowRunComposerModal({ open: review !== null, props: review, accountLifetime: lifetime,
        anchorRef: props.anchorRef, waitForStart: file.consent !== 'trusted' });
}

function SavedStart(props: PressedStartProps & Readonly<{ definitionId: string }>) {
    const { definitionId, onSettled } = props;
    const read = React.useCallback((operation: Parameters<Parameters<typeof usePressedWorkflow>[0]>[0]) =>
        getWorkflowDefinition({ ...operation, definitionId }), [definitionId]);
    const saved = usePressedWorkflow(read, describeSavedProblem, onSettled);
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
        ...projectWorkflowCaptureMetadata(saved.metadata) }));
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
        const validation = validateWorkflowEditorDraft(draft, { forStart: true, forAuthoring: draft !== savedDraft });
        const issue = firstBlockingWorkflowIssue(validation);
        const definition = validation.normalizedDefinition;
        const { title, description } = saved.metadata;
        return {
            name: title, workflow: definitionId, sourceArtifactId: definitionId,
            source: issue !== null || definition === undefined ? null
                : { kind: 'inline' as const, sourceArtifactId: definitionId, definition: toWorkflowRunDefinition(definition) },
            metadata: { title, ...(description?.trim() ? { description: description.trim() } : {}),
                ...projectWorkflowCaptureMetadata(saved.metadata) },
            inputs: draft.inputs, definition, draftIssue: issue === null ? null : { issue, draft },
            preview: description?.trim() || workflowStepNamesPreview(draft.blocks),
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
