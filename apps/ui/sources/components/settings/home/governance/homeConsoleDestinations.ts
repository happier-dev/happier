import { isHappierCloudServerUrl } from '@happier-dev/cli-common/happierCloud';
import { isActiveHomeAccountStatus, type HomeGovernanceProjectionV1, type HomeRoleV1 } from '@happier-dev/protocol/home/governance';

import type { IconName } from '@/components/ui/icons/Icon';
import { getServerProfileById } from '@/sync/domains/server/serverProfiles';
import type { TranslationKeyNoParams } from '@/text';

import {
    homeAdministrationActivityPath,
    homeAdministrationBillingPath,
    homeAdministrationCommunityReportsPath,
    homeAdministrationComputePath,
    homeAdministrationDataPath,
    homeAdministrationEconomicsPath,
    homeAdministrationEmailPath,
    homeAdministrationFeaturesPath,
    homeAdministrationHappierCloudPath,
    homeAdministrationOverviewPath,
    homeAdministrationPeoplePath,
    homeAdministrationPlansPath,
    homeAdministrationPoliciesPath,
    homeAdministrationReachPath,
    homeAdministrationRuntimePath,
    homeAdministrationServerSettingsPath,
    homeAdministrationSignInProvidersPath,
    homeAdministrationTeamsPath,
    homeAdministrationUsagePath,
} from './homeAdministrationRoutes';

export type HomeConsoleDestinationId =
    | 'overview'
    | 'people'
    | 'teams'
    | 'policies'
    | 'sign-in-providers'
    | 'billing'
    | 'plans'
    | 'economics'
    | 'reach'
    | 'email'
    | 'features'
    | 'happier-cloud'
    | 'data'
    | 'runtime'
    | 'compute'
    | 'server-settings'
    | 'activity'
    | 'usage'
    | 'community-reports';

/** What the console's navigation reads of the viewer: its role, capabilities and whether the Home has an owner. */
export type HomeConsoleViewerAccess = Pick<HomeGovernanceProjectionV1, 'viewer' | 'capabilities' | 'setupState'>;

/**
 * The Home's server features a console page exists for, from the canonical feature decision. A page
 * whose feature is off is not offered at all; nothing is known means off. `paidPlans` is the Home's
 * `plans.paid` decision (it sells a plan or Team seats), not `plans`, which a Home with only base
 * limits to show also has. `cloudSwitches` says this Home is not Happier Cloud itself, so what its
 * people may use from Happier Cloud is its owner's to set (owner 2026-12-05 §5).
 */
export type HomeConsoleFeatures = Readonly<{ communityIndex: boolean; paidPlans: boolean; cloudSwitches: boolean }>;
export const NO_HOME_CONSOLE_FEATURES: HomeConsoleFeatures = Object.freeze({ communityIndex: false, paidPlans: false, cloudSwitches: false });

export type HomeConsoleDestination = Readonly<{
    id: HomeConsoleDestinationId;
    titleKey: TranslationKeyNoParams;
    icon: IconName;
    path: (serverId: string) => string;
    /** Whether this viewer's projected capabilities, and the Home's features, back the page. */
    available: (projection: HomeConsoleViewerAccess, features: HomeConsoleFeatures) => boolean;
}>;

const always = () => true;
const viewsAdministration = (projection: HomeConsoleViewerAccess) => projection.capabilities.viewAdministration;

/**
 * The Home console's pages, in rail order (plan §3.10, r3): who uses the Home · how it is reached and
 * run · what happened. The one declaration of the console's destinations: the rail beside the page,
 * the header menu that replaces it on narrower windows and the phone index all render this list, so
 * none of them can offer a page the others do not.
 */
