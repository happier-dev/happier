import * as React from 'react';

import { useRoleCatalog, type RoleCatalogState } from '@/components/roles/catalog/useRoleCatalog';
import { describeArtifactTeam } from '@/components/artifacts/owner/groupArtifactsByOwner';
import { groupRolesByOrigin } from '@/components/roles/catalog/roleOrigins';
import { useRoleEnginePresentation } from '@/components/roles/catalog/useRoleEnginePresentation';
import { describeRolePurpose, roleDisplayName } from '@/sync/domains/roles/roleCatalog';

import { t } from '@/text';

import type { RoleRailItem } from './rolesRailTypes';
import { readRoleInlineInstructionsV1 } from '@happier-dev/protocol/prompts/roles/roleInstructionsV1';
import { resolveRoleSelectionV1 } from '@happier-dev/protocol/prompts/roles/resolveRoleSelectionV1';
import type { WorkflowRoleV1 } from '@happier-dev/protocol/prompts/roles/rolesV1';
import type { SessionRolesV1 } from '@happier-dev/protocol/prompts/roles/sessionRolesSnapshot';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';

/** The reader's enabled roles as rail rows, read when the rail opens. */
export function useRoleRailItems(
    workflowRoles?: readonly WorkflowRoleV1[],
    serverId?: string | null,
    sessionRoles?: SessionRolesV1,
    forSession = false,
): ReadonlyArray<RoleRailItem> {
    return useRoleRailCatalog(workflowRoles, serverId, sessionRoles, forSession).items;
}

/** A Team's role says whose it is, and two roles with one name each say where they come from. */
export function withRoleOrigins(items: readonly RoleRailItem[], entries: RoleCatalogState['entries']): readonly RoleRailItem[] {
    const count = new Map<string, number>();
    for (const item of items) count.set(item.name, (count.get(item.name) ?? 0) + 1);
    const teams = new Map(entries.map(entry => [entry.roleId, describeArtifactTeam(entry)] as const));
    if (count.size === items.length && ![...teams.values()].some(Boolean)) return items;
    const origins = new Map(groupRolesByOrigin(entries).groups.flatMap(group => group.entries.map(entry => [entry.roleId, group.title] as const)));
    return items.map(item => {
        const origin = teams.get(item.roleId) ?? (count.get(item.name) === 1 ? undefined : origins.get(item.roleId));
        return origin ? { ...item, origin } : item;
    });
}

/** A turned-off role is not offered at all; only a role that cannot resolve is "unavailable". */
function isTurnedOff(layer: Readonly<{ enabled?: unknown }> | undefined): boolean {
    return layer?.enabled === false;
}

/**
 * The open picker preserves the catalog's read state instead of calling an unresolved list empty.
 * The Orchestrator is the session it is turned on in (ORC §3.3, lab `editor-G3`), so only a live
 * session's own rail (`forSession`) offers it.
 */
export function useRoleRailCatalog(
    workflowRoles?: readonly WorkflowRoleV1[],
    serverId?: string | null,
    sessionRoles?: SessionRolesV1,
    forSession = false,
    addressed?: ServerAccountScopeLifetime,
    active = true,
): Readonly<{
    items: ReadonlyArray<RoleRailItem>;
    status: RoleCatalogState['status'];
    refresh: RoleCatalogState['refresh'];
    lockedArtifactIds: RoleCatalogState['lockedArtifactIds'];
}> {
    const catalog = useRoleCatalog(serverId, addressed, active);
    const presentEngine = useRoleEnginePresentation(serverId);
    const items = React.useMemo(() => withRoleOrigins([...new Set([
        ...catalog.entries.map(entry => entry.roleId),
        ...Object.keys(sessionRoles?.sessionRoles ?? {}),
        ...(workflowRoles ?? []).map(role => role.roleId),
    ])]
        .flatMap((roleId): RoleRailItem[] => {
            if (roleId === 'orchestrator' && !forSession) return [];
            const entry = catalog.entries.find(candidate => candidate.roleId === roleId);
            const pin = workflowRoles?.find(candidate => candidate.roleId === roleId);
            const sessionRole = sessionRoles?.sessionRoles[roleId];
            const resolved = resolveRoleSelectionV1({ roleId, settingsRoles: entry ? { [roleId]: entry.role } : {},
                settingsOverrides: entry?.override ? { [roleId]: entry.override } : {}, sessionRoles, workflowRoles });
            if (!resolved.ok) {
                if ([entry?.role, sessionRole, pin && 'enabled' in pin ? pin : undefined].some(isTurnedOff)) return [];
                // Still named by whichever layer named it; one no layer names is only known to be a role.
                const name = (pin && 'name' in pin ? pin.name : undefined) ?? sessionRole?.name ?? entry?.role.name;
                return [{ roleId, name: name ? roleDisplayName({ roleId, name }) : t('roles.rail.title'), purpose: '', unavailable: 'role' }];
            }
            if (!resolved.selection.enabled) return [];
            const role = resolved.selection;
            const engine = presentEngine(role.engine);
            return [{
                roleId,
                name: roleDisplayName(role),
                purpose: describeRolePurpose(role),
                instructions: readRoleInlineInstructionsV1(role.instructions).trim(),
                runsAs: role.runsAs.kind,
                ...(role.workspaceWrites === 'allow' ? {} : { workspaceWrites: role.workspaceWrites }),
                ...(engine.label ? { engineLabel: engine.label } : {}),
                ...(engine.icon ? { engineIcon: engine.icon } : {}),
                ...(role.engine ? { agentTargetKey: role.engine.agentTargetKey } : {}),
                ...(role.engine && engine.unavailable ? { unavailable: 'engine' as const } : {}),
            }];
        }), catalog.entries), [catalog.entries, forSession, presentEngine, sessionRoles, workflowRoles]);
    return React.useMemo(() => ({ items, status: catalog.status, refresh: catalog.refresh, lockedArtifactIds: catalog.lockedArtifactIds }),
        [items, catalog.status, catalog.refresh, catalog.lockedArtifactIds]);
}
