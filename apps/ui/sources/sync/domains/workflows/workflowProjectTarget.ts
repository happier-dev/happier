import type { WorkflowProjectTargetV1, WorkflowTriggerProjectV1 } from '@happier-dev/protocol/workflows';
import type { WorkflowStepExecutionSelection } from '@happier-dev/protocol/workflows/workflowV1';
import { resolveWorkflowProjectTargetMachineV1, WORKFLOW_ACTION_INVOCATION_DIRECTORY_V1, type WorkflowPoolPlacementV1, type WorkflowRunsOnTargetV1 } from '@happier-dev/protocol/workflows/workflowWorkspaceV1';
import { setWorkflowDefaultField } from '@happier-dev/protocol/workflows/workflowDefinitionEditV1';
import type { SessionNonPathDirectoryIntentV1 } from '@happier-dev/protocol/sessions/creation/sessionDirectoryIntentV1';
import type { SessionProjectFilesSourceV1, SessionProjectFilesV1 } from '@happier-dev/protocol/sessions/creation/sessionPlacementSelectionV1';
import { isResolvedSessionProjectFilesV1 } from '@happier-dev/protocol/machines/machineIsolationV1';
import { classifyMachineWorkspaceCheckout, type MachineWorkspaceRefV1, type ManagedWorkspaceTargetRequired } from '@happier-dev/protocol/workspaces/workspaceRefV1';

import { resolveWorkspaceRefByScope } from '@/sync/domains/workspaces/workspaceRefs';
import type { WorkspaceRefV1 } from '@/sync/domains/workspaces/workspaceRefModel';
import type { WorkflowEditorDraft } from '@/sync/domains/workflows/workflowEditorDraft';
import { normalizeWorkspaceRootPath } from '@/sync/domains/workspaces/workspaceScope';
import { formatPathRelativeToHome } from '@/utils/sessions/formatPathRelativeToHome';

/**
 * The one owner of the authored Workflow project target.
 *
 * `workspaceRefId` is a binding to an Account WorkspaceRef, and the daemon
 * rejects the admitted Run with `workspace_conflict` when that ref no longer
 * names the selected directory. The editor therefore may not carry the id
 * along with an edited path: a change either proves the same project and keeps
 * the binding, rebinds to the ref that owns the new path, or drops it.
 *
 * This is only the Workflow value-shape adapter. Which Machine, which starting
 * folder and which checkout are New Session's owners — `MachineSelector`, the
 * shared default-directory policy and the one checkout picker — consumed by
 * `WorkflowProjectTargetControl`; this module turns their choice into the
 * Workflow target and keeps its binding truthful.
 */

type ProjectMutationContext = Readonly<{
    /** The Account server the authored target belongs to. */
    serverId: string | null;
    workspaceRefs: ReadonlyArray<WorkspaceRefV1>;
}>;

/**
 * The conversation can retain a folder intent resolved when the Session starts.
 * A Workflow may name a saved cloud computer and no computer of the person (`WorkflowTriggerProjectV1`).
 */
export type WorkflowAuthoringTarget = WorkflowTriggerProjectV1 | Readonly<{
    machineId: string;
    directory: SessionNonPathDirectoryIntentV1;
    workspaceRefId?: never;
}>;

/** A Machine Pool as a Run's place: the Pool picks the computer when the Run starts. */
export type WorkflowPoolProject = Extract<WorkflowRunsOnTargetV1, { sessionPlacement: WorkflowPoolPlacementV1 }>;

export function isWorkflowPoolProject(target: WorkflowAuthoringTarget | WorkflowPoolProject): target is WorkflowPoolProject {
    return 'sessionPlacement' in target && target.sessionPlacement?.kind === 'pool';
}

export function isWorkflowProjectTarget(target: WorkflowAuthoringTarget): target is WorkflowProjectTargetV1 {
    return typeof target.directory === 'string' && target.machineId !== undefined;
}

/** Everything a Workflow or its trigger set can save as its place: a project on a computer, or a saved cloud computer alone. */
export function isWorkflowTriggerProject(target: WorkflowAuthoringTarget): target is WorkflowTriggerProjectV1 {
    return typeof target.directory === 'string';
}

