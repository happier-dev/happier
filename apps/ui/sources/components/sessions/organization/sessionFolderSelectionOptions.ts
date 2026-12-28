import * as React from 'react';
import type { SelectionListOption, SelectionListStep } from '@/components/ui/selectionList';
import {
    createSessionProjectKeyResolverV1, createWorkspaceRefResolverV1, projectWorkspaceRefV1, resolveWorkspacePathBasenameV1,
} from '@happier-dev/protocol/workspaces/workspaceRefResolutionV1';
import { projectSessionFolderPickerRows, type SessionFolderPickerRow } from '@/sync/domains/session/organization/sections';
import { buildSessionFolderWorkspaceRefKey } from '@/sync/domains/session/folders/workspaceRefs';
import { buildProjectGroupDisplayIndex, projectGroupIdentityKey, readSessionListProjectDisplay } from '@/sync/domains/workspaces/projectGroupDisplay';
import { readProjectAccountWorkspaceRefs, useProjectAccountRows, type ProjectAccountRowsSnapshot } from '@/sync/domains/workspaces/projectAccountRows';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import { workspaceRefResolutionContextV1 } from '@/sync/domains/workspaces/workspaceRefs';
import { t } from '@/text';

type SessionFolderSelectionGroup = Readonly<{ key: string; title: string; kind: 'sections' | 'project' }>;
export type SessionFolderSelectionTarget = Readonly<{
    folderId: string; title: string; depth: number; path: readonly string[]; group?: SessionFolderSelectionGroup;
}>;
export type SessionFolderSelectionOption = Readonly<{
    id: string; folderId: string | null; label: string; depth: number; path: readonly string[]; group?: SessionFolderSelectionGroup;
}>;

export function formatSessionFolderSelectionPath(row: Pick<SessionFolderPickerRow, 'path'> & Readonly<{ group?: SessionFolderSelectionGroup }>): string {
    const ancestors = row.path.slice(0, -1);
    if (row.group?.kind === 'project') ancestors.unshift(row.group.title);
    return ancestors.join(' › ');
}

type FolderProjectRows = Pick<ProjectAccountRowsSnapshot, 'workspaceRefs' | 'organizations' | 'sessionProjectKeyResolver'>;

export function buildSessionFolderProjectDisplay(rows: FolderProjectRows) {
    const context = workspaceRefResolutionContextV1();
    return {
        resolveCheckout: createWorkspaceRefResolverV1(rows.workspaceRefs, context),
        resolveProject: rows.sessionProjectKeyResolver ?? createSessionProjectKeyResolverV1(rows.workspaceRefs, context),
        byKey: buildProjectGroupDisplayIndex(rows.workspaceRefs, rows.organizations),
    };
}

type ProjectDisplay = ReturnType<typeof buildSessionFolderProjectDisplay>;

/** Project titles come from the opened Account's existing projection. */
export function useSessionFolderProjectDisplay(serverId: string | null, enabled: boolean): ProjectDisplay | undefined {
    const readHomeRows = (rows: ProjectAccountRowsSnapshot | null) =>
        rows && areServerProfileIdentifiersEquivalent(rows.scope.serverId, serverId)
            && readProjectAccountWorkspaceRefs({ projectAccountRows: rows }) ? rows : null;
    const workspaceRefs = useProjectAccountRows(rows => readHomeRows(rows)?.workspaceRefs, enabled);
    const organizations = useProjectAccountRows(rows => readHomeRows(rows)?.organizations, enabled);
    const sessionProjectKeyResolver = useProjectAccountRows(rows => readHomeRows(rows)?.sessionProjectKeyResolver, enabled);
    return React.useMemo(() => workspaceRefs && organizations
        ? buildSessionFolderProjectDisplay({ workspaceRefs, organizations, sessionProjectKeyResolver })
        : undefined, [workspaceRefs, organizations, sessionProjectKeyResolver]);
}

function readProjectGroup(
    workspace: NonNullable<SessionFolderPickerRow['section']['project']>,
    admitted: SessionFolderPickerRow['section']['projectKey'],
    serverId: string,
    key: string,
    projects?: ProjectDisplay,
    projectTitle?: string | null,
): SessionFolderSelectionGroup {
    const checkout = workspace.t === 'workspaceRef'
        ? projects?.resolveCheckout({ id: workspace.workspaceRefId, serverId })
        : undefined;
    const ref = checkout?.kind === 'resolved' ? checkout.ref : null;
    const scoped = workspace.t === 'workspaceScope'
        ? projects?.resolveProject({ machineId: workspace.machineId, path: workspace.rootPath }, serverId)
        : undefined;
    const projectKey = admitted ?? (ref ? projectWorkspaceRefV1(ref)
        : scoped?.kind === 'resolved' ? scoped.projectKey
            : workspace.t === 'workspaceRef' ? { serverId, projectKey: workspace.workspaceRefId } : null);
    const admittedTitle = projectKey && projects ? readSessionListProjectDisplay({ projectKey }, projects.byKey)?.title : null;
    const path = workspace.t === 'workspaceScope' ? workspace.rootPath : ref?.rootPath;
    return {
        key: projectKey ? projectGroupIdentityKey(projectKey) : key,
        title: projectTitle?.trim() || admittedTitle || (path ? resolveWorkspacePathBasenameV1(path) : null)
            || t('common.unavailable'),
        kind: 'project',
    };
}

