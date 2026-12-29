import * as React from 'react';
import { TAB_TYPES } from '@/components/ui/navigation/tabTypes';
import { useLocalSetting } from '@/sync/domains/state/storage';
import { readNavigationPlacementPreferences, resolveNavigationPlacements, type NavigationPlacement, type NavigationSurfacePlacementsV1 } from '@/sync/domains/settings/navigationPlacement';
import { useAppShellPluginUiDeclarationSources } from '@/components/appShell/plugins/AppShellPluginUiProjection';
import { usePreferredLanguage } from '@/text/usePreferredLanguage';
import { useDeploymentAccountHasEnvironments } from '@/components/projects/deployments/useDeploymentProject';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { useDeploymentNewWorkEnabled, useFeatureDecision } from '@/hooks/server/useFeatureDecision';
import { useInboxAvailable } from '@/hooks/inbox/useInboxAvailable';
import { useFriendsEnabled } from '@/hooks/server/useFriendsEnabled';
import { useWorkflowsDestinationAccess } from '@/components/workflows/gating/workflowsDestinationAccess';
import { useOptionalBotsRosterRuntime } from '@/components/sessions/bots/BotsRosterRuntime';
import {
    BROWSE_EXISTING_SESSIONS_DESTINATION_ID, useActivateAppDestination,
    commitCompactAppDestinationSources, readCommittedCompactAppDestinations, isCompactDestinationSourcePublished, isAppDestinationRootPath,
    subscribeCompactAppDestinations, type AppDestinationActivationOwners, type AppBuiltinDestinationAvailability,
    type CompactAppDestinationSources, type CompactAppDestination,
} from './compactAppDestinationCatalog';

function useAppBuiltinDestinationAvailability(owners: AppDestinationActivationOwners, lifetime: ServerAccountScopeLifetime | null): AppBuiltinDestinationAvailability {
    // The external-session feature decision also controls the Sessions list source condition.
    const externalSessions = useFeatureDecision('sessions.direct')?.state === 'enabled';
    const inbox = useInboxAvailable();
    const discussions = useFeatureDecision('sessions.conversations')?.state === 'enabled';
    const bots = useFeatureDecision('bots')?.state === 'enabled';
    const search = useFeatureDecision('search')?.state === 'enabled';
    const deploymentWorkEnabled = useDeploymentNewWorkEnabled(lifetime?.scope.serverId);
    const hasEnvironments = useDeploymentAccountHasEnvironments(deploymentWorkEnabled ? null : lifetime);
    const deployments = deploymentWorkEnabled || hasEnvironments;
    // Listed while discoverable, including a local-policy disablement whose repair it leads to.
    const workflows = useWorkflowsDestinationAccess().discoverable;
    const friends = useFriendsEnabled();
    // The roster opens from the app-wide runtime (rail anchor or sheet); an explicit owner overrides it.
    const botsRosterRuntime = useOptionalBotsRosterRuntime();
    const botsRoster = (owners.openBotsRoster ?? botsRosterRuntime?.open) !== undefined;
    return React.useMemo(
        () => ({ externalSessions, inbox, discussions, workflows, friends, bots, botsRoster, deployments, search }),
        [externalSessions, friends, inbox, discussions, workflows, bots, botsRoster, deployments, search],
    );
}

/** Source admission is shared by row readers and the workspace's initial-readiness gate. */
function useCompactDestinationSource(owners: AppDestinationActivationOwners) {
    const { projection, accountLifetime, ready } = useAppShellPluginUiDeclarationSources();
    const locale = usePreferredLanguage();
    const builtins = useAppBuiltinDestinationAvailability(owners, accountLifetime ?? null);
    const source = React.useMemo<CompactAppDestinationSources>(() => ({ projection, accountLifetime, ready, locale, builtins }),
        [projection, accountLifetime, ready, locale, builtins]);
    const subscribe = React.useCallback((listener: () => void) => subscribeCompactAppDestinations(source, listener), [source]);
    const read = React.useCallback(() => readCommittedCompactAppDestinations(source), [source]);
    const readReady = React.useCallback(() => isCompactDestinationSourcePublished(source), [source]);
    React.useEffect(() => { commitCompactAppDestinationSources(source); }, [source]);
    return { source, subscribe, read, readReady };
}