/**
 * The computer that runs the work. The target's own `machineId` can be the computer that holds the folder instead,
 * when that folder is copied to another one.
 */
export function readWorkflowRunMachineId(target: WorkflowAuthoringTarget | WorkflowPoolProject | null | undefined): string | undefined {
    if (!target) return undefined;
    return isWorkflowPoolProject(target) || isWorkflowTriggerProject(target)
        ? resolveWorkflowProjectTargetMachineV1(target).machineId : target.machineId;
}

/** The folder of another computer that is copied to the one that runs the work, with how the placement says so. */
export function readWorkflowFolderCopy(target: WorkflowAuthoringTarget | null): Readonly<{
    machineId: string;
    directory: string;
    files: Readonly<{ projectFiles: SessionProjectFilesV1; projectFilesSource: SessionProjectFilesSourceV1 }>;
}> | null {
    const placement = target && isWorkflowTriggerProject(target) ? target.sessionPlacement : undefined;
    if (placement?.kind !== 'machine' || placement.projectFiles?.kind !== 'copy_once') return null;
    const { projectFiles, projectFilesSource } = placement;
    return projectFilesSource && 'target' in projectFilesSource && 'machineId' in projectFilesSource.target
        && projectFilesSource.target.machineId !== placement.target.machineId
        ? { machineId: projectFilesSource.target.machineId, directory: projectFilesSource.directory, files: { projectFiles, projectFilesSource } } : null;
}

/** The project names the computer; the definition keeps any folder intent resolved at Session start. */
export function toWorkflowTriggerProject(target: WorkflowAuthoringTarget): WorkflowTriggerProjectV1 {
    return isWorkflowTriggerProject(target) ? target
        : { machineId: target.machineId, directory: WORKFLOW_ACTION_INVOCATION_DIRECTORY_V1 };
}

/** The exact Project bound to a Session's triggers, read from its owner metadata. */
export function readSessionTriggerProject(metadata: Readonly<{ machineId?: string | null; path?: string | null }> | null): WorkflowProjectTargetV1 | undefined {
    const machineId = metadata?.machineId?.trim();
    const directory = metadata?.path?.trim();
    return machineId && directory ? { machineId, directory } : undefined;
}

export type WorkflowConversation = WorkflowStepExecutionSelection['conversation'];

/** The Session chooses its directory at start without an authored path. */
export function startsWorkflowWithoutFolder(conversation: WorkflowConversation): boolean {
    return conversation?.kind === 'fresh' && conversation.directory !== undefined;
}

/** The place a person reads and edits, including the original folder choice when it has no path. */
export function readWorkflowAuthoringTarget<T extends WorkflowTriggerProjectV1 | null>(project: T,
    conversation: WorkflowConversation): T | WorkflowAuthoringTarget {
    if (project === null || project.machineId === undefined || endsWorkflowWithoutFolder(project)) return project;
    const directory = conversation?.kind === 'fresh' ? conversation.directory : undefined;
    return directory ? { machineId: project.machineId, directory } : project;
}

/**
 * The work starts in the Dev Container's own project folder. On a computer the shown place says so itself; on a saved
 * cloud computer the place keeps its preset and only the definition's conversation holds the choice.
 */
export function startsInContainerProjectFolder(target: WorkflowAuthoringTarget | WorkflowPoolProject,
    conversation: WorkflowConversation): boolean {
    const directory = typeof target.directory !== 'string' ? target.directory
        : 'sessionPlacement' in target && target.sessionPlacement?.kind === 'preset' && conversation?.kind === 'fresh' ? conversation.directory : undefined;
    return directory?.kind === 'devcontainerWorkspace';
}

/** Choosing a folder or another kind of computer ends the definition's "no folder"; another plain computer keeps it. */
export function endsWorkflowWithoutFolder(project: WorkflowTriggerProjectV1): boolean {
    return project.directory !== WORKFLOW_ACTION_INVOCATION_DIRECTORY_V1 || project.sessionPlacement !== undefined;
}

