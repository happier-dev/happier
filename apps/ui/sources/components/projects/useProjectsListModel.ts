import { ActionApprovalRequestCreatedResultAnswerSchema } from '@happier-dev/protocol/actions/actionApprovalRequestCreatedResultV1';
import * as React from 'react';

import { t } from '@/text';
import { useAccountInventoryDemand, useActiveServerAccountScope, useWorkspaceRefs, usePinnedWorkspaceRefIds, useProjectOrganizations, useProjectAccountRows, useIsDataReady, useActiveMachineFacts, useIsActiveMachineListSettled } from '@/sync/domains/state/storage';
import { isProjectAccountRowsCensusComplete } from '@/sync/store/domains/projectAccountRows';
import type { WorkspaceRefUnconfirmed } from './detail/useWorkspaceRefById';
import { isManagedWorkspaceRefV2, projectWorkspaceRefV1, workspaceAddressFromRefV2, type QualifiedProjectKeyV1, type WorkspaceAddressV2 } from '@happier-dev/protocol/workspaces';
import { useActiveServerSnapshot } from '@/hooks/server/useActiveServerSnapshot';
import { openMachinePathBrowserModal } from '@/components/ui/pathBrowser/openMachinePathBrowserModal';
import { Modal } from '@/modal';
import { resolveActionExecutionErrorMessage } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
import { alertActionFailure } from '@/utils/errors/alertActionFailure';
import { useWorkspaceSyncRelationshipSummaries, resolveWorkspaceSyncStatusScope } from '@/sync/domains/sessionHandoff/useWorkspaceSyncRelationshipSummaries';
import { projectWorkspaceSyncSetAttentionByWorkspaceRefId } from '@/sync/domains/sessionHandoff/workspaceSyncRelationshipModel';
import { formatWorkspaceSyncSetAttention, presentWorkspaceSyncFailure } from '@/sync/domains/sessionHandoff/workspaceSyncPresentation';
import { updateProjectWorkspace, forgetProjectWorkspace } from '@/sync/ops/actions/projectWorkspaceActions';
import { terminateWorkspaceSyncRelationship } from '@/sync/ops/actions/workspaceSyncRelationshipActions';
import { resolveMachineActionCandidates } from '@/utils/sessions/resolveMachineActionCandidates';
import type { WorkspaceRefV1 } from '@/sync/domains/workspaces/workspaceRefModel';

import { buildProjectsListGroups } from './projectsListGrouping';
import { resolveWorkspaceRefDisplayName } from './resolveWorkspaceRefDisplayName';
import { buildProjectGroupDisplayIndex, projectGroupIdentityKey } from '@/sync/domains/workspaces/projectGroupDisplay';
import { useOpenProject } from './useOpenProject';
import { seedAndOpenProjectDraft } from './activation/projectOpenDraftSeed';
import { useAddProjectFromRemoteWorkspace } from './useAddProjectFromRemoteWorkspace';
import { useNavigateToProjectOpen } from './activation/projectOpenPresentation';
import { captureActiveServerAccountScopeLifetime, selectActiveServerAccountScopeForServer } from '@/sync/domains/scope/activeServerAccountScope';
import { ProjectVisibilitySetOutputV1Schema } from '@happier-dev/protocol/projects/projectVisibilityV1';
import { createFrontDoorActionExecute } from '@/sync/ops/actions/frontDoorRuntimeActionExecutor';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import { useProjectsSourcesComposition } from './useProjectsSourcesComposition';
import { retainDeep } from '@/sync/domains/state/structuralSharing';
import { buildProjectsTreeHiddenItems, buildProjectsTreeProjects, type ProjectsTreeMachineFacts, type ProjectsTreeProject } from './projectsTreeRows';
import { useProjectsTreeEnvironments } from './useProjectsTreeEnvironments';
import { useLayoutPresentationActive } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { storage } from '@/sync/domains/state/storage';
import { listSessionFolders } from '@/utils/sessions/recentPaths';
import { readSessionListRowsForServerId } from '@/sync/domains/session/listing/sessionListRowStateLookup';
import { formatPathRelativeToHome } from '@/utils/sessions/formatPathRelativeToHome';
import { isWorkspacePathWithinRootV1 } from '@happier-dev/protocol/workspaces';
import { resolveWorkspacePathBasenameV1 } from '@happier-dev/protocol/workspaces/workspaceRefResolutionV1';
import { resolveSettledMachineDisplayNames } from '@/utils/sessions/machineDisplayNames';
import { useProjectMachineDisplays } from './useProjectMachineDisplays';
import { useMachinePresenceSummaries } from '@/sync/domains/machines/reachability/useMachinePresenceSummary';
import { resolveWorkspaceRefByAddress } from '@/sync/domains/workspaces/workspaceRefs';
import { isActionApprovalDeclinedErrorCode, type ActionApprovalRequestCreatedResult,
    type ActionExecuteFailure, type ActionExecuteResult } from '@happier-dev/protocol/actions/actionExecutionResult';
