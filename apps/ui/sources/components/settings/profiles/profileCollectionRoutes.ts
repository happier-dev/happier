import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { createHappierCollectionVisitMemory } from '@happier-dev/plugin-ui/presentation';
import { PROFILE_QUALIFIED_DETAIL_SEGMENT, PROFILE_SETTINGS_CHILD_ROUTES } from '@/components/settings/navigation/settingsRouteDefinitions';
import { resolveSettingsNestedRouteName } from '@/components/settings/navigation/settingsRouteMatching';

/** Settings › Profiles: the collection's own route. */
export const PROFILES_COLLECTION_ROOT = '/settings/profiles';
export const DEFAULT_ENVIRONMENT_ROUTE = `${PROFILES_COLLECTION_ROOT}/${PROFILE_SETTINGS_CHILD_ROUTES.defaultEnvironment}`;

export function profileRoute(profileId: string): string {
    const encodedId = encodeURIComponent(profileId);
    if (profileId === PROFILE_SETTINGS_CHILD_ROUTES.draft || profileId === PROFILE_SETTINGS_CHILD_ROUTES.defaultEnvironment) {
        return `${PROFILES_COLLECTION_ROOT}/${PROFILE_QUALIFIED_DETAIL_SEGMENT}/${encodedId}`;
    }
    return `${PROFILES_COLLECTION_ROOT}/${encodedId}`;
}

/** The draft of a new profile in the collection; `cloneFrom` starts it as a copy of a saved or built-in profile. */
export function newProfileRoute(cloneFrom?: string | null): string {
    const base = `${PROFILES_COLLECTION_ROOT}/${PROFILE_SETTINGS_CHILD_ROUTES.draft}`;
    return cloneFrom ? `${base}?cloneFrom=${encodeURIComponent(cloneFrom)}` : base;
}

export function newProfileFromComposerRoute(draftId: string, scope: ServerAccountScope): string {
    const query = new URLSearchParams({ fromDraft: draftId, draftServerId: scope.serverId, draftAccountId: scope.accountId });
    return `${newProfileRoute()}?${query}`;
}

/** Opens an unsaved Account Preset from a Session's retained start. */
export function newProfileFromSessionRoute(sessionId: string, scope: ServerAccountScope): string {
    const query = new URLSearchParams({ fromSession: sessionId, draftServerId: scope.serverId, draftAccountId: scope.accountId });
    return `${newProfileRoute()}?${query}`;
}

/** Opens an unsaved Account Preset from the setup a Workflow Run was started with. */
export function newProfileFromRunRoute(runId: string, scope: ServerAccountScope): string {
    const query = new URLSearchParams({ fromRun: runId, draftServerId: scope.serverId, draftAccountId: scope.accountId });
    return `${newProfileRoute()}?${query}`;
}

export type ProfileCollectionSelection =
    | Readonly<{ kind: 'none' }>
    | Readonly<{ kind: 'draft' }>
    | Readonly<{ kind: 'defaultEnvironment' }>
    | Readonly<{ kind: 'profile'; profileId: string }>;

/** What the route selects in the collection; the rail highlights it and the detail pane shows it. */
export function resolveProfileCollectionSelection(pathname: string): ProfileCollectionSelection {
    const route = resolveProfilesChildRoute(pathname);
    if (route === PROFILE_SETTINGS_CHILD_ROUTES.draft) return { kind: 'draft' };
    if (route === PROFILE_SETTINGS_CHILD_ROUTES.defaultEnvironment) return { kind: 'defaultEnvironment' };
    if (route === PROFILE_SETTINGS_CHILD_ROUTES.profile || route === PROFILE_SETTINGS_CHILD_ROUTES.qualifiedProfile) {
        const segment = pathname.trim().replace(/\/+$/, '').split('/').at(-1)!;
        return { kind: 'profile', profileId: decodeURIComponent(segment) };
    }
    return { kind: 'none' };
}

/** The nested stack screen shown at `pathname` (registry names under the `profiles` navigator). */
export function resolveProfilesChildRoute(pathname: string): string {
    return resolveSettingsNestedRouteName('profiles', pathname) ?? 'index';
}

/**
 * The profile last opened in the collection during this app session. A wide collection lands on it
 * when the route names no profile. Session memory only: a navigation convenience, not a preference.
 */
const profileVisits = createHappierCollectionVisitMemory<string>();

export const recordProfileCollectionVisit = profileVisits.record;
export const readLastVisitedProfileId = profileVisits.read;
