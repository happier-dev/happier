import type { RoleCatalogEntry } from '@/sync/domains/roles/roleCatalog';

/** The same removal affordance on the detail, phone list and collection rail: your own Roles, and a Team's for its managers. */
export function isRoleRemovable(entry: RoleCatalogEntry): entry is RoleCatalogEntry & Required<Pick<RoleCatalogEntry, 'revision'>> {
    return (entry.owner?.kind === 'team' ? entry.canDelete === true : entry.source === 'user' && !entry.viewOnly)
        && entry.revision !== undefined;
}
