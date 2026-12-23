import { SETTINGS_ROUTES } from '@/components/settings/catalog/routes';
import type { Href } from '@/components/appShell/workspace/destinationRoute';

export const CREWS_COLLECTION_ROOT = SETTINGS_ROUTES.crews;
export const NEW_CREW_SEGMENT = 'new';

export function crewRoute(crewId: string): string {
    return `${CREWS_COLLECTION_ROOT}/${encodeURIComponent(crewId)}`;
}

export function newCrewRoute(): string {
    return `${CREWS_COLLECTION_ROOT}/${NEW_CREW_SEGMENT}`;
}

export function crewSettingsHref(pathname: string, serverId?: string): Href {
    return (serverId ? { pathname, params: { serverId } } : pathname) as Href;
}

export function resolveCrewSelection(pathname: string): string | null {
    if (!pathname.startsWith(`${CREWS_COLLECTION_ROOT}/`)) return null;
    return pathname.slice(CREWS_COLLECTION_ROOT.length + 1).split('/')[0] || null;
}

export function resolveCrewsChildRoute(pathname: string): string {
    const selection = resolveCrewSelection(pathname);
    return selection === NEW_CREW_SEGMENT ? 'new' : selection === null ? 'index' : '[crewId]';
}
