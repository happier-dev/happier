import {
    createSessionFolderWorkspaceIdentityV1,
    projectSessionOrganizationFolderTreeV1,
    sessionFolderProjectAcceptsSessionV1,
    compareSessionSectionOrderV1,
    type SessionFolderProjectFactsV1,
    type QualifiedSessionSectionV1,
    type SessionSectionV1,
    type SessionOrganizationLockedReasonV1,
    QualifiedSessionSectionV1Schema,
} from '@happier-dev/protocol/sessions/organization/folders';

import type { QualifiedProjectKeyV1, WorkspaceRefV1 } from '@happier-dev/protocol/workspaces/workspaceRefV1';

import { workspaceRefResolutionContextV1 } from '@/sync/domains/workspaces/workspaceRefs';
import { buildSessionOrganizationServerKey, buildSessionOrganizationSessionKey } from './keys';
import type { SessionOrganizationProjection } from './types';
import type { SessionFolderWorkspaceRefV1 } from '../folders/types';
import { buildSessionFolderTreeFromFilteredFolders, getSessionFolderLocaleComparator, type SessionFolderTreeNode } from '../folders/tree';
import { t } from '@/text';

export type SectionAddress = QualifiedSessionSectionV1;
export type SessionSection = Readonly<{
    address: SectionAddress;
    display: SessionSectionV1['displayState'];
    sortKey: string | null;
    parentId?: string | null;
    project?: SessionFolderWorkspaceRefV1 | null;
    /** The Project `project` belongs to now, once the Account's checkouts are read (`resolveSessionSectionProjects`). */
    projectKey?: QualifiedProjectKeyV1;
    projectLockedReason?: SessionOrganizationLockedReasonV1;
}>;

export function buildSessionSectionGroupKey(address: SectionAddress): string {
    return JSON.stringify(['session-section', address.serverId, address.sectionId]);
}

const SESSION_SECTION_GROUP_KEY_PREFIX = JSON.stringify(['session-section']).slice(0, -1);

/** Whether a list group key names a person's section (`buildSessionSectionGroupKey`) rather than a Project folder. */
export function isSessionSectionGroupKey(groupKey: string | null | undefined): boolean {
    return typeof groupKey === 'string' && groupKey.startsWith(`${SESSION_SECTION_GROUP_KEY_PREFIX},`);
}

/** One codec for current and proven predecessor scopes; workspace members stay opaque. */
function readSessionSectionScope(scopeKey: string): Readonly<{
    legacy: boolean;
    serverId: string;
    sectionId: string | null;
    workspaceKey: string | null;
}> | null {
    let value: unknown;
    try { value = JSON.parse(scopeKey); } catch { return null; }
    if (!Array.isArray(value)) return null;
    const legacy = value.length === 4 && value[0] === 'folder-group' && typeof value[2] === 'string';
    const current = value.length === 3 && value[0] === 'session-section';
    if (!legacy && !current) return null;
    const workspaceKey = legacy && typeof value[2] === 'string' ? value[2] : null;
    const sectionId = value[legacy ? 3 : 2];
    if (legacy && sectionId === null) {
        const home = QualifiedSessionSectionV1Schema.shape.serverId.safeParse(value[1]);
        return home.success ? { legacy, serverId: home.data, sectionId: null, workspaceKey } : null;
    }
    const address = QualifiedSessionSectionV1Schema.safeParse({ serverId: value[1], sectionId });
    return address.success ? { legacy, ...address.data, workspaceKey } : null;
}

export function readSessionSectionGroupAddress(scopeKey: string): SectionAddress | null {
    const scope = readSessionSectionScope(scopeKey);
    return scope && !scope.legacy && scope.sectionId !== null ? { serverId: scope.serverId, sectionId: scope.sectionId } : null;
}

/** The ordered Project folder group and its qualified folder, when this is not the Project root. */
export function readSessionProjectFolderGroupScope(scopeKey: string): Readonly<{
    serverId: string;
    workspaceKey: string;
    folderId: string | null;
}> | null {
    const scope = readSessionSectionScope(scopeKey);
    return scope?.workspaceKey != null
        ? { serverId: scope.serverId, workspaceKey: scope.workspaceKey, folderId: scope.sectionId }
        : null;
}

/**
 * The stored order one list group belongs to. The folder list draws a Project under its own private group keys: the
 * Project root keeps the Project group's order, and a Project folder keeps its section's.
 */
