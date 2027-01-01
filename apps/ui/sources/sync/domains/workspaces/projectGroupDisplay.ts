import type { QualifiedProjectKeyV1, WorkspaceRefV1 } from '@happier-dev/protocol/workspaces/workspaceRefV1';
import { isEarlierProjectBaselineRefV1, projectWorkspaceRefV1, qualifyCollidingProjectTitlesV1, resolveWorkspacePathBasenameV1 } from '@happier-dev/protocol/workspaces/workspaceRefResolutionV1';
import { resolveServerProfileScopeIdForIdentifier } from '@/sync/domains/server/serverProfiles';
import type { ProjectOrganizationRow } from './projectAccountRows';

const JSON_STRING_ESCAPE_RE = /["\\\u0000-\u001f\ud800-\udfff]/;
const PROJECT_KEY_PREFIX = '["project","';
const PROJECT_KEY_SUFFIX = '"]';

function formatProjectGroupIdentityKey(scopeId: string, projectKey: string): string {
    if (!JSON_STRING_ESCAPE_RE.test(scopeId) && !JSON_STRING_ESCAPE_RE.test(projectKey)) {
        return `${PROJECT_KEY_PREFIX}${scopeId}","${projectKey}${PROJECT_KEY_SUFFIX}`;
    }
    return JSON.stringify(['project', scopeId, projectKey]);
}

/** Batch-local Project key resolver that resolves each Home scope id once per synchronous projection. */
export function createProjectGroupIdentityKeyResolver(): (project: QualifiedProjectKeyV1) => string {
    const scopeIdByServerId = new Map<string, string>();
    let lastServerId: string | undefined;
    let lastScopeId = '';
    return (project: QualifiedProjectKeyV1): string => {
        const serverId = project.serverId;
        let scopeId: string;
        if (serverId === lastServerId) {
            scopeId = lastScopeId;
        } else {
            const cached = scopeIdByServerId.get(serverId);
            if (cached !== undefined) {
                scopeId = cached;
            } else {
                scopeId = resolveServerProfileScopeIdForIdentifier(serverId) || serverId;
                scopeIdByServerId.set(serverId, scopeId);
            }
            lastServerId = serverId;
            lastScopeId = scopeId;
        }
        return formatProjectGroupIdentityKey(scopeId, project.projectKey);
    };
}

export function projectGroupIdentityKey(project: QualifiedProjectKeyV1): string {
    const scopeId = resolveServerProfileScopeIdForIdentifier(project.serverId) || project.serverId;
    return formatProjectGroupIdentityKey(scopeId, project.projectKey);
}

export function readProjectGroupIdentityKey(value: string): QualifiedProjectKeyV1 | null {
    if (
        typeof value === 'string'
        && value.startsWith(PROJECT_KEY_PREFIX)
        && value.endsWith(PROJECT_KEY_SUFFIX)
    ) {
        const separatorIndex = value.indexOf('","', PROJECT_KEY_PREFIX.length);
        if (separatorIndex > PROJECT_KEY_PREFIX.length) {
            const serverId = value.slice(PROJECT_KEY_PREFIX.length, separatorIndex);
            const projectKey = value.slice(separatorIndex + 3, value.length - PROJECT_KEY_SUFFIX.length);
            if (
                projectKey.length > 0
                && !JSON_STRING_ESCAPE_RE.test(serverId)
                && !JSON_STRING_ESCAPE_RE.test(projectKey)
            ) {
                return { serverId, projectKey };
            }
        }
    }
    let parsed: unknown;
    try { parsed = JSON.parse(value); } catch { return null; }
    if (!Array.isArray(parsed) || parsed.length !== 3 || parsed[0] !== 'project'
        || typeof parsed[1] !== 'string' || !parsed[1] || typeof parsed[2] !== 'string' || !parsed[2]) return null;
    return { serverId: parsed[1], projectKey: parsed[2] };
}

export type ProjectGroupDisplay = Readonly<{
    project: QualifiedProjectKeyV1;
    baseline: WorkspaceRefV1 | null;
    title: string | null;
    hasCustomLabel: boolean;
}>;

/** Admitted exact-group display only: this does not associate a Session with a private Project. */
export type SessionListFallbackGroupDisplay = Readonly<{ groupKey: string; title: string }>;

/**
 * Names folders without an accepted Project as the Project lists name theirs. Only folders of one Machine are
 * told apart here, since a list already names the Machine; an accepted Project keeps the title it has.
 */
export function qualifySessionListFallbackTitles(groups: ReadonlyArray<SessionListFallbackGroupDisplay & Readonly<{
    machineId: string; accepted: boolean; rootPath: string | undefined;
}>>): ReadonlyMap<string, SessionListFallbackGroupDisplay> {
    const byMachine = new Map<string, Map<string, (typeof groups)[number]>>();
    for (const group of groups) {
        const facts = byMachine.get(group.machineId) ?? new Map<string, (typeof groups)[number]>();
        facts.set(group.groupKey, group);
        byMachine.set(group.machineId, facts);
    }
    const result = new Map<string, SessionListFallbackGroupDisplay>();
    for (const facts of byMachine.values()) {
        const titles = qualifyCollidingProjectTitlesV1(facts, { compact: true });
        for (const { groupKey, title, accepted } of facts.values()) {
            if (!accepted) result.set(groupKey, { groupKey, title: titles.get(groupKey) ?? title });
        }
    }
    return result;
}

/** Header visibility cannot own the row's name. A published Project key always takes precedence. */
export function readSessionListProjectDisplay(
    item: Readonly<{ projectKey?: QualifiedProjectKeyV1; fallbackGroupDisplay?: SessionListFallbackGroupDisplay }>,
    projectDisplayByKey: ReadonlyMap<string, ProjectGroupDisplay>,
): Readonly<{ title: string | null; baseline?: WorkspaceRefV1 | null }> | undefined {
    return item.projectKey ? projectDisplayByKey.get(projectGroupIdentityKey(item.projectKey)) : item.fallbackGroupDisplay;
}

/** One Project's baseline by the index's election, without building the whole index (Space marks). */
export function readProjectBaselineRef(workspaceRefs: readonly WorkspaceRefV1[], project: QualifiedProjectKeyV1): WorkspaceRefV1 | null {
    const resolveKey = createProjectGroupIdentityKeyResolver();
    const key = resolveKey(project);
    let baseline: WorkspaceRefV1 | null = null;
    for (const ref of workspaceRefs) {
        if (resolveKey(projectWorkspaceRefV1(ref)) !== key) continue;
        if (!baseline || isEarlierProjectBaselineRefV1(ref, baseline)) baseline = ref;
    }
    return baseline;
}

/** A Project without its own label is named by its baseline checkout: the checkout's label, else its folder. */
export function projectBaselineTitle(ref: WorkspaceRefV1): string | null {
    return ref.label ?? resolveWorkspacePathBasenameV1(ref.rootPath);
}

/** One Project's name as the Project lists show it. */
export function readProjectTitle(
    rows: Readonly<{ workspaceRefs: readonly WorkspaceRefV1[]; organizations: readonly ProjectOrganizationRow[] }> | null,
    project: QualifiedProjectKeyV1,
): string | null {
    return rows ? buildProjectGroupDisplayIndex(rows.workspaceRefs, rows.organizations).get(projectGroupIdentityKey(project))?.title ?? null : null;
}

/** Reachability, list order and activity never elect the baseline or name its Project. */
export function buildProjectGroupDisplayIndex(
    workspaceRefs: readonly WorkspaceRefV1[],
    organizations: readonly Readonly<{
        key: ProjectOrganizationRow['key'];
        value: Pick<ProjectOrganizationRow['value'], 'label'>;
    }>[] = [],
    machineNames?: Readonly<Record<string, string>>,
    resolveKey: (project: QualifiedProjectKeyV1) => string = createProjectGroupIdentityKeyResolver(),
): ReadonlyMap<string, ProjectGroupDisplay> {
    const result = new Map<string, ProjectGroupDisplay>();
    for (const ref of workspaceRefs) {
        const project = projectWorkspaceRefV1(ref);
        const key = resolveKey(project);
        const previous = result.get(key)?.baseline;
        if (previous && !isEarlierProjectBaselineRefV1(ref, previous)) continue;
        const title = projectBaselineTitle(ref);
        result.set(key, { project, baseline: ref, title, hasCustomLabel: false });
    }
    for (const row of organizations) {
        const project = { serverId: row.key.serverId, projectKey: row.key.projectKey };
        const key = resolveKey(project);
        const previous = result.get(key);
        const title = row.value.label ?? previous?.title ?? null;
        result.set(key, { project, baseline: previous?.baseline ?? null, title,
            hasCustomLabel: row.value.label !== undefined });
    }
    if (result.size > 1) {
        const titleInputs = new Map<string, { title: string | null; rootPath: string | undefined; machineName: string | undefined }>();
        for (const [key, display] of result) {
            const baseline = display.baseline;
            titleInputs.set(key, {
                title: display.title,
                rootPath: baseline?.rootPath,
                machineName: baseline?.machineId === undefined ? undefined : machineNames?.[baseline.machineId],
            });
        }
        const titles = qualifyCollidingProjectTitlesV1(titleInputs, { compact: true });
        for (const [key, title] of titles) {
            const display = result.get(key)!;
            if (title !== display.title) result.set(key, { ...display, title });
        }
    }
    return result;
}
