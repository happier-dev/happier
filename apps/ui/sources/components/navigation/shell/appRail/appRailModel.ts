import { resolveAnchoredListMoveV1 } from '@happier-dev/protocol/actions/anchoredListOrderV1';
import type { SessionOrganizationMoveInput } from '@happier-dev/protocol/actions/sessionOrganizationMoveAction';
import { treeRowId } from '@/components/sessions/shell/drop-resolution/treeRowId';

import {
    isRailControlDestination,
    resolveAppRailBand,
    resolveCurrentAppDestination,
    selectAppDestinationsInPlacement,
    type BuiltinAppShellColumnId,
    type CompactAppDestination,
} from '@/components/appShell/destinations/compactAppDestinationCatalog';
import { matchWorkspaceDestinationRoute } from '@/components/appShell/workspace/workspaceRoutes';
import { SETTINGS_ROUTES } from '@/components/settings/catalog/routes';
import { t } from '@/text';
import type { NavigationDefaultPlacement, NavigationPlacement } from '@/sync/domains/settings/navigationPlacement';
import type { SessionOrganizationProjection } from '@/sync/domains/session/organization';
import type { SessionListRenderableSession } from '@/sync/domains/session/listing/sessionListRenderable';
import { sessionAddressKey } from '@/sync/domains/session/sessionAddress';
import { readSessionBotFaceFacts, type SessionBotFaceFacts } from '@/components/sessions/bots/face/sessionBotFaceFacts';

/**
 * The desktop app shell (lab `xrail-R1`, user ruling 2026-09-27): a rail of destinations, a column that
 * belongs to the open destination, then the page. Every fact here is a projection of the one
 * destination catalog (`compactAppDestinationCatalog`): its placements say what the rail lists, and
 * its current destination says which entry is open and which column stands beside the page.
 */

/** What the second column shows beside the page. `none`: the destination is a full page. */
export type AppShellColumn =
    | Readonly<{ kind: 'builtin'; id: BuiltinAppShellColumnId }>
    /** A plugin page's own column, rendered by the plugin (`PluginAppPageColumn`). */
    | Readonly<{ kind: 'plugin'; destinationId: string }>
    | Readonly<{ kind: 'none' }>;

/** A column that is shown (not `none`). */
export type AppShellShownColumn = Exclude<AppShellColumn, Readonly<{ kind: 'none' }>>;

const NO_COLUMN: AppShellColumn = Object.freeze({ kind: 'none' });
const BUILTIN_COLUMNS: Readonly<Record<BuiltinAppShellColumnId, Extract<AppShellColumn, { kind: 'builtin' }>>> = {
    sessions: Object.freeze({ kind: 'builtin', id: 'sessions' }),
    discussions: Object.freeze({ kind: 'builtin', id: 'discussions' }),
    projects: Object.freeze({ kind: 'builtin', id: 'projects' }),
    workflows: Object.freeze({ kind: 'builtin', id: 'workflows' }),
    boards: Object.freeze({ kind: 'builtin', id: 'boards' }),
    plugins: Object.freeze({ kind: 'builtin', id: 'plugins' }),
    settings: Object.freeze({ kind: 'builtin', id: 'settings' }),
    machines: Object.freeze({ kind: 'builtin', id: 'machines' }),
    services: Object.freeze({ kind: 'builtin', id: 'services' }),
    reviews: Object.freeze({ kind: 'builtin', id: 'reviews' }),
};

const PLUGIN_COLUMNS = new Map<string, Extract<AppShellColumn, { kind: 'plugin' }>>();

/** The (referentially stable) model of a plugin page's own column. */
function pluginAppShellColumn(destinationId: string): Extract<AppShellColumn, { kind: 'plugin' }> {
    let column = PLUGIN_COLUMNS.get(destinationId);
    if (!column) {
        column = Object.freeze({ kind: 'plugin', destinationId });
        PLUGIN_COLUMNS.set(destinationId, column);
    }
    return column;
}

/** The (referentially stable) model of a built-in column. */
export function builtinAppShellColumn(id: BuiltinAppShellColumnId): Extract<AppShellColumn, { kind: 'builtin' }> {
    return BUILTIN_COLUMNS[id];
}

/** A rail entry is a catalog destination placed on the rail. */
export type AppRailEntry = CompactAppDestination;

type AppRailBotAddress = Readonly<{
    id: string;
    serverId: string;
    sessionId: string;
}>;

export type AppRailBotEntry = AppRailBotAddress & Readonly<{
    /** The Bot's face, read once by the Session face owner. */
    face: SessionBotFaceFacts;
    session: SessionListRenderableSession;
}>;

export type AppRailBotSlot = AppRailBotEntry | (AppRailBotAddress & Readonly<{
    face: null;
    session: null;
}>);