export const HOME_CONSOLE_DESTINATION_GROUPS: readonly (readonly HomeConsoleDestination[])[] = [
    [
        { id: 'overview', titleKey: 'homeGovernance.overview', icon: 'house', path: homeAdministrationOverviewPath, available: always },
        { id: 'people', titleKey: 'homeGovernance.people', icon: 'user-circle', path: homeAdministrationPeoplePath, available: (p) => p.capabilities.manageAccounts },
        // Team administration is governance, not content access. A Home with Teams turned off says so on the page.
        { id: 'teams', titleKey: 'homeGovernance.teams', icon: 'users', path: homeAdministrationTeamsPath, available: (p) => p.capabilities.manageAllTeams },
        { id: 'policies', titleKey: 'homeGovernance.policies', icon: 'shield-check', path: homeAdministrationPoliciesPath, available: (p) => p.capabilities.manageTeamCreationPolicy || p.capabilities.manageAuthentication },
        { id: 'sign-in-providers', titleKey: 'homeGovernance.signInProviders.title', icon: 'key', path: homeAdministrationSignInProvidersPath, available: viewsAdministration },
    ],
    [
        // A Home's money: only a Home that sells a plan or Team seats has any, and only its owners read it (the route's own check).
        { id: 'billing', titleKey: 'homeGovernance.billing.title', icon: 'credit-card', path: homeAdministrationBillingPath, available: (p, features) => features.paidPlans && p.capabilities.manageHomeSettings },
        // What each plan includes: the limits behind the money, changed by the same owners (the route's own check).
        { id: 'plans', titleKey: 'homeGovernance.plansEditor.title', icon: 'stack', path: homeAdministrationPlansPath, available: (p, features) => features.paidPlans && p.capabilities.manageHomeSettings },
        { id: 'economics', titleKey: 'homeGovernance.economics.title', icon: 'chart-line', path: homeAdministrationEconomicsPath, available: (p, features) => features.paidPlans && p.capabilities.manageHomeSettings },
    ],
    [
        // Owners change these; admins read them.
        { id: 'reach', titleKey: 'homeGovernance.reach.title', icon: 'globe', path: homeAdministrationReachPath, available: viewsAdministration },
        { id: 'email', titleKey: 'homeGovernance.email.title', icon: 'envelope', path: homeAdministrationEmailPath, available: viewsAdministration },
        { id: 'features', titleKey: 'homeGovernance.features.title', icon: 'flask', path: homeAdministrationFeaturesPath, available: viewsAdministration },
        // A self-hosted Home's Happier Cloud switches; Happier Cloud itself has none.
        { id: 'happier-cloud', titleKey: 'homeGovernance.cloud.title', icon: 'cloud', path: homeAdministrationHappierCloudPath, available: (p, features) => features.cloudSwitches && p.capabilities.viewAdministration },
        { id: 'data', titleKey: 'homeGovernance.data.title', icon: 'hard-drives', path: homeAdministrationDataPath, available: viewsAdministration },
        { id: 'runtime', titleKey: 'homeGovernance.runtime.title', icon: 'cpu', path: homeAdministrationRuntimePath, available: viewsAdministration },
        // The Home's provider accounts and their keys: only its owners read or change them (the route's own check).
        { id: 'compute', titleKey: 'homeGovernance.compute.title', icon: 'desktop', path: homeAdministrationComputePath, available: (p) => p.capabilities.manageHomeSettings },
        { id: 'server-settings', titleKey: 'homeGovernance.console.serverSettings', icon: 'sliders-horizontal', path: homeAdministrationServerSettingsPath, available: viewsAdministration },
    ],
    [
        { id: 'activity', titleKey: 'homeGovernance.activity.title', icon: 'clock-counter-clockwise', path: homeAdministrationActivityPath, available: (p) => isActiveHomeAccountStatus(p.viewer.status) },
        { id: 'usage', titleKey: 'teams.credentials.usage.title', icon: 'chart-bar', path: homeAdministrationUsagePath, available: viewsAdministration },
    ],
    [
        // The Home's Community index, where it publishes one: operators read the queue; deciding is the Home's to authorize.
        {
            id: 'community-reports', titleKey: 'homeGovernance.communityReports.title', icon: 'flag', path: homeAdministrationCommunityReportsPath,
            available: (p, features) => features.communityIndex && p.capabilities.viewAdministration,
        },
    ],
];

