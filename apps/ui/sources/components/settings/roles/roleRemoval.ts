import type { RoleCatalogEntry } from '@/sync/domains/roles/roleCatalog';

/** The same removal affordance on the detail, phone list and collection rail. */
export function isRoleRemovable(entry: RoleCatalogEntry): entry is RoleCatalogEntry & Required<Pick<RoleCatalogEntry, 'revision'>> {
    return entry.source === 'user' && !entry.viewOnly && entry.revision !== undefined;
}