export type AppRailBotHome = Readonly<{
    serverId: string;
    /** Visible pins own a key even while their Session row is pending. */
    rowsBySessionId: Readonly<Record<string, SessionListRenderableSession | undefined>>;
    organization: SessionOrganizationProjection;
}>;

export type AppRailEntries = Readonly<{
    /** The app's own destinations: Sessions, Search, Inbox, Projects, Workflows… */
    app: readonly AppRailEntry[];
    /** Plugins and every plugin destination placed on the rail (or whose column this host lacks). */
    plugins: readonly AppRailEntry[];
    /** The bottom of the rail: Settings. */
    account: readonly AppRailEntry[];
    footerDestinations: Readonly<Partial<Record<AppRailFooterItemId, AppRailEntry>>>;
    /** In pin order, including slots whose visible Session row is still pending. */
    bots: readonly AppRailBotSlot[];
}>;

export type AppRailFooterItemId = 'app-rail-usage' | 'app-rail-machines' | 'app-rail-updates' | 'app-rail-account';
export type AppRailPlacementItem = Readonly<{
    id: string;
    title: string;
    icon: AppRailEntry['icon'];
    group: 'app' | 'plugins' | 'account';
    defaultPlacement: NavigationDefaultPlacement;
    /** For an `auto` default (an arrival): whether the person has something there yet. */
    hasContent?: boolean;
}> & (Readonly<{ kind: 'destination'; entry: AppRailEntry }> | Readonly<{ kind: 'footer'; id: AppRailFooterItemId; destination?: AppRailEntry }>);

export function isActiveAppRailItem(item: AppRailPlacementItem, activeId: string | null | undefined): boolean {
    const destination = item.kind === 'footer' ? item.destination : item.entry;
    return destination !== undefined && destination.id === activeId;
}

/**
 * The rail entries that join a fresh rail the first time the person has something there (owner 11-28, servers IA
 * rail C): a first deployed Environment (Deployments), a first saved Check (Monitoring), a Machine besides this
 * computer (the Machines control). Until then they wait in More like the rest.
 */
export const APP_RAIL_ARRIVAL_IDS = ['deployments', 'monitoring', 'app-rail-machines'] as const;
export type AppRailArrivalId = typeof APP_RAIL_ARRIVAL_IDS[number];
const ARRIVAL_IDS: ReadonlySet<string> = new Set(APP_RAIL_ARRIVAL_IDS);
const NONE_ARRIVED: ReadonlySet<string> = new Set();

/**
 * All customizable controls, including the anchored footer's canonical actions. A fresh rail pins only
 * the work band (owner Q8: Sessions, Search, Inbox, Projects, Workflows), Settings and Account; every
 * other destination and footer control starts in More (owner 2026-11-10), except an arrival the person
 * already has something in (`arrived`, owner 11-28). These are defaults only: the person's own placements
 * always win (`resolveNavigationPlacements`).
 */
export function buildAppRailPlacementItems(entries: AppRailEntries, updatesVisible: boolean,
    arrived: ReadonlySet<string> = NONE_ARRIVED): readonly AppRailPlacementItem[] {
    // An arrival is the placement owner's automatic default: pinned once it has content, More until then.
    const arrival = (id: string) => ARRIVAL_IDS.has(id) ? { defaultPlacement: 'auto' as const, hasContent: arrived.has(id) } : null;
    const destinations = (items: readonly AppRailEntry[], group: AppRailPlacementItem['group']): AppRailPlacementItem[] =>
        items.map(entry => ({ kind: 'destination', id: entry.id, title: entry.title, icon: entry.icon, group,
            // A contextual page (owner Q3) waits in the customizer until the person pins it.
            defaultPlacement: entry.contextual ? 'hidden'
                : resolveAppRailBand(entry) === 'work' || group === 'account' ? 'pinned' : 'overflow',
            ...(entry.contextual ? null : arrival(entry.id)), entry }));
    const footer = (id: AppRailFooterItemId, title: string, icon: AppRailEntry['icon'], defaultPlacement: NavigationPlacement): AppRailPlacementItem =>
        ({ kind: 'footer', id, title, icon, group: 'account', defaultPlacement, destination: entries.footerDestinations[id], ...arrival(id) });
    return [
        ...destinations(entries.app, 'app'), ...destinations(entries.plugins, 'plugins'),
        footer('app-rail-usage', t('settings.usage'), 'speedometer', 'overflow'),
        footer('app-rail-machines', t('settings.machines'), 'desktop', 'overflow'),
        // Shown only while an update waits; burying it in More would hide the one thing it says.
        ...(updatesVisible ? [footer('app-rail-updates', t('updates.title'), 'hard-drive-download', 'pinned')] : []),
        ...destinations(entries.account, 'account'),
        footer('app-rail-account', t('settings.account'), 'user-circle', 'pinned'),
    ];
}