import { workspaceScopeFromProject } from '@/sync/domains/workspaces/workspaceScope';
import { buildProjectNewSessionOrigin, buildProjectNewSessionSeed } from './detail/projectRouteState';
import { readManagedLaunchName } from '@/components/approvals/approvalReferenceReading';
import { useManagedMachineInventory } from '@/components/settings/machines/managed/useManagedMachineInventory';

type ProjectHideUndo = Readonly<{ isCurrent(): boolean; undo(): Promise<boolean> }>;

/**
 * The one model of the Projects list — its grouping (pinned, then per machine), each project's
 * subtitle and attention, and every action on a project — shared by the Projects page and the
 * Projects column, so the two can never disagree about what a project is or what it does.
 */
/** A Session folder no checkout covers yet: its Add opens it through Project Open on its Machine. */
const SESSION_FOLDER_KEY_PREFIX = 'session-folder:';
const EMPTY_SERVER_IDS: readonly string[] = Object.freeze([]);

/** The person's own No changed nothing and needs no explanation. */
function alertProjectSaveFailure(result: Readonly<{ ok: boolean; errorCode?: string }>): void {
    if (!result.ok && isActionApprovalDeclinedErrorCode(result.errorCode)) return;
    alertActionFailure({ reason: resolveActionExecutionErrorMessage(result, t('common.saveError')), code: result.errorCode ?? null });
}

function alertProjectRemovalFailure(failure: ActionExecuteFailure, fallbackMessage?: string): void {
    if (isActionApprovalDeclinedErrorCode(failure.errorCode)) return;
    const presentation = presentWorkspaceSyncFailure(failure, undefined, fallbackMessage);
    alertActionFailure({
        reason: presentation?.message ?? fallbackMessage ?? t('projects.actions.removeStopSyncingFailed'),
        code: presentation?.code ?? null,
        context: Object.fromEntries(presentation?.technicalDetails.map(({ key, value }) => [key, value]) ?? []),
    });
}