export function resolveSessionListGroupOrderScope(group: Readonly<{
    groupKey: string;
    folderProjectGroupKey?: string;
}>): string {
    const folder = readSessionProjectFolderGroupScope(group.groupKey);
    if (!folder) return group.groupKey;
    return folder.folderId === null
        ? group.folderProjectGroupKey ?? group.groupKey
        : buildSessionSectionGroupKey({ serverId: folder.serverId, sectionId: folder.folderId });
}

export function readLegacySessionFolderGroupScope(scopeKey: string): Readonly<{ serverId: string; sectionId: string | null }> | null {
    const scope = readSessionProjectFolderGroupScope(scopeKey);
    return scope ? { serverId: scope.serverId, sectionId: scope.folderId } : null;
}

export function readLegacySessionSectionGroupAddress(scopeKey: string): SectionAddress | null {
    const scope = readLegacySessionFolderGroupScope(scopeKey);
    return scope && scope.sectionId !== null ? { serverId: scope.serverId, sectionId: scope.sectionId } : null;
}

/** A state label when private display is unavailable, never a replacement stored name. */
export function resolveSessionSectionDisplayTitle(display: SessionSection['display']): string {
    if (display.status === 'available') return display.value.name;
    return display.reason === 'account_key_unavailable' ? t('sessionsList.lockedSection') : t('sessionsList.unavailableSection');
}

export function resolveSessionSectionChoiceLabel(
    section: SessionSection,
    _options?: Readonly<{ unavailableLabel: string; workspaceDisplayByKey?: Readonly<Record<string, string | null>> }>,
): Readonly<{ title: string; contextLabel: null; choiceLabel: string }> {
    const title = resolveSessionSectionDisplayTitle(section.display);
    return { title, contextLabel: null, choiceLabel: title };
}

export function resolveSessionSectionChoiceLabels(
    sections: readonly SessionSection[],
    _options?: Parameters<typeof resolveSessionSectionChoiceLabel>[1],
): ReadonlyMap<string, string> {
    return new Map(sections.map(section => [section.address.sectionId, resolveSessionSectionDisplayTitle(section.display)]));
}

export type SessionFolderPickerRow = Readonly<{
    section: SessionSection;
    folderId: string;
    title: string;
    depth: number;
    path: readonly string[];
    projectAvailable: boolean;
}>;

/** A folder keeps the checkout it was made in; which Project that checkout belongs to can change. */
export function resolveSessionSectionProjects(
    sections: readonly SessionSection[],
    workspaceRefs: readonly WorkspaceRefV1[] | undefined,
): readonly SessionSection[] {
    if (!workspaceRefs?.length || !sections.some(section => section.project)) return sections;
    const identity = createSessionFolderWorkspaceIdentityV1(workspaceRefs, workspaceRefResolutionContextV1());
    return sections.map(section => {
        const projectKey = section.project ? identity(section.address.serverId, section.project).projectKey : undefined;
        return projectKey ? { ...section, projectKey } : section;
    });
}

/** Ordered filing destinations for one Home. A Project branch is offered only in that Project. */
export function projectSessionFolderPickerRows(
    sections: readonly SessionSection[],
    serverId: string,
    project: SessionFolderProjectFactsV1 = {},
    options: Readonly<{ includeLocked?: boolean; includeAllProjects?: boolean; includeUnavailableProjects?: boolean }> = {},
): readonly SessionFolderPickerRow[] {
    const folders = sections.flatMap(section => {
        if (section.address.serverId !== serverId || (!options.includeLocked && section.projectLockedReason)) return [];
        const workspace = section.project ?? null;
        const projectAvailable = options.includeAllProjects || sessionFolderProjectAcceptsSessionV1(workspace, project, section.projectKey);
        if (!projectAvailable && !options.includeUnavailableProjects) return [];
        return [{ section, projectAvailable, id: section.address.sectionId, name: resolveSessionSectionDisplayTitle(section.display),
            parentId: section.parentId ?? null, workspace, sortKey: section.sortKey ?? undefined }];
    });
    const rows: SessionFolderPickerRow[] = [];
    const append = (node: SessionFolderTreeNode<(typeof folders)[number]>, parentPath: readonly string[]) => {
        const path = [...parentPath, node.name];
        if (options.includeLocked || node.section.display.status === 'available') {
            rows.push({ section: node.section, folderId: node.id, title: node.name, depth: node.depth, path,
                projectAvailable: node.projectAvailable });
        }
        node.children.forEach(child => append(child, path));
    };
    buildSessionFolderTreeFromFilteredFolders(folders).rootNodes.forEach(node => append(node, []));
    return rows;
}