/** The person chose where it works, so the definition no longer starts without a folder. */
export function followWorkflowPlaceChoice(draft: WorkflowEditorDraft, project: WorkflowTriggerProjectV1): WorkflowEditorDraft {
    return endsWorkflowWithoutFolder(project) && startsWorkflowWithoutFolder(draft.defaults.conversation)
        ? setWorkflowDefaultField(draft, 'conversation', { kind: 'fresh' }) : draft;
}

/** A folder typed for a Run. A cloud computer that isn't made yet has no folder to choose. */
export function withWorkflowRunDirectory(
    target: WorkflowTriggerProjectV1,
    directory: string,
    context: ProjectMutationContext,
): WorkflowTriggerProjectV1 {
    return setWorkflowProjectDirectory({ ...context, current: target, directory });
}

/** True when the accepted/authored project placement targets a managed or configured Sandbox rather than direct Machine execution. */
export function isWorkflowSandboxSessionPlacement(
    placement: WorkflowProjectTargetV1['sessionPlacement'] | undefined,
): boolean {
    if (!placement) return false;
    return placement.kind === 'in_place'
        || placement.kind === 'preset'
        || (placement.kind === 'machine' && placement.configuredSandbox !== undefined);
}

export function workflowProjectTargetFromCheckout(checkout: WorkspaceRefV1):
    | Readonly<{ kind: 'machine'; target: WorkflowProjectTargetV1 }>
    | ManagedWorkspaceTargetRequired {
    const placement = classifyMachineWorkspaceCheckout(checkout);
    if (placement.kind !== 'machine') return placement;
    const { machineId, rootPath, id } = placement.checkout;
    return {
        kind: 'machine',
        target: { machineId, directory: rootPath, workspaceRefId: id },
    };
}

/**
 * The WorkspaceRef whose root **is** this directory, if the Account holds one.
 *
 * Only exact root identity binds. A ref whose root merely contains the
 * directory describes a different scope than the one the Run would resolve,
 * and guessing it is what produced stale bindings.
 */
export function resolveWorkflowProjectWorkspaceRefId(input: Readonly<{
    machineId: string;
    directory: string;
}> & ProjectMutationContext): string | undefined {
    const rootPath = normalizeWorkspaceRootPath(input.directory);
    const machineId = input.machineId.trim();
    if (rootPath === null || !machineId) return undefined;
    if (!input.serverId) return undefined;
    const result = resolveWorkspaceRefByScope(input.workspaceRefs, { serverId: input.serverId, machineId, rootPath });
    return result.kind === 'resolved' ? result.ref.id : undefined;
}

function withWorkspaceRefId(
    target: Readonly<Pick<WorkflowProjectTargetV1, 'machineId' | 'directory' | 'sessionPlacement'>>,
    workspaceRefId: string | undefined,
): WorkflowProjectTargetV1 {
    return {
        machineId: target.machineId,
        directory: target.directory,
        ...(target.sessionPlacement === undefined ? {} : { sessionPlacement: target.sessionPlacement }),
        ...(workspaceRefId === undefined ? {} : { workspaceRefId }),
    };
}

/**
 * Selects an exact Machine, keeping the directory only when it is copied from
 * another Machine or the Machine is
 * unchanged. A different Machine cannot inherit the previous Machine's path or
 * its project binding.
 */
export function selectWorkflowProjectMachine(input: Readonly<{
    current: WorkflowAuthoringTarget | null;
    machineId: string;
    /** Where this Machine starts, resolved by the shared default-directory policy. */
    defaultDirectory: string;
}> & ProjectMutationContext): WorkflowAuthoringTarget {
    // A folder copied from another Machine stays; its own Machine works in it without a copy.
    const copied = readWorkflowFolderCopy(input.current);
    if (copied && input.serverId) {
        const { files, ...folder } = copied;
        return withWorkspaceRefId({ ...folder, ...(folder.machineId === input.machineId ? {} : { sessionPlacement: {
            kind: 'machine' as const, target: { serverId: input.serverId, machineId: input.machineId }, ...files } }) },
        input.current?.machineId === folder.machineId ? input.current.workspaceRefId
            : resolveWorkflowProjectWorkspaceRefId({ ...folder, serverId: input.serverId, workspaceRefs: input.workspaceRefs }));
    }
    // Choosing the same Machine keeps its folder and returns to its policy.
    if (input.current !== null && input.current.machineId === input.machineId) return setWorkflowProjectSessionPlacement(input.current, undefined);
    if (input.current !== null && !isWorkflowTriggerProject(input.current)) {
        return { machineId: input.machineId, directory: input.current.directory };
    }
    return withWorkspaceRefId(
        { machineId: input.machineId, directory: input.defaultDirectory },
        resolveWorkflowProjectWorkspaceRefId({
            machineId: input.machineId,
            directory: input.defaultDirectory,
            serverId: input.serverId,
            workspaceRefs: input.workspaceRefs,
        }),
    );
}