const OVERVIEW_ONLY: readonly (readonly HomeConsoleDestination[])[] = [[HOME_CONSOLE_DESTINATION_GROUPS[0]![0]!]];

/**
 * The destinations this viewer can open, grouped as the rail draws them. Before the Home has answered,
 * and while it has no owner yet (claim), only Overview is offered: nothing else can be used until then.
 */
export function resolveHomeConsoleDestinations(
    projection: HomeConsoleViewerAccess | null,
    features: HomeConsoleFeatures = NO_HOME_CONSOLE_FEATURES,
): readonly (readonly HomeConsoleDestination[])[] {
    if (!projection || projection.setupState === 'setup_required') return OVERVIEW_ONLY;
    return HOME_CONSOLE_DESTINATION_GROUPS
        .map((group) => group.filter((destination) => destination.available(projection, features)))
        .filter((group) => group.length > 0);
}

/**
 * Whether this Home has the Happier Cloud switches page: a self-hosted Home does, Happier Cloud itself has none. The
 * console's rail, the page's direct entry and Settings search all decide it here, from the Home's exact profile.
 */
export function homeOffersCloudSwitches(serverId: string): boolean {
    const profile = getServerProfileById(serverId);
    return profile ? !isHappierCloudServerUrl(profile.canonicalServerUrl ?? profile.serverUrl) : false;
}

/**
 * Whether this viewer has one console page, by the rule its rail entry uses. A part of another page that reads the
 * same data (a person's Plan & usage reads billing) asks this rather than restating the page's rule.
 */
export function isHomeConsoleDestinationAvailable(
    id: HomeConsoleDestinationId,
    projection: HomeConsoleViewerAccess | null,
    features: HomeConsoleFeatures,
): boolean {
    return resolveHomeConsoleDestinations(projection, features).some((group) => group.some((destination) => destination.id === id));
}

/**
 * The console's role line and destinations. Until the Home answers they stand on how it answered last on this device
 * (`access` not current), so the rail neither grows nor shifts when the answer is the same; with nothing known the
 * role line is held (`pending`) and only Overview, which every viewer has, is offered. A fresh answer replaces it at
 * once: a withdrawn role (`access` null once answered) leaves Overview alone. Navigation only offers; every page and
 * request is still authorized by the Home.
 */
export function resolveHomeConsoleViewer(input: Readonly<{
    /** The Home has answered this process's read (with a projection, an ownerless Home or a refusal). */
    answered: boolean;
    setupRequired: boolean;
    access: HomeConsoleViewerAccess | null;
    features?: HomeConsoleFeatures;
}>): Readonly<{
    role: Extract<HomeRoleV1, 'owner' | 'admin'> | 'noOwner' | 'pending' | null;
    destinations: readonly (readonly HomeConsoleDestination[])[];
}> {
    if (input.setupRequired) return { role: 'noOwner', destinations: OVERVIEW_ONLY };
    const homeRole = input.access?.viewer.homeRole ?? null;
    const role = homeRole === 'owner' || homeRole === 'admin' ? homeRole
        : input.access || input.answered ? null : 'pending';
    return { role, destinations: resolveHomeConsoleDestinations(input.access, input.features) };
}

/**
 * The console page a pathname belongs to: the destination whose path is the longest prefix of it, so a
 * person belongs to People and an identity provider to Sign-in providers. Every other path of this Home
 * (and the Home's own root) is Overview.
 */
export function resolveActiveHomeConsoleDestination(pathname: string, serverId: string): HomeConsoleDestinationId {
    const normalized = pathname.replace(/\/+$/, '');
    let active: HomeConsoleDestination | null = null;
    for (const group of HOME_CONSOLE_DESTINATION_GROUPS) {
        for (const destination of group) {
            const path = destination.path(serverId);
            if (normalized !== path && !normalized.startsWith(`${path}/`)) continue;
            if (!active || path.length > active.path(serverId).length) active = destination;
        }
    }
    return active?.id ?? 'overview';
}