/** Filing options and library headings consume the same ordered folder and Project facts. */
export function projectSessionFolderSelectionTargets(
    sections: Parameters<typeof projectSessionFolderPickerRows>[0],
    serverId: string,
    project?: Parameters<typeof projectSessionFolderPickerRows>[2],
    options?: Parameters<typeof projectSessionFolderPickerRows>[3],
    projects?: ProjectDisplay,
    projectTitle?: string | null,
): readonly (SessionFolderPickerRow & Readonly<{ group: SessionFolderSelectionGroup }>)[] {
    const rows = projectSessionFolderPickerRows(sections, serverId, project, options);
    const sectionsGroup: SessionFolderSelectionGroup = { key: 'sections', title: t('sessionsList.sectionsMenuTitle'), kind: 'sections' };
    const byWorkspace = new Map<string, SessionFolderSelectionGroup>();
    const targets = rows.map(row => {
        const workspace = row.section.project;
        if (!workspace) return { ...row, group: sectionsGroup };
        const home = workspace.serverId ?? row.section.address.serverId;
        const key = buildSessionFolderWorkspaceRefKey({ ...workspace, serverId: home });
        let group = byWorkspace.get(key);
        if (!group) {
            group = readProjectGroup(workspace, row.section.projectKey, home, key, projects, row.projectAvailable ? projectTitle : undefined);
            byWorkspace.set(key, group);
        }
        return { ...row, group };
    });
    return targets;
}

export function groupSessionFolderSelectionTargets<T extends Readonly<{ group?: SessionFolderSelectionGroup }>>(
    targets: readonly T[],
): readonly Readonly<{ group?: SessionFolderSelectionGroup; targets: readonly T[] }>[] {
    const groups = new Map<string, { group?: SessionFolderSelectionGroup; targets: T[] }>();
    for (const target of targets) {
        const key = target.group?.key ?? '';
        const group = groups.get(key);
        if (group) group.targets.push(target);
        else groups.set(key, { group: target.group, targets: [target] });
    }
    const ordered = [...groups.values()];
    return [...ordered.filter(entry => entry.group?.kind !== 'project'), ...ordered.filter(entry => entry.group?.kind === 'project')];
}

/** The no-folder choice's option id; a folder id never takes this value. */
export const SESSION_FOLDER_SELECTION_ROOT_ID = 'root';

/**
 * The folder step shared by the new-session placement chip and Settings → Embeds: the no-folder
 * choice first, then the eligible folders in tree order.
 */
export function buildSessionFolderSelectionOptions(
    folderTargets: readonly SessionFolderSelectionTarget[],
): readonly SessionFolderSelectionOption[] {
    return [
        { id: SESSION_FOLDER_SELECTION_ROOT_ID, folderId: null, label: t('sessionsList.moveToWorkspaceRoot'), depth: 0, path: [] },
        ...folderTargets.map((folder) => ({ id: folder.folderId, folderId: folder.folderId, label: folder.title, depth: folder.depth, path: folder.path, group: folder.group })),
    ];
}

/** Use the same row depth in Folder pickers while retaining the caller's selection fields. */
export function buildSessionFolderSelectionListOption<T extends Pick<SelectionListOption, 'label' | 'treeDepth'>>(
    option: T,
    depth: number | undefined,
): T & Pick<SelectionListOption, 'treeDepth'> {
    return depth ? { ...option, treeDepth: depth } : option;
}

/**
 * The folder tree as a searchable step's sections, for every composer. A search leaves the tree, so each match
 * says the place it sits in instead.
 */
export function buildSessionFolderSelectionSections<T extends SessionFolderSelectionTarget | SessionFolderSelectionOption>(
    targets: readonly T[],
    toOption: (target: T) => SelectionListOption,
): SelectionListStep['sections'] {
    return groupSessionFolderSelectionTargets(targets).map(({ group, targets: rows }) => {
        const options = rows.map(row => buildSessionFolderSelectionListOption(toOption(row), row.depth));
        return {
            kind: 'static' as const, id: `folders:${group?.key ?? 'root'}`, ...(group ? { title: group.title } : {}), options,
            searchOptions: rows.map((row, index) => ({ ...options[index]!, treeDepth: undefined,
                titleQualifier: formatSessionFolderSelectionPath(row) || undefined })),
        };
    });
}

/** The selected folder's label, or the no-folder label; a folder that is no longer eligible says so. */
export function resolveSessionFolderSelectionLabel(
    folderId: string | null,
    folderTargets: readonly SessionFolderSelectionTarget[],
): string {
    if (!folderId) return t('sessionsList.moveToWorkspaceRoot');
    return folderTargets.find((folder) => folder.folderId === folderId)?.title ?? t('common.unavailable');
}
