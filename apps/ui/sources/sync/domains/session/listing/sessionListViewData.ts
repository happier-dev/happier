import { normalizeSessionFolderWorkspaceRef } from '@/sync/domains/session/folders/workspaceRefs';
import type { SessionFolderWorkspaceRefV1 } from '@/sync/domains/session/folders/types';
import type { MachineDisplayRenderable } from '@/sync/domains/machines/machineDisplayRenderable';
import { formatSessionPath } from '@/utils/sessions/formatPathRelativeToHome';
import type { SessionListRenderableSession } from './sessionListRenderable';
import { isUserFacingSession } from './isUserFacingSession';
import {
    buildSessionProjectGroupingIdentity,
    resolveSessionProjectGroupingKeyPartsWithMachineMetadata,
    sessionProjectGroupingIdentityKey,
} from './sessionListProjectGroupingKeys';
import { normalizeSessionListKeyParts } from './sessionListKeyNormalization';
import { normalizeSessionListServerScope } from './normalizeSessionListServerScope';
import {
    resolveSessionListRenderableMeaningfulActivityAt,
    sortSessionListRenderableSessionsNewestFirstIfNeeded,
    sortSessionListRenderableSessionsNewestUpdatedFirstIfNeeded,
} from './sessionListRenderableSorting';
import { resolveSessionListGroupingMode } from './resolveSessionListGroupingMode';
import { t } from '@/text';
import {
    resolveDisplayMachineTargetForSessionFromState,
    resolveMachineTargetForSessionFromState,
    resolveSessionMachinesForServerId,
    type SessionMachineTargetState,
} from '@/sync/domains/session/resolveMachineTargetForSessionFromState';
import type { Machine } from '@/sync/domains/state/storageTypes';
import type { MachineCollection } from '@/sync/domains/machines/identity/machineCollection';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import { normalizeTrimmedString } from './normalizeTrimmedString';
import {
    resolveWorkspaceTargetForSessionFromState,
    type WorkspaceTargetForSessionState,
} from '@/sync/domains/session/resolveWorkspaceTargetForSessionFromState';
import { buildSessionListDateGroups } from './sessionListDateGroups';
import { getMachineDisplayName, resolveMachineDisplayNames } from '@/utils/sessions/machineDisplayNames';
import type { SessionListOccurrenceRole } from '../../sessionList/sessionListIndex';
import { isManagedWorkspaceRefV2, type QualifiedProjectKeyV1, type WorkspaceRefV1 } from '@happier-dev/protocol/workspaces/workspaceRefV1';
import { createSessionProjectKeyResolverV1, resolveSessionProjectKeyV1, resolveWorkspacePathBasenameV1 } from '@happier-dev/protocol/workspaces/workspaceRefResolutionV1';
import { WORKTREE_RELATIVE_PARENT_DIR } from '@happier-dev/protocol/scm/worktreeName';
import { workspaceRefResolutionContextV1 } from '@/sync/domains/workspaces/workspaceRefs';
import { buildProjectGroupDisplayIndex, projectGroupIdentityKey, qualifySessionListFallbackTitles, type SessionListFallbackGroupDisplay } from '@/sync/domains/workspaces/projectGroupDisplay';
import { resolveWorkspaceDisplayPresentation } from '@/sync/domains/workspaces/workspaceDisplayPresentation';
import { buildSessionWorkspaceFallbackOrderKey, readSessionWorkspaceFallbackIdentity } from './sessionWorkspaceOrderKeys';
import { admitProjectWorkspaceCensusForSubject } from '@/sync/domains/workspaces/projectWorkspaceCensusAdmission';

export type SessionListViewItem =
    | {
        type: 'header';
        title: string;
        eligibleCount?: number;
        headerKind?: 'date' | 'server' | 'active' | 'inactive' | 'sessions' | 'project' | 'pinned' | 'loading' | 'folder';
        groupKey?: string;
        presentationAnchorGroupKey?: string;
        workspaceKey?: string;
        projectKey?: QualifiedProjectKeyV1;
        fallbackGroupDisplay?: SessionListFallbackGroupDisplay;
        seedSessionId?: string | null;
        workspaceScopeHint?: Readonly<{ serverId: string; machineId: string; rootPath: string }> | null;
        serverId?: string;
        serverName?: string;
        subtitle?: string;
        machine?: MachineDisplayRenderable;
        folderId?: string;
        folderDepth?: number;
        /** The group's session-folder scope when it is not a path (the Chats group). */
        workspace?: SessionFolderWorkspaceRefV1;
    }
    | {
        type: 'session';
        session: SessionListRenderableSession;
        projectKey?: QualifiedProjectKeyV1;
        fallbackGroupDisplay?: SessionListFallbackGroupDisplay;
        occurrenceRole?: SessionListOccurrenceRole;
        supplementalAttention?: true;
        section?: 'active' | 'inactive';
        groupKey?: string;
        groupKind?: 'active' | 'date' | 'project' | 'pinned' | 'loading' | 'folder';
        pinned?: boolean;
        variant?: 'default' | 'no-path';
        serverId?: string;
        serverName?: string;
        folderId?: string | null;
        workspace?: SessionFolderWorkspaceRefV1;
        folderDepth?: number;
    };