/**
 * Records an edited or browsed project folder.
 *
 * An unchanged path keeps the existing binding exactly — including a binding
 * this client cannot currently resolve, because an unhydrated Account settings
 * list is not evidence that the ref is gone. Any real change rebinds from the
 * Account's refs, which drops the id when nothing owns the new path.
 */
export function setWorkflowProjectDirectory(input: Readonly<{
    current: WorkflowAuthoringTarget;
    directory: string;
}> & ProjectMutationContext): WorkflowTriggerProjectV1 {
    // A cloud computer that isn't made yet has no folder to choose; its code is chosen on its placement.
    if (input.current.machineId === undefined) return input.current;
    if (isWorkflowProjectTarget(input.current) && input.directory === input.current.directory) return input.current;
    const sameProject = isWorkflowProjectTarget(input.current) && normalizeWorkspaceRootPath(input.directory) !== null
        && normalizeWorkspaceRootPath(input.directory) === normalizeWorkspaceRootPath(input.current.directory);
    const workspaceRefId = sameProject
        ? input.current.workspaceRefId
        : resolveWorkflowProjectWorkspaceRefId({
            machineId: input.current.machineId,
            directory: input.directory,
            serverId: input.serverId,
            workspaceRefs: input.workspaceRefs,
        });
    const previous = isWorkflowProjectTarget(input.current) ? input.current.sessionPlacement : undefined;
    const target = { machineId: input.current.machineId, directory: input.directory };
    if (previous?.kind === 'in_place') {
        return withWorkspaceRefId(sameProject ? { ...target, sessionPlacement: previous } : target, workspaceRefId);
    }
    const source = previous?.projectFilesSource;
    const sessionPlacement = previous && source && 'target' in source && source.target.machineId === input.current.machineId
        ? { ...previous, projectFilesSource: { ...source, directory: input.directory } }
        : previous;
    return withWorkspaceRefId({ ...target, ...(sessionPlacement ? { sessionPlacement } : {}) }, workspaceRefId);
}

export type WorkflowPresetPlacement = Extract<WorkflowProjectTargetV1['sessionPlacement'], { kind: 'preset' }>;

/** A resolved repository or no files need no folder of a computer. */
function needsNoFolder(files: SessionProjectFilesV1 | undefined): boolean {
    return files?.kind === 'none' || files?.kind === 'git_clone' && isResolvedSessionProjectFilesV1(files);
}

/** The files a cloud preset is given: a repository or none as chosen, otherwise only a folder the person chose. */
function presetPlacementFiles(placement: WorkflowPresetPlacement): WorkflowPresetPlacement {
    const { projectFiles, projectFilesSource, ...preset } = placement;
    if (needsNoFolder(projectFiles)) return { ...preset, projectFiles };
    return projectFilesSource ? placement : preset;
}

/**
 * A Pool with the repository or folder chosen for it. Nobody knows yet which computer it will be, so a folder "on it"
 * can't be named, and nothing chosen means no files on any of them, also where a setup brings files of its own.
 */
export function workflowPoolProject({ homeId, poolId }: Readonly<{ homeId: string; poolId: string }>,
    files?: Readonly<{ projectFiles?: SessionProjectFilesV1; projectFilesSource?: SessionProjectFilesSourceV1 }>): WorkflowPoolProject {
    const pool = { kind: 'pool' as const, homeId, poolId };
    return { directory: WORKFLOW_ACTION_INVOCATION_DIRECTORY_V1, sessionPlacement: needsNoFolder(files?.projectFiles)
        ? { ...pool, projectFiles: files?.projectFiles }
        : files?.projectFilesSource ? { ...pool, projectFiles: files.projectFiles ?? { kind: 'copy_once' }, projectFilesSource: files.projectFilesSource }
            : { ...pool, projectFiles: { kind: 'none' } } };
}