export function useProjectsListModel() {
    const navigateToOpen = useNavigateToProjectOpen();
    const openProject = useOpenProject();
    const activeServer = useActiveServerSnapshot();
    const allMachines = useActiveMachineFacts();
    // A presented Projects list draws the Project rows and the roster: a launch to it reads them with it (its
    // Session folders are read when their menu opens).
    useAccountInventoryDemand(['projectRows', 'machines', 'authoringMemory'], useLayoutPresentationActive());
    const activeScope = useActiveServerAccountScope();
    const accountScope = selectActiveServerAccountScopeForServer(activeScope, activeServer.serverId);
    // The Machine inventory has arrived (or the account is synced and genuinely has none).
    const machinesReady = useIsDataReady() || allMachines.length > 0;
    // Only a settled Machine list says a Machine is gone. Missing from a list still arriving is resolving: its rows leave the
    // name out until it lands, never "Removed machine" (QA-WAVE-1115 H6; apps/ui AGENTS "resolving is its own state").
    const machineListSettled = useIsActiveMachineListSettled();
    // Subscribe to this Home's actual Machine facts, not the request revision of
    // every Home. The presence owner also keeps grace expiry and recovery live.
    const allMachineIds = React.useMemo(() => allMachines.map(machine => machine.id), [allMachines]);
    const machinePresence = useMachinePresenceSummaries(activeServer.serverId, allMachineIds);
    const addFirstMachines = React.useMemo(() => resolveMachineActionCandidates(accountScope, allMachines),
        [accountScope, allMachines, machinePresence]);

    const workspaceRefsV1 = useWorkspaceRefs();
    const pinnedWorkspaceRefIdsV1 = usePinnedWorkspaceRefIds();
    const projectOrganizations = useProjectOrganizations();
    const [projectHideUndo, setProjectHideUndo] = React.useState<ProjectHideUndo | null>(null);
    const [projectActionApproval, setProjectActionApproval] = React.useState<Readonly<{
        request: ActionApprovalRequestCreatedResult; isCurrent(): boolean;
    }> | null>(null);
    const rememberApproval = React.useCallback((result:
        | Awaited<ReturnType<typeof updateProjectWorkspace>>
        | Awaited<ReturnType<typeof terminateWorkspaceSyncRelationship>>) => {
        if (!result.ok || !('kind' in result) || result.kind !== 'approval_request_created') return;
        const lifetime = captureActiveServerAccountScopeLifetime();
        if (lifetime?.isCurrent()) setProjectActionApproval({ request: result, isCurrent: lifetime.isCurrent });
    }, []);
    // Relationship intent is read from the canonical Account row projection;
    // Projects keeps no relationship state of its own.
    const workspaceSyncRelationships = useWorkspaceSyncRelationshipSummaries(undefined, activeServer.serverId);
    const workspaceSyncAttentionByRefId = React.useMemo(
        () => projectWorkspaceSyncSetAttentionByWorkspaceRefId(workspaceSyncRelationships),
        [workspaceSyncRelationships],
    );
    /** A checkout's Workspace sync trouble in words ("2 links unavailable"), or null when it has none. */
    const workspaceAttentionLabel = React.useCallback((workspaceRef: WorkspaceRefV1) => {
        const attention = workspaceSyncAttentionByRefId.get(workspaceRef.id);
        return attention ? formatWorkspaceSyncSetAttention(attention) : null;
    }, [workspaceSyncAttentionByRefId]);
    const workspaceSubtitleLines = React.useCallback((workspaceRef: WorkspaceRefV1) => {
        const attention = workspaceSyncAttentionByRefId.get(workspaceRef.id);
        return attention?.conflictedLinkCount || attention?.unknownLinkCount ? 2 : 1;
    }, [workspaceSyncAttentionByRefId]);

    const machinesById = React.useMemo(() => {
        return new Map(allMachines.map((machine) => [machine.id, machine] as const));
    }, [allMachines]);

    const groups = React.useMemo(() => {
        const listed = buildProjectsListGroups({
            activeServerId: String(activeServer.serverId ?? '').trim(),
            workspaceRefs: Array.isArray(workspaceRefsV1) ? workspaceRefsV1 : [],
            pinnedWorkspaceRefIds: Array.isArray(pinnedWorkspaceRefIdsV1) ? pinnedWorkspaceRefIdsV1 : [],
            projectOrganizations,
        });
        return { ...listed, projectDisplays: buildProjectGroupDisplayIndex(workspaceRefsV1, projectOrganizations) };
    }, [activeServer.serverId, pinnedWorkspaceRefIdsV1, projectOrganizations, workspaceRefsV1]);

    const treeRefs = React.useMemo(() => [...groups.projectGroups, ...groups.hiddenProjectGroups]
        .flatMap(group => group.items), [groups.projectGroups, groups.hiddenProjectGroups]);
    const composition = useProjectsSourcesComposition();
    // Display metadata can already be known while the full Machine content is
    // still opening. Use that canonical projection rather than waiting for it.
    const machineDisplays = useProjectMachineDisplays(allMachines);
    // One naming owner for every Machine the tree shows: listed Machines with the same name get the
    // suffix the pickers use, and a checkout on a Machine this Home no longer lists says so. A Machine whose name is still
    // loading has none yet (never "Loading…", owner 11-15): its rows leave it out until the name arrives.
    const machineNames = React.useMemo(() => resolveSettledMachineDisplayNames(machineDisplays), [machineDisplays]);
    // The Machine facts the tree shows (name, home directory, online), retained while equal: a daemon,
    // key or resource publication replaces Machine records without changing any of them.
    const previousTreeMachines = React.useRef<Readonly<Record<string, ProjectsTreeMachineFacts>> | undefined>(undefined);
    const treeMachines = React.useMemo(() => {
        const presenceById = new Map(allMachines.map((machine, index) => [machine.id, machinePresence[index]] as const));
        const next: Record<string, ProjectsTreeMachineFacts> = {};
        for (const machineId of new Set([...machinesById.keys(), ...machineNames.keys()])) {
            const reachability = accountScope ? presenceById.get(machineId)?.reachability ?? 'unknown' : 'unknown';
            next[machineId] = { name: machineNames.get(machineId) ?? null, homeDir: machinesById.get(machineId)?.metadata?.homeDir ?? null,
                online: reachability === 'unknown' ? null : reachability === 'reachable' };
        }
        return previousTreeMachines.current = retainDeep(previousTreeMachines.current, next);
    }, [accountScope, allMachines, machineNames, machinePresence, machinesById]);
    const readTreeMachine = React.useCallback((machineId: string) => treeMachines[machineId]
        ?? { name: null, homeDir: null, online: null, unlisted: machineListSettled }, [machineListSettled, treeMachines]);
    const managedServerIds = React.useMemo(
        () => (treeRefs.some(isManagedWorkspaceRefV2) && activeServer.serverId ? [activeServer.serverId] : EMPTY_SERVER_IDS),
        [activeServer.serverId, treeRefs],
    );
    const { machinesByServerId } = useManagedMachineInventory(managedServerIds);
    const managedNames = React.useMemo(() => new Map(machinesByServerId[activeServer.serverId]?.map(row =>
        [row.id, readManagedLaunchName(row)] as const)), [activeServer.serverId, machinesByServerId]);
    const readManagedName = React.useCallback((serverId: string, managedId: string) =>
        areServerProfileIdentifiersEquivalent(serverId, activeServer.serverId) ? managedNames.get(managedId) ?? null : null,
    [activeServer.serverId, managedNames]);
    const previousTreeProjects = React.useRef<{ visible: ProjectsTreeProject[]; hidden: ProjectsTreeProject[] }>({ visible: [], hidden: [] });
    const treeProjection = React.useMemo(() => {
        const project = (projectGroups: typeof groups.projectGroups, previousProjects: ProjectsTreeProject[]) => buildProjectsTreeProjects({
            previousProjects,
            groups: projectGroups, projectName: ref => groups.projectDisplays.get(projectGroupIdentityKey(projectWorkspaceRefV1(ref)))?.title ?? null,
            machine: readTreeMachine, managedName: readManagedName,
            sources: composition.sources, teamName: composition.teamName,
        });
        // Wait for the Machine inventory before rendering checkout paths and Machine names.
        if (!machinesReady) {
            previousTreeProjects.current = { visible: [], hidden: [] };
            return { treeProjects: [], hiddenTreeProjects: [], hiddenItems: [] };
        }
        const hiddenTreeProjects = project(groups.hiddenProjectGroups, previousTreeProjects.current.hidden);
        const treeProjects = project(groups.projectGroups, previousTreeProjects.current.visible);
        previousTreeProjects.current = { visible: treeProjects, hidden: hiddenTreeProjects };
        return { treeProjects, hiddenTreeProjects, hiddenItems: buildProjectsTreeHiddenItems(hiddenTreeProjects) };
    }, [composition.sources, composition.teamName, groups.hiddenProjectGroups, groups.projectGroups, groups.projectDisplays, machinesReady, readTreeMachine, readManagedName]);
    const newSessionHere = React.useCallback(async (ref: WorkspaceRefV1): Promise<ActionExecuteResult> => {
        const lifetime = captureActiveServerAccountScopeLifetime();
        const retired = { ok: false as const, errorCode: 'action_account_scope_changed', error: 'action_account_scope_changed' };
        if (!lifetime?.isCurrent() || !areServerProfileIdentifiersEquivalent(lifetime.scope.serverId, ref.serverId)) return retired;
        const target = resolveWorkspaceRefByAddress(treeRefs, workspaceAddressFromRefV2(ref));
        const unavailable = { ok: false as const, errorCode: 'workspace_ref_unavailable', error: 'workspace_ref_unavailable' };
        if (target.kind !== 'resolved') return unavailable;
        const scope = workspaceScopeFromProject(target.ref, target.ref.rootPath);
        const origin = scope.workspace ? buildProjectNewSessionOrigin({
            scope: lifetime.scope, workspace: scope.workspace, page: 'overview', routeParams: {},
        }) : undefined;
        if (origin === null) return unavailable;
        const { createDefaultActionExecutor } = await import('@/sync/ops/actions/defaultActionExecutor');
        if (!lifetime.isCurrent()) return retired;
        const seed = buildProjectNewSessionSeed(scope, origin);
        const result = await createFrontDoorActionExecute(createDefaultActionExecutor())('session.authoring.open', {
            seed,
        }, { surface: 'ui', authority: 'present_user', serverId: lifetime.scope.serverId,
            expectedAccountId: lifetime.scope.accountId });
        if (lifetime.isCurrent()) {
            const approval = result.ok ? ActionApprovalRequestCreatedResultAnswerSchema.safeParse(result.result) : null;
            if (approval?.success) setProjectActionApproval({ request: approval.data, isCurrent: lifetime.isCurrent });
        }
        return result;
    }, [treeRefs]);
    const saveAsSource = React.useCallback((ref: WorkspaceRefV1, draft?: Parameters<typeof composition.saveAsSource>[1]) => {
        const resolved = resolveWorkspaceRefByAddress(treeRefs, workspaceAddressFromRefV2(ref));
        return resolved.kind === 'resolved' ? composition.saveAsSource(resolved.ref, draft) : Promise.resolve(resolved);
    }, [composition.saveAsSource, treeRefs]);

    const openWorkspace = React.useCallback((ref: WorkspaceRefV1) => openProject(ref.id, {
        workspaceAddress: workspaceAddressFromRefV2(ref),
    }), [openProject]);
    /**
     * A tree leaf (visible or hidden) opens its exact accepted checkout, resolved by full address; an Environment row
     * opens that Environment on the checkout's Project Deployments page.
     */
    const openTreeRef = React.useCallback((refId: string, address?: WorkspaceAddressV2, environmentId?: string, database?: string) => {
        if (!address || address.workspaceId !== refId) return;
        const resolution = resolveWorkspaceRefByAddress(treeRefs, address);
        if (resolution.kind !== 'resolved') return;
        if (environmentId) void openProject(resolution.ref.id, { workspaceAddress: workspaceAddressFromRefV2(resolution.ref), environmentId,
            ...(database ? { database } : {}) });
        else openWorkspace(resolution.ref);
    }, [openProject, openWorkspace, treeRefs]);
    const setProjectHidden = React.useCallback(async (project: QualifiedProjectKeyV1 | WorkspaceRefV1, hidden: boolean) => {
        const target = 'rootPath' in project ? projectWorkspaceRefV1(project) : project;
        if (!areServerProfileIdentifiersEquivalent(target.serverId, activeServer.serverId)) return false;
        const lifetime = captureActiveServerAccountScopeLifetime();
        if (!lifetime?.isCurrent() || !areServerProfileIdentifiersEquivalent(lifetime.scope.serverId, target.serverId)) return false;
        const row = projectOrganizations.find(candidate => areServerProfileIdentifiersEquivalent(candidate.key.serverId, target.serverId)
            && candidate.key.projectKey === target.projectKey);
        const { createDefaultActionExecutor } = await import('@/sync/ops/actions/defaultActionExecutor');
        if (!lifetime.isCurrent()) return false;
        const executor = createDefaultActionExecutor();
        const result = await executor.execute('projects.visibility.set', {
            target, expectedRevision: row?.revision ?? 'absent', hidden,
        }, { surface: 'ui', serverId: target.serverId });
        if (!lifetime.isCurrent()) return false;
        const receipt = result.ok ? ProjectVisibilitySetOutputV1Schema.safeParse(result.result) : null;
        if (!receipt?.success || !receipt.data.ok) {
            alertProjectSaveFailure(receipt?.success ? receipt.data : result);
            return false;
        }
        if (hidden) {
            const revision = receipt.data.revision;
            const undo: ProjectHideUndo = { isCurrent: lifetime.isCurrent, async undo() {
                if (!lifetime.isCurrent()) return false;
                const restored = await executor.execute('projects.visibility.set', {
                    target, expectedRevision: revision, hidden: false,
                }, { surface: 'ui', serverId: target.serverId });
                if (!lifetime.isCurrent()) return false;
                const restoredReceipt = restored.ok ? ProjectVisibilitySetOutputV1Schema.safeParse(restored.result) : null;
                const ok = restoredReceipt?.success === true && restoredReceipt.data.ok;
                if (!ok) alertProjectSaveFailure(restoredReceipt?.success ? restoredReceipt.data : restored);
                setProjectHideUndo(current => current === undo ? null : current);
                return ok;
            } };
            setProjectHideUndo(undo);
        } else {
            setProjectHideUndo(null);
        }
        return true;
    }, [activeServer.serverId, projectOrganizations]);

    /** "Already a project · Open" while adding one: picking it adds it to the list like any other folder, then opens it. */
    const addExistingProject = React.useCallback((existingRef: WorkspaceRefV1) => {
        const waiting = [...groups.hiddenProjectGroups, ...groups.unlistedProjectGroups].find(group =>
            group.items.some(item => item.id === existingRef.id && item.serverId === existingRef.serverId));
        if (waiting) void setProjectHidden(waiting.projectKey, false);
        void openProject(existingRef.id, { workspaceAddress: workspaceAddressFromRefV2(existingRef) });
    }, [groups.hiddenProjectGroups, groups.unlistedProjectGroups, openProject, setProjectHidden]);

    const addProjectToMachine = React.useCallback(async (machineId: string) => {
        const serverId = String(activeServer.serverId ?? '').trim();
        if (!serverId) return;
        const lifetime = captureActiveServerAccountScopeLifetime();
        if (!lifetime?.isCurrent() || lifetime.scope.serverId !== serverId) return;
        const selected = await openMachinePathBrowserModal({
            machineId,
            serverId,
            title: t('projects.open.aFolder'),
            // The folder picker starts at the Machine's home, not the filesystem root.
            initialPath: machinesById.get(machineId)?.metadata?.homeDir ?? null,
            selectionMode: 'directory',
            // The picker names the Machine and lets the person browse another; the folder comes back with it.
            allowMachineChange: true,
            onOpenExistingProject: addExistingProject,
        });
        if (!selected || !lifetime.isCurrent()) return;
        await seedAndOpenProjectDraft({ lifetime, selection: { serverId, machineId: selected.machineId, source: { kind: 'folder', path: selected.path },
            materialization: { kind: 'attach' } }, navigate: navigateToOpen });
    }, [activeServer.serverId, addExistingProject, machinesById, navigateToOpen]);

    const addProjectFromRemoteWorkspace = useAddProjectFromRemoteWorkspace(addExistingProject);
    const addRemote = React.useMemo(() => {
        const serverId = String(activeServer.serverId ?? '').trim();
        return serverId ? { serverId, onAdd: addProjectFromRemoteWorkspace } : null;
    }, [activeServer.serverId, addProjectFromRemoteWorkspace]);

    const pinnedIdSet = React.useMemo(() => {
        return new Set(Array.isArray(pinnedWorkspaceRefIdsV1) ? pinnedWorkspaceRefIdsV1 : []);
    }, [pinnedWorkspaceRefIdsV1]);

    const togglePinned = React.useCallback(async (workspaceRefId: string) => {
        const serverId = String(activeServer.serverId ?? '').trim();
        if (!serverId) return;
        const id = String(workspaceRefId ?? '').trim();
        if (!id) return;
        const result = await updateProjectWorkspace({
            serverId,
            workspaceId: id,
            pinned: !pinnedIdSet.has(id),
        });
        rememberApproval(result);
        if (!result.ok) {
            alertProjectSaveFailure(result);
        }
    }, [activeServer.serverId, pinnedIdSet, rememberApproval]);

    /**
     * The person's grouping (owner 11-08): each checkout joins the Project `projectKey`, or `'self'` separates it,
     * through `projects.workspace.update` (the same Action agents use). A Project with several checkouts moves whole.
     */
    const groupCheckouts = React.useCallback(async (refs: readonly WorkspaceRefV1[], projectKey: string) => {
        for (const ref of refs) {
            const result = await updateProjectWorkspace({ serverId: ref.serverId, workspaceId: ref.id, projectKey });
            rememberApproval(result);
            if (!result.ok) { alertProjectSaveFailure(result); return; }
            // A checkout the person separated is a Project they made: it stays in the list (the one visibility write).
            if (projectKey === 'self' && 'workspaceRef' in result) {
                await setProjectHidden(projectWorkspaceRefV1(result.workspaceRef), false);
            }
        }
    }, [rememberApproval, setProjectHidden]);

    const renameProject = React.useCallback(async (workspaceRef: WorkspaceRefV1) => {
        const serverId = String(activeServer.serverId ?? '').trim();
        if (!serverId) return;
        const currentLabel = resolveWorkspaceRefDisplayName(workspaceRef);
        const lifetime = captureActiveServerAccountScopeLifetime();
        if (!lifetime?.isCurrent() || !areServerProfileIdentifiersEquivalent(lifetime.scope.serverId, workspaceRef.serverId)) return;
        const newName = await Modal.prompt(
            t('sessionsList.renameWorkspacePromptTitle'),
            undefined,
            {
                defaultValue: currentLabel,
                placeholder: t('sessionsList.renameWorkspacePromptPlaceholder'),
                confirmText: t('common.save'),
                cancelText: t('common.cancel'),
            },
        );
        if (newName == null) return;
        const trimmed = newName.trim();
        if (!trimmed) return;

        const result = await updateProjectWorkspace({
            serverId,
            workspaceId: workspaceRef.id,
            label: trimmed,
        }, lifetime);
        rememberApproval(result);
        if (!result.ok) {
            alertProjectSaveFailure(result);
        }
    }, [activeServer.serverId, rememberApproval]);

    const resetProjectName = React.useCallback(async (workspaceRef: WorkspaceRefV1) => {
        const serverId = String(activeServer.serverId ?? '').trim();
        if (!serverId) return;
        const result = await updateProjectWorkspace({
            serverId: workspaceRef.serverId,
            workspaceId: workspaceRef.id,
            label: null,
        });
        rememberApproval(result);
        if (!result.ok) {
            alertProjectSaveFailure(result);
        }
    }, [activeServer.serverId, rememberApproval]);

    const removeProject = React.useCallback(async (workspaceRef: WorkspaceRefV1) => {
        const serverId = String(activeServer.serverId ?? '').trim();
        if (!serverId) return;
        const id = String(workspaceRef.id ?? '').trim();
        if (!id) return;

        const lifetime = captureActiveServerAccountScopeLifetime();
        if (!lifetime?.isCurrent() || !areServerProfileIdentifiersEquivalent(lifetime.scope.serverId, workspaceRef.serverId)) return;
        let removal = await forgetProjectWorkspace({ serverId, workspaceId: id }, lifetime);
        if (removal.ok && 'kind' in removal) { rememberApproval(removal); return removal; }

        if (!removal.ok && removal.errorCode === 'workspace_ref_in_use') {
            const details = 'details' in removal ? removal.details : null;
            const ids = details && typeof details === 'object' && 'relationshipIds' in details ? details.relationshipIds : null;
            const blockingRelationshipIds = Array.isArray(ids) ? ids.filter((id): id is string => typeof id === 'string') : [];
            if (!blockingRelationshipIds.length) { Modal.alert(t('common.error'), t('projects.actions.removeStopSyncingFailed')); return; }
            const blocking = workspaceSyncRelationships.filter(
                (summary) => blockingRelationshipIds.includes(summary.relationshipId),
            );
            if (blocking.length !== blockingRelationshipIds.length) {
                alertProjectRemovalFailure(removal, t('projects.actions.removeStopSyncingFailed'));
                return removal;
            }
            for (const summary of blocking) {
                if (!lifetime.isCurrent()) return;
                const scope = resolveWorkspaceSyncStatusScope(summary);
                const stopped = await terminateWorkspaceSyncRelationship({
                    controllerMachineId: scope.controllerMachineId,
                    relationshipId: scope.relationshipId,
                }, lifetime);
                rememberApproval(stopped);
                if (stopped.ok && 'kind' in stopped) return stopped;
                if (!stopped.ok) {
                    alertProjectRemovalFailure(stopped);
                    return stopped;
                }
            }
            removal = await forgetProjectWorkspace({ serverId, workspaceId: id }, lifetime);
            if (removal.ok && 'kind' in removal) { rememberApproval(removal); return removal; }
        }

        if (!removal.ok) {
            alertProjectRemovalFailure(removal);
        }
        return removal;
    }, [
        activeServer.serverId,
        workspaceSyncRelationships,
        rememberApproval,
    ]);

    /**
     * Show a Project in the list (owner 11-08): a hidden Project's Show, the visibility write
     * `projects.visibility.set {hidden:false}` by the key both hosts draw.
     */
    const showHiddenProject = React.useCallback((key: string) => {
        const group = [...groups.hiddenProjectGroups, ...groups.unlistedProjectGroups].find(candidate => candidate.projectKey.projectKey === key);
        if (group) void setProjectHidden(group.projectKey, false);
    }, [groups.hiddenProjectGroups, groups.unlistedProjectGroups, setProjectHidden]);
    /**
     * "From your sessions" in the + menu: every folder a Session of this Account ran in that is not in the list yet,
     * on any Machine, named like the tree's rows. Folders with an accepted checkout come first (their Add
     * lists and opens the Project); a folder no checkout covers (no SCM, so no automatic checkout) opens through Project Open on
     * its Machine, which adds it. Built when the menu opens, never while it is closed; an empty read draws no entry.
     */
    const readFromSessions = React.useCallback(() => {
        const accepted = buildProjectsTreeProjects({ groups: groups.unlistedProjectGroups,
            projectName: ref => groups.projectDisplays.get(projectGroupIdentityKey(projectWorkspaceRefV1(ref)))?.title ?? null,
            machine: readTreeMachine, managedName: readManagedName });
        const refs = Array.isArray(workspaceRefsV1) ? workspaceRefsV1 : [];
        const serverId = activeServer.serverId;
        // The Session list census of this Home: the rows the sessions list itself draws.
        const sessions = Object.values(readSessionListRowsForServerId(storage.getState().sessionListRowsByServerId, serverId) ?? {});
        const refsByMachineId = new Map<string, typeof refs>();
        for (const ref of refs) {
            const existing = refsByMachineId.get(ref.machineId);
            if (existing) existing.push(ref);
            else refsByMachineId.set(ref.machineId, [ref]);
        }
        const folders = listSessionFolders(sessions, serverId).filter(folder => {
            const machineRefs = refsByMachineId.get(folder.machineId);
            return !machineRefs || !machineRefs.some(ref => isWorkspacePathWithinRootV1(folder.path, ref.rootPath));
        });
        return [...accepted, ...folders.map((folder): ProjectsTreeProject => {
            const name = resolveWorkspacePathBasenameV1(folder.path) ?? folder.path;
            const where = readTreeMachine(folder.machineId);
            const key = `${SESSION_FOLDER_KEY_PREFIX}${folder.machineId}:${folder.path}`;
            return { key, name, checkouts: [{ refId: key, machineId: folder.machineId,
                machineName: where.unlisted ? t('machine.unlistedMachine') : where.name, label: name,
                path: formatPathRelativeToHome(folder.path, where.homeDir ?? undefined), attention: null,
                ...(where.online === false ? { offline: true } : {}) }] };
        })];
    }, [activeServer.serverId, groups.unlistedProjectGroups, groups.projectDisplays, readManagedName, readTreeMachine, workspaceRefsV1]);
    const addFromSessions = React.useCallback((key: string) => {
        if (!key.startsWith(SESSION_FOLDER_KEY_PREFIX)) {
            const ref = groups.unlistedProjectGroups.find(group => group.projectKey.projectKey === key)?.items[0];
            if (ref) addExistingProject(ref);
            return;
        }
        const rest = key.slice(SESSION_FOLDER_KEY_PREFIX.length);
        const separator = rest.indexOf(':');
        const serverId = String(activeServer.serverId ?? '').trim();
        const lifetime = captureActiveServerAccountScopeLifetime();
        if (separator <= 0 || !serverId || !lifetime?.isCurrent() || lifetime.scope.serverId !== serverId) return;
        void seedAndOpenProjectDraft({ lifetime, selection: { serverId, machineId: rest.slice(0, separator),
            source: { kind: 'folder', path: rest.slice(separator + 1) }, materialization: { kind: 'attach' } }, navigate: navigateToOpen });
    }, [activeServer.serverId, addExistingProject, groups.unlistedProjectGroups, navigateToOpen]);
    const fromSessions = React.useMemo(() => ({ read: readFromSessions, onAdd: addFromSessions }), [readFromSessions, addFromSessions]);

    /** "Group with…" targets: the other Projects in the list, named like their rows. Read when a menu opens. */
    const { treeProjects } = treeProjection;
    const readGroupTargets = React.useCallback((exceptKey: string) => treeProjects.filter(project => project.key !== exceptKey).map(project => {
        const only = project.checkouts.length === 1 ? project.checkouts[0] : null;
        return { key: project.key, title: project.name, ...(only ? { subtitle: [only.machineName, only.path].filter(Boolean).join(' · ') } : {}) };
    }), [treeProjects]);

    const hasAnyProjects = groups.projectGroups.length > 0 || groups.hiddenProjectGroups.length > 0;
    // Until the opened census is complete, an empty tree is not "no Projects": the rows are still
    // loading, or the read failed and nothing was removed (the column and page say which).
    const census = useProjectAccountRows();
    const censusComplete = isProjectAccountRowsCensusComplete(census);
    const censusStatus = census?.status ?? 'idle';
    const rowsUnconfirmed = React.useMemo((): WorkspaceRefUnconfirmed | null => (
        !hasAnyProjects && !censusComplete ? { kind: 'unconfirmed', status: censusStatus }
            // Known rows still wait for the Machines that name them (quiet rows, never "unlisted").
            : hasAnyProjects && !machinesReady ? { kind: 'unconfirmed', status: 'loading' } : null
    ), [censusComplete, censusStatus, hasAnyProjects, machinesReady]);
    // A refresh that failed over rows already held: they stay, labeled as of the last success, with Retry. (With none
    // held, or Machines still loading, `rowsUnconfirmed` already says so.) Rows are never authorization to mutate.
    const lastReadyAtMs = census?.lastReadyAtMs ?? null;
    const staleRows = React.useMemo((): Readonly<{ asOf: number | null }> | null => (
        hasAnyProjects && !rowsUnconfirmed && censusStatus === 'error' ? { asOf: lastReadyAtMs } : null
    ), [censusStatus, hasAnyProjects, lastReadyAtMs, rowsUnconfirmed]);
    // Each Project's Environments, and the Projects that only deploy (no checkout here), join the list once, here:
    // the tree, the count and "no Projects yet" all read this one list (pfc-redesign dProject tree).
    const hiddenSourceIds = React.useMemo(() => {
        const ids = new Set<string>();
        for (const group of groups.hiddenProjectGroups) {
            for (const ref of group.items) if (ref.source) ids.add(ref.source.sourceId);
        }
        for (const group of groups.projectGroups) {
            for (const ref of group.items) if (ref.source) ids.delete(ref.source.sourceId);
        }
        return ids;
    }, [groups.hiddenProjectGroups, groups.projectGroups]);
    const listedProjects = useProjectsTreeEnvironments(treeProjection.treeProjects, hiddenSourceIds);
    const deployOnlyCount = React.useMemo(() => listedProjects.filter(project => project.checkouts.length === 0).length, [listedProjects]);
    const projectCount = groups.projectGroups.length + deployOnlyCount;
    // "Saved, not open" is only true once the census is complete and its Machines are known; until then every
    // Source would look unopened, so the group waits with the tree.
    // Saved lists your Sources the tree doesn't already show: none with an open checkout, and none whose Project
    // is listed for its Environments alone.
    const listedSourceIds = React.useMemo(() => new Set([
        ...treeRefs.flatMap(ref => ref.source ? [ref.source.sourceId] : []),
        ...listedProjects.flatMap(project => project.deploymentSource ? [project.deploymentSource.projectSourceId] : []),
    ]), [listedProjects, treeRefs]);
    const unlistedSaved = React.useMemo(() => composition.saved && { ...composition.saved,
        items: composition.saved.items.filter(item => !listedSourceIds.has(item.key)) }, [composition.saved, listedSourceIds]);
    const saved = censusComplete && machinesReady ? unlistedSaved : null;
    // The one "no Projects yet" fact both hosts say: nothing open, nothing hidden, no saved Source to offer.
    const noProjects = !hasAnyProjects && !rowsUnconfirmed && !saved?.items.length && deployOnlyCount === 0;

    const dismissProjectActionApproval = React.useCallback(() => setProjectActionApproval(null), []);
    const dismissProjectHideUndo = React.useCallback(() => setProjectHideUndo(null), []);

    return {
        ...composition,
        saved,
        noProjects,
        ...treeProjection,
        treeProjects: listedProjects,
        /** Projects that only deploy (no checkout on this Home), listed with their Environments. */
        deployOnlyCount,
        /** The refs behind `treeProjects`: what a reader of live checkout facts subscribes for. */
        checkoutRefs: treeRefs,
        newSessionHere,
        saveAsSource,
        projectOpenResolution: openProject.resolution,
        dismissProjectOpenResolution: openProject.dismissResolution,
        projectActionApproval: projectActionApproval?.isCurrent() ? projectActionApproval.request : null,
        dismissProjectActionApproval,
        groups,
        hasAnyProjects,
        rowsUnconfirmed,
        staleRows,
        projectCount,
        allMachines,
        addFirstMachines,
        machinesById,
        pinnedIdSet,
        workspaceAttentionLabel,
        workspaceSubtitleLines,
        openProject,
        openWorkspace,
        openTreeRef,
        setProjectHidden,
        showHiddenProject,
        fromSessions,
        groupCheckouts,
        readGroupTargets,
        // U2 owns the existing toast presentation/lifetime; Undo retains this Hide's acknowledged CAS revision.
        projectHideUndo: projectHideUndo?.isCurrent() ? projectHideUndo : null,
        dismissProjectHideUndo,
        hiddenProjectCount: groups.hiddenProjectGroups.length,
        addProjectToMachine,
        addProjectFromRemoteWorkspace,
        addRemote,
        togglePinned,
        renameProject,
        resetProjectName,
        removeProject,
    };
}

export type ProjectsListModel = ReturnType<typeof useProjectsListModel>;