export interface BuildSessionListViewDataOptions {
    layoutV1?: 'projects' | 'recent_activity';
    workspaceRefs?: readonly WorkspaceRefV1[];
    workspaceRefsServerId?: string;
    viewerAccountId?: string;
    sessionProjectKeyResolver?: ReturnType<typeof createSessionProjectKeyResolverV1>;
    /**
     * Optional state snapshot used to resolve reachable machine targets when session metadata is stale
     * and to derive canonical workspace scope hints for grouped project headers.
     */
    sessionTargetState?: WorkspaceTargetForSessionState;
    serverScope?: {
        serverId: string;
        serverName?: string;
    };
}

type ServerScopeMeta = Readonly<{
    serverId?: string;
    serverName?: string;
}>;

const EMPTY_SESSION_LIST_VIEW_DATA: SessionListViewItem[] = [];

let cachedLocaleCollatorCtor: typeof Intl.Collator | undefined;
let cachedLocaleCollator: Intl.Collator | null = null;
function compareLocaleStrings(a: string, b: string): number {
    const CollatorCtor = typeof Intl !== 'undefined' ? Intl.Collator : undefined;
    if (typeof CollatorCtor !== 'function') {
        if (cachedLocaleCollatorCtor !== undefined) {
            cachedLocaleCollatorCtor = undefined;
            cachedLocaleCollator = null;
        }
        return a.localeCompare(b);
    }
    if (cachedLocaleCollatorCtor !== CollatorCtor) {
        cachedLocaleCollatorCtor = CollatorCtor;
        cachedLocaleCollator = new CollatorCtor();
    }
    return cachedLocaleCollator ? cachedLocaleCollator.compare(a, b) : a.localeCompare(b);
}

function buildUniqueMachineByHomeDir(
    machines: Record<string, MachineDisplayRenderable>,
): Map<string, string | null> {
    const byHomeDir = new Map<string, string | null>();
    for (const id in machines) {
        if (!Object.prototype.hasOwnProperty.call(machines, id)) continue;
        const machine = machines[id]!;
        const homeDir = normalizeTrimmedString(machine.metadata?.homeDir);
        if (!homeDir) continue;
        if (!byHomeDir.has(homeDir)) {
            byHomeDir.set(homeDir, machine.id || null);
        } else {
            byHomeDir.set(homeDir, null);
        }
    }
    return byHomeDir;
}

function makeUnknownMachine(id: string): MachineDisplayRenderable {
    return {
        id,
        updatedAt: 0,
        active: false,
        activeAt: 0,
        revokedAt: null,
        metadata: null,
        metadataVersion: 0,
    };
}

const SHARED_PROJECTS_GROUP_KEY_PREFIX = '["shared-projects",';

/** The one group that gathers other people's Projects without a name for the viewer. */
export function isSharedProjectsGroupKey(groupKey: string | null | undefined): boolean {
    return groupKey?.startsWith(SHARED_PROJECTS_GROUP_KEY_PREFIX) === true;
}

type ProjectGroup = {
    key: string;
    projectKey?: QualifiedProjectKeyV1;
    baseline?: WorkspaceRefV1 | null;
    /** The folder, or "Chats" for the machine's no-folder sessions; null when the Session names no folder. */
    displayPath: string | null;
    /** `shared`: other people's Projects without a name for the viewer; their rows keep their own Project. */
    bucket: 'path' | 'managed' | 'shared';
    machine: MachineDisplayRenderable;
    earliestCreatedAt: number;
    sessions: SessionListRenderableSession[];
    workspacesBySessionId: Map<string, SessionFolderWorkspaceRefV1>;
    projectKeysBySessionId?: Map<string, QualifiedProjectKeyV1>;
};

type SessionListHeaderItem = Extract<SessionListViewItem, { type: 'header' }>;

type SessionListGroupSessionKind = NonNullable<Extract<SessionListViewItem, { type: 'session' }>['groupKind']>;
type SessionListActivitySection = 'active' | 'inactive';
type SessionListSectionScope = SessionListActivitySection | 'sessions';