/**
 * The rail's entries, per region, in catalog order. Column destinations and hidden ones stay off, and
 * so do destinations the rail draws as its own footer control (Machines), which would otherwise appear
 * twice on the rail and in its customizer.
 */
export function buildAppRailEntries(catalog: readonly CompactAppDestination[], options?: Readonly<{
    botHomes?: readonly AppRailBotHome[];
}>): AppRailEntries {
    const region = (name: 'app' | 'plugins' | 'account') => selectAppDestinationsInPlacement(catalog, { kind: 'rail', region: name })
        .filter(destination => !isRailControlDestination(destination));
    const account = region('account');
    const settings = account.find(entry => entry.id === 'settings');
    return {
        app: region('app'),
        plugins: region('plugins'),
        account,
        footerDestinations: {
            // Usage is a shortcut into Settings and shares its selection identity.
            'app-rail-usage': settings && { ...settings, routePath: SETTINGS_ROUTES.usage, shortcut: undefined },
            'app-rail-machines': catalog.find(entry => entry.id === 'machines' && isRailControlDestination(entry)),
        },
        bots: (options?.botHomes ?? []).flatMap(home => home.organization.railPinnedSessionIds.flatMap<AppRailBotSlot>(sessionId => {
            if (!Object.hasOwn(home.rowsBySessionId, sessionId)) return [];
            const address = {
                id: `bot:${sessionAddressKey({ serverId: home.serverId, sessionId })}`,
                serverId: home.serverId,
                sessionId,
            };
            const session = home.rowsBySessionId[sessionId];
            if (!session) return [{ ...address, face: null, session: null }];
            const face = readSessionBotFaceFacts(session, home.serverId);
            return face ? [{ ...address, face, session }] : [];
        })),
    };
}

/** The column a destination stands beside its own page (a peek from its rail icon shows it); `null` for a full page. */
export function resolveAppRailEntryColumn(entry: AppRailEntry): AppShellShownColumn | null {
    if (entry.kind === 'builtin') return entry.column !== undefined ? builtinAppShellColumn(entry.column) : null;
    return entry.ownColumn ? pluginAppShellColumn(entry.id) : null;
}

export type AppShellLocation = Readonly<{
    /** The destination that owns the enclosing section. */
    current: CompactAppDestination | null;
    /** The enclosing section, including while a Session is focused in it. */
    railEntryId: string | null;
    /** The destination to paint as selected. Session and folder occurrences have their own row selection. */
    selectedRailEntryId: string | null;
    /** The column beside the page. */
    column: AppShellColumn;
}>;

function resolveDestinationRailEntryId(
    catalog: readonly CompactAppDestination[],
    destination: CompactAppDestination | null,
): string | null {
    const placement = destination?.placement;
    if (placement?.kind !== 'column') return destination?.id ?? null;
    return catalog.find((entry) => entry.kind === 'builtin' && entry.column === placement.column)?.id ?? null;
}

/** The shell's one answer to "where am I": everything the rail, the column and the peek show. */
export function resolveAppShellLocation(
    catalog: readonly CompactAppDestination[],
    pathname: string,
    focusedPathname: string = pathname,
): AppShellLocation {
    const current = resolveCurrentAppDestination(catalog, pathname);
    const focusedRoute = matchWorkspaceDestinationRoute(focusedPathname)?.routeKey;
    // A Session and a folder's Work are marked on their own row of the list.
    const ownRowFocused = focusedRoute === 'session/[id]' || focusedRoute?.startsWith('session/[id]/') === true
        || focusedRoute === 'session-folder/[folderId]';
    const railEntryId = resolveDestinationRailEntryId(catalog, current);
    const selectedRailEntryId = ownRowFocused ? null : focusedPathname === pathname ? railEntryId
        : resolveDestinationRailEntryId(catalog, resolveCurrentAppDestination(catalog, focusedPathname));
    const column = current?.placement.kind === 'column' ? builtinAppShellColumn(current.placement.column)
        : (current && resolveAppRailEntryColumn(current)) ?? NO_COLUMN;
    return { current, railEntryId, selectedRailEntryId, column };
}

/** Rail pins reorder the shared pin order, including pins that only appear in the Sessions list. */
export function resolveAppRailBotDropDestinationKey(input: SessionOrganizationMoveInput, orderedPinSessionIds: readonly string[]): string | null {
    if (input.projection !== 'rail' || input.sourceKind !== 'leaf'
        || (input.instructionKind !== 'reorder-before' && input.instructionKind !== 'reorder-after')) return null;
    const ids = orderedPinSessionIds.map(id => treeRowId.session(input.scope.serverId, id));
    const order = resolveAnchoredListMoveV1(ids, input.sourceRowId, { anchorId: input.targetRowId,
        placement: input.instructionKind === 'reorder-before' ? 'before' : 'after' });
    return order ? JSON.stringify(['rail-pin-position', input.scope, input.containerId, order.indexOf(input.sourceRowId)]) : null;
}