/** The one opened folder projection shared by list, workflow and composer consumers. */
export function projectSessionOrganizationSections(
    serverId: string,
    projection: Pick<SessionOrganizationProjection, 'foldersById'>,
): SessionSection[] {
    const folders = projectSessionOrganizationFolderTreeV1(Object.values(projection.foldersById));
    const compareIds = getSessionFolderLocaleComparator();
    return [...folders.values()].sort((left, right) => compareSessionSectionOrderV1(left, right, compareIds)).map(section => ({
            address: { serverId, sectionId: section.sectionId },
            display: section.displayState,
            parentId: section.parentId,
            project: section.project,
            ...(section.projectLockedReason ? { projectLockedReason: section.projectLockedReason } : {}),
            sortKey: section.sortKey,
    }));
}

/** Assignment membership ignores loaded bodies/tree placement; coverage is carried separately. */
export function projectSessionSectionMembership(
    serverId: string,
    projection: SessionOrganizationProjection,
): Record<string, readonly string[]> {
    const membership: Record<string, string[]> = {};
    for (const folder of Object.values(projection.foldersById)) {
        if (folder.archivedAt === null) membership[buildSessionOrganizationServerKey(serverId, folder.folderId)] = [];
    }
    for (const [sessionId, folderId] of Object.entries(projection.folderAssignmentsBySessionId)) {
        if (folderId === null) continue;
        const key = buildSessionOrganizationServerKey(serverId, folderId);
        (membership[key] ??= []).push(buildSessionOrganizationSessionKey(serverId, sessionId));
    }
    return membership;
}

type SessionFolderSubtreeMembership = {
    count: number;
    outsideViewCount: number | null;
    hasVisibleRun: boolean;
};

/** Roll up attached Sessions, with visibility facts only when a list view supplies them. */
export function projectSessionFolderSubtreeMembership(
    sections: readonly SessionSection[],
    memberKeysByFolder: Readonly<Record<string, readonly string[]>>,
    view: Readonly<{
        groupsWithVisibleMembers: ReadonlySet<string>;
        groupsWithVisibleRuns: ReadonlySet<string>;
        completeMembershipByServerId: Readonly<Record<string, boolean | undefined>>;
        completeQueryHomeIds: ReadonlySet<string>;
        queryMemberKeys: ReadonlySet<string>;
    }> | null,
): ReadonlyMap<string, Readonly<SessionFolderSubtreeMembership>> {
    const childrenByGroup = new Map<string, SessionSection[]>();
    for (const section of sections) {
        if (!section.parentId) continue;
        const parentGroup = buildSessionSectionGroupKey({ serverId: section.address.serverId, sectionId: section.parentId });
        const children = childrenByGroup.get(parentGroup);
        if (children) children.push(section);
        else childrenByGroup.set(parentGroup, [section]);
    }
    const memberships = new Map<string, SessionFolderSubtreeMembership>();
    const resolve = ({ address }: SessionSection): SessionFolderSubtreeMembership => {
        const groupKey = buildSessionSectionGroupKey(address);
        const cached = memberships.get(groupKey);
        if (cached) return cached;
        const members = memberKeysByFolder[buildSessionOrganizationServerKey(address.serverId, address.sectionId)];
        const membership: SessionFolderSubtreeMembership = {
            count: members?.length ?? 0,
            outsideViewCount: null,
            hasVisibleRun: view?.groupsWithVisibleRuns.has(groupKey) ?? false,
        };
        let allMembersOutsideView = view?.completeMembershipByServerId[address.serverId] === true
            && view.completeQueryHomeIds.has(address.serverId)
            && !view.groupsWithVisibleMembers.has(groupKey)
            && (members?.every(key => !view.queryMemberKeys.has(key)) ?? true);
        memberships.set(groupKey, membership);
        for (const child of childrenByGroup.get(groupKey) ?? []) {
            const descendant = resolve(child);
            membership.count += descendant.count;
            membership.hasVisibleRun ||= descendant.hasVisibleRun;
            allMembersOutsideView &&= descendant.count === (descendant.outsideViewCount ?? 0);
        }
        if (allMembersOutsideView && membership.count > 0) membership.outsideViewCount = membership.count;
        return membership;
    };
    sections.forEach(resolve);
    return memberships;
}