type SessionTargetDisplay = Readonly<{
    machineId: string;
    path: string | null;
}>;

function resolveSessionTargetDisplayFromState(params: Readonly<{
    state: SessionMachineTargetState;
    sessionId: string;
    serverId?: string | null;
    machines: Record<string, MachineDisplayRenderable>;
    resolvedTargetMachines?: MachineCollection<Machine>;
    getUniqueMachineByHomeDir?: () => Map<string, string | null>;
    metadata: Readonly<{
        machineId?: string | null;
        path?: string | null;
        homeDir?: string | null;
    }> | null;
}>): SessionTargetDisplay {
    const reachableTarget = resolveDisplayMachineTargetForSessionFromState({
        state: params.state,
        sessionId: params.sessionId,
        serverId: params.serverId,
        metadata: params.metadata,
        machines: params.resolvedTargetMachines,
    }) ?? resolveMachineTargetForSessionFromState(params.state, params.serverId
        ? { serverId: params.serverId, sessionId: params.sessionId }
        : params.sessionId);
    const targetMachineId = normalizeTrimmedString(reachableTarget?.machineId);
    if (
        targetMachineId
        && !targetMachineId.startsWith('host:')
        && !params.machines[targetMachineId]
    ) {
        const metadataMachineId = normalizeTrimmedString(params.metadata?.machineId);
        if (
            metadataMachineId
            && !metadataMachineId.startsWith('host:')
            && params.machines[metadataMachineId]
        ) {
            return {
                machineId: metadataMachineId,
                path: params.metadata?.path ?? reachableTarget?.basePath ?? null,
            };
        }
        const metadataHomeDir = normalizeTrimmedString(params.metadata?.homeDir);
        if (metadataHomeDir) {
            const uniqueMachineId = params.getUniqueMachineByHomeDir
                ? params.getUniqueMachineByHomeDir().get(metadataHomeDir)
                : buildUniqueMachineByHomeDir(params.machines).get(metadataHomeDir);
            if (uniqueMachineId) {
                return {
                    machineId: uniqueMachineId,
                    path: reachableTarget?.basePath ?? params.metadata?.path ?? null,
                };
            }
        }
    }
    return {
        machineId:
            targetMachineId
            ?? normalizeTrimmedString(params.metadata?.machineId)
            ?? '',
        path: reachableTarget?.basePath ?? params.metadata?.path ?? null,
    };
}

/**
 * What a Project is most likely called before the Project list arrives: the folder of the viewer's own earliest
 * Session, as an unnamed Project is named by its earliest checkout. Another person's folder is never used.
 */
function readOwnSessionFolderName(group: ProjectGroup): string | null {
    let earliest: Readonly<{ createdAt: number; rootPath: string }> | null = null;
    for (const session of group.sessions) {
        const workspace = session.access?.role === 'owner' ? group.workspacesBySessionId.get(session.id) : undefined;
        if (workspace?.t !== 'workspaceScope' || earliest && earliest.createdAt <= session.createdAt) continue;
        earliest = { createdAt: session.createdAt, rootPath: workspace.rootPath };
    }
    // A managed worktree sits inside its repository, whose folder names the Project.
    return earliest ? resolveWorkspacePathBasenameV1(earliest.rootPath.split(`/${WORKTREE_RELATIVE_PARENT_DIR}/`)[0]!) : null;
}

