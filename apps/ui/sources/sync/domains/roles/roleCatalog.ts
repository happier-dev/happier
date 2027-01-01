import { z } from 'zod/mini';
import { BUILT_IN_ROLE_IDS_V1, BUILT_IN_ROLES_V1, type BuiltInRoleIdV1 } from '@happier-dev/protocol/prompts/roles/builtInRolesV1';
import { lockedArtifactLine, presentArtifactGone, presentArtifactWaitingForAccess } from '@/components/artifacts/presentLockedArtifact';
import { t } from '@/text';
import { RoleActionEntryV1Schema, RoleActionOutputSchemasV1 } from '@happier-dev/protocol/prompts/roles/roleActionsV1';
import { resolveRoleDefinitionV1, resolveRoleSelectionV1 } from '@happier-dev/protocol/prompts/roles/resolveRoleSelectionV1';
import { sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import type { ResolvedRoleV1, RoleInstructionsOverrideV1, WorkflowRoleV1 } from '@happier-dev/protocol/prompts/roles/rolesV1';
import { readRoleInlineInstructionsV1 } from '@happier-dev/protocol/prompts/roles/roleInstructionsV1';
import { readRoleStartKindRefusalV1, type RoleArtifactV1, type RoleRunsAsV1 } from '@happier-dev/protocol/prompts/roles/roleArtifactV1';

/** One `roles.list` item (the Action's result contract): a role document and, for Artifacts, its revision. */
const RolesListItemSchema = RoleActionEntryV1Schema;
export type RolesListItem = z.infer<typeof RolesListItemSchema>;

const RolesListOutputSchema = z.object({
    items: z.array(z.unknown()),
    sourceStatus: z.optional(z.unknown()),
    lockedArtifactIds: z.optional(z.unknown()),
});

/** Keeps readable Roles even when the answer cannot describe every choice. */
export function parseRolesListOutput(output: unknown): Readonly<{
    items: ReadonlyArray<RolesListItem>;
    choicesComplete: boolean;
    lockedArtifactIds?: readonly string[];
}> | null {
    const parsed = RolesListOutputSchema.safeParse(output);
    if (!parsed.success) return null;
    const items: RolesListItem[] = [];
    for (const candidate of parsed.data.items) {
        const item = RoleActionEntryV1Schema.safeParse(candidate);
        if (item.success) items.push(item.data);
    }
    const { sourceStatus, lockedArtifactIds } = RoleActionOutputSchemasV1['roles.list'].shape;
    const source = sourceStatus.safeParse(parsed.data.sourceStatus);
    const locked = lockedArtifactIds.safeParse(parsed.data.lockedArtifactIds);
    return {
        items,
        choicesComplete: source.success && source.data === 'ready'
            && locked.success && !locked.data?.length && items.length === parsed.data.items.length,
        ...(locked.success && locked.data?.length ? { lockedArtifactIds: locked.data } : {}),
    };
}

export type RoleSourceKind = 'built_in' | 'user' | 'shared' | 'plugin';

/**
 * A role as the reader's Settings layer shows it: the listed document with the reader's own
 * `rolesV1` override applied by the definition resolver (`resolveRoleDefinitionV1`).
 */
export type RoleCatalogEntry = Readonly<{
    roleId: string;
    source: RoleSourceKind;
    /** The effective Settings-layer role. A disabled role keeps its document so it can be turned back on. */
    role: ResolvedRoleV1;
    /** The listed Role document before the reader’s own override. */
    originalRole: RoleArtifactV1;
    /** The reader's own override of a built-in, plugin or shared role; Reset removes it. */
    override?: RoleInstructionsOverrideV1;
    /** Current Artifact revision; viewOnly controls whether it may be written. */
    revision?: Readonly<{ headerVersion: number; bodyVersion: number }>;
    owner?: RolesListItem['owner'];
    ownerDisplayName?: RolesListItem['ownerDisplayName'];
    canDelete?: RolesListItem['canDelete'];
    pluginId?: string;
    pluginDisplayName?: string;
    /** Shared with the reader to use only: the document is read-only; the reader's own overrides still apply. */
    viewOnly: boolean;
    /** Migrated from the reader's 0.2 sub-agents guidance. */
    migratedFromV0_2: boolean;
}>;

const BUILT_IN_ROLE_IDS: ReadonlySet<string> = new Set(BUILT_IN_ROLE_IDS_V1);

function isBuiltInRoleIdV1(roleId: string): roleId is BuiltInRoleIdV1 {
    return BUILT_IN_ROLE_IDS.has(roleId);
}

const BUILT_IN_ROLE_PURPOSE_KEYS: Record<BuiltInRoleIdV1, Parameters<typeof t>[0]> = {
    orchestrator: 'roles.builtIn.orchestrator',
    planner: 'roles.builtIn.planner',
    builder: 'roles.builtIn.builder',
    reviewer: 'roles.builtIn.reviewer',
    judge: 'roles.builtIn.judge',
    second_opinion: 'roles.builtIn.second_opinion',
    scout: 'roles.builtIn.scout',
    approval_reviewer: 'roles.builtIn.approval_reviewer',
    assistant: 'roles.builtIn.assistant',
};
const BUILT_IN_ROLE_NAME_KEYS: Record<BuiltInRoleIdV1, Parameters<typeof t>[0]> = {
    orchestrator: 'roles.builtInNames.orchestrator',
    planner: 'roles.builtInNames.planner',
    builder: 'roles.builtInNames.builder',
    reviewer: 'roles.builtInNames.reviewer',
    judge: 'roles.builtInNames.judge',
    second_opinion: 'roles.settings.secondOpinionTitle',
    scout: 'roles.builtInNames.scout',
    approval_reviewer: 'roles.builtInNames.approval_reviewer',
    assistant: 'roles.builtInNames.assistant',
};
const PLUGIN_ROLE_ID = /^plugin:([^/]+)\/(.+)$/u;

/** A built-in role reads in the App's language; the stored name, and what agents read, stays as it is. */
export function roleDisplayName(role: Pick<ResolvedRoleV1, 'roleId' | 'name'>): string {
    return isBuiltInRoleIdV1(role.roleId) && role.name === BUILT_IN_ROLES_V1[role.roleId].name
        ? t(BUILT_IN_ROLE_NAME_KEYS[role.roleId]) : role.name;
}

function classify(item: RolesListItem): Readonly<{ source: RoleSourceKind; pluginId?: string }> {
    if (BUILT_IN_ROLE_IDS.has(item.roleId)) return { source: 'built_in' };
    const plugin = PLUGIN_ROLE_ID.exec(item.roleId);
    if (plugin) return { source: 'plugin', pluginId: plugin[1] };
    return { source: item.shared ? 'shared' : 'user' };
}

/** Built-ins first (in their catalog order), then the reader's roles, shared roles, plugin roles. */
const SOURCE_ORDER: Readonly<Record<RoleSourceKind, number>> = { built_in: 0, user: 1, shared: 2, plugin: 3 };

type RoleCatalogInput = Readonly<{
    items: ReadonlyArray<RolesListItem>;
    overrides: Readonly<Record<string, RoleInstructionsOverrideV1>>;
}>;

/** Shared read-owner projection: unchanged documents/overrides never re-enter the Role resolver. */
export function createRoleCatalogProjection(): (input: RoleCatalogInput) => ReadonlyArray<RoleCatalogEntry> {
    let previous = new Map<string, Readonly<{ item: RolesListItem; override: RoleInstructionsOverrideV1 | undefined; entry: RoleCatalogEntry }>>();
    let entries: ReadonlyArray<RoleCatalogEntry> = [];
    let lastInput: RoleCatalogInput | undefined;
    return (input) => {
        if (lastInput?.items === input.items && lastInput.overrides === input.overrides) return entries;
        const next = new Map<string, Readonly<{ item: RolesListItem; override: RoleInstructionsOverrideV1 | undefined; entry: RoleCatalogEntry }>>();
        const ordered = input.items.flatMap((item, index) => {
            const { source, pluginId } = classify(item);
            const override = source === 'user' ? undefined : input.overrides[item.roleId];
            const stored = previous.get(item.roleId);
            if (stored && sameStrictJsonValue(stored.item, item) && sameStrictJsonValue(stored.override, override)) {
                next.set(item.roleId, stored);
                return [{ entry: stored.entry, index }];
            }
            const resolved = resolveRoleDefinitionV1({
                roleId: item.roleId,
                settingsRoles: { [item.roleId]: item.role },
                settingsOverrides: override ? { [item.roleId]: override } : {},
                ...(pluginId ? { pluginRoles: [{ pluginId, localId: item.roleId.slice(`plugin:${pluginId}/`.length), role: item.role }] } : {}),
            });
            if (!resolved.ok) return [];
            const entry: RoleCatalogEntry = {
                roleId: item.roleId,
                source,
                role: resolved.selection,
                originalRole: item.role,
                ...(override ? { override } : {}),
                viewOnly: item.viewOnly,
                migratedFromV0_2: item.migratedFromV0_2,
                ...(item.revision ? { revision: item.revision } : {}),
                ...(item.owner ? { owner: item.owner, ownerDisplayName: item.ownerDisplayName, canDelete: item.canDelete } : {}),
                ...(pluginId ? { pluginId } : {}),
                ...(item.pluginDisplayName ? { pluginDisplayName: item.pluginDisplayName } : {}),
            };
            next.set(item.roleId, { item, override, entry });
            return [{ entry, index }];
        });
        const incoming = ordered
            .sort((a, b) => (SOURCE_ORDER[a.entry.source] - SOURCE_ORDER[b.entry.source]) || (a.index - b.index))
            .map(({ entry }) => entry);
        if (incoming.length !== entries.length || incoming.some((entry, index) => entry !== entries[index])) entries = incoming;
        previous = next;
        lastInput = input;
        return entries;
    };
}

export function buildRoleCatalog(input: RoleCatalogInput): ReadonlyArray<RoleCatalogEntry> {
    return createRoleCatalogProjection()(input);
}

/** The executable Artifact body excludes resolver-only identity and diagnostics. */
export function resolvedRoleToArtifact(role: ResolvedRoleV1): RoleArtifactV1 {
    const { roleId: _roleId, changedAt: _changedAt, ...artifact } = role;
    return artifact;
}

/**
 * What a role is for, in one line. A built-in role whose instructions are still its own says it in
 * the product's words (its instructions are written for the agent, not the person); any other role
 * — and a built-in the reader rewrote — is described by the first sentence of its instructions.
 */
export function describeRolePurpose(role: Pick<ResolvedRoleV1, 'roleId' | 'instructions'>): string {
    if (isBuiltInRoleIdV1(role.roleId)) {
        if (sameStrictJsonValue(role.instructions, BUILT_IN_ROLES_V1[role.roleId].instructions)) {
            return t(BUILT_IN_ROLE_PURPOSE_KEYS[role.roleId]);
        }
    }
    const firstLine = readRoleInlineInstructionsV1(role.instructions).trim().split('\n')[0]?.trim() ?? '';
    const sentenceEnd = firstLine.search(/[.!?](\s|$)/u);
    return sentenceEnd >= 0 ? firstLine.slice(0, sentenceEnd + 1) : firstLine;
}

function resolveNamedRole(roleId: string, workflowRoles: readonly WorkflowRoleV1[] | undefined, entry: RoleCatalogEntry | null | undefined) {
    return resolveRoleSelectionV1({ roleId, workflowRoles: workflowRoles ?? [],
        settingsRoles: entry ? { [roleId]: entry.role } : {}, settingsOverrides: entry?.override ? { [roleId]: entry.override } : {} });
}

/** Whether a role works in a Session or as a background run; `null` while no layer says it. */
export function findRoleRunsAsKind(roleId: string, workflowRoles?: readonly WorkflowRoleV1[], entry?: RoleCatalogEntry | null): RoleRunsAsV1['kind'] | null {
    const resolved = resolveNamedRole(roleId, workflowRoles, entry);
    return resolved.ok ? resolved.selection.runsAs.kind : null;
}

/** Why a role can't start this way, as its name and how it runs; `null` when it can, or while no layer says how it runs. */
export function describeRoleStartKindRefusal(kind: RoleRunsAsV1['kind'], roleId: string, workflowRoles?: readonly WorkflowRoleV1[], entry?: RoleCatalogEntry | null): string | null {
    const resolved = resolveNamedRole(roleId, workflowRoles, entry);
    if (!resolved.ok || !readRoleStartKindRefusalV1(resolved.selection, kind)) return null;
    return `${roleDisplayName(resolved.selection)} · ${t(kind === 'session' ? 'roles.settings.runsAsBackgroundDescription' : 'roles.settings.runsAsSessionDescription')}`;
}

/**
 * A role as people read it ("Second opinion", "Reviewer"): a built-in's, the reader's Account Role
 * (its catalog entry) or the workflow's own, through the one role resolver. A role that no longer
 * resolves keeps the name a layer still gives it; `null` when no layer names it.
 */
export function findRoleDisplayName(roleId: string, workflowRoles?: readonly WorkflowRoleV1[], entry?: RoleCatalogEntry | null): string | null {
    const resolved = resolveNamedRole(roleId, workflowRoles, entry);
    if (resolved.ok && resolved.selection.name) return roleDisplayName(resolved.selection);
    const pin = workflowRoles?.find((role) => role.roleId === roleId);
    const name = (pin && 'name' in pin ? pin.name : undefined) ?? entry?.role.name;
    return name ? roleDisplayName({ roleId, name }) : null;
}

/** Why no layer names a role: its list is still being read, couldn't be read, or keeps it from this person. */
export function describeUnnamedRole(roleId: string,
    catalog: Readonly<{ status: 'loading' | 'ready' | 'failed'; lockedArtifactIds?: readonly string[] }>): string {
    if (catalog.status !== 'ready') return t(catalog.status === 'loading' ? 'common.loading' : 'common.unavailable');
    return catalog.lockedArtifactIds?.includes(roleId) ? presentArtifactWaitingForAccess().title : presentArtifactGone().hint;
}

/** The role's name, never its id: where no layer names it, that it is a role and why it has no name. */
export function resolveRoleDisplayName(roleId: string, workflowRoles: readonly WorkflowRoleV1[] | undefined,
    catalog: Readonly<{ entry: RoleCatalogEntry | null }> & Parameters<typeof describeUnnamedRole>[1]): string {
    const name = findRoleDisplayName(roleId, workflowRoles, catalog.entry);
    if (name !== null) return name;
    const reason = describeUnnamedRole(roleId, catalog);
    return catalog.status === 'ready' ? lockedArtifactLine({ title: t('roles.rail.title'), hint: reason }) : reason;
}
