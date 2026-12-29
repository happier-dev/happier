import { groupArtifactsByOwner } from '@/components/artifacts/owner/groupArtifactsByOwner';
import type { RoleCatalogEntry } from '@/sync/domains/roles/roleCatalog';
import { t } from '@/text';

export function readRoleOwnership(entry: RoleCatalogEntry) {
    return { yours: entry.source !== 'shared', teamId: entry.owner?.kind === 'team' ? entry.owner.teamId : null };
}

export type RoleOriginGroup = Readonly<{ id: string; title: string; entries: readonly RoleCatalogEntry[] }>;

/** Roles under where they come from (Built-in, Yours, a Team, Plugins), in the order Settings lists them. */
export function groupRolesByOrigin(entries: readonly RoleCatalogEntry[]) {
    const builtIn: RoleCatalogEntry[] = [];
    const plugins: RoleCatalogEntry[] = [];
    const authored: RoleCatalogEntry[] = [];
    for (const entry of entries) {
        if (entry.source === 'built_in') builtIn.push(entry);
        else if (entry.source === 'plugin') plugins.push(entry);
        else authored.push(entry);
    }
    const ownerGroups = groupArtifactsByOwner(authored, entry => ({
        ...readRoleOwnership(entry),
        teamName: entry.ownerDisplayName,
    }));
    return { ownerGroups, groups: [
        { id: 'built_in', title: t('roles.settings.groupBuiltIn'), entries: builtIn },
        ...ownerGroups.map(group => ({ id: group.key, title: group.title, entries: group.items })),
        { id: 'plugin', title: t('roles.settings.groupPlugins'), entries: plugins },
    ] satisfies readonly RoleOriginGroup[] };
}

/** A Role menu's rows in Settings' order, each with its section title; Roles of one origin need no title. */
export function listRolesByOrigin(entries: readonly RoleCatalogEntry[]): readonly Readonly<{ entry: RoleCatalogEntry; category?: string }>[] {
    const groups = groupRolesByOrigin(entries).groups.filter(group => group.entries.length > 0);
    return groups.flatMap(group => group.entries.map(entry => groups.length > 1 ? { entry, category: group.title } : { entry }));
}