function groupSessionsByProject(params: Readonly<{
    sessions: ReadonlyArray<SessionListRenderableSession>;
    machines: Record<string, MachineDisplayRenderable>;
    serverId: string | null;
    workspaceRefs?: readonly WorkspaceRefV1[];
    workspaceRefsServerId?: string;
    viewerAccountId?: string;
    sessionProjectKeyResolver?: ReturnType<typeof createSessionProjectKeyResolverV1>;
    sessionTargetState?: SessionMachineTargetState;
    skipSort?: boolean;
}>): ProjectGroup[] {
    const groups = new Map<string, ProjectGroup>();
    const sessionTargetState = params.sessionTargetState;
    const serverIdStr = params.serverId ?? '';
    // Capture one resolution context for the whole batch so server profile equivalence
    // is read once per operation rather than once per session.
    const resolutionContext = workspaceRefResolutionContextV1();
    const censusHomeAdmissible = Boolean(
        params.workspaceRefsServerId
        && params.viewerAccountId
        && areServerProfileIdentifiersEquivalent(serverIdStr, params.workspaceRefsServerId),
    );
    const resolveProjectKey = censusHomeAdmissible
        ? (params.sessionProjectKeyResolver
            ?? createSessionProjectKeyResolverV1(params.workspaceRefs, resolutionContext))
        : undefined;
    const resolvedTargetMachines = sessionTargetState
        ? resolveSessionMachinesForServerId(sessionTargetState, params.serverId)
        : undefined;
    let uniqueMachineByHomeDir: Map<string, string | null> | null = null;
    const getUniqueMachineByHomeDir = () => (
        uniqueMachineByHomeDir ?? (uniqueMachineByHomeDir = buildUniqueMachineByHomeDir(params.machines))
    );

    const displayByProject = buildProjectGroupDisplayIndex(params.workspaceRefs ?? []);

    for (let i = 0; i < params.sessions.length; i += 1) {
        const session = params.sessions[i]!;
        const sessionTargetDisplay = sessionTargetState
            ? resolveSessionTargetDisplayFromState({
                  state: sessionTargetState,
                  sessionId: session.id,
                  serverId: params.serverId,
                  machines: params.machines,
                  resolvedTargetMachines,
                  getUniqueMachineByHomeDir,
                  metadata: session.metadata ?? null,
              })
            : null;
        const displayMachineId = sessionTargetDisplay?.machineId ?? session.metadata?.machineId ?? '';
        const displayPath = sessionTargetDisplay?.path ?? session.metadata?.path ?? null;
        const machine = displayMachineId ? params.machines[displayMachineId] : undefined;
        const groupingMetadata = displayMachineId || displayPath
            ? {
                ...(session.metadata ?? {}),
                ...(displayMachineId ? { machineId: displayMachineId } : {}),
                ...(displayPath ? { path: displayPath } : {}),
            }
            : session.metadata ?? null;
        const groupingParts = resolveSessionProjectGroupingKeyPartsWithMachineMetadata(
            groupingMetadata,
            machine?.metadata ?? null,
            displayPath,
        );
        const census = censusHomeAdmissible
            ? admitProjectWorkspaceCensusForSubject({
                subject: { kind: 'session', ownerAccountId: session.ownerAccountId, access: session.access, accessLevel: session.accessLevel },
                rowServerId: serverIdStr, censusServerId: params.workspaceRefsServerId,
                viewerAccountId: params.viewerAccountId, workspaceRefs: params.workspaceRefs, sessionProjectKeyResolver: resolveProjectKey,
            })
            : null;
        const resolution = census?.sessionProjectKeyResolver
            ? census.sessionProjectKeyResolver(session.metadata, serverIdStr, session.projectKey)
            : resolveSessionProjectKeyV1(session.metadata, serverIdStr, undefined,
                { ...resolutionContext, projectKey: session.projectKey });
        const project = resolution.kind === 'resolved' ? resolution.projectKey : undefined;
        const key = project ? projectGroupIdentityKey(project) : sessionProjectGroupingIdentityKey(buildSessionProjectGroupingIdentity(
            params.serverId,
            groupingParts,
        ));
        const projectDisplay = project ? displayByProject.get(key) : undefined;
        const workspace = normalizeSessionFolderWorkspaceRef(groupingParts.bucket === 'managed'
            ? { t: 'managedSessions', serverId: params.serverId, machineId: groupingParts.machineId }
            : { t: 'workspaceScope', serverId: params.serverId, machineId: groupingParts.machineId, rootPath: groupingParts.pathKey });

        const existing = groups.get(key);
        if (!existing) {
            const displayMachine = displayMachineId
                ? params.machines[displayMachineId] ?? makeUnknownMachine(displayMachineId)
                : makeUnknownMachine('unknown');
            groups.set(key, {
                key,
                ...(project ? { projectKey: project, baseline: projectDisplay?.baseline ?? null } : {}),
                displayPath: project ? projectDisplay?.title ?? null : groupingParts.bucket === 'managed'
                    ? t('session.folderless.chats')
                    : groupingParts.pathKey ? formatSessionPath(groupingParts.pathKey, groupingParts.homeDir ?? undefined) : null,
                bucket: project ? 'path' : groupingParts.bucket,
                // A Project first kept on a remote computer has no Machine of this Home to name.
                machine: project ? projectDisplay?.baseline?.machineId
                    ? params.machines[projectDisplay.baseline.machineId] ?? makeUnknownMachine(projectDisplay.baseline.machineId)
                    : makeUnknownMachine('unknown') : displayMachine,
                earliestCreatedAt: session.createdAt,
                sessions: [session],
                workspacesBySessionId: new Map(workspace ? [[session.id, workspace]] : []),
            });
        } else {
            existing.sessions.push(session);
            if (session.createdAt < existing.earliestCreatedAt) existing.earliestCreatedAt = session.createdAt;
            if (workspace) existing.workspacesBySessionId.set(session.id, workspace);
        }
    }

    let sharedGroup: ProjectGroup | undefined;
    for (const group of [...groups.values()]) {
        if (!group.projectKey || group.displayPath !== null) continue;
        // Another person's Project never arrives in the viewer's own Project list, so it doesn't wait for a title.
        const sharedOnly = group.sessions.every(session => session.access && session.access.role !== 'owner');
        group.displayPath = readOwnSessionFolderName(group)
            ?? t(sharedOnly ? 'session.collaboration.readiness.facts.sharedWithYou' : 'common.loading');
        // Dates show no Project heading, so there each row only needs its own Project.
        if (!sharedOnly || params.skipSort) continue;
        // They would all carry the same heading, so they stand under it once. It names no Project to open.
        groups.delete(group.key);
        sharedGroup ??= {
            key: `${SHARED_PROJECTS_GROUP_KEY_PREFIX}${JSON.stringify(serverIdStr)}]`,
            displayPath: group.displayPath,
            bucket: 'shared',
            machine: makeUnknownMachine('unknown'),
            earliestCreatedAt: group.earliestCreatedAt,
            sessions: [],
            workspacesBySessionId: new Map(),
            projectKeysBySessionId: new Map(),
        };
        sharedGroup.earliestCreatedAt = Math.min(sharedGroup.earliestCreatedAt, group.earliestCreatedAt);
        for (const session of group.sessions) {
            sharedGroup.sessions.push(session);
            sharedGroup.projectKeysBySessionId?.set(session.id, group.projectKey);
        }
        for (const [id, workspace] of group.workspacesBySessionId) sharedGroup.workspacesBySessionId.set(id, workspace);
    }
    if (sharedGroup) groups.set(sharedGroup.key, sharedGroup);
    const sortedGroups = Array.from(groups.values());
    if (!params.skipSort) {
        if (sortedGroups.length > 1) {
            sortedGroups.sort((a, b) => {
                if (a.displayPath === null && b.displayPath !== null) return 1;
                if (a.displayPath !== null && b.displayPath === null) return -1;
                if (a.earliestCreatedAt !== b.earliestCreatedAt) return a.earliestCreatedAt - b.earliestCreatedAt;
                return compareLocaleStrings(a.key, b.key);
            });
        }

        for (let i = 0; i < sortedGroups.length; i += 1) {
            sortSessionListRenderableSessionsNewestFirstIfNeeded(sortedGroups[i]!.sessions);
        }
    }

    return sortedGroups;
}