/** Initial Account readiness is consumed by the workspace/deep-link admission gate. */
export function useCompactAppDestinationCatalog(owners: AppDestinationActivationOwners = {}): Readonly<{
    destinations: readonly CompactAppDestination[];
    ready: boolean;
    accountLifetime: CompactAppDestinationSources['accountLifetime'];
}> {
    const { source, subscribe, read, readReady } = useCompactDestinationSource(owners);
    const destinations = React.useSyncExternalStore(subscribe, read, read);
    const admittedLifetime = React.useRef<typeof source.accountLifetime | undefined>(undefined);
    // An admitted Account retains its rows while later declarations publish.
    // Exact-source bookkeeping must not wake the shell when those rows are equal.
    const ready = readReady() || (source.ready !== false && admittedLifetime.current === source.accountLifetime);
    const [, refreshAdmission] = React.useReducer((value: number) => value + 1, 0);
    React.useLayoutEffect(() => {
        // A first navigator must not paint blank or consume its deep link before this
        // Account's exact catalog is admitted. A mounted Account retains its rows;
        // its later publications use the passive producer above.
        if (admittedLifetime.current === source.accountLifetime) return;
        commitCompactAppDestinationSources(source);
        if (readReady()) admittedLifetime.current = source.accountLifetime;
        // uSES subscribes passively on mount. Flush only changed first admission
        // before paint; retained rows need no readiness-only subscription.
        if (destinations !== read() || ready !== readReady()) refreshAdmission();
    }, [destinations, read, readReady, ready, source]);
    return { destinations, ready, accountLifetime: source.accountLifetime };
}

/** Row consumers do not subscribe to publication readiness. */
export function useCompactAppDestinations(owners: AppDestinationActivationOwners = {}): readonly CompactAppDestination[] {
    const { subscribe, read } = useCompactDestinationSource(owners);
    return React.useSyncExternalStore(subscribe, read, read);
}

/** Opens Browse without a Machine or Agent anchor using the shell's admitted destination. */
export function useOpenUnscopedExternalSessionsBrowse(): (() => void) | undefined {
    const destinations = useCompactAppDestinations();
    const activate = useActivateAppDestination();
    const browse = destinations.find(destination => destination.id === BROWSE_EXISTING_SESSIONS_DESTINATION_ID
        && destination.availability === 'available');
    return React.useMemo(() => browse ? () => { activate(browse); } : undefined, [activate, browse]);
}

export function phoneLauncherDefaultPlacement(destination: CompactAppDestination): NavigationPlacement {
    // Contextual pages wait in Customize. Settings is a main screen like the others (owner 11-10): in More until pinned.
    return destination.contextual ? 'hidden' : 'overflow';
}

/** A main tab's placement id: the bar's own tabs are phoneLauncher placements like every Bar item (owner 11-10). */
export const MAIN_TAB_PLACEMENT_PREFIX = 'tab:';

/** The chrome consumes the same placement decision as its launcher, without subscribing to other choices. */
export function usePhoneLauncherDestinationPinned(destination: CompactAppDestination | null): boolean {
    return useLocalSetting('navigationSurfacePlacementsV1', React.useCallback((stored: NavigationSurfacePlacementsV1) => {
        if (destination === null) return false;
        // The bar's own tabs stand there until the person moves one to More.
        const entry = TAB_TYPES.some(tab => tab === destination.id)
            ? { id: `${MAIN_TAB_PLACEMENT_PREFIX}${destination.id}`, defaultPlacement: 'pinned' as const }
            : { id: destination.id, defaultPlacement: phoneLauncherDefaultPlacement(destination) };
        return resolveNavigationPlacements([entry], readNavigationPlacementPreferences(stored, 'phoneLauncher'))
            .effectivePlacements[entry.id] === 'pinned';
    }, [destination]));
}

/** Whether the page at `pathname` is a main screen ({@link isAppDestinationRootPath}); the one answer every page head reads. */
export function useIsAppDestinationRootPath(pathname: string | null | undefined): boolean {
    const catalog = useCompactAppDestinations();
    return typeof pathname === 'string' && isAppDestinationRootPath(catalog, pathname);
}