/** A place on a saved cloud computer alone, with no computer of the person taking part. */
export function workflowCloudProject(placement: WorkflowPresetPlacement): WorkflowTriggerProjectV1 {
    return { directory: '~', sessionPlacement: presetPlacementFiles(placement) };
}

/**
 * The Workflow's explicit Session placement from the shared Machine picker, saved with the Workflow.
 * An absent selection follows the Machine's policy. The folder and checkout stay.
 *
 * `projectFilesSource` is the folder that is copied, and the folder the fields show. A sandbox on the Workflow's own
 * Machine works in the Workflow's folder, so it takes that one, except the home folder. A cloud preset runs on another
 * Machine: the Workflow's folder may only be this Machine's default, so nothing is copied until a folder is chosen.
 */
export function setWorkflowProjectSessionPlacement(current: WorkflowAuthoringTarget,
    placement: WorkflowProjectTargetV1['sessionPlacement'], sourceServerId?: string | null, machineHomeDir?: string | null): WorkflowAuthoringTarget {
    if (current.machineId === undefined) return placement?.kind === 'preset' ? workflowCloudProject(placement) : current;
    if (!isWorkflowProjectTarget(current)) {
        return placement === undefined ? current
            : setWorkflowProjectSessionPlacement(toWorkflowTriggerProject(current), placement, sourceServerId, machineHomeDir);
    }
    const { sessionPlacement: previous, ...rest } = current;
    if (placement === undefined) return previous === undefined ? current : rest;
    if (placement.kind === 'preset') return { ...rest, sessionPlacement: presetPlacementFiles(placement) };
    if (placement.kind !== 'in_place' && needsNoFolder(placement.projectFiles)) {
        const { projectFilesSource: _previousSource, ...repositoryPlacement } = placement;
        return { ...rest, sessionPlacement: repositoryPlacement };
    }
    return { ...rest, sessionPlacement: placement.kind === 'machine' && sourceServerId && !placement.projectFilesSource
        && formatPathRelativeToHome(current.directory, machineHomeDir || '~') !== '~'
        ? { ...placement, projectFilesSource: {
            target: { serverId: sourceServerId, machineId: current.machineId }, directory: current.directory,
        } } : placement };
}

/** Changes the file method on the saved placement and keeps its exact target and source. */
export function setWorkflowProjectFiles(
    current: WorkflowAuthoringTarget,
    projectFiles: SessionProjectFilesV1 | undefined,
    sourceServerId?: string | null,
    machineHomeDir?: string | null,
): WorkflowAuthoringTarget {
    if (!isWorkflowTriggerProject(current) || !current.sessionPlacement || current.sessionPlacement.kind === 'in_place') return current;
    const { projectFiles: previous, ...placement } = current.sessionPlacement;
    if (previous === projectFiles) return current;
    return setWorkflowProjectSessionPlacement(current, projectFiles === undefined ? placement : { ...placement, projectFiles }, sourceServerId, machineHomeDir);
}

/** A selected Project folder becomes both the Workflow binding and its exact Copy once source. */
export function setWorkflowProjectFilesSource(
    current: WorkflowAuthoringTarget,
    source: Pick<MachineWorkspaceRefV1, 'id' | 'serverId' | 'machineId' | 'rootPath'>,
): WorkflowAuthoringTarget {
    if (!isWorkflowTriggerProject(current) || !current.sessionPlacement || current.sessionPlacement.kind === 'in_place') return current;
    return {
        machineId: source.machineId,
        directory: source.rootPath,
        workspaceRefId: source.id,
        sessionPlacement: {
            ...current.sessionPlacement,
            projectFiles: { kind: 'copy_once' },
            projectFilesSource: {
                target: { serverId: source.serverId, machineId: source.machineId },
                directory: source.rootPath,
            },
        },
    };
}