function resolveFolderWorkspaceForProjectGroup(
    group: ProjectGroup,
    serverId: string | undefined,
    hint: SessionListHeaderItem['workspaceScopeHint'],
): SessionFolderWorkspaceRefV1 | null {
    if (group.bucket === 'managed') return normalizeSessionFolderWorkspaceRef({
        t: 'managedSessions', serverId, machineId: group.machine.id,
    });
    return hint ? normalizeSessionFolderWorkspaceRef({ t: 'workspaceScope', ...hint }) : null;
}

function pushProjectGroupsToList(params: Readonly<{
    listData: SessionListViewItem[];
    groups: ReadonlyArray<ProjectGroup>;
    section: SessionListSectionScope;
    serverScopeMeta: ServerScopeMeta;
    machines: Record<string, MachineDisplayRenderable>;
    sessionTargetState?: WorkspaceTargetForSessionState;
}>): void {
    // Group subtitles are machine names shown together, so same-named machines are told apart.
    const unlistedMachines = new Map(params.groups
        .filter((group) => !params.machines[group.machine.id])
        .map((group) => [group.machine.id, { ...group.machine, absence: 'unlisted' as const }]));
    const machineNames = resolveMachineDisplayNames([...Object.values(params.machines), ...unlistedMachines.values()]);
    const resolvedTargetMachines = params.sessionTargetState
        ? resolveSessionMachinesForServerId(params.sessionTargetState, params.serverScopeMeta.serverId)
        : undefined;
    let uniqueMachineByHomeDir: Map<string, string | null> | null = null;
    const getUniqueMachineByHomeDir = () => (
        uniqueMachineByHomeDir ?? (uniqueMachineByHomeDir = buildUniqueMachineByHomeDir(params.machines))
    );
    const fallbackDisplays = resolveFallbackGroupDisplays(params.groups);
    for (const group of params.groups) {
        // A folder header already shows its rows' path; a group without a folder leaves the row subtitle in place.
        const headerShowsPath = group.displayPath !== null;
        const groupKey = group.key;
        const fallbackIdentity = readSessionWorkspaceFallbackIdentity(group.key);
        const workspaceKey = fallbackIdentity ? buildSessionWorkspaceFallbackOrderKey(fallbackIdentity) : group.key;

        const variant: 'default' | 'no-path' = headerShowsPath ? 'no-path' : 'default';
        const workspaceScopeHint = resolveWorkspaceScopeHintForGroup({
            group,
            machines: params.machines,
            serverId: params.serverScopeMeta.serverId,
            sessionTargetState: params.sessionTargetState,
            resolvedTargetMachines,
            getUniqueMachineByHomeDir,
        });
        const workspace = resolveFolderWorkspaceForProjectGroup(group, params.serverScopeMeta.serverId, workspaceScopeHint);
        pushSessionGroupEntriesToList({
            listData: params.listData,
            section: params.section,
            groupKind: 'project',
            header: {
                title: group.displayPath ?? t('sessionsList.otherSessions'),
                headerKind: 'project',
                groupKey,
                workspaceKey,
                ...(group.projectKey ? { projectKey: group.projectKey } : {}),
                fallbackGroupDisplay: fallbackDisplays.get(group.key),
                seedSessionId: group.sessions[0]?.id ?? null,
                workspaceScopeHint,
                machine: group.machine,
                ...(workspace ? { workspace } : {}),
                // A machine missing from the inventory is named by the shared owner as unlisted, with its short id as the telling suffix.
                subtitle: machineNames.get(group.machine.id) ?? getMachineDisplayName(group.machine),
            },
            sessions: group.sessions,
            workspacesBySessionId: group.workspacesBySessionId,
            projectKeysBySessionId: group.projectKeysBySessionId,
            fallbackGroupDisplay: fallbackDisplays.get(group.key),
            variant,
            serverScopeMeta: params.serverScopeMeta,
        });
    }
}

