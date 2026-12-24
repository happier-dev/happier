import { resolveWebServerEntrySignInRoute } from '@/sync/domains/server/url/bootstrapActiveServerFromWebLocation';
import { withInternalRouteQueryParams } from '@/utils/path/routeUtils';

import { PROTECTED_DESTINATION_PARAM } from './authRouting';

/** Welcome, carrying the page this sign-in is for; `RootLayoutRedirectGate` reads it back and opens that page. */
export function resolveSignInRouteReturningTo(destination: Readonly<{
    path: string;
    homeId: string | null;
    /** The address named this Home itself, so the page is reopened naming it. */
    explicitHome?: boolean;
    accountId?: string | null;
    value?: Readonly<Record<string, string>>;
}>): string {
    return withInternalRouteQueryParams(resolveWebServerEntrySignInRoute(), {
        [PROTECTED_DESTINATION_PARAM]: JSON.stringify([
            destination.path, destination.homeId, destination.explicitHome ?? false, destination.accountId ?? null,
            ...Object.values(destination.value ?? {}),
        ]),
    });
}