function resolveFallbackGroupDisplays(groups: readonly ProjectGroup[]): ReadonlyMap<string, SessionListFallbackGroupDisplay> {
    return qualifySessionListFallbackTitles(groups.flatMap(group => {
        if (group.bucket === 'shared' || !group.displayPath) return [];
        // Before the Project list arrives, an accepted Project is known here only by a Session's folder.
        const workspace = group.workspacesBySessionId.values().next().value;
        const place = group.baseline ?? (workspace?.t === 'workspaceScope' ? workspace : undefined);
        const rootPath = place?.rootPath;
        const acceptedTitle = group.baseline ? group.displayPath : rootPath ? resolveWorkspacePathBasenameV1(rootPath) : null;
        return [{
            groupKey: group.key,
            machineId: place?.machineId ?? group.machine.id,
            accepted: group.projectKey !== undefined,
            title: group.projectKey ? acceptedTitle ?? group.displayPath : resolveWorkspaceDisplayPresentation({
                scope: null, workspaceRefs: [], fallbackPathLabel: group.displayPath,
            }).displayTitle,
            rootPath,
        }];
    }));
}

function resolveWorkspaceScopeHintForGroup(params: Readonly<{
    group: ProjectGroup;
    machines: Record<string, MachineDisplayRenderable>;
    serverId?: string;
    sessionTargetState?: WorkspaceTargetForSessionState;
    resolvedTargetMachines?: MachineCollection<Machine>;
    getUniqueMachineByHomeDir?: () => Map<string, string | null>;
}>): SessionListHeaderItem['workspaceScopeHint'] {
    const serverId = normalizeTrimmedString(params.serverId);
    if (params.group.projectKey) {
        const baseline = params.group.baseline;
        return baseline && !isManagedWorkspaceRefV2(baseline) ? { serverId: baseline.serverId, machineId: baseline.machineId, rootPath: baseline.rootPath } : null;
    }
    // Chats are not a workspace: a private folder never becomes a project or a scope. Nor is a heading over
    // several other people's Projects.
    if (!serverId || params.group.bucket !== 'path') {
        return null;
    }

    if (params.sessionTargetState) {
        for (const session of params.group.sessions) {
            const target = resolveWorkspaceTargetForSessionFromState(
                params.sessionTargetState,
                { sessionId: session.id, serverId },
            );
            if (!target) {
                const displayTarget = resolveSessionTargetDisplayFromState({
                    state: params.sessionTargetState,
                    sessionId: session.id,
                    serverId,
                    machines: params.machines,
                    resolvedTargetMachines: params.resolvedTargetMachines,
                    getUniqueMachineByHomeDir: params.getUniqueMachineByHomeDir,
                    metadata: session.metadata ?? null,
                });
                if (!displayTarget.machineId || !displayTarget.path || !params.machines[displayTarget.machineId]) {
                    continue;
                }
                return {
                    serverId,
                    machineId: displayTarget.machineId,
                    rootPath: displayTarget.path,
                };
            }
            return {
                serverId: target.serverId,
                machineId: target.machineId,
                rootPath: target.rootPath,
            };
        }
        return null;
    }

    for (const session of params.group.sessions) {
        const machineId = normalizeTrimmedString(session.metadata?.machineId);
        if (!machineId) {
            continue;
        }
        const machine = params.machines[machineId];
        const groupingParts = resolveSessionProjectGroupingKeyPartsWithMachineMetadata(
            session.metadata ?? null,
            machine?.metadata ?? null,
            session.metadata?.path,
        );
        if (!groupingParts.pathKey) {
            continue;
        }
        return {
            serverId,
            machineId,
            rootPath: groupingParts.pathKey,
        };
    }

    return null;
}

function pushSessionGroupEntriesToList(params: Readonly<{
    listData: SessionListViewItem[];
    header: Omit<SessionListHeaderItem, 'type'>;
    sessions: ReadonlyArray<SessionListRenderableSession>;
    workspacesBySessionId: ReadonlyMap<string, SessionFolderWorkspaceRefV1>;
    projectKeysBySessionId?: ReadonlyMap<string, QualifiedProjectKeyV1>;
    fallbackGroupDisplay?: SessionListFallbackGroupDisplay;
    fallbackGroupDisplaysBySessionId?: ReadonlyMap<string, SessionListFallbackGroupDisplay>;
    section: SessionListSectionScope;
    groupKind: SessionListGroupSessionKind;
    serverScopeMeta: ServerScopeMeta;
    variant?: 'default' | 'no-path';
}>): void {
    params.listData.push({
        type: 'header',
        ...params.header,
        ...params.serverScopeMeta,
    });

    for (const session of params.sessions) {
        params.listData.push({
            type: 'session',
            session,
            ...((params.fallbackGroupDisplay ?? params.fallbackGroupDisplaysBySessionId?.get(session.id))
                ? { fallbackGroupDisplay: params.fallbackGroupDisplay ?? params.fallbackGroupDisplaysBySessionId?.get(session.id) } : {}),
            ...((params.header.projectKey ?? params.projectKeysBySessionId?.get(session.id))
                ? { projectKey: params.header.projectKey ?? params.projectKeysBySessionId?.get(session.id) } : {}),
            ...(params.workspacesBySessionId.has(session.id) ? { workspace: params.workspacesBySessionId.get(session.id) } : {}),
            section: resolveSectionForSession(params.section, session),
            groupKey: params.header.groupKey,
            groupKind: params.groupKind,
            ...(params.variant ? { variant: params.variant } : {}),
            ...params.serverScopeMeta,
        });
    }
}

function resolveSectionForSession(
    section: SessionListSectionScope,
    session: SessionListRenderableSession,
): SessionListActivitySection {
    if (section !== 'sessions') {
        return section;
    }
    return session.active ? 'active' : 'inactive';
}

/**
 * Emits one section for the whole qualified corpus.
 *
 * Access source is not a layout axis: owned, direct-share, Team and Group rows all
 * enter the same project/date grouping here, and direct access stays visible through
 * the canonical row context projection instead of an ownership partition.
 */
function pushSessionSectionToList(params: Readonly<{
    listData: SessionListViewItem[];
    sessions: ReadonlyArray<SessionListRenderableSession>;
    section: SessionListSectionScope;
    grouping: 'project' | 'date';
    machines: Record<string, MachineDisplayRenderable>;
    serverKey: string;
    projectServerId: string | null;
    serverScopeMeta: ServerScopeMeta;
    sessionTargetState?: SessionMachineTargetState;
    workspaceRefs?: readonly WorkspaceRefV1[];
    workspaceRefsServerId?: string;
    viewerAccountId?: string;
    sessionProjectKeyResolver?: ReturnType<typeof createSessionProjectKeyResolverV1>;
}>): void {
    if (params.sessions.length === 0) {
        return;
    }

    params.listData.push({
        type: 'header',
        title: params.section === 'sessions'
            ? t('tabs.sessions')
            : params.section === 'active'
                ? t('common.active')
                : t('common.inactive'),
        headerKind: params.section,
        groupKey: `${params.section}:${params.serverScopeMeta.serverId ?? 'local'}`,
        ...params.serverScopeMeta,
    });

    const projectGroups = groupSessionsByProject({ sessions: params.sessions, machines: params.machines,
        serverId: params.projectServerId, sessionTargetState: params.sessionTargetState, workspaceRefs: params.workspaceRefs,
        workspaceRefsServerId: params.workspaceRefsServerId, viewerAccountId: params.viewerAccountId,
        sessionProjectKeyResolver: params.sessionProjectKeyResolver, skipSort: params.grouping === 'date' });
    if (params.grouping === 'project') {
        pushProjectGroupsToList({
            listData: params.listData,
            groups: projectGroups,
            section: params.section,
            serverScopeMeta: params.serverScopeMeta,
            machines: params.machines,
            sessionTargetState: params.sessionTargetState,
        });
        return;
    }

    const workspacesBySessionId = new Map<string, SessionFolderWorkspaceRefV1>();
    const projectKeysBySessionId = new Map<string, QualifiedProjectKeyV1>();
    const fallbackGroupDisplaysBySessionId = new Map<string, SessionListFallbackGroupDisplay>();
    const fallbackDisplays = resolveFallbackGroupDisplays(projectGroups);
    for (const group of projectGroups) {
        for (const [id, workspace] of group.workspacesBySessionId) workspacesBySessionId.set(id, workspace);
        if (group.projectKey) for (const session of group.sessions) projectKeysBySessionId.set(session.id, group.projectKey);
        const fallbackDisplay = fallbackDisplays.get(group.key);
        if (fallbackDisplay) for (const session of group.sessions) fallbackGroupDisplaysBySessionId.set(session.id, fallbackDisplay);
    }
    const dateGroupedSessions = sortSessionListRenderableSessionsNewestUpdatedFirstIfNeeded([...params.sessions]);
    for (const group of buildSessionListDateGroups({
        items: dateGroupedSessions,
        readMeaningfulActivityAt: resolveSessionListRenderableMeaningfulActivityAt,
    })) {
        const groupKey = `server:${params.serverKey}:${params.section}:day:${group.dateKey}`;
        pushSessionGroupEntriesToList({
            listData: params.listData,
            section: params.section,
            groupKind: 'date',
            header: {
                title: group.title,
                headerKind: 'date',
                groupKey,
            },
            sessions: group.items,
            workspacesBySessionId,
            projectKeysBySessionId,
            fallbackGroupDisplaysBySessionId,
            serverScopeMeta: params.serverScopeMeta,
        });
    }
}

export function buildSessionListViewData(
    sessions: Readonly<Record<string, SessionListRenderableSession>>,
    machines: Readonly<Record<string, MachineDisplayRenderable>>,
    options: BuildSessionListViewDataOptions
): SessionListViewItem[] {
    const normalizedServerScope = options.serverScope
        ? normalizeSessionListServerScope(options.serverScope.serverId, options.serverScope.serverName)
        : null;
    const serverScopeMeta = normalizedServerScope
        ? {
            serverId: normalizedServerScope.serverId ?? undefined,
            serverName: normalizedServerScope.serverName ?? undefined,
        }
        : {};
    const visibleSessions: SessionListRenderableSession[] = [];

    for (const sessionIdRaw in sessions) {
        if (!Object.prototype.hasOwnProperty.call(sessions, sessionIdRaw)) {
            continue;
        }

        const session = sessions[sessionIdRaw];
        // Hide system sessions from user-facing lists by default.
        if (!isUserFacingSession(session)) {
            continue;
        }
        visibleSessions.push(session);
    }

    if (visibleSessions.length === 0) {
        return EMPTY_SESSION_LIST_VIEW_DATA;
    }

    const listData: SessionListViewItem[] = [];

    const serverKey = normalizeSessionListKeyParts(normalizedServerScope?.serverId).serverKey;
    const grouping = resolveSessionListGroupingMode({ layoutV1: options.layoutV1 });
    sortSessionListRenderableSessionsNewestFirstIfNeeded(visibleSessions);
    pushSessionSectionToList({
        listData,
        sessions: visibleSessions,
        section: 'sessions',
        grouping,
        machines,
        serverKey,
        projectServerId: normalizedServerScope?.serverId ?? null,
        serverScopeMeta,
        sessionTargetState: options.sessionTargetState,
        workspaceRefs: options.workspaceRefs,
        workspaceRefsServerId: options.workspaceRefsServerId,
        viewerAccountId: options.viewerAccountId,
        sessionProjectKeyResolver: options.sessionProjectKeyResolver,
    });

    return listData.length === 0 ? EMPTY_SESSION_LIST_VIEW_DATA : listData;
}
